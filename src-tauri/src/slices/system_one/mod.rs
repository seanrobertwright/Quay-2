//! The System One connection: whether the local Laya answers, and the state the status bar
//! and Settings show, and the ask call. `core` holds the state machine and the routing rule;
//! `ask` holds the ask's request and outcome and how each backend's reply reads; `driver` runs
//! the core's effects and the asks against the world.

pub mod ask;
pub mod commands;
pub mod core;
pub mod driver;
pub mod hosted;
pub mod identity;
pub mod key;
pub mod project_mark;
pub mod server_log;
pub mod settings;

pub use driver::SystemOne;
