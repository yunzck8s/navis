import { useCallback, useEffect, useMemo, useState } from "react";
import { Activity, Cpu, HardDrive, RefreshCw } from "lucide-react";
import type {
  K8sClusterOverview,
  K8sMetricsPoint,
  K8sMetricsQueryResult,
  K8sMetricsSeries,
} from "@navis/ipc-contract";
import { getNavisApi } from "../../lib/navisClient";
import { cn, formatBytes } from "../../lib/utils";

export interface ResourceMetricsChartProps {
  clusterId?: string;
  scope?: "cluster" | "node" | "pod";
  namespace?: string;
  targetName?: string;
  container?: string;
  overview?: K8sClusterOverview | null;
  metricsResult?: K8sMetricsQueryResult | null;
  className?: string;
  compact?: boolean;
  onRefresh?: () => void;
}

type RangeOption = { label: string; seconds: number; step: number };

const RANGE_OPTIONS: RangeOption[] = [
  { label: "15m", seconds: 900, step: 15 },
  { label: "1h", seconds: 3600, step: 30 },
  { label: "6h", seconds: 21_600, step: 120 },
  { label: "24h", seconds: 86_400, step: 300 },
];

function formatCores(cores: number | undefined): string {
  if (cores === undefined || !Number.isFinite(cores)) return "--";
  if (cores < 1) return `${Math.round(cores * 1000)}m`;
  return `${cores.toFixed(2)} cores`;
}

function formatMetricValue(
  value: number,
  unit: K8sMetricsSeries["unit"],
): string {
  if (!Number.isFinite(value)) return "--";
  if (unit === "bytes") return formatBytes(Math.max(0, value));
  if (unit === "cores") return formatCores(Math.max(0, value));
  if (unit === "percent") return `${value.toFixed(1)}%`;
  return value.toFixed(1);
}

function formatTimeLabel(tsMs: number): string {
  try {
    const d = new Date(tsMs);
    return d.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

interface CapacityRingGaugeProps {
  title: string;
  icon: "cpu" | "memory";
  used?: number;
  requests?: number;
  limits?: number;
  allocatable?: number;
  capacity?: number;
  formatValue: (v: number | undefined) => string;
  accentColor: string;
  hasLiveMetrics: boolean;
}

function CapacityRingGauge({
  title,
  icon,
  used,
  requests,
  limits,
  allocatable,
  capacity,
  formatValue,
  accentColor,
  hasLiveMetrics,
}: CapacityRingGaugeProps) {
  const denom =
    allocatable && allocatable > 0
      ? allocatable
      : capacity && capacity > 0
        ? capacity
        : 0;
  const primaryValue = hasLiveMetrics && used !== undefined ? used : requests;
  const pct =
    denom > 0 && primaryValue !== undefined
      ? Math.min(100, Math.max(0, (primaryValue / denom) * 100))
      : 0;
  const reqPct =
    denom > 0 && requests !== undefined
      ? Math.min(100, Math.max(0, (requests / denom) * 100))
      : 0;
  const limPct =
    denom > 0 && limits !== undefined
      ? Math.min(100, Math.max(0, (limits / denom) * 100))
      : 0;

  const size = 84;
  const strokeWidth = 7;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (pct / 100) * circumference;

  const statusColor =
    pct >= 90 ? "var(--danger)" : pct >= 75 ? "var(--warning)" : accentColor;

  return (
    <div
      className="flex items-center gap-3.5 rounded-xl border p-3"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="var(--bg-active)"
            strokeWidth={strokeWidth}
          />
          {denom > 0 && (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={statusColor}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={strokeDashoffset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span
            className="text-[13px] font-semibold tabular-nums"
            style={{ color: "var(--text-primary)" }}
          >
            {denom > 0 && primaryValue !== undefined
              ? `${pct.toFixed(0)}%`
              : "--"}
          </span>
          <span className="text-[10px]" style={{ color: "var(--text-muted)" }}>
            {hasLiveMetrics && used !== undefined ? "Usage" : "Requests"}
          </span>
        </div>
      </div>

      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex items-center gap-1.5">
          {icon === "cpu" ? (
            <Cpu className="size-3.5" style={{ color: accentColor }} />
          ) : (
            <HardDrive className="size-3.5" style={{ color: accentColor }} />
          )}
          <span
            className="text-[12.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            {title}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[11px]">
          <span style={{ color: "var(--text-muted)" }}>
            {hasLiveMetrics && used !== undefined ? "Usage" : "Allocatable"}
          </span>
          <span
            className="text-right font-mono tabular-nums"
            style={{ color: "var(--text-primary)" }}
          >
            {hasLiveMetrics && used !== undefined
              ? formatValue(used)
              : formatValue(allocatable ?? capacity)}
          </span>

          <span style={{ color: "var(--text-muted)" }}>Requests</span>
          <span
            className="text-right font-mono tabular-nums"
            style={{ color: "var(--text-secondary)" }}
          >
            {formatValue(requests)}
          </span>

          <span style={{ color: "var(--text-muted)" }}>Limits</span>
          <span
            className="text-right font-mono tabular-nums"
            style={{ color: "var(--text-secondary)" }}
          >
            {formatValue(limits)}
          </span>

          <span style={{ color: "var(--text-muted)" }}>Capacity</span>
          <span
            className="text-right font-mono tabular-nums"
            style={{ color: "var(--text-secondary)" }}
          >
            {formatValue(capacity ?? allocatable)}
          </span>
        </div>

        {denom > 0 && (requests !== undefined || limits !== undefined) && (
          <div className="pt-0.5">
            <div
              className="relative h-1.5 w-full overflow-hidden rounded-full"
              style={{ backgroundColor: "var(--bg-active)" }}
              title={`Requests ${reqPct.toFixed(0)}% / Limits ${limPct.toFixed(0)}%`}
            >
              {limits !== undefined && (
                <div
                  className="absolute inset-y-0 left-0 rounded-full opacity-35"
                  style={{
                    width: `${Math.min(100, limPct)}%`,
                    backgroundColor: "var(--warning)",
                  }}
                />
              )}
              {requests !== undefined && (
                <div
                  className="absolute inset-y-0 left-0 rounded-full"
                  style={{
                    width: `${Math.min(100, reqPct)}%`,
                    backgroundColor: accentColor,
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

interface SparklineCardProps {
  series: K8sMetricsSeries;
  color: string;
  mode: "line" | "bar";
}

function SparklineCard({ series, color, mode }: SparklineCardProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const points: K8sMetricsPoint[] = series.points ?? [];
  const width = 320;
  const height = 84;
  const padX = 4;
  const padY = 8;

  const { minVal, maxVal, latestVal, pathD, areaD, coords } = useMemo(() => {
    if (points.length === 0) {
      return {
        minVal: 0,
        maxVal: 0,
        latestVal: undefined as number | undefined,
        pathD: "",
        areaD: "",
        coords: [] as Array<{ x: number; y: number; pt: K8sMetricsPoint }>,
      };
    }
    const vals = points.map((p) => p.value);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || Math.max(max, 1);
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;

    const mapped = points.map((pt, idx) => {
      const x =
        points.length === 1
          ? width / 2
          : padX + (idx / (points.length - 1)) * innerW;
      const normalized = max === min ? 0.5 : (pt.value - min) / span;
      const y = padY + innerH - normalized * innerH;
      return { x, y, pt };
    });

    const d = mapped
      .map((c, idx) => `${idx === 0 ? "M" : "L"} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
      .join(" ");
    const first = mapped[0];
    const last = mapped[mapped.length - 1];
    const area =
      mapped.length > 0
        ? `${d} L ${last.x.toFixed(1)} ${(height - padY).toFixed(1)} L ${first.x.toFixed(1)} ${(height - padY).toFixed(1)} Z`
        : "";

    return {
      minVal: min,
      maxVal: max,
      latestVal: points[points.length - 1]?.value,
      pathD: d,
      areaD: area,
      coords: mapped,
    };
  }, [points]);

  const activePoint =
    hoverIdx !== null && coords[hoverIdx] ? coords[hoverIdx] : null;

  return (
    <div
      className="rounded-xl border p-3"
      style={{
        backgroundColor: "var(--bg-elevated)",
        borderColor: "var(--border-subtle)",
      }}
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span
          className="truncate text-[12px] font-medium"
          style={{ color: "var(--text-primary)" }}
        >
          {series.name}
        </span>
        <span
          className="font-mono text-[11.5px] font-semibold tabular-nums"
          style={{ color }}
        >
          {activePoint
            ? `${formatMetricValue(activePoint.pt.value, series.unit)} · ${formatTimeLabel(activePoint.pt.tsMs)}`
            : latestVal !== undefined
              ? formatMetricValue(latestVal, series.unit)
              : "--"}
        </span>
      </div>

      {points.length === 0 ? (
        <div
          className="flex h-[84px] items-center justify-center rounded-lg text-[11px]"
          style={{
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-muted)",
          }}
        >
          暂无采样点
        </div>
      ) : (
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-[84px] w-full overflow-visible"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <line
            x1={padX}
            y1={height - padY}
            x2={width - padX}
            y2={height - padY}
            stroke="var(--border-subtle)"
            strokeWidth={1}
          />
          {mode === "bar" ? (
            coords.map((c, idx) => {
              const barW = Math.max(
                2,
                (width - padX * 2) / Math.max(coords.length, 1) - 1.5,
              );
              const barH = Math.max(2, height - padY - c.y);
              return (
                <rect
                  key={c.pt.tsMs + "-" + idx}
                  x={c.x - barW / 2}
                  y={c.y}
                  width={barW}
                  height={barH}
                  rx={1.5}
                  fill={color}
                  opacity={hoverIdx === idx ? 1 : 0.72}
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              );
            })
          ) : (
            <>
              <path d={areaD} fill={color} opacity={0.14} />
              <path
                d={pathD}
                fill="none"
                stroke={color}
                strokeWidth={1.75}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {coords.map((c, idx) => (
                <circle
                  key={c.pt.tsMs + "-" + idx}
                  cx={c.x}
                  cy={c.y}
                  r={hoverIdx === idx ? 3.5 : 1.5}
                  fill={color}
                  opacity={hoverIdx === idx ? 1 : 0}
                  onMouseEnter={() => setHoverIdx(idx)}
                />
              ))}
              {coords.map((c, idx) => {
                const sliceW = (width - padX * 2) / Math.max(coords.length, 1);
                return (
                  <rect
                    key={"hit-" + idx}
                    x={c.x - sliceW / 2}
                    y={0}
                    width={Math.max(4, sliceW)}
                    height={height}
                    fill="transparent"
                    onMouseEnter={() => setHoverIdx(idx)}
                  />
                );
              })}
            </>
          )}
        </svg>
      )}

      {points.length > 0 && (
        <div
          className="mt-1 flex items-center justify-between text-[10px] font-mono tabular-nums"
          style={{ color: "var(--text-muted)" }}
        >
          <span>Min {formatMetricValue(minVal, series.unit)}</span>
          <span>Max {formatMetricValue(maxVal, series.unit)}</span>
        </div>
      )}
    </div>
  );
}

export function ResourceMetricsChart({
  clusterId,
  scope = "cluster",
  namespace,
  targetName,
  container,
  overview,
  metricsResult: externalMetrics,
  className,
  compact = false,
  onRefresh,
}: ResourceMetricsChartProps) {
  const [rangeIdx, setRangeIdx] = useState(1);
  const [chartMode, setChartMode] = useState<"line" | "bar">("line");
  const [fetchedMetrics, setFetchedMetrics] =
    useState<K8sMetricsQueryResult | null>(null);
  const [loading, setLoading] = useState(false);

  const activeRange = RANGE_OPTIONS[rangeIdx] ?? RANGE_OPTIONS[1];

  const fetchMetrics = useCallback(async () => {
    if (!clusterId || externalMetrics) return;
    const k8sApi = getNavisApi().k8s;
    if (!k8sApi?.queryMetrics) return;
    setLoading(true);
    try {
      const res = await k8sApi.queryMetrics({
        clusterId,
        scope,
        namespace,
        targetName,
        container,
        metric: "both",
        rangeSeconds: activeRange.seconds,
        stepSeconds: activeRange.step,
      });
      setFetchedMetrics(res);
    } catch {
      setFetchedMetrics({
        source: "none",
        series: [],
        sampledAt: new Date().toISOString(),
      });
    } finally {
      setLoading(false);
    }
  }, [
    clusterId,
    externalMetrics,
    scope,
    namespace,
    targetName,
    container,
    activeRange.seconds,
    activeRange.step,
  ]);

  useEffect(() => {
    if (!externalMetrics && clusterId) {
      void fetchMetrics();
    }
  }, [externalMetrics, clusterId, fetchMetrics]);

  const metrics = externalMetrics ?? fetchedMetrics;
  const effectiveSource =
    metrics?.source && metrics.source !== "none"
      ? metrics.source
      : overview?.metricsSource ?? "none";
  const hasLiveMetrics = effectiveSource !== "none";

  const handleRefresh = () => {
    onRefresh?.();
    if (!externalMetrics && clusterId) {
      void fetchMetrics();
    }
  };

  return (
    <div className={cn("space-y-3", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Activity className="size-4" style={{ color: "var(--accent)" }} />
          <span
            className="text-[12.5px] font-semibold"
            style={{ color: "var(--text-primary)" }}
          >
            资源监控与容量配额
          </span>
          <span
            className="rounded-md px-1.5 py-0.5 text-[10.5px] font-medium"
            style={{
              backgroundColor: hasLiveMetrics
                ? "var(--success-soft)"
                : "var(--bg-hover)",
              color: hasLiveMetrics ? "var(--success)" : "var(--text-muted)",
            }}
          >
            {effectiveSource === "prometheus"
              ? "Prometheus"
              : effectiveSource === "metrics-server"
                ? "metrics-server"
                : "静态配额模式"}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {effectiveSource === "prometheus" && (
            <div
              className="flex items-center rounded-lg border p-0.5"
              style={{
                backgroundColor: "var(--bg-canvas)",
                borderColor: "var(--border-subtle)",
              }}
            >
              {RANGE_OPTIONS.map((opt, idx) => (
                <button
                  key={opt.label}
                  type="button"
                  onClick={() => setRangeIdx(idx)}
                  className="rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors"
                  style={{
                    backgroundColor:
                      idx === rangeIdx ? "var(--accent-soft)" : "transparent",
                    color:
                      idx === rangeIdx
                        ? "var(--accent)"
                        : "var(--text-secondary)",
                  }}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div
            className="flex items-center rounded-lg border p-0.5"
            style={{
              backgroundColor: "var(--bg-canvas)",
              borderColor: "var(--border-subtle)",
            }}
          >
            {(["line", "bar"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setChartMode(m)}
                className="rounded-md px-2 py-0.5 text-[11px] font-medium"
                style={{
                  backgroundColor:
                    chartMode === m ? "var(--bg-active)" : "transparent",
                  color:
                    chartMode === m
                      ? "var(--text-primary)"
                      : "var(--text-muted)",
                }}
              >
                {m === "line" ? "趋势" : "柱状"}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="cds-ghost-btn flex size-7 items-center justify-center rounded-lg border"
            style={{ borderColor: "var(--border-subtle)" }}
            title="刷新指标"
          >
            <RefreshCw
              className={cn("size-3.5", loading && "animate-spin")}
            />
          </button>
        </div>
      </div>

      {overview && (
        <div
          className={cn(
            "grid gap-3",
            compact ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2",
          )}
        >
          <CapacityRingGauge
            title="CPU"
            icon="cpu"
            used={overview.cpuUsageCores}
            requests={overview.cpuRequestsCores}
            limits={overview.cpuLimitsCores}
            allocatable={overview.cpuAllocatableCores}
            capacity={overview.cpuCapacityCores}
            formatValue={formatCores}
            accentColor="var(--accent)"
            hasLiveMetrics={hasLiveMetrics}
          />
          <CapacityRingGauge
            title="Memory"
            icon="memory"
            used={overview.memoryUsageBytes}
            requests={overview.memoryRequestsBytes}
            limits={overview.memoryLimitsBytes}
            allocatable={overview.memoryAllocatableBytes}
            capacity={overview.memoryCapacityBytes}
            formatValue={(v) => (v === undefined ? "--" : formatBytes(v))}
            accentColor="var(--success)"
            hasLiveMetrics={hasLiveMetrics}
          />
        </div>
      )}

      {metrics && metrics.series.length > 0 ? (
        <div
          className={cn(
            "grid gap-3",
            compact ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2",
          )}
        >
          {metrics.series.map((s, idx) => (
            <SparklineCard
              key={s.name + "-" + idx}
              series={s}
              color={
                s.name.toLowerCase().includes("mem") || s.unit === "bytes"
                  ? "var(--success)"
                  : "var(--accent)"
              }
              mode={chartMode}
            />
          ))}
        </div>
      ) : (
        !hasLiveMetrics && (
          <div
            className="rounded-xl border px-3.5 py-2.5 text-[11.5px]"
            style={{
              backgroundColor: "var(--bg-elevated)",
              borderColor: "var(--border-subtle)",
              color: "var(--text-secondary)",
            }}
          >
            当前集群未检测到 <code className="font-mono">metrics-server</code>{" "}
            或 Prometheus Service，已自动降级展示静态资源配额（Allocatable /
            Requests / Limits）。可在集群设置中配置 Prometheus Service 覆盖。
          </div>
        )
      )}
    </div>
  );
}
