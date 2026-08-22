import { loadConfig } from "../config";
import { formatMemory, recall, remember } from "../memory/store";
import { type ContentPart, type Message, completeStream } from "../openrouter";
import { retrieve } from "../retrieval/search";
import { IndexMissingError } from "../retrieval/store";
import type { ChatStreamEvent, ChatTurn } from "../types";
import { REFUSAL_SENTENCE, buildUserMessage, systemPrompt, toCitations } from "./prompt";

/**
 * Orchestrates one assistant turn: recall, retrieve, gate, prompt, stream, remember.
 *
 * Emits NDJSON events (see `ChatStreamEvent`). `sources` is emitted *before* the first
 * token so the UI can render the citation panel while the model is still thinking —
 * and so a refusal still shows what was retrieved, letting the user judge the call.
 */

/** How many prior turns are replayed to the model. Keeps the free-tier context sane. */
const HISTORY_TURNS = 6;

export interface AnswerOptions {
  question: string;
  history?: ChatTurn[];
  images?: string[];
  /** Groups exchanges in long-term memory. Omit to skip reading and writing memory. */
  sessionId?: string;
  signal?: AbortSignal;
}

export async function* answer(options: AnswerOptions): AsyncGenerator<ChatStreamEvent> {
  const config = loadConfig();
  const question = options.question.trim();
  const images = options.images ?? [];
  const sessionId = options.sessionId?.trim() ?? "";
  const useMemory = Boolean(sessionId) && config.MEMORY_ENABLED;

  if (!question && images.length === 0) {
    yield { type: "error", message: "Ask a question first." };
    return;
  }

  // Retrieval and recall both start from the same embedded question and neither
  // depends on the other, so they overlap. Recall must never be able to break an
  // answer, hence the catch.
  const recallPromise = useMemory
    ? recall(question, { sessionId }).catch(() => [])
    : Promise.resolve([]);

  let retrieval: Awaited<ReturnType<typeof retrieve>>;
  try {
    retrieval = await retrieve(question || "PyTOUGH", { signal: options.signal });
  } catch (error) {
    if (error instanceof IndexMissingError) {
      yield { type: "error", message: error.message };
      return;
    }
    throw error;
  }

  const citations = toCitations(retrieval.results);
  const recalled = await recallPromise;

  // A turn with an image goes to the vision model; text-only turns go to the larger
  // text model, which is markedly better at writing code.
  const model = images.length > 0 ? config.OPENROUTER_VISION_MODEL : config.OPENROUTER_CHAT_MODEL;

  yield {
    type: "sources",
    citations,
    confidence: retrieval.confidence,
    model,
    memory: recalled.map((entry) => ({
      id: entry.id,
      question: entry.question,
      similarity: entry.similarity,
      sameSession: entry.sameSession,
      refused: entry.refused,
      createdAt: entry.createdAt,
    })),
  };

  // --- gate ---
  // With an image attached the user's own screenshot is evidence, so a weak corpus
  // match is not on its own a reason to refuse.
  if (retrieval.insufficient && images.length === 0) {
    const message = `${REFUSAL_SENTENCE} Nothing in the indexed PyTOUGH or TOUGH2 documentation matched this question closely enough to answer from. The closest passages found are listed under Sources — try naming the PyTOUGH class or method you are working with.`;
    yield { type: "refusal", message };

    // Recording refusals is what stops the same dead end being explored twice.
    if (useMemory) {
      await remember({ sessionId, question, answer: message, citations, refused: true });
    }
    yield { type: "done", finishReason: "insufficient_evidence" };
    return;
  }

  // --- prompt ---
  const messages: Message[] = [{ role: "system", content: systemPrompt() }];

  for (const turn of (options.history ?? []).slice(-HISTORY_TURNS)) {
    // Replay history as plain text: past images are not re-sent, which keeps the
    // payload small and avoids re-billing the vision context every turn.
    if (turn.content.trim()) messages.push({ role: turn.role, content: turn.content });
  }

  // Exchanges already replayed verbatim in `history` would be duplicated by recall.
  const inHistory = new Set(
    (options.history ?? []).map((t) => t.content.trim().toLowerCase()),
  );
  const memoryBlock = formatMemory(
    recalled.filter((entry) => !inHistory.has(entry.question.trim().toLowerCase())),
  );

  const userText = buildUserMessage(question, citations, memoryBlock);
  if (images.length > 0) {
    const parts: ContentPart[] = [{ type: "text", text: userText }];
    for (const dataUrl of images) parts.push({ type: "image_url", image_url: { url: dataUrl } });
    messages.push({ role: "user", content: parts });
  } else {
    messages.push({ role: "user", content: userText });
  }

  // --- stream ---
  let finishReason: string | null = null;
  let full = "";
  try {
    for await (const chunk of completeStream({
      model,
      messages,
      temperature: config.GENERATION_TEMPERATURE,
      maxTokens: config.MAX_OUTPUT_TOKENS,
      signal: options.signal,
    })) {
      if (chunk.delta) {
        full += chunk.delta;
        yield { type: "delta", text: chunk.delta };
      }
      if (chunk.finishReason) finishReason = chunk.finishReason;
    }
  } catch (error) {
    yield { type: "error", message: describeError(error) };
    yield { type: "done", finishReason: "error" };
    return;
  }

  // --- remember ---
  // Only complete answers are stored. An aborted stream is a partial thought, and
  // recalling half a code sample later would be worse than recalling nothing.
  if (useMemory && full.trim() && !options.signal?.aborted && finishReason !== "error") {
    await remember({ sessionId, question, answer: full, citations, refused: false });
  }

  yield { type: "done", finishReason };
}

function describeError(error: unknown): string {
  if (!(error instanceof Error)) return "The model request failed.";

  if (error.message.includes("OPENROUTER_API_KEY")) return error.message;

  const status = (error as { status?: number }).status;
  if (status === 429) {
    return "OpenRouter rate-limited the free model. Free models allow roughly 20 requests per minute and a limited daily total — wait a moment and retry.";
  }
  if (status === 402) {
    return "OpenRouter reports insufficient credit. The configured models are free tier; check that the model IDs in .env still end with `:free`.";
  }
  if (status === 404) {
    return "OpenRouter does not recognise the configured model ID. Check OPENROUTER_CHAT_MODEL and OPENROUTER_VISION_MODEL in .env.";
  }
  return `The model request failed: ${error.message}`;
}
