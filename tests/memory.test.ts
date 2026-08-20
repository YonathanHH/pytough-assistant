import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetConfigCache } from "@/lib/config";
import { resetConnection } from "@/lib/db/lance";
import type { Citation } from "@/lib/types";

/**
 * Embeddings are stubbed so similarity is controlled exactly. Recall thresholds are the
 * thing under test, and a real embedder would make "is 0.72 the right cut" depend on a
 * 35 MB model's opinion rather than on the code.
 *
 * Vectors are unit vectors in a 384-d space, so the cosine similarity between two of
 * them is a number we choose: `axis(0)` and `axis(1)` are orthogonal (similarity 0),
 * and `blend` produces any similarity in between.
 */
vi.mock("@/lib/retrieval/embeddings", () => ({
  embedQuery: vi.fn(async (text: string) => VECTORS.get(text.trim().toLowerCase()) ?? axis(9)),
}));

const DIM = 384;
const VECTORS = new Map<string, Float32Array>();

function axis(i: number): Float32Array {
  const v = new Float32Array(DIM);
  v[i] = 1;
  return v;
}

/** Unit vector whose cosine similarity with `axis(a)` is exactly `similarity`. */
function blend(a: number, b: number, similarity: number): Float32Array {
  const v = new Float32Array(DIM);
  v[a] = similarity;
  v[b] = Math.sqrt(1 - similarity * similarity);
  return v;
}

function setVector(text: string, vector: Float32Array) {
  VECTORS.set(text.trim().toLowerCase(), vector);
}

const CITATIONS: Citation[] = [
  {
    label: "S1",
    source: "pytough-readthedocs-io-en-latest.pdf",
    page: 105,
    section: "6.1 Introduction",
    chunkId: "c1",
    score: 0.03,
    degraded: false,
    excerpt: "The t2listing library reads TOUGH2 listing files.",
  },
];

let dataDir: string;
let memory: typeof import("@/lib/memory/store");

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "pytough-mem-"));
  process.env.DATA_DIR = dataDir;
  delete process.env.MEMORY_ENABLED;
  resetConfigCache();
  resetConnection();
  VECTORS.clear();
  vi.resetModules();
  memory = await import("@/lib/memory/store");
});

afterEach(async () => {
  delete process.env.DATA_DIR;
  delete process.env.MEMORY_ENABLED;
  resetConfigCache();
  resetConnection();
  await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
});

describe("remember and recall", () => {
  it("recalls an exchange for a closely related later question", async () => {
    setVector("how do I read a listing file", axis(0));
    setVector("how do I open a TOUGH2 listing file", blend(0, 1, 0.95));

    await memory.remember({
      sessionId: "s1",
      question: "how do I read a listing file",
      answer: "Use the t2listing class.",
      citations: CITATIONS,
      refused: false,
    });

    const recalled = await memory.recall("how do I open a TOUGH2 listing file", { sessionId: "s1" });
    expect(recalled).toHaveLength(1);
    expect(recalled[0]!.question).toBe("how do I read a listing file");
    expect(recalled[0]!.answer).toBe("Use the t2listing class.");
    expect(recalled[0]!.similarity).toBeGreaterThan(0.9);
  });

  it("does not recall an unrelated exchange", async () => {
    setVector("how do I read a listing file", axis(0));
    setVector("what does the ROCKS block contain", axis(1)); // orthogonal

    await memory.remember({
      sessionId: "s1",
      question: "how do I read a listing file",
      answer: "Use the t2listing class.",
      citations: CITATIONS,
      refused: false,
    });

    expect(await memory.recall("what does the ROCKS block contain", { sessionId: "s1" })).toEqual([]);
  });

  it("applies the recall threshold — related-but-not-enough is left out", async () => {
    setVector("stored question", axis(0));
    // 0.65 clears the *evidence* gate (0.62) but not the stricter memory gate (0.72).
    setVector("loosely related question", blend(0, 1, 0.65));

    await memory.remember({
      sessionId: "s1",
      question: "stored question",
      answer: "an answer",
      citations: CITATIONS,
      refused: false,
    });

    expect(await memory.recall("loosely related question", { sessionId: "s1" })).toEqual([]);
  });

  it("marks whether a memory came from the current session", async () => {
    setVector("q", axis(0));
    await memory.remember({
      sessionId: "session-a",
      question: "q",
      answer: "a",
      citations: [],
      refused: false,
    });

    const same = await memory.recall("q", { sessionId: "session-a" });
    expect(same[0]!.sameSession).toBe(true);

    const other = await memory.recall("q", { sessionId: "session-b" });
    expect(other[0]!.sameSession).toBe(false);
    // Still recalled: cross-session recall is the point of persisting memory.
    expect(other).toHaveLength(1);
  });

  it("records the sources that supported the answer", async () => {
    setVector("q", axis(0));
    await memory.remember({
      sessionId: "s1",
      question: "q",
      answer: "a",
      citations: CITATIONS,
      refused: false,
    });
    const [entry] = await memory.recall("q", { sessionId: "s1" });
    expect(entry!.sources).toEqual(["pytough-readthedocs-io-en-latest.pdf p.105"]);
  });

  it("remembers refusals, so the same dead end is not explored twice", async () => {
    setVector("something not in the manuals", axis(0));
    await memory.remember({
      sessionId: "s1",
      question: "something not in the manuals",
      answer: "I could not verify that from the available PyTOUGH knowledge base.",
      citations: [],
      refused: true,
    });

    const [entry] = await memory.recall("something not in the manuals", { sessionId: "s1" });
    expect(entry!.refused).toBe(true);
  });

  it("ignores an empty question or answer", async () => {
    setVector("q", axis(0));
    expect(
      await memory.remember({ sessionId: "s1", question: "  ", answer: "a", citations: [], refused: false }),
    ).toBeNull();
    expect(
      await memory.remember({ sessionId: "s1", question: "q", answer: "", citations: [], refused: false }),
    ).toBeNull();
    expect(await memory.countMemories()).toBe(0);
  });

  it("recalls nothing when memory has never been written", async () => {
    setVector("q", axis(0));
    expect(await memory.recall("q", { sessionId: "s1" })).toEqual([]);
  });

  it("is disabled by MEMORY_ENABLED=0", async () => {
    process.env.MEMORY_ENABLED = "0";
    resetConfigCache();
    setVector("q", axis(0));

    expect(
      await memory.remember({ sessionId: "s1", question: "q", answer: "a", citations: [], refused: false }),
    ).toBeNull();
    expect(await memory.recall("q", { sessionId: "s1" })).toEqual([]);
  });
});

describe("forget", () => {
  beforeEach(async () => {
    setVector("qa", axis(0));
    setVector("qb", axis(1));
    await memory.remember({ sessionId: "s1", question: "qa", answer: "a", citations: [], refused: false });
    await memory.remember({ sessionId: "s2", question: "qb", answer: "b", citations: [], refused: false });
  });

  it("forgets one session and leaves the others alone", async () => {
    await memory.forget("s1");
    expect(await memory.countMemories()).toBe(1);
    expect((await memory.listRecent(10))[0]!.sessionId).toBe("s2");
  });

  it("forgets everything when no session is given", async () => {
    await memory.forget();
    expect(await memory.countMemories()).toBe(0);
  });
});

describe("listRecent", () => {
  it("returns newest first and can scope to one session", async () => {
    setVector("first", axis(0));
    setVector("second", axis(1));
    await memory.remember({ sessionId: "s1", question: "first", answer: "a", citations: [], refused: false });
    await new Promise((r) => setTimeout(r, 5));
    await memory.remember({ sessionId: "s2", question: "second", answer: "b", citations: [], refused: false });

    expect((await memory.listRecent(10)).map((e) => e.question)).toEqual(["second", "first"]);
    expect((await memory.listRecent(10, "s1")).map((e) => e.question)).toEqual(["first"]);
  });
});

describe("formatMemory", () => {
  const entry = {
    id: "1",
    sessionId: "s1",
    question: "how do I read a listing file",
    answer: "Use the t2listing class.",
    sources: ["manual.pdf p.105"],
    refused: false,
    createdAt: Date.now(),
    similarity: 0.9,
    sameSession: true,
  };

  it("is empty when nothing was recalled", () => {
    expect(memory.formatMemory([])).toBe("");
  });

  it("labels the block as context and forbids citing it", () => {
    const block = memory.formatMemory([entry]);
    expect(block).toContain("PRIOR CONVERSATION");
    expect(block).toMatch(/NOT a source/i);
    expect(block).toMatch(/never cite it/i);
  });

  /**
   * The safety property this whole module hangs on. If a recalled exchange were
   * rendered with an `[S1] source="..." page=N` header like real evidence, the model
   * would cite it, and one hallucination would be laundered into a citation that gets
   * recalled and re-cited forever.
   */
  it("never renders in the citable evidence format", () => {
    const block = memory.formatMemory([entry]);
    expect(block).not.toMatch(/\[S\d+\]/);
    expect(block).not.toContain('source="');
    expect(block).not.toMatch(/^EVIDENCE/m);
  });

  it("distinguishes this session from an earlier one", () => {
    expect(memory.formatMemory([entry])).toContain("earlier in this conversation");
    expect(memory.formatMemory([{ ...entry, sameSession: false }])).toContain("in an earlier session");
  });

  it("states the outcome of a past refusal", () => {
    expect(memory.formatMemory([{ ...entry, refused: true }])).toMatch(/could not be answered/i);
  });
});
