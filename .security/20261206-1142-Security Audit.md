# Security Audit — Quay2

> 🟠 **Needs work before shipping — serious issues to fix first.**
>
> Gate (fail on ≥ high): **❌ FAIL** · 91 finding(s): 24 high, 25 medium, 42 low

| | |
|---|---|
| **Target** | `Quay2` |
| **Date** | 2026-12-06 11:42 (UTC-0500) |
| **agentsec** | 0.24.0 |
| **Checklist registry** | v0.24.0 (sha256 48f7ba413916), released 2026-12-04, 2 days old |
| **Stack features** | frontend, javascript, rust, typescript |
| **Mode** | guards + installed scanners, network tier0 (offline) |
| **Checks run / N/A** | 117 run · 426 skipped as not applicable |
| **Duration** | 42.6s |

## Contents

- [Summary](#summary)
- [Fix these first](#fix-these-first)
- [Findings by area](#findings-by-area)
- [Findings](#findings)
- [AI / LLM layer](#ai--llm-layer)
- [Checklist coverage](#checklist-coverage)
- [Scanner coverage](#scanner-coverage)
- [Analyst review](#analyst-review)
- [Reproduce](#reproduce)

## Summary

| Severity | Count | |
|---|---:|---|
| 🔴 Critical | 0 |  |
| 🟠 High | 24 | █████ |
| 🟡 Medium | 25 | █████ |
| 🔵 Low | 42 | █████████ |
| ⚪ Info | 0 |  |
| **Total** | **91** | |

_No previous audit in this folder to compare against._

## Fix these first

| ID | Severity | Issue | Where | Standards |
|---|---|---|---|---|
| [H-01](#h-01) | 🟠 high | GitHub Actions not pinned to commit SHAs (3 steps) | [`.github/workflows/checks.yml:24`](<../.github/workflows/checks.yml#L24>) | OWASP:A08, OWASP-LLM:LLM03 |
| [H-02](#h-02) | 🟠 high | GitHub Actions not pinned to commit SHAs (5 steps) | [`.github/workflows/deploy-docs.yml:35`](<../.github/workflows/deploy-docs.yml#L35>) | OWASP:A08, OWASP-LLM:LLM03 |
| [H-03](#h-03) | 🟠 high | GitHub Actions not pinned to commit SHAs (2 steps) | [`.github/workflows/record-replay.yml:37`](<../.github/workflows/record-replay.yml#L37>) | OWASP:A08, OWASP-LLM:LLM03 |
| [H-04](#h-04) | 🟠 high | GitHub Actions not pinned to commit SHAs (5 steps) | [`.github/workflows/release.yml:35`](<../.github/workflows/release.yml#L35>) | OWASP:A08, OWASP-LLM:LLM03 |
| [H-05](#h-05) | 🟠 high | GitHub Actions not pinned to commit SHAs (2 steps) | [`.github/workflows/starters.yml:36`](<../.github/workflows/starters.yml#L36>) | OWASP:A08, OWASP-LLM:LLM03 |
| [H-06](#h-06) | 🟠 high | GitHub Actions not pinned to commit SHAs (2 steps) | [`.github/workflows/tutorial-sweep.yml:29`](<../.github/workflows/tutorial-sweep.yml#L29>) | OWASP:A08, OWASP-LLM:LLM03 |
| [H-07](#h-07) | 🟠 high | Homoglyph / mixed-script identifier in source | [`src/slices/surface/markdown.test.ts:218`](<../src/slices/surface/markdown.test.ts#L218>) | OWASP-LLM:LLM01, CWE-1007 |
| [H-08](#h-08) | 🟠 high | npm install scripts not blocked | [`.npmrc`](<../.npmrc>) | OWASP:A06, CIS:2.2 |
| [H-09](#h-09) | 🟠 high | JSX href/action set to dynamic URL without scheme check | [`src/slices/git/topos/CommitInspector.tsx:91`](<../src/slices/git/topos/CommitInspector.tsx#L91>) | OWASP:A03, CWE-79 |
| [H-10](#h-10) | 🟠 high | JSX href/action set to dynamic URL without scheme check | [`src/slices/group-chat/GateActions.tsx:265`](<../src/slices/group-chat/GateActions.tsx#L265>) | OWASP:A03, CWE-79 |

_…and 14 more critical/high finding(s) under [Findings](#findings)._

## Findings by area

| Area | 🔴 | 🟠 | 🟡 | 🔵 | ⚪ | Total |
|---|---:|---:|---:|---:|---:|---:|
| Supply chain |  | 1 | 22 | 42 |  | 65 |
| Frontend |  | 16 |  |  |  | 16 |
| AI / LLM |  | 7 | 1 |  |  | 8 |
| Secrets |  |  | 2 |  |  | 2 |

<details><summary>By standard (OWASP · OWASP-LLM · CWE · CIS)</summary>

| Standard | Findings |
|---|---:|
| OWASP-LLM:LLM03 | 49 |
| OWASP:A06 | 44 |
| CWE-79 | 16 |
| OWASP:A03 | 16 |
| OWASP:A08 | 6 |
| CWE-522 | 2 |
| OWASP-LLM:LLM01 | 2 |
| OWASP:A02 | 2 |
| CIS:2.2 | 1 |
| CWE-1007 | 1 |

</details>

## Findings

### 🟠 High (24)

#### H-01

- **Issue:** GitHub Actions not pinned to commit SHAs (3 steps)
- [`.github/workflows/checks.yml:24`](<../.github/workflows/checks.yml#L24>) · `actions-sha-pin/unpinned-action` · OWASP:A08 · OWASP-LLM:LLM03
- **Why it matters:** 3 actions pin a mutable tag/branch, not a commit SHA: `actions/checkout@v4` (L24), `pnpm/action-setup@v4` (L29), `actions/setup-node@v4` (L34). Whoever controls those refs can swap in new code that runs with your CI secrets (supply-chain / tag-injection risk).
- **Fix:** Pin each to a full 40-char commit SHA: `uses: owner/repo@<sha>  # v4`. For a first-party action you control, suppress with `# security: allow-unpinned-action`.

#### H-02

- **Issue:** GitHub Actions not pinned to commit SHAs (5 steps)
- [`.github/workflows/deploy-docs.yml:35`](<../.github/workflows/deploy-docs.yml#L35>) · `actions-sha-pin/unpinned-action` · OWASP:A08 · OWASP-LLM:LLM03
- **Why it matters:** 5 actions pin a mutable tag/branch, not a commit SHA: `actions/checkout@v4` (L35), `actions/setup-node@v4` (L40), `pnpm/action-setup@v4` (L46), `actions/upload-pages-artifact@v3` (L57), `actions/deploy-pages@v4` (L71). Whoever controls those refs can swap in new code that runs with your CI secrets (supply-chain / tag-injection risk).
- **Fix:** Pin each to a full 40-char commit SHA: `uses: owner/repo@<sha>  # v4`. For a first-party action you control, suppress with `# security: allow-unpinned-action`.

#### H-03

- **Issue:** GitHub Actions not pinned to commit SHAs (2 steps)
- [`.github/workflows/record-replay.yml:37`](<../.github/workflows/record-replay.yml#L37>) · `actions-sha-pin/unpinned-action` · OWASP:A08 · OWASP-LLM:LLM03
- **Why it matters:** 2 actions pin a mutable tag/branch, not a commit SHA: `actions/checkout@v4` (L37), `dtolnay/rust-toolchain@stable` (L42). Whoever controls those refs can swap in new code that runs with your CI secrets (supply-chain / tag-injection risk).
- **Fix:** Pin each to a full 40-char commit SHA: `uses: owner/repo@<sha>  # v4`. For a first-party action you control, suppress with `# security: allow-unpinned-action`.

#### H-04

- **Issue:** GitHub Actions not pinned to commit SHAs (5 steps)
- [`.github/workflows/release.yml:35`](<../.github/workflows/release.yml#L35>) · `actions-sha-pin/unpinned-action` · OWASP:A08 · OWASP-LLM:LLM03
- **Why it matters:** 5 actions pin a mutable tag/branch, not a commit SHA: `actions/checkout@v4` (L35), `actions/setup-node@v4` (L38), `pnpm/action-setup@v4` (L43), `dtolnay/rust-toolchain@stable` (L54), `tauri-apps/tauri-action@v0` (L60). Whoever controls those refs can swap in new code that runs with your CI secrets (supply-chain / tag-injection risk).
- **Fix:** Pin each to a full 40-char commit SHA: `uses: owner/repo@<sha>  # v4`. For a first-party action you control, suppress with `# security: allow-unpinned-action`.

#### H-05

- **Issue:** GitHub Actions not pinned to commit SHAs (2 steps)
- [`.github/workflows/starters.yml:36`](<../.github/workflows/starters.yml#L36>) · `actions-sha-pin/unpinned-action` · OWASP:A08 · OWASP-LLM:LLM03
- **Why it matters:** 2 actions pin a mutable tag/branch, not a commit SHA: `actions/checkout@v4` (L36), `actions/setup-node@v4` (L42). Whoever controls those refs can swap in new code that runs with your CI secrets (supply-chain / tag-injection risk).
- **Fix:** Pin each to a full 40-char commit SHA: `uses: owner/repo@<sha>  # v4`. For a first-party action you control, suppress with `# security: allow-unpinned-action`.

#### H-06

- **Issue:** GitHub Actions not pinned to commit SHAs (2 steps)
- [`.github/workflows/tutorial-sweep.yml:29`](<../.github/workflows/tutorial-sweep.yml#L29>) · `actions-sha-pin/unpinned-action` · OWASP:A08 · OWASP-LLM:LLM03
- **Why it matters:** 2 actions pin a mutable tag/branch, not a commit SHA: `actions/checkout@v4` (L29), `actions/setup-node@v4` (L35). Whoever controls those refs can swap in new code that runs with your CI secrets (supply-chain / tag-injection risk).
- **Fix:** Pin each to a full 40-char commit SHA: `uses: owner/repo@<sha>  # v4`. For a first-party action you control, suppress with `# security: allow-unpinned-action`.

#### H-07

- **Issue:** Homoglyph / mixed-script identifier in source
- [`src/slices/surface/markdown.test.ts:218`](<../src/slices/surface/markdown.test.ts#L218>) · `homoglyph-source-chars/mixed-script-identifier` · OWASP-LLM:LLM01 · CWE-1007
- **Why it matters:** The token `еxample` mixes Latin and non-Latin (Cyrillic/Greek) letters (U+0435) inside one word — a homoglyph that looks identical to an ASCII identifier but is a different symbol. A call/import/allowlist entry written this way silently resolves somewhere a reviewer cannot see (a repository-poisoning vector).
- **Fix:** Re-type the identifier in a single script (plain ASCII for code). If a mixed-script literal is genuinely required, suppress with `# security: allow-homoglyph` after confirming it is intentional.

#### H-08

- **Issue:** npm install scripts not blocked
- [`.npmrc`](<../.npmrc>) · `npm-ignore-scripts/missing-ignore-scripts` · OWASP:A06 · CIS:2.2
- **Why it matters:** No `ignore-scripts=true` found in `.npmrc`. Without this setting, npm executes `preinstall`, `install`, and `postinstall` lifecycle scripts during `npm install`. A malicious or compromised dependency can run arbitrary code at install time, exfiltrating secrets from the environment, planting backdoors in installed files, or pivoting into the build pipeline.
- **Fix:** Create (or update) `.npmrc` at the repo root with the line:

#### H-09

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/git/topos/CommitInspector.tsx:91`](<../src/slices/git/topos/CommitInspector.tsx#L91>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-10

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:265`](<../src/slices/group-chat/GateActions.tsx#L265>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-11

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:283`](<../src/slices/group-chat/GateActions.tsx#L283>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-12

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:403`](<../src/slices/group-chat/GateActions.tsx#L403>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-13

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:500`](<../src/slices/group-chat/GateActions.tsx#L500>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-14

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:501`](<../src/slices/group-chat/GateActions.tsx#L501>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-15

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:502`](<../src/slices/group-chat/GateActions.tsx#L502>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-16

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:503`](<../src/slices/group-chat/GateActions.tsx#L503>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-17

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/group-chat/GateActions.tsx:509`](<../src/slices/group-chat/GateActions.tsx#L509>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-18

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/praxis-builder/HostChip.tsx:66`](<../src/slices/praxis-builder/HostChip.tsx#L66>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-19

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/praxis-builder/HostList.tsx:135`](<../src/slices/praxis-builder/HostList.tsx#L135>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-20

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/praxis-builder/NodePanel.tsx:94`](<../src/slices/praxis-builder/NodePanel.tsx#L94>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-21

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/praxis-builder/RunConfirmFrame.tsx:33`](<../src/slices/praxis-builder/RunConfirmFrame.tsx#L33>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-22

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/praxis-builder/TriggerForm.tsx:612`](<../src/slices/praxis-builder/TriggerForm.tsx#L612>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-23

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/praxis-builder/WriteConfirm.tsx:58`](<../src/slices/praxis-builder/WriteConfirm.tsx#L58>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

#### H-24

- **Issue:** JSX href/action set to dynamic URL without scheme check
- [`src/slices/surface/a2ui/components/Button.tsx:105`](<../src/slices/surface/a2ui/components/Button.tsx#L105>) · `jsx-href-scheme/href-dynamic-no-scheme-check` · OWASP:A03 · CWE-79
- **Why it matters:** A JSX href or action attribute is set to a dynamic expression (variable or runtime value) without a safe-scheme guard. If the value is attacker-controlled and contains `javascript:doEvil()`, the browser will execute that JavaScript when the user clicks the link or submits the form. React does not sanitize dynamic URL expressions — only static string literals are protected.
- **Fix:** Validate the URL before rendering: check that it starts with `http://`, `https://`, or `/` (e.g. `url.startsWith('http') || url.startsWith('/')`) or use a dedicated sanitizer such as `sanitizeUrl()` from the `@braintree/sanitize-url` package. Never pass unvalidated user-supplied strings directly to href, src, or action. Suppress with `// security: allow-jsx-href-scheme` only after confirming every URL value in this file is scheme-safe.

### 🟡 Medium (25)

#### M-01

- **Issue:** GitHub Actions checkout persists a credential that an artifact upload can leak
- [`.github/workflows/deploy-docs.yml:34`](<../.github/workflows/deploy-docs.yml#L34>) · `actions-persisted-credential-leak/unscoped-persisted-credential` · OWASP:A02 · CWE-522
- **Why it matters:** Job `build`'s `actions/checkout` step has no `persist-credentials: false`, so the job's GITHUB_TOKEN (or configured PAT) is written to disk for the rest of the job's steps. A later edit to this workflow (a new debug or diagnostic step) inherits this exposure silently.
- **Fix:** Add `persist-credentials: false` to the checkout step's `with:` block unless a later step genuinely needs to `git push`/`git` with the job's own token. Suppress an audited case with `# security: allow-actions-persisted-credential-leak`.

#### M-02

- **Issue:** GitHub Actions checkout persists a credential that an artifact upload can leak
- [`.github/workflows/release.yml:34`](<../.github/workflows/release.yml#L34>) · `actions-persisted-credential-leak/unscoped-persisted-credential` · OWASP:A02 · CWE-522
- **Why it matters:** Job `release`'s `actions/checkout` step has no `persist-credentials: false`, so the job's GITHUB_TOKEN (or configured PAT) is written to disk for the rest of the job's steps. A later edit to this workflow (a new debug or diagnostic step) inherits this exposure silently.
- **Fix:** Add `persist-credentials: false` to the checkout step's `with:` block unless a later step genuinely needs to `git push`/`git` with the job's own token. Suppress an audited case with `# security: allow-actions-persisted-credential-leak`.

#### M-03

- **Issue:** No dependency install cooldown configured
- [`package.json`](<../package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-04

- **Issue:** Unpinned direct dependencies
- [`package.json`](<../package.json>) · `js-supply-chain/unpinned` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** 33 direct dependency(ies) use a floating/exotic version (e.g. @dagrejs/dagre, @eslint/js, @tailwindcss/vite, @tauri-apps/api, @tauri-apps/cli) — a build can adopt a newer (possibly republished/compromised) version than was reviewed.
- **Fix:** Pin exact versions (`1.2.3`, not `^1.2.3`) and rely on the lockfile for transitive pins.

#### M-05

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/broadcast/starter/package.json`](<../examples/tutorials/broadcast/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-06

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/bug-hunt/starter/package.json`](<../examples/tutorials/bug-hunt/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-07

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/contract-first-handoff/starter/package.json`](<../examples/tutorials/contract-first-handoff/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-08

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/custom-swarm/starter/package.json`](<../examples/tutorials/custom-swarm/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-09

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/docs-that-cant-lie/starter/package.json`](<../examples/tutorials/docs-that-cant-lie/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-10

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/fan-out-fan-in/starter/package.json`](<../examples/tutorials/fan-out-fan-in/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-11

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/fire-then-poll/starter/package.json`](<../examples/tutorials/fire-then-poll/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-12

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/first-swarm/starter/package.json`](<../examples/tutorials/first-swarm/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-13

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/full-stack-pair/starter/package.json`](<../examples/tutorials/full-stack-pair/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-14

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/hello-a2a/starter/package.json`](<../examples/tutorials/hello-a2a/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-15

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/js-to-typescript/starter/package.json`](<../examples/tutorials/js-to-typescript/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-16

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/mission-control/starter/package.json`](<../examples/tutorials/mission-control/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-17

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/parallel-worktrees/starter/package.json`](<../examples/tutorials/parallel-worktrees/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-18

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/polyglot-trio/starter/package.json`](<../examples/tutorials/polyglot-trio/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-19

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/red-team-blue-team/starter/package.json`](<../examples/tutorials/red-team-blue-team/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-20

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/review-gate/starter/package.json`](<../examples/tutorials/review-gate/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-21

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/second-opinion-codex/starter/package.json`](<../examples/tutorials/second-opinion-codex/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-22

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/tdd-relay/starter/package.json`](<../examples/tutorials/tdd-relay/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-23

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/tdd-swarm-kata/starter/package.json`](<../examples/tutorials/tdd-swarm-kata/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-24

- **Issue:** No dependency install cooldown configured
- [`examples/tutorials/tri-agent-council/starter/package.json`](<../examples/tutorials/tri-agent-council/starter/package.json>) · `js-supply-chain/no-cooldown` · OWASP-LLM:LLM03 · OWASP:A06
- **Why it matters:** No release-age cooldown (`minimumReleaseAge` / `min-release-age`) is configured — a freshly published, possibly compromised version can be adopted immediately.
- **Fix:** Add `minimumReleaseAge: 2880` to `pnpm-workspace.yaml` (pnpm, minutes) or `min-release-age=2` to `.npmrc` (npm, days) to wait 48h before adopting new versions.

#### M-25

- **Issue:** Invisible zero-width/format Unicode characters in text
- [`scripts/fresh-eyes/fresh-eyes.ts:225`](<../scripts/fresh-eyes/fresh-eyes.ts#L225>) · `invisible-unicode/hidden-zwj-chars` · OWASP-LLM:LLM01
- **Why it matters:** This line contains invisible zero-width or Unicode format code points (U+200B) that are hidden from human reviewers but visible to LLMs — used to embed prompt-injection payloads that bypass visual code review.
- **Fix:** Strip the hidden code points (re-type or normalize the line). If a file legitimately needs them, suppress with `# security: allow-invisible-unicode`.

### 🔵 Low (42)

#### L-01

- **Issue:** No pinned packageManager
- [`package.json`](<../package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-02

- **Issue:** No trust-downgrade policy
- [`package.json`](<../package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-03

- **Issue:** No pinned packageManager
- [`examples/tutorials/broadcast/starter/package.json`](<../examples/tutorials/broadcast/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-04

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/broadcast/starter/package.json`](<../examples/tutorials/broadcast/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-05

- **Issue:** No pinned packageManager
- [`examples/tutorials/bug-hunt/starter/package.json`](<../examples/tutorials/bug-hunt/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-06

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/bug-hunt/starter/package.json`](<../examples/tutorials/bug-hunt/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-07

- **Issue:** No pinned packageManager
- [`examples/tutorials/contract-first-handoff/starter/package.json`](<../examples/tutorials/contract-first-handoff/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-08

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/contract-first-handoff/starter/package.json`](<../examples/tutorials/contract-first-handoff/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-09

- **Issue:** No pinned packageManager
- [`examples/tutorials/custom-swarm/starter/package.json`](<../examples/tutorials/custom-swarm/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-10

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/custom-swarm/starter/package.json`](<../examples/tutorials/custom-swarm/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-11

- **Issue:** No pinned packageManager
- [`examples/tutorials/docs-that-cant-lie/starter/package.json`](<../examples/tutorials/docs-that-cant-lie/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-12

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/docs-that-cant-lie/starter/package.json`](<../examples/tutorials/docs-that-cant-lie/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-13

- **Issue:** No pinned packageManager
- [`examples/tutorials/fan-out-fan-in/starter/package.json`](<../examples/tutorials/fan-out-fan-in/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-14

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/fan-out-fan-in/starter/package.json`](<../examples/tutorials/fan-out-fan-in/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-15

- **Issue:** No pinned packageManager
- [`examples/tutorials/fire-then-poll/starter/package.json`](<../examples/tutorials/fire-then-poll/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-16

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/fire-then-poll/starter/package.json`](<../examples/tutorials/fire-then-poll/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-17

- **Issue:** No pinned packageManager
- [`examples/tutorials/first-swarm/starter/package.json`](<../examples/tutorials/first-swarm/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-18

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/first-swarm/starter/package.json`](<../examples/tutorials/first-swarm/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-19

- **Issue:** No pinned packageManager
- [`examples/tutorials/full-stack-pair/starter/package.json`](<../examples/tutorials/full-stack-pair/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-20

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/full-stack-pair/starter/package.json`](<../examples/tutorials/full-stack-pair/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-21

- **Issue:** No pinned packageManager
- [`examples/tutorials/hello-a2a/starter/package.json`](<../examples/tutorials/hello-a2a/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-22

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/hello-a2a/starter/package.json`](<../examples/tutorials/hello-a2a/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-23

- **Issue:** No pinned packageManager
- [`examples/tutorials/js-to-typescript/starter/package.json`](<../examples/tutorials/js-to-typescript/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-24

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/js-to-typescript/starter/package.json`](<../examples/tutorials/js-to-typescript/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-25

- **Issue:** No pinned packageManager
- [`examples/tutorials/mission-control/starter/package.json`](<../examples/tutorials/mission-control/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-26

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/mission-control/starter/package.json`](<../examples/tutorials/mission-control/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-27

- **Issue:** No pinned packageManager
- [`examples/tutorials/parallel-worktrees/starter/package.json`](<../examples/tutorials/parallel-worktrees/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-28

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/parallel-worktrees/starter/package.json`](<../examples/tutorials/parallel-worktrees/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-29

- **Issue:** No pinned packageManager
- [`examples/tutorials/polyglot-trio/starter/package.json`](<../examples/tutorials/polyglot-trio/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-30

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/polyglot-trio/starter/package.json`](<../examples/tutorials/polyglot-trio/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-31

- **Issue:** No pinned packageManager
- [`examples/tutorials/red-team-blue-team/starter/package.json`](<../examples/tutorials/red-team-blue-team/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-32

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/red-team-blue-team/starter/package.json`](<../examples/tutorials/red-team-blue-team/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-33

- **Issue:** No pinned packageManager
- [`examples/tutorials/review-gate/starter/package.json`](<../examples/tutorials/review-gate/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-34

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/review-gate/starter/package.json`](<../examples/tutorials/review-gate/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-35

- **Issue:** No pinned packageManager
- [`examples/tutorials/second-opinion-codex/starter/package.json`](<../examples/tutorials/second-opinion-codex/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-36

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/second-opinion-codex/starter/package.json`](<../examples/tutorials/second-opinion-codex/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-37

- **Issue:** No pinned packageManager
- [`examples/tutorials/tdd-relay/starter/package.json`](<../examples/tutorials/tdd-relay/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-38

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/tdd-relay/starter/package.json`](<../examples/tutorials/tdd-relay/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-39

- **Issue:** No pinned packageManager
- [`examples/tutorials/tdd-swarm-kata/starter/package.json`](<../examples/tutorials/tdd-swarm-kata/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-40

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/tdd-swarm-kata/starter/package.json`](<../examples/tutorials/tdd-swarm-kata/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

#### L-41

- **Issue:** No pinned packageManager
- [`examples/tutorials/tri-agent-council/starter/package.json`](<../examples/tutorials/tri-agent-council/starter/package.json>) · `js-supply-chain/no-packagemanager-pin` · OWASP:A06
- **Why it matters:** package.json has no `packageManager` field — the toolchain version (and its security defaults) is not reproducible.
- **Fix:** Add `"packageManager": "pnpm@<version>"` (Corepack) so installs use a fixed, hardened toolchain.

#### L-42

- **Issue:** No trust-downgrade policy
- [`examples/tutorials/tri-agent-council/starter/package.json`](<../examples/tutorials/tri-agent-council/starter/package.json>) · `js-supply-chain/trust-downgrade` · OWASP-LLM:LLM03
- **Why it matters:** pnpm `trustPolicy: no-downgrade` is not set — an update whose provenance/signature trust weakens vs the locked version would be accepted.
- **Fix:** Add `trustPolicy: no-downgrade` to `pnpm-workspace.yaml`; also run `pnpm/npm audit signatures` in CI.

## AI / LLM layer

### Lethal trifecta

**Not active** — 0 of 3 legs present. An agent that holds private data, reads untrusted content, and can communicate externally can be steered by prompt injection into exfiltrating that data.

| Leg | Status |
|---|---|

### AI bill of materials

| Component | Found |
|---|---|
| Providers | Anthropic, Hugging Face, OpenAI |
| Models | GPT-4.1, GPT-4o, claude-config, claude-config.ts, claude-dev, claude-fable-5, claude-fable-5-1, claude-haiku-4-5, claude-haiku-5-5, claude-mod-events, claude-opus-4-5, claude-opus-4-6, claude-opus-4-7, claude-opus-4-8, claude-opus-5, claude-opus-5-5, claude-opus-5.5, claude-sonnet-4-5, claude-sonnet-4-6, claude-sonnet-5, claude-sonnet-5-5, claude-sonnet-5.5, gemini-2.0-flash, gemini-2.5-flash, gemini-2.5-pro, gemini-3.8-flash |
| MCP servers | — |
| Vector stores | — |
| Frameworks | vite-react |
| AI dependencies | — |

### AI-layer findings

- [H-01](#h-01) 🟠 GitHub Actions not pinned to commit SHAs (3 steps) — `.github/workflows/checks.yml:24`
- [H-02](#h-02) 🟠 GitHub Actions not pinned to commit SHAs (5 steps) — `.github/workflows/deploy-docs.yml:35`
- [H-03](#h-03) 🟠 GitHub Actions not pinned to commit SHAs (2 steps) — `.github/workflows/record-replay.yml:37`
- [H-04](#h-04) 🟠 GitHub Actions not pinned to commit SHAs (5 steps) — `.github/workflows/release.yml:35`
- [H-05](#h-05) 🟠 GitHub Actions not pinned to commit SHAs (2 steps) — `.github/workflows/starters.yml:36`
- [H-06](#h-06) 🟠 GitHub Actions not pinned to commit SHAs (2 steps) — `.github/workflows/tutorial-sweep.yml:29`
- [H-07](#h-07) 🟠 Homoglyph / mixed-script identifier in source — `src/slices/surface/markdown.test.ts:218`
- [M-25](#m-25) 🟡 Invisible zero-width/format Unicode characters in text — `scripts/fresh-eyes/fresh-eyes.ts:225`

## Checklist coverage

| Section | Covered | Partial | Manual | N/A |
|---|---:|---:|---:|---:|
| §1 CI/CD Pipeline Security | 17 | 0 | 1 | 6 |
| §2a Token Security | 1 | 2 | 1 | 11 |
| §2b Access Control | 0 | 1 | 0 | 18 |
| §3a Injection & Input Validation | 14 | 0 | 0 | 25 |
| §3b Output Handling | 8 | 1 | 0 | 14 |
| §4 AI Agent Security | 13 | 3 | 0 | 83 |
| §5 Dependency & Supply Chain | 12 | 2 | 1 | 8 |
| §6a HTTP Security | 5 | 8 | 0 | 38 |
| §6b TLS Configuration (deploy-time) | 0 | 0 | 3 | 0 |
| §6c Container & Network | 5 | 0 | 0 | 84 |
| §6d VPS Hardening (deploy-time only) | 4 | 3 | 2 | 0 |
| §8 Application Code | 28 | 1 | 0 | 20 |
| §10 Logging & Monitoring | 0 | 0 | 1 | 12 |
| §11 Testing & Verification | 1 | 0 | 3 | 5 |
| §12 Pre-Deploy Checklist | 2 | 3 | 19 | 9 |
| §13 Recurring Schedule | 0 | 0 | 5 | 0 |
| **Total** | **110** | **24** | **36** | **452** |

Of 170 checklist items that apply to this stack, 110 are covered by automated checks, 24 partially, and 36 need a human (or Claude) to review the code.

<details><summary>Manual review items for this stack (36)</summary>

| Severity | Item | What to check |
|---|---|---|
| 🟠 high | `12-allowed-origins-production` | ALLOWED_ORIGINS set to actual production domain (not localhost) |
| 🟠 high | `12-api-keys-production` | All third-party API keys set in production environment (not placeholders) |
| 🟠 high | `12-backups-restore-tested` | Backups configured, encrypted, tested with a restore |
| 🟠 high | `12-db-password-strong` | Database password is a strong randomly generated value |
| 🟠 high | `12-db-role-least-privilege-confirmed` | App DB role confirmed least-privilege (no superuser, no DDL) |
| 🟠 high | `12-debug-false` | DEBUG=false set |
| 🟠 high | `12-egress-allowlist-applied` | Egress allowlist in place (only required external APIs reachable) |
| 🟠 high | `12-pg-hba-reviewed` | pg_hba.conf reviewed — no trust entries for non-local connections |
| 🟠 high | `12-rotate-dev-keys` | Rotate any API keys used during development |
| 🟠 high | `12-ssl-cert-autorenew` | SSL certificate provisioned and auto-renewing |
| 🟠 high | `13-every-pr-ci` | Every PR: secret scan + SAST + dependency CVEs + container scan + DAST |
| 🟠 high | `13-on-incident-reaudit` | On incident: full re-audit + rotate all secrets immediately |
| 🟠 high | `6b-tls-versions` | Disable TLS 1.0/1.1 — only TLS 1.2 and 1.3 |
| 🟡 medium | `1-weekly-scheduled-rescan` | Scheduled weekly re-scan (catches new CVEs against existing code) |
| 🟡 medium | `11-browser-security-checks` | Browser-level security checks (Playwright) — XSS, auth redirect, open redirect |
| 🟡 medium | `11-dast-staging-rerun` | Re-run DAST locally against staging before first production deploy |
| 🟡 medium | `11-testssl-before-launch` | Run testssl.sh against production TLS before launch |
| 🟡 medium | `12-auth-flow-smoke-test` | Smoke test full auth flow (register, login, refresh, logout) |
| 🟡 medium | `12-database-echo-false` | DATABASE_ECHO=false set |
| 🟡 medium | `12-environment-production` | ENVIRONMENT=production set |
| 🟡 medium | `12-excel-export-verified` | Verify Excel export — formula-prefixed values escaped |
| 🟡 medium | `12-lynis-passing` | VPS hardening audit passing (Lynis >= 80) |
| 🟡 medium | `12-pg-ssl-confirmed` | PostgreSQL connecting over SSL (sslmode=require) |
| 🟡 medium | `12-rate-limiting-verified` | Verify rate limiting fires under repeated requests |
| 🟡 medium | `12-security-headers-verified` | Verify security headers present on all responses |
| 🟡 medium | `12-testssl-no-critical` | Verified with testssl.sh — no CRITICAL cipher findings |
| 🟡 medium | `13-monthly-review` | Monthly: review CVE alerts; rotate keys on team changes; review LLM cost per user |
| 🟡 medium | `13-quarterly-audit` | Quarterly: VPS hardening audit; DAST + fuzzer on staging; Lynis; testssl.sh |
| 🟡 medium | `13-weekly-rescan` | Weekly scheduled CI run — new CVEs against existing locked dependencies |
| 🟡 medium | `5-cve-notifications-enabled` | Enable automated CVE notifications (Dependabot or equivalent) |
| 🟡 medium | `6b-cipher-suites` | Restrict cipher suites — eliminate RC4, 3DES, CBC-mode |
| 🟡 medium | `6b-testssl-verification` | Verify with testssl.sh or nmap ssl-enum-ciphers before launch |
| 🟡 medium | `6d-docker-bench` | Docker daemon passes CIS Docker Benchmark (Docker Bench Security) |
| 🟡 medium | `6d-lynis-score` | Linux audit score >= 80 (Lynis or equivalent) |
| 🔵 low | `10-log-retention-policy` | Log retention policy defined (duration + storage location) |
| 🔵 low | `2a-frontend-silent-refresh` | Frontend silent refresh on 401; hard logout on repeated failure |

</details>

## Scanner coverage

| Scanner status | Scanners |
|---|---|
| Not installed | gitleaks |
| Skipped (offline network tier) | go-osv-hygiene, node-audit, scorecard, trivy |
| Repo-code scanners (eslint, react-doctor) | disabled (default; they execute repo code) |

Install the missing scanners with the **agentsec-setup** skill (`agentsec setup <repo>`) for full depth.
Offline-skipped scanners need `--network tier1` (public advisory fetch). See `agentsec network`.

## Analyst review

<!-- agentsec-skills:analyst-review -->
### Verdicts on critical and high findings

| ID | Verdict | Reasoning |
|---|---|---|
| H-01 | ✅ Confirmed | `checks.yml` uses `actions/checkout@v4`, `pnpm/action-setup@v4`, `actions/setup-node@v4` by mutable tag. Read-only token here, so the impact is CI code execution, not secret theft. |
| H-02 | ✅ Confirmed | `deploy-docs.yml` runs five tag-pinned actions in a job with `pages: write` and `id-token: write`; a moved tag could publish a tampered docs site. |
| H-03 | ✅ Confirmed | `record-replay.yml`: `actions/checkout@v4`, `dtolnay/rust-toolchain@stable` (a branch, not even a tag). Read-only token. |
| H-04 | ✅ Confirmed (most important) | `release.yml` runs `tauri-apps/tauri-action@v0`, `dtolnay/rust-toolchain@stable` and three others by mutable ref in the job that holds `TAURI_SIGNING_PRIVATE_KEY`, its password and a `contents: write` token. A hijacked ref can steal the updater signing key, and every v0.2.0+ install trusts only that key. Same job also runs `pnpm install --no-frozen-lockfile`, so release builds can resolve dependency versions that never went through PR checks. |
| H-05 | ✅ Confirmed | `starters.yml`: two tag-pinned actions, read-only token. |
| H-06 | ✅ Confirmed | `tutorial-sweep.yml`: two tag-pinned actions, read-only token. |
| H-07 | ❎ Likely false positive | `src/slices/surface/markdown.test.ts` test "the address shown is the one opened…" uses `https://еxample.com` (Cyrillic `е`) on purpose to prove links show the punycode host `xn--xample-2of.com`. Test fixture, not an identifier. Waive with **agentsec-triage**; optionally rewrite as `е` so the source stays ASCII. |
| H-08 | ❎ Likely false positive | Repo installs with pnpm 12 (local `pnpm --version` 12.26.0, CI `version: 12`), which blocks dependency build scripts by default; `pnpm-workspace.yaml` `allowBuilds` allows only `esbuild`. An `.npmrc` `ignore-scripts` adds nothing for pnpm. Waive. |
| H-09 | ❎ False positive | `CommitInspector` `href={part.href}` comes from `commitDetails.ts` `linkify`, whose `URL_PATTERN` matches only `https?://`; clicks go through `openUrl` with `preventDefault`. |
| H-10 – H-17 | ❎ False positive | `GateActions.tsx`: `action=` is a prop on the in-house `ActionButton` component (a gate-action descriptor), not an HTML `<form action>` or `href`. |
| H-18, H-19 | ❎ False positive | `HostChip`/`HostList`: `action=` prop on `HostActionButton`, not a URL. |
| H-20 | ❎ False positive | `NodePanel` `href={\`#${hold.id}\`}` always starts with `#`, so it is a same-page fragment; no scheme can be injected. |
| H-21, H-23 | ❎ False positive | `RunConfirmFrame`/`WriteConfirm`: `action={{ label, icon, tone, … }}` object prop on `ConfirmDialog`. |
| H-22 | ❎ False positive | `TriggerForm` `action={action}` is a JSX button element passed to `Group`. |
| H-24 | ❎ False positive | A2UI `Button` `action={props.action}` passed to `ActionButton`, an A2UI action descriptor, not a URL. |

Waive H-07 – H-24 with **agentsec-triage** (rule `jsx-href-scheme` fires on any prop named `action`, so a path-scoped waiver for the custom components is the clean fix).

### Manual checklist

Most of the 36 manual items are server, database, TLS and VPS items (`12-db-*`, `12-pg-*`, `6b-*`, `6d-*`, `12-debug-false`) that do not apply to a Tauri desktop app with no hosted backend. The ones that apply:

| Item | Result | Evidence |
|---|---|---|
| `12-allowed-origins-production` (local servers) | ✓ Implemented, with one gap | `src-tauri/src/slices/bridge/server.rs` binds `127.0.0.1` only; `routes.rs` `validate_host_and_origin` rejects any `Origin` header and `loopback_bearer` requires a per-terminal bearer token (`state.rs` `token_for`: two UUIDv4, constant-time `verify_token`). Gap: the Host check is `starts_with("127.0.0.1")` / `starts_with("localhost")`, so `localhost.attacker.example` passes. The token still blocks DNS rebinding, so this is low severity hardening: compare the host part exactly. |
| `12-security-headers-verified` (Tauri CSP) | ✓ Implemented | `src-tauri/tauri.conf.json` sets a strict CSP: `script-src 'self'`, `object-src 'none'`, `base-uri 'none'`, `form-action 'none'`, `frame-src 'none'`, `connect-src` limited to IPC and `api.github.com`. `style-src 'unsafe-inline'` remains. |
| `12-api-keys-production` / `12-rotate-dev-keys` | ✓ Implemented | Signing key and password come from `secrets.*` in `release.yml`; no key material in tracked files (gitleaks not installed, so this is from the guards only). The updater key was rotated before v0.2.0. |
| `5-cve-notifications-enabled` | ✗ Missing | No `.github/dependabot.yml` or Renovate config in the repo. (GitHub's repo-level Dependabot alerts may still be on; check repo settings.) |
| `1-weekly-scheduled-rescan` / `13-weekly-rescan` | ✗ Missing | No workflow under `.github/workflows/` has a `schedule:` trigger. |
| `13-every-pr-ci` | ✗ Partial | `checks.yml` runs lint, types and tests on PRs; no secret scan, SAST or dependency CVE step. |
| `11-browser-security-checks` | ✓ Partial | Link-safety behaviour is tested in `src/slices/surface/markdown.test.ts` (homoglyph hosts, userinfo tricks, RTL override) and `commitDetails` tests; no end-to-end XSS suite. |
| `10-log-retention-policy` | ? Unclear | Not checked; desktop logs stay on the user's machine. |

### Other observations

- **M-01, M-02 (confirmed):** `release.yml` and `deploy-docs.yml` checkouts lack `persist-credentials: false`. Combined with H-04 this widens what a compromised step can reach.
- **M-25 (benign):** `scripts/fresh-eyes/fresh-eyes.ts` has a literal U+200B inside a whitespace regex class. Intended, but write it as `​` so it is visible in review.
- **M-03 – M-24:** pnpm 12 applies a release-age cooldown by default (the `pnpm-workspace.yaml` comment and `minimumReleaseAgeExclude` list confirm it is active); the tutorial starters are user-installed examples. Low priority.

### Addendum: changes on master after the audited commit

The scan ran on commit `a3767f21`. When this report was committed, master was at `90ba4c50`. Of the files cited above, only `tauri.conf.json` and `package.json` changed (version bump, a WiX template; the CSP is unchanged). Two new workflows were not scanned, so they were reviewed by hand:

- `.github/workflows/claude.yml` and `claude-code-review.yml` run `anthropics/claude-code-action@v1` and `actions/checkout@v4` by mutable tag with `secrets.CLAUDE_CODE_OAUTH_TOKEN` in scope: the same issue as H-01 – H-06, so pin them too. Token permissions are read-only plus `id-token: write`, which the action uses for its GitHub App token exchange.
- `claude.yml` fires on any `@claude` comment with no `author_association` filter in the workflow. The action checks the commenter's write access itself, so this relies on that built-in check; do not set `allowed_non_write_users`.
- `claude-code-review.yml` uses `pull_request`, not `pull_request_target`, so fork PRs get no secrets.

### Analyst summary

No exploitable application vulnerability was found: of 24 highs, 18 are false positives from a rule that treats any `action` prop as a URL, and the loopback bridge is properly token-gated. The real risk is the release supply chain. Pin every action in `release.yml` to a commit SHA, install with `--frozen-lockfile`, and set `persist-credentials: false`, because that job can leak the updater signing key. This audit ran offline (`tier0`): no dependency CVE lookup (`pnpm audit`, `cargo audit`), no gitleaks history scan, and no review of Rust IPC command input validation or PTY spawn arguments beyond the bridge routes.

## Reproduce

From the repository root:

```bash
agentsec audit . --no-fail --format markdown --out .security/runs/20261206-1142/audit.md --sarif-out .security/runs/20261206-1142/audit.sarif --save-snapshot .security/runs/20261206-1142/snapshot.json --fail-on high --exclude .wt --exclude .security
```

Raw artifacts: [`runs/20261206-1142/`](<runs/20261206-1142/>) — `audit.md`, `audit.sarif` (upload to code scanning), `snapshot.json`, `coverage.json`, `ai-bom.json`, `trifecta.md`, `summary.json`.
