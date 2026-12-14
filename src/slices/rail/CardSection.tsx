import { useId, useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

interface CardSectionProps {
  /** The header's text, such as "Files". */
  title: string;
  /** An icon drawn before the title. */
  icon?: ReactNode;
  /** The section's body, rendered only while the section is unfolded. */
  children: ReactNode;
}

/**
 * A card section: a part of a project card under its terminals, with a header that folds and
 * unfolds it. It starts folded, and its body isn't rendered while folded, so a folded section
 * does no work.
 */
export function CardSection({ title, icon, children }: CardSectionProps) {
  const [open, setOpen] = useState(false);
  const bodyId = useId();
  return (
    <div className="mt-2 pt-2 border-t border-[#30363d]/40">
      <div className="flex items-center px-1 py-1 text-[10px] font-semibold text-[#8b949e] uppercase tracking-wider">
        <button
          type="button"
          data-card-section={title}
          onClick={(e) => {
            e.stopPropagation();
            setOpen((was) => !was);
          }}
          aria-expanded={open}
          aria-controls={open ? bodyId : undefined}
          className="flex items-center gap-1 text-[#58a6ff] hover:text-white uppercase tracking-wider transition-colors"
        >
          {open ? (
            <ChevronDown className="w-3 h-3 text-[#8b949e]" aria-hidden="true" />
          ) : (
            <ChevronRight className="w-3 h-3 text-[#8b949e]" aria-hidden="true" />
          )}
          {icon}
          <span>{title}</span>
        </button>
      </div>
      {open && (
        <div id={bodyId} className="mt-1">
          {children}
        </div>
      )}
    </div>
  );
}
