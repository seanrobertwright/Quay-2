// The rows the Files section's tree shows (#1311), worked out from the folders listed so far and
// the folders the operator has expanded.

/** What an entry is, as `project_files_list` returns it. A link is a symbolic link or a junction. */
export type EntryKind = "folder" | "file" | "link";

/** One entry of a listed folder, as `project_files_list` returns it. */
export interface FileEntry {
  name: string;
  kind: EntryKind;
  /** Whether git ignores the entry; never true outside a git repository. */
  ignored: boolean;
}

/** One page of a folder's listing, as `project_files_list` returns it. */
export interface FolderPage {
  entries: FileEntry[];
  /** How many of the entries read are still to come in later pages. */
  remaining: number;
  /** Whether the folder has more entries than the backend reads. */
  capped: boolean;
  /** How many entries a page holds. The row text takes it from here, so it never drifts from the backend. */
  pageSize: number;
  /** The most entries of one folder the backend reads. */
  readCap: number;
}

/**
 * A folder's listing: still loading, listed, or refused with the backend's message. A listed
 * folder holds the pages loaded so far, and whether the next page is loading or failed to.
 */
export type Listing =
  | { state: "loading" }
  | ({ state: "loaded"; more?: { state: "loading" } | { state: "error"; message: string } } & FolderPage)
  | { state: "error"; message: string };

/** What an action row does: load a folder's next page, or open the project in VS Code to see past the cap. */
export type RowAction = "more" | "open";

/**
 * A row of the tree: an entry; a line that stands in for a folder's entries while they load or
 * when they can't be read; or an action row at the end of a long folder's entries.
 */
export type TreeRow =
  | { type: "entry"; key: string; path: string; entry: FileEntry; level: number; parent: string | null; expanded: boolean }
  | { type: "status"; key: string; text: string; error: boolean; level: number; parent: string | null }
  | { type: "action"; key: string; action: RowAction; text: string; folder: string; offset: number; level: number; parent: string | null };

/** The path of the entry `name` in the folder at `parent`, with `/` between parts; the root is "". */
export function childPath(parent: string, name: string): string {
  return parent === "" ? name : `${parent}/${name}`;
}

/** The prefixes of the keys of rows that aren't entries; the folder the row belongs to follows. */
const ROW_PREFIXES = ["status:", "more:", "open:"] as const;

/** The key of a folder's loading or error row. */
function statusKey(folder: string): string {
  return `status:${folder}`;
}

/**
 * The key of the row that holds the row keyed `key`: an entry's folder, or the folder a status or
 * action row belongs to. null for a row at the root.
 */
export function parentKey(key: string): string | null {
  const prefix = ROW_PREFIXES.find((p) => key.startsWith(p));
  const folder = prefix ? key.slice(prefix.length) : key.slice(0, Math.max(0, key.lastIndexOf("/")));
  return folder === "" ? null : folder;
}

/** The text of the row that loads a folder's next page of `pageSize`, with `remaining` entries still to come. */
export function moreText(pageSize: number, remaining: number): string {
  return `Show ${pageSize.toLocaleString("en-US")} more (${remaining.toLocaleString("en-US")} left)`;
}

/** The text of the row that ends a folder with more than `readCap` entries, the most the backend reads. */
export function capText(readCap: number): string {
  return `More than ${readCap.toLocaleString("en-US")} entries. Open in VS Code to see them all`;
}

/** The text of the row that stands in for a folder that couldn't be read. */
export function errorText(message: string): string {
  return `Couldn't read this folder: ${message}`;
}

/**
 * The rows to show, top to bottom: the root's entries, each expanded folder's entries under it one
 * level deeper, and a loading or error row for a folder with no entries to show yet. A folder
 * that has never been listed shows nothing under it. A folder with entries still to come ends
 * with a row that loads the next page; one with every entry read but more than the backend reads
 * ends with a row that says so.
 */
export function visibleRows(listings: ReadonlyMap<string, Listing>, expanded: ReadonlySet<string>): TreeRow[] {
  const rows: TreeRow[] = [];
  const add = (folder: string, level: number) => {
    const listing = listings.get(folder);
    const parent = folder === "" ? null : folder;
    if (!listing) return;
    if (listing.state === "loading") {
      rows.push({ type: "status", key: statusKey(folder), text: "Loading…", error: false, level, parent });
      return;
    }
    if (listing.state === "error") {
      rows.push({ type: "status", key: statusKey(folder), text: errorText(listing.message), error: true, level, parent });
      return;
    }
    for (const entry of listing.entries) {
      const path = childPath(folder, entry.name);
      const open = entry.kind === "folder" && expanded.has(path);
      rows.push({ type: "entry", key: path, path, entry, level, parent, expanded: open });
      if (open) add(path, level + 1);
    }
    const offset = listing.entries.length;
    if (listing.remaining > 0) {
      const text = listing.more?.state === "loading" ? "Loading…" : listing.more?.state === "error" ? `Couldn't load more: ${listing.more.message}` : moreText(listing.pageSize, listing.remaining);
      rows.push({ type: "action", key: `more:${folder}`, action: "more", text, folder, offset, level, parent });
    } else if (listing.capped) {
      rows.push({ type: "action", key: `open:${folder}`, action: "open", text: capText(listing.readCap), folder, offset, level, parent });
    }
  };
  add("", 1);
  return rows;
}

/**
 * The name a row is announced by: a link's adds ", link", an entry git ignores adds ", ignored by
 * git", and a folder that isn't kept up to date (`notLive`) ends in ", not live".
 */
export function rowLabel(row: TreeRow, notLive = false): string {
  if (row.type !== "entry") return row.text;
  const link = row.entry.kind === "link" ? ", link" : "";
  const ignored = row.entry.ignored ? ", ignored by git" : "";
  return `${row.entry.name}${link}${ignored}${notLive ? ", not live" : ""}`;
}

/**
 * The index of the row type-ahead lands on for `typed`: the first entry whose name starts with it,
 * ignoring case, searching from `from` and wrapping around. -1 when none matches.
 */
export function typeAheadMatch(rows: readonly TreeRow[], typed: string, from: number): number {
  const wanted = typed.toLowerCase();
  for (let step = 0; step < rows.length; step++) {
    const i = (from + step) % rows.length;
    const row = rows[i];
    if (row.type === "entry" && row.entry.name.toLowerCase().startsWith(wanted)) return i;
  }
  return -1;
}

/** The separator `root` uses: `\` for a Windows path, `/` otherwise. */
function separatorOf(root: string): string {
  return root.includes("\\") ? "\\" : "/";
}

/** The tree path `path` written with the separator `root` uses, as Copy relative path gives it. */
export function relativePath(root: string, path: string): string {
  return path.split("/").join(separatorOf(root));
}

/** The absolute path of the entry at tree path `path` inside `root`. */
export function absolutePath(root: string, path: string): string {
  const sep = separatorOf(root);
  return root.endsWith(sep) ? root + relativePath(root, path) : root + sep + relativePath(root, path);
}

/** What `project_files_watch` reports: watched, over the per-root limit and so not watched, or git ignores the folder and so not watched. */
export type WatchOutcome = "live" | "overLimit" | "ignored";

/** The payload of the backend's "folder changed" event: the folder whose entries changed. */
export interface FolderChanged {
  root: string;
  /** The folder's path relative to `root`, `/` between parts; "" for the root itself. */
  path: string;
}

/** The event the backend sends when a watched folder's entries change. */
export const FOLDER_CHANGED_EVENT = "project-files-folder-changed";

/**
 * The folders whose entries the tree shows: the root (""), and each expanded folder whose
 * enclosing folders are all expanded too. A folder hidden under a collapsed one isn't shown.
 */
export function shownFolders(expanded: ReadonlySet<string>): string[] {
  const shown = (path: string): boolean => {
    const at = path.lastIndexOf("/");
    return at < 0 || (expanded.has(path.slice(0, at)) && shown(path.slice(0, at)));
  };
  return ["", ...[...expanded].filter((path) => shown(path))];
}
