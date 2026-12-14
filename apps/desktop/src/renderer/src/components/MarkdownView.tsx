import { useState, type ReactNode } from "react";
import { Check, Copy, WrapText } from "lucide-react";

interface CodeBlockProps {
  language: string;
  code: string;
}

function CodeBlock({ language, code }: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div
      className="my-3 overflow-hidden rounded-xl border text-[12.5px]"
      style={{
        borderColor: "var(--border-machined)",
        backgroundColor: "var(--bg-code)",
      }}
    >
      <div
        className="flex items-center justify-between border-b px-3.5 py-1.5 text-[11.5px]"
        style={{
          backgroundColor: "var(--bg-code-header)",
          borderColor: "var(--border-hairline)",
          color: "var(--text-secondary)",
        }}
      >
        <span className="font-mono">{language || "纯文本"}</span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            data-testid="code-wrap-toggle"
            onClick={() => setWrapped((v) => !v)}
            className="cds-ghost-btn flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px]"
            data-active={wrapped ? "true" : undefined}
          >
            <WrapText className="size-3" />
            <span>{wrapped ? "不换行" : "换行"}</span>
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="cds-ghost-btn flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px]"
            style={{ color: copied ? "var(--success)" : undefined }}
          >
            {copied ? (
              <>
                <Check className="size-3" />
                <span>已复制</span>
              </>
            ) : (
              <>
                <Copy className="size-3" />
                <span>复制</span>
              </>
            )}
          </button>
        </div>
      </div>
      <pre
        className={`overflow-x-auto p-3.5 font-mono leading-[1.65] select-text ${
          wrapped ? "whitespace-pre-wrap break-words" : "whitespace-pre"
        }`}
      >
        <code style={{ color: "var(--text-primary)" }}>{code}</code>
      </pre>
    </div>
  );
}

function renderInline(text: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const tokenRe = /(`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*)/g;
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
          className="rounded-md px-1.5 py-0.5 font-mono text-[12.5px]"
          style={{
            backgroundColor: "var(--bg-user-bubble)",
            border: "1px solid var(--border-hairline)",
            color: "var(--text-primary)",
          }}
        >
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("[")) {
      const linkMatch = token.match(/^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/);
      if (linkMatch) {
        parts.push(
          <a
            key={key++}
            href={linkMatch[2]}
            target="_blank"
            rel="noopener noreferrer"
            className="underline decoration-current/40 underline-offset-2 transition-opacity hover:opacity-80"
            style={{ color: "var(--accent)" }}
          >
            {linkMatch[1]}
          </a>,
        );
      } else {
        parts.push(token);
      }
    } else if (token.startsWith("**")) {
      parts.push(
        <strong
          key={key++}
          className="font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {token.slice(2, -2)}
        </strong>,
      );
    } else if (token.startsWith("~~")) {
      parts.push(
        <del key={key++} style={{ color: "var(--text-muted)" }}>
          {token.slice(2, -2)}
        </del>,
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

function splitTableRow(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  return /^\|?(\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?$/.test(trimmed);
}

function renderProseBlock(seg: string, segIndex: number): ReactNode[] {
  const lines = seg.split(/\r?\n/);
  const nodes: ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Markdown Table detection
    if (
      trimmed.includes("|") &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      const headers = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (
        i < lines.length &&
        lines[i].trim().includes("|") &&
        lines[i].trim().length > 0
      ) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }

      nodes.push(
        <div
          key={`tbl-${segIndex}-${i}`}
          className="cds-prose-full my-3 overflow-x-auto rounded-xl border"
          style={{ borderColor: "var(--border-hairline)" }}
        >
          <table className="w-full border-collapse text-left text-[13px]">
            <thead>
              <tr
                style={{
                  backgroundColor: "var(--bg-elevated)",
                  borderBottom: "1px solid var(--border-subtle)",
                }}
              >
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    className="px-3.5 py-2 font-semibold"
                    style={{ color: "var(--text-primary)" }}
                  >
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((cells, ri) => (
                <tr
                  key={ri}
                  className="border-t"
                  style={{ borderColor: "var(--border-subtle)" }}
                >
                  {headers.map((_, ci) => (
                    <td
                      key={ci}
                      className="px-3.5 py-2"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {renderInline(cells[ci] ?? "")}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      nodes.push(
        <hr
          key={`hr-${segIndex}-${i}`}
          className="my-4 border-t"
          style={{ borderColor: "var(--border-subtle)" }}
        />,
      );
      i++;
      continue;
    }

    // Headings
    if (trimmed.startsWith("#### ")) {
      nodes.push(
        <h5
          key={`h4-${segIndex}-${i}`}
          className="pt-2 text-[14px] font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {renderInline(trimmed.slice(5))}
        </h5>,
      );
      i++;
      continue;
    }
    if (trimmed.startsWith("### ")) {
      nodes.push(
        <h4
          key={`h3-${segIndex}-${i}`}
          className="pt-2.5 text-[15px] font-semibold tracking-tight"
          style={{ color: "var(--text-primary)" }}
        >
          {renderInline(trimmed.slice(4))}
        </h4>,
      );
      i++;
      continue;
    }
    if (trimmed.startsWith("## ")) {
      nodes.push(
        <h3
          key={`h2-${segIndex}-${i}`}
          className="pt-3 text-[16.5px] font-semibold tracking-tight"
          style={{ color: "var(--text-primary)" }}
        >
          {renderInline(trimmed.slice(3))}
        </h3>,
      );
      i++;
      continue;
    }
    if (trimmed.startsWith("# ")) {
      nodes.push(
        <h2
          key={`h1-${segIndex}-${i}`}
          className="pt-3 text-[18px] font-semibold tracking-tight"
          style={{ color: "var(--text-primary)" }}
        >
          {renderInline(trimmed.slice(2))}
        </h2>,
      );
      i++;
      continue;
    }

    // Unordered list item
    if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      nodes.push(
        <div
          key={`ul-${segIndex}-${i}`}
          className="flex items-start gap-2.5 pl-1.5"
        >
          <span
            className="mt-[9px] size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: "var(--text-muted)" }}
          />
          <span className="flex-1">{renderInline(trimmed.slice(2))}</span>
        </div>,
      );
      i++;
      continue;
    }

    // Ordered list item
    if (/^\d+\.\s+/.test(trimmed)) {
      const m = trimmed.match(/^(\d+\.)\s+(.*)$/);
      nodes.push(
        <div
          key={`ol-${segIndex}-${i}`}
          className="flex items-start gap-2 pl-1"
        >
          <span
            className="mt-[1px] min-w-[20px] font-mono text-[12.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            {m?.[1]}
          </span>
          <span className="flex-1">{renderInline(m?.[2] ?? trimmed)}</span>
        </div>,
      );
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith("> ")) {
      nodes.push(
        <blockquote
          key={`bq-${segIndex}-${i}`}
          className="my-2 border-l-2 pl-3.5"
          style={{
            borderColor: "var(--accent)",
            color: "var(--text-secondary)",
          }}
        >
          {renderInline(trimmed.slice(2))}
        </blockquote>,
      );
      i++;
      continue;
    }

    // Regular paragraph
    nodes.push(
      <p key={`p-${segIndex}-${i}`} className="leading-[1.75]">
        {renderInline(line)}
      </p>,
    );
    i++;
  }

  return nodes;
}

export function MarkdownView({
  content,
  streaming = false,
}: {
  content: string;
  streaming?: boolean;
}) {
  const segments = content.split(/(```[\s\S]*?```)/g);

  return (
    <div
      className="space-y-2.5 text-[15px] leading-[1.7] select-text"
      style={{ color: "var(--text-primary)" }}
    >
      {segments.map((seg, i) => {
        if (seg.startsWith("```") && seg.endsWith("```")) {
          const inner = seg.slice(3, -3);
          const firstNl = inner.indexOf("\n");
          const language = firstNl === -1 ? "" : inner.slice(0, firstNl).trim();
          const code = firstNl === -1 ? inner : inner.slice(firstNl + 1);
          return <CodeBlock key={i} language={language} code={code} />;
        }

        const blockNodes = renderProseBlock(seg, i);
        if (blockNodes.length === 0) return null;
        return (
          <div key={i} className="cds-assistant-prose space-y-2">
            {blockNodes}
          </div>
        );
      })}
      {streaming && (
        <div className="cds-assistant-prose">
          <span className="cds-stream-caret" aria-hidden="true" />
        </div>
      )}
    </div>
  );
}
