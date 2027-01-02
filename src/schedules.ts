import { CronExpressionParser } from "cron-parser";

import { activeProvider } from "./agents/route";
import type { StartResult } from "./agents/types";
import type { Base } from "./context";
import { bytesToHex, nowSeconds, sha256 } from "./crypto";
import type { ScheduledTask, ScheduleDetails, ScheduleText } from "./store";

export const ASSISTANT_SCHEDULE_CRON = "* * * * *";
const MAX_LATENESS_SECONDS = 120;
export const SCHEDULE_TITLE_LIMIT = 80;
export const SCHEDULE_BRIEF_LIMIT = 2500;

/** Minute-resolution cron in the user's time zone, converted to a UTC timestamp for storage. */
export function nextScheduledTime(cron: string, timezone: string, after: number): number {
  return (
    recurrence(cron, timezone, after * 1000)
      .next()
      .getTime() / 1000
  );
}

function recurrence(cron: string, timezone: string, afterMs: number) {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("Use a five-field cron expression.");
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return CronExpressionParser.parse(fields.join(" "), {
      currentDate: new Date(afterMs),
      tz: timezone,
      hashSeed: cron,
    });
  } catch {
    throw new Error("Invalid cron expression or time zone, or no future run can be calculated.");
  }
}

export function scheduleDetails(input: ScheduleText): ScheduleDetails {
  const title = input.title.trim();
  const brief = input.brief.trim();
  const cron = input.cron.trim().replace(/\s+/g, " ");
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
    title,
    brief,
    cron,
    timezone,
    next_at: nextScheduledTime(cron, timezone, nowSeconds()),
  };
}

/** Names one suggested change in its buttons, so a press agrees only to what its message showed. */
export async function proposalKey(proposed: string): Promise<string> {
  return bytesToHex(await sha256(proposed)).slice(0, 24);
}

export async function runScheduledTask(
  core: Pick<Base, "store" | "config">,
  holder: number,
  task: ScheduledTask,
  run: string,
): Promise<StartResult> {
  const provider = await activeProvider(core);
  if (!provider) return { ok: false, reason: "none", detail: "no provider chosen" };
  return provider.start(core, holder, {
    kind: "scheduled",
    by: "user",
    task: task.id,
    run,
    title: task.title,
    brief: task.brief,
  });
}

export async function dispatchScheduledTasks(core: Base): Promise<void> {
  const holder = core.owner?.id;
  if (!core.owner?.connected || holder === undefined) return;
  for (const task of await core.store.dueScheduledTasks(nowSeconds())) {
    if (task.next_at === null) continue;
    const now = nowSeconds();
    let due = task.next_at;
    let next: number | null;
    try {
      const interval = recurrence(task.cron, task.timezone, now * 1000);
      next = interval.next().getTime() / 1000;
      if (now - due >= 60) {
        // Check the newest occurrence, including the current minute boundary.
        interval.reset(new Date(now * 1000 + 1));
        due = Math.max(due, interval.prev().getTime() / 1000);
      }
    } catch {
      next = null;
    }
    const claimed = await core.store.claimScheduledTask(task, due, next);
    if (!claimed) continue;
    if (next === null) {
      await core.store.finishScheduledTask(task.id, due, "failed (invalid recurrence)");
      continue;
    }
    if (now - due >= MAX_LATENESS_SECONDS) {
      await core.store.finishScheduledTask(task.id, due, "missed");
      continue;
    }
    try {
      // Paused or deleted since it was claimed: the owner was told that it does not run.
      const current = await core.store.scheduledTask(task.id);
      if (!current || current.next_at === null) {
        await core.store.finishScheduledTask(task.id, due, "missed");
        continue;
      }
      const started = await runScheduledTask(core, holder, current, String(due));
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
