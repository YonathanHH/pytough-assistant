import { Agent, setGlobalDispatcher } from "undici";
import { loadConfig, requireApiKey } from "./config";

/**
 * Minimal OpenRouter client.
 *
 * OpenRouter speaks the OpenAI chat-completions wire format, so one client covers both
 * the text model and the vision model — they differ only by the `model` field and by
 * whether the message content is a string or an array of parts.
 *
 * The free tier rate-limits aggressively (429 with `Retry-After`), so every request
 * goes through a bounded exponential backoff. Without this, a 349-page ingest dies
 * roughly 20 pages in.
 */

export interface TextPart {
  type: "text";
  text: string;
}
export interface ImagePart {
  type: "image_url";
  image_url: { url: string };
}
export type ContentPart = TextPart | ImagePart;

export interface Message {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface CompletionOptions {
  model: string;
  messages: Message[];
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /**
   * Some free models (NVIDIA Nemotron nano/nano-a3b in particular) default to an
   * internal reasoning pass that OpenRouter meters against `max_tokens` — on a
   * multi-passage reranking prompt the reasoning alone can exhaust the budget and
   * leave `content` empty with `finish_reason: "length"`, even though the model
   * never got to write the answer. `reasoning: { enabled: false }` is OpenRouter's
   * unified switch for this; harmless to send to a model that has no reasoning mode.
   */
  disableReasoning?: boolean;
}

export class OpenRouterError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body?: string,
  ) {
    super(message);
    this.name = "OpenRouterError";
  }
}

const MAX_ATTEMPTS = 5;
const BASE_DELAY_MS = 1_500;

/**
 * Keep-alive connection pool for OpenRouter.
 *
 * Node's default dispatcher tears the socket down between requests, so every call pays
 * a fresh TCP handshake plus a full TLS negotiation — roughly 200-400 ms to a distant
 * host. That is invisible on one chat turn and very much not invisible across a
 * 200-page vision-OCR ingest, where it is pure serial overhead on every page.
 *
 * `bodyTimeout: 0` because a streamed completion can legitimately pause between tokens
 * while the model thinks, and the default 300 s body timeout would abort a long answer.
 */
let dispatcherInstalled = false;
function installDispatcher() {
  if (dispatcherInstalled) return;
  dispatcherInstalled = true;
  try {
    setGlobalDispatcher(
      new Agent({
        keepAliveTimeout: 60_000,
        keepAliveMaxTimeout: 120_000,
        connections: 8,
        bodyTimeout: 0,
        headersTimeout: 120_000,
      }),
    );
  } catch {
    // Not fatal: without a custom dispatcher every request just opens a new socket.
    dispatcherInstalled = false;
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

/** 429 and 5xx are worth retrying; 4xx otherwise means the request itself is wrong. */
function isRetryable(status: number): boolean {
  return status === 429 || status === 408 || status >= 500;
}

async function request(body: unknown, stream: boolean, signal?: AbortSignal): Promise<Response> {
  const config = loadConfig();
  const apiKey = requireApiKey(config);
  installDispatcher();

  let lastError: OpenRouterError | null = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    const response = await fetch(`${config.OPENROUTER_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        // OpenRouter uses these for attribution on free models.
        "HTTP-Referer": config.OPENROUTER_SITE_URL,
        "X-Title": config.OPENROUTER_APP_NAME,
      },
      body: JSON.stringify(body),
      signal,
    });

    if (response.ok) return response;

    const text = await response.text().catch(() => "");
    lastError = new OpenRouterError(
      `OpenRouter responded ${response.status} ${response.statusText}`,
      response.status,
      text.slice(0, 800),
    );

    if (!isRetryable(response.status) || attempt === MAX_ATTEMPTS - 1) break;

    // Honour Retry-After when the server sends it; otherwise exponential backoff.
    const retryAfter = Number(response.headers.get("retry-after"));
    const delay = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter * 1000
      : BASE_DELAY_MS * 2 ** attempt;
    await sleep(delay, signal);
  }

  throw lastError ?? new OpenRouterError("OpenRouter request failed", 0);
}

/** Blocking completion. Used by the ingest vision pass and the reranker. */
export async function complete(options: CompletionOptions): Promise<string> {
  const response = await request(
    {
      model: options.model,
      messages: options.messages,
      temperature: options.temperature ?? 0.1,
      max_tokens: options.maxTokens ?? 4096,
      ...(options.disableReasoning ? { reasoning: { enabled: false } } : {}),
    },
    false,
    options.signal,
  );

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  return json.choices?.[0]?.message?.content ?? "";
}

export interface StreamChunk {
  delta: string;
  finishReason: string | null;
}

/**
 * Streaming completion, yielding text deltas as they arrive.
 *
 * Parses SSE by hand rather than pulling in a dependency: the format is
 * `data: {json}\n\n`, terminated by `data: [DONE]`.
 */
export async function* completeStream(
  options: CompletionOptions,
): AsyncGenerator<StreamChunk, void, void> {
  const response = await request(
    {
      model: options.model,
      messages: options.messages,
      temperature: options.temperature ?? 0.2,
      max_tokens: options.maxTokens ?? 2400,
      stream: true,
    },
    true,
    options.signal,
  );

  if (!response.body) throw new OpenRouterError("OpenRouter returned an empty stream", 0);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE events are separated by a blank line. Keep the trailing partial event.
      const events = buffer.split("\n\n");
      buffer = events.pop() ?? "";

      for (const event of events) {
        for (const line of event.split("\n")) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;
          const payload = trimmed.slice(5).trim();
          if (payload === "" || payload === "[DONE]") continue;

          let parsed: {
            choices?: Array<{
              delta?: { content?: string | null };
              finish_reason?: string | null;
            }>;
          };
          try {
            parsed = JSON.parse(payload);
          } catch {
            // OpenRouter interleaves `: OPENROUTER PROCESSING` keep-alive comments.
            continue;
          }

          const choice = parsed.choices?.[0];
          const delta = choice?.delta?.content;
          if (delta) yield { delta, finishReason: null };
          if (choice?.finish_reason) {
            yield { delta: "", finishReason: choice.finish_reason };
          }
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
