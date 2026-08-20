import type { Citation, Confidence, ImageAttachment, RecalledMemoryRef } from "@/lib/types";

/** Shapes shared between the client components. Server-free, so safe in "use client". */

export interface HealthStatus {
  apiKey: boolean;
  chatModel: string;
  visionModel: string;
  memory: { enabled: boolean; entries: number };
  index: null | {
    chunks: number;
    createdAt: string;
    embeddingModel: string | null;
    retrieval: "hybrid" | "lexical-only";
    sources: Array<{ source: string; pages: number; chunks: number; degradedPages: number }>;
  };
  error: string | null;
}

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  images?: ImageAttachment[];
  citations?: Citation[];
  confidence?: Confidence;
  model?: string;
  /** Past exchanges recalled for this turn. Context shown to the user, never a source. */
  memory?: RecalledMemoryRef[];
  /** Set when the model refused for lack of evidence — rendered differently. */
  refused?: boolean;
  error?: string;
  streaming?: boolean;
}
