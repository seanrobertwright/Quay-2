import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, ChevronDown, ChevronRight, File, Folder, FolderOpen, Link2 } from "lucide-react";
import { useContextMenu } from "../overlay/useContextMenu.ts";
import { isContextMenuKey } from "../overlay/menuKeys.ts";
import { FileMenu } from "./FileMenu.tsx";
import { absolutePath, parentKey, rowLabel, typeAheadMatch, visibleRows, type FileEntry, type Listing, type TreeRow } from "./fileTree.ts";

/** How long after a typed letter the next one still extends the type-ahead search, in milliseconds. */
const TYPE_AHEAD_MS = 500;

/**
 * The folders listed so far under `root`, and `load`, which lists one. A listing that comes back
 * after a newer one for the same folder was asked for is dropped, as is one that comes back after
 * the tree is gone.
 */
function useFolderListings(root: string) {
  const [listings, setListings] = useState<ReadonlyMap<string, Listing>>(() => new Map());
  const latest = useRef(new Map<string, number>());
  const nextRequest = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const load = useCallback(
    (path: string) => {
      const request = (nextRequest.current += 1);
      latest.current.set(path, request);
      setListings((was) => new Map(was).set(path, { state: "loading" }));
      const settle = (listing: Listing) => {
        if (!alive.current || latest.current.get(path) !== request) return;
        setListings((was) => new Map(was).set(path, listing));
      };
      invoke<FileEntry[]>("project_files_list", { root, path }).then(
        (entries) => settle({ state: "loaded", entries }),
        (e: unknown) => settle({ state: "error", message: e instanceof Error ? e.message : String(e) })
      );
    },
    [root]
  );
  return { listings, load };
}

interface FilesTreeProps {
  /**
   * The folder shown: a project's folder or one of its worktrees'. Give the tree a `key` of it, so
   * a new root starts a new tree.
   */
  root: string;
  /** The name of the folder shown, which labels the tree. */
  folderName: string;
  /** The folders expanded under `root`, by path relative to it. Each is listed when the tree mounts. */
  expanded: ReadonlySet<string>;
  /** Called with the folders expanded under `root` after a folder is expanded or collapsed. */
  onExpandedChange: (expanded: ReadonlySet<string>) => void;
}

/**
 * The folders and files of `root`, a project's or a worktree's folder, as a tree: the body of a
 * project card's Files section. Its caller keeps which folders are expanded, so they outlive the
 * tree. It follows the WAI-ARIA tree pattern with one tab stop. Clicking a file or a link, or
 * pressing Enter on it, opens it in VS Code; right-click, the Menu key or Shift+F10 opens an
 * entry's row menu.
 */
export function FilesTree({ root, folderName, expanded, onExpandedChange }: FilesTreeProps) {
  const { listings, load } = useFolderListings(root);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const typed = useRef({ text: "", at: 0 });
  // One row menu at a time, named by the row's path.
  const rowMenu = useContextMenu<{ path: string; entry: FileEntry }>({ keyOf: (t) => t.path });

  // The root and the folders expanded when the tree mounts; later expansions list as they happen.
  const expandedAtMount = useRef(expanded);
  useEffect(() => {
    load("");
    for (const path of expandedAtMount.current) load(path);
  }, [load]);

  const rows = visibleRows(listings, expanded);
  const current = currentRow(rows, focusKey);

  const focusRow = (row: TreeRow) => {
    setFocusKey(row.key);
    elements.current.get(row.key)?.focus();
  };

  const toggle = (path: string) => {
    const opening = !expanded.has(path);
    const next = new Set(expanded);
    if (opening) next.add(path);
    else next.delete(path);
    onExpandedChange(next);
    if (opening) load(path);
  };

  /** Opens a file, or a link, in VS Code, in the window for this tree's root. */
  const openFile = (path: string) => {
    invoke("open_file_in_vscode", { root, path: absolutePath(root, path) }).catch((err) =>
      console.error("Failed to open the file in VS Code:", err)
    );
  };

  /** What clicking a row or pressing Enter on it does: a folder toggles, a file or a link opens. */
  const activate = (row: TreeRow) => {
    if (row.type !== "entry") return;
    if (row.entry.kind === "folder") toggle(row.path);
    else openFile(row.path);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (current?.type === "entry" && isContextMenuKey(e)) {
      rowMenu.onKeyDown(e, { path: current.path, entry: current.entry });
      return;
    }
    if (!current || e.ctrlKey || e.metaKey || e.altKey) return;
    const at = rows.indexOf(current);
    const folder = current.type === "entry" && current.entry.kind === "folder" ? current : null;
    const parentRow = () => rows.find((r) => r.type === "entry" && r.path === current.parent);
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        if (at < rows.length - 1) focusRow(rows[at + 1]);
        break;
      case "ArrowUp":
        if (at > 0) focusRow(rows[at - 1]);
        break;
      case "Home":
        focusRow(rows[0]);
        break;
      case "End":
        focusRow(rows[rows.length - 1]);
        break;
      case "ArrowRight":
        if (folder && !folder.expanded) toggle(folder.path);
        else if (folder && rows[at + 1]?.parent === folder.path) focusRow(rows[at + 1]);
        break;
      case "ArrowLeft": {
        const parent = parentRow();
        if (folder?.expanded) toggle(folder.path);
        else if (parent) focusRow(parent);
        break;
      }
      case "Enter":
        activate(current);
        break;
      default:
        handled = e.key.length === 1 && e.key !== " " && typeAhead(e.key, at);
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  /** Moves to the next row whose name starts with what was typed; true when `key` was taken as typing. */
  const typeAhead = (key: string, at: number) => {
    const now = performance.now();
    const fresh = now - typed.current.at > TYPE_AHEAD_MS;
    typed.current = { text: fresh ? key : typed.current.text + key, at: now };
    // A new search starts after the current row; a longer one may still match it.
    const match = typeAheadMatch(rows, typed.current.text, fresh ? at + 1 : at);
    if (match >= 0) focusRow(rows[match]);
    return true;
  };

  if (rows.length === 0) {
    return <p className="px-2 py-1 text-[11px] text-[#8b949e]">This folder is empty.</p>;
  }
  const open = rowMenu.open;
  return (
    <>
      <div role="tree" aria-label={`Files of ${folderName}`} tabIndex={-1} className="text-[11px] font-mono">
        {rows.map((row) => (
          <TreeItem
            key={row.key}
            row={row}
            tabStop={row === current}
            onKeyDown={onKeyDown}
            refTo={(el) => {
              if (el) elements.current.set(row.key, el);
              else elements.current.delete(row.key);
            }}
            onClick={() => {
              focusRow(row);
              activate(row);
            }}
            onContextMenu={(e) => {
              if (row.type !== "entry") return;
              focusRow(row);
              rowMenu.onContextMenu(e, { path: row.path, entry: row.entry });
            }}
          />
        ))}
      </div>
      {open && <FileMenu root={root} path={open.target.path} entry={open.target.entry} at={open.at} onClose={rowMenu.close} />}
    </>
  );
}

/** The row with the tab stop: the focused row, or when it is no longer shown its nearest shown folder, or the first row. */
function currentRow(rows: readonly TreeRow[], focusKey: string | null): TreeRow | undefined {
  let key = focusKey;
  while (key !== null) {
    const found = rows.find((r) => r.key === key);
    if (found) return found;
    key = parentKey(key);
  }
  return rows[0];
}

interface TreeItemProps {
  row: TreeRow;
  /** Whether the row holds the tree's one tab stop, which is also its selection. */
  tabStop: boolean;
  refTo: (el: HTMLElement | null) => void;
  onClick: () => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

function TreeItem({ row, tabStop, refTo, onClick, onContextMenu, onKeyDown }: TreeItemProps) {
  const indent = { paddingLeft: `${(row.level - 1) * 12 + 4}px` };
  const base = "flex items-center gap-1 py-0.5 pr-1 rounded cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[#58a6ff]";
  if (row.type === "status") {
    return (
      <div
        ref={refTo}
        role="treeitem"
        aria-level={row.level}
        aria-label={row.text}
        aria-selected={tabStop}
        tabIndex={tabStop ? 0 : -1}
        onClick={onClick}
        onKeyDown={onKeyDown}
        style={indent}
        className={`${base} ${row.error ? "text-[#ffa198]" : "text-[#8b949e]"}`}
      >
        {row.error && <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />}
        <span className="truncate">{row.text}</span>
      </div>
    );
  }
  const { entry } = row;
  const isFolder = entry.kind === "folder";
  return (
    <div
      ref={refTo}
      role="treeitem"
      aria-level={row.level}
      aria-expanded={isFolder ? row.expanded : undefined}
      aria-label={rowLabel(row)}
      aria-selected={tabStop}
      tabIndex={tabStop ? 0 : -1}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      style={indent}
      title={row.path}
      className={`${base} text-[#c9d1d9] hover:bg-[#161b22]`}
    >
      <span className="w-3 h-3 shrink-0" aria-hidden="true">
        {isFolder && (row.expanded ? <ChevronDown className="w-3 h-3 text-[#8b949e]" /> : <ChevronRight className="w-3 h-3 text-[#8b949e]" />)}
      </span>
      {isFolder ? (
        row.expanded ? (
          <FolderOpen className="w-3 h-3 shrink-0 text-[#58a6ff]" aria-hidden="true" />
        ) : (
          <Folder className="w-3 h-3 shrink-0 text-[#58a6ff]" aria-hidden="true" />
        )
      ) : (
        <File className="w-3 h-3 shrink-0 text-[#8b949e]" aria-hidden="true" />
      )}
      <span className="truncate">{entry.name}</span>
      {entry.kind === "link" && (
        <span data-link-marker title="Symbolic link or junction, not followed" className="shrink-0 text-[#8b949e]">
          <Link2 className="w-3 h-3" aria-hidden="true" />
        </span>
      )}
    </div>
  );
}
