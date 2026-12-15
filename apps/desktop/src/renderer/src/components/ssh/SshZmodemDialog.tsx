import { useEffect, useState } from "react";
import { getNavisApi } from "../../lib/navisClient";
import { type SshZmodemOfferEvent, sshWsClient } from "../../lib/sshWsClient";
import { useToastStore } from "../../store/useToastStore";
import { Button, ConfirmDialog } from "../ui";
import { formatBytes } from "./SshSftpHelpers";

export function SshZmodemDialog() {
  const [queue, setQueue] = useState<SshZmodemOfferEvent[]>([]);

  useEffect(() => {
    return sshWsClient.onZmodemOffer((offer) => {
      setQueue((prev) =>
        prev.some((item) => item.offerId === offer.offerId)
          ? prev
          : [...prev, offer],
      );
    });
  }, []);

  const current = queue[0] ?? null;

  const shiftQueue = (offerId: string) => {
    setQueue((prev) => prev.filter((item) => item.offerId !== offerId));
  };

  const handleAccept = async () => {
    if (!current) return;
    const targetDir = await getNavisApi().window.selectFolder();
    if (!targetDir) {
      return { ok: false, error: "请选择用于保存 ZMODEM 接收文件的本地目录" };
    }
    sshWsClient.decideZmodem(current.offerId, "accept", targetDir);
    useToastStore.getState().push({
      tone: "info",
      title: "已开始接收 ZMODEM 文件",
      description: `${current.fileName} → ${targetDir}`,
    });
    shiftQueue(current.offerId);
    return { ok: true };
  };

  const handleSkip = () => {
    if (!current) return;
    sshWsClient.decideZmodem(current.offerId, "skip");
    shiftQueue(current.offerId);
  };

  const handleCancel = () => {
    if (!current) return;
    sshWsClient.decideZmodem(current.offerId, "cancel");
    shiftQueue(current.offerId);
  };

  return (
    <ConfirmDialog
      open={current !== null}
      onClose={handleCancel}
      onConfirm={handleAccept}
      tone="info"
      title="检测到 ZMODEM 文件传输请求 (sz/rz)"
      description={
        current
          ? `远端终端正在尝试通过 ZMODEM 发送文件 ${current.fileName}（${formatBytes(current.sizeBytes)}）。是否选择本地目录并接收？`
          : undefined
      }
      target={
        current
          ? {
              kind: "ZMODEM",
              name: `${current.fileName} (${formatBytes(current.sizeBytes)})`,
            }
          : undefined
      }
      confirmLabel="接收文件"
      cancelLabel="取消传输"
    >
      {current && (
        <div className="flex items-center justify-between gap-2 pt-1 text-[11.5px]">
          <span style={{ color: "var(--text-muted)" }}>
            如仅跳过当前文件而不中止队列，可点击右侧按钮。
          </span>
          <Button
            variant="secondary"
            size="xs"
            onClick={handleSkip}
            data-testid="ssh-zmodem-skip-btn"
          >
            跳过此文件
          </Button>
        </div>
      )}
    </ConfirmDialog>
  );
}
