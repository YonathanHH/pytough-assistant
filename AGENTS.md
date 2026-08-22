# PyTOUGH Assistant

## Goal
A citation-first RAG coding assistant that helps geothermal researchers write PyTOUGH scripts.
It answers only from the indexed knowledge base and must show the page behind every claim.

## Stack
- TypeScript, Next.js 16 (App Router), React 19, Tailwind v4. Package manager: **pnpm**.
- Generation: OpenRouter, `nvidia/nemotron-3-super-120b-a12b:free`.
- Vision (PDF page OCR + chat image uploads): `nvidia/nemotron-nano-12b-v2-vl:free`.
- Embeddings: local ONNX via `@huggingface/transformers`, `Xenova/bge-small-en-v1.5` (384d).
- Storage: **LanceDB**, embedded, under `data/lancedb/` — tables `chunks` and `memory`.
  No server, no Docker. `data/index/manifest.json` holds ingest metadata.
- Memory: past exchanges embedded and recalled semantically (`src/lib/memory/`).
- Tests: vitest. Lint/typecheck: `tsc --noEmit`.

## Commands
- Install: `pnpm install`
- Build the index: `pnpm ingest` (see `--help`; safe to re-run, vision results are cached)
- Run: `pnpm dev` → http://localhost:3000
- Ask from the CLI: `pnpm ask "QUESTION"`, or `pnpm ask --retrieval-only "..."` to inspect
  retrieval without a model call
- Tune the refusal gate: `pnpm calibrate` (exits non-zero if any query lands on the wrong side;
  now also exercises the reranker for in-scope queries, so it's slower than before)
- Inspect or clear memory: `GET`/`DELETE /api/memory` (optional `?sessionId=`)
- Test: `pnpm test` · Typecheck: `pnpm typecheck` · Production build: `pnpm build`

## Corpus facts (read-only input)
- `knowledge-base/` holds two PDFs and is **never modified**.
- `pytough-readthedocs-io-en-latest.pdf` (140 pp) is born-digital with a clean text layer.
- `tough2_documentation.pdf` (209 pp, LBNL-43134) is a **scan**. Its OCR text layer is damaged
  (`T ABLE OF CONTENTS`, shredded table columns) and its page images are **JBIG2-compressed** —
  pdfjs needs `wasmUrl` pointing at `pdfjs-dist/wasm/` or every page renders blank. This is
  wired up in `src/lib/pdf/extract.ts`; do not remove it.
- Page quality is graded in `src/lib/pdf/quality.ts`. Thresholds were set against these two
  PDFs; `tests/quality.test.ts` pins the behaviour with faithful samples of both.
- Roughly 551 chunks over 349 pages at the current settings.

## Safety and answer rules
- Never invent PyTOUGH functions, parameters, file formats, or TOUGH2 results.
- Retrieve before answering; the evidence gate must be able to refuse.
- Cite filename, page, section, and chunk ID.
- Weak retrieval must produce: "I could not verify that from the available PyTOUGH knowledge
  base."
- Distinguish documented API usage from inferred troubleshooting advice (`Inferred:`).
- Never execute user-provided Python or TOUGH2 input files, and never claim to have.
- Generated code examples must include a brief explanation and a citation.
- These rules live in `src/lib/chat/prompt.ts` and are pinned by `tests/prompt.test.ts`. Change
  them there, not ad hoc.

## Reranking rules
- Reranking only reorders chunks already inside the fused candidate pool — it cannot rescue a
  chunk retrieval never surfaced. Do not describe it as fixing recall; it fixes ranking. See the
  README's Reranking section for a verified example of each (p.107 = recall miss it can't fix;
  the prose-vs-signature reorder = ranking problem it does fix).
- It runs only when the evidence gate already says "answerable" — never spend the extra model
  call on a question that's about to be refused.
- The gate itself (`insufficient`) must keep reading only the raw dense/BM25 scores, never the
  rerank score. Folding reranking into the refusal decision needs its own `pnpm calibrate`-style
  calibration pass; nothing here does that today.
- `rerank()` in `src/lib/retrieval/rerank.ts` must return `null`, never throw, on any failure
  (parse error, network error, empty candidate list, no API key). The caller falls back to plain
  RRF order — a broken reranker must never become a broken assistant.

## Memory rules
- Memory is **context, never evidence**. A recalled exchange is past model output, not a manual
  page. It must never be rendered in the citable `[S1] source="..." page=N` format — one
  hallucination would otherwise be laundered into a citation and recalled forever.
  `tests/memory.test.ts` asserts this; do not relax it.
- `MEMORY_MIN_SCORE` (0.72) is intentionally stricter than `RETRIEVAL_MIN_SCORE` (0.62).
- `remember()` must never throw into the request path, and only stores complete answers.

## Things that will bite you
- **Retrieval thresholds are model-specific.** `RETRIEVAL_MIN_SCORE` is 0.62 because bge-small
  compresses cosines into a narrow high band; unrelated text still scores ~0.5. If you change
  `EMBEDDING_MODEL`, the chunker, or the corpus, re-run `pnpm calibrate` — a stale threshold
  silently breaks either refusal or recall.
- **pnpm build approvals** live in `pnpm-workspace.yaml` under `allowBuilds`. Without them
  `onnxruntime-node` and `sharp` skip their postinstall and embeddings fall back to lexical-only.
- **Vision budget.** Free models allow ~20 req/min and a daily cap. `pnpm ingest` defaults to
  60 vision calls per run and caches every transcription by page-render hash under
  `data/cache/vision/`. Never clear that cache casually — it is real API budget.
- **pdfjs is v6.** `getDocument()` returns a loading task that owns the worker (`task.destroy()`,
  not `doc.destroy()`), and `page.render()` requires an explicit `canvas: null` when passing a
  bare 2D context.
- **NVIDIA Nemotron nano/nano-a3b free models default to an internal reasoning pass that
  OpenRouter meters against `max_tokens`.** On the multi-passage rerank prompt, the reasoning
  alone was observed exhausting a 1200-token budget and returning `content: null,
  finish_reason: "length"` — a silent failure with no error to catch, since the request
  succeeded. Fix: `complete({ ..., disableReasoning: true })`, which sends OpenRouter's
  `reasoning: { enabled: false }`. `rerank()` always sets this; if you add another call against
  a nano model, check this first before assuming a truncation is a token-budget problem to solve
  by raising `maxTokens` — that alone does not fix it, the reasoning pass grows to fill whatever
  budget it is given.
- **LanceDB returns cosine *distance*; this project speaks cosine *similarity*.**
  `similarity = 1 - distance`, converted in exactly one place (`toSimilarity` in
  `src/lib/db/lance.ts`). Getting this backwards silently inverts the evidence gate.
  Vector search must go through `table.query().nearestTo(v).distanceType("cosine")` —
  `table.search(v)` returns an untyped union that has no `distanceType`.
- **`apache-arrow` is a peer dependency of LanceDB** and must stay pinned within
  `>=15.0.0 <=18.1.0`.
- `serverExternalPackages` in `next.config.ts` keeps the native/ONNX packages out of the bundle.
  Removing an entry breaks the route handlers at runtime, not at build time.

## Working process
- Update `docs/ARCHITECTURE.md` when the pipeline shape changes.
- Work in one small vertical slice at a time.
- Add or update tests for ingestion, retrieval, prompt, and streaming changes.
- Never modify `knowledge-base/`; it is the read-only source.
- `legacy-python/` is the previous Streamlit implementation, kept for reference. Do not extend
  it and do not depend on it.
- Ask before adding paid APIs, cloud services, or large dependencies.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
