/**
 * Task sessions: an OpenAI chat session (src/agents/openai.ts) hands real
 * work to a second session with a machine of its own and a stronger model.
 * Only a chat session's own token offers the tool: Claude sessions have
 * subagents, and a task does not start tasks.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { startTask } from "../agents/openai";
import { providerOf } from "../agents/types";
import { nowSeconds } from "../crypto";
import { text, ToolError, toolError, type ToolContext } from "./common";
import { originOf } from "./sessions";

const BRIEF_LIMIT = 8000;

export function registerTaskTools(server: McpServer, ctx: ToolContext): void {
  const from = ctx.session;
  if (!from || providerOf(from) !== "openai") return;
  server.registerTool(
    "start_task",
    {
      title: "Start a task session",
      description:
        "Hand real work — research, code, many steps — to a new task session on a stronger model, with a " +
        "machine of its own. It sees only your brief, so make it stand on its own: the chat and message the " +
        "work is for, who asked and what they want, what you know so far, and that the usual rules hold for " +
        "whoever asked. It sends its result itself, as a reply to that message. Returns its session id: " +
        "message_session reaches it while it runs. Each task costs the user real money.",
      inputSchema: z.object({
        brief: z.string().min(1).max(BRIEF_LIMIT).describe("What to do, standing on its own."),
        chat: z
          .number()
          .int()
          .optional()
          .describe("The chat id of the message the work is for, as in your payload."),
        topic: z.number().int().positive().optional().describe("Its forum topic, if any."),
        message: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("That message's id: the task replies to it."),
      }),
      annotations: { openWorldHint: true },
    },
    async (args) => {
      try {
        const own = await ctx.store.getAgentSession(ctx.userId, from);
        if (own?.kind !== "chat") {
          throw new ToolError("Only a chat session can start a task: do the work yourself.");
        }
        // Whom this session acts for is the bot's to say, not the brief's: the task inherits it.
        const origin = await originOf(ctx, from, undefined);
        // Only others spend the chat's limit: a task for the user is never counted.
        const charge = origin === "user" ? null : await chargeTask(ctx, from, args.brief);
        let result: Awaited<ReturnType<typeof startTask>> | undefined;
        try {
          result = await startTask(ctx, ctx.userId, ctx.user, {
            from,
            origin,
            brief: args.brief,
            chat: args.chat ?? null,
            topic: args.topic ?? null,
            message: args.message ?? null,
          });
        } finally {
          // Charged only for a task that started.
          if (charge) {
            if (result?.ok) await ctx.store.settleCharge(charge.chatId, charge.messageId);
            else await ctx.store.dropFire(charge.chatId, charge.messageId);
          }
        }
        if (!result.ok) {
          throw new ToolError(
            `Not started (${result.reason}): OpenAI's API did not take it. Do it yourself if you can, ` +
              "or tell whoever asked.",
          );
        }
        return text(
          `Started task session ${result.sessionId}. It sends its result itself; message_session ` +
            "reaches it while it runs.",
        );
      } catch (error) {
        return toolError(error, ctx);
      }
    },
  );
}

/**
 * A task for others counts against their hourly limit in the group or guest
 * chat its session was started in, where they may come in: the chat by the
 * bot's records, not the one the brief names. Throws when the limit is spent.
 */
async function chargeTask(
  ctx: ToolContext,
  from: string,
  brief: string,
): Promise<{ chatId: number; messageId: number } | null> {
  const start = await ctx.store.firstFireOf(ctx.userId, from);
  if (!start) return null;
  const chatId = start.chat_id;
  const claim = await ctx.store.getClaudeChat(chatId);
  // Only where others may come in is there a limit to show; the private chat never has one.
  if (claim?.user_id !== ctx.userId || !claim.others || chatId === ctx.userId) return null;
  const entry = {
    chatId,
    messageId: -(Date.now() * 1000 + Math.floor(Math.random() * 1000)),
    userId: ctx.userId,
    byOther: false,
    charged: true,
    // The chat's log of starts shows it as a task, with the first words of its brief.
    fromName: "start_task",
    excerpt: Array.from(brief).slice(0, 60).join(""),
    album: null,
  };
  if ((await ctx.store.beginFire(entry, claim.others_limit)) === "claimed") return entry;
  const since = nowSeconds() - 3600;
  const oldest = await ctx.store.oldestOthersStart(ctx.userId, chatId, since);
  const minutes =
    oldest === null ? 60 : Math.max(1, Math.ceil((oldest + 3600 - nowSeconds()) / 60));
  throw new ToolError(
    `Not started: this chat's ${claim.others_limit} starts for the hour are used up, and tasks count ` +
      `against them as members' starts do. Do it yourself, or try again in ${minutes} min.`,
  );
}
