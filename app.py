"""Streamlit UI for the PyTOUGH RAG assistant.

Run with ``streamlit run app.py``.

Retrieval is always local: Ollama serves the embedding model and ChromaDB holds
the index. Answer generation runs either on the local Ollama chat model or on
the Google Gemini API (only the retrieved chunks are sent). Gemini requires a
GEMINI_API_KEY in the environment or a ``.env`` file (see ``.env.example``).
"""

from __future__ import annotations

import requests
import streamlit as st

from src.config import build_config
from src.embedding import OllamaEmbedder
from src.gemini import GEMINI_SETUP_MESSAGE, gemini_available
from src.generator import generate, make_chat_client
from src.retrieve import RetrievedChunk, retrieve

PROVIDER_GEMINI = "Gemini API"
PROVIDER_OLLAMA = "Ollama (local)"
PROVIDERS = (PROVIDER_GEMINI, PROVIDER_OLLAMA)
PROVIDER_KEYS = {PROVIDER_GEMINI: "gemini", PROVIDER_OLLAMA: "ollama"}

UNVERIFIED_EXPLAINER = (
    "I could not verify a complete answer from the available PyTOUGH knowledge base."
)
EVIDENCE_EXCERPT_CHARS = 500

st.set_page_config(
    page_title="PyTOUGH Assistant",
    layout="centered",
    initial_sidebar_state="expanded",
)

config = build_config()


@st.cache_resource(show_spinner=False)
def _chroma_client():
    import chromadb

    return chromadb.PersistentClient(path=str(config.chroma_dir))


def available_chat_models() -> list[str]:
    """Local chat models from Ollama; falls back to the configured default."""
    try:
        response = requests.get(f"{config.ollama_url}/api/tags", timeout=3)
        response.raise_for_status()
        models = [m["name"] for m in response.json().get("models", [])]
        models = [m for m in models if "nomic-embed" not in m]
        return models or [config.chat_model]
    except requests.RequestException:
        return [config.chat_model]


def confidence_label(value: float) -> str:
    if value >= 0.7:
        return "High"
    if value >= 0.4:
        return "Medium"
    return "Low"


def evidence_excerpt(chunk: RetrievedChunk) -> str:
    text = chunk.excerpt
    if len(text) > EVIDENCE_EXCERPT_CHARS:
        text = text[:EVIDENCE_EXCERPT_CHARS].rstrip() + "\u2026"
    return text


def run_pipeline(
    query: str, provider_key: str, model: str, top_k: int, min_score: float
):
    embedder = OllamaEmbedder(config.ollama_url, config.embedding_model)
    retrieval = retrieve(
        config, query, embedder, _chroma_client(), top_k=top_k, min_score=min_score
    )
    chat_client = make_chat_client(config, provider=provider_key)
    result = generate(config, query, retrieval.chunks, chat_client)
    return result, retrieval


def render_message(message: dict, show_evidence: bool) -> None:
    role = message["role"]
    with st.chat_message(role):
        st.markdown(message["content"])
        if role != "assistant":
            return

        if message.get("insufficient_evidence"):
            st.warning(UNVERIFIED_EXPLAINER)

        if message.get("citations"):
            st.markdown("**Sources**")
            for citation in message["citations"]:
                st.markdown(f"- `{citation.source_file}` — {citation.section}")

        confidence = float(message.get("confidence", 1.0))
        with st.expander("Technical evidence"):
            st.caption(f"Confidence: {confidence_label(confidence)}")
            citations = message.get("citations") or []
            if citations:
                chunk_ids = ", ".join(f"`{c.chunk_id}`" for c in citations)
                st.caption(f"Chunk IDs: {chunk_ids}")

        chunks = message.get("chunks") or []
        if chunks and (show_evidence or message.get("insufficient_evidence")):
            with st.expander("Retrieved evidence"):
                for chunk in chunks:
                    location = chunk.heading_path
                    if chunk.page:
                        location = f"{location} (page {chunk.page})"
                    st.markdown(
                        f"**{chunk.source_file}** · `{location}`\n\n"
                        f"score {chunk.score:.3f} · chunk `{chunk.chunk_id}`\n\n"
                        f"> {evidence_excerpt(chunk)}"
                    )


with st.sidebar:
    st.title("PyTOUGH Assistant")
    st.caption("RAG with local retrieval and cited sources.")

    provider = st.selectbox(
        "Answer provider",
        options=PROVIDERS,
        index=0,
        help="Gemini API (cloud, needs GEMINI_API_KEY) or a local Ollama model.",
    )
    if provider == PROVIDER_OLLAMA:
        models = available_chat_models()
        default_index = (
            models.index(config.chat_model) if config.chat_model in models else 0
        )
        model = st.selectbox(
            "Chat model",
            options=models,
            index=default_index,
            help="Local Ollama model",
        )
        st.caption(f"Ollama: `{config.ollama_url}`")
    else:
        model = config.gemini_model
        st.caption(f"Gemini model: `{model}` (override via GEMINI_MODEL)")
        if not gemini_available():
            st.caption("GEMINI_API_KEY not set — see `.env.example`.")

    top_k = st.slider(
        "Retrieved chunks (top-k)",
        min_value=1,
        max_value=10,
        value=5,
        help="How many evidence chunks to pull from the index.",
    )
    min_score = st.slider(
        "Score threshold",
        min_value=0.0,
        max_value=0.95,
        value=0.45,
        step=0.05,
        help="Cosine-similarity gate; weaker hits are treated as no evidence.",
    )
    show_evidence = st.checkbox(
        "Show retrieved evidence",
        value=True,
        help="Display the evidence chunks behind each answer.",
    )

    if st.button(
        "Clear conversation", key="clear_conversation", use_container_width=True
    ):
        st.session_state.messages = []
        st.rerun()

    st.divider()
    st.caption("Embedding: `nomic-embed-text` (local, Ollama)")
    st.caption(f"Index: `{config.chroma_dir}`")
    st.caption("Corpus: `../knowledge_base` (read-only)")

st.title("PyTOUGH Assistant")
st.caption("Answers from the local PyTOUGH knowledge base, with sources.")

if "messages" not in st.session_state:
    st.session_state.messages = []

for message in st.session_state.messages:
    render_message(message, show_evidence=show_evidence)

prompt = st.chat_input("Ask about PyTOUGH...")
if prompt:
    provider_key = PROVIDER_KEYS[provider]
    if provider_key == "gemini" and not gemini_available():
        st.error(GEMINI_SETUP_MESSAGE)
        st.stop()

    st.session_state.messages.append({"role": "user", "content": prompt})
    with st.spinner("Searching the knowledge base and writing an answer..."):
        try:
            result, retrieval = run_pipeline(
                prompt, provider_key, model, top_k, min_score
            )
        except requests.exceptions.ConnectionError:
            st.error(
                f"Could not reach Ollama at {config.ollama_url}. Start it with "
                "`ollama serve` and make sure the chat model is pulled "
                f"(`ollama pull {model}`)."
            )
            st.stop()
        except Exception as exc:  # noqa: BLE001 - surface pipeline failures in the UI
            st.error(f"The pipeline failed: {exc}")
            st.stop()

    st.session_state.messages.append(
        {
            "role": "assistant",
            "content": result.answer,
            "citations": result.citations,
            "confidence": result.confidence,
            "insufficient_evidence": result.insufficient_evidence,
            "refusal": result.refusal,
            "chunks": retrieval.chunks,
        }
    )
    st.rerun()
