//! `ucrtbase.dll` (C11 calendar/time, locale tables, `strtod`/`strtoll`,
//! `printf`, math) and `bcryptprimitives.dll` (`ProcessPrng` ChaCha20 CSPRNG
//! and `SymCrypt` primitives).
//!
//! Zero external dependencies and fully compatible with `wasm32-unknown-unknown`.

// ============================================================================
// Locale Tables (`C`, `en-US`, `de-DE`, `fr-FR`, `ja-JP`)
// ============================================================================

/// Numeric and monetary formatting conventions (`struct lconv`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Lconv {
    pub decimal_point: &'static str,
    pub thousands_sep: &'static str,
    pub grouping: &'static [u8],
    pub int_curr_symbol: &'static str,
    pub currency_symbol: &'static str,
    pub mon_decimal_point: &'static str,
    pub mon_thousands_sep: &'static str,
    pub positive_sign: &'static str,
    pub negative_sign: &'static str,
    pub frac_digits: u8,
}

/// C11 / UCRT locale descriptor.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CLocale {
    pub name: &'static str,
    pub lcid: u32,
    pub lconv: Lconv,
    pub months_full: [&'static str; 12],
    pub months_abbr: [&'static str; 12],
    pub weekdays_full: [&'static str; 7],
    pub weekdays_abbr: [&'static str; 7],
    pub am_pm: [&'static str; 2],
    pub date_fmt: &'static str,
    pub time_fmt: &'static str,
    pub datetime_fmt: &'static str,
}

pub const LOCALE_C: CLocale = CLocale {
    name: "C",
    lcid: 0x007F,
    lconv: Lconv {
        decimal_point: ".",
        thousands_sep: "",
        grouping: &[],
        int_curr_symbol: "",
        currency_symbol: "",
        mon_decimal_point: "",
        mon_thousands_sep: "",
        positive_sign: "",
        negative_sign: "",
        frac_digits: 127,
    },
    months_full: [
        "January",
        "February",
        "March",
        "April",
        "May",
        "June",
        "July",
        "August",
        "September",
        "October",
        "November",
        "December",
    ],
    months_abbr: [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ],
    weekdays_full: [
        "Sunday",
        "Monday",
        "Tuesday",
        "Wednesday",
        "Thursday",
        "Friday",
        "Saturday",
    ],
    weekdays_abbr: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
    am_pm: ["AM", "PM"],
    date_fmt: "%m/%d/%y",
    time_fmt: "%H:%M:%S",
    datetime_fmt: "%a %b %e %H:%M:%S %Y",
};

pub const LOCALE_EN_US: CLocale = CLocale {
    name: "en-US",
    lcid: 0x0409,
    lconv: Lconv {
        decimal_point: ".",
        thousands_sep: ",",
        grouping: &[3],
        int_curr_symbol: "USD ",
        currency_symbol: "$",
        mon_decimal_point: ".",
        mon_thousands_sep: ",",
        positive_sign: "",
        negative_sign: "-",
        frac_digits: 2,
    },
    months_full: LOCALE_C.months_full,
    months_abbr: LOCALE_C.months_abbr,
    weekdays_full: LOCALE_C.weekdays_full,
    weekdays_abbr: LOCALE_C.weekdays_abbr,
    am_pm: ["AM", "PM"],
    date_fmt: "%m/%d/%Y",
    time_fmt: "%I:%M:%S %p",
    datetime_fmt: "%a %d %b %Y %I:%M:%S %p",
};

pub const LOCALE_DE_DE: CLocale = CLocale {
    name: "de-DE",
    lcid: 0x0407,
    lconv: Lconv {
        decimal_point: ",",
        thousands_sep: ".",
        grouping: &[3],
        int_curr_symbol: "EUR ",
        currency_symbol: "\u{20AC}",
        mon_decimal_point: ",",
        mon_thousands_sep: ".",
        positive_sign: "",
        negative_sign: "-",
        frac_digits: 2,
    },
    months_full: [
        "Januar",
        "Februar",
        "M\u{00E4}rz",
        "April",
        "Mai",
        "Juni",
        "Juli",
        "August",
        "September",
        "Oktober",
        "November",
        "Dezember",
    ],
    months_abbr: [
        "Jan", "Feb", "Mrz", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez",
    ],
    weekdays_full: [
        "Sonntag",
        "Montag",
        "Dienstag",
        "Mittwoch",
        "Donnerstag",
        "Freitag",
        "Samstag",
    ],
    weekdays_abbr: ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"],
    am_pm: ["AM", "PM"],
    date_fmt: "%d.%m.%Y",
    time_fmt: "%H:%M:%S",
    datetime_fmt: "%a %d %b %Y %H:%M:%S",
};

pub const LOCALE_FR_FR: CLocale = CLocale {
    name: "fr-FR",
    lcid: 0x040C,
    lconv: Lconv {
        decimal_point: ",",
        thousands_sep: " ",
        grouping: &[3],
        int_curr_symbol: "EUR ",
        currency_symbol: "\u{20AC}",
        mon_decimal_point: ",",
        mon_thousands_sep: " ",
        positive_sign: "",
        negative_sign: "-",
        frac_digits: 2,
    },
    months_full: [
        "janvier",
        "f\u{00E9}vrier",
        "mars",
        "avril",
        "mai",
        "juin",
        "juillet",
        "ao\u{00FB}t",
        "septembre",
        "octobre",
        "novembre",
        "d\u{00E9}cembre",
    ],
    months_abbr: [
        "janv.", "f\u{00E9}vr.", "mars", "avr.", "mai", "juin", "juil.", "ao\u{00FB}t", "sept.",
        "oct.", "nov.", "d\u{00E9}c.",
    ],
    weekdays_full: [
        "dimanche",
        "lundi",
        "mardi",
        "mercredi",
        "jeudi",
        "vendredi",
        "samedi",
    ],
    weekdays_abbr: ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."],
    am_pm: ["AM", "PM"],
    date_fmt: "%d/%m/%Y",
    time_fmt: "%H:%M:%S",
    datetime_fmt: "%a %d %b %Y %H:%M:%S",
};

pub const LOCALE_JA_JP: CLocale = CLocale {
    name: "ja-JP",
    lcid: 0x0411,
    lconv: Lconv {
        decimal_point: ".",
        thousands_sep: ",",
        grouping: &[3],
        int_curr_symbol: "JPY ",
        currency_symbol: "\u{00A5}",
        mon_decimal_point: ".",
        mon_thousands_sep: ",",
        positive_sign: "",
        negative_sign: "-",
        frac_digits: 0,
    },
    months_full: [
        "1\u{6708}",
        "2\u{6708}",
        "3\u{6708}",
        "4\u{6708}",
        "5\u{6708}",
        "6\u{6708}",
        "7\u{6708}",
        "8\u{6708}",
        "9\u{6708}",
        "10\u{6708}",
        "11\u{6708}",
        "12\u{6708}",
    ],
    months_abbr: [
        "1\u{6708}",
        "2\u{6708}",
        "3\u{6708}",
        "4\u{6708}",
        "5\u{6708}",
        "6\u{6708}",
        "7\u{6708}",
        "8\u{6708}",
        "9\u{6708}",
        "10\u{6708}",
        "11\u{6708}",
        "12\u{6708}",
    ],
    weekdays_full: [
        "\u{65E5}\u{66DC}\u{65E5}",
        "\u{6708}\u{66DC}\u{65E5}",
        "\u{706B}\u{66DC}\u{65E5}",
        "\u{6C34}\u{66DC}\u{65E5}",
        "\u{6728}\u{66DC}\u{65E5}",
        "\u{91D1}\u{66DC}\u{65E5}",
        "\u{571F}\u{66DC}\u{65E5}",
    ],
    weekdays_abbr: [
        "\u{65E5}",
        "\u{6708}",
        "\u{706B}",
        "\u{6C34}",
        "\u{6728}",
        "\u{91D1}",
        "\u{571F}",
    ],
    am_pm: ["\u{5348}\u{524D}", "\u{5348}\u{5F8C}"],
    date_fmt: "%Y/%m/%d",
    time_fmt: "%H:%M:%S",
    datetime_fmt: "%Y/%m/%d %H:%M:%S",
};

/// Resolve a locale name (e.g. `"C"`, `"en-US"`, `"en_US.UTF-8"`, `"de-DE"`,
/// `"fr-FR"`, `"ja-JP"`) to its static [`CLocale`] table.
pub fn lookup_locale(name: &str) -> Option<&'static CLocale> {
    let base = name.split('.').next().unwrap_or(name).trim();
    let norm = base.replace('_', "-").to_ascii_lowercase();
    match norm.as_str() {
        "" | "c" | "posix" => Some(&LOCALE_C),
        "en-us" | "en" | "english" => Some(&LOCALE_EN_US),
        "de-de" | "de" | "german" => Some(&LOCALE_DE_DE),
        "fr-fr" | "fr" | "french" => Some(&LOCALE_FR_FR),
        "ja-jp" | "ja" | "japanese" => Some(&LOCALE_JA_JP),
        _ => None,
    }
}

// ============================================================================
// C11 Calendar Engine (`gmtime`, `localtime`, `mktime`, `strftime`)
// ============================================================================

/// C11 `struct tm` broken-down calendar time.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Tm {
    /// Seconds after the minute (0..=60).
    pub tm_sec: i32,
    /// Minutes after the hour (0..=59).
    pub tm_min: i32,
    /// Hours since midnight (0..=23).
    pub tm_hour: i32,
    /// Day of the month (1..=31).
    pub tm_mday: i32,
    /// Months since January (0..=11).
    pub tm_mon: i32,
    /// Years since 1900.
    pub tm_year: i32,
    /// Days since Sunday (0..=6).
    pub tm_wday: i32,
    /// Days since January 1 (0..=365).
    pub tm_yday: i32,
    /// Daylight Saving Time flag (>0 DST, 0 standard, <0 unknown).
    pub tm_isdst: i32,
}

fn is_leap_year(year: i64) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

/// Days since 1970-01-01 from a proleptic Gregorian civil date.
/// Uses Howard Hinnant's civil calendar algorithm.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = if month <= 2 { year - 1 } else { year };
    let era = y.div_euclid(400);
    let yoe = y - era * 400; // [0, 399]
    let m_adj = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * m_adj + 2) / 5 + day - 1; // [0, 365]
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy; // [0, 146096]
    era * 146097 + doe - 719468
}

/// Proleptic Gregorian civil date `(year, month 1..=12, day 1..=31)` from days since 1970-01-01.
fn civil_from_days(z: i64) -> (i64, i64, i64) {
    let z = z + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365; // [0, 399]
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };
    (year, m, d)
}

/// Convert Unix epoch seconds (UTC) into a broken-down [`Tm`] (`gmtime_s`).
pub fn gmtime(unix_secs: i64) -> Tm {
    let days = unix_secs.div_euclid(86400);
    let rem = unix_secs.rem_euclid(86400);
    let hour = (rem / 3600) as i32;
    let min = ((rem % 3600) / 60) as i32;
    let sec = (rem % 60) as i32;

    let (year, month, day) = civil_from_days(days);
    // 1970-01-01 was Thursday (wday = 4).
    let wday = (days + 4).rem_euclid(7) as i32;
    let jan1 = days_from_civil(year, 1, 1);
    let yday = (days - jan1) as i32;

    Tm {
        tm_sec: sec,
        tm_min: min,
        tm_hour: hour,
        tm_mday: day as i32,
        tm_mon: (month - 1) as i32,
        tm_year: (year - 1900) as i32,
        tm_wday: wday,
        tm_yday: yday,
        tm_isdst: 0,
    }
}

/// Convert Unix epoch seconds into local [`Tm`] with timezone offset in seconds
/// (east of UTC is positive, e.g. `-18000` for EST) and DST flag (`localtime_s`).
pub fn localtime(unix_secs: i64, tz_offset_secs: i32, is_dst: i32) -> Tm {
    let mut tm = gmtime(unix_secs + tz_offset_secs as i64);
    tm.tm_isdst = is_dst;
    tm
}

/// Normalize a UTC [`Tm`] in-place and return Unix epoch seconds (`_mkgmtime64`).
pub fn timegm(tm: &mut Tm) -> i64 {
    let total_months = (tm.tm_year as i64 + 1900) * 12 + tm.tm_mon as i64;
    let year = total_months.div_euclid(12);
    let month = total_months.rem_euclid(12) + 1;

    let base_days = days_from_civil(year, month, 1) + (tm.tm_mday as i64 - 1);
    let total_secs = base_days * 86400
        + tm.tm_hour as i64 * 3600
        + tm.tm_min as i64 * 60
        + tm.tm_sec as i64;

    *tm = gmtime(total_secs);
    total_secs
}

/// Normalize a local [`Tm`] in-place and return Unix epoch seconds (`mktime`).
pub fn mktime(tm: &mut Tm, tz_offset_secs: i32) -> i64 {
    let is_dst = tm.tm_isdst;
    let local_secs = timegm(tm);
    let utc_secs = local_secs - tz_offset_secs as i64;
    *tm = localtime(utc_secs, tz_offset_secs, if is_dst < 0 { 0 } else { is_dst });
    utc_secs
}

/// Compute ISO-8601 week-based `(iso_year, iso_week)` for a [`Tm`].
fn iso_week_date(tm: &Tm) -> (i64, i32) {
    let year = tm.tm_year as i64 + 1900;
    let iso_wday = if tm.tm_wday == 0 { 7 } else { tm.tm_wday }; // 1=Mon..7=Sun
    let yday = tm.tm_yday + 1; // 1..=366
    let week = (yday - iso_wday + 10) / 7;
    if week < 1 {
        let prev_year = year - 1;
        let dec31_days = days_from_civil(prev_year, 12, 31);
        let dec31_tm = gmtime(dec31_days * 86400);
        iso_week_date(&dec31_tm)
    } else if week == 53 {
        let dec31_days = days_from_civil(year, 12, 31);
        let dec31_wday = ((dec31_days + 4).rem_euclid(7)) as i32;
        let dec31_iso = if dec31_wday == 0 { 7 } else { dec31_wday };
        // A year has 53 ISO weeks only if Jan 1 is Thursday, or Wednesday in a leap year.
        let has_53 = dec31_iso == 4 || (is_leap_year(year) && dec31_iso == 5);
        if has_53 { (year, 53) } else { (year + 1, 1) }
    } else {
        (year, week)
    }
}

/// Format a [`Tm`] according to a C11 `strftime` format string and [`CLocale`].
pub fn strftime(format: &str, tm: &Tm, locale: &CLocale) -> String {
    strftime_with_tz(format, tm, locale, 0, "UTC")
}

/// Format a [`Tm`] with explicit timezone offset and abbreviation (`%z`, `%Z`).
pub fn strftime_with_tz(
    format: &str,
    tm: &Tm,
    locale: &CLocale,
    tz_offset_secs: i32,
    tz_name: &str,
) -> String {
    use core::fmt::Write;
    let mut out = String::with_capacity(format.len() + 16);
    let chars: Vec<char> = format.chars().collect();
    let mut i = 0;

    let full_year = tm.tm_year + 1900;
    let mon_idx = tm.tm_mon.clamp(0, 11) as usize;
    let wday_idx = tm.tm_wday.clamp(0, 6) as usize;

    while i < chars.len() {
        if chars[i] != '%' {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= chars.len() {
            out.push('%');
            break;
        }
        // Optional E or O alternative conversion modifier.
        if (chars[i] == 'E' || chars[i] == 'O') && i + 1 < chars.len() {
            i += 1;
        }
        match chars[i] {
            '%' => out.push('%'),
            'n' => out.push('\n'),
            't' => out.push('\t'),
            'Y' => {
                let _ = write!(out, "{full_year:04}");
            }
            'y' => {
                let _ = write!(out, "{:02}", full_year.rem_euclid(100));
            }
            'C' => {
                let _ = write!(out, "{:02}", full_year.div_euclid(100));
            }
            'm' => {
                let _ = write!(out, "{:02}", tm.tm_mon + 1);
            }
            'B' => out.push_str(locale.months_full[mon_idx]),
            'b' | 'h' => out.push_str(locale.months_abbr[mon_idx]),
            'd' => {
                let _ = write!(out, "{:02}", tm.tm_mday);
            }
            'e' => {
                let _ = write!(out, "{:2}", tm.tm_mday);
            }
            'j' => {
                let _ = write!(out, "{:03}", tm.tm_yday + 1);
            }
            'w' => {
                let _ = write!(out, "{}", tm.tm_wday);
            }
            'u' => {
                let iso_d = if tm.tm_wday == 0 { 7 } else { tm.tm_wday };
                let _ = write!(out, "{iso_d}");
            }
            'A' => out.push_str(locale.weekdays_full[wday_idx]),
            'a' => out.push_str(locale.weekdays_abbr[wday_idx]),
            'H' => {
                let _ = write!(out, "{:02}", tm.tm_hour);
            }
            'I' => {
                let h12 = match tm.tm_hour % 12 {
                    0 => 12,
                    h => h,
                };
                let _ = write!(out, "{h12:02}");
            }
            'M' => {
                let _ = write!(out, "{:02}", tm.tm_min);
            }
            'S' => {
                let _ = write!(out, "{:02}", tm.tm_sec);
            }
            'p' => out.push_str(locale.am_pm[if tm.tm_hour < 12 { 0 } else { 1 }]),
            'P' => {
                for ch in locale.am_pm[if tm.tm_hour < 12 { 0 } else { 1 }].chars() {
                    out.push(ch.to_ascii_lowercase());
                }
            }
            'R' => {
                let _ = write!(out, "{:02}:{:02}", tm.tm_hour, tm.tm_min);
            }
            'T' => {
                let _ = write!(out, "{:02}:{:02}:{:02}", tm.tm_hour, tm.tm_min, tm.tm_sec);
            }
            'r' => out.push_str(&strftime_with_tz(
                "%I:%M:%S %p",
                tm,
                locale,
                tz_offset_secs,
                tz_name,
            )),
            'F' => {
                let _ = write!(out, "{:04}-{:02}-{:02}", full_year, tm.tm_mon + 1, tm.tm_mday);
            }
            'D' => {
                let _ = write!(
                    out,
                    "{:02}/{:02}/{:02}",
                    tm.tm_mon + 1,
                    tm.tm_mday,
                    full_year.rem_euclid(100)
                );
            }
            'x' => out.push_str(&strftime_with_tz(
                locale.date_fmt,
                tm,
                locale,
                tz_offset_secs,
                tz_name,
            )),
            'X' => out.push_str(&strftime_with_tz(
                locale.time_fmt,
                tm,
                locale,
                tz_offset_secs,
                tz_name,
            )),
            'c' => out.push_str(&strftime_with_tz(
                locale.datetime_fmt,
                tm,
                locale,
                tz_offset_secs,
                tz_name,
            )),
            'U' => {
                let week = (tm.tm_yday + 7 - tm.tm_wday) / 7;
                let _ = write!(out, "{week:02}");
            }
            'W' => {
                let mon_wday = if tm.tm_wday == 0 { 6 } else { tm.tm_wday - 1 };
                let week = (tm.tm_yday + 7 - mon_wday) / 7;
                let _ = write!(out, "{week:02}");
            }
            'V' => {
                let (_, week) = iso_week_date(tm);
                let _ = write!(out, "{week:02}");
            }
            'G' => {
                let (iso_y, _) = iso_week_date(tm);
                let _ = write!(out, "{iso_y:04}");
            }
            'g' => {
                let (iso_y, _) = iso_week_date(tm);
                let _ = write!(out, "{:02}", iso_y.rem_euclid(100));
            }
            'z' => {
                let sign = if tz_offset_secs < 0 { '-' } else { '+' };
                let abs = tz_offset_secs.unsigned_abs();
                let hh = abs / 3600;
                let mm = (abs % 3600) / 60;
                let _ = write!(out, "{sign}{hh:02}{mm:02}");
            }
            'Z' => out.push_str(tz_name),
            other => {
                out.push('%');
                out.push(other);
            }
        }
        i += 1;
    }
    out
}

// ============================================================================
// C11 `strtod`, `strtoll`, `strtoull`
// ============================================================================

/// C11 `strtoll(input, &endptr, base)` returning `(value, bytes_consumed, overflowed)`.
pub fn strtoll(input: &str, base: u32) -> (i64, usize, bool) {
    if base != 0 && !(2..=36).contains(&base) {
        return (0, 0, false);
    }
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return (0, 0, false);
    }

    let neg = if bytes[i] == b'-' {
        i += 1;
        true
    } else if bytes[i] == b'+' {
        i += 1;
        false
    } else {
        false
    };

    let radix = if base == 0 {
        if i + 1 < bytes.len()
            && bytes[i] == b'0'
            && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X')
        {
            if i + 2 < bytes.len() && (bytes[i + 2] as char).is_ascii_hexdigit() {
                i += 2;
                16
            } else {
                8
            }
        } else if i < bytes.len() && bytes[i] == b'0' {
            8
        } else {
            10
        }
    } else {
        if base == 16
            && i + 2 < bytes.len()
            && bytes[i] == b'0'
            && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X')
            && (bytes[i + 2] as char).is_ascii_hexdigit()
        {
            i += 2;
        }
        base
    };

    let digit_start = i;
    let limit: u64 = if neg {
        (i64::MAX as u64) + 1
    } else {
        i64::MAX as u64
    };
    let mut acc: u64 = 0;
    let mut overflow = false;

    while i < bytes.len() {
        let Some(d) = (bytes[i] as char).to_digit(radix) else {
            break;
        };
        let d64 = d as u64;
        if !overflow {
            match acc
                .checked_mul(radix as u64)
                .and_then(|v| v.checked_add(d64))
            {
                Some(v) if v <= limit => acc = v,
                _ => overflow = true,
            }
        }
        i += 1;
    }

    if i == digit_start {
        return (0, 0, false);
    }

    if overflow {
        let clamped = if neg { i64::MIN } else { i64::MAX };
        (clamped, i, true)
    } else if neg {
        if acc == (i64::MAX as u64) + 1 {
            (i64::MIN, i, false)
        } else {
            (-(acc as i64), i, false)
        }
    } else {
        (acc as i64, i, false)
    }
}

/// C11 `strtoull(input, &endptr, base)` returning `(value, bytes_consumed, overflowed)`.
pub fn strtoull(input: &str, base: u32) -> (u64, usize, bool) {
    if base != 0 && !(2..=36).contains(&base) {
        return (0, 0, false);
    }
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return (0, 0, false);
    }

    let neg = if bytes[i] == b'-' {
        i += 1;
        true
    } else if bytes[i] == b'+' {
        i += 1;
        false
    } else {
        false
    };

    let radix = if base == 0 {
        if i + 2 < bytes.len()
            && bytes[i] == b'0'
            && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X')
            && (bytes[i + 2] as char).is_ascii_hexdigit()
        {
            i += 2;
            16
        } else if i < bytes.len() && bytes[i] == b'0' {
            8
        } else {
            10
        }
    } else {
        if base == 16
            && i + 2 < bytes.len()
            && bytes[i] == b'0'
            && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X')
            && (bytes[i + 2] as char).is_ascii_hexdigit()
        {
            i += 2;
        }
        base
    };

    let digit_start = i;
    let mut acc: u64 = 0;
    let mut overflow = false;

    while i < bytes.len() {
        let Some(d) = (bytes[i] as char).to_digit(radix) else {
            break;
        };
        if !overflow {
            match acc
                .checked_mul(radix as u64)
                .and_then(|v| v.checked_add(d as u64))
            {
                Some(v) => acc = v,
                None => overflow = true,
            }
        }
        i += 1;
    }

    if i == digit_start {
        return (0, 0, false);
    }
    if overflow {
        (u64::MAX, i, true)
    } else if neg {
        (acc.wrapping_neg(), i, false)
    } else {
        (acc, i, false)
    }
}

/// C11 `strtod(input, &endptr)` using the `"C"` locale.
pub fn strtod(input: &str) -> (f64, usize) {
    strtod_l(input, &LOCALE_C)
}

/// C11 `_strtod_l(input, &endptr, locale)` supporting decimal, hex floats (`0x...p...`),
/// `inf`/`infinity`, `nan`/`nan(...)`, and locale-specific decimal point.
pub fn strtod_l(input: &str, locale: &CLocale) -> (f64, usize) {
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if i >= bytes.len() {
        return (0.0, 0);
    }

    let neg = if bytes[i] == b'-' {
        i += 1;
        true
    } else if bytes[i] == b'+' {
        i += 1;
        false
    } else {
        false
    };

    let rem = &input[i..];
    // Handle INF / INFINITY.
    if rem.len() >= 3 && rem[..3].eq_ignore_ascii_case("inf") {
        let consumed = if rem.len() >= 8 && rem[..8].eq_ignore_ascii_case("infinity") {
            i + 8
        } else {
            i + 3
        };
        return (if neg { f64::NEG_INFINITY } else { f64::INFINITY }, consumed);
    }
    // Handle NAN / NAN(...).
    if rem.len() >= 3 && rem[..3].eq_ignore_ascii_case("nan") {
        let mut consumed = i + 3;
        if rem.as_bytes().get(3) == Some(&b'(') {
            if let Some(close) = rem[4..].find(')') {
                if rem[4..4 + close]
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_')
                {
                    consumed = i + 4 + close + 1;
                }
            }
        }
        return (if neg { -f64::NAN } else { f64::NAN }, consumed);
    }

    let dp = locale.lconv.decimal_point.as_bytes();

    // Handle C11 hexadecimal floating-point: 0x[hex][.hex][p[+-]dec]
    if rem.len() >= 2 && bytes[i] == b'0' && (bytes[i + 1] == b'x' || bytes[i + 1] == b'X') {
        let hex_start = i + 2;
        let mut j = hex_start;
        let mut mantissa = 0.0f64;
        let mut has_digits = false;
        while j < bytes.len() {
            if let Some(d) = (bytes[j] as char).to_digit(16) {
                mantissa = mantissa * 16.0 + d as f64;
                has_digits = true;
                j += 1;
            } else {
                break;
            }
        }
        if !dp.is_empty() && bytes[j..].starts_with(dp) {
            j += dp.len();
            let mut scale = 1.0 / 16.0;
            while j < bytes.len() {
                if let Some(d) = (bytes[j] as char).to_digit(16) {
                    mantissa += d as f64 * scale;
                    scale /= 16.0;
                    has_digits = true;
                    j += 1;
                } else {
                    break;
                }
            }
        }
        if has_digits {
            let mut exp2: i32 = 0;
            if j < bytes.len() && (bytes[j] == b'p' || bytes[j] == b'P') {
                let p_pos = j;
                j += 1;
                let exp_neg = if j < bytes.len() && bytes[j] == b'-' {
                    j += 1;
                    true
                } else if j < bytes.len() && bytes[j] == b'+' {
                    j += 1;
                    false
                } else {
                    false
                };
                let exp_start = j;
                while j < bytes.len() && bytes[j].is_ascii_digit() {
                    exp2 = exp2.saturating_mul(10).saturating_add((bytes[j] - b'0') as i32);
                    j += 1;
                }
                if j == exp_start {
                    j = p_pos;
                    exp2 = 0;
                } else if exp_neg {
                    exp2 = -exp2;
                }
            }
            let val = c_ldexp(mantissa, exp2);
            return (if neg { -val } else { val }, j);
        }
    }

    // Decimal floating-point parsing (normalize locale decimal point to '.' for exact parse).
    let mut normalized = String::new();
    if neg {
        normalized.push('-');
    }
    let mut j = i;
    let mut has_digits = false;
    while j < bytes.len() && bytes[j].is_ascii_digit() {
        normalized.push(bytes[j] as char);
        has_digits = true;
        j += 1;
    }
    if !dp.is_empty() && bytes[j..].starts_with(dp) {
        normalized.push('.');
        j += dp.len();
        while j < bytes.len() && bytes[j].is_ascii_digit() {
            normalized.push(bytes[j] as char);
            has_digits = true;
            j += 1;
        }
    }
    if !has_digits {
        return (0.0, 0);
    }

    if j < bytes.len() && (bytes[j] == b'e' || bytes[j] == b'E') {
        let e_pos = j;
        let mut k = j + 1;
        if k < bytes.len() && (bytes[k] == b'+' || bytes[k] == b'-') {
            k += 1;
        }
        let digit_start = k;
        while k < bytes.len() && bytes[k].is_ascii_digit() {
            k += 1;
        }
        if k > digit_start {
            normalized.push_str(&input[e_pos..k]);
            j = k;
        }
    }

    match normalized.parse::<f64>() {
        Ok(v) => (v, j),
        Err(_) => (0.0, 0),
    }
}

// ============================================================================
// C11 `printf` / `snprintf` Formatter & Math Primitives
// ============================================================================

/// Argument passed to [`c_printf`].
#[derive(Debug, Clone)]
pub enum PrintfArg<'a> {
    Int(i64),
    Uint(u64),
    Float(f64),
    Char(char),
    Str(&'a str),
    Ptr(usize),
}

impl<'a> PrintfArg<'a> {
    fn as_i64(&self) -> i64 {
        match *self {
            Self::Int(v) => v,
            Self::Uint(v) => v as i64,
            Self::Char(c) => c as i64,
            Self::Ptr(p) => p as i64,
            Self::Float(f) => f as i64,
            Self::Str(_) => 0,
        }
    }

    fn as_u64(&self) -> u64 {
        match *self {
            Self::Uint(v) => v,
            Self::Int(v) => v as u64,
            Self::Char(c) => c as u64,
            Self::Ptr(p) => p as u64,
            Self::Float(f) => f as u64,
            Self::Str(_) => 0,
        }
    }

    fn as_f64(&self) -> f64 {
        match *self {
            Self::Float(f) => f,
            Self::Int(v) => v as f64,
            Self::Uint(v) => v as f64,
            _ => 0.0,
        }
    }
}

/// Format a C11 `printf` string with flags (`-`, `+`, ` `, `#`, `0`), width,
/// precision, length modifiers, and locale decimal point.
pub fn c_printf(format: &str, args: &[PrintfArg<'_>], locale: &CLocale) -> String {
    let mut out = String::with_capacity(format.len() + 16);
    let chars: Vec<char> = format.chars().collect();
    let mut i = 0;
    let mut arg_idx = 0;

    while i < chars.len() {
        if chars[i] != '%' {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        i += 1;
        if i >= chars.len() {
            break;
        }
        if chars[i] == '%' {
            out.push('%');
            i += 1;
            continue;
        }

        // Flags
        let mut left_align = false;
        let mut plus_sign = false;
        let mut space_sign = false;
        let mut alt_form = false;
        let mut zero_pad = false;
        while i < chars.len() {
            match chars[i] {
                '-' => left_align = true,
                '+' => plus_sign = true,
                ' ' => space_sign = true,
                '#' => alt_form = true,
                '0' => zero_pad = true,
                _ => break,
            }
            i += 1;
        }

        // Width
        let mut width: usize = 0;
        if i < chars.len() && chars[i] == '*' {
            i += 1;
            if let Some(a) = args.get(arg_idx) {
                let w = a.as_i64();
                arg_idx += 1;
                if w < 0 {
                    left_align = true;
                    width = w.unsigned_abs() as usize;
                } else {
                    width = w as usize;
                }
            }
        } else {
            while i < chars.len() && chars[i].is_ascii_digit() {
                width = width * 10 + (chars[i] as usize - '0' as usize);
                i += 1;
            }
        }

        // Precision
        let mut precision: Option<usize> = None;
        if i < chars.len() && chars[i] == '.' {
            i += 1;
            if i < chars.len() && chars[i] == '*' {
                i += 1;
                if let Some(a) = args.get(arg_idx) {
                    let p = a.as_i64();
                    arg_idx += 1;
                    if p >= 0 {
                        precision = Some(p as usize);
                    }
                }
            } else {
                let mut p = 0usize;
                while i < chars.len() && chars[i].is_ascii_digit() {
                    p = p * 10 + (chars[i] as usize - '0' as usize);
                    i += 1;
                }
                precision = Some(p);
            }
        }

        // Length modifiers (hh, h, l, ll, z, j, t, I64, I32)
        if i < chars.len() {
            match chars[i] {
                'h' | 'l' => {
                    let ch = chars[i];
                    i += 1;
                    if i < chars.len() && chars[i] == ch {
                        i += 1;
                    }
                }
                'z' | 'j' | 't' | 'L' => {
                    i += 1;
                }
                'I' => {
                    i += 1;
                    if i + 1 < chars.len()
                        && ((chars[i] == '6' && chars[i + 1] == '4')
                            || (chars[i] == '3' && chars[i + 1] == '2'))
                    {
                        i += 2;
                    }
                }
                _ => {}
            }
        }

        if i >= chars.len() {
            break;
        }
        let spec = chars[i];
        i += 1;

        let arg = args.get(arg_idx);
        arg_idx += 1;

        let (prefix, body) = match spec {
            'd' | 'i' => {
                let v = arg.map_or(0, PrintfArg::as_i64);
                let sign = if v < 0 {
                    "-"
                } else if plus_sign {
                    "+"
                } else if space_sign {
                    " "
                } else {
                    ""
                };
                let mut digits = v.unsigned_abs().to_string();
                if let Some(p) = precision {
                    if p == 0 && v == 0 {
                        digits.clear();
                    } else if digits.len() < p {
                        digits = format!("{}{digits}", "0".repeat(p - digits.len()));
                    }
                }
                (sign.to_string(), digits)
            }
            'u' => {
                let v = arg.map_or(0, PrintfArg::as_u64);
                let mut digits = v.to_string();
                if let Some(p) = precision {
                    if p == 0 && v == 0 {
                        digits.clear();
                    } else if digits.len() < p {
                        digits = format!("{}{digits}", "0".repeat(p - digits.len()));
                    }
                }
                (String::new(), digits)
            }
            'o' => {
                let v = arg.map_or(0, PrintfArg::as_u64);
                let mut digits = format!("{v:o}");
                let pfx = if alt_form && v != 0 { "0" } else { "" };
                if let Some(p) = precision {
                    if p == 0 && v == 0 && !alt_form {
                        digits.clear();
                    } else if digits.len() < p {
                        digits = format!("{}{digits}", "0".repeat(p - digits.len()));
                    }
                }
                (pfx.to_string(), digits)
            }
            'x' | 'X' => {
                let v = arg.map_or(0, PrintfArg::as_u64);
                let mut digits = if spec == 'x' {
                    format!("{v:x}")
                } else {
                    format!("{v:X}")
                };
                let pfx = if alt_form && v != 0 {
                    if spec == 'x' { "0x" } else { "0X" }
                } else {
                    ""
                };
                if let Some(p) = precision {
                    if p == 0 && v == 0 {
                        digits.clear();
                    } else if digits.len() < p {
                        digits = format!("{}{digits}", "0".repeat(p - digits.len()));
                    }
                }
                (pfx.to_string(), digits)
            }
            'p' => {
                let v = arg.map_or(0, PrintfArg::as_u64);
                ("0x".to_string(), format!("{v:016x}"))
            }
            'f' | 'F' | 'e' | 'E' | 'g' | 'G' => {
                let v = arg.map_or(0.0, PrintfArg::as_f64);
                let prec = precision.unwrap_or(6);
                let sign = if v.is_sign_negative() && !v.is_nan() {
                    "-"
                } else if plus_sign {
                    "+"
                } else if space_sign {
                    " "
                } else {
                    ""
                };
                let abs = v.abs();
                let mut s = if abs.is_nan() {
                    if spec.is_ascii_uppercase() {
                        "NAN".to_string()
                    } else {
                        "nan".to_string()
                    }
                } else if abs.is_infinite() {
                    if spec.is_ascii_uppercase() {
                        "INF".to_string()
                    } else {
                        "inf".to_string()
                    }
                } else {
                    match spec {
                        'f' | 'F' => format!("{abs:.prec$}"),
                        'e' => format!("{abs:.prec$e}"),
                        'E' => format!("{abs:.prec$E}"),
                        'g' | 'G' => {
                            let p = prec.max(1);
                            if abs != 0.0 && (abs < 1e-4 || abs >= 10f64.powi(p as i32)) {
                                if spec == 'g' {
                                    format!("{abs:.prec$e}", prec = p - 1)
                                } else {
                                    format!("{abs:.prec$E}", prec = p - 1)
                                }
                            } else {
                                let raw = format!("{abs:.prec$}", prec = p);
                                if raw.contains('.') && !alt_form {
                                    raw.trim_end_matches('0').trim_end_matches('.').to_string()
                                } else {
                                    raw
                                }
                            }
                        }
                        _ => unreachable!(),
                    }
                };
                if locale.lconv.decimal_point != "." {
                    s = s.replace('.', locale.lconv.decimal_point);
                }
                (sign.to_string(), s)
            }
            'c' => {
                let ch = match arg {
                    Some(PrintfArg::Char(c)) => *c,
                    Some(PrintfArg::Int(n)) => char::from_u32(*n as u32).unwrap_or('\0'),
                    Some(PrintfArg::Uint(n)) => char::from_u32(*n as u32).unwrap_or('\0'),
                    _ => '\0',
                };
                (String::new(), ch.to_string())
            }
            's' => {
                let s = match arg {
                    Some(PrintfArg::Str(s)) => *s,
                    _ => "(null)",
                };
                let truncated: String = match precision {
                    Some(p) => s.chars().take(p).collect(),
                    None => s.to_string(),
                };
                (String::new(), truncated)
            }
            other => (String::new(), format!("%{other}")),
        };

        let total_len = prefix.chars().count() + body.chars().count();
        if total_len >= width {
            out.push_str(&prefix);
            out.push_str(&body);
        } else {
            let pad = width - total_len;
            let is_int_spec = matches!(spec, 'd' | 'i' | 'u' | 'o' | 'x' | 'X');
            let use_zero_pad =
                zero_pad && !matches!(spec, 's' | 'c') && !(is_int_spec && precision.is_some());
            if left_align {
                out.push_str(&prefix);
                out.push_str(&body);
                for _ in 0..pad {
                    out.push(' ');
                }
            } else if use_zero_pad {
                out.push_str(&prefix);
                for _ in 0..pad {
                    out.push('0');
                }
                out.push_str(&body);
            } else {
                for _ in 0..pad {
                    out.push(' ');
                }
                out.push_str(&prefix);
                out.push_str(&body);
            }
        }
    }

    out
}

/// C11 `ldexp(x, exp)`: returns `x * 2^exp`.
pub fn c_ldexp(x: f64, exp: i32) -> f64 {
    if x == 0.0 || !x.is_finite() || exp == 0 {
        return x;
    }
    let mut val = x;
    let mut e = exp;
    while e > 1023 {
        val *= f64::from_bits(0x7FE0_0000_0000_0000); // 2^1023
        e -= 1023;
        if val.is_infinite() {
            return val;
        }
    }
    while e < -1022 {
        val *= f64::from_bits(0x0010_0000_0000_0000); // 2^-1022
        e += 1022;
        if val == 0.0 {
            return val;
        }
    }
    let scale = f64::from_bits(((e + 1023) as u64) << 52);
    val * scale
}

/// C11 `frexp(x)` returning `(mantissa in [0.5, 1.0), exp)` such that `x == mantissa * 2^exp`.
pub fn c_frexp(x: f64) -> (f64, i32) {
    if x == 0.0 || !x.is_finite() {
        return (x, 0);
    }
    let mut bits = x.to_bits();
    let mut exp = ((bits >> 52) & 0x7FF) as i32;
    let mut adjust = 0;
    if exp == 0 {
        // Subnormal: normalize by multiplying by 2^54.
        let scaled = x * f64::from_bits((1023 + 54u64) << 52);
        bits = scaled.to_bits();
        exp = ((bits >> 52) & 0x7FF) as i32;
        adjust = -54;
    }
    let out_exp = exp - 1022 + adjust;
    let mant_bits = (bits & 0x800F_FFFF_FFFF_FFFF) | (1022u64 << 52);
    (f64::from_bits(mant_bits), out_exp)
}

/// C11 `modf(x)` returning `(fractional_part, integral_part)`.
pub fn c_modf(x: f64) -> (f64, f64) {
    if !x.is_finite() {
        if x.is_nan() {
            return (x, x);
        }
        return (0.0f64.copysign(x), x);
    }
    let int_part = x.trunc();
    let frac = (x - int_part).copysign(x);
    (frac, int_part)
}

/// C11 `hypot(x, y)` avoiding intermediate overflow.
pub fn c_hypot(x: f64, y: f64) -> f64 {
    x.hypot(y)
}

/// C11 `fma(a, b, c)`.
pub fn c_fma(a: f64, b: f64, c: f64) -> f64 {
    a.mul_add(b, c)
}

// ============================================================================
// `bcryptprimitives.dll`: `ProcessPrng` (ChaCha20 CSPRNG) & `SymCrypt`
// ============================================================================

#[inline]
fn chacha_quarter_round(state: &mut [u32; 16], a: usize, b: usize, c: usize, d: usize) {
    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(16);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(12);

    state[a] = state[a].wrapping_add(state[b]);
    state[d] ^= state[a];
    state[d] = state[d].rotate_left(8);

    state[c] = state[c].wrapping_add(state[d]);
    state[b] ^= state[c];
    state[b] = state[b].rotate_left(7);
}

/// `SymCrypt` RFC 8439 ChaCha20 64-byte block function.
pub fn symcrypt_chacha20_block(key: &[u8; 32], counter: u32, nonce: &[u8; 12]) -> [u8; 64] {
    let mut state = [0u32; 16];
    state[0] = 0x6170_7865; // "expa"
    state[1] = 0x3320_646e; // "nd 3"
    state[2] = 0x7962_2d32; // "2-by"
    state[3] = 0x6b20_6574; // "te k"
    for i in 0..8 {
        state[4 + i] = u32::from_le_bytes([
            key[i * 4],
            key[i * 4 + 1],
            key[i * 4 + 2],
            key[i * 4 + 3],
        ]);
    }
    state[12] = counter;
    state[13] = u32::from_le_bytes([nonce[0], nonce[1], nonce[2], nonce[3]]);
    state[14] = u32::from_le_bytes([nonce[4], nonce[5], nonce[6], nonce[7]]);
    state[15] = u32::from_le_bytes([nonce[8], nonce[9], nonce[10], nonce[11]]);

    let initial = state;
    for _ in 0..10 {
        // Column rounds
        chacha_quarter_round(&mut state, 0, 4, 8, 12);
        chacha_quarter_round(&mut state, 1, 5, 9, 13);
        chacha_quarter_round(&mut state, 2, 6, 10, 14);
        chacha_quarter_round(&mut state, 3, 7, 11, 15);
        // Diagonal rounds
        chacha_quarter_round(&mut state, 0, 5, 10, 15);
        chacha_quarter_round(&mut state, 1, 6, 11, 12);
        chacha_quarter_round(&mut state, 2, 7, 8, 13);
        chacha_quarter_round(&mut state, 3, 4, 9, 14);
    }

    let mut out = [0u8; 64];
    for i in 0..16 {
        let word = state[i].wrapping_add(initial[i]).to_le_bytes();
        out[i * 4..i * 4 + 4].copy_from_slice(&word);
    }
    out
}

/// `SymCrypt` RFC 8439 ChaCha20 XOR stream cipher.
pub fn symcrypt_chacha20_xor(key: &[u8; 32], mut counter: u32, nonce: &[u8; 12], data: &mut [u8]) {
    for chunk in data.chunks_mut(64) {
        let block = symcrypt_chacha20_block(key, counter, nonce);
        for (b, k) in chunk.iter_mut().zip(block.iter()) {
            *b ^= *k;
        }
        counter = counter.wrapping_add(1);
    }
}

const SHA256_K: [u32; 64] = [
    0x428a_2f98, 0x7137_4491, 0xb5c0_fbcf, 0xe9b5_dba5, 0x3956_c25b, 0x59f1_11f1, 0x923f_82a4,
    0xab1c_5ed5, 0xd807_aa98, 0x1283_5b01, 0x2431_85be, 0x550c_7dc3, 0x72be_5d74, 0x80de_b1fe,
    0x9bdc_06a7, 0xc19b_f174, 0xe49b_69c1, 0xefbe_4786, 0x0fc1_9dc6, 0x240c_a1cc, 0x2de9_2c6f,
    0x4a74_84aa, 0x5cb0_a9dc, 0x76f9_88da, 0x983e_5152, 0xa831_c66d, 0xb003_27c8, 0xbf59_7fc7,
    0xc6e0_0bf3, 0xd5a7_9147, 0x06ca_6351, 0x1429_2967, 0x27b7_0a85, 0x2e1b_2138, 0x4d2c_6dfc,
    0x5338_0d13, 0x650a_7354, 0x766a_0abb, 0x81c2_c92e, 0x9272_2c85, 0xa2bf_e8a1, 0xa81a_664b,
    0xc24b_8b70, 0xc76c_51a3, 0xd192_e819, 0xd699_0624, 0xf40e_3585, 0x106a_a070, 0x19a4_c116,
    0x1e37_6c08, 0x2748_774c, 0x34b0_bcb5, 0x391c_0cb3, 0x4ed8_aa4a, 0x5b9c_ca4f, 0x682e_6ff3,
    0x748f_82ee, 0x78a5_636f, 0x84c8_7814, 0x8cc7_0208, 0x90be_fffa, 0xa450_6ceb, 0xbef9_a3f7,
    0xc671_78f2,
];

/// `SymCryptSha256` (FIPS 180-4 SHA-256).
pub fn symcrypt_sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09_e667,
        0xbb67_ae85,
        0x3c6e_f372,
        0xa54f_f53a,
        0x510e_527f,
        0x9b05_688c,
        0x1f83_d9ab,
        0x5be0_cd19,
    ];

    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut padded = Vec::with_capacity(((data.len() + 9 + 63) / 64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() % 64) != 56 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut w = [0u32; 64];
    for block in padded.chunks_exact(64) {
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                block[i * 4],
                block[i * 4 + 1],
                block[i * 4 + 2],
                block[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }

        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = [0u8; 32];
    for i in 0..8 {
        out[i * 4..i * 4 + 4].copy_from_slice(&h[i].to_be_bytes());
    }
    out
}

/// `SymCryptHmacSha256` (RFC 2104 / RFC 4231).
pub fn symcrypt_hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k_block = [0u8; 64];
    if key.len() > 64 {
        let digest = symcrypt_sha256(key);
        k_block[..32].copy_from_slice(&digest);
    } else {
        k_block[..key.len()].copy_from_slice(key);
    }

    let mut ipad = Vec::with_capacity(64 + data.len());
    for b in k_block {
        ipad.push(b ^ 0x36);
    }
    ipad.extend_from_slice(data);
    let inner = symcrypt_sha256(&ipad);

    let mut opad = [0u8; 64 + 32];
    for i in 0..64 {
        opad[i] = k_block[i] ^ 0x5c;
    }
    opad[64..].copy_from_slice(&inner);
    symcrypt_sha256(&opad)
}

/// `SymCryptHkdf` with SHA-256 (RFC 5869 Extract + Expand).
pub fn symcrypt_hkdf_sha256(salt: &[u8], ikm: &[u8], info: &[u8], okm: &mut [u8]) {
    let zero_salt = [0u8; 32];
    let effective_salt = if salt.is_empty() { &zero_salt[..] } else { salt };
    let prk = symcrypt_hmac_sha256(effective_salt, ikm);

    let mut prev = [0u8; 32];
    let mut has_prev = false;
    let mut counter: u8 = 1;
    let mut offset = 0;

    while offset < okm.len() {
        let mut msg = Vec::with_capacity(32 + info.len() + 1);
        if has_prev {
            msg.extend_from_slice(&prev);
        }
        msg.extend_from_slice(info);
        msg.push(counter);
        prev = symcrypt_hmac_sha256(&prk, &msg);
        has_prev = true;

        let take = (okm.len() - offset).min(32);
        okm[offset..offset + take].copy_from_slice(&prev[..take]);
        offset += take;
        counter = counter.wrapping_add(1);
    }
}

/// `SymCryptWipe`: zero a sensitive buffer using volatile writes so the compiler
/// cannot elide the wipe.
pub fn symcrypt_wipe(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        // SAFETY: `b` is a valid, aligned mutable reference to a `u8`.
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
}

/// `SymCryptEqual`: constant-time byte slice comparison.
pub fn symcrypt_equal(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

/// `bcryptprimitives.dll` `ProcessPrng` fast ChaCha20 CSPRNG with fast-key-erasure
/// (backtracking resistance after every request).
#[derive(Clone)]
pub struct ProcessPrng {
    key: [u8; 32],
    nonce: [u8; 12],
    counter: u32,
}

impl Drop for ProcessPrng {
    fn drop(&mut self) {
        symcrypt_wipe(&mut self.key);
        symcrypt_wipe(&mut self.nonce);
    }
}

impl ProcessPrng {
    /// Create a new `ProcessPrng` from a 256-bit seed.
    pub fn new(seed: [u8; 32]) -> Self {
        Self {
            key: seed,
            nonce: [0u8; 12],
            counter: 0,
        }
    }

    /// Create a `ProcessPrng` by hashing arbitrary entropy bytes via `SymCryptSha256`.
    pub fn from_entropy(entropy: &[u8]) -> Self {
        Self::new(symcrypt_sha256(entropy))
    }

    /// Mix additional entropy into the CSPRNG state.
    pub fn reseed(&mut self, entropy: &[u8]) {
        let mut material = Vec::with_capacity(32 + entropy.len());
        material.extend_from_slice(&self.key);
        material.extend_from_slice(entropy);
        self.key = symcrypt_sha256(&material);
        self.counter = 0;
        symcrypt_wipe(&mut material);
    }

    /// Equivalent to `bcryptprimitives!ProcessPrng(pbData, cbData)`.
    ///
    /// Fills `dest` with ChaCha20 keystream bytes and immediately ratchets
    /// the internal key for backtracking resistance.
    pub fn process_prng(&mut self, dest: &mut [u8]) {
        // First block yields a fresh next-key (first 32 bytes) and 32 bytes of output.
        let mut block = symcrypt_chacha20_block(&self.key, self.counter, &self.nonce);
        self.counter = self.counter.wrapping_add(1);
        let mut next_key = [0u8; 32];
        next_key.copy_from_slice(&block[..32]);

        let first_take = dest.len().min(32);
        dest[..first_take].copy_from_slice(&block[32..32 + first_take]);

        let mut offset = first_take;
        while offset < dest.len() {
            block = symcrypt_chacha20_block(&self.key, self.counter, &self.nonce);
            self.counter = self.counter.wrapping_add(1);
            let take = (dest.len() - offset).min(64);
            dest[offset..offset + take].copy_from_slice(&block[..take]);
            offset += take;
        }

        // Ratchet key so previous outputs cannot be reconstructed from current state.
        self.key = next_key;
        self.counter = 0;
        // Increment 96-bit nonce.
        for b in &mut self.nonce {
            *b = b.wrapping_add(1);
            if *b != 0 {
                break;
            }
        }
        symcrypt_wipe(&mut block);
        symcrypt_wipe(&mut next_key);
    }

    pub fn next_u32(&mut self) -> u32 {
        let mut buf = [0u8; 4];
        self.process_prng(&mut buf);
        u32::from_le_bytes(buf)
    }

    pub fn next_u64(&mut self) -> u64 {
        let mut buf = [0u8; 8];
        self.process_prng(&mut buf);
        u64::from_le_bytes(buf)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calendar_gmtime_mktime_and_strftime_locales() {
        // 2024-02-29 14:35:09 UTC (leap day, Thursday).
        let mut tm = Tm {
            tm_year: 124,
            tm_mon: 1,
            tm_mday: 29,
            tm_hour: 14,
            tm_min: 35,
            tm_sec: 9,
            ..Default::default()
        };
        let ts = timegm(&mut tm);
        assert_eq!(ts, 1_709_217_309);
        assert_eq!(tm.tm_wday, 4); // Thursday
        assert_eq!(tm.tm_yday, 59); // 31 + 29 - 1

        let rt = gmtime(ts);
        assert_eq!(rt, tm);

        assert_eq!(
            strftime("%Y-%m-%d %H:%M:%S %A %B %V", &rt, &LOCALE_C),
            "2024-02-29 14:35:09 Thursday February 09"
        );
        assert_eq!(
            strftime("%A, %d. %B %Y", &rt, &LOCALE_DE_DE),
            "Donnerstag, 29. Februar 2024"
        );
        assert_eq!(
            strftime("%A %d %B %Y", &rt, &LOCALE_FR_FR),
            "jeudi 29 f\u{00E9}vrier 2024"
        );
        assert_eq!(
            strftime("%Y/%m/%d (%a) %p", &rt, &LOCALE_JA_JP),
            "2024/02/29 (\u{6728}) \u{5348}\u{5F8C}"
        );

        // mktime normalization: 2024-02-30 -> 2024-03-01 with UTC-5 (-18000s).
        let mut norm = Tm {
            tm_year: 124,
            tm_mon: 1,
            tm_mday: 30,
            tm_hour: 10,
            tm_min: 0,
            tm_sec: 0,
            ..Default::default()
        };
        let utc = mktime(&mut norm, -18000);
        assert_eq!(norm.tm_mon, 2);
        assert_eq!(norm.tm_mday, 1);
        assert_eq!(gmtime(utc).tm_hour, 15);
    }

    #[test]
    fn strtod_strtoll_and_printf() {
        assert_eq!(strtod("  -123.45e2xyz"), (-12345.0, 11));
        assert_eq!(strtod("0x1.8p+1"), (3.0, 8));
        assert!(strtod("Infinity").0.is_infinite());
        assert!(strtod("NaN(123)").0.is_nan());

        // German locale uses comma as decimal separator.
        let de = lookup_locale("de_DE.UTF-8").unwrap();
        assert_eq!(strtod_l("3,14159", de), (3.14159, 7));

        assert_eq!(strtoll("  -0x1f!", 0), (-31, 7, false));
        assert_eq!(strtoll("077", 0), (63, 3, false));
        assert_eq!(
            strtoll("999999999999999999999999999", 10),
            (i64::MAX, 27, true)
        );
        assert_eq!(strtoull("0xFF", 16), (255, 4, false));

        let formatted = c_printf(
            "%08x %-6s %+06.2f%%",
            &[
                PrintfArg::Uint(0x2a),
                PrintfArg::Str("ok"),
                PrintfArg::Float(3.5),
            ],
            de,
        );
        assert_eq!(formatted, "0000002a ok     +03,50%");
    }

    #[test]
    fn symcrypt_rfc8439_chacha20_sha256_hmac_and_process_prng() {
        // RFC 8439 Section 2.3.2 test vector.
        let mut key = [0u8; 32];
        for (i, b) in key.iter_mut().enumerate() {
            *b = i as u8;
        }
        let nonce = [
            0x00, 0x00, 0x00, 0x09, 0x00, 0x00, 0x00, 0x4a, 0x00, 0x00, 0x00, 0x00,
        ];
        let block = symcrypt_chacha20_block(&key, 1, &nonce);
        let first_word = u32::from_le_bytes([block[0], block[1], block[2], block[3]]);
        assert_eq!(first_word, 0xe4e7_f110);

        // FIPS 180-4 SHA-256("abc").
        let digest = symcrypt_sha256(b"abc");
        let hex: String = digest.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        // RFC 4231 Test Case 2: HMAC-SHA256("Jefe", "what do ya want for nothing?").
        let mac = symcrypt_hmac_sha256(b"Jefe", b"what do ya want for nothing?");
        let mac_hex: String = mac.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            mac_hex,
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );

        // ProcessPrng produces distinct non-zero blocks and ratchets state.
        let mut prng = ProcessPrng::from_entropy(b"vibeos-prng-test-seed");
        let mut a = [0u8; 48];
        let mut b = [0u8; 48];
        prng.process_prng(&mut a);
        prng.process_prng(&mut b);
        assert!(!symcrypt_equal(&a, &b));
        assert!(a.iter().any(|&x| x != 0));
    }
}
