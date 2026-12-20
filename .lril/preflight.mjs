// The repo preflight the lril-sdlc Archon pack runs before an implementer starts on a
// ticket (lril-implement and lril-implement-spec). It stops a run that needs the
// Antigravity CLI (agy) when agy is not signed in, before any agent spends on it.
//
// The pack runs it with node in the run's worktree, the ticket's text in the file
// LRIL_TICKET_FILE names and its reference in LRIL_TICKET_REF. Exit 0 lets the ticket
// go on; any other exit fails the run with what this printed.
//
// A ticket needs agy when its text says `agy` or `Antigravity` (which covers pane names
// such as `agy-planner`), or names a tutorial whose page lists the Antigravity CLI as a
// prerequisite, by linking to the installation guide's Antigravity CLI section.
//
// The sign-in check is `agy usage --json` (agy 1.5.22 and later), the same check the
// Archon agy provider plugin makes: it answers only for a signed-in account and sends
// no model request. It never starts a login. An agy without the `usage` command cannot
// be checked this way, so the ticket goes on with a warning.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** Words in a ticket that mean it drives agy. */
const AGY_WORDS = /\bagy\b|antigravity/i;

/** A tutorial page that lists the Antigravity CLI as a prerequisite links here. */
const AGY_PREREQUISITE = "/guide/installation#antigravity-cli";

/** `agy usage` took 14 s on a signed-in machine on 2026-12-20; the pack stops this script at 120 s. */
export const USAGE_TIMEOUT_MS = 60_000;

export const NOT_SIGNED_IN =
  'agy is not signed in: run `agy login`, check with `agy -p "hi"`, then relaunch with --supersedes';

/** The slugs of the tutorials whose pages need agy, such as `polyglot-trio`. */
export function agyTutorials(repo) {
  const root = join(repo, "docs", "tutorials");
  if (!existsSync(root)) return [];
  const slugs = [];
  for (const group of readdirSync(root, { withFileTypes: true })) {
    if (!group.isDirectory()) continue;
    for (const page of readdirSync(join(root, group.name), { withFileTypes: true })) {
      const file = join(root, group.name, page.name, "index.md");
      if (page.isDirectory() && existsSync(file) && readFileSync(file, "utf8").includes(AGY_PREREQUISITE)) {
        slugs.push(page.name);
      }
    }
  }
  return slugs;
}

/** Why the ticket needs agy, or undefined when it does not. */
export function agyReason(text, tutorials) {
  const word = text.match(AGY_WORDS);
  if (word) return `the ticket mentions "${word[0]}"`;
  const tutorial = tutorials.find((slug) => new RegExp(`(^|[^\\w-])${slug.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^\\w-])`).test(text));
  return tutorial === undefined ? undefined : `the ticket names the ${tutorial} tutorial, which uses agy`;
}

/** The JSON report in `agy usage --json` output: the whole text, or its last line. */
function parseReport(stdout) {
  const trimmed = stdout.trim();
  for (const candidate of [trimmed, trimmed.split(/\r?\n/).at(-1) ?? ""]) {
    try {
      const report = JSON.parse(candidate);
      if (report !== null && typeof report === "object" && typeof report.status === "string") return report;
    } catch {
      // Not JSON: try the next candidate.
    }
  }
  return undefined;
}

/**
 * Read one `agy usage --json` run: `ok` (signed in), `missing` (agy could not be started),
 * `unsupported` (an agy older than the `usage` command), or `failed` with agy's own reason
 * when it gave one.
 */
export function readUsage({ code, stdout, timedOut, spawnError }) {
  if (spawnError) return { state: "missing", evidence: `agy could not be started (${spawnError})` };
  if (timedOut) return { state: "failed", evidence: `agy usage did not answer in ${USAGE_TIMEOUT_MS / 1000} s` };
  const report = parseReport(stdout);
  if (report === undefined) {
    // Exit code 2 without JSON is agy's flag parser refusing the command: an older agy.
    return code === 2 ? { state: "unsupported" } : { state: "failed", evidence: `agy usage exited with code ${code}` };
  }
  if (report.status === "SUCCESS" && Array.isArray(report.command?.data?.groups)) return { state: "ok" };
  const error = typeof report.error === "string" ? report.error.trim() : "";
  return { state: "failed", evidence: error || `agy usage reported status ${report.status}` };
}

/** The agy to run: AGY_BIN_PATH, else `agy` on PATH, else agy's default Windows install. */
function agyBinary() {
  const pinned = process.env.AGY_BIN_PATH?.trim();
  if (pinned) return pinned;
  const installed = process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "agy", "bin", "agy.exe");
  const onPath = spawnSync(process.platform === "win32" ? "where" : "which", ["agy"], { stdio: "ignore" }).status === 0;
  return !onPath && installed && existsSync(installed) ? installed : "agy";
}

/** Stop `child` and whatever it started. */
function stopTree(child) {
  if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  else child.kill("SIGKILL");
}

/**
 * Run `agy usage --json` with no input, to its end or to the limit. Resolves on the
 * process's exit, not on its streams closing, so a helper agy left running cannot hold it.
 */
function runUsage() {
  return new Promise((done) => {
    let stdout = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout?.destroy();
      child.stderr?.destroy();
      done({ stdout, ...result });
    };
    const child = spawn(agyBinary(), ["usage", "--json"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.resume();
    child.on("error", (error) => finish({ code: 1, timedOut: false, spawnError: error.code ?? error.message }));
    child.on("exit", (code) => finish({ code: code ?? 1, timedOut: false }));
    const timer = setTimeout(() => {
      stopTree(child);
      finish({ code: 1, timedOut: true });
    }, USAGE_TIMEOUT_MS);
  });
}

async function main() {
  const ticketFile = process.env.LRIL_TICKET_FILE;
  if (!ticketFile) {
    console.error("LRIL_TICKET_FILE is not set; the lril-sdlc pack sets it to the fetched ticket.");
    process.exitCode = 1;
    return;
  }
  const ref = process.env.LRIL_TICKET_REF || "this ticket";
  const repo = resolve(import.meta.dirname, "..");
  const reason = agyReason(readFileSync(ticketFile, "utf8"), agyTutorials(repo));
  if (reason === undefined) {
    console.log(`${ref} does not need agy.`);
    return;
  }
  const usage = readUsage(await runUsage());
  if (usage.state === "ok") {
    console.log(`${ref} needs agy (${reason}), and agy is signed in.`);
    return;
  }
  if (usage.state === "missing") {
    console.error(`${usage.evidence}: install the Antigravity CLI or set AGY_BIN_PATH, then relaunch with --supersedes (${ref} needs agy because ${reason})`);
    process.exitCode = 1;
    return;
  }
  if (usage.state === "unsupported") {
    console.log(`${ref} needs agy (${reason}), but this agy has no \`usage\` command (agy 1.5.22 and later), so its sign-in is not checked.`);
    return;
  }
  console.error(`${NOT_SIGNED_IN} (${ref} needs agy because ${reason}; ${usage.evidence})`);
  process.exitCode = 1;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
