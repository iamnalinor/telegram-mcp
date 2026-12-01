/**
 * Turn a Telegram message into the row we keep.
 *
 * Text and caption are one field. An attachment has one entry per file
 * (the largest photo size, the document, the voice note…). The rest of
 * the things a model will want to filter on — was the bot mentioned, which
 * forum topic, what is it replying to — are worked out once, here.
 */

import { BOT_ACCOUNT, type StoredAttachment, type StoredMessage } from "../store";
import {
  displayName,
  type FileBase,
  type Message,
  type MessageEntity,
  type PhotoSize,
  type User,
} from "../telegram/types";

export interface BotIdentity {
  id: number;
  username: string;
  /** The bot's other usernames (BOT_USERNAMES): a tag by any of them names it. */
  aliases?: string[];
}

/** Every @handle that names the bot, lower-cased. */
function handlesOf(bot: BotIdentity): string[] {
  return [bot.username, ...(bot.aliases ?? [])].map((name) => `@${name}`.toLowerCase());
}

const RICH_TEXT_LIMIT = 20_000;

/**
 * The readable text of a rich message. Its blocks nest (lists, tables,
 * details) and Telegram adds kinds all the time, so this walks whatever is
 * there and keeps the strings: blocks on lines of their own, a table's row on
 * one line, inline pieces run together.
 */
export function richText(value: unknown, links = false, join = "\n", depth = 0): string {
  if (typeof value === "string") return value;
  if (!value || typeof value !== "object" || depth > 24) return "";
  const read = (part: unknown, separator = "") => richText(part, links, separator, depth + 1);
  if (Array.isArray(value)) {
    const row = join === "\n" && value.every((item) => Array.isArray(item)) ? " | " : join;
    return value
      .map((item) => read(item, Array.isArray(item) ? row : join))
      .filter(Boolean)
      .join(join);
  }
  const node = value as Record<string, unknown>;
  const credit = read(node.credit);
  const label = read(node.text);
  // RichTextUrl has a type tag, while RichMessageButton has only its text and action.
  if (
    links &&
    (node.type === "url" || (node.type === undefined && "text" in node)) &&
    typeof node.url === "string" &&
    node.url !== label
  ) {
    return label ? `${label} (${node.url})` : node.url;
  }
  return [
    read(node.label),
    read(node.summary),
    label,
    // A formula's LaTeX; a custom emoji's plain emoji.
    typeof node.expression === "string" ? `$${node.expression}$` : "",
    read(node.alternative_text),
    read(node.cells, "\n"),
    read(node.items, "\n"),
    read(node.blocks, "\n"),
    // Buttons may appear inline or as a row.
    read(node.buttons, " | "),
    read(node.button),
    read(node.caption),
    credit && `— ${credit}`,
  ]
    .filter(Boolean)
    .join(join === "" ? "" : " ");
}

const EXTENSIONS: Record<string, string> = {
  photo: "jpg",
  video: "mp4",
  animation: "mp4",
  audio: "mp3",
  voice: "ogg",
  video_note: "mp4",
  sticker: "webp",
  live_photo: "mp4",
};

function largestPhoto(sizes: PhotoSize[] | undefined): FileBase | undefined {
  if (!Array.isArray(sizes) || !sizes.length) return;
  const largest = sizes.reduce((best, size) =>
    size.width * size.height > best.width * best.height ? size : best,
  );
  return { ...largest, mime_type: "image/jpeg" };
}

type Media = [kind: string, file: FileBase | undefined];

/** List items, quotes, collages, slideshows and details can contain blocks. */
function* richMedia(value: unknown): Generator<Media> {
  if (Array.isArray(value)) {
    for (const item of value) yield* richMedia(item);
    return;
  }
  if (!value || typeof value !== "object") return;
  const block = value as Record<string, unknown>;
  switch (block.type) {
    case "photo":
      yield ["photo", largestPhoto(block.photo as PhotoSize[] | undefined)];
      break;
    case "voice_note":
      yield ["voice", block.voice_note as FileBase | undefined];
      break;
    case "animation":
    case "audio":
    case "document":
    case "video":
      yield [block.type, block[block.type] as FileBase | undefined];
      break;
  }
  yield* richMedia(block.blocks);
  yield* richMedia(block.items);
}

function filesOf(message: Message): StoredAttachment[] {
  const media: Media[] = [
    // Telegram repeats an animation as a document for older clients.
    ["document", message.animation ? undefined : message.document],
    ["photo", largestPhoto(message.photo)],
    ["video", message.video],
    ["animation", message.animation],
    ["audio", message.audio],
    ["voice", message.voice],
    ["video_note", message.video_note],
    ["sticker", message.sticker],
    ["live_photo", message.live_photo],
    ["photo", message.photo?.length ? undefined : largestPhoto(message.live_photo?.photo)],
    ...richMedia(message.rich_message?.blocks),
  ];
  for (const item of message.paid_media?.paid_media ?? []) {
    if (item.type === "photo") media.push(["photo", largestPhoto(item.photo)]);
    if (item.type === "video") media.push(["video", item.video]);
    if (item.type === "live_photo") {
      media.push(["photo", largestPhoto(item.live_photo.photo)], ["live_photo", item.live_photo]);
    }
  }

  const files: StoredAttachment[] = [];
  for (const [kind, file] of media) {
    if (!file?.file_id) continue;
    const extension = EXTENSIONS[kind];
    const suffix = files.length ? `_${files.length + 1}` : "";
    files.push({
      file_kind: kind,
      file_id: file.file_id,
      file_name:
        file.file_name ??
        (extension ? `${kind}_${message.message_id}${suffix}.${extension}` : null),
      file_mime: file.mime_type ?? null,
      file_size: file.file_size ?? null,
    });
  }
  return files;
}

/** Text for messages that carry none of their own, so search and listings still say something. */
function describeNonText(message: Message): string {
  if (message.sticker)
    return message.sticker.emoji ? `[sticker ${message.sticker.emoji}]` : "[sticker]";
  if (message.venue) return `[venue ${message.venue.title}, ${message.venue.address}]`;
  if (message.location) {
    return `[location ${message.location.latitude}, ${message.location.longitude}]`;
  }
  if (message.contact) {
    const name = [message.contact.first_name, message.contact.last_name].filter(Boolean).join(" ");
    return `[contact ${name} ${message.contact.phone_number}]`;
  }
  if (message.poll) {
    return `[poll] ${message.poll.question} — ${message.poll.options.map((o) => o.text).join(" / ")}`;
  }
  if (message.checklist) {
    const tasks = message.checklist.tasks.map(
      (task) => `${task.completion_date ? "[x]" : "[ ]"} ${task.text}`,
    );
    return [`[checklist] ${message.checklist.title}`, ...tasks].join("\n");
  }
  if (message.dice) return `[dice ${message.dice.emoji} ${message.dice.value}]`;
  if (message.game) return `[game] ${message.game.title} — ${message.game.description}`;
  if (message.invoice) return `[invoice] ${message.invoice.title} — ${message.invoice.description}`;
  if (message.story) {
    const chat = message.story.chat;
    return `[story from ${chat.title ?? (chat.username ? `@${chat.username}` : "a user")}]`;
  }
  if (message.giveaway) {
    const prize = message.giveaway.prize_description;
    return `[giveaway: ${message.giveaway.winner_count} winners${prize ? `, ${prize}` : ""}]`;
  }
  if (message.paid_media) return `[paid media, ${message.paid_media.star_count} stars]`;
  // Only the id: the pinned text is someone else's words, and would read as the pinner's.
  if (message.pinned_message) return `[pinned #${message.pinned_message.message_id}]`;
  if (message.forum_topic_created) return `[topic created: ${message.forum_topic_created.name}]`;
  if (message.forum_topic_edited?.name)
    return `[topic renamed: ${message.forum_topic_edited.name}]`;
  if (message.new_chat_title) return `[chat renamed: ${message.new_chat_title}]`;
  if (message.widget) return "[widget]";
  return "";
}

function originName(message: Message): string | null {
  const origin = message.forward_origin;
  if (!origin) return null;
  if (origin.sender_user) {
    const user = origin.sender_user;
    return user.username ? `${displayName(user)} (@${user.username})` : displayName(user);
  }
  if (origin.sender_user_name) return origin.sender_user_name;
  const chat = origin.sender_chat ?? origin.chat;
  return chat?.title ?? chat?.username ?? "unknown";
}

/** Whether a message says or carries anything: not a service message. */
export function hasContent(message: Message): boolean {
  return Boolean(
    message.text ||
    message.caption ||
    message.location ||
    message.contact ||
    message.poll ||
    message.checklist ||
    message.rich_message ||
    message.widget ||
    filesOf(message).length,
  );
}

/**
 * In a forum, every message that is not an explicit reply arrives with
 * `reply_to_message` set to the topic's creation message. That is the
 * thread, not a reply, and must not read as one.
 */
export function realReply(message: Message): Message | undefined {
  const reply = message.reply_to_message;
  if (!reply || reply.forum_topic_created) return undefined;
  return reply;
}

/** The forum topic a message belongs to, or null outside forums (and in General). */
export function topicOf(message: Message): number | null {
  return message.is_topic_message && message.message_thread_id ? message.message_thread_id : null;
}

/** The topic's name, when this message carries it (see `realReply`). */
export function topicName(message: Message): string | null {
  if (!topicOf(message)) return null;
  if (message.forum_topic_created) return message.forum_topic_created.name;
  if (message.forum_topic_edited?.name) return message.forum_topic_edited.name;
  return message.reply_to_message?.forum_topic_created?.name ?? null;
}

function entityText(text: string, entity: MessageEntity): string {
  // Entity offsets are UTF-16 code units, which is exactly what JS strings index by.
  return text.slice(entity.offset, entity.offset + entity.length);
}

function quoteOf(message: Message): string | null {
  if (message.quote?.text) return message.quote.text;
  const external = message.external_reply;
  if (external) {
    const where = external.chat?.title ?? external.chat?.username ?? "another chat";
    return `[reply to a message in ${where}]`;
  }
  return null;
}

export function mentionsBot(message: Message, bot: BotIdentity): boolean {
  if (message.chat.type === "private") return true;
  return tagsBot(message, bot) || realReply(message)?.from?.id === bot.id;
}

/** The message names the bot: @username, a text mention, or a command addressed to it. */
export function tagsBot(message: Message, bot: BotIdentity): boolean {
  const handles = handlesOf(bot);
  const text = bodyOf(message);
  const entities = message.entities ?? message.caption_entities ?? [];
  for (const entity of entities) {
    const written = entityText(text, entity).toLowerCase();
    if (entity.type === "mention" && handles.includes(written)) return true;
    if (entity.type === "text_mention" && entity.user?.id === bot.id) return true;
    if (entity.type === "bot_command" && handles.some((handle) => written.endsWith(handle))) {
      return true;
    }
  }
  // Telegram marks @mentions as entities; plain text is the fallback for clients that do not.
  return handles.some((handle) =>
    new RegExp(`(^|[^\\w])${handle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text),
  );
}

/** What the message says: its text or caption, or a rich message's blocks read as text. */
export function bodyOf(message: Message, links = false): string {
  return (
    message.text ??
    message.caption ??
    (message.rich_message
      ? richText(message.rich_message.blocks, links).slice(0, RICH_TEXT_LIMIT)
      : "")
  );
}

/** A bot's @username when it is a well-formed one, else "" — "some inline bot". */
function botHandle(bot: User): string {
  return bot.username && /^\w{1,64}$/.test(bot.username) ? bot.username : "";
}

function senderOf(message: Message): {
  id: number | null;
  name: string | null;
  username: string | null;
} {
  const user: User | undefined = message.from;
  if (message.sender_chat) {
    // Anonymous admins and channel posts speak as the chat.
    return {
      id: message.sender_chat.id,
      name: message.sender_chat.title ?? null,
      username: message.sender_chat.username ?? null,
    };
  }
  if (!user) return { id: null, name: null, username: null };
  return { id: user.id, name: displayName(user), username: user.username ?? null };
}

/**
 * @param owner for a message from a business connection: the user whose
 *   account it belongs to. Their own messages count as outgoing, and the ones
 *   the bot sent for them are marked as sent by them.
 */
export function toStored(message: Message, bot: BotIdentity, owner?: number): StoredMessage {
  const [file, ...extra] = filesOf(message);
  const sender = senderOf(message);
  const body = bodyOf(message, true);
  const text = body || describeNonText(message);
  const viaBot =
    owner !== undefined && message.from?.id === owner && message.sender_business_bot?.id === bot.id;

  return {
    account_id: owner ?? BOT_ACCOUNT,
    chat_id: message.chat.id,
    message_id: message.message_id,
    date: message.date,
    edited_at: message.edit_date ?? null,
    thread_id: topicOf(message),
    from_id: sender.id,
    from_name: sender.name,
    from_username: sender.username,
    forwarded_from: originName(message),
    text,
    reply_to_id: realReply(message)?.message_id ?? null,
    quote: quoteOf(message),
    mentions_bot: owner === undefined && mentionsBot(message, bot),
    outgoing: message.from?.id === (owner ?? bot.id),
    // A widget has no file to fetch; its kind alone says what the message is.
    file_kind: file?.file_kind ?? (message.widget ? "widget" : null),
    file_id: file?.file_id ?? null,
    file_name: file?.file_name ?? null,
    file_mime: file?.file_mime ?? null,
    file_size: file?.file_size ?? null,
    file_attachments:
      message.rich_message || message.live_photo || message.paid_media || extra.length
        ? JSON.stringify(extra)
        : null,
    is_rich: Boolean(message.rich_message),
    buttons: null,
    mark_choice: false,
    sent_by: viaBot ? owner : null,
    // Only a real handle is kept: a bot's display name is free text and could pose as a marker.
    via_bot: message.via_bot ? botHandle(message.via_bot) : null,
    as_chat: message.sender_chat !== undefined,
    session_id: null,
    album: message.media_group_id ?? null,
  };
}

export interface Command {
  name: string;
  args: string;
}

/**
 * `/name@bot args` → { name, args }. A command addressed to another bot is
 * not ours; a bare `/name` in a group is ours too, as Telegram delivers it.
 */
export function parseCommand(message: Message, bot: BotIdentity): Command | null {
  const text = message.text ?? "";
  const match = /^\/([a-zA-Z0-9_]{1,32})(?:@([a-zA-Z0-9_]{3,64}))?(?:\s+([\s\S]*))?$/.exec(
    text.trim(),
  );
  if (!match) return null;
  const [, name, target, args] = match;
  if (target && !handlesOf(bot).includes(`@${target.toLowerCase()}`)) return null;
  return { name: name.toLowerCase(), args: (args ?? "").trim() };
}
