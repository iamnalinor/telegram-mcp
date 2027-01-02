import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { loadOpenAI } from "../agents/openai";
import { randomId, sign, verify } from "../crypto";
import { attachment, INLINE_TEXT_CHARS, linkStands } from "../files";
import { Fence } from "../format";
import { allow, clientIp, tooManyRequests } from "../limits";
import { postMultipartStream } from "../multipart";
import { MAX_DOWNLOAD_BYTES } from "../telegram/api";
import {
  attachmentArg,
  chatArg,
  messageIdArg,
  text,
  ToolError,
  toolError,
  type ToolContext,
} from "./common";

const AUDIO_API = "https://api.openai.com/v1/audio/transcriptions";
const UPLOAD_TTL = 10 * 60;
const MAX_AUDIO_BYTES = 25_000_000;
export const TRANSCRIBE_PATH = "/transcribe/";

const formats = [
  { extension: "ogg", types: ["audio/ogg", "application/ogg", "audio/opus"] },
  { extension: "wav", types: ["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"] },
  { extension: "mp3", types: ["audio/mpeg", "audio/mp3"] },
  { extension: "m4a", types: ["audio/mp4", "audio/m4a", "audio/x-m4a"] },
  { extension: "flac", types: ["audio/flac", "audio/x-flac"] },
  { extension: "webm", types: ["audio/webm", "video/webm"] },
  { extension: "mp4", types: ["video/mp4"] },
  { extension: "mpeg", types: ["video/mpeg"] },
  { extension: "mpga", types: ["audio/mpeg"] },
];

function audioFormat(name: string | null, mime: string | null) {
  const suffix = /\.([^.]+)$/.exec(name?.toLowerCase() ?? "")?.[1];
  const extension = suffix === "oga" || suffix === "opus" ? "ogg" : suffix;
  const type = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
  const named = formats.find((format) => format.extension === extension);
  if (named?.types.includes(type)) return named;
  return formats.find((format) => format.types.includes(type)) ?? named;
}

interface TranscriptionUpload {
  user: number;
  version: number;
  /** The sign-in it was handed to. */
  signIn?: string;
  nonce: string;
  extension: string;
}

async function transcriptionConfig(ctx: ToolContext) {
  const owner = await ctx.store.getOwner();
  if (owner?.user_id !== ctx.owner.id || owner.openai_transcription !== 1) return null;
  const config = await loadOpenAI(ctx.store, ctx.config.secretKey, owner.user_id);
  return typeof config === "string" || !config.key
    ? null
    : { key: config.key, version: owner.token_version };
}

async function uploadCommand(ctx: ToolContext, filename: string, version: number): Promise<string> {
  const format = audioFormat(filename, null);
  if (!format) throw new ToolError("Use a filename with a supported audio extension.");
  const blob = await sign<TranscriptionUpload>(
    ctx.config.signingKey,
    "transcribe",
    {
      user: ctx.owner.id,
      version,
      signIn: ctx.signIn ?? undefined,
      nonce: randomId(),
      extension: format.extension,
    },
    UPLOAD_TTL,
  );
  return (
    "Run this command with the path to your audio file. The link accepts one upload within 10 minutes, " +
    "streams it to OpenAI and returns the transcript without posting the file to Telegram. Limit: 25 MB.\n\n" +
    `curl --fail-with-body --upload-file './path/to/audio.${format.extension}' '${ctx.origin}${TRANSCRIBE_PATH}${blob}'`
  );
}

async function transcribe(
  ctx: ToolContext,
  key: string,
  format: (typeof formats)[number],
  body: ReadableStream<Uint8Array>,
  size: number,
): Promise<string> {
  const result = await postMultipartStream(
    AUDIO_API,
    { model: "gpt-transcribe" },
    "file",
    { body, size, name: `audio.${format.extension}`, type: format.types[0] },
    new Headers({ authorization: `Bearer ${key}` }),
  ).catch(() => {
    throw new ToolError("The audio could not be sent to OpenAI.");
  });
  if (!result.ok) {
    await result.body?.cancel();
    throw new ToolError(`OpenAI Audio API refused the transcription (HTTP ${result.status}).`);
  }
  const data = await result.json<{ text?: unknown }>().catch(() => null);
  if (typeof data?.text !== "string") {
    throw new ToolError("OpenAI Audio API did not return a transcript.");
  }
  if (!data.text.trim()) return "No speech was detected.";
  const fence = new Fence(ctx.user, [data.text]);
  const label =
    data.text.length > INLINE_TEXT_CHARS
      ? `Transcript (first ${INLINE_TEXT_CHARS} characters)`
      : "Transcript";
  return `${fence.note()}\n${label}:\n${fence.wrap(data.text.slice(0, INLINE_TEXT_CHARS))}`;
}

export async function registerAudioTools(server: McpServer, ctx: ToolContext): Promise<void> {
  const config = await transcriptionConfig(ctx);
  if (!config) return;
  server.registerTool(
    "transcribe_file",
    {
      title: "Transcribe audio with OpenAI",
      description:
        "Transcribe a Telegram attachment by message_id and chat, or specify filename to get a " +
        "one-use curl upload for an audio file you can access. Returns speech in its original language. " +
        "This uses the owner's OpenAI key and incurs charges. Telegram's Bot API file limit is 20 MB.",
      inputSchema: z.object({
        message_id: messageIdArg.optional(),
        chat: chatArg,
        attachment: attachmentArg,
        filename: z
          .string()
          .min(1)
          .max(200)
          .optional()
          .describe("Local file name with its audio extension."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        if (
          args.filename &&
          args.message_id === undefined &&
          args.chat === undefined &&
          args.attachment === undefined
        ) {
          return text(await uploadCommand(ctx, args.filename, config.version));
        }
        if (args.message_id === undefined || args.filename !== undefined) {
          throw new ToolError("Specify a Telegram message_id or a local filename.");
        }
        const message = await attachment(ctx, args.chat, args.message_id, args.attachment);
        const format = audioFormat(message.file_name, message.file_mime);
        if (!format) throw new ToolError("This attachment is not in a supported audio format.");
        if ((message.file_size ?? 0) > MAX_DOWNLOAD_BYTES) {
          throw new ToolError("Telegram lets bots download files up to 20 MB.");
        }
        const { file, response } = await ctx.api.download(message.file_id);
        const size = file.file_size ?? Number(response.headers.get("content-length"));
        if (
          !response.body ||
          !Number.isSafeInteger(size) ||
          size <= 0 ||
          size > MAX_DOWNLOAD_BYTES
        ) {
          await response.body?.cancel();
          throw new ToolError(
            "Telegram did not provide a non-empty audio file within the 20 MB limit.",
          );
        }
        return text(
          await transcribe(
            ctx,
            config.key,
            format,
            response.body as ReadableStream<Uint8Array>,
            size,
          ),
        );
      } catch (error) {
        return toolError(error, ctx);
      }
    },
  );
}

function plain(message: string, status: number): Response {
  return new Response(`${message}\n`, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function handleTranscriptionUpload(
  request: Request,
  limiter: RateLimit | undefined,
  contextFor: () => Promise<ToolContext | null>,
  signingKey: CryptoKey,
): Promise<Response> {
  if (request.method !== "PUT")
    return plain("Upload with PUT using the provided curl command.", 405);
  if (!(await allow(limiter, clientIp(request)))) return tooManyRequests("Too many uploads.");
  const token = new URL(request.url).pathname.slice(TRANSCRIBE_PATH.length);
  const link = await verify<TranscriptionUpload>(signingKey, "transcribe", token);
  if (!link) return plain("This transcription link is invalid or expired.", 403);

  const ctx = await contextFor();
  if (!ctx || !(await linkStands(ctx, link.user, link.version, link.signIn))) {
    return plain("This transcription link was revoked.", 403);
  }
  const config = await transcriptionConfig(ctx);
  if (!config) return plain("OpenAI API transcription is unavailable.", 403);
  if (config.version !== link.version) return plain("This transcription link was revoked.", 403);
  const format = formats.find(({ extension }) => extension === link.extension);
  if (!format) return plain("This transcription format is unsupported.", 400);

  const length = request.headers.get("content-length");
  const size = length === null ? Number.NaN : Number(length);
  if (!Number.isSafeInteger(size)) return plain("Send the file with its size, as curl does.", 411);
  if (!request.body || size <= 0) return plain("Send a non-empty audio file.", 400);
  if (size > MAX_AUDIO_BYTES) return plain("The audio can be up to 25 MB.", 413);
  if (!(await ctx.store.useNonce(link.nonce, (link.exp ?? 0) + 60))) {
    return plain("This transcription link was already used. Ask for a new one.", 409);
  }

  try {
    return plain(
      await transcribe(ctx, config.key, format, request.body as ReadableStream<Uint8Array>, size),
      200,
    );
  } catch (error) {
    if (error instanceof ToolError) return plain(error.message, 502);
    throw error;
  }
}
