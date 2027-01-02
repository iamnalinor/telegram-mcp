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
    { on: "act:last", do: ["post('extra')", "finish()"] },
  ],
});

/** Of up to three messages, for one and the same scene: twice what some seeds come to is too many. */
const MOST_EDITS = 30;

/** A session's changes by the name each sets: when it was asked for and answered, and whether made. */
type Changes = Map<string, { from: number; to: number; taken: boolean }>;
/** The names that may stand in the end: made, and not followed by another that was made. */
const standing = (changes: Changes) =>
  [...changes]
    .filter(
      ([, { taken, to }]) => taken && ![...changes.values()].some((c) => c.taken && c.from > to),
    )
    .map(([name]) => name);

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
  const send = h.telegram.handlers.get("sendMessage")!;
  h.telegram.handlers.set("sendMessage", (params) => {
    const sent = send(params) as { message_id: number };
    shown.set(sent.message_id, {
      text: String(params.text),
      buttons: params.reply_markup !== undefined,
    });
    note(`#${sent.message_id} is sent: "${String(params.text)}"`);
    return sent;
  });
  h.telegram.handlers.set("deleteMessage", (params) => shown.delete(params.message_id as number));
  // Edits in a row that each found the scene as the one before did: drawing must come to an end.
  let same = { scene: "", edits: 0 };
  let longest = 0;
  const contents = h.db.raw.query("SELECT def, state, status, messages FROM scenes WHERE id = ?");
  h.telegram.handle = async (request) => {
    if (request.url.endsWith("/editMessageText")) {
      const now = JSON.stringify(contents.get(scene));
      same = { scene: now, edits: now === same.scene ? same.edits + 1 : 1 };
      longest = Math.max(longest, same.edits);
    }
    // Now and then longer than the gap the bot keeps between two drawings.
    const slow = () => (sim.random() < 0.1 ? sim.between(500, 3000) : sim.between(10, 200));
    await sim.sleep(slow());
    const lost = failures && request.url.endsWith("/editMessageText") && sim.random() < 0.15;
    if (lost && sim.random() < 0.5) throw new TypeError("connection lost on the way there");
    const response = await answer(request);
    await sim.sleep(slow());
    if (lost && sim.random() < 0.5) return new Response("<html>Bad Gateway", { status: 502 });
    if (lost) throw new TypeError("connection lost on the way back");
    return response;
  };

  let counted = 0;
  let ended = false;
  const start = { from: 0, to: 0, taken: true };
  const titles: Changes = new Map([["v0", start]]);
  const marks: Changes = new Map([["none", start]]);
  const update = async (kind: Changes, name: string, change: Record<string, unknown>) => {
    const from = sim.now;
    const result = await h.tool(alice, "update_scene", { scene, ...change });
    note(`${name}: ${result.text.slice(0, 90)}`);
    kind.set(name, { from, to: sim.now, taken: !result.isError });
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
    if (text === "ended") ended = true;
  };
  const actions: Promise<void>[] = [];
  const count = sim.between(6, 22);
  for (let index = 1; index <= count; index++) {
    const chance = sim.random();
    if (chance < 0.6) actions.push(press("add", index));
    else if (chance < 0.64) {
      // A third live message, sent while the rest goes on.
      const act = { name: "more" };
      actions.push(h.tool(alice, "update_scene", { scene, act }).then(() => undefined));
    } else if (chance < 0.78) {
      actions.push(update(titles, `v${index}`, { definition: definition(`v${index}`) }));
    } else if (chance < 0.92) {
      actions.push(update(marks, `m${index}`, { state: { mark: `m${index}` } }));
    } else if (chance < 0.96) actions.push(press("end", index));
    else if (chance < 0.97) {
      const act = { name: "last" };
      actions.push(
        h.tool(alice, "update_scene", { scene, act }).then(({ isError }) => {
          if (!isError) ended = true;
        }),
      );
    } else {
      note("finish");
      actions.push(
        h.tool(alice, "update_scene", { scene, finish: true }).then(({ isError }) => {
          expect(isError).toBe(false);
          ended = true;
        }),
      );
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
    expect(row.status).toBe(ended ? "finished" : "active");
    expect(standing(titles)).toContain(row.title);
    expect(standing(marks)).toContain(state.mark);
    for (const now of shown.values()) expect(now).toEqual(screen);
    expect(row.dirty).toBe(0);
    expect(longest).toBeLessThanOrEqual(MOST_EDITS);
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
