//! Performance Monitor (`perfmon`) / PDH counter calculator and formatter.
//! Grounded in `/home/dev/src/NT-782/PUBLIC/SDK/INC/WINPERF.H` and
//! `/home/dev/src/NT-782/PRIVATE/SDKTOOLS/PERFMON/COUNTERS.C`.

pub const PERF_SIZE_DWORD: u32 = 0x0000_0000;
pub const PERF_SIZE_LARGE: u32 = 0x0000_0100;
pub const PERF_SIZE_ZERO: u32 = 0x0000_0200;
pub const PERF_SIZE_VARIABLE_LEN: u32 = 0x0000_0300;

pub const PERF_TYPE_NUMBER: u32 = 0x0000_0000;
pub const PERF_TYPE_COUNTER: u32 = 0x0000_0400;
pub const PERF_TYPE_TEXT: u32 = 0x0000_0800;
pub const PERF_TYPE_ZERO: u32 = 0x0000_0c00;

pub const PERF_NUMBER_HEX: u32 = 0x0000_0000;
pub const PERF_NUMBER_DECIMAL: u32 = 0x0001_0000;
pub const PERF_NUMBER_DEC_1000: u32 = 0x0002_0000;

pub const PERF_COUNTER_VALUE: u32 = 0x0000_0000;
pub const PERF_COUNTER_RATE: u32 = 0x0001_0000;
pub const PERF_COUNTER_FRACTION: u32 = 0x0002_0000;
pub const PERF_COUNTER_BASE: u32 = 0x0003_0000;
pub const PERF_COUNTER_ELAPSED: u32 = 0x0004_0000;
pub const PERF_COUNTER_QUEUELEN: u32 = 0x0005_0000;

pub const PERF_TIMER_TICK: u32 = 0x0000_0000;
pub const PERF_TIMER_100NS: u32 = 0x0010_0000;
pub const PERF_OBJECT_TIMER: u32 = 0x0020_0000;

pub const PERF_DELTA_COUNTER: u32 = 0x0040_0000;
pub const PERF_DELTA_BASE: u32 = 0x0080_0000;
pub const PERF_INVERSE_COUNTER: u32 = 0x0100_0000;
pub const PERF_MULTI_COUNTER: u32 = 0x0200_0000;

pub const PERF_DISPLAY_NO_SUFFIX: u32 = 0x0000_0000;
pub const PERF_DISPLAY_PER_SEC: u32 = 0x1000_0000;
pub const PERF_DISPLAY_PERCENT: u32 = 0x2000_0000;
pub const PERF_DISPLAY_SECONDS: u32 = 0x3000_0000;
pub const PERF_DISPLAY_NOSHOW: u32 = 0x4000_0000;

pub const PERF_COUNTER_COUNTER: u32 =
    PERF_SIZE_DWORD | PERF_TYPE_COUNTER | PERF_COUNTER_RATE | PERF_TIMER_TICK | PERF_DELTA_COUNTER | PERF_DISPLAY_PER_SEC;
pub const PERF_COUNTER_TIMER: u32 =
    PERF_SIZE_LARGE | PERF_TYPE_COUNTER | PERF_COUNTER_RATE | PERF_TIMER_TICK | PERF_DELTA_COUNTER | PERF_DISPLAY_PERCENT;
pub const PERF_COUNTER_QUEUELEN_TYPE: u32 =
    PERF_SIZE_DWORD | PERF_TYPE_COUNTER | PERF_COUNTER_QUEUELEN | PERF_TIMER_TICK | PERF_DELTA_COUNTER | PERF_DISPLAY_NO_SUFFIX;
pub const PERF_COUNTER_BULK_COUNT: u32 =
    PERF_SIZE_LARGE | PERF_TYPE_COUNTER | PERF_COUNTER_RATE | PERF_TIMER_TICK | PERF_DELTA_COUNTER | PERF_DISPLAY_PER_SEC;
pub const PERF_COUNTER_RAWCOUNT: u32 =
    PERF_SIZE_DWORD | PERF_TYPE_NUMBER | PERF_NUMBER_DECIMAL | PERF_DISPLAY_NO_SUFFIX;
pub const PERF_COUNTER_LARGE_RAWCOUNT: u32 =
    PERF_SIZE_LARGE | PERF_TYPE_NUMBER | PERF_NUMBER_DECIMAL | PERF_DISPLAY_NO_SUFFIX;
pub const PERF_SAMPLE_FRACTION: u32 =
    PERF_SIZE_DWORD | PERF_TYPE_COUNTER | PERF_COUNTER_FRACTION | PERF_DELTA_COUNTER | PERF_DELTA_BASE | PERF_DISPLAY_PERCENT;
pub const PERF_SAMPLE_COUNTER: u32 =
    PERF_SIZE_DWORD | PERF_TYPE_COUNTER | PERF_COUNTER_RATE | PERF_TIMER_TICK | PERF_DELTA_COUNTER | PERF_DISPLAY_NO_SUFFIX;
pub const PERF_COUNTER_TIMER_INV: u32 =
    PERF_SIZE_LARGE | PERF_TYPE_COUNTER | PERF_COUNTER_RATE | PERF_TIMER_TICK | PERF_DELTA_COUNTER | PERF_INVERSE_COUNTER | PERF_DISPLAY_PERCENT;
pub const PERF_AVERAGE_TIMER: u32 =
    PERF_SIZE_DWORD | PERF_TYPE_COUNTER | PERF_COUNTER_FRACTION | PERF_DISPLAY_SECONDS;
pub const PERF_AVERAGE_BULK: u32 =
    PERF_SIZE_LARGE | PERF_TYPE_COUNTER | PERF_COUNTER_FRACTION | PERF_DISPLAY_NOSHOW;
pub const PERF_100NSEC_TIMER: u32 =
    PERF_SIZE_LARGE | PERF_TYPE_COUNTER | PERF_COUNTER_RATE | PERF_TIMER_100NS | PERF_DELTA_COUNTER | PERF_DISPLAY_PERCENT;
pub const PERF_100NSEC_TIMER_INV: u32 =
    PERF_SIZE_LARGE | PERF_TYPE_COUNTER | PERF_COUNTER_RATE | PERF_TIMER_100NS | PERF_DELTA_COUNTER | PERF_INVERSE_COUNTER | PERF_DISPLAY_PERCENT;
pub const PERF_RAW_FRACTION: u32 =
    PERF_SIZE_DWORD | PERF_TYPE_COUNTER | PERF_COUNTER_FRACTION | PERF_DISPLAY_PERCENT;

pub fn is_counter_supported(counter_type: u32) -> bool {
    matches!(
        counter_type,
        PERF_COUNTER_COUNTER
            | PERF_COUNTER_TIMER
            | PERF_COUNTER_QUEUELEN_TYPE
            | PERF_COUNTER_BULK_COUNT
            | PERF_COUNTER_RAWCOUNT
            | PERF_COUNTER_LARGE_RAWCOUNT
            | PERF_SAMPLE_FRACTION
            | PERF_SAMPLE_COUNTER
            | PERF_COUNTER_TIMER_INV
            | PERF_AVERAGE_TIMER
            | PERF_AVERAGE_BULK
            | PERF_100NSEC_TIMER
            | PERF_100NSEC_TIMER_INV
            | PERF_RAW_FRACTION
    )
}

pub fn display_suffix(counter_type: u32) -> &'static [u8] {
    match counter_type & 0xf000_0000 {
        PERF_DISPLAY_PER_SEC => b"/sec",
        PERF_DISPLAY_PERCENT => b"%",
        PERF_DISPLAY_SECONDS => b" secs",
        _ => b"",
    }
}

pub fn compute_counter(
    counter_type: u32,
    new_val: u64,
    old_val: u64,
    new_base: u64,
    old_base: u64,
    new_time: u64,
    old_time: u64,
    time_freq: u64,
) -> f64 {
    let dt = if new_time > old_time {
        (new_time - old_time) as f64
    } else {
        0.0
    };
    let freq = time_freq as f64;
    let time_interval = if freq > 0.0 && dt > 0.0 {
        dt / freq
    } else {
        0.0
    };

    match counter_type {
        PERF_COUNTER_RAWCOUNT => (new_val as u32) as f64,
        PERF_COUNTER_LARGE_RAWCOUNT => new_val as f64,
        PERF_COUNTER_COUNTER | PERF_SAMPLE_COUNTER => {
            if time_interval <= 0.0 {
                return 0.0;
            }
            let n = new_val as u32;
            let o = old_val as u32;
            if n < o {
                let wrap = n.wrapping_sub(o);
                if wrap > 0x0fff_0000 {
                    return 0.0;
                }
                (wrap as f64) / time_interval
            } else {
                ((n - o) as f64) / time_interval
            }
        }
        PERF_COUNTER_BULK_COUNT | PERF_COUNTER_QUEUELEN_TYPE => {
            if time_interval <= 0.0 || new_val <= old_val {
                return 0.0;
            }
            ((new_val - old_val) as f64) / time_interval
        }
        PERF_COUNTER_TIMER => {
            if time_interval <= 0.0 || new_val <= old_val {
                return 0.0;
            }
            (((new_val - old_val) as f64) / dt) * 100.0
        }
        PERF_COUNTER_TIMER_INV => {
            if dt <= 0.0 || new_val < old_val {
                return 0.0;
            }
            let frac = ((new_val - old_val) as f64) / dt;
            let pct = (1.0 - frac) * 100.0;
            if pct < 0.0 { 0.0 } else { pct }
        }
        PERF_100NSEC_TIMER => {
            if dt <= 0.0 || new_val <= old_val {
                return 0.0;
            }
            (((new_val - old_val) as f64) / dt) * 100.0
        }
        PERF_100NSEC_TIMER_INV => {
            if dt <= 0.0 || new_val < old_val {
                return 0.0;
            }
            let frac = ((new_val - old_val) as f64) / dt;
            let pct = (1.0 - frac) * 100.0;
            if pct < 0.0 { 0.0 } else { pct }
        }
        PERF_SAMPLE_FRACTION => {
            if new_val <= old_val || new_base <= old_base {
                return 0.0;
            }
            (((new_val - old_val) as f64) / ((new_base - old_base) as f64)) * 100.0
        }
        PERF_RAW_FRACTION => {
            if new_base == 0 {
                return 0.0;
            }
            ((new_val as f64) / (new_base as f64)) * 100.0
        }
        PERF_AVERAGE_TIMER => {
            if freq <= 0.0 || new_val <= old_val || new_base <= old_base {
                return 0.0;
            }
            (((new_val - old_val) as f64) / freq) / ((new_base - old_base) as f64)
        }
        PERF_AVERAGE_BULK => {
            if new_val <= old_val || new_base <= old_base {
                return 0.0;
            }
            ((new_val - old_val) as f64) / ((new_base - old_base) as f64)
        }
        _ => 0.0,
    }
}

fn push_u64(mut v: u64, out: &mut [u8], pos: &mut usize) {
    let mut tmp = [0u8; 24];
    let mut len = 0;
    if v == 0 {
        tmp[0] = b'0';
        len = 1;
    } else {
        while v > 0 {
            tmp[len] = b'0' + (v % 10) as u8;
            v /= 10;
            len += 1;
        }
    }
    while len > 0 && *pos < out.len() {
        len -= 1;
        out[*pos] = tmp[len];
        *pos += 1;
    }
}

/// Format a non-negative PDH counter value with 2 decimal places and unit suffix.
pub fn format_counter_value(value: f64, counter_type: u32, out: &mut [u8]) -> usize {
    let mut pos = 0usize;
    let v = if value < 0.0 || value.is_nan() {
        0.0
    } else {
        value
    };
    let scaled = (v * 100.0 + 0.5) as u64;
    let int_part = scaled / 100;
    let frac_part = scaled % 100;

    push_u64(int_part, out, &mut pos);
    if pos + 3 <= out.len() {
        out[pos] = b'.';
        out[pos + 1] = b'0' + (frac_part / 10) as u8;
        out[pos + 2] = b'0' + (frac_part % 10) as u8;
        pos += 3;
    }
    for &ch in display_suffix(counter_type) {
        if pos < out.len() {
            out[pos] = ch;
            pos += 1;
        }
    }
    pos
}
