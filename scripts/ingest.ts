#!/usr/bin/env tsx
import "./load-env";

import path from "node:path";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/lib/config";
import { ingest } from "../src/lib/ingest/pipeline";
import { listKnowledgeBasePdfs } from "../src/lib/retrieval/store";

/**
 * `pnpm ingest` — build the search index from the PDFs in knowledge-base/.
 *
 * Safe to re-run. Vision transcriptions are cached on disk, so a second run repeats no
 * API calls; raising --vision-budget over several days is the intended way to work
 * through a large scanned manual within free-tier limits.
 */

const USAGE = `
pnpm ingest [options]

  --vision-budget <n>   Max vision-model calls this run (default 60, 0 disables)
  --include-suspect     Also re-read borderline pages with vision, not just bad ones
  --no-embeddings       Skip embeddings; build a lexical-only BM25 index
  --max-pages <n>       Stop after N pages per document (smoke test)
  --file <name>         Ingest only this PDF (repeatable); default: all in knowledge-base/
  --quiet               Only print the summary
  --help
`;

async function main() {
  const { values } = parseArgs({
    options: {
      "vision-budget": { type: "string" },
      "include-suspect": { type: "boolean", default: false },
      "no-embeddings": { type: "boolean", default: false },
      "max-pages": { type: "string" },
      file: { type: "string", multiple: true },
      quiet: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });

  if (values.help) {
    console.log(USAGE.trim());
    return;
  }

  const config = loadConfig();
  const available = await listKnowledgeBasePdfs();
  if (available.length === 0) {
    console.error(`No PDFs found in ${config.knowledgeBaseDir}`);
    process.exitCode = 1;
    return;
  }

  const files = values.file?.length
    ? available.filter((f) => values.file!.some((name) => path.basename(f).includes(name)))
    : available;

  if (files.length === 0) {
    console.error(`No PDF matched --file. Available: ${available.map((f) => path.basename(f)).join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const visionBudget = values["vision-budget"] ? Number(values["vision-budget"]) : 60;
  if (!Number.isFinite(visionBudget) || visionBudget < 0) {
    console.error("--vision-budget must be a non-negative number");
    process.exitCode = 1;
    return;
  }
  if (visionBudget > 0 && !config.OPENROUTER_API_KEY) {
    console.warn(
      "! OPENROUTER_API_KEY is not set — running with --vision-budget 0 (text layer only).\n" +
        "  Damaged pages will be indexed as degraded. Set the key and re-run to improve them.\n",
    );
  }

  const effectiveBudget = config.OPENROUTER_API_KEY ? visionBudget : 0;
  const quiet = values.quiet ?? false;
  const started = Date.now();

  console.log(`Ingesting ${files.length} PDF(s) from ${config.knowledgeBaseDir}`);
  console.log(`  chat model:   ${config.OPENROUTER_CHAT_MODEL}`);
  console.log(`  vision model: ${config.OPENROUTER_VISION_MODEL} (budget ${effectiveBudget})`);
  console.log(`  embeddings:   ${values["no-embeddings"] ? "disabled" : config.EMBEDDING_MODEL}\n`);

  // In a terminal, redraw one status line in place. When output is piped to a file or
  // a CI log there is no cursor to move, so carriage returns would concatenate every
  // page onto one unreadable line — there, print a periodic newline instead.
  const isTty = process.stdout.isTTY === true;
  let lastLine = "";
  let sinceNewline = 0;
  const write = (line: string) => {
    if (quiet) return;
    if (isTty) {
      process.stdout.write(`\r${" ".repeat(lastLine.length)}\r${line}`);
      lastLine = line;
      return;
    }
    sinceNewline += 1;
    if (line && sinceNewline % 25 === 0) process.stdout.write(`  ${line}\n`);
  };

  const summary = await ingest({
    files,
    visionBudget: effectiveBudget,
    includeSuspect: values["include-suspect"] ?? false,
    noEmbeddings: values["no-embeddings"] ?? false,
    maxPages: values["max-pages"] ? Number(values["max-pages"]) : undefined,
    onEvent: (event) => {
      switch (event.type) {
        case "document-start":
          if (!quiet) console.log(`\n${event.source} — ${event.pages} pages`);
          break;
        case "page": {
          const tag =
            event.method === "vision-ocr"
              ? event.cached ? "vision(cached)" : "vision"
              : event.quality.verdict;
          write(`  p${event.page}/${event.pages}  ${tag}`);
          break;
        }
        case "document-done":
          write("");
          console.log(
            `  -> ${event.chunks} chunks, ${event.visionPages} pages re-read by vision, ${event.degradedPages} left degraded`,
          );
          break;
        case "embedding":
          write(`  embedding ${event.done}/${event.total}`);
          break;
        case "warning":
          write("");
          console.warn(`  ! ${event.message}`);
          break;
      }
    },
  });

  write("");
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\nIndex written to ${config.indexDir}`);
  console.log(`  chunks:        ${summary.manifest.chunkCount}`);
  console.log(
    `  embeddings:    ${summary.manifest.embeddingModel ?? "none (BM25-only)"}${
      summary.manifest.embeddingDim ? ` (${summary.manifest.embeddingDim}d)` : ""
    }`,
  );
  console.log(`  vision calls:  ${summary.visionCallsUsed} new, ${summary.visionCallsCached} from cache`);
  console.log(`  elapsed:       ${seconds}s`);

  const degraded = summary.manifest.sources.reduce((sum, s) => sum + s.degradedPages, 0);
  if (summary.budgetExhausted && degraded > 0) {
    console.log(
      `\nVision budget exhausted with ${degraded} page(s) still degraded.\n` +
        "Re-run with a higher --vision-budget to improve them; cached pages are not re-charged.",
    );
  }
  console.log("\nNext: pnpm dev");
}

main().catch((error) => {
  console.error("\nIngest failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
