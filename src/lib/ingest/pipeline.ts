import path from "node:path";
import { loadConfig } from "../config";
import { extractPage, loadPdf } from "../pdf/extract";
import { gradeText, shouldUseVision } from "../pdf/quality";
import { renderPageToPng } from "../pdf/render";
import { embedPassages, embeddingsAvailable } from "../retrieval/embeddings";
import { writeIndex } from "../retrieval/store";
import type { Chunk, IndexManifest, PageText, TextQuality } from "../types";
import { chunkPage } from "./chunker";
import { transcribePage } from "./vision-ocr";

/**
 * The ingest pipeline: extract, grade, optionally re-read with vision, chunk, embed, persist.
 *
 * Designed to be run repeatedly. The vision cache means a second run costs no API calls
 * for pages already transcribed, so raising `--vision-budget` across several days is a
 * normal way to work through a large scanned manual under free-tier limits.
 */

export interface IngestOptions {
  /** Files to ingest. Defaults to every PDF in the knowledge base. */
  files: string[];
  /** Max vision calls this run. 0 disables the vision pass entirely. */
  visionBudget: number;
  /** Also send `suspect` pages to vision, not just `bad` ones. */
  includeSuspect: boolean;
  /** Skip embedding; produces a BM25-only index. */
  noEmbeddings: boolean;
  /** Stop after N pages per document. Useful for a smoke test. */
  maxPages?: number;
  onEvent?: (event: IngestEvent) => void;
}

export type IngestEvent =
  | { type: "document-start"; source: string; pages: number }
  | { type: "page"; source: string; page: number; pages: number; quality: TextQuality; method: PageText["method"]; cached: boolean }
  | { type: "document-done"; source: string; chunks: number; visionPages: number; degradedPages: number }
  | { type: "embedding"; done: number; total: number }
  | { type: "warning"; message: string };

export interface IngestSummary {
  manifest: IndexManifest;
  chunks: Chunk[];
  visionCallsUsed: number;
  visionCallsCached: number;
  budgetExhausted: boolean;
}

export async function ingest(options: IngestOptions): Promise<IngestSummary> {
  const config = loadConfig();
  const emit = options.onEvent ?? (() => {});

  const allChunks: Chunk[] = [];
  const sources: IndexManifest["sources"] = [];
  let visionCallsUsed = 0;
  let visionCallsCached = 0;
  let budgetLeft = options.visionBudget;

  for (const file of options.files) {
    const source = path.basename(file);
    const pdf = await loadPdf(file);
    const pageLimit = options.maxPages ? Math.min(options.maxPages, pdf.numPages) : pdf.numPages;
    emit({ type: "document-start", source, pages: pageLimit });

    let documentChunks = 0;
    let visionPages = 0;
    let degradedPages = 0;
    // The first heading seen in the document, used when a page has no heading of its own.
    let runningSection = source.replace(/\.pdf$/i, "");

    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const extracted = await extractPage(pdf.doc, pageNumber);
      const quality = gradeText(extracted.text, extracted.hasImages);

      let text = extracted.text;
      let method: PageText["method"] = "text-layer";
      let degraded = false;
      let cached = false;

      if (shouldUseVision(quality, options.includeSuspect)) {
        if (budgetLeft > 0) {
          try {
            const png = await renderPageToPng(pdf.doc, pageNumber);
            const result = await transcribePage(png);
            if (result.fromCache) visionCallsCached += 1;
            else {
              visionCallsUsed += 1;
              budgetLeft -= 1;
            }
            cached = result.fromCache;

            // Only accept the transcription if it actually beat the text layer;
            // a truncated or refused vision response must not replace good text.
            if (result.text.length >= Math.max(40, extracted.text.length * 0.5)) {
              text = result.text;
              method = "vision-ocr";
              visionPages += 1;
            } else if (quality.verdict === "bad") {
              // The transcription came back shorter than the text layer: truncated,
              // refused, or the page really is blank. Keep the text layer and mark it.
              degraded = true;
            }
          } catch (error) {
            emit({
              type: "warning",
              message: `${source} p.${pageNumber}: vision pass failed (${
                error instanceof Error ? error.message : String(error)
              }); keeping the text layer.`,
            });
            if (quality.verdict === "bad") degraded = true;
          }
        } else if (quality.verdict === "bad") {
          // No budget left: keep the text but mark it, so the UI and the prompt both know.
          degraded = true;
        }
      }

      emit({ type: "page", source, page: pageNumber, pages: pageLimit, quality, method, cached });

      // A page with nothing worth indexing — a blank, a bare page number, a divider —
      // is not "degraded evidence"; it is no evidence. Counting it would inflate the
      // OCR warning in the UI and send users to spend vision budget on empty pages.
      if (text.trim().length < config.CHUNK_MIN_CHARS) continue;

      if (degraded) degradedPages += 1;

      const heading = firstHeading(text);
      if (heading) runningSection = heading;

      const page: PageText = { source, page: pageNumber, text, method, degraded };
      const chunks = chunkPage(
        page,
        {
          targetChars: config.CHUNK_TARGET_CHARS,
          overlapChars: config.CHUNK_OVERLAP_CHARS,
          minChars: config.CHUNK_MIN_CHARS,
        },
        runningSection,
      );
      allChunks.push(...chunks);
      documentChunks += chunks.length;
    }

    await pdf.destroy();
    emit({ type: "document-done", source, chunks: documentChunks, visionPages, degradedPages });
    sources.push({ source, pages: pageLimit, chunks: documentChunks, visionPages, degradedPages });
  }

  // --- embed ---
  let vectors: Float32Array[] | null = null;
  let embeddingModel: string | null = null;
  let embeddingDim = 0;

  if (!options.noEmbeddings && allChunks.length > 0) {
    if (await embeddingsAvailable()) {
      vectors = await embedPassages(
        // Prefixing the section gives the vector the heading's topic even when the
        // chunk body never repeats it.
        allChunks.map((c) => `${c.section}\n\n${c.text}`),
        { onProgress: (done, total) => emit({ type: "embedding", done, total }) },
      );
      if (vectors && vectors[0]) {
        embeddingModel = config.EMBEDDING_MODEL;
        embeddingDim = vectors[0].length;
      }
    } else {
      emit({
        type: "warning",
        message: "Embedding model unavailable — building a lexical-only (BM25) index.",
      });
    }
  }

  const manifest: IndexManifest = {
    createdAt: new Date().toISOString(),
    embeddingModel,
    embeddingDim,
    chunkCount: allChunks.length,
    sources,
  };

  await writeIndex(allChunks, vectors, manifest);

  return {
    manifest,
    chunks: allChunks,
    visionCallsUsed,
    visionCallsCached,
    budgetExhausted: options.visionBudget > 0 && budgetLeft === 0,
  };
}

/** First Markdown or numbered heading on a page, used to name the section. */
function firstHeading(text: string): string | null {
  for (const line of text.split("\n").slice(0, 12)) {
    const trimmed = line.trim();
    const md = /^#{1,6}\s+(.+?)\s*#*$/.exec(trimmed);
    if (md?.[1]) return md[1];
    const numbered = /^(\d+(?:\.\d+){0,3})\s+([A-Z][^.]{3,80})$/.exec(trimmed);
    if (numbered?.[1] && numbered[2]) return `${numbered[1]} ${numbered[2]}`;
  }
  return null;
}
