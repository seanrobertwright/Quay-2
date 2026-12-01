//! The gate plan's Reservations section at a Consensus gate. The spec defines Reservations as the
//! reasons seats gave alongside an Agree, word for word and labelled with seat names, and the gate
//! plan as the agreed draft word for word. The Synthesizer writes its draft before the final Review
//! whose Agree answers carry those reasons, so Quay itself fills Reservations at the gate from that
//! Review, and no model writes it. The other five sections stay the agreed draft, word for word.

use super::replies::parse_verdict;

/// What Reservations says when no seat gave a reason with its Agree in the final Review.
pub const NO_RESERVATIONS: &str = "No seat gave a reason with its Agree in the final Review.";

/// One seat's reason given with its Agree, labelled with the seat's name.
#[derive(Debug, Clone, PartialEq)]
pub struct Reservation {
    pub seat: String,
    pub reason: String,
}

/// The heading of the section Quay fills.
const RESERVATIONS_HEADING: &str = "## Reservations";

/// The reason an Agree answer gave above its verdict line, word for word: every line before the
/// verdict line, without the blank lines around it. None for an answer that gave only its verdict
/// line, or that doesn't end in one.
pub fn agree_reason(reply: &str) -> Option<String> {
    parse_verdict(reply)?;
    let lines: Vec<&str> = reply.lines().collect();
    let verdict_at = lines.iter().rposition(|line| !line.trim().is_empty())?;
    let reason = lines[..verdict_at].join("\n");
    let reason = reason.trim_end().trim_start_matches(['\n', '\r']);
    (!reason.trim().is_empty()).then(|| reason.to_string())
}

/// `plan`, an agreed draft, with its Reservations section holding `reservations` instead: each seat's
/// reason under its seat's name, in the order given, or `NO_RESERVATIONS` when there are none.
/// Everything before the section is kept word for word. Reservations is a draft's last section, and
/// no line of a section the Synthesizer wrote can be its heading, so the section is found from the
/// end; a plan without it gets the section added.
pub fn with_reservations(plan: &str, reservations: &[Reservation]) -> String {
    let body = if reservations.is_empty() {
        NO_RESERVATIONS.to_string()
    } else {
        reservations
            .iter()
            .map(|Reservation { seat, reason }| format!("### {seat}\n\n{reason}"))
            .collect::<Vec<_>>()
            .join("\n\n")
    };
    let kept = match plan.rfind(&format!("\n{RESERVATIONS_HEADING}")) {
        Some(at) => &plan[..=at],
        None if plan.starts_with(RESERVATIONS_HEADING) => "",
        None => return format!("{plan}\n\n{RESERVATIONS_HEADING}\n\n{body}"),
    };
    format!("{kept}{RESERVATIONS_HEADING}\n\n{body}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_agree_reason_is_the_reply_above_its_verdict_line_word_for_word() {
        let table: [(&str, Option<&str>); 7] = [
            ("Keep it small.\nVERDICT: AGREE", Some("Keep it small.")),
            ("\n\n  Indented first.\n\nSecond paragraph.  \n\nVERDICT: AGREE\n\n", Some("  Indented first.\n\nSecond paragraph.")),
            ("VERDICT: AGREE", None),
            ("\n\nVERDICT: AGREE\n", None),
            ("   \n\t\nVERDICT: AGREE", None),
            ("No verdict here.", None),
            ("Mentions VERDICT: AGREE early.\nVERDICT: AGREE", Some("Mentions VERDICT: AGREE early.")),
        ];
        for (reply, want) in table {
            assert_eq!(agree_reason(reply).as_deref(), want, "{reply:?}");
        }
    }

    const PLAN: &str = "## Problem\n\nWhy is it slow?\n\n## Agreed approach\n\nCache.\n\n## Rationale\n\nr\n\n\
                        ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nThe Synthesizer's words.";
    const BEFORE: &str = "## Problem\n\nWhy is it slow?\n\n## Agreed approach\n\nCache.\n\n## Rationale\n\nr\n\n\
                          ## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n";

    #[test]
    fn reservations_hold_each_reason_under_its_seat_s_name_and_the_rest_of_the_plan_is_kept() {
        let reasons = vec![
            Reservation { seat: "Claude 1".to_string(), reason: "Watch memory.".to_string() },
            Reservation { seat: "Codex".to_string(), reason: "Two\n\nparagraphs.".to_string() },
        ];
        assert_eq!(
            with_reservations(PLAN, &reasons),
            format!("{BEFORE}## Reservations\n\n### Claude 1\n\nWatch memory.\n\n### Codex\n\nTwo\n\nparagraphs.")
        );
    }

    #[test]
    fn with_no_reasons_reservations_say_none_were_given() {
        assert_eq!(with_reservations(PLAN, &[]), format!("{BEFORE}## Reservations\n\n{NO_RESERVATIONS}"));
    }

    #[test]
    fn a_problem_that_names_the_heading_is_left_alone() {
        let plan = PLAN.replace("Why is it slow?", "Why is it slow?\n## Reservations\nquoted");
        let out = with_reservations(&plan, &[]);
        assert!(out.starts_with("## Problem\n\nWhy is it slow?\n## Reservations\nquoted\n\n## Agreed approach"), "{out}");
        assert!(out.ends_with(&format!("k\n\n## Reservations\n\n{NO_RESERVATIONS}")), "{out}");
    }
}
