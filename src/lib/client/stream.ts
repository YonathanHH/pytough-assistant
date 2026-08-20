import type { ChatStreamEvent } from "@/lib/types";

/**
 * Reads the NDJSON stream from `/api/chat`.
 *
 * A network chunk boundary can land in the middle of a JSON line, so the tail of each
 * read is buffered until its newline arrives. Parsing eagerly here would drop roughly
 * one event in every few hundred — rare enough to look like a flaky model rather than
 * a client bug, which is exactly why it is worth handling explicitly.
 */
export async function* readChatStream(
  response: Response,
): AsyncGenerator<ChatStreamEvent, void, void> {
  if (!response.body) throw new Error("The server returned an empty response.");

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          yield JSON.parse(trimmed) as ChatStreamEvent;
        } catch {
          // A malformed line is not worth killing the stream over.
        }
      }
    }

    const tail = buffer.trim();
    if (tail) {
      try {
        yield JSON.parse(tail) as ChatStreamEvent;
      } catch {
        /* ignore a truncated final line */
      }
    }
  } finally {
    reader.releaseLock();
  }
}
