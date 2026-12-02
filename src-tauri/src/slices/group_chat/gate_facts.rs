//! The facts Quay computes from a room's own record when the room reaches its gate, and again when
//! an extra round returns it there: the seats that sat out, the operator's interjections, and the
//! token and dollar totals. One pure function for each. No model writes any of it.

use serde::{Deserialize, Serialize};

use super::room::{Entry, Phase, Seat};
use super::spend::room_dollars;

/// A phase of a room, and the round it ran in: 0 for Proposals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PhaseRound {
    pub phase: Phase,
    pub round: u32,
}

/// A seat that sat out, and the phases it sat out, in the order it did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SatOutSeat {
    pub seat_id: String,
    pub phases: Vec<PhaseRound>,
}

/// The participant seats in `seats` that sat out a phase in `transcript`, in seat order, each with
/// the phases it sat out. A benched seat is left out: the facts name it on a line of its own.
pub fn sat_out(seats: &[Seat], transcript: &[Entry]) -> Vec<SatOutSeat> {
    seats
        .iter()
        .filter(|seat| !seat.benched)
        .filter_map(|seat| {
            let phases: Vec<PhaseRound> = transcript
                .iter()
                .filter_map(|entry| match entry {
                    Entry::SatOut { phase, round, seat_id, .. } if *seat_id == seat.id => {
                        Some(PhaseRound { phase: *phase, round: *round })
                    }
                    _ => None,
                })
                .collect();
            (!phases.is_empty()).then(|| SatOutSeat { seat_id: seat.id.clone(), phases })
        })
        .collect()
}

/// One of the operator's messages to the room, word for word, and the phase it joined.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InterjectionFact {
    /// The phase it joined, written beside `text` as `phase` and `round`, not nested.
    #[serde(flatten)]
    pub joined: PhaseRound,
    pub text: String,
}

/// The operator's interjections in `transcript`, in the order they were sent.
pub fn interjections(transcript: &[Entry]) -> Vec<InterjectionFact> {
    transcript
        .iter()
        .filter_map(|entry| match entry {
            Entry::Interjection { phase, round, text, .. } => {
                Some(InterjectionFact { joined: PhaseRound { phase: *phase, round: *round }, text: text.clone() })
            }
            _ => None,
        })
        .collect()
}

/// A room's token and dollar totals, by the same sums as its spend meter: every seat's tokens, the
/// Synthesizer's included, the priced runs' dollars, and each seat's unpriced tokens by name.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpendTotals {
    pub input_tokens: u64,
    pub output_tokens: u64,
    /// The priced runs' dollars. Unpriced seats and runs count nothing: no price is guessed for them.
    pub cost_usd: f64,
    /// The seats with unpriced tokens, in seat order, and those tokens: every seat whose CLI reports
    /// no dollars, with all its tokens, and every other seat with runs that used tokens but came to
    /// $0, with those runs' tokens.
    pub unpriced: Vec<UnpricedSeat>,
}

/// A seat with unpriced tokens, and those tokens: all of a seat whose CLI reports no dollars, or
/// those of a seat's runs that used tokens but came to $0.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnpricedSeat {
    pub seat_id: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
}

/// The token and dollar totals of `seats`, the room's participants and its Synthesizer.
pub fn spend_totals<'a>(seats: impl IntoIterator<Item = &'a Seat>) -> SpendTotals {
    let seats: Vec<&Seat> = seats.into_iter().collect();
    SpendTotals {
        input_tokens: seats.iter().map(|seat| seat.spend.input_tokens).sum(),
        output_tokens: seats.iter().map(|seat| seat.spend.output_tokens).sum(),
        cost_usd: room_dollars(seats.iter().map(|seat| &seat.spend)),
        unpriced: seats
            .iter()
            .filter_map(|seat| {
                let (input_tokens, output_tokens) = seat.spend.unpriced_tokens();
                let unpriced = seat.spend.cost_usd.is_none() || input_tokens + output_tokens > 0;
                unpriced.then(|| UnpricedSeat { seat_id: seat.id.clone(), input_tokens, output_tokens })
            })
            .collect(),
    }
}

#[cfg(test)]
#[path = "gate_facts_tests.rs"]
mod tests;
