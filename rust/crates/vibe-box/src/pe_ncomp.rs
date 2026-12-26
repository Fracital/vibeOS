//! Guest PE delivery helper powered by `kr-ncomp-bin` v2 and `ncomp_bin_v2.ncw1`
//! (trained on VibeOS PEs).
//!
//! Resolves the `ncomp-bin` codec binary and `ncomp_bin_v2.ncw1` weights from:
//! - env `NCOMP_BIN_PATH` / `/home/dev/src/krunker-rs/crates/kr-ncomp-bin/target/release/ncomp-bin`
//! - env `NCOMP_BIN_WEIGHTS` / `rust/crates/vibe-box/assets/ncomp_bin_v2.ncw1`

#![allow(dead_code)]

use std::path::{Path, PathBuf};
use std::process::Command;

pub const DEFAULT_NCOMP_BIN: &str =
    "/home/dev/src/krunker-rs/crates/kr-ncomp-bin/target/release/ncomp-bin";

pub fn resolve_ncomp_bin() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("NCOMP_BIN_PATH") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    let def = PathBuf::from(DEFAULT_NCOMP_BIN);
    def.is_file().then_some(def)
}

pub fn resolve_weights() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("NCOMP_BIN_WEIGHTS") {
        let pb = PathBuf::from(p);
        if pb.is_file() {
            return Some(pb);
        }
    }
    let asset = Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/ncomp_bin_v2.ncw1");
    asset.is_file().then_some(asset)
}

pub fn encode_pe_file(in_path: &Path, out_path: &Path, fast: bool) -> Result<(), String> {
    let bin = resolve_ncomp_bin().ok_or_else(|| "ncomp-bin binary not found".to_string())?;
    let mut cmd = Command::new(bin);
    cmd.arg("encode").arg(in_path).arg(out_path);
    if fast {
        cmd.arg("--fast");
    }
    if let Some(w) = resolve_weights() {
        cmd.arg("--weights").arg(w);
    }
    let out = cmd.output().map_err(|e| format!("failed to run ncomp-bin encode: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "ncomp-bin encode failed ({}): {}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
}

pub fn decode_pe_file(in_path: &Path, out_path: &Path) -> Result<(), String> {
    let bin = resolve_ncomp_bin().ok_or_else(|| "ncomp-bin binary not found".to_string())?;
    let mut cmd = Command::new(bin);
    cmd.arg("decode").arg(in_path).arg(out_path);
    if let Some(w) = resolve_weights() {
        cmd.arg("--weights").arg(w);
    }
    let out = cmd.output().map_err(|e| format!("failed to run ncomp-bin decode: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "ncomp-bin decode failed ({}): {}",
            out.status,
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ncomp_bin_weights_asset_present() {
        let w = resolve_weights().expect("ncomp_bin_v2.ncw1 missing");
        let len = std::fs::metadata(w).expect("stat").len();
        assert_eq!(len, 1176);
    }

    #[test]
    fn ncomp_bin_pe_roundtrip_if_staged() {
        let Some(_bin) = resolve_ncomp_bin() else { return };
        let sample = Path::new("/home/dev/.cache/vibeos-roblox-studio/stage/Qt5Xml.dll");
        if !sample.is_file() {
            return;
        }
        let pid = std::process::id();
        let enc = std::env::temp_dir().join(format!("vibeos-ncomp-test-{pid}.ncb"));
        let dec = std::env::temp_dir().join(format!("vibeos-ncomp-test-{pid}.dll"));
        encode_pe_file(sample, &enc, true).expect("encode_pe_file");
        decode_pe_file(&enc, &dec).expect("decode_pe_file");
        let orig = std::fs::read(sample).expect("read orig");
        let rt = std::fs::read(&dec).expect("read dec");
        let enc_len = std::fs::metadata(&enc).expect("stat enc").len();
        let _ = std::fs::remove_file(&enc);
        let _ = std::fs::remove_file(&dec);
        assert_eq!(orig, rt, "PE round-trip mismatch");
        assert!(enc_len < orig.len() as u64, "expected compression ({enc_len} < {})", orig.len());
    }
}
