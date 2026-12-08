import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const ROOT = new URL("../", import.meta.url);

function readRepoFile(relPath: string): string {
  return readFileSync(new URL(relPath, ROOT), "utf8");
}

test("homoglyph test fixture and fresh-eyes script escape invisible/homoglyph Unicode as \\u sequences", () => {
  const markdownTest = readRepoFile("src/slices/surface/markdown.test.ts");
  assert.ok(
    !markdownTest.includes("\u0435"),
    "src/slices/surface/markdown.test.ts must not contain a raw Cyrillic e (U+0435)",
  );
  assert.ok(
    markdownTest.includes("\\u0435"),
    "src/slices/surface/markdown.test.ts must escape Cyrillic e as \\u0435",
  );

  const freshEyes = readRepoFile("scripts/fresh-eyes/fresh-eyes.ts");
  assert.ok(
    !freshEyes.includes("\u200b"),
    "scripts/fresh-eyes/fresh-eyes.ts must not contain a raw U+200B zero-width space",
  );
  assert.ok(
    /\\u200[bB]/.test(freshEyes),
    "scripts/fresh-eyes/fresh-eyes.ts must escape U+200B as \\u200b",
  );
});

interface AgentsecException {
  rule: string;
  location: string;
  reason: string;
  review_by: string;
  fingerprint?: string;
}

interface AgentsecBaseline {
  governance?: {
    review_window_days?: number;
    approval_policy?: string;
    renewal_policy?: string;
  };
  exceptions: AgentsecException[];
}

const SAFE_HREF_LOCATIONS: ReadonlySet<string> = new Set([
  "src/slices/git/topos/CommitInspector.tsx:91",
  "src/slices/praxis-builder/NodePanel.tsx:94",
]);

function readAgentsecBaseline(): AgentsecBaseline {
  return JSON.parse(readRepoFile(".security/agentsec-exceptions.json")) as AgentsecBaseline;
}

test("agentsec exceptions baseline records 180-day expiring waivers and operator-approved PR governance", () => {
  const baseline = readAgentsecBaseline();

  assert.equal(baseline.governance?.review_window_days, 180);
  assert.match(
    baseline.governance?.approval_policy ?? "",
    /operator-approved pr/i,
    "governance.approval_policy must require an operator-approved PR for additions",
  );
  assert.match(
    baseline.governance?.renewal_policy ?? "",
    /operator-approved pr/i,
    "governance.renewal_policy must require an operator-approved PR for renewals",
  );

  assert.ok(Array.isArray(baseline.exceptions), "exceptions must be an array");
  assert.equal(
    baseline.exceptions.length,
    19,
    "expected 19 confirmed false-positive waivers (1 npm-ignore-scripts + 14 action= + 2 href= + 1 no-packagemanager-pin + 1 unpinned)",
  );

  for (const entry of baseline.exceptions) {
    assert.ok(entry.rule.length > 0, "every waiver must specify a rule");
    assert.ok(entry.location.length > 0, "every waiver must specify a location");
    assert.ok(entry.reason.length > 10, "every waiver must document a clear reason");
    assert.equal(
      entry.review_by,
      "2027-06-04",
      `waiver ${entry.rule} @ ${entry.location} must carry the uniform 180-day review_by date 2027-06-04`,
    );
  }

  const byRule = (rule: string) => baseline.exceptions.filter((e) => e.rule === rule);
  assert.equal(byRule("npm-ignore-scripts/missing-ignore-scripts").length, 1);
  assert.equal(byRule("jsx-href-scheme/href-dynamic-no-scheme-check").length, 16);
  assert.equal(byRule("js-supply-chain/no-packagemanager-pin").length, 1);
  assert.equal(byRule("js-supply-chain/unpinned").length, 1);

  const jsxLocations = new Set(
    byRule("jsx-href-scheme/href-dynamic-no-scheme-check").map((e) => e.location),
  );
  for (const location of SAFE_HREF_LOCATIONS) {
    assert.ok(jsxLocations.has(location), `expected safe-href waiver at ${location}`);
  }
  assert.ok(jsxLocations.has("src/slices/surface/a2ui/components/Button.tsx:105"));
});

function hasUpstreamIssueUrl(reason: string, issueNumber: number): boolean {
  const matches = reason.match(/https:\/\/\S+/g) ?? [];
  return matches.some((raw) => {
    try {
      const parsed = new URL(raw.replace(/[),.;]+$/, ""));
      return (
        parsed.origin === "https://github.com" &&
        parsed.pathname === `/Zard-Lab/ai-agent-security/issues/${issueNumber}`
      );
    } catch {
      return false;
    }
  });
}

test("agentsec false-positive waivers link the filed upstream Zard-Lab/ai-agent-security issue URLs", () => {
  const baseline = readAgentsecBaseline();

  const npmIgnoreWaiver = baseline.exceptions.find(
    (e) => e.rule === "npm-ignore-scripts/missing-ignore-scripts",
  );
  assert.ok(npmIgnoreWaiver, "expected npm-ignore-scripts/missing-ignore-scripts waiver");
  assert.ok(
    hasUpstreamIssueUrl(npmIgnoreWaiver.reason, 2),
    `npm-ignore-scripts waiver reason must link upstream issue #2, got: ${npmIgnoreWaiver.reason}`,
  );

  const actionPropWaivers = baseline.exceptions.filter(
    (e) =>
      e.rule === "jsx-href-scheme/href-dynamic-no-scheme-check" &&
      !SAFE_HREF_LOCATIONS.has(e.location),
  );
  assert.equal(
    actionPropWaivers.length,
    14,
    "expected 14 custom React action= prop waivers under jsx-href-scheme/href-dynamic-no-scheme-check",
  );
  for (const entry of actionPropWaivers) {
    assert.ok(
      hasUpstreamIssueUrl(entry.reason, 1),
      `waiver at ${entry.location} must link upstream issue #1, got: ${entry.reason}`,
    );
  }

  for (const entry of baseline.exceptions) {
    assert.doesNotMatch(
      entry.reason,
      /issue planned on Zard-Lab\/ai-agent-security/i,
      `waiver at ${entry.location} must not retain placeholder 'planned' wording`,
    );
  }
});

test("tutorial documentation includes an npm ci supply-chain note while keeping starter projects minimal", () => {
  const tutorialsIndex = readRepoFile("docs/tutorials/index.md");
  assert.match(
    tutorialsIndex,
    /\bnpm ci\b/,
    "docs/tutorials/index.md must include an npm ci recommendation",
  );
  assert.match(
    tutorialsIndex,
    /supply[- ]chain|lockfile|package-lock\.json/i,
    "docs/tutorials/index.md must explain the supply-chain / lockfile rationale",
  );

  const tutorialsDir = fileURLToPath(new URL("examples/tutorials", ROOT));
  const starters = readdirSync(tutorialsDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(tutorialsDir, entry.name, "starter"))
    .filter((dir) => existsSync(dir));

  assert.equal(starters.length, 20, "expected 20 tutorial starter projects");
  for (const starterDir of starters) {
    assert.ok(
      !existsSync(join(starterDir, ".npmrc")),
      `${starterDir} should stay minimal without an added .npmrc`,
    );
    assert.ok(
      !existsSync(join(starterDir, "pnpm-workspace.yaml")),
      `${starterDir} should stay minimal without an added pnpm-workspace.yaml`,
    );
  }
});
