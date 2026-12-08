//! The Markdown renderers and the suggested file name, as table tests.

use super::*;
use crate::dates::utc_day;
use crate::slices::group_chat::adapters::Usage;
use crate::slices::group_chat::deadlock::{DeadlockOption, DeadlockSummary, Objection};
use crate::slices::group_chat::replies::{Draft, Verdict};
use crate::slices::group_chat::room::{
    synthesizer_seat, Cli, Entry, Facts, Gate, GateResult, Phase, RoomId, RoomSetup, RoomState, RoomStatus, PauseReason,
    RoomView, Seat, SeatVerdict, TreeChange,
};
use crate::slices::group_chat::tree_check::TreeSnapshot;

/// 2026-12-01T15:30:00Z.
const DEC_1: i64 = 1_796_139_000_000;

const PROBLEM: &str = "Why is the build slow?";

/// A draft plan as the room keeps it, with `approach` as its agreed approach.
fn plan(approach: &str) -> String {
    format!(
        "## Problem\n\n{PROBLEM}\n\n## Agreed approach\n\n{approach}\n\n## Rationale\n\nr\n\n## Work breakdown\n\n1. Do it.\n\n## Risks and open questions\n\nk\n\n## Reservations\n\nNone."
    )
}

fn usage(input_tokens: u64, output_tokens: u64, cost_usd: Option<f64>) -> Usage {
    Usage { input_tokens, output_tokens, cost_usd }
}

fn reply(phase: Phase, round: u32, seat_id: &str, text: &str, verdict: Option<Verdict>) -> Entry {
    Entry::Reply {
        at_ms: 2,
        phase,
        round,
        seat_id: seat_id.to_string(),
        text: text.to_string(),
        truncated: false,
        usage: usage(100, 20, Some(0.01)),
        verdict,
        to: Vec::new(),
    }
}

fn prompt(phase: Phase, round: u32, text: &str) -> Entry {
    Entry::Prompt { at_ms: 1, phase, round, seat_id: None, text: text.to_string() }
}

/// A room of two Claude participants on `PROBLEM`, in `E:\Projects\alpha`, Running in Proposals,
/// with `transcript`.
fn room(transcript: Vec<Entry>) -> RoomView {
    RoomView {
        state: RoomState {
            id: RoomId::parse("0193d1f2-7a6b-4c8d-9e0f-1a2b3c4d5e6f").unwrap(),
            folder: r"E:\Projects\alpha".to_string(),
            project_folder: None,
            created_at_ms: DEC_1 - 3_600_000,
            status: RoomStatus::Running,
            status_since_ms: DEC_1 - 3_600_000,
            phase: Phase::Proposals,
            round: 0,
            setup: RoomSetup { problem: PROBLEM.to_string(), round_cap: 3, turn_timeout_minutes: 10, debate: false },
            seats: vec![
                Seat::new("seat-1".to_string(), "Claude 1".to_string(), Cli::Claude),
                Seat::new("seat-2".to_string(), "Claude 2".to_string(), Cli::Claude),
            ],
            synthesizer: synthesizer_seat(Cli::Claude),
            draft: None,
            gate: None,
            turns: Vec::new(),
            tree_snapshot: TreeSnapshot::default(),
            exported_paths: Vec::new(),
            tree_change: None,
            pause_reason: None,
            stopping: false,
            strays: Vec::new(),
            pending_interjections: Vec::new(),
            budget_usd: None,
            budget_notice: false,
            going_to_gate: None,
            plan_edit: None,
            extra_rounds: 0,
            round_limit: None,
            handoff: None,
            work_orders: None,
            cut_off_turns: 0,
            cut_off_seat_ids: Vec::new(),
            save_error: None,
            resume_to: None,
            codex_windows_sandbox: None,
        },
        transcript,
    }
}

/// The transcript of a room that ran one round: proposals, a draft, an interjection and a Review in
/// which Claude 1 agreed and Claude 2 gave `second`.
fn one_round(second: Verdict) -> Vec<Entry> {
    let second_text = if second == Verdict::Agree { "Yes.\nVERDICT: AGREE" } else { "No tests.\nVERDICT: OBJECT" };
    vec![
        Entry::Problem { at_ms: 1, text: PROBLEM.to_string() },
        prompt(Phase::Proposals, 0, "Propose."),
        reply(Phase::Proposals, 0, "seat-1", "Cache the index.", None),
        reply(Phase::Proposals, 0, "seat-2", "Shard the build.", None),
        prompt(Phase::Synthesis, 1, "You are the Synthesizer."),
        Entry::Draft {
            at_ms: 3,
            round: 1,
            seat_id: "synthesizer".to_string(),
            plan: plan("Cache the index."),
            disagreements: "- Hash or normalise?".to_string(),
            debate_outcome: String::new(),
            usage: usage(300, 50, None),
        },
        Entry::Interjection { at_ms: 3, phase: Phase::Review, round: 1, text: "Mind the tests.".to_string() },
        prompt(Phase::Review, 1, "Review the draft."),
        reply(Phase::Review, 1, "seat-1", "Fine.\nVERDICT: AGREE", Some(Verdict::Agree)),
        reply(Phase::Review, 1, "seat-2", second_text, Some(second)),
    ]
}

/// A room at its gate after `one_round(second)`.
fn gate_room(second: Verdict) -> RoomView {
    let mut view = room(one_round(second));
    let result = if second == Verdict::Agree { GateResult::Consensus } else { GateResult::NoConsensus };
    view.state.status = RoomStatus::AtTheGate;
    view.state.phase = Phase::Review;
    view.state.round = 1;
    view.state.draft =
        Some(Draft { plan: plan("Cache the index."), disagreements: String::new(), debate_outcome: String::new() });
    view.state.gate = Some(Gate {
        plan: plan("Cache the index."),
        facts: Facts {
            result,
            rounds_run: 1,
            final_verdicts: vec![
                SeatVerdict { seat_id: "seat-1".into(), verdict: Some(Verdict::Agree) },
                SeatVerdict { seat_id: "seat-2".into(), verdict: Some(second) },
            ],
            benched: Vec::new(),
            cut_off_turns: 0,
            plan: None,
            sat_out: None,
            interjections: None,
            spend: None,
            debate_outcome: None,
        },
        deadlock: (second == Verdict::Object).then(|| DeadlockSummary {
            leading_draft: plan("Cache the index."),
            options: vec![DeadlockOption::new(1, "Shard it", "Split the build.", &["seat-2"])],
            objections: vec![Objection { seat_id: "seat-2".into(), text: "No tests.\nVERDICT: OBJECT".into() }],
        }),
    });
    view
}

#[test]
fn the_suggested_name_is_the_date_and_the_first_words_of_the_problem_made_safe() {
    let cases = [
        ("Why is the build slow?", ExportKind::Plan, "2026-12-01-why-is-the-build-slow.md"),
        ("Why is the build slow?", ExportKind::Transcript, "2026-12-01-why-is-the-build-slow-transcript.md"),
        ("  Fix   the\nflaky  tests ",ExportKind::Plan, "2026-12-01-fix-the-flaky-tests.md"),
        ("one two three four five six seven eight", ExportKind::Plan, "2026-12-01-one-two-three-four-five-six.md"),
        (r#"..\..\Windows/system32: <con> "a|b"*?"#, ExportKind::Plan, "2026-12-01-windows-system32-con-a-b.md"),
        ("Café naïve résumé", ExportKind::Plan, "2026-12-01-café-naïve-résumé.md"),
        ("???", ExportKind::Plan, "2026-12-01.md"),
        ("???", ExportKind::Transcript, "2026-12-01-transcript.md"),
        ("", ExportKind::Plan, "2026-12-01.md"),
        ("", ExportKind::Transcript, "2026-12-01-transcript.md"),
    ];
    for (problem, kind, name) in cases {
        assert_eq!(suggested_file_name(problem, kind, utc_day(DEC_1)), name, "for {problem:?} as {kind:?}");
    }
}

#[test]
fn a_long_word_is_cut_so_the_name_stays_short() {
    let name = suggested_file_name(&"a".repeat(500), ExportKind::Plan, utc_day(DEC_1));
    assert!(name.len() <= 80, "{name}");
    assert!(name.starts_with("2026-12-01-aaaa") && name.ends_with(".md"), "{name}");
    let name = suggested_file_name(&"a".repeat(500), ExportKind::Transcript, utc_day(DEC_1));
    assert!(name.len() <= 91, "{name}");
    assert!(name.starts_with("2026-12-01-aaaa") && name.ends_with("a-transcript.md"), "{name}");
}

#[test]
fn a_room_with_no_draft_has_no_plan_to_export() {
    assert_eq!(plan_markdown(&room(one_round(Verdict::Agree)[..4].to_vec()), DEC_1), None);
}

#[test]
fn the_plan_at_a_consensus_gate_has_the_header_the_six_sections_and_the_facts() {
    let expected = [
        "# Group chat plan",
        "",
        "- **Provenance:** Consensus",
        "- **Status:** At the gate",
        r"- **Folder:** `E:\Projects\alpha`",
        "- **Exported:** 2026-12-01T15:30:00.000Z",
        "",
        &plan("Cache the index."),
        "",
        "## Facts",
        "",
        "- **Result:** Consensus",
        "- **Rounds run:** 1",
        "- **Plan:** As agreed",
        "- **Claude 1:** Agree",
        "- **Claude 2:** Agree",
        "- **Interjections:** 1",
        "- **Tokens:** 700 in, 130 out",
        "- **Dollars:** $0.04, with 1 run that reported no cost",
        "",
    ]
    .join("\n");
    assert_eq!(plan_markdown(&gate_room(Verdict::Agree), DEC_1).unwrap(), expected);
}

#[test]
fn the_plan_at_a_no_consensus_gate_is_the_leading_draft_with_the_open_objections_word_for_word() {
    let markdown = plan_markdown(&gate_room(Verdict::Object), DEC_1).unwrap();
    assert!(markdown.contains("- **Provenance:** No consensus: the leading draft\n"), "{markdown}");
    assert!(markdown.contains("## Open objections\n\n### Claude 2\n\nNo tests.\nVERDICT: OBJECT\n\n## Facts"), "{markdown}");
    assert!(markdown.contains("- **Result:** No consensus\n"), "{markdown}");
    assert!(markdown.contains("- **Claude 2:** Object\n"), "{markdown}");
}

#[test]
fn a_draft_before_the_gate_is_exported_with_the_facts_so_far() {
    let mut view = room(one_round(Verdict::Object)[..7].to_vec());
    view.state.phase = Phase::Review;
    view.state.round = 1;
    view.state.seats[1].benched = true;
    let markdown = plan_markdown(&view, DEC_1).unwrap();
    assert!(markdown.contains("- **Provenance:** The draft of round 1, before the gate\n- **Status:** Running\n"), "{markdown}");
    assert!(markdown.contains(&plan("Cache the index.")), "{markdown}");
    assert!(markdown.contains("- **Result:** Not at the gate yet\n- **Rounds run:** 1\n- **Benched:** Claude 2\n"), "{markdown}");
    assert!(!markdown.contains("Open objections"), "{markdown}");
}

#[test]
fn a_value_quay_places_in_its_own_lines_is_escaped() {
    let mut view = gate_room(Verdict::Agree);
    view.state.seats[0].name = "[click](javascript:alert(1)) <b>".to_string();
    view.state.folder = "C:\\a`b\n# Heading".to_string();
    let markdown = plan_markdown(&view, DEC_1).unwrap();
    assert!(markdown.contains(r"- **\[click\]\(javascript:alert\(1\)\) \<b\>:** Agree"), "{markdown}");
    assert!(markdown.contains(r"- **Folder:** `` C:\a`b # Heading ``"), "{markdown}");
}

#[test]
fn the_transcript_holds_the_problem_the_seats_every_phase_in_order_the_spend_and_the_plan_and_facts_at_the_end() {
    let plan = plan("Cache the index.");
    let expected = [
        "# Group chat transcript",
        "",
        "- **Status:** At the gate",
        r"- **Folder:** `E:\Projects\alpha`",
        "- **Started:** 2026-12-01T14:30:00.000Z",
        "- **Exported:** 2026-12-01T15:30:00.000Z",
        "",
        "## Problem",
        "",
        PROBLEM,
        "",
        "## Seats",
        "",
        "- **Claude 1:** participant on Claude",
        "- **Claude 2:** participant on Claude",
        "- **Synthesizer:** Synthesizer on Claude",
        "",
        "## Proposals",
        "",
        "### Claude 1",
        "",
        "Cache the index.",
        "",
        "### Claude 2",
        "",
        "Shard the build.",
        "",
        "## Round 1: Synthesis",
        "",
        "### Synthesizer: draft",
        "",
        &plan,
        "",
        "#### Open disagreements",
        "",
        "- Hash or normalise?",
        "",
        "> **Interjection from the operator, for Round 1: Review**",
        ">",
        "> Mind the tests.",
        "",
        "## Round 1: Review",
        "",
        "### Claude 1: Agree",
        "",
        "Fine.\nVERDICT: AGREE",
        "",
        "### Claude 2: Agree",
        "",
        "Yes.\nVERDICT: AGREE",
        "",
        "## Spend",
        "",
        "| Seat | CLI | Input tokens | Output tokens | Dollars |",
        "| --- | --- | --- | --- | --- |",
        "| Claude 1 | Claude | 200 | 40 | $0.02 |",
        "| Claude 2 | Claude | 200 | 40 | $0.02 |",
        "| Synthesizer | Claude | 300 | 50 | not reported |",
        "| All seats |  | 700 | 130 | $0.04, with 1 run that reported no cost |",
        "",
        "## Plan",
        "",
        "- **Provenance:** Consensus",
        "",
        &plan,
        "",
        "## Facts",
        "",
        "- **Result:** Consensus",
        "- **Rounds run:** 1",
        "- **Plan:** As agreed",
        "- **Claude 1:** Agree",
        "- **Claude 2:** Agree",
        "- **Interjections:** 1",
        "- **Tokens:** 700 in, 130 out",
        "- **Dollars:** $0.04, with 1 run that reported no cost",
        "",
    ]
    .join("\n");
    assert_eq!(transcript_markdown(&gate_room(Verdict::Agree), DEC_1), expected);
}

#[test]
fn the_transcript_shows_quays_notices_in_order_and_a_room_with_no_draft_says_so() {
    let (proposals, review) = (Phase::Proposals, Phase::Review);
    let transcript = vec![
        Entry::Problem { at_ms: 1, text: PROBLEM.to_string() },
        prompt(proposals, 0, "Propose."),
        Entry::Failed {
            at_ms: 2,
            phase: proposals,
            round: 0,
            seat_id: "seat-2".into(),
            reason: "The run timed out".into(),
            retry_at_ms: Some(DEC_1),
        },
        Entry::Reprompt { at_ms: 2, phase: review, round: 1, seat_id: "seat-1".into(), text: "End with a verdict.".into() },
        reply(review, 1, "seat-1", "Hmm.", None),
        Entry::SatOut { at_ms: 3, phase: proposals, round: 0, seat_id: "seat-2".into(), reason: "[no answer](x)".into() },
        Entry::Benched { at_ms: 3, phase: review, round: 1, seat_id: "seat-2".into() },
        Entry::Paused { at_ms: 4, phase: review, round: 1, reason: PauseReason::TooFewAnswers },
        Entry::Paused { at_ms: 4, phase: review, round: 1, reason: PauseReason::Interrupted },
        Entry::TreeChange {
            at_ms: 5,
            change: TreeChange {
                phase: review,
                round: 1,
                seat_ids: vec!["seat-1".into()],
                files: vec!["src/main.rs".into()],
                more_files: 2,
                head_moved: true,
                error: None,
            },
        },
        Entry::BudgetNotice { at_ms: 6, spent_usd: 8.0, budget_usd: 10.0 },
        Entry::BudgetReached { at_ms: 7, spent_usd: 10.126, budget_usd: 10.0 },
        Entry::BudgetSet { at_ms: 8, budget_usd: Some(15.0) },
        Entry::BudgetSet { at_ms: 9, budget_usd: None },
        Entry::GoingToGate { at_ms: 10 },
    ];
    let mut interrupted = room(transcript);
    interrupted.state.cut_off_turns = 2;
    let markdown = transcript_markdown(&interrupted, DEC_1);
    assert!(markdown.contains("- **Turns cut off when Quay stopped:** 2\n"), "{markdown}");
    let expected_in_order = [
        "## Proposals\n\n> **Notice:** Claude 2's run in Proposals failed: The run timed out. Quay retries it at 2026-12-01T15:30:00.000Z.\n\n",
        "> **Notice:** Quay couldn't read Claude 1's reply in Round 1: Review and asked once more:\n>\n> End with a verdict.\n\n",
        "## Round 1: Review\n\n### Claude 1: no verdict line\n\nHmm.\n\n",
        "> **Notice:** Claude 2 sat out Proposals: \\[no answer\\]\\(x\\).\n\n",
        "> **Notice:** Claude 2 is benched after sitting out two phases in a row, the second Round 1: Review.\n\n",
        "> **Notice:** Quay paused the room after Round 1: Review: fewer than 2 participants answered.\n\n",
        "> **Notice:** Quay paused the room after Round 1: Review: Quay stopped while the room was running.\n\n",
        "> **Notice:** The working tree changed during Round 1: Review, and Quay paused the room.\n> - HEAD names another commit.\n> - `src/main.rs`\n> - and 2 more\n\n",
        "> **Notice:** Spend reached 80% of the budget: $8.00 of $10.00.\n\n",
        "> **Notice:** The budget was reached, and Quay paused the room: $10.13 of $10.00.\n\n",
        "> **Notice:** The operator set the budget to $15.00.\n\n",
        "> **Notice:** The operator cleared the budget.\n\n",
        "> **Notice:** The operator chose Go to the gate now.\n\n",
        "## Plan\n\nThe Synthesizer wrote no draft.\n\n## Facts\n\n- **Result:** Not at the gate yet\n",
    ];
    let mut from = 0;
    for part in expected_in_order {
        let at = markdown[from..].find(part).unwrap_or_else(|| panic!("{part:?} is missing after byte {from} of:\n{markdown}"));
        from += at + part.len();
    }
}

#[test]
fn the_transcript_of_a_no_consensus_gate_has_the_deadlock_summary_and_the_open_objections() {
    let mut view = gate_room(Verdict::Object);
    view.transcript.push(prompt(Phase::Deadlock, 1, "Summarise the deadlock."));
    view.transcript.push(Entry::Deadlock {
        at_ms: 6,
        round: 1,
        seat_id: "synthesizer".into(),
        text: "## Competing options\n\n### Option 1: Shard it".into(),
        truncated: false,
        usage: usage(10, 5, Some(0.5)),
        options: Vec::new(),
    });
    let markdown = transcript_markdown(&view, DEC_1);
    assert!(
        markdown.contains("## Deadlock summary\n\n### Synthesizer: deadlock summary\n\n## Competing options\n\n### Option 1: Shard it\n\n## Spend"),
        "{markdown}"
    );
    assert!(markdown.contains("| Synthesizer | Claude | 310 | 55 | $0.50, with 1 run that reported no cost |"), "{markdown}");
    assert!(markdown.contains("## Open objections\n\n### Claude 2\n\nNo tests.\nVERDICT: OBJECT\n\n## Facts"), "{markdown}");
}

#[test]
fn an_extra_round_shows_as_a_notice_and_the_plan_says_where_it_came_from() {
    let mut view = gate_room(Verdict::Object);
    view.transcript.push(Entry::ExtraRound { at_ms: 5, round: 2, action: ExtraRoundAction::SendToReview, from_gate: GateResult::Consensus });
    view.transcript.push(Entry::Draft {
        at_ms: 5,
        round: 2,
        seat_id: "operator".to_string(),
        plan: plan("Mine."),
        disagreements: String::new(),
        debate_outcome: String::new(),
        usage: usage(0, 0, Some(0.0)),
    });
    view.transcript.push(Entry::ExtraRound { at_ms: 6, round: 3, action: ExtraRoundAction::AnotherRound, from_gate: GateResult::NoConsensus });
    let markdown = transcript_markdown(&view, DEC_1);
    assert!(markdown.contains("### The operator: draft\n\n"), "{markdown}");
    assert!(markdown.contains("> **Notice:** At the gate, the operator sent an edited plan to Review: round 2.\n"), "{markdown}");
    assert!(markdown.contains("> **Notice:** At the gate, the operator asked for another round: round 3.\n"), "{markdown}");

    let table = [
        (None, "No consensus: the leading draft", "Not chosen yet"),
        (Some(PlanSource::LeadingDraft), "Chosen at a No-consensus gate: the leading draft", "Chosen: the leading draft"),
        (Some(PlanSource::Option { number: 1 }), "Chosen at a No-consensus gate: option 1", "Chosen from option 1"),
        (Some(PlanSource::EditedByOperator), "Approved as edited by the operator", "Edited by the operator"),
    ];
    for (source, provenance, plan_line) in table {
        view.state.gate.as_mut().unwrap().facts.plan = source;
        let markdown = plan_markdown(&view, DEC_1).unwrap();
        assert!(markdown.contains(&format!("- **Provenance:** {provenance}\n")), "{markdown}");
        assert!(markdown.contains(&format!("- **Plan:** {plan_line}\n")), "{markdown}");
    }
    // The plan written is the operator's pick
    view.state.gate.as_mut().unwrap().facts.plan = Some(PlanSource::Option { number: 1 });
    let markdown = plan_markdown(&view, DEC_1).unwrap();
    assert!(markdown.contains("## Agreed approach\n\n**Option 1: Shard it**\n\nSplit the build.\n\n## Rationale"), "{markdown}");
}

/// `gate_room(Verdict::Agree)` whose gate holds the facts Quay writes from the room's record: Claude
/// 2 sat out Proposals and Review 1, the operator sent two interjections, and Claude 2 is unpriced.
fn gate_room_with_record_facts() -> RoomView {
    use crate::slices::group_chat::gate_facts::{InterjectionFact, PhaseRound, SatOutSeat, SpendTotals, UnpricedSeat};
    let mut view = gate_room(Verdict::Agree);
    let facts = &mut view.state.gate.as_mut().unwrap().facts;
    facts.sat_out = Some(vec![SatOutSeat {
        seat_id: "seat-2".into(),
        phases: vec![PhaseRound { phase: Phase::Proposals, round: 0 }, PhaseRound { phase: Phase::Review, round: 1 }],
    }]);
    facts.interjections = Some(vec![
        InterjectionFact { joined: PhaseRound { phase: Phase::Synthesis, round: 1 }, text: "Mind the tests.".into() },
        InterjectionFact { joined: PhaseRound { phase: Phase::Review, round: 1 }, text: "Keep it small.\nNo new crates.".into() },
    ]);
    facts.spend = Some(SpendTotals {
        input_tokens: 1_200,
        output_tokens: 300,
        cost_usd: 0.75,
        unpriced: vec![UnpricedSeat { seat_id: "seat-2".into(), input_tokens: 3_000, output_tokens: 400 }],
    });
    view
}

#[test]
fn the_facts_at_a_gate_hold_the_seats_that_sat_out_the_interjections_word_for_word_and_the_spend_totals() {
    let expected = [
        "## Facts",
        "",
        "- **Result:** Consensus",
        "- **Rounds run:** 1",
        "- **Plan:** As agreed",
        "- **Claude 1:** Agree",
        "- **Claude 2:** Agree",
        "- **Sat out:** Claude 2, in Proposals and Round 1: Review",
        "- **Interjections:** 2",
        "- **Tokens:** 1200 in, 300 out",
        "- **Dollars:** $0.75",
        "- **Unpriced, not counted in the dollars:** Claude 2, 3000 in, 400 out",
        "",
        "### Interjections",
        "",
        "> **For Round 1: Synthesis**",
        ">",
        "> Mind the tests.",
        "",
        "> **For Round 1: Review**",
        ">",
        "> Keep it small.",
        "> No new crates.",
        "",
    ]
    .join("\n");
    let view = gate_room_with_record_facts();
    let plan = plan_markdown(&view, DEC_1).unwrap();
    assert!(plan.ends_with(&expected), "{plan}");
    let transcript = transcript_markdown(&view, DEC_1);
    assert!(transcript.ends_with(&expected), "{transcript}");
}

#[test]
fn a_gate_where_no_seat_sat_out_and_the_operator_sent_nothing_says_so() {
    use crate::slices::group_chat::gate_facts::SpendTotals;
    let mut view = gate_room(Verdict::Agree);
    let facts = &mut view.state.gate.as_mut().unwrap().facts;
    facts.sat_out = Some(Vec::new());
    facts.interjections = Some(Vec::new());
    facts.spend = Some(SpendTotals { input_tokens: 10, output_tokens: 2, cost_usd: 0.0, unpriced: Vec::new() });
    let plan = plan_markdown(&view, DEC_1).unwrap();
    assert!(
        plan.ends_with("- **Sat out:** No seat\n- **Interjections:** None\n- **Tokens:** 10 in, 2 out\n- **Dollars:** $0.00\n"),
        "{plan}"
    );
    // A seat that sat out and was benched is named on the Benched line only
    view.state.seats[1].benched = true;
    view.state.gate.as_mut().unwrap().facts.benched = vec!["seat-2".into()];
    let plan = plan_markdown(&view, DEC_1).unwrap();
    assert!(plan.contains("- **Benched:** Claude 2\n- **Sat out:** No other seat\n"), "{plan}");
}

#[test]
fn a_phase_whose_prompts_each_went_to_one_seat_opens_its_section_before_its_notices() {
    let own = |seat_id: &str| Entry::Prompt {
        at_ms: 1,
        phase: Phase::Proposals,
        round: 0,
        seat_id: Some(seat_id.to_string()),
        text: format!("In this room your name is {seat_id}."),
    };
    let transcript = vec![
        Entry::Problem { at_ms: 1, text: PROBLEM.to_string() },
        own("seat-1"),
        own("seat-2"),
        Entry::Failed { at_ms: 2, phase: Phase::Proposals, round: 0, seat_id: "seat-2".into(), reason: "It timed out".into(), retry_at_ms: None },
        reply(Phase::Proposals, 0, "seat-1", "Cache the index.", None),
    ];
    let markdown = transcript_markdown(&room(transcript), DEC_1);
    let part = "## Proposals\n\n> **Notice:** Claude 2's run in Proposals failed: It timed out.\n\n### Claude 1\n\nCache the index.";
    assert!(markdown.contains(part), "{markdown}");
    assert_eq!(markdown.matches("## Proposals").count(), 1, "{markdown}");
}

#[test]
fn transcript_export_carries_debate_replies_in_full_with_to_lines_and_synthesis_1_debate_outcome() {
    let long_reply = format!("## To Claude 2\n\n{}", (0..620).map(|i| format!("w{i}")).collect::<Vec<_>>().join(" "));
    let mut view = room(vec![
        Entry::Problem { at_ms: 1, text: PROBLEM.to_string() },
        prompt(Phase::Proposals, 0, "Propose."),
        reply(Phase::Proposals, 0, "seat-1", "Cache the index.", None),
        reply(Phase::Proposals, 0, "seat-2", "Shard the build.", None),
        Entry::Prompt { at_ms: 2, phase: Phase::Debate, round: 0, seat_id: Some("seat-1".into()), text: "Debate.".into() },
        Entry::Reply {
            at_ms: 3,
            phase: Phase::Debate,
            round: 0,
            seat_id: "seat-1".into(),
            text: long_reply.clone(),
            truncated: false,
            usage: usage(20, 10, Some(0.01)),
            verdict: None,
            to: vec!["Claude 2".into(), "Carol".into()],
        },
        prompt(Phase::Synthesis, 1, "Synthesize."),
        Entry::Draft {
            at_ms: 4,
            round: 1,
            seat_id: "synthesizer".into(),
            plan: plan("Cache the index."),
            disagreements: "- Hash or normalise?".into(),
            debate_outcome: "Changed the draft:\n- Added retry (Claude 1)\nStill unresolved:\n- None".into(),
            usage: usage(300, 50, None),
        },
        prompt(Phase::Synthesis, 2, "Synthesize 2."),
        Entry::Draft {
            at_ms: 5,
            round: 2,
            seat_id: "synthesizer".into(),
            plan: plan("Cache the index v2."),
            disagreements: "None".into(),
            debate_outcome: String::new(),
            usage: usage(300, 50, None),
        },
    ]);
    view.state.setup.debate = true;
    let markdown = transcript_markdown(&view, DEC_1);

    // Debate heading, seat name, "to ..." line, and reply text in full (not cut at 600 words)
    let expected_reply = format!("## Debate\n\n### Claude 1\n\nto Claude 2, Carol\n\n{long_reply}");
    assert!(markdown.contains(&expected_reply), "{markdown}");
    assert!(markdown.contains("w619"), "Debate reply is written in full");

    // Synthesis 1 carries #### Debate outcome after #### Open disagreements, with Quay's no-reply line
    let dis_at = markdown.find("#### Open disagreements\n\n- Hash or normalise?").unwrap();
    let out_at = markdown
        .find("#### Debate outcome\n\nChanged the draft:\n- Added retry (Claude 1)\nStill unresolved:\n- None\n\nNo Debate reply from Claude 2.")
        .expect(&markdown);
    assert!(dis_at < out_at, "{markdown}");
    // Round 2 draft carries no Debate outcome block
    assert_eq!(markdown.matches("#### Debate outcome").count(), 1, "{markdown}");

    // Empty debate_outcome with a reply shows the empty wording + no-reply line
    if let Entry::Draft { debate_outcome, .. } = &mut view.transcript[7] {
        debate_outcome.clear();
    }
    let empty_md = transcript_markdown(&view, DEC_1);
    assert!(
        empty_md.contains("#### Debate outcome\n\nThe Synthesizer gave no debate outcome.\n\nNo Debate reply from Claude 2."),
        "{empty_md}"
    );

    // No seat sent a Debate reply -> "No seat sent a Debate reply." in the outcome's place
    view.transcript.remove(5);
    let none_md = transcript_markdown(&view, DEC_1);
    assert!(none_md.contains("#### Debate outcome\n\nNo seat sent a Debate reply.\n\n"), "{none_md}");
    assert!(!none_md.contains("The Synthesizer gave no debate outcome."), "{none_md}");
}

#[test]
fn transcript_export_without_debate_has_no_debate_section_or_debate_outcome() {
    let markdown = transcript_markdown(&gate_room(Verdict::Agree), DEC_1);
    assert!(!markdown.contains("## Debate"), "{markdown}");
    assert!(!markdown.contains("#### Debate outcome"), "{markdown}");
    assert!(!markdown.contains("No Debate reply"), "{markdown}");
    assert!(!markdown.contains("No seat sent a Debate reply"), "{markdown}");
}
