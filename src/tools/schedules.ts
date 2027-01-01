import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { notifyScheduledTask } from "../bot/schedules";
import { bytesToHex, sha256 } from "../crypto";
import { scheduleDetails, SCHEDULE_BRIEF_LIMIT, SCHEDULE_TITLE_LIMIT } from "../schedules";
import {
  actIn,
  callerSession,
  memoryHashArg,
  sessionArg,
  text,
  ToolError,
  toolError,
  type ToolContext,
} from "./common";
import { originOf } from "./sessions";

export function registerScheduleTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    "schedule_task",
    {
      title: "Schedule a recurring assistant task",
      description:
        "Every recurring task goes here, whichever assistant you are: not into your client's own " +
        "routines or schedules. Only at the Telegram owner's request. The bot launches a fresh " +
        "session with the currently selected assistant on each run. Include everything the task " +
        "needs in the brief, including any destination other than the owner's private bot chat. " +
        "The owner is notified and can manage the task in the bot menu → ⏰ Schedule. A task from a " +
        "session the bot did not start for the owner is saved paused, until they turn it on there.",
      inputSchema: z.object({
        title: z.string().min(1).max(SCHEDULE_TITLE_LIMIT),
        brief: z.string().min(1).max(SCHEDULE_BRIEF_LIMIT),
        cron: z.string().max(100).describe("Five-field cron, in the specified time zone."),
        timezone: z
          .string()
          .max(100)
          .default("UTC")
          .describe("IANA time zone, e.g. Europe/Moscow."),
        session: sessionArg,
        memory_hash: memoryHashArg,
      }),
      annotations: { openWorldHint: true },
    },
    async (args) => {
      try {
        const session = callerSession(ctx, args.session);
        const kind = session ? (await ctx.store.getAgentSession(session))?.kind : undefined;
        if (kind ? kind !== "chat" : ctx.session) {
          throw new ToolError("Recurring and delegated runs cannot create another schedule.");
        }
        const origin = await originOf(ctx, session, undefined);
        if (origin === "other" || (ctx.session && origin !== "user")) {
          throw new ToolError("Only a session acting for the Telegram owner may schedule tasks.");
        }
        await actIn(ctx, "me", args.memory_hash);
        const details = scheduleDetails(args);
        // A retry after saving the schedule must not create another recurrence.
        const identity = JSON.stringify([
          session,
          details.title,
          details.brief,
          details.cron,
          details.timezone,
        ]);
        // The bot has no record that the owner started this one: it runs only once they agree.
        const paused = origin !== "user";
        const task = {
          ...details,
          id: bytesToHex(await sha256(identity)).slice(0, 24),
          next_at: paused ? null : details.next_at,
        };
        const status = await ctx.store.addScheduledTask(task);
        if (status === "exists") return text(`Task ${task.id} is already scheduled.`);
        if (status === "deleted") throw new ToolError("The owner already deleted this schedule.");
        if (status === "full") {
          throw new ToolError("There are already 30 scheduled tasks.");
        }
        const owner = await ctx.store.getOwner();
        const message = paused
          ? `Task ${task.id} saved, paused. Tell the owner to turn it on in the bot menu → ⏰ Schedule.`
          : `Task ${task.id} scheduled. Next run: ${new Date(details.next_at * 1000).toISOString()}.`;
        try {
          await notifyScheduledTask(
            ctx,
            { id: ctx.owner.id, language: owner?.language ?? null },
            task,
          );
        } catch {
          return text(
            `${message} The Telegram notice failed to send. Tell the owner it was saved.`,
          );
        }
        return text(message);
      } catch (error) {
        return toolError(error, ctx);
      }
    },
  );
}
