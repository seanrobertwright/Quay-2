//! Consensus: the rule that ends a room's rounds at a Consensus gate. A pure function of a Review's
//! answers, so no model decides it.

use super::replies::Verdict;

/// Whether a Review reached consensus: every participant who answered it ended with
/// `VERDICT: AGREE`, and at least two-thirds of the room's `participants` seats answered (the
/// quorum). `answers` holds one entry per participant turn: its verdict, or `None` for a seat that
/// gave no answer, such as an unreadable or failed turn.
pub fn reaches_consensus(answers: &[Option<Verdict>], participants: usize) -> bool {
    let answered: Vec<Verdict> = answers.iter().flatten().copied().collect();
    let quorum = answered.len() * 3 >= participants * 2;
    !answered.is_empty() && quorum && answered.iter().all(|&verdict| verdict == Verdict::Agree)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Verdict::{Agree as A, Object as O};

    #[test]
    fn consensus_is_every_answer_agree_with_two_thirds_of_the_seats_answering() {
        let table: [(&[Option<Verdict>], usize, bool); 12] = [
            (&[Some(A), Some(A)], 2, true),
            (&[Some(A), None], 2, false),
            (&[Some(A), Some(O)], 2, false),
            (&[Some(A), Some(A), None], 3, true),
            (&[Some(A), None, None], 3, false),
            (&[Some(A), Some(A), None, None], 4, false),
            (&[Some(A), Some(A), Some(A), None], 4, true),
            (&[Some(A), Some(A), Some(A), Some(O)], 4, false),
            (&[Some(A), Some(A), Some(A), Some(A), Some(A), Some(A), None, None, None], 9, true),
            (&[Some(A), Some(A), Some(A), Some(A), Some(A), None, None, None, None], 9, false),
            (&[None, None], 2, false),
            (&[], 2, false),
        ];
        for (answers, participants, want) in table {
            assert_eq!(reaches_consensus(answers, participants), want, "{answers:?} of {participants}");
        }
    }
}
