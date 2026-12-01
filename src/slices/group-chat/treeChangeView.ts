// A tree change in words, the one home of its wording: the notice between the cards, and what the
// pause says with the phase, the seats whose turns ran in it and the changed files, or why the
// working tree couldn't be checked.
import type { TreeChange } from "./roomTypes.ts";

export interface TreeChangeView {
  says: string;
  /** The changed paths, relative to the room's folder, and a last line counting those not listed. */
  files: string[];
}

/** How many changed paths a tree change's notice names. */
const NOTICE_FILES = 5;

/** "A", "A and B", "A, B and C". */
function listed(names: string[]): string {
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** How many changed paths `change` holds beyond the first `shown` of its files. */
const unlisted = (change: TreeChange, shown: number) => Math.max(0, change.files.length - shown) + change.moreFiles;

/** The sentence about `change`, found after the phase titled `title`, with `detail` after the title. */
function says(change: TreeChange, title: string, detail: string): string {
  if (change.error !== null) return `Quay couldn't check the working tree after ${title}${detail}: ${change.error}. The room paused.`;
  const head = change.headMoved ? " HEAD moved: a commit, a checkout or a reset." : "";
  return `The working tree changed during ${title}${detail}.${head} Deliberation is read-only, so the room paused.`;
}

/** What the pause says about `change`, found after the phase titled `title`, in which the seats named `seats` took turns. */
export function treeChangeView(change: TreeChange, title: string, seats: string[]): TreeChangeView {
  const turns = seats.length === 0 ? "" : `, in which ${listed(seats)} took ${seats.length === 1 ? "a turn" : "turns"}`;
  const more = unlisted(change, change.files.length);
  return { says: says(change, title, turns), files: more > 0 ? [...change.files, `and ${more} more`] : change.files };
}

/** The stream's notice of `change`, found after the phase titled `title`: it names the first few files. */
export function treeChangeNotice(change: TreeChange, title: string): string {
  const more = unlisted(change, NOTICE_FILES);
  const files = change.files.slice(0, NOTICE_FILES).join(", ") + (more > 0 ? ` and ${more} more` : "");
  return says(change, title, change.error === null && files !== "" ? `: ${files}` : "");
}
