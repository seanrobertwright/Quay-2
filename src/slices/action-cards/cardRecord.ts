// The card record's events as the frontend sends them (#1119): what became of an action card, from
// `shown` to its end, each naming the card by its `card_id`, its type, its repository and its ticket,
// or its pull request and head. The backend's `record_card_event` parses each one at the boundary and
// stamps its time; no event holds a title, a prompt, a branch name or a folder path.

import type { CardKey } from "./cardStore.ts";

/** What every line names: the card's id, its type, its repository, and its ticket or its pull request at a head. */
export type CardSubject =
  | { card_id: string; card_type: "implement"; repo: string; ticket: number }
  | { card_id: string; card_type: "review"; repo: string; pull_request: number; head_sha: string };

/** Where a card sends, as the record names it. */
export type TargetKind = "new_worktree" | "idle_terminal" | "lane_terminal" | "new_terminal_in_folder";

/** Why a send stopped, as the record names it: `changed` for a card whose data changed at the re-read. */
export type RefusedReason = "no_longer_qualifies" | "changed" | "target_busy" | "target_gone" | "branch_taken" | "fetch_failed" | "spawn_failed";

/** Why a card stopped qualifying with no action of the operator's. */
export type GoneReason = "linked_elsewhere" | "pr_closed_or_merged" | "pr_draft" | "head_moved" | "review_decided" | "terminal_working" | "terminal_closed";

/** The events that hold nothing beyond the card they name. */
export type PlainCardEvent = "opened" | "edited" | "dismissed" | "undone" | "restored";

/** What an event holds beyond the card it names. */
export type CardHappening =
  | { event: "shown"; collapsed: boolean; rules: number }
  | { event: PlainCardEvent }
  | { event: "confirmed"; target_kind: TargetKind }
  | { event: "sent"; target_kind: TargetKind; prompt_edited: boolean; edit_distance: number; branch_renamed?: boolean }
  | { event: "refused"; reason: RefusedReason }
  | { event: "gone"; reason: GoneReason };

/** One event of the card record, as `record_card_event` takes it. */
export type CardEvent = CardSubject & CardHappening;

/** The subject of the card `key` names, with its `cardId`. */
export function cardSubject(key: CardKey, cardId: string): CardSubject {
  return key.type === "implement"
    ? { card_id: cardId, card_type: "implement", repo: key.repo, ticket: key.number }
    : { card_id: cardId, card_type: "review", repo: key.repo, pull_request: key.number, head_sha: key.headSha };
}

/** The event `happening` of the card `key` names, with its `cardId`. */
export function cardEvent(key: CardKey, cardId: string, happening: CardHappening): CardEvent {
  return { ...cardSubject(key, cardId), ...happening };
}

/**
 * Writes `event` for the card `key` names, whose id is `cardId`, to the card record through `ports`;
 * nothing without ports, as in a panel that sends no cards, or for a card with no id.
 */
export function recordPlain(ports: { recordCardEvent: (event: CardEvent) => void } | undefined, key: CardKey, cardId: string | null, event: PlainCardEvent): void {
  if (ports && cardId !== null) ports.recordCardEvent(cardEvent(key, cardId, { event }));
}

/** The most characters a sent prompt's edit distance counts, as the record caps it. */
export const EDIT_DISTANCE_CAP = 2000;

/**
 * How many characters `to` was edited from `from`, the Levenshtein distance, at most `cap`. The
 * shared start and end are skipped first, and only the band of `cap` either side of the diagonal is
 * worked out, so a long prompt costs its length times `cap` at the most.
 */
export function editDistance(from: string, to: string, cap = EDIT_DISTANCE_CAP): number {
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) start++;
  let end = 0;
  while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] === to[to.length - 1 - end]) end++;
  const a = from.slice(start, from.length - end);
  const b = to.slice(start, to.length - end);
  if (Math.abs(a.length - b.length) >= cap) return cap;
  if (a.length === 0 || b.length === 0) return Math.min(cap, Math.max(a.length, b.length));
  // Row i holds the distance from a's first i characters to b's first j, for j within `cap` of i;
  // a cell outside the band is past the cap.
  const past = cap + 1;
  let previous = new Array<number>(b.length + 1).fill(past);
  for (let j = 0; j <= Math.min(b.length, cap); j++) previous[j] = j;
  for (let i = 1; i <= a.length; i++) {
    const row = new Array<number>(b.length + 1).fill(past);
    if (i <= cap) row[0] = i;
    const first = Math.max(1, i - cap);
    const last = Math.min(b.length, i + cap);
    for (let j = first; j <= last; j++) {
      const swap = previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      row[j] = Math.min(swap, previous[j] + 1, row[j - 1] + 1, past);
    }
    previous = row;
  }
  return Math.min(cap, previous[b.length]);
}
