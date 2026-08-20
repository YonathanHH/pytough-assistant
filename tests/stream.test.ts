import { describe, expect, it } from "vitest";
import { readChatStream } from "@/lib/client/stream";
import type { ChatStreamEvent } from "@/lib/types";

/**
 * Client-side NDJSON reading. Same risk as the SSE parser: a network chunk boundary
 * inside a JSON line drops an event if the tail is not buffered, and a dropped `delta`
 * looks like a flaky model rather than a client bug.
 */

function ndjsonResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
  );
}

async function collect(chunks: string[]): Promise<ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  for await (const event of readChatStream(ndjsonResponse(chunks))) events.push(event);
  return events;
}

const SOURCES = JSON.stringify({
  type: "sources",
  citations: [],
  confidence: "high",
  model: "nvidia/nemotron-3-super-120b-a12b:free",
});

describe("readChatStream", () => {
  it("yields one event per line", async () => {
    const events = await collect([
      `${SOURCES}\n`,
      `${JSON.stringify({ type: "delta", text: "hello" })}\n`,
      `${JSON.stringify({ type: "done", finishReason: "stop" })}\n`,
    ]);
    expect(events.map((e) => e.type)).toEqual(["sources", "delta", "done"]);
  });

  it("emits sources before any delta, so the citation panel can render first", async () => {
    const events = await collect([
      `${SOURCES}\n${JSON.stringify({ type: "delta", text: "x" })}\n`,
    ]);
    expect(events[0]!.type).toBe("sources");
  });

  it("buffers a line split across chunk boundaries", async () => {
    const line = JSON.stringify({ type: "delta", text: "lst = t2listing()" });
    const cut = Math.floor(line.length / 2);
    const events = await collect([line.slice(0, cut), `${line.slice(cut)}\n`]);
    expect(events).toEqual([{ type: "delta", text: "lst = t2listing()" }]);
  });

  it("handles several events arriving in one chunk", async () => {
    const events = await collect([
      [1, 2, 3].map((i) => JSON.stringify({ type: "delta", text: `${i}` })).join("\n") + "\n",
    ]);
    expect(events).toHaveLength(3);
  });

  it("emits a final line that has no trailing newline", async () => {
    const events = await collect([JSON.stringify({ type: "done", finishReason: "stop" })]);
    expect(events).toEqual([{ type: "done", finishReason: "stop" }]);
  });

  it("skips a malformed line rather than aborting the stream", async () => {
    const events = await collect([
      `${JSON.stringify({ type: "delta", text: "a" })}\n`,
      "{ this is not json\n",
      `${JSON.stringify({ type: "delta", text: "b" })}\n`,
    ]);
    expect(events).toHaveLength(2);
  });

  it("ignores blank lines", async () => {
    const events = await collect([`\n\n${JSON.stringify({ type: "delta", text: "a" })}\n\n`]);
    expect(events).toHaveLength(1);
  });

  it("throws a readable error when the response has no body", async () => {
    await expect(async () => {
      for await (const _ of readChatStream(new Response(null))) {
        // consume
      }
    }).rejects.toThrow(/empty response/i);
  });
});
