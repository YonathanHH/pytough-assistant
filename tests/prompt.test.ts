import { describe, expect, it } from "vitest";
import { REFUSAL_SENTENCE, buildUserMessage, formatEvidence, systemPrompt, toCitations } from "@/lib/chat/prompt";
import type { Chunk, ScoredChunk } from "@/lib/types";

function scored(overrides: Partial<Chunk> = {}, score = 0.9): ScoredChunk {
  return {
    score,
    chunk: {
      id: "abc123",
      source: "pytough-readthedocs-io-en-latest.pdf",
      page: 70,
      section: "10.2 t2listing",
      text: "history(selection) returns a time series for the given selection.",
      method: "text-layer",
      degraded: false,
      chars: 64,
      ...overrides,
    },
  };
}

describe("systemPrompt", () => {
  const prompt = systemPrompt();

  it("states the exact refusal sentence the app checks for", () => {
    expect(prompt).toContain(REFUSAL_SENTENCE);
  });

  it("forbids inventing API surface and claiming execution", () => {
    expect(prompt).toMatch(/Never invent an API/i);
    expect(prompt).toMatch(/cannot execute Python/i);
  });

  it("requires citations on code examples", () => {
    expect(prompt).toMatch(/Code must be cited/i);
  });
});

describe("toCitations", () => {
  it("labels results S1..Sn in rank order", () => {
    const citations = toCitations([scored({ id: "a" }), scored({ id: "b" }), scored({ id: "c" })]);
    expect(citations.map((c) => c.label)).toEqual(["S1", "S2", "S3"]);
  });

  it("substitutes a placeholder when a chunk has no section heading", () => {
    expect(toCitations([scored({ section: "" })])[0]!.section).toBe("(untitled section)");
  });

  it("carries the degraded flag through to the UI", () => {
    expect(toCitations([scored({ degraded: true })])[0]!.degraded).toBe(true);
  });
});

describe("formatEvidence", () => {
  it("labels each block with its source and page so the model can cite precisely", () => {
    const evidence = formatEvidence(toCitations([scored()]));
    expect(evidence).toContain("[S1]");
    expect(evidence).toContain('source="pytough-readthedocs-io-en-latest.pdf"');
    expect(evidence).toContain("page=70");
  });

  it("marks degraded evidence so the model can warn about it", () => {
    expect(formatEvidence(toCitations([scored({ degraded: true })]))).toContain("degraded=true");
  });

  it("says so explicitly when nothing was retrieved", () => {
    expect(formatEvidence([])).toContain("(none retrieved)");
  });
});

describe("buildUserMessage", () => {
  it("puts the evidence before the question", () => {
    const message = buildUserMessage("How do I read a listing file?", toCitations([scored()]));
    expect(message.indexOf("EVIDENCE")).toBeLessThan(message.indexOf("QUESTION"));
    expect(message).toContain("How do I read a listing file?");
  });
});
