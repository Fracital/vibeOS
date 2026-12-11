//! SHA-1 for Mojang's files and SHA-256 for anything listed in a `SHA256SUMS` file.

use anyhow::{bail, Result};
use sha1::Sha1;
use sha2::{Digest, Sha256};

pub fn sha1_hex(bytes: &[u8]) -> String {
    hex(&Sha1::digest(bytes))
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// The hash for `name` in a `sha256sum`-style file (`<hex>  <name>` or `<hex> *<name>`), in
/// lowercase. Exactly one valid line for the name is accepted.
pub fn expected(sums: &str, name: &str) -> Result<String> {
    let mut found = None;
    let mut count = 0;
    for line in sums.lines() {
        let mut parts = line.split_whitespace();
        let (Some(hash), Some(file), None) = (parts.next(), parts.next(), parts.next()) else {
            continue;
        };
        if file.strip_prefix('*').unwrap_or(file) == name {
            count += 1;
            found = Some(hash);
        }
    }
    match (count, found) {
        (1, Some(hash)) if is_sha256(hash) => Ok(hash.to_ascii_lowercase()),
        (0, _) => bail!("the release lists no checksum for {name}"),
        _ => bail!("the release has no single valid checksum for {name}"),
    }
}

fn is_sha256(hash: &str) -> bool {
    hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit())
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";

    #[test]
    fn finds_text_and_binary_mode_lines() {
        let sums = format!("{A}  one.zip\n{B} *two.tar.gz\n");
        assert_eq!(expected(&sums, "one.zip").unwrap(), A);
        assert_eq!(expected(&sums, "two.tar.gz").unwrap(), B.to_ascii_lowercase());
    }

    #[test]
    fn rejects_missing_duplicate_or_malformed() {
        assert!(expected(&format!("{A}  other\n"), "x").is_err());
        assert!(expected(&format!("{A}  x\n{A}  x\n"), "x").is_err());
        assert!(expected("abc  x\n", "x").is_err());
    }

    #[test]
    fn hashes() {
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(sha1_hex(b"abc"), "a9993e364706816aba3e25717850c26c9cd0d89d");
    }
}
