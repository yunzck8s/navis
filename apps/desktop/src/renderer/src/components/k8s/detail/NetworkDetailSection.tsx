import type { K8sCompactItem } from "@navis/ipc-contract";
import { Cable, Globe, Link2, Lock, Network } from "lucide-react";
import { useMemo, useState } from "react";
import { type K8sResourceRef, useK8sStore } from "../../../store/useK8sStore";
import { Accordion, Button } from "../../ui";
import { isRbacVerbAllowed } from "../ResourceActionMenu";
import {
  asNumber,
  asRecord,
  asRecordArray,
  asString,
  formatSelectorPills,
} from "./detailHelpers";

export interface NetworkDetailSectionProps {
  clusterId: string;
  item: K8sCompactItem;
  onDrillInto: (ref: K8sResourceRef) => void;
}

export function NetworkDetailSection({
  clusterId,
  item,
  onDrillInto,
}: NetworkDetailSectionProps) {
  const capabilities = useK8sStore((s) => s.capabilitiesByCluster[clusterId]);
  const startPortForward = useK8sStore((s) => s.startPortForward);
  const [forwardingPort, setForwardingPort] = useState<number | null>(null);

  const kindLower = item.kind.toLowerCase();
  const isService = kindLower === "service";
  const isIngress = kindLower === "ingress";

  const rawObj = (item.raw ?? {}) as Record<string, unknown>;
  const spec = asRecord(rawObj.spec) ?? {};
  const statusObj = asRecord(rawObj.status) ?? {};

  const canPortForward = isRbacVerbAllowed(
    capabilities,
    "v1/pods/portforward",
    "create",
  );

  // Service fields
  const svcType =
    asString(spec.type) ?? asString(item.summary?.type) ?? "ClusterIP";
  const clusterIP =
    asString(spec.clusterIP) ?? asString(item.summary?.clusterIP);
  const clusterIPs = Array.isArray(spec.clusterIPs)
    ? spec.clusterIPs.map((x) => String(x))
    : [];
  const externalIPs = Array.isArray(spec.externalIPs)
    ? spec.externalIPs.map((x) => String(x))
    : [];
  const sessionAffinity = asString(spec.sessionAffinity) ?? "None";
  const externalTrafficPolicy = asString(spec.externalTrafficPolicy);
  const svcPorts = asRecordArray(spec.ports);
  const selectorPills = useMemo(
    () => (isService ? formatSelectorPills(spec.selector) : []),
    [isService, spec.selector],
  );

  const lbIngressList = useMemo(() => {
    const lb = asRecord(statusObj.loadBalancer);
    return asRecordArray(lb?.ingress)
      .map((ing) => asString(ing.ip) ?? asString(ing.hostname))
      .filter((x): x is string => Boolean(x));
  }, [statusObj.loadBalancer]);

  // Ingress fields
  const ingressClassName =
    asString(spec.ingressClassName) ?? asString(item.summary?.ingressClass);
  const ingressRules = useMemo(
    () => (isIngress ? asRecordArray(spec.rules) : []),
    [isIngress, spec.rules],
  );
  const ingressTls = useMemo(
    () => (isIngress ? asRecordArray(spec.tls) : []),
    [isIngress, spec.tls],
  );

  const handleServicePortForward = async (port: number) => {
    setForwardingPort(port);
    try {
      await startPortForward({
        clusterId,
        namespace: item.namespace ?? "default",
        targetType: "service",
        targetName: item.name,
        remotePort: port,
        localPort: 0,
      });
    } finally {
      setForwardingPort(null);
    }
  };

  if (isService) {
    return (
      <div className="space-y-3">
        <Accordion
          title="Service 网络配置"
          icon={<Network className="size-3.5" />}
          defaultOpen
        >
          <div className="space-y-3 pt-1">
            <dl className="grid grid-cols-[135px_1fr] gap-x-3 gap-y-2 text-[12px]">
              <dt style={{ color: "var(--text-muted)" }}>Type</dt>
              <dd>
                <span
                  className="rounded px-2 py-0.5 font-mono text-[11px] font-semibold"
                  style={{
                    backgroundColor: "var(--accent-soft)",
                    color: "var(--accent)",
                  }}
                >
                  {svcType}
                </span>
              </dd>

              <dt style={{ color: "var(--text-muted)" }}>ClusterIP</dt>
              <dd className="font-mono select-text">
                {clusterIPs.length > 0
                  ? clusterIPs.join(", ")
                  : clusterIP || "—"}
              </dd>

              {externalIPs.length > 0 && (
                <>
                  <dt style={{ color: "var(--text-muted)" }}>External IPs</dt>
                  <dd className="font-mono select-text">
                    {externalIPs.join(", ")}
                  </dd>
                </>
              )}

              {lbIngressList.length > 0 && (
                <>
                  <dt style={{ color: "var(--text-muted)" }}>LoadBalancer</dt>
                  <dd className="font-mono select-text">
                    {lbIngressList.join(", ")}
                  </dd>
                </>
              )}

              <dt style={{ color: "var(--text-muted)" }}>Session Affinity</dt>
              <dd className="font-mono">{sessionAffinity}</dd>

              {externalTrafficPolicy && (
                <>
                  <dt style={{ color: "var(--text-muted)" }}>
                    External Traffic
                  </dt>
                  <dd className="font-mono">{externalTrafficPolicy}</dd>
                </>
              )}
            </dl>

            {selectorPills.length > 0 && (
              <div>
                <div
                  className="mb-1 text-[10.5px] font-semibold uppercase"
                  style={{ color: "var(--text-muted)" }}
                >
                  Selector
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {selectorPills.map((p) => (
                    <span
                      key={p.raw}
                      className="rounded-md px-2 py-0.5 font-mono text-[11px] select-text"
                      style={{
                        backgroundColor: "var(--bg-code)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {p.raw}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </Accordion>

        {/* Service Ports Table */}
        <Accordion
          title="端口映射 (Ports)"
          badge={svcPorts.length}
          defaultOpen
        >
          {svcPorts.length === 0 ? (
            <div
              className="pt-1 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              未声明端口映射
            </div>
          ) : (
            <div className="overflow-x-auto pt-1">
              <table className="w-full border-collapse text-left text-[11.5px]">
                <thead>
                  <tr
                    className="border-b"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    <th className="py-1.5 pr-2 font-medium">Name</th>
                    <th className="py-1.5 pr-2 font-medium">Protocol</th>
                    <th className="py-1.5 pr-2 font-medium">Port</th>
                    <th className="py-1.5 pr-2 font-medium">TargetPort</th>
                    <th className="py-1.5 pr-2 font-medium">NodePort</th>
                    <th className="py-1.5 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {svcPorts.map((p, idx) => {
                    const portNum = asNumber(p.port);
                    const nodePort = asNumber(p.nodePort);
                    const targetPort =
                      p.targetPort !== undefined ? String(p.targetPort) : "—";
                    return (
                      <tr
                        key={`${asString(p.name) ?? "port"}-${idx}`}
                        className="border-b last:border-b-0"
                        style={{ borderColor: "var(--border-hairline)" }}
                      >
                        <td className="py-1.5 pr-2 font-mono">
                          {asString(p.name) || "—"}
                        </td>
                        <td
                          className="py-1.5 pr-2 font-mono"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {asString(p.protocol) || "TCP"}
                        </td>
                        <td className="py-1.5 pr-2 font-mono font-semibold tabular-nums">
                          {portNum ?? "—"}
                        </td>
                        <td className="py-1.5 pr-2 font-mono tabular-nums">
                          {targetPort}
                        </td>
                        <td
                          className="py-1.5 pr-2 font-mono tabular-nums"
                          style={{ color: "var(--text-secondary)" }}
                        >
                          {nodePort ?? "—"}
                        </td>
                        <td className="py-1.5 text-right">
                          {portNum !== undefined && (
                            <Button
                              size="xs"
                              variant="secondary"
                              disabled={
                                !canPortForward || forwardingPort === portNum
                              }
                              loading={forwardingPort === portNum}
                              leftIcon={<Cable className="size-3" />}
                              onClick={() =>
                                void handleServicePortForward(portNum)
                              }
                            >
                              Port-Forward
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Accordion>
      </div>
    );
  }

  if (isIngress) {
    const flattenedRules: Array<{
      host: string;
      path: string;
      pathType: string;
      serviceName?: string;
      servicePort?: string;
    }> = [];

    for (const rule of ingressRules) {
      const host = asString(rule.host) ?? "*";
      const http = asRecord(rule.http);
      const paths = asRecordArray(http?.paths);
      if (paths.length === 0) {
        flattenedRules.push({
          host,
          path: "/",
          pathType: "Prefix",
        });
      } else {
        for (const pathItem of paths) {
          const backend = asRecord(pathItem.backend);
          const svc = asRecord(backend?.service);
          const svcPort = asRecord(svc?.port);
          const portVal =
            svcPort?.number !== undefined
              ? String(svcPort.number)
              : asString(svcPort?.name);
          flattenedRules.push({
            host,
            path: asString(pathItem.path) ?? "/",
            pathType: asString(pathItem.pathType) ?? "ImplementationSpecific",
            serviceName: asString(svc?.name) ?? asString(backend?.serviceName),
            servicePort:
              portVal ??
              (backend?.servicePort !== undefined
                ? String(backend.servicePort)
                : undefined),
          });
        }
      }
    }

    return (
      <div className="space-y-3">
        <Accordion
          title="Ingress 入口概览"
          icon={<Globe className="size-3.5" />}
          defaultOpen
        >
          <dl className="grid grid-cols-[135px_1fr] gap-x-3 gap-y-2 pt-1 text-[12px]">
            <dt style={{ color: "var(--text-muted)" }}>Ingress Class</dt>
            <dd className="font-mono">{ingressClassName || "—"}</dd>

            <dt style={{ color: "var(--text-muted)" }}>LoadBalancer</dt>
            <dd className="font-mono select-text">
              {lbIngressList.length > 0 ? lbIngressList.join(", ") : "—"}
            </dd>
          </dl>
        </Accordion>

        {/* Routing Rules */}
        <Accordion
          title="路由规则 (Routing Rules)"
          badge={flattenedRules.length}
          defaultOpen
        >
          {flattenedRules.length === 0 ? (
            <div
              className="pt-1 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              暂无路由规则
            </div>
          ) : (
            <div className="overflow-x-auto pt-1">
              <table className="w-full border-collapse text-left text-[11.5px]">
                <thead>
                  <tr
                    className="border-b"
                    style={{
                      borderColor: "var(--border-subtle)",
                      color: "var(--text-muted)",
                    }}
                  >
                    <th className="py-1.5 pr-2 font-medium">Host</th>
                    <th className="py-1.5 pr-2 font-medium">Path</th>
                    <th className="py-1.5 pr-2 font-medium">PathType</th>
                    <th className="py-1.5 font-medium">Backend Service</th>
                  </tr>
                </thead>
                <tbody>
                  {flattenedRules.map((r, idx) => (
                    <tr
                      key={`${r.host}-${r.path}-${idx}`}
                      className="border-b last:border-b-0"
                      style={{ borderColor: "var(--border-hairline)" }}
                    >
                      <td className="py-1.5 pr-2 font-mono select-text">
                        {r.host}
                      </td>
                      <td className="py-1.5 pr-2 font-mono select-text">
                        {r.path}
                      </td>
                      <td
                        className="py-1.5 pr-2 font-mono"
                        style={{ color: "var(--text-muted)" }}
                      >
                        {r.pathType}
                      </td>
                      <td className="py-1.5">
                        {r.serviceName ? (
                          <button
                            type="button"
                            onClick={() =>
                              onDrillInto({
                                clusterId,
                                gvr: "v1/services",
                                name: r.serviceName!,
                                namespace: item.namespace,
                                kind: "Service",
                              })
                            }
                            className="inline-flex items-center gap-1 font-mono hover:underline"
                            style={{ color: "var(--accent)" }}
                          >
                            <Link2 className="size-3" />
                            <span>
                              {r.serviceName}
                              {r.servicePort ? `:${r.servicePort}` : ""}
                            </span>
                          </button>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Accordion>

        {/* TLS Certificates */}
        <Accordion
          title="TLS 证书配置"
          icon={<Lock className="size-3.5" />}
          badge={ingressTls.length}
          defaultOpen
        >
          {ingressTls.length === 0 ? (
            <div
              className="pt-1 text-[11.5px]"
              style={{ color: "var(--text-muted)" }}
            >
              未配置 TLS 证书
            </div>
          ) : (
            <div className="space-y-2 pt-1 text-[12px]">
              {ingressTls.map((tls, idx) => {
                const secretName = asString(tls.secretName);
                const hosts = Array.isArray(tls.hosts)
                  ? tls.hosts.map((h) => String(h))
                  : [];
                return (
                  <div
                    key={`${secretName ?? "tls"}-${idx}`}
                    className="rounded-lg border p-2.5"
                    style={{
                      backgroundColor: "var(--bg-code)",
                      borderColor: "var(--border-subtle)",
                    }}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span
                        className="text-[11px] font-semibold uppercase"
                        style={{ color: "var(--text-muted)" }}
                      >
                        Secret
                      </span>
                      {secretName ? (
                        <button
                          type="button"
                          onClick={() =>
                            onDrillInto({
                              clusterId,
                              gvr: "v1/secrets",
                              name: secretName,
                              namespace: item.namespace,
                              kind: "Secret",
                            })
                          }
                          className="inline-flex items-center gap-1 font-mono text-[12px] hover:underline"
                          style={{ color: "var(--accent)" }}
                        >
                          <Link2 className="size-3" />
                          <span>{secretName}</span>
                        </button>
                      ) : (
                        <span style={{ color: "var(--text-muted)" }}>—</span>
                      )}
                    </div>
                    {hosts.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {hosts.map((h) => (
                          <span
                            key={h}
                            className="rounded px-1.5 py-0.5 font-mono text-[11px] select-text"
                            style={{
                              backgroundColor: "var(--bg-elevated)",
                              color: "var(--text-secondary)",
                            }}
                          >
                            {h}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Accordion>
      </div>
    );
  }

  return null;
}
