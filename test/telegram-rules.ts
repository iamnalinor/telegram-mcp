/**
 * What the real Telegram refuses in a message, for the fake one to refuse too:
 * text over its limits, markup it cannot parse, buttons it does not take. The
 * words are Telegram's own, since the code under test reads some of them.
 */

const TAGS = new Set(
  ["b", "strong", "i", "em", "u", "ins", "s", "strike", "del", "span", "a", "code", "pre"].concat([
    "blockquote",
    "tg-spoiler",
    "tg-emoji",
    "tg-time",
  ]),
);
const TEXT_LIMIT = 4096;
const CAPTION_LIMIT = 1024;
const ANSWER_LIMIT = 200;
const PLACEHOLDER_LIMIT = 64;
const CALLBACK_BYTES = 64;
const ROW_LIMIT = 8;
const BUTTON_LIMIT = 100;
const STYLES = ["primary", "success", "danger"];

/** HTML as Telegram reads it: the text left after parsing, or why it cannot be parsed. */
function parseHtml(html: string): { text: string } | { error: string } {
  const open: string[] = [];
  let text = "";
  for (let i = 0; i < html.length;) {
    if (html[i] !== "<") {
      text += html[i++];
      continue;
    }
    const tag =
      /^<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*>/.exec(
        html.slice(i),
      );
    if (!tag) return { error: `Unsupported start tag at byte offset ${i}` };
    const name = tag[2].toLowerCase();
    if (!TAGS.has(name)) return { error: `Unsupported start tag "${name}" at byte offset ${i}` };
    if (!tag[1]) open.push(name);
    else if (open.pop() !== name) return { error: `Unmatched end tag at byte offset ${i}` };
    i += tag[0].length;
  }
  if (open.length)
    return { error: `Can't find end tag corresponding to start tag "${open.at(-1)}"` };
  const decoded = text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(
      /&(lt|gt|quot);/g,
      (_, name: "lt" | "gt" | "quot") => ({ lt: "<", gt: ">", quot: '"' })[name],
    )
    .replaceAll("&amp;", "&");
  return { text: decoded };
}

function checkText(method: string, value: unknown, mode: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const parsed = mode === "HTML" ? parseHtml(value) : { text: value };
  if ("error" in parsed) return `can't parse entities: ${parsed.error}`;
  if (limit === CAPTION_LIMIT) {
    return parsed.text.length > limit ? "message caption is too long" : null;
  }
  if (!parsed.text.trim()) return "message text is empty";
  if (parsed.text.length <= limit) return null;
  return method.startsWith("edit") ? "MESSAGE_TOO_LONG" : "message is too long";
}

interface Markup {
  inline_keyboard?: Record<string, unknown>[][];
  input_field_placeholder?: string;
}

function checkMarkup(markup: Markup): string | null {
  if ((markup.input_field_placeholder?.length ?? 0) > PLACEHOLDER_LIMIT) {
    return "input field placeholder is too long";
  }
  const rows = markup.inline_keyboard ?? [];
  if (rows.flat().length > BUTTON_LIMIT || rows.some((row) => row.length > ROW_LIMIT)) {
    return "reply markup is too long";
  }
  for (const button of rows.flat()) {
    const { text, style, ...actions } = button as Record<string, string | undefined>;
    if (typeof text !== "string" || !text.trim()) {
      return "can't parse inline keyboard button: Text buttons are unallowed in the inline keyboard";
    }
    if (style !== undefined && !STYLES.includes(style)) return "invalid button style";
    const kinds = Object.values(actions).filter((value) => value !== undefined);
    if (kinds.length !== 1) return `button ${JSON.stringify(text)} must have exactly one action`;
    if (actions.callback_data !== undefined) {
      const size = new TextEncoder().encode(actions.callback_data).byteLength;
      if (size < 1 || size > CALLBACK_BYTES) return "BUTTON_DATA_INVALID";
    }
    if (actions.url !== undefined && !/^(https?|tg):\/\/\S+$/.test(actions.url)) {
      return "BUTTON_URL_INVALID";
    }
  }
  return null;
}

/** Why Telegram would refuse this call, or null when its shape is fine. */
export function refusal(method: string, params: Record<string, unknown>): string | null {
  if (method === "answerCallbackQuery") {
    return ((params.text as string | undefined) ?? "").length > ANSWER_LIMIT
      ? "MESSAGE_TOO_LONG"
      : null;
  }
  const markup = params.reply_markup as Markup | undefined;
  const fault =
    (["sendMessage", "editMessageText"].includes(method)
      ? checkText(method, params.text, params.parse_mode, TEXT_LIMIT)
      : null) ??
    checkText(method, params.caption, params.parse_mode, CAPTION_LIMIT) ??
    (markup ? checkMarkup(markup) : null);
  return fault && `Bad Request: ${fault}`;
}
