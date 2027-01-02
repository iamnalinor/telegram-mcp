/**
 * Presses, a session's edits and Telegram's failures at once, on one scene, as chance has it. After
 * it all settles: no press that was accepted is lost, and every message shows what the scene holds.
 */

import { afterEach, describe, expect, it } from "bun:test";

import { sceneTiming } from "../src/bot/scenes";
import worker from "../src/index";
import { Harness, TgError } from "./harness";
import { seeds, Simulation } from "./simulation";

const ALICE = { id: 111, first_name: "Alice", username: "alice", language_code: "en" };
const PEOPLE = [ALICE, { id: 222, first_name: "Bob" }, { id: 333, first_name: "Carol" }];
const TEAM = { id: -1001234567890, title: "Team chat", type: "supergroup" };

const buttons = [[{ text: "+1", press: "add" }], [{ text: "End", press: "end" }]];
const definition = (title: string) => ({
  title,
  state: { n: 0, mark: "none" },
  views: {
    main: { text: `${title} {n} {mark}`, buttons },
    extra: { text: `${title} {n} {mark}`, buttons },
  },
  rules: [
    { on: "press:add", do: ["n += 1", "toast('counted')"] },
    { on: "press:end", do: ["finish()", "toast('ended')"] },
    { on: "act:more", do: ["post('extra')"] },
  ],
});

let h: Harness;
let sim: Simulation;
afterEach(() => {
  sim.restore();
  h.restore();
});

async function play(seed: number, failing: boolean): Promise<void> {
  sceneTiming.redrawDelayMs = 1200;
  sceneTiming.holdMs = 15_000;
  sim = new Simulation(seed, Date.parse("2027-01-04T10:00:00Z"));
  h = new Harness();
  const log: string[] = [];
  const note = (line: string) => log.push(`${(sim.now % 1e6) / 1000} ${line}`);

  const { alice, scene, messages } = await sim.run(setUp());
  const shown = new Map(messages.map((id) => [id, { text: "v0 0 none", buttons: true }]));
  let failures = failing;
  sim.slowDatabase(h);
  const answer = h.telegram.handle.bind(h.telegram);
  h.telegram.handlers.set("editMessageText", (params) => {
    const message = params.message_id as number;
    const keyboard = (params.reply_markup as { inline_keyboard: unknown[] }).inline_keyboard;
    const next = { text: String(params.text), buttons: keyboard.length > 0 };
    const now = shown.get(message)!;
    if (failures && sim.random() < 0.15) {
      note(`#${message} 429`);
      throw new TgError(429, "Too Many Requests", { retry_after: sim.pick([2, 5, 30]) });
    }
    if (now.text === next.text && now.buttons === next.buttons) {
      throw new TgError(400, "Bad Request: message is not modified");
    }
    shown.set(message, next);
    note(`#${message} shows "${next.text}"${next.buttons ? "" : " without buttons"}`);
    return true;
  });
  h.telegram.handle = async (request) => {
    // Both messages are edited within the gap the bot keeps between two drawings.
    await sim.sleep(sim.between(10, 200));
    const lost = failures && request.url.endsWith("/editMessageText") && sim.random() < 0.15;
    if (lost && sim.random() < 0.5) throw new TypeError("connection lost on the way there");
    const response = await answer(request);
    await sim.sleep(sim.between(10, 200));
    if (lost) throw new TypeError("connection lost on the way back");
    return response;
  };

  let counted = 0;
  const titles = { taken: new Set(["v0"]), refused: new Set<string>() };
  const marks = { taken: new Set(["none"]), refused: new Set<string>() };
  const update = async (kind: typeof titles, name: string, change: Record<string, unknown>) => {
    const result = await h.tool(alice, "update_scene", { scene, ...change });
    note(`${name}: ${result.text.slice(0, 90)}`);
    (result.isError ? kind.refused : kind.taken).add(name);
  };
  const press = async (name: string, index: number) => {
    const response = await h.update({
      callback_query: {
        id: `q${index}`,
        from: { ...sim.pick(PEOPLE), is_bot: false },
        data: `s:${scene}:${name}`,
        message: { message_id: sim.pick(messages), date: 1, chat: TEAM },
      },
    });
    const { text } = await response.json<{ text?: string }>();
    note(`${name} q${index}: ${text}`);
    if (text === "counted") counted++;
  };
  const actions: Promise<void>[] = [];
  const count = sim.between(6, 22);
  for (let index = 1; index <= count; index++) {
    const chance = sim.random();
    if (chance < 0.6) actions.push(press("add", index));
    else if (chance < 0.76) {
      actions.push(update(titles, `v${index}`, { definition: definition(`v${index}`) }));
    } else if (chance < 0.92) {
      actions.push(update(marks, `m${index}`, { state: { mark: `m${index}` } }));
    } else if (chance < 0.96) actions.push(press("end", index));
    else {
      note("finish");
      actions.push(h.tool(alice, "update_scene", { scene, finish: true }).then(() => undefined));
    }
    // Together, when an edit held back is due, or some time later.
    const [from, to] = sim.pick([
      [0, 120],
      [0, 120],
      [1000, 1350],
      [300, 2500],
    ] as const);
    await sim.run(sim.sleep(sim.between(from, to)));
  }
  await sim.run(Promise.all(actions));
  await sim.run(Promise.allSettled(h.waits));
  if (failing) {
    // Telegram is well again, and the daily run takes what is still owed.
    failures = false;
    await sim.run(sim.sleep(60_000));
    await sim.run(
      Promise.resolve(
        worker.scheduled({ cron: "17 3 * * *", scheduledTime: sim.now, noRetry() {} }, h.env),
      ),
    );
    await sim.run(Promise.allSettled(h.waits));
  }

  const row = h.db.raw.query("SELECT * FROM scenes WHERE id = ?").get(scene) as {
    title: string;
    state: string;
    status: string;
    dirty: number;
  };
  const state = JSON.parse(row.state) as { n: number; mark: string };
  const screen = {
    text: `${row.title} ${state.n} ${state.mark}`,
    buttons: row.status === "active",
  };
  try {
    expect(state.n).toBe(counted);
    expect(titles.taken).toContain(row.title);
    expect(marks.taken).toContain(state.mark);
    for (const id of messages) expect(shown.get(id)).toEqual(screen);
    expect(row.dirty).toBe(0);
    expect(h.telegram.refused).toEqual([]);
  } catch (error) {
    throw new Error(`Seed ${seed}:\n${log.join("\n")}\n${String(error)}`, { cause: error });
  }
}

/** A running scene with two live messages. */
async function setUp() {
  await h.say({ id: ALICE.id, type: "private" }, ALICE, "/start");
  const alice = (await h.connect(ALICE)).access_token;
  await h.addBot(TEAM, ALICE);
  const created = await h.tool(alice, "create_scene", {
    chat: TEAM.id,
    definition: definition("v0"),
  });
  const scene = Number(/Scene (\d+)/.exec(created.text)![1]);
  await h.tool(alice, "update_scene", { scene, act: { name: "more" } });
  const row = h.db.raw.query("SELECT messages FROM scenes WHERE id = ?").get(scene) as {
    messages: string;
  };
  const messages = (JSON.parse(row.messages) as { id: number }[]).map((message) => message.id);
  expect(messages).toHaveLength(2);
  await sim.sleep(5000);
  return { alice, scene, messages };
}

describe("a scene used by several at once", () => {
  for (const seed of seeds(100, [138, 387, 654])) {
    it(`loses nothing (seed ${seed})`, () => play(seed, false), 20_000);
    it(`recovers when Telegram fails (seed ${seed})`, () => play(seed, true), 20_000);
  }
});
