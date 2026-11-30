/**
 * The memory a chat acts under, as the model reads it: the `memory view`
 * result, and the refusal an acting tool gives when the model has not read it.
 */

import type { ChatView } from "../access";
import { docVersion, memoryFence, memoryHash } from "../format";
import { GENERAL_CHAT } from "../store";

/** What a memory command acts on: a chat, or the general rules (chat 0). */
export type MemoryTarget = Pick<ChatView, "chat_id" | "kind" | "title">;

export const GENERAL: MemoryTarget = { chat_id: GENERAL_CHAT, kind: "group", title: "general" };

/** A ranged view shows only part of the text, so it must not hand out the token for reading it all. */
const NO_HASH_IN_RANGE = "memory_hash: view without view_range to get it";

const NUMBERED_WIDTH = 6;

export function numbered(lines: string[], from = 1): string {
  return lines.map((line, i) => `${String(from + i).padStart(NUMBERED_WIDTH)}\t${line}`).join("\n");
}

/**
 * The memory a chat acts under, fenced: the general rules and, for a chat,
 * its own document, with their versions and the chat's memory_hash. `doc` is
 * the chat's own text (for the general rules, those); `range` shows only
 * those lines of it.
 */
export async function renderMemory(
  chat: MemoryTarget,
  general: string | null,
  doc: string | null,
  range?: [number, number],
): Promise<string> {
  const lines = doc?.split("\n") ?? [];
  const [from, to] = range ?? [1, -1];
  const shown =
    doc === null ? null : numbered(lines.slice(from - 1, to === -1 ? lines.length : to), from);
  if (chat.chat_id === GENERAL_CHAT) {
    const fence = memoryFence({ general: shown, chat: null, chatLabel: "" });
    const hash = await memoryHash(doc, null);
    return (
      `${fence}\ngeneral version ${await docVersion(doc)}` +
      (range
        ? ` · ${NO_HASH_IN_RANGE}`
        : hash
          ? ` · memory_hash ${hash} for every chat without memory of its own`
          : "")
    );
  }
  const fence = memoryFence({
    general: general === null ? null : numbered(general.split("\n")),
    chat: shown,
    chatLabel: chat.kind === "dm" ? "me" : chat.title,
  });
  const [generalVersion, chatVersion, hash] = await Promise.all([
    docVersion(general),
    docVersion(doc),
    memoryHash(general, doc),
  ]);
  return (
    `${fence}\ngeneral version ${generalVersion} · chat version ${chatVersion} · ` +
    (range ? NO_HASH_IN_RANGE : hash ? `memory_hash ${hash}` : "no memory_hash needed yet")
  );
}
