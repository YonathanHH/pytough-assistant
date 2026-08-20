# Gemini Migration Plan

Date: 2026-07-31

## Problem

The Streamlit UI (`app.py`) can render the raw LLM output as plain text when the
structured-response parser in `src/generator.py` fails: `generate()` falls back
to `answer = raw.strip()`, so a model reply such as `{"answer": ..., "citations":
[...]}` becomes the user-visible answer. The goal is a clean, user-friendly
technical chat response backed by a structured data model, with Google Gemini as
the default answer-generation provider and local Ollama kept as an optional
fallback.

## Current state (inspection)

- **LLM client:** `src/generator.py::OllamaChatClient` — `POST /api/chat` to
  local Ollama; returns the raw message string. It has no `respond()` method
  with a common provider interface yet.
- **Response parsing:** `src/generator.py::_extract_json` tolerates fences and
  trailing prose, but on failure the code path `answer = raw.strip()` can expose
  raw JSON/dict text as the answer. Confidence defaults to `0.5` for plain-text
  replies.
- **Retrieval:** `src/retrieve.py` — ChromaDB cosine search, top-k, score gate,
  `RetrievedChunk` (full `content` + `excerpt`). **Unchanged by this migration.**
- **Embeddings:** `src/embedding.py::OllamaEmbedder` (`nomic-embed-text`).
  **Unchanged.**
- **Streamlit rendering:** `app.py::render_message` — renders `answer` markdown,
  then citations inline (including chunk IDs) and a "Retrieved evidence"
  expander. No provider selector, no confidence label, no "Technical evidence"
  expander, and the unverified warning uses a different message.
- **Requirements:** `requirements.txt` already pins `google-genai==2.12.1` and
  `python-dotenv==1.2.2` (a UTF-16 `pip freeze` dump; both were installed into
  the venv for this migration). `.env` is already in `.gitignore`.

## Design

- **Provider interface:** a chat client exposes `respond(messages) -> str | dict`.
  `OllamaChatClient.respond` wraps the existing `/api/chat` text call.
  `GeminiChatClient.respond` calls `google-genai`
  `client.models.generate_content(...)` with `response_mime_type="application/json"`
  and a `response_schema` (types.Schema) so the SDK returns `response.parsed` as a
  dict; falls back to `response.text`.
- **Normalization:** `generate()` handles `dict` or `str` from `respond()`:
  strip Markdown code fences, parse JSON safely, validate field types, drop
  citations whose `chunk_id` is not among the retrieved chunks, clamp confidence
  to `[0,1]`. If parsing fails (or the text looks like raw JSON/dict), the answer
  becomes a safe user-facing formatting-failure fallback — never raw JSON.
- **Gates:** retrieval gate (no chunks) unchanged; grounding gate unchanged
  (snake_case identifiers absent from retrieved chunks). `insufficient_evidence`
  becomes a **flag only** — the model's own explanation is kept as the answer and
  the UI shows a warning — instead of replacing the answer with a refusal.
- **Data model:** `GenerationResult` keeps `answer`, `citations` (list of
  `Citation` = source_file, section, chunk_id), `confidence`, and
  `insufficient_evidence`, plus diagnostics (`refusal`, `grounding_violations`,
  `raw_response`).
- **Secrets:** `GEMINI_API_KEY` read only from environment or `.env`
  (`python-dotenv`). The key is never stored in `Config`, never logged, and never
  rendered. `.env.example` ships with an empty `GEMINI_API_KEY=`.
- **Data transfer:** only the already-retrieved top-k chunks (bounded by
  `max_context_chars`) are sent to Gemini — never the full knowledge base. This
  is called out in the README and in the UI sidebar caption.
- **Config:** `GEMINI_MODEL` env var, default `gemini-3.5-flash` (Gemini Flash),
  configurable via the same env and (for the CLI) `--provider`/`--model` flags.

## Files to change

| File | Change |
|---|---|
| `src/config.py` | Add `gemini_model` (env `GEMINI_MODEL`, default `gemini-3.5-flash`) to `Config`/`build_config`. |
| `src/gemini.py` | **New.** `gemini_api_key()`, `gemini_available()`, `ensure_gemini_key()` (raises with setup instructions), `build_response_schema()`, `GeminiChatClient.respond()`. |
| `src/generator.py` | `respond()` on `OllamaChatClient`; refactor `generate()` to normalize `str \| dict`; robust fence/JSON/validation fallback (`FORMATTING_FALLBACK`); never leak raw JSON; new system prompt per migration rules; `insufficient_evidence` = flag only; add `make_chat_client(config, provider)`. |
| `src/generate.py` | Add `--provider gemini\|ollama` and Gemini model support; wire `make_chat_client`. |
| `app.py` | Sidebar provider selector (Gemini API / Ollama local); clear `st.error` with setup instructions when Gemini is selected without a key; new rendering: `st.markdown(answer)`, "Sources" (filename + section only), "Technical evidence" expander (confidence label High/Medium/Low + chunk IDs), "Retrieved evidence" expander with ≤500-char excerpts; unverified warning with the exact required text; never render raw JSON/dict/prompt text. |
| `.env.example` | **New.** Contains only `GEMINI_API_KEY=`. |
| `requirements.txt` | Already contains `google-genai` and `python-dotenv` — no change needed. |
| `.gitignore` | `.env` already ignored — no change needed. |
| `tests/test_generator.py` | Update FakeChatClient to `respond()`; tests for valid dict, fenced JSON, malformed JSON fallback (no raw text leaked), missing key, no-evidence, insufficient-as-flag. |
| `tests/test_gemini.py` | **New.** Unit tests for key helpers, schema, mocked Gemini client (no real API calls). |
| `tests/test_app.py` | Update for new rendering (Sources/Technical evidence/confidence label/warning text); provider selector present; missing-key error path. |
| `README.md` | Gemini setup, `.env` instructions, provider/model config, note that retrieved chunks are sent to Gemini only when Gemini is selected. |
| `docs/RAG_SPEC.md`, `docs/PLAN.md`, `AGENTS.md` | Status/spec notes for the dual-provider design. |

## Risks

1. **Key exposure** — a key could leak via logs, `.env` accidentally committed,
   or config printing. Mitigation: `.env` git-ignored, key only in
   `src/gemini.py` helpers, never in `Config`/CLI output/UI, no logging of the
   key.
2. **Raw JSON leak** — if normalization fails and the answer is set to raw text.
   Mitigation: detect JSON/dict-like text and replace with `FORMATTING_FALLBACK`;
   add a regression test asserting no raw JSON reaches the answer.
3. **Gemini structured output** — `response.parsed` may be `None` for some
   models/configs. Mitigation: fall back to `response.text` through the same
   robust JSON parser; the schema path is preferred but never required.
4. **Provider regression** — breaking Ollama while adding Gemini. Mitigation:
   keep `OllamaChatClient` and its `respond()` path, both providers go through the
   same normalization, and existing CLI behavior is preserved behind
   `--provider ollama`.
5. **API cost/privacy** — Gemini is an external service. Mitigation: only top-k
   retrieved chunks are sent, never the full corpus; the sidebar documents it;
   users can switch back to Ollama for fully-offline use.
6. **requirements.txt** — it is a UTF-16 `pip freeze` dump. Only
   `google-genai` and `python-dotenv` were added to it (already present). Do not
   rewrite it.

## Rollback plan

- **Restore previous UI/parsing behavior:** `git checkout app.py
  src/generator.py src/generate.py src/config.py tests/` (the repo has no
  commits yet — keep a manual backup of the pre-migration files, e.g.
  `cp app.py /tmp/opencode/app.py.before-gemini`).
- **Disable Gemini:** set the sidebar provider to "Ollama (local)" or run the CLI
  with `--provider ollama`. No code change required.
- **Remove the new modules:** delete `src/gemini.py`, `.env.example`, and
  `tests/test_gemini.py`; revert `config.py`, `generator.py`, `app.py`.
- **Key hygiene after rollback:** `.env` stays git-ignored; if any test or log
  captured the key, rotate it.
- **Acceptance gate before rollback is needed:** `pytest -q` green, `ruff check .`
  clean, Gemini mode shows the setup error without a key, and Ollama mode
  produces the same output as before the migration.

## Manual checks

1. No `.env` key: run `streamlit run app.py`, select "Gemini API", ask a
   question → clear `st.error` with setup instructions, no model call.
2. Add `.env` with a valid `GEMINI_API_KEY` → Gemini answers with clean text,
   Sources list (filename + section only), confidence label, chunk IDs inside
   "Technical evidence".
3. Select "Ollama (local)" → previous behavior preserved (evidence toggle, no key
   needed).
4. `python -m src.generate "..." --provider ollama` and
   `--provider gemini` (when key is present) both exit 0/1 correctly.
