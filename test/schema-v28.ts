/**
 * The schema as version 28 left it (its `users` table included), for tests that start from an older
 * database: it stands where SCHEMA stood before step 29.
 */
export const V28_SCHEMA = `
  CREATE TABLE meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) WITHOUT ROWID;
  CREATE TABLE owner (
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
      stranger_adds TEXT NOT NULL DEFAULT 'notify');
  CREATE TABLE chats (
      chat_id INTEGER PRIMARY KEY,
      type TEXT NOT NULL,
      title TEXT,
      username TEXT,
      is_forum INTEGER NOT NULL DEFAULT 0,
      bot_is_admin INTEGER NOT NULL DEFAULT 0,
      visible_history INTEGER,
      updated_at INTEGER NOT NULL
    );
  CREATE TABLE grants (
      user_id INTEGER NOT NULL,
      chat_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      visible_from INTEGER NOT NULL,
      granted_at INTEGER NOT NULL,
      verified_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, chat_id)
    ) WITHOUT ROWID;
  CREATE INDEX grants_by_chat ON grants (chat_id);
  CREATE TABLE messages (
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
      buttons TEXT,
      mark_choice INTEGER NOT NULL DEFAULT 0,
      sent_by INTEGER,
      via_bot TEXT,
      as_chat INTEGER NOT NULL DEFAULT 0,
      session_id TEXT,
      awaited_until INTEGER,
      album TEXT,
      agent TEXT,
      PRIMARY KEY (account_id, chat_id, message_id)
    ) WITHOUT ROWID;
  CREATE TABLE button_presses (
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      callback_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      user_name TEXT,
      label TEXT NOT NULL,
      data TEXT NOT NULL,
      date INTEGER NOT NULL,
      PRIMARY KEY (chat_id, message_id, callback_id)
    ) WITHOUT ROWID;
  CREATE TABLE reactions (
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      user_name TEXT,
      emoji TEXT NOT NULL,
      date INTEGER NOT NULL,
      PRIMARY KEY (chat_id, message_id, user_id)
    ) WITHOUT ROWID;
  CREATE TABLE topics (
      chat_id INTEGER NOT NULL,
      thread_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (chat_id, thread_id)
    ) WITHOUT ROWID;
  CREATE TABLE day_marks (
      account_id INTEGER NOT NULL DEFAULT 0,
      chat_id INTEGER NOT NULL,
      day INTEGER NOT NULL,
      first_id INTEGER NOT NULL,
      PRIMARY KEY (account_id, chat_id, day)
    ) WITHOUT ROWID;
  CREATE TABLE upload_nonces (
      nonce TEXT PRIMARY KEY,
      expires_at INTEGER NOT NULL
    ) WITHOUT ROWID;
  CREATE TABLE refresh_sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      generation INTEGER NOT NULL,
      rotated_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      revoked INTEGER NOT NULL DEFAULT 0,
      client_name TEXT,
      created_at INTEGER
  ) WITHOUT ROWID;
  CREATE TABLE memory_docs (
      user_id INTEGER NOT NULL,
      chat_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      updated_by TEXT,
      PRIMARY KEY (user_id, chat_id)
    ) WITHOUT ROWID;
  CREATE TABLE memory_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      chat_id INTEGER NOT NULL,
      content_before TEXT,
      changed_at INTEGER NOT NULL,
      changed_by TEXT
    );
  CREATE INDEX memory_history_by_doc ON memory_history (user_id, chat_id, id);
  CREATE TABLE memory_notices (
      user_id INTEGER NOT NULL,
      chat_id INTEGER NOT NULL,
      client TEXT NOT NULL,
      message_id INTEGER NOT NULL,
      first_history_id INTEGER NOT NULL,
      sent_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, chat_id, client)
    ) WITHOUT ROWID;
  CREATE TABLE routines (
      user_id INTEGER PRIMARY KEY,
      trigger_id TEXT NOT NULL,
      token_enc TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      test_session TEXT,
      test_at INTEGER
    );
  CREATE TABLE agent_configs (
      user_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      config_enc TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      hook TEXT,
      PRIMARY KEY (user_id, provider)
    ) WITHOUT ROWID;
  CREATE INDEX agent_configs_by_hook ON agent_configs (hook);
  CREATE TABLE agent_sessions (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      provider TEXT NOT NULL,
      external_id TEXT,
      kind TEXT NOT NULL,
      token_exp INTEGER,
      created_at INTEGER NOT NULL,
      told TEXT,
      signin TEXT,
      token_version INTEGER,
      origin TEXT,
      sandboxed INTEGER
    ) WITHOUT ROWID;
  CREATE INDEX agent_sessions_by_kind ON agent_sessions (user_id, kind, created_at);
  CREATE INDEX agent_sessions_by_provider ON agent_sessions (user_id, provider, external_id);
  CREATE TABLE claude_chats (
      chat_id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      others INTEGER NOT NULL DEFAULT 0,
      others_limit INTEGER NOT NULL DEFAULT 20,
      since INTEGER NOT NULL
    );
  CREATE TABLE fires (
      chat_id INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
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
    ) WITHOUT ROWID;
  CREATE INDEX fires_by_user ON fires (user_id, at);
  CREATE TABLE relays (
      user_id INTEGER PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      last_seen INTEGER,
      login_failed_at INTEGER,
      offline_noticed_at INTEGER,
      runners TEXT
    );
  CREATE TABLE relay_jobs (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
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
    ) WITHOUT ROWID;
  CREATE INDEX relay_jobs_by_user ON relay_jobs (user_id, status, created_at);
  CREATE INDEX relay_jobs_by_status ON relay_jobs (status, created_at);
  CREATE TABLE guest_chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      chat_type TEXT NOT NULL,
      title TEXT,
      UNIQUE (chat_type, chat_id)
    );
  CREATE TABLE guest_calls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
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
    );
  CREATE INDEX guest_calls_by_inline ON guest_calls (inline_message_id);
  CREATE TABLE business_connections (
      user_id INTEGER PRIMARY KEY,
      connection_id TEXT NOT NULL UNIQUE,
      rights TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      connected_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  CREATE TABLE scenes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL,
      thread_id INTEGER,
      owner INTEGER NOT NULL,
      session_id TEXT,
      others_session_id TEXT,
      agent TEXT,
      owner_name TEXT,
      title TEXT NOT NULL,
      brief TEXT,
      def TEXT NOT NULL,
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
    );
  CREATE INDEX scenes_by_chat ON scenes (chat_id, status);
  CREATE TABLE scene_links (
      kind TEXT NOT NULL,
      key TEXT NOT NULL,
      scene_id INTEGER NOT NULL,
      view TEXT,
      PRIMARY KEY (kind, key)
    ) WITHOUT ROWID;
  CREATE TABLE scene_events (
      scene_id INTEGER NOT NULL,
      seq INTEGER NOT NULL,
      name TEXT NOT NULL,
      user_id INTEGER,
      user_name TEXT,
      data TEXT,
      date INTEGER NOT NULL,
      woke INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (scene_id, seq)
    ) WITHOUT ROWID;
  CREATE TABLE scene_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner INTEGER NOT NULL,
      name TEXT NOT NULL,
      title TEXT NOT NULL,
      brief TEXT,
      definition TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      uses INTEGER NOT NULL DEFAULT 0,
      kept INTEGER NOT NULL DEFAULT 0,
      shape TEXT,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL,
      used INTEGER NOT NULL,
      UNIQUE (owner, name)
    );
  CREATE TABLE scene_template_history (
      template_id INTEGER NOT NULL,
      version INTEGER NOT NULL,
      definition TEXT NOT NULL,
      changed_at INTEGER NOT NULL,
      PRIMARY KEY (template_id, version)
    ) WITHOUT ROWID;
  CREATE TABLE personal_chats (
      account_id INTEGER NOT NULL,
      chat_id INTEGER NOT NULL,
      title TEXT,
      username TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (account_id, chat_id)
    ) WITHOUT ROWID;
  -- Step 28 left the version-27 users table in place (step 29 drops it), with its row.
  CREATE TABLE users (
      user_id INTEGER PRIMARY KEY,
      username TEXT,
      first_name TEXT,
      language TEXT,
      token_version INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      connected_at INTEGER,
      active_provider TEXT,
      openai_transcription INTEGER NOT NULL DEFAULT 1
    );
  INSERT INTO users (user_id, username, first_name, created_at, connected_at)
    VALUES (111, 'alice', 'Alice', 1, 1);
  INSERT INTO meta VALUES ('schema_version', '28');`;
