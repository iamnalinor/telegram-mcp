import { expect, it } from "bun:test";

import { postMultipartStream } from "../src/multipart";
import "./harness";

const url = "https://example.test/upload";

it("preserves an early HTTP refusal and cancels the file stream", async () => {
  let canceled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      canceled = true;
    },
  });
  const response = await postMultipartStream(
    url,
    {},
    "file",
    { body, size: 4, type: "audio/ogg", name: "audio.ogg" },
    undefined,
    () => Promise.resolve(new Response("key refused", { status: 401 })),
  );
  expect(response.status).toBe(401);
  expect(await response.text()).toBe("key refused");
  expect(canceled).toBe(true);
});

it("rejects file bytes beyond the declared length before writing them", async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
  const error = await postMultipartStream(
    url,
    {},
    "file",
    { body, size: 2, type: "audio/ogg", name: "audio.ogg" },
    undefined,
    async (_url, init) => {
      await new Response(init.body).arrayBuffer();
      return new Response();
    },
  ).catch((error: unknown) => error);
  expect(error).toEqual(new Error("Multipart file is longer than declared."));
});
