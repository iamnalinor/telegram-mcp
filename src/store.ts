/**
 * Every SQL statement the connector runs.
 *
 * Kept in one place so the cost of each path is visible: D1 bills rows read
 * and written per account, and the free plan stops all queries for the rest
 * of the day once either cap is hit. See src/schema.ts for why `messages`
 * carries no secondary index.
 */

import { nowSeconds } from "./crypto";
import { redactSecrets } from "./secrets";

export interface StoredAttachment {
  file_kind: string;
  file_id: string;
  file_name: string | null;
  file_mime: string | null;
  file_size: number | null;
}

export interface StoredMessage {
  /** 0 for the bot's own chats; the user's id for their personal chats (see schema). */
  account_id: number;
  chat_id: number;
  message_id: number;
  date: number;
  edited_at: number | null;
  thread_id: number | null;
  from_id: number | null;
  from_name: string | null;
  from_username: string | null;
  forwarded_from: string | null;
  text: string;
  reply_to_id: number | null;
  /** Highlighted part of the replied-to message, or a note about a cross-chat reply. */
  quote: string | null;
  mentions_bot: boolean;
  outgoing: boolean;
  file_kind: string | null;
  file_id: string | null;
  file_name: string | null;
  file_mime: string | null;
  file_size: number | null;
  /** JSON of extra attachments. Null for ordinary or pre-upgrade messages. */
  file_attachments?: string | null;
  /** Rich bodies use editMessageText even if their blocks contain attachments. */
  is_rich?: boolean;
  /** JSON of `StoredButton[][]`, for messages the MCP sent with buttons. */
  buttons: string | null;
  mark_choice: boolean;
  /** For the bot's own messages: whose assistant sent it. Only they may edit or delete it. */
  sent_by: number | null;
  /** The inline bot the text came from ("via @gif"): the sender picked it, did not write it. */
  via_bot: string | null;
  /** Posted as the chat (an anonymous admin, a linked channel): no person is known. */
  as_chat: boolean;
  /** For the bot's own messages: the Claude Code cloud session that sent it (session_…). */
  session_id: string | null;
  /** For the bot's own messages: the session's subagent that sent it, by the name the session gave it. */
  agent?: string | null;
  /** Read only (markAwaited sets it): until when that session waits for an answer. */
  awaited_until?: number | null;
  /** Telegram's media_group_id: the photos and files sent together, shown as one message. */
  album?: string | null;
}

export function messageAttachments(message: StoredMessage): StoredAttachment[] {
  if (!message.file_id || !message.file_kind) return [];
  const primary = {
    file_id: message.file_id,
    file_kind: message.file_kind,
    file_name: message.file_name,
    file_mime: message.file_mime,
    file_size: message.file_size,
  };
  const extra = message.file_attachments
    ? (JSON.parse(message.file_attachments) as StoredAttachment[])
    : [];
  return [primary, ...extra];
}

export interface StoredButton {
  text: string;
  data?: string;
  url?: string;
  /** A button that copies this text (guest answers): no press reaches the bot. */
  copy?: string;
  style?: "primary" | "success" | "danger";
}

interface MessageRow extends Omit<
  StoredMessage,
  "mentions_bot" | "outgoing" | "mark_choice" | "as_chat" | "is_rich"
> {
  mentions_bot: number;
  outgoing: number;
  mark_choice: number;
  as_chat: number;
  is_rich: number;
}

export interface Routine {
  trigger_id: string;
  token_enc: string;
  updated_at: number;
  /** The last test start: its session, and when. */
  test_session: string | null;
  test_at: number | null;
}

/** A session under an id the Worker gave it (src/agents/openai.ts, src/agents/codex.ts). */
export interface AgentSession {
  id: string;
  provider: string;
  external_id: string | null;
  kind: "chat" | "task" | "scheduled";
  token_exp: number | null;
  created_at: number;
  last_activity_at: number | null;
  credential_check_at: number | null;
  cleanup_claim_at: number | null;
  cleanup_key: string | null;
  retired_at: number | null;
  model: string | null;
  /** What the owner last heard of it from the provider's webhooks. */
  told: "failed" | "action" | null;
  /** The sign-in its MCP token hangs on, and the owner's token version then. */
  signin: string | null;
  token_version: number | null;
  /** A task's: whom the chat session that started it acted for. */
  origin: RelayOrigin | null;
  /** A Codex thread's: 1 when it lives in the relay's sandbox, where only sandboxed runs reach it. */
  sandboxed: number | null;
}

/** The sign-ins the Worker's own sessions' MCP tokens hang on (src/oauth.ts `mintSessionToken`). */
export const AGENTS_SIGN_IN = "OpenAI agents";
export const CODEX_SIGN_IN = "Codex runs";

export interface ClaudeChat {
  chat_id: number;
  others: number;
  /** Other members' starts allowed per hour. */
  others_limit: number;
  since: number;
}

/** A start being claimed, and what the log shows of it. */
export interface FireEntry {
  chatId: number;
  messageId: number;
  byOther: boolean;
  fromName: string | null;
  /** The first words of the message, keys removed. */
  excerpt: string;
  /** An album starts once, whichever of its items comes first. */
  album: string | null;
  /** A scene's wake: its id. */
  sceneId?: number;
  /** Whether it counts against the chat's others' limit: by default, when a member set it off. */
  charged?: boolean;
}

export interface RelayRow {
  token_hash: string;
  created_at: number;
  last_seen: number | null;
  login_failed_at: number | null;
  offline_noticed_at: number | null;
  /** What it said it can run, comma separated; null: a relay too old to say, Claude only. */
  runners: string | null;
}

/**
 * What the relay does with a job: pass it into a Claude cloud session, start
 * a Codex thread on the machine, or carry one on.
 */
export type Runner = "claude-continue" | "codex-start" | "codex-resume";

/** Who stands behind a message to a session, by the bot's records. */
export type RelayOrigin = "user" | "other" | "unknown";

export interface ScheduledTask {
  id: string;
  title: string;
  brief: string;
  cron: string;
  timezone: string;
  next_at: number | null;
  last_at: number | null;
  last_result: string | null;
  /** A change an assistant suggests and the owner has not agreed to: a ScheduleText as JSON. */
  proposed: string | null;
}

/** What a task does and when: the part an assistant writes. */
export type ScheduleText = Pick<ScheduledTask, "title" | "brief" | "cron" | "timezone">;

export type ScheduleDetails = ScheduleText & {
  next_at: number;
};

export interface RelayJob {
  id: string;
  target_session: string;
  body: string;
  origin: RelayOrigin;
  from_session: string | null;
  /** For a Telegram reply passed on: where it was, so a failure can start a session instead. */
  chat_id: number | null;
  message_id: number | null;
  thread_id: number | null;
  status: "queued" | "taken" | "posting" | "done" | "failed";
  error: string | null;
  /**
   * reply: a Telegram reply to the session's message; day: a message for the
   * chat's session of the day; guest: a call from a chat the bot is not in
   * (`message_id` is the call's id, `chat_id` 0); ask: from another session;
   * scene: a scene's wake (`chat_id` is the scene's id, `message_id` the event's number).
   */
  kind: "reply" | "day" | "guest" | "ask" | "scene";
  /** 1 when the sender waits for answer_session; a notice expects none. */
  wants_answer: number;
  runner: Runner;
  /** The runner's settings, JSON: model, sandbox, working directory. */
  params: string | null;
  answer: string | null;
  answered_at: number | null;
  created_at: number;
  taken_at: number | null;
}

/** A session the bot knows of: started by a tag, wrote through the bot, or was written to. */
export interface KnownSession {
  session_id: string;
  started?: {
    chat_id: number;
    at: number;
    from_name: string | null;
    excerpt: string | null;
    by_other: boolean;
  };
  wrote?: { chat_id: number; at: number; text: string };
  asked_at?: number;
}

/**
 * Chats the bot is called in as a guest are filed under keys of their own,
 * above any id Telegram gives out: such a chat's id may coincide with one of
 * the bot's chats. `GUEST_BASE + guest_chats.id`.
 */
export const GUEST_BASE = 8_000_000_000_000_000;

export const isGuestKey = (chatId: number): boolean => chatId >= GUEST_BASE;

export interface GuestChat {
  id: number;
  chat_id: number;
  chat_type: string;
  title: string | null;
}

/** A call on the bot from a chat it is not in (guest mode). */
export interface GuestCall {
  id: number;
  chat_key: number;
  query_id: string;
  /** The bot's one message for this call; null until Telegram accepted the placeholder. */
  inline_message_id: string | null;
  from_id: number;
  from_name: string | null;
  from_username: string | null;
  /** 1 when someone other than the owner called. */
  by_other: number;
  text: string;
  /** The attachment, as "kind name": guest chats' files are not fetched. */
  file: string | null;
  /** JSON of `GuestReply`: the message the call replied to. */
  reply: string | null;
  /** What the bot's message there says now. */
  answer: string | null;
  /** JSON of `StoredButton[][]`: the buttons on that message now, whose presses are recorded. */
  buttons: string | null;
  /** JSON of `GuestMedia`: the photo, video or file that message became, if it did. */
  media: string | null;
  /** The scene that runs on that message (create_scene guest_call); answers wait for its end. */
  scene_id: number | null;
  at: number;
}

/** What the bot's message for a guest call shows besides its text (answer_guest media). */
export interface GuestMedia {
  type: "photo" | "video" | "animation" | "audio" | "document";
  url: string;
}

export interface GuestReply {
  from_id: number | null;
  from_name: string | null;
  from_username: string | null;
  text: string;
  /** The bot's own earlier message there. */
  own: boolean;
}

export interface FireRow {
  message_id: number;
  /**
   * relayed: passed on to an existing session instead of a new one. joined:
   * came right after a start in the private chat, which reads it along.
   */
  status: "pending" | "started" | "relayed" | "joined" | "failed";
  session_id: string | null;
  at: number;
  from_name: string | null;
  excerpt: string | null;
}

export interface MemoryDoc {
  chat_id: number;
  content: string;
  updated_at: number;
  /** The assistant that last wrote it, by its sign-in name. */
  updated_by: string | null;
}

export interface MemoryChange {
  id: number;
  chat_id: number;
  /** Null when the document did not exist before the change. */
  content_before: string | null;
  changed_at: number;
  changed_by: string | null;
}

export interface MemoryNotice {
  chat_id: number;
  client: string;
  message_id: number;
  first_history_id: number;
  sent_at: number;
}

export interface RefreshSessionRow {
  id: string;
  generation: number;
  rotated_at: number;
  expires_at: number;
  revoked: number;
  /** Who the sign-in went to: "Claude", "ChatGPT", an app on this computer. Null before it was kept. */
  client_name: string | null;
  created_at: number | null;
}

/** What checking a token needs, in one read: the owner, and the sign-in it belongs to. */
export interface TokenState {
  token_version: number;
  connected_at: number | null;
  username: string | null;
  first_name: string | null;
  /** Null when the token names no sign-in, or that sign-in has no row. */
  session_revoked: number | null;
  /** Who that sign-in went to, when known. */
  client_name: string | null;
}

/** The owner's row (table `owner`); named for the user it describes. */
export interface UserRow {
  user_id: number;
  username: string | null;
  first_name: string | null;
  language: string | null;
  token_version: number;
  created_at: number;
  connected_at: number | null;
  /** Whose sessions new starts go to; null: none chosen, and nothing starts. */
  active_provider: string | null;
  openai_transcription: number;
  /** What the bot does when someone else adds it to a group. */
  stranger_adds: "notify" | "leave";
}

export interface ChatRow {
  chat_id: number;
  type: string;
  title: string | null;
  username: string | null;
  is_forum: number;
  bot_is_admin: number;
  visible_history: number | null;
  updated_at: number;
}

export interface GrantRow {
  chat_id: number;
  source: "added_bot" | "connect";
  visible_from: number;
  granted_at: number;
  /** When the owner disconnected it and the bot left; null while connected. */
  left_at: number | null;
}

export type GrantWithChat = GrantRow & Pick<ChatRow, "type" | "title" | "username" | "is_forum">;

export interface PressRow {
  chat_id: number;
  message_id: number;
  callback_id: string;
  user_id: number;
  user_name: string | null;
  label: string;
  data: string;
  date: number;
}

export interface ReactionRow {
  chat_id: number;
  message_id: number;
  user_id: number;
  user_name: string | null;
  emoji: string;
  date: number;
}

export interface TopicRow {
  chat_id: number;
  thread_id: number;
  name: string;
}

/** A chat as seen from one account: the bot's (0), or the owner's own via Telegram Business. */
export interface ChatRef {
  account_id: number;
  chat_id: number;
}

/** The bot's own account, which holds its private chats and every group. */
export const BOT_ACCOUNT = 0;

/** A Map key for a chat. */
export function refKey(ref: ChatRef): string {
  return `${ref.account_id}:${ref.chat_id}`;
}

/** One chat a search may look in, from the moment its reader is allowed to see. */
export interface Scope extends ChatRef {
  visible_from: number;
}

export interface BusinessRow {
  connection_id: string;
  /** JSON of BusinessBotRights. */
  rights: string;
  enabled: number;
  connected_at: number;
  updated_at: number;
}

export interface PersonalChatRow {
  chat_id: number;
  title: string | null;
  username: string | null;
}

export interface SearchQuery {
  scopes: Scope[];
  keywords: string[];
  from?: string;
  mentionsOnly?: boolean;
  hasFile?: boolean;
  fileKind?: string;
  /** Forum topic (message_thread_id). */
  threadId?: number;
  direction?: "incoming" | "outgoing" | "any";
  since?: number;
  until?: number;
  limit: number;
}

/** How far apart an album's message ids can be: ten items, and others' messages between them. */
const ALBUM_SPAN = 30;

/** D1 refuses more than 100 bound parameters in one statement; a scope takes four. */
/** A scene (src/bot/scenes.ts): its compiled definition, state and live messages. */
export interface SceneRow {
  id: number;
  chat_id: number;
  thread_id: number | null;
  /** The owner's name as presses show it ("This button is only for …"), kept so no read is needed. */
  owner_name: string | null;
  /** The session that set the scene up, or the latest one the owner's wakes started. */
  session_id: string | null;
  /** The session third parties' wakes go to: never the owner's own. */
  others_session_id: string | null;
  agent: string | null;
  title: string;
  brief: string | null;
  /** JSON of the compiled definition. */
  def: string;
  /** JSON of the definition as written, to change it from; null on scenes from before it was kept. */
  source: string | null;
  /** JSON of the state. */
  state: string;
  version: number;
  status: "active" | "finished";
  /** The view the main message shows. */
  view: string;
  /** JSON of `SceneMessage[]`: the live messages, the main one first. */
  messages: string;
  /** Milliseconds: Telegram asked the bot to wait; no edits until then. */
  quiet_until: number;
  /** 1 when an edit is owed: it was held back to keep to one a second. */
  dirty: number;
  /** Milliseconds: the last edit. */
  edited_at: number;
  /** JSON of the times (seconds) of recent posts, for the per-minute limit. */
  posts: string | null;
  /** JSON of the scene's open poll: `{ message_id, poll_id }`. */
  poll: string | null;
  /** The last press committed: a redelivered update is not applied twice. */
  last_query: string | null;
  /** The saved scene it was started from, or saved as, and that scene's version then. */
  template_id: number | null;
  template_version: number | null;
  /**
   * In a chat the bot is not in: the bot's one message there (a guest call's),
   * which the scene has for its only live message; `chat_id` is the guest key.
   */
  inline_id: string | null;
  created: number;
  updated: number;
}

/** A saved scene: a definition as written, to start again or change. */
export interface SceneTemplateRow {
  id: number;
  name: string;
  title: string;
  brief: string | null;
  /** JSON of the definition as written. */
  definition: string;
  version: number;
  uses: number;
  /** 1 when saved on purpose (save_scene): a full library never drops it. */
  kept: number;
  /** A hash of the definition but for its title and state. */
  shape: string | null;
  created: number;
  updated: number;
  /** When it last started a scene. */
  used: number;
}

export type SceneTemplateEntry = Omit<SceneTemplateRow, "definition" | "shape">;

export interface SceneMessage {
  id: number;
  view: string;
}

export interface SceneEventRow {
  scene_id: number;
  seq: number;
  name: string;
  user_id: number | null;
  user_name: string | null;
  data: string | null;
  date: number;
  woke: number;
}

/** A scene on a guest call's message has that one live message, which has no id. */
export const GUEST_MESSAGES = JSON.stringify([{ id: 0, view: "main" }] satisfies SceneMessage[]);

export interface ScenePatch {
  title?: string;
  brief?: string | null;
  def?: string;
  source?: string | null;
  session_id?: string | null;
  others_session_id?: string | null;
  agent?: string | null;
  state?: string;
  view?: string;
  status?: "active" | "finished";
  messages?: string;
  dirty?: number;
  edited_at?: number;
  quiet_until?: number;
  posts?: string;
  last_query?: string;
}

export const MAX_SCOPES = 20;

function toMessage(row: MessageRow): StoredMessage {
  return {
    ...row,
    mentions_bot: row.mentions_bot === 1,
    outgoing: row.outgoing === 1,
    mark_choice: row.mark_choice === 1,
    as_chat: row.as_chat === 1,
    is_rich: row.is_rich === 1,
  };
}

/** Lower-cased in JS: SQLite's lower() only folds ASCII, which breaks Cyrillic search. */
function normalize(text: string): string {
  return text.toLocaleLowerCase("en-US").replaceAll("ё", "е");
}

function likePattern(keyword: string): string {
  return `%${normalize(keyword).replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

const FILE_COLUMNS = [
  "file_kind",
  "file_id",
  "file_name",
  "file_mime",
  "file_size",
  "file_attachments",
] as const;
const MEDIA_COLUMNS = [...FILE_COLUMNS, "is_rich"] as const;
type MessageMedia = Pick<StoredMessage, (typeof MEDIA_COLUMNS)[number]>;
const mediaValues = (message: MessageMedia) => [
  ...FILE_COLUMNS.map((column) => message[column] ?? null),
  message.is_rich ? 1 : 0,
];

const MESSAGE_COLUMNS = [
  "account_id",
  "chat_id",
  "message_id",
  "date",
  "edited_at",
  "thread_id",
  "from_id",
  "from_name",
  "from_username",
  "forwarded_from",
  "text",
  "text_lc",
  "reply_to_id",
  "quote",
  "mentions_bot",
  "outgoing",
  ...MEDIA_COLUMNS,
  "buttons",
  "mark_choice",
  "sent_by",
  "via_bot",
  "as_chat",
  "session_id",
  "album",
  "agent",
] as const;

function messageValues(message: StoredMessage): unknown[] {
  const text = redactSecrets(message.text);
  return [
    message.account_id,
    message.chat_id,
    message.message_id,
    message.date,
    message.edited_at,
    message.thread_id,
    message.from_id,
    message.from_name,
    message.from_username,
    message.forwarded_from,
    text,
    normalize(text),
    message.reply_to_id,
    redactSecrets(message.quote),
    message.mentions_bot ? 1 : 0,
    message.outgoing ? 1 : 0,
    ...mediaValues(message),
    message.buttons,
    message.mark_choice ? 1 : 0,
    message.sent_by,
    message.via_bot,
    message.as_chat ? 1 : 0,
    message.session_id,
    message.album ?? null,
    message.agent ?? null,
  ];
}

/**
 * When a message may be written: always (the bot's own, sent through the
 * MCP), while a private chat is the owner's, while a group has a grant, or
 * while the owner's business connection is on.
 */
export type Guard = "always" | "dm" | "group" | "personal";

function guardSql(guard: Guard, message: ChatRef): [string, ...unknown[]] {
  switch (guard) {
    case "always":
      return ["1"];
    case "dm":
      return ["EXISTS (SELECT 1 FROM owner WHERE user_id = ?)", message.chat_id];
    case "group":
      return [
        "EXISTS (SELECT 1 FROM grants WHERE chat_id = ? AND left_at IS NULL)",
        message.chat_id,
      ];
    case "personal":
      return [personalOn("?"), message.account_id];
  }
}

/**
 * The owner's personal chats are stored while their business connection is
 * on and they have signed an assistant in; before that, nobody could read
 * them. `accountParam` names the account the message is filed under.
 */
function personalOn(accountParam: string): string {
  return `EXISTS (
    SELECT 1 FROM business_connections b, owner u
    WHERE u.user_id = ${accountParam} AND b.enabled = 1 AND u.connected_at IS NOT NULL
  )`;
}

/** The owner's id inside a statement. */
const OWNER_ID = "(SELECT user_id FROM owner)";

/** Events a scene keeps; older ones go as new ones come. */
const SCENE_EVENTS_KEPT = 200;

/** Tables of a group's own, keyed by chat id alone. */
const GROUP_TABLES = [
  "grants",
  "button_presses",
  "reactions",
  "topics",
  "chats",
  "claude_chats",
  "fires",
];
/** Tables keyed by account too; a group's rows sit under the bot's account. */
const ACCOUNT_TABLES = ["messages", "day_marks"];
const HISTORY_TABLES = ["button_presses", "reactions", "topics", "chats"];
/** Tables keyed by chat: what the owner keeps about one chat. */
const USER_CHAT_TABLES = ["memory_docs", "memory_history", "memory_notices"];
/** How many earlier versions of a memory document are kept for undo. */
const MEMORY_VERSIONS = 20;
/** The key of the general rules in `memory_docs`: no chat has this id. */
export const GENERAL_CHAT = 0;
/** How many earlier versions of a saved scene are kept. */
const TEMPLATE_VERSIONS = 20;

const DAY = 86_400;

/** A scene to insert: what `createScene` takes. */
type NewScene = {
  chat_id: number;
  thread_id: number | null;
  owner_name: string;
  session_id: string | null;
  agent: string | null;
  title: string;
  brief: string | null;
  def: string;
  source: string;
  state: string;
  template_id?: number | null;
  template_version?: number | null;
  inline_id?: string | null;
  /** Its live messages, when they are known before anything is drawn (a guest call's). */
  messages?: string;
};

/** The condition of `createSceneIf`: the newest scene, and the count in the chat. */
const GUARD = `WHERE (SELECT COALESCE(MAX(id), 0) FROM scenes) = ?
  AND (SELECT COUNT(*) FROM scenes WHERE chat_id = ? AND status = 'active') < ?`;

export class Store {
  constructor(readonly db: D1Database) {}

  // --- meta ----------------------------------------------------------------

  async getMeta(key: string): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT value FROM meta WHERE key = ?")
      .bind(key)
      .first<{ value: string }>();
    return row?.value ?? null;
  }

  async setMeta(key: string, value: string): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO meta (key, value) VALUES (?, ?) " +
          "ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value <> excluded.value",
      )
      .bind(key, value)
      .run();
  }

  /**
   * The menu asked the user to type a number (a limit) for `target`: `g:<chat>`,
   * `q:<guest key>` or `s:<scene>`; or a directory, `cw`: Codex's working one.
   * One pending prompt; a newer one replaces it.
   */
  async setLimitPrompt(target: string, promptMessageId: number): Promise<void> {
    await this.setMeta("limit_prompt", `${target}:${promptMessageId}`);
  }

  /** What the prompt the owner replied to was for, or null when it is not the pending one. */
  async takeLimitPrompt(promptMessageId: number): Promise<string | null> {
    const value = await this.getMeta("limit_prompt");
    const match = value ? /^(.+):(\d+)$/.exec(value) : null;
    return match && Number(match[2]) === promptMessageId ? match[1] : null;
  }

  async dropLimitPrompt(): Promise<void> {
    await this.db.prepare("DELETE FROM meta WHERE key = 'limit_prompt'").run();
  }

  // --- owner ---------------------------------------------------------------

  /** The deployment's owner, or null while it is unbound. */
  getOwner(): Promise<UserRow | null> {
    return this.db.prepare("SELECT * FROM owner").first<UserRow>();
  }

  /** What the bot does when someone else adds it to a group. */
  async setStrangerAdds(policy: UserRow["stranger_adds"]): Promise<void> {
    await this.db.prepare("UPDATE owner SET stranger_adds = ?").bind(policy).run();
  }

  /**
   * Make `userId` the owner unless someone already is. Returns whoever is the
   * owner afterwards: of two racing first sign-ins, both get the same answer.
   */
  async bindOwner(
    userId: number,
    profile: { username?: string | null; first_name?: string | null },
  ): Promise<number> {
    await this.db
      .prepare(
        `INSERT INTO owner (slot, user_id, username, first_name, created_at)
         VALUES (1, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      )
      .bind(userId, profile.username ?? null, profile.first_name ?? null, nowSeconds())
      .run();
    const row = await this.db.prepare("SELECT user_id FROM owner").first<{ user_id: number }>();
    return row!.user_id;
  }

  /** Refresh the owner's profile; anyone else's is not kept. */
  async upsertUser(user: {
    user_id: number;
    username?: string | null;
    first_name?: string | null;
    language?: string | null;
  }): Promise<void> {
    // The WHERE keeps an unchanged profile from costing a row write.
    await this.db
      .prepare(
        `UPDATE owner SET
           username = ?2,
           first_name = COALESCE(?3, first_name),
           language = COALESCE(?4, language)
         WHERE user_id = ?1
           AND (username IS NOT ?2
             OR (?3 IS NOT NULL AND first_name IS NOT ?3)
             OR (?4 IS NOT NULL AND language IS NOT ?4))`,
      )
      .bind(user.user_id, user.username ?? null, user.first_name ?? null, user.language ?? null)
      .run();
  }

  /** Record that the owner has signed an assistant in; written once. */
  async markConnected(): Promise<void> {
    await this.db
      .prepare("UPDATE owner SET connected_at = ? WHERE connected_at IS NULL")
      .bind(nowSeconds())
      .run();
  }

  /**
   * Every token of the owner stops working, and their sign-ins leave the list.
   * Their scenes go on: a scene is the owner's and runs without an assistant.
   */
  async bumpTokenVersion(): Promise<void> {
    await this.db.batch([
      this.db.prepare("UPDATE owner SET token_version = token_version + 1"),
      this.db.prepare("UPDATE refresh_sessions SET revoked = 1 WHERE revoked = 0"),
    ]);
  }

  // --- chats ---------------------------------------------------------------

  async upsertChat(chat: {
    chat_id: number;
    type: string;
    title?: string | null;
    username?: string | null;
    is_forum?: boolean;
    bot_is_admin?: boolean;
    visible_history?: boolean | null;
  }): Promise<void> {
    const flag = (value: boolean | null | undefined) =>
      value === undefined || value === null ? null : value ? 1 : 0;
    await this.db
      .prepare(
        `INSERT INTO chats (chat_id, type, title, username, is_forum, bot_is_admin, visible_history, updated_at)
         VALUES (?1, ?2, ?3, ?4, COALESCE(?5, 0), COALESCE(?6, 0), ?7, ?8)
         ON CONFLICT (chat_id) DO UPDATE SET
           type = excluded.type,
           title = COALESCE(excluded.title, title),
           username = excluded.username,
           is_forum = COALESCE(?5, is_forum),
           bot_is_admin = COALESCE(?6, bot_is_admin),
           visible_history = COALESCE(?7, visible_history),
           updated_at = excluded.updated_at`,
      )
      .bind(
        chat.chat_id,
        chat.type,
        chat.title ?? null,
        chat.username ?? null,
        flag(chat.is_forum),
        flag(chat.bot_is_admin),
        flag(chat.visible_history),
        nowSeconds(),
      )
      .run();
  }

  /** A rename seen in the chat; no row is created for a chat we do not track. */
  async renameChat(chatId: number, title: string): Promise<void> {
    await this.db
      .prepare("UPDATE chats SET title = ?, updated_at = ? WHERE chat_id = ? AND title IS NOT ?")
      .bind(title, nowSeconds(), chatId, title)
      .run();
  }

  getChat(chatId: number): Promise<ChatRow | null> {
    return this.db.prepare("SELECT * FROM chats WHERE chat_id = ?").bind(chatId).first<ChatRow>();
  }

  /** Forget a group entirely: the bot left, or the owner has no access any more. */
  async deleteChat(chatId: number): Promise<void> {
    await this.db.batch([
      ...this.dropScenesStatements("chat_id = ?", [chatId]),
      ...USER_CHAT_TABLES.map((table) =>
        this.db.prepare(`DELETE FROM ${table} WHERE chat_id = ?`).bind(chatId),
      ),
      ...GROUP_TABLES.map((table) =>
        this.db.prepare(`DELETE FROM ${table} WHERE chat_id = ?`).bind(chatId),
      ),
      ...ACCOUNT_TABLES.map((table) =>
        this.db
          .prepare(`DELETE FROM ${table} WHERE account_id = ? AND chat_id = ?`)
          .bind(BOT_ACCOUNT, chatId),
      ),
    ]);
  }

  /** A group became a supergroup and got a new id; carry everything over. */
  async migrateChat(from: number, to: number): Promise<void> {
    await this.db.batch([
      // Scenes move along; a reply or reaction finds them by "<chat>:<message>".
      this.db.prepare("UPDATE scenes SET chat_id = ?2 WHERE chat_id = ?1").bind(from, to),
      this.db
        .prepare(
          `UPDATE OR IGNORE scene_links SET key = ?2 || ':' || substr(key, length(?1) + 2)
           WHERE kind = 'message' AND substr(key, 1, length(?1) + 1) = ?1 || ':'`,
        )
        .bind(String(from), String(to)),
      ...[
        "grants",
        "button_presses",
        "reactions",
        "topics",
        "claude_chats",
        ...USER_CHAT_TABLES,
      ].map((table) =>
        this.db
          .prepare(`UPDATE OR IGNORE ${table} SET chat_id = ?2 WHERE chat_id = ?1`)
          .bind(from, to),
      ),
      ...ACCOUNT_TABLES.map((table) =>
        this.db
          .prepare(
            `UPDATE OR IGNORE ${table} SET chat_id = ?2 WHERE account_id = ?3 AND chat_id = ?1`,
          )
          .bind(from, to, BOT_ACCOUNT),
      ),
      this.db
        .prepare(
          `INSERT INTO chats (chat_id, type, title, username, is_forum, bot_is_admin, visible_history, updated_at)
           SELECT ?2, 'supergroup', title, username, is_forum, bot_is_admin, visible_history, updated_at
           FROM chats WHERE chat_id = ?1
           ON CONFLICT (chat_id) DO NOTHING`,
        )
        .bind(from, to),
      ...[...GROUP_TABLES, ...USER_CHAT_TABLES].map((table) =>
        this.db.prepare(`DELETE FROM ${table} WHERE chat_id = ?`).bind(from),
      ),
      ...ACCOUNT_TABLES.map((table) =>
        this.db
          .prepare(`DELETE FROM ${table} WHERE account_id = ? AND chat_id = ?`)
          .bind(BOT_ACCOUNT, from),
      ),
    ]);
  }

  // --- grants --------------------------------------------------------------

  /**
   * Give the owner access to a group. An existing grant keeps the wider of
   * the two history windows, so reconnecting never narrows what they see; one
   * the bot had left comes back to life.
   */
  async upsertGrant(
    chatId: number,
    source: GrantRow["source"],
    visibleFrom: number,
  ): Promise<GrantRow> {
    const row = await this.db
      .prepare(
        `INSERT INTO grants (chat_id, source, visible_from, granted_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (chat_id) DO UPDATE SET
           visible_from = MIN(visible_from, excluded.visible_from), left_at = NULL
         RETURNING *`,
      )
      .bind(chatId, source, visibleFrom, nowSeconds())
      .first<GrantRow>();
    return row!;
  }

  getGrant(chatId: number): Promise<GrantRow | null> {
    return this.db.prepare("SELECT * FROM grants WHERE chat_id = ?").bind(chatId).first<GrantRow>();
  }

  /** The groups the bot is in for the owner; with `includeLeft`, those it left too (history kept). */
  async listGrants(includeLeft = false): Promise<GrantWithChat[]> {
    const { results } = await this.db
      .prepare(
        `SELECT g.*, c.type, c.title, c.username, c.is_forum
         FROM grants g JOIN chats c ON c.chat_id = g.chat_id
         ${includeLeft ? "" : "WHERE g.left_at IS NULL"}
         ORDER BY g.granted_at`,
      )
      .all<GrantWithChat>();
    return results;
  }

  /**
   * Remove the grant, and with it the chat's whole history — in one
   * transaction, and only if no grant is back at commit. A /connect racing
   * with a revoke therefore either lands first and keeps the history, or
   * lands after and starts afresh; it never loses its own grant.
   * Returns whether the history went.
   */
  async revokeGrant(chatId: number): Promise<boolean> {
    const results = await this.db.batch([
      // What the owner kept about the group goes with their access to it.
      ...USER_CHAT_TABLES.map((table) =>
        this.db.prepare(`DELETE FROM ${table} WHERE chat_id = ?`).bind(chatId),
      ),
      this.db.prepare("DELETE FROM claude_chats WHERE chat_id = ?").bind(chatId),
      // The scenes there end with the access.
      this.finishScenesStatement("chat_id = ?", [chatId]),
      this.db.prepare("DELETE FROM grants WHERE chat_id = ?").bind(chatId),
      ...this.purgeOrphanStatements(chatId),
    ]);
    return (results.at(-1)?.meta.changes ?? 0) > 0;
  }

  /**
   * The owner disconnects a group and the bot leaves it: Claude stops
   * answering there and its scenes end, but the messages stay until retention
   * runs out (`dropLeftGrants`). Returns whether it was connected.
   */
  async leaveGrant(chatId: number): Promise<boolean> {
    const results = await this.db.batch([
      this.db.prepare("DELETE FROM claude_chats WHERE chat_id = ?").bind(chatId),
      this.finishScenesStatement("chat_id = ?", [chatId]),
      // Last: the answer reads its changes.
      this.db
        .prepare("UPDATE grants SET left_at = ? WHERE chat_id = ? AND left_at IS NULL")
        .bind(nowSeconds(), chatId),
    ]);
    return (results.at(-1)?.meta.changes ?? 0) > 0;
  }

  /** Forget the groups the bot left before `cutoff`, with what remains of their history. */
  async dropLeftGrants(cutoff: number): Promise<number> {
    const { results } = await this.db
      .prepare("SELECT chat_id FROM grants WHERE left_at IS NOT NULL AND left_at < ?")
      .bind(cutoff)
      .all<{ chat_id: number }>();
    let dropped = 0;
    for (const { chat_id } of results) {
      // Deleted only while still left: a re-add since the selection keeps its grant and history.
      const gone = await this.db
        .prepare("DELETE FROM grants WHERE chat_id = ? AND left_at IS NOT NULL AND left_at < ?")
        .bind(chat_id, cutoff)
        .run();
      if (!gone.meta.changes) continue;
      await this.db.batch([
        ...USER_CHAT_TABLES.map((table) =>
          this.db.prepare(`DELETE FROM ${table} WHERE chat_id = ?`).bind(chat_id),
        ),
        this.db.prepare("DELETE FROM claude_chats WHERE chat_id = ?").bind(chat_id),
        this.finishScenesStatement("chat_id = ?", [chat_id]),
        ...this.purgeOrphanStatements(chat_id),
      ]);
      dropped++;
    }
    return dropped;
  }

  private purgeOrphanStatements(chatId: number): D1PreparedStatement[] {
    return [
      ...ACCOUNT_TABLES.map((table) =>
        this.db
          .prepare(
            `DELETE FROM ${table} WHERE account_id = ?2 AND chat_id = ?1
             AND NOT EXISTS (SELECT 1 FROM grants WHERE chat_id = ?1)`,
          )
          .bind(chatId, BOT_ACCOUNT),
      ),
      // `chats` goes last: revokeGrant reads the last statement's changes.
      ...HISTORY_TABLES.map((table) =>
        this.db
          .prepare(
            `DELETE FROM ${table} WHERE chat_id = ?1
             AND NOT EXISTS (SELECT 1 FROM grants WHERE chat_id = ?1)`,
          )
          .bind(chatId),
      ),
    ];
  }

  // --- messages ------------------------------------------------------------

  /**
   * Store a message — but only while its chat is tracked, decided in the same
   * statement. Telegram delivers updates in parallel, so a separate "is this
   * chat tracked?" read could be stale by the time of the write (a revoke in
   * between would leave orphaned history behind). Inside one statement it
   * cannot be.
   *
   * Idempotent: Telegram retries a webhook it thinks failed. An edit that
   * overtook its original has already inserted the row; the original then
   * changes nothing.
   */
  async insertMessage(message: StoredMessage, guard: Guard): Promise<boolean> {
    const [condition, ...guardValues] = guardSql(guard, message);
    const [inserted] = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO messages (${MESSAGE_COLUMNS.join(", ")})
           SELECT ${MESSAGE_COLUMNS.map(() => "?").join(", ")} WHERE ${condition}
           ON CONFLICT (account_id, chat_id, message_id) DO NOTHING`,
        )
        .bind(...messageValues(message), ...guardValues),
      this.markDayStatement(message, condition, guardValues),
      // Replaying a full message can recover media missing before this column
      // existed. It does not fire the assistant as a fresh message would.
      ...(message.file_id && message.file_attachments != null
        ? [
            this.db
              .prepare(
                `UPDATE messages SET ${MEDIA_COLUMNS.map((column) => `${column} = ?`).join(", ")}
                 WHERE account_id = ? AND chat_id = ? AND message_id = ?
                   AND file_attachments IS NULL AND (edited_at IS NULL OR edited_at = ?)
                   AND ${condition}`,
              )
              .bind(
                ...mediaValues(message),
                message.account_id,
                message.chat_id,
                message.message_id,
                message.edited_at,
                ...guardValues,
              ),
          ]
        : []),
    ]);
    return (inserted.meta.changes ?? 0) > 0;
  }

  /** Costs a write only for a chat's first message of a day (or an earlier one). */
  private markDayStatement(
    message: Pick<StoredMessage, "account_id" | "chat_id" | "message_id" | "date">,
    condition: string,
    guardValues: unknown[],
  ): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO day_marks (account_id, chat_id, day, first_id)
         SELECT ?, ?, ?, ? WHERE ${condition}
         ON CONFLICT (account_id, chat_id, day) DO UPDATE SET first_id = excluded.first_id
         WHERE excluded.first_id < first_id`,
      )
      .bind(
        message.account_id,
        message.chat_id,
        Math.floor(message.date / DAY),
        message.message_id,
        ...guardValues,
      );
  }

  /**
   * The lowest message id that can be dated at or after `since` in each chat:
   * the lowest first id of the days from then on. Not the first of those days'
   * alone — ids mostly grow with time, but not always: a group that became a
   * supergroup counts from 1 again, and a replied-to message is stored late.
   * Chats with nothing since then get +Infinity (MAX_SAFE_INTEGER): nothing to
   * scan.
   */
  async idFloors(chats: ChatRef[], since: number[]): Promise<number[]> {
    if (!chats.length) return [];
    const results = await this.db.batch<{ first_id: number | null }>(
      chats.map((chat, index) =>
        this.db
          .prepare(
            `SELECT MIN(first_id) AS first_id FROM day_marks
             WHERE account_id = ? AND chat_id = ? AND day >= ?`,
          )
          .bind(chat.account_id, chat.chat_id, Math.floor(since[index] / DAY)),
      ),
    );
    return results.map((result) => result.results[0]?.first_id ?? Number.MAX_SAFE_INTEGER);
  }

  /** An edit replaces the content; a message we never stored is stored now. */
  async upsertEditedMessage(message: StoredMessage, guard: Guard): Promise<void> {
    const [condition, ...guardValues] = guardSql(guard, message);
    // A rich edit can remove media without replacing it. Ordinary caption
    // edits still keep the file metadata when Telegram omits it.
    const replaceMedia =
      "is_rich = 1 OR excluded.is_rich = 1 OR excluded.file_attachments IS NOT NULL";
    const fields = FILE_COLUMNS.map(
      (field) =>
        `${field} = CASE WHEN ${replaceMedia}
          THEN excluded.${field} ELSE COALESCE(excluded.${field}, ${field}) END`,
    );
    await this.db
      .prepare(
        `INSERT INTO messages (${MESSAGE_COLUMNS.join(", ")})
         SELECT ${MESSAGE_COLUMNS.map(() => "?").join(", ")} WHERE ${condition}
         ON CONFLICT (account_id, chat_id, message_id) DO UPDATE SET
           text = excluded.text,
           text_lc = excluded.text_lc,
           edited_at = excluded.edited_at,
           quote = COALESCE(excluded.quote, quote),
           mentions_bot = MAX(mentions_bot, excluded.mentions_bot),
           ${fields.join(", ")},
           is_rich = excluded.is_rich,
           album = COALESCE(excluded.album, album)
         WHERE edited_at IS NULL OR excluded.edited_at >= edited_at`,
      )
      .bind(...messageValues(message), ...guardValues)
      .run();
  }

  /** The bot changed one of its own messages through the MCP. */
  async updateOutgoing(
    chat: ChatRef,
    messageId: number,
    change: { text?: string; buttons?: string | null; markChoice?: boolean; media?: MessageMedia },
  ): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    if (change.text !== undefined) {
      const text = redactSecrets(change.text);
      sets.push("text = ?", "text_lc = ?");
      values.push(text, normalize(text));
    }
    if (change.buttons !== undefined) {
      sets.push("buttons = ?");
      values.push(change.buttons);
    }
    if (change.markChoice !== undefined) {
      sets.push("mark_choice = ?");
      values.push(change.markChoice ? 1 : 0);
    }
    if (change.media) {
      sets.push(...MEDIA_COLUMNS.map((column) => `${column} = ?`));
      values.push(...mediaValues(change.media));
    }
    if (!sets.length) return;
    sets.push("edited_at = ?");
    values.push(nowSeconds());
    await this.db
      .prepare(
        `UPDATE messages SET ${sets.join(", ")} WHERE account_id = ? AND chat_id = ? AND message_id = ?`,
      )
      .bind(...values, chat.account_id, chat.chat_id, messageId)
      .run();
  }

  /**
   * A session is waiting for an answer to its message until `until`: a reply
   * in the meantime is the waiter's to take, not a new task. Written when a
   * wait starts and, if an answer comes early, when it ends — never per poll.
   * Messages no session sent carry nothing to route, so they cost no write.
   */
  async markAwaited(
    chat: ChatRef,
    messageId: number,
    until: number,
    change: "start" | "end",
  ): Promise<void> {
    const value =
      change === "start"
        ? "MAX(COALESCE(awaited_until, 0), ?)"
        : "MIN(COALESCE(awaited_until, ?), ?)";
    await this.db
      .prepare(
        `UPDATE messages SET awaited_until = ${value}
         WHERE account_id = ? AND chat_id = ? AND message_id = ? AND outgoing = 1
           AND session_id IS NOT NULL`,
      )
      .bind(
        ...(change === "start" ? [until] : [until, until]),
        chat.account_id,
        chat.chat_id,
        messageId,
      )
      .run();
  }

  async getMessage(chat: ChatRef, messageId: number): Promise<StoredMessage | null> {
    const row = await this.db
      .prepare("SELECT * FROM messages WHERE account_id = ? AND chat_id = ? AND message_id = ?")
      .bind(chat.account_id, chat.chat_id, messageId)
      .first<MessageRow>();
    return row ? toMessage(row) : null;
  }

  /** Several messages of one chat by id, in one primary-key query. */
  async getMessages(chat: ChatRef, messageIds: number[]): Promise<StoredMessage[]> {
    const ids = [...new Set(messageIds)].slice(0, 90);
    if (!ids.length) return [];
    const { results } = await this.db
      .prepare(
        `SELECT * FROM messages WHERE account_id = ? AND chat_id = ?
         AND message_id IN (${ids.map(() => "?").join(", ")})`,
      )
      .bind(chat.account_id, chat.chat_id, ...ids)
      .all<MessageRow>();
    return results.map(toMessage);
  }

  /** The rest of an album, oldest first: Telegram sends its items one after another, at most ten. */
  async albumOf(message: StoredMessage): Promise<StoredMessage[]> {
    if (!message.album) return [message];
    const { results } = await this.db
      .prepare(
        `SELECT * FROM messages WHERE account_id = ? AND chat_id = ? AND album = ?
         AND message_id BETWEEN ? AND ? ORDER BY message_id`,
      )
      .bind(
        message.account_id,
        message.chat_id,
        message.album,
        message.message_id - ALBUM_SPAN,
        message.message_id + ALBUM_SPAN,
      )
      .all<MessageRow>();
    return results.length ? results.map(toMessage) : [message];
  }

  /** Forget messages, with their presses and reactions (which only the bot's account has). */
  async deleteMessages(chat: ChatRef, messageIds: number[]): Promise<void> {
    const ids = [...new Set(messageIds)].slice(0, 90);
    if (!ids.length) return;
    const list = ids.map(() => "?").join(", ");
    await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM messages WHERE account_id = ? AND chat_id = ? AND message_id IN (${list})`,
        )
        .bind(chat.account_id, chat.chat_id, ...ids),
      ...(chat.account_id === BOT_ACCOUNT
        ? ["button_presses", "reactions"].map((table) =>
            this.db
              .prepare(`DELETE FROM ${table} WHERE chat_id = ? AND message_id IN (${list})`)
              .bind(chat.chat_id, ...ids),
          )
        : []),
    ]);
  }

  /** idFloors, skipping the lookup for windows that start at the beginning. */
  private async windowFloors(chats: ChatRef[], starts: number[]): Promise<number[]> {
    const needed = chats.map((_, index) => index).filter((index) => starts[index] > 0);
    const floors = chats.map(() => 0);
    const found = await this.idFloors(
      needed.map((index) => chats[index]),
      needed.map((index) => starts[index]),
    );
    needed.forEach((index, position) => (floors[index] = found[position]));
    return floors;
  }

  async search(query: SearchQuery): Promise<StoredMessage[]> {
    const scopes = query.scopes.slice(0, MAX_SCOPES);
    if (!scopes.length) return [];

    const where: string[] = [];
    const values: unknown[] = [];

    // Each chat is scanned from the first message of the window's first day.
    const starts = scopes.map((scope) => Math.max(scope.visible_from, query.since ?? 0));
    const floors = await this.windowFloors(scopes, starts);
    where.push(
      `(${scopes
        .map(() => "(account_id = ? AND chat_id = ? AND message_id >= ? AND date >= ?)")
        .join(" OR ")})`,
    );
    scopes.forEach((scope, index) =>
      values.push(scope.account_id, scope.chat_id, floors[index], starts[index]),
    );

    for (const keyword of query.keywords.slice(0, 10)) {
      where.push("text_lc LIKE ? ESCAPE '\\'");
      values.push(likePattern(keyword));
    }

    if (query.from) {
      const from = query.from.trim().replace(/^@/, "");
      if (/^-?\d+$/.test(from)) {
        where.push("from_id = ?");
        values.push(Number(from));
      } else {
        where.push("(lower(from_username) = lower(?) OR instr(from_name, ?) > 0)");
        values.push(from, from);
      }
    }
    if (query.mentionsOnly) where.push("mentions_bot = 1");
    if (query.hasFile) where.push("file_id IS NOT NULL");
    if (query.fileKind) {
      where.push(`(file_kind = ? OR EXISTS (
        SELECT 1 FROM json_each(file_attachments) WHERE json_extract(value, '$.file_kind') = ?
      ))`);
      values.push(query.fileKind, query.fileKind);
    }
    if (query.threadId !== undefined) {
      where.push("thread_id = ?");
      values.push(query.threadId);
    }
    if (query.direction === "incoming") where.push("outgoing = 0");
    if (query.direction === "outgoing") where.push("outgoing = 1");
    if (query.since !== undefined) {
      where.push("date >= ?");
      values.push(query.since);
    }
    if (query.until !== undefined) {
      where.push("date <= ?");
      values.push(query.until);
    }

    const { results } = await this.db
      .prepare(
        `SELECT * FROM messages WHERE ${where.join(" AND ")}
         ORDER BY date DESC, message_id DESC LIMIT ?`,
      )
      .bind(...values, query.limit)
      .all<MessageRow>();
    return results.map(toMessage);
  }

  /** Newest first, walking the primary key backwards from `beforeId`. */
  async recent(
    scope: Scope,
    options: { limit: number; beforeId?: number; since?: number; threadId?: number },
  ): Promise<StoredMessage[]> {
    const start = Math.max(scope.visible_from, options.since ?? 0);
    const [floor] = await this.windowFloors([scope], [start]);
    const { results } = await this.db
      .prepare(
        `SELECT * FROM messages
         WHERE account_id = ?7 AND chat_id = ?1 AND message_id < ?2 AND message_id >= ?6
           AND date >= ?3 AND (?5 IS NULL OR thread_id = ?5)
         ORDER BY message_id DESC LIMIT ?4`,
      )
      .bind(
        scope.chat_id,
        options.beforeId ?? Number.MAX_SAFE_INTEGER,
        start,
        options.limit,
        options.threadId ?? null,
        floor,
        scope.account_id,
      )
      .all<MessageRow>();
    return results.map(toMessage);
  }

  /** Oldest first, forward from `afterId`. */
  async after(
    scope: Scope,
    afterId: number,
    limit: number,
    threadId?: number,
  ): Promise<StoredMessage[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM messages
         WHERE account_id = ?6 AND chat_id = ?1 AND message_id > ?2 AND date >= ?3
           AND (?5 IS NULL OR thread_id = ?5)
         ORDER BY message_id ASC LIMIT ?4`,
      )
      .bind(scope.chat_id, afterId, scope.visible_from, limit, threadId ?? null, scope.account_id)
      .all<MessageRow>();
    return results.map(toMessage);
  }

  /**
   * The first answer to `messageId`: a reply to it, or — when `fromId` is
   * given, in a private chat — anything that person wrote after it.
   */
  async answerTo(
    scope: Scope,
    messageId: number,
    fromId: number | null,
  ): Promise<StoredMessage | null> {
    const row = await this.db
      .prepare(
        `SELECT * FROM messages
         WHERE account_id = ?5 AND chat_id = ?1 AND message_id > ?2 AND date >= ?3 AND outgoing = 0
           AND (reply_to_id = ?2 OR from_id = ?4)
         ORDER BY message_id ASC LIMIT 1`,
      )
      .bind(scope.chat_id, messageId, scope.visible_from, fromId ?? 0, scope.account_id)
      .first<MessageRow>();
    return row ? toMessage(row) : null;
  }

  /** The bot's latest message in a chat, looking back over the last few days only. */
  /** Whether a session is waiting for an answer in this private chat, or was since `since`. */
  async awaitedIn(chatId: number, since: number): Promise<boolean> {
    const chat = { account_id: BOT_ACCOUNT, chat_id: chatId };
    const [floor] = await this.idFloors([chat], [nowSeconds() - DAY]);
    const row = await this.db
      .prepare(
        `SELECT 1 FROM messages
         WHERE account_id = ? AND chat_id = ? AND message_id >= ? AND outgoing = 1 AND awaited_until >= ?
         LIMIT 1`,
      )
      .bind(chat.account_id, chat.chat_id, floor, since)
      .first();
    return row !== null;
  }

  async lastOutgoing(chat: ChatRef): Promise<StoredMessage | null> {
    const [floor] = await this.idFloors([chat], [nowSeconds() - 3 * DAY]);
    const row = await this.db
      .prepare(
        `SELECT * FROM messages
         WHERE account_id = ? AND chat_id = ? AND message_id >= ? AND outgoing = 1
         ORDER BY message_id DESC LIMIT 1`,
      )
      .bind(chat.account_id, chat.chat_id, floor)
      .first<MessageRow>();
    return row ? toMessage(row) : null;
  }

  /**
   * When the other side last wrote in a personal chat. Telegram lets a
   * business bot reply only within 24 hours of that, so this is read before
   * sending; it walks back from the newest message, so it costs little.
   */
  async lastIncoming(chat: ChatRef): Promise<StoredMessage | null> {
    const row = await this.db
      .prepare(
        `SELECT * FROM messages WHERE account_id = ? AND chat_id = ? AND outgoing = 0
         ORDER BY message_id DESC LIMIT 1`,
      )
      .bind(chat.account_id, chat.chat_id)
      .first<MessageRow>();
    return row ? toMessage(row) : null;
  }

  /** Keyed by refKey. */
  async lastMessageDates(chats: ChatRef[]): Promise<Map<string, number>> {
    const dates = new Map<string, number>();
    if (!chats.length) return dates;
    // One query per chat: each is a single primary-key probe from the end.
    const rows = await this.db.batch<ChatRef & { date: number }>(
      chats.map((chat) =>
        this.db
          .prepare(
            `SELECT account_id, chat_id, date FROM messages WHERE account_id = ? AND chat_id = ?
             ORDER BY message_id DESC LIMIT 1`,
          )
          .bind(chat.account_id, chat.chat_id),
      ),
    );
    for (const result of rows) {
      const row = result.results[0];
      if (row) dates.set(refKey(row), row.date);
    }
    return dates;
  }

  // --- buttons and reactions -----------------------------------------------

  /** Record a press; with `cap`, only while the message has fewer presses than that. */
  async insertPress(press: PressRow, cap?: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO button_presses (chat_id, message_id, callback_id, user_id, user_name, label, data, date)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE ?9 IS NULL
           OR (SELECT COUNT(*) FROM button_presses WHERE chat_id = ?1 AND message_id = ?2) < ?9
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        press.chat_id,
        press.message_id,
        press.callback_id,
        press.user_id,
        press.user_name,
        press.label,
        press.data,
        press.date,
        cap ?? null,
      )
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async pressesFor(chatId: number, messageId: number): Promise<PressRow[]> {
    const { results } = await this.db
      .prepare(
        "SELECT * FROM button_presses WHERE chat_id = ? AND message_id = ? ORDER BY date, callback_id",
      )
      .bind(chatId, messageId)
      .all<PressRow>();
    return results;
  }

  async setReaction(reaction: ReactionRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO reactions (chat_id, message_id, user_id, user_name, emoji, date)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (chat_id, message_id, user_id) DO UPDATE SET
           emoji = excluded.emoji, user_name = excluded.user_name, date = excluded.date`,
      )
      .bind(
        reaction.chat_id,
        reaction.message_id,
        reaction.user_id,
        reaction.user_name,
        reaction.emoji,
        reaction.date,
      )
      .run();
  }

  async deleteReaction(chatId: number, messageId: number, userId: number): Promise<void> {
    await this.db
      .prepare("DELETE FROM reactions WHERE chat_id = ? AND message_id = ? AND user_id = ?")
      .bind(chatId, messageId, userId)
      .run();
  }

  async reactionsFor(chatId: number, messageId: number): Promise<ReactionRow[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM reactions WHERE chat_id = ? AND message_id = ? ORDER BY date")
      .bind(chatId, messageId)
      .all<ReactionRow>();
    return results;
  }

  // --- forum topics --------------------------------------------------------

  /** Costs a write only when the name is new or changed. */
  async upsertTopic(chatId: number, threadId: number, name: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO topics (chat_id, thread_id, name, updated_at)
         SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM grants WHERE chat_id = ?1)
         ON CONFLICT (chat_id, thread_id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at
         WHERE name <> excluded.name`,
      )
      .bind(chatId, threadId, name, nowSeconds())
      .run();
  }

  async topics(chatIds: number[]): Promise<TopicRow[]> {
    if (!chatIds.length) return [];
    const ids = chatIds.slice(0, 90);
    const { results } = await this.db
      .prepare(
        `SELECT chat_id, thread_id, name FROM topics WHERE chat_id IN (${ids.map(() => "?").join(", ")})
         ORDER BY chat_id, name`,
      )
      .bind(...ids)
      .all<TopicRow>();
    return results;
  }

  // --- business connections and personal chats -----------------------------

  getBusinessConnection(): Promise<BusinessRow | null> {
    return this.db.prepare("SELECT * FROM business_connections").first<BusinessRow>();
  }

  businessConnectionById(connectionId: string): Promise<BusinessRow | null> {
    return this.db
      .prepare("SELECT * FROM business_connections WHERE connection_id = ?")
      .bind(connectionId)
      .first<BusinessRow>();
  }

  /**
   * Record the owner's connection as Telegram reports it. There is one
   * connection with the bot at a time; a new id (they reconnected) replaces
   * the old one.
   */
  async upsertBusinessConnection(row: {
    connection_id: string;
    rights: string;
    enabled: boolean;
  }): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO business_connections (slot, connection_id, rights, enabled, connected_at, updated_at)
         VALUES (1, ?1, ?2, ?3, ?4, ?4)
         ON CONFLICT (slot) DO UPDATE SET
           connection_id = excluded.connection_id,
           rights = excluded.rights,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .bind(row.connection_id, row.rights, row.enabled ? 1 : 0, nowSeconds())
      .run();
  }

  /**
   * The connection is gone: forget it and every personal message it brought
   * (filed under `accountId`, the owner's), in one go.
   */
  async dropPersonal(accountId: number): Promise<void> {
    if (accountId === BOT_ACCOUNT) return;
    await this.db.batch([
      this.db.prepare("DELETE FROM business_connections"),
      this.db.prepare("DELETE FROM personal_chats"),
      ...ACCOUNT_TABLES.map((table) =>
        this.db.prepare(`DELETE FROM ${table} WHERE account_id = ?`).bind(accountId),
      ),
    ]);
  }

  /**
   * Who a personal chat of `accountId` (the owner's account) is with. Costs a
   * write only when the name changed.
   */
  async upsertPersonalChat(accountId: number, chat: PersonalChatRow): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO personal_chats (chat_id, title, username, updated_at)
         SELECT ?2, ?3, ?4, ?5 WHERE ${personalOn("?1")}
         ON CONFLICT (chat_id) DO UPDATE SET
           title = excluded.title, username = excluded.username, updated_at = excluded.updated_at
         WHERE title IS NOT excluded.title OR username IS NOT excluded.username`,
      )
      .bind(accountId, chat.chat_id, chat.title, chat.username, nowSeconds())
      .run();
  }

  async listPersonalChats(): Promise<PersonalChatRow[]> {
    const { results } = await this.db
      .prepare("SELECT chat_id, title, username FROM personal_chats")
      .all<PersonalChatRow>();
    return results;
  }

  // --- upload nonces -------------------------------------------------------

  /** True the first time a nonce is seen; false on any replay. */
  async useNonce(nonce: string, expiresAt: number): Promise<boolean> {
    const result = await this.db
      .prepare("INSERT INTO upload_nonces (nonce, expires_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
      .bind(nonce, expiresAt)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  // --- memory ---------------------------------------------------------------

  getMemory(chatId: number): Promise<MemoryDoc | null> {
    return this.db
      .prepare("SELECT * FROM memory_docs WHERE chat_id = ?")
      .bind(chatId)
      .first<MemoryDoc>();
  }

  /** The general rules and a chat's own document, in one read; null where there is none. */
  async getMemoryPair(chatId: number): Promise<{ general: string | null; chat: string | null }> {
    const { results } = await this.db
      .prepare("SELECT chat_id, content FROM memory_docs WHERE chat_id IN (?, ?)")
      .bind(GENERAL_CHAT, chatId)
      .all<{ chat_id: number; content: string }>();
    const of = (id: number) => results.find((row) => row.chat_id === id)?.content ?? null;
    return { general: of(GENERAL_CHAT), chat: chatId === GENERAL_CHAT ? null : of(chatId) };
  }

  async listMemory(): Promise<{ chat_id: number; length: number; updated_at: number }[]> {
    const { results } = await this.db
      .prepare(
        `SELECT chat_id, length(content) AS length, updated_at FROM memory_docs
         ORDER BY updated_at DESC`,
      )
      .all<{ chat_id: number; length: number; updated_at: number }>();
    return results;
  }

  /**
   * Replace a document (null deletes it), keeping what it read before for
   * undo. Returns the id of that history entry.
   *
   * With `expected` (the content the writer read, null for none), nothing is
   * written unless the document still holds exactly that: every statement of
   * the batch checks it, so a racing writer cannot slip in between. Null is
   * returned then.
   */
  async writeMemory(
    chatId: number,
    content: string | null,
    by: string | null,
    expected?: string | null,
  ): Promise<number | null> {
    const now = nowSeconds();
    // ?4 is the content the writer read; unconditional writes bind null and never test it.
    const holds =
      expected === undefined
        ? "?4 IS NULL"
        : "(SELECT content FROM memory_docs WHERE chat_id = ?1) IS ?4";
    const params = [chatId, now, by, expected ?? null];
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT INTO memory_history (chat_id, content_before, changed_at, changed_by)
           SELECT ?1, (SELECT content FROM memory_docs WHERE chat_id = ?1), ?2, ?3
           WHERE ${holds}
           RETURNING id`,
        )
        .bind(...params),
      content === null
        ? this.db.prepare(`DELETE FROM memory_docs WHERE chat_id = ?1 AND ${holds}`).bind(...params)
        : this.db
            .prepare(
              `INSERT INTO memory_docs (chat_id, content, updated_at, updated_by)
               SELECT ?1, ?5, ?2, ?3 WHERE ${holds}
               ON CONFLICT (chat_id) DO UPDATE SET
                 content = excluded.content,
                 updated_at = excluded.updated_at,
                 updated_by = excluded.updated_by`,
            )
            .bind(...params, content),
      this.db
        .prepare(
          `DELETE FROM memory_history WHERE chat_id = ?1 AND id NOT IN (
             SELECT id FROM memory_history WHERE chat_id = ?1 ORDER BY id DESC LIMIT ?2)`,
        )
        .bind(chatId, MEMORY_VERSIONS),
    ]);
    const row = results[0].results[0] as { id: number } | undefined;
    return row?.id ?? null;
  }

  getMemoryChange(id: number): Promise<MemoryChange | null> {
    return this.db
      .prepare("SELECT * FROM memory_history WHERE id = ?")
      .bind(id)
      .first<MemoryChange>();
  }

  /** How many changes the document had after history entry `id`. */
  async memoryChangesAfter(chatId: number, id: number): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM memory_history WHERE chat_id = ? AND id > ?")
      .bind(chatId, id)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** One chat's memory, with its history and notices: nothing left to undo. */
  async deleteMemory(chatId: number): Promise<void> {
    await this.db.batch(
      USER_CHAT_TABLES.map((table) =>
        this.db.prepare(`DELETE FROM ${table} WHERE chat_id = ?`).bind(chatId),
      ),
    );
  }

  /** The whole memory, with its history and notices. */
  async wipeMemory(): Promise<void> {
    await this.db.batch(USER_CHAT_TABLES.map((table) => this.db.prepare(`DELETE FROM ${table}`)));
  }

  getMemoryNotice(chatId: number, client: string): Promise<MemoryNotice | null> {
    return this.db
      .prepare("SELECT * FROM memory_notices WHERE chat_id = ? AND client = ?")
      .bind(chatId, client)
      .first<MemoryNotice>();
  }

  async setMemoryNotice(notice: MemoryNotice): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO memory_notices (chat_id, client, message_id, first_history_id, sent_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (chat_id, client) DO UPDATE SET
           message_id = excluded.message_id,
           first_history_id = excluded.first_history_id,
           sent_at = excluded.sent_at`,
      )
      .bind(
        notice.chat_id,
        notice.client,
        notice.message_id,
        notice.first_history_id,
        notice.sent_at,
      )
      .run();
  }

  /** A notice was acted on: the next change gets a notice of its own. */
  async dropMemoryNotice(messageId: number): Promise<void> {
    await this.db.prepare("DELETE FROM memory_notices WHERE message_id = ?").bind(messageId).run();
  }

  // --- routines ------------------------------------------------------------

  getRoutine(): Promise<Routine | null> {
    return this.db.prepare("SELECT * FROM routines").first<Routine>();
  }

  async setRoutine(triggerId: string, tokenEnc: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO routines (slot, trigger_id, token_enc, updated_at) VALUES (1, ?1, ?2, ?3)
         ON CONFLICT (slot) DO UPDATE SET
           trigger_id = excluded.trigger_id, token_enc = excluded.token_enc,
           updated_at = excluded.updated_at, test_session = NULL, test_at = NULL`,
      )
      .bind(triggerId, tokenEnc, nowSeconds())
      .run();
  }

  async setRoutineTest(sessionId: string): Promise<void> {
    await this.db
      .prepare("UPDATE routines SET test_session = ?, test_at = ?")
      .bind(sessionId, nowSeconds())
      .run();
  }

  /** Whether this session has sent anything to the chat since `since` — a test start answering. */
  async sessionSpokeIn(chatId: number, sessionId: string, since: number): Promise<boolean> {
    const chat = { account_id: BOT_ACCOUNT, chat_id: chatId };
    const [floor] = await this.idFloors([chat], [since]);
    const row = await this.db
      .prepare(
        `SELECT 1 FROM messages
         WHERE account_id = ? AND chat_id = ? AND message_id >= ? AND outgoing = 1 AND session_id = ?
         LIMIT 1`,
      )
      .bind(chat.account_id, chat.chat_id, floor, sessionId)
      .first();
    return row !== null;
  }

  async deleteRoutine(): Promise<void> {
    await this.db.prepare("DELETE FROM routines").run();
  }

  // --- other providers -----------------------------------------------------

  async getAgentConfig(provider: string): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT config_enc FROM agent_configs WHERE provider = ?")
      .bind(provider)
      .first<{ config_enc: string }>();
    return row?.config_enc ?? null;
  }

  /** When the owner last changed that provider's settings; null when there are none. */
  async agentConfigSince(provider: string): Promise<number | null> {
    const row = await this.db
      .prepare("SELECT updated_at FROM agent_configs WHERE provider = ?")
      .bind(provider)
      .first<{ updated_at: number }>();
    return row?.updated_at ?? null;
  }

  /** `hook`: a hash of the path the provider's webhooks come to, if it sends any. */
  async setAgentConfig(
    provider: string,
    configEnc: string,
    hook: string | null = null,
    update?: { previous: string | null; retireSessions: boolean },
  ): Promise<boolean> {
    const save = this.db
      .prepare(
        `INSERT INTO agent_configs (provider, config_enc, updated_at, hook)
         SELECT ?1, ?2, ?3, ?4
         ${update ? "WHERE (SELECT config_enc FROM agent_configs WHERE provider = ?1) IS ?5" : ""}
         ON CONFLICT (provider) DO UPDATE SET
           config_enc = excluded.config_enc, updated_at = excluded.updated_at, hook = excluded.hook`,
      )
      .bind(provider, configEnc, nowSeconds(), hook, ...(update ? [update.previous] : []));
    if (update?.retireSessions && update.previous !== null) {
      const results = await this.db.batch([
        ...this.endAgentSessions(provider, update.previous),
        save,
      ]);
      return (results.at(-1)?.meta.changes ?? 0) > 0;
    }
    return ((await save.run()).meta.changes ?? 0) > 0;
  }

  /** Which provider's settings a webhook path belongs to, by its hash. */
  async agentByHook(hook: string): Promise<string | null> {
    const row = await this.db
      .prepare("SELECT provider FROM agent_configs WHERE hook = ?")
      .bind(hook)
      .first<{ provider: string }>();
    return row?.provider ?? null;
  }

  /** One provider's settings go, and the owner's sessions with it end. */
  async deleteAgentConfig(provider: string): Promise<void> {
    await this.db.batch([
      ...this.endAgentSessions(provider),
      this.db.prepare("DELETE FROM agent_configs WHERE provider = ?").bind(provider),
    ]);
  }

  /**
   * The sessions with a provider end: no message is passed into them any
   * more, and the sign-in their MCP tokens hang on is revoked, so a session
   * still running loses the tools at once. The next session started gets a
   * new sign-in.
   */
  private endAgentSessions(provider: string, previous?: string): D1PreparedStatement[] {
    // Each provider's sessions hold tokens of a sign-in of its own (src/oauth.ts `mintSessionToken`).
    const signIn = provider === "codex" ? CODEX_SIGN_IN : AGENTS_SIGN_IN;
    const guard =
      previous === undefined
        ? ""
        : " AND (SELECT config_enc FROM agent_configs WHERE provider = 'openai') = ?";
    const guardValues = previous === undefined ? [] : [previous];
    return [
      this.db
        .prepare(
          `UPDATE refresh_sessions SET revoked = 1 WHERE client_name = ? AND revoked = 0${guard}`,
        )
        .bind(signIn, ...guardValues),
      // What the relay was still to run for them is not run.
      this.db
        .prepare(
          `UPDATE relay_jobs SET status = 'failed', error = 'its provider was removed'
           WHERE status = 'queued' AND target_session IN (
             SELECT id FROM agent_sessions WHERE provider = ?)${guard}`,
        )
        .bind(provider, ...guardValues),
      provider === "openai"
        ? this.db
            .prepare(
              `UPDATE agent_sessions SET retired_at = ?, credential_check_at = NULL,
             cleanup_key = COALESCE(cleanup_key, (SELECT config_enc FROM agent_configs WHERE provider = 'openai'))
           WHERE provider = 'openai' AND retired_at IS NULL${guard}`,
            )
            .bind(nowSeconds(), ...guardValues)
        : this.db.prepare("DELETE FROM agent_sessions WHERE provider = ?").bind(provider),
    ];
  }

  /** Null: none chosen. */
  async setActiveProvider(provider: string | null): Promise<void> {
    await this.db.prepare("UPDATE owner SET active_provider = ?").bind(provider).run();
  }

  async listScheduledTasks(): Promise<ScheduledTask[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM scheduled_tasks ORDER BY title COLLATE NOCASE, id")
      .all<ScheduledTask>();
    return results;
  }

  scheduledTask(id: string): Promise<ScheduledTask | null> {
    return this.db.prepare("SELECT * FROM scheduled_tasks WHERE id = ?").bind(id).first();
  }

  /** `next_at` null: saved paused. */
  async addScheduledTask(
    task: Omit<ScheduleDetails, "next_at"> & { id: string; next_at: number | null },
  ): Promise<"created" | "exists" | "deleted" | "full"> {
    const nonce = `schedule-deleted:${task.id}`;
    const now = nowSeconds();
    const result = await this.db
      .prepare(
        `INSERT INTO scheduled_tasks (id, title, brief, cron, timezone, next_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6
         WHERE (SELECT COUNT(*) FROM scheduled_tasks) < 30
           AND NOT EXISTS (SELECT 1 FROM upload_nonces WHERE nonce = ?7 AND expires_at > ?8)
         ON CONFLICT DO NOTHING`,
      )
      .bind(task.id, task.title, task.brief, task.cron, task.timezone, task.next_at, nonce, now)
      .run();
    if ((result.meta.changes ?? 0) > 0) return "created";
    const status = await this.db
      .prepare(
        `SELECT CASE
           WHEN EXISTS (SELECT 1 FROM scheduled_tasks WHERE id = ?1) THEN 'exists'
           WHEN EXISTS (SELECT 1 FROM upload_nonces WHERE nonce = ?2 AND expires_at > ?3) THEN 'deleted'
           ELSE 'full' END AS status`,
      )
      .bind(task.id, nonce, now)
      .first<{ status: "exists" | "deleted" | "full" }>();
    return status?.status ?? "full";
  }

  async setScheduledTaskNext(id: string, next: number | null): Promise<void> {
    await this.db
      .prepare("UPDATE scheduled_tasks SET next_at = ? WHERE id = ?")
      .bind(next, id)
      .run();
  }

  /** Turn a paused task on, if it still reads as the owner was shown it. */
  async resumeScheduledTask(task: ScheduledTask, next: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE scheduled_tasks SET next_at = ?
         WHERE id = ? AND next_at IS NULL AND title = ? AND brief = ? AND cron = ? AND timezone = ?`,
      )
      .bind(next, task.id, task.title, task.brief, task.cron, task.timezone)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /**
   * Rewrite a task if it still reads as `from`, and drop the change suggested for it. A paused one
   * stays paused; the next run moves only with the recurrence, so a run now due is not skipped.
   */
  changeScheduledTask(from: ScheduledTask, to: ScheduleDetails): Promise<ScheduledTask | null> {
    return this.db
      .prepare(
        `UPDATE scheduled_tasks SET title = ?1, brief = ?2, cron = ?3, timezone = ?4, proposed = NULL,
           next_at = CASE WHEN next_at IS NULL OR (cron = ?3 AND timezone = ?4) THEN next_at ELSE ?5 END
         WHERE id = ?6 AND title = ?7 AND brief = ?8 AND cron = ?9 AND timezone = ?10
           AND proposed IS ?11 RETURNING *`,
      )
      .bind(
        ...[to.title, to.brief, to.cron, to.timezone, to.next_at],
        ...[from.id, from.title, from.brief, from.cron, from.timezone, from.proposed],
      )
      .first<ScheduledTask>();
  }

  /** Keep a suggested change, or drop it (null), if the task still reads as `from`. */
  async proposeScheduledTask(from: ScheduledTask, proposed: string | null): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE scheduled_tasks SET proposed = ?1
         WHERE id = ?2 AND title = ?3 AND brief = ?4 AND cron = ?5 AND timezone = ?6
           AND proposed IS ?7`,
      )
      .bind(proposed, from.id, from.title, from.brief, from.cron, from.timezone, from.proposed)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async deleteScheduledTask(id: string): Promise<void> {
    await this.db.batch([
      // Stale webhook or MCP retries may still arrive after the owner removed the task.
      this.db
        .prepare(
          `INSERT INTO upload_nonces (nonce, expires_at) SELECT ?1, ?2
           WHERE EXISTS (SELECT 1 FROM scheduled_tasks WHERE id = ?3)
           ON CONFLICT (nonce) DO UPDATE SET expires_at = excluded.expires_at`,
        )
        .bind(`schedule-deleted:${id}`, nowSeconds() + DAY, id),
      this.db.prepare("DELETE FROM scheduled_tasks WHERE id = ?").bind(id),
    ]);
  }

  async dueScheduledTasks(now: number): Promise<ScheduledTask[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM scheduled_tasks WHERE next_at <= ? ORDER BY next_at, id")
      .bind(now)
      .all<ScheduledTask>();
    return results;
  }

  claimScheduledTask(
    task: ScheduledTask,
    due: number,
    next: number | null,
  ): Promise<ScheduledTask | null> {
    return this.db
      .prepare(
        `UPDATE scheduled_tasks SET next_at = ?3, last_at = ?2, last_result = NULL
         WHERE id = ?1 AND next_at = ?4 AND cron = ?5 AND timezone = ?6 RETURNING *`,
      )
      .bind(task.id, due, next, task.next_at, task.cron, task.timezone)
      .first<ScheduledTask>();
  }

  async finishScheduledTask(id: string, due: number, result: string): Promise<void> {
    await this.db
      .prepare("UPDATE scheduled_tasks SET last_result = ? WHERE id = ? AND last_at = ?")
      .bind(result, id, due)
      .run();
  }

  async setOpenAITranscription(enabled: boolean): Promise<void> {
    await this.db
      .prepare("UPDATE owner SET openai_transcription = ?")
      .bind(enabled ? 1 : 0)
      .run();
  }

  /** Whether any assistant is set up to start: a routine or another provider. */
  async hasAssistant(): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT EXISTS (SELECT 1 FROM routines) OR EXISTS (SELECT 1 FROM agent_configs) AS any`,
      )
      .first<{ any: number }>();
    return row?.any === 1;
  }

  /**
   * Reserve a start before calling the provider. A retry leaves the original
   * reservation alone while its outcome is unknown.
   */
  async reserveAgentSession(
    session: Pick<
      AgentSession,
      "id" | "provider" | "kind" | "token_exp" | "signin" | "token_version" | "origin"
    > & {
      sandboxed?: boolean;
      credentialCheckAt?: number;
      model?: string;
      cleanupKey?: string;
    },
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO agent_sessions
           (id, provider, kind, token_exp, signin, token_version, origin, created_at,
            last_activity_at, sandboxed, credential_check_at, model, cleanup_key)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT (id) DO NOTHING`,
      )
      .bind(
        session.id,
        session.provider,
        session.kind,
        session.token_exp,
        session.signin,
        session.token_version,
        session.origin,
        nowSeconds(),
        session.sandboxed === undefined ? null : Number(session.sandboxed),
        session.credentialCheckAt ?? null,
        session.model ?? null,
        session.cleanupKey ?? null,
      )
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** The provider took the start: its own id for the session. */
  async setAgentExternal(id: string, externalId: string): Promise<void> {
    await this.db
      .prepare("UPDATE agent_sessions SET external_id = ?, last_activity_at = ? WHERE id = ?")
      .bind(externalId, nowSeconds(), id)
      .run();
  }

  /** A reserved start the provider refused: it never was. */
  async dropReservedAgentSession(id: string): Promise<void> {
    await this.db
      .prepare("DELETE FROM agent_sessions WHERE id = ? AND external_id IS NULL")
      .bind(id)
      .run();
  }

  /** A session by the Worker's id; null when it is gone. */
  getAgentSession(id: string): Promise<AgentSession | null> {
    return this.db
      .prepare("SELECT * FROM agent_sessions WHERE id = ?")
      .bind(id)
      .first<AgentSession>();
  }

  /** A session by the provider's own id: a failure or a stuck session asks. */
  agentSessionByExternal(provider: string, externalId: string): Promise<AgentSession | null> {
    return this.db
      .prepare("SELECT * FROM agent_sessions WHERE provider = ? AND external_id = ?")
      .bind(provider, externalId)
      .first<AgentSession>();
  }

  /** Refresh retention before admitting activity. A session claimed for deletion is closed. */
  async touchAgentSession(id: string): Promise<boolean> {
    const now = nowSeconds();
    const result = await this.db
      .prepare(
        `UPDATE agent_sessions SET last_activity_at = ?1
         WHERE id = ?2 AND cleanup_claim_at IS NULL AND retired_at IS NULL
           AND (last_activity_at IS NULL OR last_activity_at < ?1 - 60)`,
      )
      .bind(now, id)
      .run();
    if (result.meta.changes) return true;
    const row = await this.getAgentSession(id);
    return !!row && row.cleanup_claim_at === null && row.retired_at === null;
  }

  async trackClaudeSession(id: string, kind: "chat" | "scheduled" = "chat"): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO agent_sessions (id, provider, kind, created_at, last_activity_at)
         VALUES (?1, 'claude', ?3, ?2, ?2)
         ON CONFLICT (id) DO UPDATE SET last_activity_at = excluded.last_activity_at`,
      )
      .bind(id, nowSeconds(), kind)
      .run();
  }

  /**
   * Note that the owner was told this of the session; false when they were
   * already, or heard it failed (nothing comes after that).
   */
  async tellOnce(id: string, what: "failed" | "action"): Promise<boolean> {
    const result = await this.db
      .prepare(
        "UPDATE agent_sessions SET told = ?2 WHERE id = ?1 AND told IS NOT ?2 AND told IS NOT 'failed'",
      )
      .bind(id, what)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /**
   * A message went into the session after all: a later action it waits for is
   * worth telling again. A failure stands.
   */
  async clearTold(id: string): Promise<void> {
    await this.db
      .prepare("UPDATE agent_sessions SET told = NULL WHERE id = ? AND told = 'action'")
      .bind(id)
      .run();
  }

  /**
   * A session that never came to be (its start failed): what is queued for it
   * fails, and so do the starts in the log that went to it.
   */
  async failAgentSession(session: string, error: string): Promise<void> {
    await this.db.batch([
      this.db
        .prepare(
          `UPDATE relay_jobs SET status = 'failed', error = ?
           WHERE target_session = ? AND status = 'queued'`,
        )
        .bind(error, session),
      this.db
        .prepare(
          `UPDATE fires SET status = 'failed'
           WHERE session_id = ? AND status IN ('started', 'relayed')`,
        )
        .bind(session),
    ]);
  }

  /** The message whose start made the session, if a start in the log did. */
  firstFireOf(sessionId: string): Promise<{ chat_id: number; message_id: number } | null> {
    return this.db
      .prepare("SELECT chat_id, message_id FROM fires WHERE session_id = ? ORDER BY at LIMIT 1")
      .bind(sessionId)
      .first<{ chat_id: number; message_id: number }>();
  }

  /** The session was handed a new MCP token: when it runs out, and what it hangs on. */
  async setAgentToken(
    id: string,
    token: { exp: number; signin: string; version: number; checkAt: number },
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE agent_sessions SET token_exp = ?1, signin = ?2, token_version = ?3,
           credential_check_at = ?4 WHERE id = ?5 AND cleanup_claim_at IS NULL AND retired_at IS NULL`,
      )
      .bind(token.exp, token.signin, token.version, token.checkAt, id)
      .run();
  }

  async setAgentModel(id: string, model: string): Promise<void> {
    await this.db.prepare("UPDATE agent_sessions SET model = ? WHERE id = ?").bind(model, id).run();
  }

  async setAgentCredentialCheck(
    id: string,
    at: number | null,
    expected: Pick<AgentSession, "credential_check_at" | "token_exp">,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE agent_sessions SET credential_check_at = ? WHERE id = ?
        AND token_exp IS ? AND credential_check_at IS ? AND cleanup_claim_at IS NULL AND retired_at IS NULL`,
      )
      .bind(at, id, expected.token_exp, expected.credential_check_at)
      .run();
  }

  async dueOpenAICredentials(now: number, limit: number): Promise<AgentSession[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM agent_sessions WHERE provider = 'openai' AND external_id IS NOT NULL
           AND cleanup_claim_at IS NULL AND retired_at IS NULL AND credential_check_at <= ?
         ORDER BY credential_check_at LIMIT ?`,
      )
      .bind(now, limit)
      .all<AgentSession>();
    return results;
  }

  // --- where Claude answers -------------------------------------------------

  getClaudeChat(chatId: number): Promise<ClaudeChat | null> {
    return this.db
      .prepare("SELECT * FROM claude_chats WHERE chat_id = ?")
      .bind(chatId)
      .first<ClaudeChat>();
  }

  /** Claude answers in the chat; a chat where it does already stays as it is. */
  async claimClaudeChat(chatId: number): Promise<void> {
    await this.db
      .prepare(
        "INSERT INTO claude_chats (chat_id, since) VALUES (?, ?) ON CONFLICT (chat_id) DO NOTHING",
      )
      .bind(chatId, nowSeconds())
      .run();
  }

  async releaseClaudeChat(chatId: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM claude_chats WHERE chat_id = ?").bind(chatId),
      // A chat the bot is not in is the owner's only by this switch: the scenes there end with it.
      ...(isGuestKey(chatId) ? [this.finishScenesStatement("chat_id = ?", [chatId])] : []),
    ]);
  }

  async setClaudeOthersLimit(chatId: number, limit: number): Promise<void> {
    await this.db
      .prepare("UPDATE claude_chats SET others_limit = ? WHERE chat_id = ?")
      .bind(limit, chatId)
      .run();
  }

  async setClaudeOthers(chatId: number, others: boolean): Promise<void> {
    await this.db
      .prepare("UPDATE claude_chats SET others = ? WHERE chat_id = ?")
      .bind(others ? 1 : 0, chatId)
      .run();
  }

  /** The chats where Claude answers, and whether others may start it there. */
  async claudeChatsOf(): Promise<Map<number, boolean>> {
    const { results } = await this.db
      .prepare("SELECT chat_id, others FROM claude_chats")
      .all<{ chat_id: number; others: number }>();
    return new Map(results.map((row) => [row.chat_id, row.others === 1]));
  }

  async dropClaudeChats(): Promise<void> {
    await this.db.prepare("DELETE FROM claude_chats").run();
  }

  // --- starts --------------------------------------------------------------

  /**
   * Claim the start for this message in one statement: Telegram delivers
   * updates in parallel, and a burst of tags checked first and written after
   * would all pass. Only others are limited: `others` an hour in the chat,
   * starts, messages into sessions and scene wakes together. The owner never
   * is. Failed starts do not count.
   */
  async beginFire(fire: FireEntry, others: number): Promise<"claimed" | "again" | "limit"> {
    const now = nowSeconds();
    const result = await this.db
      .prepare(
        `INSERT INTO fires (chat_id, message_id, by_other, status, at, from_name, excerpt, album,
           scene_id, charged)
         SELECT ?1, ?2, ?3, 'pending', ?4, ?7, ?8, ?9, ?10, ?11
         WHERE (?11 = 0 OR (SELECT COUNT(*) FROM fires
                WHERE at >= ?5 AND chat_id = ?1 AND charged = 1
                  AND status IN ('pending', 'started', 'relayed')) < ?6)
           AND (?9 IS NULL OR NOT EXISTS (SELECT 1 FROM fires WHERE chat_id = ?1 AND album = ?9))
         ON CONFLICT (chat_id, message_id) DO NOTHING`,
      )
      .bind(
        fire.chatId,
        fire.messageId,
        fire.byOther ? 1 : 0,
        now,
        now - 3600,
        others,
        fire.fromName,
        fire.excerpt,
        fire.album,
        fire.sceneId ?? null,
        (fire.charged ?? fire.byOther) ? 1 : 0,
      )
      .run();
    if ((result.meta.changes ?? 0) > 0) return "claimed";
    const seen = await this.db
      .prepare("SELECT 1 FROM fires WHERE chat_id = ?1 AND (message_id = ?2 OR album = ?3) LIMIT 1")
      .bind(fire.chatId, fire.messageId, fire.album)
      .first();
    return seen ? "again" : "limit";
  }

  /**
   * A charge with no start of its own (a task a session started) stays on the
   * chat's count for the hour, and leads to no session: replies, the chat's
   * session of the day and the session's own start never find it.
   */
  async settleCharge(chatId: number, messageId: number): Promise<void> {
    await this.db
      .prepare(
        "UPDATE fires SET status = 'relayed', session_id = NULL WHERE chat_id = ? AND message_id = ? AND status = 'pending'",
      )
      .bind(chatId, messageId)
      .run();
  }

  /** A start claimed for nothing (a waking rule that did not wake after all): as if never claimed. */
  async dropFire(chatId: number, messageId: number): Promise<void> {
    await this.db
      .prepare("DELETE FROM fires WHERE chat_id = ? AND message_id = ? AND status = 'pending'")
      .bind(chatId, messageId)
      .run();
  }

  async endFire(
    chatId: number,
    messageId: number,
    outcome: { status: "started" | "relayed"; sessionId: string } | { status: "failed" | "joined" },
  ): Promise<void> {
    await this.db
      .prepare("UPDATE fires SET status = ?, session_id = ? WHERE chat_id = ? AND message_id = ?")
      .bind(outcome.status, "sessionId" in outcome ? outcome.sessionId : null, chatId, messageId)
      .run();
  }

  /**
   * Record a start held back by the limit. True when it is the first in this
   * chat within the hour: the owner hears about it once, not per message.
   */
  async noteLimited(fire: FireEntry): Promise<boolean> {
    const now = nowSeconds();
    const [earlier] = await this.db.batch([
      this.db
        .prepare(
          "SELECT 1 FROM fires WHERE chat_id = ? AND by_other = ? AND status = 'limited' AND at >= ? LIMIT 1",
        )
        .bind(fire.chatId, fire.byOther ? 1 : 0, now - 3600),
      this.db
        .prepare(
          `INSERT INTO fires (chat_id, message_id, by_other, status, at, from_name, excerpt, album)
           VALUES (?, ?, ?, 'limited', ?, ?, ?, ?) ON CONFLICT (chat_id, message_id) DO NOTHING`,
        )
        .bind(
          fire.chatId,
          fire.messageId,
          fire.byOther ? 1 : 0,
          now,
          fire.fromName,
          fire.excerpt,
          fire.album,
        ),
    ]);
    return earlier.results.length === 0;
  }

  /**
   * The latest starts in a chat, newest first: the chat's log. Tags held
   * back by the limit are only counted, so a flood of them cannot push the
   * real starts out of sight.
   */
  async firesIn(
    chatId: number,
    limit: number,
    since: number,
  ): Promise<{ fires: FireRow[]; limited: number }> {
    const [fires, limited] = await this.db.batch([
      this.db
        .prepare(
          `SELECT message_id, status, session_id, at, from_name, excerpt FROM fires
           WHERE chat_id = ? AND status != 'limited'
           ORDER BY at DESC, message_id DESC LIMIT ?`,
        )
        .bind(chatId, limit),
      this.db
        .prepare(
          "SELECT COUNT(*) AS n FROM fires WHERE chat_id = ? AND status = 'limited' AND at >= ?",
        )
        .bind(chatId, since),
    ]);
    return {
      fires: fires.results as FireRow[],
      limited: (limited.results[0] as { n: number } | undefined)?.n ?? 0,
    };
  }

  /**
   * A start for an earlier message in this chat since `since`: a session about
   * to read this one along. Earlier only — two messages handled at once must
   * not both wait on the other.
   */
  async recentStart(chatId: number, messageId: number, since: number): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT 1 FROM fires WHERE chat_id = ? AND message_id < ? AND message_id > 0 AND at >= ?
         AND status IN ('pending', 'started') LIMIT 1`,
      )
      .bind(chatId, messageId, since)
      .first();
    return row !== null;
  }

  /**
   * The session messages in these chats went to most recently since `since`:
   * the owner's own, or the one other members' messages go to. The two are
   * kept apart, so a session the owner works in never hears a third party.
   * Only a session started for that audience in these chats counts: a reply
   * passed into another session must not make it the chat's for the day.
   * A session a scene woke was told to read the scene, not the chat: it is no
   * chat's session of the day.
   */
  async latestSession(chatIds: number[], since: number, byOther: boolean): Promise<string | null> {
    const chats = chatIds.map((_, i) => `?${i + 3}`).join(", ");
    const row = await this.db
      .prepare(
        `SELECT f.session_id FROM fires f WHERE f.at >= ?1 AND f.by_other = ?2
         AND f.chat_id IN (${chats})
         AND f.status IN ('started', 'relayed') AND f.session_id IS NOT NULL AND f.scene_id IS NULL
         AND EXISTS (SELECT 1 FROM fires s WHERE s.session_id = f.session_id
                     AND s.status = 'started' AND s.by_other = ?2 AND s.scene_id IS NULL
                     AND s.chat_id IN (${chats}))
         ORDER BY f.at DESC, f.message_id DESC LIMIT 1`,
      )
      .bind(since, byOther ? 1 : 0, ...chatIds)
      .first<{ session_id: string }>();
    return row?.session_id ?? null;
  }

  /** Whether other members' starts already failed in this chat since `since`: the owner heard once. */
  async othersFailedSince(chatId: number, since: number): Promise<boolean> {
    const row = await this.db
      .prepare(
        `SELECT 1 FROM fires WHERE at >= ? AND chat_id = ? AND by_other = 1
         AND status = 'failed' LIMIT 1`,
      )
      .bind(since, chatId)
      .first();
    return row !== null;
  }

  // --- relay ---------------------------------------------------------------

  async getRelay(): Promise<RelayRow | null> {
    return this.db.prepare("SELECT * FROM relays").first<RelayRow>();
  }

  async relayByToken(tokenHash: string): Promise<RelayRow | null> {
    return this.db
      .prepare("SELECT * FROM relays WHERE token_hash = ?")
      .bind(tokenHash)
      .first<RelayRow>();
  }

  /** A new token: the old one stops working at once. */
  async setRelay(tokenHash: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO relays (slot, token_hash, created_at) VALUES (1, ?1, ?2)
         ON CONFLICT (slot) DO UPDATE SET token_hash = excluded.token_hash,
           created_at = excluded.created_at, last_seen = NULL, login_failed_at = NULL,
           offline_noticed_at = NULL, runners = NULL`,
      )
      .bind(tokenHash, nowSeconds())
      .run();
  }

  /** Removes the relay; the jobs it had not done fail and are returned. */
  async deleteRelay(): Promise<RelayJob[]> {
    const [, failed] = await this.db.batch([
      this.db.prepare("DELETE FROM relays"),
      this.db.prepare(
        `UPDATE relay_jobs SET status = 'failed', error = 'the relay was turned off'
         WHERE status IN ('queued', 'taken') RETURNING *`,
      ),
    ]);
    return failed.results as RelayJob[];
  }

  /** The relay asked for work: it is alive. Written at most every 30 s. */
  async touchRelay(now: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE relays SET last_seen = ?1, offline_noticed_at = NULL
         WHERE last_seen IS NULL OR last_seen < ?1 - 30`,
      )
      .bind(now)
      .run();
  }

  async setRelayLogin(failedAt: number | null): Promise<void> {
    await this.db.prepare("UPDATE relays SET login_failed_at = ?").bind(failedAt).run();
  }

  /** True when this call marked the relay as gone quiet: the owner hears once per outage. */
  async noteRelayOffline(now: number): Promise<boolean> {
    const result = await this.db
      .prepare("UPDATE relays SET offline_noticed_at = ? WHERE offline_noticed_at IS NULL")
      .bind(now)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async enqueueJob(
    job: Pick<
      RelayJob,
      | "id"
      | "target_session"
      | "body"
      | "origin"
      | "from_session"
      | "chat_id"
      | "message_id"
      | "thread_id"
      | "wants_answer"
      | "kind"
    > &
      Partial<Pick<RelayJob, "runner" | "params">>,
    /** `posting`: OpenAI sees the provenance before the direct delivery can start a turn. */
    status: "queued" | "posting" = "queued",
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO relay_jobs (id, target_session, body, origin, from_session,
           chat_id, message_id, thread_id, wants_answer, kind, status, created_at, runner, params)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        job.id,
        job.target_session,
        job.body,
        job.origin,
        job.from_session,
        job.chat_id,
        job.message_id,
        job.thread_id,
        job.wants_answer,
        job.kind,
        status,
        nowSeconds(),
        job.runner ?? "claude-continue",
        job.params ?? null,
      )
      .run();
  }

  /** Keep provenance for an uncertain delivery since the agent might have seen it. */
  async settleOpenAIDelivery(id: string, status: "done" | "failed" | "rejected"): Promise<void> {
    if (status === "rejected") {
      await this.db
        .prepare("DELETE FROM relay_jobs WHERE id = ? AND status = 'posting'")
        .bind(id)
        .run();
      return;
    }
    await this.db
      .prepare("UPDATE relay_jobs SET status = ? WHERE id = ? AND status = 'posting'")
      .bind(status, id)
      .run();
  }

  /**
   * Hand the oldest queued jobs the relay can run (`runners`) to it, each
   * once. A Codex thread is carried on only once its start told the thread's
   * id, and only one job of a thread at a time: the rest wait their turn.
   * `thread`: that id, for a job that carries one on.
   */
  async takeJobs(
    limit: number,
    runners: readonly Runner[],
    sandboxes: boolean,
  ): Promise<(RelayJob & { thread: string | null })[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE relay_jobs SET status = 'taken', taken_at = ?1
         WHERE id IN (SELECT j.id FROM relay_jobs j
                      LEFT JOIN agent_sessions s ON s.id = j.target_session
                      WHERE j.status = 'queued'
                        AND instr(?3, ',' || j.runner || ',') > 0
                        AND (?4 OR json_extract(j.params, '$.sandbox') IS NOT 'read-only')
                        AND (j.runner != 'codex-resume' OR (s.external_id IS NOT NULL
                          AND NOT EXISTS (SELECT 1 FROM relay_jobs t
                                          WHERE t.status = 'taken'
                                            AND t.target_session = j.target_session)))
                      ORDER BY j.created_at, j.message_id LIMIT ?2)
         RETURNING *, (SELECT external_id FROM agent_sessions
                       WHERE id = relay_jobs.target_session) AS thread`,
      )
      .bind(nowSeconds(), limit, `,${runners.join(",")},`, sandboxes ? 1 : 0)
      .all<RelayJob & { thread: string | null }>();
    return results.sort(
      (a, b) => a.created_at - b.created_at || (a.message_id ?? 0) - (b.message_id ?? 0),
    );
  }

  /** Sandboxed Codex jobs, queued for a relay that cannot sandbox: they fail now, not taken. */
  async failUnboxedJobs(error: string): Promise<RelayJob[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE relay_jobs SET status = 'failed', error = ?
         WHERE status = 'queued' AND runner IN ('codex-start', 'codex-resume')
           AND json_extract(params, '$.sandbox') = 'read-only' RETURNING *`,
      )
      .bind(error)
      .all<RelayJob>();
    return results.sort(
      (a, b) => a.created_at - b.created_at || (a.message_id ?? 0) - (b.message_id ?? 0),
    );
  }

  /** What the relay said it can run, when that changed. */
  async setRelayRunners(runners: string | null): Promise<void> {
    await this.db.prepare("UPDATE relays SET runners = ?").bind(runners).run();
  }

  /**
   * A Codex start the relay took told the thread's id: kept on the session,
   * whose queued messages can follow now. The first id told stands.
   */
  async setAgentThread(session: string, thread: string): Promise<void> {
    await this.db
      .prepare("UPDATE agent_sessions SET external_id = ? WHERE id = ? AND external_id IS NULL")
      .bind(thread, session)
      .run();
  }

  /** The relay's report on a job it took; null when there is no such job taken. */
  async finishJob(
    id: string,
    outcome: { ok: boolean; error: string | null },
  ): Promise<RelayJob | null> {
    return this.db
      .prepare(
        `UPDATE relay_jobs SET status = ?, error = ?
         WHERE id = ? AND status = 'taken' RETURNING *`,
      )
      .bind(outcome.ok ? "done" : "failed", outcome.ok ? null : outcome.error, id)
      .first<RelayJob>();
  }

  /**
   * Jobs gone stale, the oldest first, left as they are: each fails only when
   * what becomes of it is about to run (`expireJob`), so a sweep cut short
   * loses none. Claude's: queued ones nobody took since `queued` (the relay is
   * gone), and taken ones never reported since `taken` (it restarted or lost
   * the report). Codex's run for long: queued ones go stale after
   * `codexQueued` only while no relay that runs Codex was `online` since —
   * before that they may wait behind a running start, up to `codexHeld` — and
   * taken ones after `codexTaken`.
   */
  async staleJobs(
    cutoffs: {
      queued: number;
      taken: number;
      codexQueued: number;
      codexHeld: number;
      codexTaken: number;
      online: number;
    },
    limit: number,
  ): Promise<RelayJob[]> {
    const { results } = await this.db
      .prepare(
        `SELECT j.* FROM relay_jobs j
         WHERE (j.runner = 'claude-continue'
                AND ((j.status = 'queued' AND j.created_at < ?1)
                     OR (j.status = 'taken' AND j.taken_at < ?2)))
            OR (j.runner != 'claude-continue'
                AND ((j.status = 'queued' AND (j.created_at < ?4
                       OR (j.created_at < ?3 AND NOT EXISTS (
                         SELECT 1 FROM relays r WHERE r.last_seen >= ?6
                           AND instr(',' || r.runners || ',', ',codex,') > 0))))
                     OR (j.status = 'taken' AND j.taken_at < ?5)))
         ORDER BY j.created_at, j.message_id LIMIT ?7`,
      )
      .bind(
        cutoffs.queued,
        cutoffs.taken,
        cutoffs.codexQueued,
        cutoffs.codexHeld,
        cutoffs.codexTaken,
        cutoffs.online,
        limit,
      )
      .all<RelayJob>();
    return results;
  }

  /** A stale job fails, if it is still as it was found; null when it moved on meanwhile. */
  async expireJob(job: Pick<RelayJob, "id" | "status">): Promise<RelayJob | null> {
    return this.db
      .prepare(
        `UPDATE relay_jobs SET status = 'failed', error = ?
         WHERE id = ? AND status = ? RETURNING *`,
      )
      .bind(
        job.status === "queued" ? "the relay did not pick it up" : "the relay did not report back",
        job.id,
        job.status,
      )
      .first<RelayJob>();
  }

  /**
   * The day's messages still queued for a session that turned out gone: they
   * fail too, and the session started in its place reads them along.
   */
  async foldDayJobs(session: string): Promise<RelayJob[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE relay_jobs SET status = 'failed', error = 'its session was gone; the new one reads it'
         WHERE target_session = ? AND kind = 'day' AND status = 'queued' RETURNING *`,
      )
      .bind(session)
      .all<RelayJob>();
    return results;
  }

  async getJob(id: string): Promise<RelayJob | null> {
    return this.db.prepare("SELECT * FROM relay_jobs WHERE id = ?").bind(id).first<RelayJob>();
  }

  /** The first answer stands. False when there is no such question, it wants none, or it was answered. */
  async answerJob(id: string, answer: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE relay_jobs SET answer = ?, answered_at = ?
         WHERE id = ? AND answer IS NULL AND wants_answer = 1`,
      )
      .bind(redactSecrets(answer), nowSeconds(), id)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** The start's message names its session before the provider can act on it. */
  async bindFire(chatId: number, messageId: number, sessionId: string): Promise<void> {
    await this.db
      .prepare(
        "UPDATE fires SET session_id = ? WHERE chat_id = ? AND message_id = ? AND status = 'pending'",
      )
      .bind(sessionId, chatId, messageId)
      .run();
  }

  /** Whether a tag started this session, and for whom. Null: not by a tag. */
  async sessionStart(sessionId: string): Promise<{ by_other: boolean } | null> {
    const row = await this.db
      .prepare("SELECT by_other FROM fires WHERE session_id = ? AND status = 'started' LIMIT 1")
      .bind(sessionId)
      .first<{ by_other: number }>();
    return row ? { by_other: row.by_other === 1 } : null;
  }

  /**
   * Whether anyone but the owner has had messages relayed into this session —
   * scene wakes that others caused among them.
   */
  async sessionHeardOthers(sessionId: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        // A scene's wake from the session's own act is no third party's word.
        `SELECT 1 FROM agent_sessions WHERE id = ?1 AND heard_others = 1
         UNION ALL SELECT 1 FROM relay_jobs WHERE target_session = ?1 AND origin != 'user'
           AND (kind != 'scene' OR from_session IS NULL OR from_session != ?1) LIMIT 1`,
      )
      .bind(sessionId)
      .first();
    return row !== null;
  }

  /** Sessions the bot knows of, most recently heard of first. */
  async knownSessions(limit: number): Promise<KnownSession[]> {
    const [started, wrote, asked] = await this.db.batch([
      this.db.prepare(
        `SELECT session_id, chat_id, at, from_name, excerpt, by_other FROM fires
         WHERE status = 'started' AND session_id IS NOT NULL
         ORDER BY at DESC LIMIT 200`,
      ),
      this.db
        .prepare(
          `SELECT session_id, chat_id, MAX(date) AS at, text FROM messages
           WHERE account_id = ? AND sent_by = ${OWNER_ID} AND session_id IS NOT NULL
           GROUP BY session_id ORDER BY at DESC LIMIT 200`,
        )
        .bind(BOT_ACCOUNT),
      this.db.prepare(
        `SELECT target_session AS session_id, MAX(created_at) AS at FROM relay_jobs
         GROUP BY target_session ORDER BY at DESC LIMIT 200`,
      ),
    ]);
    const known = new Map<string, KnownSession>();
    const entry = (id: string) => known.get(id) ?? known.set(id, { session_id: id }).get(id)!;
    for (const row of started.results as {
      session_id: string;
      chat_id: number;
      at: number;
      from_name: string | null;
      excerpt: string | null;
      by_other: number;
    }[]) {
      const session = entry(row.session_id);
      session.started ??= { ...row, by_other: row.by_other === 1 };
    }
    for (const row of wrote.results as {
      session_id: string;
      chat_id: number;
      at: number;
      text: string;
    }[]) {
      entry(row.session_id).wrote = { chat_id: row.chat_id, at: row.at, text: row.text };
    }
    for (const row of asked.results as { session_id: string; at: number }[]) {
      entry(row.session_id).asked_at = row.at;
    }
    const last = (s: KnownSession) =>
      Math.max(s.started?.at ?? 0, s.wrote?.at ?? 0, s.asked_at ?? 0);
    return [...known.values()].sort((a, b) => last(b) - last(a)).slice(0, limit);
  }

  // --- guest calls ---------------------------------------------------------

  /** The chat a guest call came from, known since the first call there. */
  guestChat(chatType: string, chatId: number): Promise<GuestChat | null> {
    return this.db
      .prepare("SELECT * FROM guest_chats WHERE chat_type = ? AND chat_id = ?")
      .bind(chatType, chatId)
      .first<GuestChat>();
  }

  guestChatByKey(key: number): Promise<GuestChat | null> {
    return this.db
      .prepare("SELECT * FROM guest_chats WHERE id = ?")
      .bind(key - GUEST_BASE)
      .first<GuestChat>();
  }

  /** Remember the chat, and its title when it changed. */
  async upsertGuestChat(chatType: string, chatId: number, title: string | null) {
    const row = await this.db
      .prepare(
        `INSERT INTO guest_chats (chat_type, chat_id, title) VALUES (?, ?, ?)
         ON CONFLICT (chat_type, chat_id) DO UPDATE SET title = excluded.title RETURNING *`,
      )
      .bind(chatType, chatId, title)
      .first<GuestChat>();
    return row!;
  }

  /** The guest chats where Claude answers, latest first, with whether others may call there. */
  async guestChatsOf(): Promise<(GuestChat & { others: number })[]> {
    const { results } = await this.db
      .prepare(
        `SELECT g.*, c.others FROM claude_chats c JOIN guest_chats g ON g.id = c.chat_id - ?1
         WHERE c.chat_id >= ?1 ORDER BY c.since DESC LIMIT 30`,
      )
      .bind(GUEST_BASE)
      .all<GuestChat & { others: number }>();
    return results;
  }

  /** Record a call from a chat the bot is not in. Null when Telegram already delivered it. */
  async insertGuestCall(
    call: Omit<
      GuestCall,
      "id" | "inline_message_id" | "answer" | "at" | "buttons" | "media" | "scene_id"
    >,
  ) {
    const row = await this.db
      .prepare(
        `INSERT INTO guest_calls
           (chat_key, query_id, from_id, from_name, from_username, by_other, text, file, reply, at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (query_id) DO NOTHING RETURNING id`,
      )
      .bind(
        call.chat_key,
        call.query_id,
        call.from_id,
        call.from_name,
        call.from_username,
        call.by_other,
        redactSecrets(call.text),
        call.file,
        call.reply,
        nowSeconds(),
      )
      .first<{ id: number }>();
    return row?.id ?? null;
  }

  /** The bot's one message in that chat, which answers edit. */
  async setGuestMessage(id: number, inlineMessageId: string): Promise<void> {
    await this.db
      .prepare("UPDATE guest_calls SET inline_message_id = ? WHERE id = ?")
      .bind(inlineMessageId, id)
      .run();
  }

  getGuestCall(id: number): Promise<GuestCall | null> {
    return this.db.prepare("SELECT * FROM guest_calls WHERE id = ?").bind(id).first<GuestCall>();
  }

  /**
   * What answer_guest put on the call's message: its text, buttons and media. It replaces what the
   * ended scene `over` left there. False when another scene took the message while Telegram was
   * taking the answer: what it shows is that scene's.
   */
  async setGuestAnswer(
    id: number,
    answer: string,
    shown: { buttons?: string | null; media?: string | null },
    over: number | null,
  ): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE guest_calls SET answer = ?, buttons = ?, media = COALESCE(?, media), scene_id = NULL
         WHERE id = ? AND (scene_id IS NULL OR scene_id = ?)`,
      )
      .bind(redactSecrets(answer), shown.buttons ?? null, shown.media ?? null, id, over)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** The call whose message this is: a press on an inline message names nothing else. */
  guestCallByMessage(inlineMessageId: string): Promise<GuestCall | null> {
    return this.db
      .prepare("SELECT * FROM guest_calls WHERE inline_message_id = ?")
      .bind(inlineMessageId)
      .first<GuestCall>();
  }

  /**
   * A scene takes the call's message, unless one runs there already: its id
   * is returned then. The message's own buttons go with it.
   */
  async takeGuestMessage(id: number, sceneId: number): Promise<number | null> {
    const taken = await this.db
      .prepare(
        `UPDATE guest_calls SET scene_id = ?1, buttons = NULL WHERE id = ?2 AND (scene_id IS NULL
           OR NOT EXISTS (SELECT 1 FROM scenes WHERE id = guest_calls.scene_id AND status = 'active'))`,
      )
      .bind(sceneId, id)
      .run();
    if (taken.meta.changes) return null;
    const row = await this.db
      .prepare("SELECT scene_id FROM guest_calls WHERE id = ?")
      .bind(id)
      .first<{ scene_id: number | null }>();
    return row?.scene_id ?? null;
  }

  /**
   * A scene that took the call's message could not start there: the message
   * gets back what it had, unless something else took it since.
   */
  async returnGuestMessage(
    id: number,
    sceneId: number,
    had: Pick<GuestCall, "buttons" | "scene_id">,
  ): Promise<void> {
    await this.db
      .prepare("UPDATE guest_calls SET scene_id = ?, buttons = ? WHERE id = ? AND scene_id = ?")
      .bind(had.scene_id, had.buttons, id, sceneId)
      .run();
  }

  // --- refresh sessions ----------------------------------------------------

  /**
   * Move a session from `generation` to the next, if that is still current
   * and it is not revoked. A session with no row yet is at generation 0.
   * False when another refresh got there first, or the token is stale.
   */
  async advanceRefresh(id: string, generation: number, expiresAt: number): Promise<boolean> {
    const row = await this.db
      .prepare(
        `INSERT INTO refresh_sessions (id, generation, rotated_at, expires_at)
         VALUES (?1, ?2 + 1, ?3, ?4)
         ON CONFLICT (id) DO UPDATE SET
           generation = excluded.generation,
           rotated_at = excluded.rotated_at,
           expires_at = excluded.expires_at
         WHERE refresh_sessions.generation = ?2
           AND refresh_sessions.revoked = 0
         RETURNING generation`,
      )
      .bind(id, generation, nowSeconds(), expiresAt)
      .first<{ generation: number }>();
    return row !== null;
  }

  /** A new sign-in, at generation 0: what the code exchange hands out. */
  async createSignIn(id: string, clientName: string | null, expiresAt: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO refresh_sessions (id, generation, rotated_at, expires_at, client_name, created_at)
         VALUES (?1, 0, ?2, ?3, ?4, ?2)`,
      )
      .bind(id, nowSeconds(), expiresAt, clientName)
      .run();
  }

  /**
   * The owner's standing sign-in named `clientName`, kept until at least
   * `expiresAt`; a new one when there is none. For sign-ins the Worker holds
   * itself (src/oauth.ts `mintSessionToken`): no refresh token, one row.
   */
  async workerSignIn(clientName: string, expiresAt: number, newId: string): Promise<string> {
    const now = nowSeconds();
    const found = await this.db
      .prepare(
        `UPDATE refresh_sessions SET rotated_at = ?1, expires_at = MAX(expires_at, ?2)
         WHERE id = (SELECT id FROM refresh_sessions
                     WHERE client_name = ?3 AND revoked = 0 AND expires_at > ?1
                     ORDER BY created_at DESC LIMIT 1)
         RETURNING id`,
      )
      .bind(now, expiresAt, clientName)
      .first<{ id: string }>();
    if (found) return found.id;
    await this.createSignIn(newId, clientName, expiresAt);
    return newId;
  }

  /** The owner's row and, when `sessionId` is given, whether that sign-in is revoked. */
  tokenState(sessionId: string | null): Promise<TokenState | null> {
    return this.db
      .prepare(
        `SELECT u.token_version, u.connected_at, u.username, u.first_name,
                s.revoked AS session_revoked, s.client_name
         FROM owner u LEFT JOIN refresh_sessions s ON s.id = ?`,
      )
      .bind(sessionId)
      .first<TokenState>();
  }

  /** Sign-ins still standing, the most recently used first. */
  async listSignIns(): Promise<RefreshSessionRow[]> {
    const { results } = await this.db
      .prepare(
        `SELECT * FROM refresh_sessions WHERE revoked = 0 AND expires_at > ?
         ORDER BY rotated_at DESC`,
      )
      .bind(nowSeconds())
      .all<RefreshSessionRow>();
    return results;
  }

  /** Ends one sign-in. False when there is no such one standing. */
  async revokeSignIn(id: string): Promise<boolean> {
    const result = await this.db
      .prepare("UPDATE refresh_sessions SET revoked = 1 WHERE id = ? AND revoked = 0")
      .bind(id)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  getRefreshSession(id: string): Promise<RefreshSessionRow | null> {
    return this.db
      .prepare("SELECT * FROM refresh_sessions WHERE id = ?")
      .bind(id)
      .first<RefreshSessionRow>();
  }

  /** Every refresh token of the session stops working. */
  async revokeRefreshSession(id: string, expiresAt: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO refresh_sessions (id, generation, rotated_at, expires_at, revoked)
         VALUES (?1, 0, ?2, ?3, 1)
         ON CONFLICT (id) DO UPDATE SET revoked = 1`,
      )
      .bind(id, nowSeconds(), expiresAt)
      .run();
  }

  // --- retention -----------------------------------------------------------

  async purgeLocalAgentSessions(cutoff: number): Promise<void> {
    await this.db
      .prepare(
        `DELETE FROM agent_sessions WHERE COALESCE(last_activity_at, created_at) < ?
           AND provider != 'openai'
           AND NOT EXISTS (SELECT 1 FROM relay_jobs WHERE target_session = agent_sessions.id
                             AND status IN ('queued', 'taken'))`,
      )
      .bind(cutoff)
      .run();
  }

  /** Exclude incoming activity while the remote deletion is in progress. A crashed claim expires. */
  async claimExpiredOpenAISessions(
    cutoff: number,
    claim: number,
    limit: number,
  ): Promise<AgentSession[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE agent_sessions SET cleanup_claim_at = ?2 WHERE id IN (
           SELECT id FROM agent_sessions WHERE provider = 'openai'
             AND (external_id IS NOT NULL OR created_at < ?2 - 600)
             AND (retired_at IS NOT NULL OR COALESCE(last_activity_at, created_at) < ?1)
             AND (cleanup_claim_at IS NULL OR cleanup_claim_at < ?2 - 600)
             AND (cleanup_retry_at IS NULL OR cleanup_retry_at <= ?2)
           ORDER BY COALESCE(cleanup_retry_at, 0), retired_at IS NULL,
             COALESCE(last_activity_at, created_at) LIMIT ?3
         ) RETURNING *`,
      )
      .bind(cutoff, claim, limit)
      .all<AgentSession>();
    return results;
  }

  async finishAgentCleanup(id: string, claim: number): Promise<void> {
    await this.db
      .prepare("DELETE FROM agent_sessions WHERE id = ? AND cleanup_claim_at = ?")
      .bind(id, claim)
      .run();
  }

  async releaseAgentCleanup(id: string, claim: number): Promise<void> {
    await this.db
      .prepare(
        "UPDATE agent_sessions SET cleanup_claim_at = NULL, cleanup_retry_at = ? WHERE id = ? AND cleanup_claim_at = ?",
      )
      .bind(nowSeconds() + 300, id, claim)
      .run();
  }

  async purge(cutoff: number): Promise<number> {
    const results = await this.db.batch([
      // A scene's messages stay while the scene does: they are drawn and reacted to.
      this.db
        .prepare(
          `DELETE FROM messages WHERE date < ? AND NOT (account_id = 0 AND EXISTS (
             SELECT 1 FROM scene_links l
             WHERE l.kind = 'message' AND l.key = messages.chat_id || ':' || messages.message_id))`,
        )
        .bind(cutoff),
      this.db.prepare("DELETE FROM button_presses WHERE date < ?").bind(cutoff),
      this.db.prepare("DELETE FROM reactions WHERE date < ?").bind(cutoff),
      this.db.prepare("DELETE FROM upload_nonces WHERE expires_at < ?").bind(nowSeconds()),
      // A day past expiry: tokens can outlive their row by a few minutes, and
      // a session with no row would start afresh.
      this.db.prepare("DELETE FROM refresh_sessions WHERE expires_at < ?").bind(nowSeconds() - DAY),
      this.db.prepare("DELETE FROM day_marks WHERE day < ?").bind(Math.floor(cutoff / DAY)),
      this.db.prepare("DELETE FROM fires WHERE at < ?").bind(cutoff),
      // The transcript can stay active long after a relay record expires. Preserve its provenance.
      this.db
        .prepare(
          `UPDATE agent_sessions SET heard_others = 1 WHERE heard_others = 0 AND EXISTS (
           SELECT 1 FROM relay_jobs j WHERE j.target_session = agent_sessions.id AND j.created_at < ?
             AND j.origin != 'user' AND (j.kind != 'scene' OR j.from_session IS NOT agent_sessions.id)
             AND (j.status IN ('posting', 'taken', 'done') OR (j.status = 'failed'
               AND (j.taken_at IS NOT NULL OR agent_sessions.provider = 'openai'))))`,
        )
        .bind(cutoff),
      this.db.prepare("DELETE FROM relay_jobs WHERE created_at < ?").bind(cutoff),
      this.db.prepare("DELETE FROM guest_calls WHERE at < ?").bind(cutoff),
      // Guest chats Claude no longer answers in: turned off in the menu.
      this.db
        .prepare(
          `DELETE FROM guest_chats WHERE NOT EXISTS (
             SELECT 1 FROM claude_chats c WHERE c.chat_id = guest_chats.id + ?
           )`,
        )
        .bind(GUEST_BASE),
      // People nobody has heard from within retention.
      this.db.prepare(
        `DELETE FROM personal_chats WHERE NOT EXISTS (
           SELECT 1 FROM messages m
           WHERE m.account_id = ${OWNER_ID} AND m.chat_id = personal_chats.chat_id
         )`,
      ),
    ]);
    return results[0].meta.changes ?? 0;
  }

  /**
   * Delete up to `limit` messages and day marks no longer anyone's: those of
   * accounts other than the bot's and the owner's, and the bot's in chats that
   * are neither the owner's private chat nor a group with a grant. Left from
   * the days the deployment had several users; a few batches a night clear
   * them. Returns how many messages went: below `limit`, nothing is left.
   */
  async sweepForeignAccounts(ownerId: number, limit: number): Promise<number> {
    // An empty sweep is final for this owner: nothing foreign can arrive since.
    if ((await this.getMeta("foreign_swept")) === String(ownerId)) return 0;
    const foreign = `(account_id NOT IN (?1, ?2) OR (account_id = ?1 AND chat_id <> ?2
      AND NOT EXISTS (SELECT 1 FROM grants g WHERE g.chat_id = t.chat_id)))`;
    const [messages, days] = await this.db.batch([
      this.db
        .prepare(
          `DELETE FROM messages WHERE (account_id, chat_id, message_id) IN (
             SELECT account_id, chat_id, message_id FROM messages t WHERE ${foreign} LIMIT ?3)`,
        )
        .bind(BOT_ACCOUNT, ownerId, limit),
      this.db
        .prepare(
          `DELETE FROM day_marks WHERE (account_id, chat_id, day) IN (
             SELECT account_id, chat_id, day FROM day_marks t WHERE ${foreign} LIMIT ?3)`,
        )
        .bind(BOT_ACCOUNT, ownerId, limit),
    ]);
    const swept = messages.meta.changes ?? 0;
    if (swept === 0 && !(days.meta.changes ?? 0))
      await this.setMeta("foreign_swept", String(ownerId));
    return swept;
  }

  // --- scenes --------------------------------------------------------------

  async createScene(row: NewScene): Promise<number> {
    return (await this.insertScene(row))!;
  }

  /**
   * Insert a scene only if the newest scene is still `newest` (0 for none)
   * and fewer than `limit` run in its chat: one statement, so of two starts
   * keyed on the same `newest` one passes. Null when it did not.
   */
  createSceneIf(row: NewScene, claim: { newest: number; limit: number }): Promise<number | null> {
    return this.insertScene(row, claim);
  }

  private async insertScene(
    row: NewScene,
    claim?: { newest: number; limit: number },
  ): Promise<number | null> {
    const now = nowSeconds();
    const created = await this.db
      .prepare(
        `INSERT INTO scenes (chat_id, thread_id, owner_name, session_id, agent, title, brief,
           def, source, state, template_id, template_version, inline_id, messages, created, updated)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         ${claim ? GUARD : ""} RETURNING id`,
      )
      .bind(
        row.chat_id,
        row.thread_id,
        row.owner_name,
        row.session_id,
        row.agent,
        row.title,
        row.brief,
        row.def,
        row.source,
        row.state,
        row.template_id ?? null,
        row.template_version ?? null,
        row.inline_id ?? null,
        row.messages ?? "[]",
        now,
        now,
        ...(claim ? [claim.newest, row.chat_id, claim.limit] : []),
      )
      .first<{ id: number }>();
    return created?.id ?? null;
  }

  getScene(id: number): Promise<SceneRow | null> {
    return this.db.prepare("SELECT * FROM scenes WHERE id = ?").bind(id).first<SceneRow>();
  }

  /**
   * Write what an event changed, if nobody else did in between: false when the
   * version moved (the caller reads again and retries). A change of `state`
   * counts as activity; drawing alone does not move `updated`.
   */
  async commitScene(id: number, version: number, patch: ScenePatch): Promise<boolean> {
    const sets = Object.entries(patch)
      .filter(([, value]) => value !== undefined)
      .map(([column]) => `${column} = ?`);
    const values: unknown[] = Object.values(patch).filter((value) => value !== undefined);
    const result = await this.db
      .prepare(
        `UPDATE scenes SET ${[...sets, "version = version + 1", "updated = ?"].join(", ")}
         WHERE id = ? AND version = ?`,
      )
      .bind(...values, nowSeconds(), id, version)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** Let others draw a scene held until `hold` for a new definition; its screen is owed again. */
  async releaseScene(id: number, hold: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE scenes SET dirty = 1, quiet_until = CASE quiet_until WHEN ? THEN 0 ELSE quiet_until END
         WHERE id = ?`,
      )
      .bind(hold, id)
      .run();
  }

  /**
   * How the scene was drawn: no version change, nothing an event depends on. Nothing of it concerns
   * a scene that let its message go meanwhile.
   */
  async markSceneDrawn(
    id: number,
    drawn: { dirty?: number; edited_at?: number; quiet_until?: number },
  ): Promise<void> {
    const entries = Object.entries(drawn).filter(([, value]) => value !== undefined);
    if (!entries.length) return;
    await this.db
      .prepare(
        `UPDATE scenes SET ${entries.map(([column]) => `${column} = ?`).join(", ")}
         WHERE id = ? AND messages != '[]'`,
      )
      .bind(...entries.map(([, value]) => value), id)
      .run();
  }

  /*
   * What a scene's actions keep beside its state — recent posts, live
   * messages, the open poll — changes by targeted statements, never by
   * writing back a copy read earlier: two events at once must not lose
   * one another's message or poll.
   */

  /** Count a post against the minute's limit, if it allows one more. */
  async spendScenePost(id: number, perMinute: number): Promise<boolean> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = await this.db
        .prepare("SELECT posts FROM scenes WHERE id = ?")
        .bind(id)
        .first<{ posts: string | null }>();
      if (!row) return false;
      const now = nowSeconds();
      const recent = ((row.posts ? JSON.parse(row.posts) : []) as number[]).filter(
        (at) => at > now - 60,
      );
      if (recent.length >= perMinute) return false;
      const result = await this.db
        .prepare("UPDATE scenes SET posts = ? WHERE id = ? AND posts IS ?")
        .bind(JSON.stringify([...recent, now]), id, row.posts)
        .run();
      if ((result.meta.changes ?? 0) > 0) return true;
    }
    return false;
  }

  /** Add a live message, if the scene has room for it. */
  async addLiveMessage(id: number, message: SceneMessage, limit: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE scenes SET messages = json_insert(messages, '$[#]', json(?)) WHERE id = ?
         AND json_array_length(messages) < ?`,
      )
      .bind(JSON.stringify(message), id, limit)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** A live message that is gone from the chat leaves the scene's list. */
  async dropLiveMessage(id: number, messageId: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE scenes SET messages = (
           SELECT json_group_array(json(value)) FROM json_each(scenes.messages)
           WHERE json_extract(value, '$.id') != ?2)
         WHERE id = ?1`,
      )
      .bind(id, messageId)
      .run();
  }

  /** Take the scene's one poll slot; false when a poll is open already. */
  async claimScenePoll(id: number, poll: string): Promise<boolean> {
    const result = await this.db
      .prepare("UPDATE scenes SET poll = ? WHERE id = ? AND poll IS NULL")
      .bind(poll, id)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** Put what the slot holds from `was` to `poll` (null frees it). */
  async setScenePoll(id: number, was: string, poll: string | null): Promise<boolean> {
    const result = await this.db
      .prepare("UPDATE scenes SET poll = ? WHERE id = ? AND poll = ?")
      .bind(poll, id, was)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  async unlinkScene(kind: "message" | "poll", key: string): Promise<void> {
    await this.db
      .prepare("DELETE FROM scene_links WHERE kind = ? AND key = ?")
      .bind(kind, key)
      .run();
  }

  /**
   * Take the owed redraw, in one statement: exactly one of those waiting gets
   * the row, with the edit's time already set, so a commit after it waits its
   * second; one that read the row before must read it again. Null when nothing
   * is owed, Telegram asked for quiet, or an edit was sent after `editedBefore`.
   * A hold for a new definition that ran out is over with it.
   */
  async claimRedraw(id: number, now: number, editedBefore: number): Promise<SceneRow | null> {
    return this.db
      .prepare(
        `UPDATE scenes SET dirty = 0, edited_at = ?2, quiet_until = 0, version = version + 1
         WHERE id = ?1 AND dirty = 1 AND quiet_until <= ?2
           AND edited_at <= ?3
         RETURNING *`,
      )
      .bind(id, now, editedBefore)
      .first<SceneRow>();
  }

  /**
   * An ended scene lets its guest call's message go, for something else replaces it whole: with no
   * message left, no drawing, owed now or later, reaches it. One replacement at a time, until
   * `until` at most (an isolate may die): null while another is under way, or the scene still runs.
   */
  letMessageGo(id: number, now: number, until: number): Promise<SceneRow | null> {
    return this.db
      .prepare(
        `UPDATE scenes SET messages = '[]', dirty = 0, quiet_until = ?3, version = version + 1
         WHERE id = ?1 AND status != 'active' AND (messages != '[]' OR quiet_until <= ?2)
         RETURNING *`,
      )
      .bind(id, now, until)
      .first<SceneRow>();
  }

  /**
   * The replacement begun with `until` failed: the message is the scene's again, and owed its last
   * drawing — unless something else has taken it since.
   */
  async takeMessageBack(id: number, until: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE scenes SET messages = ?, dirty = 1, quiet_until = 0, version = version + 1
         WHERE id = ? AND messages = '[]' AND quiet_until = ? AND EXISTS (SELECT 1 FROM guest_calls g
           WHERE g.inline_message_id = scenes.inline_id AND g.scene_id = scenes.id)`,
      )
      .bind(GUEST_MESSAGES, id, until)
      .run();
  }

  /** A scene in use, though its state did not change: the daily cleanup must not end it. */
  async touchScene(id: number): Promise<void> {
    await this.db
      .prepare("UPDATE scenes SET updated = ? WHERE id = ?")
      .bind(nowSeconds(), id)
      .run();
  }

  /** Scenes ended in bulk; their buttons are owed (drawEnded, or the daily run, takes them off). */
  private finishScenesStatement(where: string, values: unknown[]): D1PreparedStatement {
    return this.db
      .prepare(
        `UPDATE scenes SET status = 'finished', version = version + 1, updated = ?, dirty = 1
         WHERE status = 'active' AND ${where}`,
      )
      .bind(nowSeconds(), ...values);
  }

  /** Scenes matching `where`, with their links and events. */
  private dropScenesStatements(where: string, values: unknown[]): D1PreparedStatement[] {
    return [
      ...["scene_links", "scene_events"].map((table) =>
        this.db
          .prepare(`DELETE FROM ${table} WHERE scene_id IN (SELECT id FROM scenes WHERE ${where})`)
          .bind(...values),
      ),
      this.db.prepare(`DELETE FROM scenes WHERE ${where}`).bind(...values),
    ];
  }

  /** Active scenes nobody touched since `before`: the daily cleanup ends them. */
  async idleScenes(before: number, limit: number): Promise<number[]> {
    const { results } = await this.db
      .prepare("SELECT id FROM scenes WHERE status = 'active' AND updated < ? LIMIT ?")
      .bind(before, limit)
      .all<{ id: number }>();
    return results.map((row) => row.id);
  }

  /** Scenes whose last drawing is still owed (Telegram asked for quiet then), finished ones first. */
  async undrawnScenes(limit: number): Promise<number[]> {
    const { results } = await this.db
      .prepare("SELECT id FROM scenes WHERE dirty = 1 ORDER BY status = 'active' LIMIT ?")
      .bind(limit)
      .all<{ id: number }>();
    return results.map((row) => row.id);
  }

  /** Finished scenes whose last drawing is owed, in one chat or everywhere. */
  async undrawnScenesOf(limit: number, chatId?: number): Promise<number[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id FROM scenes WHERE status = 'finished' AND dirty = 1
         AND (?1 IS NULL OR chat_id = ?1) LIMIT ?2`,
      )
      .bind(chatId ?? null, limit)
      .all<{ id: number }>();
    return results.map((row) => row.id);
  }

  /** Scenes finished before `before` go, with their links and events. */
  async dropFinishedScenes(before: number): Promise<void> {
    await this.db.batch(this.dropScenesStatements("status = 'finished' AND updated < ?", [before]));
  }

  /** A scene and everything that leads to it or came of it. */
  async deleteScene(id: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM scene_links WHERE scene_id = ?").bind(id),
      this.db.prepare("DELETE FROM scene_events WHERE scene_id = ?").bind(id),
      this.db.prepare("DELETE FROM scenes WHERE id = ?").bind(id),
    ]);
  }

  async finishScene(id: number, owed = false): Promise<void> {
    await this.db
      .prepare(
        `UPDATE scenes SET status = 'finished', version = version + 1, updated = ?, dirty = max(dirty, ?)
         WHERE id = ? AND status = 'active'`,
      )
      .bind(nowSeconds(), owed ? 1 : 0, id)
      .run();
  }

  /**
   * The scene's messages may show an older screen: they are to be drawn again.
   * It counts as an edit, so that one on its way learns that another followed.
   */
  async oweRedraw(id: number, now: number): Promise<void> {
    await this.db
      .prepare(
        `UPDATE scenes SET dirty = 1, edited_at = max(?, edited_at + 1), version = version + 1
         WHERE id = ? AND messages != '[]'`,
      )
      .bind(now, id)
      .run();
  }

  /** How many scenes run in a chat. */
  async countScenesOf(chatId: number): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM scenes WHERE chat_id = ? AND status = 'active'")
      .bind(chatId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** The oldest start that counts against the others' limit in a chat. */
  async oldestOthersStart(chatId: number, since: number): Promise<number | null> {
    const row = await this.db
      .prepare(
        `SELECT MIN(at) AS at FROM fires WHERE chat_id = ? AND charged = 1
         AND at >= ? AND status IN ('pending', 'started', 'relayed')`,
      )
      .bind(chatId, since)
      .first<{ at: number | null }>();
    return row?.at ?? null;
  }

  async sceneEventCount(sceneId: number): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM scene_events WHERE scene_id = ?")
      .bind(sceneId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /**
   * The session a scene's wakes go to, once a start made one: the owner's
   * own, or (`others`) the one third parties' wakes go to. `scene` is as the
   * start saw it: redefined or given another session since, it is left alone.
   */
  async setSceneSession(
    scene: Pick<SceneRow, "id" | "def" | "session_id" | "others_session_id">,
    sessionId: string,
    others: boolean,
  ): Promise<void> {
    await this.db
      .prepare(
        `UPDATE scenes SET ${others ? "others_session_id" : "session_id"} = ?
         WHERE id = ? AND def = ? AND session_id IS ? AND others_session_id IS ?`,
      )
      .bind(sessionId, scene.id, scene.def, scene.session_id, scene.others_session_id)
      .run();
  }

  /** The active scenes everywhere, the newest first, a page at a time, for the menu. */
  async activeScenesOf(
    limit: number,
    offset = 0,
  ): Promise<{ id: number; title: string; chat_id: number }[]> {
    const { results } = await this.db
      .prepare(
        "SELECT id, title, chat_id FROM scenes WHERE status = 'active' ORDER BY id DESC LIMIT ? OFFSET ?",
      )
      .bind(limit, offset)
      .all<{ id: number; title: string; chat_id: number }>();
    return results;
  }

  /** The newest scene, running or not (0 for none): a ready-made game's ▶ names it. */
  async lastSceneOf(): Promise<number> {
    const row = await this.db
      .prepare("SELECT MAX(id) AS id FROM scenes")
      .first<{ id: number | null }>();
    return row?.id ?? 0;
  }

  /** How many scenes run anywhere. */
  async countActiveScenesOf(): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM scenes WHERE status = 'active'")
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** End every running scene, everywhere; how many ended. Their drawing is owed. */
  async finishScenesOf(): Promise<number> {
    const result = await this.finishScenesStatement("1", []).run();
    return result.meta.changes ?? 0;
  }

  /** The active scenes in a chat, for the menu. */
  async scenesOf(chatId: number): Promise<{ id: number; title: string }[]> {
    const { results } = await this.db
      .prepare("SELECT id, title FROM scenes WHERE chat_id = ? AND status = 'active' ORDER BY id")
      .bind(chatId)
      .all<{ id: number; title: string }>();
    return results;
  }

  async linkScene(
    kind: "message" | "poll",
    key: string,
    sceneId: number,
    view?: string,
  ): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO scene_links (kind, key, scene_id, view) VALUES (?, ?, ?, ?)
         ON CONFLICT (kind, key) DO UPDATE SET scene_id = excluded.scene_id, view = excluded.view`,
      )
      .bind(kind, key, sceneId, view ?? null)
      .run();
  }

  sceneByLink(
    kind: "message" | "poll",
    key: string,
  ): Promise<{ scene_id: number; view: string | null } | null> {
    return this.db
      .prepare("SELECT scene_id, view FROM scene_links WHERE kind = ? AND key = ?")
      .bind(kind, key)
      .first<{ scene_id: number; view: string | null }>();
  }

  /** Record an event for the session; the next number in the scene's log. */
  async addSceneEvent(
    sceneId: number,
    event: {
      name: string;
      user_id: number | null;
      user_name: string | null;
      data: string | null;
      woke?: boolean;
    },
  ): Promise<number> {
    const [inserted] = await this.db.batch<{ seq: number }>([
      this.db
        .prepare(
          `INSERT INTO scene_events (scene_id, seq, name, user_id, user_name, data, date, woke)
           SELECT ?1, COALESCE(MAX(seq), 0) + 1, ?2, ?3, ?4, ?5, ?6, ?7 FROM scene_events
           WHERE scene_id = ?1
           RETURNING seq`,
        )
        .bind(
          sceneId,
          event.name,
          event.user_id,
          event.user_name,
          event.data,
          nowSeconds(),
          event.woke ? 1 : 0,
        ),
      // A live scene keeps only its latest events: a log per press must not grow without end.
      this.db
        .prepare(
          `DELETE FROM scene_events WHERE scene_id = ?1
           AND seq <= (SELECT MAX(seq) FROM scene_events WHERE scene_id = ?1) - ?2`,
        )
        .bind(sceneId, SCENE_EVENTS_KEPT),
    ]);
    return inserted.results[0].seq;
  }

  async sceneEvents(sceneId: number, afterSeq: number, limit: number): Promise<SceneEventRow[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM scene_events WHERE scene_id = ? AND seq > ? ORDER BY seq LIMIT ?")
      .bind(sceneId, afterSeq, limit)
      .all<SceneEventRow>();
    return results;
  }

  /** The latest events, oldest of them first. */
  async lastSceneEvents(sceneId: number, limit: number): Promise<SceneEventRow[]> {
    const { results } = await this.db
      .prepare("SELECT * FROM scene_events WHERE scene_id = ? ORDER BY seq DESC LIMIT ?")
      .bind(sceneId, limit)
      .all<SceneEventRow>();
    return results.reverse();
  }
  // --- saved scenes -----------------------------------------------------------

  /** The saved scenes, the most recently used first; definitions left out. */
  async listTemplates(): Promise<SceneTemplateEntry[]> {
    const { results } = await this.db
      .prepare(
        `SELECT id, name, title, brief, version, uses, kept, created, updated, used
         FROM scene_templates ORDER BY used DESC, id DESC`,
      )
      .all<SceneTemplateEntry>();
    return results;
  }

  getTemplate(name: string): Promise<SceneTemplateRow | null> {
    return this.db
      .prepare("SELECT * FROM scene_templates WHERE name = ?")
      .bind(name)
      .first<SceneTemplateRow>();
  }

  getTemplateById(id: number): Promise<SceneTemplateRow | null> {
    return this.db
      .prepare("SELECT * FROM scene_templates WHERE id = ?")
      .bind(id)
      .first<SceneTemplateRow>();
  }

  /** A saved scene of this shape, the one with exactly this definition first. */
  templateLike(shape: string, definition: string): Promise<SceneTemplateRow | null> {
    return this.db
      .prepare(
        `SELECT * FROM scene_templates WHERE shape = ?
         ORDER BY definition = ? DESC, used DESC LIMIT 1`,
      )
      .bind(shape, definition)
      .first<SceneTemplateRow>();
  }

  /** An earlier version of a saved scene, while it is kept. */
  async templateVersion(templateId: number, version: number): Promise<string | null> {
    const row = await this.db
      .prepare(
        "SELECT definition FROM scene_template_history WHERE template_id = ? AND version = ?",
      )
      .bind(templateId, version)
      .first<{ definition: string }>();
    return row?.definition ?? null;
  }

  async countTemplates(): Promise<number> {
    const row = await this.db
      .prepare("SELECT COUNT(*) AS n FROM scene_templates")
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  /** Save a new one; null when the name is taken. */
  async insertTemplate(t: {
    name: string;
    title: string;
    brief: string | null;
    definition: string;
    shape: string;
    kept: boolean;
  }): Promise<number | null> {
    const now = nowSeconds();
    const row = await this.db
      .prepare(
        `INSERT INTO scene_templates (name, title, brief, definition, shape, kept, created,
           updated, used)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (name) DO NOTHING RETURNING id`,
      )
      .bind(t.name, t.title, t.brief, t.definition, t.shape, t.kept ? 1 : 0, now, now, now)
      .first<{ id: number }>();
    return row?.id ?? null;
  }

  /**
   * Bring the library down to `limit` by dropping auto-saved scenes, the one
   * unused the longest first — possibly the one just saved, when all others
   * were saved on purpose. One transaction, so scenes saved at once never
   * leave more than `limit`. Returns the names dropped.
   */
  async trimTemplates(limit: number): Promise<string[]> {
    const victims = `SELECT id FROM scene_templates WHERE kept = 0
      ORDER BY used, id
      LIMIT MAX(0, (SELECT COUNT(*) FROM scene_templates) - ?1)`;
    const results = await this.db.batch<{ name: string }>([
      this.db
        .prepare(`UPDATE scenes SET template_id = NULL WHERE template_id IN (${victims})`)
        .bind(limit),
      this.db
        .prepare(`DELETE FROM scene_template_history WHERE template_id IN (${victims})`)
        .bind(limit),
      this.db
        .prepare(`DELETE FROM scene_templates WHERE id IN (${victims}) RETURNING name`)
        .bind(limit),
    ]);
    return results[2].results.map((row) => row.name);
  }

  /** Saved on purpose: a full library never drops it. */
  async keepTemplate(name: string): Promise<void> {
    await this.db
      .prepare("UPDATE scene_templates SET kept = 1 WHERE name = ? AND kept = 0")
      .bind(name)
      .run();
  }

  /**
   * Replace a saved scene's definition if it is still at `version`, keeping
   * the one it replaces. False when it moved on (or is gone).
   */
  async updateTemplate(
    name: string,
    version: number,
    t: { title: string; brief: string | null; definition: string; shape: string },
  ): Promise<boolean> {
    const now = nowSeconds();
    const results = await this.db.batch([
      this.db
        .prepare(
          `INSERT OR REPLACE INTO scene_template_history (template_id, version, definition, changed_at)
           SELECT id, version, definition, ?3 FROM scene_templates WHERE name = ?1 AND version = ?2`,
        )
        .bind(name, version, now),
      this.db
        .prepare(
          `UPDATE scene_templates SET title = ?3, brief = ?4, definition = ?5, shape = ?7,
             version = version + 1, updated = ?6, kept = 1
           WHERE name = ?1 AND version = ?2`,
        )
        .bind(name, version, t.title, t.brief, t.definition, now, t.shape),
      this.db
        .prepare(
          `DELETE FROM scene_template_history WHERE template_id =
             (SELECT id FROM scene_templates WHERE name = ?1)
           AND version <= (SELECT version FROM scene_templates WHERE name = ?1) - 1 - ?2`,
        )
        .bind(name, TEMPLATE_VERSIONS),
    ]);
    return (results[1].meta.changes ?? 0) > 0;
  }

  /** False when there is no such saved scene or the new name is taken. */
  async renameTemplate(name: string, newName: string): Promise<boolean> {
    const result = await this.db
      .prepare(
        "UPDATE OR IGNORE scene_templates SET name = ?2, updated = ?3, kept = 1 WHERE name = ?1",
      )
      .bind(name, newName, nowSeconds())
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** It started a scene. */
  /**
   * Count a start from the menu, if the saved scene is still at `version`
   * and started `uses` times: what the card showed. Two presses on one card
   * cannot both pass; a changed scene passes neither.
   */
  async claimTemplateStart(id: number, version: number, uses: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `UPDATE scene_templates SET uses = uses + 1, used = ?
         WHERE id = ? AND version = ? AND uses = ?`,
      )
      .bind(nowSeconds(), id, version, uses)
      .run();
    return (result.meta.changes ?? 0) > 0;
  }

  /** A claimed start that did not happen after all. */
  async unclaimTemplateStart(id: number): Promise<void> {
    await this.db
      .prepare("UPDATE scene_templates SET uses = MAX(uses - 1, 0) WHERE id = ?")
      .bind(id)
      .run();
  }

  async useTemplate(id: number): Promise<void> {
    await this.db
      .prepare("UPDATE scene_templates SET uses = uses + 1, used = ? WHERE id = ?")
      .bind(nowSeconds(), id)
      .run();
  }

  private dropTemplatesStatements(where: string, values: unknown[]): D1PreparedStatement[] {
    const ids = `SELECT id FROM scene_templates WHERE ${where}`;
    return [
      this.db
        .prepare(`UPDATE scenes SET template_id = NULL WHERE template_id IN (${ids})`)
        .bind(...values),
      this.db
        .prepare(`DELETE FROM scene_template_history WHERE template_id IN (${ids})`)
        .bind(...values),
      this.db.prepare(`DELETE FROM scene_templates WHERE ${where}`).bind(...values),
    ];
  }

  /** A saved scene and its versions; scenes started from it go on. */
  async deleteTemplate(name: string): Promise<boolean> {
    const results = await this.db.batch(this.dropTemplatesStatements("name = ?", [name]));
    return (results[2].meta.changes ?? 0) > 0;
  }
}
