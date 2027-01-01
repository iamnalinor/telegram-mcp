/**
 * Database schema, applied by the Worker itself.
 *
 * The deploy button creates the D1 database but runs no migrations, so the
 * Worker brings the schema up on first use: one read per isolate to check the
 * version, and the DDL only when it is behind. Every statement is idempotent,
 * so two isolates racing on a fresh database both succeed.
 *
 * Built to spend few writes, because D1 bills — and the free plan caps — rows
 * written per account per day, and every index entry is one more row:
 *   - `messages` has no secondary index. Per-chat reads walk the primary key
 *     (message ids grow within a chat); the daily purge scans, which costs
 *     only reads.
 *   - Small, rarely written tables (grants, presses) get the indexes they need.
 */

import { GUEST_BASE } from "./store";

const SCHEMA_VERSION = 33;

const MESSAGES_COLUMNS = `
    account_id INTEGER NOT NULL DEFAULT 0,
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    date INTEGER NOT NULL,
    edited_at INTEGER,
    thread_id INTEGER,
    from_id INTEGER,
    from_name TEXT,
    from_username TEXT,
    forwarded_from TEXT,
    text TEXT NOT NULL DEFAULT '',
    text_lc TEXT NOT NULL DEFAULT '',
    reply_to_id INTEGER,
    quote TEXT,
    mentions_bot INTEGER NOT NULL DEFAULT 0,
    outgoing INTEGER NOT NULL DEFAULT 0,
    file_kind TEXT,
    file_id TEXT,
    file_name TEXT,
    file_mime TEXT,
    file_size INTEGER,
    file_attachments TEXT,
    is_rich INTEGER NOT NULL DEFAULT 0,
    buttons TEXT,
    mark_choice INTEGER NOT NULL DEFAULT 0,
    sent_by INTEGER,
    via_bot TEXT,
    as_chat INTEGER NOT NULL DEFAULT 0,
    session_id TEXT,
    awaited_until INTEGER,
    album TEXT,
    agent TEXT,
    PRIMARY KEY (account_id, chat_id, message_id)`;

/** Every column of `messages` but account_id, as they stood before version 4. */
const V2_MESSAGE_COLUMNS =
  "chat_id, message_id, date, edited_at, thread_id, from_id, from_name, from_username, " +
  "forwarded_from, text, text_lc, reply_to_id, quote, mentions_bot, outgoing, file_kind, file_id, " +
  "file_name, file_mime, file_size, buttons, mark_choice, sent_by";

const DAY_MARKS_COLUMNS = `
    account_id INTEGER NOT NULL DEFAULT 0,
    chat_id INTEGER NOT NULL,
    day INTEGER NOT NULL,
    first_id INTEGER NOT NULL,
    PRIMARY KEY (account_id, chat_id, day)`;

// The one account the deployment belongs to (src/context.ts); no row until it is bound.
const OWNER_COLUMNS = `
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    user_id INTEGER NOT NULL,
    username TEXT,
    first_name TEXT,
    language TEXT,
    token_version INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    -- When the owner first signed an assistant in. Groups are linked only after that.
    connected_at INTEGER,
    -- Whose sessions new starts go to (src/agents/route.ts); null: none chosen, nothing starts.
    active_provider TEXT,
    openai_transcription INTEGER NOT NULL DEFAULT 1,
    -- What the bot does when someone else adds it to a group: 'notify' or 'leave'.
    stranger_adds TEXT NOT NULL DEFAULT 'notify'`;

/** The columns `owner` takes over from the `users` table of version 27. */
const USER_COLUMNS =
  "user_id, username, first_name, language, token_version, created_at, connected_at, " +
  "active_provider, openai_transcription";

/*
 * Tables that lost their user column in version 29 and had it in a key, so
 * step 29 copies them: what they are now, and the columns it carries over.
 * The one-row ones (`slot = 1`) are the owner's, as `owner` is.
 */

// `left_at`: the owner disconnected and the bot left; the history is kept until retention ends.
const GRANTS_COLUMNS = `
    chat_id INTEGER PRIMARY KEY,
    source TEXT NOT NULL,
    visible_from INTEGER NOT NULL,
    granted_at INTEGER NOT NULL,
    left_at INTEGER`;

const MEMORY_DOCS_COLUMNS = `
    chat_id INTEGER PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    updated_by TEXT`;

const MEMORY_NOTICES_COLUMNS = `
    chat_id INTEGER NOT NULL,
    client TEXT NOT NULL,
    message_id INTEGER NOT NULL,
    first_history_id INTEGER NOT NULL,
    sent_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, client)`;

const ROUTINES_COLUMNS = `
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    trigger_id TEXT NOT NULL,
    token_enc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    test_session TEXT,
    test_at INTEGER`;

const AGENT_CONFIGS_COLUMNS = `
    provider TEXT PRIMARY KEY,
    config_enc TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    hook TEXT`;

const RELAYS_COLUMNS = `
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_seen INTEGER,
    login_failed_at INTEGER,
    offline_noticed_at INTEGER,
    runners TEXT`;

const BUSINESS_COLUMNS = `
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    connection_id TEXT NOT NULL UNIQUE,
    rights TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    connected_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL`;

const SCENE_TEMPLATES_COLUMNS = `
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    brief TEXT,
    definition TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    uses INTEGER NOT NULL DEFAULT 0,
    kept INTEGER NOT NULL DEFAULT 0,
    shape TEXT,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL,
    used INTEGER NOT NULL`;

const PERSONAL_CHATS_COLUMNS = `
    chat_id INTEGER PRIMARY KEY,
    title TEXT,
    username TEXT,
    updated_at INTEGER NOT NULL`;

/** Each copied table: its user column, and the columns kept (`slot` is set to 1 where it has one). */
const COPIED: {
  table: string;
  columns: string;
  withoutRowid?: true;
  user: string;
  kept: string;
  slot?: true;
}[] = [
  {
    table: "grants",
    columns: GRANTS_COLUMNS,
    user: "user_id",
    kept: "chat_id, source, visible_from, granted_at",
  },
  {
    table: "memory_docs",
    columns: MEMORY_DOCS_COLUMNS,
    user: "user_id",
    kept: "chat_id, content, updated_at, updated_by",
  },
  {
    table: "memory_notices",
    columns: MEMORY_NOTICES_COLUMNS,
    withoutRowid: true,
    user: "user_id",
    kept: "chat_id, client, message_id, first_history_id, sent_at",
  },
  {
    table: "routines",
    columns: ROUTINES_COLUMNS,
    user: "user_id",
    kept: "trigger_id, token_enc, updated_at, test_session, test_at",
    slot: true,
  },
  {
    table: "agent_configs",
    columns: AGENT_CONFIGS_COLUMNS,
    withoutRowid: true,
    user: "user_id",
    kept: "provider, config_enc, updated_at, hook",
  },
  {
    table: "relays",
    columns: RELAYS_COLUMNS,
    user: "user_id",
    kept: "token_hash, created_at, last_seen, login_failed_at, offline_noticed_at, runners",
    slot: true,
  },
  {
    table: "business_connections",
    columns: BUSINESS_COLUMNS,
    user: "user_id",
    kept: "connection_id, rights, enabled, connected_at, updated_at",
    slot: true,
  },
  {
    table: "scene_templates",
    columns: SCENE_TEMPLATES_COLUMNS,
    user: "owner",
    kept: "id, name, title, brief, definition, version, uses, kept, shape, created, updated, used",
  },
  {
    table: "personal_chats",
    columns: PERSONAL_CHATS_COLUMNS,
    user: "account_id",
    kept: "chat_id, title, username, updated_at",
  },
];

/**
 * Tables that keep their shape but for the user column, which goes; with it
 * the indexes that named it, which SCHEMA makes again without it.
 */
const TRIMMED: { table: string; user: string; indexes?: string[] }[] = [
  { table: "refresh_sessions", user: "user_id" },
  {
    table: "agent_sessions",
    user: "user_id",
    indexes: ["agent_sessions_by_kind", "agent_sessions_by_provider"],
  },
  { table: "relay_jobs", user: "user_id", indexes: ["relay_jobs_by_user"] },
  { table: "fires", user: "user_id", indexes: ["fires_by_user"] },
  { table: "claude_chats", user: "user_id" },
  { table: "guest_calls", user: "user_id" },
  { table: "memory_history", user: "user_id", indexes: ["memory_history_by_doc"] },
  { table: "scenes", user: "owner" },
];

/** The owner's id inside a statement; NULL while the deployment is unbound. */
const OWNER_ID = "(SELECT user_id FROM owner)";

/**
 * A chat of the bot's own account that is no longer anyone's: neither the
 * owner's private chat, nor a group they have a grant for, nor a guest chat.
 */
const FOREIGN_CHAT = `chat_id < ${GUEST_BASE} AND chat_id IS NOT ${OWNER_ID}
  AND chat_id NOT IN (SELECT chat_id FROM grants)`;

const SCHEMA: string[] = [
  `CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  ) WITHOUT ROWID`,

  `CREATE TABLE IF NOT EXISTS owner (${OWNER_COLUMNS})`,

  `CREATE TABLE IF NOT EXISTS scheduled_tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    brief TEXT NOT NULL,
    cron TEXT NOT NULL,
    timezone TEXT NOT NULL,
    next_at INTEGER,
    last_at INTEGER,
    last_result TEXT,
    proposed TEXT
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS scheduled_tasks_due ON scheduled_tasks (next_at)
    WHERE next_at IS NOT NULL`,

  `CREATE TABLE IF NOT EXISTS chats (
    chat_id INTEGER PRIMARY KEY,
    type TEXT NOT NULL,
    title TEXT,
    username TEXT,
    is_forum INTEGER NOT NULL DEFAULT 0,
    bot_is_admin INTEGER NOT NULL DEFAULT 0,
    visible_history INTEGER,
    updated_at INTEGER NOT NULL
  )`,

  `CREATE TABLE IF NOT EXISTS grants (${GRANTS_COLUMNS})`,

  // Keyed by the account the message belongs to, as in Telegram itself: message
  // ids count per account, and a business connection shows the owner's private
  // chats under the other person's id. 0 is the bot's own account (its DM with
  // the owner, and groups); otherwise the owner's, for their personal chats.
  `CREATE TABLE IF NOT EXISTS messages (${MESSAGES_COLUMNS}
  ) WITHOUT ROWID`,

  `CREATE TABLE IF NOT EXISTS button_presses (
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    callback_id TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    user_name TEXT,
    label TEXT NOT NULL,
    data TEXT NOT NULL,
    date INTEGER NOT NULL,
    PRIMARY KEY (chat_id, message_id, callback_id)
  ) WITHOUT ROWID`,

  `CREATE TABLE IF NOT EXISTS reactions (
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    user_id INTEGER NOT NULL,
    user_name TEXT,
    emoji TEXT NOT NULL,
    date INTEGER NOT NULL,
    PRIMARY KEY (chat_id, message_id, user_id)
  ) WITHOUT ROWID`,

  // Forum topic names, learned from the topic-created message Telegram attaches to every
  // message posted in a topic. Bot API offers no way to list topics.
  `CREATE TABLE IF NOT EXISTS topics (
    chat_id INTEGER NOT NULL,
    thread_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, thread_id)
  ) WITHOUT ROWID`,

  // The first message id of each chat on each UTC day. Message ids grow within
  // a chat, so this turns "since <date>" into a primary-key range and keeps
  // reads proportional to the window searched, not the whole chat. Written at
  // most once per chat per day.
  `CREATE TABLE IF NOT EXISTS day_marks (${DAY_MARKS_COLUMNS}
  ) WITHOUT ROWID`,

  `CREATE TABLE IF NOT EXISTS upload_nonces (
    nonce TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  ) WITHOUT ROWID`,

  // One row per sign-in that has refreshed at least once: which generation of
  // its refresh token is current. Written once per refresh, about daily.
  `CREATE TABLE IF NOT EXISTS refresh_sessions (
    id TEXT PRIMARY KEY,
    generation INTEGER NOT NULL,
    rotated_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    revoked INTEGER NOT NULL DEFAULT 0,
    client_name TEXT,
    created_at INTEGER
) WITHOUT ROWID`,

  // Memory: one Markdown document per chat, written by the owner's
  // assistants. The private chat with the bot is the owner's own id.
  `CREATE TABLE IF NOT EXISTS memory_docs (${MEMORY_DOCS_COLUMNS})`,

  // What each document read before a change: for undo. A few per document.
  `CREATE TABLE IF NOT EXISTS memory_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    content_before TEXT,
    changed_at INTEGER NOT NULL,
    changed_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS memory_history_by_doc ON memory_history (chat_id, id)`,

  // The last notice about changes to a document, so changes in quick
  // succession edit one message instead of sending many.
  `CREATE TABLE IF NOT EXISTS memory_notices (${MEMORY_NOTICES_COLUMNS}) WITHOUT ROWID`,

  // The owner's Claude Code routine, started when they tag Claude in Telegram.
  // The API token is encrypted with a key derived from the bot token.
  `CREATE TABLE IF NOT EXISTS routines (${ROUTINES_COLUMNS})`,

  // Other providers' settings (src/agents/openai.ts): one encrypted JSON per
  // provider, kept when the owner switches to another one. `hook`: a hash of
  // the path the provider's webhooks come to, which finds the provider
  // without decrypting anything.
  `CREATE TABLE IF NOT EXISTS agent_configs (${AGENT_CONFIGS_COLUMNS}) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS agent_configs_by_hook ON agent_configs (hook)`,

  // Sessions under ids the Worker gives them (oa_…, cx_…), and the provider's
  // own id for each (a Codex thread's, once the relay tells it). `token_exp`:
  // when the MCP token it was handed runs out, so a delivery near that hands
  // it a new one; `signin` and `token_version`: what that token hangs on, so
  // a session whose sign-in ended is not fed any more. `told`: what the user
  // last heard of it (failed, action), from the provider's webhooks or the
  // relay. `origin`: whom a task's chat session acted for when it started it
  // (src/tools/tasks.ts), and whom a Codex start was for; null for OpenAI's
  // sessions started from Telegram, whose start in `fires` says it.
  `CREATE TABLE IF NOT EXISTS agent_sessions (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    external_id TEXT,
    kind TEXT NOT NULL,
    token_exp INTEGER,
    created_at INTEGER NOT NULL,
    last_activity_at INTEGER,
    credential_check_at INTEGER,
    cleanup_claim_at INTEGER,
    cleanup_retry_at INTEGER,
    cleanup_key TEXT,
    retired_at INTEGER,
    heard_others INTEGER NOT NULL DEFAULT 0,
    model TEXT,
    told TEXT,
    signin TEXT,
    token_version INTEGER,
    origin TEXT,
    sandboxed INTEGER
  ) WITHOUT ROWID`,
  // The hourly cap on tasks, and a provider's sessions found by its own id.
  `CREATE INDEX IF NOT EXISTS agent_sessions_by_kind ON agent_sessions (kind, created_at)`,
  `CREATE INDEX IF NOT EXISTS agent_sessions_by_provider ON agent_sessions (provider, external_id)`,
  `CREATE INDEX IF NOT EXISTS agent_sessions_by_credential ON agent_sessions (credential_check_at)
    WHERE credential_check_at IS NOT NULL`,

  // Chats where a tag starts the owner's assistant. `others`: tags from other
  // members count too.
  `CREATE TABLE IF NOT EXISTS claude_chats (
    chat_id INTEGER PRIMARY KEY,
    others INTEGER NOT NULL DEFAULT 0,
    others_limit INTEGER NOT NULL DEFAULT 20,
    since INTEGER NOT NULL
  )`,

  // Each start, by the message that caused it: Telegram retries webhooks, and
  // a start is a billed session. Also counts other members' starts per hour,
  // and makes the chat's log of starts: who, when, the first words.
  // `charged`: it counts against the chat's others' limit — a member's start,
  // or what a session set off itself (a scene wake, a task).
  `CREATE TABLE IF NOT EXISTS fires (
    chat_id INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    by_other INTEGER NOT NULL,
    status TEXT NOT NULL,
    session_id TEXT,
    at INTEGER NOT NULL,
    from_name TEXT,
    excerpt TEXT,
    album TEXT,
    scene_id INTEGER,
    charged INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, message_id)
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS fires_by_at ON fires (at)`,

  // The owner's relay: a machine signed in to Claude Code that passes messages
  // into cloud sessions (`claude -p --cloud`), and runs Codex if it has it.
  // Only a hash of its token is kept. `runners`: what it said it can run, comma
  // separated; null from a relay too old to say, which runs Claude only.
  `CREATE TABLE IF NOT EXISTS relays (${RELAYS_COLUMNS})`,

  // Messages for the relay to pass on, and answers to them. `origin` is who
  // stands behind the message by the bot's own records, never by the sender's word.
  // `runner`: what the relay does with it (src/store.ts `Runner`); `params`:
  // that runner's settings as JSON (model, sandbox, working directory).
  `CREATE TABLE IF NOT EXISTS relay_jobs (
    id TEXT PRIMARY KEY,
    target_session TEXT NOT NULL,
    body TEXT NOT NULL,
    origin TEXT NOT NULL,
    from_session TEXT,
    chat_id INTEGER,
    message_id INTEGER,
    thread_id INTEGER,
    status TEXT NOT NULL,
    error TEXT,
    wants_answer INTEGER NOT NULL DEFAULT 0,
    kind TEXT NOT NULL DEFAULT 'reply',
    runner TEXT NOT NULL DEFAULT 'claude-continue',
    params TEXT,
    answer TEXT,
    answered_at INTEGER,
    created_at INTEGER NOT NULL,
    taken_at INTEGER
  ) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS relay_jobs_by_status ON relay_jobs (status, created_at)`,

  // Chats the bot was called in without being a member (guest mode). Such a
  // chat's id may coincide with one of the bot's own chats, so each gets a key
  // of its own (GUEST_BASE + id, see src/store.ts) under which its switch
  // (`claude_chats`), its starts (`fires`) and its relay jobs are filed.
  `CREATE TABLE IF NOT EXISTS guest_chats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    chat_type TEXT NOT NULL,
    title TEXT,
    UNIQUE (chat_type, chat_id)
  )`,

  // The calls themselves. `inline_message_id` names the bot's one message for
  // that call, which every answer edits; `buttons` and `media` are what that
  // message carries now, and `scene_id` the scene that runs on it, if any.
  `CREATE TABLE IF NOT EXISTS guest_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_key INTEGER NOT NULL,
    query_id TEXT NOT NULL UNIQUE,
    inline_message_id TEXT,
    from_id INTEGER NOT NULL,
    from_name TEXT,
    from_username TEXT,
    by_other INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL DEFAULT '',
    file TEXT,
    reply TEXT,
    answer TEXT,
    buttons TEXT,
    media TEXT,
    scene_id INTEGER,
    at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS guest_calls_by_inline ON guest_calls (inline_message_id)`,

  // The owner's Telegram Business connection: the bot reads their private chats,
  // and acts in them only as far as `rights` (set by the owner in Telegram) allow.
  `CREATE TABLE IF NOT EXISTS business_connections (${BUSINESS_COLUMNS})`,

  // Scenes: a message whose state and rules live here, run by the bot on every
  // press, vote or reply (src/bot/scenes.ts). `def` is the compiled definition;
  // `version` makes every commit conditional, so concurrent events never lose
  // a write. `messages` lists the scene's live messages, the first being the
  // main one (`view` is what it shows); `posts` the times of recent posts.
  // `session_id` takes the owner's wakes, `others_session_id` third parties':
  // the session the owner works in never hears a third party.
  `CREATE TABLE IF NOT EXISTS scenes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id INTEGER NOT NULL,
    thread_id INTEGER,
    session_id TEXT,
    others_session_id TEXT,
    agent TEXT,
    owner_name TEXT,
    title TEXT NOT NULL,
    brief TEXT,
    def TEXT NOT NULL,
    source TEXT,
    state TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    view TEXT NOT NULL DEFAULT 'main',
    messages TEXT NOT NULL DEFAULT '[]',
    -- No longer read: only members' wakes are limited, by the chat's others_limit.
    wake_limit INTEGER NOT NULL DEFAULT 10,
    quiet_until INTEGER NOT NULL DEFAULT 0,
    dirty INTEGER NOT NULL DEFAULT 0,
    edited_at INTEGER NOT NULL DEFAULT 0,
    posts TEXT,
    poll TEXT,
    last_query TEXT,
    template_id INTEGER,
    template_version INTEGER,
    inline_id TEXT,
    created INTEGER NOT NULL,
    updated INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS scenes_by_chat ON scenes (chat_id, status)`,
  // What leads back to a scene from an update that names no scene: a message
  // ("<chat>:<message>", for replies and reactions) or a poll ("<poll id>").
  `CREATE TABLE IF NOT EXISTS scene_links (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    scene_id INTEGER NOT NULL,
    view TEXT,
    PRIMARY KEY (kind, key)
  ) WITHOUT ROWID`,
  // Only what the session should read: log() and wake() events, and actions
  // Telegram refused. Ordinary presses leave no row.
  `CREATE TABLE IF NOT EXISTS scene_events (
    scene_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    name TEXT NOT NULL,
    user_id INTEGER,
    user_name TEXT,
    data TEXT,
    date INTEGER NOT NULL,
    woke INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (scene_id, seq)
  ) WITHOUT ROWID`,

  // Saved scenes: the owner's library of definitions, as written (not
  // compiled), to start again or change. create_scene saves every new one.
  // `version` makes a change conditional on what its writer read; `used` is
  // when one last started a scene, for making room in a full library, where
  // only auto-saved ones go: `kept` marks those saved on purpose (save_scene).
  // `shape` is a hash of the definition but for its title and state, which a
  // start from a saved scene may change: a scene that differs only there is
  // not saved again.
  `CREATE TABLE IF NOT EXISTS scene_templates (${SCENE_TEMPLATES_COLUMNS})`,
  // Earlier versions of each saved scene: the last few, to read or go back to.
  `CREATE TABLE IF NOT EXISTS scene_template_history (
    template_id INTEGER NOT NULL,
    version INTEGER NOT NULL,
    definition TEXT NOT NULL,
    changed_at INTEGER NOT NULL,
    PRIMARY KEY (template_id, version)
  ) WITHOUT ROWID`,

  // Who each personal chat is with, for listings and resolving names.
  `CREATE TABLE IF NOT EXISTS personal_chats (${PERSONAL_CHATS_COLUMNS})`,
];

/**
 * Steps bringing a database from the version before `target` up to it.
 *
 * `check` runs first and throws when the step cannot be taken as the data
 * stands, before anything of it is written. `alter` statements run one by one
 * and tolerate a racing isolate's "duplicate column", and a table an older
 * version never had: SCHEMA creates it afterwards, already with the column.
 * `rebuild` runs as one transaction whose first statement claims the step in
 * `meta`: a second isolate fails on that claim and rolls back, so a table is
 * never rebuilt twice. `hint` is the owner the environment names, if any.
 */
const UPGRADES: {
  target: number;
  check?: (db: D1Database, hint: number | null) => Promise<void>;
  alter?: string[];
  rebuild?: (
    db: D1Database,
    hint: number | null,
  ) => D1PreparedStatement[] | Promise<D1PreparedStatement[]>;
}[] = [
  { target: 2, alter: ["ALTER TABLE users ADD COLUMN connected_at INTEGER"] },
  {
    // account_id joins the primary keys, which SQLite can only do by copying the table.
    target: 4,
    rebuild: (db) =>
      [
        `CREATE TABLE messages_v4 (${MESSAGES_COLUMNS}) WITHOUT ROWID`,
        `INSERT INTO messages_v4 (${V2_MESSAGE_COLUMNS}) SELECT ${V2_MESSAGE_COLUMNS} FROM messages`,
        "DROP TABLE messages",
        "ALTER TABLE messages_v4 RENAME TO messages",
        `CREATE TABLE day_marks_v4 (${DAY_MARKS_COLUMNS}) WITHOUT ROWID`,
        "INSERT INTO day_marks_v4 (chat_id, day, first_id) SELECT chat_id, day, first_id FROM day_marks",
        "DROP TABLE day_marks",
        "ALTER TABLE day_marks_v4 RENAME TO day_marks",
      ].map((sql) => db.prepare(sql)),
  },
  {
    target: 5,
    alter: [
      "ALTER TABLE messages ADD COLUMN via_bot TEXT",
      "ALTER TABLE messages ADD COLUMN as_chat INTEGER NOT NULL DEFAULT 0",
    ],
  },
  {
    target: 6,
    alter: [
      "ALTER TABLE refresh_sessions ADD COLUMN client_name TEXT",
      "ALTER TABLE refresh_sessions ADD COLUMN created_at INTEGER",
    ],
  },
  {
    target: 8,
    alter: [
      "ALTER TABLE messages ADD COLUMN session_id TEXT",
      "ALTER TABLE messages ADD COLUMN awaited_until INTEGER",
    ],
  },
  {
    target: 11,
    alter: [
      "ALTER TABLE routines ADD COLUMN test_session TEXT",
      "ALTER TABLE routines ADD COLUMN test_at INTEGER",
    ],
  },
  {
    target: 12,
    alter: ["ALTER TABLE claude_chats ADD COLUMN others_limit INTEGER NOT NULL DEFAULT 20"],
  },
  {
    target: 13,
    alter: [
      "ALTER TABLE fires ADD COLUMN from_name TEXT",
      "ALTER TABLE fires ADD COLUMN excerpt TEXT",
      "ALTER TABLE fires ADD COLUMN album TEXT",
      "ALTER TABLE messages ADD COLUMN album TEXT",
    ],
  },
  {
    target: 15,
    alter: ["ALTER TABLE relay_jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'reply'"],
  },
  { target: 16, alter: ["ALTER TABLE messages ADD COLUMN agent TEXT"] },
  {
    target: 18,
    alter: [
      "ALTER TABLE scenes ADD COLUMN others_session_id TEXT",
      "ALTER TABLE scenes ADD COLUMN owner_name TEXT",
      "ALTER TABLE scenes ADD COLUMN last_query TEXT",
      "ALTER TABLE fires ADD COLUMN scene_id INTEGER",
    ],
  },
  {
    target: 19,
    alter: [
      "ALTER TABLE scenes ADD COLUMN template_id INTEGER",
      "ALTER TABLE scenes ADD COLUMN template_version INTEGER",
    ],
  },
  {
    target: 20,
    alter: [
      "ALTER TABLE users ADD COLUMN active_provider TEXT",
      // Whoever had a routine had Claude answer: it still does.
      "UPDATE users SET active_provider = 'claude' WHERE active_provider IS NULL AND user_id IN (SELECT user_id FROM routines)",
    ],
  },
  {
    target: 21,
    alter: [
      "ALTER TABLE agent_configs ADD COLUMN hook TEXT",
      "ALTER TABLE agent_sessions ADD COLUMN told TEXT",
    ],
  },
  {
    target: 22,
    alter: [
      "ALTER TABLE agent_sessions ADD COLUMN signin TEXT",
      "ALTER TABLE agent_sessions ADD COLUMN token_version INTEGER",
      "ALTER TABLE agent_sessions ADD COLUMN origin TEXT",
    ],
  },
  {
    target: 23,
    alter: [
      "ALTER TABLE relays ADD COLUMN runners TEXT",
      "ALTER TABLE relay_jobs ADD COLUMN runner TEXT NOT NULL DEFAULT 'claude-continue'",
      "ALTER TABLE relay_jobs ADD COLUMN params TEXT",
    ],
  },
  { target: 24, alter: ["ALTER TABLE agent_sessions ADD COLUMN sandboxed INTEGER"] },
  {
    target: 25,
    alter: [
      "ALTER TABLE guest_calls ADD COLUMN buttons TEXT",
      "ALTER TABLE guest_calls ADD COLUMN media TEXT",
      "ALTER TABLE guest_calls ADD COLUMN scene_id INTEGER",
      "ALTER TABLE scenes ADD COLUMN inline_id TEXT",
    ],
  },
  {
    target: 26,
    alter: ["ALTER TABLE users ADD COLUMN openai_transcription INTEGER NOT NULL DEFAULT 1"],
  },
  {
    target: 27,
    alter: [
      "ALTER TABLE fires ADD COLUMN charged INTEGER NOT NULL DEFAULT 0",
      // Safe to run again: it only adds members' starts to the count.
      "UPDATE fires SET charged = 1 WHERE by_other = 1 AND charged = 0",
    ],
  },
  {
    // One owner per deployment: the one the environment names, else the one
    // account that signed in; none signed in leaves the deployment unbound.
    target: 28,
    check: async (db, hint) => {
      if (hint !== null) return;
      const { results } = await db
        .prepare("SELECT user_id FROM users WHERE connected_at IS NOT NULL ORDER BY user_id")
        .all<{ user_id: number }>();
      if (results.length > 1) {
        throw new Error(
          `Several Telegram accounts use this deployment (ids ${results.map((row) => row.user_id).join(", ")}). ` +
            "Set OWNER_USER_ID to the one that keeps it and redeploy. Nothing has been changed.",
        );
      }
    },
    // Without a hint the check holds inside the batch too: a second signed-in
    // account would be a second row for slot 1, and the whole step rolls back.
    rebuild: (db, hint) => [
      db.prepare(`CREATE TABLE owner (${OWNER_COLUMNS})`),
      hint === null
        ? db.prepare(
            `INSERT INTO owner (slot, ${USER_COLUMNS})
             SELECT 1, ${USER_COLUMNS} FROM users WHERE connected_at IS NOT NULL`,
          )
        : db
            .prepare(
              `INSERT INTO owner (slot, ${USER_COLUMNS})
               SELECT 1, ${USER_COLUMNS} FROM users WHERE user_id = ?`,
            )
            .bind(hint),
      // A hint for someone the bot never met: the owner, with nothing else known yet.
      ...(hint === null
        ? []
        : [
            db
              .prepare(
                "INSERT INTO owner (slot, user_id, created_at) VALUES (1, ?, unixepoch()) ON CONFLICT DO NOTHING",
              )
              .bind(hint),
          ]),
    ],
  },
  {
    // One owner: only their rows stay, and nothing names a user any more.
    // Other accounts' messages are many, and go by the nightly sweep
    // (Store.sweepForeignAccounts), not in one transaction here.
    target: 29,
    rebuild: async (db) => {
      const { results } = await db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all<{ name: string }>();
      // A database from before a table existed gets it from SCHEMA, already new.
      const has = new Set(results.map((row) => row.name));
      const sql: string[] = [];
      for (const t of COPIED.filter((t) => has.has(t.table))) {
        const columns = t.slot ? `slot, ${t.kept}` : t.kept;
        const values = t.slot ? `1, ${t.kept}` : t.kept;
        sql.push(
          `CREATE TABLE ${t.table}_v29 (${t.columns})${t.withoutRowid ? " WITHOUT ROWID" : ""}`,
          `INSERT INTO ${t.table}_v29 (${columns})
           SELECT ${values} FROM ${t.table} WHERE ${t.user} = ${OWNER_ID}`,
          `DROP TABLE ${t.table}`,
          `ALTER TABLE ${t.table}_v29 RENAME TO ${t.table}`,
        );
      }
      if (has.has("scenes")) {
        sql.push(
          ...["scene_links", "scene_events"].map(
            (table) =>
              `DELETE FROM ${table} WHERE scene_id IN
               (SELECT id FROM scenes WHERE owner IS NOT ${OWNER_ID})`,
          ),
        );
      }
      if (has.has("scene_template_history")) {
        sql.push(
          `DELETE FROM scene_template_history
           WHERE template_id NOT IN (SELECT id FROM scene_templates)`,
        );
      }
      for (const t of TRIMMED.filter((t) => has.has(t.table))) {
        sql.push(
          ...(t.indexes ?? []).map((index) => `DROP INDEX IF EXISTS ${index}`),
          `DELETE FROM ${t.table} WHERE ${t.user} IS NOT ${OWNER_ID}`,
          `ALTER TABLE ${t.table} DROP COLUMN ${t.user}`,
        );
      }
      // Groups nobody has a grant for any more, and other users' private chats.
      for (const table of [
        "claude_chats",
        "fires",
        "button_presses",
        "reactions",
        "topics",
        "chats",
      ]) {
        if (has.has(table)) sql.push(`DELETE FROM ${table} WHERE ${FOREIGN_CHAT}`);
      }
      sql.push("DELETE FROM meta WHERE key LIKE 'limit_prompt:%'", "DROP TABLE IF EXISTS users");
      return sql.map((statement) => db.prepare(statement));
    },
  },
  {
    target: 30,
    alter: [
      "ALTER TABLE messages ADD COLUMN file_attachments TEXT",
      "ALTER TABLE messages ADD COLUMN is_rich INTEGER NOT NULL DEFAULT 0",
    ],
  },
  {
    target: 32,
    alter: [
      "ALTER TABLE agent_sessions ADD COLUMN last_activity_at INTEGER",
      "ALTER TABLE agent_sessions ADD COLUMN credential_check_at INTEGER",
      "ALTER TABLE agent_sessions ADD COLUMN cleanup_claim_at INTEGER",
      "ALTER TABLE agent_sessions ADD COLUMN cleanup_retry_at INTEGER",
      "ALTER TABLE agent_sessions ADD COLUMN cleanup_key TEXT",
      "ALTER TABLE agent_sessions ADD COLUMN retired_at INTEGER",
      "ALTER TABLE agent_sessions ADD COLUMN heard_others INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE agent_sessions ADD COLUMN model TEXT",
    ],
  },
  {
    target: 33,
    alter: [
      "ALTER TABLE scenes ADD COLUMN source TEXT",
      "ALTER TABLE scheduled_tasks ADD COLUMN proposed TEXT",
    ],
  },
];

const ready = new WeakSet<D1Database>();

/** `hint`: the owner the environment names (Config.ownerHint), for the step that binds one. */
export async function ensureSchema(db: D1Database, hint: number | null): Promise<void> {
  if (ready.has(db)) return;
  await migrate(db, hint);
  ready.add(db);
}

async function migrate(db: D1Database, hint: number | null): Promise<void> {
  // Only a missing meta table means a fresh database. Any other failure must
  // stop here: taken for "fresh", it would stamp the latest version on old tables.
  const current = await db
    .prepare("SELECT value FROM meta WHERE key = 'schema_version'")
    .first<{ value: string }>()
    .catch((error: unknown) => {
      if (/no such table/i.test(String(error))) return null;
      throw error;
    });
  const version = current ? Number(current.value) : 0;
  if (version >= SCHEMA_VERSION) return;

  // A database made by an older version is brought up step by step. A step
  // whose rebuild is claimed already ran, in this isolate or another: its
  // check may no longer hold (step 29 drops the table step 28 reads), and an
  // isolate that died before stamping the version must not leave it unrunnable.
  const claimed = async (target: number) =>
    (await db.prepare("SELECT 1 FROM meta WHERE key = ?").bind(`upgrade_${target}`).first()) !==
    null;
  for (const step of UPGRADES) {
    if (version === 0 || version >= step.target) continue;
    if (step.rebuild && (await claimed(step.target))) continue;
    if (step.check) {
      await step.check(db, hint).catch(async (error: unknown) => {
        // A racing isolate may have run this step and the next since the look above.
        if (!(step.rebuild && (await claimed(step.target)))) throw error;
      });
    }
    for (const sql of step.alter ?? []) {
      await db
        .prepare(sql)
        .run()
        .catch((error: unknown) => {
          if (!/duplicate column|no such table/i.test(String(error))) throw error;
        });
    }
    if (step.rebuild) {
      await db
        .batch([
          db
            .prepare("INSERT INTO meta (key, value) VALUES (?, '1')")
            .bind(`upgrade_${step.target}`),
          ...(await step.rebuild(db, hint)),
        ])
        .catch(async (error: unknown) => {
          // Fine only if another isolate claimed this step: its claim commits with its rebuild.
          if (!(await claimed(step.target))) throw error;
        });
    }
  }

  await db.batch([
    ...SCHEMA.map((sql) => db.prepare(sql)),
    ...(version > 0 && version < 32
      ? [
          db.prepare(`WITH activity AS (
          SELECT session_id AS id, MAX(date) AS at FROM messages WHERE session_id IS NOT NULL GROUP BY session_id
          UNION ALL SELECT session_id, MAX(at) FROM fires WHERE session_id IS NOT NULL GROUP BY session_id
          UNION ALL SELECT target_session, MAX(MAX(created_at, COALESCE(taken_at, 0), COALESCE(answered_at, 0)))
            FROM relay_jobs GROUP BY target_session
        ), latest AS (SELECT id, MAX(at) AS at FROM activity GROUP BY id)
        UPDATE agent_sessions SET last_activity_at = MAX(created_at, COALESCE((SELECT at FROM latest WHERE latest.id = agent_sessions.id), 0))
        WHERE last_activity_at IS NULL`),
          db.prepare(`UPDATE agent_sessions SET credential_check_at = unixepoch()
          WHERE provider = 'openai' AND external_id IS NOT NULL AND signin IS NOT NULL AND retired_at IS NULL
            AND credential_check_at IS NULL`),
        ]
      : []),
    db
      .prepare(
        "INSERT INTO meta (key, value) VALUES ('schema_version', ?) " +
          "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
      )
      .bind(String(SCHEMA_VERSION)),
  ]);
}
