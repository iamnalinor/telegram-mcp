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

/** Names a task's text in its "Turn on" button, so a press turns on only what its message showed. */
export function taskKey(task: ScheduleText): Promise<string> {
  return proposalKey(JSON.stringify([task.title, task.brief, task.cron, task.timezone]));
}

const sameTimes = (a: ScheduleText, b: ScheduleText) =>
  a.cron === b.cron && a.timezone === b.timezone;

/** Names one suggested change in its buttons, so a press agrees only to what its message showed. */
export async function proposalKey(proposed: string): Promise<string> {
  return bytesToHex(await sha256(proposed)).slice(0, 24);
}

export async function runScheduledTask(
  core: Pick<Base, "store" | "config">,
  holder: number,
  task: ScheduledTask,
  run: string,
  stands?: () => Promise<boolean>,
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
    stands,
  });
}

/**
 * Start a run the sweep claimed, as the task reads now. Null when it is not to run: paused, deleted
 * or moved to other times since, which the owner was told. That is asked again right before the
 * request goes out, for a provider may take seconds to prepare it; a new text begins anew.
 */
async function startClaimed(
  core: Base,
  holder: number,
  claimed: ScheduledTask,
  due: number,
): Promise<StartResult | null> {
  const read = async () => {
    const task = await core.store.scheduledTask(claimed.id);
    return task && task.next_at !== null && sameTimes(task, claimed) ? task : null;
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const task = await read();
    if (!task) return null;
    let stood = true;
    const started = await runScheduledTask(core, holder, task, String(due), async () => {
      const now = await read();
      stood = now !== null && now.title === task.title && now.brief === task.brief;
      return stood;
    });
    if (stood) return started;
  }
  return null;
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
      const started = await startClaimed(core, holder, task, due);
      const result = started?.ok ? started.sessionId : started && `failed (${started.reason})`;
      await core.store.finishScheduledTask(task.id, due, result ?? "missed");
    } catch (error) {
      await core.store.finishScheduledTask(task.id, due, "failed");
      console.error(
        JSON.stringify({ event: "scheduled_task_failed", task: task.id, error: String(error) }),
      );
    }
  }
}
