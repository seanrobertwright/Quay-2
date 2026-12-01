import { useEffect, useState } from "react";
import { codexSandboxChoiceLine } from "./codexSandboxLine.ts";
import { codexWindowsSandbox } from "./groupChatApi.ts";
import type { WindowsSandboxMode } from "./roomTypes.ts";
import type { SeatCli } from "./seatClis.ts";

/**
 * In the New Group chat dialog, once a seat on Codex is chosen on Windows: which Windows sandbox
 * mode a room started now would run its Codex seats under. The mode is asked of the room manager
 * each time Codex becomes chosen; a reply that doesn't read as a mode shows no line.
 */
export const CodexSandboxChoice = ({ clis }: { clis: readonly SeatCli[] }) => {
  const asks = /Windows/i.test(navigator.userAgent) && clis.includes("codex");
  const [mode, setMode] = useState<{ value: WindowsSandboxMode | null } | null>(null);
  useEffect(() => {
    if (!asks) return;
    // A reply that arrives after Codex is unchosen, or the dialog has gone, sets nothing
    let current = true;
    codexWindowsSandbox().then(
      (value) => current && setMode({ value }),
      () => current && setMode(null),
    );
    return () => {
      current = false;
      setMode(null);
    };
  }, [asks]);
  const line = mode && codexSandboxChoiceLine(clis, mode.value, navigator.userAgent);
  return line ? <p className="text-xs text-[#8b949e]">{line}</p> : null;
};
