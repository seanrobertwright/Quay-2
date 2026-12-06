// The card store (#1113): what Quay remembers about action cards across restarts, kept in one
// versioned `localStorage` entry. Like the daily spend alert's marker, its logic is pure functions
// over a storage interface, and a hook holds them.

import type { PrefsStorage } from "../companion/companionPrefs.ts";
import { sameRepo } from "../github/repos.ts";

/** Where the card store is kept. */
export const CARD_STORE_KEY = "quay_action_cards";

/** The entry's version. An entry of any other version is discarded, so raise it when the shape changes. */
export const CARD_STORE_VERSION = 1;

/** A Review card's pull request at the head a review was sent for. */
export interface ReviewedPullRequest {
  /** `owner/name` of the pull request's repository. */
  repo: string;
  number: number;
  /** The head commit's SHA the review was sent at. */
  headSha: string;
}

/** A reviewed pull request as the store keeps it, with when the review was sent in epoch ms. */
export interface ReviewedRecord extends ReviewedPullRequest {
  at: number;
}

/** What the card store holds. */
export interface CardStore {
  /** The pull requests a review was sent for from a card, each at the head it was sent at. */
  reviewed: readonly ReviewedRecord[];
}

/** The empty store: what Quay starts with, and what replaces a corrupt entry. */
export const EMPTY_CARD_STORE: CardStore = { reviewed: [] };

/** Whether `a` and `b` name the same pull request at the same head. */
const sameReview = (a: ReviewedPullRequest, b: ReviewedPullRequest) => sameRepo(a.repo, b.repo) && a.number === b.number && a.headSha === b.headSha;

/** Whether `store` records a review sent for `pr` at its head `pr.headSha`. */
export function isReviewed(store: CardStore, pr: ReviewedPullRequest): boolean {
  return store.reviewed.some((r) => sameReview(r, pr));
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

/**
 * `store` with each record whose subject went dropped: a reviewed pull request that `reads` show
 * merged, closed or at another head. A record whose pull request is not in `reads` is kept for
 * `UNREAD_RECORD_MS` from when it was made, and at most `UNREAD_RECORD_CAP` of them, the oldest
 * dropped first. Returns `store` itself when nothing goes.
 */
export function pruneCardStore(store: CardStore, reads: readonly ReadPullRequest[], now: number): CardStore {
  const readOf = (r: ReviewedRecord) => reads.find((pr) => sameRepo(pr.repo, r.repo) && pr.number === r.number);
  const unread = store.reviewed.filter((r) => !readOf(r) && now - r.at <= UNREAD_RECORD_MS);
  const newestUnread = new Set([...unread].sort((a, b) => b.at - a.at).slice(0, UNREAD_RECORD_CAP));
  const reviewed = store.reviewed.filter((r) => {
    const read = readOf(r);
    return read ? read.open && read.headSha === r.headSha : newestUnread.has(r);
  });
  return reviewed.length === store.reviewed.length ? store : { ...store, reviewed };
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

/** The store `raw` holds, or why it can't be read. */
function parseCardStore(raw: string): CardStore | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return "not JSON";
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return "not an object";
  const { version, reviewed } = parsed as Record<string, unknown>;
  if (version !== CARD_STORE_VERSION) return `unknown version ${JSON.stringify(version) ?? "undefined"}`;
  if (!Array.isArray(reviewed)) return "reviewed is not a list";
  const records = reviewed.map(parseReviewed);
  if (records.some((r) => r === null)) return "a reviewed record is malformed";
  return { reviewed: records as ReviewedRecord[] };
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
  storage.setItem(CARD_STORE_KEY, JSON.stringify({ version: CARD_STORE_VERSION, reviewed: store.reviewed }));
}
