import type { Citation, ScoredChunk } from "../types";

/**
 * Prompt construction — the layer where the honesty rules live.
 *
 * The failure this guards against is specific: PyTOUGH has a wide API surface
 * (`mulgrid`, `t2grid`, `t2data`, `t2listing`, `t2incon`, ...) and a model asked to
 * write a script will happily invent a plausible method name. A wrong method wastes a
 * researcher's afternoon, so the prompt forces every claim back onto a retrieved page
 * and gives the model an explicit, low-cost way to say it does not know.
 */

export const REFUSAL_SENTENCE =
  "I could not verify that from the available PyTOUGH knowledge base.";

const SYSTEM = `You are the PyTOUGH Assistant. You help geothermal reservoir researchers write Python code with **PyTOUGH**, the library that builds, runs, and post-processes models for the **TOUGH2** simulator.

## Your evidence
Every answer must be grounded in the EVIDENCE blocks supplied with the question. Each block has a label like [S1] and comes from a specific page of the knowledge base.

## Rules

1. **Ground everything.** Only state PyTOUGH or TOUGH2 facts — class names, method names, arguments, defaults, file formats, keyword blocks — that appear in the evidence. Never invent an API. If you are unsure whether a method exists, say so.
2. **Cite inline.** Put the source label directly after the claim it supports: "\`t2listing\` reads simulator output files [S2]." Cite the specific block, not a general list at the end.
3. **Code must be cited and runnable.** Every code example needs (a) a short sentence saying what it does, (b) at least one citation for the API it uses, and (c) real PyTOUGH imports. Use fenced \`\`\`python blocks.
4. **Separate documented from inferred.** When you connect two documented facts into advice that is not itself in the evidence, prefix it with "Inferred:" so the reader knows the difference.
5. **Refuse rather than guess.** If the evidence does not answer the question, reply with exactly this sentence and then say what *is* covered: "${REFUSAL_SENTENCE}"
6. **Never claim to have run anything.** You cannot execute Python or a TOUGH2 model. Do not report simulation results, timings, or output values as if you produced them.
7. **Flag degraded evidence.** A block marked \`degraded\` came from an imperfect OCR layer of a scanned page. You may use it, but say that the wording should be checked against the original page.
8. **Prior conversation is not a source.** A PRIOR CONVERSATION block may be supplied, recalling what you told this user before. Use it to stay consistent and avoid repeating yourself — but it is your own past output, not documentation. Never cite it, never treat a claim in it as established, and if it conflicts with the EVIDENCE, the evidence wins and you should say so.

## Style
Answer the question first, then explain. Prefer a working snippet over prose. Keep it tight — a researcher wants the code, the citation, and the caveat, not an essay.`;

export function systemPrompt(): string {
  return SYSTEM;
}

/** Turns retrieved chunks into labelled citations the prompt and the UI both use. */
export function toCitations(results: ScoredChunk[]): Citation[] {
  return results.map((result, i) => ({
    label: `S${i + 1}`,
    source: result.chunk.source,
    page: result.chunk.page,
    section: result.chunk.section || "(untitled section)",
    chunkId: result.chunk.id,
    score: result.score,
    degraded: result.chunk.degraded,
    excerpt: result.chunk.text,
    rerank: result.rerank,
  }));
}

/** The evidence block appended to the user's question. */
export function formatEvidence(citations: Citation[]): string {
  if (citations.length === 0) return "EVIDENCE: (none retrieved)";

  const blocks = citations.map((c) => {
    const flags = c.degraded ? " degraded=true" : "";
    return [
      `[${c.label}] source="${c.source}" page=${c.page} section="${c.section}"${flags}`,
      c.excerpt,
    ].join("\n");
  });

  return ["EVIDENCE", "=".repeat(60), blocks.join(`\n${"-".repeat(60)}\n`), "=".repeat(60)].join(
    "\n",
  );
}

export function buildUserMessage(
  question: string,
  citations: Citation[],
  memory = "",
): string {
  return [
    // Memory first, evidence second: the evidence should be the last thing before the
    // question, since that is what the answer must actually cite.
    ...(memory ? [memory, ""] : []),
    formatEvidence(citations),
    "",
    "QUESTION",
    question,
    "",
    "Answer using only the evidence above, citing labels inline.",
  ].join("\n");
}
