// The rows the Files section's tree shows (#1311), worked out from the folders listed so far and
// the folders the operator has expanded.

/** What an entry is, as `project_files_list` returns it. A link is a symbolic link or a junction. */
export type EntryKind = "folder" | "file" | "link";

/** One entry of a listed folder, as `project_files_list` returns it. */
export interface FileEntry {
  name: string;
  kind: EntryKind;
}

/** A folder's listing: still loading, listed, or refused with the backend's message. */
export type Listing = { state: "loading" } | { state: "loaded"; entries: FileEntry[] } | { state: "error"; message: string };

/** A row of the tree: an entry, or a line that stands in for a folder's entries while they load or when they can't be read. */
export type TreeRow =
  | { type: "entry"; key: string; path: string; entry: FileEntry; level: number; parent: string | null; expanded: boolean }
  | { type: "status"; key: string; text: string; error: boolean; level: number; parent: string | null };

/** The path of the entry `name` in the folder at `parent`, with `/` between parts; the root is "". */
export function childPath(parent: string, name: string): string {
  return parent === "" ? name : `${parent}/${name}`;
}

/** The key of a folder's loading or error row. */
function statusKey(folder: string): string {
  return `status:${folder}`;
}

/**
 * The key of the row that holds the row keyed `key`: an entry's folder, or the folder a status row
 * stands in for. null for a row at the root.
 */
export function parentKey(key: string): string | null {
  const folder = key.startsWith(statusKey("")) ? key.slice(statusKey("").length) : key.slice(0, Math.max(0, key.lastIndexOf("/")));
  return folder === "" ? null : folder;
}

/** The text of the row that stands in for a folder that couldn't be read. */
export function errorText(message: string): string {
  return `Couldn't read this folder: ${message}`;
}

/**
 * The rows to show, top to bottom: the root's entries, each expanded folder's entries under it one
 * level deeper, and a loading or error row for a folder with no entries to show yet. A folder
 * that has never been listed shows nothing under it.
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
  };
  add("", 1);
  return rows;
}

/** The name a row is announced and searched by: a link's ends in ", link". */
export function rowLabel(row: TreeRow): string {
  if (row.type === "status") return row.text;
  return row.entry.kind === "link" ? `${row.entry.name}, link` : row.entry.name;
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
