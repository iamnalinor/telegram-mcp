/**
 * Who may do what, over every tool the bot offers. The tools come from the bot
 * itself: a new one fails here until it says which chats it reaches.
 *
 * Each refusal stands next to the same call going through, so that a tool
 * which is merely broken does not pass for one that is well guarded.
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { sign, verify } from "../src/crypto";
import { Harness } from "./harness";

const ALICE = { id: 111, first_name: "Alice", username: "alice", language_code: "en" };
const BOB = { id: 222, first_name: "Bob", username: "bob" };
const ANNA = { id: 333, first_name: "Anna", username: "anna_k" };
const DM = { id: ALICE.id, type: "private" };
const TEAM = { id: -1001234567890, title: "Team chat", type: "supergroup" };
const BOT = { id: 123456, is_bot: true, first_name: "Test" };
const KEY = `sk-proj-${"a".repeat(48)}`;
/** What the chats hold: seeing it in an answer is having read the chat. */
const SECRET = "marzipan";
const COUNTER = {
  title: "Counter",
  state: { n: 0, word: SECRET },
  view: { text: "n = {n}", buttons: [[{ text: "+1", press: "add" }]] },
  rules: [
    { on: "press:add", do: ["n += 1"] },
    { on: "act:tell", do: [`log("${SECRET}")`] },
  ],
};

/** A chat to reach, and what in it the calls are about. */
interface Target {
  chat: number;
  /** A message of someone else's, with a file. */
  theirs: number;
  /** A message of the bot's. */
  ours: number;
  scene: number;
  hash?: string;
}
type Args = (t: Target) => Record<string, unknown>;

const inChat =
  (args: Record<string, unknown>): Args =>
  ({ chat, hash }) => ({
    chat,
    memory_hash: hash,
    ...args,
  });
const onMessage =
  (which: "theirs" | "ours", args: Record<string, unknown> = {}): Args =>
  (t) => ({
    ...inChat(args)(t),
    message_id: t[which],
  });

/** Tools that show what a chat holds. */
const READS: Record<string, Args> = {
  search_messages: ({ chat }) => ({ chat, query: SECRET }),
  get_recent_messages: ({ chat }) => ({ chat }),
  get_message: ({ chat, theirs }) => ({ chat, message_id: theirs }),
  get_file: ({ chat, theirs }) => ({ chat, message_id: theirs }),
  transcribe_file: ({ chat, theirs }) => ({ chat, message_id: theirs }),
  memory: ({ chat }) => ({ command: "view", chat }),
  get_scene: ({ scene }) => ({ scene }),
  wait_for_scene: ({ scene }) => ({ scene, timeout_seconds: 1 }),
};

/** Tools that do something in a chat others see. */
const ACTS: Record<string, Args> = {
  send_message: inChat({ text: "hi" }),
  ask_user: inChat({ question: "ok?", wait_seconds: 0 }),
  send_file: inChat({ filename: "a.txt", text: "hi" }),
  send_album: inChat({
    items: [{ url: "https://example.com/a.jpg" }, { url: "https://example.com/b.jpg" }],
  }),
  send_location: inChat({ latitude: 1, longitude: 1 }),
  send_poll: inChat({ question: "?", options: ["a", "b"] }),
  send_chat_action: ({ chat }) => ({ chat }),
  edit_message: onMessage("ours", { text: "new" }),
  delete_message: onMessage("ours"),
  pin_message: onMessage("ours"),
  react: onMessage("theirs", { emoji: "👍" }),
  forward_message: ({ chat, hash }) => ({
    from_chat: "me",
    to_chat: chat,
    message_id: note,
    memory_hash: hash,
  }),
  create_scene: inChat({ definition: COUNTER }),
  update_scene: ({ scene, hash }) => ({ scene, state: { n: 5 }, memory_hash: hash }),
};

/** Tools that take something out of a chat into the owner's own. */
const CARRIES: Record<string, Args> = {
  forward_message: ({ chat, theirs }) => ({ from_chat: chat, message_id: theirs, to_chat: "me" }),
  send_album: ({ chat, theirs }) => ({
    chat: "me",
    items: [1, 2].map(() => ({ from_chat: chat, message_id: theirs })),
  }),
};

/** Tools for the owner's own chats with other people, each behind a right given in Telegram. */
const PERSONAL: Record<string, { right: string; args: Args }> = {
  send_as_user: { right: "can_reply", args: inChat({ text: "hi" }) },
  edit_as_user: { right: "can_reply", args: onMessage("ours", { text: "new" }) },
  delete_as_user: { right: "can_delete_sent_messages", args: onMessage("ours") },
  mark_read: { right: "can_read_messages", args: ({ chat }) => ({ chat }) },
};

/** Tools that reach no chat but the owner's own with the bot, or none at all. */
const ELSEWHERE: Record<string, string> = {
  create_upload_url: "hands out a link; the upload itself resolves the chat",
  wait_for_reply: "waits for what comes next",
  send_draft: "the owner's chat only",
  send_widget: "the owner's chat only",
  set_widget_state: "the owner's chat only",
  list_chats: "names the chats, each with how it stands",
  list_sessions: "the owner's sessions",
  message_session: "the owner's sessions",
  wait_for_session: "the owner's sessions",
  answer_session: "the owner's sessions",
  schedule_task: "the owner's tasks",
  list_scheduled_tasks: "the owner's tasks",
  update_scheduled_task: "the owner's tasks",
  get_guest_call: "a call the owner let in",
  answer_guest: "a call the owner let in",
  scene_guide: "a manual",
  list_saved_scenes: "the owner's library",
  get_saved_scene: "the owner's library",
  save_scene: "the owner's library",
  delete_saved_scene: "the owner's library",
};

let world: Harness;
let token: string;
let team: Target;
let anna: Target;
/** A message of the owner's in their chat with the bot. */
let note: number;
let tools: string[];

async function press(h: Harness, data: string, from = ALICE) {
  const response = await h.update({
    callback_query: {
      id: "q",
      from: { ...from, is_bot: false },
      data,
      message: { message_id: 77, date: 1, chat: { id: from.id, type: "private" } },
    },
  });
  expect(response.status).toBe(200);
}

const kickedFrom = (h: Harness, chat: typeof TEAM) =>
  h.update({
    my_chat_member: {
      chat,
      from: { ...BOB, is_bot: false },
      date: Math.floor(Date.now() / 1000),
      old_chat_member: { status: "administrator", user: BOT },
      new_chat_member: { status: "kicked", user: BOT },
    },
  });

const lastSent = (h: Harness, chat: number) =>
  (
    h.db.raw
      .query("SELECT MAX(message_id) AS id FROM messages WHERE chat_id = ? AND outgoing = 1")
      .get(chat) as { id: number }
  ).id;

beforeAll(async () => {
  const h = (world = new Harness());
  await h.say(DM, ALICE, "/start");
  token = (await h.connect(ALICE)).access_token;
  note = (await h.say(DM, ALICE, "a note")).message_id as number;
  h.openaiModels = ["gpt-5"];
  h.openaiAudioAnswer = () => Response.json({ text: SECRET });
  await h.say(DM, ALICE, KEY);
  await press(h, "m:oaudio:on");
  await h.addBot(TEAM, ALICE, "administrator");
  h.telegram.files.set("f1", {
    path: "music/f1.mp3",
    bytes: new TextEncoder().encode(SECRET),
  });
  const voice = { file_id: "f1", file_unique_id: "u1", file_size: 8, duration: 1 };
  const theirs = await h.say(TEAM, BOB, `the word is ${SECRET}`, {
    document: { ...voice, file_name: `${SECRET}.mp3`, mime_type: "audio/mpeg" },
  });
  const ok = async (name: string, args: Record<string, unknown>) => {
    const { text, isError } = await h.tool(token, name, args);
    if (isError) throw new Error(`${name}: ${text}`);
    return text;
  };
  await ok("memory", { command: "create", chat: TEAM.id, text: SECRET, if_version: "new" });
  const hash = await h.memoryHash(token, TEAM.id);
  await ok("send_message", { chat: TEAM.id, text: "ours", memory_hash: hash });
  const ours = lastSent(h, TEAM.id);
  await ok("create_scene", { chat: TEAM.id, definition: COUNTER, memory_hash: hash });
  const { id: scene } = h.db.raw.query("SELECT MAX(id) AS id FROM scenes").get() as { id: number };
  await ok("update_scene", { scene, act: { name: "tell" }, memory_hash: hash });
  team = { chat: TEAM.id, theirs: theirs.message_id as number, ours, scene, hash };

  const all = { can_reply: true, can_read_messages: true, can_delete_sent_messages: true };
  await h.businessConnect(ALICE, all);
  const wrote = await h.businessSay(ALICE, ANNA, `Anna says ${SECRET}`);
  await ok("send_as_user", { chat: ANNA.id, text: "from the bot" });
  const sent = lastSent(h, ANNA.id);
  anna = { chat: ANNA.id, theirs: wrote.message_id as number, ours: sent, scene: -1 };

  const { body } = await h.mcp(token, "tools/list");
  tools = (body as { result: { tools: { name: string }[] } }).result.tools.map((t) => t.name);
});
afterAll(() => world.restore());

/** What came of a call: what the model read, and what Telegram was told to do. */
async function call(h: Harness, name: string, args: Args, target: Target) {
  const from = h.telegram.calls.length;
  const { text, isError } = await h.tool(token, name, args(target));
  const did = h.telegram.calls
    .slice(from)
    .filter((c) => !c.method.startsWith("get"))
    .map((c) => ({ method: c.method, there: c.params.chat_id === target.chat }));
  return { text, isError, did };
}

/** Run `check` on each tool, each on a copy of `h`; what it says is wrong, by tool. */
async function each(
  h: Harness,
  table: Record<string, Args>,
  target: Target,
  check: (result: Awaited<ReturnType<typeof call>>) => boolean,
) {
  const wrong: Record<string, unknown> = {};
  for (const [name, args] of Object.entries(table)) {
    const copy = h.fork();
    try {
      const result = await call(copy, name, args, target);
      if (!check(result)) wrong[name] = { ...result, text: result.text.slice(0, 300) };
    } finally {
      copy.restore();
    }
  }
  return wrong;
}

type Result = Awaited<ReturnType<typeof call>>;
const shown = (r: Result) => !r.isError && r.text.includes(SECRET);
const hidden = (r: Result) => !r.text.includes(SECRET) && r.did.length === 0;
const done = (r: Result) => !r.isError && r.did.some((c) => c.there);
const carried = (r: Result) => !r.isError && r.did.length > 0;
const refused = (r: Result) => r.isError && r.did.length === 0;

describe("every tool", () => {
  it("says which chats it reaches", () => {
    const known = [READS, ACTS, PERSONAL, ELSEWHERE].flatMap((table) => Object.keys(table));
    expect([...tools].sort()).toEqual(known.sort());
  });

  it("is shut to an assistant the owner signed out", async () => {
    const h = world.fork();
    try {
      expect((await h.mcp(token, "tools/list")).status).toBe(200);
      const { id } = h.db.raw.query("SELECT id FROM refresh_sessions WHERE revoked = 0").get() as {
        id: string;
      };
      expect(id).toBeTruthy();
      await press(h, "m:outyes");
      const from = h.telegram.calls.length;
      for (const name of tools) {
        const { status, body } = await h.mcp(token, "tools/call", { name, arguments: {} });
        expect({ name, status }).toEqual({ name, status: 401 });
        expect(JSON.stringify(body)).not.toContain(SECRET);
      }
      expect(h.telegram.calls).toHaveLength(from);
    } finally {
      h.restore();
    }
  });
});

describe("a link handed out before", () => {
  const kicked = (h: Harness) => kickedFrom(h, TEAM);
  const ways: [string, (h: Harness) => Promise<unknown>][] = [
    ["the owner signs every assistant out", (h) => press(h, "m:outyes")],
    [
      "the owner signs that one assistant out",
      (h) => {
        const { id } = h.db.raw
          .query("SELECT id FROM refresh_sessions WHERE client_name IS NOT 'OpenAI agents'")
          .get() as {
          id: string;
        };
        return press(h, `m:sx:${id}`);
      },
    ],
    ["the bot is thrown out of the group", kicked],
  ];
  const put = (h: Harness, path: string) =>
    h.fetch(path, {
      method: "PUT",
      headers: { "content-length": "4" },
      body: new Uint8Array([1, 2, 3, 4]),
    });
  const links = async (h: Harness) => {
    const { chat, hash, theirs } = team;
    const path = (text: string) => new URL(/https:\/\/[^\s']+/.exec(text)![0]).pathname;
    const up = { chat, memory_hash: hash, filename: "a.pdf" };
    return {
      upload: path((await h.tool(token, "create_upload_url", up)).text),
      transcribe: path((await h.tool(token, "transcribe_file", { filename: "a.mp3" })).text),
      download: path((await h.tool(token, "get_file", { chat, message_id: theirs })).text),
    };
  };

  it("works while nothing changes", async () => {
    const h = world.fork();
    const { upload, transcribe, download } = await links(h);
    expect((await put(h, upload)).status).toBe(200);
    expect(await (await put(h, transcribe)).text()).toContain(SECRET);
    expect(await (await h.fetch(download)).text()).toBe(SECRET);
    h.restore();
  });

  it("works on when another sign-in ends, or if it is from before links named theirs", async () => {
    const h = world.fork();
    const { upload, transcribe, download } = await links(h);
    const mine = h.db.raw.query("SELECT id FROM refresh_sessions").all() as { id: string }[];
    await h.connect(ALICE, { redirect: "http://127.0.0.1:53682/callback", name: "another" });
    const all = h.db.raw.query("SELECT id FROM refresh_sessions").all() as { id: string }[];
    const other = all.find(({ id }) => !mine.some((m) => m.id === id))!;
    await press(h, `m:sx:${other.id}`);
    expect((await put(h, upload)).status).toBe(200);
    expect((await put(h, transcribe)).status).toBe(200);
    expect(await (await h.fetch(download)).text()).toBe(SECRET);

    const blob = download.split("/").find((part) => part.includes(".") && part.length > 64)!;
    const key = await h.signingKey();
    const { si, ...old } = (await verify<Record<string, unknown>>(key, "file", blob))!;
    expect(si).toBeString();
    const path = download.replace(blob, await sign(key, "file", old, 60));
    await press(h, `m:sx:${si as string}`);
    expect((await h.fetch(download)).status).toBe(403);
    expect(await (await h.fetch(path)).text()).toBe(SECRET);
    h.restore();
  });

  for (const [what, end] of ways) {
    it(`opens nothing once ${what}`, async () => {
      const h = world.fork();
      const { upload, transcribe, download } = await links(h);
      await end(h);
      // Transcribing a file of the assistant's own has nothing to do with a group.
      if (end !== kicked) {
        expect((await put(h, transcribe)).status).toBe(403);
        expect(h.openaiAudio).toEqual([]);
      }
      expect((await put(h, upload)).status).toBeGreaterThanOrEqual(400);
      expect(h.telegram.called("sendDocument")).toEqual([]);
      const response = await h.fetch(download);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain(SECRET);
      h.restore();
    });
  }
});

describe("a group", () => {
  it("is open to the assistant while it is connected", async () => {
    expect(await each(world, READS, team, shown)).toEqual({});
    expect(await each(world, ACTS, team, done)).toEqual({});
    expect(await each(world, CARRIES, team, carried)).toEqual({});
  });

  it("takes nothing more once the owner disconnects it; its history stays readable", async () => {
    const h = world.fork();
    await press(h, `m:rvy:${TEAM.id}`);
    expect(await each(h, ACTS, team, refused)).toEqual({});
    expect(await each(h, READS, team, shown)).toEqual({});
    h.restore();
  });

  it("is shut once the bot is thrown out of it", async () => {
    const h = world.fork();
    await kickedFrom(h, TEAM);
    expect(await each(h, ACTS, team, refused)).toEqual({});
    expect(await each(h, READS, team, hidden)).toEqual({});
    expect(await each(h, CARRIES, team, refused)).toEqual({});
    h.restore();
  });

  it("is shut when someone else added the bot and the owner did not connect it", async () => {
    const h = world.fork();
    const OTHERS = { id: -1009876543210, title: "Bob's chat", type: "supergroup" };
    await h.addBot(OTHERS, BOB, "administrator", { connected: false });
    const said = await h.say(OTHERS, BOB, `the word is ${SECRET}`);
    const message = said.message_id as number;
    const target = { chat: OTHERS.id, theirs: message, ours: message, scene: 999 };
    expect(await each(h, ACTS, target, refused)).toEqual({});
    expect(await each(h, READS, target, hidden)).toEqual({});
    expect(await each(h, CARRIES, target, refused)).toEqual({});
    h.restore();
  });
});

describe("a personal chat", () => {
  /** The same calls by the tools for groups: those post as the bot, which is not in that chat. */
  const asBot = Object.fromEntries(
    Object.entries(ACTS).filter(([name]) => name !== "update_scene"),
  );
  const tables = Object.entries(PERSONAL);
  const allow = (h: Harness, rights: Record<string, boolean>, enabled = true) =>
    h.businessConnect(ALICE, rights, enabled);

  for (const [name, { right, args }] of tables) {
    it(`lets ${name} through with its right, and not with every other one`, async () => {
      const h = world.fork();
      await allow(h, { [right]: true });
      expect(await each(h, { [name]: args }, anna, (r) => !r.isError)).toEqual({});
      const others = Object.fromEntries(tables.map(([, t]) => [t.right, t.right !== right]));
      await allow(h, others);
      const from = h.telegram.calls.length;
      expect(await each(h, { [name]: args }, anna, refused)).toEqual({});
      expect(h.telegram.calls).toHaveLength(from);
      h.restore();
    });
  }

  it("is not a place the bot posts to as itself, nor carries things out of", async () => {
    expect(await each(world, CARRIES, anna, refused)).toEqual({});
    expect(await each(world, asBot, anna, refused)).toEqual({});
  });

  it("is shut once the owner disconnects it in Telegram", async () => {
    const h = world.fork();
    const reads = {
      search_messages: READS.search_messages,
      get_recent_messages: READS.get_recent_messages,
      get_message: READS.get_message,
    };
    expect(await each(h, reads, anna, shown)).toEqual({});
    await allow(h, {}, false);
    expect(await each(h, reads, anna, hidden)).toEqual({});
    const acts = Object.fromEntries(tables.map(([name, t]) => [name, t.args]));
    expect(await each(h, acts, anna, refused)).toEqual({});
    h.restore();
  });
});

describe("the owner's tasks", () => {
  const task = { title: "Digest", brief: "News.", cron: "0 9 * * *" };
  const calls = (h: Harness, session: string) => [
    h.tool(token, "schedule_task", { ...task, session }),
    h.tool(token, "list_scheduled_tasks", { session }),
  ];

  it("are open to a session the owner started, and not to one another member did", async () => {
    const h = world.fork();
    await press(h, "m:ap:openai");
    await press(h, `m:gc:${TEAM.id}`);
    await press(h, `m:goy:${TEAM.id}`);
    const started = (by: number) =>
      (
        h.db.raw
          .query("SELECT session_id AS id FROM fires WHERE by_other = ? AND session_id NOT NULL")
          .get(by) as { id: string } | null
      )?.id;
    await h.say(DM, ALICE, `trig_01F9YA8ci7HHDqR8LkjEAqLv sk-ant-oat01-${"A".repeat(40)}`);
    await press(h, "m:ap:claude");
    h.fireAnswer = () => Response.json({ claude_code_session_id: "cse_01Mine00000000000001" });
    await h.say(DM, ALICE, "what is new?");
    h.fireAnswer = () => Response.json({ claude_code_session_id: "cse_01Bobs00000000000001" });
    await h.say(TEAM, BOB, "@test_mcp_bot set a task for me");
    const [mine, bobs] = [started(0)!, started(1)!];
    expect(mine).toContain("01Mine");
    expect(bobs).toContain("01Bobs");
    for (const result of await Promise.all(calls(h, mine))) expect(result.isError).toBe(false);
    for (const result of await Promise.all(calls(h, bobs))) {
      expect(result.isError).toBe(true);
      expect(result.text).not.toContain("Digest");
    }
    h.restore();
  });
});
