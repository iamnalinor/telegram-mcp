interface FilePart {
  body: ReadableStream<Uint8Array>;
  size: number;
  name: string;
  type: string;
}

/** Stream a multipart file with a Content-Length, without buffering it in the Worker. */
export async function postMultipartStream(
  url: string,
  params: Record<string, unknown>,
  field: string,
  file: FilePart,
  headers: Headers = new Headers(),
  send: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
): Promise<Response> {
  const boundary = `----telegram-mcp-${crypto.randomUUID()}`;
  const encoder = new TextEncoder();
  const quote = (value: string) => value.replace(/["\r\n\\]/g, "_");

  let head = "";
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    const text = typeof value === "string" ? value : JSON.stringify(value);
    head += `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${text}\r\n`;
  }
  head +=
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${quote(file.name)}"\r\n` +
    `Content-Type: ${quote(file.type)}\r\n\r\n`;
  const preamble = encoder.encode(head);
  const closing = encoder.encode(`\r\n--${boundary}--\r\n`);
  const { readable, writable } = new FixedLengthStream(
    preamble.byteLength + file.size + closing.byteLength,
  );
  const reader = file.body.getReader();
  const writer = writable.getWriter();
  const pump = (async () => {
    let written = 0;
    await writer.write(preamble);
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      written += value.byteLength;
      if (written > file.size) throw new Error("Multipart file is longer than declared.");
      await writer.write(value);
    }
    if (written !== file.size) throw new Error("Multipart file is shorter than declared.");
    await writer.write(closing);
    await writer.close();
  })();

  try {
    headers.set("content-type", `multipart/form-data; boundary=${boundary}`);
    const request = Promise.resolve().then(() =>
      send(url, {
        method: "POST",
        headers,
        body: readable,
        // Required by Node-style fetch implementations for a streamed body; Workers ignore it.
        duplex: "half",
      }),
    );
    const response = await Promise.race([request, pump.then(() => request)]);
    if (response.ok) await pump;
    else cancel();
    return response;
  } catch (error) {
    cancel();
    throw error;
  }

  function cancel() {
    void reader.cancel().catch(() => undefined);
    if (!readable.locked) void readable.cancel().catch(() => undefined);
    void writer.abort().catch(() => undefined);
  }
}
