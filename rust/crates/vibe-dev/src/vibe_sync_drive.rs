//! Host-side generator for `VIBE_SYNC.INI` and the read-only FAT12 helper drive
//! consumed by `vibe_desktop_sync.exe` (`tooling/vibe_desktop_sync.c`).
//!
//! Matches `tooling/build-desktop-sync.mjs::generateVibeSyncIni` verbatim: CRLF
//! line endings, `[display]` / `[clock]` / `[icons]` sections, newline
//! sanitization, and the 128-icon cap.

use crate::virtual_fat::{VirtualFatFile, VirtualFatOptions, VirtualFatType, synthesize_fat_disk};

/// Maximum number of desktop shortcut items emitted under `[icons]`.
/// Matches `MAX_ICON_ITEMS` in `tooling/vibe_desktop_sync.c` and
/// `tooling/build-desktop-sync.mjs`.
pub const MAX_ICON_ITEMS: usize = 128;

/// Target filename for the INI payload on the synthesized FAT volume.
/// Note: `virtual_fat::encode_short_name` does not emit LFN entries and
/// truncates this 9-character base name to 8.3 `VIBE_SYN.INI` until LFN
/// support is added to `virtual_fat.rs`.
pub const VIBE_SYNC_INI_NAME: &str = "VIBE_SYNC.INI";

/// 8.3-safe filename for the optional Win32 sync helper binary.
pub const VIBE_SYNC_EXE_NAME: &str = "VBSYNC.EXE";

/// Volume label written into the FAT12 BPB and root directory.
pub const VIBE_SYNC_VOLUME_LABEL: &str = "VIBESYNC";

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VibeSyncIcon {
	pub name: String,
	pub target: String,
	pub args: Option<String>,
	pub icon: Option<String>,
	pub icon_index: Option<i32>,
	pub workdir: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct VibeSyncConfig {
	pub width: u32,
	pub height: u32,
	pub bpp: Option<u32>,
	pub unix_utc_ms: u64,
	pub icons: Vec<VibeSyncIcon>,
}

/// Replaces runs of CR/LF with a single ASCII space and trims leading/trailing
/// whitespace, matching `sanitizeIniValue` in `tooling/build-desktop-sync.mjs`.
fn sanitize_ini_value(value: &str) -> String {
	let mut out = String::with_capacity(value.len());
	let mut in_newline = false;
	for ch in value.chars() {
		if ch == '\r' || ch == '\n' {
			if !in_newline {
				out.push(' ');
				in_newline = true;
			}
		} else {
			in_newline = false;
			out.push(ch);
		}
	}
	out.trim().to_string()
}

/// Encodes a `VibeSyncConfig` into CRLF-delimited `VIBE_SYNC.INI` bytes.
pub fn encode_vibe_sync_ini(cfg: &VibeSyncConfig) -> Vec<u8> {
	let mut lines: Vec<String> = Vec::new();

	let has_bpp = cfg.bpp.is_some_and(|b| b > 0);
	if cfg.width > 0 || cfg.height > 0 || has_bpp {
		lines.push("[display]".to_string());
		if cfg.width > 0 {
			lines.push(format!("width={}", cfg.width));
		}
		if cfg.height > 0 {
			lines.push(format!("height={}", cfg.height));
		}
		if let Some(bpp) = cfg.bpp.filter(|&b| b > 0) {
			lines.push(format!("bpp={bpp}"));
		}
		lines.push(String::new());
	}

	if cfg.unix_utc_ms > 0 {
		lines.push("[clock]".to_string());
		lines.push(format!("unix_utc_ms={}", cfg.unix_utc_ms));
		lines.push(String::new());
	}

	if !cfg.icons.is_empty() {
		let capped = &cfg.icons[..cfg.icons.len().min(MAX_ICON_ITEMS)];
		lines.push("[icons]".to_string());
		lines.push(format!("count={}", capped.len()));
		for (i, it) in capped.iter().enumerate() {
			lines.push(format!("item_{i}_name={}", sanitize_ini_value(&it.name)));
			lines.push(format!("item_{i}_target={}", sanitize_ini_value(&it.target)));
			if let Some(args) = it.args.as_deref().filter(|s| !s.is_empty()) {
				lines.push(format!("item_{i}_args={}", sanitize_ini_value(args)));
			}
			if let Some(icon) = it.icon.as_deref().filter(|s| !s.is_empty()) {
				let icon_val = match it.icon_index {
					Some(idx) => format!("{},{}", sanitize_ini_value(icon), idx),
					None => sanitize_ini_value(icon),
				};
				lines.push(format!("item_{i}_icon={icon_val}"));
			}
			if let Some(workdir) = it.workdir.as_deref().filter(|s| !s.is_empty()) {
				lines.push(format!("item_{i}_workdir={}", sanitize_ini_value(workdir)));
			}
		}
		lines.push(String::new());
	}

	lines.join("\r\n").into_bytes()
}

/// Synthesizes an MBR-partitioned FAT12 disk image labeled `VIBESYNC`
/// containing `VIBE_SYNC.INI` and, when provided, `VBSYNC.EXE`.
pub fn build_vibe_sync_fat_image(
	cfg: &VibeSyncConfig,
	exe_bytes: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
	let ini_bytes = encode_vibe_sync_ini(cfg);
	let mut files = vec![VirtualFatFile::new(VIBE_SYNC_INI_NAME, ini_bytes)];
	if let Some(exe) = exe_bytes {
		files.push(VirtualFatFile::new(VIBE_SYNC_EXE_NAME, exe.to_vec()));
	}
	let opts = VirtualFatOptions {
		mbr: true,
		fat_type: VirtualFatType::Fat12,
		sectors_per_cluster: Some(4),
		sectors_per_track: 63,
		heads: 16,
		root_entries: Some(128),
		volume_label: VIBE_SYNC_VOLUME_LABEL.to_string(),
		drive_number: 0x81,
		..Default::default()
	};
	synthesize_fat_disk(&files, &opts)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
		!needle.is_empty() && haystack.windows(needle.len()).any(|w| w == needle)
	}

	#[test]
	fn encode_empty_config_is_empty() {
		let cfg = VibeSyncConfig::default();
		assert!(encode_vibe_sync_ini(&cfg).is_empty());
	}

	#[test]
	fn encode_full_config_matches_js_generator_format() {
		let cfg = VibeSyncConfig {
			width: 1280,
			height: 720,
			bpp: Some(32),
			unix_utc_ms: 1_766_934_063_000,
			icons: vec![
				VibeSyncIcon {
					name: "App Name".to_string(),
					target: r"C:\Path\App.exe".to_string(),
					args: Some("--flag".to_string()),
					icon: Some(r"C:\Path\App.exe".to_string()),
					icon_index: Some(0),
					workdir: Some(r"C:\Path".to_string()),
				},
				VibeSyncIcon {
					name: "Second".to_string(),
					target: r"C:\Second.exe".to_string(),
					args: None,
					icon: Some(r"C:\Second.ico".to_string()),
					icon_index: None,
					workdir: None,
				},
			],
		};
		let expected = concat!(
			"[display]\r\n",
			"width=1280\r\n",
			"height=720\r\n",
			"bpp=32\r\n",
			"\r\n",
			"[clock]\r\n",
			"unix_utc_ms=1766934063000\r\n",
			"\r\n",
			"[icons]\r\n",
			"count=2\r\n",
			"item_0_name=App Name\r\n",
			"item_0_target=C:\\Path\\App.exe\r\n",
			"item_0_args=--flag\r\n",
			"item_0_icon=C:\\Path\\App.exe,0\r\n",
			"item_0_workdir=C:\\Path\r\n",
			"item_1_name=Second\r\n",
			"item_1_target=C:\\Second.exe\r\n",
			"item_1_icon=C:\\Second.ico\r\n",
		);
		let actual = String::from_utf8(encode_vibe_sync_ini(&cfg)).expect("valid utf8");
		assert_eq!(actual, expected);
	}

	#[test]
	fn encode_sanitizes_newlines_and_trims() {
		let cfg = VibeSyncConfig {
			width: 0,
			height: 0,
			bpp: Some(0),
			unix_utc_ms: 0,
			icons: vec![VibeSyncIcon {
				name: "  Line1\r\n\r\nLine2\nLine3  ".to_string(),
				target: "  C:\\Foo\r\nBar.exe  ".to_string(),
				args: Some("  --a\n--b  ".to_string()),
				icon: Some("  C:\\Foo.ico  ".to_string()),
				icon_index: Some(2),
				workdir: Some("\r\nC:\\Work\nDir\r\n".to_string()),
			}],
		};
		let actual = String::from_utf8(encode_vibe_sync_ini(&cfg)).expect("valid utf8");
		let expected = concat!(
			"[icons]\r\n",
			"count=1\r\n",
			"item_0_name=Line1 Line2 Line3\r\n",
			"item_0_target=C:\\Foo Bar.exe\r\n",
			"item_0_args=--a --b\r\n",
			"item_0_icon=C:\\Foo.ico,2\r\n",
			"item_0_workdir=C:\\Work Dir\r\n",
		);
		assert_eq!(actual, expected);
	}

	#[test]
	fn encode_caps_icons_at_max_icon_items() {
		let icons = (0..150)
			.map(|i| VibeSyncIcon {
				name: format!("App {i}"),
				target: format!(r"C:\Apps\app{i}.exe"),
				..Default::default()
			})
			.collect();
		let cfg = VibeSyncConfig {
			width: 1024,
			height: 768,
			bpp: None,
			unix_utc_ms: 0,
			icons,
		};
		let actual = String::from_utf8(encode_vibe_sync_ini(&cfg)).expect("valid utf8");
		assert!(actual.contains("count=128\r\n"));
		assert!(actual.contains("item_127_name=App 127\r\n"));
		assert!(!actual.contains("item_128_name="));
	}

	#[test]
	fn build_fat_image_contains_ini_and_optional_exe() {
		let cfg = VibeSyncConfig {
			width: 1280,
			height: 800,
			bpp: Some(32),
			unix_utc_ms: 1_766_934_063_000,
			icons: vec![VibeSyncIcon {
				name: "Doom".to_string(),
				target: r"C:\DOOM\DOOM.EXE".to_string(),
				..Default::default()
			}],
		};
		let ini_bytes = encode_vibe_sync_ini(&cfg);
		let fake_pe = b"MZ\x90\x00VBSYNC_TEST_PAYLOAD";

		let img = build_vibe_sync_fat_image(&cfg, Some(fake_pe)).expect("synthesize FAT12");
		assert_eq!(img[0x1FE], 0x55);
		assert_eq!(img[0x1FF], 0xAA);
		assert_eq!(img[0x1BE + 4], 0x01); // FAT12 partition type

		let vbr = 63 * 512;
		assert_eq!(&img[vbr + 43..vbr + 54], b"VIBESYNC   ");
		assert_eq!(&img[vbr + 54..vbr + 62], b"FAT12   ");

		assert!(contains_bytes(&img, &ini_bytes));
		assert!(contains_bytes(&img, fake_pe));
		assert!(contains_bytes(&img, b"VBSYNC  EXE"));
	}

	#[test]
	fn build_fat_image_without_exe_contains_ini_only() {
		let cfg = VibeSyncConfig {
			width: 800,
			height: 600,
			bpp: None,
			unix_utc_ms: 1_700_000_000_000,
			icons: Vec::new(),
		};
		let ini_bytes = encode_vibe_sync_ini(&cfg);
		let img = build_vibe_sync_fat_image(&cfg, None).expect("synthesize FAT12");
		assert!(contains_bytes(&img, &ini_bytes));
		assert!(!contains_bytes(&img, b"VBSYNC  EXE"));
	}
}
