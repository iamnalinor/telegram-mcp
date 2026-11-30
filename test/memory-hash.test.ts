import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { memoryHash } from "../src/format";
import { Harness } from "./harness";

const ALICE = { id: 111, first_name: "Alice", username: "alice", language_code: "en" };
const dm = (user: { id: number }) => ({ id: user.id, type: "private" });
const TEAM = { id: -1001234567890, title: "Team chat", type: "supergroup" };
const ELSEWHERE = { id: -1005550001111, title: "Friends", type: "supergroup" };
const TRIGGER = "trig_01F9YA8ci7HHDqR8LkjEAqLv";
const TOKEN = `sk-ant-oat01-${"A".repeat(40)}`;

let h: Harness;
let alice: string;
beforeEach(async () => {
  h = new Harness();
  await h.say(dm(ALICE), ALICE, "/start");
  alice = (await h.connect(ALICE)).access_token;
  await h.addBot(TEAM, ALICE);
});
afterEach(() => h.restore());

const write = async (chat: string | number, text: string) => {
  const view = (await h.tool(alice, "memory", { command: "view", chat })).text;
  const match = (chat === "general" ? /general version (\w+)/ : /chat version (\w+)/).exec(view);
  const result = await h.tool(alice, "memory", {
    command: "create",
    chat,
    text,
    if_version: match![1],
  });
  expect(result.isError).toBe(false);
};
const sends = () => h.telegram.called("sendMessage").length;

describe("memoryHash", () => {
  it("tells apart documents that differ only in where the boundary falls", async () => {
    expect(await memoryHash("A\0B", "C")).not.toBe(await memoryHash("A", "B\0C"));
    expect(await memoryHash(null, "")).toBeNull();
    expect(await memoryHash("x", null)).toMatch(/^[0-9a-f]{12}$/);
  });
});

describe("memory_hash gate", () => {
  it("is not printed for a ranged view, only for the full one", async () => {
    await write("me", "one\ntwo\nthree");
    const full = (await h.tool(alice, "memory", { command: "view", chat: "me" })).text;
    expect(full).toMatch(/memory_hash [0-9a-f]{12}/);
    const ranged = (
      await h.tool(alice, "memory", { command: "view", chat: "me", view_range: [2, 3] })
    ).text;
    expect(ranged).not.toMatch(/memory_hash [0-9a-f]{12}/);
    expect(ranged).toContain("memory_hash: view without view_range to get it");
    expect(ranged).toContain("chat version");
    await write("general", "g1\ng2");
    const general = (
      await h.tool(alice, "memory", { command: "view", chat: "general", view_range: [1, 1] })
    ).text;
    expect(general).not.toMatch(/memory_hash [0-9a-f]{12}/);
    expect(general).toContain("view without view_range");
  });

  it("refuses without a token, shows both documents and the hash, and sends nothing", async () => {
    await write("general", "Rule for all");
    await write("me", "About the private chat");
    const before = sends();
    const refused = await h.tool(alice, "send_message", { text: "hi" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Nothing was done");
    expect(refused.text).toContain("memory_hash is missing");
    expect(refused.text).toContain("Rule for all");
    expect(refused.text).toContain("About the private chat");
    const hash = (await h.memoryHash(alice))!;
    expect(refused.text).toContain(`memory_hash ${hash}`);
    expect(sends()).toBe(before);
  });

  it("shows exactly what memory view shows", async () => {
    await write("me", "Mine");
    const refused = await h.tool(alice, "send_message", { text: "hi" });
    const view = (await h.tool(alice, "memory", { command: "view", chat: "me" })).text;
    // The fence tag is random each time.
    const untag = (text: string) => text.replace(/tg-[^>]+/g, "tg-x");
    expect(untag(refused.text)).toContain(untag(view));
  });

  it("sends with the right token", async () => {
    await write("me", "Mine");
    const memory_hash = await h.memoryHash(alice);
    const before = sends();
    const sent = await h.tool(alice, "send_message", { text: "hi", memory_hash });
    expect(sent.isError).toBe(false);
    expect(sends()).toBe(before + 1);
  });

  it("needs no token while the chat and general are both empty", async () => {
    expect(await h.memoryHash(alice)).toBeUndefined();
    expect((await h.tool(alice, "send_message", { text: "hi" })).isError).toBe(false);
    expect(
      (await h.tool(alice, "send_message", { text: "hi", memory_hash: "stale" })).isError,
    ).toBe(false);
  });

  it("refuses a token made stale by a memory write, with the new one", async () => {
    await write("me", "v1");
    const old = await h.memoryHash(alice);
    await write("me", "v2");
    const before = sends();
    const refused = await h.tool(alice, "send_message", { text: "hi", memory_hash: old });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("memory_hash is stale");
    expect(refused.text).toContain("v2");
    expect(refused.text).toContain(`memory_hash ${await h.memoryHash(alice)}`);
    expect(sends()).toBe(before);
  });

  it("applies general rules to a chat without a document, with the hash list_chats shows", async () => {
    await write("general", "Rule for all");
    const refused = await h.tool(alice, "send_message", { chat: TEAM.id, text: "hi" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Rule for all");
    expect(refused.text).toContain('Chat "Team chat"');
    const list = (await h.tool(alice, "list_chats", {})).text;
    const shared = /memory_hash ([0-9a-f]{12})/.exec(list)![1];
    const sent = await h.tool(alice, "send_message", {
      chat: TEAM.id,
      text: "hi",
      memory_hash: shared,
    });
    expect(sent.isError).toBe(false);
  });

  it("does not take one chat's token for another chat that has its own document", async () => {
    await write("general", "Rule for all");
    const shared = (await h.memoryHash(alice, TEAM.id))!;
    await write(TEAM.id, "Team only");
    const refused = await h.tool(alice, "send_message", {
      chat: TEAM.id,
      text: "hi",
      memory_hash: shared,
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Team only");
  });

  it("gates edit_message, react, send_file and create_scene", async () => {
    const first = await h.tool(alice, "send_message", { text: "first" });
    const id = Number(/#(\d+)/.exec(first.text)![1]);
    await write("me", "Mine");
    const before = h.telegram.calls.length;
    const refusals = [
      await h.tool(alice, "edit_message", { message_id: id, text: "x" }),
      await h.tool(alice, "react", { message_id: id, emoji: "👍" }),
      await h.tool(alice, "send_file", { filename: "a.txt", text: "x" }),
      await h.tool(alice, "create_scene", {
        definition: { title: "T", state: {}, view: { text: "x" }, rules: [] },
      }),
      await h.tool(alice, "delete_message", { message_id: id }),
      await h.tool(alice, "pin_message", { message_id: id }),
      await h.tool(alice, "create_upload_url", { filename: "a.txt" }),
      await h.tool(alice, "send_draft", { text: "x" }),
    ];
    for (const refused of refusals) {
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("memory_hash is missing");
    }
    expect(h.telegram.calls.length).toBe(before);
    const memory_hash = await h.memoryHash(alice);
    expect(
      (await h.tool(alice, "react", { message_id: id, emoji: "👍", memory_hash })).isError,
    ).toBe(false);
  });

  it("gates the destination of forward_message, not the source", async () => {
    const sent = await h.tool(alice, "send_message", { chat: TEAM.id, text: "note" });
    const id = Number(/#(\d+)/.exec(sent.text)![1]);
    await write("me", "Mine");
    const refused = await h.tool(alice, "forward_message", {
      message_id: id,
      from_chat: TEAM.id,
      to_chat: "me",
    });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Mine");
    // The source chat has no memory and general is empty: copying into it needs no token.
    h.telegram.handlers.set("copyMessage", () => ({ message_id: 900 }));
    const ok = await h.tool(alice, "forward_message", {
      message_id: id,
      from_chat: TEAM.id,
      to_chat: TEAM.id,
    });
    expect(ok.isError).toBe(false);
  });

  it("forwards from a group the bot has left: a source is only read", async () => {
    const sent = await h.tool(alice, "send_message", { chat: TEAM.id, text: "note" });
    const id = Number(/#(\d+)/.exec(sent.text)![1]);
    h.db.raw.exec("UPDATE grants SET left_at = CAST(strftime('%s', 'now') AS INTEGER)");
    const refused = await h.tool(alice, "send_message", { chat: TEAM.id, text: "again" });
    expect(refused.isError).toBe(true);
    h.telegram.handlers.set("copyMessage", () => ({ message_id: 901 }));
    const ok = await h.tool(alice, "forward_message", {
      message_id: id,
      from_chat: TEAM.id,
      to_chat: "me",
    });
    expect(ok.isError).toBe(false);
  });

  it("gates update_scene by the chat the scene runs in", async () => {
    const created = await h.tool(alice, "create_scene", {
      chat: TEAM.id,
      definition: { title: "T", state: { n: 0 }, view: { text: "n" }, rules: [] },
    });
    const scene = Number(/Scene (\d+)/.exec(created.text)![1]);
    await write(TEAM.id, "Team only");
    const refused = await h.tool(alice, "update_scene", { scene, state: { n: 1 } });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Team only");
    const memory_hash = await h.memoryHash(alice, TEAM.id);
    expect(
      (await h.tool(alice, "update_scene", { scene, state: { n: 1 }, memory_hash })).isError,
    ).toBe(false);
  });

  it("gates answer_guest by the general rules, a guest chat having no document of its own", async () => {
    await h.say(dm(ALICE), ALICE, `${TRIGGER} ${TOKEN}`);
    h.telegram.handlers.set("answerGuestQuery", () => ({ inline_message_id: "inline-1" }));
    await h.update({
      guest_message: {
        message_id: 5001,
        date: Math.floor(Date.now() / 1000),
        chat: ELSEWHERE,
        from: { ...ALICE, is_bot: false },
        text: "@test_mcp_bot hi",
        guest_query_id: "gq-1",
      },
    });
    await write("general", "Rule for all");
    const refused = await h.tool(alice, "answer_guest", { call: 1, text: "hello" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Rule for all");
    expect(h.telegram.called("editMessageText").length).toBe(0);
    const memory_hash = await h.memoryHash(alice, TEAM.id);
    const ok = await h.tool(alice, "answer_guest", { call: 1, text: "hello", memory_hash });
    expect(ok.isError).toBe(false);
  });

  it("leaves reads, waits and the memory tool free of the gate", async () => {
    await write("general", "Rule for all");
    expect((await h.tool(alice, "list_chats", {})).isError).toBe(false);
    expect((await h.tool(alice, "get_recent_messages", {})).isError).toBe(false);
    expect((await h.tool(alice, "send_chat_action", {})).isError).toBe(false);
    expect((await h.tool(alice, "memory", { command: "view", chat: "me" })).isError).toBe(false);
  });
});
