// The row menu of the Files section's tree (#1314), on the menu component the Projects panel's
// row menus use. Every item acts on the row's path; Quay never reads the file itself.
import type { FC } from "react";
import { ContextMenu, type MenuPoint } from "../overlay/ContextMenu.tsx";
import { bindMenuItems, copyToClipboard, revealInExplorer, type MenuEntry } from "../overlay/menuActions.ts";
import { absolutePath, relativePath, type FileEntry } from "./fileTree.ts";

/** What a Files row menu item asks for. */
type FileMenuAction = "reveal" | "copyPath" | "copyRelativePath";

const FILE_MENU: readonly MenuEntry<FileMenuAction>[] = [
  { action: "reveal", name: "Reveal in Explorer", group: "open", enabled: true },
  { action: "copyPath", name: "Copy path", group: "copy", enabled: true },
  { action: "copyRelativePath", name: "Copy relative path", group: "copy", enabled: true },
];

/** The menu's accessible name: the entry's kind and name. */
function fileMenuLabel(entry: FileEntry): string {
  const kind = entry.kind === "folder" ? "Folder" : entry.kind === "link" ? "Link" : "File";
  return `${kind} ${entry.name}`;
}

interface FileMenuProps {
  /** The tree's folder root. */
  root: string;
  /** The row's path inside `root`, with `/` between parts. */
  path: string;
  entry: FileEntry;
  at: MenuPoint;
  onClose: (refocus: boolean) => void;
}

export const FileMenu: FC<FileMenuProps> = ({ root, path, entry, at, onClose }) => {
  const items = bindMenuItems<FileMenuAction>(FILE_MENU, {
    reveal: () => revealInExplorer(absolutePath(root, path)),
    copyPath: () => copyToClipboard(absolutePath(root, path), "path"),
    copyRelativePath: () => copyToClipboard(relativePath(root, path), "relative path"),
  });
  return <ContextMenu label={fileMenuLabel(entry)} items={items} at={at} onClose={onClose} />;
};
