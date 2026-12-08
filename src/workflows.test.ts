import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const WORKFLOWS_DIR = fileURLToPath(new URL("../.github/workflows", import.meta.url));

function loadWorkflows(): Array<{ file: string; content: string; lines: string[] }> {
  const files = readdirSync(WORKFLOWS_DIR)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .sort();
  assert.ok(files.length > 0, "expected at least one workflow file");
  return files.map((file) => {
    const content = readFileSync(join(WORKFLOWS_DIR, file), "utf8");
    return { file, content, lines: content.split(/\r?\n/) };
  });
}

test("every GitHub Action reference across all workflows is pinned to a 40-char commit SHA with a trailing version comment", () => {
  const pinnedRe = /^\s*(?:-\s+)?uses:\s+([A-Za-z0-9_.-]+\/[A-Za-z0-9_./-]+)@([0-9a-f]{40})\s+#\s*\S+/;
  const anyUsesRe = /^\s*(?:-\s+)?uses:\s+(.+)$/;

  for (const { file, lines } of loadWorkflows()) {
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!anyUsesRe.test(line)) continue;
      // Local actions (./...) are exempted by GitHub Actions SHA pinning.
      if (/^\s*(?:-\s+)?uses:\s+\.\//.test(line)) continue;
      assert.match(
        line,
        pinnedRe,
        `${file}:${i + 1} must pin action to a 40-char SHA with a trailing version comment: ${line.trim()}`,
      );
    }
  }
});

test("claude-code-review workflow pins its plugin marketplace instead of loading a mutable remote ref", () => {
  const content = readFileSync(join(WORKFLOWS_DIR, "claude-code-review.yml"), "utf8");
  assert.doesNotMatch(
    content,
    /plugin_marketplaces:\s*['"]?https?:\/\//,
    "plugin_marketplaces must not reference an unpinned remote git URL",
  );
  assert.match(
    content,
    /git\s+-C\s+"\$marketplace_dir"\s+fetch\b[^\r\n]*\borigin\s+[0-9a-f]{40}\b/,
    "claude-code-review.yml must fetch the plugin marketplace repository by a 40-char commit SHA",
  );
});

test("every actions/checkout step across all workflows sets persist-credentials: false", () => {
  for (const { file, lines } of loadWorkflows()) {
    for (let i = 0; i < lines.length; i++) {
      const match = /^(\s*)(?:-\s+)?uses:\s+actions\/checkout@/.exec(lines[i]);
      if (!match) continue;
      const stepIndent = match[1].length;
      let found = false;
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j];
        if (next.trim() === "" || next.trim().startsWith("#")) continue;
        const indent = next.length - next.trimStart().length;
        if (indent < stepIndent || (indent === stepIndent && /^\s*-\s+/.test(next))) {
          break;
        }
        if (/^\s*persist-credentials:\s*false\b/.test(next)) {
          found = true;
          break;
        }
      }
      assert.ok(
        found,
        `${file}:${i + 1} actions/checkout step must set persist-credentials: false`,
      );
    }
  }
});

test("workflow-level permissions are empty or read-only and every job declares explicit permissions", () => {
  for (const { file, lines } of loadWorkflows()) {
    const topPermIdx = lines.findIndex((l) => /^permissions:\s*/.test(l));
    assert.ok(topPermIdx >= 0, `${file} must declare top-level permissions`);

    const topPermLine = lines[topPermIdx];
    const inlineValue = topPermLine.replace(/^permissions:\s*/, "").replace(/\s*#.*$/, "").trim();
    if (inlineValue !== "") {
      assert.ok(
        inlineValue === "{}" || inlineValue === "read-all",
        `${file}:${topPermIdx + 1} top-level inline permissions must be '{}' or 'read-all', got: ${inlineValue}`,
      );
    } else {
      // Collect indented entries under top-level permissions
      for (let i = topPermIdx + 1; i < lines.length; i++) {
        const line = lines[i];
        if (line.trim() === "" || line.trim().startsWith("#")) continue;
        if (!/^\s+/.test(line)) break;
        assert.doesNotMatch(
          line,
          /:\s*write\b/,
          `${file}:${i + 1} must not grant write permissions at workflow level: ${line.trim()}`,
        );
      }
    }

    // Every job under `jobs:` must declare its own `permissions:` block.
    const jobsIdx = lines.findIndex((l) => /^jobs:\s*$/.test(l));
    assert.ok(jobsIdx >= 0, `${file} must have a jobs: section`);
    for (let i = jobsIdx + 1; i < lines.length; i++) {
      const jobMatch = /^  ([A-Za-z0-9_-]+):\s*(?:#.*)?$/.exec(lines[i]);
      if (!jobMatch) continue;
      const jobName = jobMatch[1];
      let hasJobPermissions = false;
      for (let j = i + 1; j < lines.length; j++) {
        if (/^  [A-Za-z0-9_-]+:\s*(?:#.*)?$/.test(lines[j])) break;
        if (/^    permissions:\s*/.test(lines[j])) {
          hasJobPermissions = true;
          break;
        }
      }
      assert.ok(
        hasJobPermissions,
        `${file} job '${jobName}' must declare explicit job-level permissions`,
      );
    }
  }
});

test("docs deployment installs dependencies with --frozen-lockfile", () => {
  const content = readFileSync(join(WORKFLOWS_DIR, "deploy-docs.yml"), "utf8");
  assert.doesNotMatch(
    content,
    /--no-frozen-lockfile/,
    "deploy-docs.yml must not use --no-frozen-lockfile",
  );
  assert.match(
    content,
    /pnpm install --frozen-lockfile/,
    "deploy-docs.yml must install dependencies with --frozen-lockfile",
  );
});

test("a PR workflow runs actionlint and zizmor across repository workflows", () => {
  const workflows = loadWorkflows();
  const prLinter = workflows.find(
    ({ content }) =>
      /\bpull_request\b/.test(content) &&
      /\bactionlint\b/.test(content) &&
      /\bzizmor\b/.test(content),
  );
  assert.ok(
    prLinter,
    "expected a PR workflow running both actionlint and zizmor in .github/workflows/",
  );
});

function extractJobBlock(lines: string[], jobName: string): string | null {
  const jobsIdx = lines.findIndex((l) => /^jobs:\s*$/.test(l));
  if (jobsIdx < 0) return null;
  const startRe = new RegExp(`^  ${jobName}:\\s*(?:#.*)?$`);
  const startIdx = lines.findIndex((l, idx) => idx > jobsIdx && startRe.test(l));
  if (startIdx < 0) return null;
  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    if (/^  [A-Za-z0-9_-]+:\s*(?:#.*)?$/.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  return lines.slice(startIdx, endIdx).join("\n");
}

test("release workflow removes workflow_dispatch and triggers only on v* tag pushes", () => {
  const content = readFileSync(join(WORKFLOWS_DIR, "release.yml"), "utf8");
  assert.doesNotMatch(
    content,
    /\bworkflow_dispatch\b/,
    "release.yml must not allow workflow_dispatch",
  );
  assert.match(
    content,
    /on:\s*\r?\n\s+push:\s*\r?\n\s+tags:\s*\r?\n\s+-\s*['"]?v\*['"]?/,
    "release.yml must trigger on v* tag pushes",
  );
});

test("release workflow build job is unprivileged, secret-free, frozen-lockfile, and uploads unsigned bundles", () => {
  const content = readFileSync(join(WORKFLOWS_DIR, "release.yml"), "utf8");
  const buildJob = extractJobBlock(content.split(/\r?\n/), "build");
  assert.ok(buildJob, "release.yml must define a 'build' job");

  for (const platform of ["windows-latest", "macos-latest", "ubuntu-22.04"]) {
    assert.ok(
      buildJob.includes(platform),
      `release.yml build matrix must include ${platform}`,
    );
  }
  assert.match(
    buildJob,
    /^    permissions:\s*\r?\n      contents:\s*read\b/m,
    "build job must declare permissions: contents: read",
  );
  assert.doesNotMatch(
    buildJob,
    /:\s*write\b/,
    "build job must not grant any write permissions",
  );
  assert.doesNotMatch(
    buildJob,
    /^    environment:/m,
    "build job must not attach to a GitHub environment",
  );
  assert.doesNotMatch(
    buildJob,
    /\bsecrets\./,
    "build job must not access any secrets",
  );
  assert.doesNotMatch(
    buildJob,
    /--no-frozen-lockfile/,
    "build job must not use --no-frozen-lockfile",
  );
  assert.match(
    buildJob,
    /pnpm install --frozen-lockfile/,
    "build job must install dependencies with --frozen-lockfile",
  );
  assert.match(
    buildJob,
    /uses:\s+actions\/upload-artifact@/,
    "build job must upload unsigned bundles as workflow artifacts",
  );
});

test("release workflow sign-and-release job is gated on environment: release and signs/uploads draft release", () => {
  const content = readFileSync(join(WORKFLOWS_DIR, "release.yml"), "utf8");
  const signJob = extractJobBlock(content.split(/\r?\n/), "sign-and-release");
  assert.ok(signJob, "release.yml must define a 'sign-and-release' job");

  assert.match(
    signJob,
    /^    needs:\s*(?:build|\[\s*build\s*\])\b/m,
    "sign-and-release job must depend on build",
  );
  assert.match(
    signJob,
    /^    runs-on:\s*ubuntu-latest\b/m,
    "sign-and-release job must run on ubuntu-latest",
  );
  assert.match(
    signJob,
    /^    environment:\s*(?:release\b|\r?\n      name:\s*release\b)/m,
    "sign-and-release job must run under environment: release",
  );
  assert.match(
    signJob,
    /^    permissions:\s*\r?\n      contents:\s*write\b/m,
    "sign-and-release job must declare permissions: contents: write",
  );
  assert.match(
    signJob,
    /uses:\s+actions\/download-artifact@/,
    "sign-and-release job must download build artifacts",
  );
  assert.match(
    signJob,
    /TAURI_SIGNING_PRIVATE_KEY:\s*\$\{\{\s*secrets\.TAURI_SIGNING_PRIVATE_KEY\s*\}\}/,
    "sign-and-release job must pass TAURI_SIGNING_PRIVATE_KEY from secrets",
  );
  assert.match(
    signJob,
    /TAURI_SIGNING_PRIVATE_KEY_PASSWORD:\s*\$\{\{\s*secrets\.TAURI_SIGNING_PRIVATE_KEY_PASSWORD\s*\}\}/,
    "sign-and-release job must pass TAURI_SIGNING_PRIVATE_KEY_PASSWORD from secrets",
  );
  assert.match(
    signJob,
    /latest\.json/,
    "sign-and-release job must generate latest.json",
  );
  assert.match(
    signJob,
    /gh release create\b[\s\S]*--draft\b/,
    "sign-and-release job must upload a draft GitHub release",
  );
});

test("RELEASING.md documents environment-gated signing, planned key rotation, and compromise response", () => {
  const releasingPath = fileURLToPath(new URL("../RELEASING.md", import.meta.url));
  const content = readFileSync(releasingPath, "utf8");

  assert.doesNotMatch(
    content,
    /Manual Workflow Dispatch|workflow_dispatch/i,
    "RELEASING.md must not instruct manual workflow_dispatch releases",
  );
  assert.match(
    content,
    /--env\s+release\b/,
    "RELEASING.md must document storing signing secrets in the 'release' GitHub Environment",
  );
  assert.match(
    content,
    /Planned Signing-Key Rotation/i,
    "RELEASING.md must include a planned signing-key rotation runbook",
  );
  assert.match(
    content,
    /bridge release/i,
    "planned key rotation runbook must explain the bridge release signed with the old key",
  );
  assert.match(
    content,
    /Key Compromise Response/i,
    "RELEASING.md must include a key compromise-response runbook",
  );
  assert.match(
    content,
    /manual reinstall/i,
    "compromise-response runbook must document manual reinstall for existing installations",
  );
});

test("weekly security workflow runs cargo deny across all six Cargo manifests, pnpm audit, agentsec with baseline/exclusions, and rolling issue reporting", () => {
  const content = readFileSync(join(WORKFLOWS_DIR, "security-weekly.yml"), "utf8");

  assert.match(content, /\bschedule:\s*$/m, "security-weekly.yml must have a schedule trigger");
  assert.match(content, /\bcron:\s*['"][^'"]+['"]/, "security-weekly.yml must define a weekly cron schedule");

  const expectedManifests = [
    "src-tauri/Cargo.toml",
    "src-tauri/sidecars/bridge-post/Cargo.toml",
    "src-tauri/sidecars/codex-notify/Cargo.toml",
    "src-tauri/sidecars/pig-bridge/Cargo.toml",
    "src-tauri/sidecars/relay/Cargo.toml",
    "tools/record-replay/Cargo.toml",
  ];
  for (const manifest of expectedManifests) {
    assert.ok(
      content.includes(manifest),
      `security-weekly.yml must run cargo deny on ${manifest}`,
    );
  }
  assert.match(content, /deny\.toml/, "security-weekly.yml must use deny.toml");
  assert.match(content, /advisories\s+bans\s+sources/, "security-weekly.yml must check advisories, bans, and sources");

  assert.match(content, /\bpnpm audit\b/, "security-weekly.yml must run pnpm audit");
  assert.match(content, /2027-06-04/, "security-weekly.yml must enforce the 2027-06-04 accepted-advisory expiry");

  assert.match(
    content,
    /Zard-Lab\/ai-agent-security@[0-9a-f]{40}/,
    "security-weekly.yml must run the SHA-pinned agentsec action",
  );
  assert.match(
    content,
    /baseline:\s*\.security\/agentsec-exceptions\.json/,
    "security-weekly.yml must pass .security/agentsec-exceptions.json as the agentsec baseline",
  );
  assert.match(
    content,
    /exclude:[\s\S]*examples\/tutorials/,
    "security-weekly.yml must exclude examples/tutorials from agentsec",
  );

  assert.match(
    content,
    /issues:\s*write/,
    "security-weekly.yml must declare issues: write on its rolling-issue reporting job",
  );
  assert.match(
    content,
    /weekly-security-scan/,
    "security-weekly.yml must track a single rolling GitHub issue marker",
  );
  assert.doesNotMatch(
    content,
    /--search\b/,
    "security-weekly.yml must not rely on tokenized GitHub --search queries to locate the rolling issue",
  );
  assert.match(
    content,
    /contains\("<!-- weekly-security-scan -->"\)/,
    "security-weekly.yml must verify the exact HTML marker in the issue body before editing",
  );
});

test("weekly security workflow runs OpenSSF Scorecard and uploads advisory SARIF to GitHub Security", () => {
  const content = readFileSync(join(WORKFLOWS_DIR, "security-weekly.yml"), "utf8");

  assert.match(
    content,
    /ossf\/scorecard-action@[0-9a-f]{40}/,
    "security-weekly.yml must run the SHA-pinned OpenSSF Scorecard action",
  );
  assert.match(
    content,
    /github\/codeql-action\/upload-sarif@[0-9a-f]{40}/,
    "security-weekly.yml must upload Scorecard SARIF via SHA-pinned codeql-action/upload-sarif",
  );
  assert.match(
    content,
    /security-events:\s*write/,
    "security-weekly.yml Scorecard job must declare security-events: write",
  );
  assert.match(
    content,
    /results_format:\s*sarif/,
    "security-weekly.yml Scorecard step must emit SARIF",
  );
});
