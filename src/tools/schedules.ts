import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { notifyScheduledTask } from "../bot/schedules";
import { bytesToHex, sha256 } from "../crypto";
import { scheduleDetails, SCHEDULE_BRIEF_LIMIT, SCHEDULE_TITLE_LIMIT } from "../schedules";
import { actIn, memoryHashArg, text, ToolError, toolError, type ToolContext } from "./common";
import { originOf } from "./sessions";

export function registerScheduleTools(server: McpServer, ctx: ToolContext): void {
  const session = ctx.session;
  if (!session) return;
  server.registerTool(
    "schedule_task",
    {
      title: "Schedule a recurring assistant task",
      description:
        "Create a recurring task only at the Telegram owner's request. Telegram launches a fresh " +
        "session with the currently selected assistant on each run. Include everything the task " +
        "needs in the brief, including any destination other than the owner's private bot chat. " +
        "The owner is notified and can manage the task in Assistant → Scheduled tasks.",
      inputSchema: z.object({
        title: z.string().min(1).max(SCHEDULE_TITLE_LIMIT),
        brief: z.string().min(1).max(SCHEDULE_BRIEF_LIMIT),
        cron: z.string().max(100).describe("Five-field cron, in the specified time zone."),
        timezone: z
          .string()
          .max(100)
          .default("UTC")
          .describe("IANA time zone, e.g. Europe/Moscow."),
        memory_hash: memoryHashArg,
      }),
      annotations: { openWorldHint: true },
    },
    async (args) => {
      try {
        if ((await ctx.store.getAgentSession(session))?.kind !== "chat") {
          throw new ToolError("Recurring and delegated runs cannot create another schedule.");
        }
        if ((await originOf(ctx, session, undefined)) !== "user") {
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
        const task = { ...details, id: bytesToHex(await sha256(identity)).slice(0, 24) };
        const status = await ctx.store.addScheduledTask(task);
        if (status === "exists") return text(`Task ${task.id} is already scheduled.`);
        if (status === "deleted") throw new ToolError("The owner already deleted this schedule.");
        if (status === "full") {
          throw new ToolError("There are already 30 scheduled tasks.");
        }
        const owner = await ctx.store.getOwner();
        const message = `Task ${task.id} scheduled. Next run: ${new Date(task.next_at * 1000).toISOString()}.`;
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
