import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { Harness, ORIGIN, TgError } from "./harness";

const ALICE = { id: 111, first_name: "Alice", username: "alice", language_code: "en" };
const BOB = { id: 222, first_name: "Bob", username: "bob" };
const dm = (user: { id: number }) => ({ id: user.id, type: "private" });
const TEAM = { id: -1001234567890, title: "Team chat", type: "supergroup" };

type Button = { text: string; callback_data?: string; url?: string };
type Reply = { method: string; text: string; reply_markup?: Record<string, unknown> };

let h: Harness;
beforeEach(async () => {
  h = new Harness();
  await h.ensureSchema();
});
afterEach(() => h.restore());

function buttons(markup: unknown): Button[] {
  return ((markup as { inline_keyboard?: Button[][] } | undefined)?.inline_keyboard ?? []).flat();
}

/** Press a menu button on message 77 in the user's private chat. */
async function press(user: { id: number }, data: string, id = "q1") {
  await h.update({
    callback_query: {
      id,
      from: { ...user, is_bot: false, first_name: "X" },
      data,
      message: { message_id: 77, date: 1, chat: dm(user) },
    },
  });
  return h.telegram.called("editMessageText").at(-1)?.params;
}

describe("menu", () => {
  it("/start before the owner signed an assistant in offers only how to connect", async () => {
    h.restore();
    h = new Harness({ OWNER_USER_ID: String(ALICE.id) });
    const reply = (await h.say(dm(ALICE), ALICE, "/start"))._reply as Reply;
    expect(reply.method).toBe("sendMessage");
    expect(reply.text).toContain("<code>111</code>");
    expect(reply.text).not.toContain(ORIGIN);
    const data = buttons(reply.reply_markup).map((b) => b.callback_data);
    expect(data).toEqual(["m:help"]);
  });

  it("/start after signing in shows the main menu as inline buttons", async () => {
    h.markConnected(ALICE);
    const reply = (await h.say(dm(ALICE), ALICE, "/start"))._reply as Reply;
    const data = buttons(reply.reply_markup).map((b) => b.callback_data);
    expect(data).toEqual(["m:as", "m:groups", "m:st", "m:mem", "m:scn", "m:si", "m:help"]);
    expect(reply.reply_markup).not.toHaveProperty("keyboard");
  });

  it("walks from the group list to a group and revokes it there", async () => {
    await h.addBot(TEAM, ALICE);
    const list = await press(ALICE, "m:groups");
    expect(list!.message_id).toBe(77);
    expect(buttons(list!.reply_markup)).toContainEqual({
      text: "Team chat",
      callback_data: `m:g:${TEAM.id}`,
    });

    const group = await press(ALICE, `m:g:${TEAM.id}`, "q2");
    expect(String(group!.text)).toContain("Team chat");
    const data = buttons(group!.reply_markup).map((b) => b.callback_data);
    expect(data).toEqual([`m:gc:${TEAM.id}`, `m:mv:${TEAM.id}`, `m:rv:${TEAM.id}`, "m:groups"]);

    // Leaving asks first.
    const ask = await press(ALICE, `m:rv:${TEAM.id}`, "q3");
    expect(String(ask!.text)).toContain("Team chat");
    expect(buttons(ask!.reply_markup).map((b) => b.callback_data)).toEqual([
      `m:rvy:${TEAM.id}`,
      `m:g:${TEAM.id}`,
    ]);
    expect(h.telegram.called("leaveChat")).toHaveLength(0);

    const after = await press(ALICE, `m:rvy:${TEAM.id}`, "q4");
    expect(JSON.stringify(after)).not.toContain("Team chat");
    // The bot left and the grant is marked; the history stays until retention.
    expect(h.telegram.called("leaveChat")).toHaveLength(1);
    const grant = h.db.raw.query("SELECT left_at FROM grants").get() as { left_at: number | null };
    expect(grant.left_at).not.toBeNull();
  });

  it("pages more than ten chats", async () => {
    for (let i = 0; i < 12; i++) {
      await h.addBot({ ...TEAM, id: TEAM.id - i, title: `Chat ${i}` }, ALICE);
    }
    const chats = (screen: Awaited<ReturnType<typeof press>>) =>
      buttons(screen!.reply_markup).filter((b) => b.callback_data?.startsWith("m:g:"));
    const turns = (screen: Awaited<ReturnType<typeof press>>) =>
      buttons(screen!.reply_markup)
        .map((b) => b.callback_data)
        .filter((data) => data?.startsWith("m:groups"));
    const first = await press(ALICE, "m:groups");
    expect(String(first!.text)).toContain("page 1 of 2");
    expect(chats(first)).toHaveLength(10);
    expect(turns(first)).toEqual(["m:groups:1"]);
    // A page past the end shows the last one.
    const last = await press(ALICE, "m:groups:9", "q2");
    expect(chats(last)).toHaveLength(2);
    expect(turns(last)).toEqual(["m:groups:0"]);
  });

  it("the groups screen switches what happens when someone else adds the bot", async () => {
    h.markConnected(ALICE);
    const policy = () =>
      (h.db.raw.query("SELECT stranger_adds FROM owner").get() as { stranger_adds: string })
        .stranger_adds;
    const first = await press(ALICE, "m:groups");
    const toggle = buttons(first!.reply_markup).find((b) => b.callback_data === "m:sa");
    expect(toggle!.text).toContain("tell me");
    expect(policy()).toBe("notify");

    const second = await press(ALICE, "m:sa", "q2");
    expect(policy()).toBe("leave");
    expect(buttons(second!.reply_markup).find((b) => b.callback_data === "m:sa")!.text).toContain(
      "leave silently",
    );
    await press(ALICE, "m:sa", "q3");
    expect(policy()).toBe("notify");
  });

  it("nobody but the owner switches that policy", async () => {
    h.markConnected(ALICE);
    await press(BOB, "m:sa");
    expect(
      (h.db.raw.query("SELECT stranger_adds FROM owner").get() as { stranger_adds: string })
        .stranger_adds,
    ).toBe("notify");
  });

  it("the chats screen links to adding the bot, from an old message's m:add too", async () => {
    h.markConnected(ALICE);
    const screen = await press(ALICE, "m:add");
    expect(screen).toEqual(await press(ALICE, "m:groups", "q2"));
    const link = buttons(screen!.reply_markup).find((b) => b.url);
    expect(link!.url).toBe("https://t.me/test_mcp_bot?startgroup=connect");
    expect(String(screen!.text)).toContain("/connect@test_mcp_bot");
  });

  it("personal chats have a screen of their own: how to connect them, or what is allowed", async () => {
    h.markConnected(ALICE);
    const off = await press(ALICE, "m:groups");
    expect(buttons(off!.reply_markup).map((b) => b.text)).toContain(
      "🔗 Personal chats: not connected",
    );
    expect(String((await press(ALICE, "m:personal", "q2"))!.text)).toContain("Add me in Telegram");
    await h.businessConnect(ALICE, { can_reply: true });
    const on = await press(ALICE, "m:groups", "q3");
    expect(buttons(on!.reply_markup).map((b) => b.text)).toContain("🔗 Personal chats: connected");
    const screen = String((await press(ALICE, "m:personal", "q4"))!.text);
    expect(screen).toContain("✅ reply on your behalf");
    expect(screen).toContain("🚫 mark messages as read");
  });

  it("shows nothing to someone else and lets them revoke nothing", async () => {
    await h.addBot(TEAM, ALICE);
    expect(await press(BOB, `m:g:${TEAM.id}`)).toBeUndefined();
    await press(BOB, `m:rvy:${TEAM.id}`, "q2");
    const grants = h.db.raw.query("SELECT COUNT(*) AS n FROM grants").get() as { n: number };
    expect(grants.n).toBe(1);
  });

  it("ignores menu presses on messages outside the presser's private chat", async () => {
    h.markConnected(ALICE);
    for (const chat of [TEAM, dm(BOB)]) {
      await h.update({
        callback_query: {
          id: "x",
          from: { ...ALICE, is_bot: false },
          data: "m:groups",
          message: { message_id: 5, date: 1, chat },
        },
      });
    }
    expect(h.telegram.called("editMessageText")).toHaveLength(0);
  });

  it("refuses presses from users who may not use the bot", async () => {
    h.restore();
    h = new Harness({ ALLOWED_USER_IDS: String(ALICE.id) });
    await h.ensureSchema();
    await press(BOB, "m:groups");
    expect(h.telegram.called("editMessageText")).toHaveLength(0);
    const answer = h.telegram.called("answerCallbackQuery");
    expect(answer).toHaveLength(0); // answered in the webhook reply, not by a call
  });

  it("ignores 'message is not modified' and resends the menu when the edit fails otherwise", async () => {
    h.markConnected(ALICE);
    h.telegram.handlers.set("editMessageText", () => {
      throw new TgError(400, "Bad Request: message is not modified");
    });
    await press(ALICE, "m:help");
    expect(h.telegram.called("sendMessage")).toHaveLength(0);

    h.telegram.handlers.set("editMessageText", () => {
      throw new TgError(400, "Bad Request: message to edit not found");
    });
    await press(ALICE, "m:help", "q2");
    const sent = h.telegram.called("sendMessage").at(-1)!;
    expect(sent.params.chat_id).toBe(ALICE.id);
    expect(buttons(sent.params.reply_markup).map((b) => b.callback_data)).toContain("m:main");
  });

  it("/connect in the private chat points to the group instead of a picker", async () => {
    h.markConnected(ALICE);
    const reply = (await h.say(dm(ALICE), ALICE, "/connect"))._reply as Reply;
    expect(reply.reply_markup).not.toHaveProperty("keyboard");
    expect(buttons(reply.reply_markup).find((b) => b.url)!.url).toContain("startgroup");
  });

  it("answers a stale group-picker keyboard by removing it", async () => {
    h.markConnected(ALICE);
    const reply = (
      await h.say(dm(ALICE), ALICE, "", { chat_shared: { request_id: 1, chat_id: TEAM.id } })
    )._reply as Reply;
    expect(reply.reply_markup).toEqual({ remove_keyboard: true });
    const grants = h.db.raw.query("SELECT COUNT(*) AS n FROM grants").get() as { n: number };
    expect(grants.n).toBe(0);
  });
});

describe("bot commands", () => {
  it("registers only /start in private chats and none in groups", async () => {
    await h.fetch("/", { headers: { accept: "text/html" } });
    const set = h.telegram.called("setMyCommands");
    expect(set.length).toBeGreaterThan(0);
    for (const call of set) {
      expect((call.params.commands as { command: string }[]).map((c) => c.command)).toEqual([
        "start",
      ]);
    }
    const removed = h.telegram.called("deleteMyCommands");
    expect(removed.map((c) => c.params.scope)).toEqual([{ type: "all_group_chats" }]);
  });
});

describe("leaving a group", () => {
  it("keeps the group when a member leaves, the owner included", async () => {
    await h.addBot(TEAM, ALICE);
    for (const user of [BOB, ALICE]) {
      await h.say(TEAM, user, "", {
        left_chat_member: { id: user.id, is_bot: false, first_name: user.first_name },
      });
    }
    const grants = h.db.raw.query("SELECT chat_id FROM grants").all() as { chat_id: number }[];
    expect(grants.map((g) => g.chat_id)).toEqual([TEAM.id]);
  });

  it("ignores the service message about the bot itself", async () => {
    await h.addBot(TEAM, ALICE);
    await h.say(TEAM, ALICE, "", {
      left_chat_member: { id: 123456, is_bot: true, first_name: "Test" },
    });
    const grants = h.db.raw.query("SELECT COUNT(*) AS n FROM grants").get() as { n: number };
    expect(grants.n).toBe(1);
  });
});

describe("the others' hourly limit", () => {
  const TRIGGER = "trig_01F9YA8ci7HHDqR8LkjEAqLv";
  const TOKEN = `sk-ant-oat01-${"A".repeat(40)}`;
  const limit = () =>
    (
      h.db.raw.query("SELECT others_limit FROM claude_chats WHERE chat_id = ?").get(TEAM.id) as {
        others_limit: number;
      }
    ).others_limit;

  beforeEach(async () => {
    await h.addBot(TEAM, ALICE);
    h.db.raw
      .query("INSERT INTO claude_chats (chat_id, others, others_limit, since) VALUES (?, 1, 20, 1)")
      .run(TEAM.id);
  });

  /** Open the picker, press "Other number", and return the prompt's message id. */
  async function askNumber(): Promise<number> {
    await press(ALICE, `m:gl:${TEAM.id}`);
    await press(ALICE, `m:gk:${TEAM.id}`, "q2");
    const prompt = h.telegram.called("sendMessage").at(-1)!;
    expect(prompt.params.reply_markup).toMatchObject({ force_reply: true });
    expect(String(prompt.params.text)).toContain("1 to 500");
    return promptId();
  }

  /** The bot's pending prompt for a number, by its message id. */
  const promptId = () =>
    Number(
      (
        h.db.raw.query("SELECT value FROM meta WHERE key = ?").get("limit_prompt") as {
          value: string;
        }
      ).value
        .split(":")
        .at(-1),
    );

  /** Reply to the bot's message `id` in the private chat. */
  const answer = (id: number, text: string) =>
    h.say(dm(ALICE), ALICE, text, {
      reply_to_message: {
        message_id: id,
        date: 1,
        chat: dm(ALICE),
        from: { id: 123456, is_bot: true, first_name: "Test" },
        text: "Send a number",
      },
    });

  it("opens the picker instead of cycling", async () => {
    const screen = await press(ALICE, `m:gl:${TEAM.id}`);
    expect(limit()).toBe(20);
    const shown = buttons(screen!.reply_markup);
    expect(shown.map((b) => b.callback_data)).toEqual([
      `m:gn:${TEAM.id}:5`,
      `m:gn:${TEAM.id}:20`,
      `m:gn:${TEAM.id}:50`,
      `m:gn:${TEAM.id}:100`,
      `m:gk:${TEAM.id}`,
      `m:g:${TEAM.id}`,
    ]);
    expect(shown[1].text).toContain("✓");
  });

  it("sets a preset", async () => {
    const screen = await press(ALICE, `m:gn:${TEAM.id}:100`);
    expect(limit()).toBe(100);
    expect(String(screen!.text)).toContain("up to 100 times an hour");
    await press(ALICE, `m:gn:${TEAM.id}:7`, "q2");
    expect(limit()).toBe(100);
    await press(BOB, `m:gn:${TEAM.id}:5`, "q3");
    expect(limit()).toBe(100);
  });

  it("takes a typed number", async () => {
    const prompt = await askNumber();
    const reply = (await answer(prompt, "137"))._reply as Reply;
    expect(limit()).toBe(137);
    expect(reply.text).toContain("up to 137 times an hour");
    // The prompt is used up: another number to it changes nothing.
    await answer(prompt, "9");
    expect(limit()).toBe(137);
  });

  it('refuses 0, 501 and "many"', async () => {
    let prompt = await askNumber();
    for (const typed of ["0", "501", "many", "12.5"]) {
      await answer(prompt, typed);
      const refusal = h.telegram.called("sendMessage").at(-1)!.params;
      expect(refusal.text).toBe("A number from 1 to 500, please.");
      expect(refusal.reply_markup).toMatchObject({ force_reply: true });
      // The refusal asks again: the prompt stays pending, as that message.
      prompt = promptId();
      expect(limit()).toBe(20);
    }
    await answer(prompt, "3");
    expect(limit()).toBe(3);
  });

  it("a typed number starts no session", async () => {
    h.fires.length = 0;
    await h.say(dm(ALICE), ALICE, "/start");
    await h.connect(ALICE);
    await h.say(dm(ALICE), ALICE, `${TRIGGER} ${TOKEN}`);
    h.fires.length = 0;
    const prompt = await askNumber();
    await answer(prompt, "42");
    expect(limit()).toBe(42);
    expect(h.fires).toHaveLength(0);
  });
});
