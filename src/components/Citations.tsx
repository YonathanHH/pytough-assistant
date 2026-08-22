"use client";

import { useState } from "react";
import type { Citation, Confidence } from "@/lib/types";

/**
 * The sources panel.
 *
 * This is the part of the UI that makes the assistant checkable: every answer lists the
 * exact PDF page behind it, and the retrieved text is one click away, so a researcher
 * can confirm a method signature against the original manual rather than trusting the
 * model. Sources render as soon as retrieval finishes, before the answer streams in.
 */

const CONFIDENCE_STYLE: Record<Confidence, { label: string; className: string }> = {
  high: { label: "high confidence", className: "bg-accent-soft text-accent" },
  medium: { label: "medium confidence", className: "bg-surface-2 text-muted" },
  low: { label: "low confidence", className: "bg-warn-soft text-warn" },
};

export function Citations({
  citations,
  confidence,
  model,
  highlighted,
}: {
  citations: Citation[];
  confidence: Confidence;
  model: string;
  highlighted?: string | null;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);

  if (citations.length === 0) return null;
  const badge = CONFIDENCE_STYLE[confidence];

  return (
    <section className="mt-4 rounded-lg border border-border bg-surface-2/50">
      <header className="flex flex-wrap items-center gap-2 px-3 py-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-muted">Sources</h3>
        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
          {badge.label}
        </span>
        <span className="ml-auto truncate font-mono text-[11px] text-muted" title={model}>
          {model}
        </span>
      </header>

      <ul className="flex flex-col">
        {citations.map((citation) => {
          const isOpen = expanded === citation.label;
          const isHighlighted = highlighted === citation.label;
          return (
            <li
              key={citation.chunkId}
              id={`citation-${citation.label}`}
              className={`border-t border-border transition-colors ${
                isHighlighted ? "bg-accent-soft" : ""
              }`}
            >
              <button
                type="button"
                onClick={() => setExpanded(isOpen ? null : citation.label)}
                className="flex w-full items-baseline gap-2 px-3 py-2 text-left hover:bg-surface"
                aria-expanded={isOpen}
              >
                <span className="font-mono text-[11px] font-semibold text-accent">
                  {citation.label}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-ink">{citation.section}</span>
                  <span className="block truncate font-mono text-[11px] text-muted">
                    {citation.source} · p.{citation.page}
                  </span>
                </span>
                {citation.rerank !== undefined && (
                  <span
                    className="shrink-0 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] text-muted"
                    title="Relevance score from the LLM reranker (0-5) — how directly this passage answers the question, not just how it embeds."
                  >
                    {citation.rerank.toFixed(1)}/5
                  </span>
                )}
                {citation.degraded && (
                  <span
                    className="shrink-0 rounded bg-warn-soft px-1.5 py-0.5 text-[10px] font-medium text-warn"
                    title="From an imperfect OCR layer of a scanned page — verify the wording against the original PDF."
                  >
                    OCR
                  </span>
                )}
                <span className="shrink-0 text-[11px] text-muted">{isOpen ? "hide" : "show"}</span>
              </button>

              {isOpen && (
                <div className="border-t border-border bg-surface px-3 py-2.5">
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-muted">
                    {citation.excerpt}
                  </pre>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
