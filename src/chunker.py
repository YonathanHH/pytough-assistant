"""Chunking and chunk metadata construction."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from pathlib import Path

from .parse import ParsedDocument

HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
CODE_DECL_RE = re.compile(r"^(class|def)\s+\w+")


def make_chunk_id(source_file: str, heading_path: str, part: int = 0) -> str:
    """Stable ID from location, stable across body-text edits."""
    suffix = "" if part == 0 else f"~{part}"
    digest = hashlib.sha256(f"{source_file}#{heading_path}{suffix}".encode())
    return digest.hexdigest()[:16]


@dataclass
class Chunk:
    source_file: str
    source_type: str
    section: str
    title: str
    heading_path: str
    authority_level: str
    page: str | None
    version: str
    chunk_id: str
    content: str

    def metadata(self) -> dict[str, str]:
        """ChromaDB metadata (JSON primitives only; ``page`` dropped when null)."""
        meta: dict[str, str] = {
            "source_file": self.source_file,
            "source_type": self.source_type,
            "title": self.title,
            "section": self.section,
            "heading_path": self.heading_path,
            "authority_level": self.authority_level,
            "version": self.version,
            "chunk_id": self.chunk_id,
        }
        if self.page is not None:
            meta["page"] = self.page
        return meta


def heading_sections(text: str) -> list[tuple[str, str]]:
    """Split text into (heading_path, content) at every heading.

    Tolerant of disordered levels: ``## Problem`` followed by ``# Goal``
    yields ``Goal`` as its own section, not a child of ``Problem``.
    """
    sections: list[tuple[str, str]] = []
    stack: list[tuple[int, str]] = []
    current: tuple[str, list[str]] | None = None
    for line in text.split("\n"):
        match = HEADING_RE.match(line)
        if match:
            level = len(match.group(1))
            heading = match.group(2).strip()
            while stack and stack[-1][0] >= level:
                stack.pop()
            stack.append((level, heading))
            path = " > ".join(h for _, h in stack)
            if current is not None:
                sections.append(current)
            current = (path, [])
        elif current is not None:
            current[1].append(line)
    if current is not None:
        sections.append(current)
    return [
        (path, "\n".join(lines).strip())
        for path, lines in sections
        if "\n".join(lines).strip()
    ]


def split_long(text: str, max_chars: int, overlap_chars: int) -> list[str]:
    """Split an over-long section on paragraph boundaries with overlap."""
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    pieces: list[str] = []
    buffer: list[str] = []
    size = 0
    for para in paragraphs:
        if not buffer or size + len(para) <= max_chars:
            buffer.append(para)
            size += len(para) + 2
        else:
            joined = "\n\n".join(buffer)
            pieces.append(joined)
            carry = joined[-overlap_chars:] if overlap_chars > 0 else ""
            buffer = [carry, para] if carry else [para]
            size = len(carry) + len(para) + 2
    if buffer:
        pieces.append("\n\n".join(buffer))
    return pieces


def code_sections(text: str) -> list[tuple[str, str]]:
    """Split raw Python source at top-level ``class``/``def`` declarations."""
    lines = text.split("\n")
    boundaries = [
        i
        for i, line in enumerate(lines)
        if CODE_DECL_RE.match(line) and not line[:1].isspace()
    ]
    if not boundaries:
        return [("module", text)]
    sections: list[tuple[str, str]] = []
    starts = [0] + boundaries
    ends = boundaries + [len(lines)]
    for index, (start, end) in enumerate(zip(starts, ends)):
        content = "\n".join(lines[start:end]).strip()
        if not content:
            continue
        heading = "module docstring" if index == 0 else lines[start].strip()
        sections.append((heading, content))
    return sections


def chunk_document(
    doc: ParsedDocument,
    version: str,
    max_chars: int = 2000,
    overlap_chars: int = 100,
) -> list[Chunk]:
    """Chunk one parsed document according to its ``source_type``."""
    if doc.source_type in ("doc-glossary", "api-index"):
        parts: list[tuple[str, str]] = [(doc.title, doc.text)]
    elif doc.source_type == "raw-code":
        module = Path(doc.source_file).stem
        parts = [
            (f"{module} > {heading}", content)
            for heading, content in code_sections(doc.text)
        ]
    else:
        parts = heading_sections(doc.text)

    chunks: list[Chunk] = []
    seen: dict[str, int] = {}
    for heading_path, content in parts:
        if not content:
            continue
        if heading_path in seen:
            seen[heading_path] += 1
            heading_path = f"{heading_path} ({seen[heading_path]})"
        else:
            seen[heading_path] = 1
        pieces = (
            [content]
            if len(content) <= max_chars
            else split_long(content, max_chars, overlap_chars)
        )
        for part, piece in enumerate(pieces):
            chunks.append(
                Chunk(
                    source_file=doc.source_file,
                    source_type=doc.source_type,
                    section=doc.section,
                    title=doc.title,
                    heading_path=heading_path,
                    authority_level=doc.authority_level,
                    page=None,
                    version=version,
                    chunk_id=make_chunk_id(doc.source_file, heading_path, part),
                    content=piece,
                )
            )
    return chunks
