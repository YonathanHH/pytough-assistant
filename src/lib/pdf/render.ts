import { createCanvas } from "@napi-rs/canvas";
import type { PDFDocumentProxy } from "pdfjs-dist";

/**
 * Renders a single PDF page to a PNG buffer so the vision model can read it.
 *
 * `@napi-rs/canvas` is used rather than `node-canvas` because it ships prebuilt
 * binaries for win32-x64 — no Python, no MSVC, no build step on this machine.
 */

/** 2x is enough for the VL model to read 9pt body text without blowing up the payload. */
const DEFAULT_SCALE = 2.0;
/** Cap the long edge so a large page does not produce a multi-megabyte base64 blob. */
const MAX_EDGE_PX = 2200;

export async function renderPageToPng(
  doc: PDFDocumentProxy,
  pageNumber: number,
  scale = DEFAULT_SCALE,
): Promise<Buffer> {
  const page = await doc.getPage(pageNumber);
  try {
    const base = page.getViewport({ scale: 1 });
    const longEdge = Math.max(base.width, base.height);
    const effectiveScale = Math.min(scale, MAX_EDGE_PX / longEdge);
    const viewport = page.getViewport({ scale: effectiveScale });

    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext("2d");

    // Scanned pages often have transparent backgrounds; paint white so the model
    // does not receive black-on-black.
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      // pdfjs v6 prefers a DOM canvas, but accepts a bare 2D context as long as
      // `canvas` is explicitly null. @napi-rs/canvas is API-compatible with the
      // subset of CanvasRenderingContext2D that pdfjs actually calls.
      canvas: null,
      canvasContext: context as unknown as CanvasRenderingContext2D,
      viewport,
      // "print" skips screen-only annotation layers and gives cleaner OCR input.
      intent: "print",
    }).promise;

    return canvas.toBuffer("image/png");
  } finally {
    page.cleanup();
  }
}

export function toDataUrl(png: Buffer): string {
  return `data:image/png;base64,${png.toString("base64")}`;
}
