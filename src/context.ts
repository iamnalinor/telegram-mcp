/**
 * Per-request wiring: config, database, Bot API client and bot identity, the
 * same for the webhook, the MCP endpoint and the file links. Everything here
 * is either derived once per isolate (keys, bot identity, schema check) or
 * cheap to build, and nothing request-specific outlives the request.
 */

import { Access } from "./access";
import type { BotContext } from "./bot/context";
import { loadConfig, type Config, type Env } from "./env";
import { ensureSchema } from "./schema";
import { Store } from "./store";
import { botIdentity, TelegramApi } from "./telegram/api";
import type { ToolContext } from "./tools/common";

/** The one Telegram account the deployment belongs to. */
export interface Owner {
  id: number;
  /** Whether they have signed an assistant in yet: groups are linked only after that. */
  connected: boolean;
}

export interface Base {
  config: Config;
  store: Store;
  api: TelegramApi;
  /** Null while the deployment is unbound: the first sign-in binds it. */
  owner: Owner | null;
}

export async function base(env: Env): Promise<Base> {
  const config = await loadConfig(env);
  await ensureSchema(env.DB, config.ownerHint);
  const store = new Store(env.DB);
  return {
    config,
    store,
    api: new TelegramApi(config.botToken),
    owner: await resolveOwner(env.DB, store, config.ownerHint),
  };
}

/**
 * The owner, once bound and signed in, never changes short of a database
 * reset: kept per isolate from then on. Until then each request reads it, so
 * a sign-in in another isolate shows at once. Cache only completed values.
 */
const owners = new WeakMap<D1Database, Owner>();

async function resolveOwner(
  db: D1Database,
  store: Store,
  hint: number | null,
): Promise<Owner | null> {
  let owner = owners.get(db);
  const cached = owner !== undefined;
  if (!owner) {
    let row = await store.getOwner();
    if (!row && hint !== null) {
      await store.bindOwner(hint, {});
      row = await store.getOwner();
    }
    if (!row) return null;
    owner = { id: row.user_id, connected: row.connected_at !== null };
    if (owner.connected) owners.set(db, owner);
  }
  if (hint !== null && hint !== owner.id) {
    if (cached) {
      // The database may have been reset under a live isolate: read it once more.
      owners.delete(db);
      return resolveOwner(db, store, hint);
    }
    throw new Error(
      `OWNER_USER_ID is ${hint}, but the stored owner is ${owner.id}. Reset the database to hand the bot over.`,
    );
  }
  return owner;
}

/** Whether `userId` is the owner. Nobody is, while the deployment is unbound. */
export function isOwner(core: Pick<Base, "owner">, userId: number): boolean {
  return core.owner !== null && core.owner.id === userId;
}

/** Whether the owner has signed an assistant in to this deployment. */
export function ownerConnected(core: Pick<Base, "owner">): boolean {
  return core.owner?.connected === true;
}

export async function botContext(
  core: Base,
  origin: string,
  extra: Pick<BotContext, "defer" | "sceneLimit"> = {},
): Promise<BotContext> {
  const me = await botIdentity(core.api);
  return {
    ...core,
    ...extra,
    origin,
    bot: {
      id: me.id,
      username: me.username ?? "",
      aliases: core.config.aliases,
      canReadAll: me.can_read_all_group_messages === true,
    },
  };
}

/**
 * For the owner's assistants: MCP calls, and the links they were handed.
 * `profile`: how the owner is named in Telegram, which assistant is calling,
 * and the session its token is bound to and its sign-in, when the caller already has them.
 */
export async function toolContext(
  core: Base,
  origin: string,
  owner: Owner,
  profile: {
    username: string | null;
    name: string | null;
    client?: string | null;
    session?: string | null;
    signIn?: string | null;
  } = {
    username: null,
    name: null,
  },
): Promise<ToolContext> {
  const me = await botIdentity(core.api);
  const username = me.username ?? "";
  return {
    ...core,
    owner,
    origin,
    user: { id: owner.id, username: profile.username, name: profile.name },
    client: profile.client ?? null,
    session: profile.session ?? null,
    signIn: profile.signIn ?? null,
    bot: {
      id: me.id,
      username,
      aliases: core.config.aliases,
      canReadAll: me.can_read_all_group_messages === true,
    },
    access: new Access(core.store, owner, username, core.config.retentionDays),
  };
}
