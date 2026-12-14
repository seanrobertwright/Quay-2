import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/** A collapsible section of a project card, with the same header and toggle as the Worktrees list. */
export const CollapsibleSection = ({
  id,
  name,
  count,
  collapsed,
  onToggle,
  headerAction,
  hidesActive,
  activeHint,
  icon,
  children,
  collapsedChildren,
}: {
  id: string;
  name: string;
  icon?: ReactNode;
  /** The count shown in the header. */
  count: number;
  collapsed: boolean;
  onToggle: (e: React.MouseEvent) => void;
  /** Extra controls in the header, beside the toggle (Refresh, checked line). */
  headerAction?: ReactNode;
  /** When collapsed, flag that the section hides the active terminal. */
  hidesActive?: boolean;
  /** Flag label and title hint; defaults to "contains the active terminal". */
  activeHint?: string;
  /** The section's body, drawn when expanded. A thunk so callers can skip it when collapsed. */
  children: () => ReactNode;
  /** Rendered instead of nothing when collapsed (e.g. the action cards). */
  collapsedChildren?: ReactNode;
}) => (
  <div data-collapsible-section={id} className="mt-2 pt-2 border-t border-[#30363d]/40">
    <div className="flex items-center justify-between px-1 py-1 text-[10px] font-semibold text-[#8b949e] uppercase tracking-wider">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        aria-controls={`${id}-body`}
        className="flex items-center gap-1 text-[#58a6ff] hover:text-white uppercase tracking-wider transition-colors"
        title={
          collapsed
            ? hidesActive
              ? `Expand ${name.toLowerCase()} (${(activeHint ?? "contains the active terminal")})`
              : `Expand ${name.toLowerCase()}`
            : `Collapse ${name.toLowerCase()}`
        }
      >
        {collapsed ? (
          <ChevronRight className="w-3 h-3 text-[#8b949e]" />
        ) : (
          <ChevronDown className="w-3 h-3 text-[#8b949e]" />
        )}
        {icon}
        <span>{name} ({count})</span>
        {collapsed && hidesActive && (
          <span
            className="w-1.5 h-1.5 rounded-full bg-[#58a6ff]"
            aria-label={activeHint ?? "contains the active terminal"}
          />
        )}
      </button>
      {headerAction}
    </div>
    {!collapsed && <div id={`${id}-body`} className="space-y-1 mt-1">{children()}</div>}
    {collapsed && collapsedChildren ? <div id={`${id}-body`} className="space-y-1 mt-1">{collapsedChildren}</div> : null}
  </div>
);
