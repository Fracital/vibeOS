//! Windows NT Diagnostics (`winmsd` / `msinfo32`) version, memory, and service formatters.
//! Grounded in `/home/dev/src/NT-782/PRIVATE/SDKTOOLS/WINTOOLS/WINMSD/`.

pub const SERVICE_STOPPED: u32 = 1;
pub const SERVICE_START_PENDING: u32 = 2;
pub const SERVICE_STOP_PENDING: u32 = 3;
pub const SERVICE_RUNNING: u32 = 4;
pub const SERVICE_CONTINUE_PENDING: u32 = 5;
pub const SERVICE_PAUSE_PENDING: u32 = 6;
pub const SERVICE_PAUSED: u32 = 7;

pub fn os_version_label(major: u32, minor: u32, build: u32) -> &'static [u8] {
    match (major, minor, build) {
        (3, 10, _) => b"Windows NT 3.1",
        (3, 50, _) => b"Windows NT 3.5",
        (3, 51, _) => b"Windows NT 3.51",
        (4, 0, _) => b"Windows NT 4.0",
        (5, 0, _) => b"Windows 2000",
        (5, 1, _) => b"Windows XP",
        (5, 2, _) => b"Windows Server 2003",
        (6, 0, _) => b"Windows Vista",
        (6, 1, _) => b"Windows 7",
        _ => b"Windows NT",
    }
}

pub fn service_state_name(state: u32) -> &'static [u8] {
    match state {
        SERVICE_STOPPED => b"Stopped",
        SERVICE_START_PENDING => b"Start Pending",
        SERVICE_STOP_PENDING => b"Stop Pending",
        SERVICE_RUNNING => b"Running",
        SERVICE_CONTINUE_PENDING => b"Continue Pending",
        SERVICE_PAUSE_PENDING => b"Pause Pending",
        SERVICE_PAUSED => b"Paused",
        _ => b"Unknown",
    }
}

pub fn compute_memory_load_pct(total_phys_kb: u64, avail_phys_kb: u64) -> u32 {
    if total_phys_kb == 0 {
        return 0;
    }
    let used = total_phys_kb.saturating_sub(avail_phys_kb);
    ((used * 100) / total_phys_kb).min(100) as u32
}

fn push_bytes(src: &[u8], out: &mut [u8], pos: &mut usize) {
    for &b in src {
        if *pos < out.len() {
            out[*pos] = b;
            *pos += 1;
        }
    }
}

fn push_u32(mut v: u32, out: &mut [u8], pos: &mut usize) {
    let mut tmp = [0u8; 12];
    let mut n = 0;
    if v == 0 {
        tmp[0] = b'0';
        n = 1;
    } else {
        while v > 0 {
            tmp[n] = b'0' + (v % 10) as u8;
            v /= 10;
            n += 1;
        }
    }
    while n > 0 && *pos < out.len() {
        n -= 1;
        out[*pos] = tmp[n];
        *pos += 1;
    }
}

pub fn format_os_banner(major: u32, minor: u32, build: u32, sp_major: u32, out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    push_bytes(os_version_label(major, minor, build), out, &mut pos);
    push_bytes(b" ", out, &mut pos);
    push_u32(major, out, &mut pos);
    push_bytes(b".", out, &mut pos);
    push_u32(minor, out, &mut pos);
    push_bytes(b" (Build ", out, &mut pos);
    push_u32(build, out, &mut pos);
    if sp_major > 0 {
        push_bytes(b": Service Pack ", out, &mut pos);
        push_u32(sp_major, out, &mut pos);
    }
    push_bytes(b")", out, &mut pos);
    pos
}
