import { nowSeconds, sign, verify } from "../crypto";
import { newScheduledTask, nextScheduledTime, runScheduledTask } from "../schedules";
import type { Message, User } from "../telegram/types";
import type { BotContext, WebhookReply } from "./context";
import type { Screen } from "./menu";
import { escapeHtml, texts } from "./texts";

const button = (text: string, screen: string) => ({ text, callback_data: `m:${screen}` });
const editorMarker = "⏱";

const en = {
  title: "Scheduled tasks",
  intro: "Tasks run with the assistant selected at the time of each run.",
  add: "Add task",
  edit: "Edit",
  remove: "Delete",
  confirm: "Delete this scheduled task?",
  run: "Run now",
  pause: "Pause",
  resume: "Resume",
  paused: "Paused",
  next: "Next run",
  last: "Last run",
  missed: "missed",
  failed: "start failed",
  started: "started",
  starting: "start unconfirmed",
  saved: "Scheduled task saved.",
  full: "There are already 30 scheduled tasks.",
  invalid:
    "Check the format. Reply again with a title, a five-field cron expression, an IANA time zone and the task brief.",
  missing: "This scheduled task is gone.",
  instructions:
    "Reply with four parts on separate lines: title, five-field cron expression, IANA time zone and a self-contained task brief. The brief may span several lines.",
  example:
    "Daily digest\n0 9 * * *\nEurope/Moscow\nSummarize yesterday's news about SQLite and send it to me.",
};

const ru: typeof en = {
  title: "Задачи по расписанию",
  intro: "Каждый запуск выполняет ассистент, выбранный на тот момент.",
  add: "Добавить задачу",
  edit: "Изменить",
  remove: "Удалить",
  confirm: "Удалить эту задачу по расписанию?",
  run: "Запустить сейчас",
  pause: "Приостановить",
  resume: "Возобновить",
  paused: "На паузе",
  next: "Следующий запуск",
  last: "Последний запуск",
  missed: "пропущен",
  failed: "ошибка запуска",
  started: "запущен",
  starting: "запуск не подтверждён",
  saved: "Задача по расписанию сохранена.",
  full: "Уже создано 30 задач по расписанию.",
  invalid:
    "Проверьте формат. Ответьте ещё раз, указав название, cron из пяти полей, часовой пояс IANA и описание задачи.",
  missing: "Эта задача уже удалена.",
  instructions:
    "Ответьте на это сообщение. На отдельных строках укажите название, cron из пяти полей, часовой пояс IANA и самодостаточное описание задачи. Описание может занимать несколько строк.",
  example:
    "Дайджест\n0 9 * * *\nEurope/Moscow\nСобери вчерашние новости о SQLite и пришли мне сводку.",
};

const copy = (language?: string | null) => (language?.startsWith("ru") ? ru : en);

export function scheduleMenuButton(language?: string | null) {
  return button(copy(language).title, "st");
}

export async function notifyScheduledTask(
  ctx: Pick<BotContext, "api">,
  owner: { id: number; language: string | null },
  task: { id: string; title: string },
): Promise<void> {
  const t = copy(owner.language);
  await ctx.api.call("sendMessage", {
    chat_id: owner.id,
    text: `${t.saved}\n<b>${escapeHtml(task.title)}</b>`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[button(t.title, `st:view:${task.id}`)]] },
  });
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
    text: `<b>${t.title}</b>\n\n${t.intro}`,
    reply_markup: {
      inline_keyboard: [
        ...tasks.map((task) => [
          button(`${task.next_at === null ? "⏸ " : ""}${task.title}`, `st:view:${task.id}`),
        ]),
        [button(t.add, "st:add")],
        [button(texts(user.language_code).buttonBack, "as")],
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
  if (name === "st") return scheduleList(ctx, user);
  const t = copy(user.language_code);
  if (name === "st:add") {
    await askForSchedule(ctx, user, "new", t.example);
    return scheduleList(ctx, user);
  }
  const match = /^st:(view|pause|resume|edit|run|del|confirm):([\w-]{1,24})$/.exec(name);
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
          [button(t.remove, `st:confirm:${id}`)],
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
  if (action === "edit") {
    await askForSchedule(
      ctx,
      user,
      id,
      [task.title, task.cron, task.timezone, task.brief].join("\n"),
    );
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
          : t.started;
  return {
    text: [
      `<b>${escapeHtml(task.title)}</b>`,
      `${escapeHtml(task.brief)}\n\n<code>${escapeHtml(task.cron)}</code> · ${escapeHtml(task.timezone)}`,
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
        [button(t.edit, `st:edit:${id}`), button(t.run, `st:run:${id}`)],
        [
          task.next_at === null
            ? button(t.resume, `st:resume:${id}`)
            : button(t.pause, `st:pause:${id}`),
          button(t.remove, `st:del:${id}`),
        ],
        [button(texts(language).buttonBack, "st")],
      ],
    },
    note,
  };
}

async function askForSchedule(ctx: BotContext, user: User, id: string, template: string) {
  const t = copy(user.language_code);
  const marker = await sign(ctx.config.signingKey, "schedule-editor", { id }, 3600);
  await ctx.api.call("sendMessage", {
    chat_id: user.id,
    text: `${t.instructions}\n\n<pre>${escapeHtml(template)}</pre>\n${editorMarker} <tg-spoiler>${marker}</tg-spoiler>`,
    parse_mode: "HTML",
    reply_markup: { force_reply: true },
  });
}

export async function takeScheduleAnswer(
  ctx: BotContext,
  message: Message,
): Promise<WebhookReply | null> {
  if (
    !ctx.owner?.connected ||
    message.from?.id !== ctx.owner.id ||
    message.chat.type !== "private" ||
    message.chat.id !== ctx.owner.id
  )
    return null;
  const reply = message.reply_to_message;
  if (reply?.from?.id !== ctx.bot.id) return null;
  const marker = /\n⏱ ([\w-]+\.[\w-]+)$/.exec(reply.text ?? "");
  if (!marker) return null;
  const editor = await verify<{ id: string }>(ctx.config.signingKey, "schedule-editor", marker[1]);
  if (!editor) return null;
  const t = copy(message.from.language_code);
  const send = (text: string): WebhookReply => ({
    method: "sendMessage",
    chat_id: message.chat.id,
    text,
    reply_markup: { inline_keyboard: [[scheduleMenuButton(message.from?.language_code)]] },
  });
  const { id } = editor;
  const [title = "", cron = "", timezone = "", ...lines] = (message.text ?? "").split(/\r?\n/);
  let task;
  try {
    task = newScheduledTask(id === "new" ? `t_${message.message_id}` : id, {
      title,
      cron,
      timezone,
      brief: lines.join("\n"),
    });
  } catch {
    return send(t.invalid);
  }
  if (id !== "new") {
    if (!(await ctx.store.scheduledTask(task.id))) return send(t.missing);
    await ctx.store.editScheduledTask(task);
  } else {
    const result = await ctx.store.addScheduledTask(task);
    if (result === "full") return send(t.full);
    if (result === "deleted") return send(t.missing);
  }
  return send(t.saved);
}
