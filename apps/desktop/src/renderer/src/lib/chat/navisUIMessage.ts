import type { OutputArtifact, TimelineEntry } from "@navis/ipc-contract";
import type { UIMessage } from "ai";

export interface NavisMessageMetadata {
  timestamp?: string;
  durationMs?: number;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  contextWindow?: number;
  model?: string;
  isError?: boolean;
  attachments?: string[];
  timelineEntryId?: string;
}

export type NavisSubagentData = Extract<TimelineEntry, { kind: "subagent" }>;

export interface NavisArtifactData {
  outputs: OutputArtifact[];
  presentedPaths?: string[];
}

export interface NavisErrorData {
  message: string;
  code?: string;
}

export interface NavisInitData {
  engine?: string;
  provider?: string;
  model: string;
  mcpStatus: string;
}

export type NavisDataParts = {
  subagent: NavisSubagentData;
  artifact: NavisArtifactData;
  error: NavisErrorData;
  init: NavisInitData;
};

export type NavisUIMessage = UIMessage<NavisMessageMetadata, NavisDataParts>;
