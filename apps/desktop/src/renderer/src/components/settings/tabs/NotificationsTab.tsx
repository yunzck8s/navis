import type { NotificationSound } from "@navis/ipc-contract";
import { BellRing } from "lucide-react";
import { getNavisApi } from "../../../lib/navisClient";
import { useAppStore } from "../../../store/useAppStore";
import { ToggleSwitch } from "../../ToggleSwitch";
import {
  SettingsRow,
  SettingsSection,
  SettingsSegmentedControl,
} from "../SettingsPrimitives";

export function NotificationsTab({
  highlightedAnchor,
}: {
  highlightedAnchor: string | null;
}) {
  const appSettings = useAppStore((s) => s.appSettings);
  const updateAppSettings = useAppStore((s) => s.updateAppSettings);
  const showToast = useAppStore((s) => s.showToast);

  const handleTest = async () => {
    const res = await getNavisApi().settings.testNotification();
    if (!res.ok) {
      showToast("当前环境不支持系统桌面通知（或通知权限未开启）");
    }
  };

  return (
    <div>
      <SettingsSection
        id="notifications-desktop"
        title="桌面通知"
        description="当 Navis 处于后台或最小化时，通过系统通知提醒你重要进展。"
        highlighted={highlightedAnchor === "notifications-desktop"}
        rightSlot={
          <button
            type="button"
            onClick={() => void handleTest()}
            className="cds-ghost-btn inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px]"
            style={{
              borderColor: "var(--border-default)",
              color: "var(--text-secondary)",
            }}
          >
            <BellRing className="size-3.5" />
            <span>发送测试通知</span>
          </button>
        }
      >
        <SettingsRow
          title="启用桌面通知"
          description="总开关：关闭后不会弹出任何系统横幅通知。"
          control={
            <ToggleSwitch
              checked={appSettings.notificationsEnabled}
              onChange={(notificationsEnabled) =>
                void updateAppSettings({ notificationsEnabled })
              }
              ariaLabel="启用桌面通知"
            />
          }
        />

        <SettingsRow
          title="回复完成时"
          description="后台运行的 Cowork 会话完成本轮回复或报错中止时提醒。"
          control={
            <ToggleSwitch
              checked={
                appSettings.notificationsEnabled &&
                appSettings.notifyOnTurnComplete
              }
              disabled={!appSettings.notificationsEnabled}
              onChange={(notifyOnTurnComplete) =>
                void updateAppSettings({ notifyOnTurnComplete })
              }
              ariaLabel="回复完成时通知"
            />
          }
        />

        <SettingsRow
          title="需要权限审批或补充确认时"
          description="当工具触发高风险审批、禁删目录升级或提问弹框时立即提醒。"
          control={
            <ToggleSwitch
              checked={
                appSettings.notificationsEnabled &&
                appSettings.notifyOnApprovalNeeded
              }
              disabled={!appSettings.notificationsEnabled}
              onChange={(notifyOnApprovalNeeded) =>
                void updateAppSettings({ notifyOnApprovalNeeded })
              }
              ariaLabel="需要权限审批时通知"
            />
          }
        />

        <SettingsRow
          title="定时任务执行时"
          description="当本地定时计划自动触发并创建任务会话时发送通知。"
          control={
            <ToggleSwitch
              checked={
                appSettings.notificationsEnabled &&
                appSettings.notifyOnScheduleRun
              }
              disabled={!appSettings.notificationsEnabled}
              onChange={(notifyOnScheduleRun) =>
                void updateAppSettings({ notifyOnScheduleRun })
              }
              ariaLabel="定时任务执行时通知"
            />
          }
        />
      </SettingsSection>

      <SettingsSection title="提醒方式">
        <SettingsRow
          title="通知提示音"
          description="弹出桌面通知时是否播放系统默认提示音。"
          control={
            <SettingsSegmentedControl<NotificationSound>
              value={appSettings.notificationSound}
              onChange={(notificationSound) =>
                void updateAppSettings({ notificationSound })
              }
              options={[
                { value: "system", label: "系统提示音" },
                { value: "none", label: "静音" },
              ]}
            />
          }
        />

        <SettingsRow
          title="任务栏图标闪烁提醒"
          description="窗口未聚焦且触发通知时闪烁任务栏图标以吸引注意。"
          control={
            <ToggleSwitch
              checked={appSettings.flashTaskbarOnNotify}
              onChange={(flashTaskbarOnNotify) =>
                void updateAppSettings({ flashTaskbarOnNotify })
              }
              ariaLabel="任务栏图标闪烁提醒"
            />
          }
        />
      </SettingsSection>
    </div>
  );
}
