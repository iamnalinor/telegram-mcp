import { afterEach, beforeEach, describe, expect, it } from "bun:test";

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
beforeEach(async () => {
  h = new Harness();
  await h.say(DM, OWNER, "/start");
  await h.connect(OWNER);
  store = new Store(h.env.DB);
});
afterEach(() => h.restore());

async function press(data: string) {
  const response = await h.update({
    callback_query: {
      id: data,
      from: OWNER,
      data,
      message: { message_id: 77, date: 1, chat: DM },
    },
  });
  expect(response.status).toBe(200);
  return h.telegram.called("editMessageText").at(-1)?.params;
}

async function answerEditor(body: string) {
  const prompt = String(h.telegram.called("sendMessage").at(-1)?.params.text);
  const reply = await h.say(DM, OWNER, body, {
    reply_to_message: {
      from: BOT,
      chat: DM,
      message_id: 1000,
      date: 1,
      text: prompt.replace(/<[^>]+>/g, ""),
    },
  });
  return { text: (reply._reply as { text: string }).text, message: reply };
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

  it("creates, pauses, edits, resumes and deletes from Telegram", async () => {
    const assistant = await press("m:as");
    const markup = assistant?.reply_markup as { inline_keyboard: { callback_data: string }[][] };
    expect(markup.inline_keyboard.flat().map((button) => button.callback_data)).toContain("m:st");
    await press("m:st:add");
    expect((await answerEditor("an invalid reply")).text).toContain("Check the format");
    const creation = await answerEditor(
      `${TASK.title}\n${TASK.cron}\n${TASK.timezone}\n${TASK.brief}`,
    );
    expect(creation.text).toBe("Scheduled task saved.");
    const [created] = await store.listScheduledTasks();
    expect(created).toMatchObject(TASK);
    await press(`m:st:pause:${created.id}`);
    expect((await store.scheduledTask(created.id))?.next_at).toBeNull();
    await press(`m:st:edit:${created.id}`);
    expect((await answerEditor("New title\n30 12 * * *\nUTC\nA complete brief.")).text).toBe(
      "Scheduled task saved.",
    );
    expect(await store.scheduledTask(created.id)).toMatchObject({
      title: "New title",
      next_at: null,
    });
    await press(`m:st:resume:${created.id}`);
    expect((await store.scheduledTask(created.id))?.next_at).toBeGreaterThan(nowSeconds());
    await press(`m:st:del:${created.id}`);
    expect(await store.scheduledTask(created.id)).not.toBeNull();
    await press(`m:st:confirm:${created.id}`);
    expect(await store.scheduledTask(created.id)).toBeNull();
    await h.update({ message: creation.message });
    expect(await store.scheduledTask(created.id)).toBeNull();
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
    const input = String(openAIStarts().at(-1)?.body.input);
    expect(input).toContain(TASK.brief);
    expect(input).toContain('result to "me"');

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

    await press(`m:st:run:${task.id}`);
    await press(`m:st:run:${task.id}`);
    expect(await poll()).toHaveLength(1);
  });
});
