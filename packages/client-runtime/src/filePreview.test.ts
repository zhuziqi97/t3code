import { describe, expect, it } from "vite-plus/test";
import { FILE_TEXT_PREVIEW_MAX_BYTES } from "@t3tools/shared/filePreview";
import { readFilePreviewResponse, writeOriginalFileResponse } from "./filePreview.ts";

describe("readFilePreviewResponse", () => {
  it("supports native AbortSignal implementations without throwIfAborted", async () => {
    const signal = new AbortController().signal;
    Object.defineProperty(signal, "throwIfAborted", { value: undefined });
    await expect(readFilePreviewResponse(new Response("native text"), signal)).resolves.toEqual({
      text: "native text",
      truncated: false,
    });
  });

  it("stops consuming an unbounded response and cancels its stream", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(FILE_TEXT_PREVIEW_MAX_BYTES).fill(97));
      },
      cancel() {
        cancelled = true;
      },
    });
    const result = await readFilePreviewResponse(new Response(body), new AbortController().signal);
    expect(result.text.length).toBe(FILE_TEXT_PREVIEW_MAX_BYTES);
    expect(result.truncated).toBe(true);
    expect(cancelled).toBe(true);
  });

  it("rejects a file that ends before its known size", async () => {
    const signal = new AbortController().signal;
    await expect(readFilePreviewResponse(new Response("half"), signal, 8)).rejects.toThrow(
      "could not be loaded",
    );
  });
});

describe("writeOriginalFileResponse", () => {
  it("streams a 52 MiB original through a sink with backpressure and reports its full size", async () => {
    const chunkSize = 1024 * 1024;
    const fileSize = 52 * chunkSize;
    let received = 0;
    let written = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          expect(received).toBe(written);
          if (received === fileSize) {
            controller.close();
            return;
          }
          const chunk = new Uint8Array(chunkSize).fill(received / chunkSize);
          received += chunk.byteLength;
          controller.enqueue(chunk);
        },
      },
      { highWaterMark: 0 },
    );
    const progress: number[] = [];
    const result = await writeOriginalFileResponse(
      new Response(body, { headers: { "content-length": String(fileSize) } }),
      new AbortController().signal,
      async (chunk) => {
        expect(chunk.length).toBe(chunkSize);
        expect(chunk[0]).toBe(written / chunkSize);
        written += chunk.byteLength;
        return "file";
      },
      (bytes, total) => {
        expect(total).toBe(fileSize);
        progress.push(bytes);
      },
    );
    expect(result).toBe("file");
    expect(progress).toHaveLength(52);
    expect(progress.at(-1)).toBe(fileSize);
  });

  it("writes empty originals and rejects partial responses or a missing tail", async () => {
    const signal = new AbortController().signal;
    const write = async (bytes: Uint8Array) => bytes.byteLength;
    const ignoreProgress = () => undefined;
    await expect(
      writeOriginalFileResponse(new Response(""), signal, write, ignoreProgress),
    ).resolves.toBe(0);
    await expect(
      writeOriginalFileResponse(
        new Response("half", { status: 206 }),
        signal,
        write,
        ignoreProgress,
      ),
    ).rejects.toThrow("could not be loaded");
    await expect(
      writeOriginalFileResponse(
        new Response("half", { headers: { "content-length": "8" } }),
        signal,
        write,
        ignoreProgress,
      ),
    ).rejects.toThrow("could not be loaded");
  });

  it("cancels the HTTP body and stops writing when the user cancels", async () => {
    const controller = new AbortController();
    let cancelled = false;
    let writes = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(stream) {
        stream.enqueue(new Uint8Array([1, 2, 3]));
      },
      cancel() {
        cancelled = true;
      },
    });
    await expect(
      writeOriginalFileResponse(
        new Response(body),
        controller.signal,
        async () => {
          writes += 1;
          controller.abort(new Error("Cancelled"));
        },
        () => undefined,
      ),
    ).rejects.toThrow("Cancelled");
    expect(cancelled).toBe(true);
    expect(writes).toBe(1);
  });
});
