/**
 * The pages a browser shows: signing in (src/oauth.ts) and the address's own
 * page (src/index.ts). Black and white, set in Inter, English and Russian by
 * the browser's language. Each page says what is happening and what comes
 * next in its heading, a few rows with icons, and the words on its button.
 */

import { escapeHtml } from "./bot/texts";

export type Lang = "en" | "ru";

/** The browser's first choice, when the bot speaks it. */
export function pageLang(request: Request): Lang {
  return /^\s*ru\b/i.test(request.headers.get("accept-language") ?? "") ? "ru" : "en";
}

/** Who a sign-in goes to: a verified callback's owner, or an app on this computer at `host`. */
export type Client = { name: "Claude" | "ChatGPT" } | { name: null; host: string };

// Marks from Simple Icons (CC0), on a 24×24 grid.
const GLYPHS = {
  Claude:
    "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
  ChatGPT:
    "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z",
  telegram:
    "M11.944 0A12 12 0 0 0 0 12a12 12 0 0 0 12 12 12 12 0 0 0 12-12A12 12 0 0 0 12 0a12 12 0 0 0-.056 0zm4.962 7.224c.1-.002.321.023.465.14a.506.506 0 0 1 .171.325c.016.093.036.306.02.472-.18 1.898-.962 6.502-1.36 8.627-.168.9-.499 1.201-.82 1.23-.696.065-1.225-.46-1.9-.902-1.056-.693-1.653-1.124-2.678-1.8-1.185-.78-.417-1.21.258-1.91.177-.184 3.247-2.977 3.307-3.23.007-.032.014-.15-.056-.212s-.174-.041-.249-.024c-.106.024-1.793 1.14-5.061 3.345-.48.33-.913.49-1.302.48-.428-.008-1.252-.241-1.865-.44-.752-.245-1.349-.374-1.297-.789.027-.216.325-.437.893-.663 3.498-1.524 5.83-2.529 6.998-3.014 3.332-1.386 4.025-1.627 4.476-1.635z",
  // A window with a prompt: an app on this computer, whichever it is.
  app: "M4 3a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h16a3 3 0 0 0 3-3V6a3 3 0 0 0-3-3zm1.8 5.3a1 1 0 0 1 1.4-.1l3.5 3a1 1 0 0 1 0 1.6l-3.5 3a1 1 0 0 1-1.3-1.5l2.6-2.3-2.6-2.3a1 1 0 0 1-.1-1.4zM13 14.5h4.5a1 1 0 0 1 0 2H13a1 1 0 0 1 0-2z",
};

// Interface icons from Lucide (ISC), drawn as 24×24 strokes.
const ICONS = {
  read: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 8h8M8 12h5"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  unplug:
    '<path d="m19 5 3-3"/><path d="m2 22 3-3"/><path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z"/><path d="M7.5 13.5 10 11"/><path d="M10.5 16.5 13 14"/><path d="m12 6 6 6 2.3-2.3a2.4 2.4 0 0 0 0-3.4l-2.6-2.6a2.4 2.4 0 0 0-3.4 0Z"/>',
  shield:
    '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>',
  computer: '<rect width="20" height="14" x="2" y="3" rx="2"/><path d="M8 21h8M12 17v4"/>',
  user: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="10" r="3"/><path d="M7 20.66V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.66"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  retry: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2"/>',
  ok: '<circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/>',
  terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
};

const en = {
  consentTitle: (who: string, bot: string) => `Connect ${who} to @${bot}?`,
  localApp: "an app on this computer",
  localAddress: "Its address on this computer",
  canRead: "Read the messages the bot receives: your chat with it and the groups you connect",
  canSend: "Send messages, files and questions with buttons as the bot",
  canUnplug: "Sign it out at any time: /start in the bot → Sign-ins",
  yourOwn: "Continue only if you started connecting it yourself",
  continue: "Sign in with Telegram",
  connecting: "Signing in…",
  connected: (who: string) => `${who} is connected`,
  connectedLocal: "The app is connected",
  signedInAs: "Signed in as",
  goNow: (who: string) => `Back to ${who}`,
  backLocal: "Back to the app",
  failed: "Couldn't sign in",
  tryAgain: "Try again",
  unfinished: "Telegram did not finish the sign-in.",
  cancelled: "The sign-in was cancelled.",
  network: "The server could not be reached. Check the connection.",
  unverified: "Telegram's sign-in could not be verified, or it is too old.",
  noLogin: "Telegram did not return a login.",
  errorTitle: "Can't connect",
  startOver: "Start over: connect the connector again in your assistant's settings.",
  noRedirect: "The link has no return address (redirect_uri).",
  badRedirect: (uri: string) => `This return address is not allowed: ${uri}`,
  expired: "This sign-in link has expired.",
  otherBrowser: "This sign-in was started in another browser.",
  homeLead: "Through this bot, Claude, ChatGPT and other assistants reach you in Telegram.",
  stepCopy: "Copy the address",
  stepAdd: "Add it to your assistant as a connector",
  stepSignIn: "Sign in with Telegram, then send /start to the bot",
  copy: "Copy",
  copied: "Copied",
  setup: "Bot setup",
  loginDomain: (host: string) =>
    `Sign-in: in @BotFather send /setdomain and give it <code>${host}</code>`,
  privacy:
    "To see every group message: @BotFather → /setprivacy → Disable, then add the bot to its groups again",
  yourId: (link: string) => `Your Telegram ID: send /start to ${link}`,
  webhookOk: "The bot is running",
  webhookError: "The bot is running, but Telegram reported a delivery error recently",
  webhookBound: (to: string) => `The bot works at another address: ${to}`,
  webhookElsewhere: (to: string) => `Telegram sends the bot's messages elsewhere: ${to}`,
  webhookFailed: (why: string) => `Telegram refused to connect the bot: ${why}`,
};

const ru: typeof en = {
  consentTitle: (who, bot) => `Подключить ${who} к @${bot}?`,
  localApp: "приложение на этом компьютере",
  localAddress: "Адрес приложения на этом компьютере",
  canRead: "Читать сообщения бота — из личного чата с ним и из подключённых групп",
  canSend: "Писать от имени бота: сообщения, файлы, вопросы с кнопками",
  canUnplug: "Отключить его можно когда угодно: /start в боте → Входы",
  yourOwn: "Продолжайте, только если сами начали подключение",
  continue: "Войти через Telegram",
  connecting: "Вход через Telegram…",
  connected: (who) => `${who} подключён`,
  connectedLocal: "Приложение подключено",
  signedInAs: "Вы вошли как",
  goNow: (who) => `Вернуться в ${who}`,
  backLocal: "Вернуться в приложение",
  failed: "Не удалось войти",
  tryAgain: "Попробовать ещё раз",
  unfinished: "Telegram не завершил вход.",
  cancelled: "Вход отменён.",
  network: "Нет связи с сервером. Проверьте подключение к интернету.",
  unverified: "Не удалось проверить вход через Telegram, или он устарел.",
  noLogin: "Telegram не вернул данные для входа.",
  errorTitle: "Не удалось подключиться",
  startOver: "Начните заново: в настройках ассистента снова подключите коннектор.",
  noRedirect: "В ссылке нет адреса возврата (redirect_uri).",
  badRedirect: (uri) => `Этот адрес возврата не разрешён: ${uri}`,
  expired: "Ссылка для входа устарела.",
  otherBrowser: "Вход начинали в другом браузере.",
  homeLead: "Через этого бота Claude, ChatGPT и другие ассистенты пишут вам в Telegram.",
  stepCopy: "Скопируйте адрес",
  stepAdd: "Добавьте его в ассистент как коннектор",
  stepSignIn: "Войдите через Telegram и отправьте боту /start",
  copy: "Копировать",
  copied: "Скопировано",
  setup: "Настройка бота",
  loginDomain: (host) => `Вход: в @BotFather отправьте /setdomain и укажите <code>${host}</code>`,
  privacy:
    "Чтобы бот видел все сообщения групп: @BotFather → /setprivacy → Disable, затем заново добавить его в группы",
  yourId: (link) => `Telegram ID: отправьте /start в ${link}`,
  webhookOk: "Бот работает",
  webhookError: "Бот работает, но недавно Telegram сообщил об ошибке доставки",
  webhookBound: (to) => `Бот работает по другому адресу: ${to}`,
  webhookElsewhere: (to) => `Telegram отправляет сообщения бота по другому адресу: ${to}`,
  webhookFailed: (why) => `Telegram не дал подключить бота: ${why}`,
};

export function pageTexts(lang: Lang): typeof en {
  return lang === "ru" ? ru : en;
}

// Inter (public/, OFL), served from this address: no request to anyone else.
// Cached for good (public/_headers), so a replaced file needs a new name.
const STYLE = `
  @font-face { font-family: Inter; src: url(/inter-cyrillic-v1.woff2) format("woff2"); font-weight: 100 900; font-display: swap;
               unicode-range: U+301, U+400-45F, U+490-491, U+4B0-4B1, U+2116; }
  @font-face { font-family: Inter; src: url(/inter-latin-v1.woff2) format("woff2"); font-weight: 100 900; font-display: swap;
               unicode-range: U+0-FF, U+131, U+152-153, U+2BB-2BC, U+2C6, U+2DA, U+2DC, U+2000-206F, U+20AC, U+2122, U+2190-2193, U+2212; }
  :root { color-scheme: light dark; --bg: #fff; --fg: #000; --line: #e4e4e4; --soft: #f4f4f4; }
  @media (prefers-color-scheme: dark) { :root { --bg: #000; --fg: #fff; --line: #2c2c2c; --soft: #141414; } }
  * { box-sizing: border-box; }
  ::selection { background: var(--fg); color: var(--bg); }
  html { -webkit-text-size-adjust: 100%; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 40px 20px;
         background: var(--bg); color: var(--fg); font: 16px/1.5 Inter, system-ui, sans-serif;
         font-feature-settings: "cv11", "ss03"; -webkit-font-smoothing: antialiased; }
  main { width: 100%; max-width: 400px; }
  [hidden] { display: none !important; }
  h1 { font-size: 28px; line-height: 1.2; font-weight: 650; letter-spacing: -0.025em; margin: 0;
       text-wrap: balance; overflow-wrap: anywhere; }
  p { margin: 16px 0 0; overflow-wrap: anywhere; text-wrap: pretty; }
  a { color: inherit; text-underline-offset: 3px; text-decoration-thickness: 1px; }
  code { font: 0.9em/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
  svg { display: block; flex: none; }
  .glyph { fill: currentColor; }
  .icon { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 1.75;
          stroke-linecap: round; stroke-linejoin: round; }
  .marks { display: flex; align-items: center; gap: 12px; margin-bottom: 32px; }
  .marks .glyph { width: 36px; height: 36px; }
  .marks i { width: 40px; height: 2px; border-radius: 1px; background: var(--line); }
  .busy i { background: linear-gradient(90deg, var(--line) 35%, var(--fg) 50%, var(--line) 65%) 0 0 / 300% 100%;
            animation: flow 1.2s linear infinite; }
  .joined i { background: var(--fg); }
  .broken i { background: linear-gradient(90deg, var(--fg) 36%, transparent 36% 64%, var(--fg) 64%); }
  @keyframes flow { from { background-position-x: 100%; } to { background-position-x: 0; } }
  .rows { list-style: none; margin: 28px 0 0; padding: 0; border-top: 1px solid var(--line); }
  .rows li { display: flex; gap: 14px; padding: 14px 0; border-bottom: 1px solid var(--line); font-size: 15px; line-height: 1.45; }
  .rows .icon { margin-top: 1px; }
  .rows b { font-weight: 600; }
  .steps { list-style: none; margin: 28px 0 0; padding: 0; counter-reset: step; }
  .steps > li { position: relative; padding: 0 0 22px 40px; counter-increment: step; }
  .steps > li::before { content: counter(step); position: absolute; left: 0; top: -1px; width: 26px; height: 26px;
                        border: 1.5px solid var(--fg); border-radius: 50%; display: grid; place-items: center;
                        font-size: 13px; font-weight: 600; font-variant-numeric: tabular-nums; }
  .steps > li:not(:last-child)::after { content: ""; position: absolute; left: 12.5px; top: 30px; bottom: 4px;
                                         width: 1.5px; background: var(--line); }
  .steps > li > b { display: block; font-weight: 600; }
  .apps { list-style: none; margin: 10px 0 0; padding: 0; display: grid; gap: 8px; font-size: 14px; }
  .apps li { display: flex; gap: 10px; align-items: flex-start; }
  .apps .glyph, .apps .icon { width: 18px; height: 18px; margin-top: 1px; }
  .address { display: flex; align-items: center; gap: 8px; margin-top: 10px; padding: 6px 6px 6px 14px;
             border: 1.5px solid var(--fg); border-radius: 12px; }
  .address code { flex: 1; min-width: 0; font-size: 14px; line-height: 20px; overflow-wrap: normal; }
  .address button { display: grid; place-items: center; flex: none; width: 40px; height: 40px; border: 0; border-radius: 8px;
                    background: var(--fg); color: var(--bg); cursor: pointer; }
  .address .icon { width: 18px; height: 18px; }
  .button { display: flex; align-items: center; justify-content: center; gap: 10px; width: 100%; min-height: 52px;
            margin-top: 28px; padding: 12px 20px; border: 1.5px solid var(--fg); border-radius: 12px;
            background: var(--fg); color: var(--bg); font: inherit; font-weight: 550; text-decoration: none;
            cursor: pointer; transition: opacity 0.15s; }
  .button .glyph { width: 20px; height: 20px; }
  .button.quiet { background: transparent; color: var(--fg); }
  .button:hover, .address button:hover { opacity: 0.85; }
  .button:active, .address button:active { opacity: 0.7; }
  :focus-visible { outline: 2px solid var(--fg); outline-offset: 3px; }
  .widget { margin-top: 20px; display: flex; justify-content: center; }
  .status { display: flex; gap: 10px; align-items: center; margin-top: 8px; font-size: 15px; }
  details { margin-top: 20px; padding-top: 16px; border-top: 1px solid var(--line); font-size: 14px; }
  summary { display: inline-flex; gap: 8px; align-items: center; cursor: pointer; font-weight: 550; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary::after { content: "+"; font-weight: 400; }
  details[open] summary::after { content: "−"; }
  details p { margin-top: 10px; }
  @media (prefers-reduced-motion: reduce) { .busy i { animation: none; background: var(--fg); } }`;

function page(
  lang: Lang,
  title: string,
  body: string,
  { status = 200, script = "" }: { status?: number; script?: string } = {},
): Response {
  return new Response(
    `<!doctype html><html lang="${lang}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>
<body><main>${body}</main>${script}</body></html>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "referrer-policy": "no-referrer",
        "x-frame-options": "DENY",
      },
    },
  );
}

const glyph = (name: keyof typeof GLYPHS) =>
  `<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><path fill-rule="evenodd" d="${GLYPHS[name]}"/></svg>`;

const icon = (name: keyof typeof ICONS) =>
  `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

/** Rows of an icon and a line each; every line is already HTML. */
const rows = (items: (readonly [keyof typeof ICONS, string])[]) =>
  `<ul class="rows">${items.map(([name, html]) => `<li>${icon(name)}<span>${html}</span></li>`).join("")}</ul>`;

/** The assistant's mark joined to Telegram's; the line between them shows how the sign-in goes. */
const pair = (client: Client, state = "") =>
  `<div class="marks ${state}" id="marks" aria-hidden="true">${glyph(client.name ?? "app")}<i></i>${glyph("telegram")}</div>`;

/** Telegram's mark alone, where no assistant is known. */
const mark = () => `<div class="marks" aria-hidden="true">${glyph("telegram")}</div>`;

/** One click between the assistant and Telegram's own login; see `handleAuthorize`. */
export function consentPage(
  lang: Lang,
  p: { client: Client; bot: string; telegramUrl: string },
): Response {
  const t = pageTexts(lang);
  const title = t.consentTitle(p.client.name ?? t.localApp, p.bot);
  return page(
    lang,
    title,
    `${pair(p.client)}
<h1>${escapeHtml(title)}</h1>
${rows([
  ...(p.client.name === null
    ? [["computer", `${t.localAddress}: <code>${escapeHtml(p.client.host)}</code>`] as const]
    : []),
  ["read", t.canRead],
  ["send", t.canSend],
  ["unplug", t.canUnplug],
  ["shield", `<b>${t.yourOwn}</b>`],
])}
<a class="button" id="continue" href="${escapeHtml(p.telegramUrl)}">${glyph("telegram")}${t.continue}</a>`,
  );
}

/** A connection that cannot go on from here: why, and where to start over. */
export function errorPage(lang: Lang, message: string, status = 400): Response {
  const t = pageTexts(lang);
  return page(
    lang,
    t.errorTitle,
    `${mark()}
<h1>${t.errorTitle}</h1>
${rows([
  ["alert", `<span role="alert">${escapeHtml(message)}</span>`],
  ["retry", t.startOver],
])}`,
    { status },
  );
}

/** A value inside an inline script: JSON, with nothing that could close the tag. */
const inScript = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/**
 * Where Telegram sends the browser back: reads the login from the URL's
 * fragment, posts it, and goes on to the assistant. Telegram's login widget is
 * the way around a browser the full-page flow fails in, loaded only then.
 */
export function returnPage(
  lang: Lang,
  p: { client: Client; bot: string; retryUrl: string; widgetUrl: string },
): Response {
  const t = pageTexts(lang);
  // Every value from Telegram or the server goes in through textContent, never as HTML.
  const script = `<script>
(function () {
  var t = ${inScript({
    unfinished: t.unfinished,
    cancelled: t.cancelled,
    network: t.network,
    failed: t.failed,
    bot: p.bot,
    widgetUrl: p.widgetUrl,
  })};
  function $(id) { return document.getElementById(id); }
  function show(id) {
    ["loading", "done", "failed"].forEach(function (s) { $(s).hidden = s !== id; });
    $("marks").className = "marks " + { loading: "busy", done: "joined", failed: "broken" }[id];
    document.title = $(id).querySelector("h1").textContent;
  }
  function fail(message) {
    $("error").textContent = message;
    show("failed");
    var widget = document.createElement("script");
    widget.async = true;
    widget.src = "https://telegram.org/js/telegram-widget.js?22";
    widget.setAttribute("data-telegram-login", t.bot);
    widget.setAttribute("data-size", "medium");
    widget.setAttribute("data-auth-url", t.widgetUrl);
    widget.setAttribute("data-request-access", "write");
    $("widget").appendChild(widget);
  }

  var match = /tgAuthResult=([^&]+)/.exec(location.hash);
  history.replaceState(null, "", location.pathname + location.search);
  if (!match) { fail(t.unfinished); return; }

  var data = null;
  try {
    var b64 = decodeURIComponent(match[1]).replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    data = JSON.parse(decodeURIComponent(escape(atob(b64))));
  } catch (e) { data = null; }
  if (!data || typeof data !== "object") { fail(t.cancelled); return; }

  fetch(location.href, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) })
    .then(function (r) { return r.json(); })
    .then(function (body) {
      if (!body.redirect) { fail(body.error || t.failed); return; }
      var name = [data.first_name, data.last_name].filter(Boolean).join(" ");
      $("who").textContent = data.username ? "@" + data.username : name || "Telegram";
      $("manual").href = body.redirect;
      show("done");
      setTimeout(function () { location.replace(body.redirect); }, 900);
    })
    .catch(function () { fail(t.network); });
})();
</script>`;
  const local = p.client.name === null;
  return page(
    lang,
    t.connecting,
    `${pair(p.client, "busy")}
<section id="loading" role="status"><h1>${t.connecting}</h1></section>
<section id="done" hidden>
  <h1>${local ? t.connectedLocal : t.connected(p.client.name!)}</h1>
  ${rows([["user", `${t.signedInAs} <b id="who"></b>`]])}
  <a class="button quiet" id="manual" href="#">${icon("back")}${escapeHtml(local ? t.backLocal : t.goNow(p.client.name!))}</a>
</section>
<section id="failed" hidden>
  <h1>${t.failed}</h1>
  ${rows([["alert", '<span id="error" role="alert"></span>']])}
  <a class="button" href="${escapeHtml(p.retryUrl)}">${glyph("telegram")}${t.tryAgain}</a>
  <div class="widget" id="widget"></div>
</section>`,
    { script },
  );
}

/** The address opened in a browser: how to connect an assistant with it, and how the bot is doing. */
export function homePage(
  lang: Lang,
  p: {
    bot: string;
    address: string;
    host: string;
    privacyOn: boolean;
    webhook: { ok: boolean; text: string };
  },
): Response {
  const t = pageTexts(lang);
  const bot = escapeHtml(p.bot);
  // Lines break after "//", a dot or a slash, never inside a word; <wbr> adds nothing to the copied text.
  const address = escapeHtml(p.address).replace(/(\/\/|\.|\/(?=.))/g, "$1<wbr>");
  return page(
    lang,
    `@${p.bot}`,
    `${mark()}
<h1>@${bot}</h1>
<p>${t.homeLead}</p>
<ol class="steps">
  <li><b>${t.stepCopy}</b>
    <div class="address"><code id="address">${address}</code><button id="copy" type="button" aria-label="${t.copy}">${icon("copy")}</button></div></li>
  <li><b>${t.stepAdd}</b>
    <ul class="apps">
      <li>${glyph("Claude")}<span>Claude: Plugins → Add → Add custom connector</span></li>
      <li>${glyph("ChatGPT")}<span>ChatGPT: <a href="https://chatgpt.com/plugins">Plugins</a> → + → Add custom MCP server</span></li>
      <li>${icon("terminal")}<code>claude mcp add --transport http telegram ${address}</code></li>
    </ul></li>
  <li><b>${t.stepSignIn}</b></li>
</ol>
<details${p.webhook.ok ? "" : " open"}><summary>${t.setup}</summary>
  <p class="status">${icon(p.webhook.ok ? "ok" : "alert")}<span>${escapeHtml(p.webhook.text)}</span></p>
  <p>${t.loginDomain(escapeHtml(p.host))}</p>
  <p>${t.yourId(`<a href="https://t.me/${bot}">@${bot}</a>`)}</p>
  ${p.privacyOn ? `<p>${t.privacy}</p>` : ""}
</details>`,
    {
      script: `<script>
document.getElementById("copy").onclick = function () {
  var button = this;
  var copy = button.innerHTML;
  navigator.clipboard.writeText(document.getElementById("address").textContent).then(function () {
    button.innerHTML = ${inScript(icon("check"))};
    button.setAttribute("aria-label", ${inScript(t.copied)});
    setTimeout(function () {
      button.innerHTML = copy;
      button.setAttribute("aria-label", ${inScript(t.copy)});
    }, 1500);
  });
};
</script>`,
    },
  );
}
