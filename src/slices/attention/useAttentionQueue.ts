import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import type { PermissionRequestPayload, PermissionResolvedPayload } from "../bridge/useBridgeEvents.ts";
import type { TerminalExitedPayload, TerminalInfo } from "../terminal/types.ts";
import {
  applyAttentionEvent,
  attentionItems,
  droppedPermissionCount,
  emptyAttentionQueue,
  pendingPermissionIds,
  type AttentionItem,
  type PendingPermission,
  type QueuedRoom,
  type SpendItem,
  type UndeliveredAnswer,
  undeliveredAnswer,
} from "./attentionQueue.ts";
import { onTerminalRelaunched } from "../terminal/terminalRelaunched.ts";
import { useAskingSurfaces } from "../surface/surfaceAttention.ts";

/** The project of the terminal `terminalId` names, or null when `terminals` has no such terminal. */
const projectOf = (terminals: TerminalInfo[], terminalId: string | null | undefined): string | null =>
  terminals.find((t) => t.id === terminalId)?.project_path ?? null;

/** A permission request as the queue takes it, with its terminal's project from `terminals`. */
const toPendingPermission = (
  payload: PermissionRequestPayload,
  terminals: TerminalInfo[]
): PendingPermission => ({
  requestId: payload.requestId,
  terminalId: payload.tag ?? null,
  project: projectOf(terminals, payload.tag),
  tool: payload.tool,
  input: payload.input,
  reason: payload.reason,
});

/** The reason a denial sends the agent when the user gave none. */
const DENIED_WITHOUT_REASON = "User rejected tool execution";

/**
 * Sends the user's answer to permission request `requestId`. A denial with no `reason` tells the
 * agent the user rejected the tool.
 */
export type AnswerPermission = (
  requestId: string,
  decision: "allow" | "deny",
  reason?: string,
  rememberForSession?: boolean
) => Promise<void>;

export interface AttentionQueueView {
  /** Every waiting item: blocked ones, then ready ones, each oldest first. */
  items: AttentionItem[];
  /** The ids of every permission request still waiting, oldest first. */
  pendingPermissionIds: string[];
  /** Whether the requests that were pending when the page loaded are in the queue, or could not be read. */
  permissionsRead: boolean;
  /**
   * Sends the user's answer to the backend and clears the request once the backend takes it. When
   * the backend refuses it because no agent is waiting for that answer any more, the request
   * clears too, and `undeliveredAnswer` tells the user.
   */
  answerPermission: AnswerPermission;
  /** The latest answer that reached no agent, for the app to tell the user; null when none. */
  undeliveredAnswer: UndeliveredAnswer | null;
  /** Closes the notice about the answer that reached no agent. */
  dismissUndeliveredAnswer: () => void;
  /**
   * How many of `terminalId`'s permission requests the queue dropped to stay within its cap, since
   * the terminal was launched; null counts the requests that named no terminal.
   */
  droppedPermissionCount: (terminalId: string | null) => number;
}

/**
 * The attention queue, fed from the backend: permission requests and their resolutions, which
 * surfaces ask, and `terminals` with their status. A Ready or Waiting agent terminal is listed from
 * its status, with the time the backend says it got there, so the queue says what the terminal
 * says and a webview reload keeps it. Permission and surface items live in memory; on a webview
 * reload the backend's pending permissions rebuild the permission items, and the surfaces it holds
 * the surface items.
 *
 * Each Group chat room in `rooms` that waits is a room item, from the room's status as the room
 * manager reports it, in the same way. The day's spend alert, `spend`, is one more item when given.
 *
 * A terminal's permission and surface items all go when it ends: its process exits
 * (`terminal-exited`), it leaves the terminal list (closed), or the user relaunches it.
 *
 * Returns the waiting items, the ids of every pending request, whether those that were pending when the
 * page loaded are among them, the latest answer that reached no agent, each terminal's count of requests its cap
 * dropped, and the user's actions on them.
 */
export function useAttentionQueue(
  terminals: TerminalInfo[],
  rooms: readonly QueuedRoom[] = [],
  spend: SpendItem | null = null
): AttentionQueueView {
  const [queue, dispatch] = useReducer(applyAttentionEvent, emptyAttentionQueue);

  // Listeners read the project of the terminal an event names at the time it arrives
  const terminalsRef = useRef(terminals);
  terminalsRef.current = terminals;

  // An item queued before its terminal was known (the terminal list loads after the pending
  // permissions on a webview reload) takes its project once the terminal shows up. A terminal
  // gone from the list was closed, whichever way: its own close, its worktree's or its project's.
  const listedIds = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const ids = new Set(terminals.map((t) => t.id));
    for (const id of listedIds.current) {
      if (!ids.has(id)) dispatch({ type: "terminalEnded", terminalId: id });
    }
    listedIds.current = ids;
    dispatch({
      type: "terminalsKnown",
      terminals: terminals.map((t) => ({ terminalId: t.id, project: t.project_path })),
    });
  }, [terminals]);

  // Before paint, so a surface that settles takes every mark of it off the screen at once
  const asking = useAskingSurfaces();
  useLayoutEffect(() => {
    dispatch({
      type: "surfacesAsking",
      surfaces: asking.map(({ terminal_id, id, order, tool }) => ({
        terminalId: terminal_id,
        project: projectOf(terminalsRef.current, terminal_id),
        surfaceId: id,
        tool,
        order,
      })),
      at: Date.now(),
    });
  }, [asking]);

  const [permissionsRead, setPermissionsRead] = useState(false);
  useEffect(() => {
    invoke<PermissionRequestPayload[]>("get_pending_permissions")
      .then((requests) =>
        dispatch({
          type: "pendingPermissionsLoaded",
          requests: (requests ?? []).map((r) => toPendingPermission(r, terminalsRef.current)),
          at: Date.now(),
        })
      )
      .catch(console.error)
      .finally(() => setPermissionsRead(true));
  }, []);

  useEffect(() => {
    const unlistens = [
      listen<PermissionRequestPayload>("permission-requested", ({ payload }) =>
        dispatch({
          type: "permissionRequested",
          request: toPendingPermission(payload, terminalsRef.current),
          at: Date.now(),
        })
      ),
      listen<PermissionResolvedPayload>("permission-resolved", ({ payload }) =>
        dispatch({ type: "permissionResolved", requestId: payload.requestId })
      ),
      listen<TerminalExitedPayload>("terminal-exited", ({ payload }) =>
        dispatch({ type: "terminalEnded", terminalId: payload.terminal_id })
      ),
    ];
    const stopRelaunched = onTerminalRelaunched((terminalId) =>
      dispatch({ type: "terminalEnded", terminalId })
    );
    return () => {
      stopRelaunched();
      for (const unlisten of unlistens) unlisten.then((stop) => stop());
    };
  }, []);

  const answerPermission = useCallback<AnswerPermission>(
    async (requestId, decision, reason, rememberForSession = false) => {
      try {
        await invoke("resolve_permission", {
          requestId,
          decision,
          reason: reason?.trim() || (decision === "deny" ? DENIED_WITHOUT_REASON : null),
          rememberForSession,
        });
        dispatch({ type: "permissionResolved", requestId });
      } catch (err) {
        // The backend refuses an answer only when no agent waits for it, so the request is gone
        dispatch({ type: "permissionAnswerUndelivered", requestId, error: String(err) });
      }
    },
    []
  );

  const dismissUndeliveredAnswer = useCallback(
    () => dispatch({ type: "undeliveredAnswerDismissed" }),
    []
  );

  const items = useMemo(() => attentionItems(queue, terminals, rooms, spend), [queue, terminals, rooms, spend]);
  const pending = useMemo(() => pendingPermissionIds(queue), [queue]);
  const dropped = useCallback((terminalId: string | null) => droppedPermissionCount(queue, terminalId), [queue]);
  return {
    items,
    pendingPermissionIds: pending,
    permissionsRead,
    answerPermission,
    undeliveredAnswer: undeliveredAnswer(queue),
    dismissUndeliveredAnswer,
    droppedPermissionCount: dropped,
  };
}
