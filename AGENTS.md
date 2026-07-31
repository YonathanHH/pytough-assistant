# PyTOUGH Assistant

## Goal
Build a local RAG chatbot that helps geothermal researchers use PyTOUGH.
It answers only from the approved knowledge base and must show sources.

## Status
Ingestion and retrieval are implemented and working (`src/`, tests, `.chroma/`
index, cosine HNSW space; `python -m src.retrieve "..."` read-only inspection).
Local answer generation via Ollama is built (`src/generator.py`; `python -m src.generate "..."`)
and returns structured `answer / citations / confidence / insufficient_evidence`
with retrieval, generation, and grounding refusal gates. The **default answer
provider is the Google Gemini API** (`src/gemini.py`, key from `GEMINI_API_KEY`
env or `.env`); Ollama remains available via `--provider ollama` or the sidebar
provider selector. The Streamlit UI is built (`app.py`; `streamlit run app.py`).
Spec: `docs/RAG_SPEC.md`; retrieval debugging: `docs/RETRIEVAL_DEBUGGING.md`;
Gemini migration: `docs/GEMINI_MIGRATION_PLAN.md`.

## Technology
- Python 3.11 (use `uv`; `python -m venv` is broken on this machine — no ensurepip)
- Streamlit UI (planned)
- Ollama for embeddings (`nomic-embed-text`, already pulled) and local chat
- Google Gemini API (default chat provider; key from `GEMINI_API_KEY` env or `.env`)
- ChromaDB persistent local vector store in `.chroma/` (git-ignored)
- pytest, ruff, and black

## Safety and answer rules
- Do not invent PyTOUGH functions, parameters, file formats, or TOUGH2 results.
- Retrieve sources before answering.
- Cite each answer with filename, section, page when available, and chunk ID.
- If retrieval is weak, say: "I could not verify that from the available PyTOUGH knowledge base."
- Clearly distinguish documented API usage from inferred troubleshooting advice.
- Never execute user-provided Python or TOUGH2 input files.
- Generated code examples must include a brief explanation and a source citation.

## Corpus facts (read-only input)
- The raw docs live in the **sibling** `../knowledge_base/` (92 Markdown files); there is no `data/raw/` yet. Default raw dir resolution: `PYTOUGH_RAW_DIR` > `<root>/data/raw` if present > sibling `knowledge_base`.
- All corpus files are CRLF — normalize to LF before parsing/hashing.
- YAML frontmatter exists only in `glossary/` and `workflow/`; elsewhere title comes from the first H1.
- `glossary/012_LISTING_File.md` and `listing/001_What_is_a_LISTING_File.md` share the H1 "What is a LISTING File?" — never dedup by title.
- `workflow/*.md` headings are disordered (`## Problem` then `# Goal`, `# Step N`); the chunker tolerates this.
- `source_code/*.md` are raw Python source, excluded from ingestion by default (`--include-source-code` to add).

## Commands
- Environment: `uv venv --python 3.11 .venv && source .venv/bin/activate && uv pip install -r requirements.txt`
- Ingest: `python -m src.ingest --reset` (add `--include-source-code` to include raw source)
- Retrieve inspect: `python -m src.retrieve "QUESTION"` (read-only; NO_EVIDENCE exit 1)
- Generate answer: `python -m src.generate "QUESTION"` (retrieve + Gemini API; `--provider ollama` for local; refusal exit 1; `--json` for structured output)
- Test: `pytest -q`
- Lint: `ruff check .`
- Format: `black .`
- Run app: `streamlit run app.py` (requires Ollama running + ingested index)

## Working process
- Before implementation, write or update docs/PLAN.md and docs/RAG_SPEC.md.
- Work in one small vertical slice at a time.
- Add or update tests for all ingestion, retrieval, and source-citation changes.
- Never modify `../knowledge_base/`; it is the read-only source.
- `../flowise/` is out of scope — do not edit, delete, move, or depend on it.
- Ask before adding paid APIs, cloud services, or large dependencies.
