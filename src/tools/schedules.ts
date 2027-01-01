import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { activeProvider } from "../agents/route";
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

/** How many tasks may wait for the owner before an assistant can suggest no more. */
const PAUSED_LIMIT = 10;

/** Whether the task runs, for the model to tell the owner. */
function standing(task: { id: string; next_at: number | null }): string {
  return task.next_at === null
    ? `Task ${task.id} is paused and will not run until the owner turns it on, in the bot's message ` +
        "about it or in the menu → ⏰ Schedule. Tell them."
    : `Task ${task.id} is scheduled. Next run: ${new Date(task.next_at * 1000).toISOString()}.`;
}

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
        "The owner is notified and can run, pause or delete the task in the bot menu → ⏰ Schedule. To " +
        "change a task, schedule the new version and ask the owner to delete the old one there. Unless your " +
        "sign-in is bound to your session, the task is saved paused and the owner turns it on with one tap.",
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
        if (!(await activeProvider(ctx))) {
          throw new ToolError(
            "Not saved: the bot has no assistant set up to run tasks. The owner chooses one in the bot " +
              "menu → 🤖 Assistant. Until then, use your client's own schedule if it has one, and say so.",
          );
        }
        const details = scheduleDetails(args);
        const tasks = await ctx.store.listScheduledTasks();
        const same = tasks.find(
          (task) =>
            task.title === details.title &&
            task.brief === details.brief &&
            task.cron === details.cron &&
            task.timezone === details.timezone,
        );
        if (same) return text(`Already there. ${standing(same)}`);
        // Only a token bound to its session proves whose it is; an id passed as `session` is the
        // caller's word. So any other caller's task runs only once the owner agrees to it.
        const paused = !ctx.session;
        if (paused && tasks.filter((task) => task.next_at === null).length >= PAUSED_LIMIT) {
          throw new ToolError(
            `There are already ${PAUSED_LIMIT} paused tasks: the owner turns them on or deletes them first.`,
          );
        }
        // A retry after saving the schedule must not create another recurrence.
        const identity = JSON.stringify([
          ctx.session ?? crypto.randomUUID(),
          details.title,
          details.brief,
          details.cron,
          details.timezone,
        ]);
        const task = {
          ...details,
          id: bytesToHex(await sha256(identity)).slice(0, 24),
          next_at: paused ? null : details.next_at,
        };
        const status = await ctx.store.addScheduledTask(task);
        if (status === "exists") {
          return text(
            `Already there. ${standing((await ctx.store.scheduledTask(task.id)) ?? task)}`,
          );
        }
        if (status === "deleted") throw new ToolError("The owner already deleted this schedule.");
        if (status === "full") {
          throw new ToolError("There are already 30 scheduled tasks.");
        }
        const owner = await ctx.store.getOwner();
        const message = `Saved. ${standing(task)}`;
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
