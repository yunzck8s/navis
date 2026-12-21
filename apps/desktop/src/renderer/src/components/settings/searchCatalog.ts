import {
  Activity,
  Bell,
  Blocks,
  Bot,
  Code2,
  FolderCog,
  Hexagon,
  KeyRound,
  Monitor,
  Palette,
  Shield,
  Sparkles,
  Terminal,
  UserCircle2,
} from "lucide-react";
import type { SettingsTab } from "../../store/useAppStore";

export interface SettingsNavItem {
  id: SettingsTab;
  label: string;
  icon: typeof KeyRound;
  group: 0 | 1 | 2 | 3;
}

/**
 * 1:1 Claude Desktop 4-group sidebar structure (adapted to Navis local-first stack):
 * Group 0: 模型供应商 / 用量 / Agent 调度
 * Group 1: 外观 / 个性化 / 功能能力 / 通知 / 隐私与数据
 * Group 2: Cowork / 自定义 / Kubernetes / SSH 与终端
 * Group 3: 桌面应用 / 开发者
 */
export const SETTINGS_NAV: SettingsNavItem[] = [
  { id: "models", label: "模型供应商", icon: KeyRound, group: 0 },
  { id: "usage", label: "用量", icon: Activity, group: 0 },
  { id: "agents", label: "Agent 调度", icon: Bot, group: 0 },

  { id: "appearance", label: "外观", icon: Palette, group: 1 },
  { id: "personalization", label: "个性化", icon: UserCircle2, group: 1 },
  { id: "capabilities", label: "功能能力", icon: Sparkles, group: 1 },
  { id: "notifications", label: "通知", icon: Bell, group: 1 },
  { id: "privacy", label: "隐私与数据", icon: Shield, group: 1 },

  { id: "cowork", label: "Cowork", icon: FolderCog, group: 2 },
  { id: "customize", label: "自定义", icon: Blocks, group: 2 },
  { id: "k8s", label: "Kubernetes", icon: Hexagon, group: 2 },
  { id: "ssh", label: "SSH 与终端", icon: Terminal, group: 2 },

  { id: "desktop", label: "桌面应用", icon: Monitor, group: 3 },
  { id: "developer", label: "开发者", icon: Code2, group: 3 },
];

export interface SettingsSearchItem {
  id: string;
  tab: SettingsTab;
  title: string;
  keywords: string;
  subTab?: string;
  drillIn?: string;
}

export const SETTINGS_SEARCH_CATALOG: SettingsSearchItem[] = [
  {
    id: "enabled-models",
    tab: "models",
    title: "已启用模型与能力表",
    keywords: "models enabled active 模型 已启用 上下文 能力",
  },
  {
    id: "api-templates",
    tab: "models",
    title: "API 密钥与编程套餐模板",
    keywords:
      "api key anthropic openai google gemini deepseek kimi glm qwen minimax openrouter ollama",
  },
  {
    id: "usage-summary",
    tab: "usage",
    title: "Token 用量与估算费用明细",
    keywords: "usage token cost 费用 用量 统计",
  },
  {
    id: "agent-routing",
    tab: "agents",
    title: "主智能体与子智能体模型",
    keywords: "subagent agent explore plan review 子agent 调度 分层 跨供应商",
  },
  {
    id: "theme-appearance",
    tab: "appearance",
    title: "颜色主题（跟随系统 / 浅色 / 深色）",
    keywords: "theme dark light system 主题 外观 深色 浅色 跟随系统",
  },
  {
    id: "fonts-and-width",
    tab: "appearance",
    title: "界面字体、回复字体、对话宽度与界面缩放",
    keywords: "font width zoom 字体 对话宽度 缩放",
  },
  {
    id: "accessibility-motion",
    tab: "appearance",
    title: "动态效果与发送自动滚动",
    keywords: "motion reduced scroll 无障碍 动效 滚动",
  },
  {
    id: "personalization-profile",
    tab: "personalization",
    title: "个人称呼、工作背景与全局指令",
    keywords: "personalization display name role instructions 个性化 称呼 全局指令",
  },
  {
    id: "personalization-memory",
    tab: "personalization",
    title: "自动记忆、后台沉淀与重置记忆",
    keywords: "memory auto extract dream reset MEMORY.md 自动记忆 后台沉淀 重置记忆",
  },
  {
    id: "capabilities-thinking",
    tab: "capabilities",
    title: "默认深度思考、产物自动预览与发送快捷键",
    keywords: "thinking effort artifacts send key enter 思考 推理 产物 快捷键",
  },
  {
    id: "notifications-desktop",
    tab: "notifications",
    title: "桌面系统通知、提示音与任务栏闪烁",
    keywords: "notification sound flash taskbar 通知 提示音 闪烁",
  },
  {
    id: "privacy-data",
    tab: "privacy",
    title: "导出全部会话、清理过期会话与缓存",
    keywords: "privacy export prune clear cache 隐私 导出 清理 缓存",
  },
  {
    id: "cowork-permissions",
    tab: "cowork",
    title: "新建任务默认权限模式",
    keywords: "permission ask auto bypass 权限 默认模式",
  },
  {
    id: "cowork-trusted-folders",
    tab: "cowork",
    title: "受信任文件夹、敏感文件隐藏规则与网络代理",
    keywords: "trusted folder hideglobs proxy 文件夹 隐藏规则 代理",
  },
  {
    id: "customize-mcp",
    tab: "customize",
    subTab: "mcp",
    title: "MCP 连接器与外部工具服务",
    keywords: "mcp connector server 连接器 工具",
  },
  {
    id: "customize-skills",
    tab: "customize",
    subTab: "skills",
    title: "Cowork 协作技能包",
    keywords: "skills 技能",
  },
  {
    id: "customize-memory",
    tab: "customize",
    subTab: "memory",
    title: "Markdown 记忆文件管理",
    keywords: "memory markdown MEMORY.md 记忆 文件 编辑",
  },
  {
    id: "k8s-kubeconfig-sources",
    tab: "k8s",
    title: "Kubeconfig 同步源管理与重扫",
    keywords: "k8s kubernetes kubeconfig sync sources 集群 配置 同步",
  },
  {
    id: "k8s-node-shell",
    tab: "k8s",
    title: "默认 Node Shell 镜像",
    keywords: "k8s kubernetes node shell image alpine busybox netshoot 镜像",
  },
  {
    id: "k8s-terminal-defaults",
    tab: "k8s",
    title: "Kubernetes 终端默认设置（Shell / 字号 / 回滚行数）",
    keywords: "k8s kubernetes terminal shell fontSize scrollback 终端 字号",
  },
  {
    id: "ssh-config-sources",
    tab: "ssh",
    title: "~/.ssh/config 自动发现与同步状态",
    keywords: "ssh config autoscan rescan hosts alias 配置 自动发现 重扫",
  },
  {
    id: "ssh-terminal-defaults",
    tab: "ssh",
    title: "SSH 终端默认设置（字号 / 回滚行数 / 光标 / 右键）",
    keywords: "ssh terminal fontSize scrollback cursor right click vim 终端 字号 光标 右键",
  },
  {
    id: "ssh-connection-shell",
    tab: "ssh",
    title: "SSH 连接保活、断线重连、Shell Integration 与 ZMODEM",
    keywords: "ssh keepalive reconnect scrollback osc 633 shell integration zmodem 保活 重连",
  },
  {
    id: "ssh-monitor-sftp",
    tab: "ssh",
    title: "无 Agent 监控间隔与 SFTP 默认冲突/并发策略",
    keywords: "ssh monitor xtmon interval sftp conflict overwrite concurrency 监控 间隔 冲突 并发",
  },
  {
    id: "ssh-vault-security",
    tab: "ssh",
    title: "SSH 密钥库加密状态、空闲锁屏与外部凭据提供方",
    keywords: "ssh vault dpapi keychain lock screen keepassxc 1password 密钥库 锁屏 凭据 安全",
  },
  {
    id: "desktop-updates",
    tab: "desktop",
    title: "检查更新与升级 Navis",
    keywords: "update upgrade version 下载 安装 版本 应用更新",
  },
  {
    id: "desktop-startup-tray",
    tab: "desktop",
    title: "开机自启、系统托盘常驻与全局唤起热键",
    keywords: "startup login tray hotkey quick entry 开机 托盘 热键",
  },
  {
    id: "desktop-storage",
    tab: "desktop",
    title: "存储文件夹（换盘迁移）与存储空间管理",
    keywords: "storage relocate disk space 换盘 迁移 存储 磁盘 空间",
  },
  {
    id: "desktop-shortcuts",
    tab: "desktop",
    drillIn: "shortcuts",
    title: "自定义键盘快捷键",
    keywords: "shortcuts keybindings 快捷键 按键",
  },
  {
    id: "developer-tools",
    tab: "developer",
    title: "本地 MCP 配置、日志目录、诊断报告与 DevTools",
    keywords: "developer mcp config logs diagnostics devtools 开发者 日志 诊断",
  },
  {
    id: "vm-diagnostics",
    tab: "developer",
    title: "运行环境与 Micro-VM 沙箱诊断及 CPU/内存调节",
    keywords: "vm micro-vm hyper-v sandbox cpu memory 沙箱 虚拟化 内存",
  },
];
