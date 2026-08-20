/**
 * Server boot hook (Next.js `instrumentation`).
 *
 * Three things are expensive on first use and cheap to do ahead of time:
 *
 *   1. the ONNX embedding session — 1-3 s of model load and a first forward pass,
 *   2. the LanceDB connection and the corpus table handle,
 *   3. the BM25 index, which is built from a full scan of the chunk text.
 *
 * Paying all of that inside the first request makes the first question of the day look
 * like a hang: nothing has streamed yet, so the UI has nothing to show. Doing it at
 * boot moves the cost to `pnpm dev` startup, where a few seconds is invisible.
 *
 * Everything here is best-effort. A cold start that fails to warm up must still serve
 * requests — it will just be slow once.
 */
export async function register() {
  // Only the Node.js runtime can load native ONNX and LanceDB bindings.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  const started = Date.now();

  const [{ warmUp }, { loadIndex }] = await Promise.all([
    import("./lib/retrieval/embeddings"),
    import("./lib/retrieval/store"),
  ]);

  const results = await Promise.allSettled([
    warmUp(),
    (async () => {
      const index = await loadIndex();
      // Touch the lexical path so the BM25 scan happens now, not on the first question.
      await index.searchLexical("pytough", 1);
      return index.chunkCount;
    })(),
  ]);

  const [embedder, index] = results;
  const parts: string[] = [];

  if (embedder.status === "fulfilled" && embedder.value) parts.push("embedder ready");
  else parts.push("embedder unavailable (lexical-only retrieval)");

  if (index.status === "fulfilled") parts.push(`index ready (${index.value} chunks)`);
  else parts.push("no index yet — run `pnpm ingest`");

  console.log(`[warmup] ${parts.join(", ")} in ${Date.now() - started}ms`);
}
