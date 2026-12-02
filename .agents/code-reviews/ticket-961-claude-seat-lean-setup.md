# Code Review: Ticket #961 — Claude seat lean setup

**Stats:**
- Files Modified: 5
- Files Added: 0
- Files Deleted: 0
- New lines: 52
- Deleted lines: 13

**Files Reviewed:**
- `docs/features/group-chat.md`
- `src-tauri/src/slices/group_chat/adapters/claude.rs`
- `src-tauri/src/slices/group_chat/adapters/claude_tests.rs`
- `src-tauri/src/slices/group_chat/handoff_tests.rs`
- `src-tauri/src/slices/group_chat/seat_setup_tests.rs`

## Findings

No issues found.

- **Logic & Correctness:** `command(&RunInput)` passes `--strict-mcp-config` and `--disable-slash-commands` after `--permission-mode plan` and before `--resume <session id>`, with the prompt remaining on `stdin`. `seat_command` continues to append seat flags after adapter arguments, and `seat_setup` refuses `--strict-mcp-config`, `--disable-slash-commands`, `--mcp-config`, and `--settings` on Claude seats. `hand_off_to_terminal` ("Run in one terminal") continues to launch with neither new flag.
- **Security:** No `--mcp-config`, `--safe-mode`, `--bare`, `--setting-sources`, or permission-skipping flags are passed.
- **Documentation:** `claude.rs`, `claude_tests.rs`, and `docs/features/group-chat.md`'s per-CLI launch table match the new launch line and note that a Claude seat runs without the operator's MCP servers and skills. No other doc quotes the old launch line.
- **Verification:**
  - `cargo test --manifest-path src-tauri/Cargo.toml slices::group_chat`: 372 passed, 0 failed.
  - `cargo clippy --manifest-path src-tauri/Cargo.toml --lib --tests`: exited 0 with no warnings in `group_chat`.
  - Live `claude --version` (`2.1.334 (Claude Code)`): plain prompt input tokens dropped from 58,731 (`2 + 39311 + 19418`) to 46,455 (`2 + 21419 + 25034`); `/foo` prompt reached the model as text (`num_turns: 1`, replied `"pong"`); resuming a pre-change session with the new flags succeeded (`num_turns: 1`, replied `"ok"`).
