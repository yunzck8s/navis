import type { SshLocalShellInfo } from "@navis/ipc-contract";
import { ChevronDown, Laptop, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { Button, DropdownMenu, type DropdownMenuItem } from "../ui";
import { openLocalTerminal } from "./sshUiEvents";

export function SshLocalShellPicker({
  variant = "toolbar",
  testId = "ssh-local-terminal-btn",
}: {
  variant?: "toolbar" | "sidebar";
  testId?: string;
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [shells, setShells] = useState<SshLocalShellInfo[]>([]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getNavisApi()
      .ssh.listLocalShells()
      .then((list) => {
        if (!cancelled) setShells(list);
      })
      .catch(() => {
        if (!cancelled) setShells([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const items: DropdownMenuItem[] =
    shells.length > 0
      ? shells.map((sh) => ({
          id: sh.id,
          label: sh.isDefault ? `${sh.label} (默认)` : sh.label,
          icon: <Terminal className="size-3.5" />,
          onSelect: () => openLocalTerminal({ shellId: sh.id, label: sh.label }),
        }))
      : [
          {
            id: "default-local",
            label: "打开默认本机终端",
            icon: <Terminal className="size-3.5" />,
            onSelect: () => openLocalTerminal({ label: "本机终端" }),
          },
        ];

  return (
    <>
      {variant === "sidebar" ? (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((v) => !v)}
          data-testid={testId}
          className="navis-row-hover flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-1.5 text-[12.5px]"
          style={{ color: "var(--text-secondary)" }}
        >
          <span className="flex items-center gap-2">
            <Laptop className="size-3.5 shrink-0" />
            <span>本机终端</span>
          </span>
          <ChevronDown className="size-3 opacity-60" />
        </button>
      ) : (
        <Button
          ref={triggerRef}
          variant="secondary"
          size="sm"
          leftIcon={<Laptop className="size-3.5" />}
          rightIcon={<ChevronDown className="size-3 opacity-70" />}
          onClick={() => setOpen((v) => !v)}
          data-testid={testId}
        >
          本机终端
        </Button>
      )}
      <DropdownMenu
        open={open}
        onOpenChange={setOpen}
        anchorRef={triggerRef}
        align={variant === "sidebar" ? "start" : "end"}
        ariaLabel="选择本机终端 Shell"
        items={items}
      />
    </>
  );
}
