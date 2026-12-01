import { CronExpressionParser } from "cron-parser";

import { route } from "./agents/route";
import type { StartResult } from "./agents/types";
import type { Base } from "./context";
import { nowSeconds } from "./crypto";
import type { ScheduledTask } from "./store";

export const ASSISTANT_SCHEDULE_CRON = "* * * * *";
const MAX_LATENESS_SECONDS = 120;
export const SCHEDULE_TITLE_LIMIT = 80;
export const SCHEDULE_BRIEF_LIMIT = 2500;

/** Minute-resolution cron in the user's time zone, converted to a UTC timestamp for storage. */
export function nextScheduledTime(cron: string, timezone: string, after: number): number {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("Use a five-field cron expression.");
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    const interval = CronExpressionParser.parse(fields.join(" "), {
      currentDate: new Date(after * 1000),
      tz: timezone,
      hashSeed: cron,
    });
    return interval.next().getTime() / 1000;
  } catch {
    throw new Error("Invalid cron expression or time zone, or no future run can be calculated.");
  }
}

export function newScheduledTask(
  id: string,
  input: { title: string; brief: string; cron: string; timezone: string },
): ScheduledTask {
  const title = input.title.trim();
  const brief = input.brief.trim();
  const cron = input.cron.trim();
  const timezone = input.timezone.trim();
  if (!title || title.length > SCHEDULE_TITLE_LIMIT || /[\r\n]/.test(title)) {
    throw new Error(`Use a one-line title of 1–${SCHEDULE_TITLE_LIMIT} characters.`);
  }
  if (!brief || brief.length > SCHEDULE_BRIEF_LIMIT) {
    throw new Error(`Use a self-contained brief of 1–${SCHEDULE_BRIEF_LIMIT} characters.`);
  }
  if (cron.length > 100 || !timezone || timezone.length > 100) {
    throw new Error("Use a five-field cron expression and an IANA time zone.");
  }
  return {
    id,
    title,
    brief,
    cron,
    timezone,
    next_at: nextScheduledTime(cron, timezone, nowSeconds()),
    last_at: null,
    last_result: null,
  };
}

export async function runScheduledTask(
  core: Pick<Base, "store" | "config">,
  holder: number,
  task: ScheduledTask,
  run: string,
): Promise<StartResult> {
  const routed = await route(core, {
    holder,
    start: {
      kind: "scheduled",
      by: "user",
      task: task.id,
      run,
      title: task.title,
      brief: task.brief,
    },
  });
  if (routed.via === "started") {
    return { ok: true, sessionId: routed.session, sessionUrl: routed.url };
  }
  if (routed.via === "failed") {
    return { ok: false, reason: routed.reason, detail: routed.detail };
  }
  throw new Error("A scheduled task must start a new session.");
}

export async function dispatchScheduledTasks(core: Base): Promise<void> {
  const holder = core.owner?.id;
  if (!core.owner?.connected || holder === undefined) return;
  const now = nowSeconds();
  for (const task of await core.store.dueScheduledTasks(now)) {
    const due = task.next_at;
    if (due === null) continue;
    let next: number;
    try {
      next = nextScheduledTime(task.cron, task.timezone, now);
    } catch {
      // An unusable recurrence must not prevent other tasks from running.
      await core.store.setScheduledTaskNext(task.id, null);
      continue;
    }
    const claimed = await core.store.claimScheduledTask(task, due, next);
    if (!claimed) continue;
    if (now - due >= MAX_LATENESS_SECONDS) {
      await core.store.finishScheduledTask(task.id, due, "missed");
      continue;
    }
    try {
      const started = await runScheduledTask(core, holder, claimed, String(due));
      await core.store.finishScheduledTask(
        task.id,
        due,
        started.ok ? started.sessionId : `failed (${started.reason})`,
      );
    } catch (error) {
      await core.store.finishScheduledTask(task.id, due, "failed");
      console.error(
        JSON.stringify({ event: "scheduled_task_failed", task: task.id, error: String(error) }),
      );
    }
  }
}
