/**
 * POST /telegram — every update Telegram sends the bot.
 *
 * Two gates before the body is even read: the caller's IP must be in
 * Telegram's published ranges, and X-Telegram-Bot-Api-Secret-Token must match
 * the secret we registered (derived from the bot token, compared in constant
 * time). Either failing is a 403.
 *
 * Past the gates the answer is always 200. Telegram retries anything else,
 * and a retried update is safe anyway — inserts are idempotent — but a retry
 * storm on a poison update would only burn quota.
 *
 * What gets written is deliberately narrow, because D1 bills per row: the
 * owner's private chat only once they have pressed /start (or signed in), a
 * group only while it has a grant, the owner's personal chats only while
 * they keep the bot connected to their account (Telegram Business) and have
 * signed an assistant in. Everything else is read and dropped.
 */

import { rightsOf } from "../access";
import { nowSeconds, timingSafeEqual } from "../crypto";
import { isOwner, ownerConnected } from "../context";
import { holdsSecret } from "../secrets";
import { TelegramError } from "../telegram/api";
import { isTelegramIp } from "../telegram/ip";
import { chatLink, messageLink } from "../links";
import {
  displayName,
  type BusinessBotRights,
  type BusinessConnection,
  type BusinessMessagesDeleted,
  type CallbackQuery,
  type ChatFullInfo,
  type ChatMemberUpdated,
  type Message,
  type MessageReactionUpdated,
  type Update,
  type User,
  type WidgetQuery,
} from "../telegram/types";
import { BOT_ACCOUNT, type Guard } from "../store";
import { notOwnerText, type BotContext, type WebhookReply } from "./context";
import {
  handleAddPress,
  handleAssistantButton,
  handleChatShared,
  handleCommand,
  handleRevoke,
} from "./commands";
import { handleMemoryUndo, handleMenu, takeLimitAnswer } from "./menu";
import { handleGuestPress, onGuestMessage } from "./guest";
import { handleScenePress, sceneReaction, scenePoll, sceneReply, sceneVote } from "./scenes";
import { handleSecret } from "./routine";
import { maybeStart } from "./triggers";
import { parseCommand, realReply, toStored, topicName, topicOf } from "./extract";
import { texts } from "./texts";

function webhookAllowed(request: Request, ctx: Pick<BotContext, "config">): boolean {
  const ip = request.headers.get("cf-connecting-ip");
  if (!ctx.config.skipIpCheck && !isTelegramIp(ip)) return false;
  const secret = request.headers.get("x-telegram-bot-api-secret-token") ?? "";
  return timingSafeEqual(secret, ctx.config.webhookSecret);
}

/** Which guard a chat's messages are written under, or null when they never are. */
function guardFor(ctx: BotContext, message: Message): Guard | null {
  const chat = message.chat;
  if (chat.type === "private") return isOwner(ctx, chat.id) ? "dm" : null;
  if (chat.type === "group" || chat.type === "supergroup") return "group";
  return null;
}

/** Topic names repeat on every message in a topic; skip the write once seen in this isolate. */
const topicNames = new Map<string, string>();

async function learnTopic(ctx: BotContext, message: Message): Promise<void> {
  const thread = topicOf(message);
  const name = topicName(message);
  if (!thread || !name) return;
  const key = `${message.chat.id}:${thread}`;
  if (topicNames.get(key) === name) return;
  await ctx.store.upsertTopic(message.chat.id, thread, name);
  topicNames.set(key, name);
}

/** Business connection id → its owner, so a busy personal chat costs no lookup per message. */
const connectionOwners = new Map<string, number>();

/**
 * Whose account a business update belongs to: the owner's, when it comes
 * through their connection while that is on; else null. Only the owner's
 * connection is ever stored.
 */
async function ownerOf(ctx: BotContext, connectionId: string | undefined): Promise<number | null> {
  if (!connectionId || !ctx.owner) return null;
  const cached = connectionOwners.get(connectionId);
  if (cached !== undefined) return cached;
  const row = await ctx.store.businessConnectionById(connectionId);
  if (!row?.enabled) return null;
  connectionOwners.set(connectionId, ctx.owner.id);
  return ctx.owner.id;
}

// --- handlers --------------------------------------------------------------

async function onMessage(
  ctx: BotContext,
  message: Message,
  edited: boolean,
): Promise<WebhookReply | null> {
  if (message.migrate_to_chat_id) {
    await ctx.store.migrateChat(message.chat.id, message.migrate_to_chat_id);
    return null;
  }

  // Added to a group by someone else: the owner is told, with a link to this very message.
  if (
    !edited &&
    (message.chat.type === "group" || message.chat.type === "supergroup") &&
    message.from &&
    (!isOwner(ctx, message.from.id) || message.from.is_bot) &&
    message.new_chat_members?.some((member) => member.id === ctx.bot.id)
  ) {
    await notifyStranger(ctx, message.chat, message.from, message);
    return null;
  }

  // A key in the private chat is never stored, edited in or not: it can start sessions on the account.
  if (
    message.chat.type === "private" &&
    message.from &&
    holdsSecret(message.text ?? message.caption)
  ) {
    return handleSecret(ctx, { ...message, from: message.from });
  }

  // Nobody owns the bot yet: whoever writes to it hears how to claim it.
  if (!ctx.owner && !edited && message.chat.type === "private" && message.from) {
    return {
      method: "sendMessage",
      chat_id: message.chat.id,
      text: notOwnerText(ctx, message.from),
      parse_mode: "HTML",
    };
  }

  const guard = guardFor(ctx, message);
  if (guard) {
    const stored = toStored(message, ctx.bot);
    const fresh = edited
      ? (await ctx.store.upsertEditedMessage(stored, guard), true)
      : await ctx.store.insertMessage(stored, guard);
    // The message being replied to comes along in full. Keep it too, so the
    // reply makes sense even when the bot never saw the original (it predates
    // the bot, or privacy mode hid it). Ignored if already stored.
    const target = realReply(message);
    const cutoff = nowSeconds() - ctx.config.retentionDays * 86_400;
    if (fresh && !edited && target && target.chat.id === message.chat.id && target.date >= cutoff) {
      await ctx.store.insertMessage(toStored(target, ctx.bot), guard);
    }
    if (fresh && guard === "group") {
      await learnTopic(ctx, message);
      if (message.new_chat_title)
        await ctx.store.renameChat(message.chat.id, message.new_chat_title);
    }
  }

  if (edited) return null;
  if (message.chat_shared) return handleChatShared(message);

  // A number typed for the menu (a limit) is the bot's to take, never a task for Claude.
  if (message.chat.type === "private" && message.from && message.reply_to_message) {
    const taken = await takeLimitAnswer(ctx, { ...message, from: message.from });
    if (taken) return taken === "asked" ? null : taken;
  }

  const command = parseCommand(message, ctx.bot);
  // A reply a scene takes is the scene's: it starts no session. A command, a
  // forward or a message via an inline bot is never a scene's.
  if (
    message.reply_to_message &&
    !command &&
    !message.forward_origin &&
    !message.via_bot &&
    (await sceneReply(ctx, message))
  ) {
    return null;
  }

  // A start that fails must not lose the update: it is told to the user, not retried.
  await maybeStart(ctx, message, command).catch((error: unknown) =>
    console.error(JSON.stringify({ event: "trigger_failed", error: String(error) })),
  );
  if (command) {
    return handleCommand(ctx, message, command);
  }
  return null;
}

/** Whether the owner is in `chatId`; Telegram refusing to say counts as no. */
async function ownerIsIn(ctx: BotContext, chatId: number, ownerId: number): Promise<boolean> {
  const member = await ctx.api
    .call<{ status: string; is_member?: boolean }>("getChatMember", {
      chat_id: chatId,
      user_id: ownerId,
    })
    .catch(() => null);
  if (!member) return false;
  return member.status === "restricted"
    ? member.is_member === true
    : !["left", "kicked"].includes(member.status);
}

/**
 * Someone other than the owner added the bot to a chat. Nothing of the chat
 * is stored and the bot says nothing there; the owner gets one message with
 * Connect and Leave. `added` is the service message in a group (the one thing
 * with a message to link); a channel has none.
 */
async function notifyStranger(
  ctx: BotContext,
  chat: Message["chat"],
  adder: User,
  added: Message | null,
): Promise<void> {
  const owner = await ctx.store.getOwner();
  // Only while the policy is "tell me": the other policies were acted on when the bot was added.
  if (!owner || owner.stranger_adds !== "notify") return;
  const t = texts(owner.language);
  const target = { chat_id: chat.id, type: chat.type, username: chat.username ?? null };
  const link = added
    ? messageLink(target, added.message_id, null, ctx.bot.username)
    : chatLink(target, ctx.bot.username);
  const who = adder.username ? `${displayName(adder)} (@${adder.username})` : displayName(adder);
  const lines = [
    t.strangerAdded({ who, title: chat.title ?? String(chat.id), link }),
    ...((await ownerIsIn(ctx, chat.id, owner.user_id)) ? [] : [t.strangerNotMember]),
    t.strangerSettingsHint,
  ];
  await ctx.api.call("sendMessage", {
    chat_id: owner.user_id,
    text: lines.join("\n\n"),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: {
      inline_keyboard: [
        [
          // A channel is no group to connect.
          ...(chat.type === "channel"
            ? []
            : [{ text: t.buttonAddConnect, callback_data: `add:c:${chat.id}` }]),
          { text: t.buttonAddLeave, callback_data: `add:l:${chat.id}` },
        ],
      ],
    },
  });
}

/** The bot itself was added to, removed from, or promoted in a chat. */
async function onMyChatMember(
  ctx: BotContext,
  update: ChatMemberUpdated,
): Promise<WebhookReply | null> {
  const chat = update.chat;
  const channel = chat.type === "channel";
  if (chat.type !== "group" && chat.type !== "supergroup" && !channel) return null;

  const was = update.old_chat_member.status;
  const now = update.new_chat_member.status;
  const present = (status: string) => !["left", "kicked"].includes(status);

  if (!present(now)) {
    // The bot left because the owner disconnected the group: the history stays until retention.
    if (!channel && !(await ctx.store.getGrant(chat.id))?.left_at) {
      await ctx.store.deleteChat(chat.id);
    }
    return null;
  }

  const isAdmin = now === "administrator" || now === "creator";

  if (!present(was)) {
    // Just added. The owner adding the bot gets access; anyone else, whatever the owner chose.
    const adder = update.from;
    if (!isOwner(ctx, adder.id) || adder.is_bot) {
      const owner = await ctx.store.getOwner();
      if (!owner || owner.stranger_adds === "leave") {
        await ctx.api.call("leaveChat", { chat_id: chat.id }).catch(() => undefined);
      } else if (channel) {
        // No service message in a channel to link: the notice comes from here.
        await notifyStranger(ctx, chat, adder, null);
      }
      // In a group the notice follows the service message that has the link.
      return null;
    }
    if (channel) return null;
    if (!ownerConnected(ctx)) {
      // Say why before going, so the adder knows what to do.
      await ctx.api
        .call("sendMessage", {
          chat_id: chat.id,
          text: texts(adder.language_code).leavingNotConnected(displayName(adder)),
          parse_mode: "HTML",
        })
        .catch(() => undefined);
      await ctx.api.call("leaveChat", { chat_id: chat.id }).catch(() => undefined);
      return null;
    }

    await ctx.store.upsertChat({
      chat_id: chat.id,
      type: chat.type,
      title: chat.title,
      username: chat.username,
      is_forum: chat.is_forum,
      bot_is_admin: isAdmin,
    });
    await ctx.store.upsertUser({
      user_id: adder.id,
      username: adder.username,
      first_name: adder.first_name,
      language: adder.language_code,
    });
    // Nothing older than this moment exists for the bot, so there is nothing to hide.
    await ctx.store.upsertGrant(chat.id, "added_bot", 0);

    const t = texts(adder.language_code);
    return {
      method: "sendMessage",
      chat_id: chat.id,
      parse_mode: "HTML",
      text: t.addedGreeting({
        name: displayName(adder),
        retention: ctx.config.retentionDays,
        privacyOn: !ctx.bot.canReadAll,
        admin: isAdmin,
      }),
    };
  }

  // Promoted or demoted. An admin bot can see whether history is visible to newcomers.
  let visible: boolean | null = null;
  if (isAdmin) {
    const info = await ctx.api
      .call<ChatFullInfo>("getChat", { chat_id: chat.id })
      .catch(() => null);
    visible = info?.has_visible_history ?? null;
  }
  await ctx.store.upsertChat({
    chat_id: chat.id,
    type: chat.type,
    title: chat.title,
    username: chat.username,
    is_forum: chat.is_forum,
    bot_is_admin: isAdmin,
    visible_history: visible,
  });
  return null;
}

async function onCallback(ctx: BotContext, query: CallbackQuery): Promise<WebhookReply | null> {
  const data = query.data ?? "";

  const add = /^add:([cl]):(-?\d+)$/.exec(data);
  if (add) {
    if (!isOwner(ctx, query.from.id)) {
      return {
        method: "answerCallbackQuery",
        callback_query_id: query.id,
        text: notOwnerText(ctx, query.from).replace(/<[^>]+>/g, ""),
      };
    }
    return handleAddPress(ctx, query, add[1] as "c" | "l", Number(add[2]));
  }

  const revoke = /^rv:(-?\d+)$/.exec(data);
  if (revoke) {
    if (!isOwner(ctx, query.from.id)) {
      return {
        method: "answerCallbackQuery",
        callback_query_id: query.id,
        text: notOwnerText(ctx, query.from).replace(/<[^>]+>/g, ""),
      };
    }
    return handleRevoke(ctx, query, Number(revoke[1]));
  }

  const undo = /^mu(!?):(\d+)(?::(\d+))?$/.exec(data);
  if (undo) {
    return handleMemoryUndo(ctx, query, Number(undo[2]), undo[1] ? null : Number(undo[3] ?? 0));
  }

  const menu = /^m:([\w:-]{1,60})$/.exec(data);
  if (menu) return handleMenu(ctx, query, menu[1]);

  if (data.startsWith("s:")) return handleScenePress(ctx, query);

  // A button answer_guest put on a guest call's message, with the revision of its keyboard.
  const guest = /^g:([0-9a-z]{1,8}):(\d+)\.(\d+)$/.exec(data);
  if (guest) return handleGuestPress(ctx, query, guest[1], Number(guest[2]), Number(guest[3]));

  const press = /^cb:(\d+)\.(\d+)$/.exec(data);
  if (press) return handleAssistantButton(ctx, query, Number(press[1]), Number(press[2]));

  return {
    method: "answerCallbackQuery",
    callback_query_id: query.id,
    text: texts(query.from.language_code).alreadyAnswered,
  };
}

/** Reactions are kept only on the bot's own messages — they are answers to it. */
async function onReaction(ctx: BotContext, update: MessageReactionUpdated): Promise<void> {
  const user = update.user;
  if (!user) return;
  const emoji = update.new_reaction
    .map((reaction) => (reaction.type === "emoji" ? reaction.emoji : `[${reaction.type}]`))
    .filter(Boolean)
    .join("");
  // A scene finds its message by its link, whatever retention did to the stored copy.
  if (emoji && !user.is_bot) {
    await sceneReaction(ctx, update.chat.id, update.message_id, user, emoji);
  }
  const stored = await ctx.store.getMessage(
    { account_id: BOT_ACCOUNT, chat_id: update.chat.id },
    update.message_id,
  );
  if (!stored?.outgoing) return;

  if (!emoji) {
    await ctx.store.deleteReaction(update.chat.id, update.message_id, user.id);
    return;
  }
  await ctx.store.setReaction({
    chat_id: update.chat.id,
    message_id: update.message_id,
    user_id: user.id,
    user_name: user.username ? `@${user.username}` : displayName(user),
    emoji,
    date: update.date || nowSeconds(),
  });
}

const SHOWN_RIGHTS: (keyof BusinessBotRights)[] = [
  "can_reply",
  "can_read_messages",
  "can_delete_sent_messages",
];

/**
 * The user connected the bot to their account, changed what it may do, or
 * disconnected it. They are told what their assistant can now do, in their
 * private chat with the bot; turning it off deletes everything it brought.
 */
async function onBusinessConnection(
  ctx: BotContext,
  connection: BusinessConnection,
): Promise<WebhookReply | null> {
  const owner = connection.user;
  const t = texts(owner.language_code);
  const say = (text: string): WebhookReply => ({
    method: "sendMessage",
    chat_id: connection.user_chat_id,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  });

  connectionOwners.delete(connection.id);
  // Nothing of anyone else's is stored, so nothing is to be dropped.
  if (!isOwner(ctx, owner.id)) {
    return connection.is_enabled ? say(notOwnerText(ctx, owner)) : null;
  }
  if (!connection.is_enabled) {
    await ctx.store.dropPersonal(owner.id);
    return say(t.businessOff);
  }

  const rights = connection.rights ?? {};
  const before = await ctx.store.getBusinessConnection();
  await ctx.store.upsertUser({
    user_id: owner.id,
    username: owner.username,
    first_name: owner.first_name,
    language: owner.language_code,
  });
  await ctx.store.upsertBusinessConnection({
    connection_id: connection.id,
    rights: JSON.stringify(rights),
    enabled: true,
  });

  const changed = before?.enabled === 1 && before.connection_id === connection.id;
  const previous = before ? rightsOf(before) : {};
  if (changed && SHOWN_RIGHTS.every((right) => !previous[right] === !rights[right])) return null;
  return say(
    t.business({
      changed,
      reply: rights.can_reply === true,
      read: rights.can_read_messages === true,
      delete: rights.can_delete_sent_messages === true,
      retention: ctx.config.retentionDays,
      signedIn: ownerConnected(ctx),
    }),
  );
}

/** A message in one of a user's personal chats: theirs, the other person's, or sent by us for them. */
async function onBusinessMessage(
  ctx: BotContext,
  message: Message,
  edited: boolean,
): Promise<void> {
  if (message.chat.type !== "private") return;
  const owner = await ownerOf(ctx, message.business_connection_id);
  if (owner === null) return;

  // No per-isolate cache here: the row goes when the connection ends or the
  // chat falls out of retention, and must come back with the next message.
  // An unchanged name costs a read, not a write.
  const chat = message.chat;
  await ctx.store.upsertPersonalChat(owner, {
    chat_id: chat.id,
    title: [chat.first_name, chat.last_name].filter(Boolean).join(" ") || null,
    username: chat.username ?? null,
  });

  const stored = toStored(message, ctx.bot, owner);
  if (edited) {
    await ctx.store.upsertEditedMessage(stored, "personal");
    return;
  }
  const fresh = await ctx.store.insertMessage(stored, "personal");
  const target = realReply(message);
  const cutoff = nowSeconds() - ctx.config.retentionDays * 86_400;
  if (fresh && target && target.chat.id === chat.id && target.date >= cutoff) {
    await ctx.store.insertMessage(toStored(target, ctx.bot, owner), "personal");
  }
}

/** The user or the other person deleted messages in a personal chat; so do we. */
async function onBusinessDeleted(ctx: BotContext, deleted: BusinessMessagesDeleted): Promise<void> {
  const owner = await ownerOf(ctx, deleted.business_connection_id);
  if (owner === null) return;
  await ctx.store.deleteMessages(
    { account_id: owner, chat_id: deleted.chat.id },
    deleted.message_ids,
  );
}

/**
 * A tap inside a widget the bot sent. The widget waits 15 seconds for an
 * answer, which no session can give in time: the bot answers itself, and
 * keeps the tap like a button press, for the session to read (wait_for_reply)
 * and act on by changing the widget's state. Only the bot's own widgets count.
 */
async function onWidgetQuery(ctx: BotContext, query: WidgetQuery): Promise<WebhookReply> {
  const answer = (data: string): WebhookReply => ({
    method: "answerWidgetQuery",
    widget_query_id: query.id,
    data,
  });
  if (!query.chat || !query.message_id) return answer("unknown");
  const stored = await ctx.store.getMessage(
    { account_id: BOT_ACCOUNT, chat_id: query.chat.id },
    query.message_id,
  );
  if (!stored?.outgoing || stored.file_kind !== "widget") return answer("unknown");
  await ctx.store.insertPress({
    chat_id: query.chat.id,
    message_id: query.message_id,
    callback_id: query.id,
    user_id: query.from.id,
    user_name: query.from.username ? `@${query.from.username}` : displayName(query.from),
    label: query.data,
    data: query.data,
    date: nowSeconds(),
  });
  return answer("ok");
}

async function dispatch(ctx: BotContext, update: Update): Promise<WebhookReply | null> {
  if (update.message) return onMessage(ctx, update.message, false);
  if (update.edited_message) return onMessage(ctx, update.edited_message, true);
  if (update.my_chat_member) return onMyChatMember(ctx, update.my_chat_member);
  if (update.callback_query) return onCallback(ctx, update.callback_query);
  if (update.message_reaction) {
    await onReaction(ctx, update.message_reaction);
    return null;
  }
  if (update.business_connection) return onBusinessConnection(ctx, update.business_connection);
  if (update.business_message) {
    await onBusinessMessage(ctx, update.business_message, false);
    return null;
  }
  if (update.edited_business_message) {
    await onBusinessMessage(ctx, update.edited_business_message, true);
    return null;
  }
  if (update.deleted_business_messages) {
    await onBusinessDeleted(ctx, update.deleted_business_messages);
    return null;
  }
  if (update.guest_message) {
    await onGuestMessage(ctx, update.guest_message);
    return null;
  }
  if (update.widget_query) return onWidgetQuery(ctx, update.widget_query);
  if (update.poll_answer) {
    await sceneVote(ctx, update.poll_answer);
    return null;
  }
  if (update.poll) {
    await scenePoll(ctx, update.poll);
    return null;
  }
  return null;
}

export async function handleWebhook(
  request: Request,
  makeContext: () => Promise<BotContext>,
  base: Pick<BotContext, "config">,
): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 });
  if (!webhookAllowed(request, base)) return new Response(null, { status: 403 });

  let update: Update;
  try {
    update = await request.json<Update>();
  } catch {
    return new Response(null, { status: 200 });
  }

  try {
    const ctx = await makeContext();
    const reply = await dispatch(ctx, update);
    if (reply) return Response.json(reply);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: "webhook_error",
        update_id: update.update_id,
        error: error instanceof Error ? error.message : String(error),
        telegram: error instanceof TelegramError ? error.description : undefined,
      }),
    );
    // A press left unanswered keeps spinning in the user's client.
    if (update.callback_query) {
      return Response.json({
        method: "answerCallbackQuery",
        callback_query_id: update.callback_query.id,
        text: "Something went wrong. Try again.",
      });
    }
  }
  return new Response(null, { status: 200 });
}
