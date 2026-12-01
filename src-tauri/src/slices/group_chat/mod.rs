//! Group chat (P17): an orchestrated deliberation in which a team of headless agent seats proposes
//! and reviews while Quay moves the room from phase to phase. The room manager is the slice's one
//! test seam; everything it calls out to (the seat runner, the clock, the working-tree check and
//! the storage folder) is one of its parameters.

pub mod adapters;
pub mod prompts;
