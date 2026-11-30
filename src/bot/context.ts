import type { Owner } from "../context";
import type { Config } from "../env";
import type { Store } from "../store";
import type { TelegramApi } from "../telegram/api";
import type { BotIdentity } from "./extract";
import { texts } from "./texts";

export interface BotContext {
  config: Config;
  store: Store;
  api: TelegramApi;
  owner: Owner | null;
  bot: BotIdentity & {
    /** False when BotFather privacy mode is on: groups then only show commands and replies. */
    canReadAll: boolean;
  };
  /** The Worker's public origin, e.g. https://telegram-mcp.example.workers.dev */
  origin: string;
  /** Work that may finish after the webhook has answered (ExecutionContext.waitUntil). */
  defer?: (promise: Promise<unknown>) => void;
  /** Scene events per scene and person: 10 in 10 seconds. */
  sceneLimit?: RateLimit;
}

/**
 * A Bot API call returned as the webhook's own HTTP response — Telegram
 * performs it, which saves a subrequest. Only one fits per update, and its
 * result is never seen, so anything whose outcome matters goes through fetch.
 */
export type WebhookReply = { method: string } & Record<string, unknown>;

/** What anyone but the owner hears: the bot is someone else's, or nobody's yet. */
export function notOwnerText(
  ctx: Pick<BotContext, "owner">,
  user: { id: number; language_code?: string },
): string {
  const t = texts(user.language_code);
  return ctx.owner ? t.notOwner(user.id) : t.notSetUp;
}
