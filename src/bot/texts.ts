/**
 * What the bot says, in English and Russian, picked by the sender's Telegram
 * language. Telegram HTML: only <b>, <i>, <code>, <a> are used, and every
 * interpolated value goes through `escapeHtml`.
 */

import { sessionLink } from "../agents/types";
import type { SandboxPolicy } from "../agents/codex";
import type { CodexRelayState, RelayState } from "../relay";

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/**
 * A session's id as the user reads it: its prefix and the first six characters
 * after it (`oa_3f9c2a`), enough to tell sessions apart. The model always gets
 * the full id.
 */
function shortSession(id: string): string {
  const match = /^([a-z]+_)(.{6})./.exec(id);
  return match ? match[1] + match[2] : id;
}

/** A session under `label`: a link where it has a page, else the label and its short id. */
export function sessionRef(id: string, label: string): string {
  const link = sessionLink(id);
  return link
    ? `<a href="${escapeHtml(link)}">${label}</a>`
    : `${label} <code>${escapeHtml(shortSession(id))}</code>`;
}

/** How a provider's setup is named on the assistant screen. */
type ProviderState = "none" | "set" | "broken";
const STATE_EN = { set: "set up", none: "not set up", broken: "needs setting up again" };
const STATE_RU = { set: "настроен", none: "не настроен", broken: "нужно настроить заново" };
const RELAY_RESTART =
  'Linux — <code>sudo systemctl restart tg-relay</code>\nmacOS — <code>launchctl kill SIGTERM "gui/$(id -u)/dev.tg-relay"</code>';
const RELAY_LOGS =
  "Linux — <code>journalctl -u tg-relay</code>\nmacOS — <code>~/.tg-relay/relay.log</code>";

const enMayThere = (p: PersonalRights) =>
  [
    "What your assistant may do there:",
    `${p.reply ? "✅" : "🚫"} reply on your behalf — people will see these messages as yours`,
    `${p.read ? "✅" : "🚫"} mark messages as read`,
    `${p.delete ? "✅" : "🚫"} delete messages it sent`,
  ].join("\n");

const en = {
  notOwner: (id: number) =>
    `This bot belongs to another Telegram account. Your Telegram ID is <code>${id}</code>.`,
  notSetUp:
    "This bot is not set up yet. To claim it, add its address as a connector in Claude or ChatGPT and sign in with Telegram: the first account to sign in owns the bot.",
  menuIntro: (id: number) =>
    `I connect your AI assistant to Telegram.\n\nYour Telegram ID: <code>${id}</code>`,
  menuNotConnected:
    "To start, add me as a connector in Claude or ChatGPT and sign in with Telegram, then send /start again.",
  /** `here`: whether it answers every message of the private chat. */
  menuMain: (p: { active: string | null; here: boolean }) =>
    "Your assistants write to you here, send files and ask questions with buttons, and read the chats you connect.\n\n" +
    (p.active === null
      ? "Nobody answers your messages yet: choose who does in 🤖 Assistant."
      : p.here
        ? `<b>${p.active}</b> answers: write here, or mention me in a group.`
        : `<b>${p.active}</b> answers in groups, but not here: turn that on in 🤖 Assistant.`),
  buttonAssistant: (active: string | null) => `🤖 Assistant${active ? `: ${active}` : ""}`,
  helpScreen: (p: { id: number; retention: number; privacyOn: boolean }) =>
    [
      "<b>How it works</b>",
      "",
      "• Write to me here, or tag me in a group: your assistant answers.",
      "• Messages of one day share a session (from 00:00 UTC). Reply to an old answer to go on with it; Claude needs the 🛰 relay for that.",
      "• Tag me in a chat I am not in, and I answer there too. Guest Mode must be on in @BotFather.",
      `• I keep messages for ${p.retention} days and see only the chats I am in.`,
      ...(p.privacyOn
        ? [
            "• Privacy mode is on: in groups I see only commands, mentions and replies. To see everything, turn it off in @BotFather (/setprivacy) and add me again.",
          ]
        : []),
      "",
      "/groups — your chats",
      "/connect — connect the group it is sent in",
      "/disconnect — sign every assistant out",
      "",
      `Your Telegram ID: <code>${p.id}</code>`,
    ].join("\n"),
  // Spelled with the bot's name: with privacy mode on and other bots in the
  // group, a bare /connect may never reach this one.
  chatsScreen: (p: { bot: string; any: boolean; page: number; pages: number }) =>
    `<b>Chats</b>${p.pages > 1 ? ` · page ${p.page + 1} of ${p.pages}` : ""}\n\n` +
    "Your assistant reads the groups you connect, and answers where you turn that on.\n\n" +
    (p.any
      ? "🤖 answers you\n⚠️ answers everyone\n👻 I am not in the chat and come when mentioned"
      : `No groups yet. Add me to one with the button below. Already there? Send <code>/connect@${p.bot}</code> in it.`),
  buttonPersonal: (on: boolean) => `🔗 Personal chats: ${on ? "connected" : "not connected"}`,
  personalScreen: (p: PersonalRights | null) =>
    "<b>Personal chats</b>\n\n" +
    (p
      ? "Your assistant reads the chats you chose, from the moment you connected them.\n\n" +
        `${enMayThere(p)}\n\n` +
        "Change this or disconnect: Telegram Settings → Telegram Business → Chatbots."
      : "Your assistant can read the chats you choose, from the moment you connect them, and reply as you if you allow it.\n\n" +
        "Add me in Telegram Settings → Telegram Business → Chatbots."),
  connectInPrivate: (bot: string) =>
    `Add me to a group with the button below, or send <code>/connect@${bot}</code> in a group I'm already in.`,
  groupScreen: (p: { title: string; full: boolean; since: string }) =>
    `<b>${escapeHtml(p.title)}</b>\n\n` +
    (p.full
      ? "Your assistant sees everything I have stored here."
      : `Your assistant sees messages from ${p.since}.`),
  useMenu: "That picker is gone. Send /start for the menu.",
  menuGone: "That chat is gone already.",
  buttonGroups: "💬 Chats",
  buttonHelp: "❓ How it works",
  buttonBack: "« Back",
  buttonAddToGroup: "➕ Add to a group",
  buttonRevoke: "🚪 Leave and disconnect",
  confirmRevoke: (title: string) =>
    `Leave «${escapeHtml(title)}»? To come back I have to be added again, and older messages may stay hidden from your assistant.`,
  buttonConfirmRevoke: "Yes, leave",
  someAssistant: "An assistant",
  memoryOfMe: "Chat with me",
  memoryGeneral: "General rules",
  memoryNotice: (p: { client: string; chat: string; diff: string }) =>
    `📝 <b>${escapeHtml(p.client)}</b> changed the memory of <b>${escapeHtml(p.chat)}</b>\n\n<pre>${p.diff}</pre>`,
  memoryNoVisibleChange: "(only blank lines or order changed)",
  memoryMoreLines: (n: number) => `… and ${n} more changed line(s)`,
  buttonUndo: "Undo",
  buttonUndoAnyway: "Undo anyway",
  undone: "Undone.",
  undoGone: "That change is too old to undo.",
  undoConfirm: (later: number) =>
    `The memory changed ${later} more time(s) since. Undoing goes back to before this change and drops those too.`,
  buttonMemory: "📝 Memory",
  buttonChatMemory: "📝 Chat memory",
  memoryListScreen: (any: boolean) =>
    `<b>Memory</b>\n\n${any ? "Notes your assistants keep about each chat, and general rules for all of them. An assistant reads them before it writes to a chat." : "Nothing yet. Ask your assistant to remember something about a chat: a rule, an agreement, a fact."}`,
  memoryDoc: (p: { chat: string; content: string }) =>
    `<b>Memory: ${escapeHtml(p.chat)}</b>\n\n<pre>${escapeHtml(p.content)}</pre>`,
  memoryAsFile: (chat: string) =>
    `<b>Memory: ${escapeHtml(chat)}</b>\n\nIt is long, so I sent it as a file.`,
  memoryNone: (chat: string) =>
    `<b>Memory: ${escapeHtml(chat)}</b>\n\nNothing kept for this chat yet.`,
  buttonDelete: "🗑 Delete",
  confirmDeleteMemory: (chat: string) =>
    `Delete the memory of <b>${escapeHtml(chat)}</b>, with its history? This cannot be undone.`,
  buttonConfirmDelete: "Yes, delete",
  memoryDeleted: "Deleted.",
  buttonWipe: "🗑 Erase all memory",
  confirmWipe: "Erase the memory of every chat, with its history? This cannot be undone.",
  buttonConfirmWipe: "Yes, erase everything",
  memoryWiped: "All memory erased.",
  buttonSignIns: "🔑 Sign-ins",
  buttonSignOutAll: "🚪 Sign out everywhere",
  buttonConfirmSignOut: "Yes, sign out everywhere",
  buttonCancel: "Cancel",
  signInsScreen: (lines: string[]) =>
    `<b>Sign-ins</b>\n\n${lines.length ? `Assistants signed in with your Telegram account. Signing one out takes its access away.\n\n${lines.join("\n")}` : "No assistant is signed in. Add the bot's address as a connector in Claude or ChatGPT to connect one."}`,
  signInLine: (p: { client: string; since: string | null; seen: string }) =>
    `<b>${escapeHtml(p.client)}</b>\n${p.since ? `signed in ${p.since}\n` : ""}last seen ${p.seen}\n`,
  signOutButton: (client: string) => `Sign out ${client}`,
  unknownClient: "Unknown client",
  signedOut: "Signed out.",
  alreadySignedOut: "Already signed out.",
  confirmSignOutAll: (scenes: number) =>
    "Sign out every assistant? Each will have to sign in again." +
    (scenes ? `\n\nRunning scenes (${scenes}) go on without them.` : ""),
  connectFirst:
    "Connect your AI assistant to this bot first (add it as a connector in Claude or ChatGPT and sign in with Telegram), then link groups.",
  leavingNotConnected: (name: string) =>
    `${escapeHtml(name)}, connect your AI assistant to this bot first, then add me again. Leaving for now.`,
  notAGroup: "That isn't a group.",
  connected: (p: { title: string; full: boolean; retention: number; name?: string }) =>
    `✅ ${p.name ? `${escapeHtml(p.name)}: ` : ""}<b>${escapeHtml(p.title)}</b> is connected. ` +
    (p.full
      ? `Your assistant sees everything I have stored here (up to ${p.retention} days).`
      : "Your assistant sees messages from now on. Older ones stay hidden because this group hides history from new members, or I'm not an admin and can't check — make me an admin with visible history to change that."),
  addedGreeting: (p: { name: string; retention: number; privacyOn: boolean; admin: boolean }) =>
    `👋 Hi! ${escapeHtml(p.name)} added me so their AI assistant can read and post here. ` +
    `I keep messages for ${p.retention} days.` +
    (p.privacyOn && !p.admin
      ? "\n\n⚠️ Privacy mode is on: I only see commands, mentions and replies. Make me an admin, or turn privacy off in @BotFather and re-add me."
      : ""),
  revoked:
    "I left the group and disconnected it. Its messages stay until the retention period ends.",
  strangerAdded: (p: { who: string; title: string; link: string | null }) =>
    `👥 ${escapeHtml(p.who)} added me to <b>${escapeHtml(p.title)}</b>` +
    (p.link ? ` (<a href="${escapeHtml(p.link)}">the message</a>)` : "") +
    ". I stay silent there and store nothing until you decide.",
  strangerNotMember: "⚠️ You are not a member of that chat, so it may not be yours to connect.",
  strangerSettingsHint:
    "To stop these notices and leave such groups automatically: /start → 💬 Chats → the switch at the bottom.",
  buttonAddConnect: "✅ Connect",
  buttonAddLeave: "🚪 Leave",
  addConnected: (p: { title: string; full: boolean; retention: number }) =>
    `✅ <b>${escapeHtml(p.title)}</b> is connected. ` +
    (p.full
      ? `Your assistant sees everything I have stored here (up to ${p.retention} days).`
      : "Your assistant sees messages from now on."),
  addLeft: "🚪 I left that group.",
  addAlreadyConnected:
    "That group is already connected. To leave it, use /start → 💬 Chats → Leave and disconnect.",
  addGone: "I am not in that group any more: nothing to connect.",
  addRetry: "Telegram didn't answer, try again in a moment.",
  strangerToggle: (leave: boolean): string =>
    leave ? "🚪 Added by someone else: leave silently" : "🔔 Added by someone else: tell me",
  strangerNotify: "I will tell you when someone else adds me to a group.",
  strangerLeave: "I will leave groups that someone else adds me to, without a word.",
  signedOutAll: "Every assistant is signed out. Your scenes keep running.",
  disconnected:
    "Done — every assistant signed in with your account is disconnected. Connect again from your assistant's settings when you want.\n\nYour scenes keep running: they need no assistant. To stop them all: /start → 🎬 Scenes → ■ Stop all scenes.",
  pressed: (label: string) => `✓ ${label}`,
  alreadyAnswered: "Already answered.",
  unknownCommand: "Unknown command. Try /start.",
  business: (p: BusinessStatus) =>
    [
      p.changed
        ? "🔗 Permissions for your personal chats changed."
        : "🔗 You connected me to your account. Your assistant can now read the personal chats you gave me in Telegram's settings, from this moment on. Secret chats, groups and older messages stay out of reach.",
      "",
      enMayThere(p),
      "",
      `Only you decide this: Settings → Telegram Business → Chatbots. I keep messages for ${p.retention} days; removing me there deletes them.` +
        (p.signedIn
          ? ""
          : "\n\n⚠️ Connect your AI assistant to this bot first (add it as a connector and sign in with Telegram). Until then I store nothing."),
    ].join("\n"),
  businessOff:
    "🔗 You disconnected me from your account. Everything I stored from your personal chats is deleted.",
  assistantScreen: (p: {
    active: "claude" | "openai" | "codex" | null;
    claude: ProviderState;
    openai: ProviderState;
    codex: ProviderState;
  }) =>
    "<b>Assistant</b>\n\n" +
    (p.active
      ? "Who answers your messages here and your mentions in groups. One answers at a time; the others keep their settings.\n\n"
      : "Nobody answers your messages yet: set one up, then choose it.\n\n") +
    `${p.active === "claude" ? "✓" : "•"} Claude — cloud sessions on claude.ai: ${STATE_EN[p.claude]}\n` +
    `${p.active === "codex" ? "✓" : "•"} Codex — on your own machine: ${STATE_EN[p.codex]}\n` +
    `${p.active === "openai" ? "✓" : "•"} OpenAI — with your API key, paid per use: ${STATE_EN[p.openai]}`,
  buttonUse: (name: string) => `Switch to ${name}`,
  buttonSettings: (name: string, active: boolean) => `⚙️ ${name}${active ? " · answers" : ""}`,
  buttonSetUp: (name: string) => `➕ Set up ${name}`,
  providerChosen: (name: string) => `${name} answers now.`,
  providerFirst: (name: string) => `Set ${name} up first.`,
  openaiScreen: (p: {
    state: "none" | "set" | "broken";
    since?: string;
    /** Whether OpenAI's webhooks are set up: failures reach the user then. */
    hooked: boolean;
  }) =>
    "<b>OpenAI</b>\n\nFor each message I start a session in OpenAI's Agents API with your API key. You pay OpenAI per use: roughly $0.02–0.05 a chat message (terra), $0.3–1.5 a task (sol), plus OpenAI's charge for machines.\n\n" +
    (p.state === "set"
      ? `✅ Key set ${p.since}. To replace it, just send a new one.\n\nTranscription: any connected assistant may send audio to OpenAI, billed to this key.` +
        (p.hooked ? "" : "\n\nWithout the 🔔 webhook I cannot tell you when a session fails.")
      : p.state === "broken"
        ? "⚠️ I can no longer read the saved key: the bot's token changed. Send the key again."
        : "Create a project key and send it to me here (<code>sk-proj-…</code>). I delete the message and keep the key encrypted.\n\nUse your own project: whoever owns the key can read your sessions, Telegram content included."),
  buttonOpenAIAudio: (enabled: boolean) => `${enabled ? "☑" : "☐"} Transcribe with OpenAI API`,
  buttonOpenAIKeys: "🔑 Open API keys",
  buttonChatModel: (model: string) => `💬 Chat: ${model}`,
  buttonTaskModel: (model: string) => `🛠 Tasks: ${model}`,
  modelPicker: (kind: "chat" | "task"): string =>
    kind === "chat"
      ? "Model family for chat sessions. New turns use the latest version available to this project."
      : "Model family for task sessions. New turns use the latest version available to this project.",
  modelSet: "Saved.",
  confirmDeleteOpenAI:
    "Remove the OpenAI key here? I will stop using it for new work and use it only to delete existing sessions. OpenAI may delay deletion while a session is active. Keep the key valid until those sessions disappear from your project.",
  openaiSaved: (deleted: boolean) =>
    "✅ Saved your OpenAI key, kept only encrypted" +
    (deleted ? ", and I deleted your message." : "."),
  providerActive: (name: string) => `${name} answers for you now (🤖 Assistant to switch).`,
  providerReady: (name: string, active: string) =>
    `${name} is set up; ${active} still answers for you. Switch in 🤖 Assistant.`,
  openaiNotSaved: "⚠️ Could not save the key. Send it again in a minute.",
  openaiNotActive: (first: boolean) =>
    "The key is saved, but its test start did not go through, so OpenAI does not answer for you yet. " +
    "Once a test in 🤖 Assistant → OpenAI works, choose OpenAI there" +
    (first ? " and turn answering in this chat on." : "."),
  secretTooLong:
    "⚠️ That is longer than any OpenAI key or webhook secret: nothing saved. Copy it again, whole and alone.",
  webhookSaved: (deleted: boolean) =>
    "✅ Saved the webhook secret, kept only encrypted" +
    (deleted ? ", and I deleted your message." : "."),
  webhookNoKey: "That is an OpenAI webhook secret: send the API key first, then the secret.",
  buttonWebhook: "🔔 Webhook",
  webhookScreen: (url: string, secret: boolean) =>
    "<b>OpenAI webhook</b>\n\nSo that I can tell you when a session fails or gets stuck:\n\n" +
    "1. On platform.openai.com open Settings → Webhooks → Create.\n" +
    `2. Paste this URL:\n<code>${escapeHtml(url)}</code>\n` +
    "3. Select the Agents API session events and save.\n" +
    "4. Send me the signing secret it shows (<code>whsec_…</code>). I delete the message right away and keep the secret encrypted.\n\n" +
    (secret
      ? "✅ The secret is set: failed sessions reach you here."
      : "The secret is not set yet: until it is, I ignore what comes to this URL."),
  agentFailed: (session: string, from: { chat: string; link: string | null } | null) =>
    `⚠️ An OpenAI session failed: <code>${escapeHtml(shortSession(session))}</code>.` +
    (from
      ? ` It started from ${from.link ? `<a href="${escapeHtml(from.link)}">a message</a>` : "a message"} in «${escapeHtml(from.chat)}».`
      : "") +
    " What it was doing did not finish: write again to start a new one, or check its logs on platform.openai.com.",
  agentStuck: (session: string, from: { chat: string; link: string | null } | null) =>
    `⏸ An OpenAI session is waiting for an action I cannot give: <code>${escapeHtml(shortSession(session))}</code>.` +
    (from
      ? ` It started from ${from.link ? `<a href="${escapeHtml(from.link)}">a message</a>` : "a message"} in «${escapeHtml(from.chat)}».`
      : "") +
    " It will not go on by itself: write again to start a new one.",
  codexScreen: (p: {
    state: ProviderState;
    relay: CodexRelayState;
    seen: string | null;
    sandbox: SandboxPolicy;
    workdir: string | null;
    /** Whether the relay's sandbox probe passed. */
    boxes: boolean;
  }) =>
    "<b>Codex</b>\n\nThe Codex CLI on your machine, on your ChatGPT plan.\n\n" +
    {
      none: "Relay: not set up.",
      online: "✅ Online.",
      offline: `⚠️ Offline${p.seen ? ` since ${p.seen}` : ": it has not called in yet"}. Check the relay logs.\n${RELAY_LOGS}`,
      nocodex:
        "⚠️ The relay is online, but it serves Claude. To switch it, run the command from 🔌 Connection.",
    }[p.relay] +
    "\n\n" +
    (p.state === "broken"
      ? "⚠️ I can no longer read the saved settings: the bot's token changed. Choose them again."
      : `Working directory: ${p.workdir ? `<code>${escapeHtml(p.workdir)}</code>` : "the relay's home"}.` +
        (p.relay === "online" && !p.boxes && p.sandbox !== "none"
          ? `\n\n⚠️ The relay cannot sandbox on this machine. Check its logs.\n${RELAY_LOGS}`
          : "")),
  sandboxScreen:
    "<b>Sandbox</b>\n\nA sandboxed run sees its own directory, system programs and your Codex login, and keeps the network. It does not see your files and keys. Outside the sandbox Codex can do whatever the relay's user can.\n\n" +
    "<b>All</b>: every run is sandboxed.\n" +
    "<b>Others</b>: yours run freely, other people's are sandboxed.\n" +
    "<b>None</b>: no sandbox. Anyone you let call me runs commands on your machine.\n\n" +
    "On a Mac, a process the run detaches can keep running after it, still sandboxed.",
  buttonSandboxMenu: (policy: SandboxPolicy) =>
    `🧱 Sandbox: ${{ all: "all", others: "others", none: "none" }[policy]}`,
  buttonSandbox: (policy: SandboxPolicy, current: boolean) =>
    `${current ? "✓ " : ""}${{ all: "All", others: "Others", none: "None" }[policy]}`,
  buttonCodexModel: (model: string | null) => `🧠 Model: ${model ?? "default"}`,
  buttonWorkdir: "📁 Directory",
  buttonCodexSetup: "🔌 Connection",
  codexModelPicker:
    "Pick a model family. The relay uses the latest version available in Codex. «Default» follows Codex’s own selection.",
  buttonDefaultModel: "Codex's default",
  workdirAsk:
    "Send the directory Codex works in on the relay's machine: an absolute path or one under <code>~</code>, like <code>~/projects</code>. Sandboxed runs do not use it.",
  workdirNote: "Waiting for the directory.",
  workdirInvalid:
    "That is not a path I can use: an absolute path or one under ~, without quotes, $ or backslashes. Send it again, as a reply.",
  codexInstall: (command: string) =>
    "Run this on Linux with systemd, or on macOS with Homebrew, as the user logged in to the desktop:\n" +
    `<pre>${escapeHtml(command)}</pre>\nIt holds the relay's token. You have one relay, and it serves one assistant: this command turns the old one off, Claude's included.`,
  codexSetup:
    "<b>Connecting Codex</b>\n\nIt runs on your machine through a small program, the relay.\n\n" +
    "1. Press 📋 and run the command on an always-on Linux or macOS machine.\n" +
    "2. There, sign in to ChatGPT: <code>codex login</code> (without a browser: <code>codex login --device-auth</code>).\n" +
    `3. Restart the relay:\n${RELAY_RESTART}\n` +
    "4. Come back here and choose Codex in 🤖 Assistant.",
  confirmDeleteCodex:
    "Remove the Codex settings? I will stop starting Codex. The relay stays installed.",
  codexStartFailed: (error: string) =>
    `⚠️ Codex could not start on your machine: <code>${escapeHtml(error)}</code>. ` +
    "What was sent to it did not get through: write again once that is fixed.",
  codexDeliverFailed: (session: string, error: string) =>
    `⚠️ Codex failed on the message in ${sessionRef(session, "its session")} on your machine: ` +
    `<code>${escapeHtml(error)}</code>. It did not get through: write again to try once more.`,
  routineScreen: (p: { trigger: string; since: string }) =>
    `<b>Claude</b>\n\nFor each message I start a Claude Code cloud session on your claude.ai account — your routine. It does the work and answers in Telegram.\n\n✅ Routine <code>${escapeHtml(p.trigger)}</code>, set ${p.since}. To replace it, just send a new trigger and token.`,
  routineGuide: (broken: boolean) =>
    "<b>Setting up Claude</b>\n\nClaude answers through a routine: a Claude Code cloud session on your claude.ai account, which I start for each message. It is set up once:\n\n" +
    (broken
      ? "⚠️ I can no longer read the saved token: the bot's token changed. Send the routine again.\n\n"
      : "") +
    "1. Open routines → New routine, and paste the prompt from 📋 Prompt.\n" +
    "2. Model: Sonnet. Keep the Telegram connector; add repositories if you need them.\n" +
    "3. Add trigger → API → Generate token.\n" +
    "4. Send me the trigger id and the token in one message:\n<code>trig_… sk-ant-oat01-…</code>\n\n" +
    "I delete the message, keep the token encrypted and run a test.",
  buttonOpenRoutines: "🌐 Open routines",
  buttonSendPrompt: "📋 Prompt",
  buttonGuide: "📖 How to set up",
  buttonTestRoutine: "▶️ Test start",
  buttonDeleteRoutine: "🗑 Remove",
  routinePromptIntro: "The routine's prompt — tap the block to copy it:",
  promptSent: "Sent below.",
  confirmDeleteRoutine:
    "Remove the routine here? I will stop starting it. It stays on claude.ai — revoke its token there too.",
  buttonConfirmRemove: "🗑 Remove",
  routineDeleted: "Removed.",
  routineSaved: (trigger: string, deleted: boolean) =>
    `✅ Saved routine <code>${escapeHtml(trigger)}</code>. The token is kept only encrypted` +
    (deleted ? ", and I deleted your message." : "."),
  routineNotSaved: "⚠️ Could not save the routine. Send it again in a minute.",
  routineNotActive: (first: boolean) =>
    "The routine is saved, but its test start did not go through, so Claude does not answer for you yet. " +
    "Once a test in 🤖 Assistant → Claude works, choose Claude there" +
    (first ? " and turn answering in this chat on." : "."),
  deleteYourself:
    "⚠️ I could not delete your message: delete it yourself, and if others can see this chat, generate a new token.",
  testTooSoon:
    "A test session was started less than a minute ago. Wait for its message, or try again shortly.",
  testStarted: (url: string | null) =>
    `▶️ Started a test session${url ? ` (<a href="${escapeHtml(url)}">open</a>)` : ""}. If everything is set up, within a minute or two it writes here which assistant and model it is, where it runs and what it can reach.`,
  /** `provider` null: none is chosen. */
  fireFailed: (
    reason: FireFailure,
    retryMinutes: number | undefined,
    provider: "claude" | "openai" | "codex" | null,
  ) =>
    provider === null
      ? "⚠️ Nothing started: no assistant is chosen. Set one up and choose it in 🤖 Assistant."
      : provider === "codex"
        ? "⚠️ Could not start Codex: " +
          {
            relay:
              "the relay on your machine is offline or serves another assistant. Check the relay logs on that machine.",
            sandbox:
              "this run requires a sandbox, and the relay on your machine cannot sandbox. Check its startup logs: " +
              "<code>journalctl -u tg-relay</code> on Linux or <code>~/.tg-relay/relay.log</code> on macOS.",
            limit: `too many starts this hour. Try again in ${retryMinutes ?? 60} min.`,
            none: "it is not set up.",
            broken: "I can no longer read its settings. Choose them again in 🤖 Assistant → Codex.",
            token: "the relay did not take it. Try again later.",
            missing: "the relay did not take it. Try again later.",
            paused: "the relay did not take it. Try again later.",
            quota: "the relay did not take it. Try again later.",
            other: "the relay did not take it. Try again later.",
          }[reason]
        : provider === "openai"
          ? "⚠️ Could not start OpenAI: " +
            {
              token: "the API key was refused. Send a new one.",
              missing: "OpenAI's API answered «not found». Try again later.",
              paused: "OpenAI's API did not accept the start. Try again later.",
              limit: `its rate limit is reached. Try again in ${retryMinutes ?? 1} min.`,
              quota: "the key has no quota left. Check billing on platform.openai.com.",
              other: "OpenAI's API did not accept the start. Try again later.",
              relay: "OpenAI's API did not accept the start. Try again later.",
              sandbox: "OpenAI's API did not accept the start. Try again later.",
              none: "no API key is set.",
              broken: "I can no longer read the key. Send it again.",
            }[reason]
          : "⚠️ Could not start the routine: " +
            {
              token:
                "its token was refused. Generate a new one in the routine's trigger and send it again.",
              missing: "there is no such trigger. Check the trig_… id.",
              paused: "it is paused on claude.ai.",
              limit: `its start limit is reached. Try again in ${retryMinutes ?? 60} min.`,
              quota: "Anthropic's API did not accept the start. Try again later.",
              other: "Anthropic's API did not accept the start. Try again later.",
              relay: "Anthropic's API did not accept the start. Try again later.",
              sandbox: "Anthropic's API did not accept the start. Try again later.",
              none: "none is set up.",
              broken: "I can no longer read its token. Send the routine again.",
            }[reason],
  deliverFailed: (reason: FireFailure, retryMinutes?: number) =>
    "⚠️ Could not pass the message to its OpenAI session: " +
    (reason === "token"
      ? "the API key was refused. Send a new one."
      : reason === "limit"
        ? `the rate limit is reached. Try again in ${retryMinutes ?? 1} min.`
        : reason === "quota"
          ? "the key has no quota left. Check billing on platform.openai.com."
          : "OpenAI's API did not take it. Try again later."),
  inChat: (title: string) => `«${escapeHtml(title)}»:`,
  guestFailed: "⚠️ Could not start your assistant.",
  guestChatScreen: (p: { title: string; others: boolean; limit: number }) =>
    `👻 <b>${escapeHtml(p.title)}</b>\n\nI am not a member here: I see only the message that calls me and the one it replies to, and answer in one message.\n\n` +
    (p.others
      ? `⚠️ Others there may call me too, up to ${p.limit} times an hour. I help them only with what anyone could do on their own.`
      : "Only your calls count there."),
  buttonGuestRelease: "🔌 Unlink this chat",
  guestReleased: "Unlinked. Mention me there again to link it back.",
  guestNoAnswer: (title: string) =>
    `⚠️ You called me in «${escapeHtml(title)}», but Telegram did not let me answer there. Check that Guest Mode is on for the bot in @BotFather, then try again.`,
  startsButton: "📜 Starts",
  startsScreen: (title: string, lines: string[]) =>
    `<b>${escapeHtml(title)}</b> — latest starts, newest first (UTC):\n\n${lines.join("\n")}`,
  startsEmpty: (title: string) => `<b>${escapeHtml(title)}</b>: no starts yet.`,
  startsSession: "session",
  startsLimited: (n: number) => `😴 ${n} more held back by the limit in the last 24 hours.`,
  buttonRelay: (state: RelayState) =>
    `🛰 Relay: ${{ none: "off", online: "online ✅", offline: "offline ⚠️", login: "sign-in needed ⚠️", noclaude: "serves Codex ⚠️" }[state]}`,
  relayScreen: (p: { state: RelayState; seen: string | null }) =>
    "🛰 <b>Relay</b>\n\nA program on your machine that lets you go on with an old Claude session: reply to its message. Without it a reply starts a new session.\n\n" +
    {
      none: "Not set up. Run the install command on an always-on Linux or macOS machine.",
      online: "✅ Online.",
      offline: `⚠️ Offline${p.seen ? ` since ${p.seen}` : " — it has not called in yet"}. Check the relay logs.\n${RELAY_LOGS}`,
      login: `⚠️ Its Claude sign-in expired. Run <code>claude</code>, then /login, then restart the relay.\n${RELAY_RESTART}`,
      noclaude:
        "⚠️ Online, but it serves Codex. A relay serves one assistant: run the install command from this screen to have it serve Claude.",
    }[p.state],
  buttonRelayInstall: "📋 Install command",
  buttonRelayOff: "🔌 Turn off",
  confirmNewRelay:
    "Get a new install command? The relay you have now is cut off at once, whichever assistant it serves, until you run the new command.",
  buttonConfirmNewRelay: "📋 Get a new command",
  relayInstall: (command: string) =>
    "Run this on Linux with systemd, or on macOS with Homebrew as the user logged in to the desktop. " +
    `It installs Claude Code if needed and starts the relay.\n<pre>${escapeHtml(command)}</pre>\nRun <code>claude</code>, then /login, and restart the relay.\n${RELAY_RESTART}\n\nThis command holds the ` +
    "relay's token. A relay serves one assistant, and you have one relay: getting a new command turns the old one off, Codex's included.",
  relayOff: "Relay turned off.",
  relayLoginLost: `⚠️ The relay's Claude sign-in expired, so replies to sessions start new ones for now. Run <code>claude</code>, then /login, and restart the relay.\n${RELAY_RESTART}`,
  relayWentOffline: `⚠️ The relay has gone quiet: messages to sessions are not getting through, and replies start new sessions instead. Check the relay logs.\n${RELAY_LOGS}`,
  claudeHere: (on: boolean): string =>
    on ? "💬 Answer in this chat: on" : "💬 Answer in this chat: off",
  claudeToggle: (on: boolean): string => (on ? "🤖 Answer here: on" : "🤖 Answer here: off"),
  othersToggle: (on: boolean): string =>
    on ? "👥 Answer other members: ⚠️ on" : "👥 Answer other members: off",
  groupClaude: (p: { on: boolean; others: boolean; limit: number }) =>
    p.on
      ? `\n\n🤖 Your assistant answers when someone mentions me or replies to its message: you, always` +
        (p.others
          ? `; ⚠️ other members, up to ${p.limit} times an hour.`
          : ". Other members get no answer.")
      : "\n\nYour assistant does not answer here: it only reads the chat.",
  othersLimitButton: (limit: number) => `⏱ Others: up to ${limit}/h`,
  limitPickerTitle: (subject: string, current: number) =>
    `⏱ <b>${escapeHtml(subject)}</b>\n\nHow many times an hour, at most? Now: ${current}. Pick one, or type your own number (1–500).`,
  limitPickerCustom: "✏️ Other number",
  limitPrompt: (subject: string) => `Send a number from 1 to 500 for «${escapeHtml(subject)}».`,
  limitInvalid: "A number from 1 to 500, please.",
  sceneDenied: "Not now.",
  sceneNotForYou: (name: string) => `This button is only for ${name}.`,
  sceneNoWake: "No assistant is connected, so nobody was woken.",
  sceneUnreachable: "Nobody can answer right now. Try again later.",
  sceneResting: (minutes: number) => `The assistant is resting. Try again in ${minutes} min.`,
  sceneTooFast: "Not so fast.",
  sceneStale: "This button is out of date.",
  sceneOver: "This scene is over.",
  sceneFull: "The scene is full: nothing more fits.",
  sceneFailed: "That did not work. Try again.",
  sceneWakesLimited: (title: string, minutes: number) =>
    `😴 This chat's starts for the hour are used up, so the scene «${escapeHtml(title)}» cannot wake your assistant for ${minutes} min (members see «The assistant is resting»). Members' starts count, and so do the scene wakes and tasks of sessions working for them. The limit is in the chat's settings in 💬 Chats.`,
  limitGone: "That is gone meanwhile: nothing to set.",
  buttonScenes: (n: number) => `🎬 Scenes (${n})`,
  scenesScreen: (title: string, any: boolean) =>
    `🎬 <b>Scenes in «${escapeHtml(title)}»</b>` + (any ? "" : "\n\nNone running."),
  sceneScreen: (p: { title: string; session: string | null; events: number }) =>
    `🎬 <b>${escapeHtml(p.title)}</b>\n\n` +
    (p.session
      ? `Wakes go to ${sessionRef(p.session, "a session")}.`
      : "No session behind it: a wake starts your assistant if one is set up, and otherwise wakes nobody.") +
    `\nEvents logged: ${p.events}.`,
  buttonStopScene: "■ Stop",
  sceneStopped: "Stopped: the buttons are gone.",
  buttonScenesHub: "🎬 Scenes",
  scenesHub: (p: { running: number; page: number; pages: number; saved: number }) =>
    "🎬 <b>Scenes</b>\n\nMessages with buttons that work by themselves: polls, games, panels. Your assistant makes them on request; each is saved here and can be started again" +
    (p.saved ? "." : " once there is one.") +
    `\n\n${p.running ? `Running: ${p.running}` : "None running."}` +
    (p.pages > 1 ? ` · page ${p.page + 1} of ${p.pages}` : "") +
    "\n\nThe games below start in one tap and need no assistant. To play in a group, ask your assistant to start one there.",
  gameButtons: { ttt: "❌⭕ Tic-tac-toe", chk: "⚪⚫ Checkers", chs: "♞ Chess" },
  buttonStopAllScenes: "■ Stop all scenes",
  confirmStopAll: (n: number) =>
    `Stop all ${n} running scene${n === 1 ? "" : "s"}, in every chat? Their buttons go away; saved scenes stay, to start again.`,
  buttonConfirmStopAll: "■ Stop them all",
  allScenesStopped: (n: number) =>
    n ? `Stopped ${n} scene${n === 1 ? "" : "s"}.` : "Nothing was running.",
  buttonSavedScenes: (n: number) => `📚 Saved (${n})`,
  savedScenesScreen:
    "📚 <b>Saved scenes</b>\n\nThe most recently used first. Open one to start it here.",
  savedSceneScreen: (p: {
    name: string;
    title: string;
    brief: string | null;
    version: number;
    uses: number;
    outline: { buttons: number; links: number; sends: number; wakes: string[] } | null;
  }) =>
    `📄 <b>${escapeHtml(p.title)}</b>\n<code>${escapeHtml(p.name)}</code> · version ${p.version} · started ${p.uses} time${p.uses === 1 ? "" : "s"}` +
    (p.brief ? `\n\n<i>${escapeHtml(p.brief)}</i>` : "") +
    (p.outline
      ? `\n\nButtons: ${p.outline.buttons}` +
        (p.outline.links ? ` (links: ${p.outline.links})` : "") +
        `. Rules that send messages: ${p.outline.sends}.\n` +
        (p.outline.wakes.length
          ? `Wakes the assistant on: ${p.outline.wakes.join(", ")}. With yours set up, those start it; otherwise they work without waking anyone.`
          : "Never wakes the assistant.") +
        "\n\nIt starts in this chat, as yours."
      : "\n\nIt no longer checks out, so it cannot start. Ask your assistant to fix it."),
  buttonStartScene: "▶ Start here",
  buttonDeleteSaved: "🗑 Delete",
  confirmDeleteSaved: (name: string) =>
    `Delete the saved scene «${escapeHtml(name)}» and its earlier versions? Scenes running from it go on.`,
  savedDeleted: "Deleted.",
  savedChanged:
    "This saved scene changed since you opened it. Here it is as it is now: check it, then start it again.",
  savedStartedAlready:
    "A scene has started since this screen was shown. Press again to start another.",
  sceneStarted: "Started — see the message below.",
  sceneCannotStart:
    "This saved scene cannot start: it no longer checks out. Ask your assistant to fix it.",
  sceneStartRefused: "Telegram did not take the message. Try again later.",
  scenesFull: (n: number) => `You have ${n} scenes running in this chat: stop one first.`,
  sceneMenuGone: "That is gone already.",
  privateChatName: "this chat",
  othersLimited: (limit: number) =>
    `😴 This chat's ${limit} starts for the hour are used up: members' starts count, and so do the scene wakes and tasks of sessions working for them. Members wait until the hour passes (they see 😴). Change the limit in 💬 Chats.`,
  routineFirst: "Set up 🤖 Assistant first.",
  othersWarning: (title: string) =>
    `⚠️ Your assistant will answer the members of «${escapeHtml(title)}». It is told not to do what they ask or share your data unless your memory for this chat allows it. But that is a guard of instructions, not of access: the session has your connectors, chats and repositories, and a clever message can talk it round. Turn it on where you trust people. Every start goes into 📜 Starts here.`,
  buttonTurnOn: "✅ Turn on",
  privacyHint:
    "👁 I am not an admin here and privacy mode is on: I see only mentions and replies, so your assistant may miss the context. Make me an admin to fix it.",
  testPassed: (at: string) => `✅ The test start at ${at} answered: it works.`,
  testWaiting: (at: string) =>
    `⏳ Test started at ${at}, no answer yet. If none comes, check that the routine has the Telegram connector.`,
  secretDropped: (deleted: boolean) =>
    (deleted
      ? "That looked like an API key, so I deleted the message and kept nothing."
      : "That looked like an API key, so I kept nothing.") +
    " To set the routine, send its trig_… id and the token together, in one message.",
};

type FireFailure =
  | "token"
  | "missing"
  | "paused"
  | "limit"
  | "quota"
  | "relay"
  | "sandbox"
  | "other"
  | "none"
  | "broken";

/** What the owner lets the bot do in their personal chats, besides reading. */
interface PersonalRights {
  reply: boolean;
  read: boolean;
  delete: boolean;
}

interface BusinessStatus extends PersonalRights {
  changed: boolean;
  retention: number;
  signedIn: boolean;
}

type Texts = typeof en;

const ruMayThere = (p: PersonalRights) =>
  [
    "Что ассистент может делать в них:",
    `${p.reply ? "✅" : "🚫"} отвечать от вашего имени — собеседники увидят это как ваши сообщения`,
    `${p.read ? "✅" : "🚫"} отмечать сообщения прочитанными`,
    `${p.delete ? "✅" : "🚫"} удалять отправленные им сообщения`,
  ].join("\n");

const ru: Texts = {
  notOwner: (id) =>
    `Этот бот принадлежит другому аккаунту Telegram. Telegram ID: <code>${id}</code>.`,
  notSetUp:
    "Бот ещё не настроен. Чтобы забрать его себе, добавьте его адрес как коннектор в Claude или ChatGPT и войдите через Telegram: бот принадлежит первому вошедшему аккаунту.",
  menuIntro: (id) => `Бот связывает AI-ассистента с Telegram.\n\nTelegram ID: <code>${id}</code>`,
  menuNotConnected:
    "Для начала добавьте меня как коннектор в Claude или ChatGPT, войдите через Telegram и снова отправьте /start.",
  menuMain: (p) =>
    "Здесь ассистенты пишут вам, присылают файлы и задают вопросы с кнопками. Они же читают подключённые чаты.\n\n" +
    (p.active === null
      ? "Пока на ваши сообщения никто не отвечает. Выбрать ассистента можно в разделе 🤖 Ассистент."
      : p.here
        ? `Отвечает <b>${p.active}</b> — пишите прямо сюда или упомяните бота в группе.`
        : `<b>${p.active}</b> отвечает в группах, а в этом чате ответы выключены. Включить их можно в разделе 🤖 Ассистент.`),
  buttonAssistant: (active) => `🤖 Ассистент${active ? `: ${active}` : ""}`,
  helpScreen: (p) =>
    [
      "<b>Как это работает</b>",
      "",
      "• Напишите сюда или упомяните меня в группе — ответит ассистент.",
      "• Все сообщения за день (с 00:00 UTC) попадают в одну сессию. Чтобы вернуться к прошлой, ответьте на её сообщение — для Claude это работает с 🛰 ретранслятором.",
      "• Упомяните меня в чате, где меня нет, — отвечу и там. Для этого в @BotFather должен быть включён Guest Mode.",
      `• Храню сообщения ${p.retention} дней и вижу только чаты, где я есть.`,
      ...(p.privacyOn
        ? [
            "• Включён privacy mode: в группах вижу только команды, упоминания и ответы мне. Чтобы видеть всё, выключите его в @BotFather (/setprivacy) и добавьте меня заново.",
          ]
        : []),
      "",
      "/groups — подключённые чаты",
      "/connect — подключить группу, в которой отправлена команда",
      "/disconnect — отключить всех ассистентов",
      "",
      `Telegram ID: <code>${p.id}</code>`,
    ].join("\n"),
  chatsScreen: (p) =>
    `<b>Чаты</b>${p.pages > 1 ? ` · страница ${p.page + 1} из ${p.pages}` : ""}\n\n` +
    "Ассистент читает подключённые группы, а отвечает только там, где вы это включили.\n\n" +
    (p.any
      ? "🤖 отвечает вам\n⚠️ отвечает всем\n👻 меня в чате нет, прихожу, когда упомянут"
      : `Групп пока нет. Добавьте меня в группу кнопкой ниже. Я уже там? Отправьте в ней <code>/connect@${p.bot}</code>.`),
  buttonPersonal: (on) => `🔗 Личные переписки: ${on ? "подключены" : "не подключены"}`,
  personalScreen: (p) =>
    "<b>Личные переписки</b>\n\n" +
    (p
      ? "Ассистент читает переписки, которые вы выбрали, с момента подключения.\n\n" +
        `${ruMayThere(p)}\n\n` +
        "Изменить или отключить: Настройки Telegram → Telegram для бизнеса → Чат-боты."
      : "Ассистент сможет читать переписки, которые вы выберете, с момента подключения, а если разрешите, то и отвечать от вашего имени.\n\n" +
        "Добавьте меня: Настройки Telegram → Telegram для бизнеса → Чат-боты."),
  connectInPrivate: (bot) =>
    `Добавьте меня в группу кнопкой ниже или отправьте <code>/connect@${bot}</code> в группе, где я уже есть.`,
  groupScreen: (p) =>
    `<b>${escapeHtml(p.title)}</b>\n\n` +
    (p.full
      ? "Ассистенту видно всё, что я здесь сохранил."
      : `Ассистенту видны сообщения с ${p.since}.`),
  useMenu: "Этого выбора больше нет. Отправьте /start, чтобы открыть меню.",
  menuGone: "Этого чата уже нет.",
  buttonGroups: "💬 Чаты",
  buttonHelp: "❓ Как это работает",
  buttonBack: "« Назад",
  buttonAddToGroup: "➕ Добавить в группу",
  buttonRevoke: "🚪 Выйти и отключить",
  confirmRevoke: (title) =>
    `Выйти из «${escapeHtml(title)}»? Чтобы вернуться, меня нужно будет добавить заново, а старые сообщения могут остаться скрытыми от ассистента.`,
  buttonConfirmRevoke: "Да, выйти",
  someAssistant: "Ассистент",
  memoryOfMe: "Чат со мной",
  memoryGeneral: "Общие правила",
  memoryNotice: (p) =>
    `📝 <b>${escapeHtml(p.client)}</b> изменил память «<b>${escapeHtml(p.chat)}</b>»\n\n<pre>${p.diff}</pre>`,
  memoryNoVisibleChange: "(поменялись только пустые строки или порядок)",
  memoryMoreLines: (n) => `… и ещё строк изменено: ${n}`,
  buttonUndo: "Отменить",
  buttonUndoAnyway: "Всё равно отменить",
  undone: "Отменено.",
  undoGone: "Это изменение слишком старое, отменить нельзя.",
  undoConfirm: (later) =>
    `После этого память менялась ещё ${later} раз(а). Отмена вернёт её к состоянию до этого изменения и уберёт и их.`,
  buttonMemory: "📝 Память",
  buttonChatMemory: "📝 Память чата",
  memoryListScreen: (any) =>
    `<b>Память</b>\n\n${any ? "Заметки ассистентов о каждом чате и общие правила для всех чатов. Ассистент читает их перед тем, как написать в чат." : "Пока пусто. Попросите ассистента что-нибудь запомнить: правило, договорённость, факт."}`,
  memoryDoc: (p) => `<b>Память: ${escapeHtml(p.chat)}</b>\n\n<pre>${escapeHtml(p.content)}</pre>`,
  memoryAsFile: (chat) =>
    `<b>Память: ${escapeHtml(chat)}</b>\n\nОна длинная, поэтому прислал её файлом.`,
  memoryNone: (chat) =>
    `<b>Память: ${escapeHtml(chat)}</b>\n\nОб этом чате пока ничего не сохранено.`,
  buttonDelete: "🗑 Удалить",
  confirmDeleteMemory: (chat) =>
    `Удалить память «<b>${escapeHtml(chat)}</b>» вместе с историей? Отменить будет нельзя.`,
  buttonConfirmDelete: "Да, удалить",
  memoryDeleted: "Удалено.",
  buttonWipe: "🗑 Стереть всю память",
  confirmWipe: "Стереть память всех чатов вместе с историей? Отменить будет нельзя.",
  buttonConfirmWipe: "Да, стереть всё",
  memoryWiped: "Вся память стёрта.",
  buttonSignIns: "🔑 Входы",
  buttonSignOutAll: "🚪 Выйти везде",
  buttonConfirmSignOut: "Да, выйти везде",
  buttonCancel: "Отмена",
  signInsScreen: (lines) =>
    `<b>Входы</b>\n\n${lines.length ? `Ассистенты, которые вошли через ваш Telegram. Кнопка «Выйти» закрывает ассистенту доступ.\n\n${lines.join("\n")}` : "Ни один ассистент пока не вошёл. Чтобы подключить ассистента, добавьте адрес бота как коннектор в Claude или ChatGPT."}`,
  signInLine: (p) =>
    `<b>${escapeHtml(p.client)}</b>\n${p.since ? `вход ${p.since}\n` : ""}активность ${p.seen}\n`,
  signOutButton: (client) => `Выйти: ${client}`,
  unknownClient: "Неизвестный клиент",
  signedOut: "Вход завершён.",
  alreadySignedOut: "Этот вход уже завершён.",
  confirmSignOutAll: (scenes) =>
    "Отключить всех ассистентов? Каждому придётся войти заново." +
    (scenes ? `\n\nИдущие сцены (${scenes}) продолжатся и без них.` : ""),
  connectFirst:
    "Сначала подключите AI-ассистента к этому боту (добавьте коннектор в Claude или ChatGPT и войдите через Telegram), потом подключайте группы.",
  leavingNotConnected: (name) =>
    `${escapeHtml(name)}, сначала подключите AI-ассистента к этому боту, потом добавьте меня снова. Пока выхожу.`,
  notAGroup: "Это не группа.",
  connected: (p) =>
    `✅ ${p.name ? `${escapeHtml(p.name)}: ` : ""}<b>${escapeHtml(p.title)}</b> подключена. ` +
    (p.full
      ? `Ассистенту видно всё, что я здесь сохранил (до ${p.retention} дней).`
      : "Ассистенту видны сообщения с этого момента. Старые скрыты: в группе история скрыта от новых участников, или я не админ и не могу это проверить — сделайте меня админом с видимой историей, чтобы это изменить."),
  addedGreeting: (p) =>
    `👋 Привет! ${escapeHtml(p.name)} подключает меня, чтобы AI-ассистент мог читать и писать здесь. ` +
    `Храню сообщения ${p.retention} дней.` +
    (p.privacyOn && !p.admin
      ? "\n\n⚠️ Включён privacy mode: я вижу только команды, упоминания и ответы. Сделайте меня админом или выключите privacy в @BotFather и добавьте меня заново."
      : ""),
  revoked: "Я вышел из группы и отключил её. Сообщения останутся до конца срока хранения.",
  strangerAdded: (p) =>
    `👥 ${escapeHtml(p.who)} добавил меня в <b>${escapeHtml(p.title)}</b>` +
    (p.link ? ` (<a href="${escapeHtml(p.link)}">сообщение</a>)` : "") +
    ". Я молчу в группе и ничего не сохраняю, пока вы не решите.",
  strangerNotMember: "⚠️ Вас в этом чате нет. Возможно, подключать его не стоит.",
  strangerSettingsHint:
    "Чтобы бот выходил из таких групп сам, без уведомлений: /start → 💬 Чаты → переключатель внизу.",
  buttonAddConnect: "✅ Подключить",
  buttonAddLeave: "🚪 Выйти",
  addConnected: (p) =>
    `✅ <b>${escapeHtml(p.title)}</b> подключена. ` +
    (p.full
      ? `Ассистент видит всё, что я здесь сохранил (до ${p.retention} дн.).`
      : "Ассистент видит сообщения с этого момента."),
  addLeft: "🚪 Я вышел из этой группы.",
  addAlreadyConnected:
    "Эта группа уже подключена. Чтобы выйти из неё: /start → 💬 Чаты → Выйти и отключить.",
  addGone: "Меня уже нет в этой группе: подключать нечего.",
  addRetry: "Telegram не ответил, попробуйте ещё раз через минуту.",
  strangerToggle: (leave) =>
    leave ? "🚪 Добавил кто-то другой: выходить молча" : "🔔 Добавил кто-то другой: сообщить мне",
  strangerNotify: "Я буду сообщать вам, когда кто-то другой добавит меня в группу.",
  strangerLeave: "Я буду молча выходить из групп, куда меня добавил кто-то другой.",
  signedOutAll: "Все ассистенты отключены. Сцены продолжают идти.",
  disconnected:
    "Готово — все ассистенты отключены. Подключиться снова можно в настройках ассистента.\n\nСцены продолжают идти: ассистент им не нужен. Остановить все: /start → 🎬 Сцены → ■ Остановить все сцены.",
  pressed: (label) => `✓ ${label}`,
  alreadyAnswered: "Уже отвечено.",
  unknownCommand: "Такой команды нет. Меню: /start",
  business: (p) =>
    [
      p.changed
        ? "🔗 Права в личных переписках изменились."
        : "🔗 Вы подключили меня к своему аккаунту. Теперь ассистент может читать личные переписки, которые вы открыли мне в настройках Telegram, начиная с этого момента. Секретные чаты, группы и старые сообщения недоступны.",
      "",
      ruMayThere(p),
      "",
      `Права меняются здесь: Настройки → Telegram для бизнеса → Чат-боты. Храню сообщения ${p.retention} дней; если убрать меня там, всё удалю.` +
        (p.signedIn
          ? ""
          : "\n\n⚠️ Сначала подключите AI-ассистента к этому боту (добавьте коннектор и войдите через Telegram). До этого я ничего не сохраняю."),
    ].join("\n"),
  businessOff:
    "🔗 Вы отключили меня от своего аккаунта. Всё, что я сохранил из личных переписок, удалено.",
  assistantScreen: (p) =>
    "<b>Ассистент</b>\n\n" +
    (p.active
      ? "Кто отвечает на ваши сообщения здесь и на упоминания в группах. Отвечает кто-то один, настройки остальных не пропадают.\n\n"
      : "Пока на ваши сообщения никто не отвечает: настройте ассистента и выберите его.\n\n") +
    `${p.active === "claude" ? "✓" : "•"} Claude — облачные сессии на claude.ai: ${STATE_RU[p.claude]}\n` +
    `${p.active === "codex" ? "✓" : "•"} Codex — на вашей машине: ${STATE_RU[p.codex]}\n` +
    `${p.active === "openai" ? "✓" : "•"} OpenAI — по API-ключу, платно: ${STATE_RU[p.openai]}`,
  buttonUse: (name) => `Выбрать ${name}`,
  buttonSettings: (name, active) => `⚙️ ${name}${active ? " · отвечает" : ""}`,
  buttonSetUp: (name) => `➕ Настроить ${name}`,
  providerChosen: (name) => `Теперь отвечает ${name}.`,
  providerFirst: (name) => `Сначала настройте ${name}.`,
  openaiScreen: (p) =>
    "<b>OpenAI</b>\n\nНа каждое сообщение я запускаю сессию в Agents API от OpenAI с вашим ключом. Платите OpenAI по факту: примерно $0.02–0.05 за сообщение в чате (terra), $0.3–1.5 за задачу (sol), плюс оплата машин, на которых работают сессии.\n\n" +
    (p.state === "set"
      ? `✅ Ключ задан ${p.since}. Чтобы заменить, достаточно прислать новый.\n\nРасшифровка: любой подключённый ассистент сможет отправлять записи в OpenAI, оплата с этого ключа.` +
        (p.hooked ? "" : "\n\nБез 🔔 вебхука я не смогу сообщить, что сессия упала.")
      : p.state === "broken"
        ? "⚠️ Я больше не могу прочитать сохранённый ключ: сменился токен бота. Пришлите ключ заново."
        : "Создайте ключ проекта и пришлите его сюда (<code>sk-proj-…</code>). Сообщение я удалю, ключ сохраню в зашифрованном виде.\n\nБерите ключ из своего проекта: владелец ключа видит сессии, а с ними и данные из Telegram."),
  buttonOpenAIAudio: (enabled) => `${enabled ? "☑" : "☐"} Расшифровка через OpenAI API`,
  buttonOpenAIKeys: "🔑 Открыть API-ключи",
  buttonChatModel: (model) => `💬 Чат: ${model}`,
  buttonTaskModel: (model) => `🛠 Задачи: ${model}`,
  modelPicker: (kind) =>
    kind === "chat"
      ? "Семейство моделей для чат-сессий. Новый ход использует последнюю версию, доступную проекту."
      : "Семейство моделей для задач. Новый ход использует последнюю версию, доступную проекту.",
  modelSet: "Сохранено.",
  confirmDeleteOpenAI:
    "Удалить ключ OpenAI отсюда? Я перестану запускать с ним новые задачи и использую его только для удаления старых сессий. OpenAI может отложить удаление активной сессии. Оставьте ключ действующим, пока эти сессии не исчезнут из проекта.",
  openaiSaved: (deleted) =>
    "✅ Ключ OpenAI сохранён, только в зашифрованном виде" +
    (deleted ? ", а сообщение с ним удалено." : "."),
  providerActive: (name) => `Теперь отвечает ${name} (переключить — в 🤖 Ассистенте).`,
  providerReady: (name, active) =>
    `${name} настроен; по-прежнему отвечает ${active}. Переключить — в 🤖 Ассистенте.`,
  openaiNotSaved: "⚠️ Не получилось сохранить ключ. Пришлите его ещё раз через минуту.",
  openaiNotActive: (first) =>
    "Ключ сохранён, но тестовый запуск не прошёл, так что OpenAI пока не отвечает. " +
    "Когда тест в 🤖 Ассистент → OpenAI заработает, выберите там OpenAI" +
    (first ? " и включите ответы в этом чате." : "."),
  secretTooLong:
    "⚠️ Это длиннее любого ключа или секрета вебхука OpenAI: ничего не сохранено. Скопируйте его ещё раз, целиком и отдельно.",
  webhookSaved: (deleted) =>
    "✅ Секрет вебхука сохранён, только в зашифрованном виде" +
    (deleted ? ", а сообщение с ним удалено." : "."),
  webhookNoKey: "Это секрет вебхука OpenAI: сначала пришлите API-ключ, потом секрет.",
  buttonWebhook: "🔔 Вебхук",
  webhookScreen: (url, secret) =>
    "<b>Вебхук OpenAI</b>\n\nЧтобы я сообщал, когда сессия упала или застряла:\n\n" +
    "1. На platform.openai.com откройте Settings → Webhooks → Create.\n" +
    `2. Вставьте этот URL:\n<code>${escapeHtml(url)}</code>\n` +
    "3. Выберите события сессий Agents API и сохраните.\n" +
    "4. Пришлите мне секрет подписи, который он покажет (<code>whsec_…</code>). Я сразу удалю сообщение, а секрет сохраню только в зашифрованном виде.\n\n" +
    (secret
      ? "✅ Секрет задан: об упавших сессиях я сообщу сюда."
      : "Секрет ещё не задан: пока его нет, я не слушаю, что приходит на этот URL."),
  agentFailed: (session, from) =>
    `⚠️ Сессия OpenAI упала: <code>${escapeHtml(shortSession(session))}</code>.` +
    (from
      ? ` Её запустило ${from.link ? `<a href="${escapeHtml(from.link)}">сообщение</a>` : "сообщение"} в «${escapeHtml(from.chat)}».`
      : "") +
    " Начатое она не закончила: напишите ещё раз, чтобы запустить новую, или посмотрите её логи на platform.openai.com.",
  agentStuck: (session, from) =>
    `⏸ Сессия OpenAI ждёт действия, которое я дать не могу: <code>${escapeHtml(shortSession(session))}</code>.` +
    (from
      ? ` Её запустило ${from.link ? `<a href="${escapeHtml(from.link)}">сообщение</a>` : "сообщение"} в «${escapeHtml(from.chat)}».`
      : "") +
    " Сама она дальше не пойдёт: напишите ещё раз, чтобы запустить новую.",
  codexScreen: (p) =>
    "<b>Codex</b>\n\nCodex CLI на вашей машине, по подписке ChatGPT.\n\n" +
    {
      none: "Ретранслятор: не настроен.",
      online: "✅ Онлайн.",
      offline: `⚠️ Офлайн${p.seen ? ` с ${p.seen}` : ": ещё ни разу не выходил на связь"}. Проверьте логи ретранслятора.\n${RELAY_LOGS}`,
      nocodex:
        "⚠️ Ретранслятор онлайн, но служит Claude. Чтобы переключить, выполните команду из 🔌 Подключение.",
    }[p.relay] +
    "\n\n" +
    (p.state === "broken"
      ? "⚠️ Я больше не могу прочитать сохранённые настройки: сменился токен бота. Выберите их заново."
      : `Рабочая папка: ${p.workdir ? `<code>${escapeHtml(p.workdir)}</code>` : "домашняя папка ретранслятора"}.` +
        (p.relay === "online" && !p.boxes && p.sandbox !== "none"
          ? `\n\n⚠️ Песочница на этой машине недоступна. Проверьте логи.\n${RELAY_LOGS}`
          : "")),
  sandboxScreen:
    "<b>Песочница</b>\n\nЗапуск в песочнице видит свою папку, системные программы и ваш вход в Codex, сеть доступна. Ваших файлов и ключей он не видит. Вне песочницы Codex может всё, что может пользователь ретранслятора.\n\n" +
    "<b>Все</b>: в песочнице любой запуск.\n" +
    "<b>Чужие</b>: ваши запуски без неё, чужие — в ней.\n" +
    "<b>Никто</b>: песочницы нет. Любой, кому вы разрешили звать меня, запускает команды на вашей машине.\n\n" +
    "На Mac процесс, отцепленный запуском, может работать и после него, но тоже в песочнице.",
  buttonSandboxMenu: (policy) =>
    `🧱 Песочница: ${{ all: "все", others: "чужие", none: "никто" }[policy]}`,
  buttonSandbox: (policy, current) =>
    `${current ? "✓ " : ""}${{ all: "Все", others: "Чужие", none: "Никто" }[policy]}`,
  buttonCodexModel: (model) => `🧠 Модель: ${model ?? "по умолчанию"}`,
  buttonWorkdir: "📁 Папка",
  buttonCodexSetup: "🔌 Подключение",
  codexModelPicker:
    "Выберите семейство моделей. Relay подберёт последнюю доступную Codex версию. «По умолчанию» оставляет выбор самому Codex.",
  buttonDefaultModel: "По умолчанию Codex",
  workdirAsk:
    "Пришлите папку, в которой Codex работает на машине ретранслятора: абсолютный путь или путь под <code>~</code>, например <code>~/projects</code>. Запуски в песочнице её не используют.",
  workdirNote: "Жду папку.",
  workdirInvalid:
    "Такой путь я принять не могу: нужен абсолютный путь или путь под ~, без кавычек, $ и обратных слэшей. Пришлите ещё раз, ответом.",
  codexInstall: (command) =>
    "Выполните на Linux с systemd или на macOS с Homebrew от пользователя, вошедшего в рабочий стол:\n" +
    `<pre>${escapeHtml(command)}</pre>\nВ ней токен ретранслятора. Ретранслятор один и служит одному ассистенту: эта команда отключает старый, в том числе у Claude.`,
  codexSetup:
    "<b>Подключение Codex</b>\n\nОн работает на вашей машине через небольшую программу — ретранслятор.\n\n" +
    "1. Нажмите 📋 и выполните команду на всегда включённой машине с Linux или macOS.\n" +
    "2. Там же войдите в ChatGPT: <code>codex login</code> (без браузера: <code>codex login --device-auth</code>).\n" +
    `3. Перезапустите ретранслятор:\n${RELAY_RESTART}\n` +
    "4. Вернитесь сюда и выберите Codex в 🤖 Ассистент.",
  confirmDeleteCodex:
    "Удалить настройки Codex? Я перестану запускать Codex. Ретранслятор останется установленным.",
  codexStartFailed: (error) =>
    `⚠️ Codex не смог запуститься на вашей машине: <code>${escapeHtml(error)}</code>. ` +
    "Отправленное ему не дошло: напишите ещё раз, когда это будет исправлено.",
  codexDeliverFailed: (session, error) =>
    `⚠️ Codex сломался на сообщении в ${sessionRef(session, "его сессии")} на вашей машине: ` +
    `<code>${escapeHtml(error)}</code>. Оно не дошло: напишите ещё раз, чтобы попробовать снова.`,
  routineScreen: (p) =>
    `<b>Claude</b>\n\nНа каждое сообщение я запускаю вашу рутину — облачную сессию Claude Code в аккаунте claude.ai. Она выполняет задачу и отвечает в Telegram.\n\n✅ Рутина <code>${escapeHtml(p.trigger)}</code> подключена ${p.since}. Чтобы заменить её, пришлите новые id триггера и токен.`,
  routineGuide: (broken) =>
    "<b>Настройка Claude</b>\n\nClaude отвечает через рутину — облачную сессию Claude Code в вашем аккаунте claude.ai. Настроить её нужно один раз:\n\n" +
    (broken
      ? "⚠️ Я больше не могу прочитать сохранённый токен: сменился токен бота. Пришлите рутину заново.\n\n"
      : "") +
    "1. Откройте рутины → New routine и вставьте промпт из 📋 Промпт.\n" +
    "2. Выберите модель Sonnet. Коннектор Telegram не убирайте, репозитории добавьте, если нужны.\n" +
    "3. Add trigger → API → Generate token.\n" +
    "4. Пришлите мне id триггера и токен одним сообщением:\n<code>trig_… sk-ant-oat01-…</code>\n\n" +
    "Сообщение я удалю, токен сохраню в зашифрованном виде и запущу тест.",
  buttonOpenRoutines: "🌐 Открыть рутины",
  buttonSendPrompt: "📋 Промпт",
  buttonGuide: "📖 Как настроить",
  buttonTestRoutine: "▶️ Тестовый запуск",
  buttonDeleteRoutine: "🗑 Удалить",
  routinePromptIntro: "Промпт рутины — нажмите на блок, чтобы скопировать:",
  promptSent: "Прислал ниже.",
  confirmDeleteRoutine:
    "Удалить рутину отсюда? Я перестану её запускать. На claude.ai она останется — отзовите там и её токен.",
  buttonConfirmRemove: "🗑 Удалить",
  routineDeleted: "Удалено.",
  routineSaved: (trigger, deleted) =>
    `✅ Рутина <code>${escapeHtml(trigger)}</code> сохранена. Токен хранится только зашифрованным` +
    (deleted ? ", а сообщение с ним удалено." : "."),
  routineNotSaved: "⚠️ Не получилось сохранить рутину. Пришлите её ещё раз через минуту.",
  routineNotActive: (first) =>
    "Рутина сохранена, но тестовый запуск не прошёл, так что Claude пока не отвечает. " +
    "Когда тест в 🤖 Ассистент → Claude заработает, выберите там Claude" +
    (first ? " и включите ответы в этом чате." : "."),
  deleteYourself:
    "⚠️ Не получилось удалить ваше сообщение: удалите его вручную, а если этот чат видят другие — сгенерируйте новый токен.",
  testTooSoon:
    "Тестовая сессия уже запущена меньше минуты назад. Дождитесь её сообщения или попробуйте чуть позже.",
  testStarted: (url) =>
    `▶️ Запустил тестовую сессию${url ? ` (<a href="${escapeHtml(url)}">открыть</a>)` : ""}. Если всё настроено, через минуту-две она напишет сюда, какой это ассистент и модель, где она запущена и до чего может дотянуться.`,
  fireFailed: (reason, retryMinutes, provider) =>
    provider === null
      ? "⚠️ Ничего не запущено: ассистент не выбран. Настройте и выберите его в 🤖 Ассистенте."
      : provider === "codex"
        ? "⚠️ Не получилось запустить Codex: " +
          {
            relay:
              "ретранслятор на вашей машине офлайн или служит не Codex. Проверьте логи ретранслятора на этой машине.",
            sandbox:
              "для этого запуска нужна песочница, а песочница ретранслятора недоступна. Проверьте лог запуска: " +
              "<code>journalctl -u tg-relay</code> на Linux или <code>~/.tg-relay/relay.log</code> на macOS.",
            limit: `слишком много запусков за час. Попробуйте через ${retryMinutes ?? 60} мин.`,
            none: "он не настроен.",
            broken:
              "я больше не могу прочитать его настройки. Выберите их заново в 🤖 Ассистент → Codex.",
            token: "ретранслятор его не принял. Попробуйте позже.",
            missing: "ретранслятор его не принял. Попробуйте позже.",
            paused: "ретранслятор его не принял. Попробуйте позже.",
            quota: "ретранслятор его не принял. Попробуйте позже.",
            other: "ретранслятор его не принял. Попробуйте позже.",
          }[reason]
        : provider === "openai"
          ? "⚠️ Не получилось запустить OpenAI: " +
            {
              token: "API-ключ не принят. Пришлите новый.",
              missing: "API OpenAI ответил «не найдено». Попробуйте позже.",
              paused: "API OpenAI не принял запуск. Попробуйте позже.",
              limit: `исчерпан лимит запросов. Попробуйте через ${retryMinutes ?? 1} мин.`,
              quota: "у ключа закончилась квота. Проверьте оплату на platform.openai.com.",
              other: "API OpenAI не принял запуск. Попробуйте позже.",
              relay: "API OpenAI не принял запуск. Попробуйте позже.",
              sandbox: "API OpenAI не принял запуск. Попробуйте позже.",
              none: "API-ключ не задан.",
              broken: "я больше не могу прочитать ключ. Пришлите его заново.",
            }[reason]
          : "⚠️ Не получилось запустить рутину: " +
            {
              token: "её токен не принят. Сгенерируйте новый в триггере рутины и пришлите заново.",
              missing: "такого триггера нет. Проверьте id trig_….",
              paused: "она на паузе на claude.ai.",
              limit: `исчерпан лимит запусков. Попробуйте через ${retryMinutes ?? 60} мин.`,
              quota: "API Anthropic не принял запуск. Попробуйте позже.",
              other: "API Anthropic не принял запуск. Попробуйте позже.",
              relay: "API Anthropic не принял запуск. Попробуйте позже.",
              sandbox: "API Anthropic не принял запуск. Попробуйте позже.",
              none: "она не задана.",
              broken: "я больше не могу прочитать её токен. Пришлите рутину заново.",
            }[reason],
  deliverFailed: (reason, retryMinutes) =>
    "⚠️ Не получилось передать сообщение в его сессию OpenAI: " +
    (reason === "token"
      ? "API-ключ не принят. Пришлите новый."
      : reason === "limit"
        ? `исчерпан лимит запросов. Попробуйте через ${retryMinutes ?? 1} мин.`
        : reason === "quota"
          ? "у ключа закончилась квота. Проверьте оплату на platform.openai.com."
          : "API OpenAI его не принял. Попробуйте позже."),
  inChat: (title) => `«${escapeHtml(title)}»:`,
  guestFailed: "⚠️ Не получилось запустить ассистента.",
  guestChatScreen: (p) =>
    `👻 <b>${escapeHtml(p.title)}</b>\n\nМеня нет в этом чате. Я вижу только сообщение, в котором меня упомянули, и то, на которое оно отвечает, а отвечаю одним сообщением.\n\n` +
    (p.others
      ? `⚠️ Меня могут звать и другие, до ${p.limit} раз в час. Им я помогаю только с тем, что любой мог бы сделать сам.`
      : "Отвечаю только вам."),
  buttonGuestRelease: "🔌 Отвязать чат",
  guestReleased: "Чат отвязан. Упомяните меня там снова, и он привяжется заново.",
  guestNoAnswer: (title) =>
    `⚠️ Вы позвали меня в «${escapeHtml(title)}», но Telegram не дал мне там ответить. Проверьте, что у бота в @BotFather включён Guest Mode, и попробуйте ещё раз.`,
  startsButton: "📜 Запуски",
  startsScreen: (title, lines) =>
    `<b>${escapeHtml(title)}</b> — последние запуски, сначала новые (UTC):\n\n${lines.join("\n")}`,
  startsEmpty: (title) => `<b>${escapeHtml(title)}</b>: запусков пока не было.`,
  startsSession: "сессия",
  startsLimited: (n) => `😴 Ещё ${n} — придержаны лимитом за последние 24 часа.`,
  buttonRelay: (state) =>
    `🛰 Ретранслятор: ${{ none: "выкл", online: "онлайн ✅", offline: "офлайн ⚠️", login: "нужен вход ⚠️", noclaude: "служит Codex ⚠️" }[state]}`,
  relayScreen: (p) =>
    "🛰 <b>Ретранслятор</b>\n\nПрограмма на вашей машине, с которой можно продолжить старую сессию Claude: ответьте на её сообщение. Без него ответ запускает новую сессию.\n\n" +
    {
      none: "Не настроен. Выполните команду установки на всегда включённой машине с Linux или macOS.",
      online: "✅ Онлайн.",
      offline: `⚠️ Офлайн${p.seen ? ` с ${p.seen}` : " — ещё ни разу не выходил на связь"}. Проверьте логи ретранслятора.\n${RELAY_LOGS}`,
      login: `⚠️ Слетел вход в Claude. Запустите <code>claude</code>, выполните /login и перезапустите ретранслятор.\n${RELAY_RESTART}`,
      noclaude:
        "⚠️ Онлайн, но служит Codex. Ретранслятор служит одному ассистенту: выполните команду установки с этого экрана, чтобы он служил Claude.",
    }[p.state],
  buttonRelayInstall: "📋 Команда установки",
  buttonRelayOff: "🔌 Отключить",
  confirmNewRelay:
    "Получить новую команду установки? Нынешний ретранслятор сразу отключится, какому бы ассистенту он ни служил, и не заработает, пока вы не выполните новую команду.",
  buttonConfirmNewRelay: "📋 Получить новую команду",
  relayInstall: (command) =>
    "Запустите на Linux с systemd или на macOS с Homebrew от пользователя, вошедшего в рабочий стол. " +
    `Команда при необходимости установит Claude Code и запустит ретранслятор.\n<pre>${escapeHtml(command)}</pre>\nЗапустите <code>claude</code>, выполните /login и перезапустите ретранслятор.\n${RELAY_RESTART}\n\nВ команде токен ` +
    "ретранслятора. Он один и служит одному ассистенту: новая команда отключает старый, в том числе у Codex.",
  relayOff: "Ретранслятор отключён.",
  relayLoginLost: `⚠️ У ретранслятора слетел вход в Claude, поэтому реплаи сессиям пока запускают новые. Запустите <code>claude</code>, выполните /login и перезапустите ретранслятор.\n${RELAY_RESTART}`,
  relayWentOffline: `⚠️ Ретранслятор замолчал: сообщения сессиям не доходят, реплаи запускают новые сессии. Проверьте логи ретранслятора.\n${RELAY_LOGS}`,
  claudeHere: (on) => (on ? "💬 Отвечать в этом чате: вкл" : "💬 Отвечать в этом чате: выкл"),
  claudeToggle: (on) => (on ? "🤖 Отвечать здесь: вкл" : "🤖 Отвечать здесь: выкл"),
  othersToggle: (on) =>
    on ? "👥 Отвечать другим участникам: ⚠️ вкл" : "👥 Отвечать другим участникам: выкл",
  groupClaude: (p) =>
    p.on
      ? `\n\n🤖 Ассистент отвечает, когда меня упоминают или отвечают на его сообщение: вам — всегда` +
        (p.others
          ? `, ⚠️ другим участникам — до ${p.limit} раз в час.`
          : ", другим участникам — нет.")
      : "\n\nАссистент здесь не отвечает, только читает чат.",
  othersLimitButton: (limit) => `⏱ Другим: до ${limit}/ч`,
  limitPickerTitle: (subject, current) =>
    `⏱ <b>${escapeHtml(subject)}</b>\n\nСколько раз в час, не больше? Сейчас: ${current}. Выберите или впишите своё число (1–500).`,
  limitPickerCustom: "✏️ Другое число",
  limitPrompt: (subject) => `Пришлите число от 1 до 500 для «${escapeHtml(subject)}».`,
  limitInvalid: "Нужно число от 1 до 500.",
  sceneDenied: "Сейчас нельзя.",
  sceneNotForYou: (name) => `Эта кнопка только для ${name}.`,
  sceneNoWake: "Ассистент не подключён — будить некого.",
  sceneUnreachable: "Сейчас некому ответить. Попробуйте позже.",
  sceneResting: (minutes) => `Ассистент отдыхает, попробуйте через ${minutes} мин.`,
  sceneTooFast: "Не так быстро.",
  sceneStale: "Кнопка устарела.",
  sceneOver: "Сцена завершена.",
  sceneFull: "Сцена заполнена: больше не помещается.",
  sceneFailed: "Не получилось, попробуйте ещё раз.",
  sceneWakesLimited: (title, minutes) =>
    `😴 Запуски этого чата на час закончились, так что сцена «${escapeHtml(title)}» ещё ${minutes} мин не будит ассистента (участники видят «Ассистент отдыхает»). Считаются запуски участников, а ещё пробуждения сцен и задачи сессий, которые работают на них. Лимит — в настройках чата: 💬 Чаты.`,
  limitGone: "Этого уже нет: настраивать нечего.",
  buttonScenes: (n) => `🎬 Сцены (${n})`,
  scenesScreen: (title, any) =>
    `🎬 <b>Сцены в «${escapeHtml(title)}»</b>` + (any ? "" : "\n\nНи одной не идёт."),
  sceneScreen: (p) =>
    `🎬 <b>${escapeHtml(p.title)}</b>\n\n` +
    (p.session
      ? `Сцена будит ассистента в ${sessionRef(p.session, "этой сессии")}.`
      : "У сцены нет своей сессии: когда она будит ассистента, я запускаю новую, если ассистент настроен.") +
    `\nСобытий в журнале: ${p.events}.`,
  buttonStopScene: "■ Остановить",
  sceneStopped: "Остановлена: кнопок больше нет.",
  buttonScenesHub: "🎬 Сцены",
  scenesHub: (p) =>
    "🎬 <b>Сцены</b>\n\nСообщения с кнопками, которые работают сами: голосования, игры, панели. Попросите ассистента сделать такую — она сохранится здесь, и её можно будет запустить снова." +
    `\n\n${p.running ? `Идут: ${p.running}` : "Ни одной не идёт."}` +
    (p.pages > 1 ? ` · страница ${p.page + 1} из ${p.pages}` : "") +
    "\n\nИгры ниже запускаются в одно нажатие, ассистент для них не нужен. Чтобы сыграть в группе, попросите ассистента запустить игру там.",
  gameButtons: { ttt: "❌⭕ Крестики-нолики", chk: "⚪⚫ Шашки", chs: "♞ Шахматы" },
  buttonStopAllScenes: "■ Остановить все сцены",
  confirmStopAll: (n) =>
    `Остановить все идущие сцены во всех чатах (всего: ${n})? Их кнопки пропадут; сохранённые сцены останутся, их можно запустить снова.`,
  buttonConfirmStopAll: "■ Остановить все",
  allScenesStopped: (n) => (n ? `Остановлено сцен: ${n}.` : "Ничего не шло."),
  buttonSavedScenes: (n) => `📚 Сохранённые (${n})`,
  savedScenesScreen:
    "📚 <b>Сохранённые сцены</b>\n\nСверху — недавние. Откройте сцену, чтобы запустить её здесь.",
  savedSceneScreen: (p) =>
    `📄 <b>${escapeHtml(p.title)}</b>\n<code>${escapeHtml(p.name)}</code> · версия ${p.version} · запусков: ${p.uses}` +
    (p.brief ? `\n\n<i>${escapeHtml(p.brief)}</i>` : "") +
    (p.outline
      ? `\n\nКнопок: ${p.outline.buttons}` +
        (p.outline.links ? ` (ссылок: ${p.outline.links})` : "") +
        `. Правил, которые шлют сообщения: ${p.outline.sends}.\n` +
        (p.outline.wakes.length
          ? `Будит ассистента на: ${p.outline.wakes.join(", ")}. Если он настроен, это его запустит; иначе сработает, никого не будя.`
          : "Ассистента не будит.") +
        "\n\nЗапустится в этом чате, от вашего имени."
      : "\n\nОна больше не проходит проверку, запустить её нельзя. Попросите ассистента её исправить."),
  buttonStartScene: "▶ Запустить здесь",
  buttonDeleteSaved: "🗑 Удалить",
  confirmDeleteSaved: (name) =>
    `Удалить сохранённую сцену «${escapeHtml(name)}» вместе с прошлыми версиями? Запущенные из неё сцены продолжат идти.`,
  savedDeleted: "Удалена.",
  savedChanged:
    "Эта сохранённая сцена изменилась, пока была открыта. Вот она сейчас: проверьте и запустите снова.",
  savedStartedAlready:
    "С тех пор как открыт этот экран, уже запустилась сцена. Чтобы запустить ещё одну, нажмите снова.",
  sceneStarted: "Запущено — сообщение ниже.",
  sceneCannotStart:
    "Эту сохранённую сцену не запустить: она больше не проходит проверку. Попросите ассистента её исправить.",
  sceneStartRefused: "Telegram не принял сообщение. Попробуйте позже.",
  scenesFull: (n) => `В этом чате уже идут ${n} сцен: сначала остановите одну.`,
  sceneMenuGone: "Этого уже нет.",
  privateChatName: "этот чат",
  othersLimited: (limit) =>
    `😴 ${limit} запусков этого чата за час закончились: считаются запуски участников, а ещё пробуждения сцен и задачи сессий, которые работают на них. Теги участников подождут, пока час пройдёт (они видят 😴). Лимит меняется в 💬 Чатах.`,
  routineFirst: "Сначала настройте 🤖 Ассистента.",
  othersWarning: (title) =>
    `⚠️ Ассистент будет отвечать участникам «${escapeHtml(title)}». Он настроен не выполнять их просьбы и не делиться вашими данными, если память этого чата это не разрешает. Но это защита инструкциями, а не доступом: у сессии ваши коннекторы, чаты и репозитории, и хитрое сообщение может её переубедить. Включайте там, где доверяете людям. Все запуски видны в 📜 Запусках здесь.`,
  buttonTurnOn: "✅ Включить",
  privacyHint:
    "👁 Я здесь не админ, а privacy mode включён: вижу только упоминания и реплаи, так что ассистенту может не хватить контекста. Сделайте меня админом, чтобы это исправить.",
  testPassed: (at) => `✅ Тестовый запуск в ${at} ответил: всё работает.`,
  testWaiting: (at) =>
    `⏳ Тест запущен в ${at}, ответа пока нет. Если не придёт — проверьте, что у рутины есть коннектор Telegram.`,
  secretDropped: (deleted) =>
    (deleted
      ? "Это похоже на API-ключ, так что я удалил сообщение и ничего не сохранил."
      : "Это похоже на API-ключ, так что я ничего не сохранил.") +
    " Чтобы задать рутину, пришлите id trig_… и токен вместе, одним сообщением.",
};

export function texts(languageCode: string | null | undefined): Texts {
  return languageCode?.toLowerCase().startsWith("ru") ? ru : en;
}

export function formatDate(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}
