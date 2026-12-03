//! The room budget: a cap in US dollars on what a room's priced seats spend. Pure functions for the
//! value the tab sends, the level a room's spend is at, and the raise the budget pause offers.

/// The budget a room takes when its setup names none.
pub const DEFAULT_BUDGET_USD: f64 = 10.0;
/// The most a room's budget can be set to. The least is one cent.
pub const MAX_BUDGET_USD: f64 = 10_000.0;
/// The share of the budget at which the stream posts its one notice.
pub const NOTICE_SHARE: f64 = 0.8;

/// Where a room's spend stands against its budget.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum BudgetLevel {
    Under,
    /// At 80% or more, short of the budget.
    Notice,
    /// At or over the budget.
    Reached,
}

/// Reads a budget as the tab sends it: a dollar amount above $0 and at most $10,000 that is a whole
/// number of cents, or null for No budget. The cents rule is the tab's own, so an amount the tab sends,
/// such as 12.34 arriving as the float nearest it, is always a whole number of cents here.
pub fn parse_budget(value: &serde_json::Value) -> Result<Option<f64>, String> {
    if value.is_null() {
        return Ok(None);
    }
    let shown: String = value.to_string().chars().take(40).collect();
    let usd = value.as_f64().filter(|usd| usd.is_finite() && *usd > 0.0 && *usd <= MAX_BUDGET_USD).ok_or_else(|| {
        format!(
            "The budget is an amount in dollars above $0 and at most {}, or none. {shown} is not.",
            whole_dollars(MAX_BUDGET_USD)
        )
    })?;
    if !whole_cents(usd) {
        return Err(format!("The budget is a whole number of cents. {shown} is not."));
    }
    Ok(Some(usd))
}

/// Whether `usd` is a whole number of cents, to well within a float's error at the most a budget can
/// be, so the float nearest an amount such as 12.34 counts.
fn whole_cents(usd: f64) -> bool {
    let cents = usd * 100.0;
    (cents - cents.round()).abs() < 1e-6
}

/// `usd` as whole dollars with thousands separators, such as $10,000.
fn whole_dollars(usd: f64) -> String {
    let digits = format!("{usd:.0}");
    let mut grouped = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(digit);
    }
    format!("${grouped}")
}

/// The budget a room's setup sets: the default when it names none, as the tab sent it otherwise.
pub fn setup_budget(value: Option<&serde_json::Value>) -> Result<Option<f64>, String> {
    match value {
        None => Ok(Some(DEFAULT_BUDGET_USD)),
        Some(value) => parse_budget(value),
    }
}

/// Where `spent_usd` stands against `budget_usd`. With No budget it is always under.
pub fn level(spent_usd: f64, budget_usd: Option<f64>) -> BudgetLevel {
    match budget_usd {
        Some(budget) if spent_usd >= budget => BudgetLevel::Reached,
        Some(budget) if spent_usd >= budget * NOTICE_SHARE => BudgetLevel::Notice,
        _ => BudgetLevel::Under,
    }
}

/// `budget_usd` raised by 50%, to the cent, and never past the most a budget can be.
pub fn raised(budget_usd: f64) -> f64 {
    ((budget_usd * 150.0).round() / 100.0).min(MAX_BUDGET_USD)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_budget_is_above_0_dollars_and_at_most_10_000_and_null_means_no_budget() {
        assert_eq!(parse_budget(&json!(10)), Ok(Some(10.0)));
        assert_eq!(parse_budget(&json!(0.01)), Ok(Some(0.01)));
        assert_eq!(parse_budget(&json!(10_000)), Ok(Some(10_000.0)));
        assert_eq!(parse_budget(&json!(null)), Ok(None));
        let refused = "The budget is an amount in dollars above $0 and at most $10,000, or none.";
        for bad in [json!(0), json!(-5), json!(10_000.01), json!("10"), json!(true), json!([10]), json!({})] {
            let err = parse_budget(&bad).unwrap_err();
            assert!(err.starts_with(refused), "{bad}: {err}");
        }
    }

    #[test]
    fn a_budget_is_a_whole_number_of_cents() {
        assert_eq!(parse_budget(&json!(12.34)), Ok(Some(12.34)));
        assert_eq!(parse_budget(&json!(0.01)), Ok(Some(0.01)));
        // What a float sum such as 0.1 + 0.2 sends is a whole number of cents, near enough
        assert_eq!(parse_budget(&json!(0.1 + 0.2)), Ok(Some(0.1 + 0.2)));
        let refused = "The budget is a whole number of cents.";
        for bad in [json!(0.001), json!(12.345), json!(9_999.999)] {
            let err = parse_budget(&bad).unwrap_err();
            assert!(err.starts_with(refused), "{bad}: {err}");
        }
    }

    #[test]
    fn a_setup_with_no_budget_named_takes_10_dollars_and_a_cleared_one_has_none() {
        assert_eq!(setup_budget(None), Ok(Some(10.0)));
        assert_eq!(setup_budget(Some(&json!(null))), Ok(None));
        assert_eq!(setup_budget(Some(&json!(25.5))), Ok(Some(25.5)));
        assert!(setup_budget(Some(&json!(0))).is_err());
    }

    #[test]
    fn spend_is_under_then_at_the_notice_from_80_percent_then_reached_at_100() {
        let table = [
            (0.0, Some(10.0), BudgetLevel::Under),
            (7.99, Some(10.0), BudgetLevel::Under),
            (8.0, Some(10.0), BudgetLevel::Notice),
            (9.99, Some(10.0), BudgetLevel::Notice),
            (10.0, Some(10.0), BudgetLevel::Reached),
            (12.0, Some(10.0), BudgetLevel::Reached),
            (1_000_000.0, None, BudgetLevel::Under),
        ];
        for (spent, budget, expected) in table {
            assert_eq!(level(spent, budget), expected, "{spent} of {budget:?}");
        }
    }

    // The tab names the raised amount before it is asked for: pauseBand.test.ts pins these same cases
    #[test]
    fn a_raise_adds_half_to_the_cent_and_stops_at_the_most_a_budget_can_be() {
        assert_eq!(raised(10.0), 15.0);
        assert_eq!(raised(6.67), 10.01);
        assert_eq!(raised(9_000.0), 10_000.0);
    }
}
