//! Deterministic GUID, clock, date formatting, and URI helpers shared across
//! `vibe-edge` on both native (`x86_64`) and `wasm32-unknown-unknown` targets.

use std::sync::atomic::{AtomicU64, Ordering};

static GUID_COUNTER: AtomicU64 = AtomicU64::new(1);

/// A 128-bit UUID/GUID matching .NET `System.Guid` formatting (`"D"` and `"N"`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Guid(pub [u8; 16]);

impl Guid {
    /// The all-zero GUID (`00000000-0000-0000-0000-000000000000`).
    pub const EMPTY: Self = Self([0u8; 16]);

    /// Generates a new RFC 4122 version 4 UUID without external crate dependencies.
    /// Uses a SplitMix64 mixing step over an atomic counter plus optional host time
    /// so it works identically on `x86_64` and `wasm32-unknown-unknown`.
    pub fn new_v4() -> Self {
        let seq = GUID_COUNTER.fetch_add(1, Ordering::Relaxed);
        let time_seed = current_unix_millis().unsigned_abs();
        let hi = splitmix64(seq ^ time_seed.rotate_left(17) ^ 0x9E37_79B9_7F4A_7C15);
        let lo = splitmix64(hi ^ seq.wrapping_mul(0xBF58_476D_1CE4_E5B9));
        let mut bytes = [0u8; 16];
        bytes[..8].copy_from_slice(&hi.to_be_bytes());
        bytes[8..].copy_from_slice(&lo.to_be_bytes());
        // Version 4 and RFC 4122 variant bits.
        bytes[6] = (bytes[6] & 0x0F) | 0x40;
        bytes[8] = (bytes[8] & 0x3F) | 0x80;
        Self(bytes)
    }

    /// Parses a GUID in `"D"` (hyphenated 36-char) or `"N"` (32-char hex) format,
    /// matching .NET `Guid.TryParse`.
    pub fn try_parse(input: &str) -> Option<Self> {
        let trimmed = input.trim().trim_matches(|c| c == '{' || c == '}');
        let hex: String = if trimmed.len() == 36 {
            let b = trimmed.as_bytes();
            if b[8] != b'-' || b[13] != b'-' || b[18] != b'-' || b[23] != b'-' {
                return None;
            }
            trimmed.chars().filter(|&c| c != '-').collect()
        } else if trimmed.len() == 32 {
            trimmed.to_string()
        } else {
            return None;
        };

        if hex.len() != 32 {
            return None;
        }
        let mut out = [0u8; 16];
        for (i, slot) in out.iter_mut().enumerate() {
            let byte_str = &hex[i * 2..i * 2 + 2];
            *slot = u8::from_str_radix(byte_str, 16).ok()?;
        }
        Some(Self(out))
    }

    /// Formats as lowercase hyphenated `"D"` (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`).
    pub fn to_hyphenated(&self) -> String {
        let b = &self.0;
        format!(
            "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
            b[0], b[1], b[2], b[3],
            b[4], b[5],
            b[6], b[7],
            b[8], b[9],
            b[10], b[11], b[12], b[13], b[14], b[15]
        )
    }

    /// Formats as lowercase 32-char `"N"` (`xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`).
    pub fn to_simple(&self) -> String {
        let mut s = String::with_capacity(32);
        for byte in &self.0 {
            use std::fmt::Write;
            let _ = write!(&mut s, "{:02x}", byte);
        }
        s
    }
}

impl Default for Guid {
    fn default() -> Self {
        Self::EMPTY
    }
}

impl std::fmt::Display for Guid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.to_hyphenated())
    }
}

impl serde::Serialize for Guid {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_hyphenated())
    }
}

impl<'de> serde::Deserialize<'de> for Guid {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        Guid::try_parse(&s)
            .ok_or_else(|| serde::de::Error::custom(format!("invalid GUID: {s}")))
    }
}

fn splitmix64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    x = (x ^ (x >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    x = (x ^ (x >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    x ^ (x >> 31)
}

/// Clock abstraction so services and tests run deterministically on both native and wasm32.
pub trait Clock: Send + Sync {
    /// Current Unix timestamp in whole seconds.
    fn now_unix_seconds(&self) -> i64;

    /// Current Unix timestamp in milliseconds.
    fn now_unix_millis(&self) -> i64 {
        self.now_unix_seconds().saturating_mul(1000)
    }
}

/// Default wall-clock implementation. On `wasm32-unknown-unknown`, `SystemTime::now`
/// traps in bare wasm without WASI, so it returns a monotonic synthetic counter.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now_unix_seconds(&self) -> i64 {
        current_unix_seconds()
    }

    fn now_unix_millis(&self) -> i64 {
        current_unix_millis()
    }
}

/// Deterministic clock for differential oracle and property tests.
#[derive(Debug)]
pub struct FixedClock {
    millis: AtomicU64,
}

impl FixedClock {
    pub fn new_seconds(unix_seconds: i64) -> Self {
        Self {
            millis: AtomicU64::new((unix_seconds.max(0) as u64).saturating_mul(1000)),
        }
    }

    pub fn set_seconds(&self, unix_seconds: i64) {
        self.millis
            .store((unix_seconds.max(0) as u64).saturating_mul(1000), Ordering::Relaxed);
    }

    pub fn advance_seconds(&self, delta_seconds: u64) {
        self.millis
            .fetch_add(delta_seconds.saturating_mul(1000), Ordering::Relaxed);
    }
}

impl Clock for FixedClock {
    fn now_unix_seconds(&self) -> i64 {
        (self.millis.load(Ordering::Relaxed) / 1000) as i64
    }

    fn now_unix_millis(&self) -> i64 {
        self.millis.load(Ordering::Relaxed) as i64
    }
}

/// Returns current Unix timestamp in seconds (native wall clock, or synthetic on wasm32).
pub fn current_unix_seconds() -> i64 {
    current_unix_millis() / 1000
}

/// Returns current Unix timestamp in milliseconds.
pub fn current_unix_millis() -> i64 {
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::time::{SystemTime, UNIX_EPOCH};
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0)
    }
    #[cfg(target_arch = "wasm32")]
    {
        static WASM_TICK: AtomicU64 = AtomicU64::new(1_700_000_000_000);
        WASM_TICK.fetch_add(1, Ordering::Relaxed) as i64
    }
}

/// Formats a Unix timestamp in seconds using .NET's en-US `"g"` general short date/time
/// format (`M/d/yyyy h:mm AM|PM`, UTC).
pub fn format_general_datetime(unix_seconds: i64) -> String {
    let days = unix_seconds.div_euclid(86_400);
    let secs_of_day = unix_seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour24 = (secs_of_day / 3600) as u32;
    let minute = ((secs_of_day % 3600) / 60) as u32;
    let (hour12, meridiem) = match hour24 {
        0 => (12, "AM"),
        1..=11 => (hour24, "AM"),
        12 => (12, "PM"),
        _ => (hour24 - 12, "PM"),
    };
    format!("{month}/{day}/{year} {hour12}:{minute:02} {meridiem}")
}

/// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01 -> (Y, M, D)).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

/// Extracts the host component of an absolute URI, matching .NET `Uri.TryCreate(..., Absolute)` + `uri.Host`.
pub fn extract_uri_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let scheme_end = trimmed.find("://")?;
    let scheme = &trimmed[..scheme_end];
    if scheme.is_empty()
        || !scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '+' || c == '-' || c == '.')
    {
        return None;
    }
    let after_scheme = &trimmed[scheme_end + 3..];
    let authority_end = after_scheme
        .find(['/', '?', '#'])
        .unwrap_or(after_scheme.len());
    let authority = &after_scheme[..authority_end];
    let host_port = authority
        .rsplit_once('@')
        .map(|(_, hp)| hp)
        .unwrap_or(authority);
    let host = if host_port.starts_with('[') {
        let end = host_port.find(']')?;
        &host_port[..=end]
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    if host.trim().is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

/// Returns the URI scheme (lowercased) if `raw` is a syntactically valid absolute URI.
pub fn extract_uri_scheme(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let colon = trimmed.find(':')?;
    let scheme = &trimmed[..colon];
    if scheme.is_empty()
        || !scheme.as_bytes()[0].is_ascii_alphabetic()
        || !scheme
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'-' | b'.'))
    {
        return None;
    }
    Some(scheme.to_ascii_lowercase())
}

/// Percent-decodes UTF-8 sequences (matching `System.Uri.UnescapeDataString`).
pub fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2]))
        {
            out.push((h << 4) | l);
            i += 3;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
