import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../config";
import {
  TABLES,
  VECTOR_DIM,
  chunkSchema,
  db,
  openTable,
  tableExists,
  toSimilarity,
} from "../db/lance";
import type { Chunk, IndexManifest } from "../types";
import { type Bm25Index, buildBm25 } from "./bm25";

/**
 * The corpus index: vectors in LanceDB, manifest as JSON.
 *
 * Dense search is delegated to LanceDB so it stays sub-linear as the corpus grows.
 * BM25 is deliberately *not* delegated, even though LanceDB ships full-text search:
 * this project's tokenizer splits `t2listing.history` into `t2listing.history`,
 * `t2listing` and `history` so an exact-identifier query wins, and a stock analyzer
 * does not. That behaviour is pinned by tests and is the main reason lexical search
 * is here at all, so it is worth loading the chunk text to keep it.
 *
 * BM25 is built lazily on first lexical search and cached per index version, so a cold
 * process that only writes memory never pays for it.
 */

export interface LoadedIndex {
  manifest: IndexManifest;
  chunkCount: number;
  hasVectors: boolean;
  /** Dense search. Returns `[]` when the index was built without embeddings. */
  searchDense: (
    vector: Float32Array,
    limit: number,
  ) => Promise<Array<{ chunk: Chunk; similarity: number }>>;
  /** Lexical search. Builds the BM25 index on first use. */
  searchLexical: (query: string, limit: number) => Promise<Array<{ chunk: Chunk; score: number }>>;
  /** Chunk lookup by id, used to resolve fused results. */
  getChunk: (id: string) => Chunk | undefined;
}

export class IndexMissingError extends Error {
  constructor() {
    super("No index found. Build one with `pnpm ingest` before asking questions.");
    this.name = "IndexMissingError";
  }
}

/** The corpus materialised in memory for lexical search. */
interface Corpus {
  chunks: Chunk[];
  bm25: Bm25Index;
  byId: Map<string, Chunk>;
}

interface ChunkRow extends Record<string, unknown> {
  id: string;
  source: string;
  page: number;
  section: string;
  text: string;
  method: string;
  degraded: boolean;
  chars: number;
  vector?: number[];
}

function toChunk(row: Record<string, unknown>): Chunk {
  return {
    id: String(row.id ?? ""),
    source: String(row.source ?? ""),
    page: Number(row.page ?? 0),
    section: String(row.section ?? ""),
    text: String(row.text ?? ""),
    method: (row.method === "vision-ocr" ? "vision-ocr" : "text-layer") as Chunk["method"],
    degraded: Boolean(row.degraded),
    chars: Number(row.chars ?? 0),
  };
}

export async function writeIndex(
  chunks: Chunk[],
  vectors: Float32Array[] | null,
  manifest: IndexManifest,
): Promise<void> {
  const config = loadConfig();
  await fs.mkdir(config.indexDir, { recursive: true });
  await fs.writeFile(config.manifestPath, JSON.stringify(manifest, null, 2), "utf8");

  const connected = await db();
  if (chunks.length === 0) {
    await connected.dropTable(TABLES.chunks).catch(() => {});
    return;
  }

  // A zero vector when embeddings are unavailable: the column has to be present and
  // fixed-width for Arrow, and dense search is skipped anyway via manifest.embeddingDim.
  const zero = new Array<number>(VECTOR_DIM).fill(0);
  const rows: ChunkRow[] = chunks.map((chunk, i) => ({
    id: chunk.id,
    source: chunk.source,
    page: chunk.page,
    section: chunk.section,
    text: chunk.text,
    method: chunk.method,
    degraded: chunk.degraded,
    chars: chunk.chars,
    vector: vectors?.[i] ? Array.from(vectors[i]!) : zero,
  }));

  // `overwrite` replaces the table atomically, so a failed ingest cannot leave a
  // half-written corpus behind for the app to serve.
  await connected.createTable(TABLES.chunks, rows, {
    mode: "overwrite",
    schema: chunkSchema(),
  });
}

let cache: { key: string; index: Promise<LoadedIndex> } | null = null;

export async function loadIndex(): Promise<LoadedIndex> {
  const config = loadConfig();

  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(config.manifestPath);
  } catch {
    throw new IndexMissingError();
  }
  if (!(await tableExists(TABLES.chunks))) throw new IndexMissingError();

  const key = `${stat.mtimeMs}:${stat.size}`;
  if (cache?.key === key) return cache.index;

  const index = build(config.manifestPath);
  cache = { key, index };
  return index;
}

async function build(manifestPath: string): Promise<LoadedIndex> {
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as IndexManifest;
  const table = await openTable(TABLES.chunks, chunkSchema());
  const hasVectors = manifest.embeddingDim > 0;

  // Lazily materialised, and only for the paths that need them.
  let corpus: Corpus | null = null;
  let corpusPromise: Promise<Corpus> | null = null;

  const loadCorpus = async (): Promise<Corpus> => {
    corpusPromise ??= (async () => {
      // Project away the vector column: it is a third of the bytes and BM25 has no
      // use for it.
      const rows = (await table
        .query()
        .select(["id", "source", "page", "section", "text", "method", "degraded", "chars"])
        .toArray()) as Array<Record<string, unknown>>;

      const chunks = rows.map(toChunk);
      return {
        chunks,
        // Concatenating the heading gives the lexical retriever the section's terms too.
        bm25: buildBm25(chunks.map((c) => `${c.section}\n${c.text}`)),
        byId: new Map(chunks.map((c) => [c.id, c])),
      };
    })();
    corpus = await corpusPromise;
    return corpus;
  };

  return {
    manifest,
    chunkCount: manifest.chunkCount,
    hasVectors,

    async searchDense(vector, limit) {
      if (!hasVectors) return [];
      const rows = (await table
        .query()
        .nearestTo(Array.from(vector))
        .distanceType("cosine")
        .limit(limit)
        .toArray()) as Array<Record<string, unknown>>;

      return rows.map((row) => ({
        chunk: toChunk(row),
        similarity: toSimilarity(row._distance as number | undefined),
      }));
    },

    async searchLexical(query, limit) {
      const loaded = await loadCorpus();
      return loaded.bm25.search(query, limit).flatMap(({ index, score }) => {
        const chunk = loaded.chunks[index];
        return chunk ? [{ chunk, score }] : [];
      });
    },

    getChunk(id) {
      return corpus?.byId.get(id);
    },
  };
}

export function clearIndexCache(): void {
  cache = null;
}

export async function indexExists(): Promise<boolean> {
  try {
    await fs.access(loadConfig().manifestPath);
    return await tableExists(TABLES.chunks);
  } catch {
    return false;
  }
}

export async function listKnowledgeBasePdfs(): Promise<string[]> {
  const dir = loadConfig().knowledgeBaseDir;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith(".pdf"))
    .map((e) => path.join(dir, e.name))
    .sort();
}
