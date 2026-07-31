"""Retrieval inspection tool: query the ChromaDB index and show evidence.

Usage::

    python -m src.retrieve "How do I load a TOUGH2 listing file?"

Exit code 0 when evidence is found, 1 otherwise (NO_EVIDENCE or empty index).
"""

from __future__ import annotations

import argparse
import math
from dataclasses import dataclass
from pathlib import Path

from .config import build_config
from .embedding import OllamaEmbedder

DEFAULT_MIN_SCORE = 0.45
DEFAULT_TOP_K = 5
EXCERPT_LENGTH = 140


@dataclass
class RetrievedChunk:
    score: float
    source_file: str
    heading_path: str
    title: str
    source_type: str
    authority_level: str
    version: str
    chunk_id: str
    page: str | None
    content: str

    @property
    def excerpt(self) -> str:
        return _excerpt(self.content)


@dataclass
class RetrievalResult:
    query: str
    chunks: list[RetrievedChunk]
    min_score: float
    top_k: int
    index_empty: bool = False

    @property
    def evidence_found(self) -> bool:
        return bool(self.chunks) and not self.index_empty


def _excerpt(content: str) -> str:
    flat = " ".join(content.split())
    if len(flat) <= EXCERPT_LENGTH:
        return flat
    return flat[:EXCERPT_LENGTH] + "..."


def _vector_norm(vector: list[float]) -> float:
    return math.sqrt(sum(value * value for value in vector))


def _from_chroma(distance: float, meta: dict, content: str) -> RetrievedChunk:
    return RetrievedChunk(
        score=round(1.0 - distance, 4),
        source_file=meta["source_file"],
        heading_path=meta["heading_path"],
        title=meta.get("title", ""),
        source_type=meta.get("source_type", ""),
        authority_level=meta.get("authority_level", ""),
        version=meta.get("version", ""),
        chunk_id=meta["chunk_id"],
        page=meta.get("page"),
        content=content,
    )


def retrieve(
    config,
    query: str,
    embedder,
    client,
    top_k: int = DEFAULT_TOP_K,
    min_score: float = DEFAULT_MIN_SCORE,
) -> RetrievalResult:
    """Embed the query, search ChromaDB, and keep chunks above ``min_score``.

    Scores are cosine similarities derived from ChromaDB cosine distances
    (``similarity = 1 - distance``); the collection is created with the
    ``cosine`` HNSW space by the ingestion pipeline.
    """
    collection = client.get_or_create_collection(config.collection_name)
    if collection.count() == 0:
        return RetrievalResult(
            query=query, chunks=[], min_score=min_score, top_k=top_k, index_empty=True
        )

    [query_vec] = embedder.embed([query])
    if _vector_norm(query_vec) == 0.0:
        return RetrievalResult(query=query, chunks=[], min_score=min_score, top_k=top_k)

    result = collection.query(
        query_embeddings=[query_vec],
        n_results=min(top_k, collection.count()),
        include=["metadatas", "documents", "distances"],
    )

    chunks: list[RetrievedChunk] = []
    for distance, meta, content in zip(
        result["distances"][0], result["metadatas"][0], result["documents"][0]
    ):
        similarity = 1.0 - distance
        if similarity >= min_score:
            chunks.append(_from_chroma(distance, meta, content))
    chunks.sort(key=lambda chunk: chunk.score, reverse=True)
    return RetrievalResult(query=query, chunks=chunks, min_score=min_score, top_k=top_k)


def format_result(result: RetrievalResult) -> str:
    if result.index_empty:
        return "\n".join(
            [
                f"Query: {result.query}",
                "Evidence: NO_EVIDENCE - index is empty; run `python -m src.ingest --reset`",
            ]
        )
    if not result.evidence_found:
        return "\n".join(
            [
                f"Query: {result.query}",
                f"Evidence: NO_EVIDENCE - no chunks above score {result.min_score}",
                "Suggestions: rephrase the query, lower --min-score, or see docs/RETRIEVAL_DEBUGGING.md.",
            ]
        )

    lines = [
        f"Query: {result.query}",
        f"Evidence: FOUND ({len(result.chunks)} chunk(s) above score {result.min_score})",
        "",
    ]
    for index, chunk in enumerate(result.chunks, start=1):
        location = chunk.heading_path
        if chunk.page:
            location = f"{location} (page {chunk.page})"
        lines.append(
            f"  {index}. score={chunk.score:.3f}  {chunk.source_file}  [{location}]"
        )
        lines.append(f"     chunk_id: {chunk.chunk_id}")
        lines.append(f"     excerpt:  {chunk.excerpt}")
        lines.append("")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="src.retrieve",
        description="Query the ChromaDB index and inspect retrieval evidence.",
    )
    parser.add_argument("query", nargs="?", help="search query (prompted if omitted)")
    parser.add_argument(
        "--top-k",
        type=int,
        default=DEFAULT_TOP_K,
        help=f"number of chunks to consider (default {DEFAULT_TOP_K})",
    )
    parser.add_argument(
        "--min-score",
        type=float,
        default=DEFAULT_MIN_SCORE,
        help=f"cosine similarity gate (default {DEFAULT_MIN_SCORE})",
    )
    parser.add_argument(
        "--chroma-dir",
        type=Path,
        default=None,
        help="ChromaDB persist directory (default: .chroma; env PYTOUGH_CHROMA_DIR)",
    )
    parser.add_argument(
        "--collection", default=None, help="collection name (default: pytough_docs)"
    )
    parser.add_argument(
        "--model",
        default=None,
        help="Ollama embedding model (default: nomic-embed-text)",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    query = args.query
    if not query:
        query = input("Query: ").strip()
        if not query:
            print("No query given.")
            return 2

    config = build_config(
        chroma_dir=args.chroma_dir,
        collection_name=args.collection,
        embedding_model=args.model,
    )

    import chromadb  # imported lazily so unit tests avoid the heavy dependency

    client = chromadb.PersistentClient(path=str(config.chroma_dir))
    embedder = OllamaEmbedder(config.ollama_url, config.embedding_model)
    result = retrieve(
        config, query, embedder, client, top_k=args.top_k, min_score=args.min_score
    )
    print(format_result(result))
    return 0 if result.evidence_found else 1


if __name__ == "__main__":
    raise SystemExit(main())
