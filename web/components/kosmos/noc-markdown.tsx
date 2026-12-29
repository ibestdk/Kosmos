"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyToClipboard } from "./clipboard";
import { Button } from "@/components/ui/button";

type Block =
  | { kind: "heading"; level: number; text: string }
  | { kind: "code"; lang: string; content: string }
  | { kind: "list"; items: { checked?: boolean; text: string }[] }
  | { kind: "paragraph"; text: string };

function parseMarkdown(input: string): Block[] {
  const lines = input.replaceAll("\r\n", "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.trim().startsWith("```")) {
      const lang = line.trim().slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ kind: "code", lang, content: buf.join("\n") });
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      blocks.push({ kind: "heading", level: heading[1].length, text: heading[2].trim() });
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: { checked?: boolean; text: string }[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        const raw = lines[i].replace(/^\s*[-*]\s+/, "");
        const check = raw.match(/^\[(x|X| )\]\s+(.+)$/);
        if (check) items.push({ checked: check[1].toLowerCase() === "x", text: check[2] });
        else items.push({ text: raw });
        i++;
      }
      blocks.push({ kind: "list", items });
      continue;
    }
    const para: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith("```") &&
      !/^#{1,3}\s+/.test(lines[i]) &&
      !/^\s*[-*]\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push({ kind: "paragraph", text: para.join(" ") });
  }
  return blocks;
}

function InlineText({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`)/g);
  return (
    <>
      {parts.map((part, idx) =>
        part.startsWith("`") && part.endsWith("`") && part.length > 2 ? (
          <code key={idx} className="noc-inline-code">{part.slice(1, -1)}</code>
        ) : (
          <span key={idx}>{part}</span>
        ),
      )}
    </>
  );
}

function CodeBlock({ lang, content }: { lang: string; content: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="noc-code-block">
      <div className="noc-code-head">
        <span>{lang || "command"}</span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => {
            void copyToClipboard(content).then(ok => {
              if (ok) {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              }
            });
          }}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
      <pre><code>{content}</code></pre>
    </div>
  );
}

export function NocMarkdown({ text }: { text: string }) {
  const blocks = parseMarkdown(text);
  return (
    <div className="noc-markdown">
      {blocks.map((block, idx) => {
        if (block.kind === "heading") {
          return block.level === 1 ? <h3 key={idx}>{block.text}</h3> : <h4 key={idx}>{block.text}</h4>;
        }
        if (block.kind === "code") {
          return <CodeBlock key={idx} lang={block.lang} content={block.content} />;
        }
        if (block.kind === "list") {
          return (
            <ul key={idx}>
              {block.items.map((item, j) => (
                <li key={j}>
                  {item.checked !== undefined && <span aria-hidden="true">{item.checked ? "☑ " : "☐ "}</span>}
                  <InlineText text={item.text} />
                </li>
              ))}
            </ul>
          );
        }
        return <p key={idx}><InlineText text={block.text} /></p>;
      })}
    </div>
  );
}
