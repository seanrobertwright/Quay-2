# Security Policy

## Reporting a Vulnerability

GitHub Private Vulnerability Reporting is the **sole reporting channel** for security vulnerabilities in Quay. Please do not open public GitHub issues, discussions, or pull requests for undisclosed security issues.

Submit reports directly through the repository's Private Vulnerability Reporting form:

- **Report a vulnerability:** https://github.com/seanrobertwright/Quay-2/security/advisories/new

### Required Report Details

To help reproduce and assess the issue quickly, please include:

1. **Quay version** (the installed app version or GitHub Release tag).
2. **Windows version** (for example, Windows 11 24H2 or Windows 10 build number).
3. **Minimal reproduction steps** (exact steps, inputs, or a minimal proof of concept).
4. **Trust-boundary impact** (which trust boundary from the scope below is crossed and what an attacker gains).

---

## Supported Versions

Only the **latest signed release** of Quay receives security fixes. Older releases are not supported and there are **no backports**; users should upgrade to the latest signed release.

| Version | Supported |
| --- | --- |
| Latest signed release | Yes |
| Older releases | No (no backports) |

---

## Scope and Trust Boundaries

Quay is a local Windows desktop application with no hosted backend. Its threat model defines the following trust boundaries:

- **Trusted:** The operator and processes running under the same Windows user account. Repo-local `.git/config` and git hooks belong to the operator.
- **Semi-trusted:** AI agents running in Quay terminals. Agents are expected to stay within their project and cannot escalate past operator gates or impersonate the operator or Quay.
- **Untrusted:** Repository content, browser origins, and other Windows user accounts on the same machine.

### In-Scope Vulnerabilities

- **Agent escalation and cross-project isolation:** A semi-trusted agent in a Quay terminal bypassing operator gates, impersonating the operator or Quay, writing to non-peer shell terminals, or accessing projects, repositories, work orders, or files outside its assigned project/repository/terminal boundary (for example via A2A MCP tools, Machina MCP tools, or agent surfaces).
- **Untrusted repository content:** Crafted branch names, commit messages, PR/issue titles, filenames, or diffs causing command injection, argument/flag injection, or script execution in Quay's process spawns, git operations, or webview.
- **Browser origins and webview boundaries:** Cross-origin or DNS-rebinding requests from untrusted browser origins reaching Quay's loopback event bridge or MCP server, or bypasses of Quay's webview CSP and Tauri capabilities.
- **Cross-account local isolation:** Other Windows user accounts on the same machine probing or injecting traffic into Quay's loopback event bridge without a valid bearer token.
- **Release and updater integrity:** Flaws that weaken signed updater verification or allow non-HTTPS updater/release links.

### Out-of-Scope Reports

- **Same-user local processes:** Attacks requiring code execution under the operator's own Windows user account (including reading the loopback bridge token at rest or inspecting process memory).
- **Hostile agents and PTY sandboxing:** Containing a fully hostile agent or sandboxing the PTY; agents execute locally with the operator's OS privileges inside ConPTY.
- **Repo-local git configuration and hooks:** Malicious `.git/config` entries (such as `core.fsmonitor`) or git hooks, which belong to the operator.
- **External agent CLI behavior:** How third-party agent CLIs handle `CLAUDE.md`, `.mcp.json`, or their own project configuration files.
- **Hosted-service findings:** Server, database, TLS, or cloud-backend checklist items (Quay has no hosted backend).
- **Unsupported releases:** Issues that only affect older releases already fixed in the latest signed release.

---

## Response, Disclosure, and Credit

- **No monetary bug bounty:** Quay does not offer a monetary bug bounty. With your permission, we are happy to provide **optional public credit** in the published GitHub Security Advisory and release notes.
- **Acknowledgement:** We aim for a **7-day best-effort acknowledgement** of new private reports.
- **Coordinated disclosure:** We request a **90-day coordinated disclosure** window (or until a signed release containing the fix ships, whichever comes first) before public disclosure.

---

## Post-Fix User Notifications

When a security fix ships, Quay notifies users across three tiers:

1. **GitHub Release notes (`Security` section) — Always:** Every signed release containing security fixes documents them in a dedicated `Security` section of the GitHub Release notes.
2. **GitHub Security Advisory — Confirmed in-scope bugs:** Published after the signed release ships so users can review impact and upgrade guidance.
3. **CVE via GitHub CNA — Moderate, High, or Critical:** Requested through GitHub's CVE Numbering Authority (CNA) for confirmed in-scope advisories rated **Moderate**, **High**, or **Critical**.
