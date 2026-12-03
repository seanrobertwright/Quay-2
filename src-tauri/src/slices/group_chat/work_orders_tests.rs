use super::*;

/// A reply of two drafts, the second depending on the first, as `deps` and `paths` set them.
fn two(deps: &str, paths: &str) -> String {
    format!(
        r#"[{{"title":"Normalise paths","objective":"Key on the normalised path.","allowed_output_paths":["src/cache/**"],"depends_on":[]}},
{{"title":"Add a test","objective":"Cover the miss.","allowed_output_paths":{paths},"depends_on":{deps}}}]"#
    )
}

#[test]
fn work_order_drafts_with_a_cycle_an_unknown_dependency_or_an_absolute_path_are_rejected_at_the_parse() {
    let table: [(&str, String, &str); 9] = [
        ("a cycle", r#"[{"title":"A","objective":"a","allowed_output_paths":["a"],"depends_on":[2]},{"title":"B","objective":"b","allowed_output_paths":["b"],"depends_on":[1]}]"#.to_string(), "cycle"),
        ("a task depending on itself", two("[2]", r#"["tests/**"]"#), "cycle"),
        ("an unknown dependency", two("[3]", r#"["tests/**"]"#), "unknown"),
        ("a dependency on task 0", two("[0]", r#"["tests/**"]"#), "unknown"),
        ("a Windows absolute path", two("[1]", r#"["C:\\repo\\tests"]"#), "absolute"),
        ("a Unix absolute path", two("[1]", r#"["/etc/passwd"]"#), "absolute"),
        ("a UNC path", two("[1]", r#"["\\\\server\\share"]"#), "absolute"),
        ("a path out of the repository", two("[1]", r#"["../other/**"]"#), "repository"),
        ("an empty path", two("[1]", r#"["  "]"#), "empty"),
    ];
    for (what, reply, says) in table {
        let error = parse_drafts(&reply, 2).expect_err(what);
        assert!(error.to_lowercase().contains(says), "{what}: {error}");
    }
}

#[test]
fn a_reply_with_one_draft_per_task_is_read_with_its_dependencies_as_task_numbers() {
    let reply = format!("Here are the drafts.\n\n```json\n{}\n```\n", two("[1]", r#"["tests/cache.rs", "src\\cache\\mod.rs"]"#));
    let drafts = parse_drafts(&reply, 2).unwrap();
    assert_eq!(drafts.len(), 2);
    assert_eq!(drafts[0].title, "Normalise paths");
    assert_eq!(drafts[0].objective, "Key on the normalised path.");
    assert_eq!(drafts[0].allowed_output_paths, vec!["src/cache/**".to_string()]);
    assert!(drafts[0].depends_on.is_empty());
    assert_eq!(drafts[1].depends_on, vec![1]);
    assert_eq!(drafts[1].allowed_output_paths, vec!["tests/cache.rs".to_string(), "src/cache/mod.rs".to_string()]);
}

#[test]
fn a_reply_without_its_shape_is_rejected_with_what_was_wrong() {
    let table: [(&str, String, &str); 7] = [
        ("no JSON", "I couldn't do it.".to_string(), "json"),
        ("broken JSON", "[{\"title\": ".to_string(), "json"),
        ("too few drafts", r#"[{"title":"A","objective":"a","allowed_output_paths":["a"],"depends_on":[]}]"#.to_string(), "2"),
        ("a blank title", two("[1]", r#"["t"]"#).replace("Add a test", " "), "title"),
        ("no allowed path", two("[1]", "[]"), "path"),
        ("a later dependency", two("[]", r#"["t"]"#).replacen(r#""depends_on":[]"#, r#""depends_on":[2]"#, 1).replacen(r#""depends_on":[]"#, "\"depends_on\":[]", 1), "later"),
        ("a dependency that isn't a number", two(r#"["one"]"#, r#"["t"]"#), "json"),
    ];
    for (what, reply, says) in table {
        let error = parse_drafts(&reply, 2).expect_err(what);
        assert!(error.to_lowercase().contains(says), "{what}: {error}");
    }
}

#[test]
fn the_tasks_are_the_numbered_items_of_the_plans_work_breakdown() {
    let plan = "## Problem\n\nSlow build.\n\n## Agreed approach\n\n1. Not a task.\n\n## Rationale\n\nr\n\n\
## Work breakdown\n\n1. Cache the dependencies.\n   Keep the lockfile hash as the key.\n2) Split the test job.\n\nA closing note.\n\n10. Measure it.\n\n\
## Risks and open questions\n\n1. Not a task either.\n\n## Reservations\n\nNone.";
    assert_eq!(
        work_breakdown_tasks(plan),
        vec![
            "Cache the dependencies.\nKeep the lockfile hash as the key.".to_string(),
            "Split the test job.\n\nA closing note.".to_string(),
            "Measure it.".to_string(),
        ]
    );
    assert!(work_breakdown_tasks("## Work breakdown\n\nJust prose.\n\n## Reservations\n\nx").is_empty());
}

#[test]
fn work_order_limits_match_the_review_list() {
    use crate::slices::machina::supervisor::{MAX_BUDGET_USD, MAX_CORRECTIONS_LIMIT};
    let source_path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../src/slices/group-chat/workOrdersView.ts");
    let source = std::fs::read_to_string(&source_path).unwrap();
    let limit = |name: &str| -> f64 {
        let prefix = format!("export const {name} = ");
        let line = source.lines().find_map(|line| line.trim().strip_prefix(prefix.as_str()));
        line.unwrap_or_else(|| panic!("workOrdersView.ts has no {name}")).trim_end_matches(';').replace('_', "").parse().unwrap()
    };

    assert_eq!(limit("MAX_WORK_ORDER_BUDGET"), MAX_BUDGET_USD);
    assert_eq!(limit("MAX_CORRECTIONS"), f64::from(MAX_CORRECTIONS_LIMIT));
}

#[test]
fn the_drafting_prompt_and_its_reprompt_name_the_synthesizer_as_the_roster_does() {
    let synthesizer = crate::slices::group_chat::room::synthesizer_seat(crate::slices::group_chat::room::Cli::Claude);
    let tasks = ["Normalise paths".to_string()];
    let line = "In this room your name is Synthesizer. The room shows what you write under that name; use it whenever you name yourself.";
    for prompt in [drafting_prompt(&tasks, &synthesizer), drafting_reprompt("No JSON list.", &tasks, &synthesizer)] {
        assert!(prompt.contains(line), "missing {line:?} in {prompt}");
    }
}
