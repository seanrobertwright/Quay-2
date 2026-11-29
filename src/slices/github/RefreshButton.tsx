import { RotateCw } from "lucide-react";

export interface RefreshButtonProps {
  /** Accessible name and tooltip, naming what this button refreshes. */
  label: string;
  /** Whether a read is currently in flight; spins the icon while respecting reduced motion. */
  refreshing?: boolean;
  /** Compact (24×24 px) for dense rows such as the Projects pipeline, or default (32×32 px) for headers. */
  size?: "sm" | "md";
  onClick: () => void;
  className?: string;
}

/**
 * Icon button that refreshes a GitHub view. Stays enabled while a read is in flight so keyboard
 * focus never drops and a repeat press can supersede a slow read.
 */
export const RefreshButton = ({ label, refreshing = false, size = "md", onClick, className = "" }: RefreshButtonProps) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={label}
    aria-busy={refreshing || undefined}
    title={label}
    className={`shrink-0 ${size === "sm" ? "w-6 h-6" : "w-8 h-8"} grid place-items-center rounded text-[#8b949e] hover:text-white hover:bg-[#21262d] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-(--quay-accent) ${className}`}
  >
    <RotateCw
      aria-hidden="true"
      className={`${size === "sm" ? "w-3.5 h-3.5" : "w-4 h-4"} ${refreshing ? "motion-safe:animate-spin" : ""}`}
    />
  </button>
);
