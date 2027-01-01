import { nowSeconds, sign, verify } from "../crypto";
import { nextScheduledTime, runScheduledTask, scheduleDetails } from "../schedules";
import type { ScheduledTask } from "../store";
import type { Message, User } from "../telegram/types";
import type { BotContext, WebhookReply } from "./context";
import type { Screen } from "./menu";
import { escapeHtml, texts } from "./texts";

const button = (text: string, screen: string) => ({ text, callback_data: `m:${screen}` });
const editorMarker = "⏱";

const en = {
  title: "Scheduled tasks",
  button: "⏰ Schedule",
  intro: "Each run goes to the assistant chosen at that moment.",
  ask: "Easiest is to ask your assistant: “every day at 9 send me the news”.",
  none: "No tasks yet.",
  add: "➕ Add by hand",
  edit: "Edit",
  remove: "Delete",
  confirm: "Delete this scheduled task?",
  run: "Run now",
  pause: "Pause",
  resume: "Turn on",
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
  full: "There are already 30 scheduled tasks.",
  invalid:
    "Check the format. Reply again with a title, a five-field cron expression, an IANA time zone and the task brief.",
  expired: "This editor has expired. Open Scheduled tasks to start again.",
  alreadySaved: "This edit has already been processed.",
  missing: "This scheduled task is gone.",
  instructions:
    "Reply with four parts on separate lines: title, five-field cron expression, IANA time zone and a self-contained task brief. The brief may span several lines.",
  example:
    "Daily digest\n0 9 * * *\nEurope/Moscow\nSummarize yesterday's news about SQLite and send it to me.",
};

const ru: typeof en = {
  title: "Задачи по расписанию",
  button: "⏰ Расписание",
  intro: "Каждый запуск выполняет ассистент, выбранный в этот момент.",
  ask: "Проще всего попросить ассистента: «каждый день в 9 — сводка новостей».",
  none: "Задач пока нет.",
  add: "➕ Добавить вручную",
  edit: "Изменить",
  remove: "Удалить",
  confirm: "Удалить эту задачу по расписанию?",
  run: "Запустить сейчас",
  pause: "Приостановить",
  resume: "Включить",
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
  full: "Уже создано 30 задач по расписанию.",
  invalid:
    "Проверьте формат. Ответьте ещё раз, указав название, cron из пяти полей, часовой пояс IANA и описание задачи.",
  expired: "Время редактирования истекло. Откройте список задач и попробуйте снова.",
  alreadySaved: "Этот ответ уже обработан.",
  missing: "Эта задача уже удалена.",
  instructions:
    "Ответьте на это сообщение. На отдельных строках укажите название, cron из пяти полей, часовой пояс IANA и самодостаточное описание задачи. Описание может занимать несколько строк.",
  example:
    "Дайджест\n0 9 * * *\nEurope/Moscow\nСобрать вчерашние новости о SQLite и прислать сводку.",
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
    // What the owner agrees to, in full: nothing runs before they have seen it.
    text: asks
      ? `${t.proposed}\n\n<b>${escapeHtml(task.title)}</b>\n\n${whatAndWhen(task)}`
      : `${t.saved}\n<b>${escapeHtml(task.title)}</b>`,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: asks
        ? [[button(t.resume, `st:resume:${task.id}`), button(t.remove, `st:del:${task.id}`)]]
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
        [button(t.add, "st:add")],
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

async function scheduleEditor(
  ctx: BotContext,
  user: User,
  id: string,
  template: string,
  retry = false,
) {
  const t = copy(user.language_code);
  const marker = await sign(ctx.config.signingKey, "schedule-editor", { id }, 3600);
  return {
    chat_id: user.id,
    text: `${retry ? t.invalid : t.instructions}\n\n<pre>${escapeHtml(template)}</pre>\n${editorMarker} <tg-spoiler>${marker}</tg-spoiler>`,
    parse_mode: "HTML",
    reply_markup: { force_reply: true },
  };
}

async function askForSchedule(ctx: BotContext, user: User, id: string, template: string) {
  await ctx.api.call("sendMessage", await scheduleEditor(ctx, user, id, template));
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
  const t = copy(message.from.language_code);
  const send = (text: string): WebhookReply => ({
    method: "sendMessage",
    chat_id: message.chat.id,
    text,
    reply_markup: { inline_keyboard: [[scheduleMenuButton(message.from?.language_code)]] },
  });
  const editor = await verify<{ id: string }>(ctx.config.signingKey, "schedule-editor", marker[1]);
  if (!editor) return send(t.expired);
  const { id } = editor;
  const [title = "", cron = "", timezone = "", ...lines] = (message.text ?? "").split(/\r?\n/);
  let task;
  try {
    task = {
      id: id === "new" ? `t_${message.message_id}` : id,
      ...scheduleDetails({ title, cron, timezone, brief: lines.join("\n") }),
    };
  } catch {
    return {
      method: "sendMessage",
      ...(await scheduleEditor(ctx, message.from, id, t.example, true)),
    };
  }
  if (id !== "new") {
    if (!(await ctx.store.editScheduledTask(task, message.message_id))) {
      return send((await ctx.store.scheduledTask(task.id)) ? t.alreadySaved : t.missing);
    }
  } else {
    const result = await ctx.store.addScheduledTask(task);
    if (result === "full") return send(t.full);
    if (result === "deleted") return send(t.missing);
  }
  return send(t.saved);
}
