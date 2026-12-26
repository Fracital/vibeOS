//! Windows 2000 (NT 5.0 build 2195) kernel primitives grounded in:
//! - `/home/dev/src/win2k/private/ntos/ob/obdir.c` (`ObpLookupDirectoryEntry` hash)
//! - `/home/dev/src/win2k/private/ntos/inc/ob.h` (`NUMBER_HASH_BUCKETS = 37`)
//! - `/home/dev/src/win2k/private/eventlog/server/elfdef.h` (`ELF_LOG_FILE_SIGNATURE`, `ELF_RECORD_SIGNATURE`)

pub const NT_MAJOR_VERSION: u32 = 5;
pub const NT_MINOR_VERSION: u32 = 0;
pub const NT_BUILD_NUMBER: u32 = 2195;
pub const NT_PLATFORM_WIN32_NT: u32 = 2;
pub const NT_OSVERSIONINFO_SIZE: u32 = 148;

/// From `private/ntos/inc/ob.h:206`.
pub const OB_NUMBER_HASH_BUCKETS: usize = 37;
pub const OB_MAX_ENTRIES: usize = 64;
pub const OB_MAX_NAME_LEN: usize = 48;

/// From `private/eventlog/server/elfdef.h`.
pub const ELF_LOG_FILE_SIGNATURE: u32 = 0x654c_664c; // "eLfL"
pub const ELF_RECORD_SIGNATURE: u32 = 0x654c_6652; // "eLfR"

/// Named pipe constants and NTSTATUS codes.
pub const PIPE_TYPE_BYTE: u32 = 0;
pub const PIPE_TYPE_MESSAGE: u32 = 1;
pub const PIPE_BUF_CAP: usize = 4096;
pub const MAX_PIPES: usize = 8;

pub const STATUS_SUCCESS: i32 = 0;
pub const STATUS_INVALID_HANDLE: i32 = -1;
pub const STATUS_PIPE_EMPTY: i32 = -2;
pub const STATUS_BUFFER_OVERFLOW: i32 = -3;
pub const STATUS_PIPE_BROKEN: i32 = -4;
pub const STATUS_PIPE_BUSY: i32 = -5;
pub const STATUS_INVALID_PARAMETER: i32 = -6;

/// Exact case-insensitive hash algorithm from `private/ntos/ob/obdir.c` (`ObpLookupDirectoryEntry`).
#[inline]
pub fn ob_hash_name(name: &[u8]) -> u32 {
    let mut hash: u32 = 0;
    for &b in name {
        let wc = b as u32;
        hash = hash.wrapping_add(hash.wrapping_shl(1).wrapping_add(hash.wrapping_shr(1)));
        let folded = if wc >= b'a' as u32 && wc <= b'z' as u32 {
            wc - (b'a' as u32 - b'A' as u32)
        } else {
            wc
        };
        hash = hash.wrapping_add(folded);
    }
    hash % (OB_NUMBER_HASH_BUCKETS as u32)
}

#[inline]
fn eq_ascii_case_insensitive(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        let ca = if a[i] >= b'a' && a[i] <= b'z' { a[i] - 32 } else { a[i] };
        let cb = if b[i] >= b'a' && b[i] <= b'z' { b[i] - 32 } else { b[i] };
        if ca != cb {
            return false;
        }
    }
    true
}

#[derive(Clone, Copy)]
pub struct ObEntry {
    pub in_use: bool,
    pub bucket: u8,
    pub obj_type: u8,
    pub name_len: u8,
    pub handle: u32,
    pub name: [u8; OB_MAX_NAME_LEN],
}

impl ObEntry {
    pub const fn empty() -> Self {
        Self {
            in_use: false,
            bucket: 0,
            obj_type: 0,
            name_len: 0,
            handle: 0,
            name: [0; OB_MAX_NAME_LEN],
        }
    }
}

pub struct ObDirectory {
    entries: [ObEntry; OB_MAX_ENTRIES],
    count: usize,
}

impl ObDirectory {
    pub const fn new() -> Self {
        Self {
            entries: [ObEntry::empty(); OB_MAX_ENTRIES],
            count: 0,
        }
    }

    pub fn clear(&mut self) {
        for e in self.entries.iter_mut() {
            *e = ObEntry::empty();
        }
        self.count = 0;
    }

    pub fn count(&self) -> usize {
        self.count
    }

    pub fn insert(&mut self, name: &[u8], obj_type: u8, handle: u32) -> i32 {
        if name.is_empty() || name.len() > OB_MAX_NAME_LEN {
            return STATUS_INVALID_PARAMETER;
        }
        if self.lookup(name) != 0 {
            return STATUS_INVALID_PARAMETER;
        }
        for e in self.entries.iter_mut() {
            if !e.in_use {
                e.in_use = true;
                e.bucket = ob_hash_name(name) as u8;
                e.obj_type = obj_type;
                e.name_len = name.len() as u8;
                e.handle = handle;
                e.name[..name.len()].copy_from_slice(name);
                self.count += 1;
                return e.bucket as i32;
            }
        }
        STATUS_BUFFER_OVERFLOW
    }

    pub fn lookup(&self, name: &[u8]) -> u32 {
        if name.is_empty() || name.len() > OB_MAX_NAME_LEN {
            return 0;
        }
        let bucket = ob_hash_name(name) as u8;
        for e in self.entries.iter() {
            if e.in_use && e.bucket == bucket {
                let n = e.name_len as usize;
                if eq_ascii_case_insensitive(&e.name[..n], name) {
                    return e.handle;
                }
            }
        }
        0
    }

    pub fn remove(&mut self, name: &[u8]) -> bool {
        if name.is_empty() || name.len() > OB_MAX_NAME_LEN {
            return false;
        }
        let bucket = ob_hash_name(name) as u8;
        for e in self.entries.iter_mut() {
            if e.in_use && e.bucket == bucket {
                let n = e.name_len as usize;
                if eq_ascii_case_insensitive(&e.name[..n], name) {
                    *e = ObEntry::empty();
                    self.count -= 1;
                    return true;
                }
            }
        }
        false
    }
}

pub struct NamedPipe {
    pub in_use: bool,
    pub pipe_type: u32,
    pub open_ends: u8,
    pub read_pos: usize,
    pub write_pos: usize,
    pub used: usize,
    pub buf: [u8; PIPE_BUF_CAP],
}

impl NamedPipe {
    pub const fn empty() -> Self {
        Self {
            in_use: false,
            pipe_type: PIPE_TYPE_BYTE,
            open_ends: 0,
            read_pos: 0,
            write_pos: 0,
            used: 0,
            buf: [0; PIPE_BUF_CAP],
        }
    }
}

pub struct PipeTable {
    pipes: [NamedPipe; MAX_PIPES],
}

impl PipeTable {
    pub const fn new() -> Self {
        Self {
            pipes: [const { NamedPipe::empty() }; MAX_PIPES],
        }
    }

    pub fn reset(&mut self) {
        for p in self.pipes.iter_mut() {
            *p = NamedPipe::empty();
        }
    }

    pub fn create(&mut self, pipe_type: u32) -> i32 {
        for (idx, p) in self.pipes.iter_mut().enumerate() {
            if !p.in_use {
                p.in_use = true;
                p.pipe_type = if pipe_type == PIPE_TYPE_MESSAGE {
                    PIPE_TYPE_MESSAGE
                } else {
                    PIPE_TYPE_BYTE
                };
                p.open_ends = 2;
                p.read_pos = 0;
                p.write_pos = 0;
                p.used = 0;
                return (idx + 1) as i32;
            }
        }
        STATUS_PIPE_BUSY
    }

    pub fn close(&mut self, handle: i32) -> i32 {
        let Some(p) = self.get_mut(handle) else {
            return STATUS_INVALID_HANDLE;
        };
        if p.open_ends > 0 {
            p.open_ends -= 1;
        }
        if p.open_ends == 0 {
            p.in_use = false;
            p.used = 0;
            p.read_pos = 0;
            p.write_pos = 0;
        }
        STATUS_SUCCESS
    }

    pub fn available(&self, handle: i32) -> i32 {
        let Some(p) = self.get(handle) else {
            return STATUS_INVALID_HANDLE;
        };
        p.used as i32
    }

    pub fn write(&mut self, handle: i32, data: &[u8]) -> i32 {
        let Some(p) = self.get_mut(handle) else {
            return STATUS_INVALID_HANDLE;
        };
        if p.open_ends < 2 {
            return STATUS_PIPE_BROKEN;
        }
        if p.pipe_type == PIPE_TYPE_MESSAGE {
            let need = data.len() + 2;
            if data.len() > u16::MAX as usize || p.used + need > PIPE_BUF_CAP {
                return STATUS_BUFFER_OVERFLOW;
            }
            let len_bytes = (data.len() as u16).to_le_bytes();
            for &b in &len_bytes {
                p.buf[p.write_pos] = b;
                p.write_pos = (p.write_pos + 1) % PIPE_BUF_CAP;
            }
            for &b in data {
                p.buf[p.write_pos] = b;
                p.write_pos = (p.write_pos + 1) % PIPE_BUF_CAP;
            }
            p.used += need;
            return data.len() as i32;
        }
        let free = PIPE_BUF_CAP - p.used;
        let to_write = if data.len() < free { data.len() } else { free };
        for i in 0..to_write {
            p.buf[p.write_pos] = data[i];
            p.write_pos = (p.write_pos + 1) % PIPE_BUF_CAP;
        }
        p.used += to_write;
        to_write as i32
    }

    pub fn read(&mut self, handle: i32, out: &mut [u8]) -> i32 {
        let Some(p) = self.get_mut(handle) else {
            return STATUS_INVALID_HANDLE;
        };
        if p.used == 0 {
            return if p.open_ends < 2 {
                STATUS_PIPE_BROKEN
            } else {
                STATUS_PIPE_EMPTY
            };
        }
        if p.pipe_type == PIPE_TYPE_MESSAGE {
            if p.used < 2 {
                return STATUS_PIPE_EMPTY;
            }
            let lo = p.buf[p.read_pos];
            let hi = p.buf[(p.read_pos + 1) % PIPE_BUF_CAP];
            let msg_len = u16::from_le_bytes([lo, hi]) as usize;
            if msg_len > out.len() {
                return STATUS_BUFFER_OVERFLOW;
            }
            p.read_pos = (p.read_pos + 2) % PIPE_BUF_CAP;
            p.used -= 2;
            for i in 0..msg_len {
                out[i] = p.buf[p.read_pos];
                p.read_pos = (p.read_pos + 1) % PIPE_BUF_CAP;
            }
            p.used -= msg_len;
            return msg_len as i32;
        }
        let to_read = if out.len() < p.used { out.len() } else { p.used };
        for i in 0..to_read {
            out[i] = p.buf[p.read_pos];
            p.read_pos = (p.read_pos + 1) % PIPE_BUF_CAP;
        }
        p.used -= to_read;
        to_read as i32
    }

    fn get(&self, handle: i32) -> Option<&NamedPipe> {
        if handle <= 0 {
            return None;
        }
        let idx = (handle - 1) as usize;
        if idx >= MAX_PIPES || !self.pipes[idx].in_use {
            return None;
        }
        Some(&self.pipes[idx])
    }

    fn get_mut(&mut self, handle: i32) -> Option<&mut NamedPipe> {
        if handle <= 0 {
            return None;
        }
        let idx = (handle - 1) as usize;
        if idx >= MAX_PIPES || !self.pipes[idx].in_use {
            return None;
        }
        Some(&mut self.pipes[idx])
    }
}

/// Validates a Windows 2000 EventLog file header (`private/eventlog/server/elfdef.h`).
/// Returns 1 if header length >= 48 and signature at offset 4 matches `ELF_LOG_FILE_SIGNATURE` (`eLfL`).
pub fn elf_validate_header(data: &[u8]) -> bool {
    if data.len() < 48 {
        return false;
    }
    let header_len = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
    let sig = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
    header_len >= 48 && sig == ELF_LOG_FILE_SIGNATURE
}
