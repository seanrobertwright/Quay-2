//! The factory check: whether the repository of a room's folder has an approved Machina factory
//! config, `.machina/factory.json`. Submit as Machina work orders is refused, both its drafting turn
//! and the submission, unless it has. The room manager takes the check as a parameter and makes
//! the decision; Quay passes `MachinaFactoryCheck`, built on Machina's own config and approvals.

use std::path::Path;

/// The state of the factory config in a folder's repository.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FactoryConfig {
    /// The repository has no `.machina/factory.json`.
    Missing,
    /// It has one the operator hasn't approved, or approved before it last changed.
    Unapproved,
    /// It has one the operator approved as it is now.
    Approved,
}

pub trait FactoryCheck: Send + Sync {
    /// The factory config of the repository `folder` is in, or why it couldn't be read.
    fn config(&self, folder: &Path) -> Result<FactoryConfig, String>;
}

/// Why work orders can't be submitted while the repository's factory config is `missing`, or not
/// `approved`; none when they can.
pub fn factory_refusal(missing: bool, approved: bool) -> Option<&'static str> {
    if missing {
        Some("This repository has no .machina/factory.json, so Machina can't take work orders here. Set one up in Factory config.")
    } else if !approved {
        Some("This repository's .machina/factory.json isn't approved, so Machina can't take work orders here. Approve it in Factory config.")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_orders_need_a_factory_config_the_operator_approved() {
        assert!(factory_refusal(true, false).unwrap().contains("no .machina/factory.json"));
        assert!(factory_refusal(false, false).unwrap().contains("isn't approved"));
        assert_eq!(factory_refusal(false, true), None);
    }
}
