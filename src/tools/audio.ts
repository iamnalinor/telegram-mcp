import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { loadOpenAI } from "../agents/openai";
import { providerOf } from "../agents/types";
import { attachment, INLINE_TEXT_CHARS } from "../files";
import { Fence } from "../format";
import { postMultipartStream } from "../multipart";
import type { StoredMessage } from "../store";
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

function fromOwner(message: StoredMessage, userId: number): boolean {
  return (
    message.from_id === userId &&
    message.sent_by === null &&
    !message.as_chat &&
    !message.forwarded_from &&
    !message.via_bot
  );
}

export function registerAudioTools(server: McpServer, ctx: ToolContext): void {
  const session = ctx.session;
  if (!session || providerOf(session) !== "openai") return;
  server.registerTool(
    "transcribe_file",
    {
      title: "Transcribe a Telegram audio attachment",
      description:
        "Transcribe the user's own incoming audio, or audio the user asked or allowed you to transcribe. " +
        "Sends the attachment to OpenAI Audio API using the user's configured API key when transcription is " +
        "enabled. Returns a transcript in the original language. Telegram's 20 MB download limit applies. " +
        "This is a paid call.",
      inputSchema: z.object({
        message_id: messageIdArg,
        chat: chatArg,
        permission_message_id: messageIdArg
          .optional()
          .describe(
            "For forwarded or third-party audio, the owner's message in the same chat asking or " +
              "giving permission. The owner can reply to the audio or ask immediately after it in the private bot chat.",
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (args) => {
      try {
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
        if (!fromOwner(message, ctx.userId)) {
          const permission = args.permission_message_id
            ? await ctx.store.getMessage(chat, args.permission_message_id)
            : null;
          const linked =
            permission &&
            (permission.reply_to_id === message.message_id ||
              (chat.chat_id === ctx.userId &&
                (await ctx.store.answerTo(chat, message.message_id, ctx.userId))?.message_id ===
                  permission.message_id));
          if (
            !permission ||
            !linked ||
            !fromOwner(permission, ctx.userId) ||
            permission.file_id !== null ||
            !permission.text.trim() ||
            permission.date < chat.visible_from
          ) {
            throw new ToolError(
              "Find the owner's request or permission linked to this audio before transcribing it.",
            );
          }
        }
        const format = audioFormat(message.file_name, message.file_mime);
        if (!format) throw new ToolError("This attachment is not in a supported audio format.");
        if ((message.file_size ?? 0) > MAX_DOWNLOAD_BYTES) {
          throw new ToolError("Telegram lets bots download files up to 20 MB.");
        }
        const { file, response } = await ctx.api.download(message.file_id!);
        if ((await ctx.store.getUser(ctx.userId))?.openai_transcription !== 1) {
          await response.body?.cancel();
          throw new ToolError("OpenAI API transcription is turned off in Assistant → OpenAI.");
        }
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
