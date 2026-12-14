# Group chat plan

- **Provenance:** Consensus
- **Status:** Plan saved
- **Folder:** `C:\repos\Quay-2`
- **Exported:** 2026-12-14T19:34:29.221Z

## Problem

I need the team to identify what next feature should be implemented from the IDEAS.md file.  For myself, I lean towards P15.

## Agreed approach

All three seats choose **P15 ("System One" local LLM sidecar and Laya/Jev lifecycle supervisor)** as the next feature, built in small slices behind a short spec. **P8** (configurable chord prefix, `src/slices/workspace/ctrlBPrefix.ts`) is the shared runner-up: a possible quick win, but it must not delay P15.

**Settling the P11 dispute.** The Synthesizer checked `origin/master` (read-only). The local checkout `feat/1237-github-change-probe` is 44 commits behind. Master already holds the P11 polling work (#1279, #1287–#1292, #1295, #1298), the P25 Debate round (#1274–#1278, #1299, #1303), and #1304, "mark P24 done and P11 polling shipped in IDEAS.md". So:

- No P11 PR has to land before P15. The uncommitted local files duplicate or predate merged work and should be compared with master, not shipped as a new PR.
- The IDEAS.md sync that Antigravity asked for is already done for P24 and P11. Only the P25 row still needs checking (#1299 says P25 is recorded as built).

**P15 staging, as agreed in the Debate:**

- **v1:** a supervisor plus a status item, and nothing else. A new `src-tauri/src/slices/system_one/` slice starts `laya-serve` as a hidden child through `hidden_command` / `spawn_tree_tied` (`src-tauri/src/spawn.rs`). It runs bounded health probes on loopback, restarts after a crash with capped backoff, and stops when Quay exits. The port and model are settings. A status bar item reads `Ready (model)`, `Starting` or `Down`, and is hidden when Laya isn't installed, the same way Archon's item works in `StatusBar.tsx`.
- **v2:** the authenticated MCP tool `quay_system_one_eval` (`src-tauri/src/slices/orchestrator/mcp.rs`), with boundary-parsed schemas and hard timeouts.
- **Later, under its own spec:** the hosted Jev fallback (off by default, local-first) and where the API key lives (#85, #87).

## Rationale

- **Direct user impact.** `laya-serve` dies when the terminal tab that started it closes (claude-mods #82, #86). Only a long-lived desktop process fixes that, and the operator has lost several sessions to it. Codex objected to Claude's "unlocks later work" argument because IDEAS.md says nothing depends on P15. This draft therefore rests the case on this ownership fix, not on what P15 unlocks.
- **No prerequisite is outstanding.** P24, P25 and P11 polling are on master, so Codex's "prerequisite first" rule doesn't apply.
- **The building blocks already exist.** `spawn_tree_tied` ties the child's lifetime to Quay's (a Windows Job Object), which answers part of #86. The loopback server (`bridge/server.rs`), the MCP registry and Archon's passive health pattern cover the other seams.
- **v1 is useful on its own.** claude-mods already calls `laya-serve` over loopback HTTP, so supervision alone fixes the reported failures. Putting the MCP tool and the spend and key decisions after v1 follows the P5/P14 staging and keeps the security risk out of the first PR.
- **Why not the other items:** P8, P23 and P26 are small polish. P16, P18, P19 and P20 are large or cross a security boundary and need design first.

## Work breakdown

1. **Sync the checkout.** Rebase or reset the local branch onto `origin/master`. Compare the uncommitted P11 files (`poll.rs`, `pollModel.ts`, `useGithubPoll.ts`, `useReloadOn.ts` and the edited files) with master. Keep only what master is missing, and only with the operator's agreement before anything is discarded.
2. **Check IDEAS.md on master.** Confirm the P24, P11 and P25 rows match what has shipped, and open a docs PR only if a row is still wrong.
3. **Research ticket: the `laya-serve` contract.** Write down the current HTTP contract: the health endpoint (`/v1/models` or `/openapi.json`), the launch arguments, and whether typed `Choice` / `Noul` / `Score` judgments are served today. The v2 tool schema depends on this answer.
4. **P15 spec.** Settle:
   - what counts as "Laya is installed";
   - whether Quay adopts a `laya-serve` already listening on the port or refuses to start a second one;
   - whether there is one supervisor per machine or one per project;
   - the settings shape (port, model);
   - the status item's states and when it is hidden.

   Describe System One's output as typed judgments, not prose.
5. **P15 v1 PR: the supervisor.** Build the `system_one` slice: spawn through `spawn_tree_tied`, bounded health probe, capped restart backoff, shutdown on exit. Cargo tests use a fake child process and a fake HTTP endpoint, so no real `laya-serve` or model is needed.
6. **P15 v1 PR: settings and the status item.** Add a System One row under Connections in `SettingsDialog.tsx` and the status bar item, hidden when Laya isn't installed. Include unit tests for the view model.
7. **Verify v1 in the running app with agent-tauri.** Check that:
   - the item reads Ready;
   - `laya-serve` survives closing the terminal tab that started it;
   - killing it by PID gets it restarted;
   - quitting Quay stops it.
8. **P15 v2: `quay_system_one_eval`.** Write a spec, then a PR: the authenticated MCP tool with boundary-parsed schemas and hard timeouts.
9. **Later: hosted Jev fallback and API key storage** (#85, #87). This needs its own spec, with the fallback off by default and keys kept out of repo files and logs.
10. **Optional:** P8 as a half-day item in a gap. It must not delay steps 3–7.

## Risks and open questions

- **Contract uncertainty.** Nobody has verified that today's `laya-serve` returns typed `Choice` / `Noul` / `Score` judgments. Antigravity stated it but has not shown evidence. Step 3 must answer this before v2.
- **Port adoption.** If an operator-started `laya-serve` already holds the port, adopting it means Quay can't stop it on exit; refusing to start means a confusing failure. The spec must choose.
- **Scope of the supervisor.** One per machine fits a shared daemon but complicates per-project settings.
- **Local work could be lost.** Unshipped changes on the stale branch could be thrown away without anyone noticing. Step 1 compares them first.
- **Tests must not need Laya.** CI has no `laya-serve` or model, so tests rely on fakes, and the real-process check is manual through agent-tauri.

## Reservations

### Claude

Claude agrees with the draft. P15 is the next feature, with v1 limited to the supervisor and the status item. The draft checks P11 against master instead of trusting the stale local branch. It also keeps the MCP tool and the Jev fallback for later, which fits the P5/P14 staging. P8 as an optional gap filler is right.

One reservation. Step 4 says to "describe System One's output as typed judgments, not prose", but step 3 hasn't checked that yet. The draft lists it as unresolved. Step 4 should wait for step 3's finding and follow whatever it shows, not assume Antigravity's claim. v1 doesn't need the answer at all, since the supervisor never reads model output.

On the leftover P11 files, step 1 is already the right answer. Before anything is discarded, the operator should compare the files with master, for example with `git diff origin/master -- <file>` on each. Master's #1279 and #1288 match the uncommitted names, so most of the files are probably earlier drafts of merged work.

### Codex

I agree with the draft and its prioritization of P15. It incorporates the key corrections: P11 is treated as already shipped on master, P15 is justified by the direct lifecycle failure, and v1 is constrained to supervision plus visible health status. The contract research, fake-process tests, and separation of MCP/Jev work are sensible safeguards.

My reservation is step 1’s wording: “rebase or reset” could be interpreted as authorizing destructive branch operations, especially while uncommitted P11 files remain. The immediate plan should be read-only comparison and inventory first; any reset, rebase, stash, or deletion must require explicit operator approval after identifying whether those files contain unique work. Also, the plan should acknowledge that its “no reservations” statement conflicts with the listed unresolved contract and local-file questions—those are real reservations, even if they do not change the feature choice.

### Antigravity

Antigravity agrees with selecting **P15** next and staging v1 strictly as the [spawn.rs](file:///C:/repos/Quay-2/src-tauri/src/spawn.rs#L18-L53) Job-Object supervisor, [SettingsDialog.tsx](file:///C:/repos/Quay-2/src/slices/shell/SettingsDialog.tsx#L58-L63) Connections settings, and [StatusBar.tsx](file:///C:/repos/Quay-2/src/slices/shell/StatusBar.tsx#L146-L170) health item, with three small reservations for execution:

- **Evidence for typed judgments vs. local `laya-serve`:** Antigravity's typed-judgment claim (`Choice`, `Noul`, `Score` probabilities rather than prose) comes from the installed TypeSafe System One skill in [SKILL.md](file:///C:/Users/swright/.agents/skills/typesafe-ai/SKILL.md#L18-L104). Because a local `laya-serve` binary from `claude-mods` may predate TypeSafe v1, Step 4's spec wording should follow what Step 3 empirically observes from the installed binary.
- **Stale checkout safety (Step 1):** Start P15 in a fresh worktree off `origin/master` rather than resetting `feat/1237-github-change-probe` in place; diff its uncommitted P11 files against `origin/master` separately and discard nothing without operator confirmation.
- **Step 7 walkthrough wording:** Since Quay's supervisor—not a terminal tab—spawns `laya-serve` in v1, verify that `laya-serve` survives closing terminal tabs, restarts when killed by PID, and exits when Quay quits.

## Facts

- **Result:** Consensus
- **Rounds run:** 1
- **Plan:** As agreed
- **Claude:** Agree
- **Codex:** Agree
- **Antigravity:** Agree
- **Sat out:** No seat
- **Interjections:** None
- **Tokens:** 1398413 in, 135059 out
- **Dollars:** $0.96
- **Unpriced, not counted in the dollars:** Codex, 122872 in, 1715 out; Antigravity, 678449 in, 121348 out
