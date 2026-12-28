import { ChevronDown } from "lucide-react";
import { formatClock } from "../../lib/dates.ts";
import type { ContextMenuItem } from "../overlay/ContextMenu.tsx";
import { MenuButton } from "../overlay/MenuButton.tsx";
import { lockedState } from "./lockedState.ts";
import type { SurfaceRecord } from "./surfaceTypes.ts";

/** A locked surface whose tab has been left. */
export interface EarlierTab {
  /** Its tab's id. */
  id: string;
  record: SurfaceRecord;
  title: string;
  terminalName: string;
}

const menuItem = ({ id, record, title, terminalName }: EarlierTab, onOpen: (id: string) => void): ContextMenuItem => {
  const { word, reason, at } = lockedState(record);
  return {
    id,
    name: title,
    enabled: true,
    group: "earlier",
    hint: at === null ? word : `${word}, ${formatClock(at)}`,
    title: `${title}, from ${terminalName}. ${reason}`,
    onChoose: () => onOpen(id),
  };
};

interface EarlierTabsProps {
  /** Newest first. There is one at least. */
  tabs: readonly EarlierTab[];
  onOpen: (id: string) => void;
}

/** The tab bar's menu of locked surface tabs, each with its state. One opens in front again. */
export const EarlierTabs = ({ tabs, onOpen }: EarlierTabsProps) => (
  <MenuButton
    label="Earlier"
    items={tabs.map((tab) => menuItem(tab, onOpen))}
    className="flex shrink-0 items-center gap-1 px-3 text-[#8b949e] hover:bg-[#21262d] hover:text-white"
  >
    {`Earlier (${tabs.length})`}
    <ChevronDown aria-hidden="true" className="h-3 w-3" />
  </MenuButton>
);
