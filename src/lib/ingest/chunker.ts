import { createHash } from "node:crypto";
import type { Chunk, PageText } from "../types";

/**
 * Structure-aware chunker.
 *
 * A fixed-width splitter would cut PyTOUGH method signatures away from their argument
 * descriptions and split TOUGH2 keyword blocks mid-record, which is exactly the content
 * a user asks about. So the text is first broken into blocks that must stay whole
 * (fenced code, keyword tables, API signatures), then packed into chunks up to a target
 * size, with an overlap that carries the tail of the previous chunk forward.
 */

export interface ChunkOptions {
  targetChars: number;
  overlapChars: number;
  minChars: number;
}

/** `rename_blocks(blockmap = {}, fix_blocknames = True)` and friends. */
const API_SIGNATURE = /^[A-Za-z_][\w.]*\s*\([^)]*\)\s*$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*$/;
/** Sphinx-style section numbering: "1.2.2 MULgraph geometry files". */
const NUMBERED_HEADING = /^(\d+(?:\.\d+){0,3})\s+([A-Z][^.]{3,80})$/;
/** TOUGH2 input-file keyword records, which are column-sensitive. */
const TOUGH2_KEYWORD = /^(ROCKS|PARAM|GENER|ELEME|CONNE|INCON|RPCAP|TIMES|SELEC|MULTI|START|ENDCY|FOFT|COFT|GOFT|MESHM|INDOM|SOLVR)\b/;

interface Block {
  text: string;
  /** Heading in force when this block was read. */
  section: string;
  /** Blocks that must never be split across chunks. */
  atomic: boolean;
}

export function chunkPage(page: PageText, options: ChunkOptions, fallbackSection: string): Chunk[] {
  const blocks = splitIntoBlocks(page.text, fallbackSection);
  const packed = packBlocks(blocks, options);

  return packed
    .filter((p) => p.text.trim().length >= options.minChars)
    .map((p, index) => {
      const id = createHash("sha1")
        .update(`${page.source}:${page.page}:${index}:${p.text}`)
        .digest("hex")
        .slice(0, 16);
      return {
        id,
        source: page.source,
        page: page.page,
        section: p.section,
        text: p.text.trim(),
        method: page.method,
        degraded: page.degraded,
        chars: p.text.trim().length,
      } satisfies Chunk;
    });
}

function splitIntoBlocks(text: string, fallbackSection: string): Block[] {
  const lines = text.split("\n");
  const blocks: Block[] = [];
  let section = fallbackSection;
  let buffer: string[] = [];
  let inFence = false;
  let fenceBuffer: string[] = [];

  const flushBuffer = () => {
    const joined = buffer.join("\n").trim();
    if (joined) blocks.push({ text: joined, section, atomic: false });
    buffer = [];
  };

  for (const line of lines) {
    if (line.trim().startsWith("```")) {
      if (inFence) {
        fenceBuffer.push(line);
        blocks.push({ text: fenceBuffer.join("\n"), section, atomic: true });
        fenceBuffer = [];
        inFence = false;
      } else {
        flushBuffer();
        fenceBuffer = [line];
        inFence = true;
      }
      continue;
    }
    if (inFence) {
      fenceBuffer.push(line);
      continue;
    }

    const trimmed = line.trim();

    // A heading closes the current block and renames the section for what follows.
    const md = HEADING.exec(trimmed);
    const numbered = NUMBERED_HEADING.exec(trimmed);
    if (md?.[2]) {
      flushBuffer();
      section = md[2];
      buffer.push(line);
      continue;
    }
    if (numbered?.[1] && numbered[2]) {
      flushBuffer();
      section = `${numbered[1]} ${numbered[2]}`;
      buffer.push(line);
      continue;
    }

    // An API signature starts its own block so it stays glued to the prose that
    // documents its arguments, rather than being orphaned at a chunk boundary.
    if (API_SIGNATURE.test(trimmed) && trimmed.length < 120) {
      flushBuffer();
      buffer.push(line);
      continue;
    }

    // Runs of TOUGH2 keyword records are column-sensitive: keep them intact.
    if (TOUGH2_KEYWORD.test(trimmed)) {
      flushBuffer();
      buffer.push(line);
      continue;
    }

    if (trimmed === "" && buffer.length > 0) {
      flushBuffer();
      continue;
    }
    buffer.push(line);
  }

  if (inFence && fenceBuffer.length > 0) {
    blocks.push({ text: fenceBuffer.join("\n"), section, atomic: true });
  }
  flushBuffer();
  return blocks;
}

interface Packed {
  text: string;
  section: string;
}

function packBlocks(blocks: Block[], options: ChunkOptions): Packed[] {
  const out: Packed[] = [];
  let current: string[] = [];
  let currentLen = 0;
  let currentSection = blocks[0]?.section ?? "";

  const flush = () => {
    if (current.length === 0) return;
    out.push({ text: current.join("\n\n"), section: currentSection });
    // Carry the tail forward so a fact split across a boundary stays retrievable
    // from both sides.
    const tail = takeTail(current.join("\n\n"), options.overlapChars);
    current = tail ? [tail] : [];
    currentLen = tail.length;
  };

  for (const block of blocks) {
    // An oversized atomic block (a long code listing) becomes its own chunk rather
    // than being cut in half.
    if (block.atomic && block.text.length > options.targetChars) {
      flush();
      if (current.length > 0) flush();
      out.push({ text: block.text, section: block.section });
      current = [];
      currentLen = 0;
      currentSection = block.section;
      continue;
    }

    if (currentLen > 0 && currentLen + block.text.length > options.targetChars) {
      flush();
    }
    if (current.length === 0) currentSection = block.section;
    current.push(block.text);
    currentLen += block.text.length + 2;
  }

  if (current.length > 0) {
    out.push({ text: current.join("\n\n"), section: currentSection });
  }

  // The overlap tail can produce a trailing chunk identical to the previous one's end.
  return out.filter((chunk, i) => i === 0 || chunk.text !== out[i - 1]!.text);
}

/** Last `n` characters, snapped to a sentence or line boundary so overlap reads cleanly. */
function takeTail(text: string, n: number): string {
  if (n <= 0 || text.length <= n) return "";
  const tail = text.slice(-n);
  const boundary = tail.search(/(?<=[.!?\n])\s/);
  return boundary === -1 ? tail.trimStart() : tail.slice(boundary).trim();
}
