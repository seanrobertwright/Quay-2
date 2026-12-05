//! A CLI's folder-trust question, as its terminal's screen shows it.
//!
//! Claude Code, Codex and PiG ask whether to trust a folder before their session starts, so
//! none of the turn signals Quay reads for them has fired yet. Quay reads the question off the
//! screen instead: none of them marks it any other way. The words are the CLI's own and may
//! change in any release, so each question is matched narrowly, on whole lines, and names the
//! version it was checked on. Quay never answers it.
//!
//! Antigravity reports its trust question itself, as an OSC 7501 `blocked` state (see
//! `osc7501`). OpenCode 1.19.4 has none.

use super::models::RunKind;

/// One line of a trust question as the screen shows it, with its leading and trailing spaces
/// dropped.
#[derive(Debug)]
enum Line {
    /// The line is exactly this.
    Exact(&'static str),
    /// One of the question's choices: the line is this once the pointer that marks the
    /// selected choice, if there is one, is dropped.
    Choice(&'static str),
}

impl Line {
    fn matches(&self, line: &str) -> bool {
        let line = line.trim();
        match self {
            Line::Exact(text) => line == *text,
            Line::Choice(text) => {
                line.trim_start_matches(|c: char| !c.is_alphanumeric()).trim_start() == *text
            }
        }
    }
}

/// A CLI's folder-trust question: the lines that, all on the screen at once, show it.
#[derive(Debug)]
pub struct TrustQuestion {
    lines: &'static [Line],
    /// A word every chunk that draws the question prints whole, so a chunk without it is read
    /// without looking at the screen.
    word: &'static str,
}

/// Claude Code 2.1.335, in a folder no parent of which is trusted. Matched on the bottom of the
/// dialog (choices and footer) so a short pane where the header scrolled off still matches.
const CLAUDE: TrustQuestion = TrustQuestion {
    lines: &[
        Line::Choice("No, exit"),
        Line::Choice("Yes, I trust this folder"),
        Line::Exact("Enter to confirm \u{00b7} Esc to cancel"),
    ],
    word: "trust",
};

/// Codex 0.172.0, in a Git repository it hasn't trusted, launched without
/// `--dangerously-bypass-approvals-and-sandbox` (Quay's Skip).
const CODEX: TrustQuestion = TrustQuestion {
    lines: &[Line::Exact("Folder access"), Line::Choice("1. Trust and continue")],
    word: "Trust",
};

/// PiG 0.5.1, in a folder with project files (`.pig/settings.json` and the like) and no saved
/// trust decision.
const PIG: TrustQuestion = TrustQuestion {
    lines: &[Line::Exact("Trust project folder?"), Line::Choice("Do not trust")],
    word: "Trust",
};

impl TrustQuestion {
    /// The trust question of `run_kind`'s CLI, or `None` when Quay reads none for it. The group
    /// chat handoff picker's `ASKS_TRUST` (`src/slices/group-chat/handoffView.ts`) names the same
    /// CLIs; keep the two in step.
    pub fn of(run_kind: RunKind) -> Option<&'static TrustQuestion> {
        match run_kind {
            RunKind::Claude => Some(&CLAUDE),
            RunKind::Codex => Some(&CODEX),
            RunKind::Pig => Some(&PIG),
            _ => None,
        }
    }

    /// Whether `chunk` of output may draw the question, so the screen is worth reading.
    pub fn may_draw(&self, chunk: &str) -> bool {
        chunk.contains(self.word)
    }

    /// Whether `screen`, the text a terminal's screen shows, shows the question.
    pub fn shown_on(&self, screen: &str) -> bool {
        self.lines.iter().all(|wanted| screen.lines().any(|line| wanted.matches(line)))
    }
}

