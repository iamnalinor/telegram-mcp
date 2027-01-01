import { nowSeconds } from "../crypto";
import { nextScheduledTime, runScheduledTask } from "../schedules";
import type { ScheduledTask } from "../store";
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
};

const copy = (language?: string | null) => (language?.startsWith("ru") ? ru : en);

export function scheduleMenuButton(language?: string | null) {
  return button(copy(language).button, "st");
}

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
        ? [
            [
              button(t.resume, `st:resume:${task.id}`, "success"),
              button(t.remove, `st:del:${task.id}`, "danger"),
            ],
          ]
        : [[button(t.title, `st:view:${task.id}`)]],
    },
  });
}

/** A task's brief and its recurrence, as HTML. */
function whatAndWhen(task: Pick<ScheduledTask, "brief" | "cron" | "timezone">): string {
  return `${escapeHtml(task.brief)}\n\n<code>${escapeHtml(task.cron)}</code> · ${escapeHtml(task.timezone)}`;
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
          button(`${task.next_at === null ? "⏸ " : ""}${task.title}`, `st:view:${task.id}`),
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
  const match = /^st:(view|pause|resume|run|del|confirm):([\w-]{1,24})$/.exec(name);
  if (!match) return null;
  const [, action, id] = match;
  const task = await ctx.store.scheduledTask(id);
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
    task.next_at = null;
  }
  if (action === "resume" && task.next_at === null) {
    task.next_at = nextScheduledTime(task.cron, task.timezone, nowSeconds());
    await ctx.store.setScheduledTaskNext(id, task.next_at);
  }
  let note: string | undefined;
  if (action === "run" && (await ctx.store.useNonce(`schedule:${pressId}`, nowSeconds() + 86400))) {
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
        [button(t.run, `st:run:${id}`, "success")],
        [
          task.next_at === null
            ? button(t.resume, `st:resume:${id}`, "success")
            : button(t.pause, `st:pause:${id}`),
        ],
        [button(t.remove, `st:del:${id}`, "danger")],
        [button(texts(language).buttonBack, "st")],
      ],
    },
    note,
  };
}
