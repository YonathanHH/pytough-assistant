import { createRequire } from "node:module";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";

/**
 * PDF text extraction.
 *
 * The naive `items.map(i => i.str).join(' ')` collapses a page into one line, which
 * destroys Python indentation in the PyTOUGH manual's code samples and merges table
 * columns in the TOUGH2 manual. So instead we use each item's transform matrix to
 * reconstruct lines: a change in the baseline y means a newline, a horizontal gap
 * wider than a space means a space.
 */

export interface LoadedPdf {
  doc: PDFDocumentProxy;
  numPages: number;
  /** Tears down the pdfjs worker. Not calling it leaves the process hanging. */
  destroy: () => Promise<void>;
}

/** pdfjs ships a browser build by default; the `legacy` ESM build is the Node-safe one. */
async function pdfjs() {
  return import("pdfjs-dist/legacy/build/pdf.mjs");
}

/**
 * Locations of pdfjs's own binary assets, resolved from the installed package.
 *
 * These are not optional for this corpus. `tough2_documentation.pdf` is a scan whose
 * page images are JBIG2-compressed, and pdfjs decodes JBIG2 in WebAssembly. Without
 * `wasmUrl` every scanned page renders blank — which would silently feed the vision
 * model empty white images and produce confidently useless transcriptions.
 * pdfjs expects directory URLs with a trailing slash.
 */
function assetUrls() {
  const require = createRequire(import.meta.url);
  const root = path.dirname(require.resolve("pdfjs-dist/package.json"));
  const dir = (name: string) => `${pathToFileURL(path.join(root, name)).href}/`;
  return {
    wasmUrl: dir("wasm"),
    standardFontDataUrl: dir("standard_fonts"),
    cMapUrl: dir("cmaps"),
    iccUrl: dir("iccs"),
  };
}

export async function loadPdf(filePath: string): Promise<LoadedPdf> {
  const { getDocument } = await pdfjs();
  const data = new Uint8Array(await fs.readFile(filePath));
  const task = getDocument({
    data,
    ...assetUrls(),
    cMapPacked: true,
    // ERRORS only. A 200-page scan emits a font warning on nearly every page, which
    // would bury the ingest progress output entirely.
    verbosity: 0,
    useSystemFonts: true,
    // We only need glyph positions and the operator list, never a rendered face.
    disableFontFace: true,
  });
  const doc = await task.promise;

  return {
    doc,
    numPages: doc.numPages,
    // pdfjs v6 owns the worker on the loading task, not on the document proxy.
    destroy: () => task.destroy(),
  };
}

interface PositionedItem {
  str: string;
  x: number;
  y: number;
  width: number;
  hasEol: boolean;
}

export interface ExtractedPage {
  text: string;
  hasImages: boolean;
}

export async function extractPage(doc: PDFDocumentProxy, pageNumber: number): Promise<ExtractedPage> {
  const page = await doc.getPage(pageNumber);
  try {
    const content = await page.getTextContent();

    const items: PositionedItem[] = [];
    for (const raw of content.items) {
      if (!("str" in raw)) continue; // TextMarkedContent, not a glyph run
      const transform = raw.transform as number[];
      items.push({
        str: raw.str,
        x: transform[4] ?? 0,
        y: transform[5] ?? 0,
        width: raw.width ?? 0,
        hasEol: Boolean(raw.hasEOL),
      });
    }

    return {
      text: joinItems(items),
      hasImages: await pageHasImages(page),
    };
  } finally {
    page.cleanup();
  }
}

/** Baselines within this many points count as the same visual line. */
const LINE_TOLERANCE = 2.5;
/** Horizontal gap (points) that implies a deliberate space rather than kerning. */
const SPACE_GAP = 1.6;

function joinItems(items: PositionedItem[]): string {
  if (items.length === 0) return "";

  // Group into lines by baseline, preserving reading order within each line.
  const lines: PositionedItem[][] = [];
  let current: PositionedItem[] = [];
  let currentY = items[0]!.y;

  for (const item of items) {
    if (Math.abs(item.y - currentY) > LINE_TOLERANCE) {
      if (current.length > 0) lines.push(current);
      current = [];
      currentY = item.y;
    }
    current.push(item);
    if (item.hasEol) {
      lines.push(current);
      current = [];
      currentY = Number.NaN; // force a new group for whatever follows
    }
  }
  if (current.length > 0) lines.push(current);

  const rendered = lines.map((line) => {
    const sorted = [...line].sort((a, b) => a.x - b.x);
    let out = "";
    let cursorX: number | null = null;

    for (const item of sorted) {
      if (item.str === "") continue;
      if (cursorX !== null) {
        const gap = item.x - cursorX;
        if (gap > SPACE_GAP && !out.endsWith(" ") && !item.str.startsWith(" ")) {
          // A very wide gap is a column break or an indent; widen it so the
          // chunker can still see the structure without gluing words together.
          out += gap > 12 ? "  " : " ";
        }
      }
      out += item.str;
      cursorX = item.x + item.width;
    }
    return out.trimEnd();
  });

  return rendered.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Whether the page paints any bitmap. Used by the quality gate: a page that is mostly
 * image with little text is a figure, a table screenshot, or an un-OCR'd scan — all
 * cases where the vision model reads it better than the text layer does.
 */
async function pageHasImages(page: PDFPageProxy): Promise<boolean> {
  try {
    const ops = await page.getOperatorList();
    const { OPS } = await pdfjs();
    const imageOps = new Set<number>([
      OPS.paintImageXObject,
      OPS.paintInlineImageXObject,
      OPS.paintImageMaskXObject,
      OPS.paintImageXObjectRepeat,
    ]);
    return ops.fnArray.some((fn: number) => imageOps.has(fn));
  } catch {
    // Operator lists can fail on malformed pages; treat that as "no evidence of images".
    return false;
  }
}
