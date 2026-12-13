import { useCallback, useState } from "react";

/**
 * Per-project collapsed-section state, kept in the WebView's localStorage. One entry holds every
 * project's sections, so the app reads and writes one key. Unknown projects or sections read as
 * collapsed (the default); values must be valid JSON booleans, anything else is ignored.
 */
export const SECTION_COLLAPSE_KEY = "quay_section_collapsed";

export type SectionId = "worktrees" | "ready";

export interface SectionCollapseStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

type StoredSections = Record<string, Partial<Record<SectionId, boolean>>>;

export function readAllSections(storage: SectionCollapseStorage): StoredSections {
  let raw: string | null;
  try {
    raw = storage.getItem(SECTION_COLLAPSE_KEY);
  } catch {
    return {};
  }
  if (!raw) return {};
  try {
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
  section: SectionId
): boolean {
  const entry = readAllSections(storage)[path]?.[section];
  return entry === undefined ? true : entry;
}

/** Writes `path`'s `section` collapsed state, preserving every other project and section. */
export function writeSectionCollapsed(
  storage: SectionCollapseStorage,
  path: string,
  section: SectionId,
  collapsed: boolean
): void {
  const all = readAllSections(storage);
  all[path] = { ...all[path], [section]: collapsed };
  storage.setItem(SECTION_COLLAPSE_KEY, JSON.stringify(all));
}

/** The collapsed state of `section` for `path` in a read map; absent entries read as collapsed. */
export function sectionState(
  map: StoredSections,
  path: string,
  section: SectionId
): boolean {
  return map[path]?.[section] ?? true;
}

/** A toggle of `section` for `path`, preserving every other project and section. */
export function toggleSectionState(
  map: StoredSections,
  path: string,
  section: SectionId
): StoredSections {
  return { ...map, [path]: { ...map[path], [section]: !sectionState(map, path, section) } };
}

/**
 * Collapsed state of one project's sections, persisted to localStorage on every toggle. The
 * collapsed default stays collapsed for absent or unreadable entries.
 */
export function useSectionCollapsed(projectPath: string) {
  const [sections, setSections] = useState<Partial<Record<SectionId, boolean>>>(
    () => readAllSections(window.localStorage)[projectPath] ?? {}
  );
  const toggle = useCallback(
    (section: SectionId) => {
      setSections((prev) => {
        const collapsed = !(prev[section] ?? true);
        writeSectionCollapsed(window.localStorage, projectPath, section, collapsed);
        return { ...prev, [section]: collapsed };
      });
    },
    [projectPath]
  );
  return { isCollapsed: (section: SectionId) => sections[section] ?? true, toggle };
}
