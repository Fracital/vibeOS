//! NT 3.5 build 782 bundled shell and administrative applet cores grounded in `/home/dev/src/NT-782/`:
//! - `PRIVATE/WINDOWS/SHELL/PROGMAN/` (`progman.exe`)
//! - `PRIVATE/WINDOWS/SHELL/WINFILE/` (`winfile.exe`)
//! - `PRIVATE/NET/UI/ADMIN/USER/` (`musrmgr.exe`)
//! - `PRIVATE/UTILS/FDISK/` (`windisk.exe`)
//! - `PRIVATE/NET/UI/ADMIN/EVENTVWR/` (`eventvwr.exe`)
//! - `PRIVATE/SDKTOOLS/PERFMON/` (`perfmon.exe`)
//! - `PRIVATE/SDKTOOLS/WINTOOLS/WINMSD/` (`winmsd.exe`)

pub const APPLET_UNKNOWN: u32 = 0;
pub const APPLET_PROGMAN: u32 = 1;
pub const APPLET_WINFILE: u32 = 2;
pub const APPLET_TASKMAN: u32 = 3;
pub const APPLET_MUSRMGR: u32 = 4;
pub const APPLET_WINDISK: u32 = 5;
pub const APPLET_EVENTVWR: u32 = 6;
pub const APPLET_PERFMON: u32 = 7;
pub const APPLET_WINMSD: u32 = 8;
pub const APPLET_WINVER: u32 = 9;

// NT EventLog file header magic ("LfLe" little-endian)
pub const EVENTLOG_SIGNATURE: u32 = 0x654C_664C;

// Standard MBR boot signature
pub const MBR_SIGNATURE: u16 = 0xAA55;
pub const MBR_PARTITION_TABLE_OFFSET: usize = 446;
pub const MBR_ENTRY_SIZE: usize = 16;

// SAM / musrmgr User Account Control flags (PRIVATE/NET/UI/ADMIN/USER/)
pub const UF_SCRIPT: u32 = 0x0001;
pub const UF_ACCOUNTDISABLE: u32 = 0x0002;
pub const UF_HOMEDIR_REQUIRED: u32 = 0x0008;
pub const UF_LOCKOUT: u32 = 0x0010;
pub const UF_PASSWD_NOTREQD: u32 = 0x0020;
pub const UF_PASSWD_CANT_CHANGE: u32 = 0x0040;
pub const UF_NORMAL_ACCOUNT: u32 = 0x0200;

/// Identify an NT 3.5 shell or administrative applet by basename (case-insensitive).
pub fn classify_applet(name: &[u8]) -> u32 {
    if eq_icase(name, b"progman.exe") || eq_icase(name, b"progman") {
        APPLET_PROGMAN
    } else if eq_icase(name, b"winfile.exe") || eq_icase(name, b"winfile") {
        APPLET_WINFILE
    } else if eq_icase(name, b"taskman.exe") || eq_icase(name, b"taskman") {
        APPLET_TASKMAN
    } else if eq_icase(name, b"musrmgr.exe") || eq_icase(name, b"musrmgr") {
        APPLET_MUSRMGR
    } else if eq_icase(name, b"windisk.exe") || eq_icase(name, b"windisk") || eq_icase(name, b"fdisk.exe") {
        APPLET_WINDISK
    } else if eq_icase(name, b"eventvwr.exe") || eq_icase(name, b"eventvwr") {
        APPLET_EVENTVWR
    } else if eq_icase(name, b"perfmon.exe") || eq_icase(name, b"perfmon") {
        APPLET_PERFMON
    } else if eq_icase(name, b"winmsd.exe") || eq_icase(name, b"winmsd") {
        APPLET_WINMSD
    } else if eq_icase(name, b"winver.exe") || eq_icase(name, b"winver") {
        APPLET_WINVER
    } else {
        APPLET_UNKNOWN
    }
}

/// Validate an NT Event Viewer `.evt` record header (`LfLe` signature + matching trailing length).
/// Returns event record ID if valid, or 0 otherwise.
pub fn eventlog_parse_record_id(data: &[u8]) -> u32 {
    if data.len() < 12 {
        return 0;
    }
    let rec_len = read_u32_le(data, 0) as usize;
    let sig = read_u32_le(data, 4);
    if sig != EVENTLOG_SIGNATURE || rec_len < 12 || rec_len > data.len() {
        return 0;
    }
    let tail_len = read_u32_le(data, rec_len - 4) as usize;
    if tail_len != rec_len {
        return 0;
    }
    read_u32_le(data, 8)
}

/// Decode MBR partition count (for `windisk`). Returns -1 if signature != 0x55AA or too short.
pub fn windisk_mbr_partition_count(mbr: &[u8]) -> i32 {
    if mbr.len() < 512 {
        return -1;
    }
    let sig = (mbr[510] as u16) | ((mbr[511] as u16) << 8);
    if sig != MBR_SIGNATURE {
        return -1;
    }
    let mut count = 0i32;
    let mut i = 0;
    while i < 4 {
        let off = MBR_PARTITION_TABLE_OFFSET + i * MBR_ENTRY_SIZE;
        let part_type = mbr[off + 4];
        let sectors = read_u32_le(mbr, off + 12);
        if part_type != 0 && sectors > 0 {
            count += 1;
        }
        i += 1;
    }
    count
}

/// Compute NT `PERF_COUNTER_COUNTER` rate: `((c2 - c1) * freq) / (t2 - t1)`.
#[inline]
pub fn perfmon_counter_rate(c1: u32, c2: u32, t1: u32, t2: u32, freq: u32) -> u32 {
    let dt = t2.wrapping_sub(t1);
    if dt == 0 || freq == 0 {
        return 0;
    }
    let dc = c2.wrapping_sub(c1) as u64;
    ((dc.saturating_mul(freq as u64)) / (dt as u64)) as u32
}

/// Check whether a `musrmgr` account flag word represents an active (enabled, unlocked) normal account.
#[inline]
pub fn musrmgr_account_is_active(flags: u32) -> bool {
    (flags & (UF_ACCOUNTDISABLE | UF_LOCKOUT)) == 0
}

/// Write the `winmsd` / `winver` banner string into `out` and return its length.
pub fn winmsd_format_version(out: &mut [u8]) -> usize {
    const BANNER: &[u8] = b"Windows NT Version 3.50 (Build 782)";
    let n = BANNER.len().min(out.len());
    let mut i = 0;
    while i < n {
        out[i] = BANNER[i];
        i += 1;
    }
    n
}

#[inline]
fn read_u32_le(buf: &[u8], off: usize) -> u32 {
    (buf[off] as u32)
        | ((buf[off + 1] as u32) << 8)
        | ((buf[off + 2] as u32) << 16)
        | ((buf[off + 3] as u32) << 24)
}

fn eq_icase(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut i = 0;
    while i < a.len() {
        let ca = if a[i] >= b'A' && a[i] <= b'Z' { a[i] + 32 } else { a[i] };
        let cb = if b[i] >= b'A' && b[i] <= b'Z' { b[i] + 32 } else { b[i] };
        if ca != cb {
            return false;
        }
        i += 1;
    }
    true
}
