export interface Conversation {
  id: string; folder: string; title: string; source: string; notice: string; startedAt: number;
}
export interface HistoryEntry {
  id: number; key: string; at: number; speaker: string; participant: string; recipient: string;
  detail: string; content: string; chars: number;
}
export interface Limits { days: number; bytes: number }
export interface Preview { token: string; affected: Conversation[]; count: number; entries: number; limits: Limits }
export interface HistoryPage { conversation: Conversation; entries: HistoryEntry[]; revision: number; error: string | null }
export const MAX_RETAINED = 80;

/** Keep the end the reader asked for, deduplicating overlapping pages by stable identity. */
export function mergePage(current: HistoryEntry[], incoming: HistoryEntry[], direction: "older" | "latest"): HistoryEntry[] {
  const all = [...new Map([...current, ...incoming].map(e => [e.id, e])).values()].sort((a, b) => a.at - b.at || a.id - b.id);
  return direction === "older" ? all.slice(0, MAX_RETAINED) : all.slice(-MAX_RETAINED);
}

/** Both controls have finite, exactly representable values; the store needs at least 64 KiB. */
export function parseLimits(daysText: string, gibText: string): Limits {
  const days = Number(daysText), gib = Number(gibText), bytes = gib * 1073741824;
  if (!daysText.trim() || !Number.isSafeInteger(days) || days <= 0 || days > 104249991) throw new Error("Enter positive whole days (at most 104249991).");
  if (!gibText.trim() || !Number.isFinite(gib) || !Number.isSafeInteger(bytes) || bytes < 65536) throw new Error("Enter a finite GiB amount representing whole bytes, at least 0.00006103515625 GiB (64 KiB).");
  return { days, bytes };
}
