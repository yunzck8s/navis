import type { K8sCompactItem } from "@navis/ipc-contract";
import {
  Check,
  Copy,
  Database,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Link2,
  ShieldCheck,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type K8sResourceRef, useK8sStore } from "../../../store/useK8sStore";
import { Accordion, Button, IconButton, SegmentedControl, Tooltip } from "../../ui";
import {
  asBoolean,
  asNumber,
  asRecord,
  asRecordArray,
  asString,
  decodeBase64Utf8,
  formatSelectorPills,
  inspectTlsCertPem,
  resolveGvrForKind,
} from "./detailHelpers";

export interface StorageConfigDetailSectionProps {
  tabId: string;
  clusterId: string;
  item: K8sCompactItem;
  onDrillInto: (ref: K8sResourceRef) => void;
}

export function StorageConfigDetailSection({
  tabId,
  clusterId,
  item,
  onDrillInto,
}: StorageConfigDetailSectionProps) {
  const revealSecretDetail = useK8sStore((s) => s.revealSecretDetail);
  const redactSecretDetail = useK8sStore((s) => s.redactSecretDetail);

  const kindLower = item.kind.toLowerCase();
  const isSecret = kindLower === "secret" || item.gvr === "v1/secrets";
  const isConfigMap =
    kindLower === "configmap" || item.gvr === "v1/configmaps";
  const isPvc =
    kindLower === "persistentvolumeclaim" ||
    item.gvr === "v1/persistentvolumeclaims";
  const isPv =
    kindLower === "persistentvolume" || item.gvr === "v1/persistentvolumes";
  const isStorageClass =
    kindLower === "storageclass" ||
    item.gvr === "storage.k8s.io/v1/storageclasses";
  const isHpa = kindLower === "horizontalpodautoscaler";
  const isPdb = kindLower === "poddisruptionbudget";
  const isRbacRole = kindLower === "role" || kindLower === "clusterrole";
  const isRbacBinding =
    kindLower === "rolebinding" || kindLower === "clusterrolebinding";
  const isServiceAccount = kindLower === "serviceaccount";
  const isCrd =
    kindLower === "customresourcedefinition" ||
    item.gvr === "apiextensions.k8s.io/v1/customresourcedefinitions";

  const rawObj = (item.raw ?? {}) as Record<string, unknown>;
  const spec = asRecord(rawObj.spec) ?? {};
  const statusObj = asRecord(rawObj.status) ?? {};
  const summary = (item.summary ?? {}) as Record<string, unknown>;

  const [revealing, setRevealing] = useState(false);
  const [localMasked, setLocalMasked] = useState(false);
  const [decodeMode, setDecodeMode] = useState<"utf8" | "base64">("utf8");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setLocalMasked(false);
    setDecodeMode("utf8");
  }, [clusterId, item.gvr, item.name, item.namespace]);

  useEffect(
    () => () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
    },
    [],
  );

  const handleCopyValue = async (key: string, val: string) => {
    try {
      await navigator.clipboard?.writeText(val);
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 1400);
    } catch {
      // ignore clipboard errors
    }
  };

  /* ---------------------------------------------------------------------- */
  /*  Secret                                                                */
  /* ---------------------------------------------------------------------- */
  if (isSecret) {
    const secretType =
      asString(rawObj.type) ?? asString(summary.type) ?? "Opaque";
    const rawData = asRecord(rawObj.data) ?? {};
    const stringData = asRecord(rawObj.stringData) ?? {};
    const sizesMap = asRecord(summary.secretDataSizes) ?? {};
    const allKeys = Array.from(
      new Set([
        ...Object.keys(rawData),
        ...Object.keys(stringData),
        ...Object.keys(sizesMap),
      ]),
    );

    const hasRedactedEntries = Object.values(rawData).some(
      (v) => String(v) === "<REDACTED>",
    );
    const serverRedacted =
      asBoolean(summary.secretRedacted) ?? hasRedactedEntries;
    const isCurrentlyMasked = serverRedacted || localMasked;

    const handleRevealClick = async () => {
      if (!serverRedacted && localMasked) {
        setLocalMasked(false);
        return;
      }
      setRevealing(true);
      try {
        await revealSecretDetail(tabId);
        setLocalMasked(false);
      } finally {
        setRevealing(false);
      }
    };

    const handleHideClick = async () => {
      setLocalMasked(true);
      setDecodeMode("utf8");
      setRevealing(true);
      try {
        await redactSecretDetail(tabId);
      } finally {
        setRevealing(false);
      }
    };

    return (
      <div className="space-y-3">
        <Accordion
          title="Secret 凭证详情"
          icon={<KeyRound className="size-3.5" />}
          badge={allKeys.length}
          defaultOpen
          headerExtra={
            <div className="flex items-center gap-1.5">
              {!isCurrentlyMasked && (
                <SegmentedControl
                  size="sm"
                  value={decodeMode}
                  onChange={setDecodeMode}
                  ariaLabel="Secret 解码格式"
                  options={[
                    { value: "utf8", label: "解码 UTF-8" },
                    { value: "base64", label: "Raw Base64" },
                  ]}
                />
              )}
              {isCurrentlyMasked ? (
                <Button
                  size="xs"
                  variant="secondary"
                  loading={revealing}
                  leftIcon={<Eye className="size-3" />}
                  onClick={() => void handleRevealClick()}
                >
                  显示明文
                </Button>
              ) : (
                <Button
                  size="xs"
                  variant="ghost"
                  leftIcon={<EyeOff className="size-3" />}
                  onClick={() => void handleHideClick()}
                >
                  隐藏明文
                </Button>
              )}
            </div>
          }
        >
          <div className="space-y-2.5 pt-1">
            <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5 text-[12px]">
              <dt style={{ color: "var(--text-muted)" }}>Secret Type</dt>
              <dd className="font-mono select-text">{secretType}</dd>
            </dl>

            {allKeys.length === 0 ? (
              <div
                className="text-[11.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                该 Secret 不包含 data 键值
              </div>
            ) : (
              <div className="space-y-2">
                {allKeys.map((k) => {
                  const rawB64 =
                    rawData[k] !== undefined ? String(rawData[k]) : undefined;
                  const plainStr =
                    stringData[k] !== undefined
                      ? String(stringData[k])
                      : undefined;

                  const byteLen =
                    asNumber(sizesMap[k]) ??
                    (plainStr !== undefined
                      ? plainStr.length
                      : rawB64 && rawB64 !== "<REDACTED>"
                        ? decodeBase64Utf8(rawB64).byteLength
                        : undefined);

                  let displayValue = "<REDACTED>";
                  let tlsHint: ReturnType<typeof inspectTlsCertPem> = null;

                  if (!isCurrentlyMasked) {
                    if (plainStr !== undefined) {
                      displayValue = plainStr;
                    } else if (rawB64 !== undefined) {
                      if (decodeMode === "utf8") {
                        const decoded = decodeBase64Utf8(rawB64);
                        displayValue = decoded.text;
                        if (
                          !decoded.isBinary &&
                          (k === "tls.crt" || k.endsWith(".crt") || k.endsWith(".pem"))
                        ) {
                          tlsHint = inspectTlsCertPem(decoded.text);
                        }
                      } else {
                        displayValue = rawB64;
                      }
                    }
                  }

                  return (
                    <div
                      key={k}
                      className="rounded-lg border p-2.5 text-[12px]"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        borderColor: "var(--border-subtle)",
                      }}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-semibold">{k}</span>
                          {byteLen !== undefined && (
                            <span
                              className="rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                              style={{
                                backgroundColor: "var(--bg-elevated)",
                                color: "var(--text-muted)",
                              }}
                            >
                              {byteLen} bytes
                            </span>
                          )}
                        </div>
                        {!isCurrentlyMasked && (
                          <Tooltip
                            content={copiedKey === k ? "已复制" : "复制键值"}
                          >
                            <IconButton
                              size="xs"
                              variant="ghost"
                              aria-label={`复制 ${k}`}
                              onClick={() =>
                                void handleCopyValue(k, displayValue)
                              }
                              icon={
                                copiedKey === k ? (
                                  <Check
                                    className="size-3"
                                    style={{ color: "var(--success)" }}
                                  />
                                ) : (
                                  <Copy className="size-3" />
                                )
                              }
                            />
                          </Tooltip>
                        )}
                      </div>

                      {tlsHint && (
                        <div
                          className="mb-1.5 flex items-center gap-1.5 rounded px-2 py-1 text-[11px]"
                          style={{
                            backgroundColor: tlsHint.expired
                              ? "var(--danger-soft)"
                              : "var(--success-soft)",
                            color: tlsHint.expired
                              ? "var(--danger)"
                              : "var(--success)",
                          }}
                        >
                          <ShieldCheck className="size-3.5 shrink-0" />
                          <span>{tlsHint.hint}</span>
                        </div>
                      )}

                      <pre
                        className="max-h-40 overflow-auto font-mono text-[11.5px] whitespace-pre-wrap break-all select-text"
                        style={{
                          color: isCurrentlyMasked
                            ? "var(--text-muted)"
                            : "var(--text-secondary)",
                        }}
                      >
                        {displayValue}
                      </pre>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </Accordion>
      </div>
    );
  }

  /* ---------------------------------------------------------------------- */
  /*  ConfigMap                                                             */
  /* ---------------------------------------------------------------------- */
  if (isConfigMap) {
    const dataMap = asRecord(rawObj.data) ?? {};
    const binaryDataMap = asRecord(rawObj.binaryData) ?? {};
    const dataEntries = Object.entries(dataMap);
    const binaryEntries = Object.entries(binaryDataMap);

    return (
      <div className="space-y-3">
        <Accordion
          title="ConfigMap Data"
          icon={<FileText className="size-3.5" />}
          badge={dataEntries.length}
          defaultOpen
        >
          {dataEntries.length === 0 ? (
            <div
              className="pt-1 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无文本配置项
            </div>
          ) : (
            <div className="space-y-2 pt-1">
              {dataEntries.map(([k, v]) => {
                const strVal = String(v ?? "");
                return (
                  <div
                    key={k}
                    className="rounded-lg border p-2.5 text-[12px]"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold">{k}</span>
                      <Tooltip content={copiedKey === k ? "已复制" : "复制"}>
                        <IconButton
                          size="xs"
                          variant="ghost"
                          aria-label={`复制 ${k}`}
                          onClick={() => void handleCopyValue(k, strVal)}
                          icon={
                            copiedKey === k ? (
                              <Check
                                className="size-3"
                                style={{ color: "var(--success)" }}
                              />
                            ) : (
                              <Copy className="size-3" />
                            )
                          }
                        />
                      </Tooltip>
                    </div>
                    <pre
                      className="max-h-40 overflow-auto font-mono text-[11.5px] whitespace-pre-wrap break-all select-text"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      {strVal}
                    </pre>
                  </div>
                );
              })}
            </div>
          )}
        </Accordion>

        {binaryEntries.length > 0 && (
          <Accordion
            title="Binary Data"
            badge={binaryEntries.length}
            defaultOpen
          >
            <div className="space-y-1.5 pt-1 text-[12px]">
              {binaryEntries.map(([k, v]) => {
                const b64 = String(v ?? "");
                const decoded = decodeBase64Utf8(b64);
                return (
                  <div
                    key={k}
                    className="flex items-center justify-between rounded-lg border px-3 py-2"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <span className="font-mono font-medium">{k}</span>
                    <span
                      className="font-mono text-[11px] tabular-nums"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {decoded.byteLength} bytes
                    </span>
                  </div>
                );
              })}
            </div>
          </Accordion>
        )}
      </div>
    );
  }

  /* ---------------------------------------------------------------------- */
  /*  PVC / PV / StorageClass                                               */
  /* ---------------------------------------------------------------------- */
  if (isPvc) {
    const volumeName =
      asString(spec.volumeName) ?? asString(summary.volume);
    const storageClassName =
      asString(spec.storageClassName) ?? asString(summary.storageClass);
    const requestedStorage = asString(
      asRecord(asRecord(spec.resources)?.requests)?.storage,
    );
    const actualCapacity = asString(asRecord(statusObj.capacity)?.storage);
    const accessModes = Array.isArray(spec.accessModes)
      ? spec.accessModes.map((m) => String(m))
      : [];
    const volumeMode = asString(spec.volumeMode) ?? "Filesystem";

    return (
      <Accordion
        title="PVC 存储声明详情"
        icon={<Database className="size-3.5" />}
        defaultOpen
      >
        <dl className="grid grid-cols-[135px_1fr] gap-x-3 gap-y-2 pt-1 text-[12px]">
          <dt style={{ color: "var(--text-muted)" }}>绑定状态</dt>
          <dd className="font-mono">{asString(statusObj.phase) ?? item.status}</dd>

          <dt style={{ color: "var(--text-muted)" }}>绑定 PV</dt>
          <dd>
            {volumeName ? (
              <button
                type="button"
                onClick={() =>
                  onDrillInto({
                    clusterId,
                    gvr: "v1/persistentvolumes",
                    name: volumeName,
                    kind: "PersistentVolume",
                  })
                }
                className="inline-flex items-center gap-1 font-mono hover:underline"
                style={{ color: "var(--accent)" }}
              >
                <Link2 className="size-3" />
                <span>{volumeName}</span>
              </button>
            ) : (
              "—"
            )}
          </dd>

          <dt style={{ color: "var(--text-muted)" }}>StorageClass</dt>
          <dd>
            {storageClassName ? (
              <button
                type="button"
                onClick={() =>
                  onDrillInto({
                    clusterId,
                    gvr: "storage.k8s.io/v1/storageclasses",
                    name: storageClassName,
                    kind: "StorageClass",
                  })
                }
                className="inline-flex items-center gap-1 font-mono hover:underline"
                style={{ color: "var(--accent)" }}
              >
                <Link2 className="size-3" />
                <span>{storageClassName}</span>
              </button>
            ) : (
              "—"
            )}
          </dd>

          <dt style={{ color: "var(--text-muted)" }}>Capacity / Request</dt>
          <dd className="font-mono">
            {actualCapacity || "—"} / {requestedStorage || "—"}
          </dd>

          <dt style={{ color: "var(--text-muted)" }}>AccessModes</dt>
          <dd className="font-mono">
            {accessModes.length > 0 ? accessModes.join(", ") : "—"}
          </dd>

          <dt style={{ color: "var(--text-muted)" }}>VolumeMode</dt>
          <dd className="font-mono">{volumeMode}</dd>
        </dl>
      </Accordion>
    );
  }

  if (isPv) {
    const claimRef = asRecord(spec.claimRef);
    const claimName = asString(claimRef?.name);
    const claimNs = asString(claimRef?.namespace);
    const storageClassName = asString(spec.storageClassName);
    const capacity = asString(asRecord(spec.capacity)?.storage);
    const accessModes = Array.isArray(spec.accessModes)
      ? spec.accessModes.map((m) => String(m))
      : [];
    const reclaimPolicy = asString(spec.persistentVolumeReclaimPolicy);
    const volumeMode = asString(spec.volumeMode) ?? "Filesystem";

    return (
      <Accordion
        title="PersistentVolume 详情"
        icon={<Database className="size-3.5" />}
        defaultOpen
      >
        <dl className="grid grid-cols-[135px_1fr] gap-x-3 gap-y-2 pt-1 text-[12px]">
          <dt style={{ color: "var(--text-muted)" }}>状态</dt>
          <dd className="font-mono">{asString(statusObj.phase) ?? item.status}</dd>

          <dt style={{ color: "var(--text-muted)" }}>绑定 PVC</dt>
          <dd>
            {claimName ? (
              <button
                type="button"
                onClick={() =>
                  onDrillInto({
                    clusterId,
                    gvr: "v1/persistentvolumeclaims",
                    name: claimName,
                    namespace: claimNs,
                    kind: "PersistentVolumeClaim",
                  })
                }
                className="inline-flex items-center gap-1 font-mono hover:underline"
                style={{ color: "var(--accent)" }}
              >
                <Link2 className="size-3" />
                <span>
                  {claimNs ? `${claimNs}/${claimName}` : claimName}
                </span>
              </button>
            ) : (
              "—"
            )}
          </dd>

          <dt style={{ color: "var(--text-muted)" }}>StorageClass</dt>
          <dd>
            {storageClassName ? (
              <button
                type="button"
                onClick={() =>
                  onDrillInto({
                    clusterId,
                    gvr: "storage.k8s.io/v1/storageclasses",
                    name: storageClassName,
                    kind: "StorageClass",
                  })
                }
                className="inline-flex items-center gap-1 font-mono hover:underline"
                style={{ color: "var(--accent)" }}
              >
                <Link2 className="size-3" />
                <span>{storageClassName}</span>
              </button>
            ) : (
              "—"
            )}
          </dd>

          <dt style={{ color: "var(--text-muted)" }}>Capacity</dt>
          <dd className="font-mono">{capacity || "—"}</dd>

          <dt style={{ color: "var(--text-muted)" }}>AccessModes</dt>
          <dd className="font-mono">
            {accessModes.length > 0 ? accessModes.join(", ") : "—"}
          </dd>

          <dt style={{ color: "var(--text-muted)" }}>Reclaim Policy</dt>
          <dd className="font-mono">{reclaimPolicy || "—"}</dd>

          <dt style={{ color: "var(--text-muted)" }}>VolumeMode</dt>
          <dd className="font-mono">{volumeMode}</dd>
        </dl>
      </Accordion>
    );
  }

  if (isStorageClass) {
    const provisioner =
      asString(rawObj.provisioner) ?? asString(summary.provisioner);
    const reclaimPolicy = asString(rawObj.reclaimPolicy) ?? "Delete";
    const volumeBindingMode =
      asString(rawObj.volumeBindingMode) ?? "Immediate";
    const allowVolumeExpansion = asBoolean(rawObj.allowVolumeExpansion);
    const parameters = asRecord(rawObj.parameters) ?? {};

    return (
      <Accordion
        title="StorageClass 配置"
        icon={<Database className="size-3.5" />}
        defaultOpen
      >
        <div className="space-y-3 pt-1">
          <dl className="grid grid-cols-[150px_1fr] gap-x-3 gap-y-2 text-[12px]">
            <dt style={{ color: "var(--text-muted)" }}>Provisioner</dt>
            <dd className="font-mono select-text">{provisioner || "—"}</dd>

            <dt style={{ color: "var(--text-muted)" }}>Reclaim Policy</dt>
            <dd className="font-mono">{reclaimPolicy}</dd>

            <dt style={{ color: "var(--text-muted)" }}>VolumeBindingMode</dt>
            <dd className="font-mono">{volumeBindingMode}</dd>

            <dt style={{ color: "var(--text-muted)" }}>Allow Expansion</dt>
            <dd className="font-mono">
              {allowVolumeExpansion === undefined
                ? "—"
                : allowVolumeExpansion
                  ? "true"
                  : "false"}
            </dd>
          </dl>

          {Object.keys(parameters).length > 0 && (
            <div>
              <div
                className="mb-1 text-[10.5px] font-semibold uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                Parameters
              </div>
              <div className="space-y-1">
                {Object.entries(parameters).map(([k, v]) => (
                  <div
                    key={k}
                    className="flex items-center justify-between rounded px-2 py-1 font-mono text-[11px]"
                    style={{ backgroundColor: "var(--bg-code)" }}
                  >
                    <span>{k}</span>
                    <span style={{ color: "var(--text-secondary)" }}>
                      {String(v ?? "")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </Accordion>
    );
  }

  /* ---------------------------------------------------------------------- */
  /*  HPA / PDB / RBAC / CRD / Generic                                      */
  /* ---------------------------------------------------------------------- */
  if (isHpa) {
    const targetRef = asRecord(spec.scaleTargetRef);
    const targetKind = asString(targetRef?.kind);
    const targetName = asString(targetRef?.name);
    const minReplicas = asNumber(spec.minReplicas) ?? 1;
    const maxReplicas = asNumber(spec.maxReplicas);
    const currentReplicas = asNumber(statusObj.currentReplicas) ?? 0;
    const desiredReplicas = asNumber(statusObj.desiredReplicas) ?? 0;
    const metrics = asRecordArray(spec.metrics);

    return (
      <Accordion title="HPA 自动扩缩容" defaultOpen>
        <div className="space-y-2.5 pt-1 text-[12px]">
          <dl className="grid grid-cols-[135px_1fr] gap-x-3 gap-y-1.5">
            <dt style={{ color: "var(--text-muted)" }}>Target</dt>
            <dd>
              {targetKind && targetName ? (
                <button
                  type="button"
                  onClick={() =>
                    onDrillInto({
                      clusterId,
                      gvr: resolveGvrForKind(targetKind),
                      name: targetName,
                      namespace: item.namespace,
                      kind: targetKind,
                    })
                  }
                  className="inline-flex items-center gap-1 font-mono hover:underline"
                  style={{ color: "var(--accent)" }}
                >
                  <Link2 className="size-3" />
                  <span>
                    {targetKind}/{targetName}
                  </span>
                </button>
              ) : (
                "—"
              )}
            </dd>
            <dt style={{ color: "var(--text-muted)" }}>Min / Max</dt>
            <dd className="font-mono tabular-nums">
              {minReplicas} / {maxReplicas ?? "—"}
            </dd>
            <dt style={{ color: "var(--text-muted)" }}>Current / Desired</dt>
            <dd className="font-mono tabular-nums">
              {currentReplicas} / {desiredReplicas}
            </dd>
          </dl>
          {metrics.length > 0 && (
            <div className="space-y-1">
              <div
                className="text-[10.5px] font-semibold uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                Metrics Targets ({metrics.length})
              </div>
              {metrics.map((m, idx) => (
                <pre
                  key={idx}
                  className="overflow-x-auto rounded px-2 py-1 font-mono text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {JSON.stringify(m)}
                </pre>
              ))}
            </div>
          )}
        </div>
      </Accordion>
    );
  }

  if (isPdb) {
    const selectorPills = formatSelectorPills(spec.selector);
    return (
      <Accordion title="PodDisruptionBudget 保护策略" defaultOpen>
        <div className="space-y-2.5 pt-1 text-[12px]">
          <dl className="grid grid-cols-[150px_1fr] gap-x-3 gap-y-1.5">
            <dt style={{ color: "var(--text-muted)" }}>Min Available</dt>
            <dd className="font-mono">
              {spec.minAvailable !== undefined ? String(spec.minAvailable) : "—"}
            </dd>
            <dt style={{ color: "var(--text-muted)" }}>Max Unavailable</dt>
            <dd className="font-mono">
              {spec.maxUnavailable !== undefined
                ? String(spec.maxUnavailable)
                : "—"}
            </dd>
            <dt style={{ color: "var(--text-muted)" }}>Disruptions Allowed</dt>
            <dd className="font-mono tabular-nums">
              {asNumber(statusObj.disruptionsAllowed) ?? "—"}
            </dd>
            <dt style={{ color: "var(--text-muted)" }}>Healthy / Desired</dt>
            <dd className="font-mono tabular-nums">
              {asNumber(statusObj.currentHealthy) ?? "—"} /{" "}
              {asNumber(statusObj.desiredHealthy) ?? "—"}
            </dd>
          </dl>
          {selectorPills.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {selectorPills.map((p) => (
                <span
                  key={p.raw}
                  className="rounded px-2 py-0.5 font-mono text-[11px]"
                  style={{
                    backgroundColor: "var(--bg-code)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {p.raw}
                </span>
              ))}
            </div>
          )}
        </div>
      </Accordion>
    );
  }

  if (isRbacRole) {
    const rules = asRecordArray(rawObj.rules);
    return (
      <Accordion title="RBAC 权限规则" badge={rules.length} defaultOpen>
        {rules.length === 0 ? (
          <div
            className="pt-1 text-[11.5px]"
            style={{ color: "var(--text-muted)" }}
          >
            暂无规则
          </div>
        ) : (
          <div className="space-y-1.5 pt-1">
            {rules.map((r, idx) => (
              <div
                key={idx}
                className="rounded-lg border p-2 font-mono text-[11px]"
                style={{
                  backgroundColor: "var(--bg-code)",
                  borderColor: "var(--border-subtle)",
                }}
              >
                <div>
                  apiGroups:{" "}
                  {Array.isArray(r.apiGroups)
                    ? r.apiGroups.map((g) => g || '""').join(", ")
                    : "—"}
                </div>
                <div>
                  resources:{" "}
                  {Array.isArray(r.resources) ? r.resources.join(", ") : "—"}
                </div>
                <div style={{ color: "var(--accent)" }}>
                  verbs: {Array.isArray(r.verbs) ? r.verbs.join(", ") : "—"}
                </div>
              </div>
            ))}
          </div>
        )}
      </Accordion>
    );
  }

  if (isRbacBinding) {
    const roleRef = asRecord(rawObj.roleRef);
    const subjects = asRecordArray(rawObj.subjects);
    const roleKind = asString(roleRef?.kind);
    const roleName = asString(roleRef?.name);
    return (
      <Accordion title="RBAC 绑定关系" badge={subjects.length} defaultOpen>
        <div className="space-y-2.5 pt-1 text-[12px]">
          <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5">
            <dt style={{ color: "var(--text-muted)" }}>RoleRef</dt>
            <dd>
              {roleKind && roleName ? (
                <button
                  type="button"
                  onClick={() =>
                    onDrillInto({
                      clusterId,
                      gvr: resolveGvrForKind(roleKind),
                      name: roleName,
                      namespace:
                        roleKind === "Role" ? item.namespace : undefined,
                      kind: roleKind,
                    })
                  }
                  className="inline-flex items-center gap-1 font-mono hover:underline"
                  style={{ color: "var(--accent)" }}
                >
                  <Link2 className="size-3" />
                  <span>
                    {roleKind}/{roleName}
                  </span>
                </button>
              ) : (
                "—"
              )}
            </dd>
          </dl>
          {subjects.length > 0 && (
            <div className="space-y-1">
              <div
                className="text-[10.5px] font-semibold uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                Subjects
              </div>
              {subjects.map((sub, idx) => {
                const subKind = asString(sub.kind) ?? "";
                const subName = asString(sub.name) ?? "";
                const subNs = asString(sub.namespace) ?? item.namespace;
                return (
                  <div
                    key={`${subKind}-${subName}-${idx}`}
                    className="flex items-center justify-between rounded px-2.5 py-1.5 font-mono text-[11.5px]"
                    style={{ backgroundColor: "var(--bg-code)" }}
                  >
                    <span>
                      {subKind}/{subName}
                    </span>
                    {subNs && (
                      <span style={{ color: "var(--text-muted)" }}>
                        ns: {subNs}
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Accordion>
    );
  }

  if (isServiceAccount) {
    const secrets = asRecordArray(rawObj.secrets);
    const pullSecrets = asRecordArray(rawObj.imagePullSecrets);
    return (
      <Accordion title="ServiceAccount 凭证配置" defaultOpen>
        <div className="space-y-2.5 pt-1 text-[12px]">
          <dl className="grid grid-cols-[175px_1fr] gap-x-3 gap-y-1.5">
            <dt style={{ color: "var(--text-muted)" }}>
              Automount Token
            </dt>
            <dd className="font-mono">
              {rawObj.automountServiceAccountToken === undefined
                ? "default (true)"
                : String(rawObj.automountServiceAccountToken)}
            </dd>
          </dl>
          {secrets.length > 0 && (
            <div className="space-y-1">
              <div
                className="text-[10.5px] font-semibold uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                Secrets
              </div>
              {secrets.map((sec) => {
                const name = asString(sec.name);
                if (!name) return null;
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() =>
                      onDrillInto({
                        clusterId,
                        gvr: "v1/secrets",
                        name,
                        namespace: item.namespace,
                        kind: "Secret",
                      })
                    }
                    className="flex items-center gap-1 font-mono text-[11.5px] hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    <Link2 className="size-3" />
                    <span>{name}</span>
                  </button>
                );
              })}
            </div>
          )}
          {pullSecrets.length > 0 && (
            <div className="space-y-1">
              <div
                className="text-[10.5px] font-semibold uppercase"
                style={{ color: "var(--text-muted)" }}
              >
                ImagePullSecrets
              </div>
              {pullSecrets.map((sec) => {
                const name = asString(sec.name);
                if (!name) return null;
                return (
                  <button
                    key={name}
                    type="button"
                    onClick={() =>
                      onDrillInto({
                        clusterId,
                        gvr: "v1/secrets",
                        name,
                        namespace: item.namespace,
                        kind: "Secret",
                      })
                    }
                    className="flex items-center gap-1 font-mono text-[11.5px] hover:underline"
                    style={{ color: "var(--accent)" }}
                  >
                    <Link2 className="size-3" />
                    <span>{name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </Accordion>
    );
  }

  if (isCrd) {
    const names = asRecord(spec.names) ?? {};
    const versions = asRecordArray(spec.versions);
    return (
      <Accordion title="CustomResourceDefinition 结构" defaultOpen>
        <div className="space-y-2.5 pt-1 text-[12px]">
          <dl className="grid grid-cols-[120px_1fr] gap-x-3 gap-y-1.5">
            <dt style={{ color: "var(--text-muted)" }}>Group</dt>
            <dd className="font-mono">{asString(spec.group) || "—"}</dd>
            <dt style={{ color: "var(--text-muted)" }}>Scope</dt>
            <dd className="font-mono">{asString(spec.scope) || "—"}</dd>
            <dt style={{ color: "var(--text-muted)" }}>Kind / Plural</dt>
            <dd className="font-mono">
              {asString(names.kind) || "—"} / {asString(names.plural) || "—"}
            </dd>
          </dl>
          {versions.length > 0 && (
            <div className="space-y-2">
              {versions.map((ver) => {
                const verName = asString(ver.name) ?? "";
                const cols = asRecordArray(ver.additionalPrinterColumns);
                return (
                  <div
                    key={verName}
                    className="rounded-lg border p-2"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex items-center justify-between font-mono text-[11.5px]">
                      <span className="font-semibold">{verName}</span>
                      <span style={{ color: "var(--text-muted)" }}>
                        served={String(ver.served)} · storage=
                        {String(ver.storage)}
                      </span>
                    </div>
                    {cols.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {cols.map((col, idx) => (
                          <span
                            key={`${asString(col.name)}-${idx}`}
                            className="rounded px-1.5 py-0.5 font-mono text-[10.5px]"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {asString(col.name)} ({asString(col.jsonPath)})
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Accordion>
    );
  }

  // Generic / Custom Resource summary + Spec/Status inspection
  const summaryEntries = Object.entries(summary).filter(
    ([k]) => k !== "secretDataSizes" && k !== "secretRedacted",
  );

  return (
    <div className="space-y-3">
      {summaryEntries.length > 0 && (
        <Accordion title="资源摘要 (Printer Columns)" defaultOpen>
          <dl className="grid grid-cols-[140px_1fr] gap-x-3 gap-y-1.5 pt-1 text-[12px]">
            {summaryEntries.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="truncate font-mono" style={{ color: "var(--text-muted)" }}>
                  {k}
                </dt>
                <dd className="font-mono break-all select-text">
                  {typeof v === "object" && v !== null
                    ? JSON.stringify(v)
                    : String(v ?? "—")}
                </dd>
              </div>
            ))}
          </dl>
        </Accordion>
      )}

      {Object.keys(spec).length > 0 && (
        <Accordion title="Spec" defaultOpen>
          <pre
            className="mt-1 max-h-60 overflow-auto rounded-lg p-2.5 font-mono text-[11px] leading-relaxed select-text"
            style={{
              backgroundColor: "var(--bg-code)",
              color: "var(--text-secondary)",
            }}
          >
            {JSON.stringify(spec, null, 2)}
          </pre>
        </Accordion>
      )}

      {Object.keys(statusObj).length > 0 && (
        <Accordion title="Status">
          <pre
            className="mt-1 max-h-60 overflow-auto rounded-lg p-2.5 font-mono text-[11px] leading-relaxed select-text"
            style={{
              backgroundColor: "var(--bg-code)",
              color: "var(--text-secondary)",
            }}
          >
            {JSON.stringify(statusObj, null, 2)}
          </pre>
        </Accordion>
      )}
    </div>
  );
}
