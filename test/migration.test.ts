import { afterEach, describe, expect, it } from "bun:test";

import { loadOpenAI, saveOpenAI } from "../src/agents/openai";
import { loadConfig } from "../src/env";
import { loadRoutine, saveRoutine } from "../src/routine";
import { Store } from "../src/store";
import { Harness } from "./harness";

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
    expect(version()).toBe("28");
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
    expect(version()).toBe("28");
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
    expect(version()).toBe("28");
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

    // Back to version 27: the owner's row is a user's again.
    h.db.raw.exec(`${V27_USERS};
      INSERT INTO users (${USER_COLUMNS}) SELECT ${USER_COLUMNS} FROM owner;
      DROP TABLE owner;
      UPDATE meta SET value = '27' WHERE key = 'schema_version';`);
    h.reopen();

    const call = await h.tool(access_token, "list_chats");
    expect(call.isError).toBe(false);
    expect(version()).toBe("28");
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
});
