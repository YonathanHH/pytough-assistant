"""Ingestion CLI: read the Markdown corpus, embed, and store in ChromaDB.

Usage::

    python -m src.ingest --reset
    python -m src.ingest --include-source-code
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from .chunker import Chunk, chunk_document
from .config import build_config
from .embedding import OllamaEmbedder, batch_embed
from .parse import ParsedDocument, read_document


@dataclass
class Report:
    documents_read: int
    raw_code_excluded: int
    chunks_written: int
    failures: list[tuple[str, str]]
    version: str
    collection: str
    chroma_dir: str
    reset: bool

    def summary(self) -> str:
        lines = [
            "PyTOUGH ingestion report",
            f"  documents read:    {self.documents_read}",
            f"  raw-code excluded: {self.raw_code_excluded}",
            f"  chunks written:    {self.chunks_written}",
            f"  failures:          {len(self.failures)}",
            f"  version:           {self.version}",
            f"  collection:        {self.collection}",
            f"  chroma dir:        {self.chroma_dir}",
            f"  reset:             {self.reset}",
        ]
        for path, error in self.failures[:10]:
            lines.append(f"    FAILED {path}: {error}")
        if len(self.failures) > 10:
            lines.append(f"    ... and {len(self.failures) - 10} more failures")
        return "\n".join(lines)


def discover_markdown(raw_dir: Path) -> list[Path]:
    return sorted(raw_dir.rglob("*.md"))


def snapshot_version(paths: list[Path]) -> str:
    """Corpus snapshot date = max mtime of read documents (``YYYY-MM-DD``)."""
    mtimes = [path.stat().st_mtime for path in paths]
    if not mtimes:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")
    return datetime.fromtimestamp(max(mtimes), tz=timezone.utc).strftime("%Y-%m-%d")


def get_collection(client, name: str, reset: bool):
    if reset:
        try:
            client.delete_collection(name)
        except Exception:  # noqa: BLE001, S110 - collection may not exist yet
            pass
    return client.get_or_create_collection(name, metadata={"hnsw:space": "cosine"})


def run_ingest(config, embedder, client, reset: bool = False) -> Report:
    """Ingest every Markdown file under ``config.raw_dir`` into ChromaDB."""
    paths = discover_markdown(config.raw_dir)
    documents: list[ParsedDocument] = []
    failures: list[tuple[str, str]] = []
    raw_code_excluded = 0

    for path in paths:
        try:
            doc = read_document(path, config.raw_dir)
        except Exception as exc:  # noqa: BLE001 - a bad file must not abort the run
            failures.append((path.name, str(exc)))
            continue
        if doc.source_type == "raw-code" and not config.include_source_code:
            raw_code_excluded += 1
            continue
        documents.append(doc)

    version = snapshot_version(paths)
    chunks: list[Chunk] = []
    for doc in documents:
        try:
            chunks.extend(
                chunk_document(doc, version, config.max_chars, config.overlap_chars)
            )
        except Exception as exc:  # noqa: BLE001
            failures.append((doc.source_file, str(exc)))

    collection = get_collection(client, config.collection_name, reset)
    if chunks:
        texts = [chunk.content for chunk in chunks]
        embeddings = batch_embed(embedder, texts, config.batch_size)
        collection.upsert(
            ids=[chunk.chunk_id for chunk in chunks],
            documents=texts,
            embeddings=embeddings,
            metadatas=[chunk.metadata() for chunk in chunks],
        )

    return Report(
        documents_read=len(documents),
        raw_code_excluded=raw_code_excluded,
        chunks_written=len(chunks),
        failures=failures,
        version=version,
        collection=config.collection_name,
        chroma_dir=str(config.chroma_dir),
        reset=reset,
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="src.ingest",
        description="Ingest the PyTOUGH Markdown corpus into ChromaDB.",
    )
    parser.add_argument(
        "--reset", action="store_true", help="wipe the collection before ingesting"
    )
    parser.add_argument(
        "--include-source-code",
        action="store_true",
        help="include raw PyTOUGH source files (excluded by default)",
    )
    parser.add_argument(
        "--corpus",
        type=Path,
        default=None,
        help=(
            "raw documents directory (default: data/raw if present, else the "
            "sibling knowledge_base; env PYTOUGH_RAW_DIR)"
        ),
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
    config = build_config(
        raw_dir=args.corpus,
        chroma_dir=args.chroma_dir,
        collection_name=args.collection,
        embedding_model=args.model,
        include_source_code=args.include_source_code,
    )

    import chromadb  # imported lazily so unit tests avoid the heavy dependency

    client = chromadb.PersistentClient(path=str(config.chroma_dir))
    embedder = OllamaEmbedder(config.ollama_url, config.embedding_model)
    report = run_ingest(config, embedder, client, reset=args.reset)
    print(report.summary())
    return 1 if report.failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
