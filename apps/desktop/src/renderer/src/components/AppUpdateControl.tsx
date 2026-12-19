import type { AppUpdateState } from "@navis/ipc-contract";
import { Download, PackageOpen, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getNavisApi } from "../lib/navisClient";
import { SettingsRow } from "./settings/SettingsPrimitives";
import { Button } from "./ui/Button";
import { NavisIcon } from "./ui/NavisIcon";

function useAppUpdate() {
  const [state, setState] = useState<AppUpdateState>();
  const [pending, setPending] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    const updates = getNavisApi().updates;
    // A delayed snapshot must never rewind a newer progress or completion event.
    const initial = revision.current;
    const unsubscribe = updates.onChanged((next) => {
      revision.current++;
      setState(next);
      setPending(false);
    });
    void updates.getState().then(
      (next) => {
        if (revision.current === initial) setState(next);
      },
      () => {
        if (revision.current === initial) {
          setState({
            status: "error",
            platform: "other",
            currentVersion: "",
            message: "无法读取更新状态，请重试。",
          });
        }
      },
    );
    return () => {
      revision.current++;
      unsubscribe();
    };
  }, []);

  async function run(action: "check" | "download" | "install") {
    const started = revision.current;
    setPending(true);
    try {
      const next = await getNavisApi().updates[action]();
      if (revision.current === started) setState(next);
    } catch {
      if (revision.current === started && state) {
        setState({ ...state, status: "error", message: "更新操作失败，请重新检查。" });
      }
    } finally {
      if (revision.current === started) setPending(false);
    }
  }

  return { state, pending, run };
}

export function AppUpdateControl({ sidebar = false }: { sidebar?: boolean }) {
  const { state, pending, run } = useAppUpdate();
  if (!state) {
    return sidebar ? null : <SettingsRow title="正在读取版本…" />;
  }

  const { status, currentVersion, version, platform, message } = state;
  const available = status === "available";
  const ready = status === "ready";
  const downloading = status === "downloading";
  const installing = status === "installing";
  const checking = status === "checking";
  const busy = pending || checking || downloading || installing;
  const hasRelease = available || ready || downloading || installing;
  const retrying = version && (status === "error" || checking);
  if (sidebar && !hasRelease && !retrying) {
    return null;
  }

  const mac = platform === "darwin";
  const target = version ? "Navis " + version : "新版本";
  const percent = state.progress === undefined ? undefined : Math.floor(state.progress);
  const labels = {
    disabled: "检查更新",
    idle: "检查更新",
    checking: "检查中…",
    current: "检查更新",
    available: sidebar && version ? "升级到 " + version : mac ? "下载更新" : "升级并重启",
    downloading: percent === undefined ? "下载中…" : "下载中 " + percent + "%",
    ready: mac ? "打开 DMG" : "升级并重启",
    installing: mac ? "正在打开 DMG…" : "正在启动安装…",
    error: "重新检查更新",
  };
  const descriptions = {
    disabled: "当前环境不支持应用更新。",
    idle: "",
    checking: "正在检查是否有新版本…",
    current: "已是最新版本。",
    available: (version ? "发现新版本 " + version : "发现新版本") +
      (mac ? "，下载后可手动安装。" : "，确认后将自动下载、安装并重启。"),
    downloading: "正在下载 " + target,
    ready: target + (mac
      ? " 已下载。打开镜像后 Navis 将退出，请将应用拖入“应用程序”。"
      : " 已下载。确认后将自动安装并重启 Navis。"),
    installing: mac ? "正在打开安装镜像。" : "正在启动安装向导。",
    error: "更新失败，请重新检查。",
  };
  const button = (
    <Button
      variant={available || ready ? "primary" : "secondary"}
      className={sidebar ? "w-full" : undefined}
      title={sidebar ? message || descriptions[status] : undefined}
      loading={busy}
      disabled={status === "disabled"}
      leftIcon={sidebar && (
        <NavisIcon icon={ready ? PackageOpen : retrying ? RotateCw : Download} scale="sm" />
      )}
      onClick={() => void run(available && mac ? "download" : available || ready ? "install" : "check")}
    >
      <span className="truncate">{labels[status]}</span>
    </Button>
  );

  if (sidebar) {
    return (
      <div className="space-y-1">
        {button}
        {message && (
          <p role="status" className="px-1 text-[12px] leading-4 [overflow-wrap:anywhere] text-[var(--ink-secondary)]">
            {message}
          </p>
        )}
      </div>
    );
  }
  return (
    <SettingsRow
      title={currentVersion ? "Navis " + currentVersion : "Navis"}
      description={
        <span aria-live="polite" className="[overflow-wrap:anywhere]">
          {message || descriptions[status]}
        </span>
      }
      control={button}
      below={downloading && (
        <progress
          aria-label="更新下载进度"
          className="block h-1.5 w-full appearance-none overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-[var(--bg-hover)] [&::-webkit-progress-value]:bg-[var(--accent)]"
          max={100}
          value={percent}
        />
      )}
    />
  );
}
