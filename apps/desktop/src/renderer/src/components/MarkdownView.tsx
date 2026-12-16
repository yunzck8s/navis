import { cjk } from "@streamdown/cjk";
import { code } from "@streamdown/code";
import { math } from "@streamdown/math";
import { mermaid } from "@streamdown/mermaid";
import { WrapText } from "lucide-react";
import { type ComponentProps, isValidElement, memo, useMemo, useState } from "react";
import {
  CodeBlock,
  CodeBlockCopyButton,
  CodeBlockDownloadButton,
  type Components,
  defaultComponents,
  type ExtraProps,
  Streamdown,
  useIsCodeFenceIncomplete,
} from "streamdown";
import { getNavisApi } from "../lib/navisClient";
import { cn } from "../lib/utils";
import { useAppStore } from "../store/useAppStore";

const FULL_PLUGINS = { cjk, code, math, mermaid };
const TEXT_ONLY_PLUGINS = { cjk, code };
const SHIKI_THEMES: [
  "github-light",
  "github-dark",
] = ["github-light", "github-dark"];
const LANG_CLASS_RE = /language-([^\s]+)/;

function extractCodeText(children: unknown): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) {
    return children.map((c) => extractCodeText(c)).join("");
  }
  if (
    isValidElement(children) &&
    children.props &&
    typeof children.props === "object" &&
    "children" in children.props
  ) {
    return extractCodeText(
      (children.props as { children?: unknown }).children,
    );
  }
  return "";
}

type CodeComponentProps = ComponentProps<"code"> &
  ExtraProps & { "data-block"?: string };

function NavisMarkdownCode(props: CodeComponentProps) {
  const isBlock = "data-block" in props;
  const className = props.className;
  const match = className?.match(LANG_CLASS_RE);
  const language = match?.[1] ?? "";
  const isIncomplete = useIsCodeFenceIncomplete();
  const [wrapped, setWrapped] = useState(false);

  if (!isBlock || language === "mermaid") {
    return <defaultComponents.code {...props} />;
  }

  const rawCode = extractCodeText(props.children);
  const codeText = rawCode.endsWith("\n") ? rawCode.slice(0, -1) : rawCode;

  return (
    <CodeBlock
      code={codeText}
      language={language || "text"}
      isIncomplete={isIncomplete}
      className={cn(
        "my-3 text-[12.5px]",
        wrapped && "navis-code-wrap",
      )}
    >
      <button
        type="button"
        data-testid="code-wrap-toggle"
        onClick={() => setWrapped((v) => !v)}
        className="cds-ghost-btn flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]"
        data-active={wrapped ? "true" : undefined}
        title={wrapped ? "取消自动换行" : "自动换行"}
      >
        <WrapText className="size-3" />
        <span>{wrapped ? "不换行" : "换行"}</span>
      </button>
      <CodeBlockDownloadButton language={language || "txt"} />
      <CodeBlockCopyButton />
    </CodeBlock>
  );
}

type AnchorComponentProps = ComponentProps<"a"> & ExtraProps;

function NavisMarkdownLink({
  href,
  children,
  className,
  ...rest
}: AnchorComponentProps) {
  const isIncomplete = href === "streamdown:incomplete-link";
  const handleClick = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!href || isIncomplete) {
      e.preventDefault();
      return;
    }
    if (/^(https?:|mailto:)/i.test(href)) {
      e.preventDefault();
      void getNavisApi().window.openExternal({ url: href });
    }
  };

  return (
    <a
      {...rest}
      href={isIncomplete ? undefined : href}
      onClick={handleClick}
      rel="noreferrer"
      target="_blank"
      title={isIncomplete ? undefined : href}
      className={cn(
        "font-medium underline underline-offset-2 transition-colors hover:opacity-80",
        className,
      )}
      style={{ color: "var(--accent)" }}
    >
      {children}
    </a>
  );
}

const NAVIS_MARKDOWN_COMPONENTS: Components = {
  code: NavisMarkdownCode,
  table: (props) => (
    <div className="navis-table-layout">
      <defaultComponents.table {...props} />
    </div>
  ),
  a: NavisMarkdownLink,
};

export interface MarkdownViewProps {
  content: string;
  streaming?: boolean;
  className?: string;
}

export const MarkdownView = memo(
  function MarkdownView({
    content,
    streaming = false,
    className,
  }: MarkdownViewProps) {
    const renderDiagrams = useAppStore(
      (s) => s.appSettings.renderDiagrams !== false,
    );
    const plugins = useMemo(
      () => (renderDiagrams ? FULL_PLUGINS : TEXT_ONLY_PLUGINS),
      [renderDiagrams],
    );

    return (
      <div
        className={cn(
          "cds-assistant-prose navis-streamdown text-[15px] leading-[1.7] select-text",
          className,
        )}
      >
        <Streamdown
          plugins={plugins}
          shikiTheme={SHIKI_THEMES}
          components={NAVIS_MARKDOWN_COMPONENTS}
          isAnimating={streaming}
          caret={streaming ? "block" : undefined}
          linkSafety={{ enabled: false }}
          controls={{
            code: false,
            table: true,
            mermaid: renderDiagrams,
          }}
        >
          {content}
        </Streamdown>
      </div>
    );
  },
  (prev, next) =>
    prev.content === next.content &&
    prev.streaming === next.streaming &&
    prev.className === next.className,
);
