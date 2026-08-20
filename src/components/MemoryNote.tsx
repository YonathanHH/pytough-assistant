"use client";

import { useState } from "react";
import type { RecalledMemoryRef } from "@/lib/types";

/**
 * Shows which past exchanges were recalled into this turn.
 *
 * Surfacing this is a correctness feature, not a flourish. Memory changes what the
 * model sees, so an answer that leans on a recalled exchange is not reproducible from
 * the visible transcript alone. If the assistant says something surprising, the first
 * question is "what else was in its context" — this answers it, and it is styled
 * deliberately unlike the Sources panel so recalled history is never mistaken for
 * documentation.
 */

export function MemoryNote({ memory }: { memory: RecalledMemoryRef[] }) {
  const [open, setOpen] = useState(false);
  if (memory.length === 0) return null;

  return (
    <div className="mt-3 text-[12px]">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-muted transition-colors hover:bg-surface-2 hover:text-ink"
        aria-expanded={open}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
          <path d="M12 8v4l3 3" />
          <circle cx="12" cy="12" r="9" />
        </svg>
        Recalled {memory.length} earlier exchange{memory.length === 1 ? "" : "s"}
        <span className="text-[10px]">{open ? "▲" : "▼"}</span>
      </button>

      {open && (
        <ul className="mt-1.5 flex flex-col gap-1.5 border-l-2 border-border pl-3">
          {memory.map((entry) => (
            <li key={entry.id} className="text-muted">
              <span className="text-ink">{entry.question}</span>
              <span className="ml-1.5 whitespace-nowrap font-mono text-[10px]">
                {entry.sameSession ? "this session" : formatWhen(entry.createdAt)} ·{" "}
                {(entry.similarity * 100).toFixed(0)}% match
                {entry.refused ? " · was unanswered" : ""}
              </span>
            </li>
          ))}
          <li className="mt-0.5 text-[11px] italic text-muted">
            Context only — the assistant cannot cite these, and the manuals always win.
          </li>
        </ul>
      )}
    </div>
  );
}

function formatWhen(timestamp: number): string {
  const minutes = Math.round((Date.now() - timestamp) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}
