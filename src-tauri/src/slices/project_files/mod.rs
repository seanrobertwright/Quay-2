//! The Files section's reads of a project's folder (#1311): a folder listed one level at a time,
//! a page at a time (#1313), inside a registered project's folder, never through a link. Expanded
//! folders are watched so the tree updates while agents change them (#1316).

pub mod commands;
pub mod ignore;
#[cfg(test)]
mod ignore_tests;
pub mod listing;
#[cfg(test)]
mod listing_tests;
pub mod watch;
#[cfg(test)]
mod watch_tests;

pub use commands::*;
