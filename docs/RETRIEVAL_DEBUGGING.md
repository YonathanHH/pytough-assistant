# Retrieval Debugging

How to run the read-only retrieval inspection tool, interpret its scores, and
debug weak or wrong hits.

## Run the tool

```bash
source .venv/bin/activate
python -m src.retrieve "How do I load a TOUGH2 listing file?"
python -m src.retrieve "how to define a rock block" --top-k 10 --min-score 0.5
```

Options:

- `--top-k N` — how many candidate chunks Chroma returns before the score gate
  (default `5`).
- `--min-score N` — cosine-similarity gate; hits below it are dropped
  (default `0.45`).
- `--chroma-dir PATH` — override the store location (env `PYTOUGH_CHROMA_DIR`).
- `--collection NAME` — override the collection name.
- `--model NAME` — override the Ollama embedding model (default
  `nomic-embed-text`).

Exit codes: `0` = evidence found, `1` = NO_EVIDENCE (nothing passed the gate or
index empty), `2` = no query given.

The tool is **read-only**: it embeds the query, searches the existing
`.chroma/` store, and prints the top hits with score, source file, section,
page, chunk ID, and an excerpt. It never runs an LLM and never modifies the
index. Building the answer/generation layer is a separate, later slice.

## What the scores mean

The collection is created with the HNSW `cosine` space, and the ingest CLI
rebuilds it in that space via `--reset`. The tool reports **cosine similarity**
(`1 - cosine_distance`), in `[0, 1]`:

| Score            | Meaning                                                        |
| ---------------- | -------------------------------------------------------------- |
| `>= 0.7`         | Strong semantic match; the chunk is directly on-topic.         |
| `0.45 – 0.7`     | Reasonable match; likely relevant but read the excerpt first.  |
| `< 0.45`         | Below the default gate; usually off-topic or too generic.      |

`nomic-embed-text` vectors are not normalized, so near-identical phrasing gets
scores around `0.7–0.9`; short or formula-heavy chunks (tables, equations,
code) tend to score lower even when correct, because they carry fewer words.

## Inspecting the store

Verify the collection exists and check its space and size:

```bash
.venv/bin/python - <<'EOF'
import chromadb
client = chromadb.PersistentClient(path=".chroma")
collection = client.get_collection("pytough_docs")
print("count:", collection.count())
print("metadata:", collection.metadata)
print("space:", collection.metadata.get("hnsw:space"))
print("first ids:", collection.get(limit=3)["ids"])
EOF
```

`hnsw:space` must be `cosine`. If it is missing or `l2`, rebuild:

```bash
python -m src.ingest --reset
```

## Debugging bad retrieval

1. **Index empty or stale** — confirm `collection.count() > 0`, then
   `python -m src.ingest --reset` and re-query. The existing `.chroma/` may
   predate the cosine-space change.
2. **Right document, wrong score** — the query may share no vocabulary with the
   chunk (e.g. "listing output" vs. "printed results"). `nomic-embed-text` is a
   768-dim embedding; rephrase the query using the wording found in the docs
   and retry.
3. **Nothing above the gate** — lower `--min-score` temporarily to see what
   survives, or increase `--top-k`. If the best hit is still clearly wrong, the
   answer must say: "I could not verify that from the available PyTOUGH
   knowledge base."
4. **Top hit is a near-duplicate of a better chunk** — `workflow/` and
   `listing/` docs share headings (see `docs/CORPUS_AUDIT.md`); the listing
   variant may rank just below the workflow one. Check `source_file` before
   trusting the excerpt.
5. **Multiple headings collapsed** — `workflow/*.md` has disordered heading
   levels; the chunker tolerates this, so a chunk can span several sections.
   `heading_path` shows which heading started the chunk.

## Test coverage

`tests/test_retrieve.py` proves a known query retrieves the correct fixture
document, that sub-threshold and empty-index queries return NO_EVIDENCE, that
results are sorted by score, and that the CLI exposes `--min-score`.
