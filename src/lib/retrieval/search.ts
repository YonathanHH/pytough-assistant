import { loadConfig } from "../config";
import type { Chunk, Confidence, ScoredChunk } from "../types";
import { embedQuery } from "./embeddings";
import { loadIndex } from "./store";

/**
 * Hybrid retrieval: dense cosine + BM25, fused with Reciprocal Rank Fusion, then gated.
 *
 * RRF is used rather than a weighted score blend because the two scales are not
 * comparable — cosine lives in [-1, 1] and BM25 is unbounded and corpus-dependent.
 * RRF only reads *ranks*, so it needs no calibration and cannot be broken by one
 * retriever producing unusually large raw scores for a particular query.
 */

/** Standard RRF damping. Larger values flatten the contribution of top ranks. */
const RRF_K = 60;
/**
 * A BM25 score above this counts as a genuine lexical hit for the evidence gate.
 * Calibrated with `pnpm calibrate`: in-scope queries score 7.8-19.5, off-topic ones
 * 0.0-7.2. 10.0 leaves margin on the noisy side, since this branch exists to rescue
 * exact-identifier queries, not to second-guess a dense rejection.
 */
const STRONG_LEXICAL = 10.0;

export interface RetrievalResult {
  results: ScoredChunk[];
  /** True when nothing cleared the evidence gate — the caller must refuse. */
  insufficient: boolean;
  confidence: Confidence;
  /** Whether dense retrieval actually ran (false = index built without embeddings). */
  dense: boolean;
  bestDense: number;
  bestLexical: number;
}

export async function retrieve(query: string): Promise<RetrievalResult> {
  const config = loadConfig();
  const index = await loadIndex();
  const candidates = Math.max(config.RETRIEVAL_CANDIDATES, config.RETRIEVAL_TOP_K);

  // Dense and lexical are independent, so run them concurrently. Dense is a LanceDB
  // round trip plus an embed; lexical may have to build the BM25 index on a cold
  // process. Serialising them would add the slower one to the faster one for nothing.
  const [denseHits, lexicalHits] = await Promise.all([
    (async () => {
      if (!index.hasVectors) return [];
      const vector = await embedQuery(query);
      return vector ? index.searchDense(vector, candidates) : [];
    })(),
    index.searchLexical(query, candidates),
  ]);

  const denseRan = index.hasVectors && denseHits.length > 0;
  const bestDense = denseHits[0]?.similarity ?? 0;
  const bestLexical = lexicalHits[0]?.score ?? 0;

  // Chunks arrive from two sources; key everything by chunk id so the same chunk found
  // by both retrievers fuses into one entry rather than appearing twice.
  const chunks = new Map<string, Chunk>();
  const denseScores = new Map<string, number>();
  const lexicalScores = new Map<string, number>();

  for (const hit of denseHits) {
    chunks.set(hit.chunk.id, hit.chunk);
    denseScores.set(hit.chunk.id, hit.similarity);
  }
  for (const hit of lexicalHits) {
    chunks.set(hit.chunk.id, hit.chunk);
    lexicalScores.set(hit.chunk.id, hit.score);
  }

  // --- fuse ---
  const fused = new Map<string, number>();
  const addRanks = (ids: string[]) => {
    ids.forEach((id, rank) => {
      fused.set(id, (fused.get(id) ?? 0) + 1 / (RRF_K + rank + 1));
    });
  };
  addRanks(denseHits.map((h) => h.chunk.id));
  addRanks(lexicalHits.map((h) => h.chunk.id));

  const results: ScoredChunk[] = [...fused.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, config.RETRIEVAL_TOP_K)
    .flatMap(([id, score]) => {
      const chunk = chunks.get(id);
      if (!chunk) return [];
      return [{ chunk, score, dense: denseScores.get(id), lexical: lexicalScores.get(id) }];
    });

  // --- gate ---
  // Refuse when neither retriever found anything convincing. When dense is unavailable
  // the lexical hit has to carry the decision on its own.
  const denseOk = denseRan && bestDense >= config.RETRIEVAL_MIN_SCORE;
  const lexicalOk = bestLexical >= STRONG_LEXICAL;
  const insufficient = results.length === 0 || (!denseOk && !lexicalOk);

  return {
    results,
    insufficient,
    confidence: gradeConfidence(bestDense, bestLexical, denseRan, results),
    dense: denseRan,
    bestDense,
    bestLexical,
  };
}

function gradeConfidence(
  bestDense: number,
  bestLexical: number,
  denseRan: boolean,
  results: ScoredChunk[],
): Confidence {
  if (results.length === 0) return "low";

  // Evidence drawn from a page whose text layer was known-bad and never re-read is
  // never presented as high confidence, however well it scored.
  const anyDegraded = results.slice(0, 3).some((r) => r.chunk.degraded);

  // Calibrated with `pnpm calibrate`: the in-scope band is 0.657-0.788, so 0.72 marks
  // the upper half of genuinely-answerable and 0.62 is the gate itself.
  const strongDense = denseRan && bestDense >= 0.72;
  const goodDense = denseRan && bestDense >= 0.62;
  const strongLexical = bestLexical >= 16;

  if ((strongDense || strongLexical) && !anyDegraded) return "high";
  if (goodDense || bestLexical >= STRONG_LEXICAL) return "medium";
  return "low";
}
