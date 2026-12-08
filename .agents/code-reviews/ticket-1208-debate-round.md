# Code review: ticket 1208, Debate round runs end to end

Scope: the uncommitted diff on branch `ticket-1208`, checked against issue #1208 and spec #1207.

**Stats:**

- Files Modified: 46
- Files Added: 6 (this review included)
- Files Deleted: 0
- New lines: about 1,010 (352 in modified files, 662 in the five new source and test files)
- Deleted lines: 56

## Issues found and fixed during review

```text
severity: low
file: src-tauri/src/slices/group_chat/rounds.rs
line: 2
issue: The module doc's second line ran to 131 characters after the Debate was added.
detail: The rest of the slice wraps doc comments at 100 characters.
suggestion: Reflow the paragraph. Done.
```

## Checked and found sound

- **Turn cap.** `start_debate` is the only code that starts Debate turns. `advance` calls it only
  from Proposals in a debate room, and `next_phase` sends nothing after round 0 to the Debate. The
  manager test `another_round_and_send_to_review_never_reach_the_debate` covers the gate actions.
- **Heading check.** `parse_debate_reply` reads the whole reply before `kept_reply` cuts it, so the
  recorded targets never depend on the 1 MB cut. A heading such as `## Toronto` does not count,
  because the prefix is `To` followed by a space.
- **Unreadable replies.** An unreadable Debate reply becomes an `Entry::Failed` that carries the
  reason. `failed_turns::settle` gives it the one re-prompt, then a sit-out, as in Synthesis.
- **Saved records.** `RoomSetup.debate`, `SetupInput.debate` and `Entry::Reply.to` default to off
  and empty. `to` is left out when empty, so a room without a debate is written as before.
- **Cut copies agree.** The backend cuts the passed-on copy with `relayed_copy(text, 300)`, and the
  tile with `sharedCut(text, 600)`. Both start from the same stored text.

## Known limits, left to later tickets

- A heading inside a reply such as `### To be clear` is read as addressing a seat named "be clear",
  which fails the turn with that reason. The prompt asks for `## To <seat name>` headings only, and
  the re-prompt names the problem.
- Not in this ticket's scope: the no-reply line and the edge rules (#1209), presets (#1210), the
  Debate outcome (#1211), the export's "to" line (#1212), and the feature page (#1213).

Code review passed. No open technical issues.
