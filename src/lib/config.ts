import path from "node:path";
import { z } from "zod";

/**
 * Central, zod-validated configuration.
 *
 * Everything is overridable through the environment so the same code runs from the
 * ingest CLI and from the Next route handlers. Defaults are chosen so that a fresh
 * clone with only `OPENROUTER_API_KEY` set works end to end.
 */

const numeric = (fallback: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === "" ? fallback : Number(v)))
    .pipe(z.number().finite());

const EnvSchema = z.object({
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_BASE_URL: z.string().default("https://openrouter.ai/api/v1"),

  /** Text generation. Free tier, 262k context. */
  OPENROUTER_CHAT_MODEL: z.string().default("nvidia/nemotron-3-super-120b-a12b:free"),
  /** Vision: PDF page OCR during ingest, and user image uploads in chat. Free tier. */
  OPENROUTER_VISION_MODEL: z.string().default("nvidia/nemotron-nano-12b-v2-vl:free"),

  /** Sent as OpenRouter attribution headers; harmless if left at the defaults. */
  OPENROUTER_SITE_URL: z.string().default("http://localhost:3000"),
  OPENROUTER_APP_NAME: z.string().default("PyTOUGH Assistant"),

  /** Local ONNX sentence embedder. 384 dimensions, ~35 MB, downloaded once. */
  EMBEDDING_MODEL: z.string().default("Xenova/bge-small-en-v1.5"),

  KNOWLEDGE_BASE_DIR: z.string().default("knowledge-base"),
  DATA_DIR: z.string().default("data"),

  /** How many fused chunks are handed to the generator. */
  RETRIEVAL_TOP_K: numeric(8),
  /**
   * Cosine floor below which dense retrieval is considered to have found nothing.
   *
   * Calibrated with `pnpm calibrate` against this corpus: 15 in-scope PyTOUGH/TOUGH2
   * questions score 0.657-0.788, while 10 deliberately off-topic ones score
   * 0.428-0.591. 0.62 sits in that gap. The absolute value is model-specific —
   * bge-small compresses cosines into a narrow high band, so a "sounds low" 0.62 is
   * not the same as 0.62 from another embedder. Re-run `pnpm calibrate` after
   * changing EMBEDDING_MODEL.
   */
  RETRIEVAL_MIN_SCORE: numeric(0.62),
  /** How many candidates each retriever contributes before fusion. */
  RETRIEVAL_CANDIDATES: numeric(30),

  /**
   * LLM reranking of the fused candidates before the top K is cut.
   *
   * RRF ranks by retrieval agreement, not by whether a passage actually contains the
   * answer — it can rank the prose *around* an API signature above the signature
   * itself, because both retrievers like the surrounding paragraph just as much. A
   * verified case on this corpus: asked how to pull a per-block time series from a
   * listing file, retrieval ranked general `history()` discussion above p.107, which
   * holds the real `history(selection, short=True, start_datetime=None)` signature —
   * so the generated code called `history()` with no arguments. Reranking re-scores
   * the top RETRIEVAL_CANDIDATES with a model reading the actual question, not just
   * embedding proximity.
   */
  /** On by default — set to "0" to fall back to plain RRF ranking. */
  RERANK_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== "0" && v !== "false"),
  /** Fast free model. Reranking must not become the slow part of every question. */
  OPENROUTER_RERANK_MODEL: z.string().default("nvidia/nemotron-3-nano-30b-a3b:free"),
  /** How many fused candidates are sent to the reranker. */
  RERANK_CANDIDATES: numeric(16),

  /** How many past exchanges are recalled from memory and shown as context. */
  MEMORY_TOP_K: numeric(3),
  /**
   * Cosine floor for recalling a past exchange. Deliberately stricter than
   * RETRIEVAL_MIN_SCORE: loosely-related history is a distraction that costs context
   * and invites the model to repeat an old answer instead of reading the evidence.
   */
  MEMORY_MIN_SCORE: numeric(0.72),
  /** Set to "0" to disable conversation memory entirely. */
  MEMORY_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== "0" && v !== "false"),

  /** Chunking targets, in characters. */
  CHUNK_TARGET_CHARS: numeric(1100),
  CHUNK_OVERLAP_CHARS: numeric(180),
  CHUNK_MIN_CHARS: numeric(80),

  /** Max generated tokens per answer. */
  MAX_OUTPUT_TOKENS: numeric(2400),
  GENERATION_TEMPERATURE: numeric(0.2),
});

export type AppConfig = ReturnType<typeof loadConfig>;

let cached: ReturnType<typeof build> | null = null;

function build() {
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration — ${issues}`);
  }
  const env = parsed.data;
  const root = process.cwd();
  // `turbopackIgnore` because these directories are resolved from the environment at
  // run time, not bundled. Without it Turbopack cannot statically scope the path and
  // conservatively traces the entire project into the server output.
  const dataDir = path.resolve(/* turbopackIgnore: true */ root, env.DATA_DIR);

  return {
    ...env,
    root,
    dataDir,
    knowledgeBaseDir: path.resolve(/* turbopackIgnore: true */ root, env.KNOWLEDGE_BASE_DIR),
    indexDir: path.join(dataDir, "index"),
    /** LanceDB storage directory: one subdirectory per table. */
    lanceDir: path.join(dataDir, "lancedb"),
    visionCacheDir: path.join(dataDir, "cache", "vision"),
    chunksPath: path.join(dataDir, "index", "chunks.json"),
    vectorsPath: path.join(dataDir, "index", "vectors.bin"),
    manifestPath: path.join(dataDir, "index", "manifest.json"),
  };
}

export function loadConfig() {
  cached ??= build();
  return cached;
}

/** Test seam: forget the memoised config after mutating process.env. */
export function resetConfigCache() {
  cached = null;
}

export function requireApiKey(config: { OPENROUTER_API_KEY?: string }): string {
  const key = config.OPENROUTER_API_KEY?.trim();
  if (!key) {
    throw new Error(
      "OPENROUTER_API_KEY is not set. Copy .env.example to .env and add a key from https://openrouter.ai/keys",
    );
  }
  return key;
}
