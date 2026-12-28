//! Host-side generator for `VIBE_SYNC.INI` and the read-only FAT12 helper drive
//! consumed by `vibe_desktop_sync.exe` (`tooling/vibe_desktop_sync.c`).
//!
//! Matches `tooling/build-desktop-sync.mjs::generateVibeSyncIni` verbatim: CRLF
//! line endings, `[display]` / `[clock]` / `[icons]` sections, newline
//! sanitization, and the 128-icon cap.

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

const FLOPPY_SECTOR_SIZE: usize = 512;
const FLOPPY_TOTAL_SECTORS: usize = 2880;
const FLOPPY_IMAGE_BYTES: usize = FLOPPY_TOTAL_SECTORS * FLOPPY_SECTOR_SIZE; // 1,474,560
const FLOPPY_FAT_SECTORS: usize = 9;
const FLOPPY_NUM_FATS: usize = 2;
const FLOPPY_ROOT_ENTRIES: usize = 224;
const FLOPPY_ROOT_SECTORS: usize = (FLOPPY_ROOT_ENTRIES * 32) / FLOPPY_SECTOR_SIZE; // 14
const FLOPPY_FAT1_START: usize = 1;
const FLOPPY_ROOT_START: usize = FLOPPY_FAT1_START + FLOPPY_NUM_FATS * FLOPPY_FAT_SECTORS; // 19
const FLOPPY_DATA_START: usize = FLOPPY_ROOT_START + FLOPPY_ROOT_SECTORS; // 33
const FLOPPY_DATA_SECTORS: usize = FLOPPY_TOTAL_SECTORS - FLOPPY_DATA_START; // 2847

fn set_fat12_entry(fat: &mut [u8], cluster: u16, value: u16) {
	let off = (cluster as usize * 3) / 2;
	let v = value & 0x0FFF;
	if cluster % 2 == 0 {
		fat[off] = (v & 0xFF) as u8;
		fat[off + 1] = (fat[off + 1] & 0xF0) | ((v >> 8) as u8);
	} else {
		fat[off] = (fat[off] & 0x0F) | (((v & 0x0F) << 4) as u8);
		fat[off + 1] = (v >> 4) as u8;
	}
}

fn write_dir_entry(
	entry: &mut [u8],
	name83: &[u8; 11],
	attr: u8,
	start_cluster: u16,
	file_size: u32,
) {
	entry[0..11].copy_from_slice(name83);
	entry[11] = attr;
	// Standard valid FAT timestamp: 2026-12-28 12:00:00
	let dos_time: u16 = (12 << 11) | (0 << 5);
	let dos_date: u16 = ((2026 - 1980) << 9) | (12 << 5) | 28;
	entry[14..16].copy_from_slice(&dos_time.to_le_bytes());
	entry[16..18].copy_from_slice(&dos_date.to_le_bytes());
	entry[18..20].copy_from_slice(&dos_date.to_le_bytes());
	entry[22..24].copy_from_slice(&dos_time.to_le_bytes());
	entry[24..26].copy_from_slice(&dos_date.to_le_bytes());
	entry[26..28].copy_from_slice(&start_cluster.to_le_bytes());
	entry[28..32].copy_from_slice(&file_size.to_le_bytes());
}

/// Synthesizes a standard 1.44 MB unpartitioned FAT12 superfloppy image
/// (1,474,560 bytes, 2880 sectors, BPB at sector 0, media 0xF0) labeled
/// `VIBESYNC` containing `VIBE_SYN.INI` and, when provided, `VBSYNC.EXE`.
/// Windows XP `flpydisk.sys` + `fastfat.sys` require superfloppy layout on A:.
pub fn build_vibe_sync_fat_image(
	cfg: &VibeSyncConfig,
	exe_bytes: Option<&[u8]>,
) -> Result<Vec<u8>, String> {
	let ini_bytes = encode_vibe_sync_ini(cfg);
	let mut payload: Vec<([u8; 11], &[u8])> = vec![(*b"VIBE_SYNINI", &ini_bytes)];
	if let Some(exe) = exe_bytes {
		payload.push((*b"VBSYNC  EXE", exe));
	}

	let total_clusters: usize = payload
		.iter()
		.map(|(_, data)| data.len().div_ceil(FLOPPY_SECTOR_SIZE))
		.sum();
	if total_clusters > FLOPPY_DATA_SECTORS {
		return Err(format!(
			"VIBESYNC payload needs {total_clusters} sectors, max is {FLOPPY_DATA_SECTORS}"
		));
	}

	let mut img = vec![0u8; FLOPPY_IMAGE_BYTES];

	// Sector 0: standard 1.44 MB FAT12 BPB (superfloppy, no MBR).
	img[0] = 0xEB;
	img[1] = 0x3C;
	img[2] = 0x90;
	img[3..11].copy_from_slice(b"MSDOS5.0");
	img[11..13].copy_from_slice(&(FLOPPY_SECTOR_SIZE as u16).to_le_bytes()); // BytsPerSec
	img[13] = 1; // SecPerClus
	img[14..16].copy_from_slice(&1u16.to_le_bytes()); // RsvdSecCnt
	img[16] = FLOPPY_NUM_FATS as u8; // NumFATs
	img[17..19].copy_from_slice(&(FLOPPY_ROOT_ENTRIES as u16).to_le_bytes()); // RootEntCnt
	img[19..21].copy_from_slice(&(FLOPPY_TOTAL_SECTORS as u16).to_le_bytes()); // TotSec16
	img[21] = 0xF0; // Media descriptor: 1.44 MB 3.5" floppy
	img[22..24].copy_from_slice(&(FLOPPY_FAT_SECTORS as u16).to_le_bytes()); // FATSz16
	img[24..26].copy_from_slice(&18u16.to_le_bytes()); // SecPerTrk
	img[26..28].copy_from_slice(&2u16.to_le_bytes()); // NumHeads
	img[36] = 0x00; // BS_DrvNum (floppy A:)
	img[38] = 0x29; // BS_BootSig
	img[39..43].copy_from_slice(&0x5642_5359u32.to_le_bytes()); // BS_VolID ("VBSY")
	img[43..54].copy_from_slice(b"VIBESYNC   "); // BS_VolLab
	img[54..62].copy_from_slice(b"FAT12   "); // BS_FilSysType
	img[0x1FE] = 0x55;
	img[0x1FF] = 0xAA;

	let mut fat = vec![0u8; FLOPPY_FAT_SECTORS * FLOPPY_SECTOR_SIZE];
	fat[0] = 0xF0;
	fat[1] = 0xFF;
	fat[2] = 0xFF;

	let root_off = FLOPPY_ROOT_START * FLOPPY_SECTOR_SIZE;
	write_dir_entry(&mut img[root_off..root_off + 32], b"VIBESYNC   ", 0x08, 0, 0);

	let mut next_cluster: u16 = 2;
	for (idx, (name83, data)) in payload.iter().enumerate() {
		let sectors = data.len().div_ceil(FLOPPY_SECTOR_SIZE);
		let start_cluster = if sectors == 0 { 0 } else { next_cluster };
		for s in 0..sectors {
			let cur = next_cluster + s as u16;
			let nxt = if s + 1 < sectors { cur + 1 } else { 0x0FFF };
			set_fat12_entry(&mut fat, cur, nxt);
			let src_start = s * FLOPPY_SECTOR_SIZE;
			let src_end = (src_start + FLOPPY_SECTOR_SIZE).min(data.len());
			let dst_sector = FLOPPY_DATA_START + (cur as usize - 2);
			let dst_start = dst_sector * FLOPPY_SECTOR_SIZE;
			img[dst_start..dst_start + (src_end - src_start)].copy_from_slice(&data[src_start..src_end]);
		}
		next_cluster += sectors as u16;

		let entry_off = root_off + (idx + 1) * 32;
		write_dir_entry(
			&mut img[entry_off..entry_off + 32],
			name83,
			0x20,
			start_cluster,
			data.len() as u32,
		);
	}

	let fat1_off = FLOPPY_FAT1_START * FLOPPY_SECTOR_SIZE;
	let fat2_off = (FLOPPY_FAT1_START + FLOPPY_FAT_SECTORS) * FLOPPY_SECTOR_SIZE;
	img[fat1_off..fat1_off + fat.len()].copy_from_slice(&fat);
	img[fat2_off..fat2_off + fat.len()].copy_from_slice(&fat);

	Ok(img)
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
		assert_eq!(img.len(), 1_474_560);
		assert_eq!(img[0x15], 0xF0); // 1.44 MB floppy media descriptor
		assert_eq!(&img[43..54], b"VIBESYNC   ");
		assert_eq!(&img[54..62], b"FAT12   ");
		assert_eq!(img[0x1FE], 0x55);
		assert_eq!(img[0x1FF], 0xAA);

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
