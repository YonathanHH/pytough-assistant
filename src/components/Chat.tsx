"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { getSessionId, rotateSessionId } from "@/lib/client/session";
import { readChatStream } from "@/lib/client/stream";
import type { HealthStatus, UiMessage } from "@/lib/client/types";
import type { ImageAttachment } from "@/lib/types";
import { Citations } from "./Citations";
import { Composer } from "./Composer";
import { Markdown } from "./Markdown";
import { MemoryNote } from "./MemoryNote";
import { SetupBanner } from "./SetupBanner";

const SUGGESTIONS = [
  "How do I read a time series for one block from a TOUGH2 listing file?",
  "Write a script that loads a MULgraph geometry file and plots the model layers.",
  "How do I set rock type properties on a t2grid and write the input file?",
  "What does the ROCKS block contain in a TOUGH2 input file?",
];

export function Chat() {
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [busy, setBusy] = useState(false);
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState("");
  const [memoryCount, setMemoryCount] = useState(0);

  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Auto-scroll only while the user is already at the bottom, so scrolling up to read
  // a citation is not yanked away by the next token.
  const pinnedRef = useRef(true);

  // localStorage is not available during SSR, so the id is resolved after mount.
  useEffect(() => {
    setSessionId(getSessionId());
  }, []);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json() as Promise<HealthStatus>)
      .then((status) => {
        setHealth(status);
        setMemoryCount(status.memory?.entries ?? 0);
      })
      .catch(() => setHealth(null));
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && pinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const send = useCallback(
    async (text: string, images: ImageAttachment[]) => {
      const controller = new AbortController();
      abortRef.current = controller;
      setBusy(true);
      pinnedRef.current = true;

      const userMessage: UiMessage = {
        id: crypto.randomUUID(),
        role: "user",
        content: text,
        images: images.length > 0 ? images : undefined,
      };
      const assistantId = crypto.randomUUID();

      // Snapshot the history *before* this turn; the server replays it as context.
      const history = messages
        .filter((m) => !m.error)
        .map((m) => ({ role: m.role, content: m.content }));

      setMessages((prev) => [
        ...prev,
        userMessage,
        { id: assistantId, role: "assistant", content: "", streaming: true },
      ]);

      const patch = (update: Partial<UiMessage>) =>
        setMessages((prev) =>
          prev.map((m) => (m.id === assistantId ? { ...m, ...update } : m)),
        );

      try {
        const response = await fetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            question: text,
            history,
            images: images.map((i) => i.dataUrl),
            sessionId,
          }),
        });

        if (!response.ok) {
          const detail = (await response.json().catch(() => null)) as { error?: string } | null;
          patch({ error: detail?.error ?? `Request failed (${response.status}).`, streaming: false });
          return;
        }

        let buffered = "";
        for await (const event of readChatStream(response)) {
          switch (event.type) {
            case "sources":
              patch({
                citations: event.citations,
                confidence: event.confidence,
                model: event.model,
                memory: event.memory,
              });
              break;
            case "delta":
              buffered += event.text;
              patch({ content: buffered });
              break;
            case "refusal":
              buffered += event.message;
              patch({ content: buffered, refused: true });
              break;
            case "error":
              patch({ error: event.message });
              break;
            case "done":
              patch({ streaming: false });
              break;
          }
        }
      } catch (error) {
        if ((error as Error).name !== "AbortError") {
          patch({ error: (error as Error).message, streaming: false });
        }
      } finally {
        patch({ streaming: false });
        setBusy(false);
        abortRef.current = null;
        // The turn just answered was appended to memory server-side; reflect that.
        if (sessionId) setMemoryCount((n) => n + 1);
      }
    },
    [messages, sessionId],
  );

  const stop = () => {
    abortRef.current?.abort();
    setBusy(false);
  };

  /** Clears the transcript and starts a new session, without deleting memories. */
  const newConversation = () => {
    setMessages([]);
    setSessionId(rotateSessionId());
  };

  /** Deletes every remembered exchange. Irreversible, so it asks first. */
  const forgetEverything = async () => {
    if (memoryCount === 0) return;
    if (!window.confirm(`Forget all ${memoryCount} remembered exchanges? This cannot be undone.`)) {
      return;
    }
    await fetch("/api/memory", { method: "DELETE" }).catch(() => null);
    setMemoryCount(0);
  };

  const jumpToCitation = (label: string) => {
    setHighlighted(label);
    document
      .getElementById(`citation-${label}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
    setTimeout(() => setHighlighted(null), 1800);
  };

  const indexSummary = useMemo(() => {
    if (!health?.index) return null;
    const pages = health.index.sources.reduce((sum, s) => sum + s.pages, 0);
    return `${health.index.chunks.toLocaleString()} chunks · ${pages} pages · ${
      health.index.retrieval === "hybrid" ? "hybrid search" : "keyword search"
    }`;
  }, [health]);

  const blocked = health !== null && !health.index;

  return (
    <div className="flex h-dvh flex-col">
      <header className="shrink-0 border-b border-border bg-surface px-4 py-3">
        <div className="mx-auto flex w-full max-w-3xl items-baseline gap-3">
          <h1 className="text-[15px] font-semibold text-ink">PyTOUGH Assistant</h1>
          <p className="hidden text-xs text-muted sm:block">
            grounded in the PyTOUGH and TOUGH2 manuals
          </p>
          {indexSummary && (
            <span className="ml-auto hidden font-mono text-[11px] text-muted lg:block">
              {indexSummary}
            </span>
          )}

          <div className="ml-auto flex items-center gap-1 lg:ml-3">
            {health?.memory?.enabled && (
              <button
                type="button"
                onClick={forgetEverything}
                title={`${memoryCount} exchange${memoryCount === 1 ? "" : "s"} remembered across sessions. Click to forget all of them.`}
                className="rounded px-2 py-1 font-mono text-[11px] text-muted transition-colors hover:bg-surface-2 hover:text-ink"
              >
                memory {memoryCount}
              </button>
            )}
            {messages.length > 0 && (
              <button
                type="button"
                onClick={newConversation}
                title="Start a fresh conversation. Nothing is forgotten — past exchanges can still be recalled."
                className="rounded px-2 py-1 text-xs text-muted transition-colors hover:bg-surface-2 hover:text-ink"
              >
                New chat
              </button>
            )}
          </div>
        </div>
      </header>

      <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto">
        <SetupBanner health={health} />

        {messages.length === 0 ? (
          <Welcome onPick={(q) => void send(q, [])} disabled={blocked} />
        ) : (
          <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6">
            {messages.map((message) => (
              <MessageView
                key={message.id}
                message={message}
                highlighted={highlighted}
                onCitationClick={jumpToCitation}
              />
            ))}
          </div>
        )}
      </div>

      <Composer
        onSend={(text, images) => void send(text, images)}
        onStop={stop}
        busy={busy}
        disabled={blocked}
        disabledReason="Run `pnpm ingest` to build the index first"
      />
    </div>
  );
}

function MessageView({
  message,
  highlighted,
  onCitationClick,
}: {
  message: UiMessage;
  highlighted: string | null;
  onCitationClick: (label: string) => void;
}) {
  const knownCitations = useMemo(
    () => new Set((message.citations ?? []).map((c) => c.label)),
    [message.citations],
  );

  if (message.role === "user") {
    return (
      <div className="flex flex-col items-end gap-2">
        {message.images && message.images.length > 0 && (
          <div className="flex flex-wrap justify-end gap-2">
            {message.images.map((image, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={i}
                src={image.dataUrl}
                alt={image.name ?? "attachment"}
                className="max-h-40 rounded-lg border border-border"
              />
            ))}
          </div>
        )}
        {message.content && (
          <div className="max-w-[85%] rounded-2xl rounded-br-md bg-surface-2 px-4 py-2.5 text-[15px] text-ink">
            {message.content}
          </div>
        )}
      </div>
    );
  }

  const waiting = message.streaming && !message.content && !message.error;

  return (
    <div className="flex flex-col">
      {waiting && (
        <p className="text-sm text-muted">
          {message.citations ? "Writing the answer…" : "Searching the manuals…"}
        </p>
      )}

      {message.error && (
        <div className="rounded-lg border border-accent/40 bg-accent-soft px-3.5 py-3 text-[13px]">
          <p className="font-semibold text-ink">Something went wrong</p>
          <p className="mt-1 text-muted">{message.error}</p>
        </div>
      )}

      {message.content && (
        <div
          className={
            message.refused
              ? "rounded-lg border border-border bg-warn-soft px-3.5 py-3 text-[15px]"
              : message.streaming
                ? "streaming-caret"
                : undefined
          }
        >
          <Markdown
            text={message.content}
            knownCitations={knownCitations}
            onCitationClick={onCitationClick}
          />
        </div>
      )}

      {message.citations && message.confidence && message.model && (
        <Citations
          citations={message.citations}
          confidence={message.confidence}
          model={message.model}
          highlighted={highlighted}
        />
      )}

      {message.memory && message.memory.length > 0 && <MemoryNote memory={message.memory} />}
    </div>
  );
}

function Welcome({ onPick, disabled }: { onPick: (q: string) => void; disabled: boolean }) {
  return (
    <div className="mx-auto w-full max-w-3xl px-4 py-10">
      <h2 className="text-xl font-semibold text-ink">Write PyTOUGH code, with the page it came from</h2>
      <p className="mt-2 max-w-xl text-[15px] text-muted">
        Every answer is retrieved from the PyTOUGH documentation and the TOUGH2 user guide
        before it is written, and cites the exact page. When the manuals do not cover
        something, it says so instead of guessing.
      </p>

      <ul className="mt-6 flex flex-col gap-2">
        {SUGGESTIONS.map((suggestion) => (
          <li key={suggestion}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPick(suggestion)}
              className="w-full rounded-lg border border-border bg-surface px-3.5 py-2.5 text-left text-[14px] text-ink transition-colors hover:border-accent disabled:cursor-not-allowed disabled:opacity-50"
            >
              {suggestion}
            </button>
          </li>
        ))}
      </ul>

      <p className="mt-6 text-xs text-muted">
        You can also attach a screenshot — a plot, a traceback, or part of an input deck — and
        ask about it.
      </p>
    </div>
  );
}
