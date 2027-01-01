# Technical reference

For setup and examples, see the [Telegram MCP user guide](../README.md).

- [MCP tools](#mcp-tools)
- [File transfers](#file-transfers)
- [Scenes](#scenes)
- [Assistant sessions and relay](#assistant-sessions-and-relay)
- [Hosting limits](#hosting-limits)
- [Security](#security)
- [Development](#development)

## MCP tools

| Tool                    | What it does                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `send_message`          | Text to your private chat (default) or a group; Markdown, buttons, replies               |
|                         | — or a rich message (tables, headings, details), or for one member only                  |
| `ask_user`              | A question with answer buttons, then waits for the press or a typed reply                |
| `wait_for_reply`        | Keep waiting for an answer to a message the bot sent                                     |
| `create_upload_url`     | One-time upload link: the file is sent when curl finishes                                |
| `send_file`             | A small file passed inline (text or base64)                                              |
| `send_album`            | 2–10 photos/videos/documents as one album                                                |
| `send_location`         | A map pin or venue                                                                       |
| `send_poll`             | A native poll or quiz                                                                    |
| `send_draft`            | A live preview of an answer being written (private chat)                                 |
| `send_widget`           | An interactive HTML widget inside a message (private chat)                               |
| `set_widget_state`      | Change what a widget shows                                                               |
| `send_chat_action`      | "typing…" before a slow send                                                             |
| `edit_message`          | Change the bot's message text or buttons, e.g. one progress message                      |
| `delete_message`        | Delete the bot's message (or yours, in the private chat)                                 |
| `pin_message`           | Pin or unpin                                                                             |
| `react`                 | An emoji reaction instead of a reply                                                     |
| `forward_message`       | Copy a message (with its file) into another chat you can access                          |
| `send_as_user`          | In a personal chat, as you: text, or a file (inline or upload link)                      |
| `edit_as_user`          | Edit a message sent as you                                                               |
| `delete_as_user`        | Delete a message sent as you                                                             |
| `mark_read`             | Mark a personal chat's latest message read (needs that permission)                       |
| `list_chats`            | Your chat, groups, personal chats (with permissions), topics, t.me links                 |
| `search_messages`       | Keywords, sender, time, files, topic, or only messages that tag the bot                  |
| `get_recent_messages`   | Latest messages in a chat, or the window around one message                              |
| `get_message`           | One message in full, with its reply chain, button presses and reactions                  |
| `get_file`              | Download link for an attachment, and the content when small                              |
| `memory`                | Read and edit the [notes your assistants keep](../README.md#memory)                      |
|                         | — each write needs `if_version`; see [Owner and memory](#owner-and-memory)               |
| `list_sessions`         | Assistant sessions the bot knows of, and whether the relay is up                         |
| `message_session`       | Ask another session something, or hand it a request (needs the relay)                    |
| `wait_for_session`      | Keep waiting for that session's answer                                                   |
| `answer_session`        | Answer a session that asked you                                                          |
| `schedule_task`         | Create a recurring task the bot runs; most wait until you turn them on                   |
| `list_scheduled_tasks`  | The recurring tasks, or one in full                                                      |
| `update_scheduled_task` | Change a task's time, title or brief; most changes wait until you agree                  |
| `get_guest_call`        | Read a call from a chat the bot is not in                                                |
| `answer_guest`          | Answer it, by editing the bot's one message there: text, buttons, media                  |
| `scene_guide`           | The scene language in brief, and ready scenes to adapt (see Scenes)                      |
| `create_scene`          | A message the bot runs by itself: state, screens, rules; or a dry run                    |
| `get_scene`             | A scene's state, its creator's note, its latest events and, on request, its definition   |
| `update_scene`          | Change a running scene's state or definition, fire one of its `act:` rules, or finish it |
| `wait_for_scene`        | Wait for the next event a scene logs or wakes the assistant with                         |
| `list_saved_scenes`     | Your saved scenes: every scene created is saved, to reuse or adapt                       |
| `get_saved_scene`       | A saved scene's definition, or one of its earlier versions                               |
| `save_scene`            | Save a definition under a name, change a saved one (versioned), rename it                |
| `delete_saved_scene`    | Delete a saved scene and its earlier versions                                            |

Every send returns a `t.me` link the assistant can hand you. Buttons are recorded when pressed;
reactions on the bot's messages are recorded too (in groups, that needs the bot to be an admin).

What Telegram added in Bot API 10 is used where it helps:

- **Rich messages**: `send_message` and `edit_message` with `format: "rich"` take GitHub-flavoured
  Markdown with headings, tables, task lists, `<details>` and formulas, up to 32k characters in one
  message. Incoming rich messages are read as text.
- **Buttons** take a `style` (primary, success, danger).
- **For one member only**: `only_for` shows a group message to a single member (an ephemeral
  message; the bot must be an admin there). It is not stored.
- **Widgets**: `send_widget` sends one self-contained HTML document drawn inside the message.
  Telegram shows them only in the private chat with the bot for now. A widget's taps reach the bot
  as queries that must be answered within 15 seconds, so the Worker answers them itself and records
  each like a button press; the assistant reads them (`wait_for_reply` with `after_press`) and changes
  what the widget shows with `set_widget_state`.
- **Polls**: quizzes with several right answers, a description, revoting, options added by
  members, hidden results, a closing time.

## File transfers

Models cannot attach files to MCP calls, so files travel through short-lived links instead:

- **Sending**: `create_upload_url` returns a one-time link (10 minutes). Claude Code, or any agent
  with a shell, runs `curl -T file '<link>'`, and the Worker passes the file straight to Telegram.
  Nothing is stored. Up to 50 MB (photos 10 MB), which is Telegram's limit for bots.
- **Without a shell** (claude.ai chat, ChatGPT): `send_file` takes text, or base64 up to 1 MB. In
  claude.ai the code sandbox can use the curl route too once network access is enabled.
- **Receiving**: `get_file` returns a 15-minute download link, plus the content itself for images up
  to 1.5 MB and the start of text files (up to ~60k characters). Telegram lets bots download files up
  to 20 MB.

Upload links stream the body straight on to Telegram (the Worker never holds the file), so curl must
send the size — `curl -T` does. Links stop working after `/disconnect`.

## Scenes

A scene is a message the bot runs by itself. The assistant describes it once — its state, how the
message looks, and rules for each press, vote, reply or reaction — and goes. From then on the
Worker takes every event, changes the state, redraws the message and answers whoever pressed,
without a session. The assistant is woken only where its own rules call `wake()`.

A scene is yours, not the assistant's: it needs no session and no assistant to run. Any MCP client
can create one (a `session` id only tells `wake()` where to go), it keeps running when the assistant
is gone or `/disconnect`ed, and you can start a saved one yourself from the bot's menu (below).

On it: a who's-coming list, a checklist, a board for a long task with Pause and Stop, a triage of
findings that wakes the assistant when you press Done, a pinned control panel, tic-tac-toe (with a
bot to play against), Russian checkers, a quiz, mafia with the assistant as host. `scene_guide` hands
out these as presets to adapt.

```json
{
  "title": "Lunch?",
  "state": { "yes": {} },
  "view": {
    "text": "**Coming:** {len(yes)} {join(values(yes))}",
    "buttons": [
      [
        { "text": "Me", "press": "me" },
        { "text": "Ask Claude", "press": "ask" }
      ]
    ]
  },
  "rules": [
    { "on": "press:me", "do": ["yes[user.id] = user.name"] },
    { "on": "press:ask", "who": "owner", "do": ["wake('ask')"] }
  ]
}
```

The rules are written in a small language of its own (paths, arithmetic, `?:`, a few dozen pure
functions), parsed once when the scene is created and run with a step budget — never `eval`. Names
and replies from the chat are shown as text, never as markup, and reach the assistant fenced as data.

**Who can press what.** Anyone in the chat can press a button whose rule says `anyone`; `owner`
rules answer only you. Every press gets an answer: the rule's own, or why not ("not now", "only for
@you", "out of date" for an old keyboard or forged button data, "not so fast" past 10 events in 10
seconds per person).

**Waking the assistant.** A rule with `wake()` runs only if the wake may happen: it is your press,
or the chat is a group where your assistant answers with “Answer other members” on; and a member's wake fits
in the chat's hourly limit for others, which their tags and replies share. Where “Answer other members” is on,
a session acting for others spends it too when its `update_scene` act wakes it. Your own presses are
never limited. Otherwise the press is refused and nothing changes. When there is simply nobody to
wake — no assistant set up and chosen, and no session behind the scene that anything set up
reaches — the rule runs all the same, its `wake()` is only logged, and the presser hears that nobody
was woken.
Something set up that cannot be reached right now (the relay that carries the scene's session
offline with no routine to start another, settings that no longer read) refuses the press like a limit does ("Nobody can answer right now"), so it can be
tried again.

Like a group's sessions of the day, a scene keeps two audiences apart. Your wakes go into the
session that made the scene, where it can take messages, or start a new one. Other members' wakes never go
into that session: the first starts a session of its own for them, and later ones go there where it
can take them (or start another). A session that drives its scene with
`update_scene` `act` may wake only itself, and is never taken for you; on a scene that has no
session (one started from the menu, say), any client's `act` runs its rules without waking anyone. Each wake is a start in the
chat's log (📜 Starts, in a group where your assistant answers).

**Cost.** A press that changes something is one Worker request; it reads the scene's row and, for
each of its live messages, the stored copy, and writes two rows: the scene and the redrawn message's
record. A press within a second of the last edit writes two more when the held-back edit is made. A
refused press writes nothing, and a press that changes nothing writes nothing (except once a day, to
mark the scene as in use). `log()` and `wake()` write one more row each; a scene keeps its latest 200
events. Edits keep to one a second per message. Up to 20 active scenes per person per chat; a scene
nobody used for `RETENTION_DAYS` ends and is deleted a retention later, and its messages are kept as
long as it is. Scenes end, and their messages lose their buttons, when you lose access to the group
(or let a guest chat go); `/disconnect` signs assistants out but leaves scenes running — stop them
all with ■ Stop all scenes (in 🎬 Scenes, and under `/disconnect`'s reply). A vote the scene could not take (too fast, a full state) shows as an error in
`get_scene`, since nobody sees the answer to a vote.

**Saved scenes.** Every scene an assistant creates is saved in your library, as written, under a name
from its title (`counter`, `кто-идёт`, `हिंदी-क्विज़`, `counter-2` when the name is taken; `save_as`
picks one). A definition already saved is not saved twice, nor is one that differs from a saved one
only in its title or starting state: that is the same scene, started with other values. A later
session lists the library before building a scene and starts one that fits with `create_scene`
`template` (with `state` and `title` for that run), changes it for good with `save_scene` and the
version it read — the 20 versions before it are kept — or copies and adapts it under a new name.

**🎬 Scenes in the menu.** `/start` → 🎬 Scenes lists your running scenes in every chat, ten a page
(open one to see where its wakes go, or stop it), ■ Stop all scenes (asks first) and 📚 Saved
scenes. Pick a saved scene to read its title, note and what it holds (buttons, links, rules that send
messages, the events that wake the assistant), ▶ start it in your private chat with the bot, or delete
it. ▶ starts the version the card showed, once: if the scene changed meanwhile, or the press is a
second tap, you get the card again. A scene started there is yours and
has no session behind it: everything in it works with no assistant connected, and a `wake()` starts
your assistant if one is set up, or else wakes nobody and says so. The 20-a-chat limit applies.

**Ready-made games.** 🎬 Scenes also has ❌⭕ Tic-tac-toe and ⚪⚫ Checkers buttons, shipped with the
bot (`src/scenes/games.ts`) in English and Russian and shown even with an empty library. One tap
starts a game in your private chat as yours, like a saved scene, without adding it to your library; a second tap on
the same button starts nothing, even one at the same moment, and neither does a start past 20 running
scenes in the chat (one conditional insert checks both). Tic-tac-toe seats two (or one person on both seats, or you against
🤖, which wins when it can, blocks when it must and otherwise takes the centre or a corner), lights
up whose turn it is, the last move and the winning line, keeps a score and offers a rematch with
sides swapped. Checkers plays Russian draughts on 64 buttons: men step forward and capture both
ways, kings fly, capturing is mandatory, a capture goes on as a chain (the taken pieces stay as ✖
until it ends and cannot be jumped twice; a man crowned mid-chain goes on as a king; a king must land
where it can capture again, when it can), and a side with no move left loses. Draws are by agreement
only. To play with others in a group, ask the assistant: the same games are the `tictactoe` and
`checkers` presets.

Up to 100 saved scenes per person. What `save_scene` made, changed or renamed is kept on purpose; a
new scene makes room only by dropping the auto-saved one unused the longest, and when all 100 were
kept on purpose it runs without being saved. `save_scene` refuses a new name in a full library.
Saved scenes are not Telegram history: they outlive `RETENTION_DAYS` and the scenes started from
them, on purpose. They are your own, and go only with `delete_saved_scene`. Built-in presets stay as they are.

Scenes were tested against a fake Bot API only. On a live bot, check: the ephemeral reply to a press
(`whisper`), poll updates reaching the bot, `setChatMemberTag` (`tag`, needs the bot to be an admin
with that right), and how fast Telegram lets a busy scene be edited. An existing deployment asks
Telegram for poll updates only once it registers the webhook again: on the next visit to the
Worker's page, or the daily cron.

## Assistant sessions and relay

What starts a session:

- **Your private chat with the bot** (on once an assistant is set up; 💬 Answer in this chat in 🤖 Assistant turns it off): every
  message, forwards too — commands aside, and an answer a waiting `ask_user` picks up. Where the
  session can take messages (Claude's with the relay) the day's messages, from 00:00 UTC, go
  to one session; otherwise each message starts its own. A message right after a start — a forward, then what to do with it — joins that
  session, which reads the messages around its own.
- **A group**, once you turn it on in the group's screen: a mention of the bot, or a reply to a
  message your assistant sent there. One person per group: whoever turned it on first. If they leave
  the group, it passes to the next who asks. As in the private chat, the group's tags of the day go to one
  session, like in the private chat — yours to one, other members' to another, so the session you
  work in never hears a third party.
- **Any chat the bot is not in** (guest mode): tag the bot there, or reply to its message. Telegram
  hands the bot that one message and the one it replied to — no history, no members — and lets it
  post one message per call, which the session then edits: a placeholder at once, the answer when
  ready. That message can carry inline buttons (link, copy, or recorded presses: up to 200 a call,
  a press on a replaced keyboard counts for nothing) and become a photo, video, GIF, audio or document
  by URL — links and media https only, and none of them (nor copy buttons) on a call from someone
  other than the holder, since a model acting for a third party must not be able to plant a link or
  make Telegram fetch a URL. That restriction covers buttons, media and scenes only: a Markdown link
  in the text is not blocked, so the model is told never to put a URL a third party supplied in the
  text either. Or a scene can run on it (`create_scene` with `guest_call`, only on the holder's own
  call and unless the message became media; its link buttons are https only there): presses, toasts, alerts, whispers, screens, wakes — but no post, poll or
  die, since Telegram lets the bot send nothing else there, and no reply, reaction or vote reaches
  it. Such a chat is connected like a group: the first call there by someone who may use the bot
  and has an assistant set up binds the chat to them. From then on their assistant answers there,
  and other people's calls count only if they turn "👥 Answer other members" on for that chat (💬 Chats →
  the chat: others, their hourly limit, the log of starts, 🔌 Unlink this chat) — under the same rules
  and limits as in a group. Calls go to that chat's session of the day or start one; a reply to the
  bot's message there goes to the chat's latest session. Everything else in that chat is a third
  party's, and what your assistant writes there is seen by everyone in it.
- **Other members** of that group too, only if you turn on "Answer other members" — including messages posted
  as a channel or as the group, which always count as someone else's. The session helps them with
  what anyone could do on their own (answers, explanations, web search, talk about the chat). What is
  yours — connectors, data, memory, other chats, repositories, your account — and running code it
  uses for them only where your memory for the chat explicitly allows it; it declines the rest and
  tells you only on signs of abuse. It runs with your connectors, and with OpenAI a container with network, so that is a guard of
  instructions, not of access. Others are limited per chat: their new starts, their messages into sessions that run, and
  their scene wakes all count, 20 an hour by default; the group's screen takes any limit from 1 to 500. Where “Answer other members” is on, a session that works for them spends it too: its scene wakes through `update_scene` act, and an OpenAI chat session's `start_task`. Sessions working for you spend nothing. Past it the bot reacts 😴 and tells you quietly, once an hour. Your own starts and messages
  are never limited, and nothing is counted in your private chat with the bot (the provider's own limits still apply, and its 429 is reported as before).
  A reply of theirs to your assistant's message starts a new session too, told which session wrote
  it — under the same rules.

Every start goes into the chat's 📜 Starts: who, when, the first words and a link to the session.

**Who does the work.** Claude's routine runs on Sonnet and does the talking: it answers what it can at
once and hands real work — research, building something, code — to a subagent on Opus, in the
background, so the next message is not kept waiting. An agent sends its result itself and names
itself (`agent`, next to `session`); a reply to that message reaches the session marked as that
agent's, and the session passes it on. OpenAI's chat session has a hosted container for
quick checks and hands longer work to a task session (`start_task`); Codex does it itself, on the
machine. The prompt — the same core for all three, with a few lines for each — also tells the assistant to write the way the chat does — its language,
length and tone — rather than as an assistant with a house style.

**Tags by another name.** If the bot has more usernames than the one BotFather gave it — a
secondary one ending in `agent`, `ai`, `app` or `game`, which Telegram lets Premium owners assign to
two of their bots, or a collectible one — list them in `BOT_USERNAMES` (comma-separated), and a tag
by any of them counts.

Never: commands, edits, answers to the bot's own prompts, a reply that a waiting `ask_user` will
pick up, and — in groups — forwards and messages via inline bots. Each message starts one session at
most, however often Telegram retries it. The bot reacts 👀 when a new session starts (not when a
message goes into one already running); sessions answer by replying to it rather than tagging
anyone. Failures go to your private chat, never to the group. Each start is a session billed by
its provider, and counts toward its limits.

### Talking to other sessions

Claude Code cloud sessions cannot be written to from outside: only a full Claude Code sign-in can
put a message into one (OpenAI's sessions take messages from the Worker itself, and Codex's go
through the relay that runs them). A **relay** can run on an always-on Linux machine (an Oracle free
VM will do) or a Mac signed in to Claude Code. The bot queues messages; the relay asks for them and the
Worker holds the request until one comes, up to 25 s, so a message is on its way within a couple of
seconds — about 3,500 Worker requests a day, a few percent of the free plan. The relay passes each
one on with `claude -p --cloud <session>`. It needs no open port or domain.

With the relay:

- A reply to a session's message goes into **that** session instead of starting a new one; so do
  a chat's messages of the day, guest calls among them. Nothing new starts, so the bot puts no 👀 on them.
- `list_sessions` shows the sessions the bot knows of (started by a tag, wrote through the bot, or
  were messaged). `message_session` asks one of them something — "how is the migration going?" —
  or hands it a request, by id or link; the session answers with `answer_session`. A session the
  bot does not know of is reached by its link.
- A session started by a tag first looks for a session already on the request, and asks it or
  hands the request over instead of doing the work twice.

Everything passed on arrives marked as data, with who stands behind it by the bot's own records:
you, a third party, or unknown (a session the bot did not start). A session started by someone
else's tag, or one their replies were passed into, counts as theirs. The receiving session acts for
you; for anyone else it gives a short status answer, and more only where the chat's memory Trust
allows that person. The label rests on the session id the sender gives: every assistant of yours
signs in the same way, so a session talked round can name another's id. It narrows what a message
can claim; it is not proof — keep "Answer other members" where you trust people.

Without a relay, or while it is down, everything works as before: a reply starts a new session that
carries on, and the session tools say why another session cannot be reached. If the relay's Claude
sign-in expires or it goes quiet, you hear once, and the session that answers instead says so too.

### Codex relay

Codex is not signed in to the bot on that machine. Each job comes with an MCP token of its own,
bound to its session and valid about as long as the run may last (an hour); the relay hands it to
Codex in an environment variable (`-c mcp_servers.tg_relay.bearer_token_env_var=TG_MCP_TOKEN`),
never on a command line or in the log. Whatever session id a run passes, its calls count as its
own session, so a sandboxed run cannot speak as one of yours. The tokens hang on one sign-in,
**Codex runs**, listed with the others; removing Codex or losing access revokes it. A Codex session
messaged by a caller that no token binds (a Claude session, say) counts that message as a third
party's.

The relay says what it runs (`claude` or `codex`, and `codex-sandbox` after its isolation probe passes) and
is handed only those jobs. A start runs
`codex exec --json` in the background — three at most at once, one at a time per session — and
tells the bot the thread's id as soon as Codex prints it; messages for that session (replies, the
day's messages, `message_session`) wait for it and go in with `codex exec resume`. A start that fails,
or that the relay does not pick up within minutes, is not handed to another provider: you hear why,
once.

Codex runs with your account on that machine, so the screen sets a sandbox policy: **Others** (the
default) sandboxes whatever a third party stands behind — their message, their scene's wake, a
session their words went into — **All** sandboxes everything, **None** nothing. Without the sandbox
Codex has full access, from the working directory you set (your home by default).

A sandboxed run puts the whole `codex` process and its children in a box of its session's own,
`~/.tg-relay/sandbox/<session>`, with its workspace and Codex state. On Linux that is
[bubblewrap](https://github.com/containers/bubblewrap): a fresh `/tmp`, an empty home mount, its
own PID namespace, and the runtime and some system paths read-only. On macOS it is a Seatbelt
profile: `HOME` is the box, file contents outside it and the allowed system paths cannot be read
and nothing outside it can be written, but file names and sizes everywhere stay visible. The Mac
supervisor stops the job's process session when the run ends; a descendant that starts a session
of its own escapes that and outlives the job, still inside Seatbelt (see the warning in the
[README](../README.md#the-codex-sandbox)).

Codex can reach the model and the bot over the network. Its MCP token goes in through a file
descriptor. Its `auth.json` is copied into the box for each run and taken out after; if Codex
refreshed it and it is still the same account, the refresh is merged back. Where Codex's own
sandbox works inside the box, it adds a second, read-only layer; otherwise the box alone holds
the run.

A sandboxed thread lives in its box, apart from yours, and a session stays on the side it started
on: a message that would run on the other side — a third party's reply to your thread, say — starts
a new session that carries on, so their words never go into a thread that runs unsandboxed, and
`message_session` from such a caller into it is refused. A job keeps the sandbox it was queued with.

Before it says it can sandbox, the relay checks that Codex starts in the box, can write its
workspace and cannot read protected files; when a check fails, the startup log names it, with its
stderr. On Ubuntu 24.04 and later
AppArmor may keep it from making a sandbox (`kernel.apparmor_restrict_unprivileged_userns=1`): the
installer then prints a profile for `/usr/bin/bwrap` alone and the `apparmor_parser` command that
loads it. If the outer sandbox fails its probe, the relay refuses sandboxed runs. **None** turns
the sandbox off for everyone.

## Hosting limits

Cloudflare's limits are **per account**, shared by every Worker on it. On the free plan:

| Resource        | Free plan           | What this Worker spends                                  |
| --------------- | ------------------- | -------------------------------------------------------- |
| Worker requests | 100,000 / day       | one per Telegram update, one per MCP call                |
| D1 rows written | 100,000 / day       | ~2 per stored message (insert, and the delete at expiry) |
| D1 rows read    | 5,000,000 / day     | a search reads the messages in the window it covers      |
| D1 storage      | 500 MB per database | ~0.5 KB per message                                      |

That is roughly **50,000 stored messages a day** across everything on the account. What keeps it
low:

- Only chats someone connected are written. Messages from other chats are dropped without a write.
- `messages` has no secondary index (each index entry is one more billed row).
- OAuth codes, tokens and file links are signed, not stored.
- Command answers go back in the webhook response itself, without a separate Bot API call.
- A scene writes two rows per press that changes it (the scene and its redrawn message), and nothing
  for one that does not.

Reads are cheaper but not free: a keyword search scans the stored messages of the chats and time
window it covers (pass `since` and it starts at that day), so searching a very busy group hundreds
of times a day can reach the read cap. When either D1 cap is hit, D1 refuses all queries until the
next UTC day.

**Added groups cost you**: anyone can add your bot to a busy group, and your account pays for the
Worker requests its updates cause, even when nothing is stored. Use the switch at the bottom of
**/start → 💬 Chats** to have the bot leave groups someone else adds.

If you outgrow it, the $5 Workers Paid plan includes 10M requests and 50M D1 row writes a month.
Increasing `RETENTION_DAYS` uses more storage and can increase reads for the daily cleanup and
wide searches.

## Owner and memory

**Owner.** The first account to complete sign-in owns the bot; it is stored in the database. Set
`OWNER_USER_ID` to pin it before anyone signs in. Set it as a secret (`wrangler secret put
OWNER_USER_ID`, or **Settings → Variables and Secrets** with the type **Secret**), because a plain
dashboard variable may be dropped by a later deploy. `ALLOWED_USER_IDS` is deprecated: a single ID
there still acts as `OWNER_USER_ID`. If the variable disagrees with the stored owner, every request
except `/health` gets a 500 until `OWNER_USER_ID` matches the stored owner again. Reset the database
only to hand the bot to another account.

**Upgrading a multi-account deployment.** The migration to one owner refuses (500, nothing changed)
until `OWNER_USER_ID` is set. Once it is, the other accounts' data is deleted.

**Groups added by someone else.** The bot stays silent and stores nothing. The owner gets a private
message with who added it, a link to that message and **Connect** / **Leave** buttons. The switch at
the bottom of **/start → 💬 Chats** makes the bot leave such groups silently instead. **Leave and
disconnect** on a connected group makes the bot leave it: stored messages stay readable until
`RETENTION_DAYS` pass, and nothing can be sent there.

**Memory.** Three kinds of document: `general` (every chat, up to 4,000 characters), `me` (the
private chat) and one per group (up to 16,000 characters). `memory view` of a chat shows its
document and `general`, each with a version, and a `memory_hash` for the pair.

- Writes (`create`, `str_replace`, `insert`, `delete`) take `if_version`: the document's version as
  last viewed, `"new"` for none. A stale version writes nothing and returns the text as it is now. A
  successful write returns the new version and the `memory_hash` when one applies. The menu's **Undo** is not
  conditional.
- Tools that act in a chat (sending, editing, deleting, pinning, reacting, forwarding, scenes,
  answering as the user) take `memory_hash`. It is required once the chat or `general` has memory:
  without it, or with a stale one, nothing is done and the refusal shows the memory and the current
  hash. Reads, waits, `mark_read`, `memory`, `save_scene` and `message_session` do not need it.
  `list_chats` shows the `general` text, one shared hash and `memory: yes` per chat.

## Security

- **Webhook**: Telegram's calls are accepted only from its published ranges (`149.154.160.0/20`,
  `91.108.4.0/22`) **and** with the secret token registered with the webhook, compared in constant
  time. The secret is an HMAC of the bot token, not the token itself.
- **Webhook origin**: the first public URL the Worker is opened under is where the webhook points,
  and other hosts (preview URLs, extra routes) cannot move it. To move to a new domain:
  `bunx wrangler d1 execute telegram-mcp --remote --command "DELETE FROM meta WHERE key IN ('public_origin','webhook_fingerprint')"`,
  then open the new URL.
- **One secret**: every key (token signing, webhook secret) is derived from `BOT_TOKEN`. Revoking
  the token in BotFather invalidates all sessions and links; the Worker re-registers the webhook on
  its own (on the next visit to its page, or the daily cron).
- **Login** is Telegram Login, checked against the bot token's hash, valid for 10 minutes. OAuth
  uses PKCE, and codes only go to Claude's and ChatGPT's exact callback URLs or to loopback. Before
  Telegram's login, a page names the assistant that will get access, and the sign-in can only finish
  in the browser that saw it, so a link someone else started cannot be accepted by mistake.
- **One owner**: a deployment belongs to one Telegram account, the first to complete sign-in (or
  `OWNER_USER_ID`). Other accounts are refused at sign-in and by the bot. See
  [Owner and memory](#owner-and-memory).
- **Access** is checked on every call: your own private chat, groups where you hold a grant, and your personal chats while your business connection is on, with only the
  permissions you gave it in Telegram. Personal messages are keyed by your account, so no query can
  return them to anyone else. A model cannot post to or read any other chat. It can only edit or delete the
  bot's own messages, and in a shared group only those sent for the same user.
- **Refresh tokens rotate**: each refresh returns a new one and retires the old. A retired token
  coming back after its successor was used, or more than 10 minutes later, means someone else holds
  a copy, and that sign-in's tokens are revoked. An assistant used at least once in 90 days never
  has to reconnect.
- **Sign-ins** in the bot's menu lists where an assistant is signed in with your account (Claude,
  ChatGPT, an app on your computer), with when it signed in and was last seen. Signing one out stops
  its tokens on the next call (tokens issued before this list existed run out within a day instead). Upload and download links it already made keep working until they
  expire (10 to 15 minutes); signing out everywhere stops those too.
- **`/disconnect`** (or **Sign out everywhere**) revokes every token you issued. Your scenes keep
  running (they need no assistant); **■ Stop all scenes** ends them.
- **What is stored**: message text and attachment metadata (Telegram file ids, not the files), for
  `RETENTION_DAYS`. Whoever runs the Worker can read the database. Run your own.

## Development

```bash
bun install
```

```bash
bun test
```

```bash
bun run lint
```

```bash
bun run dev
```

- `bun test`: unit tests plus end-to-end runs of the real Worker against SQLite (behind a D1-shaped
  adapter) and a fake Bot API. They cover the webhook gate, groups and grants, topics, replies,
  buttons, file links, OAuth, the single owner, and concurrent and out-of-order updates.
- `bun run lint`: prettier, eslint, tsc (TypeScript 7) and knip. It fixes what it can in place;
  `bun run check` only reports, and is what CI runs, with `bun test`, on pushes to `main` and on
  pull requests.
- `bun run dev` reads `BOT_TOKEN` from `.dev.vars` or `.env`. To feed it webhook calls from your
  machine, also set `DEV_SKIP_IP_CHECK=1` there (never in production).

`wrangler` needs Node. On a Bun-only machine, `bun add -d node-linux-x64` (or your platform's
package) and put its `bin` on `PATH`.
