# telegram-mcp

Connect Claude, ChatGPT or Codex to Telegram. Your assistant can send you updates and files, ask
questions with buttons, and find messages in chats you connect. You can also start an assistant
from Telegram itself.

[Setup](#setup) · [Try it](#try-it) · [Connect more chats](#connect-more-chats) ·
[Start an assistant from Telegram](#start-an-assistant-from-telegram) · [Scenes and memory](#scenes-and-memory)

## Setup

If you already have a bot and its connector URL, go to [Connect your assistant](#connect-your-assistant).

### Create and deploy your bot

1. Send `/newbot` to [@BotFather](https://t.me/BotFather). Save the token and your bot's username.
2. Deploy to Cloudflare. Enter the bot token as `BOT_TOKEN`.

   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/iamnalinor/telegram-mcp)

3. Open your deployed Worker in a browser and follow the instructions on the page. In BotFather,
   send `/setdomain`, choose your bot, and enter the Worker's hostname, for example
   `telegram-mcp.<your-subdomain>.workers.dev`. Telegram sign-in uses this hostname.
4. Connect your assistant (next section). The first account to complete sign-in owns the bot;
   anyone else who tries is refused. To pin the owner instead, do it before you connect the
   assistant: send `/start` to your bot, copy the Telegram ID shown there and add it as
   `OWNER_USER_ID`. Add it as a secret
   (`bunx wrangler secret put OWNER_USER_ID`, or **Settings → Variables and Secrets** in
   Cloudflare with the type **Secret**): a plain dashboard variable may be dropped by a later
   deploy. `ALLOWED_USER_IDS` is deprecated; a single ID there still works as `OWNER_USER_ID`. If
   `OWNER_USER_ID` names a different account than the stored owner, the Worker answers 500 (every
   request except `/health`) until `OWNER_USER_ID` matches the stored owner again. Reset the
   database only to hand the bot to another account.

<details>
<summary>Deploy from a terminal</summary>

In the repository, create a local `.env.deploy` file containing `BOT_TOKEN=your-token` with the
token from BotFather. Run these commands, then continue with step 3 above.

```bash
bun install
bunx wrangler login
bun run deploy --secrets-file .env.deploy
```

</details>

### Connect your assistant

Use your deployment's URL with the trailing slash, for example
`https://telegram-mcp.<your-subdomain>.workers.dev/`. When the assistant opens Telegram sign-in,
confirm your account and allow the bot to message you.

- **Claude and Cowork** — open **Plugins → Add → Add custom connector**. On
  Team and Enterprise, ask an authorized admin to use **Organization settings → Connectors →
  Add → Custom → Web**. Enter the URL, choose sign-in, and select **Register automatically**
  if asked how to register the OAuth client. Find the connector under **Plugins**, click
  **Connect**, and enable it in your conversation. See
  [Claude's connector guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
- **ChatGPT on the web** — go to **Plugins → + → Add custom MCP server**. Enter the URL, choose
  **OAuth** with automatic registration (DCR), and select **Create as a plugin**. Install it
  and select it in your chat by typing `@`. If the option to add a server is missing, ask your
  workspace admin about custom MCP permissions. See
  [ChatGPT's custom MCP guide](https://developers.openai.com/api/docs/guides/custom-mcp-server).
- **Claude Code** — register the connector, then run `/mcp` inside Claude Code to sign in.

  ```bash
  claude mcp add --transport http telegram "https://telegram-mcp.<your-subdomain>.workers.dev/"
  ```

- **Codex** — add the connector and sign in from your terminal.

  ```bash
  codex mcp add telegram --url "https://telegram-mcp.<your-subdomain>.workers.dev/"
  codex mcp login telegram
  ```

After signing in, send `/start` to the bot again to open the full menu. You can now connect groups,
manage sign-ins, or choose which assistant answers in Telegram.

## Try it

Ask your assistant to use Telegram in an ordinary prompt.

| What you want                | Try asking                                                                                     |
| ---------------------------- | ---------------------------------------------------------------------------------------------- |
| A message when you're away   | “Ping me in Telegram when the build finishes.”                                                 |
| A decision from your phone   | “Ask me in Telegram before deploying. Give me Deploy and Wait buttons.”                        |
| A file from the assistant    | “Send the report to my Telegram.”                                                              |
| Help with something you sent | Send the bot a file, then ask “Summarize the PDF I just sent you in Telegram.”                 |
| A recap from a group         | “Find the messages that tagged the bot in Design this week and summarize what needs my reply.” |
| A post for a group           | “Make a Telegram poll in the Design group for Tuesday or Thursday.”                            |

You can also send photo albums, locations, formatted messages and, in your private chat with the
bot, live drafts and interactive widgets. Ask for a link to jump straight to a message.

Assistants with shell access can send files up to 50 MB (photos up to 10 MB) and open attachments
up to 20 MB. Other clients can send text and small files.

### Use files in Claude

Claude reads attachments through the connector, but downloads them with `curl` from its own
sandbox, and that sandbox has its own network settings. If the download fails with
`403 CONNECT tunnel failed`, the session is not allowed to reach your Worker. Allow all domains,
or add your Worker's hostname (`telegram-mcp.<your-subdomain>.workers.dev`) to the allowlist, then
ask Claude to fetch the attachment again: the old link may have expired (links last 15 minutes).

- **claude.ai or Cowork** — **Settings → Capabilities → Code execution** (**Create and edit
  files** in the newer layout), then **Allow network egress → All domains**, or list your
  hostname under **Additional allowed domains**. On Team and Enterprise an admin sets this in
  **Organization settings → Capabilities**. Cowork picks the change up in a new session. See
  [code execution settings](https://support.claude.com/en/articles/12111783-create-and-edit-files-with-claude)
  and [Cowork network access](https://support.claude.com/en/articles/13455879-use-claude-cowork-on-team-and-enterprise-plans).
- **Claude Code on the web** — in your environment at `claude.ai/code`, set **Network access**
  to **Full**, or to **Limited** with your hostname under **Allowed domains** (keep **Allow
  package managers** on to keep the default list). See
  [cloud environment settings](https://code.claude.com/docs/en/cloud-environments#network-access).

Some Team users report that Cowork still blocks domains they added
([report](https://github.com/anthropics/claude-code/issues/63182),
[tracking issue](https://github.com/anthropics/claude-code/issues/38984)).

## Connect more chats

### Groups

1. In the bot's private chat, open **/start → 💬 Chats → ➕ Add to a group** and pick a group.
   If the bot is already there, send `/connect@YourBotUsername` in the group.
2. Ask your assistant to read or post in that group by name. You can also name a forum topic.
3. Manage access from **/start → 💬 Chats** or `/groups`. Each member connects or revokes
   access for their own assistant.

If you want the bot to see regular group messages, disable privacy mode with
`/setprivacy` in BotFather and re-add it to existing groups, or make it a group admin.
With privacy mode on, a non-admin bot sees commands, mentions and replies to it. The
group's screen in **💬 Chats** tells you how far back your assistant can read.

### Personal chats

1. In BotFather, open your bot's **Bot Settings** and enable **Secretary Mode** (formerly
   Business Mode).
2. In Telegram, go to **Settings → Telegram Business → Chatbots**, add the bot, and select
   the conversations to share. Connect your assistant before using them.
3. Give the bot the permissions you want it to have, such as replying, marking messages read or
   deleting messages it sent. Replies go out in your name. Telegram allows replies within 24
   hours of the other person's last message.

The assistant can read selected personal chats from the time you connect them. Removing the
bot from **Chatbots** deletes the personal chat history it stored. **/start → 💬 Chats →
🔗 Personal chats** shows whether they are connected and what the assistant may do there.

## Start an assistant from Telegram

You can also write directly to the bot and get an answer back in Telegram. Open **/start →
Assistant**, set up a provider, then select it to answer new messages.

- **Claude** — open **Assistant → Claude** and follow the instructions to create a
  [Claude Code routine](https://claude.ai/code/routines). The bot gives you the prompt to
  paste and asks for your routine's trigger ID and token in the private chat. Attach the
  Telegram connector to the routine.
- **Codex** — install the relay on your own Linux or macOS machine and sign in with your
  ChatGPT account. Follow the [Codex setup below](#codex-on-your-machine).
- **OpenAI** — open **Assistant → OpenAI** and send a project API key when the bot asks for it
  in the private chat. Trust whoever controls the key and its OpenAI project. They can access
  the sessions and the data those sessions handle. Both chat and task sessions run in OpenAI's
  hosted containers and are billed to your API account, including sessions started by others
  in your groups. **Webhook** reports failed sessions to Telegram.

The Codex and OpenAI settings let you choose Luna, Terra, Sol or Astra. OpenAI publishes
versioned model IDs such as `gpt-6.2-sol`. The integration uses the provider catalog to pick
the newest available version in the selected family.

With an OpenAI API key configured and **Transcribe with OpenAI API** on (the default),
`transcribe_file` is available to any client signed in to the Telegram MCP server. This works
with or without an active Assistant provider in the bot. The tool accepts Telegram audio or a
local audio file and bills the configured OpenAI API account. The assistant decides when to
transcribe based on the request, context and permissions in the chat's memory. Without built-in
transcription, the assistant can use a local recognizer when its environment allows it.

Choose where the assistant can reply.

- **Private chat** — write to the bot or forward a message with what you'd like it to do.
  Use **💬 Answer in this chat** in the **🤖 Assistant** menu to turn replies on or off.
- **Group** — open the group in **💬 Chats** and turn on **🤖 Answer here**. Tag the bot
  or reply to an assistant message. **👥 Answer other members** allows other group members to
  start the assistant. You can set their hourly limit and see starts in the group's menu.
- **Guest chat** — turn on **Guest Mode** for your bot in BotFather. Tag the bot in a chat
  it hasn't joined. It can see your mention and the message you replied to. Guest chats
  appear in **💬 Chats** too, with access for other members and **🔌 Unlink this chat**.

### Scheduled tasks

Ask any connected assistant to schedule a task; **/start → ⏰ Schedule** runs, pauses or deletes
it. To change one, ask the assistant too ("move the digest to 10"). A task from Claude or a
connected app waits paused until you press **Turn on** in the bot's message about it, and a change
waits for **Change** while the task runs as before: only OpenAI and Codex sessions carry proof that
the bot started them for you. Each run starts a fresh session with the provider selected when
the schedule fires. Write a self-contained brief with any sources and where to send the result.
The owner's private chat is the default destination.

Schedules use five-field cron and an IANA time zone, for example `0 9 * * *` in
`Europe/Moscow` for 9 a.m. every day in Moscow. After downtime, the worker launches only the
latest due run if it is less than two minutes late.

### Set up the relay

The relay runs as a systemd service on Linux, or as a LaunchAgent on macOS (it needs Homebrew
there; run the installer as the user logged in to the desktop). You have one relay per Telegram
account: installing a new one replaces the old one.

#### Keep a Claude conversation going

With the relay, a reply in Telegram goes into the same Claude Code cloud session instead of
starting a new one. Put it on a machine that is always on: open **Assistant → Claude → Relay →
Install command**, run the command there, sign in with `claude` and `/login`, and
[restart the relay](#restart-the-relay).

#### Codex on your machine

1. In Telegram, open **Assistant → Codex → Install command** (**Codex → Connection** once it is
   set up) and run the command on your Linux or macOS machine.
2. Sign in with `codex login`. For sandboxed runs the login has to be in a file:
   `codex -c 'cli_auth_credentials_store="file"' login`.
3. [Restart the relay](#restart-the-relay). Once the Codex screen says **Online**, press **Switch
   to Codex** and send the bot a test message. The Codex screen sets the working directory and the
   sandbox policy.

#### The Codex sandbox

Codex runs on your machine with your account, so the sandbox policy decides who gets a sandboxed
run: **Others** (the default) sandboxes whatever someone else stands behind, **All** sandboxes
everything, **None** nothing. A sandboxed run gets a directory of its own and can still reach the
network; it cannot read your files, keys or the relay's token. Linux uses
[bubblewrap](https://github.com/containers/bubblewrap), macOS uses Seatbelt (`sandbox-exec`).
Before taking sandboxed jobs the relay checks that the sandbox actually holds, and refuses them if
it does not.

> [!WARNING]
> **On macOS a sandboxed run can leave a process behind.** When a job ends or times out, the relay
> stops every process in the job's session. A program that detaches into a session of its own
> (`setsid`, a double fork) is not found and keeps running after the job. It stays inside
> Seatbelt — it still cannot read your files — but it keeps the network and the job's directory,
> and for up to an hour the job's token, so it can still use the bot's tools as that session.
> Someone who can start a sandboxed run, by default anyone you let call the assistant, could
> leave such a process on purpose. Seatbelt also lets a run see file and folder names (not
> contents) outside its directory. Linux has neither problem: the run's PID namespace ends with
> it. If that matters for you, run the relay on Linux (a Linux VM on the Mac works), or do not let
> other people start the assistant. Rebooting the Mac clears whatever was left.

#### Restart the relay

| Platform | Restart                                              | Check logs                      |
| -------- | ---------------------------------------------------- | ------------------------------- |
| Linux    | `sudo systemctl restart tg-relay`                    | `journalctl -u tg-relay -f`     |
| macOS    | `launchctl kill SIGTERM "gui/$(id -u)/dev.tg-relay"` | `tail -F ~/.tg-relay/relay.log` |

On macOS the relay keeps its own log: past 5 MB it moves to `relay.log.1`, replacing the one before.

## Updating

The Deploy to Cloudflare button creates a new repository in your Git account (not a fork) and
Cloudflare deploys it on every push. Its history is most likely unrelated to this repository's, so
the first update merges the two. Clone your copy, then:

```bash
git remote add upstream https://github.com/iamnalinor/telegram-mcp.git
git fetch upstream
git merge upstream/main --allow-unrelated-histories   # first time only
git push
```

Resolve the conflicts of the first merge by taking this repository's version of each file, except
in `wrangler.jsonc`: keep your own `name`, `database_name` and any `database_id` (changing them
deploys a second Worker or database). Later updates are a plain `git merge upstream/main` and
`git push`. If you forked the repository by hand instead, GitHub's **Sync fork** button does the
same. Do not press the Deploy button again: it creates a second Worker and a second database. The
database schema updates itself on the first request after the deploy.

If several accounts used your bot before this version, set `OWNER_USER_ID` before you update.
Without it the migration refuses (the Worker answers 500 and nothing changes). With it, the other
accounts' records are removed during the migration, and their messages are deleted over the
following nights in bounded sweeps.

After an update, refresh the connector's tool list in each assistant and set the tool
permissions again, because tools and their parameters may have changed:

- **Claude** — **Settings → Connectors**, the connector's **⋯** menu, **Refresh tools list**. Then
  open the connector's page and set each tool (or category) again to **Always allow**,
  **Needs approval** or **Blocked**.
- **ChatGPT** (developer mode) — **Settings → Connectors (Apps)**, choose the connector, **Refresh**.

Menus move. If a label differs, look for the same action on the connector's page.

## Scenes and memory

### Scenes

A scene is an interactive Telegram message that keeps working after the assistant leaves.
Ask the assistant to make a sign-up list, checklist, quiz, game or a panel with buttons. Try
“Make a sign-up in the Design group for Friday lunch, with Join and Leave buttons.”

Open **/start → 🎬 Scenes** to see or stop running scenes. **📚 Saved** lets you start
one again in your private chat. Tic-tac-toe and checkers start from the same screen in one tap. You can also
ask the assistant to start a game in a group. To stop them all, use **Stop all scenes**.

### Memory

Ask your assistant to remember preferences or facts for a chat. For example, “Remember
that Design posts should be in English and keep our release checklist in this chat's
memory.” Your connected assistants share those notes. You get a private notice with
**Undo** when memory changes. Manage saved notes in **/start → Memory**. Use the chat's **Trust**
section to tell assistants who may use your resources or ask them to act for you.

There are three kinds of notes: **general** rules for every chat (up to 4,000 characters),
**me** for your private chat with the bot, and one per group (up to 16,000 characters each).
Assistants must read the notes before they act in a chat, so rules in general memory
apply everywhere.

### Groups added by someone else

If someone other than you adds the bot to a group, the bot stays silent there and stores nothing.
You get a private message saying who added it, with **Connect** and **Leave** buttons. To leave
such groups without a notice, use the switch at the bottom of **/start → 💬 Chats**. **Leave and
disconnect** on a group makes the bot leave it: the assistant can no longer send there, and
messages already stored stay readable until the retention period ends.

## Manage access and history

- Sign one assistant out in **/start → 🔑 Sign-ins**, or all of them with `/disconnect`. Running
  scenes stop separately, with **Stop all scenes**.
- The bot keeps what it receives for 30 days. Whoever deploys it can change that with
  `RETENTION_DAYS`; a Wrangler deploy needs the value again each time, for example
  `bunx wrangler deploy --var RETENTION_DAYS:60`. Run the Codex relay's installer again afterwards,
  so it keeps sandbox sessions for as long. Saved scenes and memory are not part of it: they have
  their own controls.
- Whoever runs the deployment can read the messages and attachment details it stores. For chats
  you want to keep to yourself, deploy your own.

[Technical reference](docs/reference.md) · [MIT License](LICENSE)
