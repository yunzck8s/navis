import { useEffect, useState } from "react";
import { Window } from "@wailsio/runtime";
import { Minus, RefreshCw, Square, X } from "lucide-react";
import { AppService } from "../bindings/github.com/yunzck8s/navis/internal/desktop/bindings";
import type { AppInfo } from "../bindings/github.com/yunzck8s/navis/internal/core";
import { Button } from "@/components/ui/button";

function TitleBar() {
  return (
    <header
      className="flex h-9 shrink-0 items-center justify-between border-b pl-3 text-xs"
      style={{ "--wails-draggable": "drag" } as React.CSSProperties}
      onDoubleClick={() => Window.ToggleMaximise()}
    >
      <span className="font-semibold tracking-wide">Navis</span>
      <div className="flex h-full" style={{ "--wails-draggable": "no-drag" } as React.CSSProperties}>
        <button aria-label="最小化" className="grid w-11 place-items-center hover:bg-accent" onClick={() => Window.Minimise()}>
          <Minus className="size-3.5" />
        </button>
        <button aria-label="最大化" className="grid w-11 place-items-center hover:bg-accent" onClick={() => Window.ToggleMaximise()}>
          <Square className="size-3" />
        </button>
        <button aria-label="关闭" className="grid w-11 place-items-center hover:bg-destructive hover:text-white" onClick={() => Window.Close()}>
          <X className="size-3.5" />
        </button>
      </div>
    </header>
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
      <main className="grid flex-1 place-items-center">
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
  );
}
