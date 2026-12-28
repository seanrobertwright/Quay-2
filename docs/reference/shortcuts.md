# Complete Keyboard Shortcuts Reference

Quay 2 is engineered for complete keyboard navigability. Inspired by `tmux`, all primary window, stage, and tool commands are chords: press the chord prefix, let go, then press the next key within a second and a half. The chord prefix is `Ctrl+Shift+B` unless you pick another under [Chord prefix](#chord-prefix). This page, and the rest of Quay's docs and tutorials, write every chord with `Ctrl+Shift+B`.

- **Press the second key without `Ctrl`.** A `Ctrl` key, such as `Ctrl+A`, ends the prefix and goes to the terminal as typed, so it never runs a chord by accident. `Shift` and the other modifier keys do not end it, so `Ctrl+Shift+B %` and `Ctrl+Shift+B "` work.
- **A key that is not a chord** ends the prefix and goes to the terminal as typed.
- **Text fields:** in an input box, such as a modal's branch name field, the chord prefix does not start a chord and keys are typed as usual.
- **Command palette:** `Ctrl+Shift+P` opens it from anywhere. `Ctrl+K` opens it too when a terminal does not have focus; in a terminal, `Ctrl+K` goes to the shell.

## Chord prefix

**Chord prefix** in **Settings → General** picks the key combination that starts a chord. The command palette's `Preferences: Chord prefix` commands pick it too. A change applies at once and is kept between launches, and every shortcut hint in Quay then names the prefix you picked.

Quay keeps the chord prefix, so the terminal does not get it. Each choice takes something different from the terminal:

| Chord prefix | What the terminal loses |
| :--- | :--- |
| `Ctrl+Shift+B` (the default) | Nothing: `Ctrl+B` still reaches the shell |
| `Ctrl+B` | tmux's own prefix. Claude Code's background key, and `Ctrl+B` in tmux, vim and readline |
| `Ctrl+A` | screen's prefix. Start of line in bash and agent prompts, and Select all in PowerShell |
| `Alt+Q` | `Alt+Q` |
| `Ctrl+Space` | PowerShell's menu completion. Windows may use `Ctrl+Space` itself to switch input method |

**Press it twice to send it.** With any chord prefix but the default, pressing the prefix a second time ends the prefix and leaves that second press for whatever has focus, so `Ctrl+B Ctrl+B` gives the terminal one `Ctrl+B`. Holding the first press down does not count as a second press. Pressing `Ctrl+Shift+B` a second time sends nothing: it only restarts the second and a half.

The second press goes to whatever has focus, not only to a terminal. With `Ctrl+A` picked, **Select all nodes** on the Praxis Builder's canvas therefore takes two presses of `Ctrl+A`. With `Ctrl+Space` picked, adding a commit to compare in Topos takes two presses of `Ctrl+Space`, or one of `Shift+Space`. In a text field nothing changes, because the chord prefix never starts a chord there.

## Inside a Terminal

While a terminal pane has focus, the shell's control keys reach it, as in any other terminal. With the default chord prefix, `Ctrl+A`, `Ctrl+B`, `Ctrl+K` and `Ctrl+X` go to the shell, so readline, vim, emacs, tmux and Claude Code get the keys they expect. If you pick `Ctrl+A` or `Ctrl+B` as the [chord prefix](#chord-prefix), press it twice to send it to the shell.

| Shortcut | Action | Description |
| :--- | :--- | :--- |
| `Ctrl+C` | **Copy or interrupt** | Copies the selection when text is selected, otherwise sends `^C` to the shell |
| `Ctrl+V` | **Paste** | Pastes the clipboard into the shell |
| `Ctrl+Shift+C` | **Copy** | Copies the selection and never sends `^C` |
| `Ctrl+Shift+V` | **Paste** | Pastes the clipboard into the shell |
| `Ctrl+F` | **Search** | Opens or closes the selected pane's scrollback search. It leaves the search as it is while a stage tab or a lens covers the pane, and when the view with the focus, such as Topos, handles `Ctrl+F` itself |

---

## Terminal Switching

| Shortcut | Action | Description |
| :--- | :--- | :--- |
| `Ctrl+Shift+B N` | **New Terminal** | Opens the terminal launcher dialog |
| `Ctrl+Shift+B 1` | **Switch to Terminal 1** | Directly activate terminal in slot 1 |
| `Ctrl+Shift+B 2` | **Switch to Terminal 2** | Directly activate terminal in slot 2 |
| `Ctrl+Shift+B 3` | **Switch to Terminal 3** | Directly activate terminal in slot 3 |
| `Ctrl+Shift+B 4` | **Switch to Terminal 4** | Directly activate terminal in slot 4 |
| `Ctrl+Shift+B 5` | **Switch to Terminal 5** | Directly activate terminal in slot 5 |
| `Ctrl+Shift+B 6` | **Switch to Terminal 6** | Directly activate terminal in slot 6 |
| `Ctrl+Shift+B 7` | **Switch to Terminal 7** | Directly activate terminal in slot 7 |
| `Ctrl+Shift+B 8` | **Switch to Terminal 8** | Directly activate terminal in slot 8 |
| `Ctrl+Shift+B 9` | **Switch to Terminal 9** | Directly activate terminal in slot 9 |
| `Alt+1` .. `9` | **Fast Jump** | One-stroke switcher to terminals 1 through 9 |

---

## Tiling Stage & Splits

| Shortcut | Action | Description |
| :--- | :--- | :--- |
| `Ctrl+Shift+B %` | **Split Horizontal** | Splits the active viewport side-by-side (50% / 50%) |
| `Ctrl+Shift+B "` | **Split Vertical** | Splits the active viewport top-and-bottom (50% / 50%) |
| `Ctrl+Shift+B G` | **Quad Grid** | Arranges 4 terminals into a 2x2 grid |
| `Ctrl+Shift+B Z` | **Toggle Zoom** | Maximizes active pane to full stage, or restores previous split |
| `Ctrl+Shift+B B` | **Fold companion** | Folds the companion, the right-hand column, so the stage runs to the window's edge, or unfolds it. The button at the right end of the stage tab bar does the same, and shows an amber dot while the selected terminal has a question waiting in the folded companion. Asking for a companion view, such as Activity or Topos, unfolds it; an agent's question does not. Quay remembers the fold between launches |
| `Ctrl+Shift+B O` | **Cycle Focus** | Moves keyboard focus clockwise to next visible pane |
| `Ctrl+Shift+B X` | **Unsplit** | Collapses splits back to single active view |
| `Ctrl+Shift+B S` | **Swarm builder** | Opens the swarm builder in a stage tab: every swarm preset and the custom roster. Launching a swarm closes the tab |

---

## Development Tools & Engineering Drawers

| Shortcut | Action | Description |
| :--- | :--- | :--- |
| `Ctrl+Shift+B W` | **Create Worktree** | Opens Git Worktree branch creation dialog |
| `Ctrl+Shift+B D` | **Diff lens** | Opens the diff lens on the selected terminal's pull request; with no pull request linked, opens the Source control panel and its repo-wide Diffs, the Visual Diff & File Changes drawer: a log of agents' Edit and Write tool calls |
| `Ctrl+Shift+B I` | **Source control** | Opens the Source control panel: the repository's pull requests and issues, Topos, Diffs and Pre-PR Audit. Picking a pull request or issue opens it in the companion for the selected terminal |
| `Ctrl+Shift+B A` | **Pre-PR Audit** | Opens the Source control panel and runs the Pre-PR Audit Gate: scans changed file names and the git diff for secrets, key files and personal paths |
| `Ctrl+Shift+B H` | **Session History** | Opens the Agents panel on its Session history: search the project's Claude Code sessions, at most 100, and **Resume** one. Group chat seats' sessions are left out |
| `Ctrl+Shift+B Q` | **Next waiting terminal** | Selects the next terminal waiting on you, the next amber dot in the module bar's terminal status list: those waiting on a decision (a haloed dot) first, then agents ready for their next prompt (a plain dot). Every session waiting on you is a row in the Agents panel's **Waiting on you**, in the same order; picking a permission request there opens it in the companion's Activity view, with **Allow once**, **Allow for session** and **Deny**. The count on the module bar's **Agents** icon shows how many wait |
| `Ctrl+Shift+B T` | **Project panel** | Opens the Project panel with its **This project** group focused: Project settings, Open in VS Code, token spend and the logs folder. `Ctrl+Shift+B $` does the same |
| `Ctrl+Shift+B U` | **Check for updates** | Opens the Project panel with **Check for updates** focused, in its **Quay · every project** group |
| `Ctrl+Shift+B R` | **Workflows** | Opens the Workflows panel: the engine strip, then Archon runs, [Machina](../features/machina-praxis.md) work orders and Praxis runs under **Needs you**, **Running** and **Recent**, with **Start** between them. Picking one shows its decision, a card with the **QUAY** badge, in the companion's Run view |
| `Ctrl+Shift+B F` | **Engine strip** | Opens the Workflows panel with its engine strip focused: Archon online or offline, the Factory's Active or Paused switch, Halt (press twice), today's Factory spend and Praxis sign-in |
| `Ctrl+Shift+B P` | **Praxis Builder** | Opens the [Praxis Builder](../features/praxis-builder.md) stage tab, which lists the project's `.praxis/` definitions and shows a graph you can edit on the canvas and in the companion's Inspector, undo with `Ctrl+Z`, redo with `Ctrl+Shift+Z` or `Ctrl+Y`, and save with `Ctrl+S` (`Cmd` on macOS). `Ctrl+F` goes to a node by id or kind, and `Tab`, `Enter`, the arrow keys and `Delete` work the canvas without a mouse. Press `?` in the canvas for the rest of its keys |
| `Ctrl+Shift+B C` | **Topos** | Opens the Topos view, the Git cockpit, in the companion for the selected terminal's repository. Its **Wide** toggle opens it as the Topos lens over the terminal. It needs git 2.36 or newer |
| `Ctrl+Shift+B M` | **Activity** | Opens the Activity view in the companion for the selected terminal: its tool calls and messages, its pending permission request, a card with the **QUAY** badge that shows the request's whole input, and a message strip that sends it a task. Broadcast to all agents is in the command palette |
| `Ctrl+Shift+P` | **Command Palette** | Opens global command launcher and searchable palette. `Ctrl+K` also opens it outside a terminal |
| `Esc` | **Dismiss / Close** | Closes any open modal, dialog, or drawer |

The Diff Inspector is not a branch diff. It lists the Edit and Write tool calls in the newest 500 or so events Quay has received from the event-bridge plugin since it started.
