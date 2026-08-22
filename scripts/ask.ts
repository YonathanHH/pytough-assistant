#!/usr/bin/env tsx
import "./load-env";

import { parseArgs } from "node:util";
import { answer } from "../src/lib/chat/answer";
import { retrieve } from "../src/lib/retrieval/search";

/**
 * `pnpm ask "question"` — the whole pipeline without a browser.
 *
 * Useful for tuning: `--retrieval-only` prints what the retriever found and its scores
 * without spending a model call, which is how you tell a bad answer from bad evidence.
 */

const USAGE = `
pnpm ask "your question" [options]

  --retrieval-only   Show retrieved evidence and scores; do not call the model
  --json             Machine-readable output
  --help
`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "retrieval-only": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });

  const question = positionals.join(" ").trim();
  if (values.help || !question) {
    console.log(USAGE.trim());
    process.exitCode = question ? 0 : 1;
    return;
  }

  if (values["retrieval-only"]) {
    const result = await retrieve(question);
    if (values.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `dense=${result.dense ? result.bestDense.toFixed(3) : "n/a"}  ` +
          `bm25=${result.bestLexical.toFixed(2)}  ` +
          `confidence=${result.confidence}  ` +
          `reranked=${result.reranked}  ` +
          `${result.insufficient ? "INSUFFICIENT" : "ok"}\n`,
      );
      result.results.forEach((r, i) => {
        console.log(
          `[S${i + 1}] ${r.chunk.source} p.${r.chunk.page} — ${r.chunk.section}` +
            `${r.chunk.degraded ? "  (degraded)" : ""}`,
        );
        console.log(
          `      rrf=${r.score.toFixed(4)} dense=${r.dense?.toFixed(3) ?? "-"} bm25=${r.lexical?.toFixed(2) ?? "-"}` +
            `${r.rerank !== undefined ? ` rerank=${r.rerank.toFixed(1)}` : ""}`,
        );
        console.log(`      ${r.chunk.text.replace(/\s+/g, " ").slice(0, 160)}...\n`);
      });
    }
    process.exitCode = result.insufficient ? 1 : 0;
    return;
  }

  let refused = false;
  for await (const event of answer({ question })) {
    switch (event.type) {
      case "sources":
        if (values.json) break;
        console.log(`model: ${event.model}   confidence: ${event.confidence}\n`);
        event.citations.forEach((c) => {
          console.log(`  [${c.label}] ${c.source} p.${c.page} — ${c.section}${c.degraded ? " (degraded)" : ""}`);
        });
        console.log("\n" + "-".repeat(70) + "\n");
        break;
      case "delta":
        process.stdout.write(event.text);
        break;
      case "refusal":
        refused = true;
        console.log(event.message);
        break;
      case "error":
        console.error(`\nError: ${event.message}`);
        process.exitCode = 1;
        return;
      case "done":
        console.log("\n");
        break;
    }
  }
  if (refused) process.exitCode = 1;
}

main().catch((error) => {
  console.error("Failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
