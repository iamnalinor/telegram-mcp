/**
 * The owner's presses, an assistant's suggestions, the clock and slow or failing starts at once, as
 * chance has it. Whatever the order: nothing runs twice, unasked or as the owner did not agree to,
 * and a task left on goes on running on time.
 */

import { afterEach, describe, expect, it } from "bun:test";

import worker from "../src/index";
import { ASSISTANT_SCHEDULE_CRON, nextScheduledTime, taskKey } from "../src/schedules";
import { Store, type ScheduledTask } from "../src/store";
import { Harness, TgError } from "./harness";
import { seeds, Simulation } from "./simulation";

const OWNER = { id: 111, first_name: "Alice", language_code: "en", is_bot: false };
const DM = { id: OWNER.id, type: "private" };
const ROUTINE = `trig_01F9YA8ci7HHDqR8LkjEAqLv sk-ant-oat01-${"A".repeat(40)}`;
const CRONS = ["* * * * *", "*/2 * * * *", "*/3 * * * *", "1-59/5 * * * *"];
const MINUTE = 60;

let h: Harness;
let sim: Simulation;
afterEach(() => {
  sim.restore();
  h.restore();
});

type Press = { action: string; task: string; from: number; to: number };
type Start = { task: string; run: string; title: string; at: number };

async function play(seed: number): Promise<void> {
  sim = new Simulation(seed, Date.parse("2027-01-04T10:00:10Z"));
  h = new Harness();
  const store = new Store(h.env.DB);
  const log: string[] = [];
  const clock = () => new Date(sim.now).toISOString().slice(11, 23);
  const note = (line: string) => log.push(`${clock()} ${line}`);
  const seconds = () => Math.floor(sim.now / 1000);

  const claude = await sim.run(
    (async () => {
      await h.say(DM, OWNER, "/start");
      const { access_token: token } = await h.connect(OWNER);
      await h.say(DM, OWNER, ROUTINE);
      await h.update(pressed("m:ap:claude", 1));
      return token;
    })(),
  );
  /** What each title was agreed to mean: a title is never used for two texts. */
  const texts = new Map<string, { task: string; cron: string; agreed: number }>();
  const ids = ["first", "second"];
  for (const id of ids) {
    const cron = sim.pick(CRONS);
    texts.set(`${id} 0`, { task: id, cron, agreed: 0 });
    await store.addScheduledTask({
      ...{ id, title: `${id} 0`, brief: `Do ${id} 0.`, cron, timezone: "UTC" },
      next_at: nextScheduledTime(cron, "UTC", seconds()),
    });
  }

  let failing = true;
  const starts: Start[] = [];
  const offers: { task: string; title: string; apply: string; refuse: string }[] = [];
  const api = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const start = request.url.includes("api.anthropic.com");
    const at = sim.now;
    await sim.sleep(sim.between(20, 300));
    if (start) {
      const { text } = await request.clone().json<{ text: string }>();
      const [, task, run] = /scheduled_task: (\S+) {2}run: (\S+)/.exec(text)!;
      const title = /(first|second) \d+(?=\n)/.exec(text)![0];
      starts.push({ task, run, title, at });
      note(`start ${title}, run ${run}`);
      // Some take longer than the minute between two sweeps.
      const slow = failing && sim.random() < 0.1;
      await sim.sleep(slow ? sim.between(30_000, 100_000) : sim.between(200, 4000));
      if (failing && sim.random() < 0.15) return new Response("no", { status: 500 });
    } else if (failing && sim.random() < 0.1) {
      throw new TypeError("connection lost");
    }
    return api(request);
  }) as typeof fetch;
  h.telegram.handlers.set("sendMessage", (params) => {
    const rows = (params.reply_markup as { inline_keyboard?: { callback_data: string }[][] })
      ?.inline_keyboard;
    const data = rows?.flat().map((button) => button.callback_data) ?? [];
    const title = /<b>((first|second) \d+)<\/b>/.exec(String(params.text));
    if (title && data[0]?.startsWith("m:st:apply:")) {
      if (failing && sim.random() < 0.1) throw new TgError(429, "Too Many", { retry_after: 9 });
      offers.push({ task: title[2], title: title[1], apply: data[0], refuse: data[1] });
    }
    return { message_id: 9000 + offers.length, date: seconds(), chat: DM };
  });
  sim.slowDatabase(h);

  const presses: Press[] = [];
  let updates = 1;
  const press = async (action: string, task: string, data = `m:st:${action}:${task}`) => {
    const entry: Press = { action, task, from: sim.now, to: Number.POSITIVE_INFINITY };
    presses.push(entry);
    note(`${data} …`);
    const update = pressed(data, ++updates);
    // Telegram delivers an update again when it did not hear the answer.
    const again = sim.random() < 0.1 ? sim.sleep(sim.between(50, 5000)) : null;
    const [response] = await Promise.all([h.update(update), again?.then(() => h.update(update))]);
    expect(response.status).toBe(200);
    entry.to = sim.now;
    note(`${data} done`);
  };
  const suggest = async (id: string, number: number) => {
    const title = `${id} ${number}`;
    const cron = sim.pick(CRONS);
    texts.set(title, { task: id, cron, agreed: Number.POSITIVE_INFINITY });
    const change = { id, title, brief: `Do ${title}.`, cron };
    const result = await h.tool(claude, "update_scheduled_task", change);
    note(`suggest ${title}, ${cron}: ${result.text.slice(0, 50)}`);
  };
  const sweep = () =>
    Promise.resolve(
      worker.scheduled(
        { cron: ASSISTANT_SCHEDULE_CRON, scheduledTime: sim.now, noRetry() {} },
        h.env,
      ),
    );
  /** "Turn on" or "Run now" as the task's screen shows it now, or as an older message did. */
  const keys = new Map<string, string>();
  const keyed = async (action: string, id: string, old: boolean) => {
    const task = tasks().find((one) => one.id === id);
    const key = (old && keys.get(id)) || (task && (await taskKey(task)));
    if (!key) return;
    keys.set(id, key);
    await press(action, id, `m:st:${action}:${id}:${key}`);
  };
  const act = (task: string, number: number): Promise<void> => {
    const chance = sim.random();
    const recent = offers.filter((offer) => offer.task === task).slice(-2);
    const offer = recent.length ? sim.pick(recent) : null;
    if (chance < 0.2) return press("pause", task);
    if (chance < 0.45) return keyed("resume", task, chance < 0.25);
    if (chance < 0.55) return keyed("run", task, chance < 0.47);
    if (chance < 0.75) return suggest(task, number);
    if (chance < 0.77) return press("confirm", task);
    if (!offer) return Promise.resolve();
    if (chance > 0.92) return press("refuse", offer.task, offer.refuse);
    const text = texts.get(offer.title)!;
    text.agreed = Math.min(text.agreed, sim.now);
    return press("apply", offer.task, offer.apply);
  };

  const running: Promise<void>[] = [];
  let numbers = 0;
  /** Minutes of sweeps, each a little late and now and then delivered twice. */
  const minutes = async (count: number, busy: boolean) => {
    for (let minute = 0; minute < count; minute++) {
      const next = (Math.floor(sim.now / 60_000) + 1) * 60_000;
      const times = [next + sim.between(0, 3000)];
      if (sim.random() < 0.3) times.push(times[0] + sim.between(0, 200));
      for (const at of times) running.push(sim.sleep(at - sim.now).then(sweep));
      for (let n = busy ? sim.between(0, 5) : 0; n > 0; n--) {
        // Most of them around the sweep, where they meet it.
        const at = sim.random() < 0.6 ? next + sim.between(-500, 4000) : next + sim.between(0, 5e4);
        // Several at once on one task, or one alone.
        const task = sim.pick(ids);
        for (let together = sim.pick([1, 1, 2, 3]); together > 0; together--) {
          const number = ++numbers;
          const wait = at - sim.now + sim.between(0, 40);
          running.push(sim.sleep(wait).then(() => act(task, number)));
        }
      }
      await sim.sleep(next + 55_000 - sim.now);
      check();
    }
  };
  const tasks = () => h.db.raw.query("SELECT * FROM scheduled_tasks").all() as ScheduledTask[];
  /** What holds at any moment. */
  const check = () => {
    for (const task of tasks()) {
      const text = texts.get(task.title)!;
      expect(text.agreed).toBeLessThanOrEqual(sim.now);
      expect(task).toMatchObject({ id: text.task, cron: text.cron, brief: `Do ${task.title}.` });
      if (task.next_at !== null) {
        expect(task.next_at).toBe(nextScheduledTime(task.cron, "UTC", task.next_at - 1));
      }
    }
  };

  try {
    await sim.run(minutes(12, true));
    // The sweeps go on while the slowest starts end.
    failing = false;
    await sim.run(minutes(4, false));
    await sim.run(Promise.all(running));
    await sim.run(Promise.allSettled(h.waits));
    check();

    const runs = starts.map((start) => `${start.task} ${start.run}`);
    expect(runs).toEqual([...new Set(runs)]);
    const pressedRuns = presses.filter((p) => p.action === "run").length;
    const manual = starts.filter((start) => start.run.startsWith("manual:"));
    expect(manual.length).toBeLessThanOrEqual(pressedRuns);
    for (const start of starts) {
      expect(texts.get(start.title)!.agreed).toBeLessThanOrEqual(start.at);
      if (start.run.startsWith("manual:")) continue;
      // Once a pause or a deletion was answered, only turning it on again brings a run.
      for (const off of presses.filter((p) => p.task === start.task && p.to < start.at)) {
        if (off.action !== "pause" && off.action !== "confirm") continue;
        const again = presses.some(
          (p) =>
            p.task === start.task && p.action === "resume" && p.to > off.from && p.from < start.at,
        );
        expect(off.action === "pause" && again).toBe(true);
      }
    }
    // A deleted task never comes back.
    for (const gone of presses.filter((p) => p.action === "confirm")) {
      expect(tasks().map((task) => task.id)).not.toContain(gone.task);
    }

    // Left alone, what is on runs at each of its times, and what is paused does not.
    note("left alone");
    const [before, from, left] = [starts.length, seconds(), tasks()];
    await sim.run(minutes(6, false));
    await sim.run(Promise.all(running));
    const expected: string[] = [];
    for (const task of left) {
      if (task.next_at === null) continue;
      let at = task.next_at;
      const until = from - (from % MINUTE) + 6 * MINUTE;
      for (; at <= until; at = nextScheduledTime(task.cron, "UTC", at)) {
        expected.push(`${task.id} ${at}`);
      }
    }
    const made = starts.slice(before).map((start) => `${start.task} ${start.run}`);
    expect(made.sort()).toEqual(expected.sort());
    expect(h.telegram.refused).toEqual([]);
  } catch (error) {
    throw new Error(`Seed ${seed}:\n${log.join("\n")}\n${String(error)}`, { cause: error });
  }
}

function pressed(data: string, number: number) {
  return {
    update_id: 100_000 + number,
    callback_query: {
      id: `p${number}`,
      from: OWNER,
      data,
      message: { message_id: 77, date: 1, chat: DM },
    },
  };
}

describe("schedules under everything at once", () => {
  for (const seed of seeds(100)) {
    it(`run what was agreed, once, on time (seed ${seed})`, () => play(seed), 20_000);
  }
});
