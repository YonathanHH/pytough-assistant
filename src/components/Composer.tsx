"use client";

import { type ChangeEvent, type KeyboardEvent, useEffect, useRef, useState } from "react";
import type { ImageAttachment } from "@/lib/types";

/**
 * The input box.
 *
 * Image attachments matter here more than in a general chat app: a researcher
 * debugging a model usually has a screenshot — a MULgraph geometry plot, a traceback,
 * a slice of a TOUGH2 input deck — and describing it in words is slower and lossier
 * than pasting it. Paste and drag-and-drop are both wired up for that reason.
 */

const MAX_IMAGES = 4;
const MAX_BYTES = 6 * 1024 * 1024;

export function Composer({
  onSend,
  onStop,
  busy,
  disabled,
  disabledReason,
}: {
  onSend: (text: string, images: ImageAttachment[]) => void;
  onStop: () => void;
  busy: boolean;
  disabled: boolean;
  disabledReason?: string;
}) {
  const [text, setText] = useState("");
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const [error, setError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  // Grow with content up to a cap, so a long question is visible without the
  // composer eating the transcript.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [text]);

  const addFiles = async (files: FileList | File[]) => {
    const accepted: ImageAttachment[] = [];
    for (const file of Array.from(files)) {
      if (!file.type.startsWith("image/")) continue;
      if (file.size > MAX_BYTES) {
        setError(`${file.name} is larger than 6 MB.`);
        continue;
      }
      if (images.length + accepted.length >= MAX_IMAGES) {
        setError(`At most ${MAX_IMAGES} images per message.`);
        break;
      }
      accepted.push({ dataUrl: await readAsDataUrl(file), name: file.name });
    }
    if (accepted.length > 0) {
      setImages((prev) => [...prev, ...accepted]);
      setError(null);
    }
  };

  const submit = () => {
    if (busy || disabled) return;
    if (!text.trim() && images.length === 0) return;
    onSend(text.trim(), images);
    setText("");
    setImages([]);
    setError(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter is a newline — the convention every chat UI uses.
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  };

  return (
    <div
      className="border-t border-border bg-surface px-4 py-3"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        void addFiles(e.dataTransfer.files);
      }}
    >
      <div className="mx-auto w-full max-w-3xl">
        {images.length > 0 && (
          <ul className="mb-2 flex flex-wrap gap-2">
            {images.map((image, i) => (
              <li key={i} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={image.dataUrl}
                  alt={image.name ?? "attachment"}
                  className="h-16 w-16 rounded border border-border object-cover"
                />
                <button
                  type="button"
                  aria-label={`Remove ${image.name ?? "image"}`}
                  onClick={() => setImages((prev) => prev.filter((_, index) => index !== i))}
                  className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-surface text-[11px] text-muted hover:text-ink"
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}

        {error && <p className="mb-2 text-xs text-warn">{error}</p>}

        <div className="flex items-end gap-2 rounded-xl border border-border bg-canvas px-2 py-2 focus-within:border-accent">
          <label
            className="cursor-pointer rounded-lg px-2 py-2 text-muted transition-colors hover:bg-surface-2 hover:text-ink"
            title="Attach an image (plot, traceback, input deck screenshot)"
          >
            <input
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                if (e.target.files) void addFiles(e.target.files);
                e.target.value = "";
              }}
            />
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden>
              <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
            </svg>
          </label>

          <textarea
            ref={textareaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length > 0) {
                e.preventDefault();
                void addFiles(files);
              }
            }}
            rows={1}
            disabled={disabled}
            placeholder={
              disabled
                ? (disabledReason ?? "Unavailable")
                : "Ask how to do something in PyTOUGH — e.g. read a time series from a listing file"
            }
            className="max-h-[220px] min-h-[24px] flex-1 resize-none bg-transparent py-1.5 text-[15px] text-ink outline-none placeholder:text-muted disabled:cursor-not-allowed"
          />

          {busy ? (
            <button
              type="button"
              onClick={onStop}
              className="rounded-lg border border-border px-3 py-1.5 text-sm text-muted transition-colors hover:text-ink"
            >
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={disabled || (!text.trim() && images.length === 0)}
              className="rounded-lg bg-accent px-3.5 py-1.5 text-sm font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-35"
            >
              Send
            </button>
          )}
        </div>

        <p className="mt-1.5 px-1 text-[11px] text-muted">
          Enter to send, Shift+Enter for a newline. Answers cite the PDF page they came from —
          verify anything you are about to run.
        </p>
      </div>
    </div>
  );
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.readAsDataURL(file);
  });
}
