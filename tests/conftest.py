"""Shared test fixtures: a tiny synthetic corpus (never the real knowledge base)."""

from __future__ import annotations

import re
from pathlib import Path

import pytest


@pytest.fixture
def tiny_corpus(tmp_path: Path) -> Path:
    """Build a minimal corpus covering every source_type, with CRLF in one file."""
    root = tmp_path / "knowledge_base"
    (root / "getting-started").mkdir(parents=True)
    (root / "glossary").mkdir()
    (root / "workflow").mkdir()
    (root / "source_code").mkdir()

    (root / "getting-started" / "001_Intro.md").write_text(
        "# Introduction\r\n\r\n## Purpose\r\n\r\nTeach PyTOUGH basics.\r\n\r\n## Usage\r\n\r\nImport and go.\r\n",
        encoding="utf-8",
    )
    (root / "glossary" / "001_block.md").write_text(
        "---\ntitle: Block\ncategory: Glossary\ntags:\n  - block\n---\n\n"
        "# What is a Block?\n\n## Definition\n\nA block is a unit.\n\n## Related\n\nOther docs.\n",
        encoding="utf-8",
    )
    (root / "workflow" / "001_run.md").write_text(
        "---\ntitle: Run a Model\n---\n\n"
        "# Run a Model\n\n## Problem\n\nI want to run.\n\n# Goal\n\nMake it run.\n\n# Step 1\n\nOpen it.\n",
        encoding="utf-8",
    )
    (root / "source_code" / "API_INDEX.md").write_text(
        "# PyTOUGH API Index\n\n## Geometry\n\nmulgrid classes.\n", encoding="utf-8"
    )
    (root / "source_code" / "t2tiny.md").write_text(
        '"""Tiny module."""\n\nimport math\n\ndef helper(x):\n    return x + 1\n\n'
        "class Toy:\n    def __init__(self, a):\n        self.a = a\n\n"
        "    def run(self):\n        return self.a\n",
        encoding="utf-8",
    )
    return root


class FakeEmbedder:
    """Deterministic, dimension-4 embedder; no network required."""

    name = "fake"

    def __init__(self, dim: int = 4) -> None:
        self.dim = dim
        self.calls: list[list[str]] = []

    def embed(self, texts: list[str]) -> list[list[float]]:
        self.calls.append(texts)
        vectors = []
        for text in texts:
            seed = sum(ord(char) for char in text)
            vectors.append(
                [float((seed + offset) % 997) / 997.0 for offset in range(self.dim)]
            )
        return vectors

    def __call__(self, input: list[str]) -> list[list[float]]:
        return self.embed(input)


class LexicalEmbedder:
    """Hash-bag-of-words embedder; cosine similarity tracks token overlap.

    Dimension is fixed so query and documents share a space; ``hash()`` is
    stable within a single process, which is all the tests require.
    """

    name = "lexical"

    def __init__(self, dim: int = 256) -> None:
        self.dim = dim

    def _vector(self, text: str) -> list[float]:
        vector = [0.0] * self.dim
        for token in re.findall(r"[a-z]+", text.lower()):
            vector[hash(token) % self.dim] += 1.0
        return vector

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [self._vector(text) for text in texts]

    def __call__(self, input: list[str]) -> list[list[float]]:
        return self.embed(input)
