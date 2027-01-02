import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

import { activeProvider } from "../agents/route";
import { notifyScheduleChange, notifyScheduledTask } from "../bot/schedules";
import { bytesToHex, sha256 } from "../crypto";
import { Fence } from "../format";
import { scheduleDetails, SCHEDULE_BRIEF_LIMIT, SCHEDULE_TITLE_LIMIT } from "../schedules";
import type { ScheduledTask, ScheduleText } from "../store";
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

/** How much of each brief the list shows. */
const BRIEF_SHOWN = 160;

/** Whether the task runs, for the model to tell the owner. */
function standing(task: { id: string; next_at: number | null }): string {
  return task.next_at === null
    ? `Task ${task.id} is paused and will not run until the owner turns it on, in the bot's message ` +
        "about it or in the menu → ⏰ Schedule. Tell them."
    : `Task ${task.id} is scheduled. Next run: ${new Date(task.next_at * 1000).toISOString()}.`;
}

/**
 * Refuse a caller known to act for someone else, and a run started by a schedule or a task: only
 * the owner's own conversations manage the tasks.
 */
async function ownersSession(
  ctx: ToolContext,
  named: string | undefined,
  what: string,
): Promise<void> {
  const session = callerSession(ctx, named);
  const kind = session ? (await ctx.store.getAgentSession(session))?.kind : undefined;
  if (kind ? kind !== "chat" : ctx.session) {
    throw new ToolError(`Recurring and delegated runs cannot ${what}.`);
  }
  const origin = await originOf(ctx, session, undefined);
  if (origin === "other" || (ctx.session && origin !== "user")) {
    throw new ToolError("Only a session acting for the Telegram owner may manage scheduled tasks.");
  }
}

/** Tasks as the model reads them, fenced: a suggested one may quote what someone else wrote. */
function describeTasks(ctx: ToolContext, tasks: ScheduledTask[], full: boolean): string {
  const time = (at: number | null) => (at === null ? null : new Date(at * 1000).toISOString());
  const shown = (brief: string) => {
    const chars = Array.from(brief);
    return full || chars.length <= BRIEF_SHOWN ? brief : `${chars.slice(0, BRIEF_SHOWN).join("")}…`;
  };
  const body = tasks
    .map((task) => {
      const proposed = task.proposed === null ? null : (JSON.parse(task.proposed) as ScheduleText);
      return JSON.stringify({
        id: task.id,
        title: task.title,
        cron: task.cron,
        timezone: task.timezone,
        status: task.next_at === null ? "paused" : "on",
        next_run: time(task.next_at),
        last_run: time(task.last_at),
        brief: shown(task.brief),
        ...(proposed && {
          change_waiting_for_owner: { ...proposed, brief: shown(proposed.brief) },
        }),
      });
    })
    .join("\n");
  const fence = new Fence(ctx.user, [body]);
  return `${fence.note()}\n${fence.wrap(body)}`;
}

const noSuchTask = () =>
  new ToolError("There is no such scheduled task. list_scheduled_tasks shows them.");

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
        "change a task, use update_scheduled_task, never a second copy. Unless your sign-in is bound to your session, the task is saved paused and the owner turns it on with one tap.",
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
        await ownersSession(ctx, args.session, "create another schedule");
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

  server.registerTool(
    "list_scheduled_tasks",
    {
      title: "List scheduled tasks",
      description:
        "The recurring tasks the bot runs for the Telegram owner: id, recurrence, whether each is on, " +
        "and the start of its brief. Pass id to read one in full, before changing its brief.",
      inputSchema: z.object({
        id: z.string().max(24).optional().describe("One task, with its whole brief."),
        session: sessionArg,
      }),
      annotations: { readOnlyHint: true },
    },
    async (args) => {
      try {
        await ownersSession(ctx, args.session, "manage scheduled tasks");
        if (args.id !== undefined) {
          const task = await ctx.store.scheduledTask(args.id);
          if (!task) throw noSuchTask();
          return text(describeTasks(ctx, [task], true));
        }
        const tasks = await ctx.store.listScheduledTasks();
        return text(tasks.length ? describeTasks(ctx, tasks, false) : "No scheduled tasks yet.");
      } catch (error) {
        return toolError(error, ctx);
      }
    },
  );

  server.registerTool(
    "update_scheduled_task",
    {
      title: "Change a scheduled task",
      description:
        "Change a recurring task's time, title or brief, only at the Telegram owner's request " +
        '("move the digest to 10"). Find it with list_scheduled_tasks; pass only what changes. A new ' +
        "brief replaces the whole old one. A paused task stays paused. Unless your sign-in is bound to " +
        "your session, the bot asks the owner first, and the task runs as before until they agree. To " +
        "turn a task on, pause or delete it, the owner uses the bot menu → ⏰ Schedule.",
      inputSchema: z.object({
        id: z.string().min(1).max(24).describe("The task's id, from list_scheduled_tasks."),
        title: z.string().min(1).max(SCHEDULE_TITLE_LIMIT).optional(),
        brief: z.string().min(1).max(SCHEDULE_BRIEF_LIMIT).optional(),
        cron: z.string().max(100).optional().describe("Five-field cron, in the task's time zone."),
        timezone: z.string().max(100).optional().describe("IANA time zone, e.g. Europe/Moscow."),
        session: sessionArg,
        memory_hash: memoryHashArg,
      }),
      annotations: { openWorldHint: true },
    },
    async (args) => {
      try {
        await ownersSession(ctx, args.session, "change scheduled tasks");
        await actIn(ctx, "me", args.memory_hash);
        const task = await ctx.store.scheduledTask(args.id);
        if (!task) throw noSuchTask();
        const details = scheduleDetails({
          title: args.title ?? task.title,
          brief: args.brief ?? task.brief,
          cron: args.cron ?? task.cron,
          timezone: args.timezone ?? task.timezone,
        });
        const { title, brief, cron, timezone } = details;
        if (
          title === task.title &&
          brief === task.brief &&
          cron === task.cron &&
          timezone === task.timezone
        ) {
          return text(`Nothing to change: the task already reads so. ${standing(task)}`);
        }
        const moved = new ToolError("Not changed: the task changed meanwhile. Read it again.");
        const asks =
          "The bot asked the owner about this change; until they agree, the task stays as it was. " +
          "Tell them to press the button in the bot's message, or in the menu → ⏰ Schedule.";
        let change: Parameters<typeof notifyScheduleChange>[3];
        let message: string;
        // As in schedule_task: a caller whose session is only its word suggests, the owner decides.
        if (ctx.session) {
          const made = await ctx.store.changeScheduledTask(task, details);
          if (!made) throw moved;
          change = { made };
          message = `Changed. ${standing(made)}`;
        } else {
          const proposed = JSON.stringify({ title, brief, cron, timezone } satisfies ScheduleText);
          if (proposed === task.proposed) return text(`Already suggested. ${asks}`);
          if (!(await ctx.store.proposeScheduledTask(task, proposed))) throw moved;
          change = { proposed };
          message = asks;
        }
        const owner = await ctx.store.getOwner();
        try {
          await notifyScheduleChange(
            ctx,
            { id: ctx.owner.id, language: owner?.language ?? null },
            task,
            change,
          );
        } catch {
          return text(
            "made" in change
              ? `${message} The Telegram notice failed to send. Tell the owner it was changed.`
              : "The change is saved as a suggestion, but the Telegram notice failed to send. Tell the " +
                  "owner to agree to it in the bot menu → ⏰ Schedule; until then the task stays as it was.",
          );
        }
        return text(message);
      } catch (error) {
        return toolError(error, ctx);
      }
    },
  );
}
