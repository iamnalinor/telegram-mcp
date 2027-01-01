import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { nowSeconds } from "../src/crypto";
import worker from "../src/index";
import { ASSISTANT_SCHEDULE_CRON, nextScheduledTime } from "../src/schedules";
import { Store } from "../src/store";
import { Harness } from "./harness";

const OWNER = { id: 111, first_name: "Alice", language_code: "en", is_bot: false };
const DM = { id: OWNER.id, type: "private" };
const BOT = { id: 123456, is_bot: true, first_name: "Test" };
const KEY = `sk-proj-${"a".repeat(48)}`;
const ROUTINE = `trig_01F9YA8ci7HHDqR8LkjEAqLv sk-ant-oat01-${"A".repeat(40)}`;
const TASK = {
  title: "Daily digest",
  brief: "Summarize yesterday's SQLite news in a short message to me.",
  cron: "0 9 * * *",
  timezone: "Europe/Moscow",
};

let h: Harness;
let store: Store;
let menuPress = 0;
beforeEach(async () => {
  h = new Harness();
  await h.say(DM, OWNER, "/start");
  await h.connect(OWNER);
  store = new Store(h.env.DB);
});
afterEach(() => h.restore());

function menuUpdate(data: string) {
  const id = ++menuPress;
  return {
    update_id: 100_000 + id,
    callback_query: {
      id: String(id),
      from: OWNER,
      data,
      message: { message_id: 77, date: 1, chat: DM },
    },
  };
}

async function press(data: string) {
  const response = await h.update(menuUpdate(data));
  expect(response.status).toBe(200);
  return h.telegram.called("editMessageText").at(-1)?.params;
}

async function answerEditor(
  body: string,
  prompt = String(h.telegram.called("sendMessage").at(-1)?.params.text),
) {
  const reply = await h.say(DM, OWNER, body, {
    reply_to_message: {
      from: BOT,
      chat: DM,
      message_id: 1000,
      date: 1,
      text: prompt.replace(/<[^>]+>/g, ""),
    },
  });
  return { ...(reply._reply as { text: string; reply_markup: unknown }), message: reply };
}

const sweep = () =>
  worker.scheduled(
    {
      cron: ASSISTANT_SCHEDULE_CRON,
      scheduledTime: Date.now(),
      noRetry() {},
    },
    h.env,
  );

function openAIStarts() {
  return h.openai.filter((call) => call.url.endsWith("/v1/agents/sessions"));
}

describe("assistant schedules", () => {
  it("calculates wall-clock recurrence across daylight-saving changes", () => {
    const from = (value: string) => Date.parse(value) / 1000;
    expect(nextScheduledTime("0 9 * * *", "America/New_York", from("2026-03-07T14:00:00Z"))).toBe(
      from("2026-03-08T13:00:00Z"),
    );
    expect(() => nextScheduledTime("0 9 * * *", "wrong/zone", 0)).toThrow();
    expect(() => nextScheduledTime("0 0 9 * * *", "UTC", 0)).toThrow();
  });

  it("takes Claude's tasks: at once from the owner's session, paused from one it does not know", async () => {
    await h.say(DM, OWNER, ROUTINE);
    await press("m:ap:claude");
    const { access_token: claude } = await h.connect(OWNER);
    await h.say(DM, OWNER, "every day at 9 send me the news");
    const { session_id: session } = h.db.raw
      .query("SELECT session_id FROM fires WHERE status = 'started'")
      .get() as { session_id: string };
    const own = await h.tool(claude, "schedule_task", { ...TASK, session });
    expect(own.text).toContain("scheduled. Next run");
    const [task] = await store.listScheduledTasks();

    // A run of it may not schedule more. (The harness gives every start one id: forget the chat's.)
    h.db.raw.exec("DELETE FROM agent_sessions");
    await store.setScheduledTaskNext(task.id, nowSeconds() - 1);
    await sweep();
    expect((await store.scheduledTask(task.id))?.last_result).toBe(session);
    expect((await h.tool(claude, "schedule_task", { ...TASK, session })).text).toContain(
      "cannot create another schedule",
    );
    h.db.raw.exec("DELETE FROM agent_sessions");

    const unknown = await h.tool(claude, "schedule_task", { ...TASK, title: "From the app" });
    expect(unknown.text).toContain("paused");
    expect(h.telegram.called("sendMessage").at(-1)?.params.text).toContain("until you turn it on");
    const waiting = (await store.listScheduledTasks()).find((t) => t.title === "From the app")!;
    expect(waiting.next_at).toBeNull();
    await press(`m:st:resume:${waiting.id}`);
    expect((await store.scheduledTask(waiting.id))?.next_at).toBeGreaterThan(nowSeconds());

    h.db.raw.query("UPDATE fires SET by_other = 1 WHERE session_id = ?").run(session);
    const other = await h.tool(claude, "schedule_task", { ...TASK, title: "Theirs", session });
    expect(other.text).toContain("Only a session acting for the Telegram owner");
  });

  it("creates, pauses, edits, resumes and deletes from Telegram", async () => {
    const main = await press("m:main");
    const markup = main?.reply_markup as { inline_keyboard: { callback_data: string }[][] };
    expect(markup.inline_keyboard.flat().map((button) => button.callback_data)).toContain("m:st");
    await press("m:st:add");
    const start = await answerEditor("/start");
    expect(JSON.stringify(start.reply_markup)).toContain("m:as");
    const invalid = await answerEditor("an invalid reply");
    expect(invalid.text).toContain("Check the format");
    expect(invalid.reply_markup).toEqual({ force_reply: true });
    const creation = await answerEditor(
      `${TASK.title}\n${TASK.cron}\n${TASK.timezone}\n${TASK.brief}`,
      invalid.text,
    );
    expect(creation.text).toBe("Scheduled task saved.");
    const [created] = await store.listScheduledTasks();
    expect(created).toMatchObject(TASK);
    await press(`m:st:pause:${created.id}`);
    expect((await store.scheduledTask(created.id))?.next_at).toBeNull();
    await press(`m:st:edit:${created.id}`);
    const firstEdit = await answerEditor("New title\n30 12 * * *\nUTC\nA complete brief.");
    expect(firstEdit.text).toBe("Scheduled task saved.");
    expect(await store.scheduledTask(created.id)).toMatchObject({
      title: "New title",
      next_at: null,
    });
    await press(`m:st:resume:${created.id}`);
    expect((await store.scheduledTask(created.id))?.next_at).toBeGreaterThan(nowSeconds());
    await press(`m:st:edit:${created.id}`);
    await answerEditor("Later title\n30 12 * * *\nUTC\nA complete brief.");
    await h.update({ message: firstEdit.message });
    expect((await store.scheduledTask(created.id))?.title).toBe("Later title");
    await press(`m:st:del:${created.id}`);
    expect(await store.scheduledTask(created.id)).not.toBeNull();
    await press(`m:st:confirm:${created.id}`);
    expect(await store.scheduledTask(created.id)).toBeNull();
    await h.update({ message: creation.message });
    expect(await store.scheduledTask(created.id)).toBeNull();
  });

  it("runs the latest still-due occurrence when the scheduler wakes after an outage", async () => {
    await h.say(DM, OWNER, ROUTINE);
    await press("m:ap:claude");
    await press("m:st:add");
    await answerEditor("Frequent task\n* * * * *\nUTC\nSend the current weather.");
    const [task] = await store.listScheduledTasks();
    const minute = Math.floor(nowSeconds() / 60) * 60;
    await store.setScheduledTaskNext(task.id, minute - 600);
    const before = h.fires.length;
    const clock = spyOn(Date, "now").mockReturnValue(minute * 1000);
    try {
      await sweep();
    } finally {
      clock.mockRestore();
    }
    expect(h.fires).toHaveLength(before + 1);
    expect(await store.scheduledTask(task.id)).toMatchObject({
      last_at: minute,
      next_at: minute + 60,
    });
  });

  it("explains an expired editor without saving its reply", async () => {
    await press("m:st:add");
    const now = Date.now();
    const clock = spyOn(Date, "now").mockReturnValue(now + 3_601_000);
    try {
      const result = await answerEditor(
        `${TASK.title}\n${TASK.cron}\n${TASK.timezone}\n${TASK.brief}`,
      );
      expect(result.text).toContain("editor has expired");
      expect(await store.listScheduledTasks()).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  it("records the successful Claude start even if its tracking write fails", async () => {
    await h.say(DM, OWNER, ROUTINE);
    await press("m:ap:claude");
    await press("m:st:add");
    await answerEditor(`${TASK.title}\n${TASK.cron}\n${TASK.timezone}\n${TASK.brief}`);
    const [task] = await store.listScheduledTasks();
    await store.setScheduledTaskNext(task.id, nowSeconds() - 1);
    h.db.raw.exec(`CREATE TRIGGER fail_tracking BEFORE INSERT ON agent_sessions
      WHEN NEW.provider = 'claude' BEGIN SELECT RAISE(FAIL, 'test tracking failure'); END`);
    const before = h.fires.length;
    await sweep();
    expect(h.fires).toHaveLength(before + 1);
    expect((await store.scheduledTask(task.id))?.last_result).toMatch(/^session_/);
  });

  it("schedules from an owner session, runs once and uses the active provider at each run", async () => {
    await h.say(DM, OWNER, ROUTINE);
    await h.say(DM, OWNER, KEY);
    await press("m:ap:openai");
    await h.say(DM, OWNER, "Set up a daily digest");
    const { body } = openAIStarts().at(-1)!;
    const agent = body.agent as { tools: { transport: { authorization: string } }[] };
    const token = agent.tools[0].transport.authorization.replace("Bearer ", "");
    const called = await h.tool(token, "schedule_task", TASK);
    expect(called.isError).toBe(false);
    expect(called.text).toContain("scheduled. Next run");
    expect(h.telegram.called("sendMessage").at(-1)?.params.text).toContain("Scheduled task saved.");
    expect((await h.tool(token, "schedule_task", TASK)).text).toContain("already scheduled");
    expect(await store.listScheduledTasks()).toHaveLength(1);
    const [task] = await store.listScheduledTasks();
    const now = nowSeconds();
    await store.setScheduledTaskNext(task.id, now - 1);
    const before = openAIStarts().length;
    await Promise.all([sweep(), sweep()]);
    expect(openAIStarts()).toHaveLength(before + 1);
    const scheduled = openAIStarts().at(-1)!.body as {
      input: string;
      agent: typeof agent;
    };
    const input = scheduled.input;
    expect(input).toContain(TASK.brief);
    expect(input).toContain('result to "me"');
    const scheduledToken = scheduled.agent.tools[0].transport.authorization.replace("Bearer ", "");
    expect((await h.tool(scheduledToken, "schedule_task", TASK)).text).toContain(
      "cannot create another schedule",
    );

    await press("m:ap:claude");
    const fired = h.fires.length;
    await store.setScheduledTaskNext(task.id, nowSeconds() - 1);
    await sweep();
    expect(h.fires).toHaveLength(fired + 1);
    expect(h.fires.at(-1)?.body.text).toContain(TASK.brief);
    expect(openAIStarts()).toHaveLength(before + 1);

    await store.setScheduledTaskNext(task.id, nowSeconds() - 600);
    await sweep();
    expect(h.fires).toHaveLength(fired + 1);
    expect((await store.scheduledTask(task.id))?.last_result).toBe("missed");

    const session = String(body.metadata && (body.metadata as { session: string }).session);
    h.db.raw.query("UPDATE agent_sessions SET origin = 'other' WHERE id = ?").run(session);
    expect((await h.tool(token, "schedule_task", TASK)).text).toContain(
      "Only a session acting for the Telegram owner",
    );
  });

  it("hands scheduled work to an isolated Codex relay and deduplicates a manual run", async () => {
    await press("m:cxnew");
    const install = String(h.telegram.called("sendMessage").at(-1)?.params.text);
    const relay = /RELAY_TOKEN=(relay_[\w-]+)/.exec(install)![1];
    const poll = async () => {
      const response = await h.fetch("/relay/jobs?runners=codex,codex-sandbox", {
        headers: { authorization: `Bearer ${relay}` },
      });
      return response.json<{ text: string; token: string; sandbox: string }[]>();
    };
    await poll();
    await press("m:ap:codex");
    await press("m:cxs:all");
    await press("m:st:add");
    await answerEditor(`${TASK.title}\n${TASK.cron}\n${TASK.timezone}\n${TASK.brief}`);
    const [task] = await store.listScheduledTasks();
    await store.setScheduledTaskNext(task.id, nowSeconds() - 1);
    await sweep();
    const [job] = await poll();
    expect(job.text).toContain(TASK.brief);
    expect(job.sandbox).toBe("read-only");
    expect(job.token).toMatch(/^\S+\.\S+$/);
    expect(await h.tool(job.token, "list_chats")).toMatchObject({ isError: false });

    const runNow = `m:st:run:${task.id}`;
    const firstPress = menuUpdate(runNow);
    await h.update(firstPress);
    await h.update(firstPress);
    await press(runNow);
    expect(await poll()).toHaveLength(1);
    expect(await poll()).toHaveLength(1);
    expect(await poll()).toHaveLength(0);
  });
});
