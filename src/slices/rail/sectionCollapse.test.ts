import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SECTION_COLLAPSE_KEY, readSectionCollapsed, writeSectionCollapsed, type SectionCollapseStorage } from "./sectionCollapse.ts";

function memoryStorage(): SectionCollapseStorage & { data: Record<string, string> } {
  const data: Record<string, string> = {};
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = v; },
  };
}

describe("sectionCollapse", () => {
  it("reads an absent entry as collapsed", () => {
    const s = memoryStorage();
    assert.equal(readSectionCollapsed(s, "/p", "worktrees"), true);
  });

  it("round-trips a written state", () => {
    const s = memoryStorage();
    writeSectionCollapsed(s, "/p", "worktrees", false);
    assert.equal(readSectionCollapsed(s, "/p", "worktrees"), false);
    writeSectionCollapsed(s, "/p", "worktrees", true);
    assert.equal(readSectionCollapsed(s, "/p", "worktrees"), true);
  });

  it("keeps other projects and sections when writing one", () => {
    const s = memoryStorage();
    writeSectionCollapsed(s, "/a", "worktrees", false);
    writeSectionCollapsed(s, "/b", "ready", false);
    writeSectionCollapsed(s, "/a", "ready", false);
    assert.equal(readSectionCollapsed(s, "/a", "worktrees"), false);
    assert.equal(readSectionCollapsed(s, "/a", "ready"), false);
    assert.equal(readSectionCollapsed(s, "/b", "ready"), false);
    assert.equal(readSectionCollapsed(s, "/b", "worktrees"), true);
  });

  it("ignores malformed stored data and reads collapsed", () => {
    const s = memoryStorage();
    s.data[SECTION_COLLAPSE_KEY] = "not json";
    assert.equal(readSectionCollapsed(s, "/p", "worktrees"), true);
    s.data[SECTION_COLLAPSE_KEY] = JSON.stringify({ "/p": { worktrees: "yes" } });
    assert.equal(readSectionCollapsed(s, "/p", "worktrees"), true);
  });
});
