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
4. Send `/start` to your bot in Telegram. To restrict who can connect, copy the Telegram ID shown
   there and add it as `ALLOWED_USER_IDS` under the Worker's **Settings → Variables and Secrets**
   in Cloudflare. Separate multiple IDs with commas. An empty list lets anyone connect their own
   account.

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

- **Claude and Cowork** — go to **Customize → Connectors → Add → Add custom connector**. On
  Team and Enterprise, ask an authorized admin to use **Organization settings → Connectors →
  Add → Custom → Web**. Enter the URL, choose sign-in, and select **Register automatically**
  if asked how to register the OAuth client. Find the connector under **Customize →
  Connectors**, click **Connect**, and enable it in your conversation. See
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

If Claude can see an attachment but cannot download it, check network access for the session.
Enable access to **all domains**. If you use an allowlist, add the hostname from the download
link, such as `telegram-mcp.nalinor.workers.dev` for that deployment.

- **claude.ai or Cowork** — go to **Settings → Capabilities → Code execution** (called
  **Create and edit files** in the updated layout) and select **Allow network egress → All
  domains**. Use **Additional allowed domains** for an allowlist. A Team or Enterprise admin
  manages this under **Organization settings → Capabilities**. Start a new Cowork session
  after the change. See [code execution settings](https://support.claude.com/en/articles/12111783-create-and-edit-files-with-claude)
  and [Cowork network access](https://support.claude.com/en/articles/13455879-use-claude-cowork-on-team-and-enterprise-plans).
- **Claude Code cloud** — open your environment at `claude.ai/code` and set **Network access**
  to **Full**. For an allowlist, choose **Limited**, add one hostname per line under
  **Allowed domains**, and keep **Allow package managers** checked to retain the default list.
  See [cloud environment settings](https://code.claude.com/docs/en/cloud-environments#network-access).

A `403 CONNECT tunnel failed` means the session's network settings blocked the download. Update
access before trying again, then ask Claude to fetch the attachment again for a fresh link. Team
users have reported that additional domains can still be blocked in Cowork. See the
[Team report](https://github.com/anthropics/claude-code/issues/63182) and
[tracking issue](https://github.com/anthropics/claude-code/issues/38984).

For local voice transcription with `faster-whisper`, an allowlist also needs `huggingface.co`
and the model's storage hosts. See [Hugging Face's download hostnames](https://huggingface.co/docs/hub/en/models-downloading#downloading-behind-a-proxy-or-firewall).

## Connect more chats

### Groups

1. In the bot's private chat, open **/start → Connect a group** and pick a group. If the bot
   is already there, send `/connect@YourBotUsername` in the group.
2. Ask your assistant to read or post in that group by name. You can also name a forum topic.
3. Manage access from **/start → Groups** or `/groups`. Each member connects or revokes
   access for their own assistant.

If you want the bot to see regular group messages, disable privacy mode with
`/setprivacy` in BotFather and re-add it to existing groups, or make it a group admin.
With privacy mode on, a non-admin bot sees commands, mentions and replies to it. The
**Groups** screen tells you how far back your assistant can read.

### Personal chats

1. In BotFather, open your bot's **Bot Settings** and enable **Secretary Mode** (formerly
   Business Mode).
2. In Telegram, go to **Settings → Telegram Business → Chatbots**, add the bot, and select
   the conversations to share. Connect your assistant before using them.
3. Give the bot the permissions you want it to have, such as replying, marking messages read or
   deleting messages it sent. Replies go out in your name. Telegram allows replies within 24
   hours of the other person's last message.

The assistant can read selected personal chats from the time you connect them. Removing the
bot from **Chatbots** deletes the personal chat history it stored.

## Start an assistant from Telegram

You can also write directly to the bot and get an answer back in Telegram. Open **/start →
Assistant**, set up a provider, then select it to answer new messages.

- **Claude** — open **Assistant → Claude** and follow the instructions to create a
  [Claude Code routine](https://claude.ai/code/routines). The bot gives you the prompt to
  paste and asks for your routine's trigger ID and token in the private chat. Attach the
  Telegram connector to the routine.
- **Codex** — install the relay on your own Linux or macOS machine and sign in with your
  ChatGPT account. Follow the [Codex setup below](#codex-on-your-machine).
- **OpenAI** — open **Assistant → OpenAI** and send a project API key when prompted in the
  private chat. You can choose the models there. Set up **Webhook** if you want failed
  sessions reported in Telegram. **Transcribe with OpenAI API** is on by default. Send your
  own voice note or audio to the bot to have it understood automatically. For someone else's audio,
  reply to it and tag the bot, or forward it to the bot and ask in the next message.
  Recordings up to 20 MB go to OpenAI for transcription and use your API account.
  You can turn transcription off in the same menu.

Choose where the assistant can reply.

- **Private chat** — write to the bot or forward a message with what you'd like it to do.
  Use **Here** in the **Assistant** menu to turn replies on or off for this chat.
- **Group** — open the group in the bot's **Groups** menu and turn on answering. Tag the bot
  or reply to an assistant message. **Others too** allows other group members to start the
  assistant. You can set their hourly limit and see starts in the group's menu.
- **Guest chat** — turn on **Guest Mode** for your bot in BotFather. Tag the bot in a chat
  it hasn't joined. It can see your mention and the message you replied to. Manage guest
  chats and access for other members under **Assistant → Guest chats**.

### Set up the relay

The relay needs systemd on Linux or Homebrew on macOS. On macOS, run the installer as the user
logged in to the desktop. Each Telegram account has one relay. Installing a new one replaces it.

#### Keep a Claude conversation going

To continue the same Claude Code cloud session when you reply in Telegram, set up the optional
relay on an always-on Linux or macOS machine. In the bot, open **Assistant → Claude → Relay →
Install command** and run the command it gives you on that machine. Sign in with `claude`, then
`/login`, and restart the relay. See the commands [below](#restart-the-relay).

#### Codex on your machine

1. In Telegram, open **Assistant → Codex → Install command** and run the generated command on
   your Linux or macOS machine. Jobs that require sandboxing need a Linux relay with bubblewrap.
2. Sign in with `codex login`. If you use sandboxed runs on Linux, sign in with
   `codex -c 'cli_auth_credentials_store="file"' login`.
3. [Restart the relay](#restart-the-relay). Once the bot shows **Relay: online**, select **Use
   Codex** and send the bot a test message. You can set the working directory and sandbox
   policy on the Codex screen.

#### Restart the relay

| Platform | Restart                                              | Check logs                      |
| -------- | ---------------------------------------------------- | ------------------------------- |
| Linux    | `sudo systemctl restart tg-relay`                    | `journalctl -u tg-relay -f`     |
| macOS    | `launchctl kill SIGTERM "gui/$(id -u)/dev.tg-relay"` | `tail -f ~/.tg-relay/relay.log` |

## Scenes and memory

### Scenes

A scene is an interactive Telegram message that keeps working after the assistant leaves.
Ask the assistant to make a sign-up list, checklist, quiz, game or a panel with buttons. Try
“Make a sign-up in the Design group for Friday lunch, with Join and Leave buttons.”

Open **/start → Scenes** to see or stop running scenes. **Saved scenes** lets you start
one again in your private chat. **Ready-made** has tic-tac-toe and checkers. You can also
ask the assistant to start a game in a group. To stop them all, use **Stop all scenes**.

### Memory

Ask your assistant to remember preferences or facts for a chat. For example, “Remember
that Design posts should be in English and keep our release checklist in this chat's
memory.” Your connected assistants share those notes. You get a private notice with
**Undo** when memory changes. Manage saved notes in **/start → Memory**. Use the chat's **Trust**
section to tell assistants who may use your resources or ask them to act for you.

## Manage access and history

- **Sign out one assistant** from **/start → Sign-ins**. Use `/disconnect` to sign out
  everywhere. Running scenes have their own **Stop all scenes** control.
- **Message history** covers what the bot receives and is kept for **30 days** by default.
  The deployment owner can set `RETENTION_DAYS` for their Worker. When deploying with Wrangler,
  pass it again to keep a custom value, for example `bunx wrangler deploy --var RETENTION_DAYS:60`.
  Update the Codex relay with the installer after changing retention so local sandbox sessions
  use the same period. Saved scenes and memory have their own controls.
- **Choose what you share.** The deployment owner can read stored message text and attachment
  information. Use your own deployment for chats you want to keep under your control.

[Technical reference](docs/reference.md) · [MIT License](LICENSE)
