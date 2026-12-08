import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const PLATFORM_RULES = [
  {
    keys: ["linux-x86_64", "linux-x86_64-appimage"],
    match: (name) => name.endsWith(".AppImage"),
    label: "Linux AppImage",
  },
  {
    keys: ["linux-x86_64-deb"],
    match: (name) => name.endsWith(".deb"),
    label: "Linux .deb",
  },
  {
    keys: ["linux-x86_64-rpm"],
    match: (name) => name.endsWith(".rpm"),
    label: "Linux .rpm",
  },
  {
    keys: ["windows-x86_64", "windows-x86_64-msi"],
    match: (name) => name.endsWith(".msi"),
    label: "Windows .msi",
  },
  {
    keys: ["windows-x86_64-nsis"],
    match: (name) => name.endsWith("-setup.exe"),
    label: "Windows NSIS installer",
  },
  {
    keys: ["darwin-aarch64", "darwin-aarch64-app"],
    match: (name) => name.endsWith(".app.tar.gz"),
    label: "macOS .app.tar.gz",
  },
];

export function buildUpdaterManifest({ tag, repo, notes, pubDate, bundlesDir }) {
  if (!tag || typeof tag !== "string") {
    throw new Error("tag is required");
  }
  if (!repo || typeof repo !== "string") {
    throw new Error("repo is required");
  }

  const version = tag.replace(/^v/i, "");
  const entries = readdirSync(bundlesDir).sort();
  const baseUrl = `https://github.com/${repo}/releases/download/${encodeURIComponent(tag)}`;
  const platforms = {};

  for (const rule of PLATFORM_RULES) {
    const matches = entries.filter((name) => !name.endsWith(".sig") && rule.match(name));
    if (matches.length !== 1) {
      throw new Error(
        `Expected exactly 1 ${rule.label} bundle in ${bundlesDir}, found ${matches.length}: ${matches.join(", ")}`,
      );
    }
    const filename = matches[0];
    const sigPath = join(bundlesDir, `${filename}.sig`);
    let signature;
    try {
      signature = readFileSync(sigPath, "utf8").trim();
    } catch (err) {
      throw new Error(`Missing signature file for ${filename}: ${sigPath}`, { cause: err });
    }
    if (!signature) {
      throw new Error(`Empty signature file for ${filename}: ${sigPath}`);
    }

    const entry = {
      signature,
      url: `${baseUrl}/${encodeURIComponent(filename)}`,
    };
    for (const key of rule.keys) {
      platforms[key] = { ...entry };
    }
  }

  return {
    version,
    notes: notes ?? "",
    pub_date: pubDate ?? new Date().toISOString(),
    platforms,
  };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!flag?.startsWith("--") || value === undefined) {
      throw new Error(`Invalid argument pair near ${flag ?? "<end>"}`);
    }
    opts[flag.slice(2)] = value;
  }
  return opts;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  const notes = args["notes-file"] ? readFileSync(args["notes-file"], "utf8") : (args.notes ?? "");
  const manifest = buildUpdaterManifest({
    tag: args.tag,
    repo: args.repo,
    notes,
    pubDate: args["pub-date"],
    bundlesDir: args.dir,
  });
  const outPath = args.out ?? join(args.dir, "latest.json");
  writeFileSync(outPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
}
