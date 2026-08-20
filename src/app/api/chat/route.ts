import { type NextRequest } from "next/server";
import { answer } from "@/lib/chat/answer";
import type { ChatStreamEvent, ChatTurn } from "@/lib/types";

/**
 * POST /api/chat — streams one assistant turn as NDJSON.
 *
 * NDJSON rather than SSE because the client needs three different event shapes
 * (`sources`, `delta`, `done`) and one JSON object per line is the least machinery that
 * carries all three. `sources` arrives first so the citation panel renders before the
 * model has produced a single token.
 */

// Local ONNX embeddings and the native canvas binding cannot run on the edge runtime.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Guard rails on the request body: images are the expensive part. */
const MAX_IMAGES = 4;
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
const MAX_QUESTION_CHARS = 8000;

interface ChatRequestBody {
  question?: unknown;
  history?: unknown;
  images?: unknown;
  sessionId?: unknown;
}

export async function POST(request: NextRequest) {
  let body: ChatRequestBody;
  try {
    body = (await request.json()) as ChatRequestBody;
  } catch {
    return Response.json({ error: "Request body must be JSON." }, { status: 400 });
  }

  const question = typeof body.question === "string" ? body.question.slice(0, MAX_QUESTION_CHARS) : "";
  const history = parseHistory(body.history);
  const images = parseImages(body.images);
  // Groups exchanges in long-term memory. The client generates it and keeps it in
  // localStorage; an absent or malformed id simply means this turn is not remembered.
  const sessionId =
    typeof body.sessionId === "string" && /^[\w-]{1,64}$/.test(body.sessionId)
      ? body.sessionId
      : undefined;

  if (typeof images === "string") {
    return Response.json({ error: images }, { status: 400 });
  }
  if (!question.trim() && images.length === 0) {
    return Response.json({ error: "Ask a question first." }, { status: 400 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: ChatStreamEvent) => {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      };

      try {
        for await (const event of answer({
          question,
          history,
          images,
          sessionId,
          signal: request.signal,
        })) {
          send(event);
        }
      } catch (error) {
        // The client aborting is normal, not an error worth reporting back.
        if (!request.signal.aborted) {
          send({
            type: "error",
            message: error instanceof Error ? error.message : "Unexpected server error.",
          });
          send({ type: "done", finishReason: "error" });
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      // Streaming dies behind nginx-style buffering proxies without this.
      "X-Accel-Buffering": "no",
    },
  });
}

function parseHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item): ChatTurn[] => {
    if (typeof item !== "object" || item === null) return [];
    const turn = item as Record<string, unknown>;
    if (turn.role !== "user" && turn.role !== "assistant") return [];
    if (typeof turn.content !== "string") return [];
    return [{ role: turn.role, content: turn.content.slice(0, MAX_QUESTION_CHARS) }];
  });
}

/** Returns the validated data URLs, or an error string. */
function parseImages(raw: unknown): string[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return "`images` must be an array of data URLs.";
  if (raw.length > MAX_IMAGES) return `At most ${MAX_IMAGES} images per message.`;

  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return "Each image must be a data URL string.";
    if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/.test(item)) {
      return "Images must be base64 data URLs of type png, jpeg, webp, or gif.";
    }
    // base64 is 4 characters per 3 bytes.
    if ((item.length * 3) / 4 > MAX_IMAGE_BYTES) {
      return `Each image must be under ${Math.round(MAX_IMAGE_BYTES / 1024 / 1024)} MB.`;
    }
    out.push(item);
  }
  return out;
}
