import { loadConfig } from "../config";
import { complete } from "../openrouter";
import type { Chunk } from "../types";

/**
 * LLM reranking of the fused retrieval candidates.
 *
 * RRF ranks by retrieval *agreement*, not by whether a passage actually answers the
 * question — both retrievers can equally like the prose describing an API and the
 * page holding the API's real signature, so RRF has no way to prefer one over the
 * other. That is not hypothetical here: asked how to pull a per-block time series
 * from a listing file, retrieval ranked general discussion of `history()` above
 * p.107, which holds the actual `history(selection, short=True, start_datetime=None)`
 * signature — and the generated answer used `history()` with no arguments as a
 * result. A reranker reads the question and the candidate text together, which lets
 * it prefer the signature over the paragraph about it.
 *
 * This intentionally reorders the evidence handed to the generator; it does **not**
 * touch the insufficient-evidence gate. The gate is calibrated against raw dense/BM25
 * scores (`pnpm calibrate`) and refusing is the cheap, safe default — folding a
 * second, differently-calibrated model into that decision would need its own
 * calibration pass and is out of scope for what reranking is for here.
 */

const SYSTEM_PROMPT = `You are a retrieval reranker for a technical knowledge assistant specializing in PyTOUGH and TOUGH2 geothermal reservoir simulation.

Your task is NOT to answer the user's question.

Your task is to rank the retrieved evidence passages by how useful they are for answering the question.

Evaluate each passage using the following criteria:

1. DIRECT RELEVANCE
   Does the passage directly address what the user is asking?

2. ANSWER-BEARING CONTENT
   Does the passage contain the actual information needed to answer the question?
   Prefer passages containing:
   - exact API names
   - function or method signatures
   - parameter definitions
   - code examples
   - equations
   - configuration values
   - explicit procedures
   - concrete technical explanations

3. TECHNICAL SPECIFICITY
   Prefer precise technical evidence over general discussion of the same topic.

4. QUERY INTENT MATCH
   Determine what the user is actually trying to accomplish.
   A passage about the same general topic should receive a lower score if it does not help accomplish the requested task.

5. COMPLETENESS
   Prefer passages that contain the complete or substantially complete information required to answer the question.

Important:
- A passage mentioning the same API or concept is NOT necessarily highly relevant.
- A general explanation should rank below an exact implementation example when the user asks how to implement something.
- A passage describing a function should rank below the passage containing that function's actual signature if the signature is what the user needs.
- Do not use your own knowledge of PyTOUGH or TOUGH2 to fill missing information.
- Judge only the relationship between the user's query and the supplied passage.
- Do not generate an answer to the user.

Scoring:

5 = Directly answers the question or contains the exact technical evidence required.
4 = Strongly relevant and contains substantial answer-bearing information, but is incomplete or indirect.
3 = Relevant context that may help answer the question but does not contain the key evidence.
2 = Related to the topic but provides little useful evidence for this specific query.
1 = Weakly related or only shares terminology.
0 = Irrelevant.

Return a relevance score from 0 to 5 for every passage.

When two passages are similarly relevant, prefer the passage that:
- contains more specific technical information,
- contains the exact API/signature/example requested,
- provides more complete evidence,
- or is closer to the user's requested operation.

Return JSON only:

{
  "ranked_results": [
    {
      "id": "<document id>",
      "score": 0,
      "reason": "<short reason explaining why this passage received this score>"
    }
  ]
}

Sort \`ranked_results\` from highest score to lowest score. Include every passage id exactly once.`;

/** Passage text sent to the reranker. Full chunks would blow the prompt past what a
 * fast free model reads quickly; a reranker needs enough to judge relevance, not the
 * whole excerpt the generator later sees. */
const MAX_PASSAGE_CHARS = 600;

export interface RerankScore {
  id: string;
  score: number;
  reason: string;
}

function formatDocuments(chunks: Chunk[]): string {
  return chunks
    .map((chunk) => {
      const text =
        chunk.text.length > MAX_PASSAGE_CHARS
          ? `${chunk.text.slice(0, MAX_PASSAGE_CHARS)}…`
          : chunk.text;
      return `[id: ${chunk.id}] (${chunk.source} p.${chunk.page}, "${chunk.section}")\n${text}`;
    })
    .join("\n\n---\n\n");
}

/** Strips a markdown fence a model may wrap the JSON in, then parses it. */
function parseResponse(raw: string): RerankScore[] | null {
  let text = raw.trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*)\n```$/.exec(text);
  if (fenced?.[1]) text = fenced[1].trim();

  // A model sometimes prefixes prose before the JSON object despite instructions;
  // take the outermost braces rather than failing on the first stray sentence.
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }

  const results = (parsed as { ranked_results?: unknown }).ranked_results;
  if (!Array.isArray(results)) return null;

  const out: RerankScore[] = [];
  for (const entry of results) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = (entry as { id?: unknown }).id;
    const score = (entry as { score?: unknown }).score;
    if (typeof id !== "string" || typeof score !== "number" || !Number.isFinite(score)) continue;
    out.push({
      id,
      score: Math.min(5, Math.max(0, score)),
      reason: typeof (entry as { reason?: unknown }).reason === "string"
        ? (entry as { reason: string }).reason
        : "",
    });
  }
  return out.length > 0 ? out : null;
}

/**
 * Scores `chunks` against `query`. Returns `null` on any failure — parse error,
 * network error, rate limit — so the caller can fall back to the pre-rerank order.
 * Reranking is an accuracy improvement, never a hard dependency: a broken reranker
 * must not turn into a broken assistant.
 */
export async function rerank(
  query: string,
  chunks: Chunk[],
  options: { signal?: AbortSignal } = {},
): Promise<Map<string, RerankScore> | null> {
  if (chunks.length === 0) return null;
  const config = loadConfig();
  if (!config.OPENROUTER_API_KEY?.trim()) return null;

  const userPrompt = [
    "USER QUERY:",
    query,
    "",
    "RETRIEVED PASSAGES:",
    formatDocuments(chunks),
  ].join("\n");

  try {
    const raw = await complete({
      model: config.OPENROUTER_RERANK_MODEL,
      temperature: 0,
      maxTokens: 2000,
      // Without this, NVIDIA's nano reasoning models can burn the entire max_tokens
      // budget on a hidden reasoning pass over a multi-passage prompt and return an
      // empty completion (finish_reason: "length", content: null) — see the note on
      // CompletionOptions.disableReasoning.
      disableReasoning: true,
      signal: options.signal,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt },
      ],
    });

    const scores = parseResponse(raw);
    if (!scores) return null;

    const validIds = new Set(chunks.map((c) => c.id));
    const byId = new Map<string, RerankScore>();
    for (const entry of scores) {
      // Ignore an id the model invented rather than let it silently rank nothing.
      if (validIds.has(entry.id)) byId.set(entry.id, entry);
    }
    return byId.size > 0 ? byId : null;
  } catch (error) {
    console.warn(
      "[rerank] falling back to retrieval order:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}
