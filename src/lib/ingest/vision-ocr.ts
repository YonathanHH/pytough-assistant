import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { loadConfig } from "../config";
import { complete } from "../openrouter";
import { toDataUrl } from "../pdf/render";

/**
 * Re-reads a damaged PDF page with the free vision model.
 *
 * Two properties matter more than raw accuracy here:
 *
 * 1. **Transcription, not summary.** A summarising model would quietly drop the
 *    TOUGH2 keyword blocks (ROCKS, PARAM, GENER) that make the manual useful. The
 *    prompt is explicit about reproducing, not condensing.
 * 2. **Caching.** Free-tier daily limits mean an ingest may need several runs. The
 *    cache key is a hash of the rendered PNG, so identical page pixels are never
 *    charged twice, and re-running ingest after a chunker change costs nothing.
 */

const PROMPT = `You are transcribing one page of a technical manual about the TOUGH2 geothermal reservoir simulator and its Python library PyTOUGH.

Reproduce the page as clean Markdown. Rules:
- Transcribe everything. Do NOT summarize, shorten, or comment.
- Preserve tables as Markdown tables. Preserve the exact column values.
- Preserve code, input-file records, and keyword blocks (ROCKS, PARAM, GENER, ELEME, CONNE, etc.) inside fenced code blocks, keeping the original column alignment — the alignment is semantically meaningful in TOUGH2 input files.
- Render equations as LaTeX inside $$ ... $$.
- For a figure or diagram, emit a single line: "Figure: <one-sentence description of what it shows>".
- Keep the page's headings as Markdown headings.
- If the page is blank or contains only a page number, reply with exactly: [BLANK PAGE]

Output only the transcription. No preamble.`;

export interface VisionOcrResult {
  text: string;
  fromCache: boolean;
}

function cacheKey(png: Buffer, model: string): string {
  return createHash("sha256").update(model).update(png).digest("hex");
}

export async function transcribePage(
  png: Buffer,
  options: { signal?: AbortSignal } = {},
): Promise<VisionOcrResult> {
  const config = loadConfig();
  const key = cacheKey(png, config.OPENROUTER_VISION_MODEL);
  const cachePath = path.join(config.visionCacheDir, `${key}.md`);

  try {
    const cached = await fs.readFile(cachePath, "utf8");
    return { text: cached, fromCache: true };
  } catch {
    // Cache miss; fall through to the model.
  }

  const raw = await complete({
    model: config.OPENROUTER_VISION_MODEL,
    temperature: 0.05,
    maxTokens: 4096,
    signal: options.signal,
    messages: [
      {
        role: "user",
        content: [
          { type: "text", text: PROMPT },
          { type: "image_url", image_url: { url: toDataUrl(png) } },
        ],
      },
    ],
  });

  const text = normalise(raw);
  await fs.mkdir(config.visionCacheDir, { recursive: true });
  await fs.writeFile(cachePath, text, "utf8");
  return { text, fromCache: false };
}

/**
 * Strips the wrappers small VL models like to add: a leading "Here is the
 * transcription:", or the whole page fenced in one ```markdown block.
 */
function normalise(raw: string): string {
  let text = raw.trim();

  text = text.replace(/^(here (is|'s)[^\n]*|transcription:?)\n+/i, "");

  const fullyFenced = /^```(?:markdown|md)?\s*\n([\s\S]*)\n```$/;
  const match = fullyFenced.exec(text);
  if (match?.[1]) text = match[1].trim();

  if (/^\[BLANK PAGE\]$/i.test(text)) return "";
  return text;
}
