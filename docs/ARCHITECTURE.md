# PyTOUGH Assistant — Architecture

A citation-first RAG coding assistant for **PyTOUGH** (the Python library that drives the
**TOUGH2** geothermal reservoir simulator). It answers "how do I write this PyTOUGH script?"
questions from a knowledge base of two PDFs, and every claim it makes is traceable to a page.

- Stack: **TypeScript**, Next.js (App Router), React 19, Tailwind v4.
- Generation: **OpenRouter** — `nvidia/nemotron-3-super-120b-a12b:free`.
- Vision (PDF page OCR + user image uploads): **`nvidia/nemotron-nano-12b-v2-vl:free`**.
- Embeddings: **local**, in-process ONNX (`@huggingface/transformers`). No embedding API, no key.
- Storage: **LanceDB**, embedded — a directory of files, no server and no Docker.
- Memory: past exchanges are embedded and recalled semantically, across sessions and restarts.

---

## 1. Why this shape

Three constraints drove every decision.

**The corpus is two PDFs of very different quality.** `pytough-readthedocs-io-en-latest.pdf`
(140 pp) is a born-digital Sphinx export with a clean text layer. `tough2_documentation.pdf`
(209 pp, LBNL-43134) is a *scan* that was OCR'd years ago, and its text layer is visibly
damaged — real extracted text includes `T ABLE OF CONTENTS`, table rows split across columns,
and equations reduced to noise. A pipeline that trusts the text layer uniformly would silently
poison the index with garbage for a large part of the TOUGH2 manual. So ingestion **grades
every page** and re-reads the bad ones with a vision model.

**The free tier is a real budget.** OpenRouter's free models are rate-limited (roughly 20
req/min, plus a daily cap). Vision-OCR-ing all 349 pages in one run would exceed it. So the
vision pass is *selective* (only pages that fail the quality gate), *budgeted*
(`--vision-budget`), *cached on disk* (keyed by page-render hash), and *resumable* — you can
ingest across several days and each run only does new work.

**Answers must never invent an API.** PyTOUGH has a large surface (`t2grid`, `t2data`,
`mulgrid`, `t2listing`, ...) and a model that hallucinates a method name wastes a researcher's
afternoon. So retrieval runs *before* generation, the prompt is citation-first, and there is an
explicit refusal path when the evidence is too weak.

## 2. System diagram

```
knowledge-base/*.pdf
        |
        |  pnpm ingest                                 +- OpenRouter --------------+
        v                                              |  nemotron-nano-12b-v2-vl  |
+------------------------------------------+           |  (vision, free)           |
| INGEST (Node CLI, scripts/ingest.ts)     |           +----------+----------------+
|                                          |                      |
|  1. extract   pdfjs-dist -> text/page ---+--+                   |
|  2. grade     quality heuristics         |  |  page fails gate  |
|  3. re-read   render page -> PNG --------+--+------------------>|
|               (@napi-rs/canvas)          |<-- clean markdown ---+
|  4. chunk     heading/paragraph aware    |     (cached in data/cache/vision/)
|  5. embed     bge-small-en-v1.5, local   |
|  6. persist   ---------------------------+-> LanceDB `chunks` table
+------------------------------------------+     + data/index/manifest.json

                      +-------------------------------------+
   browser  --------> | POST /api/chat  (Route Handler)     |
   (React, streaming) |                                     |
                      |  a. embed query (cached, local)     |
                      |  b. hybrid retrieve  ---------------+--> LanceDB `chunks`
                      |       BM25 + cosine -> RRF -> gate  |
                      |  c. recall memory    ---------------+--> LanceDB `memory`
                      |  d. citation-first prompt           |
                      |  e. stream --------------------------> nemotron-3-super-120b (free)
                      |  f. NDJSON: sources, deltas, done   |     or nemotron-nano-vl
                      |  g. remember the exchange ----------+--> LanceDB `memory`
                      +-------------------------------------+
```

## 3. Ingestion

### 3.1 Extract — `src/lib/pdf/extract.ts`

`pdfjs-dist` in Node, one `TextContent` per page. Items are re-joined using their transform
matrices so that column gaps become spaces and line breaks become newlines, rather than the
naive `items.map(i => i.str).join(' ')` that destroys code indentation.

The scan's page images are **JBIG2-compressed**, and pdfjs decodes JBIG2 in WebAssembly. Without
`wasmUrl` pointing at the installed `pdfjs-dist/wasm/`, every scanned page renders blank — which
would have fed the vision model white rectangles and produced confident nonsense.

### 3.2 Grade — `src/lib/pdf/quality.ts`

Each page gets a verdict from cheap signals, no model call:

| signal | meaning |
| --- | --- |
| `charCount < 200` | probably an image/figure page with no real text layer |
| `spaceRatio > 0.32` | OCR letter-spacing damage (`T ABLE OF CONTENTS`) |
| `shortTokenRatio > 0.42` | text shredded into 1-2 character fragments |
| `nonWordRatio > 0.25` | high symbol/noise density |
| `hasImages && charCount < 600` | a figure or a table rendered as an image |

Verdict is `good` (use the text layer), `suspect` (use vision if budget allows) or `bad` (use
vision; if no budget is left, keep the text but tag the chunk `degraded: true` so the UI can
warn).

### 3.3 Re-read with vision — `src/lib/ingest/vision-ocr.ts`

The page is rendered at 2x scale to a PNG (`@napi-rs/canvas`) and sent to the VL model with a
transcription prompt: reproduce the page as Markdown, preserve tables and equations, describe
figures in one line, and do **not** summarize. The response is cached at
`data/cache/vision/<sha256>.md`, so re-ingesting is free and the daily budget is never spent
twice on the same page.

### 3.4 Chunk — `src/lib/ingest/chunker.ts`

Structure-aware rather than fixed-width. Splits on detected headings, keeps fenced code blocks
and PyTOUGH API signatures intact, targets ~1100 characters with ~180 characters of overlap,
and never emits a chunk under 80 characters. Every chunk carries
`{ id, source, page, section, text, degraded }` — the page number is what makes a citation
verifiable against the original PDF.

### 3.5 Embed and persist — `src/lib/retrieval/`

`bge-small-en-v1.5` (384-dim) runs locally through ONNX Runtime; the model downloads once
(~35 MB) and is cached by `@huggingface/transformers`. Vectors are L2-normalised and written to
the LanceDB `chunks` table with `mode: "overwrite"`, so a failed ingest cannot leave a
half-written corpus for the app to serve. The manifest stays a plain JSON file — it is metadata,
not vectors. If the embedder cannot load, ingest still completes and the app runs **BM25-only**
rather than failing.

## 4. Retrieval — `src/lib/retrieval/search.ts`

Hybrid, because the two halves fail in opposite directions. Dense cosine handles *"how do I read
simulation output over time"*; BM25 handles *"`t2listing.history`"*, where an exact identifier
must win and an embedding would happily return a paraphrase. Results are merged with
**Reciprocal Rank Fusion** (`k = 60`), which needs no score calibration between the two scales.

The two retrievers are independent, so they run concurrently — serialising them would add the
slower to the faster for nothing.

The fused list is then **gated**: if the best dense score is below `RETRIEVAL_MIN_SCORE` and
BM25 also found no strong lexical hit, the API reports `insufficient_evidence` and the
generation model is never called. Refusing costs nothing; a confident wrong answer costs a
researcher a day. The threshold is measured, not guessed — see `pnpm calibrate`. The gate reads
only the raw dense/BM25 scores, deliberately never the reranker below — it is calibrated against
those two numbers, and folding a third, differently-calibrated model into a refusal decision
would need its own calibration pass.

### 4.1 Reranking — `src/lib/retrieval/rerank.ts`

RRF ranks by retrieval *agreement*, not by whether a passage actually contains the answer. Both
retrievers can equally favour the prose describing an API and the page holding the API's real
signature — a paragraph explaining `history()` and the line `history(selection, short=True,
start_datetime=None)` are both "about `history()`" to a fusion score. Once a question clears the
gate, the top `RERANK_CANDIDATES` fused chunks are sent to an LLM (`OPENROUTER_RERANK_MODEL`, a
fast free model) that reads the actual question against each chunk and scores it 0-5; that score,
not the fusion rank, decides the final `RETRIEVAL_TOP_K`.

**Reranking fixes ranking, not recall.** It can only reorder chunks retrieval already put in the
pool — it has no way to promote a chunk that never made it in. Verified on this corpus: for a
listing-file time-series question, the chunk holding the actual signature sits at dense rank ~54
and lexical rank ~24, outside any candidate window short of ~60 — a **recall** failure, and
reranking is not built for that. What it does fix, verified on the same corpus: a tangentially
related page that had out-ranked a more substantive one by raw fusion score was correctly
demoted from rank 1 to rank 3 (scored 1/5) while the better page moved to rank 1 (scored 5/5).

Reranking runs only after the gate says "answerable" — spending the extra model call on a
question about to be refused would be wasted — which means it sits in the critical path before
the `sources` event, adding roughly 3-5 seconds before the citation panel renders. `RERANK_ENABLED=0`
trades that latency back for plain RRF order.

One integration detail worth stating: NVIDIA's free nano/nano-a3b models default to an internal
reasoning pass that OpenRouter meters against `max_tokens`. On the full multi-passage rerank
prompt this was observed consuming the entire token budget on reasoning alone, returning
`content: null` with no exception thrown — a silent failure, not a crash. `rerank()` always sends
`disableReasoning: true` (OpenRouter's `reasoning: { enabled: false }`) to prevent it. On any
other failure — a parse error, a hallucinated id, a network error — `rerank()` returns `null` and
`search.ts` falls back to the pre-rerank RRF order; a broken reranker must never become a broken
assistant.

## 5. Generation — `src/lib/chat/`

The system prompt (`prompt.ts`) is the safety layer:

- answer **only** from the supplied evidence blocks;
- cite inline as `[S1]`, `[S2]` — each maps to a real source and page;
- every code example must be runnable PyTOUGH and carry a citation;
- mark anything inferred as inferred, and refuse when the evidence does not cover the question;
- never execute, or claim to have executed, user code or a TOUGH2 model;
- prior conversation is context, never a source.

`answer.ts` streams **NDJSON** over a single response: one `sources` event first (so the UI can
render the citation panel before the first token), then `delta` events, then `done`. Sources-first
also means a refusal still shows what *was* retrieved, so the user can judge it for themselves.

**Model routing.** A turn containing an image attachment goes to
`nemotron-nano-12b-v2-vl:free`; everything else goes to `nemotron-3-super-120b-a12b:free`. Both
are OpenAI-compatible chat completions, so `openrouter.ts` is one client with a model parameter.

## 6. Conversation memory — `src/lib/memory/`

Every completed exchange is embedded and appended to the LanceDB `memory` table. When a later
question resembles an earlier one, that exchange is recalled and shown to the model as context.
This is the one part of the system that survives a restart: the transcript lives in browser
memory and dies on reload, whereas what you worked out last week does not.

**Memory is context, never evidence.** A recalled answer is past model output, not a page of a
manual. Rendering it in the citable `[S1] source="…" page=N` format would let one hallucination
be laundered into a citation, then recalled and re-cited forever. So recall is rendered under a
`PRIOR CONVERSATION (context only — NOT a source, never cite it)` header, the system prompt says
the evidence wins on conflict, and `tests/memory.test.ts` asserts the block can never match the
evidence format.

Two deliberate asymmetries:

- **The recall gate (0.72) is stricter than the evidence gate (0.62).** A loosely-related past
  exchange is not neutral — it spends context and tempts the model to repeat an old answer
  instead of reading the fresh evidence.
- **Refusals are remembered too**, but never crowd out a real answer. "We established the manual
  does not cover this" is worth surfacing once; three of them are noise.

Recall is keyed on the *question* embedding, not the answer, because what a future question
resembles is the earlier question. Writing never throws into the request path — failing to record
memory must not fail an answer the user already has. Only complete answers are stored: an aborted
stream is a partial thought, and recalling half a code sample later is worse than recalling
nothing.

The UI shows what was recalled (`MemoryNote`), because an answer that leans on memory is not
reproducible from the visible transcript alone.

## 7. Why LanceDB, and why only now

The first version of this store was a packed `Float32Array` and a brute-force cosine loop, which
at 551 chunks is genuinely faster than a database — about 2 ms, with no network hop. That is
still true, and it is not why LanceDB is here.

Memory is why. It grows without bound and is written **one row at a time from a request
handler**. Appending to a packed binary file from concurrent requests means rewriting the whole
file under a lock; that is a database, just a worse one. Once memory needed one, the corpus moved
too, to keep a single storage layer instead of two.

What did *not* move: **BM25 stays hand-rolled**, even though LanceDB ships full-text search. This
project's tokenizer splits `t2listing.history` into `t2listing.history`, `t2listing` and
`history` so an exact-identifier query wins outright, and a stock analyzer does not. That is the
main reason lexical retrieval exists here, so it is worth keeping the chunk text in memory to
preserve — built lazily on first lexical search, so a process that only writes memory never pays
for it.

One API detail worth stating once: **LanceDB returns cosine *distance*; every threshold in this
project is cosine *similarity*; `similarity = 1 - distance`.** Confusing them silently inverts
the evidence gate. The conversion lives in exactly one function, `toSimilarity`.

## 8. Startup and hot-path cost — `src/instrumentation.ts`

Three things are expensive on first use: the ONNX embedding session (~1.9 s), the LanceDB
connection, and the BM25 scan. Paying them inside the first request makes the first question of
the day look like a hang, because nothing has streamed yet and the UI has nothing to show. They
are warmed at server boot instead, where a couple of seconds is invisible. It is best-effort: a
cold start that fails to warm up still serves requests, just slowly once.

Two smaller wins alongside it. Query embeddings are memoised in a 256-entry LRU — retrieval,
recall and `remember` all embed the same question, so most turns hit it rather than running three
forward passes. And OpenRouter requests go through a keep-alive `undici` pool: invisible on one
chat turn, very much not invisible across a 200-page vision-OCR ingest where every page otherwise
pays a fresh TCP and TLS handshake.

## 9. What is deliberately not here

- **No LangChain.** The chain is retrieve, format, stream. Framework indirection would be more
  code to read than the pipeline it wraps.
- **No reranking — yet.** A cross-encoder over the top 30 candidates is the biggest accuracy win
  left on the table (see the known gap in the README). It costs another local model, so it is a
  decision to take deliberately rather than a default to slip in.
- **No auth, no server-side transcript.** This is a local research tool. Memory persists; the
  conversation does not.
- **No code execution.** The assistant writes PyTOUGH scripts; the researcher runs them.
  Auto-running simulator input is both a safety and a correctness hazard.

## 10. Layout

```
scripts/                     ingest, ask, calibrate CLIs
src/instrumentation.ts       boot-time warm-up
src/app/                     App Router - page, /api/chat, /api/health, /api/memory
src/components/              chat UI (composer, message, citations, memory note)
src/lib/db/lance.ts          LanceDB connection, schemas, distance conversion
src/lib/pdf/                 extract, quality, render
src/lib/ingest/              pipeline, chunker, vision-ocr
src/lib/retrieval/           embeddings, bm25, store, search, reranking
src/lib/memory/              conversation memory
src/lib/chat/                prompt, answer
src/lib/openrouter.ts        streaming + vision client, keep-alive pool
src/lib/config.ts            env + model config (zod-validated)
data/                        git-ignored: lancedb/, index/manifest.json, cache/vision/
knowledge-base/              read-only source PDFs
legacy-python/               the previous Streamlit/Ollama implementation
```
