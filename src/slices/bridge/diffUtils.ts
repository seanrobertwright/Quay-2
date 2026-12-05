import type { Envelope } from "./useBridgeEvents.ts";

export interface DiffLine {
  type: "added" | "removed" | "unchanged";
  oldLineNumber?: number;
  newLineNumber?: number;
  content: string;
}

export interface FileChangeRecord {
  id: string;
  filePath: string;
  fileName: string;
  tool: "Edit" | "Write" | string;
  terminalId: string;
  ts: number;
  oldString?: string;
  newString?: string;
  content?: string;
  additions: number;
  deletions: number;
}

/**
 * Computes a line-by-line diff between two strings
 */
export function computeLineDiff(oldStr: string = "", newStr: string = ""): {
  lines: DiffLine[];
  additions: number;
  deletions: number;
} {
  const oldLines = oldStr.split(/\r?\n/);
  const newLines = newStr.split(/\r?\n/);

  // If oldStr is empty, all lines are added
  if (!oldStr && newStr) {
    const lines: DiffLine[] = newLines.map((content, idx) => ({
      type: "added",
      newLineNumber: idx + 1,
      content,
    }));
    return { lines, additions: newLines.length, deletions: 0 };
  }

  // If newStr is empty, all lines are removed
  if (oldStr && !newStr) {
    const lines: DiffLine[] = oldLines.map((content, idx) => ({
      type: "removed",
      oldLineNumber: idx + 1,
      content,
    }));
    return { lines, additions: 0, deletions: oldLines.length };
  }

  let additions = 0;
  let deletions = 0;

  // Simple Longest Common Subsequence (LCS) line diff for high readability
  const m = oldLines.length;
  const n = newLines.length;

  // For small to medium blocks (Claude edits are typically 1-100 lines), standard LCS matrix is instant
  if (m <= 500 && n <= 500) {
    const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));

    for (let i = 0; i < m; i++) {
      for (let j = 0; j < n; j++) {
        if (oldLines[i] === newLines[j]) {
          dp[i + 1][j + 1] = dp[i][j] + 1;
        } else {
          dp[i + 1][j + 1] = Math.max(dp[i + 1][j], dp[i][j + 1]);
        }
      }
    }

    // Backtrack to build diff
    let i = m;
    let j = n;
    const temp: DiffLine[] = [];

    while (i > 0 || j > 0) {
      if (i > 0 && j > 0 && oldLines[i - 1] === newLines[j - 1]) {
        temp.push({
          type: "unchanged",
          oldLineNumber: i,
          newLineNumber: j,
          content: oldLines[i - 1],
        });
        i--;
        j--;
      } else if (j > 0 && (i === 0 || dp[i][j - 1] >= dp[i - 1][j])) {
        temp.push({
          type: "added",
          newLineNumber: j,
          content: newLines[j - 1],
        });
        additions++;
        j--;
      } else if (i > 0 && (j === 0 || dp[i][j - 1] < dp[i - 1][j])) {
        temp.push({
          type: "removed",
          oldLineNumber: i,
          content: oldLines[i - 1],
        });
        deletions++;
        i--;
      }
    }

    temp.reverse();
    return { lines: temp, additions, deletions };
  } else {
    // Fallback block replacement for extremely large chunks
    const result: DiffLine[] = [];
    oldLines.forEach((content, idx) => {
      result.push({ type: "removed", oldLineNumber: idx + 1, content });
      deletions++;
    });
    newLines.forEach((content, idx) => {
      result.push({ type: "added", newLineNumber: idx + 1, content });
      additions++;
    });
    return { lines: result, additions, deletions };
  }
}

/**
 * The edit and write tool calls in `events`, one record per tool call, in the order each call
 * first appears in `events`. A call's `tool.started` and `tool.finished` are matched by terminal
 * and `toolUseId`; the record comes from `tool.finished` when it has arrived, and from
 * `tool.started` while the call is in flight. A call whose `tool.finished` carries a `status`
 * other than `"ok"` failed or was refused, and is left out. Envelopes of any other type are
 * ignored.
 */
export function fileChangesFrom(events: readonly Envelope[]): FileChangeRecord[] {
  const calls = new Map<string, { env: Envelope; idx: number }>();
  events.forEach((env, idx) => {
    if (env.type !== "tool.started" && env.type !== "tool.finished") return;
    const useId = env.data?.toolUseId;
    const key = typeof useId === "string" ? `${env.tag ?? ""}\u0000${useId}` : `seq\u0000${idx}`;
    const known = calls.get(key);
    if (!known) {
      calls.set(key, { env, idx });
    } else if (env.type === "tool.finished") {
      calls.set(key, { env, idx: known.idx });
    }
  });

  const records: FileChangeRecord[] = [];
  [...calls.values()].forEach(({ env, idx }) => {
    if (env.type === "tool.finished" && env.data?.status !== undefined && env.data.status !== "ok") return;

    const tool = (env.data?.tool || "").toLowerCase();
    const input = env.data?.input;

    if (!input || typeof input !== "object") return;

    const filePath = input.file_path || input.path || input.filePath;
    if (!filePath || typeof filePath !== "string") return;

    const isEdit =
      tool === "edit" ||
      tool.includes("edit") ||
      (input.old_string !== undefined && input.new_string !== undefined);
    const isWrite =
      tool === "write" ||
      tool.includes("write") ||
      (input.content !== undefined && !isEdit);

    if (!isEdit && !isWrite) return;

    const fileName = filePath.split(/[/\\]/).pop() || filePath;
    const oldString = input.old_string ?? "";
    const newString = input.new_string ?? "";
    const content = input.content ?? "";

    let additions = 0;
    let deletions = 0;

    if (isEdit) {
      const diff = computeLineDiff(oldString, newString);
      additions = diff.additions;
      deletions = diff.deletions;
    } else if (isWrite) {
      additions = content ? content.split(/\r?\n/).length : 0;
      deletions = 0;
    }

    records.push({
      id: `change-${env.sessionId}-${env.seq}-${idx}`,
      filePath,
      fileName,
      tool: isEdit ? "Edit" : "Write",
      terminalId: env.tag || "unknown",
      ts: env.ts || Date.now(),
      oldString: isEdit ? oldString : undefined,
      newString: isEdit ? newString : undefined,
      content: isWrite ? content : undefined,
      additions,
      deletions,
    });
  });

  return records;
}
