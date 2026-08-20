"""Configuration for the PyTOUGH RAG ingestion pipeline."""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent

DEFAULT_COLLECTION = "pytough_docs"
DEFAULT_EMBEDDING_MODEL = "nomic-embed-text"
DEFAULT_CHAT_MODEL = "phi3"
DEFAULT_GEMINI_MODEL = "gemini-3.5-flash"
DEFAULT_OLLAMA_URL = "http://localhost:11434"
DEFAULT_MAX_CHARS = 2000
DEFAULT_OVERLAP_CHARS = 100
DEFAULT_BATCH_SIZE = 32
DEFAULT_TEMPERATURE = 0.2
DEFAULT_MAX_CONTEXT_CHARS = 6000


def default_gemini_model() -> str:
    return os.environ.get("GEMINI_MODEL") or DEFAULT_GEMINI_MODEL


def default_raw_dir() -> Path:
    """Raw documents directory.

    Resolution order: env ``PYTOUGH_RAW_DIR``, then ``<root>/data/raw`` if it
    exists, then the sibling ``knowledge_base`` (where the corpus actually
    lives).
    """
    env = os.environ.get("PYTOUGH_RAW_DIR")
    if env:
        return Path(env)
    local = PROJECT_ROOT / "data" / "raw"
    if local.exists():
        return local
    return PROJECT_ROOT.parent / "knowledge_base"


def default_chroma_dir() -> Path:
    env = os.environ.get("PYTOUGH_CHROMA_DIR")
    if env:
        return Path(env)
    return PROJECT_ROOT / ".chroma"


@dataclass(frozen=True)
class Config:
    raw_dir: Path
    chroma_dir: Path
    collection_name: str = DEFAULT_COLLECTION
    embedding_model: str = DEFAULT_EMBEDDING_MODEL
    chat_model: str = DEFAULT_CHAT_MODEL
    gemini_model: str = DEFAULT_GEMINI_MODEL
    ollama_url: str = DEFAULT_OLLAMA_URL
    max_chars: int = DEFAULT_MAX_CHARS
    overlap_chars: int = DEFAULT_OVERLAP_CHARS
    batch_size: int = DEFAULT_BATCH_SIZE
    include_source_code: bool = False
    temperature: float = DEFAULT_TEMPERATURE
    max_context_chars: int = DEFAULT_MAX_CONTEXT_CHARS


def build_config(
    raw_dir: str | Path | None = None,
    chroma_dir: str | Path | None = None,
    collection_name: str | None = None,
    embedding_model: str | None = None,
    chat_model: str | None = None,
    gemini_model: str | None = None,
    ollama_url: str | None = None,
    max_chars: int | None = None,
    overlap_chars: int | None = None,
    batch_size: int | None = None,
    include_source_code: bool = False,
    temperature: float | None = None,
    max_context_chars: int | None = None,
) -> Config:
    return Config(
        raw_dir=Path(raw_dir) if raw_dir else default_raw_dir(),
        chroma_dir=Path(chroma_dir) if chroma_dir else default_chroma_dir(),
        collection_name=collection_name or DEFAULT_COLLECTION,
        embedding_model=embedding_model or DEFAULT_EMBEDDING_MODEL,
        chat_model=chat_model or DEFAULT_CHAT_MODEL,
        gemini_model=gemini_model or default_gemini_model(),
        ollama_url=ollama_url or DEFAULT_OLLAMA_URL,
        max_chars=DEFAULT_MAX_CHARS if max_chars is None else max_chars,
        overlap_chars=DEFAULT_OVERLAP_CHARS if overlap_chars is None else overlap_chars,
        batch_size=DEFAULT_BATCH_SIZE if batch_size is None else batch_size,
        include_source_code=include_source_code,
        temperature=DEFAULT_TEMPERATURE if temperature is None else temperature,
        max_context_chars=(
            DEFAULT_MAX_CONTEXT_CHARS
            if max_context_chars is None
            else max_context_chars
        ),
    )
