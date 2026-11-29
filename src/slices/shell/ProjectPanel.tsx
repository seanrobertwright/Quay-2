import { useEffect, useId, useRef, type ReactNode } from "react";
import { Settings } from "lucide-react";
import { VsCodeIcon } from "../workspace/VsCodeIcon.tsx";

/**
 * What the Project panel is asked to focus by a chord; `seq` counts requests so a repeat focuses
 * again.
 */
export interface ProjectPanelFocus {
  target: "this-project";
  seq: number;
}

interface ProjectPanelProps {
  /** The open project's name, or null with no project open. */
  projectName: string | null;
  /** Whether a project is open, which workspace settings and Open in VS Code act on. */
  hasProject: boolean;
  focusRequest: ProjectPanelFocus | null;
  onOpenWorkspaceSettings: () => void;
  onOpenInVsCode: () => void;
}

const GroupHeading = ({ id, children, note }: { id: string; children: ReactNode; note?: string | null }) => (
  <h3 className="px-2.5 pt-3 pb-1.5 flex items-baseline gap-2 text-[11px] font-semibold text-[#8b949e] uppercase tracking-wider">
    <span id={id}>{children}</span>
    {note && <span className="ml-auto truncate normal-case tracking-normal font-normal text-[#6e7681]">{note}</span>}
  </h3>
);

interface RowProps {
  label: string;
  detail?: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}

/** One action row: an icon, its name and a line of detail under it. */
const ActionRow = ({ label, detail, icon, onClick, disabled }: RowProps) => {
  const detailId = useId();
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={label}
        aria-describedby={detail ? detailId : undefined}
        className="w-full min-h-10 flex items-center gap-2.5 px-2.5 rounded-md text-left text-xs enabled:hover:bg-[#161b22] enabled:hover:text-white disabled:opacity-50 transition-colors"
      >
        <span className="shrink-0 w-4 h-4 grid place-items-center" aria-hidden="true">
          {icon}
        </span>
        <span className="flex-1 min-w-0 flex flex-col">
          <span className="truncate">{label}</span>
          {detail && (
            <span id={detailId} className="truncate text-[10px] text-[#8b949e]">
              {detail}
            </span>
          )}
        </span>
      </button>
    </li>
  );
};

/**
 * The Project module's panel: actions and settings for the selected project. App-wide settings
 * live in the Settings dialog.
 */
export const ProjectPanel = (props: ProjectPanelProps) => {
  const id = useId();
  const thisProjectId = `${id}-this-project`;
  const thisProjectGroup = useRef<HTMLDivElement | null>(null);
  // Chords `t` and `$` focus the first enabled control in the This project group. Each new `seq`
  // focuses again.
  const focusSeq = props.focusRequest?.seq;
  useEffect(() => {
    if (focusSeq === undefined) return;
    thisProjectGroup.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [focusSeq]);
  return (
    <div className="flex-1 min-h-0 flex flex-col select-none text-[#c9d1d9]">
      <h2 className="h-12 shrink-0 px-4 flex items-center border-b border-[#30363d] bg-[#161b22] text-[11px] font-semibold text-[#8b949e] uppercase tracking-wider">
        Project
      </h2>
      <div className="flex-1 overflow-y-auto p-2">
        <div ref={thisProjectGroup} role="group" aria-labelledby={thisProjectId}>
          <GroupHeading id={thisProjectId} note={props.projectName}>
            This project
          </GroupHeading>
          <ul className="space-y-1">
            <ActionRow
              label="Workspace settings"
              detail="Environment variables and default flags"
              icon={<Settings className="w-4 h-4 text-[#8b949e]" />}
              onClick={props.onOpenWorkspaceSettings}
              disabled={!props.hasProject}
            />
            <ActionRow
              label="Open in VS Code"
              icon={<VsCodeIcon className="w-4 h-4" />}
              onClick={props.onOpenInVsCode}
              disabled={!props.hasProject}
            />
          </ul>
        </div>
      </div>
    </div>
  );
};
