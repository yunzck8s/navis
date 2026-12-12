import { useEffect, useState } from "react";
import { System, Window } from "@wailsio/runtime";
import { Bot, Boxes, Minus, RefreshCw, Server, Square, X } from "lucide-react";
import { AppService } from "../bindings/github.com/yunzck8s/navis/internal/desktop/bindings";
import type { AppInfo } from "../bindings/github.com/yunzck8s/navis/internal/core";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const drag = { "--wails-draggable": "drag" } as React.CSSProperties;
const noDrag = { "--wails-draggable": "no-drag" } as React.CSSProperties;
const isMac = System.IsMac();

function WindowControls() {
  const btn = "grid w-11 place-items-center transition-colors hover:bg-white/10";
  return (
    <div className="flex h-full" style={noDrag}>
      <button aria-label="最小化" className={btn} onClick={() => Window.Minimise()}>
        <Minus className="size-3.5" />
      </button>
      <button aria-label="最大化" className={btn} onClick={() => Window.ToggleMaximise()}>
        <Square className="size-3" />
      </button>
      <button aria-label="关闭" className={cn(btn, "hover:bg-red-600 hover:text-white")} onClick={() => Window.Close()}>
        <X className="size-3.5" />
      </button>
    </div>
  );
}

// Transparent title bar over the native material. macOS keeps its traffic
// lights (left inset); Windows draws its own caption buttons.
function TitleBar() {
  return (
    <header
      className={cn("flex h-9 shrink-0 items-center justify-between text-xs", isMac ? "pl-20" : "pl-3")}
      style={drag}
      onDoubleClick={() => Window.ToggleMaximise()}
    >
      <span className="font-semibold tracking-wide">Navis</span>
      {!isMac && <WindowControls />}
    </header>
  );
}

const nav = [
  { icon: Boxes, label: "Kubernetes" },
  { icon: Server, label: "主机" },
  { icon: Bot, label: "AI" },
];

// Sidebar stays transparent so the native Mica / Vibrancy material shows through.
function Sidebar() {
  return (
    <nav className="flex w-52 shrink-0 flex-col gap-0.5 px-2 py-1 text-sm">
      {nav.map(({ icon: Icon, label }) => (
        <div key={label} className="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-foreground/80 hover:bg-white/8">
          <Icon className="size-4" />
          {label}
        </div>
      ))}
    </nav>
  );
}

export default function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    setError(null);
    AppService.Info().then(setInfo).catch((e) => setError(String(e)));
  };

  useEffect(load, []);

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        {/* Opaque work area: no backdrop-filter here (performance red line). */}
        <main className="grid flex-1 place-items-center rounded-tl-lg border-t border-l bg-background">
          <section className="w-80 space-y-4 rounded-lg border bg-muted/40 p-6">
            <h1 className="text-lg font-semibold">Navis</h1>
            {error && <p className="text-sm text-destructive">{error}</p>}
            {info && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                <dt className="text-muted-foreground">Version</dt>
                <dd>{info.version}</dd>
                <dt className="text-muted-foreground">Go</dt>
                <dd>{info.goVersion}</dd>
                <dt className="text-muted-foreground">Platform</dt>
                <dd>
                  {info.os}/{info.arch}
                </dd>
              </dl>
            )}
            <Button variant="secondary" size="sm" onClick={load}>
              <RefreshCw /> 刷新
            </Button>
          </section>
        </main>
      </div>
    </div>
  );
}
