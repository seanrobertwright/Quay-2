// The card store (#1113, #1117, #1119): what Quay remembers about action cards across restarts, kept in one
// versioned `localStorage` entry. Like the daily spend alert's marker, its logic is pure functions
// over a storage interface, and a hook holds them.

import type { PrefsStorage } from "../companion/companionPrefs.ts";
import { sameRepo } from "../github/repos.ts";

/** Where the card store is kept. */
export const CARD_STORE_KEY = "quay_action_cards";

/**
 * The entry's version. An entry of any other version is discarded, so raise it when the shape
 * changes. Version 1, from before dismissals, still reads, as a store with none; so does version 2,
 * from before shown cards, as a store with none.
 */
export const CARD_STORE_VERSION = 3;

/** A Review card's pull request at a head: the one a review was sent for, or the card was dismissed at. */
export interface ReviewedPullRequest {
  /** `owner/name` of the pull request's repository. */
  repo: string;
  number: number;
  /** The head commit's SHA it names. */
  headSha: string;
}

/** A reviewed pull request as the store keeps it, with when the review was sent in epoch ms. */
export interface ReviewedRecord extends ReviewedPullRequest {
  at: number;
}

/**
 * What names an action card in the store: its repository and ticket number for Implement ticket,
 * and its repository, pull request number and head commit for Review changes.
 */
export type CardKey = { type: "implement"; repo: string; number: number } | ({ type: "review" } & ReviewedPullRequest);

/** Only what names the card `key` belongs to, without any other field `key` carries, such as a whole card's. */
export function cardKeyOf(key: CardKey): CardKey {
  return key.type === "implement"
    ? { type: "implement", repo: key.repo, number: key.number }
    : { type: "review", repo: key.repo, number: key.number, headSha: key.headSha };
}

/** A dismissed card as the store keeps it, with when it was dismissed in epoch ms. */
export type DismissedRecord = CardKey & { at: number };

/**
 * A card that was shown, as the store keeps it under its key: its `card_id`, when it was first shown
 * in epoch ms, and whether a send from it succeeded, so its end is the send and not a `gone`.
 */
export type ShownRecord = CardKey & { cardId: string; at: number; sent?: boolean };

/** What the card store holds. */
export interface CardStore {
  /** The pull requests a review was sent for from a card, each at the head it was sent at. */
  reviewed: readonly ReviewedRecord[];
  /** The cards the operator dismissed, each under its key. */
  dismissed: readonly DismissedRecord[];
  /** The cards that were shown and have not ended, each under its key, so a card keeps its `card_id` across a restart. */
  shown: readonly ShownRecord[];
}

/** The empty store: what Quay starts with, and what replaces a corrupt entry. */
export const EMPTY_CARD_STORE: CardStore = { reviewed: [], dismissed: [], shown: [] };

/** Whether `a` and `b` name the same pull request at the same head. */
const sameReview = (a: ReviewedPullRequest, b: ReviewedPullRequest) => sameRepo(a.repo, b.repo) && a.number === b.number && a.headSha === b.headSha;

/** Whether `store` records a review sent for `pr` at its head `pr.headSha`. */
export function isReviewed(store: CardStore, pr: ReviewedPullRequest): boolean {
  return store.reviewed.some((r) => sameReview(r, pr));
}

/** Whether `a` and `b` name the same card: the same type, repository and number, and for Review the same head. */
export function sameCardKey(a: CardKey, b: CardKey): boolean {
  if (a.type !== b.type || a.number !== b.number || !sameRepo(a.repo, b.repo)) return false;
  return a.type === "implement" || (b.type === "review" && a.headSha === b.headSha);
}

/** Whether `store` holds a dismissal of the card `key` names. */
export function isDismissed(store: CardStore, key: CardKey): boolean {
  return store.dismissed.some((r) => sameCardKey(r, key));
}

/**
 * `store` with the card `key` names dismissed at `at`, replacing any earlier dismissal of it.
 * A dismissal is not a review: dismissing a Review card leaves `reviewed` as it is.
 */
export function markDismissed(store: CardStore, key: CardKey, at: number): CardStore {
  return { ...store, dismissed: [...store.dismissed.filter((r) => !sameCardKey(r, key)), { ...cardKeyOf(key), at }] };
}

/** `store` without the dismissal of the card `key` names, as Undo and Restore leave it; `store` itself when it holds none. */
export function clearDismissed(store: CardStore, key: CardKey): CardStore {
  const dismissed = store.dismissed.filter((r) => !sameCardKey(r, key));
  return dismissed.length === store.dismissed.length ? store : { ...store, dismissed };
}

/** The `card_id` `store` keeps for the shown card `key` names, or null when it keeps none. */
export function keptCardId(store: CardStore, key: CardKey): string | null {
  return store.shown.find((r) => sameCardKey(r, key))?.cardId ?? null;
}

/**
 * `store` with the shown card `key` names marked sent, so its end is the send and the card model
 * writes no `gone` for it; `store` itself when it holds no shown record of that card.
 */
export function markSent(store: CardStore, key: CardKey): CardStore {
  if (!store.shown.some((r) => sameCardKey(r, key) && !r.sent)) return store;
  return { ...store, shown: store.shown.map((r) => (sameCardKey(r, key) ? { ...r, sent: true } : r)) };
}

/** How long a record whose subject Quay no longer reads is kept, in ms: 30 days. */
export const UNREAD_RECORD_MS = 30 * 24 * 60 * 60_000;

/** The most records whose subject Quay no longer reads that the store keeps. */
export const UNREAD_RECORD_CAP = 500;

/** A pull request as Quay last read it: its repository and number, whether it is open, and its head. */
export interface ReadPullRequest {
  repo: string;
  number: number;
  open: boolean;
  headSha: string;
}

/** A repository whose Ready to start Quay read in full, with the number of each ticket on it. */
export interface ReadReadyToStart {
  repo: string;
  tickets: readonly number[];
}

/** What Quay last read that decides whether a record's subject went. */
export interface CardReads {
  pullRequests: readonly ReadPullRequest[];
  readyToStart: readonly ReadReadyToStart[];
}

/**
 * `records` without each one whose subject went: `stands` says true or false for a record whose
 * subject Quay reads, and null for one it doesn't. Those it doesn't read are kept for
 * `UNREAD_RECORD_MS` from when they were made, and at most `UNREAD_RECORD_CAP` of them, the oldest
 * dropped first. Returns `records` itself when nothing goes.
 */
function pruneRecords<R extends { at: number }>(records: readonly R[], stands: (record: R) => boolean | null, now: number): readonly R[] {
  const unread = records.filter((r) => stands(r) === null && now - r.at <= UNREAD_RECORD_MS);
  const newestUnread = new Set([...unread].sort((a, b) => b.at - a.at).slice(0, UNREAD_RECORD_CAP));
  const kept = records.filter((r) => stands(r) ?? newestUnread.has(r));
  return kept.length === records.length ? records : kept;
}

/**
 * `store` with each record whose subject went dropped. A reviewed pull request, or a Review card
 * dismissed or shown at a head, goes once `reads` show the pull request merged, closed or at another
 * head. An Implement ticket card's dismissal or shown record goes once a full read of its
 * repository's Ready to start in `reads` no longer lists its ticket. Each kind of record whose subject is not in `reads` is kept
 * for `UNREAD_RECORD_MS` from when it was made, and at most `UNREAD_RECORD_CAP` of each, the oldest
 * dropped first. Returns `store` itself when nothing goes.
 */
export function pruneCardStore(store: CardStore, reads: CardReads, now: number): CardStore {
  const pullRequestStands = (r: ReviewedPullRequest) => {
    const read = reads.pullRequests.find((pr) => sameRepo(pr.repo, r.repo) && pr.number === r.number);
    return read ? read.open && read.headSha === r.headSha : null;
  };
  const ticketStands = (r: { repo: string; number: number }) => {
    const lists = reads.readyToStart.filter((list) => sameRepo(list.repo, r.repo));
    return lists.length ? lists.some((list) => list.tickets.includes(r.number)) : null;
  };
  const reviewed = pruneRecords(store.reviewed, pullRequestStands, now);
  const cardStands = (r: CardKey) => (r.type === "review" ? pullRequestStands(r) : ticketStands(r));
  const dismissed = pruneRecords(store.dismissed, cardStands, now);
  const shown = pruneRecords(store.shown, cardStands, now);
  return reviewed === store.reviewed && dismissed === store.dismissed && shown === store.shown ? store : { ...store, reviewed, dismissed, shown };
}

/** `store` with a review of `pr` at its head recorded as sent at `at`, replacing any earlier record of the same head. */
export function markReviewed(store: CardStore, pr: ReviewedPullRequest, at: number): CardStore {
  const record: ReviewedRecord = { repo: pr.repo, number: pr.number, headSha: pr.headSha, at };
  return { ...store, reviewed: [...store.reviewed.filter((r) => !sameReview(r, pr)), record] };
}

/** An `owner/name` repository. */
export const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
/** A full commit SHA, as GitHub gives a pull request's head. */
export const SHA = /^[0-9a-f]{40}$/;

/** `value` as a reviewed record, or null when any field is missing or malformed. */
function parseReviewed(value: unknown): ReviewedRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const { repo, number, headSha, at } = value as Record<string, unknown>;
  if (typeof repo !== "string" || !REPO.test(repo)) return null;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) return null;
  if (typeof headSha !== "string" || !SHA.test(headSha)) return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  return { repo, number, headSha, at };
}

/** `value` as a dismissed record, or null when any field is missing or malformed. */
function parseDismissed(value: unknown): DismissedRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const { type, repo, number, headSha, at } = value as Record<string, unknown>;
  if (typeof repo !== "string" || !REPO.test(repo)) return null;
  if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) return null;
  if (typeof at !== "number" || !Number.isFinite(at)) return null;
  if (type === "implement") return { type, repo, number, at };
  if (type === "review" && typeof headSha === "string" && SHA.test(headSha)) return { type, repo, number, headSha, at };
  return null;
}

/** A card's id as Quay makes it: a UUID. */
const CARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `value` as a shown record, or null when any field is missing or malformed. */
function parseShown(value: unknown): ShownRecord | null {
  const key = parseDismissed(value);
  if (key === null) return null;
  const { cardId, sent } = value as Record<string, unknown>;
  if (typeof cardId !== "string" || !CARD_ID.test(cardId)) return null;
  if (sent !== undefined && typeof sent !== "boolean") return null;
  return { ...key, cardId, ...(sent ? { sent } : {}) };
}

/** The store `raw` holds, or why it can't be read. */
function parseCardStore(raw: string): CardStore | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "not JSON";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "not an object";
  const { version, reviewed, dismissed, shown } = parsed as Record<string, unknown>;
  if (version !== CARD_STORE_VERSION && version !== 1 && version !== 2) return `unknown version ${JSON.stringify(version) ?? "undefined"}`;
  if (!Array.isArray(reviewed)) return "reviewed is not a list";
  const records = reviewed.map(parseReviewed);
  if (records.some((r) => r === null)) return "a reviewed record is malformed";
  // Version 1 kept no dismissals.
  if (version === 1) return { reviewed: records as ReviewedRecord[], dismissed: [], shown: [] };
  if (!Array.isArray(dismissed)) return "dismissed is not a list";
  const dismissals = dismissed.map(parseDismissed);
  if (dismissals.some((r) => r === null)) return "a dismissed record is malformed";
  // Version 2 kept no shown cards.
  if (version === 2) return { reviewed: records as ReviewedRecord[], dismissed: dismissals as DismissedRecord[], shown: [] };
  if (!Array.isArray(shown)) return "shown is not a list";
  const shownCards = shown.map(parseShown);
  if (shownCards.some((r) => r === null)) return "a shown record is malformed";
  return { reviewed: records as ReviewedRecord[], dismissed: dismissals as DismissedRecord[], shown: shownCards as ShownRecord[] };
}

/**
 * The store in `storage`: empty when there is none. A corrupt or unknown-version entry is
 * discarded, replaced by the empty store, and logged through `log` with why; it never throws, and
 * the worst it costs is that cards show again.
 */
export function readCardStore(storage: PrefsStorage, log: (line: string) => void = console.warn): CardStore {
  const raw = storage.getItem(CARD_STORE_KEY);
  if (raw === null) return EMPTY_CARD_STORE;
  const store = parseCardStore(raw);
  if (typeof store !== "string") return store;
  log(`Discarded the action card store: ${store}`);
  try {
    writeCardStore(storage, EMPTY_CARD_STORE);
  } catch (err) {
    log(`Could not write the action card store: ${String(err)}`);
  }
  return EMPTY_CARD_STORE;
}

/** Keeps `store` in `storage`, as one entry with its version. */
export function writeCardStore(storage: PrefsStorage, store: CardStore): void {
  storage.setItem(CARD_STORE_KEY, JSON.stringify({ version: CARD_STORE_VERSION, reviewed: store.reviewed, dismissed: store.dismissed, shown: store.shown }));
}
