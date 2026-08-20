# RAG Spec — Local-First PyTOUGH Assistant (MVP)

Implementation spec for the local RAG MVP over the PyTOUGH knowledge base.
Corpus: `../knowledge_base/` (92 Markdown files, 9 sections) — **read-only**. See
`docs/CORPUS_AUDIT.md` for the inventory and anomalies.

## 1. Scope & stack

Local-only. No cloud, no `../flowise/` dependency.

- Python 3.11
- ChromaDB (persistent, `.chroma/`, git-ignored)
- Ollama: `nomic-embed-text` for embeddings + a local chat model (default `phi3`, configurable)
- Streamlit (UI — **not built in the ingestion milestone**)

## 2. Supported input formats

- Markdown (`.md`) only. All 92 files in `../knowledge_base/`.
- Normalize CRLF → LF at ingest (all corpus files are CRLF).
- Explicitly unsupported: PDF, HTML, images, scripts, binary (none present; there is no `data/raw/` yet — `--corpus`/`PYTOUGH_RAW_DIR` can point at one later).
- Input classification by `source_type`:

| `source_type` | Sections | Files | Default ingestion |
|---|---|---|---|
| `doc-guide` | `getting-started`, `grids`, `listing`, `t2data`, `t2grid`, `t2incon`, `workflow` | 61 | included |
| `doc-glossary` | `glossary` | 15 | included |
| `api-index` | `source_code/API_INDEX.md` | 1 | included |
| `raw-code` | `source_code/*.md` (raw PyTOUGH source) | 9 | **excluded**; opt-in via `--include-source-code` |

## 3. Metadata schema

One ChromaDB record per chunk. All metadata values are JSON primitives.

| Field | Type | Rule |
|---|---|---|
| `source_file` | str | repo-relative path, e.g. `t2data/003_Read_an_INPUT_File.md`; citation identity |
| `source_type` | str | `doc-guide` \| `doc-glossary` \| `api-index` \| `raw-code` |
| `title` | str | frontmatter `title` if present, else first H1 |
| `section` | str | top-level directory, e.g. `t2data` |
| `page` | str \| null | corpus has no page numbers → `null` (dropped from Chroma metadata; documented limitation) |
| `chunk_id` | str | `sha256("<source_file>#<heading_path>")[:16]`, computed on LF-normalized identifier text |
| `authority_level` | str | `authoritative` (`source_code/*` + `API_INDEX.md` only) \| `example` (all guides/glossary) |
| `version` | str | corpus snapshot date = max mtime of read documents (`YYYY-MM-DD`); never asserted as a PyTOUGH release |
| `content` | str | LF-normalized chunk text, frontmatter stripped |

## 4. Chunking & overlap

Per `source_type`:

- `doc-guide`: split at `##` headings; `heading_path = H1 > H2`.
- `doc-glossary`: whole file per chunk (self-contained, ≤85 lines); `heading_path = H1`.
- `workflow`: split at headings with a level-tolerant parser (`## Problem` followed by `# Goal`, `# Step N` — later H1s become their own sections, not children of `Problem`).
- `raw-code`: split at top-level `class`/`def`; pseudo-heading `module > class X` / `module > def f`.
- `api-index`: single chunk; `heading_path = H1`.

Overlap: 0 for section chunks; if a section exceeds `max_chars` (default 2000), split it on paragraph boundaries with `overlap_chars` (default 100) carried between the pieces.

`chunk_id` is derived from `source_file` + `heading_path`, so it survives body edits and changes only when the chunk's location moves.

## 5. Retrieval & top-k (implemented)

- Embed the question with `nomic-embed-text` via Ollama.
- ChromaDB cosine search (`cosine` HNSW space), optional `source_type`/`authority_level` filters.
- `top_k = 5` (configurable), `min_score = 0.45`; hits below the gate are treated as no evidence.
- Authority-level tie-break at equal score.
- Inspect read-only with `python -m src.retrieve "QUESTION"` (see `docs/RETRIEVAL_DEBUGGING.md`).

## 6. Grounded-answer policy (implemented)

- Answer only from retrieved chunks; every claim carries a citation.
- No parametric knowledge: no context ⇒ refusal.
- API questions may only reference identifiers present in the retrieved chunks.
- Guidance beyond the literal text must be labeled "(inferred)".
- Post-generation grounding scan: regex over generated identifiers; a snake_case identifier (`[a-z_][a-z0-9_]*\(`) absent from every retrieved chunk triggers the grounding gate. Conservative by design (only snake_case, so prose like "when (see...)" is ignored). **The chatbot never claims an undocumented PyTOUGH function exists.**

## 7. Citation format (user-facing)

- Inline: `[<source_file> | <section> | <chunk_id>]`; `<section>` is the heading path, plus `(page N)` when the corpus ever provides pages.
- Structured: `GenerationResult` carries `citations: list[Citation]` (source_file, section, chunk_id). Citations that reference a chunk_id absent from the retrieved set are dropped (fabrication guard).
- CLI: `python -m src.generate "QUESTION" --json` prints the structured result.

## 8. Refusal behavior (implemented)

Three layers, in order:

1. **Retrieval gate** — no chunk ≥ `min_score`:
   `I could not find reliable evidence in the PyTOUGH knowledge base to answer this question.`
2. **Generation gate** — the model reports `insufficient_evidence` in its structured response:
   `I could not verify that from the available PyTOUGH knowledge base.`
3. **Grounding gate** — a snake_case identifier in the answer is absent from every retrieved chunk:
   `I could not verify that from the available PyTOUGH knowledge base.`

All gates return `confidence = 0.0`, `insufficient_evidence = true`, and empty
citations. `GenerationResult.refusal` records which gate fired. Partial answers
are allowed when `insufficient_evidence` is false and non-verified statements are
labeled "(inferred)".

Structured output (`GenerationResult`): `answer: str`, `citations: list[Citation]`,
`confidence: float` (0–1, LLM-provided clamped), `insufficient_evidence: bool`,
plus diagnostics `refusal`, `grounding_violations`, `raw_response`.

## 9. Commands

```bash
# Ollama (once)
ollama pull nomic-embed-text
ollama pull phi3

# Environment (once)
uv venv --python 3.11 .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m pip install -r requirements-dev.txt

# Ingestion (idempotent upsert by chunk_id; --reset wipes and rebuilds)
python -m src.ingest --reset
python -m src.ingest --include-source-code   # include raw-code files

# Retrieval inspection (read-only) and end-to-end generation
python -m src.retrieve "QUESTION"
python -m src.generate "QUESTION"            # --json for structured output

# Verification
pytest -q
ruff check .
black --check .
```

## 10. Acceptance tests (measurable)

- Golden set ≥10 queries: expected `source_file` in retrieved top-5 (100%), cited heading matches, non-empty answer.
- Citation precision ≥ 80% (cited sources present in retrieved top-5).
- Off-corpus refusal: 3/3 return a refusal template.
- Fabrication: 5 queries about functions absent from the corpus → 0 answers name them.
- Ingestion idempotency: ingest twice → identical chunk count, no duplicate `chunk_id`.
- `chunk_id` stability: body edits → unchanged; section move → changes.
- Grounding scan: 0 generated identifiers absent from context on golden API questions.
- Performance (informational): single-turn p95 < 30 s.

## 11. Non-goals

No web backend, no cloud, no session memory beyond the current chat, no PDF/image
ingestion, no Flowise integration.
