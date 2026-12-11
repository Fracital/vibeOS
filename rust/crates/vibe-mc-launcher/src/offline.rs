//! Offline mode, the launcher's default: the player picks a name and no account is needed.
//! Servers in offline mode (`online-mode=false`) identify players by the same UUID vanilla
//! derives from the name, so a player keeps their inventory across launches.

use anyhow::{bail, Result};
use md5::{Digest, Md5};

/// Java's `UUID.nameUUIDFromBytes("OfflinePlayer:" + name)`: MD5, version 3, IETF variant.
/// The server computes the same value, so it must match exactly.
pub fn offline_uuid(name: &str) -> String {
    let mut bytes: [u8; 16] = Md5::digest(format!("OfflinePlayer:{name}").as_bytes()).into();
    bytes[6] = (bytes[6] & 0x0f) | 0x30;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex = crate::checksum::hex(&bytes);
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}

/// The names vanilla servers accept: 3 to 16 of `A-Z a-z 0-9 _`.
pub fn validate_username(name: &str) -> Result<()> {
    let len = name.chars().count();
    if !(3..=16).contains(&len) {
        bail!("A username must be 3 to 16 characters long");
    }
    if !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
        bail!("A username can only use letters, digits and _");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_vanilla() {
        assert_eq!(offline_uuid("Notch"), "b50ad385-829d-3141-a216-7e7d7539ba7f");
    }

    #[test]
    fn checks_names() {
        assert!(validate_username("Steve_42").is_ok());
        assert!(validate_username("ab").is_err());
        assert!(validate_username("seventeen_chars_x").is_err());
        assert!(validate_username("no spaces").is_err());
        assert!(validate_username("dash-no").is_err());
    }
}
