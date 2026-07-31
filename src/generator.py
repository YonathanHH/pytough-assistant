"""Answer generation over retrieved chunks, provider-agnostic.

The generator is the second half of the RAG pipeline. Given a question and the
retrieved chunks (the *only* evidence), it asks a chat model — local Ollama or
the Google Gemini API — for a grounded, cited answer and returns structured
data: ``answer``, ``citations``, ``confidence``, ``insufficient_evidence``.

Robust response handling:

- providers return a plain string (Ollama) or a dict (Gemini structured output);
- Markdown code fences are stripped, JSON is parsed safely, fields are
  validated, and citations are restricted to retrieved chunks;
- on any parsing failure the answer is a safe user-facing fallback — raw JSON,
  dict reprs, or prompt text are never rendered to the user.

Refusal/flag gates:

- retrieval gate: no chunks above the similarity threshold (hard refusal);
- generation flag: the model reports insufficient evidence (answer is kept and
  flagged, so the UI can show a warning);
- grounding gate: the answer names a snake_case identifier absent from every
  retrieved chunk (hard refusal).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

import requests

from .config import DEFAULT_MAX_CONTEXT_CHARS
from .retrieve import RetrievedChunk

RETRIEVAL_GATE_REFUSAL = (
    "I could not find reliable evidence in the PyTOUGH knowledge base to answer "
    "this question."
)
GENERATION_GATE_REFUSAL = (
    "I could not verify that from the available PyTOUGH knowledge base."
)
FORMATTING_FALLBACK = (
    "I could not format the assistant's response into a valid answer. "
    "Please try again or rephrase the question."
)

CITATION_RE = re.compile(r"\[([^\]|]+?)\s*\|\s*([^\]|]+?)\s*\|\s*([^\]|]+?)\]")
IDENTIFIER_RE = re.compile(r"([a-z_][a-z0-9_]*)\(")


@dataclass(frozen=True)
class Citation:
    source_file: str
    section: str
    chunk_id: str

    def format(self) -> str:
        return f"[{self.source_file} | {self.section} | {self.chunk_id}]"

    def __str__(self) -> str:
        return self.format()


@dataclass
class GenerationResult:
    answer: str
    citations: list[Citation]
    confidence: float
    insufficient_evidence: bool
    refusal: str | None = None
    grounding_violations: list[str] = field(default_factory=list)
    raw_response: str = ""


def section_label(chunk: RetrievedChunk) -> str:
    """Human-readable section for a chunk: heading path plus page when present."""
    label = chunk.heading_path
    if chunk.page:
        label = f"{label} (page {chunk.page})"
    return label


def build_system_prompt() -> str:
    return (
        "You are PyTOUGH Assistant, a technical documentation assistant for "
        "geothermal researchers working with the TOUGH2 reservoir simulator.\n"
        "Answer only using the retrieved CONTEXT in the user message. You have no "
        "other knowledge of PyTOUGH, TOUGH2, or simulation results.\n\n"
        "Rules:\n"
        "1. Answer only using the retrieved CONTEXT. Never invent PyTOUGH APIs, "
        "methods, parameters, simulation results, or TOUGH2 behaviour.\n"
        "2. If the retrieved context does not directly support an answer, set "
        "insufficient_evidence to true and explain what is missing instead of "
        "guessing.\n"
        "3. Cite every technical claim using only citations supplied from the "
        "retrieved chunks. Cite inline as [source_file | section | chunk_id]. Do "
        "not cite sources not present in the retrieved context.\n"
        "4. Distinguish direct documentation evidence from cautious troubleshooting "
        "guidance; label troubleshooting advice as (inferred).\n"
        "5. Do not claim you executed PyTOUGH, TOUGH2, or user code.\n"
        "6. Keep normal answers concise: one short explanation followed by sources.\n\n"
        "Respond as a JSON object with exactly these keys:\n"
        '{"answer": <string>, '
        '"citations": [{"source_file": <string>, "section": <string>, '
        '"chunk_id": <string>}], '
        '"confidence": <number between 0 and 1>, '
        '"insufficient_evidence": <boolean>}\n'
        "The answer field must contain the full answer text with inline citations; "
        "the citations list must contain one entry per cited source."
    )


def build_user_prompt(
    query: str,
    chunks: list[RetrievedChunk],
    max_context_chars: int = DEFAULT_MAX_CONTEXT_CHARS,
) -> str:
    blocks: list[str] = []
    remaining = max_context_chars
    for index, chunk in enumerate(chunks, start=1):
        content = chunk.content
        if len(content) > remaining:
            if remaining <= 0:
                content = "[...omitted: context budget exceeded]"
            else:
                content = content[:remaining] + "\n[...truncated: context budget]"
        remaining -= len(content)
        blocks.append(
            f"[{index}] source_file: {chunk.source_file}\n"
            f"    section: {chunk.heading_path}\n"
            f"    page: {chunk.page or 'n/a'}\n"
            f"    chunk_id: {chunk.chunk_id}\n"
            f"    content:\n{content}"
        )
    header = f"Question: {query}\n\nRetrieved CONTEXT:\n\n"
    return header + "\n\n".join(blocks) + "\n\nAnswer following the system rules."


def build_messages(
    query: str,
    chunks: list[RetrievedChunk],
    max_context_chars: int = DEFAULT_MAX_CONTEXT_CHARS,
) -> list[dict]:
    return [
        {"role": "system", "content": build_system_prompt()},
        {
            "role": "user",
            "content": build_user_prompt(query, chunks, max_context_chars),
        },
    ]


class OllamaChatClient:
    """Chats with a local Ollama model via the ``/api/chat`` endpoint."""

    def __init__(
        self,
        base_url: str = "http://localhost:11434",
        model: str = "phi3",
        temperature: float = 0.2,
        timeout: int = 600,
    ):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.temperature = temperature
        self.timeout = timeout

    def chat(self, messages: list[dict]) -> str:
        response = requests.post(
            f"{self.base_url}/api/chat",
            json={
                "model": self.model,
                "messages": messages,
                "stream": False,
                "options": {"temperature": self.temperature},
            },
            timeout=self.timeout,
        )
        response.raise_for_status()
        return response.json()["message"]["content"]

    def respond(self, messages: list[dict]) -> str:
        return self.chat(messages)


def make_chat_client(config, provider: str | None = None):
    """Build a chat client for ``provider`` ('gemini' default, 'ollama' local).

    Gemini requires GEMINI_API_KEY; constructing the client raises a
    RuntimeError with setup instructions when the key is missing.
    """
    name = (provider or "gemini").lower()
    if name in ("gemini", "gemini-api", "google"):
        from .gemini import GeminiChatClient

        return GeminiChatClient(
            model=config.gemini_model, temperature=config.temperature
        )
    if name in ("ollama", "local"):
        return OllamaChatClient(
            base_url=config.ollama_url,
            model=config.chat_model,
            temperature=config.temperature,
        )
    raise ValueError(f"Unknown provider {provider!r}: expected 'gemini' or 'ollama'.")


def _extract_json(text: str) -> dict | None:
    """Parse a JSON object out of an LLM reply (tolerates fences/trailing prose)."""
    if not text:
        return None
    stripped = text.strip()
    if stripped.startswith("```"):
        stripped = re.sub(r"^```(?:json)?\s*", "", stripped)
        stripped = re.sub(r"\s*```$", "", stripped)
    try:
        value = json.loads(stripped)
        return value if isinstance(value, dict) else None
    except json.JSONDecodeError:
        pass
    start = stripped.find("{")
    end = stripped.rfind("}")
    if start != -1 and end > start:
        try:
            value = json.loads(stripped[start : end + 1])
            return value if isinstance(value, dict) else None
        except json.JSONDecodeError:
            return None
    return None


def _looks_like_raw_json(text: str) -> bool:
    """Heuristic: text starts like a raw JSON object/array that failed to parse."""
    stripped = text.strip()
    return stripped.startswith(("{", "["))


def _retrieved_chunk_ids(chunks: list[RetrievedChunk]) -> set[str]:
    return {chunk.chunk_id for chunk in chunks}


def citations_from_json(items, chunks: list[RetrievedChunk]) -> list[Citation]:
    """Keep only structured citations that reference a retrieved chunk."""
    if not isinstance(items, list):
        return []
    known = _retrieved_chunk_ids(chunks)
    citations: list[Citation] = []
    seen: set[tuple[str, str, str]] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        chunk_id = str(item.get("chunk_id") or "")
        if chunk_id not in known:
            continue
        citation = Citation(
            source_file=str(item.get("source_file") or ""),
            section=str(item.get("section") or ""),
            chunk_id=chunk_id,
        )
        key = (citation.source_file, citation.section, citation.chunk_id)
        if key not in seen:
            seen.add(key)
            citations.append(citation)
    return citations


def citations_from_answer(answer: str, chunks: list[RetrievedChunk]) -> list[Citation]:
    """Extract inline ``[source_file | section | chunk_id]`` citations from text."""
    known = _retrieved_chunk_ids(chunks)
    citations: list[Citation] = []
    seen: set[tuple[str, str, str]] = set()
    for match in CITATION_RE.finditer(answer):
        source, section, chunk_id = (part.strip() for part in match.groups())
        if chunk_id not in known:
            continue
        citation = Citation(source_file=source, section=section, chunk_id=chunk_id)
        key = (citation.source_file, citation.section, citation.chunk_id)
        if key not in seen:
            seen.add(key)
            citations.append(citation)
    return citations


def grounding_violations(answer: str, chunks: list[RetrievedChunk]) -> list[str]:
    """snake_case identifiers in the answer absent from every retrieved chunk.

    Conservative scan: only ``snake_case_x(``-style identifiers are flagged, which
    avoids prose like "when (see...)" while still catching invented API calls.
    """
    context = " ".join(chunk.content for chunk in chunks).lower()
    violations = {
        match.group(1)
        for match in IDENTIFIER_RE.finditer(answer)
        if "_" in match.group(1) and match.group(1).lower() not in context
    }
    return sorted(violations)


def _parse_structured(
    data: dict, raw, chunks: list[RetrievedChunk]
) -> tuple[str, list[Citation], float, bool] | None:
    """Validate a structured dict into generation fields, or None on failure."""
    answer = str(data.get("answer") or "").strip()
    if not answer:
        return None
    citations = citations_from_json(data.get("citations"), chunks)
    if not citations:
        citations = citations_from_answer(answer, chunks)
    try:
        confidence = float(data.get("confidence", 0.5))
    except (TypeError, ValueError):
        confidence = 0.5
    confidence = max(0.0, min(1.0, confidence))
    return answer, citations, confidence, bool(data.get("insufficient_evidence", False))


def _parse_text(
    raw, chunks: list[RetrievedChunk]
) -> tuple[str, list[Citation], float, bool] | None:
    """Treat plain text as the answer; None on empty or raw-JSON-looking output."""
    if not isinstance(raw, str):
        return None
    answer = raw.strip()
    if not answer or _looks_like_raw_json(answer):
        return None
    return answer, citations_from_answer(answer, chunks), 0.5, False


def _to_str(raw) -> str:
    return raw if isinstance(raw, str) else json.dumps(raw)


def generate(
    config,
    query: str,
    chunks: list[RetrievedChunk],
    client,
    max_context_chars: int | None = None,
) -> GenerationResult:
    """Ask the chat model to answer ``query`` from ``chunks``; structured result."""
    if not chunks:
        return GenerationResult(
            answer=RETRIEVAL_GATE_REFUSAL,
            citations=[],
            confidence=0.0,
            insufficient_evidence=True,
            refusal="retrieval_gate",
        )

    limit = (
        max_context_chars if max_context_chars is not None else config.max_context_chars
    )
    messages = build_messages(query, chunks, max_context_chars=limit)
    raw = client.respond(messages)

    data = raw if isinstance(raw, dict) else _extract_json(raw)
    parsed = (
        _parse_structured(data, raw, chunks)
        if data is not None
        else _parse_text(raw, chunks)
    )
    if parsed is None:
        return GenerationResult(
            answer=FORMATTING_FALLBACK,
            citations=[],
            confidence=0.0,
            insufficient_evidence=True,
            refusal="formatting_failure",
            raw_response=_to_str(raw),
        )

    answer, citations, confidence, insufficient = parsed
    violations = grounding_violations(answer, chunks)
    refusal = "generation_gate" if insufficient else None
    if violations:
        refusal = "grounding_gate"
        answer = GENERATION_GATE_REFUSAL
        citations = []
        confidence = 0.0
        insufficient = True

    return GenerationResult(
        answer=answer,
        citations=citations,
        confidence=confidence,
        insufficient_evidence=bool(insufficient or violations),
        refusal=refusal,
        grounding_violations=violations,
        raw_response=_to_str(raw),
    )
