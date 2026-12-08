# Code review: ticket 1209, the Debate follows the room's usual rules

Scope: the uncommitted diff on branch `ticket-1209`, checked against issue #1209 and spec #1207
(Implementation Decisions 4, 8, 15 and 16).

**Stats:**

- Files Modified: 6
- Files Added: 2 (this review included)
- Files Deleted: 0
- New lines: about 680 before this review file, most of them the new test file
- Deleted lines: 17

## Issues found and fixed during review

```text
severity: medium
file: src-tauri/src/slices/group_chat/rounds.rs
line: start_synthesis
issue: A debate room sent to its gate during Proposals told the Synthesizer a Debate had run.
detail: Go to the gate now from a budget pause in Proposals drafts through start_synthesis(1).
  The Debate section was keyed on the setting, so the prompt said "This room ran a Debate" with
  "(none)" replies, and with this ticket's change it also named every seat as silent.
suggestion: Carry the Debate section only when the transcript holds a Debate prompt. Done, with
  the manager test go_to_the_gate_now_during_proposals_in_a_debate_room_drafts_with_no_word_of_a_debate.
```

```text
severity: low
file: src-tauri/src/slices/group_chat/debate_edges_tests.rs
line: two sat_out assertions
issue: clippy's cloned_ref_to_slice_refs fired on `[quiet.clone()]`.
suggestion: Use std::slice::from_ref. Done.
```

## Checked and found sound

- **No proposal.** `start_debate` tells a seat with no Proposals reply that it made none. The
  seats it may address come from the proposals, so no prompt lists a seat without one, and
  `parse_debate_reply` refuses a reply that addresses one.
- **Silent seats.** Synthesis 1 names every participant with no Debate reply: a seat that sat
  out, a benched seat, and a seat whose queued turn Go to the gate now dropped.
- **Turn cap.** The manager test for too few answers drives one seat through its re-prompt, one
  through its retry, both through Resume, and counts one Debate prompt per participant.
- **Benching.** A seat that sits out Proposals and the Debate is benched in the Debate, before
  Synthesis 1. No room action benches a seat before the Debate, because a sit-out that Resume
  runs again is not counted twice, so that test plants the benched flag in the saved room.

## Not changed

- `cargo clippy --all-targets -- -D warnings` fails on lints in other slices and on existing lines
  of `manager.rs`. None are in lines this diff adds.
- In this worktree `msiTemplate.test.ts` fails because the worktree has no `node_modules`. The
  test reads the installed Tauri CLI's `package.json` and does not touch this diff.

Code review passed. No open technical issues.
