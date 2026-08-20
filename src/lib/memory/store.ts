import { randomUUID } from "node:crypto";
import { loadConfig } from "../config";
import { TABLES, memorySchema, openTable, sqlString, tableExists, toSimilarity } from "../db/lance";
import { embedQuery } from "../retrieval/embeddings";
import type { Citation } from "../types";

/**
 * Conversation memory.
 *
 * Every completed exchange is embedded and appended to a LanceDB table, so a later
 * question can recall what you worked out before — across sessions and across restarts,
 * which the in-browser transcript cannot do.
 *
 * **Memory is context, never evidence.** A recalled answer is a past model output, not
 * a page of the manual. If it were presented as citable, one hallucination would get
 * laundered into a citation and then recalled forever after as though the documentation
 * said it. So recalled exchanges are labelled as prior conversation in the prompt, and
 * citations only ever come from the retriever. `tests/memory.test.ts` pins this.
 *
 * The recall threshold (`MEMORY_MIN_SCORE`, 0.72) is stricter than the evidence gate on
 * purpose: a loosely-related past exchange is a distraction that spends context and
 * tempts the model to repeat an old answer instead of reading the fresh evidence.
 */

export interface MemoryEntry {
  id: string;
  sessionId: string;
  question: string;
  answer: string;
  /** Compact rendering of the citations that supported it, e.g. `manual.pdf p.42`. */
  sources: string[];
  refused: boolean;
  createdAt: number;
}

export interface RecalledMemory extends MemoryEntry {
  similarity: number;
  /** True when this came from the conversation currently in progress. */
  sameSession: boolean;
}

/** Answers are stored trimmed: recall needs the gist, not a full code listing. */
const MAX_STORED_ANSWER = 1200;

async function table() {
  return openTable(TABLES.memory, memorySchema());
}

function rowToEntry(row: Record<string, unknown>): MemoryEntry {
  const sources = String(row.sources ?? "");
  return {
    id: String(row.id ?? ""),
    sessionId: String(row.sessionId ?? ""),
    question: String(row.question ?? ""),
    answer: String(row.answer ?? ""),
    sources: sources ? sources.split("\n").filter(Boolean) : [],
    refused: Boolean(row.refused),
    createdAt: Number(row.createdAt ?? 0),
  };
}

/**
 * Appends one exchange. Never throws into the request path: failing to write memory
 * must not fail an answer the user has already received.
 */
export async function remember(input: {
  sessionId: string;
  question: string;
  answer: string;
  citations: Citation[];
  refused: boolean;
}): Promise<MemoryEntry | null> {
  const config = loadConfig();
  if (!config.MEMORY_ENABLED) return null;

  const question = input.question.trim();
  const answer = input.answer.trim();
  if (!question || !answer) return null;

  try {
    // Recall is keyed on question similarity: the next question resembles the earlier
    // question, not the earlier answer.
    const vector = await embedQuery(question);
    if (!vector) return null;

    const entry: MemoryEntry = {
      id: randomUUID(),
      sessionId: input.sessionId,
      question,
      answer: answer.length > MAX_STORED_ANSWER ? `${answer.slice(0, MAX_STORED_ANSWER)}…` : answer,
      sources: input.citations.slice(0, 4).map((c) => `${c.source} p.${c.page}`),
      refused: input.refused,
      createdAt: Date.now(),
    };

    await (await table()).add([
      {
        id: entry.id,
        sessionId: entry.sessionId,
        question: entry.question,
        answer: entry.answer,
        sources: entry.sources.join("\n"),
        refused: entry.refused,
        createdAt: entry.createdAt,
        vector: Array.from(vector),
      },
    ]);
    return entry;
  } catch (error) {
    console.warn("[memory] could not record exchange:", error instanceof Error ? error.message : error);
    return null;
  }
}

/** Semantically similar past exchanges, most relevant first. */
export async function recall(
  question: string,
  options: { sessionId: string; excludeIds?: Set<string> } = { sessionId: "" },
): Promise<RecalledMemory[]> {
  const config = loadConfig();
  if (!config.MEMORY_ENABLED || !question.trim()) return [];
  if (!(await tableExists(TABLES.memory))) return [];

  try {
    const vector = await embedQuery(question);
    if (!vector) return [];

    const handle = await table();
    if ((await handle.countRows()) === 0) return [];

    // Over-fetch, because the filters below drop rows after ranking.
    const rows = (await handle
      .query()
      .nearestTo(Array.from(vector))
      .distanceType("cosine")
      .limit(config.MEMORY_TOP_K * 4)
      .toArray()) as Array<Record<string, unknown>>;

    const seen = new Set<string>();
    const recalled: RecalledMemory[] = [];

    for (const row of rows) {
      const similarity = toSimilarity(row._distance as number | undefined);
      if (similarity < config.MEMORY_MIN_SCORE) continue;

      const entry = rowToEntry(row);
      if (options.excludeIds?.has(entry.id)) continue;

      // A refusal is worth recalling once — "we established the manual does not cover
      // this" is useful — but it must never crowd out a real answer.
      if (entry.refused && recalled.some((r) => !r.refused)) continue;

      // Near-duplicate questions asked repeatedly would otherwise fill the whole block.
      const fingerprint = entry.question.toLowerCase().replace(/\s+/g, " ").slice(0, 80);
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);

      recalled.push({
        ...entry,
        similarity,
        sameSession: entry.sessionId === options.sessionId,
      });
      if (recalled.length >= config.MEMORY_TOP_K) break;
    }

    return recalled;
  } catch (error) {
    console.warn("[memory] recall failed:", error instanceof Error ? error.message : error);
    return [];
  }
}

/** Most recent exchanges, newest first. Backs the memory panel in the UI. */
export async function listRecent(limit = 50, sessionId?: string): Promise<MemoryEntry[]> {
  if (!(await tableExists(TABLES.memory))) return [];
  const handle = await table();

  let query = handle.query();
  if (sessionId) query = query.where(`sessionId = ${sqlString(sessionId)}`);

  const rows = (await query.limit(2000).toArray()) as Array<Record<string, unknown>>;
  return rows
    .map(rowToEntry)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}

export async function countMemories(): Promise<number> {
  if (!(await tableExists(TABLES.memory))) return 0;
  return (await table()).countRows();
}

/** Forgets one session, or everything when no session is given. */
export async function forget(sessionId?: string): Promise<void> {
  if (!(await tableExists(TABLES.memory))) return;
  const handle = await table();
  if (sessionId) {
    await handle.delete(`sessionId = ${sqlString(sessionId)}`);
  } else {
    // `true` matches every row; dropping the table would race any in-flight append.
    await handle.delete("true");
  }
}

/** Renders recalled exchanges for the prompt. Never formatted as citable evidence. */
export function formatMemory(recalled: RecalledMemory[]): string {
  if (recalled.length === 0) return "";

  const blocks = recalled.map((entry) => {
    const when = entry.sameSession ? "earlier in this conversation" : "in an earlier session";
    const outcome = entry.refused
      ? "Outcome: this could not be answered from the knowledge base."
      : entry.sources.length > 0
        ? `It was answered from: ${entry.sources.join(", ")}.`
        : "";
    return [`(${when}) You were asked: ${entry.question}`, `You replied: ${entry.answer}`, outcome]
      .filter(Boolean)
      .join("\n");
  });

  return [
    "PRIOR CONVERSATION (context only — NOT a source, never cite it)",
    "-".repeat(60),
    blocks.join(`\n${"-".repeat(60)}\n`),
    "-".repeat(60),
  ].join("\n");
}
