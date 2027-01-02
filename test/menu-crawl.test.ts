/**
 * Walks the whole menu as a user could: from /start, every button of every
 * screen, each pressed in the state its screen was shown in. What must hold for
 * any screen is checked here; what one screen says is in the other menu tests.
 */

import { beforeAll, describe, expect, it } from "bun:test";

import { sceneTiming } from "../src/bot/scenes";
import { taskKey } from "../src/schedules";
import type { ScheduledTask } from "../src/store";
import { Harness } from "./harness";

const ALICE = { id: 111, first_name: "Alice", username: "alice" };
const DM = { id: ALICE.id, type: "private" };
const TRIGGER = `trig_01F9YA8ci7HHDqR8LkjEAqLv sk-ant-oat01-${"A".repeat(40)}`;
const KEY = `sk-proj-${"a".repeat(48)}`;
const COUNTER = {
  title: "Counter",
  brief: "Counts presses.",
  state: { n: 0 },
  view: { text: "n = {n}", buttons: [[{ text: "+1", press: "add" }]] },
  rules: [{ on: "press:add", do: ["n += 1"] }],
};

beforeAll(() => {
  sceneTiming.redrawDelayMs = 20;
});

type Lang = "en" | "ru";
type Button = { text: string; callback_data?: string; url?: string; style?: string };
type Screen = { text: string; buttons: Button[] };
type Step = {
  button: Button;
  from: Screen;
  screen: Screen;
  lost: string[];
  refused: string[];
  path: string;
};

async function press(h: Harness, lang: Lang, data: string): Promise<Screen> {
  const response = await h.update({
    callback_query: {
      id: `q-${data}`,
      from: { ...ALICE, is_bot: false, language_code: lang },
      data,
      message: { message_id: 77, date: 1, chat: DM },
    },
  });
  if (response.status !== 200) throw new Error(`${data}: ${await response.text()}`);
  const shown = h.telegram
    .called("editMessageText")
    .filter((call) => call.params.message_id === 77)
    .at(-1)?.params;
  if (!shown) throw new Error(`${data} shows nothing`);
  const markup = shown.reply_markup as { inline_keyboard: Button[][] };
  return { text: String(shown.text), buttons: markup.inline_keyboard.flat() };
}

/** What the user set up and would miss: how much there is of each. */
const KEPT = {
  groups: "SELECT COUNT(*) AS n FROM grants WHERE left_at IS NULL",
  memory: "SELECT COUNT(*) AS n FROM memory_docs",
  tasks: "SELECT COUNT(*) AS n FROM scheduled_tasks",
  saved: "SELECT COUNT(*) AS n FROM scene_templates",
  keys: "SELECT COUNT(*) AS n FROM agent_configs",
  routine: "SELECT COUNT(*) AS n FROM routines",
  relay: "SELECT COUNT(*) AS n FROM relays",
  scenes: "SELECT COUNT(*) AS n FROM scenes WHERE status = 'active'",
  signIns: "SELECT COUNT(*) AS n FROM refresh_sessions WHERE revoked = 0",
} as const;
/** Of those, what a press may not take away before asking. */
const ASKS = ["groups", "memory", "tasks", "saved", "keys", "routine"];

const kept = (h: Harness) =>
  Object.fromEntries(
    Object.entries(KEPT).map(([name, sql]) => [
      name,
      (h.db.raw.query(sql).get() as { n: number }).n,
    ]),
  );

async function crawl(seeded: Harness, lang: Lang): Promise<{ main: Screen; steps: Step[] }> {
  const main = await press(seeded, lang, "m:main");
  const steps: Step[] = [];
  const seen = new Set<string>(["m:main"]);
  // The message /start answers with, as it was sent, and the same screen drawn over an old one.
  const { _reply } = await seeded.say(DM, { ...ALICE, language_code: lang }, "/start");
  const { text, reply_markup } = _reply as Record<string, unknown>;
  const sent = reply_markup as { inline_keyboard: Button[][] };
  const start = { text: String(text), buttons: sent.inline_keyboard.flat() };
  const queue = [
    { screen: start, state: seeded, path: "/start" },
    { screen: main, state: seeded, path: "the main screen" },
  ];
  for (let at = queue.shift(); at; at = queue.shift()) {
    for (const button of at.screen.buttons) {
      const data = button.callback_data;
      if (data === undefined || seen.has(data)) continue;
      seen.add(data);
      const h = at.state.fork();
      const before = kept(h);
      const path = `${at.path} → ${button.text} (${data})`;
      try {
        const screen = await press(h, lang, data);
        const after = kept(h);
        const lost = Object.keys(KEPT).filter((name) => after[name] < before[name]);
        const refused = h.telegram.refused.map(({ method, why }) => `${method}: ${why}`);
        steps.push({ button, from: at.screen, screen, lost, refused, path });
        queue.push({ screen, state: h, path });
      } catch (error) {
        throw new Error(path, { cause: error });
      } finally {
        h.restore();
      }
    }
  }
  return { main, steps };
}

async function signedIn(lang: Lang): Promise<{ h: Harness; token: string }> {
  const h = new Harness();
  await h.say(DM, { ...ALICE, language_code: lang }, "/start");
  return { h, token: (await h.connect(ALICE)).access_token };
}

async function must(result: Promise<{ text: string; isError: boolean }>) {
  const { text, isError } = await result;
  if (isError) throw new Error(text);
}

/**
 * Everything set up: each assistant, groups over a page, guest and personal
 * chats, memory, tasks, scenes. `name(n)` is what the n-th thing is called.
 */
async function everything(
  lang: Lang,
  name: (n: number, limit: number) => string,
  long: string,
): Promise<Harness> {
  const { h, token } = await signedIn(lang);
  const user = { ...ALICE, language_code: lang };
  await h.businessConnect(user, { can_reply: true, can_read_messages: true });
  await h.connect(ALICE, { redirect: "http://127.0.0.1:53682/callback", name: name(0, 80) });
  await press(h, lang, "m:cxnew");
  const relay = /RELAY_TOKEN=(relay_[\w-]+)/.exec(
    String(h.telegram.called("sendMessage").at(-1)!.params.text),
  )![1];
  await h.fetch("/relay/jobs?runners=claude,codex,codex-sandbox&models=", {
    headers: { authorization: `Bearer ${relay}` },
  });
  await press(h, lang, "m:ap:codex");
  h.openaiModels = ["gpt-5"];
  await h.say(DM, user, KEY);
  await h.say(DM, user, TRIGGER);
  const groups = Array.from({ length: 12 }, (_, n) => ({
    id: -1001234567890 - n,
    title: name(n, 128),
    type: "supergroup",
  }));
  for (const group of groups) await h.addBot(group, user);
  await press(h, lang, `m:gc:${groups[0].id}`);
  await press(h, lang, `m:goy:${groups[0].id}`);
  for (let n = 0; n < 16; n++) {
    const bob = { id: 222, first_name: name(1, 64), username: "bob" };
    await h.say(groups[0], bob, `@test_mcp_bot ${long.slice(0, 2000)}`);
  }
  h.telegram.handlers.set("answerGuestQuery", () => ({ inline_message_id: "inline-1" }));
  await h.update({
    guest_message: {
      message_id: 5001,
      date: Math.floor(Date.now() / 1000),
      chat: { id: -1005550001111, title: name(0, 128), type: "supergroup" },
      from: { ...user, is_bot: false },
      text: "@test_mcp_bot where to eat?",
      guest_query_id: "gq-1",
    },
  });
  for (const chat of ["general", "me", groups[0].id]) {
    await must(
      h.tool(token, "memory", {
        command: "create",
        chat,
        text: long.slice(0, 4000),
        if_version: "new",
      }),
    );
  }
  for (const chat of ["me", groups[0].id]) {
    const definition = { ...COUNTER, title: name(0, 100) };
    const memory_hash = await h.memoryHash(token, chat);
    await must(h.tool(token, "create_scene", { chat, definition, memory_hash }));
  }
  for (let n = 0; n < 12; n++) {
    const definition = { ...COUNTER, title: name(n, 100), brief: long.slice(0, 2000) };
    await must(h.tool(token, "save_scene", { name: `saved-${n}`, definition }));
  }
  const memory_hash = await h.memoryHash(token);
  const task = { title: name(0, 80), brief: long.slice(0, 2500), cron: "0 9 * * *" };
  await must(h.tool(token, "schedule_task", { ...task, memory_hash }));
  await must(h.tool(token, "schedule_task", { ...task, title: name(1, 80), memory_hash }));
  const [first] = h.db.raw
    .query("SELECT * FROM scheduled_tasks ORDER BY title")
    .all() as ScheduledTask[];
  await must(
    h.tool(token, "update_scheduled_task", {
      id: first.id,
      title: name(2, 80),
      brief: `!${long.slice(1, 2500)}`,
      cron: "30 10 * * *",
      memory_hash,
    }),
  );
  await press(h, lang, `m:st:resume:${first.id}:${await taskKey(first)}`);
  return h;
}

const STATES: Record<string, (lang: Lang) => Promise<Harness>> = {
  "a bot nobody signed in to": async (lang) => {
    const h = new Harness({ OWNER_USER_ID: String(ALICE.id) });
    await h.say(DM, { ...ALICE, language_code: lang }, "/start");
    return h;
  },
  "a bot with an assistant and nothing else": async (lang) => (await signedIn(lang)).h,
  "a bot with everything set up": (lang) => everything(lang, (n) => `Thing ${n}`, "Short."),
  "a bot where everything is as long as it gets": (lang) =>
    everything(lang, (n, limit) => `${n}<&>"`.padEnd(limit, "<&>W"), "<&>\"' W".repeat(1000)),
};

for (const [state, seed] of Object.entries(STATES)) {
  describe(`the menu of ${state}`, () => {
    const walks: Partial<Record<Lang, Awaited<ReturnType<typeof crawl>>>> = {};
    for (const lang of ["en", "ru"] as const) {
      it(`takes every press, in ${lang}`, async () => {
        const h = await seed(lang);
        try {
          expect(h.telegram.refused).toEqual([]);
          const { main, steps } = (walks[lang] = await crawl(h, lang));
          const wrong: string[] = [];
          for (const { button, from, screen, lost, refused, path } of steps) {
            if (refused.length) wrong.push(`Telegram refuses ${refused.join()}: ${path}`);
            // What the menu does not know opens the main screen.
            if (screen.text === main.text) wrong.push(`leads nowhere: ${path}`);
            if (lost.length && button.style !== "danger") {
              wrong.push(`takes away ${lost.join()} and is not red: ${path}`);
            }
            if (lost.some((name) => ASKS.includes(name)) && from.buttons.length !== 2) {
              wrong.push(`takes away ${lost.join()} without asking: ${path}`);
            }
            if (/[а-яё]/i.test(screen.text) !== (lang === "ru")) {
              wrong.push(`not in ${lang}: ${path}`);
            }
          }
          // From anywhere there is a way back to the main screen that changes nothing.
          const home = new Set(["m:main"]);
          for (let size = 0; size !== home.size;) {
            size = home.size;
            for (const { button, screen } of steps) {
              const next = screen.buttons.filter((b) => !b.style);
              if (next.some((b) => home.has(b.callback_data ?? "")))
                home.add(button.callback_data!);
            }
          }
          for (const { button, path } of steps) {
            if (!home.has(button.callback_data!)) wrong.push(`no way back: ${path}`);
          }
          expect(wrong).toEqual([]);
        } finally {
          h.restore();
        }
      }, 60_000);
    }

    it("has the same buttons in both languages", () => {
      // Sign-ins and tasks have random ids.
      const ids = (lang: Lang) =>
        walks[lang]!.steps.map((s) =>
          s.button.callback_data!.replace(/^(m:sx:|m:st:[a-z]+:).+/, "$1"),
        ).sort();
      expect(ids("ru")).toEqual(ids("en"));
    });
  });
}

describe("a menu message left from before", () => {
  it("still answers every button once what it was about is gone", async () => {
    const full = await STATES["a bot with everything set up"]("en");
    const { steps } = await crawl(full, "en");
    full.restore();
    const { h: empty } = await signedIn("en");
    const wrong: string[] = [];
    for (const { button } of steps) {
      const h = empty.fork();
      try {
        await press(h, "en", button.callback_data!);
        wrong.push(...h.telegram.refused.map(({ why }) => `${button.callback_data}: ${why}`));
      } catch (error) {
        wrong.push(String(error));
      } finally {
        h.restore();
      }
    }
    empty.restore();
    expect(steps.length).toBeGreaterThan(150);
    expect(wrong).toEqual([]);
  }, 60_000);
});

describe("someone else's presses", () => {
  const BOB = { id: 222, first_name: "Bob", is_bot: false };
  /** Everything kept, but who was met and which updates were seen. */
  const dump = (h: Harness) => {
    const names = h.db.raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all() as { name: string }[];
    return Object.fromEntries(
      names.map(({ name }) => [name, h.db.raw.query(`SELECT * FROM "${name}"`).all()]),
    );
  };

  it("change nothing and show nothing, on any button of the owner's menu", async () => {
    const full = await STATES["a bot with everything set up"]("en");
    const { steps } = await crawl(full, "en");
    const h = full.fork();
    const before = dump(h);
    const calls = h.telegram.calls.length;
    for (const { button } of steps) {
      for (const chat of [{ id: BOB.id, type: "private" }, DM]) {
        const response = await h.update({
          callback_query: {
            id: "q",
            from: BOB,
            data: button.callback_data,
            message: { message_id: 77, date: 1, chat },
          },
        });
        const { method, text } = await response.json<{ method: string; text: string }>();
        expect(method).toBe("answerCallbackQuery");
        expect(text).not.toContain("Thing");
      }
    }
    expect(h.telegram.calls.slice(calls).filter((c) => c.method !== "getMe")).toEqual([]);
    expect(h.telegram.refused).toEqual([]);
    expect(dump(h)).toEqual(before);
    h.restore();
    full.restore();
  }, 60_000);
});
