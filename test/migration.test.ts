import { afterEach, describe, expect, it } from "bun:test";

import { loadOpenAI, saveOpenAI } from "../src/agents/openai";
import { loadConfig } from "../src/env";
import { loadRoutine, saveRoutine } from "../src/routine";
import { Store } from "../src/store";
import { Harness } from "./harness";
import { V28_SCHEMA } from "./schema-v28";

const ALICE = { id: 111, first_name: "Alice", username: "alice", language_code: "en" };
const BOB = { id: 222, first_name: "Bob", username: "bob", language_code: "en" };

/** `users` as schema v27 made it. */
const V27_USERS = `CREATE TABLE users (
    user_id INTEGER PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    language TEXT,
    token_version INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    connected_at INTEGER,
    active_provider TEXT,
    openai_transcription INTEGER NOT NULL DEFAULT 1
  )`;

const USER_COLUMNS =
  "user_id, username, first_name, language, token_version, created_at, connected_at, " +
  "active_provider, openai_transcription";

type Row = Record<string, number | string | null>;

let h: Harness;
afterEach(() => h.restore());

/** A database at version 27 holding these `users` rows, and nothing else. */
function v27(vars: Record<string, string>, users: string): Harness {
  h = new Harness(vars);
  h.db.raw.exec(`CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    INSERT INTO meta VALUES ('schema_version', '27');
    ${V27_USERS};
    ${users ? `INSERT INTO users (${USER_COLUMNS}) VALUES ${users};` : ""}`);
  return h;
}

/**
 * Back to version 27 from a database at the current version: every row as it
 * stands, filed under the owner where version 27 kept a table per user.
 */
function backToV27(): void {
  const raw = h.db.raw;
  const owner = raw.query("SELECT * FROM owner").get() as Row;
  const tables = (
    raw
      .query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .all() as { name: string }[]
  ).map((row) => row.name);
  const rows = new Map(tables.map((t) => [t, raw.query(`SELECT * FROM ${t}`).all() as Row[]]));
  for (const t of tables) raw.exec(`DROP TABLE ${t}`);
  raw.exec(`${V28_SCHEMA} DROP TABLE owner; DELETE FROM users;
    UPDATE meta SET value = '27' WHERE key = 'schema_version';`);
  rows.set("users", [owner]);
  for (const [table, list] of rows) {
    if (table === "owner" || table === "meta") continue;
    const columns = raw.query(`PRAGMA table_info(${table})`).all() as {
      name: string;
      notnull: number;
      dflt_value: string | null;
    }[];
    for (const row of list) {
      // A column step 29 dropped: the owner's id, or anything for one nothing reads any more.
      const kept = columns.filter((c) => c.name in row || c.dflt_value === null);
      const values = kept.map((c) =>
        c.name in row
          ? row[c.name]
          : ["user_id", "owner", "account_id"].includes(c.name)
            ? owner.user_id
            : c.notnull
              ? 0
              : null,
      );
      raw
        .query(
          `INSERT INTO ${table} (${kept.map((c) => c.name).join(", ")})
           VALUES (${kept.map(() => "?").join(", ")})`,
        )
        .run(...values);
    }
  }
}

/** Any request but /health: it brings the schema up and resolves the owner. */
const request = () => h.fetch("/nowhere");

const version = () =>
  (h.db.raw.query("SELECT value FROM meta WHERE key = 'schema_version'").get() as { value: string })
    .value;
const owners = () => h.db.raw.query("SELECT * FROM owner").all() as Record<string, unknown>[];
const hasOwnerTable = () =>
  h.db.raw.query("SELECT 1 FROM sqlite_master WHERE name = 'owner'").get() !== null;

describe("step 28: the owner", () => {
  it("takes the account the environment names", async () => {
    v27(
      { OWNER_USER_ID: String(BOB.id) },
      `(111, 'alice', 'Alice', 'en', 0, 1, 5, NULL, 1), (222, 'bob', 'Bob', 'ru', 3, 2, 6, 'openai', 0)`,
    );
    expect((await request()).status).toBe(404);
    expect(version()).toBe("32");
    expect(owners()).toEqual([
      {
        slot: 1,
        user_id: 222,
        username: "bob",
        first_name: "Bob",
        language: "ru",
        token_version: 3,
        created_at: 2,
        connected_at: 6,
        active_provider: "openai",
        openai_transcription: 0,
        stranger_adds: "notify",
      },
    ]);
  });

  it("takes a lone ALLOWED_USER_IDS the same way", async () => {
    v27(
      { ALLOWED_USER_IDS: String(ALICE.id) },
      `(111, 'alice', 'Alice', 'en', 0, 1, NULL, NULL, 1), (222, 'bob', 'Bob', 'en', 0, 1, 6, NULL, 1)`,
    );
    expect((await request()).status).toBe(404);
    expect(owners().map((row) => row.user_id)).toEqual([111]);
  });

  it("names an owner the bot never met by the id alone", async () => {
    v27({ OWNER_USER_ID: "333" }, "");
    await request();
    expect(owners()).toHaveLength(1);
    expect(owners()[0]).toMatchObject({ user_id: 333, username: null, connected_at: null });
  });

  it("chooses the one account that signed in", async () => {
    v27(
      {},
      `(111, 'alice', 'Alice', 'en', 2, 1, 5, 'claude', 1), (222, 'bob', 'Bob', 'en', 0, 1, NULL, NULL, 1)`,
    );
    await request();
    expect(owners()).toHaveLength(1);
    expect(owners()[0]).toMatchObject({
      user_id: 111,
      token_version: 2,
      active_provider: "claude",
    });
  });

  it("leaves a deployment nobody signed in to unbound, until the first sign-in", async () => {
    v27({}, `(222, 'bob', 'Bob', 'en', 0, 1, NULL, NULL, 1)`);
    await request();
    expect(version()).toBe("32");
    expect(owners()).toEqual([]);
    await h.connect(ALICE);
    expect(owners().map((row) => row.user_id)).toEqual([111]);
  });

  it("refuses several signed-in accounts on every request, changing nothing, until one is named", async () => {
    v27(
      {},
      `(111, 'alice', 'Alice', 'en', 0, 1, 5, NULL, 1), (222, 'bob', 'Bob', 'en', 0, 1, 6, NULL, 1)`,
    );
    for (let i = 0; i < 2; i++) {
      const response = await request();
      expect(response.status).toBe(500);
      expect(await response.text()).toBe(
        "Several Telegram accounts use this deployment (ids 111, 222). Set OWNER_USER_ID to the one that keeps it and redeploy. Nothing has been changed.\n",
      );
      expect(version()).toBe("27");
      expect(hasOwnerTable()).toBe(false);
    }
    // /health stays up.
    expect((await h.fetch("/health")).status).toBe(200);

    h.env.OWNER_USER_ID = String(BOB.id);
    expect((await request()).status).toBe(404);
    expect(version()).toBe("32");
    expect(owners().map((row) => row.user_id)).toEqual([222]);
  });

  it("keeps the owner's tokens and secrets working across the step", async () => {
    h = new Harness();
    const { access_token } = await h.connect(ALICE);
    const config = await loadConfig(h.env);
    const store = new Store(h.db.asD1());
    await saveRoutine(store, config.secretKey, ALICE.id, { triggerId: "trig_1", token: "sk-1" });
    await saveOpenAI(store, config.secretKey, ALICE.id, {
      key: "sk-proj-1",
      chatModel: "gpt-5",
      taskModel: "gpt-5",
    });

    backToV27();
    h.reopen();

    const call = await h.tool(access_token, "list_chats");
    expect(call.isError).toBe(false);
    expect(version()).toBe("32");
    expect(owners().map((row) => row.user_id)).toEqual([111]);
    expect(await loadRoutine(store, config.secretKey, ALICE.id)).toEqual({
      triggerId: "trig_1",
      token: "sk-1",
    });
    expect(await loadOpenAI(store, config.secretKey, ALICE.id)).toMatchObject({ key: "sk-proj-1" });
  });
});

describe("the owner the environment names", () => {
  it("binds a fresh deployment on its first request", async () => {
    h = new Harness({ OWNER_USER_ID: String(ALICE.id) });
    await request();
    expect(owners()).toHaveLength(1);
    expect(owners()[0]).toMatchObject({ user_id: 111, connected_at: null });
    expect(
      await h.connect(BOB).then(
        () => "",
        (error: Error) => error.message,
      ),
    ).toContain("belongs to another Telegram account");
    await h.connect(ALICE);
  });

  it("must agree with the stored one: otherwise every request fails", async () => {
    h = new Harness();
    await h.connect(ALICE);
    h.env.OWNER_USER_ID = String(BOB.id);
    const response = await request();
    expect(response.status).toBe(500);
    expect(await response.text()).toBe(
      "OWNER_USER_ID is 222, but the stored owner is 111. Reset the database to hand the bot over.\n",
    );
    expect(owners().map((row) => row.user_id)).toEqual([111]);
    // A new isolate, with nothing cached, says the same.
    h.reopen();
    expect((await request()).status).toBe(500);
  });

  it("re-reads the database once when the cached owner disagrees", async () => {
    h = new Harness();
    await h.connect(ALICE);
    await request(); // caches the connected owner
    // The database is reset under a live isolate and bound to another account.
    h.db.raw.run("UPDATE owner SET user_id = 222");
    h.env.OWNER_USER_ID = String(BOB.id);
    expect((await request()).status).toBe(404);
  });

  it("refuses an OWNER_USER_ID that is not a user id instead of treating it as unset", async () => {
    for (const bad of ["alice", "-5", "0", "1.5", "12abc"]) {
      h = new Harness({ OWNER_USER_ID: bad });
      const response = await request();
      expect(response.status).toBe(500);
      expect(await response.text()).toContain(
        "OWNER_USER_ID must be a Telegram user id (a positive integer).",
      );
      expect(hasOwnerTable()).toBe(false);
    }
  });
});

/**
 * What one account keeps at version 28, numbered `n`: a group of its own,
 * a group the other account has as well, its personal chats and its scenes.
 */
function seed(user: number, n: number): string {
  const group = -100 * n;
  const guest = 8e15 + n;
  return `
    INSERT OR IGNORE INTO chats (chat_id, type, title, updated_at) VALUES (${group}, 'supergroup', 'G', 1), (-300, 'supergroup', 'Both', 1);
    INSERT INTO topics VALUES (${group}, 1, 'T', 1);
    INSERT INTO reactions VALUES (${group}, 1, ${user}, 'U', '👍', 1);
    INSERT INTO button_presses VALUES (${group}, 1, 'cb${n}', ${user}, 'U', 'L', 'd', 1);
    INSERT INTO grants VALUES (${user}, ${group}, 'owner', 0, 1, 1), (${user}, -300, 'owner', 0, 1, 1);
    INSERT INTO messages (account_id, chat_id, message_id, date) VALUES (0, ${group}, 1, 1), (0, ${user}, 1, 1), (${user}, ${500 + n}, 1, 1);
    INSERT INTO day_marks VALUES (0, ${group}, 0, 1), (${user}, ${500 + n}, 0, 1);
    INSERT INTO refresh_sessions VALUES ('rs_${user}', ${user}, 0, 1, 9999999999, 0, 'c', 1);
    INSERT INTO memory_docs VALUES (${user}, ${group}, 'doc', 1, 'x');
    INSERT INTO memory_history (id, user_id, chat_id, content_before, changed_at) VALUES (${n}, ${user}, ${group}, 'was', 1);
    INSERT INTO memory_notices VALUES (${user}, ${group}, 'cl', ${n}, ${n}, 1);
    INSERT INTO routines (user_id, trigger_id, token_enc, updated_at) VALUES (${user}, 'trig_${user}', 'e', 1);
    INSERT INTO agent_configs VALUES (${user}, 'openai', 'e', 1, 'hook_${user}');
    INSERT INTO agent_sessions (id, user_id, provider, external_id, kind, created_at) VALUES ('oa_${user}', ${user}, 'openai', 'x${user}', 'chat', 1);
    INSERT INTO claude_chats VALUES (${group}, ${user}, 1, 20, 1), (${user}, ${user}, 0, 20, 1), (${guest}, ${user}, 0, 20, 1);
    INSERT INTO fires (chat_id, message_id, user_id, by_other, status, at) VALUES (${group}, 1, ${user}, 0, 'started', 1);
    INSERT INTO relays (user_id, token_hash, created_at) VALUES (${user}, 'hash_${user}', 1);
    INSERT INTO relay_jobs (id, user_id, target_session, body, origin, status, created_at) VALUES ('job_${user}', ${user}, 'oa_${user}', 'b', 'user', 'queued', 1);
    INSERT INTO guest_chats VALUES (${n}, ${n}, 'private', 'P');
    INSERT INTO guest_calls (user_id, chat_key, query_id, from_id, at) VALUES (${user}, ${guest}, 'q_${user}', ${user}, 1);
    INSERT INTO business_connections VALUES (${user}, 'bc_${user}', '{}', 1, 1, 1);
    INSERT INTO personal_chats VALUES (${user}, ${500 + n}, 'P', NULL, 1);
    INSERT INTO scenes (id, chat_id, owner, title, def, state, created, updated) VALUES (${n}, ${group}, ${user}, 'S', '{}', '{}', 1, 1);
    INSERT INTO scene_links VALUES ('msg', 'k${n}', ${n}, NULL);
    INSERT INTO scene_events (scene_id, seq, name, date) VALUES (${n}, 1, 'e', 1);
    INSERT INTO scene_templates (id, owner, name, title, definition, created, updated, used) VALUES (${n}, ${user}, 'same', 'S', '{}', 1, 1, 1);
    INSERT INTO scene_template_history VALUES (${n}, 1, '{}', 1);
    INSERT INTO meta VALUES ('limit_prompt:${user}', '-100:${n}');`;
}

/** What identifies each table's rows, and so whose they are. */
const KEYS: Record<string, string> = {
  chats: "chat_id",
  topics: "chat_id",
  reactions: "chat_id",
  button_presses: "chat_id",
  grants: "chat_id",
  refresh_sessions: "id",
  memory_docs: "chat_id",
  memory_history: "chat_id",
  memory_notices: "chat_id",
  routines: "trigger_id",
  agent_configs: "hook",
  agent_sessions: "id",
  claude_chats: "chat_id",
  fires: "chat_id",
  relays: "token_hash",
  relay_jobs: "id",
  guest_calls: "query_id",
  business_connections: "connection_id",
  personal_chats: "chat_id",
  scenes: "id",
  scene_links: "scene_id",
  scene_events: "scene_id",
  scene_templates: "id",
  scene_template_history: "template_id",
};

const left = () =>
  Object.fromEntries(
    Object.entries(KEYS).map(([table, key]) => [
      table,
      (h.db.raw.query(`SELECT ${key} AS k FROM ${table} ORDER BY ${key}`).all() as Row[]).map(
        (row) => row.k,
      ),
    ]),
  );

/** Alice's rows, and nothing of Bob's. */
const ALICES = {
  chats: [-300, -100],
  topics: [-100],
  reactions: [-100],
  button_presses: [-100],
  grants: [-300, -100],
  refresh_sessions: ["rs_111"],
  memory_docs: [-100],
  memory_history: [-100],
  memory_notices: [-100],
  routines: ["trig_111"],
  agent_configs: ["hook_111"],
  agent_sessions: ["oa_111"],
  claude_chats: [-100, 111, 8e15 + 1],
  fires: [-100],
  relays: ["hash_111"],
  relay_jobs: ["job_111"],
  guest_calls: ["q_111"],
  business_connections: ["bc_111"],
  personal_chats: [501],
  scenes: [1],
  scene_links: [1],
  scene_events: [1],
  scene_templates: [1],
  scene_template_history: [1],
};

const tableExists = (name: string) =>
  h.db.raw.query("SELECT 1 FROM sqlite_master WHERE name = ?").get(name) !== null;
const messages = () =>
  h.db.raw
    .query("SELECT account_id, chat_id FROM messages ORDER BY account_id, chat_id")
    .all() as Row[];

describe("step 29: one owner's data", () => {
  /** Alice and Bob at version 27, both signed in, with everything a user could have. */
  function both(vars: Record<string, string>, connected: boolean): void {
    h = new Harness(vars);
    const at = connected ? "1" : "NULL";
    h.db.raw.exec(`${V28_SCHEMA} DROP TABLE owner; DELETE FROM users;
      INSERT INTO users (${USER_COLUMNS}) VALUES
        (111, 'alice', 'Alice', 'en', 0, 1, ${at}, 'openai', 1),
        (222, 'bob', 'Bob', 'en', 0, 1, ${at}, 'openai', 1);
      ${seed(ALICE.id, 1)} ${seed(BOB.id, 2)}
      UPDATE meta SET value = '27' WHERE key = 'schema_version';`);
  }

  it("keeps only the owner's rows in every table, and drops users", async () => {
    both({ OWNER_USER_ID: String(ALICE.id) }, true);
    await request();
    expect(version()).toBe("32");
    expect(owners().map((row) => row.user_id)).toEqual([111]);
    expect(left()).toEqual(ALICES);
    expect(tableExists("users")).toBe(false);
    expect(h.db.raw.query("SELECT key FROM meta WHERE key LIKE 'limit_prompt%'").all()).toEqual([]);
    // The one-row tables take one row and no more.
    expect(h.db.raw.query("SELECT slot FROM relays").all()).toEqual([{ slot: 1 }]);
    expect(() =>
      h.db.raw.exec(
        "INSERT INTO routines (slot, trigger_id, token_enc, updated_at) VALUES (2, 't', 'e', 1)",
      ),
    ).toThrow();

    // Messages go in the nightly sweep, a bounded number at a time.
    expect(messages()).toHaveLength(6);
    const store = new Store(h.db.asD1());
    expect(await store.sweepForeignAccounts(ALICE.id, 2)).toBe(2);
    expect(await store.sweepForeignAccounts(ALICE.id, 100)).toBe(1);
    expect(await store.sweepForeignAccounts(ALICE.id, 100)).toBe(0);
    // An empty sweep is remembered for this owner: later nights skip the scan.
    h.db.raw.exec("UPDATE messages SET account_id = 222 WHERE account_id = 111 AND chat_id = 501");
    expect(await store.sweepForeignAccounts(ALICE.id, 100)).toBe(0);
    expect(messages().filter((row) => row.account_id === 222)).toHaveLength(1);
    h.db.raw.exec("UPDATE messages SET account_id = 111 WHERE account_id = 222");
    expect(messages()).toEqual([
      { account_id: 0, chat_id: -100 },
      { account_id: 0, chat_id: 111 },
      { account_id: 111, chat_id: 501 },
    ]);
    expect(h.db.raw.query("SELECT account_id, chat_id FROM day_marks ORDER BY 1, 2").all()).toEqual(
      [
        { account_id: 0, chat_id: -100 },
        { account_id: 111, chat_id: 501 },
      ],
    );
  });

  it("with no owner, keeps nobody's rows", async () => {
    both({}, false);
    await request();
    expect(version()).toBe("32");
    expect(owners()).toEqual([]);
    expect(Object.values(left()).flat()).toEqual([]);
    expect(tableExists("users")).toBe(false);
  });

  it("recovers when an isolate died after the steps but before stamping the version", async () => {
    both({ OWNER_USER_ID: String(ALICE.id) }, true);
    await request();
    // As if the last batch never ran: steps 28 and 29 committed, the version did not.
    h.db.raw.exec("UPDATE meta SET value = '27' WHERE key = 'schema_version'");
    // A new isolate, and the hint already removed: step 28's check has no users table to read.
    delete h.env.OWNER_USER_ID;
    h.reopen();
    expect((await request()).status).not.toBe(500);
    expect(version()).toBe("32");
    expect(owners().map((row) => row.user_id)).toEqual([111]);
    expect(left()).toEqual(ALICES);
  });

  it("takes a database at version 28 the same way", async () => {
    h = new Harness();
    h.db.raw.exec(`${V28_SCHEMA}
      INSERT INTO owner (slot, user_id, first_name, created_at, connected_at) VALUES (1, 111, 'Alice', 1, 1);
      ${seed(ALICE.id, 1)} ${seed(BOB.id, 2)}`);
    await request();
    expect(version()).toBe("32");
    expect(left()).toEqual(ALICES);
    // The version-27 table a migrated v28 database still holds is gone.
    expect(h.db.raw.query("SELECT 1 FROM sqlite_master WHERE name = 'users'").get()).toBeNull();
    const grants = h.db.raw.query("PRAGMA table_info(grants)").all() as { name: string }[];
    expect(grants.map((c) => c.name)).toEqual([
      "chat_id",
      "source",
      "visible_from",
      "granted_at",
      "left_at",
    ]);
  });
});
