# PyTOUGH Assistant

Local-first RAG chatbot that answers questions about **PyTOUGH** (the Python library for the TOUGH2 geothermal reservoir simulator) from a curated Markdown knowledge base.

**Status: ingestion, retrieval, answer generation (local Ollama or Google Gemini), and the Streamlit UI are implemented.** See `docs/RAG_SPEC.md` for the system spec, `docs/CORPUS_AUDIT.md` for the corpus analysis, and `docs/PLAN.md` for the roadmap.

## Stack

Streamlit + Ollama (`nomic-embed-text` embeddings) + ChromaDB. Answer generation runs either on the local `phi3` Ollama chat model or on the **Google Gemini API** (default). Retrieval stays fully local; when Gemini is selected, only the retrieved evidence chunks are sent to it.

## Repository layout

```
app.py              Streamlit UI
src/                ingestion (parse -> chunk -> embed -> store), retrieval, generation
tests/              pytest suite with tiny synthetic fixtures (no real corpus)
docs/               RAG_SPEC.md, CORPUS_AUDIT.md, PLAN.md
.chroma/            ChromaDB persist directory (git-ignored, created at ingest)
../knowledge_base/  the PyTOUGH Markdown corpus (read-only input, NOT part of this repo)
```

The knowledge base lives in the sibling directory `../knowledge_base/` and is treated as read-only. The `../flowise/` project is out of scope.

## Setup

```bash
# 1. Ollama (once) — must be running at http://localhost:11434
ollama pull nomic-embed-text
ollama pull phi3        # local chat model (optional; used only in Ollama mode)

# 2. Python environment (Python 3.11; use uv — python -m venv is broken on this machine)
uv venv --python 3.11 .venv
source .venv/bin/activate

# Runtime dependencies (streamlit, chromadb, requests, google-genai, python-dotenv)
uv pip install -r requirements.txt

# Dev/test dependencies (pytest, ruff, black)
uv pip install -r requirements-dev.txt

# If your environment has pip, the equivalent commands are:
#   python -m pip install -r requirements.txt
#   python -m pip install -r requirements-dev.txt

# 3. Gemini API key (only if you use the default Gemini provider)
cp .env.example .env     # then put your key in .env:  GEMINI_API_KEY=...
#   Alternatively export GEMINI_API_KEY in your shell. Never commit .env.
#   Optional: GEMINI_MODEL overrides the default gemini-3.5-flash model.
```

## Ingestion

```bash
# Build the index from the sibling ../knowledge_base corpus (one-time / after doc changes)
python -m src.ingest --reset

# Include the raw PyTOUGH source files in source_code/ (excluded by default)
python -m src.ingest --reset --include-source-code
```

Notes:

- **Raw documents directory:** the default is `../knowledge_base`, falling back to `<repo>/data/raw` if it exists; override with `--corpus <dir>` or `PYTOUGH_RAW_DIR`. The corpus is only read, never modified.
- `--reset` wipes the ChromaDB collection before ingesting; without it, re-ingestion upserts by `chunk_id` (idempotent).
- Run `python -m src.ingest --help` for all options.

## Run the app

```bash
source .venv/bin/activate
streamlit run app.py        # open the printed URL, normally http://localhost:8501
```

Requires Ollama to be running and the index to be built (above). If anything is missing, the app explains what to start or install. In the sidebar, pick the **Answer provider**:

- **Gemini API** (default): needs `GEMINI_API_KEY` (see Setup). If it's missing, the app shows setup instructions instead of calling the model. Only the retrieved chunks are sent to Gemini.
- **Ollama (local)**: chat with a local model (`phi3` by default), choose the model in the sidebar. Nothing is sent to the network.

- **Chat:** type a question in the input box. Each answer cites its sources (file, section) under **Sources**; chunk IDs and a High/Medium/Low confidence label live in the **Technical evidence** expander; the retrieved evidence chunks are shown in **Retrieved evidence** (toggle in the sidebar).
- **Sidebar:** answer provider, chat model (Ollama mode), the number of retrieved chunks (top-k), the retrieval-score threshold, toggle retrieved-evidence display, and clear the conversation.
- **Refusals:** when no evidence passes the threshold, or the answer could not be verified, the app shows a warning and the retrieved evidence so you can judge the response yourself.

## CLI tools

```bash
# Inspect retrieval read-only (no LLM)
python -m src.retrieve "How do I load a TOUGH2 listing file?"

# End-to-end answer with citations (retrieve + generate)
python -m src.generate "How do I load a TOUGH2 listing file?"          # default Gemini API
python -m src.generate "..." --provider ollama                         # local Ollama chat
python -m src.generate "..." --provider gemini --model gemini-3.5-flash  # override model
# --json for structured output
```

## Verification

```bash
pytest -q          # unit + integration tests (tiny fixtures, no real corpus, no Ollama)
ruff check .       # lint
black --check .    # formatting
```

## Roadmap

1. Ingestion pipeline (done)
2. Retrieval (top-k + similarity gate) (done)
3. Generation + citations + not-verified refusal (done)
4. Streamlit UI (done)
5. Golden-query tuning: top-k/threshold and citation accuracy on a fixed question set
