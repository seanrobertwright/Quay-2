//! The factory check: whether the repository of a room's folder has an approved Machina factory
//! config, `.machina/factory.json`. Submit as Machina work orders is refused, both its drafting turn
//! and the submission, unless it has. The room manager takes the check as a parameter and makes
//! the decision; Quay passes `MachinaFactoryCheck`, built on Machina's own config and approvals.

use std::path::Path;

use crate::slices::machina::config::load_config_pinned;
use crate::slices::machina::git;
use crate::slices::machina::MachinaManager;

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

impl FactoryConfig {
    /// Why work orders can't be submitted with the factory config in this state; none when they can.
    pub fn refusal(self) -> Option<&'static str> {
        match self {
            FactoryConfig::Missing => Some("This repository has no .machina/factory.json, so Machina can't take work orders here. Set one up in Factory config."),
            FactoryConfig::Unapproved => Some("This repository's .machina/factory.json isn't approved, so Machina can't take work orders here. Approve it in Factory config."),
            FactoryConfig::Approved => None,
        }
    }
}

/// Reads the state of the factory config in a folder's repository, for the room manager to decide
/// whether work orders can be submitted there.
pub trait FactoryCheck: Send + Sync {
    /// The factory config of the repository `folder` is in, or why it couldn't be read.
    fn config(&self, folder: &Path) -> Result<FactoryConfig, String>;
}

/// The factory check Quay runs: the factory config of the folder's repository as Machina has it,
/// and whether the operator approved it as it is now.
pub struct MachinaFactoryCheck(pub MachinaManager);

impl FactoryCheck for MachinaFactoryCheck {
    fn config(&self, folder: &Path) -> Result<FactoryConfig, String> {
        let repo = git::repo_root(folder)?;
        let sha = load_config_pinned(&repo)?.sha256;
        Ok(match sha {
            None => FactoryConfig::Missing,
            Some(_) if sha == self.0.approved_config(&repo) => FactoryConfig::Approved,
            Some(_) => FactoryConfig::Unapproved,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn work_orders_need_a_factory_config_the_operator_approved() {
        assert!(FactoryConfig::Missing.refusal().unwrap().contains("no .machina/factory.json"));
        assert!(FactoryConfig::Unapproved.refusal().unwrap().contains("isn't approved"));
        assert_eq!(FactoryConfig::Approved.refusal(), None);
    }
}
