//! Spend: what each turn cost, totalled per seat and per room. A CLI reports what a run used either
//! for that run alone or as its session's running total so far; each adapter says which, and a
//! running total becomes the turn's own by taking the difference from the seat's previous total,
//! which is saved with the seat. A seat whose CLI reports no dollars is unpriced: it shows its
//! tokens, no price is ever guessed for it, and it doesn't count against the room budget. On a CLI
//! that does report dollars, a run whose own share used tokens but came to exactly $0 is unpriced
//! too: $0 means its CLI knew no price, not that the run was free. Its tokens count as the seat's
//! unpriced tokens and it adds no dollars, while the seat keeps its priced runs' dollars.

use serde::{Deserialize, Serialize};

use super::adapters::{Cli, Counted, Usage};

/// A seat's spend across its turns, and the running totals its CLI last reported.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatSpend {
    pub input_tokens: u64,
    pub output_tokens: u64,
    /// The dollars of the seat's priced runs, or none when the whole seat is unpriced: its CLI
    /// reports no dollars. A run that used tokens and reported $0 adds none; see `unpriced_*`.
    pub cost_usd: Option<f64>,
    /// The input tokens of the seat's unpriced runs while its CLI reports dollars: the runs that
    /// used tokens but came to $0. None of a seat whose CLI reports no dollars, all of whose
    /// tokens are unpriced.
    #[serde(default)]
    pub unpriced_input_tokens: u64,
    /// The output tokens of the same unpriced runs.
    #[serde(default)]
    pub unpriced_output_tokens: u64,
    /// What the seat's CLI reported for its last run, to take a running total's difference from.
    #[serde(default)]
    pub reported: Option<Reported>,
}

/// What a CLI reported for a seat's last run, as it reported it, and the session it ran in.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Reported {
    pub session_id: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cost_usd: Option<f64>,
}

impl SeatSpend {
    /// A seat on `cli` before its first turn: priced at no dollars yet when its CLI reports
    /// dollars, and unpriced when it doesn't.
    pub fn for_cli(cli: Cli) -> Self {
        let priced = cli.adapter().usage.dollars.is_some();
        SeatSpend { cost_usd: priced.then_some(0.0), ..SeatSpend::default() }
    }

    /// Adds a run of the seat on `cli` in `session_id` that reported `usage`, and returns what the
    /// run itself used. Where `cli` reports a running total, the run's own share is the difference
    /// from the seat's previous report in the same session. A total from another session, or one
    /// lower than the last, began counting again, so all of it is the run's. A run whose own share
    /// used tokens but came to no dollars is unpriced: it adds no dollars, its tokens count as the
    /// seat's unpriced tokens, and the usage returned carries no dollars.
    pub fn add_run(&mut self, cli: Cli, session_id: &str, usage: &Usage) -> Usage {
        let counts = &cli.adapter().usage;
        let previous = self.reported.as_ref().filter(|r| r.session_id == session_id);
        let tokens_running = counts.tokens == Counted::SessionTotal;
        let since = |now: u64, before: Option<u64>| match before {
            Some(before) if tokens_running && now >= before => now - before,
            _ => now,
        };
        let input_tokens = since(usage.input_tokens, previous.map(|p| p.input_tokens));
        let output_tokens = since(usage.output_tokens, previous.map(|p| p.output_tokens));
        let cost_usd = match counts.dollars {
            None => None,
            Some(counted) => usage.cost_usd.map(|now| {
                match previous.and_then(|p| p.cost_usd).filter(|_| counted == Counted::SessionTotal) {
                    Some(before) if now >= before => now - before,
                    _ => now,
                }
            }),
        };
        self.reported = Some(Reported {
            session_id: session_id.to_string(),
            input_tokens: usage.input_tokens,
            output_tokens: usage.output_tokens,
            cost_usd: usage.cost_usd,
        });
        self.input_tokens += input_tokens;
        self.output_tokens += output_tokens;
        let used_tokens = input_tokens + output_tokens > 0;
        let cost_usd = cost_usd.filter(|cost| *cost != 0.0 || !used_tokens);
        match (self.cost_usd, cost_usd) {
            (Some(total), Some(cost)) => self.cost_usd = Some(total + cost),
            (Some(_), None) => {
                self.unpriced_input_tokens += input_tokens;
                self.unpriced_output_tokens += output_tokens;
            }
            (None, _) => {}
        }
        Usage { input_tokens, output_tokens, cost_usd }
    }

    /// The seat's unpriced tokens in and out: all its tokens when its CLI reports no dollars, and
    /// otherwise those of its runs that used tokens but came to $0.
    pub fn unpriced_tokens(&self) -> (u64, u64) {
        match self.cost_usd {
            None => (self.input_tokens, self.output_tokens),
            Some(_) => (self.unpriced_input_tokens, self.unpriced_output_tokens),
        }
    }
}

/// A room's dollars: the sum over its priced seats. Unpriced seats count nothing.
pub fn room_dollars<'a>(seats: impl IntoIterator<Item = &'a SeatSpend>) -> f64 {
    seats.into_iter().filter_map(|s| s.cost_usd).sum()
}

#[cfg(test)]
#[path = "spend_tests.rs"]
mod tests;
