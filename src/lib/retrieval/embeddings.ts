import { loadConfig } from "../config";

/**
 * Local sentence embeddings via ONNX Runtime — no embedding API, no key, no network
 * after the first run (the model is cached under node_modules/@huggingface).
 *
 * `bge-small-en-v1.5` is 384-dimensional and ~35 MB quantised. It also expects an
 * asymmetric prompt: queries get a short instruction prefix, passages do not. Skipping
 * that prefix measurably degrades recall, so `embedQuery` and `embedPassages` are
 * separate functions rather than one `embed`.
 */

const QUERY_PREFIX = "Represent this sentence for searching relevant passages: ";

type FeatureExtractor = (
  texts: string[],
  options: { pooling: "mean" | "cls"; normalize: boolean },
) => Promise<{ tolist: () => number[][] }>;

let extractorPromise: Promise<FeatureExtractor | null> | null = null;

/**
 * Loads the embedder once per process.
 *
 * Returns `null` rather than throwing if the model cannot be loaded (offline first
 * run, missing native binary). Callers degrade to BM25-only retrieval — a keyword-only
 * assistant is worse, but a dead assistant is worse still.
 */
export async function getExtractor(): Promise<FeatureExtractor | null> {
  extractorPromise ??= (async () => {
    try {
      const { pipeline, env } = await import("@huggingface/transformers");
      env.allowLocalModels = false;
      const pipe = await pipeline("feature-extraction", loadConfig().EMBEDDING_MODEL, {
        dtype: "q8",
      });
      return pipe as unknown as FeatureExtractor;
    } catch (error) {
      console.warn(
        `[embeddings] could not load ${loadConfig().EMBEDDING_MODEL}; falling back to lexical-only retrieval.`,
        error instanceof Error ? error.message : error,
      );
      return null;
    }
  })();
  return extractorPromise;
}

/**
 * Loads the model ahead of the first request.
 *
 * Without this the first question of the day pays 1-3 seconds of ONNX session startup
 * before retrieval even begins, which reads as a hang because nothing has streamed
 * yet — the UI cannot show "Searching the manuals…" until the request is underway.
 * Called from `instrumentation.ts` at server boot.
 */
export async function warmUp(): Promise<boolean> {
  const extractor = await getExtractor();
  if (!extractor) return false;
  // One real inference: constructing the session is lazy, and the first forward pass
  // is where the weights actually get paged in.
  await embedQuery("warm up");
  return true;
}

export async function embeddingsAvailable(): Promise<boolean> {
  return (await getExtractor()) !== null;
}

/** Embeds passages in batches. Returns `null` when the embedder is unavailable. */
export async function embedPassages(
  texts: string[],
  options: { batchSize?: number; onProgress?: (done: number, total: number) => void } = {},
): Promise<Float32Array[] | null> {
  const extractor = await getExtractor();
  if (!extractor) return null;

  const batchSize = options.batchSize ?? 16;
  const out: Float32Array[] = [];

  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize).map(truncate);
    const result = await extractor(batch, { pooling: "mean", normalize: true });
    for (const row of result.tolist()) out.push(Float32Array.from(row));
    options.onProgress?.(Math.min(i + batchSize, texts.length), texts.length);
  }
  return out;
}

/**
 * Query embeddings, memoised.
 *
 * The same string gets embedded repeatedly in normal use: retrieval and memory recall
 * both embed the question, `remember` embeds it again to store the exchange, and users
 * re-ask and rephrase. Each miss is a full ONNX forward pass, so a small LRU removes
 * most of them for a few hundred KB.
 */
const QUERY_CACHE_MAX = 256;
const queryCache = new Map<string, Float32Array>();

export async function embedQuery(text: string): Promise<Float32Array | null> {
  const key = text.trim().toLowerCase();

  const cached = queryCache.get(key);
  if (cached) {
    // Re-insert so the Map's insertion order doubles as LRU recency.
    queryCache.delete(key);
    queryCache.set(key, cached);
    return cached;
  }

  const extractor = await getExtractor();
  if (!extractor) return null;

  const result = await extractor([QUERY_PREFIX + truncate(text)], {
    pooling: "mean",
    normalize: true,
  });
  const row = result.tolist()[0];
  if (!row) return null;

  const vector = Float32Array.from(row);
  queryCache.set(key, vector);
  if (queryCache.size > QUERY_CACHE_MAX) {
    // Oldest insertion is the least recently used.
    const oldest = queryCache.keys().next().value;
    if (oldest !== undefined) queryCache.delete(oldest);
  }
  return vector;
}

export function clearQueryCache(): void {
  queryCache.clear();
}

/**
 * The model's context is 512 tokens; anything past roughly 2000 characters is silently
 * dropped anyway. Truncating here keeps that explicit and avoids a tokeniser warning
 * on every batch.
 */
function truncate(text: string): string {
  return text.length > 2000 ? text.slice(0, 2000) : text;
}

/** Both vectors are L2-normalised at embed time, so the dot product *is* cosine. */
export function cosine(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) sum += a[i]! * b[i]!;
  return sum;
}
