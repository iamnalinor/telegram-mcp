/**
 * The bot's menu in the private chat: one message whose inline buttons swap
 * the screen in place. `callback_data` is `m:<screen>` or `m:<screen>:<chat id>`:
 *
 *   m:main        who answers, and the way to everything else
 *   m:groups      💬 Chats: groups and guest chats, a button each (m:groups:<page>),
 *                 how to connect more
 *   m:personal    personal chats: whether they are connected, what the assistant may do
 *   m:g:<id>      one group: what the assistant sees there, its settings
 *   m:rv:<id>     leave and disconnect that group: asks first; m:rvy:<id> does it
 *   m:sa          what to do when someone else adds the bot to a group: tell the
 *                 owner, or leave silently (a switch at the foot of m:groups)
 *   m:mem         memory: the chats that have one, and the general rules (id 0)
 *   m:mv:<id>     one chat's memory (sent as a file when long)
 *   m:md:<id>     delete it: asks first; m:mdy:<id> does it
 *   m:mwipe       erase all memory: asks first; m:mwipey does it
 *   m:si          sign-ins, a sign-out button each
 *   m:sx:<id>     sign that one out
 *   m:out         sign out everywhere: asks first
 *   m:outyes      …and does it
 *   m:help        how it works, retention, commands, the user's Telegram ID
 *   m:as          the assistant: which provider answers, a screen for each, and
 *                 whether it answers in the private chat (m:dm toggles it);
 *                 m:ap:<kind> makes that one answer, or opens its setup
 *   m:oa          OpenAI: how to send the key, or once sent the models and a test;
 *                 m:oawh shows the webhook's URL and whether its secret is set,
 *                 m:oam:<chat|task> picks a model and m:oan:<chat|task>:<n> sets it,
 *                 m:oatest starts a test session,
 *                 m:oadel removes the key (asks first; m:oadely does it)
 *   m:cx          Codex: how to connect it, or once connected its state, the model,
 *                 a test; m:cxsetup the steps again, m:cxnew sends the install
 *                 command (a new relay token), m:cxs the sandbox and
 *                 m:cxs:<policy> sets it, m:cxw asks for the working directory
 *                 (see `takeLimitAnswer`), m:cxm picks a model and m:cxn:<n|d> sets
 *                 it, m:cxtest starts a test session, m:cxdel removes the settings
 *                 (asks first; m:cxdely does it)
 *   m:cl          Claude: how to set the routine up, or once set its state
 *   m:clh         the setup steps again; m:clp sends the routine's prompt
 *   m:cltest      starts the routine once, as a check
 *   m:cldel       remove the routine: asks first; m:cldely does it
 *   m:rl          the relay that carries messages to sessions; m:rlnew sends a new
 *                 install command (new token), m:rloff turns it off; with a relay in
 *                 place m:rlnew and m:cxnew ask first, m:rlnewy and m:cxnewy do it
 *   m:gc:<id>     Claude in that group: on (taking it over from a holder who left) or off
 *   m:go:<id>     other members too: asks first; m:goy:<id> turns it on
 *   m:gl:<id>     their hourly limit: a picker; m:gn:<id>:<n> sets it, m:gk:<id> asks
 *                 for a number typed as a reply (see `takeLimitAnswer`)
 *   m:gs:<id>     the log of starts there
 *   m:scn         scenes: the user's running scenes everywhere (m:scn:<page> a page at
 *                 a time), and their saved ones; m:scx stops them all (asks first;
 *                 m:scxy does it)
 *   m:sl:<page>   saved scenes, the most recently used first, a page at a time
 *   m:st:<id>:<page>  one saved scene, from that page of the list;
 *                 m:sgo:<id>:<version>:<uses>:<page> starts it in the private chat, as
 *                 the user's own with no session, if it is still as the card showed it;
 *                 m:sdel:<id>:<page> deletes it (asks first; m:sdely:<id>:<page> does it)
 *   m:rgo:<game>:<last>  a ready-made game (src/scenes/games.ts), from m:scn: starts
 *                 it in the private chat, as the user's own, if their newest scene is
 *                 still <last> (a second tap starts none)
 *   m:sc:<chat>   the user's running scenes in a chat (a group, or their private chat)
 *   m:sv:<id>     one scene; m:sw / m:swn / m:swk its wakes an hour as for a limit,
 *                 m:ss stops it
 *   m:q:<n>       a guest chat, where the bot was called without being a member; m:qo / m:qoy / m:ql / m:qn / m:qk / m:qs as for a group,
 *                 m:qx lets it go
 *
 * Screens that are gone (m:add, m:gq, m:rg, m:clset, m:oaset, and
 * m:cldm / m:oadm / m:cxdm for m:dm) still work from old messages: each opens what
 * took its place.
 *
 * Every press is checked again: anyone can send any callback_data.
 */

import { rightsOf, shownRights } from "../access";
import { nowSeconds } from "../crypto";
import { formatTime } from "../format";
import { isOwner, ownerConnected } from "../context";
import {
  CODEX_DEFAULTS,
  loadCodex,
  saveCodex,
  SANDBOX_POLICIES,
  workdirOf,
  type CodexConfig,
} from "../agents/codex";
import { MODEL_FAMILIES, pickFamily } from "../agents/models";
import { cleanupRetiredOpenAI, loadOpenAI, saveOpenAI } from "../agents/openai";
import { codexRelayState, relaySandboxes, relayState, relayToken, tokenHash } from "../relay";
import { routinePrompt, tokenOf } from "../routine";
import { compile, DefinitionError, outline } from "../scenes/definition";
import { GAMES, type GameKey } from "../scenes/games";
import {
  GENERAL_CHAT,
  GUEST_BASE,
  isGuestKey,
  type ClaudeChat,
  type SceneRow,
  type SceneTemplateRow,
} from "../store";
import { memoryTitle } from "../tools/memory";
import { TelegramError } from "../telegram/api";
import type {
  CallbackQuery,
  InlineKeyboardButton,
  InlineKeyboardMarkup,
  Message,
  User,
} from "../telegram/types";
import { notOwnerText, type BotContext, type WebhookReply } from "./context";
import { fallBack } from "./fallback";
import { OPENAI_WEBHOOK_PATH } from "./openaiWebhook";
import { testCodex, testOpenAI, testRoutine } from "./routine";
import { scheduleMenuButton, scheduleScreen } from "./schedules";
import {
  ACTIVE_PER_CHAT,
  endScene,
  releaseChat,
  revokeAccess,
  signOutAll,
  startScene,
  StartTaken,
  stopAllScenes,
} from "./scenes";
import { escapeHtml, formatDate, sessionRef, texts } from "./texts";

export interface Screen {
  text: string;
  reply_markup: InlineKeyboardMarkup;
}

/** Red deletes, stops or disconnects; green starts or turns on; the rest have no colour. */
export const button = (
  text: string,
  screen: string,
  style?: "success" | "danger",
): InlineKeyboardButton => ({
  text,
  callback_data: `m:${screen}`,
  ...(style ? { style } : {}),
});

/** The link that opens Telegram's own group picker to add the bot. */
export function addToGroupUrl(ctx: BotContext): string {
  return `https://t.me/${ctx.bot.username}?startgroup=connect`;
}

export async function mainScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  if (!ownerConnected(ctx)) {
    return {
      text: `${t.menuIntro(user.id)}\n\n${t.menuNotConnected}`,
      reply_markup: { inline_keyboard: [[button(t.buttonHelp, "help")]] },
    };
  }
  const kind = await activeProvider(ctx);
  const active = kind && PROVIDER_NAMES[kind];
  const here = (await ctx.store.getClaudeChat(user.id)) !== null;
  return {
    text: t.menuMain({ active, here }),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonAssistant(active), "as")],
        [button(t.buttonGroups, "groups"), scheduleMenuButton(user.language_code)],
        [button(t.buttonMemory, "mem"), button(t.buttonScenesHub, "scn")],
        [button(t.buttonSignIns, "si"), button(t.buttonHelp, "help")],
      ],
    },
  };
}

/** Groups and guest chats in 💬 Chats a page. */
const CHATS_PAGE = 10;

/** 💬 Chats: where the assistant sees messages or answers, and how to connect more. */
export async function groupsScreen(ctx: BotContext, user: User, page = 0): Promise<Screen> {
  const t = texts(user.language_code);
  const leave = (await ctx.store.getOwner())?.stranger_adds === "leave";
  const grants = await ctx.store.listGrants();
  const claude = await ctx.store.claudeChatsOf();
  const personal = (await ctx.store.getBusinessConnection())?.enabled === 1;
  // 🤖 Claude answers there for this user; ⚠️ for the other members too; 👻 the bot is no member.
  const mark = (chatId: number) =>
    claude.has(chatId) ? (claude.get(chatId) ? "🤖⚠️ " : "🤖 ") : "";
  const chats = [
    ...grants.map((grant) =>
      button(
        mark(grant.chat_id) + label(grant.title ?? String(grant.chat_id)),
        `g:${grant.chat_id}`,
      ),
    ),
    ...(await ctx.store.guestChatsOf()).map((chat) =>
      button(`👻${chat.others ? "⚠️" : ""} ${label(chat.title ?? `#${chat.id}`)}`, `q:${chat.id}`),
    ),
  ];
  const last = Math.max(0, Math.ceil(chats.length / CHATS_PAGE) - 1);
  const at = Math.min(page, last);
  return {
    text: t.chatsScreen({
      bot: ctx.bot.username,
      any: chats.length > 0,
      page: at,
      pages: last + 1,
    }),
    reply_markup: {
      inline_keyboard: [
        ...chats.slice(at * CHATS_PAGE, (at + 1) * CHATS_PAGE).map((chat) => [chat]),
        ...pager(at, last, (n) => `groups:${n}`),
        [{ text: t.buttonAddToGroup, url: addToGroupUrl(ctx) }],
        [button(t.buttonPersonal(personal), "personal")],
        [button(t.strangerToggle(leave), "sa")],
        [button(t.buttonBack, "main")],
      ],
    },
  };
}

/** 🔗 Personal chats (Telegram Business): what the assistant may do there, or how to connect them. */
async function personalScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const connection = await ctx.store.getBusinessConnection();
  const rights = connection?.enabled === 1 ? shownRights(rightsOf(connection)) : null;
  return {
    text: t.personalScreen(rights),
    reply_markup: { inline_keyboard: [[button(t.buttonBack, "groups")]] },
  };
}

/** The title of a chat whose memory the user may see, or null when it is not theirs. */
async function memoryChatTitle(
  ctx: BotContext,
  user: User,
  chatId: number,
): Promise<string | null> {
  const t = texts(user.language_code);
  if (chatId === user.id) return t.memoryOfMe;
  if (chatId === GENERAL_CHAT) return t.memoryGeneral;
  const grant = (await ctx.store.listGrants(true)).find((g) => g.chat_id === chatId);
  return grant ? memoryTitle({ kind: "group", title: grant.title }, t.memoryOfMe) : null;
}

async function memoryListScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const docs = await ctx.store.listMemory();
  const priority = (chatId: number) => {
    if (chatId === GENERAL_CHAT) return 0;
    if (chatId === user.id) return 1;
    return 2;
  };
  docs.sort((a, b) => priority(a.chat_id) - priority(b.chat_id));
  const titled = await Promise.all(
    docs.map(async (doc) => ({ ...doc, title: await memoryChatTitle(ctx, user, doc.chat_id) })),
  );
  const shown = titled.filter((doc) => doc.title !== null);
  return {
    text: t.memoryListScreen(shown.length > 0),
    reply_markup: {
      inline_keyboard: [
        ...shown.map((doc) => [
          button(Array.from(doc.title!).slice(0, 60).join(""), `mv:${doc.chat_id}`),
        ]),
        ...(shown.length ? [[button(t.buttonWipe, "mwipe", "danger")]] : []),
        [button(t.buttonBack, "main")],
      ],
    },
  };
}

/** Memory whose screen would be longer than this goes as a file: a message holds 4096. */
const MEMORY_INLINE = 3900;

async function memoryScreen(
  ctx: BotContext,
  user: User,
  chatId: number,
  title: string,
): Promise<Screen> {
  const t = texts(user.language_code);
  const doc = await ctx.store.getMemory(chatId);
  const back = [button(t.buttonBack, "mem")];
  if (!doc) return { text: t.memoryNone(title), reply_markup: { inline_keyboard: [back] } };
  let shown = t.memoryDoc({ chat: title, content: doc.content });
  if (shown.length > MEMORY_INLINE) {
    await ctx.api.upload(
      "sendDocument",
      { chat_id: user.id, disable_notification: true },
      "document",
      new Blob([doc.content], { type: "text/markdown" }),
      `memory-${chatId}.md`,
    );
    shown = t.memoryAsFile(title);
  }
  return {
    text: shown,
    reply_markup: { inline_keyboard: [[button(t.buttonDelete, `md:${chatId}`, "danger")], back] },
  };
}

async function signInsScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const signIns = await ctx.store.listSignIns();
  const name = (client: string | null) => client ?? t.unknownClient;
  const lines = signIns.map((row) =>
    t.signInLine({
      client: name(row.client_name),
      since: row.created_at ? formatDate(row.created_at) : null,
      seen: formatDate(row.rotated_at),
    }),
  );
  return {
    text: t.signInsScreen(lines),
    reply_markup: {
      inline_keyboard: [
        ...signIns.map((row) => [
          button(
            Array.from(t.signOutButton(name(row.client_name)))
              .slice(0, 60)
              .join(""),
            `sx:${row.id}`,
            "danger",
          ),
        ]),
        ...(signIns.length ? [[button(t.buttonSignOutAll, "out", "danger")]] : []),
        [button(t.buttonBack, "main")],
      ],
    },
  };
}

/** The routine's prompt, in one block to tap and copy: it is kept short enough for one message. */
async function sendPrompt(ctx: BotContext, user: User, intro: string): Promise<void> {
  await ctx.api.call("sendMessage", {
    chat_id: user.id,
    text: `${intro}\n<pre>${escapeHtml(routinePrompt(user.username ?? null))}</pre>`,
    parse_mode: "HTML",
  });
}

/** Whether the routine is set, and whether its token still opens. */
async function routineState(ctx: BotContext, userId: number) {
  const row = await ctx.store.getRoutine();
  const state: "none" | "set" | "broken" = !row
    ? "none"
    : (await tokenOf(ctx.config.secretKey, row, userId)) === null
      ? "broken"
      : "set";
  return { row, state };
}

const PROVIDER_NAMES = { claude: "Claude", codex: "Codex", openai: "OpenAI" } as const;
type Kind = keyof typeof PROVIDER_NAMES;
const SCREENS: Record<Kind, string> = { claude: "cl", codex: "cx", openai: "oa" };

/** The provider chosen to answer, or null. */
async function activeProvider(ctx: BotContext): Promise<Kind | null> {
  const chosen = (await ctx.store.getOwner())?.active_provider;
  return chosen && Object.hasOwn(PROVIDER_NAMES, chosen) ? (chosen as Kind) : null;
}

/** Codex's settings, where a relay running it stands in for settings never saved. */
async function codexState(ctx: BotContext, userId: number): Promise<"none" | "set" | "broken"> {
  const config = await loadCodex(ctx.store, ctx.config.secretKey, userId);
  if (typeof config !== "string") return "set";
  if (config === "broken") return "broken";
  return codexRelayState(await ctx.store.getRelay()) === "online" ? "set" : "none";
}

/** "Use …" on the screen of a provider that is set up but does not answer. */
function useRow(user: User, kind: Kind, active: Kind | null) {
  const t = texts(user.language_code);
  return kind === active ? [] : [[button(t.buttonUse(PROVIDER_NAMES[kind]), `ap:${kind}`)]];
}

/** Which provider answers, if one was chosen, and a way into each one's own screen; peers, by name. */
async function assistantScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const active = await activeProvider(ctx);
  const openai = await loadOpenAI(ctx.store, ctx.config.secretKey, user.id);
  const states = {
    claude: (await routineState(ctx, user.id)).state,
    openai: typeof openai === "string" ? openai : ("set" as const),
    codex: await codexState(ctx, user.id),
  };
  const row = (kind: Kind) => {
    const name = PROVIDER_NAMES[kind];
    if (states[kind] === "none" && kind !== active)
      return [button(t.buttonSetUp(name), SCREENS[kind])];
    const settings = button(t.buttonSettings(name, kind === active), SCREENS[kind]);
    return kind === active || states[kind] !== "set"
      ? [settings]
      : [button(t.buttonUse(name), `ap:${kind}`), settings];
  };
  const here = (await ctx.store.getClaudeChat(user.id)) !== null;
  return {
    text: t.assistantScreen({ active, ...states }),
    reply_markup: {
      inline_keyboard: [
        ...(Object.keys(PROVIDER_NAMES) as Kind[]).map(row),
        ...((await ctx.store.hasAssistant()) ? [[button(t.claudeHere(here), "dm")]] : []),
        [button(t.buttonBack, "main")],
      ],
    },
  };
}

async function codexScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const config = await loadCodex(ctx.store, ctx.config.secretKey, user.id);
  const shown = typeof config === "string" ? CODEX_DEFAULTS : config;
  const relay = await ctx.store.getRelay();
  const state = codexRelayState(relay);
  // Nothing of Codex yet: how to connect it is the whole screen.
  if (config === "none" && state === "none") return codexSetupScreen(user, "as");
  return {
    text: t.codexScreen({
      state: typeof config === "string" ? config : "set",
      relay: state,
      seen: relay?.last_seen ? formatDate(relay.last_seen) : null,
      sandbox: shown.sandbox,
      workdir: shown.workdir,
      boxes: relaySandboxes(relay),
    }),
    reply_markup: {
      inline_keyboard: [
        ...(state === "online" ? useRow(user, "codex", await activeProvider(ctx)) : []),
        [button(t.buttonCodexModel(shown.model), "cxm")],
        [button(t.buttonSandboxMenu(shown.sandbox), "cxs"), button(t.buttonWorkdir, "cxw")],
        [
          button(t.buttonCodexSetup, "cxsetup"),
          ...(config === "none" ? [] : [button(t.buttonTestRoutine, "cxtest", "success")]),
        ],
        ...(config === "none" ? [] : [[button(t.buttonDeleteRoutine, "cxdel", "danger")]]),
        [button(t.buttonBack, "as")],
      ],
    },
  };
}

/** The steps that connect Codex; `back` is "as" while nothing is connected. */
function codexSetupScreen(user: User, back: "as" | "cx"): Screen {
  const t = texts(user.language_code);
  return {
    text: t.codexSetup,
    reply_markup: {
      inline_keyboard: [[button(t.buttonRelayInstall, "cxnew")], [button(t.buttonBack, back)]],
    },
  };
}

/** The user's Codex settings with one change, saved; defaults where none were saved yet. */
async function changeCodex(
  ctx: BotContext,
  user: User,
  change: Partial<CodexConfig>,
): Promise<void> {
  const config = await loadCodex(ctx.store, ctx.config.secretKey, user.id);
  const base = typeof config === "string" ? CODEX_DEFAULTS : config;
  await saveCodex(ctx.store, ctx.config.secretKey, user.id, { ...base, ...change });
}

async function openaiScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const config = await loadOpenAI(ctx.store, ctx.config.secretKey, user.id);
  const set = typeof config !== "string";
  const since = set ? await ctx.store.agentConfigSince("openai") : null;
  const transcribe = set && (await ctx.store.getOwner())?.openai_transcription === 1;
  return {
    text: t.openaiScreen({
      state: set ? "set" : config,
      since: since === null ? undefined : formatDate(since),
      hooked: set && !!config.webhookSecret,
    }),
    reply_markup: {
      inline_keyboard: [
        ...(set
          ? [
              ...useRow(user, "openai", await activeProvider(ctx)),
              [
                button(t.buttonChatModel(config.chatModel), "oam:chat"),
                button(t.buttonTaskModel(config.taskModel), "oam:task"),
              ],
              [button(t.buttonOpenAIAudio(transcribe), transcribe ? "oaudio:off" : "oaudio:on")],
              [button(t.buttonWebhook, "oawh"), button(t.buttonTestRoutine, "oatest", "success")],
            ]
          : [[{ text: t.buttonOpenAIKeys, url: "https://platform.openai.com/api-keys" }]]),
        ...(config !== "none" ? [[button(t.buttonDeleteRoutine, "oadel", "danger")]] : []),
        [button(t.buttonBack, "as")],
      ],
    },
  };
}

/** Pick the model for chat or for tasks; the current one ticked. */
function modelPicker(user: User, kind: "chat" | "task", current: string): Screen {
  const t = texts(user.language_code);
  return {
    text: t.modelPicker(kind),
    reply_markup: {
      inline_keyboard: [
        ...MODEL_FAMILIES.map((family) => [
          button(family === current ? `✓ ${family}` : family, `oan:${kind}:${family}`),
        ]),
        [button(t.buttonBack, "oa")],
      ],
    },
  };
}

/** Nothing left to start: Claude goes from every chat, as when the routine went. */
async function dropIfNoAssistant(ctx: BotContext): Promise<void> {
  if (!(await ctx.store.hasAssistant())) await ctx.store.dropClaudeChats();
}

async function routineScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const { row, state } = await routineState(ctx, user.id);
  if (!row || state !== "set") return guideScreen(user, state);
  let test = "";
  // A day on, the test says nothing new — and its answer may be purged with the messages.
  if (row.test_session && row.test_at && nowSeconds() - row.test_at < 86_400) {
    const answered = await ctx.store.sessionSpokeIn(user.id, row.test_session, row.test_at);
    const at = formatDate(row.test_at);
    test = `\n\n${answered ? t.testPassed(at) : t.testWaiting(at)}`;
  }
  return {
    text: t.routineScreen({ trigger: row.trigger_id, since: formatDate(row.updated_at) }) + test,
    reply_markup: {
      inline_keyboard: [
        ...useRow(user, "claude", await activeProvider(ctx)),
        [button(t.buttonRelay(relayState(await ctx.store.getRelay())), "rl")],
        [button(t.buttonGuide, "clh"), button(t.buttonTestRoutine, "cltest", "success")],
        [button(t.buttonDeleteRoutine, "cldel", "danger")],
        [button(t.buttonBack, "as")],
      ],
    },
  };
}

async function relayScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const row = await ctx.store.getRelay();
  return {
    text: t.relayScreen({
      state: relayState(row),
      seen: row?.last_seen ? formatDate(row.last_seen) : null,
    }),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonRelayInstall, "rlnew")],
        ...(row ? [[button(t.buttonRelayOff, "rloff", "danger")]] : []),
        [button(t.buttonBack, "cl")],
      ],
    },
  };
}

/** The steps that set the routine up: Claude's whole screen until one is set. */
function guideScreen(user: User, state: "none" | "set" | "broken"): Screen {
  const t = texts(user.language_code);
  return {
    text: t.routineGuide(state === "broken"),
    reply_markup: {
      inline_keyboard: [
        [
          { text: t.buttonOpenRoutines, url: "https://claude.ai/code/routines" },
          button(t.buttonSendPrompt, "clp"),
        ],
        ...(state === "broken" ? [[button(t.buttonDeleteRoutine, "cldel", "danger")]] : []),
        [button(t.buttonBack, state === "set" ? "cl" : "as")],
      ],
    },
  };
}

/** Hourly limits offered by a press; any other number from LIMIT_MIN to LIMIT_MAX is typed. */
const LIMIT_PRESETS = [5, 20, 50, 100];
const LIMIT_MIN = 1;
const LIMIT_MAX = 500;

/**
 * Pick an hourly limit: the presets (the current one ticked), a number of
 * one's own, or back. `set(n)` and `custom` are the screens those go to.
 */
function limitPicker(
  t: ReturnType<typeof texts>,
  subject: string,
  current: number,
  back: string,
  set: (n: number) => string,
  custom: string,
): Screen {
  return {
    text: t.limitPickerTitle(subject, current),
    reply_markup: {
      inline_keyboard: [
        LIMIT_PRESETS.map((n) => button(n === current ? `✓ ${n}` : String(n), set(n))),
        [button(t.limitPickerCustom, custom)],
        [button(t.buttonBack, back)],
      ],
    },
  };
}

/** A limit typed or pressed, if it is one the menu takes. */
function limitOf(raw: string): number | null {
  if (!/^\d{1,3}$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return n >= LIMIT_MIN && n <= LIMIT_MAX ? n : null;
}

/** Ask for a number as a reply; the answer comes back through `takeLimitAnswer`. */
async function askLimit(ctx: BotContext, user: User, target: string, subject: string) {
  const t = texts(user.language_code);
  const sent = await ctx.api.call<Message>("sendMessage", {
    chat_id: user.id,
    text: t.limitPrompt(subject),
    parse_mode: "HTML",
    reply_markup: { force_reply: true, input_field_placeholder: `${LIMIT_MIN}–${LIMIT_MAX}` },
  });
  await ctx.store.setLimitPrompt(target, sent.message_id);
}

async function groupScreen(
  ctx: BotContext,
  user: User,
  grant: { chat_id: number; title: string | null; visible_from: number },
): Promise<Screen> {
  const t = texts(user.language_code);
  const chatId = grant.chat_id;
  const claim = await ctx.store.getClaudeChat(chatId);
  const on = claim !== null;
  // With privacy mode on, a group where the bot is no admin shows it only mentions and replies.
  const blind = on && !ctx.bot.canReadAll && !(await ctx.store.getChat(chatId))?.bot_is_admin;
  const scenes = (await ctx.store.scenesOf(chatId)).length;
  return {
    text:
      t.groupScreen({
        title: grant.title ?? String(chatId),
        full: grant.visible_from === 0,
        since: formatDate(grant.visible_from),
      }) +
      t.groupClaude({
        on,
        others: on && claim.others === 1,
        limit: claim?.others_limit ?? 0,
      }) +
      (blind ? `\n${t.privacyHint}` : ""),
    reply_markup: {
      inline_keyboard: [
        [button(t.claudeToggle(on), `gc:${chatId}`)],
        ...(on ? [[button(t.othersToggle(claim.others === 1), `go:${chatId}`)]] : []),
        ...(on && claim.others === 1
          ? [[button(t.othersLimitButton(claim.others_limit), `gl:${chatId}`)]]
          : []),
        [
          ...(on ? [button(t.startsButton, `gs:${chatId}`)] : []),
          button(t.buttonChatMemory, `mv:${chatId}`),
        ],
        ...(scenes ? [[button(t.buttonScenes(scenes), `sc:${chatId}`)]] : []),
        [button(t.buttonRevoke, `rv:${chatId}`, "danger")],
        [button(t.buttonBack, "groups")],
      ],
    },
  };
}

const STARTS_SHOWN = 15;
const STARTS_MARK = {
  pending: "⏳",
  started: "▶️",
  relayed: "↪️",
  joined: "➕",
  failed: "⚠️",
} as const;

/** The holder's latest starts in a group: who, when, the first words, the session. */
async function startsScreen(
  ctx: BotContext,
  user: User,
  chatId: number,
  title: string,
  back = `g:${chatId}`,
): Promise<Screen> {
  const t = texts(user.language_code);
  const { fires, limited } = await ctx.store.firesIn(chatId, STARTS_SHOWN, nowSeconds() - 86_400);
  const lines = fires.map(
    (fire) =>
      `${STARTS_MARK[fire.status]} ${formatTime(fire.at).slice(5)} ${escapeHtml(fire.from_name ?? "?")}` +
      (fire.excerpt ? `: «${escapeHtml(fire.excerpt)}»` : "") +
      (fire.session_id ? ` — ${sessionRef(fire.session_id, t.startsSession)}` : ""),
  );
  return {
    text:
      (lines.length ? t.startsScreen(title, lines) : t.startsEmpty(title)) +
      (limited ? `\n\n${t.startsLimited(limited)}` : ""),
    reply_markup: { inline_keyboard: [[button(t.buttonBack, back)]] },
  };
}

/** Short enough for a button. */
function label(text: string, length = 50): string {
  const chars = Array.from(text);
  return chars.length > length ? `${chars.slice(0, length - 1).join("")}…` : text;
}

/** Where a chat's scenes are listed from: the group's screen, or 🎬 Scenes for the private chat. */
const chatBack = (user: User, chatId: number) => (chatId === user.id ? "scn" : `g:${chatId}`);

/** Where a scene's screen goes back to: its group's list, or 🎬 Scenes for any other chat. */
const sceneBack = (user: User, chatId: number) =>
  chatId === user.id || isGuestKey(chatId) ? "scn" : `sc:${chatId}`;

async function chatTitle(ctx: BotContext, user: User, chatId: number): Promise<string> {
  if (chatId === user.id) return texts(user.language_code).memoryOfMe;
  return (await ctx.store.getChat(chatId))?.title ?? String(chatId);
}

async function scenesScreen(ctx: BotContext, user: User, chatId: number): Promise<Screen> {
  const t = texts(user.language_code);
  const scenes = await ctx.store.scenesOf(chatId);
  return {
    text: t.scenesScreen(await chatTitle(ctx, user, chatId), scenes.length > 0),
    reply_markup: {
      inline_keyboard: [
        ...scenes.map((scene) => [button(`▶ ${label(scene.title)}`, `sv:${scene.id}`)]),
        [button(t.buttonBack, chatBack(user, chatId))],
      ],
    },
  };
}

async function sceneScreen(ctx: BotContext, user: User, scene: SceneRow): Promise<Screen> {
  const t = texts(user.language_code);
  return {
    text: t.sceneScreen({
      title: scene.title,
      session: scene.session_id,
      events: await ctx.store.sceneEventCount(scene.id),
    }),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonStopScene, `ss:${scene.id}`, "danger")],
        [button(t.buttonBack, sceneBack(user, scene.chat_id))],
      ],
    },
  };
}

/** Running scenes in 🎬 Scenes a page, and saved ones a page. */
const HUB_PAGE = 10;
const SAVED_PAGE = 10;

/** Where a running scene is, as the user would name it. */
async function placeOf(ctx: BotContext, user: User, chatId: number): Promise<string> {
  if (chatId === user.id) return texts(user.language_code).privateChatName;
  if (isGuestKey(chatId)) {
    const guest = await ctx.store.guestChatByKey(chatId);
    return guest?.title ?? `#${guest?.id ?? chatId}`;
  }
  return (await ctx.store.getChat(chatId))?.title ?? String(chatId);
}

/** ← and → between pages, where there is somewhere to go. */
function pager(at: number, last: number, screen: (page: number) => string) {
  const turn = [
    ...(at > 0 ? [button("←", screen(at - 1))] : []),
    ...(at < last ? [button("→", screen(at + 1))] : []),
  ];
  return turn.length ? [turn] : [];
}

/**
 * 🎬 Scenes: what runs anywhere, a page at a time, the panic button, and the
 * way to the saved ones, and the ready-made games. No assistant needed.
 */
async function scenesHub(ctx: BotContext, user: User, page = 0): Promise<Screen> {
  const t = texts(user.language_code);
  const total = await ctx.store.countActiveScenesOf();
  const last = Math.max(0, Math.ceil(total / HUB_PAGE) - 1);
  const at = Math.min(page, last);
  const running = await ctx.store.activeScenesOf(HUB_PAGE, at * HUB_PAGE);
  const places = await Promise.all(running.map((scene) => placeOf(ctx, user, scene.chat_id)));
  const saved = await ctx.store.countTemplates();
  // Named by the game buttons: of two taps on one screen, only the first starts a game.
  const newest = await ctx.store.lastSceneOf();
  return {
    text: t.scenesHub({ running: total, page: at, pages: last + 1, saved }),
    reply_markup: {
      inline_keyboard: [
        ...running.map((scene, i) => [
          button(`▶ ${label(scene.title, 28)} · ${label(places[i], 20)}`, `sv:${scene.id}`),
        ]),
        ...pager(at, last, (n) => `scn:${n}`),
        ...(total ? [[button(t.buttonStopAllScenes, "scx", "danger")]] : []),
        ...(saved ? [[button(t.buttonSavedScenes(saved), "sl:0")]] : []),
        [button(t.gameButtons.ttt, `rgo:ttt:${newest}`)],
        [
          button(t.gameButtons.chk, `rgo:chk:${newest}`),
          button(t.gameButtons.chs, `rgo:chs:${newest}`),
        ],
        [button(t.buttonBack, "main")],
      ],
    },
  };
}

async function savedScenesScreen(ctx: BotContext, user: User, page: number): Promise<Screen> {
  const t = texts(user.language_code);
  const all = await ctx.store.listTemplates();
  if (!all.length) return scenesHub(ctx, user);
  const last = Math.ceil(all.length / SAVED_PAGE) - 1;
  const at = Math.min(page, last);
  const shown = all.slice(at * SAVED_PAGE, (at + 1) * SAVED_PAGE);
  return {
    text: t.savedScenesScreen,
    reply_markup: {
      inline_keyboard: [
        ...shown.map((row) => [button(`📄 ${label(row.title)}`, `st:${row.id}:${at}`)]),
        ...pager(at, last, (n) => `sl:${n}`),
        [button(t.buttonBack, "scn")],
      ],
    },
  };
}

/** A saved scene's definition, compiled; null when it no longer checks out. */
function compiledOf(row: SceneTemplateRow): ReturnType<typeof compile> | null {
  try {
    return compile(JSON.parse(row.definition));
  } catch (error) {
    if (error instanceof DefinitionError || error instanceof SyntaxError) return null;
    throw error;
  }
}

/**
 * One saved scene, with what it holds (buttons, links, what it sends and
 * wakes on), from the list's page `page`. ▶ names the version and the count
 * of starts shown here, so a press starts what the user saw, once.
 */
function savedSceneScreen(user: User, row: SceneTemplateRow, page: number): Screen {
  const t = texts(user.language_code);
  const start = compiledOf(row);
  return {
    text: t.savedSceneScreen({
      name: row.name,
      title: row.title,
      brief: row.brief,
      version: row.version,
      uses: row.uses,
      outline: start && outline(start.compiled),
    }),
    reply_markup: {
      inline_keyboard: [
        ...(start
          ? [
              [
                button(
                  t.buttonStartScene,
                  `sgo:${row.id}:${row.version}:${row.uses}:${page}`,
                  "success",
                ),
              ],
            ]
          : []),
        [button(t.buttonDeleteSaved, `sdel:${row.id}:${page}`, "danger")],
        [button(t.buttonBack, `sl:${page}`)],
      ],
    },
  };
}

/**
 * Start a saved scene from the menu: in the user's private chat, as theirs,
 * with no session behind it, and only as the card showed it (`version`,
 * `uses`). Its wake() starts the user's assistant if one is set up, and
 * otherwise wakes nobody (src/scenes/wake.ts); the rest needs none. A note
 * for the screen, and whether the card should be shown again.
 */
async function startSaved(
  ctx: BotContext,
  user: User,
  row: SceneTemplateRow,
  shown: { version: number; uses: number },
): Promise<{ note: string; again: boolean }> {
  const t = texts(user.language_code);
  if (row.version !== shown.version) return { note: t.savedChanged, again: true };
  const start = compiledOf(row);
  if (!start) return { note: t.sceneCannotStart, again: true };
  if ((await ctx.store.countScenesOf(user.id)) >= ACTIVE_PER_CHAT) {
    return { note: t.scenesFull(ACTIVE_PER_CHAT), again: true };
  }
  // Counted before it starts, in one statement: a second tap on the same card finds it taken.
  if (!(await ctx.store.claimTemplateStart(row.id, shown.version, shown.uses))) {
    const now = await ctx.store.getTemplateById(row.id);
    return {
      note: now && now.version !== shown.version ? t.savedChanged : t.savedStartedAlready,
      again: true,
    };
  }
  try {
    await startScene(ctx, {
      chatId: user.id,
      threadId: null,
      owner: user.id,
      session: null,
      agent: null,
      compiled: start.compiled,
      source: JSON.parse(row.definition) as unknown,
      state: start.state,
      template: { id: row.id, version: row.version },
    });
  } catch (error) {
    await ctx.store.unclaimTemplateStart(row.id);
    if (error instanceof TelegramError) return { note: t.sceneStartRefused, again: true };
    throw error;
  }
  return { note: t.sceneStarted, again: false };
}

/**
 * Start a ready-made game: built from code in the user's language, in their
 * private chat, as theirs, with no session; nothing is saved to the library.
 * The scene goes in only if the user's newest scene is still the one the button
 * named and the chat is under its limit, in one statement.
 */
async function startGame(
  ctx: BotContext,
  user: User,
  key: GameKey,
  shown: number,
): Promise<string> {
  const t = texts(user.language_code);
  const lang = user.language_code?.toLowerCase().startsWith("ru") ? "ru" : "en";
  const source = GAMES[key](lang);
  const { compiled, state } = compile(source);
  try {
    await startScene(ctx, {
      chatId: user.id,
      threadId: null,
      owner: user.id,
      session: null,
      agent: null,
      compiled,
      source,
      state,
      claim: { newest: shown, limit: ACTIVE_PER_CHAT },
    });
  } catch (error) {
    if (error instanceof StartTaken) {
      return (await ctx.store.lastSceneOf()) !== shown
        ? t.savedStartedAlready
        : t.scenesFull(ACTIVE_PER_CHAT);
    }
    if (error instanceof TelegramError) return t.sceneStartRefused;
    throw error;
  }
  return t.sceneStarted;
}

function guestChatScreen(
  user: User,
  chat: { id: number; title: string | null },
  claim: { others: number; others_limit: number },
): Screen {
  const t = texts(user.language_code);
  return {
    text: t.guestChatScreen({
      title: chat.title ?? `#${chat.id}`,
      others: claim.others === 1,
      limit: claim.others_limit,
    }),
    reply_markup: {
      inline_keyboard: [
        [button(t.othersToggle(claim.others === 1), `qo:${chat.id}`)],
        ...(claim.others === 1
          ? [[button(t.othersLimitButton(claim.others_limit), `ql:${chat.id}`)]]
          : []),
        [button(t.startsButton, `qs:${chat.id}`)],
        [button(t.buttonGuestRelease, `qx:${chat.id}`, "danger")],
        [button(t.buttonBack, "groups")],
      ],
    },
  };
}

/** Turn Claude on or off in a group. */
async function toggleClaude(
  ctx: BotContext,
  user: User,
  chatId: number,
  claim: ClaudeChat | null,
): Promise<string | undefined> {
  if (claim) {
    await ctx.store.releaseClaudeChat(chatId);
    return undefined;
  }
  if (!(await ctx.store.hasAssistant())) return texts(user.language_code).routineFirst;
  await ctx.store.claimClaudeChat(chatId);
  return undefined;
}

function staticScreen(text: string, back: string, user: User): Screen {
  return {
    text,
    reply_markup: { inline_keyboard: [[button(texts(user.language_code).buttonBack, back)]] },
  };
}

/** The screen for `name`, and a short note to show with it. */
async function render(
  ctx: BotContext,
  user: User,
  name: string,
  pressId: string,
): Promise<Screen & { note?: string }> {
  const t = texts(user.language_code);
  const connected = ownerConnected(ctx);
  if (name === "help") {
    return staticScreen(
      t.helpScreen({
        id: user.id,
        retention: ctx.config.retentionDays,
        privacyOn: !ctx.bot.canReadAll,
      }),
      "main",
      user,
    );
  }
  if (!connected) return mainScreen(ctx, user);

  if (["add", "gq"].includes(name)) return groupsScreen(ctx, user);
  if (name === "personal") return personalScreen(ctx, user);
  const chats = /^groups(?::(\d{1,4}))?$/.exec(name);
  if (chats) return groupsScreen(ctx, user, Number(chats[1] ?? 0));
  if (name === "sa") {
    const leave = (await ctx.store.getOwner())?.stranger_adds !== "leave";
    await ctx.store.setStrangerAdds(leave ? "leave" : "notify");
    return {
      ...(await groupsScreen(ctx, user)),
      note: leave ? t.strangerLeave : t.strangerNotify,
    };
  }
  if (name === "si") return signInsScreen(ctx, user);
  if (name === "mem") return memoryListScreen(ctx, user);
  if (name === "mwipe") {
    return {
      text: t.confirmWipe,
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmWipe, "mwipey", "danger")],
          [button(t.buttonCancel, "mem")],
        ],
      },
    };
  }
  if (name === "mwipey") {
    await ctx.store.wipeMemory();
    return { ...(await memoryListScreen(ctx, user)), note: t.memoryWiped };
  }
  const memory = /^(mv|md|mdy):(-?\d+)$/.exec(name);
  if (memory) {
    const chatId = Number(memory[2]);
    const title = await memoryChatTitle(ctx, user, chatId);
    if (title === null) return { ...(await memoryListScreen(ctx, user)), note: t.menuGone };
    if (memory[1] === "md") {
      return {
        text: t.confirmDeleteMemory(title),
        reply_markup: {
          inline_keyboard: [
            [button(t.buttonConfirmDelete, `mdy:${chatId}`, "danger")],
            [button(t.buttonCancel, `mv:${chatId}`)],
          ],
        },
      };
    }
    if (memory[1] === "mdy") {
      await ctx.store.deleteMemory(chatId);
      return { ...(await memoryListScreen(ctx, user)), note: t.memoryDeleted };
    }
    return memoryScreen(ctx, user, chatId, title);
  }
  if (name === "out") {
    const scenes = await ctx.store.countActiveScenesOf();
    return {
      text: t.confirmSignOutAll(scenes),
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmSignOut, "outyes", "danger")],
          ...(scenes ? [[button(t.buttonStopAllScenes, "scx", "danger")]] : []),
          [button(t.buttonCancel, "si")],
        ],
      },
    };
  }
  if (name === "outyes") {
    await signOutAll(ctx);
    return { ...(await signInsScreen(ctx, user)), note: t.signedOutAll };
  }
  // Ids are 16 characters, or 43 for sign-ins from before rotation (a token hash).
  const signOut = /^sx:([\w-]{1,43})$/.exec(name);
  if (signOut) {
    const done = await ctx.store.revokeSignIn(signOut[1]);
    return {
      ...(await signInsScreen(ctx, user)),
      note: done ? t.signedOut : t.alreadySignedOut,
    };
  }
  if (name === "cl") return routineScreen(ctx, user);
  if (name === "clh" || name === "clset" || name === "clp") {
    if (name === "clp") await sendPrompt(ctx, user, t.routinePromptIntro);
    return {
      ...guideScreen(user, (await routineState(ctx, user.id)).state),
      ...(name === "clp" ? { note: t.promptSent } : {}),
    };
  }
  if (["dm", "cldm", "oadm", "cxdm"].includes(name)) {
    const claim = await ctx.store.getClaudeChat(user.id);
    if (claim) await ctx.store.releaseClaudeChat(user.id);
    else if (await ctx.store.hasAssistant()) await ctx.store.claimClaudeChat(user.id);
    return assistantScreen(ctx, user);
  }
  if (name === "as") return assistantScreen(ctx, user);
  if (name === "st" || name.startsWith("st:")) {
    const schedule = await scheduleScreen(ctx, user, name, pressId);
    if (schedule) return schedule;
  }
  const choose = /^ap:(claude|openai|codex)$/.exec(name);
  if (choose) {
    const kind = choose[1] as Kind;
    const first = !(await ctx.store.hasAssistant());
    let ready: boolean;
    if (kind === "claude") ready = (await routineState(ctx, user.id)).state === "set";
    else if (kind === "openai") {
      ready = typeof (await loadOpenAI(ctx.store, ctx.config.secretKey, user.id)) !== "string";
    } else {
      // Nothing secret to send: a relay that runs Codex is all it takes.
      ready = codexRelayState(await ctx.store.getRelay()) === "online";
      const config = await loadCodex(ctx.store, ctx.config.secretKey, user.id);
      if (ready && config === "none") await changeCodex(ctx, user, {});
      ready &&= config !== "broken";
    }
    if (!ready) {
      const setup = { claude: routineScreen, openai: openaiScreen, codex: codexScreen }[kind];
      return { ...(await setup(ctx, user)), note: t.providerFirst(PROVIDER_NAMES[kind]) };
    }
    // Answering in the private chat comes on with the first assistant, as when a key is sent.
    if (first && kind === "codex") await ctx.store.claimClaudeChat(user.id);
    // The others' settings stay: switching back needs nothing sent again.
    await ctx.store.setActiveProvider(kind);
    return {
      ...(await assistantScreen(ctx, user)),
      note: t.providerChosen(PROVIDER_NAMES[kind]),
    };
  }
  if (name === "oa" || name === "oaset") return openaiScreen(ctx, user);
  if (name === "oaudio:on" || name === "oaudio:off") {
    const config = await loadOpenAI(ctx.store, ctx.config.secretKey, user.id);
    if (typeof config !== "string") {
      await ctx.store.setOpenAITranscription(name === "oaudio:on");
    }
    return openaiScreen(ctx, user);
  }
  if (name === "oawh") {
    let config = await loadOpenAI(ctx.store, ctx.config.secretKey, user.id);
    if (typeof config === "string") return openaiScreen(ctx, user);
    // Settings saved before webhooks existed get their address now.
    if (!config.webhookPath) {
      const saved = await saveOpenAI(ctx.store, ctx.config.secretKey, user.id, {});
      if (!saved) return openaiScreen(ctx, user);
      config = saved.config;
    }
    return {
      text: t.webhookScreen(
        `${ctx.origin}${OPENAI_WEBHOOK_PATH}${config.webhookPath}`,
        !!config.webhookSecret,
      ),
      reply_markup: { inline_keyboard: [[button(t.buttonBack, "oa")]] },
    };
  }
  const model = /^(oam|oan):(chat|task)(?::(\w+))?$/.exec(name);
  if (model) {
    const kind = model[2] as "chat" | "task";
    const config = await loadOpenAI(ctx.store, ctx.config.secretKey, user.id);
    if (typeof config === "string") return openaiScreen(ctx, user);
    const field = kind === "chat" ? "chatModel" : "taskModel";
    if (model[1] === "oam") return modelPicker(user, kind, config[field]);
    const picked = pickFamily(model[3] ?? "");
    if (!picked) return openaiScreen(ctx, user);
    const saved = await saveOpenAI(ctx.store, ctx.config.secretKey, user.id, { [field]: picked });
    return { ...(await openaiScreen(ctx, user)), ...(saved ? { note: t.modelSet } : {}) };
  }
  if (name === "oatest") {
    await testOpenAI(ctx, user, 0);
    return openaiScreen(ctx, user);
  }
  if (name === "oadel") {
    return {
      text: t.confirmDeleteOpenAI,
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmRemove, "oadely", "danger")],
          [button(t.buttonCancel, "oa")],
        ],
      },
    };
  }
  if (name === "oadely") {
    await ctx.store.deleteAgentConfig("openai");
    await cleanupRetiredOpenAI(ctx, user.id);
    // Nothing answers until the user chooses another; if none is set up, the chats held go.
    if ((await ctx.store.getOwner())?.active_provider === "openai") {
      await ctx.store.setActiveProvider(null);
    }
    await dropIfNoAssistant(ctx);
    return { ...(await openaiScreen(ctx, user)), note: t.routineDeleted };
  }
  if (name === "rl") return relayScreen(ctx, user);
  // A new token cuts the running relay off at once, so with one in place this asks first.
  if ((name === "rlnew" || name === "cxnew") && relayState(await ctx.store.getRelay()) !== "none") {
    return {
      text: t.confirmNewRelay,
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmNewRelay, `${name}y`)],
          [button(t.buttonCancel, name === "rlnew" ? "rl" : "cxsetup")],
        ],
      },
    };
  }
  if (["rlnew", "rlnewy", "cxnew", "cxnewy"].includes(name)) {
    const claude = name.startsWith("rl");
    const token = relayToken();
    await ctx.store.setRelay(await tokenHash(token));
    const command = `curl -fsSL ${ctx.origin}/relay/install.sh | RELAY_TOKEN=${token}`;
    await ctx.api.call("sendMessage", {
      chat_id: user.id,
      text: claude
        ? t.relayInstall(`${command} RELAY_AGENT=claude bash`)
        : t.codexInstall(`${command} RELAY_AGENT=codex bash`),
      parse_mode: "HTML",
    });
    return claude ? relayScreen(ctx, user) : codexSetupScreen(user, "cx");
  }
  if (name === "cx") return codexScreen(ctx, user);
  if (name === "cxsetup") return codexSetupScreen(user, "cx");
  if (name === "cxs") {
    const config = await loadCodex(ctx.store, ctx.config.secretKey, user.id);
    const { sandbox } = typeof config === "string" ? CODEX_DEFAULTS : config;
    return {
      text: t.sandboxScreen,
      reply_markup: {
        inline_keyboard: [
          SANDBOX_POLICIES.map((policy) =>
            button(t.buttonSandbox(policy, policy === sandbox), `cxs:${policy}`),
          ),
          [button(t.buttonBack, "cx")],
        ],
      },
    };
  }
  const policy = /^cxs:(all|others|none)$/.exec(name);
  if (policy) {
    await changeCodex(ctx, user, { sandbox: policy[1] as CodexConfig["sandbox"] });
    return { ...(await codexScreen(ctx, user)), note: t.modelSet };
  }
  if (name === "cxw") {
    const sent = await ctx.api.call<Message>("sendMessage", {
      chat_id: user.id,
      text: t.workdirAsk,
      parse_mode: "HTML",
      reply_markup: { force_reply: true, input_field_placeholder: "~/projects" },
    });
    await ctx.store.setLimitPrompt(WORKDIR, sent.message_id);
    return { ...(await codexScreen(ctx, user)), note: t.workdirNote };
  }
  if (name === "cxm") {
    const config = await loadCodex(ctx.store, ctx.config.secretKey, user.id);
    const current = typeof config === "string" ? null : config.model;
    return {
      text: t.codexModelPicker,
      reply_markup: {
        inline_keyboard: [
          [button(current === null ? `✓ ${t.buttonDefaultModel}` : t.buttonDefaultModel, "cxn:d")],
          ...MODEL_FAMILIES.map((family) => [
            button(family === current ? `✓ ${family}` : family, `cxn:${family}`),
          ]),
          [button(t.buttonBack, "cx")],
        ],
      },
    };
  }
  const codexModel = /^cxn:(\w+)$/.exec(name);
  if (codexModel) {
    const picked = codexModel[1] === "d" ? null : pickFamily(codexModel[1]);
    if (!picked && codexModel[1] !== "d") return codexScreen(ctx, user);
    await changeCodex(ctx, user, { model: picked });
    return { ...(await codexScreen(ctx, user)), note: t.modelSet };
  }
  if (name === "cxtest") {
    await testCodex(ctx, user, 0);
    return codexScreen(ctx, user);
  }
  if (name === "cxdel") {
    return {
      text: t.confirmDeleteCodex,
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmRemove, "cxdely", "danger")],
          [button(t.buttonCancel, "cx")],
        ],
      },
    };
  }
  if (name === "cxdely") {
    await ctx.store.deleteAgentConfig("codex");
    if ((await ctx.store.getOwner())?.active_provider === "codex") {
      await ctx.store.setActiveProvider(null);
    }
    await dropIfNoAssistant(ctx);
    return { ...(await codexScreen(ctx, user)), note: t.routineDeleted };
  }
  if (name === "rloff") {
    // Replies it had not passed on yet start sessions instead of getting lost.
    for (const job of await ctx.store.deleteRelay()) await fallBack(ctx, job, "failed");
    return { ...(await relayScreen(ctx, user)), note: t.relayOff };
  }
  if (name === "cltest") {
    await testRoutine(ctx, user, 0);
    return routineScreen(ctx, user);
  }
  if (name === "cldel") {
    return {
      text: t.confirmDeleteRoutine,
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmRemove, "cldely", "danger")],
          [button(t.buttonCancel, "cl")],
        ],
      },
    };
  }
  if (name === "cldely") {
    await ctx.store.deleteRoutine();
    // Nothing answers until the user chooses another: switching is theirs to do.
    if ((await ctx.store.getOwner())?.active_provider === "claude") {
      await ctx.store.setActiveProvider(null);
    }
    // With none set up, nothing would start in the chats held, and others could not take them.
    await dropIfNoAssistant(ctx);
    return { ...(await routineScreen(ctx, user)), note: t.routineDeleted };
  }
  const hub = /^scn(?::(\d{1,4}))?$/.exec(name);
  if (hub) return scenesHub(ctx, user, Number(hub[1] ?? 0));
  if (name === "scx") {
    const running = await ctx.store.countActiveScenesOf();
    if (!running) return { ...(await scenesHub(ctx, user)), note: t.allScenesStopped(0) };
    return {
      text: t.confirmStopAll(running),
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmStopAll, "scxy", "danger")],
          [button(t.buttonCancel, "scn")],
        ],
      },
    };
  }
  if (name === "scxy") {
    const stopped = await stopAllScenes(ctx);
    return { ...(await scenesHub(ctx, user)), note: t.allScenesStopped(stopped) };
  }
  // A game's old card (m:rg) opens the hub, where the games are.
  const game = /^(rg|rgo):(ttt|chk|chs)(?::(\d{1,15}))?$/.exec(name);
  if (game) {
    const start = game[1] === "rgo" && game[3] !== undefined;
    const note = start
      ? await startGame(ctx, user, game[2] as GameKey, Number(game[3]))
      : undefined;
    return { ...(await scenesHub(ctx, user)), note };
  }
  const savedPage = /^sl:(\d{1,3})$/.exec(name);
  if (savedPage) return savedScenesScreen(ctx, user, Number(savedPage[1]));
  const saved = /^(st|sgo|sdel|sdely):(\d{1,15})((?::\d{1,10}){0,3})$/.exec(name);
  if (saved) {
    // An id no longer in the library is as good as gone.
    const row = await ctx.store.getTemplateById(Number(saved[2]));
    if (!row) return { ...(await scenesHub(ctx, user)), note: t.sceneMenuGone };
    const rest = saved[3].split(":").slice(1).map(Number);
    if (saved[1] === "sgo") {
      const page = rest[2] ?? 0;
      // A ▶ from before cards named what they showed is out of date like a changed scene.
      if (rest.length < 2) return { ...savedSceneScreen(user, row, page), note: t.savedChanged };
      const { note, again } = await startSaved(ctx, user, row, { version: rest[0], uses: rest[1] });
      if (!again) return { ...(await scenesHub(ctx, user)), note };
      const now = await ctx.store.getTemplateById(row.id);
      if (!now) return { ...(await scenesHub(ctx, user)), note: t.sceneMenuGone };
      return { ...savedSceneScreen(user, now, page), note };
    }
    const page = rest[0] ?? 0;
    if (saved[1] === "sdel") {
      return {
        text: t.confirmDeleteSaved(row.name),
        reply_markup: {
          inline_keyboard: [
            [button(t.buttonConfirmDelete, `sdely:${row.id}:${page}`, "danger")],
            [button(t.buttonCancel, `st:${row.id}:${page}`)],
          ],
        },
      };
    }
    if (saved[1] === "sdely") {
      await ctx.store.deleteTemplate(row.name);
      return { ...(await savedScenesScreen(ctx, user, page)), note: t.savedDeleted };
    }
    return savedSceneScreen(user, row, page);
  }

  const list = /^sc:(-?\d+)$/.exec(name);
  if (list) {
    const chatId = Number(list[1]);
    if (chatId !== user.id && !(await ctx.store.getGrant(chatId))) return mainScreen(ctx, user);
    return scenesScreen(ctx, user, chatId);
  }
  const sceneMenu = /^(sv|sw|swn|swk|ss):(\d{1,15})(?::(\d{1,4}))?$/.exec(name);
  if (sceneMenu) {
    const scene = await ctx.store.getScene(Number(sceneMenu[2]));
    // Only running scenes; anything else is gone as far as this menu goes.
    if (!scene || scene.status !== "active") {
      return { ...(await scenesHub(ctx, user)), note: t.sceneMenuGone };
    }
    if (sceneMenu[1] === "ss") {
      await endScene(ctx, scene.id);
      const back = sceneBack(user, scene.chat_id);
      return {
        ...(back === "scn"
          ? await scenesHub(ctx, user)
          : await scenesScreen(ctx, user, scene.chat_id)),
        note: t.sceneStopped,
      };
    }
    // The wake limit's buttons (sw, swn, swk) are gone; on an old message they open the scene.
    return sceneScreen(ctx, user, scene);
  }

  const guest = /^(q|qo|qoy|ql|qn|qk|qs|qx):(\d{1,12})(?::(\d{1,4}))?$/.exec(name);
  if (guest) {
    const key = GUEST_BASE + Number(guest[2]);
    const chat = await ctx.store.guestChatByKey(key);
    let claim = await ctx.store.getClaudeChat(key);
    // Turned off since: the list, not a stale screen.
    if (!chat || !claim) {
      return { ...(await groupsScreen(ctx, user)), note: t.menuGone };
    }
    const title = chat.title ?? `#${chat.id}`;
    if (guest[1] === "qx") {
      await releaseChat(ctx, key);
      return { ...(await groupsScreen(ctx, user)), note: t.guestReleased };
    }
    if (guest[1] === "qs") return startsScreen(ctx, user, key, title, `q:${chat.id}`);
    if (guest[1] === "qo") {
      if (!claim.others) {
        return {
          text: t.othersWarning(title),
          reply_markup: {
            inline_keyboard: [
              [button(t.buttonTurnOn, `qoy:${chat.id}`, "success")],
              [button(t.buttonCancel, `q:${chat.id}`)],
            ],
          },
        };
      }
      await ctx.store.setClaudeOthers(key, false);
    }
    if (guest[1] === "qoy") await ctx.store.setClaudeOthers(key, true);
    if (guest[1] === "ql") {
      return limitPicker(
        t,
        title,
        claim.others_limit,
        `q:${chat.id}`,
        (n) => `qn:${chat.id}:${n}`,
        `qk:${chat.id}`,
      );
    }
    if (guest[1] === "qk") {
      await askLimit(ctx, user, `q:${key}`, title);
      return guestChatScreen(user, chat, claim);
    }
    const preset = guest[1] === "qn" ? limitOf(guest[3] ?? "") : null;
    if (preset !== null && LIMIT_PRESETS.includes(preset)) {
      await ctx.store.setClaudeOthersLimit(key, preset);
    }
    claim = (await ctx.store.getClaudeChat(key)) ?? claim;
    return guestChatScreen(user, chat, claim);
  }

  const group = /^(g|rv|rvy|gc|go|goy|gl|gn|gk|gs):(-?\d+)(?::(\d{1,4}))?$/.exec(name);
  if (group) {
    const chatId = Number(group[2]);
    const grant = (await ctx.store.listGrants()).find((g) => g.chat_id === chatId);
    // Gone already (left, or revoked from /groups): the list, not a stale screen.
    if (!grant) return { ...(await groupsScreen(ctx, user)), note: t.menuGone };
    const title = grant.title ?? String(grant.chat_id);
    if (group[1] === "rv") {
      return {
        text: t.confirmRevoke(title),
        reply_markup: {
          inline_keyboard: [
            [button(t.buttonConfirmRevoke, `rvy:${chatId}`, "danger")],
            [button(t.buttonCancel, `g:${chatId}`)],
          ],
        },
      };
    }
    if (group[1] === "rvy") {
      await revokeAccess(ctx, chatId);
      return { ...(await groupsScreen(ctx, user)), note: t.revoked };
    }
    let note: string | undefined;
    const claim = await ctx.store.getClaudeChat(chatId);
    const mine = claim !== null;
    if (group[1] === "gs" && mine) return startsScreen(ctx, user, chatId, title);
    if (group[1] === "gc") note = await toggleClaude(ctx, user, chatId, claim);
    if (group[1] === "go" && mine) {
      if (!claim.others) {
        return {
          text: t.othersWarning(title),
          reply_markup: {
            inline_keyboard: [
              [button(t.buttonTurnOn, `goy:${chatId}`, "success")],
              [button(t.buttonCancel, `g:${chatId}`)],
            ],
          },
        };
      }
      await ctx.store.setClaudeOthers(chatId, false);
    }
    if (group[1] === "goy" && mine) await ctx.store.setClaudeOthers(chatId, true);
    if (group[1] === "gl" && mine) {
      return limitPicker(
        t,
        title,
        claim.others_limit,
        `g:${chatId}`,
        (n) => `gn:${chatId}:${n}`,
        `gk:${chatId}`,
      );
    }
    if (group[1] === "gk" && mine) await askLimit(ctx, user, `g:${chatId}`, title);
    const preset = group[1] === "gn" ? limitOf(group[3] ?? "") : null;
    if (preset !== null && mine && LIMIT_PRESETS.includes(preset)) {
      await ctx.store.setClaudeOthersLimit(chatId, preset);
    }
    return { ...(await groupScreen(ctx, user, grant)), note };
  }
  return mainScreen(ctx, user);
}

/**
 * A reply to the menu's prompt for a number (`askLimit`), or for Codex's
 * working directory. A number in range sets the limit and shows the chat's
 * screen anew; anything else asks again, and that question becomes the
 * pending prompt. Null when the message answers
 * no pending prompt: it goes its usual way.
 */
export async function takeLimitAnswer(
  ctx: BotContext,
  message: Message & { from: User },
): Promise<WebhookReply | "asked" | null> {
  const target = message.reply_to_message;
  if (!target || target.from?.id !== ctx.bot.id) return null;
  // A command sent as the reply is still a command.
  if (message.text?.startsWith("/")) return null;
  const user = message.from;
  // The prompts are the owner's: a reply in anyone else's chat takes none of them.
  if (!isOwner(ctx, user.id)) return null;
  const pending = await ctx.store.takeLimitPrompt(target.message_id);
  if (!pending) return null;
  const t = texts(user.language_code);
  if (pending === WORKDIR) return takeWorkdir(ctx, user, message.text ?? "");
  const limit = limitOf(message.text ?? "");
  if (limit === null) {
    const sent = await ctx.api
      .call<Message>("sendMessage", {
        chat_id: user.id,
        text: t.limitInvalid,
        reply_markup: { force_reply: true, input_field_placeholder: `${LIMIT_MIN}–${LIMIT_MAX}` },
      })
      .catch(() => null);
    if (sent) await ctx.store.setLimitPrompt(pending, sent.message_id);
    return "asked";
  }
  await ctx.store.dropLimitPrompt();
  const screen = await limitTarget(ctx, user, pending, limit);
  // The scene ended, or the chat is no longer theirs: say so rather than nothing.
  if (!screen) return { method: "sendMessage", chat_id: user.id, text: t.limitGone };
  return {
    method: "sendMessage",
    chat_id: user.id,
    text: screen.text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: screen.reply_markup,
  };
}

/** The prompt for Codex's working directory, among the limits' prompts. */
const WORKDIR = "cw";

/** A working directory typed for Codex: saved, or asked for again. */
async function takeWorkdir(
  ctx: BotContext,
  user: User,
  text: string,
): Promise<WebhookReply | "asked"> {
  const t = texts(user.language_code);
  const dir = workdirOf(text);
  if (dir === null) {
    const sent = await ctx.api
      .call<Message>("sendMessage", {
        chat_id: user.id,
        text: t.workdirInvalid,
        reply_markup: { force_reply: true, input_field_placeholder: "~/projects" },
      })
      .catch(() => null);
    if (sent) await ctx.store.setLimitPrompt(WORKDIR, sent.message_id);
    return "asked";
  }
  await ctx.store.dropLimitPrompt();
  await changeCodex(ctx, user, { workdir: dir });
  const screen = await codexScreen(ctx, user);
  return {
    method: "sendMessage",
    chat_id: user.id,
    text: screen.text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: screen.reply_markup,
  };
}

/** Set a typed limit on what the prompt was for, if it is still the user's; its screen. */
async function limitTarget(
  ctx: BotContext,
  user: User,
  target: string,
  limit: number,
): Promise<Screen | null> {
  const match = /^([gq]):(-?\d+)$/.exec(target);
  if (!match) return null;
  const key = Number(match[2]);
  const claim = await ctx.store.getClaudeChat(key);
  if (!claim) return null;
  await ctx.store.setClaudeOthersLimit(key, limit);
  const updated = { ...claim, others_limit: limit };
  if (match[1] === "q") {
    const chat = await ctx.store.guestChatByKey(key);
    return chat ? guestChatScreen(user, chat, updated) : null;
  }
  const grant = (await ctx.store.listGrants()).find((g) => g.chat_id === key);
  return grant ? groupScreen(ctx, user, grant) : null;
}

/**
 * Undo from a memory notice: `mu:<first>:<last>` covers the changes from
 * history entry `first` to `last`; `mu!:<first>` confirms dropping what came
 * after. Undoing is a change of its own, kept in history like any other, but
 * it sends no notice: the user made it.
 */
export async function handleMemoryUndo(
  ctx: BotContext,
  query: CallbackQuery,
  first: number,
  last: number | null,
): Promise<WebhookReply> {
  const t = texts(query.from.language_code);
  const answer = (text: string): WebhookReply => ({
    method: "answerCallbackQuery",
    callback_query_id: query.id,
    text,
  });
  const message = query.message;
  if (!message || message.chat.id !== query.from.id || !isOwner(ctx, query.from.id)) {
    return answer(t.alreadyAnswered);
  }
  const change = await ctx.store.getMemoryChange(first);
  if (!change) return answer(t.undoGone);

  const edit = (text: string, reply_markup: object) =>
    ctx.api
      .call("editMessageText", {
        chat_id: message.chat.id,
        message_id: message.message_id,
        text,
        parse_mode: "HTML",
        reply_markup,
      })
      .catch(() => undefined);

  if (last !== null) {
    const later = await ctx.store.memoryChangesAfter(change.chat_id, last);
    if (later > 0) {
      await edit(`${message.text ? escapeHtml(message.text) : ""}\n\n${t.undoConfirm(later)}`, {
        inline_keyboard: [[{ text: t.buttonUndoAnyway, callback_data: `mu!:${first}` }]],
      });
      return answer(t.undoConfirm(later));
    }
  }
  await ctx.store.writeMemory(change.chat_id, change.content_before, null);
  await ctx.store.dropMemoryNotice(message.message_id);
  await edit(`${message.text ? escapeHtml(message.text) : ""}\n\n↩ ${t.undone}`, {
    inline_keyboard: [],
  });
  return answer(t.undone);
}

/** A press on a menu button: swap the screen in place, or send it anew if that fails. */
export async function handleMenu(
  ctx: BotContext,
  query: CallbackQuery,
  name: string,
): Promise<WebhookReply> {
  const t = texts(query.from.language_code);
  const answer = (text?: string): WebhookReply => ({
    method: "answerCallbackQuery",
    callback_query_id: query.id,
    ...(text ? { text } : {}),
  });
  const message = query.message;
  if (!message || message.chat.type !== "private" || message.chat.id !== query.from.id) {
    return answer(t.alreadyAnswered);
  }
  if (!isOwner(ctx, query.from.id)) {
    return answer(notOwnerText(ctx, query.from).replace(/<[^>]+>/g, ""));
  }

  const screen = await render(ctx, query.from, name, query.id);

  const body = {
    text: screen.text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: screen.reply_markup,
  };
  try {
    await ctx.api.call("editMessageText", {
      chat_id: message.chat.id,
      message_id: message.message_id,
      ...body,
    });
  } catch (error) {
    if (!(error instanceof TelegramError)) throw error;
    // Pressing the same button twice changes nothing; Telegram calls that an error.
    if (!/message is not modified/i.test(error.description)) {
      await ctx.api
        .call("sendMessage", { chat_id: message.chat.id, ...body })
        .catch(() => undefined);
    }
  }
  return answer(screen.note);
}
