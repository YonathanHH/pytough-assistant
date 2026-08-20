import { describe, expect, it } from "vitest";
import { chunkPage } from "@/lib/ingest/chunker";
import type { PageText } from "@/lib/types";

const OPTIONS = { targetChars: 500, overlapChars: 80, minChars: 40 };

function page(text: string): PageText {
  return {
    source: "pytough-readthedocs-io-en-latest.pdf",
    page: 70,
    text,
    method: "text-layer",
    degraded: false,
  };
}

describe("chunkPage", () => {
  it("carries page and source onto every chunk so citations stay verifiable", () => {
    const chunks = chunkPage(page("A".repeat(300) + "\n\n" + "B".repeat(300)), OPTIONS, "Grid");
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(chunk.page).toBe(70);
      expect(chunk.source).toBe("pytough-readthedocs-io-en-latest.pdf");
      expect(chunk.id).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it("keeps a fenced code block whole even when it exceeds the target size", () => {
    const code = ["```python", ...Array.from({ length: 40 }, (_, i) => `line_${i} = ${i}`), "```"].join("\n");
    const chunks = chunkPage(page(`Intro paragraph about the grid.\n\n${code}`), OPTIONS, "Grid");

    const holder = chunks.find((c) => c.text.includes("```python"));
    expect(holder).toBeDefined();
    expect(holder!.text).toContain("line_0 = 0");
    expect(holder!.text).toContain("line_39 = 39");
  });

  it("names the section from the heading in force", () => {
    const text = [
      "1.2.2 MULgraph Geometry Files",
      "",
      "The geometry file stores column vertices and the layer structure of the model,",
      "which lets the same geometry be reused across several different simulations.",
    ].join("\n");

    const chunks = chunkPage(page(text), OPTIONS, "fallback");
    expect(chunks[0]!.section).toBe("1.2.2 MULgraph Geometry Files");
  });

  it("falls back to the supplied section when the page has no heading", () => {
    const chunks = chunkPage(page("Plain body text ".repeat(20)), OPTIONS, "Command reference");
    expect(chunks[0]!.section).toBe("Command reference");
  });

  it("drops fragments below the minimum length", () => {
    expect(chunkPage(page("Fig. 2"), OPTIONS, "Figures")).toHaveLength(0);
  });

  it("overlaps consecutive chunks so a split fact stays retrievable from both sides", () => {
    const paragraphs = Array.from(
      { length: 8 },
      (_, i) => `Paragraph ${i} describes how the grid rocktype assignment behaves in detail.`,
    ).join("\n\n");

    const chunks = chunkPage(page(paragraphs), OPTIONS, "Grid");
    expect(chunks.length).toBeGreaterThan(1);

    // The tail of chunk N should reappear at the head of chunk N+1.
    const tail = chunks[0]!.text.slice(-40);
    expect(chunks[1]!.text.slice(0, 200)).toContain(tail.split(" ").at(-2)!);
  });

  it("propagates the degraded flag so the UI can warn about OCR-sourced answers", () => {
    const source: PageText = { ...page("Body text ".repeat(30)), degraded: true, method: "vision-ocr" };
    const chunks = chunkPage(source, OPTIONS, "TOUGH2");
    expect(chunks.every((c) => c.degraded && c.method === "vision-ocr")).toBe(true);
  });
});
