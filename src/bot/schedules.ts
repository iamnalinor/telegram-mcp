import { nowSeconds } from "../crypto";
import {
  nextScheduledTime,
  proposalKey,
  runScheduledTask,
  scheduleDetails,
  taskKey,
} from "../schedules";
import type { ScheduledTask, ScheduleText } from "../store";
import type { User } from "../telegram/types";
import type { BotContext } from "./context";
import { button, type Screen } from "./menu";
import { escapeHtml, texts } from "./texts";

const en = {
  title: "Scheduled tasks",
  button: "⏰ Schedule",
  intro: "Each run goes to the assistant chosen at that moment.",
  ask: "To add or change a task, ask your assistant: “every day at 9 send me the news”.",
  none: "No tasks yet.",
  remove: "🗑 Delete",
  confirm: "Delete this scheduled task?",
  run: "▶️ Run now",
  pause: "⏸ Pause",
  resume: "✅ Turn on",
  paused: "Paused",
  next: "Next run",
  last: "Last run",
  missed: "missed",
  failed: "start failed",
  started: "Started.",
  ran: "started",
  starting: "start unconfirmed",
  saved: "Scheduled task saved.",
  proposed: "An assistant suggests a scheduled task. It will not run until you turn it on.",
  missing: "This scheduled task is gone.",
  changed: "Scheduled task changed.",
  suggests: "An assistant suggests changing a scheduled task. Nothing changes until you agree.",
  was: "Before",
  briefChanged: "The task's text is new.",
  apply: "✅ Change",
  refuse: "✖️ Keep as it is",
  pending: "✏️ Suggested change",
  applied: "Changed.",
  refused: "Kept as it was.",
  stale: "This suggestion is out of date.",
  moved: "The task may have changed. Check it, then turn it on.",
  movedRun: "The task may have changed. Check it, then run it.",
};

const ru: typeof en = {
  title: "Задачи по расписанию",
  button: "⏰ Расписание",
  intro: "Каждый запуск выполняет ассистент, выбранный в этот момент.",
  ask: "Чтобы добавить или изменить задачу, попросите ассистента: «каждый день в 9 — сводка новостей».",
  none: "Задач пока нет.",
  remove: "🗑 Удалить",
  confirm: "Удалить эту задачу по расписанию?",
  run: "▶️ Запустить сейчас",
  pause: "⏸ Приостановить",
  resume: "✅ Включить",
  paused: "На паузе",
  next: "Следующий запуск",
  last: "Последний запуск",
  missed: "пропущен",
  failed: "ошибка запуска",
  started: "Запущено.",
  ran: "запущен",
  starting: "запуск не подтверждён",
  saved: "Задача по расписанию сохранена.",
  proposed: "Ассистент предлагает задачу по расписанию. Она не запустится, пока вы её не включите.",
  missing: "Эта задача уже удалена.",
  changed: "Задача по расписанию изменена.",
  suggests: "Ассистент предлагает изменить задачу. Без вашего согласия ничего не изменится.",
  was: "Было",
  briefChanged: "Текст задачи новый.",
  apply: "✅ Изменить",
  refuse: "✖️ Оставить как есть",
  pending: "✏️ Предложенное изменение",
  applied: "Изменено.",
  refused: "Оставлено как было.",
  stale: "Это предложение устарело.",
  moved: "Задача могла измениться. Проверьте её и включите.",
  movedRun: "Задача могла измениться. Проверьте её и запустите.",
};

const copy = (language?: string | null) => (language?.startsWith("ru") ? ru : en);

export function scheduleMenuButton(language?: string | null) {
  return button(copy(language).button, "st");
}

const resumeButton = async (task: Pick<ScheduledTask, "id"> & ScheduleText, t: typeof en) =>
  button(t.resume, `st:resume:${task.id}:${await taskKey(task)}`, "success");

export async function notifyScheduledTask(
  ctx: Pick<BotContext, "api">,
  owner: { id: number; language: string | null },
  task: Pick<ScheduledTask, "id" | "title" | "brief" | "cron" | "timezone" | "next_at">,
): Promise<void> {
  const t = copy(owner.language);
  const asks = task.next_at === null;
  await ctx.api.call("sendMessage", {
    chat_id: owner.id,
    // In full: what the owner agrees to, or what already runs in their name.
    text: `${asks ? t.proposed : t.saved}\n\n<b>${escapeHtml(task.title)}</b>\n\n${whatAndWhen(task)}`,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: asks
        ? [[await resumeButton(task, t), button(t.remove, `st:del:${task.id}`, "danger")]]
        : [[button(t.title, `st:view:${task.id}`)]],
    },
  });
}

const when = (task: Pick<ScheduleText, "cron" | "timezone">) =>
  `<code>${escapeHtml(task.cron)}</code> · ${escapeHtml(task.timezone)}`;

/** A task's brief and its recurrence, as HTML. */
function whatAndWhen(task: Pick<ScheduleText, "brief" | "cron" | "timezone">): string {
  return `${escapeHtml(task.brief)}\n\n${when(task)}`;
}

/** A changed task in full, and what of it is new. */
function changeText(head: string, from: ScheduleText, to: ScheduleText, t: typeof en): string {
  const moved = from.cron !== to.cron || from.timezone !== to.timezone;
  const before = [
    ...(from.title === to.title ? [] : [`<b>${escapeHtml(from.title)}</b>`]),
    ...(moved ? [when(from)] : []),
  ];
  return [
    head,
    `<b>${escapeHtml(to.title)}</b>`,
    whatAndWhen(to),
    before.length ? `${t.was}: ${before.join(" · ")}` : "",
    from.brief === to.brief ? "" : t.briefChanged,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** The change suggested for a task, with the buttons that settle it. */
async function proposalScreen(task: ScheduledTask, proposed: string, t: typeof en) {
  const key = await proposalKey(proposed);
  return {
    text: changeText(t.suggests, task, JSON.parse(proposed) as ScheduleText, t),
    reply_markup: {
      inline_keyboard: [
        [button(t.apply, `st:apply:${task.id}:${key}`, "success")],
        [button(t.refuse, `st:refuse:${task.id}:${key}`)],
      ],
    },
  };
}

/** Tell the owner of a change made to `from`, or, when it is only suggested, ask about it. */
export async function notifyScheduleChange(
  ctx: Pick<BotContext, "api">,
  owner: { id: number; language: string | null },
  from: ScheduledTask,
  change: { made: ScheduleText } | { proposed: string },
): Promise<void> {
  const t = copy(owner.language);
  const screen =
    "made" in change
      ? {
          text: changeText(t.changed, from, change.made, t),
          reply_markup: { inline_keyboard: [[button(t.title, `st:view:${from.id}`)]] },
        }
      : await proposalScreen(from, change.proposed, t);
  await ctx.api.call("sendMessage", { chat_id: owner.id, parse_mode: "HTML", ...screen });
}

function showTime(at: number, timezone: string, language?: string): string {
  return new Intl.DateTimeFormat(language?.startsWith("ru") ? "ru" : "en", {
    timeZone: timezone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(at * 1000);
}

async function scheduleList(ctx: BotContext, user: User): Promise<Screen> {
  const t = copy(user.language_code);
  const tasks = await ctx.store.listScheduledTasks();
  return {
    text: [`<b>${t.title}</b>`, tasks.length ? "" : t.none, t.ask, t.intro]
      .filter(Boolean)
      .join("\n\n"),
    reply_markup: {
      inline_keyboard: [
        ...tasks.map((task) => [
          button(
            `${task.proposed === null ? "" : "✏️ "}${task.next_at === null ? "⏸ " : ""}${task.title}`,
            `st:view:${task.id}`,
          ),
        ]),
        [button(texts(user.language_code).buttonBack, "main")],
      ],
    },
  };
}

export async function scheduleScreen(
  ctx: BotContext,
  user: User,
  name: string,
  pressId: string,
): Promise<(Screen & { note?: string }) | null> {
  // "st:add" and "st:edit:…" are buttons of old messages: tasks are written by assistants only.
  if (name === "st" || name === "st:add" || name.startsWith("st:edit:"))
    return scheduleList(ctx, user);
  const t = copy(user.language_code);
  const match =
    /^st:(view|pause|resume|run|del|confirm|change|apply|refuse):([\w-]{1,24})(?::([0-9a-f]{24}))?$/.exec(
      name,
    );
  if (!match) return null;
  const [, action, id, key] = match;
  let task = await ctx.store.scheduledTask(id);
  if (!task) return { ...(await scheduleList(ctx, user)), note: t.missing };
  if (action === "confirm") {
    await ctx.store.deleteScheduledTask(id);
    return scheduleList(ctx, user);
  }
  if (action === "del") {
    return {
      text: `${t.confirm}\n<b>${escapeHtml(task.title)}</b>`,
      reply_markup: {
        inline_keyboard: [
          [button(t.remove, `st:confirm:${id}`, "danger")],
          [button(texts(user.language_code).buttonCancel, `st:view:${id}`)],
        ],
      },
    };
  }
  const language = user.language_code;
  if (action === "pause") {
    await ctx.store.setScheduledTaskNext(id, null);
    // Read again: a run that started just before the pause is shown.
    task = await ctx.store.scheduledTask(id);
    if (!task) return { ...(await scheduleList(ctx, user)), note: t.missing };
  }
  let note: string | undefined;
  if (action === "resume" && task.next_at === null) {
    // Changed since the button was shown, or since it was read here: the owner sees what it is now
    // before turning it on. (Buttons of older messages name no text.)
    const resumed =
      key === (await taskKey(task)) &&
      (await ctx.store.resumeScheduledTask(
        task,
        nextScheduledTime(task.cron, task.timezone, nowSeconds()),
      ));
    task = await ctx.store.scheduledTask(id);
    if (!task) return { ...(await scheduleList(ctx, user)), note: t.missing };
    if (!resumed && task.next_at === null) note = t.moved;
  }
  if (action === "change") {
    if (task.proposed !== null) {
      const screen = await proposalScreen(task, task.proposed, t);
      screen.reply_markup.inline_keyboard.push([
        button(texts(language).buttonBack, `st:view:${id}`),
      ]);
      return screen;
    }
    note = t.stale;
  }
  if (action === "apply" || action === "refuse") {
    const proposed = task.proposed;
    const shown = proposed !== null && (await proposalKey(proposed)) === key;
    let settled = false;
    if (shown && action === "apply") {
      const details = scheduleDetails(JSON.parse(proposed) as ScheduleText);
      settled = (await ctx.store.changeScheduledTask(task, details)) !== null;
    } else if (shown) {
      settled = await ctx.store.proposeScheduledTask(task, null);
    }
    note = !settled ? t.stale : action === "apply" ? t.applied : t.refused;
    task = await ctx.store.scheduledTask(id);
    if (!task) return { ...(await scheduleList(ctx, user)), note: t.missing };
  }
  // As with "Turn on": only the text that was shown runs in the owner's name.
  if (action === "run" && key !== (await taskKey(task))) note = t.movedRun;
  else if (
    action === "run" &&
    (await ctx.store.useNonce(`schedule:${pressId}`, nowSeconds() + 86400))
  ) {
    const started = await runScheduledTask(ctx, user.id, task, `manual:${pressId}`);
    note = started.ok ? t.started : `${t.failed} (${started.reason})`;
  }
  const lastResult =
    task.last_result === "missed"
      ? t.missed
      : task.last_result?.startsWith("failed")
        ? t.failed
        : task.last_result === null
          ? t.starting
          : t.ran;
  return {
    text: [
      `<b>${escapeHtml(task.title)}</b>`,
      whatAndWhen(task),
      task.next_at === null
        ? t.paused
        : `${t.next} · ${showTime(task.next_at, task.timezone, language)}`,
      task.last_at === null
        ? ""
        : `${t.last} · ${showTime(task.last_at, task.timezone, language)} · ${lastResult}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    reply_markup: {
      inline_keyboard: [
        ...(task.proposed === null ? [] : [[button(t.pending, `st:change:${id}`)]]),
        [button(t.run, `st:run:${id}:${await taskKey(task)}`, "success")],
        [task.next_at === null ? await resumeButton(task, t) : button(t.pause, `st:pause:${id}`)],
        [button(t.remove, `st:del:${id}`, "danger")],
        [button(texts(language).buttonBack, "st")],
      ],
    },
    note,
  };
}
