#!/usr/bin/env tsx
import "./load-env";

import { loadConfig } from "../src/lib/config";
import { retrieve } from "../src/lib/retrieval/search";

/**
 * `pnpm calibrate` — measures where the evidence gate should sit.
 *
 * The gate decides when the assistant refuses instead of answering, and the right
 * threshold is not a constant: it depends on the embedding model *and* on the corpus.
 * bge-small compresses cosine similarity into a narrow high band, so its "obviously
 * unrelated" score is around 0.5 rather than the near-zero one might expect. Guessing
 * a threshold produces either an assistant that answers Kubernetes questions from the
 * TOUGH2 manual, or one that refuses legitimate questions.
 *
 * So: run two fixed query sets through the real retriever and print the score bands.
 * A healthy configuration shows a clear gap between them, with RETRIEVAL_MIN_SCORE in
 * the middle. Re-run after changing EMBEDDING_MODEL, the chunker, or the corpus.
 */

const IN_SCOPE = [
  "How do I read a time series for one block from a TOUGH2 listing file?",
  "Write a script that loads a MULgraph geometry file and plots the model layers.",
  "How do I set rock type properties on a t2grid and write the input file?",
  "What does the ROCKS block contain in a TOUGH2 input file?",
  "t2listing history",
  "How do I add a generator to a TOUGH2 model?",
  "What is the EOS3 module for?",
  "How can I change the initial conditions of a simulation?",
  "How do I run AUTOUGH2 from Python?",
  "convert a grid to a rectangular geometry",
  "What units does TOUGH2 use for permeability?",
  "How do I plot results on a slice through the model?",
  "capillary pressure functions available in TOUGH2",
  "What is a MESHMAKER section?",
  "How do I write incon files?",
];

const OUT_OF_SCOPE = [
  "What is the best recipe for sourdough bread?",
  "How do I configure Kubernetes ingress with nginx?",
  "Explain the offside rule in football.",
  "Write a React component with a useState hook.",
  "What were the main causes of the French Revolution?",
  "How do I train a transformer model in PyTorch?",
  "Best restaurants in Jakarta",
  "How do I file my taxes as a freelancer?",
  "What is the airspeed velocity of an unladen swallow?",
  "Show me how to set up a PostgreSQL replica.",
];

interface Row {
  query: string;
  dense: number;
  lexical: number;
  insufficient: boolean;
}

async function measure(queries: string[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const query of queries) {
    const result = await retrieve(query);
    rows.push({
      query,
      dense: result.bestDense,
      lexical: result.bestLexical,
      insufficient: result.insufficient,
    });
  }
  return rows.sort((a, b) => a.dense - b.dense);
}

function report(label: string, rows: Row[], expectAnswered: boolean) {
  console.log(`\n${label}`);
  console.log("-".repeat(78));
  for (const row of rows) {
    const answered = !row.insufficient;
    const correct = answered === expectAnswered;
    console.log(
      `  ${correct ? " " : "!"} dense=${row.dense.toFixed(3)}  ` +
        `bm25=${row.lexical.toFixed(2).padStart(6)}  ` +
        `${answered ? "answered" : "refused "}  ${row.query.slice(0, 46)}`,
    );
  }
  const dense = rows.map((r) => r.dense);
  const wrong = rows.filter((r) => !r.insufficient !== expectAnswered).length;
  console.log(
    `  band: dense ${Math.min(...dense).toFixed(3)} - ${Math.max(...dense).toFixed(3)}` +
      `   mistakes: ${wrong}/${rows.length}`,
  );
  return { min: Math.min(...dense), max: Math.max(...dense), wrong };
}

async function main() {
  const config = loadConfig();
  console.log(`embedding model:     ${config.EMBEDDING_MODEL}`);
  console.log(`RETRIEVAL_MIN_SCORE: ${config.RETRIEVAL_MIN_SCORE}`);

  const inScope = report("IN SCOPE — these should be answered", await measure(IN_SCOPE), true);
  const outScope = report("OUT OF SCOPE — these should be refused", await measure(OUT_OF_SCOPE), false);

  console.log(`\n${"=".repeat(78)}`);
  const gap = inScope.min - outScope.max;
  if (gap > 0) {
    const suggested = (outScope.max + gap / 2).toFixed(2);
    console.log(
      `Separation: off-topic tops out at ${outScope.max.toFixed(3)}, in-scope starts at ` +
        `${inScope.min.toFixed(3)} — a gap of ${gap.toFixed(3)}.`,
    );
    console.log(`Suggested RETRIEVAL_MIN_SCORE: ${suggested} (currently ${config.RETRIEVAL_MIN_SCORE})`);
  } else {
    console.log(
      `No clean separation: off-topic reaches ${outScope.max.toFixed(3)} but in-scope drops to ` +
        `${inScope.min.toFixed(3)}. No single threshold can split these, so the gate will\n` +
        "either refuse good questions or answer bad ones. Improve retrieval (chunking,\n" +
        "embedding model) rather than tuning the threshold.",
    );
  }

  const mistakes = inScope.wrong + outScope.wrong;
  console.log(`Total misclassifications at the current threshold: ${mistakes}/25`);
  process.exitCode = mistakes > 0 ? 1 : 0;
}

main().catch((error) => {
  console.error("Calibration failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
