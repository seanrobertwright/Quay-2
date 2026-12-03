import type { FC } from "react";
import { AlertCircle, X } from "lucide-react";
import type { ProjectRefusal } from "./types.ts";

interface ProjectRefusalNoticeProps {
  refusal: ProjectRefusal;
  /** Removes the refused project, asking first as the Projects panel does. */
  onRemove: (path: string) => void;
  onDismiss: () => void;
}

/**
 * Tells the operator the stage would not open a project, in the backend's words, such as "There is
 * no folder at …", and offers to remove the project. The stage stays where it was. It stays until
 * the operator closes it, opens a project or removes this one.
 */
export const ProjectRefusalNotice: FC<ProjectRefusalNoticeProps> = ({ refusal, onRemove, onDismiss }) => (
  <div
    role="alert"
    className="fixed top-14 right-4 max-w-md bg-[#161b22] border border-[#f85149] text-white p-3 rounded-lg shadow-xl z-50 flex items-start gap-2.5"
  >
    <AlertCircle className="w-5 h-5 text-[#f85149] shrink-0 mt-0.5" aria-hidden="true" />
    <div className="flex-1 text-xs min-w-0">
      <div className="font-semibold text-[#f85149]">Couldn't open {refusal.name}</div>
      <div className="text-[#c9d1d9] mt-0.5 break-words">{refusal.message}</div>
      <button
        type="button"
        onClick={() => onRemove(refusal.path)}
        className="mt-2 px-2 py-1 rounded border border-[#30363d] text-[#c9d1d9] hover:text-white hover:bg-[#30363d] transition-colors"
      >
        Remove project
      </button>
    </div>
    <button
      type="button"
      onClick={onDismiss}
      className="text-[#8b949e] hover:text-white p-0.5"
      aria-label="Dismiss"
    >
      <X className="w-4 h-4" aria-hidden="true" />
    </button>
  </div>
);
