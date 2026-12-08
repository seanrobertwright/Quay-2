# Code review: ticket 1210, presets and New from record carry the Debate round

Scope: the uncommitted diff on branch `ticket-1210`, checked against issue #1210 and spec #1207
(Implementation Decision 3 and point 17).

**Stats:**

- Files Modified: 6
- Files Added: 1 (this review)
- Files Deleted: 0
- New lines: about 100 before this review file, most of them tests
- Deleted lines: 7

## Issues found and fixed during review

```text
severity: low
file: src/slices/group-chat/presets.ts
line: formFromPreset doc comment
issue: The doc comment's second line ran past the file's wrap width after "its Debate round" was added.
suggestion: Reflow the paragraph. Done.
```

## Checked and found sound

- **Saved file.** `PresetDraft.debate` has a serde default of off. A preset file written before the
  change reads with it off (`a_preset_saved_before_the_debate_round_reads_with_it_off`), and a
  draft sent without it saves it off. An older Quay ignores the extra key, because the store's
  structs don't refuse unknown fields.
- **Boundary parse.** `parsePresets` reads a missing `debate` as off and refuses any value that
  isn't true or false, as it refuses a malformed budget.
- **Loading.** `formFromPreset` sets the form's Debate round from the preset, so a built-in preset
  clears a box the operator had ticked. The presets dialog test drives this through the column.
- **New from record.** `formFromRoom` already copied `room.setup.debate` (#1208). The new
  `setupForm` test pins it down, along with a record saved before the change, which the room
  parser reads with the debate off.

## Not changed

- The feature page's Presets section belongs to #1213.
- In this worktree `msiTemplate.test.ts` fails because the worktree has no `node_modules`. The
  git graph test `a_checkout_dirties_head_staging_dirties_the_index_and_files_count_only_while_visible`
  failed once under the full suite's load and passed twice on its own. Neither touches this diff.

Code review passed. No open technical issues.
