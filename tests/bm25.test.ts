import { describe, expect, it } from "vitest";
import { buildBm25, tokenize } from "@/lib/retrieval/bm25";

/**
 * BM25 exists in this system for one job: exact-identifier queries, where a dense
 * embedding happily returns a topically similar chunk that does not contain the method
 * the user actually named. These tests pin that behaviour.
 */

describe("tokenize", () => {
  it("keeps dotted identifiers whole and also emits their parts", () => {
    const tokens = tokenize("t2listing.history");
    expect(tokens).toContain("t2listing.history");
    expect(tokens).toContain("t2listing");
    expect(tokens).toContain("history");
  });

  it("splits snake_case while preserving the full name", () => {
    const tokens = tokenize("fix_blocknames");
    expect(tokens).toContain("fix_blocknames");
    expect(tokens).toContain("fix");
    expect(tokens).toContain("blocknames");
  });

  it("drops stopwords and single characters", () => {
    expect(tokenize("the grid is a t2grid")).toEqual(["grid", "t2grid"]);
  });
});

describe("buildBm25", () => {
  const documents = [
    "The mulgrid class reads a MULgraph geometry file and exposes the column and layer structure.",
    "Use t2listing.history to extract a time series for a named block from the simulator output.",
    "The ROCKS block of a TOUGH2 input file lists rock types with density, porosity and permeability.",
    "A t2grid object holds blocks and connections and can write an input file for the simulator.",
  ];
  const index = buildBm25(documents);

  it("ranks the document containing the exact identifier first", () => {
    expect(index.search("t2listing.history", 3)[0]!.index).toBe(1);
  });

  it("matches a TOUGH2 keyword block by name", () => {
    expect(index.search("ROCKS", 3)[0]!.index).toBe(2);
  });

  it("returns nothing for a query with no shared terms", () => {
    expect(index.search("photosynthesis chlorophyll", 5)).toEqual([]);
  });

  it("returns nothing when the query is only stopwords", () => {
    expect(index.search("what is the", 5)).toEqual([]);
  });

  it("does not let a repeated query term dominate the ranking", () => {
    const once = index.search("mulgrid geometry", 4);
    const repeated = index.search("mulgrid mulgrid mulgrid geometry", 4);
    expect(repeated[0]!.index).toBe(once[0]!.index);
  });

  it("handles an empty corpus without throwing", () => {
    expect(buildBm25([]).search("anything", 5)).toEqual([]);
  });
});
