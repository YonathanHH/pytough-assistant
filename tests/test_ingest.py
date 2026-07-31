"""End-to-end ingestion tests against a real ChromaDB persistent client."""

from __future__ import annotations

from pathlib import Path

from src.config import build_config
from src.ingest import build_parser, run_ingest, snapshot_version
from tests.conftest import FakeEmbedder


def _config(tiny_corpus: Path, tmp_path: Path, **kwargs):
    return build_config(
        raw_dir=tiny_corpus,
        chroma_dir=tmp_path / "chroma",
        **kwargs,
    )


def _client(chroma_dir: Path):
    import chromadb

    return chromadb.PersistentClient(path=str(chroma_dir))


def _collect(chroma_dir: Path):
    return _client(chroma_dir).get_or_create_collection("pytough_docs")


def test_ingest_excludes_raw_code_by_default(tiny_corpus, tmp_path):
    config = _config(tiny_corpus, tmp_path)
    embedder = FakeEmbedder()
    report = run_ingest(config, embedder, _client(tmp_path / "chroma"))

    assert report.documents_read == 4  # Intro, block, run, API_INDEX
    assert report.raw_code_excluded == 1  # t2tiny.md
    assert report.chunks_written == 7  # 2 + 1 + 3 + 1
    assert report.failures == []
    assert report.version == "2026-07-31" or len(report.version) == 10
    assert report.collection == "pytough_docs"

    stored = _collect(tmp_path / "chroma").get()
    ids = stored["ids"]
    assert len(ids) == 7
    assert len(set(ids)) == 7
    metas = stored["metadatas"]
    assert all(m["chunk_id"] == i for m, i in zip(metas, ids))
    assert all(
        m["source_type"] in {"doc-guide", "doc-glossary", "api-index"} for m in metas
    )
    assert all("page" not in m for m in metas)
    assert any(m["source_file"] == "glossary/001_block.md" for m in metas)


def test_ingest_is_idempotent(tiny_corpus, tmp_path):
    config = _config(tiny_corpus, tmp_path)
    client = _client(tmp_path / "chroma")
    first = run_ingest(config, FakeEmbedder(), client)
    second = run_ingest(config, FakeEmbedder(), client)
    assert first.chunks_written == second.chunks_written == 7
    ids_first = set(_collect(tmp_path / "chroma").get()["ids"])
    ids_second = set(_collect(tmp_path / "chroma").get()["ids"])
    assert ids_first == ids_second


def test_reset_rebuilds_collection(tiny_corpus, tmp_path):
    config = _config(tiny_corpus, tmp_path)
    client = _client(tmp_path / "chroma")
    run_ingest(config, FakeEmbedder(), client)
    pre_ids = set(_collect(tmp_path / "chroma").get()["ids"])

    report = run_ingest(config, FakeEmbedder(), client, reset=True)
    assert report.reset is True
    post_ids = set(_collect(tmp_path / "chroma").get()["ids"])
    assert len(post_ids) == 7
    assert post_ids == pre_ids


def test_include_source_code(tiny_corpus, tmp_path):
    config = _config(tiny_corpus, tmp_path, include_source_code=True)
    report = run_ingest(config, FakeEmbedder(), _client(tmp_path / "chroma"))

    assert report.documents_read == 5
    assert report.raw_code_excluded == 0
    assert report.chunks_written == 10  # +3 raw-code chunks
    metas = _collect(tmp_path / "chroma").get()["metadatas"]
    assert any(m["source_type"] == "raw-code" for m in metas)
    assert any(m["authority_level"] == "authoritative" for m in metas)


def test_failures_are_reported_not_fatal(tiny_corpus, tmp_path, monkeypatch):
    config = _config(tiny_corpus, tmp_path)

    def failing(path, root):
        if path.name == "001_block.md":
            raise OSError("boom")
        from src.parse import read_document as real_read

        return real_read(path, root)

    monkeypatch.setattr("src.ingest.read_document", failing)
    report = run_ingest(config, FakeEmbedder(), _client(tmp_path / "chroma"))

    assert any("001_block.md" in path for path, _ in report.failures)
    assert report.documents_read == 3
    metas = _collect(tmp_path / "chroma").get()["metadatas"]
    assert all(m["source_file"] != "glossary/001_block.md" for m in metas)


def test_batch_embed_batching(tiny_corpus, tmp_path):
    config = _config(tiny_corpus, tmp_path)
    embedder = FakeEmbedder()
    run_ingest(config, embedder, _client(tmp_path / "chroma"))
    assert any(len(batch) == 7 for batch in embedder.calls)


def test_batch_size_batching(tiny_corpus, tmp_path):
    config = build_config(
        raw_dir=tiny_corpus,
        chroma_dir=tmp_path / "chroma",
        batch_size=3,
    )
    embedder = FakeEmbedder()
    run_ingest(config, embedder, _client(tmp_path / "chroma"))
    assert [len(batch) for batch in embedder.calls] == [3, 3, 1]


def test_snapshot_version(tiny_corpus):
    paths = sorted(tiny_corpus.rglob("*.md"))
    version = snapshot_version(paths)
    assert len(version) == 10
    assert version[4] == "-" and version[7] == "-"


def test_cli_parser_args():
    parser = build_parser()
    args = parser.parse_args(
        ["--reset", "--include-source-code", "--corpus", "/x", "--collection", "c"]
    )
    assert args.reset is True
    assert args.include_source_code is True
    assert str(args.corpus) == "/x"
    assert args.collection == "c"
    default = parser.parse_args([])
    assert default.reset is False
    assert default.include_source_code is False
    assert default.corpus is None


def test_cli_help_runs():
    import subprocess
    import sys

    result = subprocess.run(
        [sys.executable, "-m", "src.ingest", "--help"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0
    assert "--include-source-code" in result.stdout
