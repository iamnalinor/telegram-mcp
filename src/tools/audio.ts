import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { loadOpenAI } from "../agents/openai";
import { providerOf } from "../agents/types";
import { BURST_SECONDS } from "../bot/triggers";
import { attachment, INLINE_TEXT_CHARS } from "../files";
import { Fence } from "../format";
import { postMultipartStream } from "../multipart";
import { MAX_DOWNLOAD_BYTES } from "../telegram/api";
import { chatArg, messageIdArg, text, ToolError, toolError, type ToolContext } from "./common";
import { originOf } from "./sessions";

const AUDIO_API = "https://api.openai.com/v1/audio/transcriptions";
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

export function registerAudioTools(server: McpServer, ctx: ToolContext): void {
  const session = ctx.session;
  if (!session || providerOf(session) !== "openai") return;
  server.registerTool(
    "transcribe_file",
    {
      title: "Transcribe a Telegram audio attachment",
      description:
        "Transcribe an audio attachment that came to this session from the user: their voice note or audio, " +
        "a recording they forwarded to it, or one their message replies to. Sends it to OpenAI's Audio API " +
        "with the user's API key, when transcription is on. Returns the transcript in the original language. " +
        "Telegram lets bots download up to 20 MB. This is a paid call.",
      inputSchema: z.object({ message_id: messageIdArg, chat: chatArg }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
        if ((await ctx.store.getAgentSession(ctx.userId, session))?.kind !== "chat") {
          throw new ToolError(
            "Only the chat session transcribes: pass the transcript in the brief.",
          );
        }
        if ((await originOf(ctx, session, undefined)) !== "user") {
          throw new ToolError("Only sessions acting for the user can transcribe attachments.");
        }
        const config = await loadOpenAI(ctx.store, ctx.config.secretKey, ctx.userId);
        if (typeof config === "string") {
          throw new ToolError("Set up the OpenAI API key in the bot's Assistant menu first.");
        }
        if ((await ctx.store.getUser(ctx.userId))?.openai_transcription !== 1) {
          throw new ToolError("OpenAI API transcription is turned off in Assistant → OpenAI.");
        }
        const chat = await ctx.access.resolve(args.chat);
        const message = await attachment(ctx, chat.chat_id, args.message_id);
        if (!(await ctx.store.reachedSession(ctx.userId, session, message, BURST_SECONDS))) {
          throw new ToolError(
            "Only audio that came to this session from the user can be transcribed: their own, one " +
              "they forwarded here, or one their message replies to. Ask the user to reply to it.",
          );
        }
        const format = audioFormat(message.file_name, message.file_mime);
        if (!format) throw new ToolError("This attachment is not in a supported audio format.");
        if ((message.file_size ?? 0) > MAX_DOWNLOAD_BYTES) {
          throw new ToolError("Telegram lets bots download files up to 20 MB.");
        }
        const { file, response } = await ctx.api.download(message.file_id!);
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
        const result = await postMultipartStream(
          AUDIO_API,
          { model: "gpt-transcribe" },
          "file",
          {
            body: response.body as ReadableStream<Uint8Array>,
            size,
            name: `audio.${format.extension}`,
            type: format.types[0],
          },
          new Headers({ authorization: `Bearer ${config.key}` }),
        ).catch(() => {
          throw new ToolError("The audio could not be sent to OpenAI.");
        });
        if (!result.ok) {
          await result.body?.cancel();
          throw new ToolError(
            `OpenAI Audio API refused the transcription (HTTP ${result.status}).`,
          );
        }
        const data = await result.json<{ text?: unknown }>().catch(() => null);
        if (typeof data?.text !== "string") {
          throw new ToolError("OpenAI Audio API did not return a transcript.");
        }
        if (!data.text.trim()) return text("No speech was detected.");
        const fence = new Fence(ctx.user, [data.text]);
        const truncated = data.text.length > INLINE_TEXT_CHARS;
        const label = truncated
          ? `Transcript (first ${INLINE_TEXT_CHARS} characters)`
          : "Transcript";
        return text(
          `${fence.note()}\n${label}:\n${fence.wrap(data.text.slice(0, INLINE_TEXT_CHARS))}`,
        );
      } catch (error) {
        return toolError(error, ctx);
      }
    },
  );
}
