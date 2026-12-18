import {
  Code2,
  Download,
  FileDiff,
  Image as ImageIcon,
  Loader2,
  RotateCw,
  Save,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { navisToast } from "../../lib/feedback/toast";
import { getNavisApi } from "../../lib/navisClient";
import { isProdEnv } from "../../lib/opsTheme";
import { parseSshError } from "../../lib/sshError";
import { useSshStore } from "../../store/useSshStore";
import { loadMonaco, MonacoDiffModal } from "../k8s/YamlEditorTab";
import { Button, ErrorState } from "../ui";
import {
  detectMonacoLanguage,
  formatBytes,
  getImageMimeType,
  isImagePath,
} from "./SshSftpHelpers";

type StandaloneCodeEditor =
  import("monaco-editor").editor.IStandaloneCodeEditor;
type TextModel = import("monaco-editor").editor.ITextModel;

export type RemoteEditorEncoding = "utf-8" | "gbk" | "latin1";
export type RemoteEditorEol = "lf" | "crlf";

const MAX_EDITOR_BYTES = 10 * 1024 * 1024;

function decodeLatin1Base64(b64: string): string {
  return atob(b64);
}

function encodeLatin1Base64(text: string): string {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    bytes[i] = text.charCodeAt(i) & 0xff;
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

function applyLineEnding(text: string, eol: RemoteEditorEol): string {
  const normalized = text.replace(/\r\n/g, "\n");
  return eol === "crlf" ? normalized.replace(/\n/g, "\r\n") : normalized;
}

export interface SshRemoteEditorTabProps {
  tabId: string;
  hostId: string;
  path: string;
  active: boolean;
  isDark?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
}

export function SshRemoteEditorTab({
  hostId,
  path,
  active,
  isDark = true,
  onDirtyChange,
}: SshRemoteEditorTabProps) {
  const host = useSshStore((s) => s.hosts.find((h) => h.id === hostId));
  const sendToCoworkDiagnosis = useSshStore((s) => s.sendToCoworkDiagnosis);
  const isProd = host ? isProdEnv(host) : false;
  const isImage = isImagePath(path);

  const editorHostRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<StandaloneCodeEditor | null>(null);
  const modelRef = useRef<TextModel | null>(null);

  const [encoding, setEncoding] = useState<RemoteEditorEncoding>("utf-8");
  const [lineEnding, setLineEnding] = useState<RemoteEditorEol>("lf");
  const [originalContent, setOriginalContent] = useState("");
  const [currentContent, setCurrentContent] = useState("");
  const [imageDataUri, setImageDataUri] = useState<string | null>(null);
  const [fileSizeBytes, setFileSizeBytes] = useState<number>(0);
  const [modifiedAt, setModifiedAt] = useState<string | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{
    title: string;
    message: string;
    tooLarge?: boolean;
  } | null>(null);
  const [monacoFallback, setMonacoFallback] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);

  const dirty = !isImage && currentContent !== originalContent;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  const loadFile = useCallback(
    async (enc: RemoteEditorEncoding) => {
      setLoading(true);
      setError(null);
      try {
        if (isImage) {
          const res = await getNavisApi().ssh.sftpReadFile({
            hostId,
            path,
            encoding: "base64",
            maxBytes: MAX_EDITOR_BYTES,
          });
          setFileSizeBytes(res.sizeBytes);
          setModifiedAt(res.modifiedAt);
          setImageDataUri(
            `data:${getImageMimeType(path)};base64,${res.content}`,
          );
          return;
        }

        const ipcEncoding = enc === "latin1" ? "base64" : enc;
        const res = await getNavisApi().ssh.sftpReadFile({
          hostId,
          path,
          encoding: ipcEncoding,
          maxBytes: MAX_EDITOR_BYTES,
        });
        if (res.isBinary) {
          setError({
            title: "无法在文本编辑器中打开二进制文件",
            message: "该文件包含二进制数据，建议改用 SFTP 下载后本地查看。",
            tooLarge: true,
          });
          return;
        }
        const decoded =
          enc === "latin1" ? decodeLatin1Base64(res.content) : res.content;
        const nextEol: RemoteEditorEol =
          res.lineEnding === "crlf" ? "crlf" : "lf";
        setFileSizeBytes(res.sizeBytes);
        setModifiedAt(res.modifiedAt);
        setLineEnding(nextEol);
        setOriginalContent(decoded);
        setCurrentContent(decoded);
        if (modelRef.current && modelRef.current.getValue() !== decoded) {
          modelRef.current.setValue(decoded);
        }
      } catch (err) {
        const parsed = parseSshError(err);
        setError({
          title: parsed.title,
          message: parsed.message,
          tooLarge: parsed.code === "FILE_TOO_LARGE",
        });
      } finally {
        setLoading(false);
      }
    },
    [hostId, path, isImage],
  );

  useEffect(() => {
    void loadFile(encoding);
  }, [hostId, path, encoding, loadFile]);

  const handleSave = useCallback(async () => {
    if (isImage || saving) return;
    setSaving(true);
    const fileName = path.split("/").pop() || path;
    const textToWrite = applyLineEnding(currentContent, lineEnding);
    try {
      const res = await navisToast.runAsync(
        `navis:save:ssh:${hostId}:${path}`,
        `正在保存 ${fileName}…`,
        () =>
          getNavisApi().ssh.sftpWriteFile({
            hostId,
            path,
            content:
              encoding === "latin1"
                ? encodeLatin1Base64(textToWrite)
                : textToWrite,
            encoding: encoding === "latin1" ? "base64" : encoding,
            preserveMode: true,
            expectedModifiedAt: modifiedAt,
          }),
        {
          onSuccess: () => ({
            title: `已原子保存 ${fileName}`,
            opts: { description: path },
          }),
          onError: (err) => {
            const parsed = parseSshError(err);
            return {
              title: parsed.title,
              opts: {
                description: parsed.message,
                action: {
                  label: "重试",
                  onClick: () => void saveRef.current(),
                },
              },
            };
          },
        },
      );
      setOriginalContent(textToWrite);
      setCurrentContent(textToWrite);
      setFileSizeBytes(res.sizeBytes);
      setModifiedAt(res.modifiedAt);
      setDiffOpen(false);
    } catch {
      // error toast already surfaced by navisToast.runAsync
    } finally {
      setSaving(false);
    }
  }, [
    isImage,
    saving,
    currentContent,
    lineEnding,
    hostId,
    path,
    encoding,
    modifiedAt,
  ]);

  const saveRef = useRef(handleSave);
  saveRef.current = handleSave;

  // Lazy-mount Monaco editor when text file is loaded
  useEffect(() => {
    if (isImage || loading || error || !editorHostRef.current) return;
    let disposed = false;

    void loadMonaco()
      .then((monaco) => {
        if (disposed || !editorHostRef.current) return;
        try {
          const lang = detectMonacoLanguage(path);
          const model = monaco.editor.createModel(currentContent, lang);
          const editor = monaco.editor.create(editorHostRef.current, {
            model,
            theme: isDark ? "vs-dark" : "vs",
            automaticLayout: true,
            minimap: { enabled: false },
            fontSize: 12.5,
            tabSize: 2,
            scrollBeyondLastLine: false,
            wordWrap: "off",
            fontFamily:
              '"JetBrains Mono", "Cascadia Code", Menlo, Consolas, monospace',
          });
          modelRef.current = model;
          editorRef.current = editor;
          setMonacoFallback(false);

          editor.onDidChangeModelContent(() => {
            setCurrentContent(model.getValue());
          });
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
            void saveRef.current();
          });
        } catch {
          setMonacoFallback(true);
        }
      })
      .catch(() => {
        if (!disposed) setMonacoFallback(true);
      });

    return () => {
      disposed = true;
      try {
        editorRef.current?.dispose();
      } catch {
        // ignore
      }
      try {
        modelRef.current?.dispose();
      } catch {
        // ignore
      }
      editorRef.current = null;
      modelRef.current = null;
    };
  }, [isImage, loading, Boolean(error), path]);

  // Sync theme to mounted Monaco instance
  useEffect(() => {
    if (!editorRef.current) return;
    void loadMonaco()
      .then((m) => m.editor.setTheme(isDark ? "vs-dark" : "vs"))
      .catch(() => undefined);
  }, [isDark]);

  // Trigger layout when Dockview tab becomes active
  useEffect(() => {
    if (active) {
      editorRef.current?.layout();
    }
  }, [active]);

  const handleDownloadFallback = async () => {
    const localDir = await getNavisApi().window.selectFolder();
    if (!localDir) return;
    await getNavisApi().ssh.sftpStartDownload({
      hostId,
      remotePaths: [path],
      localDir,
      mode: "file",
      conflictPolicy: "ask",
    });
  };

  const handleDiagnose = async () => {
    await sendToCoworkDiagnosis({
      hostId,
      hostAlias: host?.title ?? hostId,
      hostAddr: host ? `${host.host}:${host.port}` : undefined,
      envTag: host?.envTag,
      selectedFilePath: path,
      terminalSnippet: currentContent.slice(0, 4000) || undefined,
      triggerSource: "sftp_error",
      includeMetricsSnapshot: true,
    });
  };

  return (
    <div
      data-testid="ssh-remote-editor-tab"
      className="flex h-full min-h-0 flex-col overflow-hidden"
      style={{ backgroundColor: "var(--bg-code)" }}
    >
      {/* Header Toolbar */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-1.5 text-[11.5px]"
        style={{
          backgroundColor: "var(--bg-elevated)",
          borderColor: "var(--border-subtle)",
        }}
      >
        <div className="flex min-w-0 items-center gap-2">
          {isImage ? (
            <ImageIcon
              className="size-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
          ) : (
            <Code2
              className="size-3.5 shrink-0"
              style={{ color: "var(--accent)" }}
            />
          )}
          <span
            className="truncate font-mono font-medium"
            style={{ color: "var(--text-primary)" }}
            title={path}
          >
            {path}
          </span>
          {isProd && (
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold"
              style={{
                backgroundColor: "var(--danger-soft)",
                color: "var(--danger)",
              }}
            >
              PROD
            </span>
          )}
          {dirty && (
            <span
              data-testid="ssh-editor-dirty-badge"
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium"
              style={{
                backgroundColor: "var(--warning-soft)",
                color: "var(--warning)",
              }}
            >
              未保存
            </span>
          )}
          <span
            className="shrink-0 font-mono text-[10.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            {formatBytes(fileSizeBytes)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {!isImage && (
            <>
              <button
                type="button"
                onClick={() =>
                  setLineEnding((v) => (v === "lf" ? "crlf" : "lf"))
                }
                className="cds-ghost-btn h-6 cursor-pointer rounded border px-1.5 font-mono text-[10.5px]"
                style={{ borderColor: "var(--border-subtle)" }}
                title="切换换行符 (LF / CRLF)"
              >
                {lineEnding.toUpperCase()}
              </button>

              <select
                value={encoding}
                onChange={(e) =>
                  setEncoding(e.target.value as RemoteEditorEncoding)
                }
                aria-label="文件编码"
                className="h-6 rounded border px-1.5 font-mono text-[10.5px] outline-none"
                style={{
                  backgroundColor: "var(--bg-canvas)",
                  borderColor: "var(--border-subtle)",
                  color: "var(--text-secondary)",
                }}
              >
                <option value="utf-8">UTF-8</option>
                <option value="gbk">GBK</option>
                <option value="latin1">Latin-1</option>
              </select>

              <Button
                variant="secondary"
                size="xs"
                disabled={!dirty}
                leftIcon={<FileDiff className="size-3" />}
                onClick={() => setDiffOpen(true)}
              >
                变更对比
              </Button>

              <Button
                variant="primary"
                size="xs"
                loading={saving}
                disabled={!dirty}
                leftIcon={<Save className="size-3" />}
                onClick={() => void handleSave()}
              >
                保存
              </Button>
            </>
          )}

          <Button
            variant="ghost"
            size="xs"
            leftIcon={<RotateCw className="size-3" />}
            onClick={() => void loadFile(encoding)}
          >
            重载
          </Button>

          <Button
            variant="ai"
            size="xs"
            leftIcon={<Sparkles className="size-3" />}
            onClick={() => void handleDiagnose()}
          >
            AI 诊断
          </Button>
        </div>
      </div>

      {/* Body */}
      {loading ? (
        <div
          className="flex flex-1 items-center justify-center gap-2 text-[12px]"
          style={{ color: "var(--text-muted)" }}
        >
          <Loader2 className="size-4 animate-spin" />
          <span>正在加载远端文件…</span>
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center">
          <ErrorState
            title={error.title}
            message={error.message}
            onRetry={() => void loadFile(encoding)}
            onDiagnose={() => void handleDiagnose()}
          />
          {error.tooLarge && (
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<Download className="size-3.5" />}
              onClick={() => void handleDownloadFallback()}
            >
              通过 SFTP 下载到本地
            </Button>
          )}
        </div>
      ) : isImage && imageDataUri ? (
        <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
          <img
            src={imageDataUri}
            alt={path}
            className="max-h-full max-w-full rounded-lg border object-contain"
            style={{ borderColor: "var(--border-subtle)" }}
          />
        </div>
      ) : monacoFallback ? (
        <textarea
          value={currentContent}
          onChange={(e) => setCurrentContent(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              void handleSave();
            }
          }}
          className="min-h-0 flex-1 resize-none p-3 font-mono text-[12px] outline-none"
          style={{
            backgroundColor: "var(--bg-code)",
            color: "var(--text-primary)",
          }}
        />
      ) : (
        <div ref={editorHostRef} className="min-h-0 flex-1" />
      )}

      {/* Pre-Save Diff Preview Modal */}
      <MonacoDiffModal
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
        title={`保存前变更对比 · ${path.split("/").pop() ?? path}`}
        subtitle={`${host?.title ?? hostId}:${path}（批准后以原子重命名写回）`}
        original={originalContent}
        modified={applyLineEnding(currentContent, lineEnding)}
        language={detectMonacoLanguage(path)}
        isDark={isDark}
        onConfirm={handleSave}
        confirmLabel="确认原子保存"
        confirming={saving}
      />
    </div>
  );
}
