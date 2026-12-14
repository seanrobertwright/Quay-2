import { ChevronDown, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";

/**
 * A card section: a part of a project card under its terminals, with a header that folds and
 * unfolds it, such as Worktrees, Ready to start or Files. The caller owns whether it is folded. Its
 * body isn't rendered while folded, so a folded section does no work.
 */
export const CardSection = ({
  id,
  name,
  detail,
  detailTitle,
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
  /** A unique id for the section; its body's id is derived from it. */
  id: string;
  name: string;
  /**
   * What the section shows, named after its name in the header, such as the folder the Files
   * section lists.
   */
  detail?: string;
  /** The hover title of `detail`, such as the folder's full path. */
  detailTitle?: string;
  icon?: ReactNode;
  /** The count shown after the name in the header, when the section has one. */
  count?: number;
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
}) => {
  const bodyId = `${id}-body`;
  const hasBody = !collapsed || Boolean(collapsedChildren);
  return (
    <div data-card-section-id={id} className="mt-2 pt-2 border-t border-[#30363d]/40">
      <div className="flex items-center justify-between px-1 py-1 text-[10px] font-semibold text-[#8b949e] uppercase tracking-wider">
        <button
          type="button"
          data-card-section={name}
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={hasBody ? bodyId : undefined}
          className="flex items-center gap-1 text-[#58a6ff] hover:text-white uppercase tracking-wider transition-colors"
          title={
            collapsed
              ? hidesActive
                ? `Expand ${name.toLowerCase()} (${activeHint ?? "contains the active terminal"})`
                : `Expand ${name.toLowerCase()}`
              : `Collapse ${name.toLowerCase()}`
          }
        >
          {collapsed ? (
            <ChevronRight className="w-3 h-3 text-[#8b949e]" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3 h-3 text-[#8b949e]" aria-hidden="true" />
          )}
          {icon}
          <span>{count === undefined ? name : `${name} (${count})`}</span>
          {detail !== undefined && (
            <span data-card-section-detail title={detailTitle} className="normal-case tracking-normal font-normal text-[#8b949e] truncate">
              · {detail}
            </span>
          )}
          {collapsed && hidesActive && (
            <span
              className="w-1.5 h-1.5 rounded-full bg-[#58a6ff]"
              aria-label={activeHint ?? "contains the active terminal"}
            />
          )}
        </button>
        {headerAction}
      </div>
      {!collapsed && <div id={bodyId} className="space-y-1 mt-1">{children()}</div>}
      {collapsed && collapsedChildren ? <div id={bodyId} className="space-y-1 mt-1">{collapsedChildren}</div> : null}
    </div>
  );
};
