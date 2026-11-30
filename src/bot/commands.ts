/**
 * Bot commands and button presses: the bot's own settings UI.
 *
 *   /start, /help       the menu (src/bot/menu.ts)
 *   /connect            in a group: link the sender; in DM: how to do that
 *   /groups             connected groups, each with a Leave and disconnect button
 *   /disconnect         sign out every assistant connected with this account
 *
 * Answers go back as webhook replies where one call is enough.
 */

import { nowSeconds } from "../crypto";
import { isOwner, ownerConnected } from "../context";
import { TelegramError } from "../telegram/api";
import {
  displayName,
  type CallbackQuery,
  type ChatFullInfo,
  type InlineKeyboardMarkup,
  type Message,
  type User,
} from "../telegram/types";
import { BOT_ACCOUNT } from "../store";
import { notOwnerText, type BotContext, type WebhookReply } from "./context";
import { topicOf, type Command } from "./extract";
import { addToGroupUrl, mainScreen } from "./menu";
import { revokeAccess, signOutAll } from "./scenes";
import { formatDate, texts } from "./texts";

/** Answer in the same chat, in the same forum topic, as a reply in groups. */
function replyTo(message: Message, text: string, extra: object = {}): WebhookReply {
  const thread = topicOf(message);
  return {
    method: "sendMessage",
    chat_id: message.chat.id,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(thread ? { message_thread_id: thread } : {}),
    ...(message.chat.type === "private"
      ? {}
      : {
          reply_parameters: { message_id: message.message_id, allow_sending_without_reply: true },
        }),
    ...extra,
  };
}

export async function handleCommand(
  ctx: BotContext,
  message: Message,
  command: Command,
): Promise<WebhookReply | null> {
  const user = message.from;
  if (!user || user.is_bot) return null;
  const t = texts(user.language_code);
  const isPrivate = message.chat.type === "private";

  // In groups, stay quiet about commands that are not for us or not ours to answer.
  if (!isPrivate && command.name !== "connect") return null;
  if (!isOwner(ctx, user.id)) return isPrivate ? replyTo(message, notOwnerText(ctx, user)) : null;

  switch (command.name) {
    case "start":
    case "help": {
      await ctx.store.upsertUser({
        user_id: user.id,
        username: user.username,
        first_name: user.first_name,
        language: user.language_code,
      });
      const screen = mainScreen(ctx, user);
      return replyTo(message, screen.text, { reply_markup: screen.reply_markup });
    }

    case "connect":
      if (!ownerConnected(ctx)) return replyTo(message, t.connectFirst);
      if (!isPrivate) return connectHere(ctx, message, user);
      return replyTo(message, t.connectInPrivate(ctx.bot.username), {
        reply_markup: {
          inline_keyboard: [[{ text: t.buttonAddToGroup, url: addToGroupUrl(ctx) }]],
        },
      });

    case "groups":
      return replyTo(message, ...(await groupsMessage(ctx, user)));

    case "disconnect": {
      await signOutAll(ctx);
      // Scenes go on without an assistant: the way to stop them is a press away.
      const running = (await ctx.store.countActiveScenesOf()) > 0;
      return replyTo(
        message,
        t.disconnected,
        running
          ? {
              reply_markup: {
                inline_keyboard: [[{ text: t.buttonStopAllScenes, callback_data: "m:scx" }]],
              },
            }
          : {},
      );
    }

    default:
      return replyTo(message, t.unknownCommand);
  }
}

/** A press on the group picker keyboard older versions sent: put it away. */
export function handleChatShared(message: Message): WebhookReply | null {
  const user = message.from;
  if (!user || !message.chat_shared) return null;
  return replyTo(message, texts(user.language_code).useMenu, {
    reply_markup: { remove_keyboard: true },
  });
}

/** /connect sent inside the group: the sender is a member by definition. */
async function connectHere(
  ctx: BotContext,
  message: Message,
  user: User,
): Promise<WebhookReply | null> {
  // An anonymous admin posts as the group; there is no person to link.
  if (message.sender_chat) return null;
  const text = await connectChat(ctx, user, message.chat.id);
  return text === null ? null : replyTo(message, text);
}

/** Whether `userId` is in `chatId`; Telegram refusing to say counts as no. */
export async function isInChat(ctx: BotContext, chatId: number, userId: number): Promise<boolean> {
  return (await membership(ctx, chatId, userId).catch(() => false)) === true;
}

/**
 * Whether someone is in the chat; "retry" when Telegram failed for another
 * reason than the chat or the member being gone (a 429, a 5xx).
 */
async function membership(
  ctx: BotContext,
  chatId: number,
  userId: number,
): Promise<boolean | "retry"> {
  let member: { status: string; is_member?: boolean };
  try {
    member = await ctx.api.call<{ status: string; is_member?: boolean }>("getChatMember", {
      chat_id: chatId,
      user_id: userId,
    });
  } catch (error) {
    if (error instanceof TelegramError && !chatIsGone(error)) return "retry";
    return false;
  }
  return member.status === "restricted"
    ? member.is_member === true
    : !["left", "kicked"].includes(member.status);
}

/** Whether Telegram says the chat, or the bot's place in it, is gone, as opposed to failing. */
function chatIsGone(error: TelegramError): boolean {
  return (
    error.code === 403 ||
    (error.code === 400 &&
      /chat not found|not a member|kicked|chat was deleted|PEER_ID_INVALID/i.test(
        error.description,
      ))
  );
}

/**
 * Grant the owner access to a group, deciding how much of the stored history
 * they may see: all of it only when the group shows history to new members,
 * which only an admin bot can tell. `gone` when Telegram no longer shows the
 * bot the group: there is nowhere to answer. `retry` when Telegram failed for
 * another reason (rate limit, outage): nothing is known about the group.
 */
async function connectGroup(
  ctx: BotContext,
  user: User,
  chatId: number,
): Promise<{ title: string; full: boolean } | "gone" | "not a group" | "retry"> {
  let chat: ChatFullInfo;
  try {
    chat = await ctx.api.call<ChatFullInfo>("getChat", { chat_id: chatId });
  } catch (error) {
    if (error instanceof TelegramError) return chatIsGone(error) ? "gone" : "retry";
    throw error;
  }
  if (chat.type !== "group" && chat.type !== "supergroup") return "not a group";

  // Public groups always show history to newcomers; private ones say so only to admins.
  const visible = chat.username ? true : chat.has_visible_history;
  await ctx.store.upsertChat({
    chat_id: chat.id,
    type: chat.type,
    title: chat.title,
    username: chat.username,
    is_forum: chat.is_forum,
    visible_history: visible ?? null,
  });
  await ctx.store.upsertUser({
    user_id: user.id,
    username: user.username,
    first_name: user.first_name,
    language: user.language_code,
  });
  const grant = await ctx.store.upsertGrant(
    chat.id,
    "connect",
    visible === true ? 0 : nowSeconds(),
  );
  return { title: chat.title ?? String(chat.id), full: grant.visible_from === 0 };
}

/** /connect: the answer, or null when the bot cannot see the group. */
async function connectChat(ctx: BotContext, user: User, chatId: number): Promise<string | null> {
  const t = texts(user.language_code);
  if (!ownerConnected(ctx)) return t.connectFirst;
  const done = await connectGroup(ctx, user, chatId);
  if (done === "gone") return null;
  if (done === "not a group") return t.notAGroup;
  if (done === "retry") return t.addRetry;
  return t.connected({
    ...done,
    retention: ctx.config.retentionDays,
    name: displayName(user),
  });
}

async function groupsMessage(
  ctx: BotContext,
  user: User,
): Promise<[string, { reply_markup?: InlineKeyboardMarkup }]> {
  const t = texts(user.language_code);
  const grants = await ctx.store.listGrants();
  if (!grants.length) return [t.noGroups, {}];

  const lines = grants.map((grant) =>
    t.groupLine({
      title: grant.title ?? String(grant.chat_id),
      full: grant.visible_from === 0,
      since: formatDate(grant.visible_from),
    }),
  );
  return [
    [t.groupsHeader, ...lines].join("\n"),
    {
      reply_markup: {
        inline_keyboard: grants.map((grant) => [
          {
            text: t.revokeButton((grant.title ?? String(grant.chat_id)).slice(0, 40)),
            callback_data: `rv:${grant.chat_id}`,
          },
        ]),
      },
    },
  ];
}

/** Revoke buttons from /groups. */
export async function handleRevoke(
  ctx: BotContext,
  query: CallbackQuery,
  chatId: number,
): Promise<WebhookReply> {
  const t = texts(query.from.language_code);
  // A second press finds it left already: the same answer, and the list as it is.
  const grant = await ctx.store.getGrant(chatId);
  if (grant && grant.left_at === null) await revokeAccess(ctx, chatId);

  // Refresh the list in place; the answer to the press rides on the webhook reply.
  if (query.message) {
    const [text, extra] = await groupsMessage(ctx, query.from);
    await ctx.api
      .call("editMessageText", {
        chat_id: query.message.chat.id,
        message_id: query.message.message_id,
        text,
        parse_mode: "HTML",
        reply_markup: extra.reply_markup ?? { inline_keyboard: [] },
      })
      .catch(() => undefined);
  }
  return { method: "answerCallbackQuery", callback_query_id: query.id, text: t.revoked };
}

/**
 * Connect or Leave on the notice that someone else added the bot to a group.
 * Nothing about the group is stored until Connect: its id is all the button
 * carries, and a group the bot has left since has nothing to connect.
 */
export async function handleAddPress(
  ctx: BotContext,
  query: CallbackQuery,
  action: "c" | "l",
  chatId: number,
): Promise<WebhookReply> {
  const t = texts(query.from.language_code);
  let text: string;
  if (action === "l") {
    // Connected since the notice went out: leaving now would take its history with it.
    const grant = await ctx.store.getGrant(chatId);
    if (grant && grant.left_at === null) {
      return editNotice(ctx, query, t.addAlreadyConnected);
    }
    const left = await ctx.api
      .call("leaveChat", { chat_id: chatId })
      .then(() => true)
      .catch((error: unknown) => {
        if (error instanceof TelegramError) return false;
        throw error;
      });
    text = left ? t.addLeft : t.addGone;
  } else if (!ownerConnected(ctx)) {
    text = t.connectFirst;
  } else {
    // getChat answers for a public group the bot is not in, so ask about the bot itself.
    const present = await membership(ctx, chatId, ctx.bot.id);
    const done =
      present === "retry"
        ? "retry"
        : present
          ? await connectGroup(ctx, query.from, chatId)
          : "gone";
    // Keep the notice and its buttons: the press can be repeated.
    if (done === "retry") {
      return { method: "answerCallbackQuery", callback_query_id: query.id, text: t.addRetry };
    }
    text =
      done === "gone"
        ? t.addGone
        : done === "not a group"
          ? t.notAGroup
          : t.addConnected({ ...done, retention: ctx.config.retentionDays });
  }
  return editNotice(ctx, query, text);
}

/** Replace the notice with `text`, buttons gone, and answer the press. */
async function editNotice(
  ctx: BotContext,
  query: CallbackQuery,
  text: string,
): Promise<WebhookReply> {
  if (query.message) {
    await ctx.api
      .call("editMessageText", {
        chat_id: query.message.chat.id,
        message_id: query.message.message_id,
        text,
        parse_mode: "HTML",
        link_preview_options: { is_disabled: true },
        reply_markup: { inline_keyboard: [] },
      })
      .catch(() => undefined);
  }
  return { method: "answerCallbackQuery", callback_query_id: query.id };
}

/**
 * A press on a button the assistant sent. Recorded for wait_for_reply and
 * get_message; with `mark_choice`, the keyboard collapses into the one
 * chosen answer so nobody presses twice.
 */
export async function handleAssistantButton(
  ctx: BotContext,
  query: CallbackQuery,
  row: number,
  column: number,
): Promise<WebhookReply> {
  const t = texts(query.from.language_code);
  const answer = (text: string): WebhookReply => ({
    method: "answerCallbackQuery",
    callback_query_id: query.id,
    text,
  });
  const message = query.message;
  if (!message) return answer(t.alreadyAnswered);

  // Buttons are only ever sent in the bot's own chats, never in a user's personal ones.
  const chat = { account_id: BOT_ACCOUNT, chat_id: message.chat.id };
  const stored = await ctx.store.getMessage(chat, message.message_id);
  const buttons = stored?.buttons
    ? (JSON.parse(stored.buttons) as { text: string; data?: string }[][])
    : null;
  const button = buttons?.[row]?.[column];
  if (!stored || !button) return answer(t.alreadyAnswered);

  await ctx.store.insertPress({
    chat_id: message.chat.id,
    message_id: message.message_id,
    callback_id: query.id,
    user_id: query.from.id,
    user_name: query.from.username ? `@${query.from.username}` : displayName(query.from),
    label: button.text,
    data: button.data ?? button.text,
    date: nowSeconds(),
  });

  if (stored.mark_choice) {
    await ctx.api
      .call("editMessageReplyMarkup", {
        chat_id: message.chat.id,
        message_id: message.message_id,
        reply_markup: {
          inline_keyboard: [[{ text: t.pressed(button.text), callback_data: "noop" }]],
        },
      })
      .catch(() => undefined);
    // The question is answered: forget its buttons, so a later edit cannot bring them back.
    await ctx.store.updateOutgoing(chat, message.message_id, {
      buttons: null,
      markChoice: false,
    });
  }
  return answer(t.pressed(button.text));
}
