//! The System One connection: whether the local Laya answers, and the state the status bar
//! and Settings show. `core` holds every rule; `driver` runs its effects against the world.

pub mod ask;
pub mod commands;
pub mod core;
pub mod driver;
pub mod hosted;
pub mod identity;
pub mod key;
pub mod server_log;
pub mod settings;

pub use driver::SystemOne;
