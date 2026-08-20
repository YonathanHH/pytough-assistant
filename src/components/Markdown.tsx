"use client";

import { Fragment, type ReactNode, useState } from "react";

/**
 * A small Markdown renderer, written rather than imported.
 *
 * The model's output is a narrow, known subset: headings, paragraphs, lists, fenced
 * code, inline code, bold, and citation labels like `[S2]`. Those citation labels are
 * the reason this is hand-written — they must become interactive chips that scroll the
 * matching source into view, which a general renderer would need plugins and an AST
 * walk to achieve. Everything here is text, so there is no `dangerouslySetInnerHTML`
 * anywhere and model output can never inject markup.
 */

interface MarkdownProps {
  text: string;
  /** Labels that map to a real retrieved source; anything else renders as plain text. */
  knownCitations?: Set<string>;
  onCitationClick?: (label: string) => void;
}

export function Markdown({ text, knownCitations, onCitationClick }: MarkdownProps) {
  return (
    <div className="flex flex-col gap-3 text-[15px] leading-relaxed">
      {parseBlocks(text).map((block, i) => (
        <BlockView
          key={i}
          block={block}
          knownCitations={knownCitations}
          onCitationClick={onCitationClick}
        />
      ))}
    </div>
  );
}

type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "para"; text: string };

function parseBlocks(input: string): Block[] {
  const lines = input.split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    // Fenced code. An unterminated fence still renders — the model is streaming and
    // the closing fence may simply not have arrived yet.
    const fence = /^```([\w+-]*)\s*$/.exec(trimmed);
    if (fence) {
      const lang = fence[1] || "";
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!.trim())) {
        body.push(lines[i]!);
        i += 1;
      }
      i += 1; // consume the closing fence if present
      blocks.push({ kind: "code", lang, code: body.join("\n") });
      continue;
    }

    if (trimmed === "") {
      i += 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading?.[1] && heading[2] !== undefined) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2] });
      i += 1;
      continue;
    }

    if (/^>\s?/.test(trimmed)) {
      const body: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!.trim())) {
        body.push(lines[i]!.trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "quote", text: body.join(" ") });
      continue;
    }

    const bullet = /^[-*+]\s+(.*)$/.exec(trimmed);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      const items: string[] = [];
      while (i < lines.length) {
        const t = lines[i]!.trim();
        const b = /^[-*+]\s+(.*)$/.exec(t);
        const n = /^\d+[.)]\s+(.*)$/.exec(t);
        const match = ordered ? n : b;
        if (match?.[1] !== undefined) {
          items.push(match[1]);
          i += 1;
        } else if (t !== "" && items.length > 0 && !/^(#{1,6}\s|```)/.test(t)) {
          // Continuation line of the previous item.
          items[items.length - 1] += ` ${t}`;
          i += 1;
        } else {
          break;
        }
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }

    const para: string[] = [];
    while (i < lines.length) {
      const t = lines[i]!.trim();
      if (t === "" || /^(#{1,6}\s|```|>|[-*+]\s|\d+[.)]\s)/.test(t)) break;
      para.push(t);
      i += 1;
    }
    if (para.length > 0) blocks.push({ kind: "para", text: para.join(" ") });
  }

  return blocks;
}

function BlockView({
  block,
  knownCitations,
  onCitationClick,
}: {
  block: Block;
  knownCitations?: Set<string>;
  onCitationClick?: (label: string) => void;
}) {
  const inline = (text: string) => (
    <Inline text={text} knownCitations={knownCitations} onCitationClick={onCitationClick} />
  );

  switch (block.kind) {
    case "code":
      return <CodeBlock lang={block.lang} code={block.code} />;

    case "heading": {
      const size = block.level <= 2 ? "text-lg" : "text-base";
      return <p className={`${size} font-semibold text-ink mt-1`}>{inline(block.text)}</p>;
    }

    case "list":
      return block.ordered ? (
        <ol className="list-decimal pl-5 flex flex-col gap-1.5 marker:text-muted">
          {block.items.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </ol>
      ) : (
        <ul className="list-disc pl-5 flex flex-col gap-1.5 marker:text-muted">
          {block.items.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </ul>
      );

    case "quote":
      return (
        <blockquote className="border-l-2 border-border pl-3 text-muted italic">
          {inline(block.text)}
        </blockquote>
      );

    case "para":
      return <p>{inline(block.text)}</p>;
  }
}

/** Inline spans: `code`, **bold**, *italic*, and [S1] citation chips. */
function Inline({
  text,
  knownCitations,
  onCitationClick,
}: {
  text: string;
  knownCitations?: Set<string>;
  onCitationClick?: (label: string) => void;
}) {
  const pattern = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\n]+\*)|(\[S\d+\])/g;
  const nodes: ReactNode[] = [];
  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];

    if (token.startsWith("`")) {
      nodes.push(
        <code
          key={match.index}
          className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[0.87em] text-ink"
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      nodes.push(
        <strong key={match.index} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      nodes.push(<em key={match.index}>{token.slice(1, -1)}</em>);
    } else {
      const label = token.slice(1, -1);
      const known = !knownCitations || knownCitations.has(label);
      nodes.push(
        known ? (
          <button
            key={match.index}
            type="button"
            onClick={() => onCitationClick?.(label)}
            title={`Jump to source ${label}`}
            className="mx-0.5 inline-flex items-center rounded bg-accent-soft px-1.5 py-0.5 align-baseline font-mono text-[0.75em] font-semibold text-accent transition-opacity hover:opacity-75"
          >
            {label}
          </button>
        ) : (
          // A label the retriever never produced: show it, but do not dress it up as
          // a real citation.
          <span key={match.index} className="font-mono text-[0.8em] text-muted">
            {token}
          </span>
        ),
      );
    }
    last = match.index + token.length;
  }

  if (last < text.length) nodes.push(text.slice(last));
  return <Fragment>{nodes}</Fragment>;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard is unavailable over plain HTTP on some hosts; the code is still
      // selectable, so failing quietly is the right call.
    }
  };

  return (
    <div className="group relative overflow-hidden rounded-lg border border-border bg-code-bg">
      <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5">
        <span className="font-mono text-[11px] uppercase tracking-wider text-white/40">
          {lang || "text"}
        </span>
        <button
          type="button"
          onClick={copy}
          className="rounded px-2 py-0.5 font-sans text-[11px] text-white/50 transition-colors hover:bg-white/10 hover:text-white/90"
        >
          {copied ? "copied" : "copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-3 py-3">
        <code className="font-mono text-[13px] leading-[1.55] text-[#e6e1d8]">{code}</code>
      </pre>
    </div>
  );
}
