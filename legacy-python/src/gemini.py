"""Google Gemini API provider for answer generation (optional, default).

The Gemini provider is an alternative to the local Ollama chat client. It uses
the current official ``google-genai`` SDK and requests a JSON response via a
response schema so the model returns structured output (``response.parsed``).
Only the already-retrieved top-k chunks are ever sent to Gemini.

The API key is read **only** from the ``GEMINI_API_KEY`` environment variable
or a ``.env`` file (via python-dotenv). It is never logged, rendered, or stored
in config objects.
"""

from __future__ import annotations

import os

from dotenv import load_dotenv
from google import genai
from google.genai import types

load_dotenv()

GEMINI_API_KEY_ENV = "GEMINI_API_KEY"

GEMINI_SETUP_MESSAGE = (
    "Gemini API is selected but GEMINI_API_KEY is not set. "
    "Create a `.env` file in the project root with `GEMINI_API_KEY=<your key>` "
    "(see `.env.example`), or set the GEMINI_API_KEY environment variable. "
    "You can also switch the provider to Ollama (local) in the sidebar."
)


def gemini_api_key() -> str:
    """Return the Gemini API key from environment / .env, or empty string."""
    return os.environ.get(GEMINI_API_KEY_ENV, "").strip()


def gemini_available() -> bool:
    """True when a non-empty Gemini API key is configured."""
    return bool(gemini_api_key())


def ensure_gemini_key() -> str:
    """Return the API key or raise a RuntimeError with setup instructions."""
    key = gemini_api_key()
    if not key:
        raise RuntimeError(GEMINI_SETUP_MESSAGE)
    return key


def build_response_schema():
    """JSON response schema for the structured GenerationResult fields."""
    return types.Schema(
        type=types.Type.OBJECT,
        properties={
            "answer": types.Schema(type=types.Type.STRING),
            "citations": types.Schema(
                type=types.Type.ARRAY,
                items=types.Schema(
                    type=types.Type.OBJECT,
                    properties={
                        "source_file": types.Schema(type=types.Type.STRING),
                        "section": types.Schema(type=types.Type.STRING),
                        "chunk_id": types.Schema(type=types.Type.STRING),
                    },
                    required=["source_file", "section", "chunk_id"],
                ),
            ),
            "confidence": types.Schema(type=types.Type.NUMBER),
            "insufficient_evidence": types.Schema(type=types.Type.BOOLEAN),
        },
        required=["answer", "confidence", "insufficient_evidence"],
    )


class GeminiChatClient:
    """Answers questions using the Gemini API with a structured JSON schema.

    Implements the same ``respond(messages) -> str | dict`` interface as
    ``OllamaChatClient`` so ``src.generator.generate`` can use either provider.
    """

    def __init__(
        self,
        model: str,
        api_key: str | None = None,
        temperature: float = 0.2,
        timeout_ms: int = 300_000,
    ):
        self._model = model
        self._api_key = api_key if api_key is not None else ensure_gemini_key()
        self._temperature = temperature
        self._timeout_ms = timeout_ms
        self._client = genai.Client(
            api_key=self._api_key,
            http_options=genai.types.HttpOptions(timeout=self._timeout_ms),
        )

    def respond(self, messages: list[dict]) -> str | dict:
        system_instruction = next(
            (m["content"] for m in messages if m.get("role") == "system"), ""
        )
        contents = [
            {
                "role": "user" if m.get("role") != "model" else "model",
                "parts": [{"text": m["content"]}],
            }
            for m in messages
            if m.get("role") != "system"
        ]
        response = self._client.models.generate_content(
            model=self._model,
            contents=contents,
            config=types.GenerateContentConfig(
                system_instruction=system_instruction,
                response_mime_type="application/json",
                response_schema=build_response_schema(),
                temperature=self._temperature,
            ),
        )
        if response.parsed is not None:
            return response.parsed
        text = getattr(response, "text", None)
        return text if isinstance(text, str) else ""
