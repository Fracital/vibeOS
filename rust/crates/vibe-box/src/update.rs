//! Self-update command (`vibebox update`, `vibedos update`, `vibeos update`).
//!
//! Fetches `manifest.json` from the release base URL, compares the running binary's
//! SHA-256 against `targets["<os>-<arch>"].binarySha256`, runs the matching installer
//! into the current install directory, clears cached UI assets so new embedded icons
//! and fonts extract cleanly, and restarts the userspace daemon when enabled.

use std::path::{Path, PathBuf};
use std::process::{Command, ExitCode};

const DEFAULT_BASE_URL: &str = "https://vibeos.fracit.al/vibebox";

const UPDATE_USAGE: &str = "usage: vibebox update [--check] [--force] [--base-url URL] [--no-service] [--no-desktop] [--desktop] [--clear-cache]
  check for and install the latest vibebox, vibedos, and vibeos release.

options:
  --check           compare local binary SHA-256 with remote manifest.json without installing
  --force           reinstall even if the local SHA-256 matches the remote manifest
  --base-url URL    override release base URL (default: https://vibeos.fracit.al/vibebox)
  --no-service      skip daemon service install/restart
  --no-desktop      skip Linux .desktop shortcut creation (install.sh)
  --desktop         refresh Linux .desktop shortcuts and icons from embedded assets and exit
  --clear-cache     also clear cached snapshots and extent packs after updating";

#[derive(Debug, Clone, PartialEq, Eq)]
struct UpdateOpts {
	help: bool,
	check: bool,
	force: bool,
	base_url: String,
	no_service: bool,
	no_desktop: bool,
	desktop_only: bool,
	clear_cache: bool,
}

fn default_base_url() -> String {
	for key in ["VIBEBOX_BASE_URL", "VIBEDOS_BASE_URL", "VIBEOS_BASE_URL"] {
		if let Ok(v) = std::env::var(key) {
			let t = v.trim();
			if !t.is_empty() {
				return t.trim_end_matches('/').to_string();
			}
		}
	}
	DEFAULT_BASE_URL.to_string()
}

fn parse_args(args: &[String]) -> Result<UpdateOpts, String> {
	let mut opts = UpdateOpts {
		help: false,
		check: false,
		force: false,
		base_url: default_base_url(),
		no_service: false,
		no_desktop: false,
		desktop_only: false,
		clear_cache: false,
	};
	let mut i = 0;
	while i < args.len() {
		let a = args[i].as_str();
		match a {
			"-h" | "--help" | "help" => {
				opts.help = true;
				return Ok(opts);
			}
			"--check" => opts.check = true,
			"--force" => opts.force = true,
			"--no-service" => opts.no_service = true,
			"--no-desktop" => opts.no_desktop = true,
			"--desktop" => opts.desktop_only = true,
			"--clear-cache" => opts.clear_cache = true,
			"--base-url" => {
				i += 1;
				let v = args.get(i).ok_or("--base-url requires a URL argument")?;
				opts.base_url = v.trim_end_matches('/').to_string();
			}
			s if s.starts_with("--base-url=") => {
				opts.base_url = s["--base-url=".len()..].trim_end_matches('/').to_string();
			}
			other => return Err(format!("unknown option: {other}")),
		}
		i += 1;
	}
	Ok(opts)
}

fn target_triple() -> &'static str {
	match (std::env::consts::OS, std::env::consts::ARCH) {
		("linux", "x86_64") => "linux-x86_64",
		("linux", "aarch64") => "linux-aarch64",
		("macos", "aarch64") => "darwin-arm64",
		("macos", "x86_64") => "darwin-x86_64",
		("windows", "x86_64") => "windows-x86_64",
		("windows", "aarch64") => "windows-arm64",
		_ => "unknown",
	}
}

/// Extracts `targets["<target>"].binarySha256` from `manifest.json` without a JSON crate.
fn extract_target_binary_sha256(manifest_json: &str, target: &str) -> Option<String> {
	let needle = format!("\"{target}\"");
	let start = manifest_json.find(&needle)?;
	let after = &manifest_json[start + needle.len()..];
	let brace = after.find('{')?;
	let body = &after[brace..];
	// Bound search to this target object by tracking brace depth.
	let mut depth = 0usize;
	let mut end = body.len();
	let mut in_str = false;
	let mut escaped = false;
	for (idx, ch) in body.char_indices() {
		if in_str {
			if escaped {
				escaped = false;
			} else if ch == '\\' {
				escaped = true;
			} else if ch == '"' {
				in_str = false;
			}
			continue;
		}
		match ch {
			'"' => in_str = true,
			'{' => depth += 1,
			'}' => {
				depth = depth.saturating_sub(1);
				if depth == 0 {
					end = idx + 1;
					break;
				}
			}
			_ => {}
		}
	}
	let section = &body[..end];
	let key = "\"binarySha256\"";
	let kpos = section.find(key)?;
	let rest = &section[kpos + key.len()..];
	let colon = rest.find(':')?;
	let val_rest = rest[colon + 1..].trim_start();
	let stripped = val_rest.strip_prefix('"')?;
	let qend = stripped.find('"')?;
	let hex = stripped[..qend].trim().to_ascii_lowercase();
	if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
		Some(hex)
	} else {
		None
	}
}

fn short_sha(s: &str) -> &str {
	if s.len() > 12 { &s[..12] } else { s }
}

fn fetch_url_text(url: &str) -> Result<String, String> {
	if let Ok(out) = Command::new("curl")
		.args(["-fsSL", "--connect-timeout", "10", "--max-time", "30", url])
		.output()
	{
		if out.status.success() {
			return String::from_utf8(out.stdout).map_err(|e| format!("invalid utf-8 from {url}: {e}"));
		}
	}
	#[cfg(unix)]
	if let Ok(out) = Command::new("wget").args(["-qO-", url]).output() {
		if out.status.success() {
			return String::from_utf8(out.stdout).map_err(|e| format!("invalid utf-8 from {url}: {e}"));
		}
	}
	Err(format!("failed to download {url}"))
}

fn fetch_url_to_file(url: &str, dst: &Path) -> Result<(), String> {
	if let Ok(status) = Command::new("curl")
		.args(["-fsSL", "--connect-timeout", "10", "--max-time", "120", "-o"])
		.arg(dst)
		.arg(url)
		.status()
	{
		if status.success() {
			return Ok(());
		}
	}
	#[cfg(unix)]
	if let Ok(status) = Command::new("wget").args(["-qO"]).arg(dst).arg(url).status() {
		if status.success() {
			return Ok(());
		}
	}
	Err(format!("failed to download {url}"))
}

pub(crate) fn file_sha256(path: &Path) -> Option<String> {
	#[cfg(unix)]
	{
		for (bin, args) in [
			("sha256sum", vec![path.as_os_str()]),
			("shasum", vec![std::ffi::OsStr::new("-a"), std::ffi::OsStr::new("256"), path.as_os_str()]),
		] {
			if let Ok(out) = Command::new(bin).args(args).output() {
				if out.status.success() {
					let text = String::from_utf8_lossy(&out.stdout);
					if let Some(tok) = text.split_whitespace().next() {
						let hex = tok.to_ascii_lowercase();
						if hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()) {
							return Some(hex);
						}
					}
				}
			}
		}
		None
	}
	#[cfg(windows)]
	{
		let out = Command::new("certutil")
			.args(["-hashfile"])
			.arg(path)
			.arg("SHA256")
			.output()
			.ok()?;
		if !out.status.success() {
			return None;
		}
		let text = String::from_utf8_lossy(&out.stdout);
		for line in text.lines() {
			let compact: String = line.chars().filter(|c| !c.is_whitespace()).collect();
			if compact.len() == 64 && compact.bytes().all(|b| b.is_ascii_hexdigit()) {
				return Some(compact.to_ascii_lowercase());
			}
		}
		None
	}
}

fn cache_base_dir() -> PathBuf {
	if let Some(xdg) = std::env::var_os("XDG_CACHE_HOME") {
		return PathBuf::from(xdg);
	}
	PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache")
}

fn remove_dir_if_exists(path: &Path) {
	if path.exists() {
		match std::fs::remove_dir_all(path) {
			Ok(()) => println!("[vibebox] cleared {}", path.display()),
			Err(e) => eprintln!("[vibebox] warning: could not clear {}: {e}", path.display()),
		}
	}
}

#[cfg(target_os = "linux")]
fn refresh_linux_desktop_entries(install_dir: &Path) -> Result<(), String> {
	let data_home = std::env::var_os("XDG_DATA_HOME")
		.map(PathBuf::from)
		.unwrap_or_else(|| {
			let home = std::env::var_os("HOME").unwrap_or_default();
			PathBuf::from(home).join(".local/share")
		});
	let apps_dir = data_home.join("applications");
	let hicolor_dir = data_home.join("icons/hicolor");
	std::fs::create_dir_all(&apps_dir)
		.map_err(|e| format!("failed to create {}: {e}", apps_dir.display()))?;
	for sz in ["16x16", "32x32", "48x48", "64x64", "128x128"] {
		let _ = std::fs::create_dir_all(hicolor_dir.join(sz).join("apps"));
	}
	let ui_cache_pub = cache_base_dir().join("vibebox/ui/public");
	let _ = std::fs::create_dir_all(&ui_cache_pub);
	crate::vbui::ensure_embedded_public_assets(&ui_cache_pub);
	let icons_dir = ui_cache_pub.join("vibebox-icons");
	for app_name in ["vibebox", "vibeos", "vibedos"] {
		for sz in ["16", "32", "48", "64", "128"] {
			let src = icons_dir.join(format!("{app_name}_{sz}px.png"));
			let fallback = match (app_name, sz) {
				("vibebox", "16" | "32" | "64") => Some(icons_dir.join(format!("VirtualBox_{sz}px.png"))),
				_ => None,
			};
			let dst = hicolor_dir.join(format!("{sz}x{sz}/apps/{app_name}.png"));
			if src.is_file() {
				let _ = std::fs::copy(&src, &dst);
			} else if let Some(fb) = fallback.filter(|p| p.is_file()) {
				let _ = std::fs::copy(&fb, &dst);
			}
		}
	}
	let icon_ref_for = |app_name: &str| {
		let p = hicolor_dir.join(format!("64x64/apps/{app_name}.png"));
		if p.is_file() {
			p.display().to_string()
		} else {
			app_name.to_string()
		}
	};
	let vb_icon_ref = icon_ref_for("vibebox");
	let vo_icon_ref = icon_ref_for("vibeos");
	let vd_icon_ref = icon_ref_for("vibedos");
	for legacy in ["vibebox.desktop", "vibeos.desktop", "vibedos.desktop"] {
		let _ = std::fs::remove_file(apps_dir.join(legacy));
	}
	let vb_bin = install_dir.join("vibebox");
	let vb_desktop = format!(
		"[Desktop Entry]\nVersion=1.0\nType=Application\nName=vibeBox\nComment=vibeBox VM Manager\nTryExec={b}\nExec={b}\nIcon={vb_icon_ref}\nTerminal=false\nCategories=System;Emulator;\nStartupWMClass=al.fracit.vibebox.ui\n",
		b = vb_bin.display()
	);
	std::fs::write(apps_dir.join("al.fracit.vibebox.ui.desktop"), vb_desktop)
		.map_err(|e| format!("failed to write al.fracit.vibebox.ui.desktop: {e}"))?;
	let vo_bin = install_dir.join("vibeos");
	if vo_bin.exists() {
		let vo_desktop = format!(
			"[Desktop Entry]\nVersion=1.0\nType=Application\nName=vibeOS\nComment=vibeOS Desktop\nTryExec={b}\nExec={b}\nIcon={vo_icon_ref}\nTerminal=false\nCategories=System;Emulator;\nStartupWMClass=al.fracit.vibebox.native\n",
			b = vo_bin.display()
		);
		let _ = std::fs::write(apps_dir.join("al.fracit.vibebox.native.desktop"), vo_desktop);
	}
	let vd_bin = install_dir.join("vibedos");
	if vd_bin.exists() {
		let vd_desktop = format!(
			"[Desktop Entry]\nVersion=1.0\nType=Application\nName=vibeDOS\nComment=vibeDOS Machine Runner\nTryExec={b}\nExec={b}\nIcon={vd_icon_ref}\nTerminal=false\nCategories=System;Emulator;\nStartupWMClass=al.fracit.vibedos\n",
			b = vd_bin.display()
		);
		let _ = std::fs::write(apps_dir.join("al.fracit.vibedos.desktop"), vd_desktop);
	}
	let _ = Command::new("gtk-update-icon-cache")
		.args(["-f", "-t"])
		.arg(&hicolor_dir)
		.status();
	let _ = Command::new("update-desktop-database").arg(&apps_dir).status();
	if Command::new("kbuildsycoca6").status().is_err() {
		let _ = Command::new("kbuildsycoca5").status();
	}
	println!("[vibebox] refreshed desktop shortcuts in {}", apps_dir.display());
	Ok(())
}

#[cfg(not(target_os = "linux"))]
fn refresh_linux_desktop_entries(_install_dir: &Path) -> Result<(), String> {
	Ok(())
}

fn run_update(opts: &UpdateOpts) -> Result<(), String> {
	let target = target_triple();
	let exe = std::env::current_exe()
		.and_then(|p| std::fs::canonicalize(p))
		.map_err(|e| format!("cannot locate running executable: {e}"))?;
	let install_dir = exe
		.parent()
		.ok_or_else(|| format!("cannot determine install directory for {}", exe.display()))?
		.to_path_buf();

	if opts.desktop_only {
		return refresh_linux_desktop_entries(&install_dir);
	}

	let manifest_url = format!("{}/manifest.json", opts.base_url);
	let manifest_text = fetch_url_text(&manifest_url)?;
	let remote_sha = extract_target_binary_sha256(&manifest_text, target);
	let local_sha = file_sha256(&exe);

	match (&local_sha, &remote_sha) {
		(Some(loc), Some(rem)) if loc == rem && !opts.force => {
			println!("[vibebox] already up to date ({})", short_sha(loc));
			if !opts.no_desktop && !opts.check {
				let _ = refresh_linux_desktop_entries(&install_dir);
			}
			return Ok(());
		}
		(Some(loc), Some(rem)) if opts.check => {
			println!(
				"[vibebox] update available for {target} (local={} remote={})",
				short_sha(loc),
				short_sha(rem)
			);
			return Ok(());
		}
		(_, Some(rem)) if opts.check => {
			println!(
				"[vibebox] update check for {target}: remote={} (local hash unavailable)",
				short_sha(rem)
			);
			return Ok(());
		}
		(_, None) if opts.check => {
			println!("[vibebox] no prebuilt target '{target}' in {manifest_url}");
			return Ok(());
		}
		_ => {}
	}

	let stamp = std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_millis())
		.unwrap_or(0);
	#[cfg(unix)]
	let installer_url = format!("{}/install.sh", opts.base_url);
	#[cfg(windows)]
	let installer_url = format!("{}/install.ps1", opts.base_url);
	#[cfg(unix)]
	let tmp_script = std::env::temp_dir().join(format!("vibebox-update-{stamp}.sh"));
	#[cfg(windows)]
	let tmp_script = std::env::temp_dir().join(format!("vibebox-update-{stamp}.ps1"));

	println!("[vibebox] downloading installer from {installer_url}...");
	fetch_url_to_file(&installer_url, &tmp_script)?;

	let status = {
		#[cfg(unix)]
		{
			let mut cmd = Command::new("sh");
			cmd.arg(&tmp_script)
				.arg("--dir")
				.arg(&install_dir)
				.arg("--base-url")
				.arg(&opts.base_url);
			if opts.no_service {
				cmd.arg("--no-service");
			}
			if opts.no_desktop {
				cmd.arg("--no-desktop");
			}
			cmd.status().map_err(|e| format!("failed to run installer: {e}"))?
		}
		#[cfg(windows)]
		{
			let mut cmd = Command::new("powershell");
			cmd.args(["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
				.arg(&tmp_script)
				.arg("-Dir")
				.arg(&install_dir)
				.arg("-BaseUrl")
				.arg(&opts.base_url);
			if opts.no_service {
				cmd.arg("-NoService");
			}
			cmd.status().map_err(|e| format!("failed to run installer: {e}"))?
		}
	};
	let _ = std::fs::remove_file(&tmp_script);
	if !status.success() {
		return Err(format!("installer exited with {status}"));
	}

	// Always clear extracted UI assets so the updated binary re-extracts fresh icons/fonts.
	let cache = cache_base_dir();
	remove_dir_if_exists(&cache.join("vibebox/ui"));
	if opts.clear_cache {
		remove_dir_if_exists(&cache.join("vibebox/states"));
		remove_dir_if_exists(&cache.join("vibeos-vpack"));
	}

	if !opts.no_service {
		#[cfg(unix)]
		let bin = install_dir.join("vibebox");
		#[cfg(windows)]
		let bin = install_dir.join("vibebox.exe");
		if bin.exists() {
			let running = Command::new(&bin)
				.args(["service", "status"])
				.output()
				.map(|o| o.status.success())
				.unwrap_or(false);
			if running {
				let _ = Command::new(&bin).args(["service", "stop"]).status();
				let _ = Command::new(&bin).args(["service", "start"]).status();
			}
		}
	}

	println!("[vibebox] update complete in {}", install_dir.display());
	Ok(())
}

pub fn cmd_update(args: &[String]) -> ExitCode {
	let opts = match parse_args(args) {
		Ok(o) => o,
		Err(e) => {
			eprintln!("vibebox update: {e}\n{UPDATE_USAGE}");
			return ExitCode::from(2);
		}
	};
	if opts.help {
		println!("{UPDATE_USAGE}");
		return ExitCode::SUCCESS;
	}
	match run_update(&opts) {
		Ok(()) => ExitCode::SUCCESS,
		Err(e) => {
			eprintln!("vibebox update: {e}");
			ExitCode::FAILURE
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn parse_args_handles_all_flags() {
		let args: Vec<String> = [
			"--check",
			"--force",
			"--base-url",
			"https://example.invalid/vibebox/",
			"--no-service",
			"--no-desktop",
			"--desktop",
			"--clear-cache",
		]
		.iter()
		.map(|s| s.to_string())
		.collect();
		let opts = parse_args(&args).unwrap();
		assert!(opts.check);
		assert!(opts.force);
		assert_eq!(opts.base_url, "https://example.invalid/vibebox");
		assert!(opts.no_service);
		assert!(opts.no_desktop);
		assert!(opts.desktop_only);
		assert!(opts.clear_cache);
	}

	#[test]
	fn extract_target_binary_sha256_reads_exact_target() {
		let sample = r#"{
			"targets": {
				"linux-x86_64": {
					"archiveSha256": "1111111111111111111111111111111111111111111111111111111111111111",
					"binarySha256": "982c9420f55606cddb0fea6f173fb0cd4530ebdce13572b9ac74f64ef62cb9fe",
					"parts": [{ "name": "a", "sha256": "2222" }]
				},
				"darwin-arm64": {
					"binarySha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
				}
			}
		}"#;
		assert_eq!(
			extract_target_binary_sha256(sample, "linux-x86_64").as_deref(),
			Some("982c9420f55606cddb0fea6f173fb0cd4530ebdce13572b9ac74f64ef62cb9fe")
		);
		assert_eq!(
			extract_target_binary_sha256(sample, "darwin-arm64").as_deref(),
			Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
		);
		assert_eq!(extract_target_binary_sha256(sample, "windows-x86_64"), None);
	}

	#[test]
	fn target_triple_is_known_on_dev_hosts() {
		assert_ne!(target_triple(), "unknown");
	}
}
