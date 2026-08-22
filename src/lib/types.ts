/** Shared domain types. Kept dependency-free so both the CLI and the app can import them. */

/** How a page's text was obtained. */
export type ExtractionMethod = "text-layer" | "vision-ocr";

export interface PageText {
  /** File name of the source PDF, e.g. `tough2_documentation.pdf`. */
  source: string;
  /** 1-based page number, matching what a PDF reader shows. */
  page: number;
  text: string;
  method: ExtractionMethod;
  /** True when the text layer was known-bad but no vision budget was left. */
  degraded: boolean;
}

export type QualityVerdict = "good" | "suspect" | "bad";

export interface TextQuality {
  verdict: QualityVerdict;
  charCount: number;
  spaceRatio: number;
  shortTokenRatio: number;
  nonWordRatio: number;
  hasImages: boolean;
  /** Human-readable justifications, surfaced by `pnpm ingest --report`. */
  reasons: string[];
}

export interface Chunk {
  id: string;
  source: string;
  page: number;
  /** Nearest enclosing heading, or the document title when none was found. */
  section: string;
  text: string;
  method: ExtractionMethod;
  degraded: boolean;
  /** Character length, cached so the UI does not recompute it. */
  chars: number;
}

export interface ScoredChunk {
  chunk: Chunk;
  /** Fused Reciprocal Rank Fusion score. Not a probability. */
  score: number;
  /** Raw cosine similarity, when dense retrieval ran. */
  dense?: number;
  /** Raw BM25 score. */
  lexical?: number;
  /** 0-5 relevance from the LLM reranker, when reranking ran and judged this chunk. */
  rerank?: number;
}

export interface IndexManifest {
  createdAt: string;
  embeddingModel: string | null;
  embeddingDim: number;
  chunkCount: number;
  sources: Array<{
    source: string;
    pages: number;
    chunks: number;
    visionPages: number;
    degradedPages: number;
  }>;
}

/** A citation as shown to the user: `[S1] pytough-....pdf p.42 — Section`. */
export interface Citation {
  label: string;
  source: string;
  page: number;
  section: string;
  chunkId: string;
  score: number;
  degraded: boolean;
  /** Chunk text, so the UI can show the evidence that produced the answer. */
  excerpt: string;
  /** 0-5 LLM relevance score, present only when the reranker judged this chunk. */
  rerank?: number;
}

export type Confidence = "high" | "medium" | "low";

/** Image attached to a chat turn, already normalised to a data URL. */
export interface ImageAttachment {
  /** `data:image/png;base64,...` */
  dataUrl: string;
  name?: string;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
  images?: ImageAttachment[];
}

/** A past exchange surfaced by conversation memory. Context, never a citation. */
export interface RecalledMemoryRef {
  id: string;
  question: string;
  similarity: number;
  sameSession: boolean;
  refused: boolean;
  createdAt: number;
}

/** NDJSON events streamed from `/api/chat`. One JSON object per line. */
export type ChatStreamEvent =
  | {
      type: "sources";
      citations: Citation[];
      confidence: Confidence;
      model: string;
      memory: RecalledMemoryRef[];
    }
  | { type: "delta"; text: string }
  | { type: "refusal"; message: string }
  | { type: "error"; message: string }
  | { type: "done"; finishReason: string | null };
