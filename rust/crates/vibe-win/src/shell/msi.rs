//! Windows Installer (`msiexec.exe`) engine (CLI parser, OLE2 CFB header/FAT/directory
//! parser, property table, install action sequence) and Microsoft Management Console
//! (`mmc.exe`) snap-in host (`devmgmt.msc`, `services.msc`, `eventvwr.msc`, `diskmgmt.msc`,
//! `compmgmt.msc`, `secpol.msc`, `gpedit.msc`).

use std::collections::HashMap;

use super::basename_win;

// ============================================================================
// Part A: Windows Installer (msiexec.exe) & OLE2 CFB Parser
// ============================================================================

/// Standard OLE2 Compound File Binary (CFB) 8-byte signature.
pub const CFB_SIGNATURE: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const ENDOFCHAIN: u32 = 0xFFFF_FFFE;
const FREESECT: u32 = 0xFFFF_FFFF;
const FATSECT: u32 = 0xFFFF_FFFD;

/// Standard Windows Installer exit codes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MsiExitCode;

impl MsiExitCode {
    pub const ERROR_SUCCESS: u32 = 0;
    pub const ERROR_INVALID_PARAMETER: u32 = 87;
    pub const ERROR_INSTALL_USEREXIT: u32 = 1602;
    pub const ERROR_INSTALL_FAILURE: u32 = 1603;
    pub const ERROR_UNKNOWN_PRODUCT: u32 = 1605;
    pub const ERROR_INSTALL_PACKAGE_OPEN_FAILED: u32 = 1619;
    pub const ERROR_INSTALL_PACKAGE_INVALID: u32 = 1620;
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiActionMode {
    Install,
    Uninstall,
    Admin,
    Repair,
    Help,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiUiLevel {
    Full,
    Reduced,
    Basic,
    None,
}

/// Parsed `msiexec.exe` command line.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiCommandLine {
    pub action: MsiActionMode,
    pub target: String,
    pub ui_level: MsiUiLevel,
    pub log_flags: Option<String>,
    pub log_file: Option<String>,
    pub no_restart: bool,
    pub force_restart: bool,
    pub properties: HashMap<String, String>,
}

/// Parse an `msiexec.exe` argument string (`/i`, `/x`, `/a`, `/f`, `/qn`, `/qb`, `/l*v`, `PROP=VAL`).
pub fn parse_msi_command_line(input: &str) -> Result<MsiCommandLine, String> {
    let tokens = split_msi_args(input);
    let mut action: Option<MsiActionMode> = None;
    let mut target = String::new();
    let mut ui_level = MsiUiLevel::Full;
    let mut log_flags: Option<String> = None;
    let mut log_file: Option<String> = None;
    let mut no_restart = false;
    let mut force_restart = false;
    let mut properties = HashMap::new();

    let mut i = 0;
    if tokens
        .first()
        .is_some_and(|t| t.eq_ignore_ascii_case("msiexec") || t.eq_ignore_ascii_case("msiexec.exe"))
    {
        i = 1;
    }

    while i < tokens.len() {
        let tok = &tokens[i];
        let lower = tok.to_ascii_lowercase();

        if lower == "/?" || lower == "-?" || lower == "/h" || lower == "/help" {
            action = Some(MsiActionMode::Help);
            i += 1;
            continue;
        }
        if lower == "/i" || lower == "-i" || lower == "/package" {
            action = Some(MsiActionMode::Install);
            if let Some(next) = tokens.get(i + 1) {
                target = next.clone();
                i += 2;
                continue;
            }
            return Err("Missing package path after /i".to_string());
        }
        if lower == "/x" || lower == "-x" {
            action = Some(MsiActionMode::Uninstall);
            if let Some(next) = tokens.get(i + 1) {
                target = next.clone();
                i += 2;
                continue;
            }
            return Err("Missing package or product code after /x".to_string());
        }
        if lower == "/a" || lower == "-a" {
            action = Some(MsiActionMode::Admin);
            if let Some(next) = tokens.get(i + 1) {
                target = next.clone();
                i += 2;
                continue;
            }
            return Err("Missing package path after /a".to_string());
        }
        if lower.starts_with("/f") || lower.starts_with("-f") {
            action = Some(MsiActionMode::Repair);
            if let Some(next) = tokens.get(i + 1) {
                target = next.clone();
                i += 2;
                continue;
            }
            return Err("Missing package path after /f".to_string());
        }
        if lower.starts_with("/q") || lower.starts_with("-q") {
            let suffix = &lower[2..];
            ui_level = if suffix.is_empty() || suffix.starts_with('n') {
                MsiUiLevel::None
            } else if suffix.starts_with('b') {
                MsiUiLevel::Basic
            } else if suffix.starts_with('r') {
                MsiUiLevel::Reduced
            } else {
                MsiUiLevel::Full
            };
            i += 1;
            continue;
        }
        if lower.starts_with("/l") || lower.starts_with("-l") {
            log_flags = Some(tok[2..].to_string());
            if let Some(next) = tokens.get(i + 1) {
                log_file = Some(next.clone());
                i += 2;
                continue;
            }
            return Err("Missing log file path after /l".to_string());
        }
        if lower == "/norestart" || lower == "-norestart" {
            no_restart = true;
            i += 1;
            continue;
        }
        if lower == "/forcerestart" || lower == "-forcerestart" {
            force_restart = true;
            i += 1;
            continue;
        }
        if let Some(eq) = tok.find('=') {
            let k = tok[..eq].trim().to_string();
            let v = tok[eq + 1..].trim_matches('"').to_string();
            if !k.is_empty() {
                properties.insert(k, v);
            }
            i += 1;
            continue;
        }
        if target.is_empty() && !tok.starts_with('/') && !tok.starts_with('-') {
            target = tok.clone();
        }
        i += 1;
    }

    let resolved_action = action.unwrap_or_else(|| {
        if target.is_empty() {
            MsiActionMode::Help
        } else {
            MsiActionMode::Install
        }
    });

    Ok(MsiCommandLine {
        action: resolved_action,
        target,
        ui_level,
        log_flags,
        log_file,
        no_restart,
        force_restart,
        properties,
    })
}

fn split_msi_args(input: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = input.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        let mut cur = String::new();
        let mut in_quotes = false;
        while i < chars.len() {
            let c = chars[i];
            if c == '"' {
                in_quotes = !in_quotes;
                i += 1;
                continue;
            }
            if !in_quotes && c.is_whitespace() {
                break;
            }
            cur.push(c);
            i += 1;
        }
        out.push(cur);
    }
    out
}

/// Parsed OLE2 Compound File Binary (CFB) header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CfbHeader {
    pub major_version: u16,
    pub minor_version: u16,
    pub sector_size: usize,
    pub mini_sector_size: usize,
    pub fat_sector_count: u32,
    pub first_dir_sector: u32,
    pub mini_stream_cutoff: u32,
    pub first_mini_fat_sector: u32,
    pub mini_fat_sector_count: u32,
    pub first_difat_sector: u32,
    pub difat_sector_count: u32,
}

/// Directory entry inside an OLE2 CFB container.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CfbDirectoryEntry {
    pub index: usize,
    pub name: String,
    pub decoded_msi_name: String,
    pub object_type: u8, // 0=empty, 1=storage, 2=stream, 5=root
    pub start_sector: u32,
    pub stream_size: u64,
}

/// Parsed OLE2 CFB container with FAT-resolved streams.
#[derive(Debug, Clone)]
pub struct CfbDocument {
    pub header: CfbHeader,
    pub entries: Vec<CfbDirectoryEntry>,
    pub streams: HashMap<String, Vec<u8>>,
}

fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

fn read_u64_le(bytes: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        bytes[off],
        bytes[off + 1],
        bytes[off + 2],
        bytes[off + 3],
        bytes[off + 4],
        bytes[off + 5],
        bytes[off + 6],
        bytes[off + 7],
    ])
}

/// Decode MSI compressed stream names (UTF-16 characters in `0x3800..=0x4840`).
pub fn decode_msi_stream_name(raw: &str) -> String {
    const ALPHABET: &[u8; 64] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz._";
    let mut out = String::new();
    for ch in raw.chars() {
        let code = ch as u32;
        if (0x3800..0x4800).contains(&code) {
            let v = code - 0x3800;
            out.push(ALPHABET[(v & 0x3F) as usize] as char);
            out.push(ALPHABET[((v >> 6) & 0x3F) as usize] as char);
        } else if (0x4800..0x4840).contains(&code) {
            out.push(ALPHABET[(code - 0x4800) as usize] as char);
        } else if code == 0x4840 {
            out.push('!');
        } else {
            out.push(ch);
        }
    }
    out
}

/// Parse an OLE2 CFB binary buffer (`.msi`, `.doc`, etc.).
pub fn parse_cfb(bytes: &[u8]) -> Result<CfbDocument, String> {
    if bytes.len() < 512 {
        return Err("CFB buffer shorter than 512-byte header".to_string());
    }
    if bytes[0..8] != CFB_SIGNATURE {
        return Err("Invalid OLE2 CFB signature".to_string());
    }

    let minor_version = read_u16_le(bytes, 24);
    let major_version = read_u16_le(bytes, 26);
    let sector_shift = read_u16_le(bytes, 30);
    let mini_sector_shift = read_u16_le(bytes, 32);
    if sector_shift != 9 && sector_shift != 12 {
        return Err(format!("Unsupported CFB sector shift: {sector_shift}"));
    }
    let sector_size = 1usize << sector_shift;
    let mini_sector_size = 1usize << mini_sector_shift.min(12);

    let fat_sector_count = read_u32_le(bytes, 44);
    let first_dir_sector = read_u32_le(bytes, 48);
    let mini_stream_cutoff = read_u32_le(bytes, 56);
    let first_mini_fat_sector = read_u32_le(bytes, 60);
    let mini_fat_sector_count = read_u32_le(bytes, 64);
    let first_difat_sector = read_u32_le(bytes, 68);
    let difat_sector_count = read_u32_le(bytes, 72);

    let header = CfbHeader {
        major_version,
        minor_version,
        sector_size,
        mini_sector_size,
        fat_sector_count,
        first_dir_sector,
        mini_stream_cutoff,
        first_mini_fat_sector,
        mini_fat_sector_count,
        first_difat_sector,
        difat_sector_count,
    };

    // Collect FAT sector IDs from the 109 inline DIFAT slots in the header.
    let mut fat_sector_ids = Vec::new();
    for slot in 0..109 {
        let sid = read_u32_le(bytes, 76 + slot * 4);
        if sid < FATSECT {
            fat_sector_ids.push(sid);
        }
    }

    // Follow optional DIFAT chain for very large files.
    let mut difat_sid = first_difat_sector;
    let mut difat_hops = 0u32;
    while difat_sid < FATSECT && difat_hops < difat_sector_count.max(1024) {
        difat_hops += 1;
        let off = sector_offset(difat_sid, sector_size)?;
        if off + sector_size > bytes.len() {
            break;
        }
        let entries_per_sec = sector_size / 4;
        for idx in 0..entries_per_sec - 1 {
            let sid = read_u32_le(bytes, off + idx * 4);
            if sid < FATSECT {
                fat_sector_ids.push(sid);
            }
        }
        difat_sid = read_u32_le(bytes, off + (entries_per_sec - 1) * 4);
    }

    // Build flat FAT table.
    let mut fat = Vec::new();
    for sid in fat_sector_ids {
        let off = sector_offset(sid, sector_size)?;
        if off + sector_size > bytes.len() {
            break;
        }
        for idx in 0..(sector_size / 4) {
            fat.push(read_u32_le(bytes, off + idx * 4));
        }
    }

    // Read directory stream via FAT chain.
    let dir_bytes = read_sector_chain(bytes, &fat, first_dir_sector, sector_size, None)?;
    let mut entries = Vec::new();
    let entry_count = dir_bytes.len() / 128;
    for idx in 0..entry_count {
        let base = idx * 128;
        let obj_type = dir_bytes[base + 66];
        if obj_type == 0 {
            continue;
        }
        let name_byte_len = (read_u16_le(&dir_bytes, base + 64) as usize).min(64);
        let mut utf16 = Vec::new();
        let mut p = 0;
        while p + 1 < name_byte_len {
            let unit = read_u16_le(&dir_bytes, base + p);
            if unit == 0 {
                break;
            }
            utf16.push(unit);
            p += 2;
        }
        let name = String::from_utf16_lossy(&utf16);
        let decoded_msi_name = decode_msi_stream_name(&name);
        let start_sector = read_u32_le(&dir_bytes, base + 116);
        let stream_size = if major_version >= 4 {
            read_u64_le(&dir_bytes, base + 120)
        } else {
            read_u32_le(&dir_bytes, base + 120) as u64
        };
        entries.push(CfbDirectoryEntry {
            index: idx,
            name,
            decoded_msi_name,
            object_type: obj_type,
            start_sector,
            stream_size,
        });
    }

    // Extract optional mini-FAT and root mini-stream.
    let mini_fat: Vec<u32> = if first_mini_fat_sector < FATSECT && mini_fat_sector_count > 0 {
        let mf_bytes =
            read_sector_chain(bytes, &fat, first_mini_fat_sector, sector_size, None).unwrap_or_default();
        (0..mf_bytes.len() / 4)
            .map(|k| read_u32_le(&mf_bytes, k * 4))
            .collect()
    } else {
        Vec::new()
    };

    let root_mini_stream = entries
        .iter()
        .find(|e| e.object_type == 5)
        .and_then(|root| {
            if root.start_sector < FATSECT && root.stream_size > 0 {
                read_sector_chain(
                    bytes,
                    &fat,
                    root.start_sector,
                    sector_size,
                    Some(root.stream_size as usize),
                )
                .ok()
            } else {
                None
            }
        })
        .unwrap_or_default();

    // Extract every stream entry.
    let mut streams = HashMap::new();
    for entry in &entries {
        if entry.object_type != 2 {
            continue;
        }
        let size = entry.stream_size as usize;
        let data = if size == 0 || entry.start_sector >= FATSECT {
            Vec::new()
        } else if (entry.stream_size as u32) < mini_stream_cutoff && !root_mini_stream.is_empty() {
            read_mini_chain(
                &root_mini_stream,
                &mini_fat,
                entry.start_sector,
                mini_sector_size,
                size,
            )
        } else {
            read_sector_chain(bytes, &fat, entry.start_sector, sector_size, Some(size))
                .unwrap_or_default()
        };
        streams.insert(entry.name.clone(), data);
    }

    Ok(CfbDocument {
        header,
        entries,
        streams,
    })
}

fn sector_offset(sid: u32, sector_size: usize) -> Result<usize, String> {
    (sid as usize)
        .checked_add(1)
        .and_then(|n| n.checked_mul(sector_size))
        .ok_or_else(|| "CFB sector offset overflow".to_string())
}

fn read_sector_chain(
    bytes: &[u8],
    fat: &[u32],
    start_sid: u32,
    sector_size: usize,
    max_len: Option<usize>,
) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut sid = start_sid;
    let mut guard = 0usize;
    let max_hops = fat.len().max(1) + 1;

    while sid < FATSECT && guard < max_hops {
        guard += 1;
        let off = sector_offset(sid, sector_size)?;
        if off + sector_size > bytes.len() {
            break;
        }
        out.extend_from_slice(&bytes[off..off + sector_size]);
        if let Some(limit) = max_len {
            if out.len() >= limit {
                out.truncate(limit);
                break;
            }
        }
        sid = *fat.get(sid as usize).unwrap_or(&ENDOFCHAIN);
    }
    if let Some(limit) = max_len {
        out.truncate(limit);
    }
    Ok(out)
}

fn read_mini_chain(
    mini_stream: &[u8],
    mini_fat: &[u32],
    start_sid: u32,
    mini_sector_size: usize,
    size: usize,
) -> Vec<u8> {
    let mut out = Vec::with_capacity(size);
    let mut sid = start_sid;
    let mut guard = 0usize;
    let max_hops = mini_fat.len().max(1) + 1;
    while sid < FATSECT && guard < max_hops && out.len() < size {
        guard += 1;
        let off = (sid as usize) * mini_sector_size;
        if off + mini_sector_size > mini_stream.len() {
            break;
        }
        out.extend_from_slice(&mini_stream[off..off + mini_sector_size]);
        sid = *mini_fat.get(sid as usize).unwrap_or(&ENDOFCHAIN);
    }
    out.truncate(size);
    out
}

/// Build a valid v3 OLE2 CFB container (512-byte sectors) from named streams.
/// Sets `mini_stream_cutoff = 0` so every stream is stored directly in regular FAT sectors.
pub fn build_cfb(streams: &[(&str, &[u8])]) -> Vec<u8> {
    const SEC: usize = 512;
    let mut sectors: Vec<[u8; SEC]> = Vec::new();
    let mut fat: Vec<u32> = Vec::new();

    // Reserve sector 0 for FAT (will be written after allocations; supports up to 128 sectors).
    sectors.push([0u8; SEC]);
    fat.push(FATSECT);

    // Reserve directory sectors (4 entries per 512-byte sector).
    let total_dir_entries = 1 + streams.len(); // Root Entry + streams
    let dir_sector_count = total_dir_entries.div_ceil(4);
    let first_dir_sector = sectors.len() as u32;
    for i in 0..dir_sector_count {
        sectors.push([0u8; SEC]);
        let next = if i + 1 < dir_sector_count {
            first_dir_sector + i as u32 + 1
        } else {
            ENDOFCHAIN
        };
        fat.push(next);
    }

    // Write stream payload sectors and record `(start_sector, len)`.
    let mut stream_meta: Vec<(u32, usize)> = Vec::with_capacity(streams.len());
    for (_, data) in streams {
        if data.is_empty() {
            stream_meta.push((ENDOFCHAIN, 0));
            continue;
        }
        let start = sectors.len() as u32;
        let chunks = data.len().div_ceil(SEC);
        for c in 0..chunks {
            let mut buf = [0u8; SEC];
            let slice_start = c * SEC;
            let slice_end = (slice_start + SEC).min(data.len());
            buf[..slice_end - slice_start].copy_from_slice(&data[slice_start..slice_end]);
            sectors.push(buf);
            let next = if c + 1 < chunks {
                start + c as u32 + 1
            } else {
                ENDOFCHAIN
            };
            fat.push(next);
        }
        stream_meta.push((start, data.len()));
    }

    // Populate directory entries.
    write_dir_entry(&mut sectors, first_dir_sector as usize, 0, "Root Entry", 5, ENDOFCHAIN, 0);
    for (idx, ((name, _), (start_sid, size))) in streams.iter().zip(stream_meta.iter()).enumerate() {
        write_dir_entry(
            &mut sectors,
            first_dir_sector as usize,
            idx + 1,
            name,
            2,
            *start_sid,
            *size as u32,
        );
    }

    // Populate FAT sector 0.
    for i in 0..128 {
        let val = *fat.get(i).unwrap_or(&FREESECT);
        sectors[0][i * 4..i * 4 + 4].copy_from_slice(&val.to_le_bytes());
    }

    // Build 512-byte CFB header.
    let mut hdr = [0u8; SEC];
    hdr[0..8].copy_from_slice(&CFB_SIGNATURE);
    hdr[24..26].copy_from_slice(&0x003Eu16.to_le_bytes()); // minor version
    hdr[26..28].copy_from_slice(&0x0003u16.to_le_bytes()); // major version 3
    hdr[28..30].copy_from_slice(&0xFFFEu16.to_le_bytes()); // little-endian BOM
    hdr[30..32].copy_from_slice(&9u16.to_le_bytes()); // sector shift = 512
    hdr[32..34].copy_from_slice(&6u16.to_le_bytes()); // mini sector shift = 64
    hdr[44..48].copy_from_slice(&1u32.to_le_bytes()); // fat sector count
    hdr[48..52].copy_from_slice(&first_dir_sector.to_le_bytes());
    hdr[56..60].copy_from_slice(&0u32.to_le_bytes()); // mini stream cutoff = 0
    hdr[60..64].copy_from_slice(&ENDOFCHAIN.to_le_bytes());
    hdr[64..68].copy_from_slice(&0u32.to_le_bytes());
    hdr[68..72].copy_from_slice(&ENDOFCHAIN.to_le_bytes());
    hdr[72..76].copy_from_slice(&0u32.to_le_bytes());
    // DIFAT slot 0 points to FAT sector 0; remaining 108 slots are FREESECT.
    hdr[76..80].copy_from_slice(&0u32.to_le_bytes());
    for slot in 1..109 {
        let off = 76 + slot * 4;
        hdr[off..off + 4].copy_from_slice(&FREESECT.to_le_bytes());
    }

    let mut out = Vec::with_capacity((1 + sectors.len()) * SEC);
    out.extend_from_slice(&hdr);
    for s in sectors {
        out.extend_from_slice(&s);
    }
    out
}

fn write_dir_entry(
    sectors: &mut [[u8; 512]],
    first_dir_sector: usize,
    entry_idx: usize,
    name: &str,
    obj_type: u8,
    start_sector: u32,
    stream_size: u32,
) {
    let sec_idx = first_dir_sector + entry_idx / 4;
    let base = (entry_idx % 4) * 128;
    let buf = &mut sectors[sec_idx][base..base + 128];

    let utf16: Vec<u16> = name.encode_utf16().take(31).collect();
    for (i, unit) in utf16.iter().enumerate() {
        buf[i * 2..i * 2 + 2].copy_from_slice(&unit.to_le_bytes());
    }
    let byte_len = ((utf16.len() + 1) * 2) as u16;
    buf[64..66].copy_from_slice(&byte_len.to_le_bytes());
    buf[66] = obj_type;
    buf[67] = 1; // black node color
    buf[68..72].copy_from_slice(&FREESECT.to_le_bytes());
    buf[72..76].copy_from_slice(&FREESECT.to_le_bytes());
    buf[76..80].copy_from_slice(&FREESECT.to_le_bytes());
    buf[116..120].copy_from_slice(&start_sector.to_le_bytes());
    buf[120..124].copy_from_slice(&stream_size.to_le_bytes());
}

/// Windows Installer property table with `[PropertyName]` template expansion.
#[derive(Debug, Clone, Default)]
pub struct MsiPropertyTable {
    props: HashMap<String, String>,
}

impl MsiPropertyTable {
    pub fn new_default() -> Self {
        let mut table = Self::default();
        table.set("TARGETDIR", r"C:\Program Files\");
        table.set("ProgramFilesFolder", r"C:\Program Files\");
        table.set("WindowsFolder", r"C:\Windows\");
        table.set("SystemFolder", r"C:\Windows\System32\");
        table.set("ALLUSERS", "1");
        table.set("VersionNT", "501");
        table
    }

    pub fn set(&mut self, key: &str, value: &str) {
        self.props.insert(key.to_string(), value.to_string());
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.props.get(key).map(String::as_str)
    }

    pub fn expand(&self, template: &str) -> String {
        let mut out = String::with_capacity(template.len());
        let chars: Vec<char> = template.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            if chars[i] == '[' {
                if let Some(end_rel) = chars[i + 1..].iter().position(|&c| c == ']') {
                    let key: String = chars[i + 1..i + 1 + end_rel].iter().collect();
                    if let Some(val) = self.props.get(&key) {
                        out.push_str(val);
                    }
                    i = i + 2 + end_rel;
                    continue;
                }
            }
            out.push(chars[i]);
            i += 1;
        }
        out
    }
}

/// Standard `InstallExecuteSequence` steps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiActionStep {
    CostInitialize,
    FileCost,
    CostFinalize,
    InstallValidate,
    InstallInitialize,
    CreateFolders,
    InstallFiles,
    WriteRegistryValues,
    CreateShortcuts,
    RegisterProduct,
    InstallFinalize,
    RemoveShortcuts,
    RemoveRegistryValues,
    RemoveFiles,
    UnregisterProduct,
}

impl MsiActionStep {
    pub const INSTALL_SEQUENCE: &'static [MsiActionStep] = &[
        Self::CostInitialize,
        Self::FileCost,
        Self::CostFinalize,
        Self::InstallValidate,
        Self::InstallInitialize,
        Self::CreateFolders,
        Self::InstallFiles,
        Self::WriteRegistryValues,
        Self::CreateShortcuts,
        Self::RegisterProduct,
        Self::InstallFinalize,
    ];

    pub const UNINSTALL_SEQUENCE: &'static [MsiActionStep] = &[
        Self::InstallValidate,
        Self::InstallInitialize,
        Self::RemoveShortcuts,
        Self::RemoveRegistryValues,
        Self::RemoveFiles,
        Self::UnregisterProduct,
        Self::InstallFinalize,
    ];
}

/// High-level MSI package descriptor (parsed from a CFB `.msi` or constructed in memory).
#[derive(Debug, Clone)]
pub struct MsiPackage {
    pub product_code: String,
    pub product_name: String,
    pub product_version: String,
    pub manufacturer: String,
    pub default_install_dir: String,
    pub files: Vec<String>,
    pub registry_keys: Vec<(String, String)>,
    pub shortcuts: Vec<String>,
}

/// Result of executing an `msiexec.exe` operation.
#[derive(Debug, Clone)]
pub struct MsiExecutionResult {
    pub ok: bool,
    pub exit_code: u32,
    pub action: MsiActionMode,
    pub product_code: Option<String>,
    pub product_name: Option<String>,
    pub install_dir: Option<String>,
    pub executed_steps: Vec<MsiActionStep>,
    pub rolled_back: bool,
    pub log_lines: Vec<String>,
}

/// Stateful Windows Installer (`msiexec.exe`) engine tracking installed products.
#[derive(Debug, Clone, Default)]
pub struct MsiInstaller {
    installed: HashMap<String, (MsiPackage, MsiPropertyTable)>,
}

impl MsiInstaller {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn is_installed(&self, product_code: &str) -> bool {
        self.installed.contains_key(product_code)
    }

    pub fn installed_products(&self) -> Vec<&MsiPackage> {
        self.installed.values().map(|(pkg, _)| pkg).collect()
    }

    /// Parse a CFB `.msi` binary whose `Property` stream contains `KEY=VALUE` lines.
    pub fn load_package_from_cfb(bytes: &[u8]) -> Result<MsiPackage, String> {
        let doc = parse_cfb(bytes)?;
        let mut props = HashMap::new();
        if let Some(prop_bytes) = doc
            .streams
            .get("Property")
            .or_else(|| doc.streams.get("!Property"))
        {
            let text = String::from_utf8_lossy(prop_bytes);
            for line in text.lines() {
                if let Some((k, v)) = line.split_once('=') {
                    props.insert(k.trim().to_string(), v.trim().to_string());
                }
            }
        }
        let product_code = props
            .get("ProductCode")
            .cloned()
            .ok_or_else(|| "MSI package missing ProductCode property".to_string())?;
        let product_name = props
            .get("ProductName")
            .cloned()
            .unwrap_or_else(|| "Unnamed Product".to_string());
        let product_version = props
            .get("ProductVersion")
            .cloned()
            .unwrap_or_else(|| "1.0.0".to_string());
        let manufacturer = props
            .get("Manufacturer")
            .cloned()
            .unwrap_or_else(|| "Unknown".to_string());
        let default_install_dir = props
            .get("INSTALLDIR")
            .cloned()
            .unwrap_or_else(|| format!(r"C:\Program Files\{product_name}"));

        let files = doc
            .streams
            .get("File")
            .map(|b| {
                String::from_utf8_lossy(b)
                    .lines()
                    .map(|l| l.trim().to_string())
                    .filter(|l| !l.is_empty())
                    .collect()
            })
            .unwrap_or_default();

        Ok(MsiPackage {
            product_code,
            product_name,
            product_version,
            manufacturer,
            default_install_dir,
            files,
            registry_keys: Vec::new(),
            shortcuts: Vec::new(),
        })
    }

    /// Execute an `msiexec` command against a package with optional fault injection on a step.
    pub fn execute(
        &mut self,
        cmd: &MsiCommandLine,
        package: Option<&MsiPackage>,
        fail_on_step: Option<MsiActionStep>,
    ) -> MsiExecutionResult {
        let mut log = Vec::new();
        let mut executed = Vec::new();

        match cmd.action {
            MsiActionMode::Help => MsiExecutionResult {
                ok: true,
                exit_code: MsiExitCode::ERROR_SUCCESS,
                action: MsiActionMode::Help,
                product_code: None,
                product_name: None,
                install_dir: None,
                executed_steps: executed,
                rolled_back: false,
                log_lines: vec!["Windows Installer (msiexec.exe) /i /x /a /f /qn /qb /l*v".to_string()],
            },
            MsiActionMode::Install | MsiActionMode::Admin | MsiActionMode::Repair => {
                let Some(pkg) = package else {
                    return MsiExecutionResult {
                        ok: false,
                        exit_code: MsiExitCode::ERROR_INSTALL_PACKAGE_OPEN_FAILED,
                        action: cmd.action,
                        product_code: None,
                        product_name: None,
                        install_dir: None,
                        executed_steps: executed,
                        rolled_back: false,
                        log_lines: vec![format!("Failed to open package: {}", cmd.target)],
                    };
                };

                let mut props = MsiPropertyTable::new_default();
                props.set("ProductCode", &pkg.product_code);
                props.set("ProductName", &pkg.product_name);
                props.set("ProductVersion", &pkg.product_version);
                props.set("Manufacturer", &pkg.manufacturer);
                props.set("INSTALLDIR", &pkg.default_install_dir);
                for (k, v) in &cmd.properties {
                    props.set(k, v);
                }

                let install_dir = props
                    .get("INSTALLDIR")
                    .or_else(|| props.get("TARGETDIR"))
                    .unwrap_or(&pkg.default_install_dir)
                    .to_string();

                for &step in MsiActionStep::INSTALL_SEQUENCE {
                    if fail_on_step == Some(step) {
                        log.push(format!("Action failed: {step:?}; rolling back"));
                        return MsiExecutionResult {
                            ok: false,
                            exit_code: MsiExitCode::ERROR_INSTALL_FAILURE,
                            action: cmd.action,
                            product_code: Some(pkg.product_code.clone()),
                            product_name: Some(pkg.product_name.clone()),
                            install_dir: Some(install_dir),
                            executed_steps: executed,
                            rolled_back: true,
                            log_lines: log,
                        };
                    }
                    log.push(format!("Action start: {step:?}"));
                    executed.push(step);
                }

                self.installed
                    .insert(pkg.product_code.clone(), (pkg.clone(), props));

                MsiExecutionResult {
                    ok: true,
                    exit_code: MsiExitCode::ERROR_SUCCESS,
                    action: cmd.action,
                    product_code: Some(pkg.product_code.clone()),
                    product_name: Some(pkg.product_name.clone()),
                    install_dir: Some(install_dir),
                    executed_steps: executed,
                    rolled_back: false,
                    log_lines: log,
                }
            }
            MsiActionMode::Uninstall => {
                let code = package
                    .map(|p| p.product_code.clone())
                    .unwrap_or_else(|| cmd.target.clone());
                let Some((pkg, _)) = self.installed.remove(&code) else {
                    return MsiExecutionResult {
                        ok: false,
                        exit_code: MsiExitCode::ERROR_UNKNOWN_PRODUCT,
                        action: MsiActionMode::Uninstall,
                        product_code: Some(code),
                        product_name: None,
                        install_dir: None,
                        executed_steps: executed,
                        rolled_back: false,
                        log_lines: vec!["Product is not currently installed.".to_string()],
                    };
                };
                for &step in MsiActionStep::UNINSTALL_SEQUENCE {
                    log.push(format!("Action start: {step:?}"));
                    executed.push(step);
                }
                MsiExecutionResult {
                    ok: true,
                    exit_code: MsiExitCode::ERROR_SUCCESS,
                    action: MsiActionMode::Uninstall,
                    product_code: Some(pkg.product_code),
                    product_name: Some(pkg.product_name),
                    install_dir: Some(pkg.default_install_dir),
                    executed_steps: executed,
                    rolled_back: false,
                    log_lines: log,
                }
            }
        }
    }
}

// ============================================================================
// Part B: Microsoft Management Console (mmc.exe) Snap-In Host
// ============================================================================

/// Built-in `.msc` snap-in identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum MmcSnapInId {
    DevMgmt,
    Services,
    EventVwr,
    DiskMgmt,
    CompMgmt,
    SecPol,
    GpEdit,
}

impl MmcSnapInId {
    pub const ALL: &'static [MmcSnapInId] = &[
        Self::DevMgmt,
        Self::Services,
        Self::EventVwr,
        Self::DiskMgmt,
        Self::CompMgmt,
        Self::SecPol,
        Self::GpEdit,
    ];

    pub const fn filename(self) -> &'static str {
        match self {
            Self::DevMgmt => "devmgmt.msc",
            Self::Services => "services.msc",
            Self::EventVwr => "eventvwr.msc",
            Self::DiskMgmt => "diskmgmt.msc",
            Self::CompMgmt => "compmgmt.msc",
            Self::SecPol => "secpol.msc",
            Self::GpEdit => "gpedit.msc",
        }
    }

    pub const fn title(self) -> &'static str {
        match self {
            Self::DevMgmt => "Device Manager",
            Self::Services => "Services",
            Self::EventVwr => "Event Viewer",
            Self::DiskMgmt => "Disk Management",
            Self::CompMgmt => "Computer Management",
            Self::SecPol => "Local Security Policy",
            Self::GpEdit => "Local Group Policy Editor",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        let base = basename_win(name).to_ascii_lowercase();
        let stem = base.strip_suffix(".msc").unwrap_or(&base);
        match stem {
            "devmgmt" => Some(Self::DevMgmt),
            "services" => Some(Self::Services),
            "eventvwr" => Some(Self::EventVwr),
            "diskmgmt" => Some(Self::DiskMgmt),
            "compmgmt" => Some(Self::CompMgmt),
            "secpol" => Some(Self::SecPol),
            "gpedit" => Some(Self::GpEdit),
            _ => None,
        }
    }
}

/// Metadata registered for an MMC snap-in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmcSnapInMeta {
    pub id: MmcSnapInId,
    pub filename: &'static str,
    pub title: &'static str,
    pub description: &'static str,
}

/// Node in the left MMC scope tree.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmcScopeNode {
    pub id: String,
    pub label: String,
    pub icon: String,
    pub expanded: bool,
    pub children: Vec<MmcScopeNode>,
}

/// Column definition in the right MMC result pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmcResultColumn {
    pub name: String,
    pub width: u32,
}

/// Row inside the right MMC result pane.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmcResultRow {
    pub id: String,
    pub cells: Vec<String>,
}

/// Result pane model for the currently selected scope node.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MmcResultPane {
    pub node_id: String,
    pub title: String,
    pub columns: Vec<MmcResultColumn>,
    pub rows: Vec<MmcResultRow>,
}

/// An open MMC console window instance (`mmc.exe <snapin>.msc`).
#[derive(Debug, Clone)]
pub struct MmcConsole {
    pub snapin: MmcSnapInId,
    pub title: String,
    pub scope_root: MmcScopeNode,
    pub selected_node_id: String,
    pub result_pane: MmcResultPane,
}

#[derive(Debug, Clone)]
struct ServiceRecord {
    name: String,
    display_name: String,
    status: String,
    startup_type: String,
    log_on_as: String,
}

#[derive(Debug, Clone)]
struct EventRecord {
    channel: String,
    level: String,
    source: String,
    event_id: u32,
    message: String,
}

/// Microsoft Management Console (`mmc.exe`) snap-in host and live state backend.
#[derive(Debug, Clone)]
pub struct MmcHost {
    pub computer_name: String,
    registry: Vec<MmcSnapInMeta>,
    services: Vec<ServiceRecord>,
    events: Vec<EventRecord>,
}

impl Default for MmcHost {
    fn default() -> Self {
        Self::new("DESKTOP-VIBEOS")
    }
}

impl MmcHost {
    pub fn new(computer_name: &str) -> Self {
        let registry = vec![
            MmcSnapInMeta {
                id: MmcSnapInId::DevMgmt,
                filename: "devmgmt.msc",
                title: "Device Manager",
                description: "Inspect and manage virtual hardware devices and drivers.",
            },
            MmcSnapInMeta {
                id: MmcSnapInId::Services,
                filename: "services.msc",
                title: "Services",
                description: "Start, stop, and configure Windows background services.",
            },
            MmcSnapInMeta {
                id: MmcSnapInId::EventVwr,
                filename: "eventvwr.msc",
                title: "Event Viewer",
                description: "Inspect System, Application, Security, and Setup event logs.",
            },
            MmcSnapInMeta {
                id: MmcSnapInId::DiskMgmt,
                filename: "diskmgmt.msc",
                title: "Disk Management",
                description: "Manage virtual disks, partitions, and drive letters.",
            },
            MmcSnapInMeta {
                id: MmcSnapInId::CompMgmt,
                filename: "compmgmt.msc",
                title: "Computer Management",
                description: "Unified console for System Tools, Storage, and Services.",
            },
            MmcSnapInMeta {
                id: MmcSnapInId::SecPol,
                filename: "secpol.msc",
                title: "Local Security Policy",
                description: "Configure password, lockout, audit, and user rights policies.",
            },
            MmcSnapInMeta {
                id: MmcSnapInId::GpEdit,
                filename: "gpedit.msc",
                title: "Local Group Policy Editor",
                description: "Configure Computer and User Configuration administrative templates.",
            },
        ];

        let services = vec![
            ServiceRecord {
                name: "EventLog".to_string(),
                display_name: "Windows Event Log".to_string(),
                status: "Running".to_string(),
                startup_type: "Automatic".to_string(),
                log_on_as: "LocalService".to_string(),
            },
            ServiceRecord {
                name: "PlugPlay".to_string(),
                display_name: "Plug and Play".to_string(),
                status: "Running".to_string(),
                startup_type: "Automatic".to_string(),
                log_on_as: "LocalSystem".to_string(),
            },
            ServiceRecord {
                name: "RpcSs".to_string(),
                display_name: "Remote Procedure Call (RPC)".to_string(),
                status: "Running".to_string(),
                startup_type: "Automatic".to_string(),
                log_on_as: "NetworkService".to_string(),
            },
            ServiceRecord {
                name: "Spooler".to_string(),
                display_name: "Print Spooler".to_string(),
                status: "Running".to_string(),
                startup_type: "Automatic".to_string(),
                log_on_as: "LocalSystem".to_string(),
            },
            ServiceRecord {
                name: "MSIServer".to_string(),
                display_name: "Windows Installer".to_string(),
                status: "Stopped".to_string(),
                startup_type: "Manual".to_string(),
                log_on_as: "LocalSystem".to_string(),
            },
        ];

        let events = vec![
            EventRecord {
                channel: "System".to_string(),
                level: "Information".to_string(),
                source: "EventLog".to_string(),
                event_id: 6005,
                message: "The Event log service was started.".to_string(),
            },
            EventRecord {
                channel: "System".to_string(),
                level: "Information".to_string(),
                source: "Kernel-General".to_string(),
                event_id: 12,
                message: "The operating system started on vibeOS virtual hardware.".to_string(),
            },
            EventRecord {
                channel: "Application".to_string(),
                level: "Information".to_string(),
                source: "MsiInstaller".to_string(),
                event_id: 1033,
                message: "Windows Installer service initialized.".to_string(),
            },
            EventRecord {
                channel: "Security".to_string(),
                level: "Audit Success".to_string(),
                source: "Microsoft-Windows-Security-Auditing".to_string(),
                event_id: 4624,
                message: "An account was successfully logged on.".to_string(),
            },
        ];

        Self {
            computer_name: computer_name.to_string(),
            registry,
            services,
            events,
        }
    }

    pub fn list_snapins(&self) -> &[MmcSnapInMeta] {
        &self.registry
    }

    pub fn set_service_status(&mut self, service_name: &str, status: &str) -> bool {
        if let Some(svc) = self
            .services
            .iter_mut()
            .find(|s| s.name.eq_ignore_ascii_case(service_name))
        {
            svc.status = status.to_string();
            true
        } else {
            false
        }
    }

    pub fn write_event(&mut self, channel: &str, level: &str, source: &str, event_id: u32, message: &str) {
        self.events.push(EventRecord {
            channel: channel.to_string(),
            level: level.to_string(),
            source: source.to_string(),
            event_id,
            message: message.to_string(),
        });
    }

    /// Open a registered `.msc` snap-in and populate its scope tree and initial result pane.
    pub fn open_snapin(&self, msc_name: &str) -> Result<MmcConsole, String> {
        let id = MmcSnapInId::parse(msc_name)
            .ok_or_else(|| format!("MMC cannot open the file {msc_name}"))?;
        let scope_root = self.build_scope_tree(id);
        let default_node = scope_root.id.clone();
        let result_pane = self.build_result_pane(id, &default_node);

        Ok(MmcConsole {
            snapin: id,
            title: format!("{} - [{}]", id.title(), self.computer_name),
            scope_root,
            selected_node_id: default_node,
            result_pane,
        })
    }

    /// Select a node in an open console's scope tree and refresh its result pane.
    pub fn select_scope_node<'a>(
        &self,
        console: &'a mut MmcConsole,
        node_id: &str,
    ) -> Option<&'a MmcResultPane> {
        if !scope_contains(&console.scope_root, node_id) {
            return None;
        }
        console.selected_node_id = node_id.to_string();
        console.result_pane = self.build_result_pane(console.snapin, node_id);
        Some(&console.result_pane)
    }

    fn build_scope_tree(&self, id: MmcSnapInId) -> MmcScopeNode {
        match id {
            MmcSnapInId::DevMgmt => MmcScopeNode {
                id: "devmgmt.root".to_string(),
                label: self.computer_name.clone(),
                icon: "computer".to_string(),
                expanded: true,
                children: vec![
                    leaf_node("devmgmt.display", "Display adapters", "video-display"),
                    leaf_node("devmgmt.net", "Network adapters", "network-wired"),
                    leaf_node("devmgmt.disk", "Disk drives", "drive-harddisk"),
                    leaf_node("devmgmt.audio", "Sound, video and game controllers", "audio-card"),
                ],
            },
            MmcSnapInId::Services => MmcScopeNode {
                id: "services.root".to_string(),
                label: "Services (Local)".to_string(),
                icon: "preferences-system".to_string(),
                expanded: true,
                children: Vec::new(),
            },
            MmcSnapInId::EventVwr => MmcScopeNode {
                id: "eventvwr.root".to_string(),
                label: "Event Viewer (Local)".to_string(),
                icon: "utilities-log-viewer".to_string(),
                expanded: true,
                children: vec![
                    leaf_node("eventvwr.Application", "Application", "text-x-generic"),
                    leaf_node("eventvwr.Security", "Security", "security-high"),
                    leaf_node("eventvwr.System", "System", "computer"),
                ],
            },
            MmcSnapInId::DiskMgmt => MmcScopeNode {
                id: "diskmgmt.root".to_string(),
                label: "Disk Management".to_string(),
                icon: "drive-harddisk".to_string(),
                expanded: true,
                children: Vec::new(),
            },
            MmcSnapInId::CompMgmt => MmcScopeNode {
                id: "compmgmt.root".to_string(),
                label: format!("Computer Management ({})", self.computer_name),
                icon: "computer".to_string(),
                expanded: true,
                children: vec![
                    MmcScopeNode {
                        id: "compmgmt.tools".to_string(),
                        label: "System Tools".to_string(),
                        icon: "folder".to_string(),
                        expanded: true,
                        children: vec![
                            leaf_node("eventvwr.root", "Event Viewer", "utilities-log-viewer"),
                            leaf_node("devmgmt.root", "Device Manager", "computer"),
                        ],
                    },
                    MmcScopeNode {
                        id: "compmgmt.storage".to_string(),
                        label: "Storage".to_string(),
                        icon: "folder".to_string(),
                        expanded: true,
                        children: vec![leaf_node("diskmgmt.root", "Disk Management", "drive-harddisk")],
                    },
                    MmcScopeNode {
                        id: "compmgmt.services".to_string(),
                        label: "Services and Applications".to_string(),
                        icon: "folder".to_string(),
                        expanded: true,
                        children: vec![leaf_node("services.root", "Services", "preferences-system")],
                    },
                ],
            },
            MmcSnapInId::SecPol => MmcScopeNode {
                id: "secpol.root".to_string(),
                label: "Security Settings".to_string(),
                icon: "security-high".to_string(),
                expanded: true,
                children: vec![
                    leaf_node("secpol.password", "Password Policy", "dialog-password"),
                    leaf_node("secpol.audit", "Audit Policy", "text-x-generic"),
                    leaf_node("secpol.rights", "User Rights Assignment", "system-users"),
                ],
            },
            MmcSnapInId::GpEdit => MmcScopeNode {
                id: "gpedit.root".to_string(),
                label: "Local Computer Policy".to_string(),
                icon: "preferences-system".to_string(),
                expanded: true,
                children: vec![
                    leaf_node("gpedit.computer", "Computer Configuration", "computer"),
                    leaf_node("gpedit.user", "User Configuration", "system-users"),
                ],
            },
        }
    }

    fn build_result_pane(&self, snapin: MmcSnapInId, node_id: &str) -> MmcResultPane {
        if node_id.starts_with("services.") || (snapin == MmcSnapInId::Services && node_id == "services.root") {
            let rows = self
                .services
                .iter()
                .map(|s| MmcResultRow {
                    id: s.name.clone(),
                    cells: vec![
                        s.display_name.clone(),
                        s.status.clone(),
                        s.startup_type.clone(),
                        s.log_on_as.clone(),
                    ],
                })
                .collect();
            return MmcResultPane {
                node_id: node_id.to_string(),
                title: "Services".to_string(),
                columns: vec![
                    col("Name", 220),
                    col("Status", 90),
                    col("Startup Type", 110),
                    col("Log On As", 120),
                ],
                rows,
            };
        }

        if node_id.starts_with("eventvwr.") {
            let channel_filter = node_id.strip_prefix("eventvwr.").filter(|c| *c != "root");
            let rows = self
                .events
                .iter()
                .rev()
                .filter(|e| channel_filter.map(|c| e.channel == c).unwrap_or(true))
                .enumerate()
                .map(|(idx, e)| MmcResultRow {
                    id: format!("ev-{idx}"),
                    cells: vec![
                        e.level.clone(),
                        e.source.clone(),
                        e.event_id.to_string(),
                        e.message.clone(),
                    ],
                })
                .collect();
            return MmcResultPane {
                node_id: node_id.to_string(),
                title: format!("Event Viewer ({})", channel_filter.unwrap_or("All")),
                columns: vec![
                    col("Level", 100),
                    col("Source", 160),
                    col("Event ID", 80),
                    col("Message", 340),
                ],
                rows,
            };
        }

        if node_id.starts_with("devmgmt.") {
            let rows = vec![
                row("dev-vga", &["vibeOS Virtual SVGA Adapter", "Display adapters", "Working properly"]),
                row("dev-nic", &["NE2000 Compatible PCI Ethernet Adapter", "Network adapters", "Working properly"]),
                row("dev-disk", &["vibeOS Virtual IDE Disk (C:)", "Disk drives", "Working properly"]),
                row("dev-sb16", &["Sound Blaster 16 Compatible Audio", "Sound, video and game controllers", "Working properly"]),
            ];
            return MmcResultPane {
                node_id: node_id.to_string(),
                title: "Device Manager".to_string(),
                columns: vec![col("Device", 260), col("Class", 180), col("Status", 140)],
                rows,
            };
        }

        if node_id.starts_with("diskmgmt.") {
            return MmcResultPane {
                node_id: node_id.to_string(),
                title: "Disk Management".to_string(),
                columns: vec![
                    col("Volume", 140),
                    col("File System", 100),
                    col("Status", 160),
                    col("Capacity", 100),
                ],
                rows: vec![
                    row("vol-c", &["Local Disk (C:)", "NTFS", "Healthy (System)", "16.00 GB"]),
                    row("vol-d", &["CD-ROM (D:)", "CDFS", "Healthy", "650 MB"]),
                ],
            };
        }

        if node_id.starts_with("secpol.") {
            return MmcResultPane {
                node_id: node_id.to_string(),
                title: "Local Security Policy".to_string(),
                columns: vec![col("Policy", 280), col("Security Setting", 160)],
                rows: vec![
                    row("pol-minlen", &["Minimum password length", "0 characters"]),
                    row("pol-lockout", &["Account lockout threshold", "0 invalid logon attempts"]),
                    row("pol-audit", &["Audit logon events", "Success"]),
                ],
            };
        }

        if node_id.starts_with("gpedit.") {
            return MmcResultPane {
                node_id: node_id.to_string(),
                title: "Local Group Policy Editor".to_string(),
                columns: vec![col("Setting", 280), col("State", 140)],
                rows: vec![
                    row("gp-uac", &["User Account Control: Admin Approval Mode", "Enabled"]),
                    row("gp-update", &["Configure Automatic Updates", "Not Configured"]),
                    row("gp-cmd", &["Prevent access to the command prompt", "Disabled"]),
                ],
            };
        }

        MmcResultPane {
            node_id: node_id.to_string(),
            title: snapin.title().to_string(),
            columns: vec![col("Name", 220), col("Description", 300)],
            rows: vec![
                row("cm-tools", &["System Tools", "Event Viewer and Device Manager"]),
                row("cm-storage", &["Storage", "Disk Management"]),
                row("cm-services", &["Services and Applications", "Windows Services"]),
            ],
        }
    }
}

fn leaf_node(id: &str, label: &str, icon: &str) -> MmcScopeNode {
    MmcScopeNode {
        id: id.to_string(),
        label: label.to_string(),
        icon: icon.to_string(),
        expanded: false,
        children: Vec::new(),
    }
}

fn col(name: &str, width: u32) -> MmcResultColumn {
    MmcResultColumn {
        name: name.to_string(),
        width,
    }
}

fn row(id: &str, cells: &[&str]) -> MmcResultRow {
    MmcResultRow {
        id: id.to_string(),
        cells: cells.iter().map(|s| (*s).to_string()).collect(),
    }
}

fn scope_contains(node: &MmcScopeNode, id: &str) -> bool {
    if node.id == id {
        return true;
    }
    node.children.iter().any(|c| scope_contains(c, id))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn msi_cli_parser_flags_and_properties() {
        let cmd = parse_msi_command_line(
            r#"msiexec.exe /i "C:\pkg\demo.msi" /qn /l*v C:\Temp\install.log /norestart INSTALLDIR="C:\Program Files\Demo" ALLUSERS=1"#,
        )
        .unwrap();
        assert_eq!(cmd.action, MsiActionMode::Install);
        assert_eq!(cmd.target, r"C:\pkg\demo.msi");
        assert_eq!(cmd.ui_level, MsiUiLevel::None);
        assert_eq!(cmd.log_flags.as_deref(), Some("*v"));
        assert_eq!(cmd.log_file.as_deref(), Some(r"C:\Temp\install.log"));
        assert!(cmd.no_restart);
        assert_eq!(
            cmd.properties.get("INSTALLDIR").map(String::as_str),
            Some(r"C:\Program Files\Demo")
        );

        let uninst = parse_msi_command_line("/x {1111-2222} /qb").unwrap();
        assert_eq!(uninst.action, MsiActionMode::Uninstall);
        assert_eq!(uninst.ui_level, MsiUiLevel::Basic);
        assert_eq!(uninst.target, "{1111-2222}");
    }

    #[test]
    fn cfb_build_and_parse_roundtrip_and_msi_install_uninstall_rollback() {
        let prop_stream = b"ProductCode={AAAA-BBBB}\nProductName=DemoApp\nProductVersion=2.1.0\nManufacturer=vibeOS\n";
        let file_stream = b"demo.exe\nreadme.txt\n";
        let cfb_bytes = build_cfb(&[("Property", prop_stream), ("File", file_stream)]);

        let doc = parse_cfb(&cfb_bytes).unwrap();
        assert_eq!(doc.header.major_version, 3);
        assert_eq!(doc.header.sector_size, 512);
        assert_eq!(doc.streams.get("Property").map(Vec::as_slice), Some(prop_stream.as_slice()));
        assert_eq!(doc.streams.get("File").map(Vec::as_slice), Some(file_stream.as_slice()));

        let pkg = MsiInstaller::load_package_from_cfb(&cfb_bytes).unwrap();
        assert_eq!(pkg.product_code, "{AAAA-BBBB}");
        assert_eq!(pkg.product_name, "DemoApp");
        assert_eq!(pkg.files.len(), 2);

        let mut installer = MsiInstaller::new();
        let cmd = parse_msi_command_line(r#"/i demo.msi /qn INSTALLDIR="C:\Apps\Demo""#).unwrap();

        // Test rollback on simulated step failure.
        let failed = installer.execute(&cmd, Some(&pkg), Some(MsiActionStep::InstallFiles));
        assert!(!failed.ok);
        assert!(failed.rolled_back);
        assert_eq!(failed.exit_code, MsiExitCode::ERROR_INSTALL_FAILURE);
        assert!(!installer.is_installed("{AAAA-BBBB}"));

        // Full install succeeds.
        let ok = installer.execute(&cmd, Some(&pkg), None);
        assert!(ok.ok);
        assert_eq!(ok.exit_code, MsiExitCode::ERROR_SUCCESS);
        assert_eq!(ok.install_dir.as_deref(), Some(r"C:\Apps\Demo"));
        assert!(installer.is_installed("{AAAA-BBBB}"));

        // Uninstall removes product.
        let rm_cmd = parse_msi_command_line("/x {AAAA-BBBB} /qn").unwrap();
        let rm_res = installer.execute(&rm_cmd, None, None);
        assert!(rm_res.ok);
        assert!(!installer.is_installed("{AAAA-BBBB}"));
    }

    #[test]
    fn msi_property_table_expansion() {
        let mut props = MsiPropertyTable::new_default();
        props.set("ProductName", "CoolApp");
        assert_eq!(
            props.expand("[ProgramFilesFolder][ProductName]\\bin"),
            r"C:\Program Files\CoolApp\bin"
        );
    }

    #[test]
    fn mmc_host_all_snapins_scope_and_live_updates() {
        let mut host = MmcHost::new("WORKSTATION-01");
        assert_eq!(host.list_snapins().len(), 7);

        for &id in MmcSnapInId::ALL {
            let console = host.open_snapin(id.filename()).unwrap();
            assert_eq!(console.snapin, id);
            assert!(!console.result_pane.columns.is_empty());
            assert!(!console.result_pane.rows.is_empty());
        }

        // Live service mutation reflects in services.msc and compmgmt.msc.
        assert!(host.set_service_status("MSIServer", "Running"));
        let mut comp = host.open_snapin("compmgmt.msc").unwrap();
        let svc_pane = host.select_scope_node(&mut comp, "services.root").unwrap();
        let msi_row = svc_pane.rows.iter().find(|r| r.id == "MSIServer").unwrap();
        assert_eq!(msi_row.cells[1], "Running");

        // Live event write reflects in eventvwr.msc channel filter.
        host.write_event("Application", "Warning", "TestApp", 4242, "Test warning event");
        let mut ev = host.open_snapin("eventvwr.msc").unwrap();
        let app_pane = host.select_scope_node(&mut ev, "eventvwr.Application").unwrap();
        assert_eq!(app_pane.rows[0].cells[2], "4242");
    }
}
