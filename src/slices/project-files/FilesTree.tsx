import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, ChevronDown, ChevronRight, File, Folder, FolderOpen, Link2 } from "lucide-react";
import { useContextMenu } from "../overlay/useContextMenu.ts";
import { isContextMenuKey } from "../overlay/menuKeys.ts";
import { FileMenu } from "./FileMenu.tsx";
import {
  absolutePath,
  childPath,
  FOLDER_CHANGED_EVENT,
  parentKey,
  rowLabel,
  shownFolders,
  typeAheadMatch,
  visibleRows,
  type FileEntry,
  type FolderChanged,
  type FolderPage,
  type Listing,
  type TreeRow,
  type WatchOutcome,
} from "./fileTree.ts";

/** How long after a typed letter the next one still extends the type-ahead search, in milliseconds. */
const TYPE_AHEAD_MS = 500;

/**
 * The folders listed so far under `root`; `load`, which lists a folder's first page; `refresh`,
 * which lists it again and keeps what it shows until the new listing arrives; and `loadMore`, which adds the page after the `offset` entries a folder shows, resolving to the
 * entries it added, or to null when it added none. A listing that comes back after a newer one for
 * the same folder was asked for is dropped, as is one that comes back after the tree is gone.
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

  /**
   * Starts a request for the folder at `path`, making it that folder's latest. The returned check
   * says whether a response to it still counts: the tree is still shown and no newer request for
   * the folder was made.
   */
  const begin = useCallback((path: string) => {
    const request = (nextRequest.current += 1);
    latest.current.set(path, request);
    return () => alive.current && latest.current.get(path) === request;
  }, []);

  const refresh = useCallback(
    (path: string) => {
      const current = begin(path);
      const settle = (listing: Listing) => {
        if (current()) setListings((was) => new Map(was).set(path, listing));
      };
      invoke<FolderPage>("project_files_list", { root, path, offset: 0 }).then(
        (page) => settle({ state: "loaded", ...page }),
        (e: unknown) => settle({ state: "error", message: errorMessage(e) })
      );
    },
    [root, begin]
  );

  const load = useCallback(
    (path: string) => {
      setListings((was) => new Map(was).set(path, { state: "loading" }));
      refresh(path);
    },
    [refresh]
  );

  const loadMore = useCallback(
    async (path: string, offset: number): Promise<FileEntry[] | null> => {
      const current = begin(path);
      /** Changes the folder's listing when this is still its latest request and it still shows `offset` entries. */
      const update = (change: (listing: Extract<Listing, { state: "loaded" }>) => Listing) => {
        if (!current()) return false;
        setListings((was) => {
          const listing = was.get(path);
          if (listing?.state !== "loaded" || listing.entries.length !== offset) return was;
          return new Map(was).set(path, change(listing));
        });
        return true;
      };
      update((listing) => ({ ...listing, more: { state: "loading" } }));
      try {
        const page = await invoke<FolderPage>("project_files_list", { root, path, offset });
        return update((listing) => ({ ...listing, ...page, entries: [...listing.entries, ...page.entries], more: undefined })) ? page.entries : null;
      } catch (e) {
        update((listing) => ({ ...listing, more: { state: "error", message: errorMessage(e) } }));
        return null;
      }
    },
    [root, begin]
  );
  return { listings, load, refresh, loadMore };
}

/**
 * The watch and unwatch calls of every tree, made one at a time in the order asked for. The
 * backend keeps one watch per folder, so an unwatch from a tree going away must never land after
 * the watch a new tree of the same root made for the same folder.
 */
let watchCalls: Promise<unknown> = Promise.resolve();
function queueWatchCall<T>(cmd: "project_files_watch" | "project_files_unwatch", args: { root: string; path: string }): Promise<T> {
  const call = watchCalls.then(() => invoke<T>(cmd, args));
  watchCalls = call.catch(() => undefined);
  return call;
}

/** Stops watching the folder `path` inside `root`, logging a failure. */
function unwatch(root: string, path: string): void {
  queueWatchCall("project_files_unwatch", { root, path }).catch((e: unknown) => console.error(`Couldn't stop watching ${path || root}:`, e));
}

/**
 * Keeps the folders the tree shows watched (#1316): the root and each shown expanded folder (see
 * `shownFolders`). A folder the tree stops showing, because it or a folder it is in was
 * collapsed, is unwatched, and so is every folder when the tree goes away. Calls `onChanged` with
 * a watched folder's path when the backend says its entries changed. Returns the shown folders
 * that aren't kept up to date: over the backend's watch limit, or whose watch failed. A folder git
 * ignores isn't watched either, but isn't counted: nothing in it is expected to matter.
 */
function useFolderWatches(root: string, expanded: ReadonlySet<string>, onChanged: (path: string) => void): ReadonlySet<string> {
  const [notLive, setNotLive] = useState<ReadonlySet<string>>(() => new Set());
  const watched = useRef(new Set<string>());
  // NUL never appears in a path, so the shown folders survive the round trip through one string.
  const wanted = shownFolders(expanded).join("\0");

  useEffect(() => {
    const want = new Set(wanted.split("\0"));
    const mark = (path: string, off: boolean) =>
      setNotLive((was) => {
        if (was.has(path) === off) return was;
        const next = new Set(was);
        if (off) next.add(path);
        else next.delete(path);
        return next;
      });
    for (const path of want) {
      if (watched.current.has(path)) continue;
      watched.current.add(path);
      const stillWatched = () => watched.current.has(path);
      queueWatchCall<WatchOutcome>("project_files_watch", { root, path }).then(
        (outcome) => {
          if (stillWatched()) mark(path, outcome === "overLimit");
        },
        (e: unknown) => {
          console.error(`Couldn't watch ${path || root} for changes:`, e);
          if (stillWatched()) mark(path, true);
        }
      );
    }
    for (const path of [...watched.current]) {
      if (want.has(path)) continue;
      watched.current.delete(path);
      mark(path, false);
      unwatch(root, path);
    }
  }, [root, wanted]);

  // Every watch goes with the tree. Cleared here, so a remount's run of the effect above makes them again.
  useEffect(() => {
    const folders = watched.current;
    return () => {
      for (const path of folders) {
        unwatch(root, path);
      }
      folders.clear();
    };
  }, [root]);

  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    listen<FolderChanged>(FOLDER_CHANGED_EVENT, (event) => {
      if (event.payload.root === root && watched.current.has(event.payload.path)) onChanged(event.payload.path);
    }).then(
      (unlisten) => {
        if (gone) unlisten();
        else stop = unlisten;
      },
      (e: unknown) => console.error("Couldn't listen for folder changes:", e)
    );
    return () => {
      gone = true;
      stop?.();
    };
  }, [root, onChanged]);

  return notLive;
}

/** The text of a rejected command. */
function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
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
  /** Each change of it lists the root and the shown expanded folders again: the section's Refresh button. */
  refreshToken?: number;
}

/**
 * The folders and files of `root`, a project's or a worktree's folder, as a tree: the body of a
 * project card's Files section. Its caller keeps which folders are expanded, so they outlive the
 * tree. It follows the WAI-ARIA tree pattern with one tab stop. Clicking a file or a link, or
 * pressing Enter on it, opens it in VS Code; right-click, the Menu key or Shift+F10 opens an
 * entry's row menu.
 */
export function FilesTree({ root, folderName, expanded, onExpandedChange, refreshToken = 0 }: FilesTreeProps) {
  const { listings, load, refresh, loadMore } = useFolderListings(root);
  const notLive = useFolderWatches(root, expanded, refresh);
  const [openError, setOpenError] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const typed = useRef({ text: "", at: 0 });
  /** The key of a row to focus once it is shown: the first entry a "Show more" row loaded. */
  const pendingFocus = useRef<string | null>(null);
  // One row menu at a time, named by the row's path.
  const rowMenu = useContextMenu<{ path: string; entry: FileEntry }>({ keyOf: (t) => t.path });

  // The root and the folders expanded when the tree mounts; later expansions list as they happen.
  const expandedAtMount = useRef(expanded);
  useEffect(() => {
    load("");
    for (const path of expandedAtMount.current) load(path);
  }, [load]);
  const refreshedFor = useRef(refreshToken);
  useEffect(() => {
    if (refreshedFor.current === refreshToken) return;
    refreshedFor.current = refreshToken;
    for (const path of shownFolders(expanded)) refresh(path);
  }, [refreshToken, expanded, refresh]);
  useEffect(() => {
    const el = pendingFocus.current === null ? undefined : elements.current.get(pendingFocus.current);
    if (el) {
      pendingFocus.current = null;
      el.focus();
    }
  });

  const rows = visibleRows(listings, expanded).map((row) =>
    row.type === "action" && row.action === "open" && openError ? { ...row, text: `Couldn't open VS Code: ${openError}` } : row
  );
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
    // Folders expanded inside this one show again; they weren't watched while hidden, so they list afresh.
    if (opening) for (const shown of shownFolders(next)) if (shown === path || shown.startsWith(`${path}/`)) load(shown);
  };

  /** Opens a file, or a link, in VS Code, in the window for this tree's root. */
  const openFile = (path: string) => {
    invoke("open_file_in_vscode", { root, path: absolutePath(root, path) }).catch((err) =>
      console.error("Failed to open the file in VS Code:", err)
    );
  };

  /** What clicking a row or pressing Enter on it does: a folder toggles, a file or a link opens, an action row runs. */
  const activate = (row: TreeRow) => {
    if (row.type === "entry") {
      if (row.entry.kind === "folder") toggle(row.path);
      else openFile(row.path);
    } else if (row.type === "action") act(row);
  };

  /** Does what an action row offers: loads the folder's next page, or opens the project in VS Code. */
  const act = (row: Extract<TreeRow, { type: "action" }>) => {
    if (row.action === "open") {
      setOpenError(null);
      invoke("open_in_vscode", { path: root }).catch((e: unknown) => setOpenError(errorMessage(e)));
      return;
    }
    void loadMore(row.folder, row.offset).then((added) => {
      // Focus follows into the new entries only when it is still on the row that loaded them.
      if (!added?.length || document.activeElement !== elements.current.get(row.key)) return;
      const key = childPath(row.folder, added[0].name);
      setFocusKey(key);
      pendingFocus.current = key;
    });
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

  const rootNotLive = notLive.has("") && (
    <p data-not-live className="px-2 py-1 text-[11px] text-[#8b949e]">
      Not live: this folder may be out of date. Use Refresh to list it again.
    </p>
  );
  if (rows.length === 0) {
    return (
      <>
        {rootNotLive}
        <p className="px-2 py-1 text-[11px] text-[#8b949e]">This folder is empty.</p>
      </>
    );
  }
  const open = rowMenu.open;
  return (
    <>
      {rootNotLive}
      <div role="tree" aria-label={`Files of ${folderName}`} tabIndex={-1} className="text-[11px] font-mono">
        {rows.map((row) => (
          <TreeItem
            key={row.key}
            row={row}
            notLive={row.type === "entry" && row.expanded && notLive.has(row.path)}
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
  /** Whether the row is an expanded folder that isn't kept up to date, which it shows with a "not live" marker. */
  notLive: boolean;
  /** Whether the row holds the tree's one tab stop, which is also its selection. */
  tabStop: boolean;
  refTo: (el: HTMLElement | null) => void;
  onClick: () => void;
  onContextMenu: (e: MouseEvent<HTMLElement>) => void;
  onKeyDown: (e: KeyboardEvent<HTMLElement>) => void;
}

function TreeItem({ row, notLive, tabStop, refTo, onClick, onContextMenu, onKeyDown }: TreeItemProps) {
  const indent = { paddingLeft: `${(row.level - 1) * 12 + 4}px` };
  const base = "flex items-center gap-1 py-0.5 pr-1 rounded cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-[#58a6ff]";
  if (row.type === "action") {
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
        data-row-command={row.action}
        className={`${base} text-[#58a6ff] hover:bg-[#161b22] hover:underline`}
      >
        <span className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{row.text}</span>
      </div>
    );
  }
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
      aria-label={rowLabel(row, notLive)}
      aria-selected={tabStop}
      tabIndex={tabStop ? 0 : -1}
      onClick={onClick}
      onContextMenu={onContextMenu}
      onKeyDown={onKeyDown}
      style={indent}
      title={entry.ignored ? `${row.path} (ignored by git)` : row.path}
      data-ignored={entry.ignored || undefined}
      className={`${base} text-[#c9d1d9] hover:bg-[#161b22] ${entry.ignored ? "opacity-50" : ""}`}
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
      {notLive && (
        <span
          data-not-live
          aria-hidden="true"
          title="Not live: Quay isn't watching this folder for changes, so it may be out of date. Use Refresh to list it again."
          className="shrink-0 text-[10px] text-[#d29922]"
        >
          not live
        </span>
      )}
    </div>
  );
}
