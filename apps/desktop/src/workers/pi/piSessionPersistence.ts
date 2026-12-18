import fs from "node:fs";
import path from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import {
  SessionManager,
  type AgentSession,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";

export const PI_SESSION_FILENAME = "pi-session.jsonl";

function ensureSessionHeaderFile(
  sessionFile: string,
  sessionId: string,
  rootDir: string,
): void {
  if (fs.existsSync(sessionFile)) return;
  fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
  const header = {
    type: "session",
    version: 3,
    id: sessionId,
    timestamp: new Date().toISOString(),
    cwd: rootDir,
  };
  const tmpFile = `${sessionFile}.init.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, `${JSON.stringify(header)}\n`, "utf8");
  fs.renameSync(tmpFile, sessionFile);
}

/**
 * R10: Single entry point for creating, migrating, and reopening sessions.
 * Explicitly binds `<workspaceDir>/pi-session.jsonl` (never timestamped filenames)
 * and validates + restores `savedActiveLeafId` BEFORE `createAgentSession()` /
 * `buildSessionContext()`.
 */
export function openNavisSessionManager(opts: {
  sessionId: string;
  workspaceDir: string;
  rootDir: string;
  savedActiveLeafId?: string | null;
}): { sessionManager: SessionManager; restoredLeafId: string | null } {
  const sessionFile = path.join(opts.workspaceDir, PI_SESSION_FILENAME);
  ensureSessionHeaderFile(sessionFile, opts.sessionId, opts.rootDir);

  const sessionManager = SessionManager.open(
    sessionFile,
    opts.workspaceDir,
    opts.rootDir,
  );
  if (
    path.resolve(sessionManager.getSessionFile() ?? "") !==
    path.resolve(sessionFile)
  ) {
    throw new Error(
      `SessionManager file binding mismatch: expected ${sessionFile}, got ${String(sessionManager.getSessionFile())}`,
    );
  }

  if (opts.savedActiveLeafId === null) {
    sessionManager.resetLeaf();
  } else if (
    typeof opts.savedActiveLeafId === "string" &&
    opts.savedActiveLeafId.length > 0
  ) {
    const target = sessionManager.getEntry(opts.savedActiveLeafId);
    if (target) {
      sessionManager.branch(opts.savedActiveLeafId);
    }
  }

  return {
    sessionManager,
    restoredLeafId: sessionManager.getLeafId(),
  };
}

/** Bind the UI entry to the first new user message, even if later steering adds more. */
export function appendTimelineAnchor(
  sessionManager: Pick<SessionManager, "getBranch" | "appendCustomEntry">,
  timelineEntryId: string,
  previousEntryIds: ReadonlySet<string>,
): void {
  const user = sessionManager.getBranch().find(
    (entry) =>
      !previousEntryIds.has(entry.id) &&
      entry.type === "message" &&
      entry.message.role === "user",
  );
  if (user) {
    sessionManager.appendCustomEntry("navis.timeline_anchor", {
      timelineEntryId,
      messageEntryId: user.id,
    });
  }
}

function isPiRewindingEntry(entry: SessionEntry): boolean {
  return (
    entry.type === "custom_message" ||
    (entry.type === "message" && entry.message.role === "user")
  );
}

/**
 * R10: Separates "view/switch branch" from "edit historical message".
 *
 * Pi's `resolveTreeNavigationTarget()` rewinds `user` and `custom_message` entries
 * to `entry.parentId` (which is `null` for the first user message!).
 * When viewing a branch, this resolver descends to the latest non-rewinding
 * display leaf under the selected user node so viewing NEVER rewinds to parent/`null`.
 * If a user node has no non-rewinding descendants yet, returns `useDirectBranch: true`
 * so the host calls `sessionManager.branch(displayLeafId)` + `session.refreshContext()`.
 */
export function resolveBranchDisplayLeaf(
  sessionManager: Pick<SessionManager, "getEntry" | "getChildren">,
  targetEntryId: string,
  preferredDescendantLeafId?: string,
): { displayLeafId: string; useDirectBranch: boolean } {
  const target = sessionManager.getEntry(targetEntryId);
  if (!target) {
    throw new Error(`Target entry not found in session tree: ${targetEntryId}`);
  }
  if (!isPiRewindingEntry(target)) {
    return { displayLeafId: target.id, useDirectBranch: false };
  }

  if (preferredDescendantLeafId) {
    let cursor = sessionManager.getEntry(preferredDescendantLeafId);
    while (cursor) {
      if (cursor.id === target.id) {
        const prefEntry = sessionManager.getEntry(preferredDescendantLeafId);
        if (prefEntry && !isPiRewindingEntry(prefEntry)) {
          return { displayLeafId: prefEntry.id, useDirectBranch: false };
        }
        break;
      }
      cursor = cursor.parentId
        ? sessionManager.getEntry(cursor.parentId)
        : undefined;
    }
  }

  let current: SessionEntry = target;
  let lastNonRewinding: SessionEntry | undefined;
  const visited = new Set<string>([current.id]);
  while (true) {
    const children = sessionManager.getChildren(current.id);
    if (children.length === 0) break;
    const next = children[children.length - 1]!;
    if (visited.has(next.id)) break;
    visited.add(next.id);
    current = next;
    if (!isPiRewindingEntry(current)) {
      lastNonRewinding = current;
    }
  }

  if (lastNonRewinding) {
    return { displayLeafId: lastNonRewinding.id, useDirectBranch: false };
  }
  return { displayLeafId: target.id, useDirectBranch: true };
}

export interface RewindPromptRollbackOptions {
  sessionManager: Pick<
    SessionManager,
    "getLeafId" | "getEntry" | "resetLeaf" | "branch"
  >;
  /** Real Pi 1.10.0 `AgentSession` methods (`refreshContext()` + `prompt()`). */
  session: Pick<AgentSession, "refreshContext" | "prompt">;
  targetUserEntryId: string;
  targetParentId?: string | null;
  promptText: string;
  images?: ImageContent[];
  persistActiveLeaf: (leafId: string) => void;
  emitTreeUpdated: (ev: { activeLeafId: string }) => void;
  restoreTemporaryOverride?: () => Promise<void> | void;
}

/**
 * R10: Shared pre-start rollback contract for `regenerateTurn` and `editAndResend`.
 * Calls REAL Pi 1.10.0 `session.refreshContext()` directly both after rewinding to
 * `rewindParentId` (before `prompt()`) AND when rolling back to `previousLeafId` on
 * pre-start failure (zero fake refreshers, zero premature `activeLeafId` writes or
 * `session.tree.updated` broadcasts).
 */
export async function regenerateTurnWithRollback(
  opts: RewindPromptRollbackOptions,
): Promise<{ activeLeafId: string | null; rolledBack: boolean }> {
  const previousLeafId = opts.sessionManager.getLeafId();
  const targetEntry = opts.sessionManager.getEntry(opts.targetUserEntryId);
  if (!targetEntry) {
    throw new Error(
      `Target user entry not found in session tree: ${opts.targetUserEntryId}`,
    );
  }
  const rewindParentId =
    opts.targetParentId !== undefined
      ? opts.targetParentId
      : targetEntry.parentId;

  const restorePreviousBranch = () => {
    if (previousLeafId === null) {
      opts.sessionManager.resetLeaf();
    } else {
      opts.sessionManager.branch(previousLeafId);
    }
    opts.session.refreshContext();
  };

  // 1. Rewind to target user entry's parent and immediately refresh agent context.
  if (rewindParentId === null) {
    opts.sessionManager.resetLeaf();
  } else {
    opts.sessionManager.branch(rewindParentId);
  }
  opts.session.refreshContext();

  let started = false;
  try {
    await opts.session.prompt(opts.promptText, {
      images: opts.images,
      expandPromptTemplates: false,
      preflightResult: (res) => {
        if (res === "started") {
          started = true;
        }
      },
    });

    const newLeafId = opts.sessionManager.getLeafId();
    const wroteNewEntry =
      newLeafId !== null && (started || newLeafId !== rewindParentId);
    if (!wroteNewEntry) {
      restorePreviousBranch();
      return { activeLeafId: previousLeafId, rolledBack: true };
    }

    opts.persistActiveLeaf(newLeafId);
    opts.emitTreeUpdated({ activeLeafId: newLeafId });
    return { activeLeafId: newLeafId, rolledBack: false };
  } catch (err) {
    const currentLeafAfterErr = opts.sessionManager.getLeafId();
    const wroteNewEntry =
      started ||
      (currentLeafAfterErr !== null && currentLeafAfterErr !== rewindParentId);
    if (!wroteNewEntry) {
      restorePreviousBranch();
    } else if (currentLeafAfterErr !== null) {
      opts.persistActiveLeaf(currentLeafAfterErr);
      opts.emitTreeUpdated({ activeLeafId: currentLeafAfterErr });
    }
    throw err;
  } finally {
    await opts.restoreTemporaryOverride?.();
  }
}

/**
 * R10: Non-destructive isolated session fork.
 * Extracts the root -> `fromEntryId` ancestor chain read-only from `sourceManager`,
 * atomically writes a fresh `<targetWorkspaceDir>/pi-session.jsonl`, and opens a
 * brand-new `SessionManager` — leaving `sourceManager` 100% untouched.
 */
export function forkNavisSessionIsolated(opts: {
  sourceManager: SessionManager;
  fromEntryId: string;
  targetSessionId: string;
  targetWorkspaceDir: string;
  targetRootDir: string;
}): {
  targetSessionFile: string;
  targetLeafId: string | null;
  entries: SessionEntry[];
} {
  const branchEntries = opts.sourceManager.getBranch(opts.fromEntryId);
  if (branchEntries.length === 0) {
    throw new Error(
      `Fork entry not found in source session: ${opts.fromEntryId}`,
    );
  }

  fs.mkdirSync(opts.targetWorkspaceDir, { recursive: true });
  const targetSessionFile = path.join(
    opts.targetWorkspaceDir,
    PI_SESSION_FILENAME,
  );
  const header = {
    type: "session",
    version: 3,
    id: opts.targetSessionId,
    timestamp: new Date().toISOString(),
    cwd: opts.targetRootDir,
    parentSession: opts.sourceManager.getSessionFile(),
  };

  const lines = [
    JSON.stringify(header),
    ...branchEntries.map((e) => JSON.stringify(e)),
  ];
  const tmpFile = `${targetSessionFile}.fork.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpFile, `${lines.join("\n")}\n`, "utf8");
  fs.renameSync(tmpFile, targetSessionFile);

  const forkedManager = SessionManager.open(
    targetSessionFile,
    opts.targetWorkspaceDir,
    opts.targetRootDir,
  );
  forkedManager.branch(opts.fromEntryId);
  return {
    targetSessionFile,
    targetLeafId: forkedManager.getLeafId(),
    entries: branchEntries,
  };
}
