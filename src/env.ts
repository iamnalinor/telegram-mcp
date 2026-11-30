/**
 * Configuration.
 *
 * A deployment is configured by one secret, `BOT_TOKEN`. Every other key is
 * derived from it, so there is nothing else to generate, store or leak — and
 * rotating the token in @BotFather invalidates every session at once.
 */

import { aesKey, bytesToHex, hmac, hmacKey, sha256 } from "./crypto";

export interface Env {
  BOT_TOKEN: string;
  /**
   * The Telegram user id the deployment belongs to. Absent: the first account
   * to sign in owns it. Once the owner is stored, it only has to agree with it.
   */
  OWNER_USER_ID?: string;
  /** Deprecated: a single id here stands in for OWNER_USER_ID. */
  ALLOWED_USER_IDS?: string;
  /** Comma-separated extra usernames of the bot (a secondary "…agent" or a collectible one), without @. */
  BOT_USERNAMES?: string;
  /** Days to keep messages. Default 30. */
  RETENTION_DAYS?: string;
  /** "1" in `.dev.vars` lets local webhook tests in from 127.0.0.1. Never set in production. */
  DEV_SKIP_IP_CHECK?: string;
  DB: D1Database;
  /** /token, /register and the login callback, keyed by client IP. */
  AUTH_LIMIT?: RateLimit;
  /** The MCP endpoint, keyed by user. */
  MCP_LIMIT?: RateLimit;
  /** Upload and download links, keyed by client IP. */
  FILE_LIMIT?: RateLimit;
  /** Scene events, keyed by scene and person. */
  SCENE_LIMIT?: RateLimit;
}

export interface Config {
  botToken: string;
  botId: number;
  /** Who the environment names as the owner: OWNER_USER_ID, or a lone ALLOWED_USER_IDS. */
  ownerHint: number | null;
  retentionDays: number;
  /** The bot's usernames besides the one getMe reports. */
  aliases: string[];
  skipIpCheck: boolean;
  /** Signs every blob the connector issues. */
  signingKey: CryptoKey;
  /** Telegram's login widget signs with SHA-256(bot token) as the HMAC key. */
  loginKey: CryptoKey;
  /** Sent by Telegram as X-Telegram-Bot-Api-Secret-Token on every webhook call. */
  webhookSecret: string;
  /** Encrypts the routine tokens users give the bot (AES-GCM). */
  secretKey: CryptoKey;
}

const DEFAULT_RETENTION_DAYS = 30;

const parseUserId = (raw: string) => {
  const id = Number(raw.trim());
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

function ownerHint(env: Env): number | null {
  const raw = env.OWNER_USER_ID?.trim();
  if (raw) {
    // A typo must not read as "unset": the first sign-in would then claim the bot.
    const owner = parseUserId(raw);
    if (owner === null) {
      throw new Error("OWNER_USER_ID must be a Telegram user id (a positive integer).");
    }
    return owner;
  }
  const allowed = (env.ALLOWED_USER_IDS ?? "").split(/[\s,]+/).filter(Boolean);
  return allowed.length === 1 ? parseUserId(allowed[0]) : null;
}

/** Cache only completed values, never a promise owned by another request. */
const cache = new Map<string, Config>();

export async function loadConfig(env: Env): Promise<Config> {
  const cacheKey = [
    env.BOT_TOKEN,
    env.OWNER_USER_ID,
    env.ALLOWED_USER_IDS,
    env.RETENTION_DAYS,
    env.DEV_SKIP_IP_CHECK,
    env.BOT_USERNAMES,
  ]
    .map(String)
    .join("\n");
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const config = await buildConfig(env);
  cache.set(cacheKey, config);
  return config;
}

async function buildConfig(env: Env): Promise<Config> {
  const botToken = env.BOT_TOKEN?.trim();
  const botId = Number(botToken?.split(":")[0]);
  if (!botToken || !Number.isSafeInteger(botId) || botId <= 0) {
    throw new Error(
      "BOT_TOKEN is missing or malformed. Set it with `wrangler secret put BOT_TOKEN`.",
    );
  }

  const root = await hmacKey(botToken);
  const retention = Number(env.RETENTION_DAYS);

  return {
    botToken,
    botId,
    ownerHint: ownerHint(env),
    retentionDays:
      Number.isFinite(retention) && retention >= 1 ? Math.floor(retention) : DEFAULT_RETENTION_DAYS,
    aliases: (env.BOT_USERNAMES ?? "")
      .split(/[\s,]+/)
      .map((name) => name.replace(/^@/, ""))
      .filter((name) => /^\w{3,64}$/.test(name)),
    skipIpCheck: env.DEV_SKIP_IP_CHECK === "1",
    signingKey: await hmacKey(await hmac(root, "telegram-mcp/sign")),
    loginKey: await hmacKey(await sha256(botToken)),
    webhookSecret: bytesToHex(await hmac(root, "telegram-mcp/webhook")),
    secretKey: await aesKey(await hmac(root, "telegram-mcp/secret")),
  };
}
