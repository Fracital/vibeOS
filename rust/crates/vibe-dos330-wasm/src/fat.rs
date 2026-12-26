//! MS-DOS 3.30 FAT12/FAT16 allocation table and 32-byte directory entry helpers.
//! Grounded in `/home/dev/src/dos-3.30/SOURCE/SRC/DOS/DIRENT.INC`.

pub const DIR_ENTRY_SIZE: usize = 32;

pub const ATTR_READ_ONLY: u8 = 0x01;
pub const ATTR_HIDDEN: u8 = 0x02;
pub const ATTR_SYSTEM: u8 = 0x04;
pub const ATTR_VOLUME_ID: u8 = 0x08;
pub const ATTR_DIRECTORY: u8 = 0x10;
pub const ATTR_ARCHIVE: u8 = 0x20;
pub const ATTR_DEVICE: u8 = 0x40;

pub const FAT12_FREE: u16 = 0x000;
pub const FAT12_BAD: u16 = 0xFF7;
pub const FAT12_EOC_MIN: u16 = 0xFF8;
pub const FAT12_EOC: u16 = 0xFFF;

pub const FAT16_FREE: u16 = 0x0000;
pub const FAT16_BAD: u16 = 0xFFF7;
pub const FAT16_EOC_MIN: u16 = 0xFFF8;
pub const FAT16_EOC: u16 = 0xFFFF;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DirEntry {
    pub name: [u8; 11],
    pub attr: u8,
    pub time: u16,
    pub date: u16,
    pub first_cluster: u16,
    pub file_size: u32,
}

impl DirEntry {
    pub const fn empty() -> Self {
        Self {
            name: [b' '; 11],
            attr: 0,
            time: 0,
            date: 0,
            first_cluster: 0,
            file_size: 0,
        }
    }

    pub fn is_end(&self) -> bool {
        self.name[0] == 0x00
    }

    pub fn is_deleted(&self) -> bool {
        self.name[0] == 0xE5
    }

    pub fn is_volume_label(&self) -> bool {
        (self.attr & ATTR_VOLUME_ID) != 0
    }

    pub fn is_dir(&self) -> bool {
        (self.attr & ATTR_DIRECTORY) != 0
    }

    pub fn parse(raw: &[u8]) -> Option<Self> {
        if raw.len() < DIR_ENTRY_SIZE {
            return None;
        }
        let mut name = [0u8; 11];
        name.copy_from_slice(&raw[0..11]);
        Some(Self {
            name,
            attr: raw[11],
            time: u16::from_le_bytes([raw[22], raw[23]]),
            date: u16::from_le_bytes([raw[24], raw[25]]),
            first_cluster: u16::from_le_bytes([raw[26], raw[27]]),
            file_size: u32::from_le_bytes([raw[28], raw[29], raw[30], raw[31]]),
        })
    }

    pub fn encode(&self, out: &mut [u8]) -> bool {
        if out.len() < DIR_ENTRY_SIZE {
            return false;
        }
        out[0..11].copy_from_slice(&self.name);
        out[11] = self.attr;
        for b in &mut out[12..22] {
            *b = 0;
        }
        out[22..24].copy_from_slice(&self.time.to_le_bytes());
        out[24..26].copy_from_slice(&self.date.to_le_bytes());
        out[26..28].copy_from_slice(&self.first_cluster.to_le_bytes());
        out[28..32].copy_from_slice(&self.file_size.to_le_bytes());
        true
    }
}

/// Packs hour/min/sec into DOS directory entry time (bits 11-15 hr, 5-10 min, 0-4 sec/2).
pub const fn pack_dos_time(hour: u8, minute: u8, second: u8) -> u16 {
    (((hour as u16) & 0x1F) << 11)
        | (((minute as u16) & 0x3F) << 5)
        | (((second as u16) / 2) & 0x1F)
}

/// Packs year (1980..2107), month (1..12), day (1..31) into DOS directory entry date.
pub const fn pack_dos_date(year: u16, month: u8, day: u8) -> u16 {
    let y = if year >= 1980 { year - 1980 } else { 0 };
    ((y & 0x7F) << 9) | (((month as u16) & 0x0F) << 5) | ((day as u16) & 0x1F)
}

/// Converts a filename like `command.com` or `README.TXT` to canonical 11-byte 8.3 uppercase.
pub fn to_dos_83(input: &[u8]) -> [u8; 11] {
    let mut out = [b' '; 11];
    let mut dot_pos = None;
    for (i, &b) in input.iter().enumerate() {
        if b == b'.' {
            dot_pos = Some(i);
            break;
        }
    }
    let (base, ext) = match dot_pos {
        Some(pos) => (&input[..pos], &input[pos + 1..]),
        None => (input, &[][..]),
    };
    let mut n = 0;
    for &b in base {
        if n >= 8 || b == 0 || b == b' ' {
            break;
        }
        out[n] = b.to_ascii_uppercase();
        n += 1;
    }
    let mut e = 0;
    for &b in ext {
        if e >= 3 || b == 0 || b == b' ' || b == b'.' {
            break;
        }
        out[8 + e] = b.to_ascii_uppercase();
        e += 1;
    }
    out
}

pub fn fat12_get(fat: &[u8], cluster: u16) -> Option<u16> {
    let offset = (cluster as usize) + ((cluster as usize) / 2);
    if offset + 1 >= fat.len() {
        return None;
    }
    let pair = u16::from_le_bytes([fat[offset], fat[offset + 1]]);
    let val = if (cluster & 1) == 0 {
        pair & 0x0FFF
    } else {
        pair >> 4
    };
    Some(val)
}

pub fn fat12_set(fat: &mut [u8], cluster: u16, value: u16) -> bool {
    let offset = (cluster as usize) + ((cluster as usize) / 2);
    if offset + 1 >= fat.len() {
        return false;
    }
    let v = value & 0x0FFF;
    let cur = u16::from_le_bytes([fat[offset], fat[offset + 1]]);
    let next = if (cluster & 1) == 0 {
        (cur & 0xF000) | v
    } else {
        (cur & 0x000F) | (v << 4)
    };
    let bytes = next.to_le_bytes();
    fat[offset] = bytes[0];
    fat[offset + 1] = bytes[1];
    true
}

pub fn fat16_get(fat: &[u8], cluster: u16) -> Option<u16> {
    let offset = (cluster as usize) * 2;
    if offset + 1 >= fat.len() {
        return None;
    }
    Some(u16::from_le_bytes([fat[offset], fat[offset + 1]]))
}

pub fn fat16_set(fat: &mut [u8], cluster: u16, value: u16) -> bool {
    let offset = (cluster as usize) * 2;
    if offset + 1 >= fat.len() {
        return false;
    }
    let bytes = value.to_le_bytes();
    fat[offset] = bytes[0];
    fat[offset + 1] = bytes[1];
    true
}

pub fn fat_get(fat: &[u8], cluster: u16, is_fat12: bool) -> Option<u16> {
    if is_fat12 {
        fat12_get(fat, cluster)
    } else {
        fat16_get(fat, cluster)
    }
}

pub fn fat_set(fat: &mut [u8], cluster: u16, value: u16, is_fat12: bool) -> bool {
    if is_fat12 {
        fat12_set(fat, cluster, value)
    } else {
        fat16_set(fat, cluster, value)
    }
}

pub fn fat_is_eoc(val: u16, is_fat12: bool) -> bool {
    if is_fat12 {
        val >= FAT12_EOC_MIN
    } else {
        val >= FAT16_EOC_MIN
    }
}

pub fn fat_is_bad(val: u16, is_fat12: bool) -> bool {
    if is_fat12 {
        val == FAT12_BAD
    } else {
        val == FAT16_BAD
    }
}

pub fn fat_count_free(fat: &[u8], max_cluster: u16, is_fat12: bool) -> u32 {
    let mut free = 0u32;
    for cl in 2..=max_cluster {
        if fat_get(fat, cl, is_fat12) == Some(0) {
            free += 1;
        }
    }
    free
}

/// Follows a FAT cluster chain up to `max_steps` and writes cluster numbers to `out`.
pub fn fat_walk_chain(
    fat: &[u8],
    start: u16,
    is_fat12: bool,
    out: &mut [u16],
) -> usize {
    if start < 2 {
        return 0;
    }
    let mut cur = start;
    let mut count = 0usize;
    while count < out.len() {
        out[count] = cur;
        count += 1;
        match fat_get(fat, cur, is_fat12) {
            Some(next) if next >= 2 && !fat_is_eoc(next, is_fat12) && !fat_is_bad(next, is_fat12) => {
                // Guard against cycles inside small fixed buffers
                if count > 1 && next == start {
                    break;
                }
                cur = next;
            }
            _ => break,
        }
    }
    count
}
