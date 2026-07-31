"""Ollama embedding client."""

from __future__ import annotations

import requests


class OllamaEmbedder:
    """Embeds text via the local Ollama ``/api/embeddings`` endpoint.

    Also satisfies the ChromaDB embedding-function protocol (``__call__``
    accepting a list of texts).
    """

    def __init__(
        self, base_url: str = "http://localhost:11434", model: str = "nomic-embed-text"
    ):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.name = model

    def embed_one(self, text: str) -> list[float]:
        response = requests.post(
            f"{self.base_url}/api/embeddings",
            json={"model": self.model, "prompt": text},
            timeout=180,
        )
        response.raise_for_status()
        return response.json()["embedding"]

    def embed(self, texts: list[str]) -> list[list[float]]:
        return [self.embed_one(text) for text in texts]

    def __call__(self, input: list[str]) -> list[list[float]]:
        return self.embed(input)


def batch_embed(embedder, texts: list[str], batch_size: int) -> list[list[float]]:
    """Embed ``texts`` in batches, preserving order."""
    vectors: list[list[float]] = []
    for start in range(0, len(texts), batch_size):
        vectors.extend(embedder.embed(texts[start : start + batch_size]))
    return vectors
