import { loadConfig } from "@/lib/config";
import { countMemories } from "@/lib/memory/store";
import { loadIndex } from "@/lib/retrieval/store";

/**
 * GET /api/health — what the UI needs to tell the user what to fix.
 *
 * The three ways this app fails on a fresh clone are: no API key, no index, and an
 * index built without embeddings. Each has a different fix, so each is reported
 * separately rather than as one boolean.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const config = loadConfig();

  const status = {
    apiKey: Boolean(config.OPENROUTER_API_KEY?.trim()),
    chatModel: config.OPENROUTER_CHAT_MODEL,
    visionModel: config.OPENROUTER_VISION_MODEL,
    memory: { enabled: false, entries: 0 },
    index: null as null | {
      chunks: number;
      createdAt: string;
      embeddingModel: string | null;
      retrieval: "hybrid" | "lexical-only";
      sources: Array<{ source: string; pages: number; chunks: number; degradedPages: number }>;
    },
    error: null as string | null,
  };

  status.memory = {
    enabled: config.MEMORY_ENABLED,
    entries: config.MEMORY_ENABLED ? await countMemories().catch(() => 0) : 0,
  };

  try {
    const index = await loadIndex();
    status.index = {
      chunks: index.chunkCount,
      createdAt: index.manifest.createdAt,
      embeddingModel: index.manifest.embeddingModel,
      retrieval: index.hasVectors ? "hybrid" : "lexical-only",
      sources: index.manifest.sources.map((s) => ({
        source: s.source,
        pages: s.pages,
        chunks: s.chunks,
        degradedPages: s.degradedPages,
      })),
    };
  } catch (error) {
    status.error = error instanceof Error ? error.message : "Could not load the index.";
  }

  return Response.json(status);
}
