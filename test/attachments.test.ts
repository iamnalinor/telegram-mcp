import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { Harness } from "./harness";

const OWNER = { id: 111, first_name: "Alice", username: "alice" };
const GROUP = { id: -1001234567890, title: "Discussion", type: "supergroup" };
const CHANNEL = { id: -1005550001111, title: "Articles", type: "channel" };

const photo = (id: string, width: number) => ({
  file_id: id,
  file_unique_id: id,
  width,
  height: width,
  file_size: id.length,
});
const media = (id: string) => ({
  file_id: id,
  file_unique_id: id,
  file_size: id.length,
});

describe("message attachments", () => {
  let h: Harness;
  let token: string;

  beforeEach(async () => {
    h = new Harness();
    token = (await h.connect(OWNER)).access_token;
    await h.addBot(GROUP, OWNER);
  });
  afterEach(() => h.restore());

  function file(id: string) {
    h.telegram.files.set(id, { path: `media/${id}`, bytes: new TextEncoder().encode(id) });
  }

  function article(blocks: unknown[], extra: Record<string, unknown> = {}) {
    return {
      message_id: 749,
      chat: GROUP,
      sender_chat: CHANNEL,
      is_automatic_forward: true,
      date: Math.floor(Date.now() / 1000),
      rich_message: { blocks },
      ...extra,
    };
  }

  async function getFile(messageId: number, attachment?: number) {
    return h.tool(token, "get_file", { chat: GROUP.id, message_id: messageId, attachment });
  }

  function downloadPath(result: { text: string }) {
    return new URL(/'(https:\/\/[^']+\/file\/[^']+)'/.exec(result.text)![1]).pathname;
  }

  it("retrieves a forwarded article's top-level and nested media in order", async () => {
    for (const id of ["large", "nested", "recording"]) file(id);
    await h.update({
      message: article([
        {
          type: "paragraph",
          text: [
            "Article text ",
            { type: "url", text: "source", url: "https://example.com/article" },
            { type: "button", button: { text: "Inline", url: "https://example.com/inline" } },
          ],
        },
        { type: "buttons", buttons: [{ text: "Row", url: "https://example.com/row" }] },
        { type: "photo", photo: [photo("large", 100), photo("small", 10)] },
        {
          type: "details",
          summary: "More",
          blocks: [
            {
              type: "list",
              items: [
                {
                  blocks: [
                    { type: "photo", photo: [photo("nested", 80)] },
                    { type: "voice_note", voice_note: media("recording") },
                  ],
                },
              ],
            },
          ],
        },
      ]),
    });

    const shown = await h.tool(token, "get_message", { chat: GROUP.id, message_id: 749 });
    expect(shown.text).toContain("Article text");
    expect(shown.text).toContain("source (https://example.com/article)");
    expect(shown.text).toContain("Inline (https://example.com/inline)");
    expect(shown.text).toContain("Row (https://example.com/row)");
    for (const index of [1, 2, 3]) expect(shown.text).toContain(`attachment ${index}`);
    const found = await h.tool(token, "search_messages", { chat: GROUP.id, file_kind: "voice" });
    expect(found.text).toContain("Article text");

    for (const [index, id] of [
      [undefined, "large"],
      [2, "nested"],
      [3, "recording"],
    ] as const) {
      const selected = await getFile(749, index);
      expect(selected.isError).toBe(false);
      const response = await h.fetch(downloadPath(selected));
      expect(response.status).toBe(200);
      expect(await response.text()).toBe(id);
    }
    expect((await getFile(749, 4)).text).toContain("has 3 attachments");
  });

  it("fills a previously lost photo from a replay and invalidates a link when edited", async () => {
    file("old");
    file("new");
    const blocks = [{ type: "paragraph", text: "Article text" }];
    await h.update({ message: article(blocks) });
    h.db.raw.exec("UPDATE messages SET file_attachments = NULL WHERE message_id = 749");
    await h.update({ message: article([...blocks, { type: "photo", photo: [photo("old", 20)] }]) });
    const original = await getFile(749);
    expect(original.isError).toBe(false);
    const link = downloadPath(original);
    expect(await (await h.fetch(link)).text()).toBe("old");

    await h.update({
      edited_message: article([...blocks, { type: "photo", photo: [photo("new", 20)] }], {
        edit_date: Math.floor(Date.now() / 1000),
      }),
    });
    expect((await h.fetch(link)).status).toBe(403);
    expect(await (await h.fetch(downloadPath(await getFile(749)))).text()).toBe("new");

    await h.update({
      edited_message: article(blocks, { edit_date: Math.floor(Date.now() / 1000) + 1 }),
    });
    await h.update({ message: article([...blocks, { type: "photo", photo: [photo("old", 20)] }]) });
    expect((await getFile(749)).text).toContain("has no attachment");
  });

  it("keeps the existing live photo as the default and exposes the motion file separately", async () => {
    file("still");
    file("motion");
    const sent = await h.say(GROUP, OWNER, "", {
      text: undefined,
      photo: [photo("still", 50)],
      live_photo: { ...media("motion"), photo: [photo("still", 50)] },
    });
    const id = Number(sent.message_id);
    const primary = await getFile(id);
    expect(await (await h.fetch(downloadPath(primary))).text()).toBe("still");
    const motion = await getFile(id, 2);
    expect(await (await h.fetch(downloadPath(motion))).text()).toBe("motion");
  });

  it("uses the rich text edit path and refreshes the bot's own rich attachments", async () => {
    file("before");
    file("after");
    const result = (id: string) => ({
      message_id: 4000,
      chat: { id: OWNER.id, type: "private" },
      from: { id: 123456, is_bot: true, first_name: "Test" },
      date: Math.floor(Date.now() / 1000),
      rich_message: { blocks: [{ type: "photo", photo: [photo(id, 50)] }] },
    });
    h.telegram.handlers.set("sendRichMessage", () => result("before"));
    h.telegram.handlers.set("editMessageText", () => result("after"));
    expect((await h.tool(token, "send_message", { text: "before", format: "rich" })).isError).toBe(
      false,
    );
    const edited = await h.tool(token, "edit_message", {
      message_id: 4000,
      text: "after",
      format: "rich",
    });
    expect(edited.isError).toBe(false);
    expect(h.telegram.called("editMessageText").at(-1)?.params.rich_message).toEqual({
      markdown: "after",
    });
    const selected = await h.tool(token, "get_file", { message_id: 4000 });
    expect(await (await h.fetch(downloadPath(selected))).text()).toBe("after");
  });
});
