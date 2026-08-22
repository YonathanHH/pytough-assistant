import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { complete, completeStream } from "@/lib/openrouter";

/**
 * The SSE parser is hand-rolled, so it is the one piece of the OpenRouter client that
 * can silently drop content. The cases below are the ones that actually occur against
 * OpenRouter: an event split across two network chunks, keep-alive comments
 * interleaved with data, and the `[DONE]` sentinel.
 */

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
}

function deltaEvent(text: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
}

async function collect(chunks: string[]) {
  vi.stubGlobal("fetch", vi.fn(async () => sseResponse(chunks)));
  const deltas: string[] = [];
  let finish: string | null = null;
  for await (const chunk of completeStream({ model: "test", messages: [] })) {
    if (chunk.delta) deltas.push(chunk.delta);
    if (chunk.finishReason) finish = chunk.finishReason;
  }
  return { text: deltas.join(""), finish };
}

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "test-key";
  resetConfigCache();
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.OPENROUTER_API_KEY;
  resetConfigCache();
});

describe("completeStream", () => {
  it("reassembles deltas in order", async () => {
    const { text } = await collect([
      deltaEvent("import "),
      deltaEvent("t2listing"),
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("import t2listing");
  });

  it("recovers an event split across network chunk boundaries", async () => {
    // The split lands mid-JSON, which is where a naive per-chunk parser loses content.
    const event = deltaEvent("lst = t2listing('output.listing')");
    const cut = Math.floor(event.length / 2);
    const { text } = await collect([event.slice(0, cut), event.slice(cut), "data: [DONE]\n\n"]);
    expect(text).toBe("lst = t2listing('output.listing')");
  });

  it("ignores keep-alive comments interleaved with data", async () => {
    const { text } = await collect([
      ": OPENROUTER PROCESSING\n\n",
      deltaEvent("hello"),
      ": OPENROUTER PROCESSING\n\n",
      deltaEvent(" world"),
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("hello world");
  });

  it("reports the finish reason", async () => {
    const { finish } = await collect([
      deltaEvent("truncated"),
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] })}\n\n`,
      "data: [DONE]\n\n",
    ]);
    expect(finish).toBe("length");
  });

  it("survives a malformed data line without losing the rest of the stream", async () => {
    const { text } = await collect([
      deltaEvent("before "),
      "data: {not json at all}\n\n",
      deltaEvent("after"),
      "data: [DONE]\n\n",
    ]);
    expect(text).toBe("before after");
  });

  it("refuses to call the API without a key", async () => {
    delete process.env.OPENROUTER_API_KEY;
    resetConfigCache();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(async () => {
      for await (const _ of completeStream({ model: "test", messages: [] })) {
        // consume
      }
    }).rejects.toThrow(/OPENROUTER_API_KEY/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("retries a 429 and then succeeds", async () => {
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(
        new Response("rate limited", { status: 429, headers: { "retry-after": "0" } }),
      )
      .mockResolvedValueOnce(sseResponse([deltaEvent("recovered"), "data: [DONE]\n\n"]));
    vi.stubGlobal("fetch", fetchSpy);

    const deltas: string[] = [];
    for await (const chunk of completeStream({ model: "test", messages: [] })) {
      if (chunk.delta) deltas.push(chunk.delta);
    }
    expect(deltas.join("")).toBe("recovered");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("does not retry a 400, which will never succeed", async () => {
    const fetchSpy = vi.fn().mockResolvedValue(new Response("bad model", { status: 400 }));
    vi.stubGlobal("fetch", fetchSpy);

    await expect(async () => {
      for await (const _ of completeStream({ model: "nope", messages: [] })) {
        // consume
      }
    }).rejects.toThrow(/400/);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

describe("complete", () => {
  it("omits the reasoning field by default", async () => {
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ choices: [{ message: { content: "ok" } }] }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    await complete({ model: "test", messages: [] });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1].body));
    expect(body).not.toHaveProperty("reasoning");
  });

  /**
   * Some NVIDIA nano reasoning models will otherwise spend the whole max_tokens
   * budget on a hidden reasoning pass and return an empty completion. This is the
   * documented OpenRouter escape hatch, and complete() must forward it verbatim.
   */
  it("sends reasoning:{enabled:false} when disableReasoning is set", async () => {
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ choices: [{ message: { content: "ok" } }] }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    await complete({ model: "test", messages: [], disableReasoning: true });
    const body = JSON.parse(String(fetchSpy.mock.calls[0]![1].body));
    expect(body.reasoning).toEqual({ enabled: false });
  });
});
