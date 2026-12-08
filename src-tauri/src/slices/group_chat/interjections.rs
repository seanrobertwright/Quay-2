//! Interjections: the operator's messages to the whole room. Pure functions for what the tab sends,
//! the phase a message joins, and the start of every prompt of that phase.

use super::room::Phase;

/// The longest interjection a room takes, in characters.
pub const MAX_INTERJECTION_CHARS: usize = 20_000;

/// Reads an interjection as the tab sends it: trimmed, not blank, and not too long.
pub fn parse_interjection(text: &str) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("Write a message for the room first.".to_string());
    }
    let chars = text.chars().count();
    if chars > MAX_INTERJECTION_CHARS {
        return Err(format!("The message is {chars} characters long; a room takes at most {MAX_INTERJECTION_CHARS}."));
    }
    Ok(text.to_string())
}

/// The phase, and its round, that follows `phase` in `round` in a room whose last round is
/// `last_round` (`RoomState::last_round`) and that runs a Debate when `debate` is set: the one an
/// interjection sent now joins, unless the room goes to its gate instead. Proposals goes to the
/// Debate in a debate room, and nothing after round 0 does. After the Review of the last round that
/// is the deadlock summary. None during the deadlock summary, which only the gate follows.
pub fn next_phase(phase: Phase, round: u32, last_round: u32, debate: bool) -> Option<(Phase, u32)> {
    match phase {
        Phase::Opening => Some((Phase::Proposals, 0)),
        Phase::Proposals if debate => Some((Phase::Debate, 0)),
        Phase::Proposals | Phase::Debate => Some((Phase::Synthesis, 1)),
        Phase::Synthesis => Some((Phase::Review, round)),
        Phase::Review if round >= last_round => Some((Phase::Deadlock, round)),
        Phase::Review => Some((Phase::Synthesis, round + 1)),
        Phase::Deadlock => None,
    }
}

/// `prompt` with `interjections` before it, each word for word and marked as from the operator.
/// With none, the prompt is unchanged.
pub fn with_interjections(prompt: &str, interjections: &[String]) -> String {
    if interjections.is_empty() {
        return prompt.to_string();
    }
    let mut out = String::new();
    for text in interjections {
        out.push_str("A message from the operator, word for word:\n\n");
        out.push_str(text);
        out.push_str("\n\n");
    }
    out.push_str("---\n\n");
    out.push_str(prompt);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_interjection_is_trimmed_and_refused_when_blank_or_too_long() {
        assert_eq!(parse_interjection("  Mind the tests.\n").unwrap(), "Mind the tests.");
        for blank in ["", "   ", "\n\t"] {
            assert_eq!(parse_interjection(blank).unwrap_err(), "Write a message for the room first.");
        }
        assert!(parse_interjection(&"é".repeat(MAX_INTERJECTION_CHARS)).is_ok());
        let err = parse_interjection(&"é".repeat(MAX_INTERJECTION_CHARS + 1)).unwrap_err();
        assert_eq!(err, "The message is 20001 characters long; a room takes at most 20000.");
    }

    #[test]
    fn an_interjection_joins_the_phase_that_follows() {
        let table = [
            ((Phase::Opening, 0), Some((Phase::Proposals, 0))),
            ((Phase::Proposals, 0), Some((Phase::Synthesis, 1))),
            ((Phase::Synthesis, 1), Some((Phase::Review, 1))),
            ((Phase::Review, 1), Some((Phase::Synthesis, 2))),
            ((Phase::Synthesis, 3), Some((Phase::Review, 3))),
            ((Phase::Review, 3), Some((Phase::Deadlock, 3))),
            ((Phase::Deadlock, 3), None),
        ];
        for ((phase, round), expected) in table {
            assert_eq!(next_phase(phase, round, 3, false), expected, "after {phase:?} {round}");
        }
    }

    #[test]
    fn in_a_debate_room_proposals_lead_to_the_debate_and_nothing_after_round_0_does() {
        let table = [
            ((Phase::Opening, 0), Some((Phase::Proposals, 0))),
            ((Phase::Proposals, 0), Some((Phase::Debate, 0))),
            ((Phase::Debate, 0), Some((Phase::Synthesis, 1))),
            ((Phase::Synthesis, 1), Some((Phase::Review, 1))),
            ((Phase::Review, 1), Some((Phase::Synthesis, 2))),
            ((Phase::Review, 3), Some((Phase::Deadlock, 3))),
            ((Phase::Deadlock, 3), None),
        ];
        for ((phase, round), expected) in table {
            assert_eq!(next_phase(phase, round, 3, true), expected, "after {phase:?} {round}");
        }
    }

    #[test]
    fn interjections_start_the_prompt_word_for_word_and_marked_as_from_the_operator() {
        assert_eq!(with_interjections("The prompt.", &[]), "The prompt.");
        let one = with_interjections("The prompt.", &["Don't touch *the* <cache>.".to_string()]);
        assert_eq!(one, "A message from the operator, word for word:\n\nDon't touch *the* <cache>.\n\n---\n\nThe prompt.");
        let two = with_interjections("P", &["First.".to_string(), "Second.".to_string()]);
        assert_eq!(
            two,
            "A message from the operator, word for word:\n\nFirst.\n\n\
             A message from the operator, word for word:\n\nSecond.\n\n---\n\nP"
        );
    }
}
