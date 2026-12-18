# Quay 2 — Release & Auto-Update Guide

This document outlines the end-to-end process for packaging, cryptographically signing, publishing, and auto-updating Quay across Windows, macOS, and Linux.

---

## Architecture Overview

Quay 2 uses **Tauri v2's native updater** coupled with GitHub Releases:
* **CI/CD Pipeline**: `.github/workflows/release.yml` runs in two isolated stages triggered only by `v*` tag pushes:
  1. An unprivileged `build` matrix (`windows-latest`, `macos-latest`, `ubuntu-22.04`) with `contents: read`, no environment, no secrets, and `--frozen-lockfile`, uploading unsigned bundles as workflow artifacts.
  2. A reviewer-gated `sign-and-release` job (`ubuntu-latest`) bound to the `release` GitHub Environment with `contents: write`, which waits for maintainer approval, downloads the unsigned bundles, signs the updater artifacts with `TAURI_SIGNING_PRIVATE_KEY`, generates `latest.json`, and creates the draft GitHub Release.
* **Cryptographic Verification**: Release artifacts are signed using Minisign Ed25519 keys. The client verifies signatures before applying any update.
* **Auto-Update Delivery**: An automated `latest.json` manifest is produced during release. Installed Quay clients discover updates in the background or on-demand, prompting the user for approval before downloading, installing, and restarting.

---

## 1. One-Time Setup: Signing Key and GitHub Secrets

Update bundles are signed with a Minisign key pair. The public key is committed in `src-tauri/tauri.conf.json` as `plugins.updater.pubkey`, and an installed Quay accepts only updates signed by the matching private key. The private key and its password never go in the repository. They are kept by the maintainer and stored as environment secrets in the **`release`** GitHub Environment (never as repository-level secrets), protected by a `v*` tag-only deployment rule and a required reviewer.

The secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` are already set in the `release` environment. Repeat these steps only to set up a new key pair (or follow [Section 4](#4-signing-key-runbooks) for rotation or compromise):

1. Generate the key pair outside the repository, and choose a password when asked:
   ```powershell
   pnpm tauri signer generate -w "$env:USERPROFILE\.tauri\quay2-updater.key"
   ```
   This writes the private key to `quay2-updater.key` and the public key to `quay2-updater.key.pub`.
2. Store the private key and its password in a password manager. Without them, no further update can be signed for installed copies.
3. Add both as `release` environment secrets. The second command prompts for the password:
   ```powershell
   Get-Content "$env:USERPROFILE\.tauri\quay2-updater.key" -Raw | gh secret set TAURI_SIGNING_PRIVATE_KEY --env release
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release
   ```
4. Copy the contents of `quay2-updater.key.pub` into `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`, and commit it.

> [!WARNING]
> An installed copy checks updates against the public key it was built with. Once a release has shipped with a public key, the release that switches to a new key must still be signed with the old private key.
>
> The key pair that appeared in this file before v0.2.0 is retired. It was published in the repository, and no release was ever signed with it.

---

## 2. Release Steps

### Step 1: Version Bumping
Synchronize the new version number (e.g., `0.2.0`) across project metadata files:

1. `package.json`:
   ```json
   "version": "0.2.0"
   ```
2. `src-tauri/tauri.conf.json`:
   ```json
   "version": "0.2.0"
   ```
3. `src-tauri/Cargo.toml`:
   ```toml
   [package]
   version = "0.2.0"
   ```
4. `src/slices/updater/updaterService.ts`:
   ```ts
   export const APP_CURRENT_VERSION = "0.2.0";
   ```

### Step 2: Commit & Tag

Commit the version bump and push the git release tag (releases are triggered exclusively by pushing a `v*` tag):

```powershell
# 1. Commit version bumps
git add -A
git commit -m "chore(release): bump version to v0.2.0"
git push origin master

# 2. Tag and push release
git tag v0.2.0
git push origin v0.2.0
```

---

### Step 3: Automated CI Build, Approval & Draft Release

The workflow `.github/workflows/release.yml` runs in two jobs:
1. **`build` (unprivileged, no secrets):** Checks out code with `persist-credentials: false`, installs Node 20, pnpm (`--frozen-lockfile`), Rust stable, and platform libraries, builds unsigned distributable bundles for:
   * **Windows**: `Quay_0.2.0_x64-setup.exe` (NSIS) and `Quay_0.2.0_x64_en-US.msi`
   * **macOS** (Apple silicon): `Quay_0.2.0_aarch64.dmg` and `Quay_aarch64.app.tar.gz`
   * **Linux**: `Quay_0.2.0_amd64.AppImage`, `Quay_0.2.0_amd64.deb` and `Quay-0.2.0-1.x86_64.rpm`
   and uploads them as workflow artifacts.
2. **Maintainer approval gate:** The `sign-and-release` job pauses on the `release` GitHub Environment until a required reviewer approves the deployment. Review the `build` job logs and tag commit before approving.
3. **`sign-and-release` (`ubuntu-latest`, `environment: release`):** Downloads the unsigned bundles, signs each updater bundle (a `.sig` beside each) using `TAURI_SIGNING_PRIVATE_KEY`, generates `latest.json` via `scripts/release/generate-latest-json.mjs`, and creates a **draft** GitHub Release under **[Releases](https://github.com/seanrobertwright/Quay-2/releases)** with all binaries attached.

A draft is not published. Only people with write access to the repository see it, and installed copies don't update to it: the updater reads `releases/latest/download/latest.json`, and GitHub's latest release is never a draft. The draft waits for the steps below.

### Step 4: Check the Tutorials, Then Publish

Tutorial screenshots are taken by hand, so a release only touches the tutorials whose screens it changes. The first check does not depend on what pull request authors wrote: it recaptures one tutorial against the draft and compares each shot with the committed one.

1. **Recapture first-swarm against the draft and read its changed-shot report (required).** First-swarm is the one tutorial with a capture manifest, and its stills show the Projects panel, the terminals and the rail that most other stills share. Run it on the capture machine `scripts/capture/README.md` pins (*The capture machine*: display scaling at 300% on a 3840 × 2160 screen, the dark app theme, Cascadia Code); the script checks each and stops, naming what is off. Get its three inputs in a PowerShell window:

   * **The draft's Quay, unpacked, never installed.** Installing it replaces the Quay you work in, and closing that Quay ends every session in it. `msiexec /a` unpacks the MSI into a folder instead:

     ```powershell
     $draft = Join-Path $env:TEMP "quay-draft-$(New-Guid)"
     gh release download v0.2.0 -p '*.msi' -D $draft
     $msi = (Get-ChildItem $draft -Filter *.msi).FullName
     Start-Process msiexec -ArgumentList '/a', "`"$msi`"", '/qn', "TARGETDIR=`"$draft\unpacked`"" -Wait
     $exe = "$draft\unpacked\PFiles\Quay\tauri-app.exe"
     ```

   * **The `quay-record-replay` tool**, built with cargo. Inside a Quay terminal, clear Quay's `QUAY_*`, `GIT_CONFIG_*` and `GIT_EDITOR` variables first, or git-dependent steps can hang:

     ```powershell
     Get-ChildItem env: | Where-Object Name -match '^(QUAY_|GIT_CONFIG_|GIT_EDITOR$)' | ForEach-Object { Remove-Item "env:$($_.Name)" }
     cargo build --release --locked --manifest-path tools/record-replay/Cargo.toml
     ```

   * **A free debugging port.** The capture uses 9333 unless `--port` names another, and stops if anything already listens on it. No output from this means the port is free:

     ```powershell
     Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort 9333 -State Listen -ErrorAction SilentlyContinue
     ```

   Then run the capture and open the report it prints:

   ```powershell
   pnpm docs:capture first-swarm --exe $exe
   ```

   It exits 0 once every shot, the report and the sidecar are written, whether or not any shot changed; 1 when the capture fails; 2 on a bad argument. The report is `capture-reports/<version>/index.html`, named after the draft's version. The script stops the Quay it launched by its process id; never stop a Quay by its name, since the Quay you work in has the same name.

   * **No shot changed:** go on to the next step.
   * **Any shot changed or new:** the release stops here. A changed shot means the draft's screens no longer match the committed stills, here and in every tutorial whose stills show the same part of Quay. Do a screenshot pass in items 2 and 3, or file a retake issue that lists the changed shots, and publish only once the maintainer accepts that issue. The report's changes image marks what moved.
   * **The capture fails (exit 1):** the release stops, as in *When a tutorial no longer works on the draft* below. The error says what failed, such as a machine setting that is off or a replay that did not reach its step's marker, and the fixture folder it printed is kept for a look.

   The capture writes its new stills beside the tutorial's page and a new `examples/tutorials/first-swarm/sidecar.json`. Commit them only on the screenshot pass's branch; otherwise discard them with `git restore docs/tutorials/swarm/first-swarm examples/tutorials/first-swarm`.
2. **Find the tutorials the release changes.** Start from the tutorials whose stills show what the first-swarm report found changed. Add the pull requests since the last release whose description says they change what a tutorial screenshot shows (the PR template asks), and the tutorials that use a feature the release notes name. Write the release notes in the draft first, so that list is known.
3. **Walk through those tutorials on the draft.** Use the draft's Quay unpacked in item 1; never install it. Follow each listed tutorial's page, and retake any screenshot that no longer matches, as `scripts/capture/README.md` describes: save each under its still's name, then run `pnpm docs:shots <slug> <folder>`. A tutorial with recordings and a capture manifest, `tools/record-replay/recordings/<slug>/capture.json`, can be recaptured with `pnpm docs:capture` instead. Commit the new stills on a branch, not on `master`: a push to `master` that touches `docs/` or `examples/` deploys the docs, and the docs wait for the release. An agent that checks the draft drives it over CDP: launch the draft's Quay with `QUAY_WEBVIEW_DEBUG_PORT=0` and a fresh `WEBVIEW2_USER_DATA_FOLDER`, and read the port from `DevToolsActivePort` in that folder, as `scripts/capture/README.md` describes under *Driving a built Quay*. There is no need to build Quay locally with a debugging port in its config.
4. **Publish the release.** Open the draft under Releases and publish it. Installed copies now see the update.
5. **Deploy the docs.** Check that `pnpm docs:build` passes on the branch with the new stills, then merge it into `master`, with any tutorial fix. The **Deploy Documentation to GitHub Pages** workflow deploys the site from that push.

#### When a tutorial no longer works on the draft

A tutorial that no longer works holds the release. The draft stays unpublished until the app or the tutorial is fixed.

* **The app is at fault.** Fix it on `master`, then replace the draft. Because the repository's `v*` tag ruleset blocks tag deletion and force-updates on `origin`, delete the draft release without deleting its tag, bump the patch version (for example `0.2.0` -> `0.2.1`) via Step 1, and push the new tag:

  ```powershell
  gh release delete v0.2.0 --yes
  git fetch origin
  # Bump the patch version on master (Step 1), then tag and push the new version:
  git tag v0.2.1 origin/master
  git push origin v0.2.1
  ```

  If reusing the original tag is strictly required, a repository administrator must temporarily bypass the `v*` tag ruleset before deleting and re-pushing it. The workflow builds a new draft. Run item 1's first-swarm recapture against it and walk through the listed tutorials again, since the fix can change what a screenshot shows.
* **The tutorial is at fault.** Fix its page on a branch. The fix merges when the release is published.

---

## 3. How Quay Auto-Updates

Installed Quay clients stay up to date through an opt-in user flow:

### 1. Update Detection
* **Background Startup Check**: 3.5 seconds after Quay launches, it quietly checks `latest.json` (and the GitHub Releases API as fallback).
* **Manual Check**:
  * **Project panel**: Click **Check for updates** in the Project panel's **Quay · every project** group. `Ctrl+Shift+B u` (tmux sequence) opens the panel with it focused.
  * **Command Palette**: Press `Ctrl+Shift+P` and type `Preferences: Check for updates...`.

### 2. User Consent Modal
When a new version is detected, Quay displays the **Quay Software Update** dialog with:
* Current version vs. New version badge
* Release date
* Full Markdown release notes & changelog
* Two options:
  * **Update & Restart**: Downloads the signed updater payload with a live progress bar, validates cryptographic integrity, unpacks the update, and relaunches Quay seamlessly.
  * **Remind Me Later**: Dismisses the modal without modifying the current installation.

---

## 4. Signing-Key Runbooks

Because Tauri's updater embeds a single public key (`plugins.updater.pubkey` in `src-tauri/tauri.conf.json`) into each installed binary, how you replace the key depends on whether the old private key is still trusted.

### 4.1 Planned Signing-Key Rotation (Bridge Release)

Use this procedure when rotating the updater signing key on a schedule or before retiring an older key while the **old private key is still trusted**. A **bridge release** lets existing installations transition to the new key automatically without a manual reinstall.

1. **Generate the new key pair** outside the repository and store the private key and password in your password manager:
   ```powershell
   pnpm tauri signer generate -w "$env:USERPROFILE\.tauri\quay2-updater-new.key"
   ```
   Do **not** update the GitHub Environment secrets yet.
2. **Commit the new public key in a bridge release PR:**
   - Replace `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` with the contents of `quay2-updater-new.key.pub`.
   - Bump the version (for example, `v0.12.0`) and merge to `master`.
3. **Ship the bridge release signed with the old key:**
   - Push the `v0.12.0` tag while `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` in the `release` environment still hold the **old** key.
   - Approve the `release` environment deployment and publish the release.
   - Existing installations verify this bridge release against the old public key, install it, and now trust the **new** public key for all future updates.
   - Note in the release notes that this version is a key-rotation bridge release and recommend updating before the next release.
4. **Wait for user adoption**, then swap the `release` environment secrets to the new private key:
   ```powershell
   Get-Content "$env:USERPROFILE\.tauri\quay2-updater-new.key" -Raw | gh secret set TAURI_SIGNING_PRIVATE_KEY --env release
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release
   ```
5. **Ship the next release signed with the new key** (`v0.13.0`) and verify that a machine running the bridge release (`v0.12.0`) auto-updates cleanly.
   - Any installation that skipped the bridge release will fail signature verification on `v0.13.0` and will need to install `v0.13.0` manually from GitHub Releases.
6. **Retire the old private key** once the new key is confirmed working (archive or securely destroy it per your backup policy).

### 4.2 Key Compromise Response (Manual Reinstall)

Use this procedure immediately if `TAURI_SIGNING_PRIVATE_KEY` (or its password) is leaked, suspected compromised, or used to sign unauthorized artifacts. **Do not ship a bridge release with a compromised key** — existing installations must be cut over via a **manual reinstall**.

1. **Contain immediately:**
   - Delete `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` from the `release` GitHub Environment so no further workflow can sign with the compromised key:
     ```powershell
     gh secret delete TAURI_SIGNING_PRIVATE_KEY --env release
     gh secret delete TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release
     ```
   - Audit GitHub Actions runs, `v*` tags, and published GitHub Releases to confirm whether any unauthorized release or modified `latest.json` was published. If an unauthorized release exists, remove or yank its assets immediately.
2. **Generate a fresh key pair** on a known-clean machine and store it in your password manager:
   ```powershell
   pnpm tauri signer generate -w "$env:USERPROFILE\.tauri\quay2-updater-recovery.key"
   ```
3. **Commit the new public key and configure the `release` environment:**
   - Replace `plugins.updater.pubkey` in `src-tauri/tauri.conf.json` with `quay2-updater-recovery.key.pub`, bump the version, and merge to `master`.
   - Set the new secrets in the `release` environment:
     ```powershell
     Get-Content "$env:USERPROFILE\.tauri\quay2-updater-recovery.key" -Raw | gh secret set TAURI_SIGNING_PRIVATE_KEY --env release
     gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --env release
     ```
4. **Build, approve, and publish the clean recovery release:**
   - Tag the fixed commit (`vX.Y.Z`), push the tag, review the `build` job logs, approve the `release` environment deployment, verify the draft release assets and signatures, and publish.
5. **Notify users and require a manual reinstall:**
   - Publish a GitHub Security Advisory (and a `Security` section in the recovery release notes, per `SECURITY.md`) stating that the previous signing key was revoked.
   - Explain clearly that **in-app auto-update cannot verify the recovery release** against the revoked public key, so every existing user must perform a **manual reinstall** by downloading the official installer directly from the GitHub Releases page (and verifying the release tag/assets).
   - Once users install the recovery release manually, automatic signed updates resume under the new key.
