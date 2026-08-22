import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { rerank } from "@/lib/retrieval/rerank";
import type { Chunk } from "@/lib/types";

/**
 * The reranker's whole job is to survive a model that does not perfectly follow
 * instructions — wraps JSON in a fence, adds a sentence before it, invents an id,
 * scores out of range, or just fails outright. Every one of those must degrade to
 * "rerank did not run" rather than corrupt the ranking or crash the request.
 */

function chunk(id: string, text = "some passage text"): Chunk {
  return {
    id,
    source: "pytough-readthedocs-io-en-latest.pdf",
    page: 107,
    section: "6.1 Introduction",
    text,
    method: "text-layer",
    degraded: false,
    chars: text.length,
  };
}

function stubModel(content: string) {
  const spy = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ message: { content } }] }),
  );
  vi.stubGlobal("fetch", spy);
  return spy;
}

function rankedJson(entries: Array<{ id: string; score: number; reason?: string }>) {
  return JSON.stringify({ ranked_results: entries.map((e) => ({ reason: "", ...e })) });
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

describe("rerank", () => {
  it("returns scores keyed by chunk id", async () => {
    stubModel(
      rankedJson([
        { id: "a", score: 5, reason: "has the signature" },
        { id: "b", score: 2, reason: "general discussion" },
      ]),
    );

    const scores = await rerank("how do I read a time series?", [chunk("a"), chunk("b")]);
    expect(scores?.get("a")?.score).toBe(5);
    expect(scores?.get("b")?.score).toBe(2);
    expect(scores?.get("a")?.reason).toBe("has the signature");
  });

  it("prefers the passage with the real signature over one that only discusses it — the motivating case", async () => {
    // The verified regression: general history() prose outranked the page holding
    // the actual signature. The reranker exists to reverse exactly this.
    stubModel(
      rankedJson([
        { id: "signature-page", score: 5 },
        { id: "prose-page", score: 3 },
      ]),
    );

    const scores = await rerank("how do I get a time series for one block?", [
      chunk("prose-page", "history() creates time series for all variables in the listing."),
      chunk("signature-page", "history(selection, short=True, start_datetime=None)"),
    ]);

    expect(scores!.get("signature-page")!.score).toBeGreaterThan(scores!.get("prose-page")!.score);
  });

  it("unwraps a markdown-fenced response", async () => {
    stubModel("```json\n" + rankedJson([{ id: "a", score: 4 }]) + "\n```");
    expect((await rerank("q", [chunk("a")]))?.get("a")?.score).toBe(4);
  });

  it("recovers JSON preceded by conversational prose", async () => {
    stubModel(`Sure, here are the rankings:\n\n${rankedJson([{ id: "a", score: 3 }])}`);
    expect((await rerank("q", [chunk("a")]))?.get("a")?.score).toBe(3);
  });

  it("clamps an out-of-range score into 0-5", async () => {
    stubModel(rankedJson([{ id: "a", score: 99 }]));
    expect((await rerank("q", [chunk("a")]))?.get("a")?.score).toBe(5);
  });

  it("drops an id the model invented that was never in the candidate set", async () => {
    stubModel(rankedJson([{ id: "a", score: 5 }, { id: "hallucinated", score: 5 }]));
    const scores = await rerank("q", [chunk("a")]);
    expect(scores?.has("hallucinated")).toBe(false);
    expect(scores?.get("a")?.score).toBe(5);
  });

  it("returns null on unparseable output rather than throwing", async () => {
    stubModel("I cannot comply with this request.");
    expect(await rerank("q", [chunk("a")])).toBeNull();
  });

  it("returns null when ranked_results is missing", async () => {
    stubModel(JSON.stringify({ something_else: [] }));
    expect(await rerank("q", [chunk("a")])).toBeNull();
  });

  it("returns null on a request failure instead of throwing into the request path", async () => {
    // 400 (not 5xx/429) so the underlying client's retry/backoff never engages —
    // that behaviour already has its own coverage in tests/openrouter.test.ts. This
    // test is only about rerank() converting any failure into "no scores".
    vi.stubGlobal("fetch", vi.fn(async () => new Response("bad request", { status: 400 })));
    expect(await rerank("q", [chunk("a")])).toBeNull();
  });

  it("returns null immediately for an empty candidate list, without calling the model", async () => {
    const spy = stubModel(rankedJson([]));
    expect(await rerank("q", [])).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("returns null without a network call when no API key is configured", async () => {
    delete process.env.OPENROUTER_API_KEY;
    resetConfigCache();
    const spy = stubModel(rankedJson([{ id: "a", score: 5 }]));
    expect(await rerank("q", [chunk("a")])).toBeNull();
    expect(spy).not.toHaveBeenCalled();
  });

  it("sends the configured rerank model, not the main chat model", async () => {
    const spy = stubModel(rankedJson([{ id: "a", score: 5 }]));
    await rerank("q", [chunk("a")]);
    const body = JSON.parse(String(spy.mock.calls[0]![1].body));
    expect(body.model).toBe("nvidia/nemotron-3-nano-30b-a3b:free");
  });

  /**
   * Without this, NVIDIA's nano reasoning models were observed burning the entire
   * max_tokens budget on a hidden reasoning pass over the real 16-passage rerank
   * prompt and returning `content: null, finish_reason: "length"` — a silent,
   * untestable-by-shape failure that this flag exists specifically to prevent.
   */
  it("disables the model's reasoning pass, which otherwise starves the JSON output of tokens", async () => {
    const spy = stubModel(rankedJson([{ id: "a", score: 5 }]));
    await rerank("q", [chunk("a")]);
    const body = JSON.parse(String(spy.mock.calls[0]![1].body));
    expect(body.reasoning).toEqual({ enabled: false });
  });

  it("truncates a long passage rather than sending it in full", async () => {
    const spy = stubModel(rankedJson([{ id: "a", score: 5 }]));
    await rerank("q", [chunk("a", "x".repeat(5000))]);
    const body = JSON.parse(String(spy.mock.calls[0]![1].body));
    const userMessage = body.messages.find((m: { role: string }) => m.role === "user").content;
    expect(userMessage.length).toBeLessThan(2000);
  });
});
