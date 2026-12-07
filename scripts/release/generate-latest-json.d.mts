export interface UpdaterPlatformEntry {
  signature: string;
  url: string;
}

export interface UpdaterManifest {
  version: string;
  notes: string;
  pub_date: string;
  platforms: Record<string, UpdaterPlatformEntry>;
}

export interface BuildUpdaterManifestOptions {
  tag: string;
  repo: string;
  notes?: string;
  pubDate?: string;
  bundlesDir: string;
}

export function buildUpdaterManifest(options: BuildUpdaterManifestOptions): UpdaterManifest;
