---
title: Privacy Policy
description: Privacy policy for the Quay 2 desktop application and documentation site.
---

# Privacy Policy

**Quay 2** is a local-first, open-source desktop application and documentation site maintained by **Sean Robert Wright** under the [GNU AGPL-3.0 license](/community/license). Neither the Quay 2 desktop application nor this documentation website operates telemetry servers, collects analytics, or requires a Quay account.

---

## Summary

- **No Quay servers or accounts**: Quay 2 has no project-operated backend. Your source code, prompts, terminal output, and workspace settings stay on your machine unless you send them to a third-party service you configure.
- **No analytics or crash telemetry**: Quay 2 does not embed analytics SDKs, crash-reporting beacons, or advertising trackers. Its usage data stays on your machine; see [Local Data Storage](#local-data-storage).
- **No tracking cookies**: This documentation site does not set tracking cookies or run third-party analytics scripts.

---

## Local Data Storage

The Quay 2 desktop application stores its state on your local filesystem—under `%LOCALAPPDATA%\Quay2` on Windows, or `~/.quay2` when `LOCALAPPDATA` is unset on macOS and Linux. Local data includes:

- Workspace and swarm definitions, environment variables, and default CLI flags (`workspaces.json`, `swarms.json`).
- Terminal logs, screen snapshots, surface records, action-card records, and Machina state. The action-card record also holds a line for each ticket or pull request linked to a terminal: its number and repository, what linked it, and whether an action card did, never its title, branch or folder.
- Retained [Conversation history](/features/conversation-history) for Group chat rooms, Agent-to-Agent (A2A) messages, and observed agent turns.
- Local [Token Spend](/features/token-telemetry) caches derived by scanning CLI transcripts already stored on your disk (such as `~/.claude/projects/`). Transcripts are read locally and are never uploaded by Quay 2.
- Usage data: a record of which Quay features you use, such as an event name, its time, Quay's version and your OS, under a random install id. It is kept in `%LOCALAPPDATA%\com.quay.app\logs`, outside the Quay2 data folder, and Quay 2 never sends it anywhere. **Settings → Quay → Usage data** turns it off, exports it as a zip you can choose to share, and shows its folder.

Quay 2's internal event bridge and MCP server listen exclusively on local loopback (`127.0.0.1`) and authenticate local agent processes with per-launch bearer tokens.

### Retention & Deletion

You control all local data directly:

- In **Settings → General → Conversation history**, you can configure retention age and storage limits (90 days and 1 GiB by default) or prune stored conversations.
- You can inspect, export, or delete any local files at any time from your Quay 2 data directory. See [Configuration & Settings](/guide/configuration) for the full list of file paths.

---

## Network Connections & Third-Party Services

Quay 2 makes outbound network requests only for features that interact with external services:

1. **Application Updates & GitHub Integration**: Quay 2 connects to GitHub (`github.com` and `api.github.com`) to check for signed release updates and release notes, and—when you use Source Control features—to query repository issues and pull requests using your local Git and GitHub CLI credentials.
2. **Third-Party AI Agent CLIs**: Quay 2 launches and coordinates external CLI tools that you install and authenticate yourself (such as Claude Code, Antigravity CLI, OpenAI Codex, Gemini CLI, OpenCode, PiG, Aider, or Kiro). Prompts, repository files, and tool outputs processed by those tools are sent directly by each CLI to its respective provider under that provider's terms and privacy policy.

---

## Documentation Website

This documentation site (`seanrobertwright.github.io/Quay-2`) is a static VitePress site hosted on **GitHub Pages**:

- Search runs locally in your browser against a static index; search queries are not sent to a server.
- No analytics scripts, pixels, or tracking cookies are loaded by the site.
- As the hosting provider, GitHub may collect standard HTTP request logs (such as IP addresses and browser user-agent strings) for security and operational purposes, governed by the [GitHub General Privacy Statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

---

## Open Source & Contact

Quay 2's full source code is publicly auditable at [`github.com/seanrobertwright/Quay-2`](https://github.com/seanrobertwright/Quay-2).

If you have questions about this privacy policy, please open an issue on [GitHub Issues](https://github.com/seanrobertwright/Quay-2/issues).
