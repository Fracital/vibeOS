//! MSCDEX ISO9660 CD-ROM driver core.
//! Implements ECMA-119 / ISO 9660 Primary Volume Descriptor parsing,
//! Directory Record iteration, and MSCDEX INT 2Fh (`AX=1500h..150Dh`) queries.

pub const ISO_SECTOR_SIZE: usize = 2048;
pub const ISO_PVD_SECTOR: u32 = 16;
pub const MSCDEX_VERSION_BCD: u32 = 0x0217; // MSCDEX 2.23
pub const MSCDEX_DRIVE_CHECK_SIG: u32 = 0xADAD;

pub struct IsoPvd {
    pub volume_space_size: u32,
    pub logical_block_size: u16,
    pub root_extent_lba: u32,
    pub root_data_len: u32,
    pub volume_id: [u8; 32],
}

impl IsoPvd {
    pub const fn empty() -> Self {
        Self {
            volume_space_size: 0,
            logical_block_size: 0,
            root_extent_lba: 0,
            root_data_len: 0,
            volume_id: [0; 32],
        }
    }
}

fn u16_le(b: &[u8], off: usize) -> u16 {
    (b[off] as u16) | ((b[off + 1] as u16) << 8)
}

fn u32_le(b: &[u8], off: usize) -> u32 {
    (b[off] as u32)
        | ((b[off + 1] as u32) << 8)
        | ((b[off + 2] as u32) << 16)
        | ((b[off + 3] as u32) << 24)
}

/// Validate and parse an ISO 9660 Primary Volume Descriptor (minimum 190 bytes, typically 2048).
pub fn mscdex_parse_pvd(sector: &[u8], out: &mut IsoPvd) -> bool {
    if sector.len() < 190 {
        return false;
    }
    // Type code 1, identifier "CD001", version 1
    if sector[0] != 1
        || sector[1] != b'C'
        || sector[2] != b'D'
        || sector[3] != b'0'
        || sector[4] != b'0'
        || sector[5] != b'1'
        || sector[6] != 1
    {
        return false;
    }
    let mut i = 0usize;
    while i < 32 {
        out.volume_id[i] = sector[40 + i];
        i += 1;
    }
    out.volume_space_size = u32_le(sector, 80);
    out.logical_block_size = u16_le(sector, 128);
    // Root Directory Record starts at offset 156 (34 bytes)
    out.root_extent_lba = u32_le(sector, 156 + 2);
    out.root_data_len = u32_le(sector, 156 + 10);
    true
}

/// Parse ISO 9660 Directory Records from a directory sector into `out`.
/// Record encoding: `[lba: u32 LE][size: u32 LE][flags: u8][name_len: u8][name bytes]`.
/// Returns number of records decoded.
pub fn mscdex_list_dir(sector: &[u8], out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    let mut out_pos = 0usize;
    let mut count = 0usize;

    while pos < sector.len() {
        let rec_len = sector[pos] as usize;
        if rec_len == 0 {
            // Advance to next 2048-byte sector boundary
            let next_sec = ((pos / ISO_SECTOR_SIZE) + 1) * ISO_SECTOR_SIZE;
            if next_sec <= pos || next_sec >= sector.len() {
                break;
            }
            pos = next_sec;
            continue;
        }
        if rec_len < 34 || pos + rec_len > sector.len() {
            break;
        }
        let rec = &sector[pos..pos + rec_len];
        let name_len = rec[32] as usize;
        if 33 + name_len > rec_len {
            break;
        }
        if out_pos + 10 + name_len > out.len() {
            break;
        }
        let lba = u32_le(rec, 2);
        let size = u32_le(rec, 10);
        let flags = rec[25];

        out[out_pos] = (lba & 0xff) as u8;
        out[out_pos + 1] = ((lba >> 8) & 0xff) as u8;
        out[out_pos + 2] = ((lba >> 16) & 0xff) as u8;
        out[out_pos + 3] = ((lba >> 24) & 0xff) as u8;
        out[out_pos + 4] = (size & 0xff) as u8;
        out[out_pos + 5] = ((size >> 8) & 0xff) as u8;
        out[out_pos + 6] = ((size >> 16) & 0xff) as u8;
        out[out_pos + 7] = ((size >> 24) & 0xff) as u8;
        out[out_pos + 8] = flags;
        out[out_pos + 9] = name_len as u8;
        let mut j = 0usize;
        while j < name_len {
            out[out_pos + 10 + j] = rec[33 + j];
            j += 1;
        }
        out_pos += 10 + name_len;
        count += 1;
        pos += rec_len;
    }
    count
}

/// Dispatch MSCDEX INT 2Fh multiplex requests.
/// `first_drive` is 0-based (e.g., 3 = D:).
pub fn mscdex_int2f(ax: u16, cx: u16, drive_count: u16, first_drive: u16) -> u32 {
    match ax {
        // 1500h: Installation check -> low=drive count, high=first drive letter index
        0x1500 => ((first_drive as u32) << 16) | (drive_count as u32),
        // 150Bh: Drive check -> 0xADAD if CX is a valid CD-ROM drive
        0x150B => {
            if cx >= first_drive && cx < first_drive.saturating_add(drive_count) {
                MSCDEX_DRIVE_CHECK_SIG
            } else {
                0
            }
        }
        // 150Ch: MSCDEX version
        0x150C => MSCDEX_VERSION_BCD,
        // 150Dh: Get first CD-ROM drive letter
        0x150D => first_drive as u32,
        _ => 0,
    }
}
