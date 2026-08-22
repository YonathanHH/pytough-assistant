# PyTOUGH Assistant

A citation-first coding assistant for **PyTOUGH** — the Python library that builds, runs, and
post-processes models for the **TOUGH2** geothermal reservoir simulator.

Ask it how to write a script. It retrieves from the PyTOUGH documentation and the TOUGH2 user
guide *before* answering, cites the exact PDF page behind every claim, and says
`I could not verify that from the available PyTOUGH knowledge base.` when the manuals do not
cover your question — instead of inventing a method name that costs you an afternoon.

TypeScript throughout. Generation runs on **OpenRouter free models**; retrieval, embeddings and
memory all run on your machine, in an embedded LanceDB.

```bash
pnpm install
cp .env.example .env      # then paste your OpenRouter key
pnpm ingest
pnpm dev                  # http://localhost:3000
```

---

## What it does

- **Hybrid retrieval, LLM-reranked.** Local vector search (`bge-small-en-v1.5`, ONNX, in-process)
  fused with BM25 so that both *"how do I read simulation output over time"* and
  *"`t2listing.history`"* find the right page, then an LLM reorders the top candidates by
  whether they actually answer the question — see [Reranking](#reranking).
- **Vision OCR for the scanned manual.** `tough2_documentation.pdf` is a scan whose OCR text
  layer is visibly damaged. Ingestion grades every page and re-reads the bad ones with a free
  vision model, caching each transcription so budget is never spent twice.
- **Verifiable answers.** Inline `[S1]` markers are clickable and map to a real source and page
  number; the retrieved text is one click away in the Sources panel.
- **An honest refusal path.** Retrieval is gated, and the gate is
  [calibrated against real queries](#calibrating-the-refusal-gate), not guessed.
- **Memory that persists.** Past exchanges are embedded into LanceDB and recalled when a later
  question resembles one you already asked — across sessions and across restarts. See
  [Memory](#memory).
- **Image input.** Paste or drop a plot, a traceback, or a screenshot of an input deck and ask
  about it; that turn is routed to the vision model.

## Models

| role | model | cost |
| --- | --- | --- |
| answer generation | `nvidia/nemotron-3-super-120b-a12b:free` | free (262k context) |
| vision — page OCR and image uploads | `nvidia/nemotron-nano-12b-v2-vl:free` | free (128k context) |
| embeddings | `Xenova/bge-small-en-v1.5` | free, runs locally, no API |

Free OpenRouter models are rate-limited to roughly 20 requests/minute plus a daily cap, which
is why the vision pass is budgeted and cached. Swap any of these in `.env`.

> **Note on MiMo 2.5:** it was the original pick for vision, but `xiaomi/mimo-v2.5` has no
> `:free` variant on OpenRouter ($0.14/M input). `nemotron-nano-12b-v2-vl:free` is used
> instead — it is NVIDIA's document-focused VL model and free. Other free vision options are
> listed in `.env.example`.

## Setup

Requires Node 20.11+ and pnpm.

```bash
pnpm install
```

Get a key from [openrouter.ai/keys](https://openrouter.ai/keys) — the configured models are
free tier, so no credit is needed — then:

```bash
cp .env.example .env
```

and paste it as `OPENROUTER_API_KEY`. Nothing else in `.env` needs changing.

## Building the index

```bash
pnpm ingest
```

Reads every PDF in `knowledge-base/`, grades each page, re-reads damaged pages with the vision
model, chunks, embeds, and writes `data/index/`. Roughly two minutes for the 349 pages in this
repo, plus vision time.

**Safe to re-run.** Vision transcriptions are cached by page-render hash, so a second run costs
no API calls for pages already read. That is the intended way to work through the scanned
manual within free-tier limits: raise the budget across a few runs.

```bash
pnpm ingest --vision-budget 200     # spend more vision calls this run (default 60)
pnpm ingest --include-suspect       # also re-read borderline pages, not just bad ones
pnpm ingest --vision-budget 0       # text layer only, no API calls at all
pnpm ingest --max-pages 10          # smoke test
pnpm ingest --file tough2           # one document
pnpm ingest --help
```

Pages that fail the quality gate with no budget left are indexed but tagged `degraded`; answers
citing them show an **OCR** badge, and the app tells you the command to improve them.

## Running

```bash
pnpm dev        # development, http://localhost:3000
pnpm build && pnpm start
```

Ask from the terminal instead, if you prefer:

```bash
pnpm ask "How do I read a time series for one block from a listing file?"
```

```bash
pnpm ask --retrieval-only "t2listing.history"
```

`--retrieval-only` prints what was retrieved and its scores without spending a model call —
the fastest way to tell a bad answer from bad evidence.

## Memory

Every completed exchange is embedded and stored in an embedded LanceDB table. When a later
question resembles an earlier one, that exchange comes back as context — so the assistant stays
consistent with what it told you last week, and does not re-explore a dead end you already hit.
The chat transcript still lives in browser memory and disappears on reload; memory does not.

**It is context, never a source.** A recalled answer is past model output, not a page of a
manual. It is shown to the model under a header that forbids citing it, the evidence wins on any
conflict, and the UI shows you exactly which past exchanges were pulled in — because an answer
that leans on memory is not reproducible from the visible transcript alone.

- **memory N** in the header is the running total. Click it to forget everything (it asks first).
- **New chat** starts a fresh conversation without forgetting anything.
- Refusals are remembered too, so you are told when a question already turned out to be
  uncovered.

```bash
curl "http://localhost:3000/api/memory"
```

```bash
curl -X DELETE "http://localhost:3000/api/memory"
```

Set `MEMORY_ENABLED=0` in `.env` to switch it off entirely. `MEMORY_MIN_SCORE` (default 0.72)
controls how close a past question has to be before it is recalled — deliberately stricter than
the evidence gate, because a loosely-related memory is a distraction rather than a help.

## Calibrating the refusal gate

The gate decides when the assistant refuses rather than answers, and the right threshold is not
a constant: it depends on the embedding model and the corpus. `bge-small` compresses cosine
similarity into a narrow high band, so its score for *completely unrelated* text is around 0.5,
not near zero. A guessed threshold gives you either an assistant that answers Kubernetes
questions from the TOUGH2 manual, or one that refuses legitimate ones.

```bash
pnpm calibrate
```

runs 15 in-scope and 10 deliberately off-topic questions through the real retriever and prints
the score bands. On the current corpus:

```
IN SCOPE      dense 0.657 - 0.788
OUT OF SCOPE  dense 0.428 - 0.591
              gap 0.066  ->  RETRIEVAL_MIN_SCORE = 0.62
              misclassifications: 0/25
```

Re-run it after changing `EMBEDDING_MODEL`, the chunker, or the knowledge base. It exits
non-zero if any query is on the wrong side of the gate, so it works in CI.

## Verification

```bash
pnpm test        # 93 unit tests, no network, no API key
```

```bash
pnpm typecheck
```

## Layout

```
scripts/                ingest, ask, calibrate CLIs
src/instrumentation.ts  boot-time warm-up of the embedder and index
src/app/                App Router — page, /api/chat (NDJSON), /api/health, /api/memory
src/components/         chat UI
src/lib/db/             LanceDB connection and schemas
src/lib/pdf/            text extraction, quality grading, page rendering
src/lib/ingest/         pipeline, chunker, vision OCR
src/lib/retrieval/      embeddings, BM25, store, hybrid search, reranking
src/lib/memory/         conversation memory
src/lib/chat/           citation-first prompt, streaming orchestration
knowledge-base/         source PDFs (read-only)
data/                   LanceDB, manifest and vision cache (git-ignored)
legacy-python/          the previous Streamlit + Ollama + Gemini implementation
```

`docs/ARCHITECTURE.md` explains why the pipeline is shaped this way — the corpus quality
problem, the free-tier budget, and the anti-hallucination design.

## Safety rules the assistant follows

- Never invents PyTOUGH or TOUGH2 API surface — every claim traces to retrieved evidence.
- Every code example carries a citation and a one-line explanation.
- Advice that connects two documented facts is labelled `Inferred:`.
- Never executes, and never claims to have executed, Python or a TOUGH2 model.
- Evidence from a damaged OCR page is flagged so you can check the original.

## Reranking

RRF ranks by retrieval *agreement*, not by whether a passage actually contains the answer — both
the dense and lexical retriever can equally like the prose describing an API and the page holding
its real signature, so RRF has no way to prefer one over the other. Once a question passes the
evidence gate, an LLM (`OPENROUTER_RERANK_MODEL`, a fast free Nemotron model) reads the actual
question against each of the top `RERANK_CANDIDATES` fused chunks and re-scores them 0-5, and that
score — not the fusion rank — decides the final `RETRIEVAL_TOP_K`. The score is visible per
citation in the UI.

It is on by default (`RERANK_ENABLED=1`) and costs one extra model call and roughly 3-5 seconds
before the citation panel appears — reranking runs *before* the `sources` event, so unlike plain
retrieval it delays that first render. Set `RERANK_ENABLED=0` to skip it and fall back to plain
RRF order if that latency is not worth it for your use.

**What it fixes, and what it does not.** Reranking can only reorder chunks that retrieval already
put in the candidate pool — it has no way to promote a chunk that never made it in. Verified case:
asked for a per-block listing-file time series, the true `history(selection, short=True,
start_datetime=None)` signature on p.107 sits at dense rank ~54 and lexical rank ~24 — outside any
candidate window short of ~60, deep enough that even a widened pool didn't surface it in testing.
That is a **retrieval recall** problem (the chunk isn't found at all), not a **ranking** problem
(the chunk is found but ranked low), and reranking is built for the second, not the first.
Reranking does measurably fix the second: on a verified query, it correctly demoted a
tangentially-related page from rank 1 to rank 3 and promoted a more substantive one to rank 1,
scoring the demoted page 1/5 and the promoted one 5/5. Recall failures need a different fix —
a bigger candidate window, better chunk boundaries, or a stronger embedder — and are still open.

## Limitations and known gaps

- Only knows what is in `knowledge-base/`. Two PDFs, 349 pages — PyTOUGH 1.6.6 and TOUGH2 v2.0.
- **Retrieval recall, not just ranking, can miss the right chunk entirely** when a passage embeds
  poorly against natural-language questions (a bare API signature is the common case). Reranking
  (above) fixes ranking; this is a different, still-open problem — see the p.107 example above.
- Free models are rate-limited; heavy use will hit 429s, which the client retries with backoff.
- The chat transcript lives in browser memory and is lost on reload. Memory is not.
- Ingest needs to have run at least once; the app tells you if it has not.
