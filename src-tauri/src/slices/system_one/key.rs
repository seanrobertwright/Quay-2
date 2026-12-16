//! The Jev key: where it lives and what a well-formed one looks like. It lives in Windows
//! Credential Manager behind [`KeyStore`], and only Rust reads it: it never crosses IPC to the
//! webview, and never goes into a log, a URL or a terminal's environment. Quay never reads
//! `TYPESAFE_API_KEY`.

/// The longest Jev key Quay accepts. Real keys are far shorter; this only bounds a bad paste.
pub const MAX_KEY_LEN: usize = 512;

/// The Credential Manager entry the key is kept under.
const SERVICE: &str = "Quay System One";
const USER: &str = "Jev key";

/// Where the Jev key is kept: get, set and delete. Error messages never carry the key.
pub trait KeyStore: Send + Sync {
    /// The stored key, or `None` when there is none.
    fn get(&self) -> Result<Option<String>, String>;
    /// Stores `key`, replacing any key stored before.
    fn set(&self, key: &str) -> Result<(), String>;
    /// Deletes the stored key. Deleting when there is none succeeds.
    fn delete(&self) -> Result<(), String>;
}

/// The Jev key's Credential Manager entry, through the `keyring` crate.
pub struct CredentialManager;

impl CredentialManager {
    fn entry() -> Result<keyring::Entry, String> {
        keyring::Entry::new(SERVICE, USER).map_err(|e| refused("open", &e))
    }
}

impl KeyStore for CredentialManager {
    fn get(&self) -> Result<Option<String>, String> {
        match Self::entry()?.get_password() {
            Ok(key) => Ok(Some(key)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(refused("read", &e)),
        }
    }

    fn set(&self, key: &str) -> Result<(), String> {
        Self::entry()?.set_password(key).map_err(|e| refused("store", &e))
    }

    fn delete(&self) -> Result<(), String> {
        match Self::entry()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(refused("remove", &e)),
        }
    }
}

/// A message for a Credential Manager failure that names the failure but never its payload: a
/// `BadEncoding` error carries the stored bytes, which are the key.
fn refused(action: &str, error: &keyring::Error) -> String {
    let why = match error {
        keyring::Error::PlatformFailure(e) | keyring::Error::NoStorageAccess(e) => e.to_string(),
        keyring::Error::BadEncoding(_) => "the stored key is not text".to_string(),
        keyring::Error::NoEntry => "there is no stored key".to_string(),
        _ => "it refused".to_string(),
    };
    format!("Windows Credential Manager could not {action} the Jev key: {why}")
}

/// The Jev key field's value as typed: trimmed, it must be non-empty printable ASCII with no
/// whitespace inside and at most [`MAX_KEY_LEN`] characters. A refusal names the rule broken,
/// never the value.
pub fn parse_jev_key(typed: &str) -> Result<String, String> {
    let key = typed.trim();
    if key.is_empty() {
        return Err("Type a Jev key first.".to_string());
    }
    // Printable ASCII without the space: `!` (0x21) to `~` (0x7E).
    if !key.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
        return Err("A Jev key is printable ASCII with no spaces inside. Check what was pasted.".to_string());
    }
    if key.len() > MAX_KEY_LEN {
        return Err(format!("A Jev key is at most {MAX_KEY_LEN} characters. Check what was pasted."));
    }
    Ok(key.to_string())
}

/// An in-memory [`KeyStore`] for tests, counting every read.
#[cfg(test)]
#[derive(Default)]
pub struct FakeKeyStore {
    key: parking_lot::Mutex<Option<String>>,
    reads: std::sync::atomic::AtomicUsize,
    writes: std::sync::atomic::AtomicUsize,
    /// When set, every operation fails with this message.
    failing: Option<String>,
}

#[cfg(test)]
impl FakeKeyStore {
    /// A store already holding `key`.
    pub fn holding(key: &str) -> FakeKeyStore {
        let store = FakeKeyStore::default();
        *store.key.lock() = Some(key.to_string());
        store
    }

    /// A store whose every operation fails with `message`.
    pub fn failing(message: &str) -> FakeKeyStore {
        FakeKeyStore { failing: Some(message.to_string()), ..FakeKeyStore::default() }
    }

    /// How many times the key was read.
    pub fn reads(&self) -> usize {
        self.reads.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// How many times a key was stored or deleted.
    pub fn writes(&self) -> usize {
        self.writes.load(std::sync::atomic::Ordering::SeqCst)
    }

    /// The key held, read without counting as a read by Quay.
    pub fn held(&self) -> Option<String> {
        self.key.lock().clone()
    }
}

#[cfg(test)]
impl KeyStore for FakeKeyStore {
    fn get(&self) -> Result<Option<String>, String> {
        self.reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        match &self.failing {
            Some(message) => Err(message.clone()),
            None => Ok(self.key.lock().clone()),
        }
    }

    fn set(&self, key: &str) -> Result<(), String> {
        self.writes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        match &self.failing {
            Some(message) => Err(message.clone()),
            None => {
                *self.key.lock() = Some(key.to_string());
                Ok(())
            }
        }
    }

    fn delete(&self) -> Result<(), String> {
        self.writes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        match &self.failing {
            Some(message) => Err(message.clone()),
            None => {
                *self.key.lock() = None;
                Ok(())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_well_formed_key_is_trimmed_and_kept() {
        assert_eq!(parse_jev_key("ts-abc_123.XYZ"), Ok("ts-abc_123.XYZ".to_string()));
        assert_eq!(parse_jev_key("  \tts-abc123\r\n"), Ok("ts-abc123".to_string()));
        assert_eq!(parse_jev_key("!~#$%"), Ok("!~#$%".to_string()));
    }

    #[test]
    fn an_empty_key_is_refused() {
        for typed in ["", "   ", "\t\r\n"] {
            assert_eq!(parse_jev_key(typed), Err("Type a Jev key first.".to_string()), "{typed:?}");
        }
    }

    #[test]
    fn a_key_with_whitespace_inside_or_characters_that_are_not_printable_ascii_is_refused() {
        let message = "A Jev key is printable ASCII with no spaces inside. Check what was pasted.".to_string();
        for typed in ["ts abc", "ts\tabc", "ts\nabc", "ts-\u{7f}abc", "ts-\u{0}abc", "ts-ключ", "ts-\u{a0}abc", "ts-é"] {
            assert_eq!(parse_jev_key(typed), Err(message.clone()), "{typed:?}");
        }
    }

    #[test]
    fn a_refusal_never_repeats_the_value() {
        for typed in ["secret part", "x".repeat(MAX_KEY_LEN + 1).as_str()] {
            let refusal = parse_jev_key(typed).unwrap_err();
            assert!(!refusal.contains("secret"), "{refusal}");
            assert!(!refusal.contains("xxxx"), "{refusal}");
        }
    }

    #[test]
    fn a_key_longer_than_the_bound_is_refused() {
        assert!(parse_jev_key(&"x".repeat(MAX_KEY_LEN)).is_ok());
        assert_eq!(
            parse_jev_key(&"x".repeat(MAX_KEY_LEN + 1)),
            Err(format!("A Jev key is at most {MAX_KEY_LEN} characters. Check what was pasted."))
        );
    }
}
