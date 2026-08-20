"""CLI for end-to-end RAG: retrieve evidence, then generate a cited answer.

Usage::

    python -m src.generate "How do I load a TOUGH2 listing file?"

Exit code 0 when an answer is produced, 1 when the refusal gates fire.
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from .config import build_config
from .embedding import OllamaEmbedder
from .generator import (
    GENERATION_GATE_REFUSAL,
    RETRIEVAL_GATE_REFUSAL,
    generate,
    make_chat_client,
)
from .retrieve import DEFAULT_MIN_SCORE, DEFAULT_TOP_K, retrieve


def _format_result(result) -> str:
    if result.refusal:
        lines = [
            f"Answer: {result.answer}",
            f"Refusal: {result.refusal}",
        ]
    else:
        lines = [f"Answer: {result.answer}", "", f"Confidence: {result.confidence}"]
    if result.grounding_violations:
        lines.append(f"Grounding violations: {result.grounding_violations}")
    if result.citations:
        lines.append("")
        lines.append("Citations:")
        for citation in result.citations:
            lines.append(f"  - {citation}")
    return "\n".join(lines)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="src.generate",
        description="Retrieve evidence from ChromaDB and generate a cited answer.",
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
        "--provider",
        default=None,
        choices=["gemini", "ollama"],
        help="answer-generation provider (default: gemini; ollama = local)",
    )
    parser.add_argument(
        "--model",
        default=None,
        help="chat model (Gemini model or Ollama model depending on --provider)",
    )
    parser.add_argument(
        "--embed-model",
        default=None,
        help="Ollama embedding model (default: nomic-embed-text)",
    )
    parser.add_argument(
        "--temperature",
        type=float,
        default=None,
        help="chat sampling temperature (default 0.2)",
    )
    parser.add_argument(
        "--max-context-chars",
        type=int,
        default=None,
        help="cap on total retrieved context chars (default 6000)",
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
        "--json",
        action="store_true",
        help="print the structured result as JSON",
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

    provider = (args.provider or "gemini").lower()
    config = build_config(
        chroma_dir=args.chroma_dir,
        collection_name=args.collection,
        embedding_model=args.embed_model,
        chat_model=args.model if provider == "ollama" else None,
        gemini_model=args.model if provider == "gemini" else None,
        temperature=args.temperature,
        max_context_chars=args.max_context_chars,
    )

    import chromadb  # imported lazily so unit tests avoid the heavy dependency

    client = chromadb.PersistentClient(path=str(config.chroma_dir))
    embedder = OllamaEmbedder(config.ollama_url, config.embedding_model)
    retrieval = retrieve(
        config, query, embedder, client, top_k=args.top_k, min_score=args.min_score
    )
    chat_client = make_chat_client(config, provider=provider)
    result = generate(config, query, retrieval.chunks, chat_client)

    if args.json:
        payload = {
            "answer": result.answer,
            "citations": [citation.format() for citation in result.citations],
            "confidence": result.confidence,
            "insufficient_evidence": result.insufficient_evidence,
            "refusal": result.refusal,
            "grounding_violations": result.grounding_violations,
        }
        print(json.dumps(payload, indent=2))
    else:
        print(f"Question: {query}")
        print(_format_result(result))

    success = not result.insufficient_evidence and result.answer not in {
        RETRIEVAL_GATE_REFUSAL,
        GENERATION_GATE_REFUSAL,
    }
    return 0 if success else 1


if __name__ == "__main__":
    raise SystemExit(main())
