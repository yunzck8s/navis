import type {
  StallWorkerInboundMessage,
  StallWorkerOutboundMessage,
} from "./workerMessages.js";

let intervalMs = 5000;
let warnThresholdMs = 2500;
let seq = 0;
let timer: NodeJS.Timeout | null = null;
const inflight = new Map<number, number>();

function post(msg: StallWorkerOutboundMessage): void {
  if (process.parentPort) {
    process.parentPort.postMessage(msg);
  }
}

function restartSampler(): void {
  if (timer) {
    clearInterval(timer);
  }
  timer = setInterval(() => {
    const now = Date.now();
    // Detect unacknowledged pings older than threshold
    for (const [pendingSeq, sentAt] of inflight.entries()) {
      const lagMs = now - sentAt;
      if (lagMs >= warnThresholdMs) {
        post({ type: "stall_detected", lagMs, seq: pendingSeq });
        inflight.delete(pendingSeq);
      }
    }

    const nextSeq = ++seq;
    inflight.set(nextSeq, now);
    post({ type: "ping", seq: nextSeq, sentAt: now });
  }, intervalMs);
}

if (process.parentPort) {
  process.parentPort.on("message", (evt) => {
    const msg = evt.data as StallWorkerInboundMessage;
    if (msg.type === "configure") {
      intervalMs = Math.max(1000, msg.intervalMs);
      warnThresholdMs = Math.max(500, msg.warnThresholdMs);
      restartSampler();
    } else if (msg.type === "pong") {
      const sentAt = inflight.get(msg.seq) ?? msg.sentAt;
      inflight.delete(msg.seq);
      const lagMs = Date.now() - sentAt;
      if (lagMs >= warnThresholdMs) {
        post({ type: "stall_detected", lagMs, seq: msg.seq });
      }
    }
  });
  post({ type: "ready" });
  restartSampler();
}
