import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildUpdaterManifest } from "../scripts/release/generate-latest-json.mjs";

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "quay-release-manifest-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function seedSignedBundles(dir: string, version = "0.12.0"): void {
  const signedFiles = [
    `Quay_${version}_x64_en-US.msi`,
    `Quay_${version}_x64-setup.exe`,
    `Quay_aarch64.app.tar.gz`,
    `Quay_${version}_amd64.AppImage`,
    `Quay_${version}_amd64.deb`,
    `Quay-${version}-1.x86_64.rpm`,
  ];
  for (const name of signedFiles) {
    writeFileSync(join(dir, name), `binary:${name}`, "utf8");
    writeFileSync(join(dir, `${name}.sig`), `sig-for-${name}\n`, "utf8");
  }
  // macOS DMG is a release asset, not an updater bundle (no .sig)
  writeFileSync(join(dir, `Quay_${version}_aarch64.dmg`), "dmg-bytes", "utf8");
}

test("buildUpdaterManifest maps all signed platform bundles into Tauri v2 latest.json format", () => {
  withTempDir((dir) => {
    seedSignedBundles(dir, "0.12.0");

    const manifest = buildUpdaterManifest({
      tag: "v0.12.0",
      repo: "seanrobertwright/Quay-2",
      notes: "Release notes body",
      pubDate: "2026-12-07T12:00:00.000Z",
      bundlesDir: dir,
    });

    assert.equal(manifest.version, "0.12.0");
    assert.equal(manifest.notes, "Release notes body");
    assert.equal(manifest.pub_date, "2026-12-07T12:00:00.000Z");

    const base = "https://github.com/seanrobertwright/Quay-2/releases/download/v0.12.0";
    assert.deepEqual(manifest.platforms, {
      "linux-x86_64": {
        signature: "sig-for-Quay_0.12.0_amd64.AppImage",
        url: `${base}/Quay_0.12.0_amd64.AppImage`,
      },
      "linux-x86_64-appimage": {
        signature: "sig-for-Quay_0.12.0_amd64.AppImage",
        url: `${base}/Quay_0.12.0_amd64.AppImage`,
      },
      "linux-x86_64-deb": {
        signature: "sig-for-Quay_0.12.0_amd64.deb",
        url: `${base}/Quay_0.12.0_amd64.deb`,
      },
      "linux-x86_64-rpm": {
        signature: "sig-for-Quay-0.12.0-1.x86_64.rpm",
        url: `${base}/Quay-0.12.0-1.x86_64.rpm`,
      },
      "windows-x86_64": {
        signature: "sig-for-Quay_0.12.0_x64_en-US.msi",
        url: `${base}/Quay_0.12.0_x64_en-US.msi`,
      },
      "windows-x86_64-msi": {
        signature: "sig-for-Quay_0.12.0_x64_en-US.msi",
        url: `${base}/Quay_0.12.0_x64_en-US.msi`,
      },
      "windows-x86_64-nsis": {
        signature: "sig-for-Quay_0.12.0_x64-setup.exe",
        url: `${base}/Quay_0.12.0_x64-setup.exe`,
      },
      "darwin-aarch64": {
        signature: "sig-for-Quay_aarch64.app.tar.gz",
        url: `${base}/Quay_aarch64.app.tar.gz`,
      },
      "darwin-aarch64-app": {
        signature: "sig-for-Quay_aarch64.app.tar.gz",
        url: `${base}/Quay_aarch64.app.tar.gz`,
      },
    });
  });
});

test("buildUpdaterManifest fails closed when a required signature file is missing or empty", () => {
  withTempDir((dir) => {
    seedSignedBundles(dir, "0.12.0");
    writeFileSync(join(dir, "Quay_0.12.0_x64-setup.exe.sig"), "   \n", "utf8");

    assert.throws(
      () =>
        buildUpdaterManifest({
          tag: "v0.12.0",
          repo: "seanrobertwright/Quay-2",
          notes: "Release notes body",
          pubDate: "2026-12-07T12:00:00.000Z",
          bundlesDir: dir,
        }),
      /signature/i,
    );
  });
});
