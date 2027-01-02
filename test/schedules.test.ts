import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { nowSeconds } from "../src/crypto";
import worker from "../src/index";
import { ASSISTANT_SCHEDULE_CRON, nextScheduledTime } from "../src/schedules";
import { Store, type ScheduledTask } from "../src/store";
import { Harness } from "./harness";

const OWNER = { id: 111, first_name: "Alice", language_code: "en", is_bot: false };
const DM = { id: OWNER.id, type: "private" };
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

const callbacks = (params?: Record<string, unknown>) =>
  (params?.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard
    .flat()
    .map((button) => button.callback_data);

/** The "Turn on" (or "Run now") button on the task's screen as it is now. */
async function resumeButton(id = "task", action = "resume") {
  const start = `m:st:${action}:${id}:`;
  const found = callbacks(await press(`m:st:view:${id}`)).find((d) => d.startsWith(start));
  expect(found).toMatch(/:[0-9a-f]{24}$/);
  expect(found!.length).toBeLessThanOrEqual(64);
  return found!;
}

/** A task that runs, as an owner's session leaves it. */
async function addTask(change: Partial<typeof TASK> = {}) {
  const task = { ...TASK, ...change };
  const next_at = nextScheduledTime(task.cron, task.timezone, nowSeconds());
  expect(await store.addScheduledTask({ ...task, id: "task", next_at })).toBe("created");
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

  it("saves Claude's tasks paused until the owner turns them on, whatever session it names", async () => {
    const { access_token: claude } = await h.connect(OWNER);
    const nobody = await h.tool(claude, "schedule_task", TASK);
    expect(nobody.isError).toBe(true);
    expect(nobody.text).toContain("no assistant set up");

    await h.say(DM, OWNER, ROUTINE);
    await press("m:ap:claude");
    await h.say(DM, OWNER, "every day at 9 send me the news");
    const { session_id: session } = h.db.raw
      .query("SELECT session_id FROM fires WHERE status = 'started'")
      .get() as { session_id: string };
    // The id of a session of the owner's is no proof: any session can read it in list_sessions.
    const first = await h.tool(claude, "schedule_task", { ...TASK, session });
    expect(first.text).toContain("is paused");
    const notice = h.telegram.called("sendMessage").at(-1)!.params;
    expect(notice.text).toContain("until you turn it on");
    expect(notice.text).toContain(TASK.brief);
    const [task] = await store.listScheduledTasks();
    expect(task.next_at).toBeNull();
    expect(JSON.stringify(notice.reply_markup)).toContain(`m:st:resume:${task.id}`);

    // A retry, with a session or without, finds the same task and says how it stands.
    const again = await h.tool(claude, "schedule_task", TASK);
    expect(again.text).toContain("Already there");
    expect(again.text).toContain("is paused");
    expect(await store.listScheduledTasks()).toHaveLength(1);
    await press(callbacks(notice)[0]);
    expect((await store.scheduledTask(task.id))?.next_at).toBeGreaterThan(nowSeconds());
    expect((await h.tool(claude, "schedule_task", TASK)).text).toContain("is scheduled. Next run");

    // A run of it may not schedule more. (The harness gives every start one id: forget the chat's.)
    h.db.raw.exec("DELETE FROM agent_sessions");
    await store.setScheduledTaskNext(task.id, nowSeconds() - 1);
    await sweep();
    expect((await store.scheduledTask(task.id))?.last_result).toBe(session);
    const more = { ...TASK, title: "More", session };
    expect((await h.tool(claude, "schedule_task", more)).text).toContain(
      "cannot create another schedule",
    );
    h.db.raw.exec("DELETE FROM agent_sessions");
    h.db.raw.query("UPDATE fires SET by_other = 1 WHERE session_id = ?").run(session);
    expect((await h.tool(claude, "schedule_task", more)).text).toContain(
      "Only a session acting for the Telegram owner",
    );

    // A deleted one may be asked for again; suggestions do not pile up.
    await press(`m:st:confirm:${task.id}`);
    expect((await h.tool(claude, "schedule_task", TASK)).text).toContain("Saved.");
    for (let n = 1; n < 10; n++) {
      await h.tool(claude, "schedule_task", { ...TASK, title: `Task ${n}` });
    }
    expect((await h.tool(claude, "schedule_task", { ...TASK, title: "One more" })).text).toContain(
      "already 10 paused tasks",
    );
  });

  it("runs, pauses, resumes and deletes from Telegram, and leaves the writing to assistants", async () => {
    const data = (screen: Record<string, unknown> | undefined) =>
      (
        screen?.reply_markup as { inline_keyboard: { callback_data: string }[][] }
      ).inline_keyboard.map((row) => row.map((button) => button.callback_data));
    expect(data(await press("m:main")).flat()).toContain("m:st");
    await addTask();
    const view = await press("m:st:view:task");
    expect(data(view)).toEqual([
      [expect.stringMatching(/^m:st:run:task:[0-9a-f]{24}$/) as string],
      ["m:st:pause:task"],
      ["m:st:del:task"],
      ["m:st"],
    ]);
    // Buttons of older messages open the list and write nothing.
    const sent = h.telegram.called("sendMessage").length;
    for (const old of ["m:st:add", "m:st:edit:task"]) {
      expect(data(await press(old))).toEqual([["m:st:view:task"], ["m:main"]]);
    }
    expect(h.telegram.called("sendMessage")).toHaveLength(sent);
    await press("m:st:pause:task");
    expect((await store.scheduledTask("task"))?.next_at).toBeNull();
    await press(await resumeButton());
    expect((await store.scheduledTask("task"))?.next_at).toBeGreaterThan(nowSeconds());
    await press("m:st:del:task");
    expect(await store.scheduledTask("task")).not.toBeNull();
    await press("m:st:confirm:task");
    expect(await store.scheduledTask("task")).toBeNull();
  });

  it("keeps a task as it is until the owner agrees to the change Claude suggests", async () => {
    const { access_token: claude } = await h.connect(OWNER);
    await addTask();
    const before = (await store.scheduledTask("task"))!;
    const buttons = (params: Record<string, unknown>) =>
      (params.reply_markup as { inline_keyboard: { callback_data: string }[][] }).inline_keyboard
        .flat()
        .map((b) => b.callback_data);
    const notice = () => h.telegram.called("sendMessage").at(-1)!.params;
    const suggest = (change: Record<string, string>) =>
      h.tool(claude, "update_scheduled_task", { id: "task", ...change });

    const listed = await h.tool(claude, "list_scheduled_tasks", {});
    expect(listed.text).toContain('"id":"task"');
    expect(listed.text).toMatch(/<tg-[\w-]+>/);

    expect((await suggest({ cron: "0 10 * * *" })).text).toContain("asked the owner");
    expect(await store.scheduledTask("task")).toMatchObject({ ...TASK, next_at: before.next_at });
    expect(notice().text).toContain("0 10 * * *");
    expect(notice().text).toContain("Before: <code>0 9 * * *</code>");
    const [apply] = buttons(notice());
    expect(apply.length).toBeLessThanOrEqual(64);
    const sent = h.telegram.called("sendMessage").length;
    expect((await suggest({ cron: "0 10 * * *" })).text).toContain("Already suggested");
    expect(h.telegram.called("sendMessage")).toHaveLength(sent);

    // A newer suggestion is not what the first message showed.
    await suggest({ cron: "0 11 * * *", brief: "Something else." });
    const [second, refuse] = buttons(notice());
    await press(apply);
    expect(await store.scheduledTask("task")).toMatchObject(TASK);
    expect(buttons((await press("m:st:view:task"))!)).toContain("m:st:change:task");
    expect(buttons((await press("m:st:change:task"))!)).toEqual([second, refuse, "m:st:view:task"]);
    await press(refuse);
    await press(second);
    expect(await store.scheduledTask("task")).toMatchObject({ ...TASK, proposed: null });

    await suggest({ cron: "0 10 * * *" });
    await press(buttons(notice())[0]);
    const after = (await store.scheduledTask("task"))!;
    expect(after).toMatchObject({ ...TASK, cron: "0 10 * * *", proposed: null });
    expect(after.next_at).toBe(nextScheduledTime("0 10 * * *", TASK.timezone, nowSeconds()));

    expect((await suggest({ cron: "nonsense" })).isError).toBe(true);
    expect((await suggest({ title: TASK.title })).text).toContain("Nothing to change");
    expect(
      (await h.tool(claude, "update_scheduled_task", { id: "nope", title: "x" })).text,
    ).toContain("no such scheduled task");
  });

  it("does not start a run whose task was paused after the sweep took it", async () => {
    await h.say(DM, OWNER, ROUTINE);
    await press("m:ap:claude");
    await addTask();
    const started = h.fires.length;
    const due = () => store.setScheduledTaskNext("task", nowSeconds() - 1);
    const claim = store.claimScheduledTask.bind(store);
    const spy = spyOn(Store.prototype, "claimScheduledTask").mockImplementationOnce(async function (
      this: Store,
      ...args
    ) {
      const claimed = await claim(...args);
      await press("m:st:pause:task");
      return claimed;
    });
    await due();
    await sweep();
    spy.mockRestore();
    expect(h.fires).toHaveLength(started);
    expect(await store.scheduledTask("task")).toMatchObject({
      next_at: null,
      last_result: "missed",
    });
    await due();
    await sweep();
    expect(h.fires).toHaveLength(started + 1);
  });

  /** The provider chosen, and how many starts it has been sent. */
  const providers: Record<string, () => Promise<() => number>> = {
    claude: async () => {
      await h.say(DM, OWNER, ROUTINE);
      await press("m:ap:claude");
      return () => h.fires.length;
    },
    openai: async () => {
      await h.say(DM, OWNER, KEY);
      await press("m:ap:openai");
      return () => openAIStarts().length;
    },
    codex: async () => {
      await press("m:cxnew");
      const install = String(h.telegram.called("sendMessage").at(-1)?.params.text);
      await h.fetch("/relay/jobs?runners=codex,codex-sandbox", {
        headers: { authorization: `Bearer ${/RELAY_TOKEN=(relay_[\w-]+)/.exec(install)![1]}` },
      });
      await press("m:ap:codex");
      await press("m:cxs:all");
      return () =>
        (h.db.raw.query("SELECT COUNT(*) AS n FROM relay_jobs").get() as { n: number }).n;
    },
  };
  /** Sweep with the task due, and `meanwhile` once the run is being prepared. */
  async function sweepWhile(meanwhile: (read: ScheduledTask) => Promise<unknown>) {
    await store.setScheduledTaskNext("task", nowSeconds() - 1);
    const read = store.scheduledTask.bind(store);
    const spy = spyOn(Store.prototype, "scheduledTask").mockImplementationOnce(async (id) => {
      const task = await read(id);
      await meanwhile(task!);
      return task;
    });
    try {
      await sweep();
    } finally {
      spy.mockRestore();
    }
  }
  for (const [name, choose] of Object.entries(providers)) {
    it(`does not start a run paused while ${name} was preparing it`, async () => {
      const starts = await choose();
      await addTask();
      const [before, sessions] = [starts(), h.db.raw.query("SELECT id FROM agent_sessions").all()];
      await sweepWhile(() => store.setScheduledTaskNext("task", null));
      expect(starts()).toBe(before);
      expect(h.db.raw.query("SELECT id FROM agent_sessions").all()).toEqual(sessions);
      expect(await store.scheduledTask("task")).toMatchObject({
        next_at: null,
        last_result: "missed",
      });
      await sweepWhile(() => Promise.resolve());
      expect(starts()).toBe(before + 1);
    });
  }

  it("starts a run with the text agreed to while it was prepared, and none at times given up", async () => {
    const starts = await providers.claude();
    await addTask();
    const before = starts();
    const change = (to: Partial<typeof TASK>) => (read: ScheduledTask) =>
      store.changeScheduledTask(read, {
        ...TASK,
        ...to,
        next_at: nextScheduledTime(to.cron ?? TASK.cron, TASK.timezone, nowSeconds()),
      });
    await sweepWhile(change({ brief: "New text." }));
    expect(starts()).toBe(before + 1);
    expect(h.fires.at(-1)!.body.text).toContain("New text.");
    await sweepWhile(change({ cron: "0 10 * * *" }));
    expect(starts()).toBe(before + 1);
    expect((await store.scheduledTask("task"))?.last_result).toBe("missed");
  });

  it("turns on only the text its button was shown with", async () => {
    await addTask();
    await store.setScheduledTaskNext("task", null);
    const shown = await resumeButton();
    const read = (await store.scheduledTask("task"))!;
    await store.changeScheduledTask(read, { ...TASK, brief: "Something else.", next_at: 1 });
    // A button from before they named the text turns nothing on either.
    for (const old of [shown, "m:st:resume:task"]) {
      const screen = await press(old);
      expect(screen?.text).toContain("Something else.");
      expect((await store.scheduledTask("task"))?.next_at).toBeNull();
      expect(callbacks(screen)).toContain(await resumeButton());
    }
    await press(await resumeButton());
    expect((await store.scheduledTask("task"))?.next_at).toBeGreaterThan(nowSeconds());
  });

  it("runs now only the text its button was shown with", async () => {
    const starts = await providers.claude();
    await addTask();
    const shown = await resumeButton("task", "run");
    const before = starts();
    const read = (await store.scheduledTask("task"))!;
    await store.changeScheduledTask(read, { ...TASK, brief: "Something else.", next_at: 1 });
    for (const old of [shown, "m:st:run:task"]) {
      expect((await press(old))?.text).toContain("Something else.");
      expect(starts()).toBe(before);
    }
    await press(await resumeButton("task", "run"));
    expect(starts()).toBe(before + 1);
    expect(h.fires.at(-1)!.body.text).toContain("Something else.");
  });

  const changes = { cron: "0 10 * * *", brief: "Do something else entirely." };
  for (const key of ["cron", "brief"] as const) {
    it(`does not turn on a task whose ${key} changed while the press was handled`, async () => {
      const change = { ...TASK, [key]: changes[key] };
      await addTask();
      await store.setScheduledTaskNext("task", null);
      const read = (await store.scheduledTask("task"))!;
      const shown = await resumeButton();
      const spy = spyOn(Store.prototype, "scheduledTask").mockImplementationOnce(async () => {
        await store.changeScheduledTask(read, { ...change, next_at: 1 });
        return read;
      });
      let screen: Record<string, unknown> | undefined;
      try {
        screen = await press(shown);
      } finally {
        spy.mockRestore();
      }
      expect(screen?.text).toContain(changes[key]);
      expect(await store.scheduledTask("task")).toMatchObject({ ...change, next_at: null });
      await press(await resumeButton());
      expect((await store.scheduledTask("task"))?.next_at).toBe(
        nextScheduledTime(change.cron, TASK.timezone, nowSeconds()),
      );
    });
  }

  it("refuses a session others wrote into, even once the record of its start is gone", async () => {
    const { access_token: claude } = await h.connect(OWNER);
    await addTask();
    const session = "session_01HeardOthers00000001";
    h.db.raw
      .query(
        "INSERT INTO agent_sessions (id, provider, kind, created_at, heard_others) VALUES (?, 'claude', 'chat', 1, 1)",
      )
      .run(session);
    for (const [tool, args] of [
      ["list_scheduled_tasks", {}],
      ["update_scheduled_task", { id: "task", title: "x" }],
      ["schedule_task", TASK],
    ] as const) {
      const refused = await h.tool(claude, tool, { ...args, session });
      expect(refused.isError).toBe(true);
      expect(refused.text).toContain("Only a session acting for the Telegram owner");
    }
    expect((await store.scheduledTask("task"))?.proposed).toBeNull();
  });

  it("keeps a due run when only the text changes, and a paused task paused", async () => {
    await addTask();
    const due = nowSeconds() - 1;
    await store.setScheduledTaskNext("task", due);
    const details = { ...TASK, brief: "New.", next_at: due + 1000 };
    const made = await store.changeScheduledTask((await store.scheduledTask("task"))!, details);
    expect(made).toMatchObject({ brief: "New.", next_at: due });
    await store.setScheduledTaskNext("task", null);
    const paused = (await store.scheduledTask("task"))!;
    expect(
      await store.changeScheduledTask(paused, { ...details, cron: "0 1 * * *" }),
    ).toMatchObject({ cron: "0 1 * * *", next_at: null });
    // What was read is out of date by now.
    expect(await store.changeScheduledTask(paused, details)).toBeNull();
    expect(await store.proposeScheduledTask(paused, "{}")).toBe(false);
  });

  it("runs the latest still-due occurrence when the scheduler wakes after an outage", async () => {
    await h.say(DM, OWNER, ROUTINE);
    await press("m:ap:claude");
    await addTask({ cron: "* * * * *", timezone: "UTC" });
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

  it("records the successful Claude start even if its tracking write fails", async () => {
    await h.say(DM, OWNER, ROUTINE);
    await press("m:ap:claude");
    await addTask();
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
    expect(called.text).toContain("is scheduled. Next run");
    const saved = h.telegram.called("sendMessage").at(-1)?.params.text;
    expect(saved).toContain("Scheduled task saved.");
    expect(saved).toContain(TASK.brief);
    expect((await h.tool(token, "schedule_task", TASK)).text).toContain("Already there");
    expect(await store.listScheduledTasks()).toHaveLength(1);
    const [{ id }] = await store.listScheduledTasks();
    const change = { id, title: "News digest" };
    expect((await h.tool(token, "update_scheduled_task", change)).text).toContain("Changed.");
    expect(h.telegram.called("sendMessage").at(-1)?.params.text).toContain("News digest");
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
    expect((await h.tool(scheduledToken, "update_scheduled_task", change)).text).toContain(
      "cannot change scheduled tasks",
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
    await addTask();
    const [task] = await store.listScheduledTasks();
    await store.setScheduledTaskNext(task.id, nowSeconds() - 1);
    await sweep();
    const [job] = await poll();
    expect(job.text).toContain(TASK.brief);
    expect(job.sandbox).toBe("read-only");
    expect(job.token).toMatch(/^\S+\.\S+$/);
    expect(await h.tool(job.token, "list_chats")).toMatchObject({ isError: false });

    const runNow = await resumeButton(task.id, "run");
    const firstPress = menuUpdate(runNow);
    await h.update(firstPress);
    await h.update(firstPress);
    await press(runNow);
    expect(await poll()).toHaveLength(1);
    expect(await poll()).toHaveLength(1);
    expect(await poll()).toHaveLength(0);
  });
});
