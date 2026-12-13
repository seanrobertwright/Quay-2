/**
 * Per-project collapsed-section state, kept in the WebView's localStorage. One entry holds every
 * project's sections, so the app reads and writes one key. Unknown projects or sections read as
 * collapsed (the default); values must be valid JSON booleans, anything else is ignored.
 */
export const SECTION_COLLAPSE_KEY = "quay_section_collapsed";

export interface SectionCollapseStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type StoredSections = Record<string, Record<string, boolean>>;

export function readAllSections(storage: SectionCollapseStorage): StoredSections {
  try {
    const raw = storage.getItem(SECTION_COLLAPSE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const all: StoredSections = {};
    for (const [path, sections] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof sections !== "object" || sections === null || Array.isArray(sections)) continue;
      const valid: Record<string, boolean> = {};
      for (const [section, collapsed] of Object.entries(sections as Record<string, unknown>)) {
        if (typeof collapsed === "boolean") valid[section] = collapsed;
      }
      all[path] = valid;
    }
    return all;
  } catch {
    return {};
  }
}

/** Whether `section` of `path` is collapsed; absent or unreadable entries read as collapsed. */
export function readSectionCollapsed(
  storage: SectionCollapseStorage,
  path: string,
  section: string
): boolean {
  const entry = readAllSections(storage)[path]?.[section];
  return entry === undefined ? true : entry;
}

/** Writes `path`'s `section` collapsed state, preserving every other project and section. */
export function writeSectionCollapsed(
  storage: SectionCollapseStorage,
  path: string,
  section: string,
  collapsed: boolean
): void {
  const all = readAllSections(storage);
  all[path] = { ...all[path], [section]: collapsed };
  storage.setItem(SECTION_COLLAPSE_KEY, JSON.stringify(all));
}
