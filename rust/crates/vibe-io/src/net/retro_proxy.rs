//! RetroProxy HTTP/1.0 and HTTP/1.1 request parser, response rewriter, and legacy browser
//! compatibility layer (parity with `src/dos/retroProxy.ts` and `src/dos/guestHttpProxy.ts`).
//!
//! Zero external crate dependencies; pure Rust parsing and HTML/CSS rewriting.

use super::{NetError, NetResult};

/// Modern Chrome User-Agent used when fetching Google pages on behalf of retro browsers.
pub const MODERN_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// HTTP protocol version supported by the retro proxy.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HttpVersion {
    Http10,
    Http11,
}

impl HttpVersion {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Http10 => "1.0",
            Self::Http11 => "1.1",
        }
    }
}

/// Incremental parse outcome for streaming HTTP buffers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ParseStatus<T> {
    Incomplete,
    Complete(T, usize),
}

/// Parsed HTTP/1.0 or HTTP/1.1 request from a guest browser.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpRequest {
    pub method: String,
    pub target: String,
    pub version: HttpVersion,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl HttpRequest {
    /// Case-insensitive header lookup.
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn host(&self) -> Option<&str> {
        self.header("host")
    }

    pub fn user_agent(&self) -> Option<&str> {
        self.header("user-agent")
    }

    /// Resolves the absolute URL for a proxy or origin-form request.
    /// Origin requests from IE 2 may omit `Host`, in which case `connect_host:connect_port` is used.
    pub fn resolve_url(&self, connect_host: &str, connect_port: u16) -> String {
        if starts_with_ignore_ascii_case(&self.target, "http://")
            || starts_with_ignore_ascii_case(&self.target, "https://")
        {
            return self.target.clone();
        }
        let host = match self.host() {
            Some(h) if !h.is_empty() => h.to_string(),
            _ if connect_port == 80 => connect_host.to_string(),
            _ => format!("{connect_host}:{connect_port}"),
        };
        if self.target.starts_with('/') {
            format!("http://{host}{}", self.target)
        } else {
            format!("http://{host}/{}", self.target)
        }
    }
}

/// HTTP response held by the proxy before or after legacy transformation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    pub final_url: Option<String>,
}

impl HttpResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn set_header(&mut self, name: &str, value: String) {
        if let Some((_, v)) = self
            .headers
            .iter_mut()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
        {
            *v = value;
        } else {
            self.headers.push((name.to_ascii_lowercase(), value));
        }
    }
}

/// Options controlling response rewriting for guest browsers.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransformOptions {
    pub request_url: String,
    pub final_url: Option<String>,
    pub retro: bool,
    pub pre_css: bool,
}

/// Parsed search result entry for DuckDuckGo HTML fallback.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchResult {
    pub title: String,
    pub url: String,
    pub snippet: String,
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|pos| pos + 4)
}

fn find_crlf(buf: &[u8]) -> Option<usize> {
    buf.windows(2).position(|w| w == b"\r\n")
}

/// Decodes an HTTP/1.1 `Transfer-Encoding: chunked` body (RFC 7230).
pub fn decode_chunked(data: &[u8]) -> NetResult<ParseStatus<Vec<u8>>> {
    let mut out = Vec::new();
    let mut pos = 0;

    loop {
        let Some(rel_end) = find_crlf(&data[pos..]) else {
            return Ok(ParseStatus::Incomplete);
        };
        let line_bytes = &data[pos..pos + rel_end];
        let line = std::str::from_utf8(line_bytes)
            .map_err(|_| NetError::MalformedHttp("non-UTF8 chunk size line"))?;
        let size_hex = line.split(';').next().unwrap_or("").trim();
        if size_hex.is_empty() {
            return Err(NetError::MalformedHttp("empty chunk size"));
        }
        let chunk_len = usize::from_str_radix(size_hex, 16)
            .map_err(|_| NetError::MalformedHttp("invalid hex chunk size"))?;
        pos += rel_end + 2;

        if chunk_len == 0 {
            // Skip optional trailer headers until empty CRLF line.
            loop {
                let Some(trailer_end) = find_crlf(&data[pos..]) else {
                    return Ok(ParseStatus::Incomplete);
                };
                pos += trailer_end + 2;
                if trailer_end == 0 {
                    return Ok(ParseStatus::Complete(out, pos));
                }
            }
        }

        if data.len() < pos + chunk_len + 2 {
            return Ok(ParseStatus::Incomplete);
        }
        out.extend_from_slice(&data[pos..pos + chunk_len]);
        if &data[pos + chunk_len..pos + chunk_len + 2] != b"\r\n" {
            return Err(NetError::MalformedHttp("missing CRLF after chunk payload"));
        }
        pos += chunk_len + 2;
    }
}

/// Parses an HTTP/1.0 or HTTP/1.1 request from a byte buffer.
pub fn parse_http_request(buf: &[u8]) -> NetResult<ParseStatus<HttpRequest>> {
    let Some(header_end) = find_header_end(buf) else {
        return Ok(ParseStatus::Incomplete);
    };
    let head_str = decode_latin1(&buf[..header_end - 4]);
    let mut lines = head_str.split("\r\n");
    let req_line = lines.next().unwrap_or("").trim();
    let mut parts = req_line.split_whitespace();
    let method_raw = parts
        .next()
        .ok_or(NetError::MalformedHttp("missing HTTP method"))?;
    let target = parts
        .next()
        .ok_or(NetError::MalformedHttp("missing HTTP target"))?;
    let version_raw = parts
        .next()
        .ok_or(NetError::MalformedHttp("missing HTTP version"))?;
    if parts.next().is_some() || !method_raw.bytes().all(|b| b.is_ascii_alphabetic()) {
        return Err(NetError::MalformedHttp("malformed HTTP request line"));
    }
    let version = match version_raw {
        "HTTP/1.0" => HttpVersion::Http10,
        "HTTP/1.1" => HttpVersion::Http11,
        _ => return Err(NetError::MalformedHttp("unsupported HTTP version")),
    };

    let mut headers = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key == "content-length" {
                content_length = val.parse::<usize>().ok();
            } else if key == "transfer-encoding"
                && val.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
            if !key.is_empty() {
                headers.push((key, val));
            }
        }
    }

    let body_slice = &buf[header_end..];
    let (body, total_consumed) = if chunked {
        match decode_chunked(body_slice)? {
            ParseStatus::Incomplete => return Ok(ParseStatus::Incomplete),
            ParseStatus::Complete(decoded, used) => (decoded, header_end + used),
        }
    } else if let Some(len) = content_length {
        if body_slice.len() < len {
            return Ok(ParseStatus::Incomplete);
        }
        (body_slice[..len].to_vec(), header_end + len)
    } else {
        (Vec::new(), header_end)
    };

    Ok(ParseStatus::Complete(
        HttpRequest {
            method: method_raw.to_ascii_uppercase(),
            target: target.to_string(),
            version,
            headers,
            body,
        },
        total_consumed,
    ))
}

/// Parses an HTTP/1.0 or HTTP/1.1 response from a byte buffer.
/// Set `eof = true` when the upstream connection closed (for HTTP/1.0 bodies without Content-Length).
pub fn parse_http_response(buf: &[u8], eof: bool) -> NetResult<ParseStatus<HttpResponse>> {
    let Some(header_end) = find_header_end(buf) else {
        return Ok(ParseStatus::Incomplete);
    };
    let head_str = decode_latin1(&buf[..header_end - 4]);
    let mut lines = head_str.split("\r\n");
    let status_line = lines.next().unwrap_or("").trim();
    if !status_line.starts_with("HTTP/1.") {
        return Err(NetError::MalformedHttp("malformed HTTP status line"));
    }
    let rest = status_line
        .split_once(' ')
        .map(|(_, r)| r.trim_start())
        .ok_or(NetError::MalformedHttp("missing HTTP status code"))?;
    let (code_str, status_text) = match rest.split_once(' ') {
        Some((c, t)) => (c, t.trim().to_string()),
        None => (rest, String::new()),
    };
    let status = code_str
        .parse::<u16>()
        .map_err(|_| NetError::MalformedHttp("invalid HTTP status code"))?;

    let mut headers = Vec::new();
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if key == "content-length" {
                content_length = val.parse::<usize>().ok();
            } else if key == "transfer-encoding"
                && val.to_ascii_lowercase().contains("chunked")
            {
                chunked = true;
            }
            if !key.is_empty() {
                headers.push((key, val));
            }
        }
    }

    let body_slice = &buf[header_end..];
    let (body, total_consumed) = if chunked {
        match decode_chunked(body_slice)? {
            ParseStatus::Incomplete => return Ok(ParseStatus::Incomplete),
            ParseStatus::Complete(decoded, used) => (decoded, header_end + used),
        }
    } else if let Some(len) = content_length {
        if body_slice.len() < len {
            return Ok(ParseStatus::Incomplete);
        }
        (body_slice[..len].to_vec(), header_end + len)
    } else if eof || status == 204 || status == 304 || (100..200).contains(&status) {
        (body_slice.to_vec(), buf.len())
    } else {
        return Ok(ParseStatus::Incomplete);
    };

    Ok(ParseStatus::Complete(
        HttpResponse {
            status,
            status_text,
            headers,
            body,
            final_url: None,
        },
        total_consumed,
    ))
}

const DROPPED_GUEST_HEADERS: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "content-encoding",
    "content-length",
    "strict-transport-security",
    "content-security-policy",
    "content-security-policy-report-only",
    "alt-svc",
];

/// Serializes an [`HttpResponse`] to plain HTTP/1.0 or HTTP/1.1 bytes for a guest browser.
pub fn build_guest_http_response(resp: &HttpResponse, version: HttpVersion) -> Vec<u8> {
    let status = if resp.status == 0 { 200 } else { resp.status };
    let status_text = if resp.status_text.is_empty() {
        "OK"
    } else {
        resp.status_text.as_str()
    };
    let mut head = format!("HTTP/{} {} {}\r\n", version.as_str(), status, status_text);
    let mut has_type = false;

    for (raw_key, raw_val) in &resp.headers {
        let key = raw_key.to_ascii_lowercase();
        if DROPPED_GUEST_HEADERS.contains(&key.as_str()) {
            continue;
        }
        if key == "content-type" {
            has_type = true;
        }
        if key == "location" {
            let rewritten = rewrite_https_url(raw_val);
            head.push_str(&format!("{raw_key}: {rewritten}\r\n"));
            continue;
        }
        if key == "set-cookie" {
            for cookie in split_set_cookie(raw_val) {
                head.push_str(&format!("Set-Cookie: {cookie}\r\n"));
            }
            continue;
        }
        head.push_str(&format!("{raw_key}: {raw_val}\r\n"));
    }
    if !has_type {
        head.push_str("Content-Type: application/octet-stream\r\n");
    }
    head.push_str(&format!("Content-Length: {}\r\n", resp.body.len()));
    head.push_str("Connection: close\r\n\r\n");

    let mut out = Vec::with_capacity(head.len() + resp.body.len());
    out.extend_from_slice(head.as_bytes());
    out.extend_from_slice(&resp.body);
    out
}

/// Splits comma-coalesced `Set-Cookie` headers while preserving `Expires=Wed, 21 Oct ...` dates.
fn split_set_cookie(val: &str) -> Vec<&str> {
    let bytes = val.as_bytes();
    let mut parts = Vec::new();
    let mut start = 0;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b',' {
            // Check if the next non-space token looks like `name=` (not a date like `21 Oct`).
            let mut j = i + 1;
            while j < bytes.len() && bytes[j].is_ascii_whitespace() {
                j += 1;
            }
            let mut k = j;
            while k < bytes.len()
                && !matches!(bytes[k], b';' | b',' | b'=' | b' ' | b'\t')
            {
                k += 1;
            }
            if k > j && k < bytes.len() && bytes[k] == b'=' {
                parts.push(val[start..i].trim());
                start = j;
                i = j;
                continue;
            }
        }
        i += 1;
    }
    let tail = val[start..].trim();
    if !tail.is_empty() {
        parts.push(tail);
    }
    parts
}

// -------------------------------------------------------------------------------------------------
// Legacy browser detection & URL rewriting (`src/dos/retroProxy.ts` parity)

fn starts_with_ignore_ascii_case(s: &str, prefix: &str) -> bool {
    s.len() >= prefix.len() && s.as_bytes()[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

fn contains_ignore_ascii_case(haystack: &str, needle: &str) -> bool {
    find_ignore_ascii_case(haystack, needle).is_some()
}

fn find_ignore_ascii_case(haystack: &str, needle: &str) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    let h = haystack.as_bytes();
    let n = needle.as_bytes();
    if n.len() > h.len() {
        return None;
    }
    for i in 0..=(h.len() - n.len()) {
        if h[i..i + n.len()].eq_ignore_ascii_case(n) {
            return Some(i);
        }
    }
    None
}

fn parse_msie_major(ua: &str) -> Option<u32> {
    let idx = ua.find("MSIE ")?;
    let rest = &ua[idx + 5..];
    let dot = rest.find('.')?;
    rest[..dot].parse::<u32>().ok()
}

/// Detects browsers that predate SNI, TLS 1.2, and modern JavaScript (IE <= 6, Netscape 1-4,
/// Mosaic, Cello, early Lynx, Opera 1-8).
pub fn is_retro_user_agent(ua: Option<&str>) -> bool {
    let Some(ua) = ua else {
        return true;
    };
    if ua.is_empty() {
        return true;
    }
    if let Some(major) = parse_msie_major(ua) {
        return major <= 6;
    }
    if contains_ignore_ascii_case(ua, "Mosaic")
        || contains_ignore_ascii_case(ua, "NCSA")
        || contains_ignore_ascii_case(ua, "Cello")
    {
        return true;
    }
    if let Some(pos) = find_ignore_ascii_case(ua, "Lynx/2.") {
        if let Some(ch) = ua.as_bytes().get(pos + 7)
            && (b'0'..=b'7').contains(ch)
        {
            return true;
        }
    }
    if let Some(pos) = ua.find("Opera") {
        let rest = &ua.as_bytes()[pos + 5..];
        if rest.len() >= 3
            && (rest[0] == b' ' || rest[0] == b'/')
            && (b'1'..=b'8').contains(&rest[1])
            && rest[2] == b'.'
        {
            return true;
        }
    }
    if ua.starts_with("Mozilla/") {
        let b = ua.as_bytes();
        if b.len() >= 10 && (b'1'..=b'4').contains(&b[8]) && b[9] == b'.' {
            let modern_engine = ua.contains("Gecko")
                || ua.contains("AppleWebKit")
                || ua.contains("Opera")
                || ua
                    .find("Trident/")
                    .and_then(|p| ua.as_bytes().get(p + 8))
                    .is_some_and(|c| (b'4'..=b'9').contains(c));
            if !modern_engine {
                return true;
            }
        }
    }
    false
}

/// Detects browsers that predate CSS (IE 2, Netscape 1-3, Mosaic, Lynx), which display
/// `<style>` block text directly in the page.
pub fn is_pre_css_user_agent(ua: Option<&str>) -> bool {
    let Some(ua) = ua else {
        return true;
    };
    if ua.is_empty() {
        return true;
    }
    if let Some(major) = parse_msie_major(ua) {
        return major < 3;
    }
    if contains_ignore_ascii_case(ua, "Mosaic")
        || contains_ignore_ascii_case(ua, "NCSA")
        || contains_ignore_ascii_case(ua, "Cello")
        || contains_ignore_ascii_case(ua, "Lynx")
    {
        return true;
    }
    if ua.starts_with("Mozilla/") {
        let b = ua.as_bytes();
        if b.len() >= 10 && (b'1'..=b'3').contains(&b[8]) && b[9] == b'.' {
            let excluded = ua.contains("compatible")
                || ua.contains("Gecko")
                || ua.contains("AppleWebKit")
                || ua.contains("Opera");
            return !excluded;
        }
    }
    false
}

/// Upgrades a leading `http://` scheme to `https://`.
pub fn upgrade_to_https(url: &str) -> String {
    if starts_with_ignore_ascii_case(url, "http://") {
        format!("https://{}", &url[7..])
    } else {
        url.to_string()
    }
}

/// Downgrades a leading `https://` or protocol-relative `//` scheme to `http://`.
pub fn rewrite_https_url(url: &str) -> String {
    if starts_with_ignore_ascii_case(url, "https://") {
        format!("http://{}", &url[8..])
    } else if url.starts_with("//") {
        format!("http:{url}")
    } else {
        url.to_string()
    }
}

/// Rewrites `https://`, JSON-escaped `https:\/\/`, and protocol-relative `//` URLs in HTML
/// attributes and CSS `url(...)` to `http://`.
pub fn rewrite_https_links(text: &str) -> String {
    let pass1 = replace_ignore_ascii_case(text, "https://", "http://");
    let pass2 = replace_ignore_ascii_case(&pass1, "https:\\/\\/", "http:\\/\\/");
    rewrite_protocol_relative_urls(&pass2)
}

fn rewrite_protocol_relative_urls(text: &str) -> String {
    const ATTR_PREFIXES: &[&str] = &[
        "src=\"//",
        "src='//",
        "href=\"//",
        "href='//",
        "action=\"//",
        "action='//",
        "background=\"//",
        "background='//",
        "poster=\"//",
        "poster='//",
        "data-src=\"//",
        "data-src='//",
        "data-iurl=\"//",
        "data-iurl='//",
        "data-original=\"//",
        "data-original='//",
        "data-lazy-src=\"//",
        "data-lazy-src='//",
        "url(//",
        "url(\"//",
        "url('//",
    ];
    let mut out = text.to_string();
    for pat in ATTR_PREFIXES {
        let repl = format!("{}http://", &pat[..pat.len() - 2]);
        out = replace_ignore_ascii_case(&out, pat, &repl);
    }
    out
}

/// Canonicalizes bare `google.<tld>` static image/asset paths (`/images/`, `/logos/`,
/// `/favicon.ico`) to `www.google.<tld>` because Google returns 404 on the apex domain.
pub fn canonicalize_google_asset_url(url: &str) -> String {
    let Some(host) = url_host(url) else {
        return url.to_string();
    };
    if !is_google_host(&host) || host.starts_with("www.") {
        return url.to_string();
    }
    let Some((scheme, after_scheme)) = url.split_once("://") else {
        return url.to_string();
    };
    let Some((authority, rest)) = after_scheme.split_once('/') else {
        return url.to_string();
    };
    let path = rest.split(['?', '#']).next().unwrap_or("");
    if path.starts_with("images/") || path.starts_with("logos/") || path == "favicon.ico" {
        format!("{scheme}://www.{authority}/{rest}")
    } else {
        url.to_string()
    }
}

/// Default Accept header for retro / IE browsers (no WebP, AVIF, or SVG).
pub const RETRO_DEFAULT_ACCEPT: &str = "image/gif, image/jpeg, image/png, text/html, */*;q=0.8";

/// Strips modern image types (`image/webp`, `image/avif`, and `image/svg+xml` when `!allow_svg`)
/// from an `Accept` header so CDNs serve GIF/JPEG/PNG instead.
pub fn sanitize_retro_accept_header(accept: Option<&str>, allow_svg: bool) -> String {
    let Some(raw) = accept else {
        return RETRO_DEFAULT_ACCEPT.to_string();
    };
    let mut kept = Vec::new();
    let mut has_legacy_image = false;
    for part in raw.split(',') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        let mime = p.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
        if mime == "image/webp" || mime == "image/avif" || (!allow_svg && mime == "image/svg+xml") {
            continue;
        }
        if matches!(mime.as_str(), "image/png" | "image/jpeg" | "image/gif" | "image/bmp") {
            has_legacy_image = true;
        }
        kept.push(p);
    }
    if kept.is_empty()
        || (!has_legacy_image && kept.iter().all(|p| p.split(';').next().unwrap_or("").trim() == "*/*"))
    {
        return RETRO_DEFAULT_ACCEPT.to_string();
    }
    kept.join(", ")
}

fn replace_ignore_ascii_case(text: &str, needle: &str, replacement: &str) -> String {
    if needle.is_empty() || text.len() < needle.len() {
        return text.to_string();
    }
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while pos < text.len() {
        if let Some(rel) = find_ignore_ascii_case(&text[pos..], needle) {
            out.push_str(&text[pos..pos + rel]);
            out.push_str(replacement);
            pos += rel + needle.len();
        } else {
            out.push_str(&text[pos..]);
            break;
        }
    }
    out
}

/// Extracts the lowercased hostname from an `http://` or `https://` URL.
pub fn url_host(url: &str) -> Option<String> {
    let after_scheme = if starts_with_ignore_ascii_case(url, "http://") {
        &url[7..]
    } else if starts_with_ignore_ascii_case(url, "https://") {
        &url[8..]
    } else {
        return None;
    };
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    let host_port = authority.rsplit('@').next()?;
    let host = host_port.split(':').next()?;
    if host.is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

/// Returns true if `host` matches `(www.)?google.<ccTLD>` (e.g. `google.com`, `www.google.co.uk`).
pub fn is_google_host(host: &str) -> bool {
    let h = host.strip_prefix("www.").unwrap_or(host);
    let Some(tld) = h.strip_prefix("google.") else {
        return false;
    };
    let mut parts = tld.split('.');
    let Some(first) = parts.next() else {
        return false;
    };
    if !(2..=3).contains(&first.len()) || !first.bytes().all(|b| b.is_ascii_lowercase()) {
        return false;
    }
    match parts.next() {
        None => true,
        Some(second) => {
            parts.next().is_none()
                && second.len() == 2
                && second.bytes().all(|b| b.is_ascii_lowercase())
        }
    }
}

/// Extracts the `q` query parameter from a Google `/search` or `/custom` URL.
pub fn google_search_query(url: &str) -> Option<String> {
    let host = url_host(url)?;
    if !is_google_host(&host) {
        return None;
    }
    let after_scheme = url.split_once("://")?.1;
    let path_and_query = after_scheme.split_once('/')?.1;
    let (path, query) = path_and_query.split_once('?')?;
    if path != "search" && path != "custom" {
        return None;
    }
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=')
            && k == "q"
        {
            let decoded = percent_decode(v);
            if !decoded.trim().is_empty() {
                return Some(decoded);
            }
        }
    }
    None
}

/// Returns true if `url` is a Google homepage (`/` or `/webhp` without `?q=`).
pub fn is_google_home_path(url: &str) -> bool {
    let Some(host) = url_host(url) else {
        return false;
    };
    if !is_google_host(&host) {
        return false;
    }
    let Some((_, after_scheme)) = url.split_once("://") else {
        return false;
    };
    let path_and_query = match after_scheme.split_once('/') {
        Some((_, rest)) => rest,
        None => "",
    };
    let (path, query) = match path_and_query.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (path_and_query, None),
    };
    if !path.is_empty() && path != "webhp" {
        return false;
    }
    if let Some(q) = query {
        for pair in q.split('&') {
            let key = pair.split_once('=').map(|(k, _)| k).unwrap_or(pair);
            if key == "q" {
                return false;
            }
        }
    }
    true
}

pub fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn decode_html_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    let bytes = s.as_bytes();
    while i < bytes.len() {
        if bytes[i] == b'&'
            && let Some(semi) = s[i..].find(';')
            && semi <= 10
        {
            let name = &s[i + 1..i + semi];
            let decoded = match name.to_ascii_lowercase().as_str() {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" | "#39" | "#x27" => Some('\''),
                "nbsp" => Some('\u{00A0}'),
                other if other.starts_with("#x") => u32::from_str_radix(&other[2..], 16)
                    .ok()
                    .and_then(char::from_u32),
                other if other.starts_with('#') => {
                    other[1..].parse::<u32>().ok().and_then(char::from_u32)
                }
                _ => None,
            };
            if let Some(ch) = decoded {
                out.push(ch);
                i += semi + 1;
                continue;
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

pub fn percent_decode(s: &str) -> String {
    let mut out = Vec::with_capacity(s.len());
    let b = s.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'+' {
            out.push(b' ');
            i += 1;
        } else if b[i] == b'%'
            && i + 2 < b.len()
            && let (Some(hi), Some(lo)) = (hex_val(b[i + 1]), hex_val(b[i + 2]))
        {
            out.push((hi << 4) | lo);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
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

/// Renders the simplified HTML 3.2 Google homepage for legacy browsers.
pub fn render_google_home_html() -> String {
    [
        r#"<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">"#,
        "<html><head><title>Google</title></head>",
        r##"<body bgcolor="#ffffff" text="#000000" link="#0000cc" vlink="#551a8b">"##,
        "<center><br><br>",
        r#"<img src="/images/logo.gif" width="276" height="110" alt="Google"><br><br>"#,
        r#"<form action="/search" method="GET">"#,
        r#"<input type="text" name="q" size="50" maxlength="2048"><br><br>"#,
        r#"<input type="submit" value="Google Search"> <input type="submit" name="btnI" value="I'm Feeling Lucky">"#,
        "</form>",
        r#"<font face="Arial" size="2"><a href="http://www.google.com/imghp?hl=en">Images</a> - "#,
        r#"<a href="http://news.google.com/">News</a> - <a href="http://maps.google.com/">Maps</a> - "#,
        r#"<a href="http://mail.google.com/mail/">Gmail</a></font>"#,
        r##"<p><font face="Arial" size="1" color="#666666">Simplified for old browsers by the vibeDOS proxy.</font></p>"##,
        "</center></body></html>",
    ]
    .join("\r\n")
}

/// Renders HTML 3.2 search results for legacy browsers.
pub fn render_search_results_html(query: &str, results: &[SearchResult], start: usize) -> String {
    let q = escape_html(query);
    let mut lines = vec![
        r#"<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 3.2 Final//EN">"#.to_string(),
        format!("<html><head><title>{q} - Search</title></head>"),
        r##"<body bgcolor="#ffffff" text="#000000" link="#0000cc" vlink="#551a8b">"##.to_string(),
        r#"<form action="/search" method="GET">"#.to_string(),
        r#"<table border="0" cellpadding="2"><tr>"#.to_string(),
        r##"<td><font face="Arial" size="5" color="#4285f4"><b>Search</b></font></td>"##
            .to_string(),
        format!(
            r#"<td><input type="text" name="q" size="40" value="{q}"> <input type="submit" value="Search"></td>"#
        ),
        "</tr></table></form>".to_string(),
        r#"<hr size="1" noshade>"#.to_string(),
    ];
    if results.is_empty() {
        lines.push(format!(
            r#"<p><font face="Arial">No results for <b>{q}</b>.</font></p>"#
        ));
    } else {
        lines.push(format!(r#"<ol start="{}">"#, start + 1));
        for r in results {
            let href = escape_html(&rewrite_https_url(&r.url));
            let shown_raw = r
                .url
                .strip_prefix("https://")
                .or_else(|| r.url.strip_prefix("http://"))
                .unwrap_or(&r.url);
            let shown = escape_html(&shown_raw.chars().take(90).collect::<String>());
            lines.push(format!(
                r##"<li><font face="Arial"><a href="{href}">{}</a><br><font size="2">{}<br><font color="#006621">{shown}</font></font></font><br><br></li>"##,
                escape_html(&r.title),
                escape_html(&r.snippet)
            ));
        }
        lines.push("</ol>".to_string());
    }
    lines.push("</body></html>".to_string());
    lines.join("\r\n")
}

// -------------------------------------------------------------------------------------------------
// Charset detection and Windows-1252 transcoding

/// Extracts the `charset=...` parameter from a `Content-Type` header.
pub fn parse_charset(content_type: Option<&str>) -> Option<String> {
    let ct = content_type?;
    let idx = find_ignore_ascii_case(ct, "charset")?;
    let rest = ct[idx + 7..].trim_start();
    let rest = rest.strip_prefix('=')?.trim_start();
    let rest = rest.trim_start_matches(['"', '\'']);
    let end = rest
        .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-')))
        .unwrap_or(rest.len());
    if end == 0 {
        None
    } else {
        Some(rest[..end].to_ascii_lowercase())
    }
}

/// Sniffs `<meta ... charset=...>` from the first 4 KiB of an HTML payload.
pub fn sniff_html_charset(bytes: &[u8]) -> Option<String> {
    let head = decode_latin1(&bytes[..bytes.len().min(4096)]);
    let mut pos = 0;
    while let Some(rel) = find_ignore_ascii_case(&head[pos..], "<meta") {
        let start = pos + rel;
        let end = head[start..].find('>').map(|e| start + e + 1)?;
        if let Some(cs) = parse_charset(Some(&head[start..end])) {
            return Some(cs);
        }
        pos = end;
    }
    None
}

fn is_utf8_label(cs: Option<&str>) -> bool {
    matches!(cs, Some("utf-8" | "utf8"))
}

fn decode_latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|&b| b as char).collect()
}

fn encode_latin1(text: &str) -> Vec<u8> {
    text.chars().map(|c| (c as u32 & 0xFF) as u8).collect()
}

fn cp1252_high(cp: u32) -> Option<u8> {
    match cp {
        0x20AC => Some(0x80),
        0x201A => Some(0x82),
        0x0192 => Some(0x83),
        0x201E => Some(0x84),
        0x2026 => Some(0x85),
        0x2020 => Some(0x86),
        0x2021 => Some(0x87),
        0x02C6 => Some(0x88),
        0x2030 => Some(0x89),
        0x0160 => Some(0x8A),
        0x2039 => Some(0x8B),
        0x0152 => Some(0x8C),
        0x017D => Some(0x8E),
        0x2018 => Some(0x91),
        0x2019 => Some(0x92),
        0x201C => Some(0x93),
        0x201D => Some(0x94),
        0x2022 => Some(0x95),
        0x2013 => Some(0x96),
        0x2014 => Some(0x97),
        0x02DC => Some(0x98),
        0x2122 => Some(0x99),
        0x0161 => Some(0x9A),
        0x203A => Some(0x9B),
        0x0153 => Some(0x9C),
        0x017E => Some(0x9E),
        0x0178 => Some(0x9F),
        _ => None,
    }
}

/// Encodes Unicode text as Windows-1252. Characters outside CP1252 become `&#cp;` numeric
/// references when `html` is true, or `?` otherwise.
pub fn encode_windows1252(text: &str, html: bool) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    for ch in text.chars() {
        let cp = ch as u32;
        if cp < 0x80 || (0xA0..=0xFF).contains(&cp) {
            out.push(cp as u8);
        } else if let Some(b) = cp1252_high(cp) {
            out.push(b);
        } else if html {
            out.extend_from_slice(format!("&#{cp};").as_bytes());
        } else {
            out.push(b'?');
        }
    }
    out
}

// -------------------------------------------------------------------------------------------------
// HTML and CSS modern-to-legacy rewriting

/// Removes a paired HTML element `<tag ...>...</tag>` (case-insensitive).
fn strip_paired_tag(html: &str, tag: &str) -> String {
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}");
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;

    while pos < html.len() {
        let Some(rel) = find_ignore_ascii_case(&html[pos..], &open_pat) else {
            out.push_str(&html[pos..]);
            break;
        };
        let start = pos + rel;
        let after_name = start + open_pat.len();
        // Verify word boundary after tag name.
        if let Some(&next_b) = html.as_bytes().get(after_name)
            && (next_b.is_ascii_alphanumeric() || next_b == b'-' || next_b == b'_')
        {
            out.push_str(&html[pos..after_name]);
            pos = after_name;
            continue;
        }
        out.push_str(&html[pos..start]);
        let Some(open_end_rel) = html[after_name..].find('>') else {
            break;
        };
        let open_end = after_name + open_end_rel;
        // Self-closing `<script .../>`
        if html.as_bytes()[open_end.saturating_sub(1)] == b'/' {
            pos = open_end + 1;
            continue;
        }
        // Find matching closing tag `</tag...>`
        let mut search = open_end + 1;
        let mut found_close = None;
        while let Some(c_rel) = find_ignore_ascii_case(&html[search..], &close_pat) {
            let c_start = search + c_rel;
            let c_after = c_start + close_pat.len();
            if let Some(c_end_rel) = html[c_after..].find('>') {
                let between = &html[c_after..c_after + c_end_rel];
                if between.bytes().all(|b| b.is_ascii_whitespace()) {
                    found_close = Some(c_after + c_end_rel + 1);
                    break;
                }
            }
            search = c_after;
        }
        match found_close {
            Some(end_idx) => pos = end_idx,
            None => break,
        }
    }
    out
}

/// Removes `<noscript>` and `</noscript>` wrapper tags while keeping their inner fallback content.
fn unwrap_noscript(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    while pos < html.len() {
        let next_open = find_ignore_ascii_case(&html[pos..], "<noscript");
        let next_close = find_ignore_ascii_case(&html[pos..], "</noscript");
        let next = match (next_open, next_close) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) => Some(a),
            (None, Some(b)) => Some(b),
            (None, None) => None,
        };
        let Some(rel) = next else {
            out.push_str(&html[pos..]);
            break;
        };
        let start = pos + rel;
        out.push_str(&html[pos..start]);
        let Some(gt) = html[start..].find('>') else {
            break;
        };
        pos = start + gt + 1;
    }
    out
}

/// Strips inline `on*`, `integrity`, `nonce`, `crossorigin` attributes and neutralizes
/// `href="javascript:..."`, plus drops preload `<link>` and CSP `<meta>` tags.
fn clean_html_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let bytes = html.as_bytes();
    let mut pos = 0;

    while pos < bytes.len() {
        let Some(lt_rel) = html[pos..].find('<') else {
            out.push_str(&html[pos..]);
            break;
        };
        let lt = pos + lt_rel;
        out.push_str(&html[pos..lt]);

        // Preserve comments and doctypes untouched.
        if html[lt..].starts_with("<!--") {
            let end = html[lt + 4..]
                .find("-->")
                .map(|e| lt + 4 + e + 3)
                .unwrap_or(html.len());
            out.push_str(&html[lt..end]);
            pos = end;
            continue;
        }

        let Some(gt_rel) = html[lt..].find('>') else {
            out.push_str(&html[lt..]);
            break;
        };
        let gt = lt + gt_rel;
        let tag_inner = &html[lt + 1..gt];

        // Skip closing tags or declarations.
        if tag_inner.starts_with('/') || tag_inner.starts_with('!') || tag_inner.starts_with('?') {
            out.push_str(&html[lt..=gt]);
            pos = gt + 1;
            continue;
        }

        let lower_inner = tag_inner.to_ascii_lowercase();
        if lower_inner.starts_with("link")
            && (lower_inner.contains("preload")
                || lower_inner.contains("prefetch")
                || lower_inner.contains("preconnect")
                || lower_inner.contains("manifest"))
        {
            pos = gt + 1;
            continue;
        }
        if lower_inner.starts_with("meta")
            && lower_inner.contains("http-equiv")
            && lower_inner.contains("content-security-policy")
        {
            pos = gt + 1;
            continue;
        }

        // Split tag name and attribute list.
        let name_end = tag_inner
            .find(|c: char| c.is_ascii_whitespace() || c == '/')
            .unwrap_or(tag_inner.len());
        let tag_name = &tag_inner[..name_end];
        let attrs_raw = &tag_inner[name_end..];
        if attrs_raw.is_empty() {
            out.push_str(&html[lt..=gt]);
            pos = gt + 1;
            continue;
        }

        out.push('<');
        out.push_str(tag_name);
        out.push_str(&filter_tag_attributes(attrs_raw, tag_name.eq_ignore_ascii_case("img")));
        out.push('>');
        pos = gt + 1;
    }
    out
}

fn is_placeholder_img_src(val: &str) -> bool {
    let trimmed = val.trim().to_ascii_lowercase();
    trimmed.is_empty()
        || trimmed == "about:blank"
        || trimmed == "#"
        || trimmed.starts_with("data:image/")
}

fn pick_srcset_fallback(srcset: &str) -> Option<String> {
    let mut first: Option<String> = None;
    for part in srcset.split(',') {
        let Some(url) = part.trim().split_whitespace().next() else {
            continue;
        };
        if url.is_empty() {
            continue;
        }
        if first.is_none() {
            first = Some(url.to_string());
        }
        let clean = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase();
        if !(clean.ends_with(".webp") || clean.ends_with(".avif") || clean.ends_with(".svg")) {
            return Some(url.to_string());
        }
    }
    first
}

fn filter_tag_attributes(attrs: &str, is_img: bool) -> String {
    let bytes = attrs.as_bytes();
    let mut parsed: Vec<(String, String, Option<String>)> = Vec::new();
    let mut i = 0;

    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        if bytes[i] == b'/' {
            parsed.push(("/".to_string(), "/".to_string(), None));
            i += 1;
            continue;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'/'
        {
            i += 1;
        }
        let name = &attrs[name_start..i];
        let name_lower = name.to_ascii_lowercase();

        let mut ws_after_name = i;
        while ws_after_name < bytes.len() && bytes[ws_after_name].is_ascii_whitespace() {
            ws_after_name += 1;
        }
        let mut val_slice: Option<&str> = None;
        if ws_after_name < bytes.len() && bytes[ws_after_name] == b'=' {
            i = ws_after_name + 1;
            while i < bytes.len() && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < bytes.len() && (bytes[i] == b'"' || bytes[i] == b'\'') {
                let quote = bytes[i];
                let v_start = i;
                i += 1;
                while i < bytes.len() && bytes[i] != quote {
                    i += 1;
                }
                if i < bytes.len() {
                    i += 1;
                }
                val_slice = Some(&attrs[v_start..i]);
            } else {
                let v_start = i;
                while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                val_slice = Some(&attrs[v_start..i]);
            }
        }

        // Drop event handlers (`on*`) and modern security/loading attributes.
        let is_event = name_lower.len() > 2
            && name_lower.starts_with("on")
            && name_lower.as_bytes()[2..].iter().all(|b| b.is_ascii_alphabetic());
        if is_event
            || matches!(
                name_lower.as_str(),
                "integrity" | "nonce" | "crossorigin" | "loading" | "decoding" | "fetchpriority" | "referrerpolicy"
            )
        {
            continue;
        }

        if name_lower == "href"
            && let Some(val) = val_slice
        {
            let unquoted = val.trim_matches(['"', '\'']).trim_start();
            if starts_with_ignore_ascii_case(unquoted, "javascript:") {
                parsed.push((name.to_string(), name_lower, Some(r##""#""##.to_string())));
                continue;
            }
        }

        parsed.push((name.to_string(), name_lower, val_slice.map(str::to_string)));
    }

    if is_img {
        let src_idx = parsed.iter().position(|(_, lower, _)| lower == "src");
        let needs_src = match src_idx {
            None => true,
            Some(idx) => parsed[idx]
                .2
                .as_deref()
                .map(|v| is_placeholder_img_src(v.trim_matches(['"', '\''])))
                .unwrap_or(true),
        };
        if needs_src {
            let mut promoted: Option<String> = None;
            for key in ["data-src", "data-iurl", "data-original", "data-lazy-src"] {
                if let Some(val) = parsed
                    .iter()
                    .find(|(_, lower, _)| lower == key)
                    .and_then(|(_, _, v)| v.as_deref())
                {
                    let unquoted = val.trim_matches(['"', '\'']).trim();
                    if !is_placeholder_img_src(unquoted) {
                        promoted = Some(rewrite_https_url(unquoted));
                        break;
                    }
                }
            }
            if promoted.is_none()
                && let Some(ss) = parsed
                    .iter()
                    .find(|(_, lower, _)| lower == "srcset")
                    .and_then(|(_, _, v)| v.as_deref())
                && let Some(cand) = pick_srcset_fallback(ss.trim_matches(['"', '\'']))
                && !is_placeholder_img_src(&cand)
            {
                promoted = Some(rewrite_https_url(&cand));
            }
            if let Some(new_src) = promoted {
                let quoted = format!("\"{}\"", escape_html(&new_src));
                if let Some(idx) = src_idx {
                    parsed[idx].2 = Some(quoted);
                } else {
                    parsed.insert(0, ("src".to_string(), "src".to_string(), Some(quoted)));
                }
            }
        }
    }

    let mut out = String::with_capacity(attrs.len());
    for (name, _, val_opt) in parsed {
        if name == "/" {
            out.push_str(" /");
            continue;
        }
        out.push(' ');
        out.push_str(&name);
        if let Some(val) = val_opt {
            out.push('=');
            out.push_str(&val);
        }
    }
    out
}

/// Downgrades modern HTML for IE 2-6 and Netscape 1-4: strips `<script>`, `<template>`, `<svg>`
/// (and `<style>` when `pre_css` is true), unwraps `<noscript>`, drops preload links, CSP meta
/// tags, event handler attributes, and `javascript:` links.
pub fn downgrade_html(html: &str, pre_css: bool) -> String {
    let mut s = if pre_css {
        strip_paired_tag(html, "style")
    } else {
        html.to_string()
    };
    s = strip_paired_tag(&s, "script");
    s = strip_paired_tag(&s, "template");
    s = strip_paired_tag(&s, "svg");
    s = unwrap_noscript(&s);
    s = clean_html_tags(&s);
    s
}

/// Rewrites modern CSS for legacy browsers: downgrades `https://` URLs and removes `@supports`
/// blocks that confuse IE 4-6 CSS parsers.
pub fn downgrade_css(css: &str) -> String {
    let s = rewrite_https_links(css);
    strip_at_rule_block(&s, "@supports")
}

fn strip_at_rule_block(css: &str, rule: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut pos = 0;
    while pos < css.len() {
        let Some(rel) = find_ignore_ascii_case(&css[pos..], rule) else {
            out.push_str(&css[pos..]);
            break;
        };
        let start = pos + rel;
        out.push_str(&css[pos..start]);
        let Some(brace_rel) = css[start..].find('{') else {
            out.push_str(&css[start..]);
            break;
        };
        let mut depth = 0usize;
        let mut i = start + brace_rel;
        let b = css.as_bytes();
        while i < b.len() {
            if b[i] == b'{' {
                depth += 1;
            } else if b[i] == b'}' {
                depth -= 1;
                if depth == 0 {
                    i += 1;
                    break;
                }
            }
            i += 1;
        }
        pos = i;
    }
    out
}

/// Rewrites `<meta ... charset=...>` declarations in HTML to `charset`.
pub fn set_html_meta_charset(html: &str, charset: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut pos = 0;
    while pos < html.len() {
        let Some(rel) = find_ignore_ascii_case(&html[pos..], "<meta") else {
            out.push_str(&html[pos..]);
            break;
        };
        let start = pos + rel;
        out.push_str(&html[pos..start]);
        let Some(end_rel) = html[start..].find('>') else {
            out.push_str(&html[start..]);
            break;
        };
        let tag = &html[start..=start + end_rel];
        if let Some(cs_idx) = find_ignore_ascii_case(tag, "charset") {
            let after_cs = &tag[cs_idx + 7..];
            if let Some(eq_idx) = after_cs.find('=') {
                let val_start_in_tag = cs_idx + 7 + eq_idx + 1;
                let trimmed = tag[val_start_in_tag..].trim_start();
                let ws_skip = tag[val_start_in_tag..].len() - trimmed.len();
                let quote_skip = if trimmed.starts_with('"') || trimmed.starts_with('\'') {
                    1
                } else {
                    0
                };
                let label_start = val_start_in_tag + ws_skip + quote_skip;
                let label_len = tag[label_start..]
                    .find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | ':' | '-')))
                    .unwrap_or(0);
                if label_len > 0 {
                    out.push_str(&tag[..label_start]);
                    out.push_str(charset);
                    out.push_str(&tag[label_start + label_len..]);
                    pos = start + end_rel + 1;
                    continue;
                }
            }
        }
        out.push_str(tag);
        pos = start + end_rel + 1;
    }
    out
}

/// Injects `<base href="...">` inside `<head>` if no `<base>` tag is already present.
pub fn inject_base_href(html: &str, base_url: &str) -> String {
    if find_ignore_ascii_case(html, "<base").is_some() {
        return html.to_string();
    }
    let base_tag = format!(r#"<base href="{}">"#, escape_html(base_url));
    if let Some(h_start) = find_ignore_ascii_case(html, "<head")
        && let Some(gt_rel) = html[h_start..].find('>')
    {
        let insert_at = h_start + gt_rel + 1;
        let mut out = String::with_capacity(html.len() + base_tag.len());
        out.push_str(&html[..insert_at]);
        out.push_str(&base_tag);
        out.push_str(&html[insert_at..]);
        return out;
    }
    format!("{base_tag}{html}")
}

/// Filters proxy hop-by-hop headers before forwarding a guest request upstream and sanitizes
/// `Accept` for retro/IE browsers so CDNs serve GIF/JPEG/PNG instead of WebP/AVIF.
pub fn filter_upstream_headers(
    headers: &[(String, String)],
    override_ua: Option<&str>,
) -> Vec<(String, String)> {
    let mut out = Vec::with_capacity(headers.len() + 2);
    let mut existing_accept: Option<&str> = None;
    for (k, v) in headers {
        let lower = k.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "proxy-connection" | "keep-alive" | "upgrade-insecure-requests" | "accept-encoding"
        ) {
            continue;
        }
        if override_ua.is_some() && lower == "user-agent" {
            continue;
        }
        if lower == "accept" {
            existing_accept = Some(v.as_str());
            continue;
        }
        out.push((k.clone(), v.clone()));
    }
    if let Some(ua) = override_ua {
        out.push(("user-agent".to_string(), ua.to_string()));
    }
    out.push((
        "accept".to_string(),
        sanitize_retro_accept_header(existing_accept, false),
    ));
    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ContentKind {
    Html,
    Css,
    Script,
    Other,
}

fn content_kind(content_type: Option<&str>) -> ContentKind {
    let ct = content_type.unwrap_or("").to_ascii_lowercase();
    if ct.contains("text/html") || ct.contains("application/xhtml") {
        ContentKind::Html
    } else if ct.contains("text/css") {
        ContentKind::Css
    } else if ct.contains("javascript") || ct.contains("ecmascript") || ct.contains("application/json")
    {
        ContentKind::Script
    } else {
        ContentKind::Other
    }
}

fn strip_cookie_flag(cookie: &str, flag: &str) -> String {
    let mut kept = Vec::new();
    for part in cookie.split(';') {
        if part.trim().eq_ignore_ascii_case(flag) {
            continue;
        }
        kept.push(part);
    }
    kept.join(";")
}

/// Rewrites response headers and body for a guest browser (matching `retroProxy.transformResponse`).
pub fn transform_response(resp: &HttpResponse, opts: &TransformOptions) -> HttpResponse {
    let mut headers = Vec::with_capacity(resp.headers.len());
    for (k, v) in &resp.headers {
        let key = k.to_ascii_lowercase();
        match key.as_str() {
            "location" | "content-location" => {
                headers.push((key, rewrite_https_url(v)));
            }
            "refresh" => {
                headers.push((key, rewrite_https_links(v)));
            }
            "set-cookie" => {
                let cleaned = strip_cookie_flag(&strip_cookie_flag(v, "secure"), "samesite=none");
                headers.push((key, cleaned));
            }
            "alt-svc" | "report-to" | "nel" | "origin-trial" => continue,
            _ => headers.push((key, v.clone())),
        }
    }

    let ct = headers
        .iter()
        .find(|(k, _)| k == "content-type")
        .map(|(_, v)| v.clone());
    let kind = content_kind(ct.as_deref());

    if kind == ContentKind::Other || resp.body.is_empty() {
        return HttpResponse {
            status: resp.status,
            status_text: resp.status_text.clone(),
            headers,
            body: resp.body.clone(),
            final_url: resp.final_url.clone(),
        };
    }

    let mut charset = parse_charset(ct.as_deref());
    if charset.is_none() && kind == ContentKind::Html {
        charset = sniff_html_charset(&resp.body);
    }
    let is_utf8 = match charset.as_deref() {
        Some(label) => is_utf8_label(Some(label)),
        None => std::str::from_utf8(&resp.body).is_ok(),
    };
    let transcode = opts.retro && is_utf8;

    let mut text = if transcode {
        let s = String::from_utf8_lossy(&resp.body);
        s.strip_prefix('\u{FEFF}').unwrap_or(&s).to_string()
    } else {
        decode_latin1(&resp.body)
    };

    text = rewrite_https_links(&text);
    if kind == ContentKind::Html && opts.retro {
        text = downgrade_html(&text, opts.pre_css);
        if let Some(ref final_u) = opts.final_url
            && final_u != &opts.request_url
        {
            text = inject_base_href(&text, &rewrite_https_url(final_u));
        }
    } else if kind == ContentKind::Css && opts.retro {
        text = downgrade_css(&text);
    }

    let mut out = HttpResponse {
        status: resp.status,
        status_text: resp.status_text.clone(),
        headers,
        body: Vec::new(),
        final_url: resp.final_url.clone(),
    };

    if transcode {
        if kind == ContentKind::Html {
            text = set_html_meta_charset(&text, "windows-1252");
        }
        out.body = encode_windows1252(&text, kind == ContentKind::Html);
        let base_type = ct
            .as_deref()
            .unwrap_or("text/html")
            .split(';')
            .next()
            .unwrap_or("text/html")
            .trim()
            .to_ascii_lowercase();
        let mime = if kind == ContentKind::Html {
            "text/html"
        } else {
            base_type.as_str()
        };
        out.set_header("content-type", format!("{mime}; charset=windows-1252"));
    } else {
        out.body = encode_latin1(&text);
        if kind == ContentKind::Html
            && opts.retro
            && let Some(ref existing) = ct
            && contains_ignore_ascii_case(existing, "application/xhtml+xml")
        {
            out.set_header(
                "content-type",
                replace_ignore_ascii_case(existing, "application/xhtml+xml", "text/html"),
            );
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_http10_and_http11_requests() {
        let req10 = b"GET /index.html HTTP/1.0\r\nUser-Agent: Mozilla/2.0 (compatible; MSIE 2.0; Windows NT)\r\n\r\n";
        let ParseStatus::Complete(r, used) = parse_http_request(req10).unwrap() else {
            panic!("expected complete request");
        };
        assert_eq!(used, req10.len());
        assert_eq!(r.method, "GET");
        assert_eq!(r.version, HttpVersion::Http10);
        assert_eq!(r.resolve_url("example.com", 80), "http://example.com/index.html");
        assert!(is_retro_user_agent(r.user_agent()));
        assert!(is_pre_css_user_agent(r.user_agent()));

        let req11 = b"POST /submit HTTP/1.1\r\nHost: example.org\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n";
        let ParseStatus::Complete(r2, used2) = parse_http_request(req11).unwrap() else {
            panic!("expected complete chunked request");
        };
        assert_eq!(used2, req11.len());
        assert_eq!(r2.version, HttpVersion::Http11);
        assert_eq!(r2.host(), Some("example.org"));
        assert_eq!(r2.body, b"hello world");
    }

    #[test]
    fn decode_chunked_handles_incomplete_and_extensions() {
        assert_eq!(decode_chunked(b"4\r\nab").unwrap(), ParseStatus::Incomplete);
        let wire = b"4;ext=1\r\nWiki\r\n5\r\npedia\r\n0\r\nX-Trailer: ok\r\n\r\n";
        let ParseStatus::Complete(body, used) = decode_chunked(wire).unwrap() else {
            panic!("expected complete");
        };
        assert_eq!(used, wire.len());
        assert_eq!(body, b"Wikipedia");
    }

    #[test]
    fn retro_transform_downgrades_html_https_and_utf8() {
        let resp = HttpResponse {
            status: 200,
            status_text: "OK".to_string(),
            headers: vec![
                ("Content-Type".to_string(), "text/html; charset=utf-8".to_string()),
                ("Location".to_string(), "https://example.com/next".to_string()),
                ("Set-Cookie".to_string(), "sid=1; Path=/; Secure; SameSite=None".to_string()),
                ("Alt-Svc".to_string(), "h3=\":443\"".to_string()),
            ],
            body: concat!(
                "<html><head><meta charset=\"utf-8\"><style>body{color:red}</style></head>",
                "<body><script>alert(1)</script><noscript><p>Fallback</p></noscript>",
                "<a href=\"https://example.com/a\" onclick=\"evil()\" integrity=\"sha256-x\">Caf\u{00E9} \u{20AC} \u{2603}</a>",
                "<a href=\"javascript:void(0)\">JS</a></body></html>"
            )
            .as_bytes()
            .to_vec(),
            final_url: Some("https://example.com/final/".to_string()),
        };

        let out = transform_response(
            &resp,
            &TransformOptions {
                request_url: "http://example.com/".to_string(),
                final_url: Some("https://example.com/final/".to_string()),
                retro: true,
                pre_css: true,
            },
        );

        assert_eq!(out.header("content-type"), Some("text/html; charset=windows-1252"));
        assert_eq!(out.header("location"), Some("http://example.com/next"));
        assert!(out.header("alt-svc").is_none());
        let cookie = out.header("set-cookie").unwrap();
        assert!(!cookie.to_ascii_lowercase().contains("secure"));
        assert!(!cookie.to_ascii_lowercase().contains("samesite=none"));

        let body_latin1 = decode_latin1(&out.body);
        assert!(!body_latin1.contains("<script"));
        assert!(!body_latin1.contains("<style"));
        assert!(body_latin1.contains("<p>Fallback</p>"));
        assert!(body_latin1.contains("http://example.com/a"));
        assert!(!body_latin1.contains("onclick"));
        assert!(!body_latin1.contains("integrity"));
        assert!(body_latin1.contains(r##"href="#""##));
        assert!(body_latin1.contains(r#"<base href="http://example.com/final/">"#));
        assert!(body_latin1.contains(r#"charset="windows-1252""#));
        // Euro sign -> 0x80 in CP1252, Snowman U+2603 -> &#9731;
        assert!(out.body.contains(&0x80));
        assert!(body_latin1.contains("&#9731;"));

        let wire = build_guest_http_response(&out, HttpVersion::Http10);
        assert!(wire.starts_with(b"HTTP/1.0 200 OK\r\n"));
    }

    #[test]
    fn user_agent_and_google_helpers() {
        assert!(is_retro_user_agent(Some("Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)")));
        assert!(!is_retro_user_agent(Some(MODERN_USER_AGENT)));
        assert!(is_pre_css_user_agent(Some("Mozilla/2.0 (compatible; MSIE 2.0; Windows NT)")));
        assert!(!is_pre_css_user_agent(Some("Mozilla/4.0 (compatible; MSIE 6.0; Windows NT 5.1)")));
        assert!(is_google_host("www.google.com"));
        assert!(is_google_host("google.co.uk"));
        assert!(!is_google_host("evilgoogle.com"));
        assert_eq!(
            google_search_query("http://www.google.com/search?q=retro+web&hl=en"),
            Some("retro web".to_string())
        );
        assert!(is_google_home_path("http://www.google.com/"));
        assert!(!is_google_home_path("http://www.google.com/?q=test"));
    }

    #[test]
    fn google_images_apex_protocol_relative_lazy_and_accept_sanitization() {
        assert_eq!(
            canonicalize_google_asset_url("http://google.com/images/logo.gif"),
            "http://www.google.com/images/logo.gif"
        );
        assert_eq!(
            canonicalize_google_asset_url("https://www.google.com/images/logo.gif"),
            "https://www.google.com/images/logo.gif"
        );

        let filtered = filter_upstream_headers(
            &[
                (
                    "Accept".to_string(),
                    "image/avif, image/webp, image/svg+xml, image/png, */*;q=0.8".to_string(),
                ),
                ("Accept-Encoding".to_string(), "gzip, br".to_string()),
            ],
            Some(MODERN_USER_AGENT),
        );
        assert!(filtered.iter().all(|(k, _)| !k.eq_ignore_ascii_case("accept-encoding")));
        let accept = filtered
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case("accept"))
            .map(|(_, v)| v.as_str())
            .unwrap();
        assert!(!accept.contains("image/webp"));
        assert!(!accept.contains("image/avif"));
        assert!(!accept.contains("image/svg+xml"));
        assert!(accept.contains("image/png"));

        let resp = HttpResponse {
            status: 200,
            status_text: "OK".to_string(),
            headers: vec![
                ("Content-Type".to_string(), "text/html; charset=utf-8".to_string()),
                ("Location".to_string(), "//www.google.com/images/logo.gif".to_string()),
            ],
            body: concat!(
                "<html><body>",
                r#"<img src="//www.google.com/images/logo.gif" loading="lazy">"#,
                r#"<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://encrypted-tbn0.gstatic.com/images?q=tbn:123">"#,
                r#"<img srcset="//encrypted-tbn0.gstatic.com/a.webp 1x, //encrypted-tbn0.gstatic.com/a.jpg 2x">"#,
                "<style>body{background:url(//www.google.com/images/bg.png)}</style>",
                "</body></html>"
            )
            .as_bytes()
            .to_vec(),
            final_url: None,
        };
        let out = transform_response(
            &resp,
            &TransformOptions {
                request_url: "http://www.google.com/imghp".to_string(),
                final_url: None,
                retro: true,
                pre_css: false,
            },
        );
        assert_eq!(out.header("location"), Some("http://www.google.com/images/logo.gif"));
        let html = decode_latin1(&out.body);
        assert!(html.contains(r#"src="http://www.google.com/images/logo.gif""#));
        assert!(html.contains(r#"src="http://encrypted-tbn0.gstatic.com/images?q=tbn:123""#));
        assert!(html.contains(r#"src="http://encrypted-tbn0.gstatic.com/a.jpg""#));
        assert!(html.contains("url(http://www.google.com/images/bg.png)"));
        assert!(!html.contains("loading="));
    }
}
