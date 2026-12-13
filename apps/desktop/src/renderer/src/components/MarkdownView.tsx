import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";

interface CodeBlockProps {
  language: string;
  code: string;
}

function CodeBlock({ language, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);

  const copy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      className="my-2.5 overflow-hidden rounded-lg border font-mono text-xs"
      style={{
        borderColor: "var(--border-subtle)",
        backgroundColor: "var(--bg-canvas)",
      }}
    >
      <div
        className="flex items-center justify-between border-b px-3 py-1.5 text-[11px]"
        style={{
          borderColor: "var(--border-subtle)",
          backgroundColor: "var(--bg-elevated)",
          color: "var(--fg-muted)",
        }}
      >
        <span>{language || "code"}</span>
        <button
          type="button"
          onClick={copy}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-black/10 dark:hover:bg-white/10"
          style={{ color: "var(--fg-secondary)" }}
        >
          {copied ? (
            <>
              <Check className="size-3" style={{ color: "var(--success)" }} />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Copy className="size-3" />
              <span>Copy</span>
            </>
          )}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 leading-relaxed select-text">
        <code>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parts.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      parts.push(
        <code
          key={key++}
          className="rounded px-1.5 py-0.5 font-mono text-[12px]"
          style={{ backgroundColor: "var(--bg-elevated)" }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**")) {
      parts.push(
        <strong key={key++} className="font-semibold">
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("*")) {
      parts.push(<em key={key++}>{token.slice(1, -1)}</em>);
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    parts.push(text.slice(lastIndex));
  }
  return parts;
}

export function MarkdownView({ content }: { content: string }) {
  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div className="space-y-2 text-[14px] leading-relaxed select-text">
      {segments.map((seg, i) => {
        if (seg.startsWith("```") && seg.endsWith("```")) {
          const inner = seg.slice(3, -3);
          const firstNl = inner.indexOf("\n");
          const language = firstNl === -1 ? "" : inner.slice(0, firstNl).trim();
          const code = firstNl === -1 ? inner : inner.slice(firstNl + 1);
          return <CodeBlock key={i} language={language} code={code} />;
        }

        const lines = seg.split(/\r?\n/);
        return (
          <div key={i} className="space-y-1.5">
            {lines.map((line, li) => {
              const trimmed = line.trim();
              if (!trimmed) return null;
              if (trimmed.startsWith("### ")) {
                return (
                  <h4 key={li} className="pt-1 text-sm font-semibold">
                    {renderInline(trimmed.slice(4))}
                  </h4>
                );
              }
              if (trimmed.startsWith("## ")) {
                return (
                  <h3 key={li} className="pt-1.5 text-[15px] font-semibold">
                    {renderInline(trimmed.slice(3))}
                  </h3>
                );
              }
              if (trimmed.startsWith("# ")) {
                return (
                  <h2 key={li} className="pt-2 text-base font-bold">
                    {renderInline(trimmed.slice(2))}
                  </h2>
                );
              }
              if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
                return (
                  <div key={li} className="flex gap-2 pl-2">
                    <span style={{ color: "var(--accent)" }}>•</span>
                    <span>{renderInline(trimmed.slice(2))}</span>
                  </div>
                );
              }
              if (/^\d+\.\s+/.test(trimmed)) {
                const m = trimmed.match(/^(\d+\.)\s+(.*)$/);
                return (
                  <div key={li} className="flex gap-2 pl-2">
                    <span className="font-mono text-xs" style={{ color: "var(--fg-muted)" }}>
                      {m?.[1]}
                    </span>
                    <span>{renderInline(m?.[2] ?? trimmed)}</span>
                  </div>
                );
              }
              if (trimmed.startsWith("> ")) {
                return (
                  <blockquote
                    key={li}
                    className="border-l-2 pl-3 italic"
                    style={{
                      borderColor: "var(--accent)",
                      color: "var(--fg-secondary)",
                    }}
                  >
                    {renderInline(trimmed.slice(2))}
                  </blockquote>
                );
              }
              return <p key={li}>{renderInline(line)}</p>;
            })}
          </div>
        );
      })}
    </div>
  );
}
