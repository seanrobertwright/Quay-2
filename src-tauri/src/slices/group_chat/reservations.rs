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
            .map(|Reservation { seat, reason }| format!("### {seat}\n\n{}", written_reason(reason)))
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

/// `reason` as Reservations holds it. A seat's reason is its own Markdown, so one with a line that
/// could be read as a heading (a line starting with `#`, or one of only `=` or only `-`, which
/// underlines a heading), or with a code fence of its own, which hides such a line from a Markdown
/// reader but not from one that reads lines, is written as a code block inside a quote: every line starts
/// with `>`, so no reader of the plan's lines takes one for a section, and the fence, longer than
/// any run of backticks in the reason, keeps a Markdown reader from drawing a heading. Between the
/// quote marks and the fence its words are the seat's, byte for byte. Any other reason is written
/// as it is.
fn written_reason(reason: &str) -> String {
    let risky = reason.lines().map(str::trim).any(|line| {
        line.starts_with('#')
            || line.starts_with("```")
            || line.starts_with("~~~")
            || (!line.is_empty() && (line.chars().all(|c| c == '=') || line.chars().all(|c| c == '-')))
    });
    if !risky {
        return reason.to_string();
    }
    let longest_run = reason.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    let fence = "`".repeat((longest_run + 1).max(3));
    std::iter::once(fence.as_str())
        .chain(reason.lines())
        .chain(std::iter::once(fence.as_str()))
        .map(|line| if line.is_empty() { ">".to_string() } else { format!("> {line}") })
        .collect::<Vec<_>>()
        .join("\n")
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

    /// A reason with a line that could be read as a heading, or with a code fence of its own, is
    /// written as a quoted code block, fenced longer than any run of backticks in it, so its words
    /// stay as the seat wrote them and none of its lines starts like a heading.
    #[test]
    fn a_reason_is_written_so_that_none_of_its_lines_is_a_heading_and_its_words_stay() {
        let table: [(&str, &str, &str); 6] = [
            ("none", "Watch memory.\n\n- one\n- two", "Watch memory.\n\n- one\n- two"),
            ("a heading", "## Review\n\nKeep it small.", "> ```\n> ## Review\n>\n> Keep it small.\n> ```"),
            (
                "a fenced code block",
                "Run this:\n\n```sh\n# clean first\ncargo clean\n```",
                "> ````\n> Run this:\n>\n> ```sh\n> # clean first\n> cargo clean\n> ```\n> ````",
            ),
            ("an indented heading", "   # Work breakdown\n1. Extra task.", "> ```\n>    # Work breakdown\n> 1. Extra task.\n> ```"),
            ("an underlined heading", "Review\n------\nfine", "> ```\n> Review\n> ------\n> fine\n> ```"),
            ("a tilde fence", "~~~\n## Reservations\n~~~", "> ```\n> ~~~\n> ## Reservations\n> ~~~\n> ```"),
        ];
        for (case, reason, written) in table {
            let reasons = [Reservation { seat: "Claude 1".to_string(), reason: reason.to_string() }];
            assert_eq!(
                with_reservations(PLAN, &reasons),
                format!("{BEFORE}## Reservations\n\n### Claude 1\n\n{written}"),
                "a reason with {case}"
            );
        }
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
