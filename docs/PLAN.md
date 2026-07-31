# Plan — Local-First PyTOUGH RAG Chatbot (MVP)

Goal: a small, fully-local RAG chatbot that answers questions about PyTOUGH from the Markdown corpus in `../knowledge_base`, with **file + heading citations** and an explicit **not-verified** response when it has no reliable evidence.

Stack (all local, no cloud):
- **Streamlit** — UI
- **Ollama** — LLM serving (`http://localhost:11434`)
- **nomic-embed-text** — embedding model (via Ollama)
- **ChromaDB** — persistent vector store
- **PyTOUGH corpus** — `../knowledge_base` (read-only; never modified by the app)

## Non-goals (this MVP)

- No Flowise/n8n/Qdrant — `../flowise/` is out of scope and must not be touched or depended on.
- No web backend, auth, or multi-user.
- No chat memory/history beyond the current session.
- No PDF/image ingestion; Markdown only.

## Architecture

```
             user question
                  │
            ┌─────▼─────┐
            │  Streamlit UI  │   query + citations + not-verified rendering
            └─────┬─────┘
                  │
            ┌─────▼─────┐
            │  retriever │   embed query (Ollama nomic-embed-text)
            └─────┬─────┘      top-k from ChromaDB, score filter
                  │
            ┌─────▼─────┐
            │  generator │   Ollama LLM, RAG prompt with citations
            └─────┬─────┘      + not-verified gate
                  ▼
      answer (citations) / NOT-VERIFIED response
```

Data flow is one-way: **ingest corpus → ChromaDB**, then **query → retrieve → generate**. Ingestion is a separate CLI step, not part of the UI runtime.

## Components

### 1. Ingestion (`scripts/ingest.py`)
Reads `../knowledge_base` read-only and populates ChromaDB.

- Walk `*.md` recursively; map every file to the metadata schema in `docs/CORPUS_AUDIT.md` §4.
- **Normalize CRLF → LF** before any parsing or hashing (all corpus files are CRLF).
- Strip YAML frontmatter (present only in `glossary/` and `workflow/`); extract `title` from frontmatter if present, else first H1.
- Chunk at `##` headings; build `heading_path` (`H1 > H2` trail). For `source_code/*.md` (raw Python source, 90% of corpus bytes) split at top-level `class`/`def` instead and tag `authority_level=source_code`.
- Compute `chunk_id = sha256(source_file + "#" + heading_path)[:16]`; upsert by `chunk_id` so re-ingestion is idempotent.
- Store `content` as the ChromaDB document; metadata = all other fields.
- **Default scope excludes `source_code/`** unless `--include-source-code` is passed (audit §3.1). Keeps the MVP fast and the store clean.

### 2. Retrieval (`pytough_rag/retrieval.py`)
- Embed the question with the same `nomic-embed-text` model.
- Query ChromaDB with `n_results=k` (default 5).
- Apply a **similarity gate**: keep only hits above a configured threshold (e.g. `0.45` for cosine); below it, treat as no evidence. Tune on first test set.
- Return chunk records incl. `source_file`, `title`, `heading_path`, `authority_level`.

### 3. Generation & citations (`pytough_rag/generator.py`)
- Prompt the Ollama chat model (small local model, e.g. `llama3.2`, `qwen2.5`, or `phi4-mini`) with the retrieved chunks as context.
- **Hard instruction:** answer only from the provided context; every factual claim must be tied to a citation `[file > heading]`; never invent citations.
- **Not-verified gate (two layers):**
  1. Retrieval layer — no chunks pass the similarity threshold ⇒ skip generation.
  2. Generation layer — even with hits, the model may judge the context insufficient for the specific question.
- Not-verified response (exact, stable template shown in UI, not a hallucinated answer):

```
I could not find reliable evidence in the PyTOUGH knowledge base to answer this
question. This may be outside the corpus. Please rephrase, or ask about a topic
covered by the documentation.
```

- The assistant never answers from parametric knowledge; no-context ⇒ not-verified.

### 4. UI (`app.py`)
- Text input, answer display, and a collapsible **"Sources"** section listing each citation as `source_file` → `heading_path` (clickable via link if a file viewer is added later).
- A distinct warning panel (color/border) for the not-verified response so it cannot be mistaken for a normal answer.

## Project layout

```
Pytough_Assistant/
├── app.py                     # Streamlit UI (chat, sources, evidence panel)
├── src/
│   ├── __init__.py
│   ├── config.py              # paths, model names, thresholds
│   ├── parse.py               # CRLF normalization, frontmatter/H1/title
│   ├── chunker.py             # heading chunking, heading_path, chunk_id
│   ├── embedding.py           # OllamaEmbedder (nomic-embed-text)
│   ├── ingest.py              # corpus -> ChromaDB (CLI: python -m src.ingest)
│   ├── retrieve.py            # query -> top-k chunks + score gate (CLI: python -m src.retrieve)
│   ├── generator.py           # RAG prompt + not-verified gate + grounding scan
│   └── generate.py            # end-to-end CLI (CLI: python -m src.generate)
├── docs/
│   ├── CORPUS_AUDIT.md        # corpus facts
│   ├── RAG_SPEC.md            # retrieval/generation spec
│   ├── RETRIEVAL_DEBUGGING.md # how to run/inspect/debug retrieval
│   └── PLAN.md                # (this file)
├── tests/                     # 57 passing tests (incl. retrieval, generator, UI)
├── requirements.txt
└── README.md
```

## Setup & run

```bash
# 1. Python env (once) — python -m venv is broken here (no ensurepip); use uv
uv venv --python 3.11 .venv && source .venv/bin/activate

#    Runtime dependencies (streamlit, chromadb, requests, google-genai, python-dotenv)
python -m pip install -r requirements.txt
#    Dev/test dependencies (pytest, ruff, black)
python -m pip install -r requirements-dev.txt

# 2. Ollama (once)
ollama pull nomic-embed-text
ollama pull phi3                 # chat model for generation
# Ollama must be reachable at http://localhost:11434

# 3. Ingest (idempotent; read-only over ../knowledge_base; cosine HNSW space)
python -m src.ingest --reset

# 4. Inspect retrieval (read-only, no LLM yet)
python -m src.retrieve "How do I load a TOUGH2 listing file?"

# 5. Generate a cited answer (retrieve + Ollama phi3)
python -m src.generate "How do I load a TOUGH2 listing file?"     # --json for structured output

# 6. Run the UI
streamlit run app.py                # http://localhost:8501
```

Config in one place (`src/config.py`): corpus path, ChromaDB persist dir (`.chroma/`), embedding model, chat model, `top_k`, similarity threshold, temperature.

## Milestones

1. **Scaffold** — repo layout, `requirements.txt`, `config.py`, empty package. No app logic. ✅
2. **Ingest** — markdown walker, CRLF normalization, frontmatter/H1 extraction, `##` chunking, metadata + `chunk_id`, ChromaDB upsert (cosine HNSW space). Verify with `chroma` count + spot queries. ✅
3. **Retrieve** — embed query, top-k, similarity gate. Verified on the real corpus and via golden-query tests (`tests/test_retrieve.py`). ✅
4. **Generate + citations** — RAG prompt, `[file > heading]` citation format, not-verified gate both layers, grounding scan against invented API identifiers. Verified live with Ollama `phi3` and via mocked-LLM tests (`tests/test_generator.py`). ✅
5. **UI** — Streamlit chat, sources panel, evidence toggle, not-verified panel, clear button. Verified headless (`tests/test_app.py`). ✅
6. **Test & tune** — golden query set; tune `top_k`/threshold; verify citation accuracy. ⬜ next

## Testing approach

- `pytest` (first conventions for this repo). Unit: chunker (CRLF, frontmatter, heading-path reconstruction), `chunk_id` stability, metadata extraction.
- Smoke: 5–10 golden questions with expected `source_file`/`heading_path`; assert the cited doc is retrieved and the answer cites it.
- Negative test: an off-corpus question (e.g. "what is Fortran?") must return the not-verified template.

## Decisions & risks (from `docs/CORPUS_AUDIT.md`)

- **Exclude `source_code/` by default** (90% of bytes, raw code, no headings). Re-enable behind a flag if API-fidelity questions become important.
- **LISTING duplicate** (`glossary/012` vs `listing/001`): both may be cited; dedup only by exact `chunk_id`, never by title.
- **workflow heading disorder** (`## Problem` then `# Goal`, `# Step N`): the chunker must treat later H1s as document-level sections, not re-parent under `Problem`.
- **No version metadata in corpus:** `version` field = snapshot date; do not present it as a PyTOUGH release.
- **Threshold tuning:** start conservative (high precision over recall); the not-verified path is cheaper than a wrong answer.
