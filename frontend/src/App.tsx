import { useEffect, useState } from "react";
import { System, Window } from "@wailsio/runtime";
import { Bot, Boxes, Minus, Server, Square, X } from "lucide-react";
import { AppService } from "../bindings/github.com/yunzck8s/navis/internal/desktop/bindings";
import { TerminalWorkbench } from "@/components/terminal/TerminalWorkbench";
import { YamlEditorPane } from "@/components/editor/YamlEditorPane";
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
  const [version, setVersion] = useState("");
  useEffect(() => {
    AppService.Info().then((i) => setVersion(`${i.version} · ${i.os}/${i.arch}`));
  }, []);
  return (
    <header
      className={cn("flex h-9 shrink-0 items-center justify-between text-xs", isMac ? "pl-20" : "pl-3")}
      style={drag}
      onDoubleClick={() => Window.ToggleMaximise()}
    >
      <span>
        <span className="font-semibold tracking-wide">Navis</span>
        <span className="ml-2 text-muted-foreground">{version}</span>
      </span>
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
  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        {/* Opaque work area: no backdrop-filter here (performance red line). */}
        <main className="min-w-0 flex-1 overflow-hidden rounded-tl-lg border-t border-l bg-background">
          <div className="flex h-full">
            <div className="min-w-0 flex-[3]">
              <TerminalWorkbench />
            </div>
            <div className="min-w-0 flex-[2] border-l">
              <YamlEditorPane />
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
