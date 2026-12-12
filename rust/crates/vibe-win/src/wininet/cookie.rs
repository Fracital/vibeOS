//! RFC 6265 HTTP Cookie Jar (`InternetSetCookie` / `InternetGetCookie`) and
//! LRU / ETag / `Cache-Control` HTTP response cache (`HttpCache` / `UrlCacheEntry`).
//!
//! All time-dependent operations accept an explicit `now_secs: u64` (Unix epoch
//! seconds) so the implementation is deterministic and works on `wasm32-unknown-unknown`.

use std::collections::BTreeMap;

use super::url::internet_crack_url;
use super::{INTERNET_COOKIE_HTTPONLY, InternetScheme, WinInetError, WinInetResult};

// ---------------------------------------------------------------------------
// HTTP-date parser (RFC 7231 IMF-fixdate, RFC 850, and asctime)
// ---------------------------------------------------------------------------

fn parse_month(s: &str) -> Option<u32> {
    match s.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

/// Howard Hinnant's civil-to-days algorithm (days since 1970-01-01).
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + (day as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + (doe as i64) - 719_468
}

fn parse_hms(s: &str) -> Option<(u32, u32, u32)> {
    let mut parts = s.split(':');
    let h = parts.next()?.parse::<u32>().ok()?;
    let m = parts.next()?.parse::<u32>().ok()?;
    let sec = parts.next()?.parse::<u32>().ok()?;
    if parts.next().is_some() || h > 23 || m > 59 || sec > 60 {
        return None;
    }
    Some((h, m, sec.min(59)))
}

/// Parse an HTTP-date string (IMF-fixdate, RFC 850, or asctime) into Unix epoch seconds.
pub fn parse_http_date(input: &str) -> Option<u64> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Strip optional weekday prefix ("Sun, " or "Sunday, " or "Sun ")
    let body = match trimmed.find(',') {
        Some(idx) => trimmed[idx + 1..].trim(),
        None => trimmed,
    };

    let tokens: Vec<&str> = body.split_whitespace().collect();
    let (year, month, day, hms) = if tokens.len() >= 4 && tokens[0].chars().all(|c| c.is_ascii_digit()) {
        // IMF-fixdate: "06 Nov 1994 08:49:37 GMT"
        let d = tokens[0].parse::<u32>().ok()?;
        let m = parse_month(tokens[1])?;
        let mut y = tokens[2].parse::<i64>().ok()?;
        if y < 70 {
            y += 2000;
        } else if y < 100 {
            y += 1900;
        }
        (y, m, d, tokens[3])
    } else if tokens.len() >= 2 && tokens[0].contains('-') {
        // RFC 850: "06-Nov-94 08:49:37 GMT"
        let dparts: Vec<&str> = tokens[0].split('-').collect();
        if dparts.len() != 3 {
            return None;
        }
        let d = dparts[0].parse::<u32>().ok()?;
        let m = parse_month(dparts[1])?;
        let mut y = dparts[2].parse::<i64>().ok()?;
        if y < 70 {
            y += 2000;
        } else if y < 100 {
            y += 1900;
        }
        (y, m, d, tokens[1])
    } else if tokens.len() >= 5 {
        // asctime: "Sun Nov  6 08:49:37 1994"
        let m = parse_month(tokens[1])?;
        let d = tokens[2].parse::<u32>().ok()?;
        let y = tokens[4].parse::<i64>().ok()?;
        (y, m, d, tokens[3])
    } else {
        return None;
    };

    if !(1..=31).contains(&day) || year < 1970 {
        return None;
    }
    let (h, min, sec) = parse_hms(hms)?;
    let days = days_from_civil(year, month, day);
    if days < 0 {
        return None;
    }
    Some((days as u64) * 86_400 + (h as u64) * 3_600 + (min as u64) * 60 + (sec as u64))
}

// ---------------------------------------------------------------------------
// RFC 6265 Cookie Jar
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SameSite {
    None,
    #[default]
    Lax,
    Strict,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub host_only: bool,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: SameSite,
    /// Expiration timestamp in Unix epoch seconds. `None` denotes a session cookie.
    pub expires: Option<u64>,
    pub created_at: u64,
    pub last_accessed: u64,
}

impl Cookie {
    pub const fn is_expired(&self, now_secs: u64) -> bool {
        match self.expires {
            Some(exp) => now_secs >= exp,
            None => false,
        }
    }
}

fn is_ip_address(host: &str) -> bool {
    if host.contains(':') {
        return true;
    }
    let parts: Vec<&str> = host.split('.').collect();
    parts.len() == 4 && parts.iter().all(|p| p.parse::<u8>().is_ok())
}

/// RFC 6265 section 5.1.3 domain matching.
pub fn domain_matches(request_host: &str, cookie_domain: &str, host_only: bool) -> bool {
    let req = request_host.to_ascii_lowercase();
    let dom = cookie_domain.trim_start_matches('.').to_ascii_lowercase();
    if req == dom {
        return true;
    }
    if host_only || dom.is_empty() || is_ip_address(&req) {
        return false;
    }
    req.len() > dom.len()
        && req.ends_with(&dom)
        && req.as_bytes()[req.len() - dom.len() - 1] == b'.'
}

/// RFC 6265 section 5.1.4 default path computation.
pub fn default_cookie_path(request_path: &str) -> String {
    if request_path.is_empty() || !request_path.starts_with('/') {
        return "/".to_string();
    }
    match request_path.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(idx) => request_path[..idx].to_string(),
    }
}

/// RFC 6265 section 5.1.4 path matching.
pub fn path_matches(request_path: &str, cookie_path: &str) -> bool {
    let req = if request_path.is_empty() { "/" } else { request_path };
    let cp = if cookie_path.is_empty() { "/" } else { cookie_path };
    if req == cp {
        return true;
    }
    if let Some(rest) = req.strip_prefix(cp) {
        return cp.ends_with('/') || rest.starts_with('/');
    }
    false
}

/// Parse a `Set-Cookie` header value in the context of `request_host`, `request_path`, and `now_secs`.
pub fn parse_set_cookie(
    header: &str,
    request_host: &str,
    request_path: &str,
    now_secs: u64,
) -> WinInetResult<Cookie> {
    let mut parts = header.split(';');
    let first = parts
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| WinInetError::InvalidHeader("empty Set-Cookie header".to_string()))?;

    let (name, value) = match first.find('=') {
        Some(idx) => (first[..idx].trim(), first[idx + 1..].trim()),
        None => {
            return Err(WinInetError::InvalidHeader(
                "Set-Cookie missing '=' separator".to_string(),
            ));
        }
    };

    if name.is_empty() {
        return Err(WinInetError::InvalidHeader(
            "Set-Cookie has empty cookie name".to_string(),
        ));
    }

    let req_host_lower = request_host.to_ascii_lowercase();
    let mut domain = req_host_lower.clone();
    let mut host_only = true;
    let mut path = default_cookie_path(request_path);
    let mut secure = false;
    let mut http_only = false;
    let mut same_site = SameSite::Lax;
    let mut expires_from_attr: Option<u64> = None;
    let mut max_age_expires: Option<u64> = None;

    for raw_attr in parts {
        let attr = raw_attr.trim();
        if attr.is_empty() {
            continue;
        }
        let (k, v) = match attr.find('=') {
            Some(idx) => (attr[..idx].trim(), Some(attr[idx + 1..].trim())),
            None => (attr, None),
        };
        match k.to_ascii_lowercase().as_str() {
            "domain" => {
                if let Some(val) = v {
                    let cleaned = val.trim_start_matches('.').to_ascii_lowercase();
                    if !cleaned.is_empty() {
                        if !domain_matches(&req_host_lower, &cleaned, false) {
                            return Err(WinInetError::InvalidHeader(format!(
                                "cookie domain '{cleaned}' does not match request host '{req_host_lower}'"
                            )));
                        }
                        domain = cleaned;
                        host_only = false;
                    }
                }
            }
            "path" => {
                if let Some(val) = v {
                    if val.starts_with('/') {
                        path = val.to_string();
                    }
                }
            }
            "max-age" => {
                if let Some(val) = v {
                    if let Ok(secs) = val.parse::<i64>() {
                        if secs <= 0 {
                            max_age_expires = Some(0);
                        } else {
                            max_age_expires = Some(now_secs.saturating_add(secs as u64));
                        }
                    }
                }
            }
            "expires" => {
                if let Some(val) = v {
                    if let Some(ts) = parse_http_date(val) {
                        expires_from_attr = Some(ts);
                    }
                }
            }
            "secure" => secure = true,
            "httponly" => http_only = true,
            "samesite" => {
                if let Some(val) = v {
                    same_site = match val.to_ascii_lowercase().as_str() {
                        "strict" => SameSite::Strict,
                        "none" => SameSite::None,
                        _ => SameSite::Lax,
                    };
                }
            }
            _ => {}
        }
    }

    // RFC 6265: Max-Age takes precedence over Expires
    let expires = max_age_expires.or(expires_from_attr);

    Ok(Cookie {
        name: name.to_string(),
        value: value.to_string(),
        domain,
        host_only,
        path,
        secure,
        http_only,
        same_site,
        expires,
        created_at: now_secs,
        last_accessed: now_secs,
    })
}

/// RFC 6265 Cookie Jar backing `InternetSetCookie` and `InternetGetCookie`.
#[derive(Debug, Clone, Default)]
pub struct CookieJar {
    cookies: Vec<Cookie>,
}

impl CookieJar {
    pub fn new() -> Self {
        Self {
            cookies: Vec::new(),
        }
    }

    pub fn len(&self) -> usize {
        self.cookies.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cookies.is_empty()
    }

    /// Store a cookie for `url` (`InternetSetCookie`).
    /// When `cookie_name` is `Some(name)`, `cookie_data` is treated as `"value[; attrs...]"`
    /// unless it already begins with `"name="`.
    pub fn internet_set_cookie(
        &mut self,
        url: &str,
        cookie_name: Option<&str>,
        cookie_data: &str,
        now_secs: u64,
    ) -> WinInetResult<()> {
        self.internet_set_cookie_ex(url, cookie_name, cookie_data, 0, now_secs)
    }

    /// Store a cookie with WinINet cookie flags (`INTERNET_COOKIE_HTTPONLY`).
    pub fn internet_set_cookie_ex(
        &mut self,
        url: &str,
        cookie_name: Option<&str>,
        cookie_data: &str,
        flags: u32,
        now_secs: u64,
    ) -> WinInetResult<()> {
        let parts = internet_crack_url(url, 0)?;
        let header = match cookie_name {
            Some(name) if !name.is_empty() => {
                let first_seg = cookie_data.split(';').next().unwrap_or("");
                if first_seg.contains('=') {
                    cookie_data.to_string()
                } else {
                    format!("{name}={cookie_data}")
                }
            }
            _ => cookie_data.to_string(),
        };

        let cookie = parse_set_cookie(&header, &parts.host, &parts.path, now_secs)?;
        if cookie.http_only && (flags & INTERNET_COOKIE_HTTPONLY) == 0 {
            // Still allow HTTP responses (callers pass INTERNET_COOKIE_HTTPONLY);
            // reject script-level writes attempting to set HttpOnly without the flag.
            return Err(WinInetError::InvalidParameter(
                "HttpOnly cookie requires INTERNET_COOKIE_HTTPONLY".to_string(),
            ));
        }

        self.insert_cookie(cookie, now_secs);
        Ok(())
    }

    /// Insert an already-parsed `Cookie` (e.g. from an HTTP `Set-Cookie` response header).
    pub fn insert_cookie(&mut self, mut cookie: Cookie, now_secs: u64) {
        if let Some(pos) = self.cookies.iter().position(|c| {
            c.name == cookie.name && c.domain == cookie.domain && c.path == cookie.path
        }) {
            if cookie.is_expired(now_secs) {
                self.cookies.remove(pos);
                return;
            }
            cookie.created_at = self.cookies[pos].created_at;
            self.cookies[pos] = cookie;
        } else if !cookie.is_expired(now_secs) {
            self.cookies.push(cookie);
        }
    }

    /// Retrieve matching cookies for `url` formatted as `"k1=v1; k2=v2"` (`InternetGetCookie`).
    pub fn internet_get_cookie(
        &mut self,
        url: &str,
        include_http_only: bool,
        now_secs: u64,
    ) -> WinInetResult<String> {
        let parts = internet_crack_url(url, 0)?;
        let is_secure = matches!(parts.scheme_id, InternetScheme::Https);

        self.purge_expired(now_secs);

        let mut matched_indices: Vec<usize> = Vec::new();
        for (idx, c) in self.cookies.iter().enumerate() {
            if !include_http_only && c.http_only {
                continue;
            }
            if c.secure && !is_secure {
                continue;
            }
            if !domain_matches(&parts.host, &c.domain, c.host_only) {
                continue;
            }
            if !path_matches(&parts.path, &c.path) {
                continue;
            }
            matched_indices.push(idx);
        }

        // RFC 6265 section 5.4: longer paths first, then earlier creation times
        matched_indices.sort_by(|&a, &b| {
            let ca = &self.cookies[a];
            let cb = &self.cookies[b];
            cb.path
                .len()
                .cmp(&ca.path.len())
                .then_with(|| ca.created_at.cmp(&cb.created_at))
        });

        let mut pairs = Vec::with_capacity(matched_indices.len());
        for idx in matched_indices {
            self.cookies[idx].last_accessed = now_secs;
            let c = &self.cookies[idx];
            pairs.push(format!("{}={}", c.name, c.value));
        }

        if pairs.is_empty() {
            return Err(WinInetError::NoMoreItems);
        }
        Ok(pairs.join("; "))
    }

    pub fn purge_expired(&mut self, now_secs: u64) {
        self.cookies.retain(|c| !c.is_expired(now_secs));
    }

    pub fn clear_session_cookies(&mut self) {
        self.cookies.retain(|c| c.expires.is_some());
    }

    pub fn clear(&mut self) {
        self.cookies.clear();
    }
}

// ---------------------------------------------------------------------------
// HTTP Cache (UrlCacheEntry + LRU / ETag / Cache-Control)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct CacheControl {
    pub max_age: Option<u64>,
    pub no_cache: bool,
    pub no_store: bool,
    pub must_revalidate: bool,
    pub public: bool,
    pub private: bool,
    pub immutable: bool,
}

impl CacheControl {
    pub fn parse(header: &str) -> Self {
        let mut cc = Self::default();
        for directive in header.split(',') {
            let d = directive.trim();
            if d.is_empty() {
                continue;
            }
            let (k, v) = match d.find('=') {
                Some(idx) => (d[..idx].trim(), Some(d[idx + 1..].trim().trim_matches('"'))),
                None => (d, None),
            };
            match k.to_ascii_lowercase().as_str() {
                "max-age" => {
                    if let Some(val) = v {
                        if let Ok(secs) = val.parse::<u64>() {
                            cc.max_age = Some(secs);
                        }
                    }
                }
                "no-cache" => cc.no_cache = true,
                "no-store" => cc.no_store = true,
                "must-revalidate" => cc.must_revalidate = true,
                "public" => cc.public = true,
                "private" => cc.private = true,
                "immutable" => cc.immutable = true,
                _ => {}
            }
        }
        cc
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UrlCacheEntry {
    pub url: String,
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub cache_control: CacheControl,
    pub stored_at: u64,
    pub expires_at: Option<u64>,
    pub last_used: u64,
    pub hit_count: u64,
}

impl UrlCacheEntry {
    pub fn is_fresh(&self, now_secs: u64) -> bool {
        if self.cache_control.no_cache {
            return false;
        }
        match self.expires_at {
            Some(exp) => now_secs < exp,
            None => false,
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub enum CacheLookup<'a> {
    Fresh(&'a UrlCacheEntry),
    StaleNeedsRevalidation {
        etag: Option<String>,
        last_modified: Option<String>,
        entry: &'a UrlCacheEntry,
    },
    Miss,
}

/// Bounded LRU HTTP response cache with `Cache-Control`, `ETag`, and `Last-Modified` support.
#[derive(Debug, Clone)]
pub struct HttpCache {
    entries: BTreeMap<String, UrlCacheEntry>,
    max_entries: usize,
    max_bytes: usize,
    total_bytes: usize,
    lru_tick: u64,
}

impl Default for HttpCache {
    fn default() -> Self {
        Self::new(256, 16 * 1024 * 1024)
    }
}

impl HttpCache {
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            entries: BTreeMap::new(),
            max_entries: max_entries.max(1),
            max_bytes: max_bytes.max(1024),
            total_bytes: 0,
            lru_tick: 0,
        }
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    fn next_tick(&mut self) -> u64 {
        self.lru_tick = self.lru_tick.wrapping_add(1);
        self.lru_tick
    }

    fn find_header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
        headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// Store an HTTP response in the cache. Returns `false` if the response is not cacheable
    /// (for example `Cache-Control: no-store` or body larger than `max_bytes`).
    pub fn store(
        &mut self,
        url: &str,
        status: u16,
        status_text: &str,
        headers: &[(String, String)],
        body: Vec<u8>,
        now_secs: u64,
    ) -> bool {
        // Only cache standard cacheable status codes
        if !matches!(status, 200 | 203 | 204 | 206 | 300 | 301 | 404 | 410) {
            return false;
        }
        let cc = Self::find_header(headers, "cache-control")
            .map(CacheControl::parse)
            .unwrap_or_default();
        if cc.no_store || body.len() > self.max_bytes {
            return false;
        }

        let etag = Self::find_header(headers, "etag").map(|s| s.to_string());
        let last_modified = Self::find_header(headers, "last-modified").map(|s| s.to_string());

        let expires_at = if let Some(ma) = cc.max_age {
            Some(now_secs.saturating_add(ma))
        } else {
            Self::find_header(headers, "expires").and_then(parse_http_date)
        };

        // Remove old entry if replacing
        if let Some(old) = self.entries.remove(url) {
            self.total_bytes = self.total_bytes.saturating_sub(old.body.len());
        }

        // Evict LRU entries until within limits
        while self.entries.len() >= self.max_entries
            || self.total_bytes.saturating_add(body.len()) > self.max_bytes
        {
            let Some(victim_key) = self
                .entries
                .iter()
                .min_by_key(|(_, e)| e.last_used)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(removed) = self.entries.remove(&victim_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.body.len());
            }
        }

        let tick = self.next_tick();
        self.total_bytes += body.len();
        self.entries.insert(
            url.to_string(),
            UrlCacheEntry {
                url: url.to_string(),
                status,
                status_text: status_text.to_string(),
                headers: headers.to_vec(),
                body,
                etag,
                last_modified,
                cache_control: cc,
                stored_at: now_secs,
                expires_at,
                last_used: tick,
                hit_count: 0,
            },
        );
        true
    }

    /// Look up `url` in the cache at `now_secs`.
    pub fn lookup(&mut self, url: &str, now_secs: u64) -> CacheLookup<'_> {
        let tick = self.next_tick();
        if let Some(entry) = self.entries.get_mut(url) {
            entry.last_used = tick;
            entry.hit_count += 1;
        } else {
            return CacheLookup::Miss;
        }

        let entry = self.entries.get(url).unwrap();
        if entry.is_fresh(now_secs) {
            CacheLookup::Fresh(entry)
        } else if entry.etag.is_some() || entry.last_modified.is_some() {
            CacheLookup::StaleNeedsRevalidation {
                etag: entry.etag.clone(),
                last_modified: entry.last_modified.clone(),
                entry,
            }
        } else {
            CacheLookup::Miss
        }
    }

    /// Update freshness metadata for an entry after a `304 Not Modified` response.
    pub fn revalidate_304(
        &mut self,
        url: &str,
        new_headers: &[(String, String)],
        now_secs: u64,
    ) -> bool {
        let tick = self.next_tick();
        let Some(entry) = self.entries.get_mut(url) else {
            return false;
        };
        if let Some(cc_str) = Self::find_header(new_headers, "cache-control") {
            entry.cache_control = CacheControl::parse(cc_str);
        }
        if let Some(et) = Self::find_header(new_headers, "etag") {
            entry.etag = Some(et.to_string());
        }
        if let Some(lm) = Self::find_header(new_headers, "last-modified") {
            entry.last_modified = Some(lm.to_string());
        }
        entry.expires_at = if let Some(ma) = entry.cache_control.max_age {
            Some(now_secs.saturating_add(ma))
        } else {
            Self::find_header(new_headers, "expires")
                .and_then(parse_http_date)
                .or(entry.expires_at)
        };
        entry.stored_at = now_secs;
        entry.last_used = tick;
        true
    }

    pub fn delete(&mut self, url: &str) -> bool {
        if let Some(old) = self.entries.remove(url) {
            self.total_bytes = self.total_bytes.saturating_sub(old.body.len());
            true
        } else {
            false
        }
    }

    pub fn clear(&mut self) {
        self.entries.clear();
        self.total_bytes = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_date_parsing_formats() {
        let imf = parse_http_date("Sun, 06 Nov 1994 08:49:37 GMT").unwrap();
        let rfc850 = parse_http_date("Sunday, 06-Nov-94 08:49:37 GMT").unwrap();
        let asctime = parse_http_date("Sun Nov  6 08:49:37 1994").unwrap();
        assert_eq!(imf, 784_111_777);
        assert_eq!(rfc850, imf);
        assert_eq!(asctime, imf);
    }

    #[test]
    fn cookie_domain_and_path_matching() {
        assert!(domain_matches("app.example.com", "example.com", false));
        assert!(domain_matches("example.com", "example.com", true));
        assert!(!domain_matches("app.example.com", "example.com", true));
        assert!(!domain_matches("badexample.com", "example.com", false));
        assert!(!domain_matches("127.0.0.1", "0.1", false));

        assert!(path_matches("/api/v1/users", "/api"));
        assert!(path_matches("/api", "/api"));
        assert!(!path_matches("/apiv2", "/api"));
        assert!(path_matches("/anything", "/"));
    }

    #[test]
    fn cookie_jar_set_get_secure_httponly_and_expiry() {
        let mut jar = CookieJar::new();
        let t0 = 1_700_000_000;

        jar.internet_set_cookie_ex(
            "https://sub.example.com/app/index.html",
            None,
            "sid=abc123; Domain=example.com; Path=/; Secure; HttpOnly; Max-Age=60",
            INTERNET_COOKIE_HTTPONLY,
            t0,
        )
        .unwrap();

        jar.internet_set_cookie(
            "https://sub.example.com/app/index.html",
            Some("theme"),
            "dark; Path=/app",
            t0,
        )
        .unwrap();

        // HTTPS with HttpOnly included gets both, longest path (/app) first
        let hdr = jar
            .internet_get_cookie("https://sub.example.com/app/page", true, t0 + 10)
            .unwrap();
        assert_eq!(hdr, "theme=dark; sid=abc123");

        // Script-level get excludes HttpOnly
        let script_hdr = jar
            .internet_get_cookie("https://sub.example.com/app/page", false, t0 + 10)
            .unwrap();
        assert_eq!(script_hdr, "theme=dark");

        // Plain HTTP excludes Secure cookie
        let http_hdr = jar
            .internet_get_cookie("http://sub.example.com/app/page", true, t0 + 10)
            .unwrap();
        assert_eq!(http_hdr, "theme=dark");

        // After Max-Age expires, sid is purged
        let after_exp = jar
            .internet_get_cookie("https://sub.example.com/app/page", true, t0 + 61)
            .unwrap();
        assert_eq!(after_exp, "theme=dark");
    }

    #[test]
    fn http_cache_fresh_stale_etag_and_lru_eviction() {
        let mut cache = HttpCache::new(2, 1024);
        let t0 = 1_700_000_000;

        assert!(cache.store(
            "https://example.com/a",
            200,
            "OK",
            &[
                ("Cache-Control".into(), "public, max-age=30".into()),
                ("ETag".into(), "\"v1\"".into()),
            ],
            b"alpha".to_vec(),
            t0,
        ));

        // Fresh at t0 + 10
        match cache.lookup("https://example.com/a", t0 + 10) {
            CacheLookup::Fresh(e) => assert_eq!(e.body, b"alpha"),
            other => panic!("expected Fresh, got {other:?}"),
        }

        // Stale at t0 + 40 -> needs revalidation with ETag
        match cache.lookup("https://example.com/a", t0 + 40) {
            CacheLookup::StaleNeedsRevalidation { etag, .. } => {
                assert_eq!(etag.as_deref(), Some("\"v1\""));
            }
            other => panic!("expected StaleNeedsRevalidation, got {other:?}"),
        }

        // Revalidate via 304
        assert!(cache.revalidate_304(
            "https://example.com/a",
            &[("Cache-Control".into(), "max-age=120".into())],
            t0 + 40,
        ));
        assert!(matches!(
            cache.lookup("https://example.com/a", t0 + 100),
            CacheLookup::Fresh(_)
        ));

        // no-store is rejected
        assert!(!cache.store(
            "https://example.com/secret",
            200,
            "OK",
            &[("Cache-Control".into(), "no-store".into())],
            b"nope".to_vec(),
            t0,
        ));

        // LRU eviction: add /b and /c with max_entries=2; /a was touched, so /b is evicted when /a is touched again
        assert!(cache.store("https://example.com/b", 200, "OK", &[], b"beta".to_vec(), t0));
        let _ = cache.lookup("https://example.com/a", t0 + 101);
        assert!(cache.store("https://example.com/c", 200, "OK", &[], b"gamma".to_vec(), t0));
        assert_eq!(cache.len(), 2);
        assert!(matches!(cache.lookup("https://example.com/b", t0), CacheLookup::Miss));
        assert!(matches!(cache.lookup("https://example.com/a", t0 + 102), CacheLookup::Fresh(_)));
    }
}
