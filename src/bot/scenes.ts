/**
 * Scenes in Telegram: sending a scene's message, and every event on it.
 *
 * `applyEvent` is the one path every source takes — a press, a vote, a typed
 * reply, the owner's session acting through update_scene. It reads the scene
 * (one row), checks the event, runs the reducer (src/scenes/engine.ts) and
 * commits on the version it read: a concurrent event that got there first
 * makes it read again, up to three times. An event that changes nothing
 * writes nothing. The answer to a press is the webhook's own response.
 *
 * Edits keep to one a second per message: an event that comes sooner marks
 * the scene dirty and leaves a redraw for later (ExecutionContext.waitUntil),
 * which only one of those waiting performs. Telegram's 429 silences the scene
 * until retry_after; the next event draws what is owed.
 */

import { nowSeconds } from "../crypto";
import { TelegramError } from "../telegram/api";
import {
  displayName,
  type CallbackQuery,
  type InlineKeyboardMarkup,
  type Message,
  type Poll,
  type PollAnswer,
  type User,
} from "../telegram/types";
import { allow } from "../limits";
import type { Compiled } from "../scenes/definition";
import { match, run, type Actor, type Effect, type SceneEvent } from "../scenes/engine";
import { equal, LangError, type Value } from "../scenes/lang";
import {
  callbackData,
  parseCallback,
  render,
  RenderError,
  type Rendered,
  type RenderedButton,
} from "../scenes/render";
import {
  BOT_ACCOUNT,
  GUEST_MESSAGES,
  isGuestKey,
  type GuestCall,
  type SceneMessage,
  type ScenePatch,
  type SceneRow,
  type StoredButton,
} from "../store";
import type { BotContext, WebhookReply } from "./context";
import { toStored } from "./extract";
import { texts } from "./texts";
import { deliverWake, gateWake, releaseWake, type WakeGate, type WakeSource } from "../scenes/wake";

/**
 * The answer for whoever caused the event: `applied` when a rule ran,
 * `said` when a rule refused in its own words, `noRule` when none took it.
 */
export type Answer = {
  text?: string;
  alert?: boolean;
  applied?: boolean;
  said?: boolean;
  noRule?: boolean;
  /** Why the event was dropped though a rule may well have taken it: for a source nobody answers. */
  lost?: string;
  /** The rule ran, but its wake() woke nobody: no assistant could be woken. */
  unwoken?: boolean;
};

/** What a scene's I/O needs; tools pass their own context, which has these too. */
type SceneContext = Pick<
  BotContext,
  "api" | "store" | "bot" | "config" | "owner" | "defer" | "sceneLimit"
>;

const ATTEMPTS = 3;
/** Scenes one owner may run in one chat at once. */
export const ACTIVE_PER_CHAT = 20;
const EDIT_GAP_MS = 1000;
/** How long a held-back edit waits; tests shorten it. */
export const sceneTiming = {
  redrawDelayMs: 1200,
  /** How long other drawings wait for a new definition's: longer than an edit takes, shorter than later() waits. */
  holdMs: 15_000,
};
/** A held-back edit waits out Telegram's quiet if it is this short; a longer one is left to the next event. */
const QUIET_WAIT_MS = 20_000;

/** An old keyboard pressed this long after the last edit is not one the client was about to replace. */
const STALE_AFTER_MS = 5_000;

/** Stored for a message whose screen is not known: no drawing matches it, so the next one is sent. */
const UNKNOWN = { buttons: "[]" };
/** A scene in use but unchanged is marked used once a day, so the daily cleanup leaves it. */
const TOUCH_AFTER = 86_400;
/** Telegram's limit for a press's answer. */
const ANSWER_LENGTH = 200;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function actorOf(user: User): Actor {
  return { id: user.id, name: displayName(user) };
}

/** Compiled definitions by their text: parsed once per isolate, not once per render. */
const compiledCache = new Map<string, Compiled>();
const COMPILED_KEPT = 64;

function compiledOf(def: string): Compiled {
  let compiled = compiledCache.get(def);
  if (!compiled) {
    compiled = JSON.parse(def) as Compiled;
    if (compiledCache.size >= COMPILED_KEPT) {
      compiledCache.delete(compiledCache.keys().next().value!);
    }
    compiledCache.set(def, compiled);
  }
  return compiled;
}

/** The scene's tree and state, parsed from its row. */
export function loaded(row: SceneRow): {
  compiled: Compiled;
  state: Record<string, Value>;
  messages: SceneMessage[];
} {
  return {
    compiled: compiledOf(row.def),
    state: JSON.parse(row.state) as Record<string, Value>,
    messages: JSON.parse(row.messages) as SceneMessage[],
  };
}

/** How the user is named to members ("This button is only for …"). */
function nameOf(user: { username: string | null; first_name: string | null } | null, id: number) {
  return user?.username ? `@${user.username}` : (user?.first_name ?? String(id));
}

/** The deployment's owner, whose every scene is; on an unbound one nobody (id 0) is. */
async function ownerOf(ctx: SceneContext, row: SceneRow): Promise<Actor> {
  const id = ctx.owner?.id ?? 0;
  if (row.owner_name) return { id, name: row.owner_name };
  return { id, name: nameOf(await ctx.store.getOwner(), id) };
}

function keyboard(rows: RenderedButton[][], sceneId: number): InlineKeyboardMarkup {
  return {
    inline_keyboard: rows.map((row) =>
      row.map((button) => ({
        text: button.text,
        ...(button.url ? { url: button.url } : { callback_data: callbackData(sceneId, button) }),
        ...(button.style ? { style: button.style } : {}),
      })),
    ),
  };
}

/** The keyboard as the bot keeps it with the message; null when there is none. */
function storedButtons(rows: RenderedButton[][], sceneId: number): string | null {
  if (!rows.length) return null;
  const stored: StoredButton[][] = rows.map((row) =>
    row.map((button) => ({
      text: button.text,
      ...(button.url ? { url: button.url } : { data: callbackData(sceneId, button) }),
      // Kept so that a change of colour alone still counts as a change to redraw.
      ...(button.style ? { style: button.style } : {}),
    })),
  );
  return JSON.stringify(stored);
}

function body(rendered: Rendered): Record<string, unknown> {
  return rendered.format === "rich"
    ? { rich_message: { markdown: rendered.text } }
    : { text: rendered.text, parse_mode: "HTML", link_preview_options: { is_disabled: true } };
}

/** The view each live message shows: the main one follows the scene's view. */
function viewOf(row: SceneRow, messages: SceneMessage[], index: number): string {
  return index === 0 ? row.view : messages[index].view;
}

/** Every view the scene's live messages show, each rendered once. */
function screens(row: SceneRow, owner: Actor): Map<string, Rendered> {
  const { compiled, state, messages } = loaded(row);
  const drawn = new Map<string, Rendered>();
  for (const index of messages.keys()) {
    const view = viewOf(row, messages, index);
    if (!drawn.has(view)) {
      drawn.set(
        view,
        render(compiled, view, state, {
          owner,
          now: nowSeconds(),
          sceneId: row.id,
          httpsOnly: row.inline_id !== null,
        }),
      );
    }
  }
  return drawn;
}

/** Send one of the scene's views as a new live message, and keep it like any the bot sent. */
async function sendView(
  ctx: SceneContext,
  row: SceneRow,
  view: string,
  options: { replyTo?: number; silent?: boolean } = {},
): Promise<Message> {
  const owner = await ownerOf(ctx, row);
  const { compiled, state } = loaded(row);
  const rendered = render(compiled, view, state, { owner, now: nowSeconds(), sceneId: row.id });
  // The rule that posts it may have ended the scene.
  const rows = row.status === "active" ? rendered.rows : [];
  const message = await ctx.api.call<Message>(
    rendered.format === "rich" ? "sendRichMessage" : "sendMessage",
    {
      chat_id: row.chat_id,
      ...body(rendered),
      ...(row.thread_id ? { message_thread_id: row.thread_id } : {}),
      ...(options.replyTo
        ? { reply_parameters: { message_id: options.replyTo, allow_sending_without_reply: true } }
        : {}),
      ...(options.silent ? { disable_notification: true } : {}),
      ...(rows.length ? { reply_markup: keyboard(rows, row.id) } : {}),
    },
  );
  const stored = toStored(message, ctx.bot);
  stored.outgoing = true;
  stored.mentions_bot = false;
  stored.text = rendered.plain;
  stored.buttons = storedButtons(rows, row.id);
  stored.sent_by = ctx.owner?.id ?? null;
  stored.session_id = row.session_id;
  stored.agent = row.session_id ? row.agent : null;
  await ctx.store.insertMessage(stored, "always");
  await ctx.store.linkScene("message", `${row.chat_id}:${message.message_id}`, row.id, view);
  return message;
}

/**
 * Create a scene and send its first message. The row comes first (the
 * buttons carry its id); if Telegram refuses the message, the row goes.
 */
export async function startScene(
  ctx: SceneContext,
  p: {
    chatId: number;
    threadId: number | null;
    owner: number;
    session: string | null;
    agent: string | null;
    compiled: Compiled;
    /** The definition as written. */
    source: unknown;
    state: Record<string, Value>;
    /** The saved scene it comes from, at which version. */
    template?: { id: number; version: number } | null;
    replyTo?: number;
    silent?: boolean;
    /** Start it only if the owner's newest scene is still this one and they run fewer than `limit` here. */
    claim?: { newest: number; limit: number };
  },
): Promise<{ id: number; message: Message }> {
  const row = {
    chat_id: p.chatId,
    thread_id: p.threadId,
    owner_name: nameOf(await ctx.store.getOwner(), p.owner),
    session_id: p.session,
    agent: p.agent,
    title: p.compiled.title,
    brief: p.compiled.brief,
    def: JSON.stringify(p.compiled),
    source: JSON.stringify(p.source),
    state: JSON.stringify(p.state),
    template_id: p.template?.id ?? null,
    template_version: p.template?.version ?? null,
  };
  const id = p.claim
    ? await ctx.store.createSceneIf(row, p.claim)
    : await ctx.store.createScene(row);
  if (id === null) throw new StartTaken();
  const scene = (await ctx.store.getScene(id))!;
  let message: Message;
  try {
    message = await sendView(ctx, scene, "main", { replyTo: p.replyTo, silent: p.silent });
  } catch (error) {
    await ctx.store.deleteScene(id);
    throw error;
  }
  const main = { id: message.message_id, view: "main" };
  const kept = await ctx.store.commitScene(id, scene.version, {
    messages: JSON.stringify([main]),
    edited_at: Date.now(),
  });
  // Ended while its message was being sent: the message loses its buttons all the same.
  if (!kept && (await ctx.store.addLiveMessage(id, main, 1))) {
    await ctx.store.oweRedraw(id, Date.now());
    later(ctx, id);
  }
  return { id, message };
}

/** A start's `claim` did not hold: a newer scene of the owner's, or the chat's limit reached. */
export class StartTaken extends Error {
  constructor() {
    super("The scene start was claimed or the chat is full.");
  }
}

/** A guest call's message runs another scene already: `scene` is its id. */
export class MessageTaken extends Error {
  constructor(readonly scene: number) {
    super(`The message runs scene ${scene} already.`);
  }
}

/** Something else is replacing a guest call's message right now. */
export class MessageBusy extends Error {
  constructor() {
    super(
      "Something else is being put on the bot's message for that call right now: try again shortly.",
    );
  }
}

/** How long a replacement may take before another may begin: longer than Telegram's answer does. */
const REPLACE_MS = 60_000;

/**
 * Run a scene on the bot's one message for a guest call (a chat the bot is
 * not in): it is drawn over what that message showed, and stays the scene's
 * only live message. Telegram lets the bot edit it and sends presses on its
 * buttons, but nothing else: no other message, poll, die or reply there.
 */
export async function startGuestScene(
  ctx: SceneContext,
  p: {
    chatKey: number;
    call: number;
    /** What the call's message carried before: it gets it back if the scene cannot start. */
    had: Pick<GuestCall, "buttons" | "scene_id">;
    inlineId: string;
    owner: number;
    session: string | null;
    agent: string | null;
    compiled: Compiled;
    /** The definition as written. */
    source: unknown;
    state: Record<string, Value>;
    template?: { id: number; version: number } | null;
  },
): Promise<number> {
  const id = await ctx.store.createScene({
    chat_id: p.chatKey,
    thread_id: null,
    owner_name: nameOf(await ctx.store.getOwner(), p.owner),
    session_id: p.session,
    agent: p.agent,
    title: p.compiled.title,
    brief: p.compiled.brief,
    def: JSON.stringify(p.compiled),
    source: JSON.stringify(p.source),
    state: JSON.stringify(p.state),
    template_id: p.template?.id ?? null,
    template_version: p.template?.version ?? null,
    inline_id: p.inlineId,
    // Its one message is known now: a press that comes the moment it is drawn finds it.
    messages: GUEST_MESSAGES,
  });
  let takeBack: () => Promise<void>;
  try {
    takeBack = await letMessageGo(ctx, p.had.scene_id);
  } catch (error) {
    await ctx.store.deleteScene(id);
    throw error;
  }
  const taken = await ctx.store.takeGuestMessage(p.call, id);
  if (taken !== null) {
    await ctx.store.deleteScene(id);
    await takeBack();
    throw new MessageTaken(taken);
  }
  try {
    const row = (await ctx.store.getScene(id))!;
    const owner = await ownerOf(ctx, row);
    const { compiled, state } = loaded(row);
    const rendered = render(compiled, "main", state, {
      owner,
      now: nowSeconds(),
      sceneId: id,
      httpsOnly: true,
    });
    await ctx.api.call("editMessageText", {
      inline_message_id: p.inlineId,
      ...body(rendered),
      reply_markup: keyboard(rendered.rows, id),
    });
  } catch (error) {
    // Nothing was drawn: the message keeps what it showed, buttons included.
    await ctx.store.returnGuestMessage(p.call, id, p.had);
    await ctx.store.deleteScene(id);
    await takeBack();
    throw error;
  }
  await ctx.store.markSceneDrawn(id, { edited_at: Date.now() });
  return id;
}

/**
 * Something else is about to replace the message of a guest call whole: the ended scene that had
 * it draws there no more. An edit sent just before gets its time to land first. What is returned
 * gives the message back, if the replacement fails; until it is settled, no other may begin
 * (`MessageBusy`), or the scene could draw over one that Telegram took.
 */
export async function letMessageGo(
  ctx: SceneContext,
  sceneId: number | null,
): Promise<() => Promise<void>> {
  const scene = sceneId === null ? null : await ctx.store.getScene(sceneId);
  // One that still runs keeps its message: whoever asks finds that out when taking it.
  if (!scene || scene.status === "active") return () => Promise.resolve();
  const now = Date.now();
  const until = now + REPLACE_MS;
  const ended = await ctx.store.letMessageGo(scene.id, now, until);
  if (!ended) throw new MessageBusy();
  if (Date.now() - ended.edited_at < EDIT_GAP_MS) await sleep(settleMs());
  return () => ctx.store.takeMessageBack(ended.id, until);
}

function cut(text: string, length: number): string {
  const chars = Array.from(text);
  return chars.length > length ? `${chars.slice(0, length - 1).join("")}…` : text;
}

/** A press on a scene's button: the answer goes back as the webhook's response. */
export async function handleScenePress(
  ctx: BotContext,
  query: CallbackQuery,
): Promise<WebhookReply> {
  const t = texts(query.from.language_code);
  const parsed = parseCallback(query.data ?? "");
  const message = query.message;
  // A press on a message in a chat the bot is not in names only that message.
  const where = message
    ? { chatId: message.chat.id, messageId: message.message_id }
    : query.inline_message_id
      ? { inline: query.inline_message_id }
      : null;
  let answer: Answer;
  try {
    answer =
      parsed && where
        ? await applyEvent(
            ctx,
            parsed.sceneId,
            { on: `press:${parsed.press}`, user: actorOf(query.from), arg: parsed.arg },
            { query, ...where, arg: parsed.arg, press: parsed.press },
          )
        : { text: t.sceneStale };
  } catch (error) {
    // Failures after the commit are handled inside; anything here came before it.
    console.error(JSON.stringify({ event: "scene_press_failed", error: String(error) }));
    answer = { text: t.sceneFailed };
  }
  return {
    method: "answerCallbackQuery",
    callback_query_id: query.id,
    // Telegram refuses a longer answer, and the press would keep spinning.
    ...(answer.text ? { text: cut(answer.text, ANSWER_LENGTH) } : {}),
    ...(answer.alert ? { show_alert: true } : {}),
  };
}

interface Press {
  query: CallbackQuery;
  /** The message pressed on: in a chat, or (a guest call's) inline. */
  chatId?: number;
  messageId?: number;
  inline?: string;
  press: string;
  arg: Value | undefined;
}

/** Whether the pressed button is on the message as it is drawn now. */
function onScreen(rendered: Rendered, press: Press): boolean {
  return rendered.rows.some((row) =>
    row.some(
      (button) =>
        button.press === press.press &&
        (button.arg === undefined
          ? press.arg === undefined
          : press.arg !== undefined && equal(button.arg, press.arg)),
    ),
  );
}

/** Events no person caused one by one (poll totals, a die's value): not counted per person. */
function limited(event: Omit<SceneEvent, "owner" | "now">): boolean {
  return event.user.id !== TELEGRAM.id && event.on !== DICE_EVENT;
}

/**
 * Apply an event to a scene: every source comes through here. The answer is
 * for whoever caused it, in their language (a press shows it; other sources
 * may ignore it).
 */
export async function applyEvent(
  ctx: SceneContext,
  sceneId: number,
  incoming: Omit<SceneEvent, "owner" | "now">,
  press?: Press,
  language?: string | null,
  /** A session of the owner's acting through update_scene, rather than a person in Telegram. */
  source?: WakeSource,
): Promise<Answer> {
  const wake: Wake = { gate: null, row: null, used: false, unwoken: false, source };
  try {
    return await attempt(ctx, sceneId, incoming, press, language, wake);
  } finally {
    // The gate claimed a start; a rule that in the end did not wake lets it go.
    if (wake.gate && wake.row && !wake.used) await releaseWake(ctx, wake.row, wake.gate);
  }
}

/** A gate passed for this event, once, whatever the retries. */
interface Wake {
  gate: (WakeGate & { ok: true }) | null;
  row: SceneRow | null;
  used: boolean;
  /** Nobody can be woken: the rule runs, its wake() only logs. */
  unwoken: boolean;
  source?: WakeSource;
}

/** After the commit nothing may undo the event: a failure is logged and kept for the session. */
async function afterCommit(ctx: SceneContext, row: SceneRow, user: Actor, error: unknown) {
  console.error(
    JSON.stringify({ event: "scene_after_commit_failed", scene: row.id, error: String(error) }),
  );
  await recordError(ctx, row, user, "after", String(error)).catch(() => undefined);
}

/** The scene is gone: its message loses the buttons, so they are not pressed again. */
async function takeKeyboardOff(ctx: SceneContext, press: Press): Promise<void> {
  const target = press.inline
    ? { inline_message_id: press.inline }
    : { chat_id: press.chatId, message_id: press.messageId };
  await ctx.api
    .call("editMessageReplyMarkup", { ...target, reply_markup: { inline_keyboard: [] } })
    .catch(() => undefined);
}

async function attempt(
  ctx: SceneContext,
  sceneId: number,
  incoming: Omit<SceneEvent, "owner" | "now">,
  press: Press | undefined,
  language: string | null | undefined,
  wake: Wake,
): Promise<Answer> {
  const t = texts(press?.query.from.language_code ?? language);
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const row = await ctx.store.getScene(sceneId);
    if (!row) {
      if (press) await takeKeyboardOff(ctx, press);
      return { text: t.sceneOver };
    }
    if (row.status !== "active") {
      // A finished scene's last drawing may still be owed (Telegram asked for quiet then).
      if (row.dirty) await drawLast(ctx, row.id);
      return { text: t.sceneOver };
    }
    // A redelivered update: this press was applied already.
    if (press && row.last_query === press.query.id) return { applied: true };
    // Before anything is drawn: stale and forged presses count against the limit too.
    if (attempt === 0 && limited(incoming)) {
      if (!(await allow(ctx.sceneLimit, `${sceneId}:${incoming.user.id}`))) {
        return { text: t.sceneTooFast, lost: "too fast: the member's events are over the limit" };
      }
    }
    const owner = await ownerOf(ctx, row);
    const { compiled, state, messages } = loaded(row);

    if (press) {
      // Only a button on the message as drawn now counts: an old keyboard, or
      // callback_data made up by a client, changes nothing.
      const index = row.inline_id
        ? press.inline === row.inline_id
          ? 0
          : -1
        : messages.findIndex((message) => message.id === press.messageId);
      if (index < 0 || (!row.inline_id && row.chat_id !== press.chatId)) {
        return { text: t.sceneStale };
      }
      let current: Rendered;
      try {
        current = render(compiled, viewOf(row, messages, index), state, {
          owner,
          now: nowSeconds(),
          sceneId: row.id,
          httpsOnly: row.inline_id !== null,
        });
      } catch {
        return { text: t.sceneFailed };
      }
      if (!onScreen(current, press)) {
        // Whatever left the old buttons there, they must not stay dead: draw the screen again.
        if (row.dirty) later(ctx, row.id);
        else if (Date.now() - row.edited_at > STALE_AFTER_MS) {
          if (!row.inline_id)
            await ctx.store.updateOutgoing(chatRef(row), press.messageId!, UNKNOWN);
          await ctx.store.markSceneDrawn(row.id, { dirty: 1 });
          later(ctx, row.id);
        }
        return { text: t.sceneStale };
      }
    }

    const event: SceneEvent = { ...incoming, now: nowSeconds(), owner };
    let found: ReturnType<typeof match>;
    try {
      found = match(compiled, state, event);
    } catch (error) {
      found = { refused: "broken", text: String(error) };
    }
    if ("refused" in found) {
      if (found.refused === "broken") {
        await recordError(ctx, row, event.user, "rule", found.text ?? "");
        return { text: t.sceneFailed };
      }
      if (found.refused === "not_for_you") {
        return { text: found.who === "owner" ? t.sceneNotForYou(owner.name) : t.sceneDenied };
      }
      if (found.refused === "no_rule") return { text: t.sceneDenied, noRule: true };
      return found.text ? { text: found.text, said: true } : { text: t.sceneDenied, said: true };
    }
    if (found.wakes && !wake.gate && !wake.unwoken) {
      const gate = await gateWake(ctx, row, event.user, wake.source);
      if (gate.ok) {
        wake.gate = gate;
        wake.row = row;
      } else if (gate.answer === "nobody") {
        // Waking is the one thing that needs an assistant: the rest of the rule goes on.
        wake.unwoken = true;
      } else {
        if (gate.answer === "not_for_you") return { text: t.sceneNotForYou(owner.name) };
        if (gate.answer === "session") return { text: SESSION_REFUSAL };
        if (gate.answer === "unreachable") return { text: t.sceneUnreachable };
        if (wake.source) return { text: sessionResting(gate.minutes ?? 60) };
        return { text: t.sceneResting(gate.minutes ?? 60) };
      }
    }

    let result: ReturnType<typeof run>;
    try {
      result = run(compiled, state, event, found.rule);
    } catch (error) {
      result = { refused: "broken", detail: String(error) };
    }
    if ("refused" in result) {
      if (result.refused === "full") return { text: t.sceneFull, lost: result.detail };
      await recordError(ctx, row, event.user, "rule", result.detail);
      return { text: t.sceneFailed };
    }

    const patch: ScenePatch = {};
    for (const effect of result.effects) {
      if (effect.kind === "show") patch.view = effect.view;
      if (effect.kind === "finish") patch.status = "finished";
    }
    const changed =
      !equal(result.state, state) ||
      (patch.view !== undefined && patch.view !== row.view) ||
      patch.status !== undefined;
    let current = row;
    if (changed) {
      const next: SceneRow = { ...row, ...patch, state: JSON.stringify(result.state) };
      // The new state must draw; a screen Telegram would refuse is refused before anything is written.
      let drawn: Map<string, Rendered>;
      try {
        drawn = screens(next, owner);
      } catch (error) {
        if (error instanceof RenderError) return { text: t.sceneFull, lost: error.message };
        await recordError(
          ctx,
          row,
          event.user,
          "view",
          String(error instanceof Error ? error.message : error),
        );
        return { text: t.sceneFailed };
      }
      const now = Date.now();
      // The last drawing waits its second too: an edit still on its way would put the buttons back.
      const drawNow = now - row.edited_at >= EDIT_GAP_MS && now >= row.quiet_until;
      patch.state = next.state;
      if (press) patch.last_query = press.query.id;
      // A hold that ran out is over: whoever had it must not count on it.
      if (drawNow) Object.assign(patch, { edited_at: now, quiet_until: 0 });
      else patch.dirty = 1;
      if (!(await ctx.store.commitScene(row.id, row.version, patch))) continue;
      current = { ...next, ...patch, version: row.version + 1 };
      try {
        if (!drawNow || (await redraw(ctx, current, drawn)) === "later") later(ctx, row.id);
      } catch (error) {
        await afterCommit(ctx, current, event.user, error);
        later(ctx, row.id);
      }
    } else if (row.updated < nowSeconds() - TOUCH_AFTER) {
      await ctx.store.touchScene(row.id);
    }
    try {
      const answer = await perform(ctx, current, event, result.effects, wake, press?.query.id);
      // Only a wake() the rule reached says so: one in a branch not taken woke nobody either way.
      if (!wake.unwoken || !result.effects.some((effect) => effect.kind === "wake")) {
        return { ...answer, applied: true };
      }
      // A person in Telegram hears it in their language; a session reads `unwoken`.
      const note = wake.source ? undefined : t.sceneNoWake;
      const text = [answer.text, note].filter(Boolean).join("\n");
      return { ...answer, ...(text ? { text } : {}), applied: true, unwoken: true };
    } catch (error) {
      await afterCommit(ctx, current, event.user, error);
      return { applied: true };
    }
  }
  return { text: t.sceneFailed, lost: `the scene kept changing; tried ${ATTEMPTS} times` };
}

/** What the event asked for besides the state: answers now, the rest after the commit. */
async function perform(
  ctx: SceneContext,
  row: SceneRow,
  event: SceneEvent,
  effects: Effect[],
  wake: Wake,
  callbackId?: string,
): Promise<Answer> {
  let answer: Answer = {};
  const out = new Outbox(ctx, row);
  for (const effect of effects) {
    switch (effect.kind) {
      case "post":
      case "poll":
      case "close_poll":
      case "dice":
      case "tag":
      case "whisper":
        await out.send(effect, event, callbackId, wake.source);
        break;
      case "toast":
        answer = { text: effect.text };
        break;
      case "alert":
        answer = { text: effect.text, alert: true };
        break;
      case "log":
        await ctx.store.addSceneEvent(row.id, {
          name: effect.name,
          user_id: event.user.id,
          user_name: event.user.name,
          data: event.arg === undefined ? null : JSON.stringify({ arg: event.arg }),
        });
        break;
      case "wake": {
        // One start per event: a second wake() in the same rule is only logged.
        const gate = wake.used ? null : wake.gate;
        const seq = await ctx.store.addSceneEvent(row.id, {
          name: effect.name,
          user_id: event.user.id,
          user_name: event.user.name,
          data: event.arg === undefined ? null : JSON.stringify({ arg: event.arg }),
          woke: gate !== null,
        });
        if (!gate) break;
        wake.used = true;
        await deliverWake(ctx, row, gate, { seq, name: effect.name, actor: event.user }).catch(
          async (error: unknown) => {
            console.error(JSON.stringify({ event: "scene_wake_failed", error: String(error) }));
            await ctx.store.endFire(row.chat_id, gate.fireId, { status: "failed" });
          },
        );
        break;
      }
      case "show":
      case "finish":
        break;
    }
  }
  return answer;
}

/**
 * For the model, in update_scene's result: on a scene with a session, only
 * that session may wake through act (a scene with none runs the rule unwoken).
 */
const SESSION_REFUSAL =
  "This scene was set up by a session, and a rule with wake() through act runs only from that " +
  "session: pass its id as `session`. (On a scene with no session, act runs the rule and its wake() " +
  "only logs.)";

const sessionResting = (minutes: number) =>
  "Not run: this chat's starts for others are used up for the hour, and a wake by a session that " +
  `acts for them counts as theirs. Try again in ${minutes} min, or go on without the wake.`;

/** Posts a minute per scene; a die counts as one. */
const POSTS_PER_MINUTE = 5;
/** Live messages a scene may have, the main one included. */
const LIVE_MESSAGES = 3;
/** Why a scene in a chat the bot is not in sends nothing more there. */
const GUEST_ONLY =
  "in a chat the bot is not in, a scene has only its one message: Telegram lets the bot send nothing else there";
const DICE_EVENT = "dice";

/**
 * The actions that talk to Telegram, carried out after the commit. What
 * Telegram refuses is recorded for the session to see; the state stays.
 * What they keep on the scene (posts, live messages, the poll) changes by
 * targeted statements, so concurrent events cannot overwrite each other.
 */
class Outbox {
  private readonly main: number | undefined;

  constructor(
    private readonly ctx: SceneContext,
    private readonly row: SceneRow,
  ) {
    this.main = loaded(row).messages[0]?.id;
  }

  private where(): Record<string, unknown> {
    return {
      chat_id: this.row.chat_id,
      ...(this.row.thread_id ? { message_thread_id: this.row.thread_id } : {}),
      ...(this.main
        ? { reply_parameters: { message_id: this.main, allow_sending_without_reply: true } }
        : {}),
    };
  }

  private async keep(message: Message, text: string): Promise<void> {
    const stored = toStored(message, this.ctx.bot);
    stored.outgoing = true;
    stored.mentions_bot = false;
    stored.text = text || stored.text;
    stored.sent_by = this.ctx.owner?.id ?? null;
    stored.session_id = this.row.session_id;
    await this.ctx.store.insertMessage(stored, "always");
  }

  async send(
    effect: Effect,
    event: SceneEvent,
    callbackId: string | undefined,
    source: WakeSource | undefined,
  ): Promise<void> {
    try {
      await this.perform(effect, event, callbackId, source);
    } catch (error) {
      if (!(error instanceof TelegramError)) throw error;
      await recordError(this.ctx, this.row, event.user, effect.kind, error.description);
    }
  }

  private async perform(
    effect: Effect,
    event: SceneEvent,
    callbackId: string | undefined,
    source: WakeSource | undefined,
  ) {
    const refuse = (why: string) => recordError(this.ctx, this.row, event.user, effect.kind, why);
    const spend = () => this.ctx.store.spendScenePost(this.row.id, POSTS_PER_MINUTE);
    const overLimit = `at most ${POSTS_PER_MINUTE} posts a minute`;
    const guest = this.row.inline_id !== null;
    if (guest && effect.kind !== "whisper") return refuse(GUEST_ONLY);
    switch (effect.kind) {
      case "whisper": {
        // An ephemeral reply to the press (Bot API 10.4): only the presser sees it.
        if (!callbackId) return refuse("whisper() answers a press only");
        await this.ctx.api.call("sendMessage", {
          // Where the bot is no member, the press alone says where it goes.
          ...(guest ? {} : { chat_id: this.row.chat_id }),
          text: effect.text,
          ephemeral_message_parameters: { callback_query_id: callbackId },
        });
        return;
      }
      case "post": {
        if (effect.view && loaded(this.row).messages.length >= LIVE_MESSAGES) {
          return refuse(`a scene has at most ${LIVE_MESSAGES} live messages`);
        }
        if (!(await spend())) return refuse(overLimit);
        if (effect.view) {
          const sent = await sendView(this.ctx, this.row, effect.view, { replyTo: this.main });
          const entry = { id: sent.message_id, view: effect.view };
          if (!(await this.ctx.store.addLiveMessage(this.row.id, entry, LIVE_MESSAGES))) {
            // Another event took the last slot meanwhile: this one is taken back.
            await this.ctx.store.unlinkScene("message", `${this.row.chat_id}:${sent.message_id}`);
            await this.ctx.api
              .call("deleteMessage", { chat_id: this.row.chat_id, message_id: sent.message_id })
              .catch(() => undefined);
            return refuse(`a scene has at most ${LIVE_MESSAGES} live messages`);
          }
          // Drawn or ended since, without this message.
          await reconcile(this.ctx, this.row);
          return;
        }
        // Sent as written: a member's name in it must not become markup.
        const sent = await this.ctx.api.call<Message>("sendMessage", {
          ...this.where(),
          text: effect.text,
          link_preview_options: { is_disabled: true },
        });
        await this.keep(sent, effect.text ?? "");
        return;
      }
      case "poll": {
        // The slot is taken before the poll is sent: two events cannot both open one.
        const pending = JSON.stringify({ pending: `${Date.now()}-${Math.random()}` });
        if (!(await this.ctx.store.claimScenePoll(this.row.id, pending))) {
          return refuse("a scene has one open poll: close_poll() first");
        }
        let sent: Message & { poll?: { id: string } };
        try {
          if (!(await spend())) {
            await this.ctx.store.setScenePoll(this.row.id, pending, null);
            return refuse(overLimit);
          }
          sent = await this.ctx.api.call<Message & { poll?: { id: string } }>("sendPoll", {
            ...this.where(),
            question: effect.question,
            options: effect.options.map((option) => ({ text: option })),
            is_anonymous: effect.opts.anonymous === true,
            allows_multiple_answers: effect.opts.multiple === true,
          });
        } catch (error) {
          await this.ctx.store.setScenePoll(this.row.id, pending, null);
          throw error;
        }
        await this.keep(sent, `📊 ${effect.question}`);
        const poll = sent.poll?.id ? { message_id: sent.message_id, poll_id: sent.poll.id } : null;
        await this.ctx.store.setScenePoll(this.row.id, pending, poll ? JSON.stringify(poll) : null);
        if (poll) await this.ctx.store.linkScene("poll", poll.poll_id, this.row.id);
        return;
      }
      case "close_poll": {
        const open = (await this.ctx.store.getScene(this.row.id))?.poll ?? null;
        const poll = open ? (JSON.parse(open) as { message_id?: number; poll_id?: string }) : null;
        if (!open || !poll?.message_id || !poll.poll_id) return refuse("there is no open poll");
        // Cleared only once Telegram has stopped it; its votes stop reaching the scene.
        await this.ctx.api.call("stopPoll", {
          chat_id: this.row.chat_id,
          message_id: poll.message_id,
        });
        await this.ctx.store.setScenePoll(this.row.id, open, null);
        await this.ctx.store.unlinkScene("poll", poll.poll_id);
        return;
      }
      case "dice": {
        // A die's own event may not throw another: no chain of throws.
        if (event.on === DICE_EVENT) return refuse("a dice event cannot throw dice");
        if (!(await spend())) return refuse(overLimit);
        const sent = await this.ctx.api.call<Message & { dice?: { emoji: string; value: number } }>(
          "sendDice",
          { ...this.where(), emoji: effect.emoji },
        );
        if (sent.dice) {
          // The die's event stands where the throw did: a session's act stays a session's.
          await applyEvent(
            this.ctx,
            this.row.id,
            {
              on: DICE_EVENT,
              user: event.user,
              event: { value: sent.dice.value, emoji: sent.dice.emoji },
            },
            undefined,
            null,
            source,
          );
        }
        return;
      }
      case "tag":
        await this.ctx.api.call("setChatMemberTag", {
          chat_id: this.row.chat_id,
          user_id: effect.userId,
          tag: effect.text,
        });
        return;
    }
  }
}

/**
 * A failure the session should see in get_scene: an action Telegram refused,
 * a rule that broke. The same failure twice in a row is kept once.
 */
async function recordError(
  ctx: SceneContext,
  row: SceneRow,
  user: Actor | null,
  action: string,
  description: string,
): Promise<void> {
  const data = JSON.stringify({ action, description: description.slice(0, 300) });
  const [last] = await ctx.store.lastSceneEvents(row.id, 1);
  if (last?.name === "error" && last.data === data) return;
  await ctx.store.addSceneEvent(row.id, {
    name: "error",
    user_id: user?.id ?? null,
    user_name: user?.name ?? null,
    data,
  });
}

/** How long an edit may be on its way: another sent sooner could reach Telegram before it. */
const settleMs = () => Math.min(EDIT_GAP_MS, sceneTiming.redrawDelayMs);

/** Draw what is owed, if nobody else is drawing it and Telegram allows it now. A failure leaves it owed. */
async function drawOwed(ctx: SceneContext, sceneId: number): Promise<boolean> {
  try {
    const now = Date.now();
    const row = await ctx.store.claimRedraw(sceneId, now, now - settleMs());
    if (!row) return false;
    // Whatever the messages are known to show: an edit may have landed out of its turn.
    return (await redraw(ctx, row, undefined, true)) !== "later";
  } catch (error) {
    console.error(
      JSON.stringify({ event: "scene_redraw_failed", scene: sceneId, error: String(error) }),
    );
    return false;
  }
}

/**
 * An edit held back: one of those waiting draws, a little later. If Telegram
 * asked for quiet, it waits that out when it is short; a longer quiet is left
 * to the next event or press, or the daily run.
 */
function later(ctx: SceneContext, sceneId: number): void {
  const work = (async () => {
    let wait = sceneTiming.redrawDelayMs;
    for (let tries = 0; tries < 3; tries++) {
      await sleep(wait);
      if (await drawOwed(ctx, sceneId)) return;
      const row = await ctx.store.getScene(sceneId);
      if (!row?.dirty) return;
      const quiet = row.quiet_until - Date.now();
      if (quiet > QUIET_WAIT_MS) return;
      wait = Math.max(0, quiet, row.edited_at + settleMs() - Date.now()) + 50;
    }
  })().catch((error: unknown) =>
    console.error(
      JSON.stringify({ event: "scene_redraw_failed", scene: sceneId, error: String(error) }),
    ),
  );
  if (ctx.defer) ctx.defer(work);
}

/** An ended scene's owed drawing: now, or a little later when an edit may still be on its way. */
async function drawLast(ctx: SceneContext, sceneId: number): Promise<void> {
  if (!(await drawOwed(ctx, sceneId))) later(ctx, sceneId);
}

/** How many ended scenes one revoke or stop-all redraws; the daily run takes the rest. */
const ENDED_DRAWS = 10;

/**
 * Access went (a revoke, leaving the group, letting a guest chat go), or the
 * user stopped them all: the store ended the owner's scenes there (or
 * everywhere), and their buttons come off now, after the reply. What
 * Telegram keeps quiet, a failure here, or more than a few scenes is left to
 * the daily run.
 */
async function drawEnded(ctx: SceneContext, chatId?: number): Promise<void> {
  const work = (async () => {
    for (const scene of await ctx.store.undrawnScenesOf(ENDED_DRAWS, chatId)) {
      await drawLast(ctx, scene);
    }
  })().catch((error: unknown) =>
    console.error(JSON.stringify({ event: "scene_end_draw_failed", error: String(error) })),
  );
  if (ctx.defer) ctx.defer(work);
  else await work;
}

/**
 * Disconnect a group: the bot leaves it and the scenes there end with it. The
 * messages stay until retention runs out; the daily run then drops the rest.
 */
export async function revokeAccess(ctx: SceneContext, chatId: number): Promise<boolean> {
  // Marked before leaving: the webhook's "the bot left" must find it, or it would forget the history.
  const left = await ctx.store.leaveGrant(chatId);
  // Leaving can fail (the bot was removed meanwhile): the grant has ended all the same.
  await ctx.api.call("leaveChat", { chat_id: chatId }).catch(() => undefined);
  await drawEnded(ctx, chatId);
  return left;
}

/**
 * The user lets a chat go. In a chat the bot is not in, their scenes end with
 * the claim, and lose their buttons now, as on a revoke.
 */
export async function releaseChat(ctx: SceneContext, chatId: number): Promise<void> {
  await ctx.store.releaseClaudeChat(chatId);
  if (isGuestKey(chatId)) await drawEnded(ctx, chatId);
}

/** The user's panic button: every scene of theirs ends, in every chat. How many did. */
export async function stopAllScenes(ctx: SceneContext): Promise<number> {
  const stopped = await ctx.store.finishScenesOf();
  if (stopped) await drawEnded(ctx);
  return stopped;
}

/** Sign out every assistant of the user. Their scenes go on: they need no assistant. */
export async function signOutAll(ctx: SceneContext): Promise<void> {
  await ctx.store.bumpTokenVersion();
}

/** For the daily run: draw a scene whose last drawing is still owed. */
export async function drawUndrawn(ctx: SceneContext, sceneId: number): Promise<void> {
  await drawOwed(ctx, sceneId);
}

/**
 * How a redraw went: every message drawn; `later` when Telegram asked to wait;
 * `gone` when the main message was deleted; `refused` when one was not taken.
 */
type Redrawn = "drawn" | "later" | "gone" | "refused";

/**
 * Edits can take longer than the gap between them, and then land in any order. So whoever sent some
 * looks, once Telegram has answered, whether others followed: if the scene has moved on, or a new
 * definition is being drawn, its messages may show `row`'s old screen and are drawn again.
 */
async function reconcile(ctx: SceneContext, row: SceneRow): Promise<void> {
  const current = await ctx.store.getScene(row.id);
  if (!current || current.edited_at === row.edited_at) return;
  const same = (["def", "state", "view", "status"] as const).every(
    (key) => current[key] === row[key],
  );
  const held = current.dirty === 1 && current.quiet_until > Date.now();
  if (same && !held) return;
  await ctx.store.oweRedraw(row.id, Date.now());
  later(ctx, row.id);
}

/** Draw the scene (see `draw`), and again if that may have undone a later drawing. */
async function redraw(
  ctx: SceneContext,
  row: SceneRow,
  drawn?: Map<string, Rendered>,
  always = false,
): Promise<Redrawn> {
  const outcome = await draw(ctx, row, drawn, always);
  await reconcile(ctx, row);
  return outcome;
}

const EDIT_GONE = /message to edit not found|message can't be edited/i;
const NOT_MODIFIED = /message is not modified/i;

/** Telegram's verdict on the screen itself: not a wait, an outage, or a message gone or up to date. */
const screenRefused = (error: unknown): error is TelegramError =>
  error instanceof TelegramError &&
  !error.unconfirmed &&
  error.code !== 429 &&
  !EDIT_GONE.test(error.description) &&
  !NOT_MODIFIED.test(error.description);

/**
 * Bring every live message of the scene up to its state, editing only those
 * whose text or buttons changed since they were last drawn. A finished scene
 * loses its buttons. `drawn`: the screens, when the caller rendered them already.
 * `always`: edit even what looks the same, as plain text does in another format.
 */
async function draw(
  ctx: SceneContext,
  row: SceneRow,
  drawn?: Map<string, Rendered>,
  always = false,
): Promise<Redrawn> {
  const owner = await ownerOf(ctx, row);
  const { messages } = loaded(row);
  let finished = row.status !== "active";
  let gone = false;
  const chat = chatRef(row);
  let current = drawn;
  if (!current) {
    try {
      current = screens(row, owner);
    } catch {
      // An ended scene loses its buttons all the same.
      if (!finished) return "refused";
      current = new Map<string, Rendered>();
    }
  }
  let refused = false;
  for (const [index, message] of messages.entries()) {
    const rendered = current.get(viewOf(row, messages, index));
    if (!rendered && !finished) continue;
    const buttons = finished || !rendered ? null : storedButtons(rendered.rows, row.id);
    // A guest call's message is not among the bot's: it is edited, and Telegram says if nothing changed.
    const stored = row.inline_id ? null : await ctx.store.getMessage(chat, message.id);
    if (!always && stored && stored.text === rendered?.plain && stored.buttons === buttons)
      continue;
    const target = row.inline_id
      ? { inline_message_id: row.inline_id }
      : { chat_id: row.chat_id, message_id: message.id };
    let text = rendered?.plain;
    try {
      try {
        if (rendered) {
          await ctx.api.call("editMessageText", {
            ...target,
            ...body(rendered),
            reply_markup: finished ? { inline_keyboard: [] } : keyboard(rendered.rows, row.id),
          });
        }
      } catch (error) {
        if (!finished || !screenRefused(error)) throw error;
        await recordError(ctx, row, null, "edit", error.description);
        // Something else replaced the message before the refusal came: its buttons are not the scene's.
        if ((await ctx.store.getScene(row.id))?.messages === "[]") break;
        text = undefined;
      }
      // An ended scene whose last screen cannot be shown loses its buttons alone.
      if (text === undefined) {
        await ctx.api.call("editMessageReplyMarkup", {
          ...target,
          reply_markup: { inline_keyboard: [] },
        });
      }
    } catch (error) {
      if (!(error instanceof TelegramError) || error.unconfirmed) {
        // No answer, or not the Bot API's: the edit stays owed, and what the message shows now is unknown, so that the
        // next drawing does not take it for drawn.
        if (!row.inline_id) await ctx.store.updateOutgoing(chat, message.id, UNKNOWN);
        await ctx.store.markSceneDrawn(row.id, { dirty: 1 });
        throw error;
      }
      if (error.code === 429) {
        // Everything is committed; the scene stays quiet and the edit is owed.
        await ctx.store.markSceneDrawn(row.id, {
          dirty: 1,
          quiet_until: Date.now() + (error.retryAfter ?? 30) * 1000,
        });
        return refused ? "refused" : "later";
      }
      if (EDIT_GONE.test(error.description)) {
        if (index === 0) {
          // The main message is gone: the scene is over, and its other messages lose their buttons.
          await ctx.store.finishScene(row.id);
          finished = gone = true;
          continue;
        }
        // Another live message is gone: it leaves the list, and its slot is free.
        await ctx.store.dropLiveMessage(row.id, message.id);
        await ctx.store.unlinkScene("message", `${row.chat_id}:${message.id}`);
        continue;
      }
      if (!NOT_MODIFIED.test(error.description)) {
        await recordError(ctx, row, null, "edit", error.description);
        refused = true;
        continue;
      }
    }
    if (!row.inline_id) {
      await ctx.store.updateOutgoing(chat, message.id, { text, buttons });
    }
  }
  if (gone) return "gone";
  return refused ? "refused" : "drawn";
}

const chatRef = (row: SceneRow) => ({ account_id: BOT_ACCOUNT, chat_id: row.chat_id });

/** What a state field holds, as far as rules written for one kind fail on another. */
function kindOf(value: Value): string {
  if (value === null) return "null";
  return Array.isArray(value) ? "list" : typeof value;
}

function askedToWait(until: number): string {
  const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
  return `The scene's message cannot be edited yet: the scene is as it was. Try again in ${seconds} s.`;
}

/** A new definition, as update_scene takes it; `fields` sets some of the state. */
interface Redefinition {
  compiled: Compiled;
  source: unknown;
  state: Record<string, Value>;
  fields: Record<string, Value>;
  session: string | null;
}

/** The scene as the new definition has it, with its screens; or why it does not fit. */
async function redefined(
  ctx: SceneContext,
  row: SceneRow,
  { compiled, source, state: initial, fields, session }: Redefinition,
): Promise<{ patch: ScenePatch; drawn: Map<string, Rendered> } | { refused: string }> {
  const { state } = loaded(row);
  const next: Record<string, Value> = { ...initial, ...fields };
  const unknown = Object.keys(fields).find((key) => !Object.hasOwn(initial, key));
  if (unknown) return { refused: `"${unknown}" is not a field of the new definition's state.` };
  for (const [key, fresh] of Object.entries(initial)) {
    const becomes = kindOf(fresh);
    if (Object.hasOwn(fields, key)) {
      const given = kindOf(fields[key]);
      if (given === becomes || becomes === "null") continue;
      return {
        refused: `state.${key} is a ${given}; the new definition starts it as a ${becomes}.`,
      };
    }
    if (!Object.hasOwn(state, key)) continue;
    const was = kindOf(state[key]);
    // A null where the new definition counts on a value would break its rules; a value may fill a null.
    if (was !== becomes && becomes !== "null") {
      return {
        refused:
          `state.${key} holds a ${was} in the running scene and a ${becomes} in the new definition: ` +
          "pass its new value in state.",
      };
    }
    next[key] = state[key];
  }
  const size = new TextEncoder().encode(JSON.stringify(next)).byteLength;
  if (size > 8192) return { refused: `The state would be ${size} bytes; it holds 8192.` };
  const patch: ScenePatch = {
    title: compiled.title,
    brief: compiled.brief,
    def: JSON.stringify(compiled),
    source: JSON.stringify(source),
    state: JSON.stringify(next),
    // A screen the new definition lacks gives way to the main one.
    view: Object.hasOwn(compiled.views, row.view) ? row.view : "main",
    session_id: session,
    ...(row.session_id === session ? {} : { others_session_id: null, agent: null }),
  };
  try {
    return { patch, drawn: screens({ ...row, ...patch }, await ownerOf(ctx, row)) };
  } catch (error) {
    if (error instanceof LangError) {
      return { refused: `The scene could not draw that state: ${error.message}` };
    }
    throw error;
  }
}

/**
 * The scene's owner replaces its definition (update_scene): text, buttons and
 * rules, in place — the same message, the same id. Fields of the state the
 * scene has already keep their values. The scene is then the session's that
 * wrote it: another session is not woken with a note it did not write.
 *
 * The new screen is drawn first and the definition written only once Telegram
 * took it, so a refusal leaves nothing to undo. Meanwhile the scene is held:
 * events go on under the old rules, but every other drawing waits.
 */
export async function redefineScene(
  ctx: SceneContext,
  sceneId: number,
  change: Redefinition,
): Promise<{ done: true } | { refused: string }> {
  const over = { refused: "The scene is over." };
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const row = await ctx.store.getScene(sceneId);
    if (!row || row.status !== "active") return over;
    const first = await redefined(ctx, row, change);
    if ("refused" in first) return first;
    const now = Date.now();
    if (now < row.quiet_until) return { refused: askedToWait(row.quiet_until) };
    const hold = now + sceneTiming.holdMs;
    // Owed until it is settled: an isolate that dies in between leaves the old screen to be drawn again.
    const held: ScenePatch = { quiet_until: hold, edited_at: now, dirty: 1 };
    if (!(await ctx.store.commitScene(row.id, row.version, held))) continue;
    // An edit sent just before the hold may still be on its way, and would land over the new screen.
    if (now - row.edited_at < EDIT_GAP_MS) await sleep(settleMs());
    let outcome: Redrawn | "unconfirmed" = "drawn";
    let refused = "The scene kept changing under the update; the scene is as it was. Try again.";
    let at: SceneRow = { ...row, ...held, version: row.version + 1 };
    let next = first;
    for (let pass = 0; pass < ATTEMPTS; pass++) {
      try {
        outcome = await draw(ctx, { ...at, ...next.patch }, next.drawn, true);
      } catch (error) {
        console.error(
          JSON.stringify({ event: "scene_redraw_failed", scene: row.id, error: String(error) }),
        );
        outcome = "unconfirmed";
      }
      if (outcome === "gone") {
        // Its other messages took the new screen: they get the scene's own last one.
        await ctx.store.releaseScene(row.id, hold);
        later(ctx, row.id);
        return { refused: "The scene's message was deleted: the scene is over." };
      }
      if (outcome !== "drawn") break;
      const current = await ctx.store.getScene(row.id);
      if (current?.status !== "active") {
        refused = over.refused;
        break;
      }
      // The hold ran out, and something else may have drawn since.
      if (current.quiet_until !== hold || Date.now() >= hold) break;
      if (current.version === at.version && current.messages === at.messages) {
        const settled: ScenePatch = {
          ...next.patch,
          edited_at: Date.now(),
          quiet_until: 0,
          dirty: 0,
        };
        if (await ctx.store.commitScene(row.id, at.version, settled)) return { done: true };
      }
      // Used meanwhile: Telegram has to take the screen of what it holds now, too.
      at = (await ctx.store.getScene(row.id)) ?? current;
      const fit = await redefined(ctx, at, change);
      if ("refused" in fit) {
        refused = fit.refused;
        break;
      }
      next = fit;
    }
    // Messages that took the new screen get the old one again, even if only the format differs.
    if (!at.inline_id) {
      for (const message of loaded(at).messages) {
        await ctx.store.updateOutgoing(chatRef(at), message.id, UNKNOWN);
      }
    }
    await ctx.store.releaseScene(row.id, hold);
    later(ctx, row.id);
    if (outcome === "refused") {
      refused = "Telegram refused the new screen (get_scene shows why): the scene is as it was.";
    } else if (outcome === "unconfirmed") {
      refused = "Telegram could not be reached: the scene is as it was. Try again.";
    } else if (outcome === "later") {
      refused = askedToWait((await ctx.store.getScene(row.id))?.quiet_until ?? now);
    }
    return { refused };
  }
  return { refused: "The scene kept changing under the update; try again." };
}

/**
 * The owner's session changes the state itself (update_scene): the fields
 * given replace those of the state. Null when it is done; otherwise why
 * the change was refused. It keeps to the edits' pace like any event.
 */
export async function mergeState(
  ctx: SceneContext,
  sceneId: number,
  fields: Record<string, Value>,
): Promise<string | null> {
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    const row = await ctx.store.getScene(sceneId);
    if (!row || row.status !== "active") return "The scene is over.";
    const { state } = loaded(row);
    const unknown = Object.keys(fields).find((key) => !Object.hasOwn(state, key));
    if (unknown) return `"${unknown}" is not a field of the scene's state.`;
    const next = { ...state, ...fields };
    const size = new TextEncoder().encode(JSON.stringify(next)).byteLength;
    if (size > 8192) return `The state would be ${size} bytes; it holds 8192.`;
    const changed: SceneRow = { ...row, state: JSON.stringify(next) };
    let drawn: Map<string, Rendered>;
    try {
      drawn = screens(changed, await ownerOf(ctx, row));
    } catch (error) {
      if (error instanceof LangError) {
        return `The scene could not draw that state: ${error.message}`;
      }
      throw error;
    }
    const now = Date.now();
    const drawNow = now - row.edited_at >= EDIT_GAP_MS && now >= row.quiet_until;
    const patch: ScenePatch = {
      state: changed.state,
      ...(drawNow ? { edited_at: now, quiet_until: 0 } : { dirty: 1 }),
    };
    if (!(await ctx.store.commitScene(row.id, row.version, patch))) continue;
    if (!drawNow) {
      later(ctx, row.id);
      return null;
    }
    try {
      const next = { ...changed, ...patch, version: row.version + 1 };
      if ((await redraw(ctx, next, drawn)) === "later") later(ctx, row.id);
    } catch (error) {
      // The state is written: only its drawing failed, and that is owed.
      console.error(
        JSON.stringify({ event: "scene_redraw_failed", scene: row.id, error: String(error) }),
      );
      later(ctx, row.id);
    }
    return null;
  }
  return "The scene kept changing under the update; try again.";
}

/** End the scene: no more events, and its messages lose their buttons (once Telegram allows). */
export async function endScene(ctx: SceneContext, sceneId: number): Promise<boolean> {
  const row = await ctx.store.getScene(sceneId);
  if (!row || row.status !== "active") return false;
  await ctx.store.finishScene(sceneId, true);
  // Drawn from the row as it is now: a press may have been counted since it was read.
  await drawLast(ctx, sceneId);
  return true;
}

/** The text of a message, as a reply event carries it. */
const REPLY_LENGTH = 256;

/**
 * A message that replies to a scene's message: the scene's `reply` event. A
 * rule that takes it is the whole answer (no session starts); a rule that
 * refuses in its own words gets 👎 on the reply. Anything else — no rule took
 * it, the scene is over, too fast, a failure — is not the scene's: the
 * message goes its usual way, and may well be for Claude.
 */
export async function sceneReply(ctx: BotContext, message: Message): Promise<boolean> {
  const target = message.reply_to_message;
  const text = message.text ?? message.caption;
  if (!target || target.from?.id !== ctx.bot.id || !message.from || message.from.is_bot || !text) {
    return false;
  }
  const link = await ctx.store.sceneByLink("message", `${message.chat.id}:${target.message_id}`);
  if (!link) return false;
  const answer = await applyEvent(
    ctx,
    link.scene_id,
    {
      on: "reply",
      user: actorOf(message.from),
      event: { text: Array.from(text).slice(0, REPLY_LENGTH).join("") },
    },
    undefined,
    message.from.language_code,
  );
  if (!answer.applied && !answer.said) return false;
  if (answer.said) {
    await ctx.api
      .call("setMessageReaction", {
        chat_id: message.chat.id,
        message_id: message.message_id,
        reaction: [{ type: "emoji", emoji: "👎" }],
      })
      .catch(() => undefined);
  }
  return true;
}

/** A reaction on a scene's message: its `reaction` event. Nothing to answer. */
export async function sceneReaction(
  ctx: BotContext,
  chatId: number,
  messageId: number,
  user: User,
  emoji: string,
): Promise<void> {
  const link = await ctx.store.sceneByLink("message", `${chatId}:${messageId}`);
  if (!link) return;
  await applyEvent(ctx, link.scene_id, { on: "reaction", user: actorOf(user), event: { emoji } });
}

/** A vote in a scene's poll; anonymous votes name nobody and count for nothing. */
export async function sceneVote(ctx: BotContext, answer: PollAnswer): Promise<void> {
  if (!answer.user) return;
  const link = await ctx.store.sceneByLink("poll", answer.poll_id);
  if (!link) return;
  const user = actorOf(answer.user);
  const result = await applyEvent(ctx, link.scene_id, {
    on: "vote",
    user,
    event: { options: answer.option_ids },
  });
  // Nobody sees the answer to a vote: one the scene dropped is kept for the session instead.
  if (result.lost) {
    const row = await ctx.store.getScene(link.scene_id);
    if (row) {
      await recordError(ctx, row, user, "vote", `the vote was lost: ${result.lost}`);
    }
  }
}

/** New totals of a scene's poll. */
export async function scenePoll(ctx: BotContext, poll: Poll): Promise<void> {
  const link = await ctx.store.sceneByLink("poll", poll.id);
  if (!link) return;
  await applyEvent(ctx, link.scene_id, {
    on: "poll",
    user: TELEGRAM,
    event: {
      total: poll.total_voter_count,
      counts: poll.options.map((option) => option.voter_count),
      closed: poll.is_closed,
    },
  });
}

/** Who stands behind an event no person caused, such as new poll totals. */
const TELEGRAM: Actor = { id: 0, name: "Telegram" };
