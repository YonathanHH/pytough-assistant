"use client";

import type { HealthStatus } from "@/lib/client/types";

/**
 * Setup guidance.
 *
 * A fresh clone fails in exactly three ways — no API key, no index, or an index built
 * without embeddings — and each has a different fix. Showing the specific command
 * instead of a generic "something went wrong" is the difference between a two-minute
 * setup and a support question.
 */

export function SetupBanner({ health }: { health: HealthStatus | null }) {
  if (!health) return null;

  const problems: Array<{ title: string; body: React.ReactNode; severity: "error" | "warn" }> = [];

  if (!health.index) {
    problems.push({
      severity: "error",
      title: "No search index yet",
      body: (
        <>
          Build one from the PDFs in <Code>knowledge-base/</Code>:
          <Cmd>pnpm ingest</Cmd>
        </>
      ),
    });
  }

  if (!health.apiKey) {
    problems.push({
      severity: "error",
      title: "OPENROUTER_API_KEY is not set",
      body: (
        <>
          Copy <Code>.env.example</Code> to <Code>.env</Code> and paste a key from{" "}
          <a
            href="https://openrouter.ai/keys"
            target="_blank"
            rel="noreferrer"
            className="underline underline-offset-2"
          >
            openrouter.ai/keys
          </a>
          . The configured models are free tier, so no credit is required.
        </>
      ),
    });
  }

  if (health.index?.retrieval === "lexical-only") {
    problems.push({
      severity: "warn",
      title: "Running on keyword search only",
      body: (
        <>
          The index was built without embeddings, so semantic matching is off and
          questions must share wording with the manuals. Rebuild with the embedder
          available:
          <Cmd>pnpm ingest</Cmd>
        </>
      ),
    });
  }

  const degraded = health.index?.sources.reduce((sum, s) => sum + s.degradedPages, 0) ?? 0;
  if (degraded > 0) {
    problems.push({
      severity: "warn",
      title: `${degraded} page${degraded === 1 ? "" : "s"} indexed from a damaged OCR layer`,
      body: (
        <>
          These pages were too poor to trust but had no vision budget left. Answers citing
          them are marked <Code>OCR</Code>. Improve them with:
          <Cmd>pnpm ingest --vision-budget 200</Cmd>
          Already-transcribed pages are cached and cost nothing to re-run.
        </>
      ),
    });
  }

  if (problems.length === 0) return null;

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-4">
      <div className="flex flex-col gap-3">
        {problems.map((problem) => (
          <div
            key={problem.title}
            className={`rounded-lg border px-3.5 py-3 text-[13px] ${
              problem.severity === "error"
                ? "border-accent/40 bg-accent-soft"
                : "border-border bg-warn-soft"
            }`}
          >
            <p className="font-semibold text-ink">{problem.title}</p>
            <div className="mt-1 text-muted">{problem.body}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

function Code({ children }: { children: React.ReactNode }) {
  return (
    <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[0.85em] text-ink">
      {children}
    </code>
  );
}

function Cmd({ children }: { children: React.ReactNode }) {
  return (
    <pre className="mt-1.5 overflow-x-auto rounded bg-code-bg px-2.5 py-1.5 font-mono text-[12px] text-[#e6e1d8]">
      {children}
    </pre>
  );
}
