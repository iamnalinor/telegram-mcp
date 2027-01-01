/**
 * The bot's menu in the private chat: one message whose inline buttons swap
 * the screen in place. `callback_data` is `m:<screen>` or `m:<screen>:<chat id>`:
 *
 *   m:main        what this is, and the user's Telegram ID
 *   m:groups      connected groups, a button each
 *   m:g:<id>      one group: what the assistant sees there, revoke
 *   m:rv:<id>     leave and disconnect that group, back to the list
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
 *   m:add         how to connect a group
 *   m:personal    personal chats through Telegram Business
 *   m:help        how it works, retention, commands
 *   m:as          the assistant: which provider answers, a screen for each;
 *                 m:ap:<kind> makes that one answer
 *   m:oa          OpenAI: the key, the models, a test; m:oaset asks for the key,
 *                 m:oawh shows the webhook's URL and whether its secret is set,
 *                 m:oam:<chat|task> picks a model and m:oan:<chat|task>:<n> sets it,
 *                 m:oatest starts a test session, m:oadm toggles the private chat,
 *                 m:oadel removes the key (asks first; m:oadely does it)
 *   m:cx          Codex: the relay, the sandbox, the model, a test; m:cxnew sends
 *                 the install command (a new relay token), m:cxsetup how to connect
 *                 Codex to the bot, m:cxs:<policy> sets the sandbox policy, m:cxw
 *                 asks for the working directory (see `takeLimitAnswer`), m:cxm
 *                 picks a model and m:cxn:<n|d> sets it, m:cxtest starts a test
 *                 session, m:cxdm toggles the private chat, m:cxdel removes the
 *                 settings (asks first; m:cxdely does it)
 *   m:cl          Claude: the routine, if set
 *   m:clh         how to set the routine up; m:clp sends its prompt
 *   m:clset       asks for the trigger and token
 *   m:cltest      starts the routine once, as a check
 *   m:cldel       remove the routine: asks first; m:cldely does it
 *   m:cldm        Claude in the private chat: on or off
 *   m:rl          the relay that carries messages to sessions; m:rlnew sends a new
 *                 install command (new token), m:rloff turns it off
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
 *   m:rg:<game>   a ready-made game (src/scenes/games.ts): what it is, and ▶;
 *                 m:rgo:<game>:<last> starts it in the private chat, as the user's
 *                 own, if their newest scene is still <last> (a second tap starts none)
 *   m:sc:<chat>   the user's running scenes in a chat (a group, or their private chat)
 *   m:sv:<id>     one scene; m:sw / m:swn / m:swk its wakes an hour as for a limit,
 *                 m:ss stops it
 *   m:gq          guest chats: where the bot was called without being a member
 *   m:q:<n>       one of them; m:qo / m:qoy / m:ql / m:qn / m:qk / m:qs as for a group,
 *                 m:qx lets it go
 *
 * Every press is checked again: anyone can send any callback_data.
 */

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
import { cleanupRetiredOpenAI, loadOpenAI, OPENAI_DEFAULTS, saveOpenAI } from "../agents/openai";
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
import type { CallbackQuery, InlineKeyboardMarkup, Message, User } from "../telegram/types";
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

const button = (text: string, screen: string) => ({ text, callback_data: `m:${screen}` });

/** The link that opens Telegram's own group picker to add the bot. */
export function addToGroupUrl(ctx: BotContext): string {
  return `https://t.me/${ctx.bot.username}?startgroup=connect`;
}

export function mainScreen(ctx: BotContext, user: User): Screen {
  const t = texts(user.language_code);
  if (!ownerConnected(ctx)) {
    return {
      text: `${t.menuIntro(user.id)}\n\n${t.menuNotConnected}`,
      reply_markup: { inline_keyboard: [[button(t.buttonHelp, "help")]] },
    };
  }
  return {
    text: t.menuIntro(user.id),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonGroups, "groups"), button(t.buttonAdd, "add")],
        [button(t.buttonMemory, "mem"), button(t.buttonSignIns, "si")],
        [button(t.buttonRoutine, "as"), button(t.buttonPersonal, "personal")],
        [button(t.buttonScenesHub, "scn"), button(t.buttonHelp, "help")],
      ],
    },
  };
}

async function groupsScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const leave = (await ctx.store.getOwner())?.stranger_adds === "leave";
  const strangers = [button(t.strangerToggle(leave), "sa")];
  const back = [button(t.buttonBack, "main")];
  const grants = await ctx.store.listGrants();
  const claude = grants.length ? await ctx.store.claudeChatsOf() : new Map<number, boolean>();
  // 🤖 Claude answers there for this user; ⚠️ for the other members too.
  const mark = (chatId: number) =>
    claude.has(chatId) ? (claude.get(chatId) ? "🤖⚠️ " : "🤖 ") : "";
  if (!grants.length) {
    return {
      text: t.noGroupsMenu,
      reply_markup: { inline_keyboard: [[button(t.buttonAdd, "add")], strangers, back] },
    };
  }
  const lines = grants.map((grant) =>
    t.groupLine({
      mark: mark(grant.chat_id),
      title: grant.title ?? String(grant.chat_id),
      full: grant.visible_from === 0,
      since: formatDate(grant.visible_from),
    }),
  );
  return {
    text: [t.groupsHeader, ...lines].join("\n"),
    reply_markup: {
      inline_keyboard: [
        ...grants.map((grant) => [
          button(
            mark(grant.chat_id) +
              Array.from(grant.title ?? String(grant.chat_id))
                .slice(0, 60)
                .join(""),
            `g:${grant.chat_id}`,
          ),
        ]),
        strangers,
        back,
      ],
    },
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
    if (chatId === user.id) return 0;
    if (chatId === GENERAL_CHAT) return 1;
    return 2;
  };
  docs.sort((a, b) => priority(a.chat_id) - priority(b.chat_id));
  const titled = await Promise.all(
    docs.map(async (doc) => ({ ...doc, title: await memoryChatTitle(ctx, user, doc.chat_id) })),
  );
  const shown = titled.filter((doc) => doc.title !== null);
  return {
    text: t.memoryListScreen(
      shown.map((doc) =>
        t.memoryLine({ chat: doc.title!, size: doc.length, date: formatDate(doc.updated_at) }),
      ),
    ),
    reply_markup: {
      inline_keyboard: [
        ...shown.map((doc) => [
          button(Array.from(doc.title!).slice(0, 60).join(""), `mv:${doc.chat_id}`),
        ]),
        ...(shown.length ? [[button(t.buttonWipe, "mwipe")]] : []),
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
    reply_markup: { inline_keyboard: [[button(t.buttonDelete, `md:${chatId}`)], back] },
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
          ),
        ]),
        ...(signIns.length ? [[button(t.buttonSignOutAll, "out")]] : []),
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

/** Which provider answers, if one was chosen, and a way into each one's own screen; peers, by name. */
async function assistantScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const chosen = (await ctx.store.getOwner())?.active_provider;
  const active = chosen && Object.hasOwn(PROVIDER_NAMES, chosen) ? (chosen as Kind) : null;
  const openai = await loadOpenAI(ctx.store, ctx.config.secretKey, user.id);
  const codex = await loadCodex(ctx.store, ctx.config.secretKey, user.id);
  const row = (kind: Kind) => [
    button(t.buttonUse(PROVIDER_NAMES[kind], kind === active), `ap:${kind}`),
    button(t.buttonSettings(PROVIDER_NAMES[kind]), SCREENS[kind]),
  ];
  return {
    text: t.assistantScreen({
      active,
      claude: (await routineState(ctx, user.id)).state,
      openai: typeof openai === "string" ? openai : "set",
      codex: typeof codex === "string" ? codex : "set",
    }),
    reply_markup: {
      inline_keyboard: [
        ...(Object.keys(PROVIDER_NAMES) as Kind[]).map(row),
        [scheduleMenuButton(user.language_code)],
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
  const here = (await ctx.store.getClaudeChat(user.id)) !== null;
  return {
    text: t.codexScreen({
      state: typeof config === "string" ? config : "set",
      relay: codexRelayState(relay),
      seen: relay?.last_seen ? formatDate(relay.last_seen) : null,
      ...shown,
      boxes: relaySandboxes(relay),
    }),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonRelayInstall, "cxnew"), button(t.buttonCodexSetup, "cxsetup")],
        SANDBOX_POLICIES.map((policy) =>
          button(t.buttonSandbox(policy, policy === shown.sandbox), `cxs:${policy}`),
        ),
        [button(t.buttonCodexModel(shown.model), "cxm"), button(t.buttonWorkdir, "cxw")],
        ...(config === "none"
          ? []
          : [[button(t.claudeHere(here), "cxdm"), button(t.buttonTestRoutine, "cxtest")]]),
        ...(config === "none" ? [] : [[button(t.buttonDeleteRoutine, "cxdel")]]),
        [button(t.buttonBack, "as")],
      ],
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
  const here = (await ctx.store.getClaudeChat(user.id)) !== null;
  const transcribe = set && (await ctx.store.getOwner())?.openai_transcription === 1;
  return {
    text: t.openaiScreen({
      state: set ? "set" : config,
      chatModel: set ? config.chatModel : OPENAI_DEFAULTS.chatModel,
      taskModel: set ? config.taskModel : OPENAI_DEFAULTS.taskModel,
      since: since === null ? undefined : formatDate(since),
      hooked: set && !!config.webhookSecret,
    }),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonOpenAIKey, "oaset")],
        ...(set
          ? [
              [button(t.buttonChatModel(config.chatModel), "oam:chat")],
              [button(t.buttonTaskModel(config.taskModel), "oam:task")],
              [button(t.buttonOpenAIAudio(transcribe), transcribe ? "oaudio:off" : "oaudio:on")],
              [button(t.buttonWebhook, "oawh")],
              [button(t.claudeHere(here), "oadm"), button(t.buttonTestRoutine, "oatest")],
              [button(t.buttonGuestChats, "gq")],
            ]
          : []),
        ...(config !== "none" ? [[button(t.buttonDeleteRoutine, "oadel")]] : []),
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
  const here = (await ctx.store.getClaudeChat(user.id)) !== null;
  const scenes = (await ctx.store.scenesOf(user.id)).length;
  let test = "";
  // A day on, the test says nothing new — and its answer may be purged with the messages.
  if (state === "set" && row?.test_session && row.test_at && nowSeconds() - row.test_at < 86_400) {
    const answered = await ctx.store.sessionSpokeIn(user.id, row.test_session, row.test_at);
    const at = formatDate(row.test_at);
    test = `\n\n${answered ? t.testPassed(at) : t.testWaiting(at)}`;
  }
  return {
    text:
      t.routineScreen({
        state,
        trigger: row?.trigger_id,
        since: row ? formatDate(row.updated_at) : undefined,
      }) +
      test +
      (state === "set" ? `\n\n${t.claudeHereHint}` : ""),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonGuide, "clh"), button(t.buttonSetRoutine, "clset")],
        ...(state === "set"
          ? [[button(t.claudeHere(here), "cldm"), button(t.buttonTestRoutine, "cltest")]]
          : []),
        ...(state === "set"
          ? [[button(t.buttonRelay(relayState(await ctx.store.getRelay())), "rl")]]
          : []),
        ...(state === "set" ? [[button(t.buttonGuestChats, "gq")]] : []),
        ...(scenes ? [[button(t.buttonScenes(scenes), `sc:${user.id}`)]] : []),
        ...(row ? [[button(t.buttonDeleteRoutine, "cldel")]] : []),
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
        ...(row ? [[button(t.buttonRelayOff, "rloff")]] : []),
        [button(t.buttonBack, "cl")],
      ],
    },
  };
}

function guideScreen(user: User): Screen {
  const t = texts(user.language_code);
  return {
    text: t.routineGuide,
    reply_markup: {
      inline_keyboard: [
        [{ text: t.buttonOpenRoutines, url: "https://claude.ai/code/routines" }],
        [button(t.buttonSendPrompt, "clp"), button(t.buttonSetRoutine, "clset")],
        [button(t.buttonBack, "cl")],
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
        ...(on ? [[button(t.startsButton, `gs:${chatId}`)]] : []),
        ...(scenes ? [[button(t.buttonScenes(scenes), `sc:${chatId}`)]] : []),
        [button(t.buttonChatMemory, `mv:${chatId}`)],
        [button(t.buttonRevoke, `rv:${chatId}`)],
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

/** Short enough for a button, or for a line of a list that must fit one message. */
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
    text: t.scenesScreen(
      await chatTitle(ctx, user, chatId),
      scenes.map((scene) => `▶ ${escapeHtml(label(scene.title, 60))}`),
    ),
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
        [button(t.buttonStopScene, `ss:${scene.id}`)],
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
function pager(user: User, at: number, last: number, screen: (page: number) => string) {
  const t = texts(user.language_code);
  const turn = [
    ...(at > 0 ? [button(t.buttonPrev, screen(at - 1))] : []),
    ...(at < last ? [button(t.buttonNext, screen(at + 1))] : []),
  ];
  return turn.length ? [turn] : [];
}

/**
 * 🎬 Scenes: what runs anywhere, a page at a time, the panic button, and the
 * way to the saved ones. No assistant needed. Titles and places are cut so a
 * page always fits a message.
 */
async function scenesHub(ctx: BotContext, user: User, page = 0): Promise<Screen> {
  const t = texts(user.language_code);
  const total = await ctx.store.countActiveScenesOf();
  const last = Math.max(0, Math.ceil(total / HUB_PAGE) - 1);
  const at = Math.min(page, last);
  const running = await ctx.store.activeScenesOf(HUB_PAGE, at * HUB_PAGE);
  const places = await Promise.all(running.map((scene) => placeOf(ctx, user, scene.chat_id)));
  const saved = await ctx.store.countTemplates();
  return {
    text: t.scenesHub({
      lines: running.map(
        (scene, i) =>
          `▶ ${escapeHtml(label(scene.title, 60))} — ${escapeHtml(label(places[i], 40))}`,
      ),
      running: total,
      page: at,
      pages: last + 1,
      saved,
    }),
    reply_markup: {
      inline_keyboard: [
        ...running.map((scene) => [button(`▶ ${label(scene.title)}`, `sv:${scene.id}`)]),
        ...pager(user, at, last, (n) => `scn:${n}`),
        ...(total ? [[button(t.buttonStopAllScenes, "scx")]] : []),
        ...(saved ? [[button(t.buttonSavedScenes(saved), "sl:0")]] : []),
        [
          button(t.gameButtons.ttt, "rg:ttt"),
          button(t.gameButtons.chk, "rg:chk"),
          button(t.gameButtons.chs, "rg:chs"),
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
    text: t.savedScenesScreen(
      shown.map(
        (row) => `• <code>${escapeHtml(row.name)}</code> — ${escapeHtml(label(row.title, 60))}`,
      ),
    ),
    reply_markup: {
      inline_keyboard: [
        ...shown.map((row) => [button(`📄 ${label(row.title)}`, `st:${row.id}:${at}`)]),
        ...pager(user, at, last, (n) => `sl:${n}`),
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
          ? [[button(t.buttonStartScene, `sgo:${row.id}:${row.version}:${row.uses}:${page}`)]]
          : []),
        [button(t.buttonDeleteSaved, `sdel:${row.id}:${page}`)],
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
 * A ready-made game's card. ▶ names the user's newest scene, so of two taps
 * on the same card (or on two cards shown together) only one starts a game.
 */
async function gameScreen(ctx: BotContext, user: User, key: GameKey): Promise<Screen> {
  const t = texts(user.language_code);
  const last = await ctx.store.lastSceneOf();
  return {
    text: t.gameScreen(key),
    reply_markup: {
      inline_keyboard: [
        [button(t.buttonStartScene, `rgo:${key}:${last}`)],
        [button(t.buttonBack, "scn")],
      ],
    },
  };
}

/**
 * Start a ready-made game: built from code in the user's language, in their
 * private chat, as theirs, with no session; nothing is saved to the library.
 * The scene goes in only if the user's newest scene is still the one the card
 * named and the chat is under its limit, in one statement.
 */
async function startGame(
  ctx: BotContext,
  user: User,
  key: GameKey,
  shown: number,
): Promise<{ note: string; again: boolean }> {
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
        ? { note: t.savedStartedAlready, again: true }
        : { note: t.scenesFull(ACTIVE_PER_CHAT), again: true };
    }
    if (error instanceof TelegramError) return { note: t.sceneStartRefused, again: true };
    throw error;
  }
  return { note: t.sceneStarted, again: false };
}

/** The chats this user holds as a guest: called there by a tag, never a member. */
async function guestChatsScreen(ctx: BotContext, user: User): Promise<Screen> {
  const t = texts(user.language_code);
  const chats = await ctx.store.guestChatsOf();
  const name = (chat: { title: string | null; id: number }) => chat.title ?? `#${chat.id}`;
  return {
    text: t.guestChatsScreen(
      chats.map((chat) => `${chat.others ? "🤖⚠️" : "🤖"} ${escapeHtml(name(chat))}`),
    ),
    reply_markup: {
      inline_keyboard: [
        ...chats.map((chat) => [button(name(chat), `q:${chat.id}`)]),
        [button(t.buttonBack, "cl")],
      ],
    },
  };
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
        [button(t.buttonGuestRelease, `qx:${chat.id}`)],
        [button(t.buttonBack, "gq")],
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
      t.helpScreen({ retention: ctx.config.retentionDays, privacyOn: !ctx.bot.canReadAll }),
      "main",
      user,
    );
  }
  if (!connected) return mainScreen(ctx, user);

  if (name === "groups") return groupsScreen(ctx, user);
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
        inline_keyboard: [[button(t.buttonConfirmWipe, "mwipey")], [button(t.buttonCancel, "mem")]],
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
            [button(t.buttonConfirmDelete, `mdy:${chatId}`)],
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
    return {
      text: t.confirmSignOutAll,
      reply_markup: {
        inline_keyboard: [
          [button(t.buttonConfirmSignOut, "outyes")],
          [button(t.buttonStopAllScenes, "scx")],
          [button(t.buttonCancel, "si")],
        ],
      },
    };
  }
  if (name === "outyes") {
    await signOutAll(ctx);
    return { ...(await signInsScreen(ctx, user)), note: t.disconnected };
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
  if (name === "personal") return staticScreen(t.personalScreen, "main", user);
  if (name === "cl") return routineScreen(ctx, user);
  if (name === "clh") return guideScreen(user);
  if (name === "clp") {
    await sendPrompt(ctx, user, t.routinePromptIntro);
    return { ...guideScreen(user), note: t.promptSent };
  }
  if (name === "clset") {
    await ctx.api.call("sendMessage", {
      chat_id: user.id,
      text: t.setRoutineAsk,
      parse_mode: "HTML",
    });
    return { ...(await routineScreen(ctx, user)), note: t.setRoutineNote };
  }
  if (name === "cldm" || name === "oadm" || name === "cxdm") {
    const claim = await ctx.store.getClaudeChat(user.id);
    if (claim) await ctx.store.releaseClaudeChat(user.id);
    else if (await ctx.store.hasAssistant()) {
      await ctx.store.claimClaudeChat(user.id);
    }
    return name === "cldm"
      ? routineScreen(ctx, user)
      : name === "oadm"
        ? openaiScreen(ctx, user)
        : codexScreen(ctx, user);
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
      return { ...(await assistantScreen(ctx, user)), note: t.providerFirst(PROVIDER_NAMES[kind]) };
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
  if (name === "oa") return openaiScreen(ctx, user);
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
  if (name === "oaset") {
    await ctx.api.call("sendMessage", {
      chat_id: user.id,
      text: t.openaiKeyAsk,
      parse_mode: "HTML",
    });
    return { ...(await openaiScreen(ctx, user)), note: t.openaiKeyNote };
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
          [button(t.buttonConfirmRemove, "oadely")],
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
  if (name === "rlnew" || name === "cxnew") {
    const token = relayToken();
    await ctx.store.setRelay(await tokenHash(token));
    const command = `curl -fsSL ${ctx.origin}/relay/install.sh | RELAY_TOKEN=${token}`;
    await ctx.api.call("sendMessage", {
      chat_id: user.id,
      text:
        name === "rlnew"
          ? t.relayInstall(`${command} RELAY_AGENT=claude bash`)
          : t.codexInstall(`${command} RELAY_AGENT=codex bash`),
      parse_mode: "HTML",
    });
    return name === "rlnew" ? relayScreen(ctx, user) : codexScreen(ctx, user);
  }
  if (name === "cx") return codexScreen(ctx, user);
  if (name === "cxsetup") {
    return {
      text: t.codexSetup,
      reply_markup: { inline_keyboard: [[button(t.buttonBack, "cx")]] },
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
          [button(t.buttonConfirmRemove, "cxdely")],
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
          [button(t.buttonConfirmRemove, "cldely")],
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
  if (name === "add") {
    return {
      text: t.addScreen(ctx.bot.username),
      reply_markup: {
        inline_keyboard: [
          [{ text: t.buttonAddToGroup, url: addToGroupUrl(ctx) }],
          [button(t.buttonBack, "main")],
        ],
      },
    };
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
          [button(t.buttonConfirmStopAll, "scxy")],
          [button(t.buttonCancel, "scn")],
        ],
      },
    };
  }
  if (name === "scxy") {
    const stopped = await stopAllScenes(ctx);
    return { ...(await scenesHub(ctx, user)), note: t.allScenesStopped(stopped) };
  }
  const game = /^(rg|rgo):(ttt|chk|chs)(?::(\d{1,15}))?$/.exec(name);
  if (game) {
    const key = game[2] as GameKey;
    if (game[1] === "rg" || game[3] === undefined) return gameScreen(ctx, user, key);
    const { note, again } = await startGame(ctx, user, key, Number(game[3]));
    return { ...(again ? await gameScreen(ctx, user, key) : await scenesHub(ctx, user)), note };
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
            [button(t.buttonConfirmDelete, `sdely:${row.id}:${page}`)],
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

  if (name === "gq") return guestChatsScreen(ctx, user);
  const guest = /^(q|qo|qoy|ql|qn|qk|qs|qx):(\d{1,12})(?::(\d{1,4}))?$/.exec(name);
  if (guest) {
    const key = GUEST_BASE + Number(guest[2]);
    const chat = await ctx.store.guestChatByKey(key);
    let claim = await ctx.store.getClaudeChat(key);
    // Turned off since: the list, not a stale screen.
    if (!chat || !claim) {
      return { ...(await guestChatsScreen(ctx, user)), note: t.menuGone };
    }
    const title = chat.title ?? `#${chat.id}`;
    if (guest[1] === "qx") {
      await releaseChat(ctx, key);
      return { ...(await guestChatsScreen(ctx, user)), note: t.guestReleased };
    }
    if (guest[1] === "qs") return startsScreen(ctx, user, key, title, `q:${chat.id}`);
    if (guest[1] === "qo") {
      if (!claim.others) {
        return {
          text: t.othersWarning(title),
          reply_markup: {
            inline_keyboard: [
              [button(t.buttonTurnOn, `qoy:${chat.id}`)],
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

  const group = /^(g|rv|gc|go|goy|gl|gn|gk|gs):(-?\d+)(?::(\d{1,4}))?$/.exec(name);
  if (group) {
    const chatId = Number(group[2]);
    const grant = (await ctx.store.listGrants()).find((g) => g.chat_id === chatId);
    // Gone already (left, or revoked from /groups): the list, not a stale screen.
    if (!grant) return { ...(await groupsScreen(ctx, user)), note: t.menuGone };
    const title = grant.title ?? String(grant.chat_id);
    if (group[1] === "rv") {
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
              [button(t.buttonTurnOn, `goy:${chatId}`)],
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
