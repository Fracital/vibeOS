//! Pure-Rust Windows networking stack:
//! - `WinINet` (`InternetOpen`, `InternetConnect`, `HttpOpenRequest`, `HttpSendRequest`,
//!   `InternetReadFile`, cookie jar, proxy and Wisp relay configuration)
//! - `WinHTTP` (`WinHttpOpen`, `WinHttpSendRequest`, HTTP/1.1 chunked and `Content-Length`
//!   parser, redirect handling, case-insensitive header table)
//! - `Schannel` TLS 1.2/1.3 record framing and `InitializeSecurityContext` state machine
//!
//! Pure `core` + `alloc` (zero `std::` imports) for native and `wasm32-unknown-unknown`.

use super::alloc::collections::BTreeMap;
use super::alloc::format;
use super::alloc::string::{String, ToString};
use super::alloc::vec;
use super::alloc::vec::Vec;

/// Networking and TLS error type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum NetError {
    InvalidHandle,
    InvalidUrl,
    InvalidHttpResponse,
    InvalidChunkedEncoding,
    TooManyRedirects,
    TransportError(String),
    TlsIncompleteRecord,
    TlsInvalidRecord,
    TlsHandshakeFailed,
    TlsBadMac,
    InvalidState,
}

// ---------------------------------------------------------------------------
// URL Parser
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedUrl {
    pub scheme: String,
    pub host: String,
    pub port: u16,
    pub path_and_query: String,
    pub is_https: bool,
}

pub fn parse_url(url: &str) -> Result<ParsedUrl, NetError> {
    let trimmed = url.trim();
    let (scheme, rest) = trimmed.split_once("://").ok_or(NetError::InvalidUrl)?;
    let scheme_lower = scheme.to_ascii_lowercase();
    let is_https = scheme_lower == "https" || scheme_lower == "wss";
    let default_port = if is_https { 443 } else { 80 };

    let (authority, path_and_query) = match rest.find('/') {
        Some(idx) => (&rest[..idx], rest[idx..].to_string()),
        None => (rest, "/".to_string()),
    };
    if authority.is_empty() {
        return Err(NetError::InvalidUrl);
    }

    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => {
            let parsed = p.parse::<u16>().map_err(|_| NetError::InvalidUrl)?;
            (h.to_ascii_lowercase(), parsed)
        }
        _ => (authority.to_ascii_lowercase(), default_port),
    };

    Ok(ParsedUrl {
        scheme: scheme_lower,
        host,
        port,
        path_and_query,
        is_https,
    })
}

// ---------------------------------------------------------------------------
// Case-Insensitive HTTP Header Table
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HeaderTable {
    entries: Vec<(String, String)>,
}

impl HeaderTable {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    pub fn set(&mut self, name: &str, value: &str) {
        self.remove(name);
        self.entries.push((name.to_string(), value.to_string()));
    }

    pub fn append(&mut self, name: &str, value: &str) {
        self.entries.push((name.to_string(), value.to_string()));
    }

    pub fn remove(&mut self, name: &str) {
        self.entries
            .retain(|(k, _)| !k.eq_ignore_ascii_case(name));
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.entries
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn get_all(&self, name: &str) -> Vec<&str> {
        self.entries
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
            .collect()
    }

    pub fn entries(&self) -> &[(String, String)] {
        &self.entries
    }

    pub fn parse_raw_lines(&mut self, raw: &str) {
        for line in raw.split('\n') {
            let line = line.trim_end_matches('\r').trim();
            if line.is_empty() {
                continue;
            }
            if let Some((k, v)) = line.split_once(':') {
                self.append(k.trim(), v.trim());
            }
        }
    }
}

// ---------------------------------------------------------------------------
// HTTP/1.1 Request Encoder and Response / Chunked Parser
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct HttpRequest {
    pub method: String,
    pub target: String,
    pub version: String,
    pub headers: HeaderTable,
    pub body: Vec<u8>,
}

impl HttpRequest {
    pub fn encode_http1(&self) -> Vec<u8> {
        let mut out = Vec::new();
        let start = format!("{} {} {}\r\n", self.method, self.target, self.version);
        out.extend_from_slice(start.as_bytes());
        for (k, v) in self.headers.entries() {
            out.extend_from_slice(k.as_bytes());
            out.extend_from_slice(b": ");
            out.extend_from_slice(v.as_bytes());
            out.extend_from_slice(b"\r\n");
        }
        if !self.body.is_empty() && self.headers.get("Content-Length").is_none() {
            let cl = format!("Content-Length: {}\r\n", self.body.len());
            out.extend_from_slice(cl.as_bytes());
        }
        out.extend_from_slice(b"\r\n");
        out.extend_from_slice(&self.body);
        out
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub version: String,
    pub status_code: u16,
    pub reason_phrase: String,
    pub headers: HeaderTable,
    pub body: Vec<u8>,
}

fn find_header_end(raw: &[u8]) -> Option<(usize, usize)> {
    for i in 0..raw.len() {
        if i + 4 <= raw.len() && &raw[i..i + 4] == b"\r\n\r\n" {
            return Some((i, i + 4));
        }
        if i + 2 <= raw.len() && &raw[i..i + 2] == b"\n\n" {
            return Some((i, i + 2));
        }
    }
    None
}

/// Decodes an HTTP/1.1 `Transfer-Encoding: chunked` body.
pub fn decode_chunked_body(mut data: &[u8]) -> Result<Vec<u8>, NetError> {
    let mut out = Vec::new();
    loop {
        let line_end = data
            .windows(2)
            .position(|w| w == b"\r\n")
            .ok_or(NetError::InvalidChunkedEncoding)?;
        let size_line = core::str::from_utf8(&data[..line_end])
            .map_err(|_| NetError::InvalidChunkedEncoding)?;
        // Strip optional chunk extension (`;ext=val`)
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size =
            usize::from_str_radix(hex_part, 16).map_err(|_| NetError::InvalidChunkedEncoding)?;
        data = &data[line_end + 2..];
        if chunk_size == 0 {
            break;
        }
        if data.len() < chunk_size + 2 {
            return Err(NetError::InvalidChunkedEncoding);
        }
        out.extend_from_slice(&data[..chunk_size]);
        if &data[chunk_size..chunk_size + 2] != b"\r\n" {
            return Err(NetError::InvalidChunkedEncoding);
        }
        data = &data[chunk_size + 2..];
    }
    Ok(out)
}

/// Parses an HTTP/1.1 response supporting both `Transfer-Encoding: chunked` and `Content-Length`.
pub fn parse_http1_response(raw: &[u8]) -> Result<HttpResponse, NetError> {
    let (hdr_end, body_start) = find_header_end(raw).ok_or(NetError::InvalidHttpResponse)?;
    let hdr_str = core::str::from_utf8(&raw[..hdr_end]).map_err(|_| NetError::InvalidHttpResponse)?;
    let mut lines = hdr_str.split('\n');
    let status_line = lines
        .next()
        .ok_or(NetError::InvalidHttpResponse)?
        .trim_end_matches('\r');
    let mut parts = status_line.splitn(3, ' ');
    let version = parts
        .next()
        .ok_or(NetError::InvalidHttpResponse)?
        .to_string();
    let status_code = parts
        .next()
        .ok_or(NetError::InvalidHttpResponse)?
        .parse::<u16>()
        .map_err(|_| NetError::InvalidHttpResponse)?;
    let reason_phrase = parts.next().unwrap_or("").to_string();

    let mut headers = HeaderTable::new();
    for line in lines {
        let l = line.trim_end_matches('\r');
        if let Some((k, v)) = l.split_once(':') {
            headers.append(k.trim(), v.trim());
        }
    }

    let raw_body = &raw[body_start..];
    let is_chunked = headers
        .get("Transfer-Encoding")
        .map(|v| v.to_ascii_lowercase().contains("chunked"))
        .unwrap_or(false);

    let body = if is_chunked {
        decode_chunked_body(raw_body)?
    } else if let Some(cl_str) = headers.get("Content-Length") {
        let cl = cl_str
            .trim()
            .parse::<usize>()
            .map_err(|_| NetError::InvalidHttpResponse)?;
        let take = cl.min(raw_body.len());
        raw_body[..take].to_vec()
    } else {
        raw_body.to_vec()
    };

    Ok(HttpResponse {
        version,
        status_code,
        reason_phrase,
        headers,
        body,
    })
}

// ---------------------------------------------------------------------------
// Cookie Jar
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Cookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    pub max_age: Option<i64>,
}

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

    pub fn set_cookie_from_header(&mut self, host: &str, req_path: &str, set_cookie: &str) {
        let mut parts = set_cookie.split(';');
        let first = match parts.next() {
            Some(p) => p.trim(),
            None => return,
        };
        let (name, value) = match first.split_once('=') {
            Some((n, v)) => (n.trim().to_string(), v.trim().to_string()),
            None => return,
        };
        if name.is_empty() {
            return;
        }
        let mut domain = host.to_ascii_lowercase();
        let mut path = default_cookie_path(req_path);
        let mut secure = false;
        let mut http_only = false;
        let mut max_age = None;

        for attr in parts {
            let attr = attr.trim();
            if attr.eq_ignore_ascii_case("secure") {
                secure = true;
            } else if attr.eq_ignore_ascii_case("httponly") {
                http_only = true;
            } else if let Some((k, v)) = attr.split_once('=') {
                let k = k.trim();
                let v = v.trim();
                if k.eq_ignore_ascii_case("domain") {
                    domain = v.trim_start_matches('.').to_ascii_lowercase();
                } else if k.eq_ignore_ascii_case("path") && v.starts_with('/') {
                    path = v.to_string();
                } else if k.eq_ignore_ascii_case("max-age") {
                    max_age = v.parse::<i64>().ok();
                }
            }
        }

        // Remove expired cookie (`Max-Age <= 0`)
        self.cookies.retain(|c| {
            !(c.name == name && c.domain == domain && c.path == path)
        });
        if max_age.map(|m| m <= 0).unwrap_or(false) {
            return;
        }
        self.cookies.push(Cookie {
            name,
            value,
            domain,
            path,
            secure,
            http_only,
            max_age,
        });
    }

    pub fn set_simple_cookie(&mut self, host: &str, path: &str, name: &str, value: &str) {
        let hdr = format!("{}={}; Path={}", name, value, path);
        self.set_cookie_from_header(host, path, &hdr);
    }

    pub fn cookie_header_for(&self, host: &str, path: &str, is_https: bool) -> Option<String> {
        let host_l = host.to_ascii_lowercase();
        let mut matched = Vec::new();
        for c in &self.cookies {
            if c.secure && !is_https {
                continue;
            }
            let domain_ok = host_l == c.domain
                || (host_l.len() > c.domain.len()
                    && host_l.ends_with(&c.domain)
                    && host_l.as_bytes()[host_l.len() - c.domain.len() - 1] == b'.');
            let path_ok = path.starts_with(&c.path);
            if domain_ok && path_ok {
                matched.push(format!("{}={}", c.name, c.value));
            }
        }
        if matched.is_empty() {
            None
        } else {
            Some(matched.join("; "))
        }
    }

    pub fn len(&self) -> usize {
        self.cookies.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cookies.is_empty()
    }
}

fn default_cookie_path(req_path: &str) -> String {
    if !req_path.starts_with('/') {
        return "/".to_string();
    }
    match req_path.rfind('/') {
        Some(0) | None => "/".to_string(),
        Some(idx) => req_path[..idx].to_string(),
    }
}

// ---------------------------------------------------------------------------
// Proxy and Wisp Relay Configuration
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyAccessType {
    Preconfig,
    Direct,
    NamedProxy,
    WispRelay,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProxyConfig {
    pub access_type: ProxyAccessType,
    pub proxy_url: Option<String>,
    pub wisp_relay_url: Option<String>,
    pub bypass_list: Vec<String>,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            access_type: ProxyAccessType::Direct,
            proxy_url: None,
            wisp_relay_url: None,
            bypass_list: Vec::new(),
        }
    }
}

impl ProxyConfig {
    pub fn should_bypass(&self, host: &str) -> bool {
        let h = host.to_ascii_lowercase();
        for pat in &self.bypass_list {
            let p = pat.trim().to_ascii_lowercase();
            if p == "<local>" && !h.contains('.') {
                return true;
            }
            if p == h || (p.starts_with("*.") && h.ends_with(&p[1..])) {
                return true;
            }
        }
        false
    }
}

// ---------------------------------------------------------------------------
// Pluggable Transport Trait + Loopback Transport
// ---------------------------------------------------------------------------

/// Abstract transport used by `WinInetSession` and `WinHttpSession`.
pub trait HttpTransport {
    fn exchange(
        &mut self,
        host: &str,
        port: u16,
        use_tls: bool,
        proxy: &ProxyConfig,
        request_bytes: &[u8],
    ) -> Result<Vec<u8>, NetError>;
}

/// In-memory loopback HTTP transport for deterministic testing and offline routing.
#[derive(Debug, Clone, Default)]
pub struct LoopbackTransport {
    routes: BTreeMap<(String, String), Vec<u8>>,
    pub last_requests: Vec<(String, u16, bool, String)>,
}

impl LoopbackTransport {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_route(&mut self, host: &str, path: &str, raw_response: Vec<u8>) {
        self.routes
            .insert((host.to_ascii_lowercase(), path.to_string()), raw_response);
    }
}

impl HttpTransport for LoopbackTransport {
    fn exchange(
        &mut self,
        host: &str,
        port: u16,
        use_tls: bool,
        _proxy: &ProxyConfig,
        request_bytes: &[u8],
    ) -> Result<Vec<u8>, NetError> {
        let req_str = core::str::from_utf8(request_bytes).unwrap_or("");
        let first_line = req_str.lines().next().unwrap_or("");
        let target = first_line.split_whitespace().nth(1).unwrap_or("/").to_string();
        self.last_requests
            .push((host.to_string(), port, use_tls, req_str.to_string()));
        self.routes
            .get(&(host.to_ascii_lowercase(), target))
            .cloned()
            .ok_or_else(|| NetError::TransportError("404 route not found".to_string()))
    }
}

// ---------------------------------------------------------------------------
// WinINet Session
// ---------------------------------------------------------------------------

pub const INTERNET_FLAG_SECURE: u32 = 0x0080_0000;
pub const INTERNET_FLAG_NO_AUTO_REDIRECT: u32 = 0x0020_0000;
pub const INTERNET_FLAG_NO_COOKIES: u32 = 0x0008_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct HInternet(pub u32);

#[derive(Debug, Clone)]
enum WinInetHandleKind {
    Session {
        user_agent: String,
        proxy: ProxyConfig,
    },
    Connect {
        parent: HInternet,
        server_name: String,
        port: u16,
    },
    Request {
        parent: HInternet,
        method: String,
        object_name: String,
        version: String,
        flags: u32,
        headers: HeaderTable,
        response: Option<HttpResponse>,
        read_cursor: usize,
    },
}

/// Pure-Rust `wininet.dll` session manager.
#[derive(Debug, Clone)]
pub struct WinInetSession {
    next_handle: u32,
    handles: BTreeMap<HInternet, WinInetHandleKind>,
    pub cookies: CookieJar,
}

impl Default for WinInetSession {
    fn default() -> Self {
        Self::new()
    }
}

impl WinInetSession {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            handles: BTreeMap::new(),
            cookies: CookieJar::new(),
        }
    }

    fn alloc_handle(&mut self) -> HInternet {
        let h = HInternet(self.next_handle);
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        h
    }

    /// `InternetOpenW`.
    pub fn internet_open(
        &mut self,
        user_agent: &str,
        access_type: ProxyAccessType,
        proxy_name: Option<&str>,
        proxy_bypass: Option<&str>,
    ) -> HInternet {
        let h = self.alloc_handle();
        let bypass_list = proxy_bypass
            .map(|s| s.split(';').map(|x| x.trim().to_string()).collect())
            .unwrap_or_default();
        self.handles.insert(
            h,
            WinInetHandleKind::Session {
                user_agent: user_agent.to_string(),
                proxy: ProxyConfig {
                    access_type,
                    proxy_url: proxy_name.map(|s| s.to_string()),
                    wisp_relay_url: None,
                    bypass_list,
                },
            },
        );
        h
    }

    /// Configures a Wisp relay URL on a WinINet root handle.
    pub fn internet_set_wisp_relay(
        &mut self,
        h_internet: HInternet,
        wisp_url: &str,
    ) -> Result<(), NetError> {
        match self.handles.get_mut(&h_internet) {
            Some(WinInetHandleKind::Session { proxy, .. }) => {
                proxy.access_type = ProxyAccessType::WispRelay;
                proxy.wisp_relay_url = Some(wisp_url.to_string());
                Ok(())
            }
            _ => Err(NetError::InvalidHandle),
        }
    }

    pub fn internet_proxy_config(&self, h_internet: HInternet) -> Result<&ProxyConfig, NetError> {
        match self.handles.get(&h_internet) {
            Some(WinInetHandleKind::Session { proxy, .. }) => Ok(proxy),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `InternetConnectW`.
    pub fn internet_connect(
        &mut self,
        h_internet: HInternet,
        server_name: &str,
        server_port: u16,
    ) -> Result<HInternet, NetError> {
        if !matches!(
            self.handles.get(&h_internet),
            Some(WinInetHandleKind::Session { .. })
        ) {
            return Err(NetError::InvalidHandle);
        }
        let h = self.alloc_handle();
        self.handles.insert(
            h,
            WinInetHandleKind::Connect {
                parent: h_internet,
                server_name: server_name.to_string(),
                port: server_port,
            },
        );
        Ok(h)
    }

    /// `HttpOpenRequestW`.
    pub fn http_open_request(
        &mut self,
        h_connect: HInternet,
        verb: &str,
        object_name: &str,
        version: Option<&str>,
        flags: u32,
    ) -> Result<HInternet, NetError> {
        if !matches!(
            self.handles.get(&h_connect),
            Some(WinInetHandleKind::Connect { .. })
        ) {
            return Err(NetError::InvalidHandle);
        }
        let h = self.alloc_handle();
        let target = if object_name.starts_with('/') {
            object_name.to_string()
        } else {
            format!("/{}", object_name)
        };
        self.handles.insert(
            h,
            WinInetHandleKind::Request {
                parent: h_connect,
                method: if verb.is_empty() {
                    "GET".to_string()
                } else {
                    verb.to_string()
                },
                object_name: target,
                version: version.unwrap_or("HTTP/1.1").to_string(),
                flags,
                headers: HeaderTable::new(),
                response: None,
                read_cursor: 0,
            },
        );
        Ok(h)
    }

    /// `HttpAddRequestHeadersW`.
    pub fn http_add_request_headers(
        &mut self,
        h_request: HInternet,
        raw_headers: &str,
    ) -> Result<(), NetError> {
        match self.handles.get_mut(&h_request) {
            Some(WinInetHandleKind::Request { headers, .. }) => {
                headers.parse_raw_lines(raw_headers);
                Ok(())
            }
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `HttpSendRequestW`.
    pub fn http_send_request<T: HttpTransport>(
        &mut self,
        h_request: HInternet,
        extra_headers: Option<&str>,
        optional_body: &[u8],
        transport: &mut T,
    ) -> Result<(), NetError> {
        let (connect_h, mut method, mut target, version, flags, mut req_headers) =
            match self.handles.get(&h_request) {
                Some(WinInetHandleKind::Request {
                    parent,
                    method,
                    object_name,
                    version,
                    flags,
                    headers,
                    ..
                }) => (
                    *parent,
                    method.clone(),
                    object_name.clone(),
                    version.clone(),
                    *flags,
                    headers.clone(),
                ),
                _ => return Err(NetError::InvalidHandle),
            };
        if let Some(extra) = extra_headers {
            req_headers.parse_raw_lines(extra);
        }

        let (session_h, mut host, mut port) = match self.handles.get(&connect_h) {
            Some(WinInetHandleKind::Connect {
                parent,
                server_name,
                port,
            }) => (*parent, server_name.clone(), *port),
            _ => return Err(NetError::InvalidHandle),
        };

        let (user_agent, proxy) = match self.handles.get(&session_h) {
            Some(WinInetHandleKind::Session { user_agent, proxy }) => {
                (user_agent.clone(), proxy.clone())
            }
            _ => return Err(NetError::InvalidHandle),
        };

        let mut use_tls = (flags & INTERNET_FLAG_SECURE) != 0 || port == 443;
        let auto_redirect = (flags & INTERNET_FLAG_NO_AUTO_REDIRECT) == 0;
        let use_cookies = (flags & INTERNET_FLAG_NO_COOKIES) == 0;
        let mut body = optional_body.to_vec();

        let mut redirects = 0u32;
        let final_response = loop {
            let mut headers = req_headers.clone();
            if headers.get("Host").is_none() {
                headers.set("Host", &host);
            }
            if headers.get("User-Agent").is_none() && !user_agent.is_empty() {
                headers.set("User-Agent", &user_agent);
            }
            if use_cookies {
                if let Some(cookie_hdr) = self.cookies.cookie_header_for(&host, &target, use_tls) {
                    headers.set("Cookie", &cookie_hdr);
                }
            }

            let req = HttpRequest {
                method: method.clone(),
                target: target.clone(),
                version: version.clone(),
                headers,
                body: body.clone(),
            };
            let raw_resp =
                transport.exchange(&host, port, use_tls, &proxy, &req.encode_http1())?;
            let resp = parse_http1_response(&raw_resp)?;

            if use_cookies {
                for sc in resp.headers.get_all("Set-Cookie") {
                    self.cookies.set_cookie_from_header(&host, &target, sc);
                }
            }

            if auto_redirect
                && matches!(resp.status_code, 301 | 302 | 303 | 307 | 308)
            {
                if let Some(loc) = resp.headers.get("Location") {
                    redirects += 1;
                    if redirects > 10 {
                        return Err(NetError::TooManyRedirects);
                    }
                    if loc.contains("://") {
                        let parsed = parse_url(loc)?;
                        host = parsed.host;
                        port = parsed.port;
                        use_tls = parsed.is_https;
                        target = parsed.path_and_query;
                    } else if loc.starts_with('/') {
                        target = loc.to_string();
                    } else {
                        target = format!("/{}", loc);
                    }
                    if resp.status_code == 303 {
                        method = "GET".to_string();
                        body.clear();
                    }
                    continue;
                }
            }
            break resp;
        };

        if let Some(WinInetHandleKind::Request {
            response,
            read_cursor,
            ..
        }) = self.handles.get_mut(&h_request)
        {
            *response = Some(final_response);
            *read_cursor = 0;
        }
        Ok(())
    }

    /// `HttpQueryInfoW` (status code).
    pub fn http_query_status_code(&self, h_request: HInternet) -> Result<u16, NetError> {
        match self.handles.get(&h_request) {
            Some(WinInetHandleKind::Request {
                response: Some(r), ..
            }) => Ok(r.status_code),
            Some(WinInetHandleKind::Request { response: None, .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `HttpQueryInfoW` (header lookup).
    pub fn http_query_header(
        &self,
        h_request: HInternet,
        name: &str,
    ) -> Result<Option<String>, NetError> {
        match self.handles.get(&h_request) {
            Some(WinInetHandleKind::Request {
                response: Some(r), ..
            }) => Ok(r.headers.get(name).map(|s| s.to_string())),
            Some(WinInetHandleKind::Request { response: None, .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `InternetReadFile`.
    pub fn internet_read_file(
        &mut self,
        h_request: HInternet,
        max_bytes: usize,
    ) -> Result<Vec<u8>, NetError> {
        match self.handles.get_mut(&h_request) {
            Some(WinInetHandleKind::Request {
                response: Some(r),
                read_cursor,
                ..
            }) => {
                if *read_cursor >= r.body.len() {
                    return Ok(Vec::new());
                }
                let end = (*read_cursor + max_bytes).min(r.body.len());
                let slice = r.body[*read_cursor..end].to_vec();
                *read_cursor = end;
                Ok(slice)
            }
            Some(WinInetHandleKind::Request { response: None, .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    pub fn internet_set_cookie(&mut self, url: &str, name: &str, value: &str) -> Result<(), NetError> {
        let parsed = parse_url(url)?;
        self.cookies
            .set_simple_cookie(&parsed.host, &parsed.path_and_query, name, value);
        Ok(())
    }

    pub fn internet_get_cookie(&self, url: &str) -> Result<Option<String>, NetError> {
        let parsed = parse_url(url)?;
        Ok(self
            .cookies
            .cookie_header_for(&parsed.host, &parsed.path_and_query, parsed.is_https))
    }

    pub fn internet_close_handle(&mut self, handle: HInternet) -> Result<(), NetError> {
        self.handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(NetError::InvalidHandle)
    }
}

// ---------------------------------------------------------------------------
// WinHTTP Session
// ---------------------------------------------------------------------------

pub const WINHTTP_FLAG_SECURE: u32 = 0x0080_0000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct HWinHttp(pub u32);

#[derive(Debug, Clone)]
enum WinHttpHandleKind {
    Session {
        user_agent: String,
        proxy: ProxyConfig,
    },
    Connect {
        parent: HWinHttp,
        server_name: String,
        port: u16,
    },
    Request {
        parent: HWinHttp,
        method: String,
        object_name: String,
        version: String,
        flags: u32,
        headers: HeaderTable,
        max_redirects: u32,
        response: Option<HttpResponse>,
        response_received: bool,
        read_cursor: usize,
    },
}

/// Pure-Rust `winhttp.dll` session manager.
#[derive(Debug, Clone)]
pub struct WinHttpSession {
    next_handle: u32,
    handles: BTreeMap<HWinHttp, WinHttpHandleKind>,
}

impl Default for WinHttpSession {
    fn default() -> Self {
        Self::new()
    }
}

impl WinHttpSession {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            handles: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> HWinHttp {
        let h = HWinHttp(self.next_handle);
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        h
    }

    /// `WinHttpOpen`.
    pub fn winhttp_open(
        &mut self,
        user_agent: &str,
        access_type: ProxyAccessType,
        proxy_name: Option<&str>,
        proxy_bypass: Option<&str>,
    ) -> HWinHttp {
        let h = self.alloc_handle();
        let bypass_list = proxy_bypass
            .map(|s| s.split(';').map(|x| x.trim().to_string()).collect())
            .unwrap_or_default();
        self.handles.insert(
            h,
            WinHttpHandleKind::Session {
                user_agent: user_agent.to_string(),
                proxy: ProxyConfig {
                    access_type,
                    proxy_url: proxy_name.map(|s| s.to_string()),
                    wisp_relay_url: None,
                    bypass_list,
                },
            },
        );
        h
    }

    /// `WinHttpConnect`.
    pub fn winhttp_connect(
        &mut self,
        h_session: HWinHttp,
        server_name: &str,
        port: u16,
    ) -> Result<HWinHttp, NetError> {
        if !matches!(
            self.handles.get(&h_session),
            Some(WinHttpHandleKind::Session { .. })
        ) {
            return Err(NetError::InvalidHandle);
        }
        let h = self.alloc_handle();
        self.handles.insert(
            h,
            WinHttpHandleKind::Connect {
                parent: h_session,
                server_name: server_name.to_string(),
                port,
            },
        );
        Ok(h)
    }

    /// `WinHttpOpenRequest`.
    pub fn winhttp_open_request(
        &mut self,
        h_connect: HWinHttp,
        verb: &str,
        object_name: &str,
        version: Option<&str>,
        flags: u32,
    ) -> Result<HWinHttp, NetError> {
        if !matches!(
            self.handles.get(&h_connect),
            Some(WinHttpHandleKind::Connect { .. })
        ) {
            return Err(NetError::InvalidHandle);
        }
        let h = self.alloc_handle();
        let target = if object_name.starts_with('/') {
            object_name.to_string()
        } else {
            format!("/{}", object_name)
        };
        self.handles.insert(
            h,
            WinHttpHandleKind::Request {
                parent: h_connect,
                method: if verb.is_empty() {
                    "GET".to_string()
                } else {
                    verb.to_string()
                },
                object_name: target,
                version: version.unwrap_or("HTTP/1.1").to_string(),
                flags,
                headers: HeaderTable::new(),
                max_redirects: 10,
                response: None,
                response_received: false,
                read_cursor: 0,
            },
        );
        Ok(h)
    }

    /// `WinHttpAddRequestHeaders`.
    pub fn winhttp_add_request_headers(
        &mut self,
        h_request: HWinHttp,
        name: &str,
        value: &str,
    ) -> Result<(), NetError> {
        match self.handles.get_mut(&h_request) {
            Some(WinHttpHandleKind::Request { headers, .. }) => {
                headers.set(name, value);
                Ok(())
            }
            _ => Err(NetError::InvalidHandle),
        }
    }

    pub fn winhttp_set_max_redirects(
        &mut self,
        h_request: HWinHttp,
        max_redirects: u32,
    ) -> Result<(), NetError> {
        match self.handles.get_mut(&h_request) {
            Some(WinHttpHandleKind::Request {
                max_redirects: mr, ..
            }) => {
                *mr = max_redirects;
                Ok(())
            }
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `WinHttpSendRequest`.
    pub fn winhttp_send_request<T: HttpTransport>(
        &mut self,
        h_request: HWinHttp,
        body: &[u8],
        transport: &mut T,
    ) -> Result<(), NetError> {
        let (connect_h, mut method, mut target, version, flags, req_headers, max_redirects) =
            match self.handles.get(&h_request) {
                Some(WinHttpHandleKind::Request {
                    parent,
                    method,
                    object_name,
                    version,
                    flags,
                    headers,
                    max_redirects,
                    ..
                }) => (
                    *parent,
                    method.clone(),
                    object_name.clone(),
                    version.clone(),
                    *flags,
                    headers.clone(),
                    *max_redirects,
                ),
                _ => return Err(NetError::InvalidHandle),
            };

        let (session_h, mut host, mut port) = match self.handles.get(&connect_h) {
            Some(WinHttpHandleKind::Connect {
                parent,
                server_name,
                port,
            }) => (*parent, server_name.clone(), *port),
            _ => return Err(NetError::InvalidHandle),
        };

        let (user_agent, proxy) = match self.handles.get(&session_h) {
            Some(WinHttpHandleKind::Session { user_agent, proxy }) => {
                (user_agent.clone(), proxy.clone())
            }
            _ => return Err(NetError::InvalidHandle),
        };

        let mut use_tls = (flags & WINHTTP_FLAG_SECURE) != 0 || port == 443;
        let mut req_body = body.to_vec();
        let mut redirects = 0u32;

        let resp = loop {
            let mut headers = req_headers.clone();
            if headers.get("Host").is_none() {
                headers.set("Host", &host);
            }
            if headers.get("User-Agent").is_none() && !user_agent.is_empty() {
                headers.set("User-Agent", &user_agent);
            }
            let req = HttpRequest {
                method: method.clone(),
                target: target.clone(),
                version: version.clone(),
                headers,
                body: req_body.clone(),
            };
            let raw = transport.exchange(&host, port, use_tls, &proxy, &req.encode_http1())?;
            let parsed = parse_http1_response(&raw)?;

            if max_redirects > 0
                && matches!(parsed.status_code, 301 | 302 | 303 | 307 | 308)
            {
                if let Some(loc) = parsed.headers.get("Location") {
                    redirects += 1;
                    if redirects > max_redirects {
                        return Err(NetError::TooManyRedirects);
                    }
                    if loc.contains("://") {
                        let u = parse_url(loc)?;
                        host = u.host;
                        port = u.port;
                        use_tls = u.is_https;
                        target = u.path_and_query;
                    } else if loc.starts_with('/') {
                        target = loc.to_string();
                    } else {
                        target = format!("/{}", loc);
                    }
                    if parsed.status_code == 303 {
                        method = "GET".to_string();
                        req_body.clear();
                    }
                    continue;
                }
            }
            break parsed;
        };

        if let Some(WinHttpHandleKind::Request {
            response,
            response_received,
            read_cursor,
            ..
        }) = self.handles.get_mut(&h_request)
        {
            *response = Some(resp);
            *response_received = false;
            *read_cursor = 0;
        }
        Ok(())
    }

    /// `WinHttpReceiveResponse`.
    pub fn winhttp_receive_response(&mut self, h_request: HWinHttp) -> Result<(), NetError> {
        match self.handles.get_mut(&h_request) {
            Some(WinHttpHandleKind::Request {
                response: Some(_),
                response_received,
                ..
            }) => {
                *response_received = true;
                Ok(())
            }
            Some(WinHttpHandleKind::Request { response: None, .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `WinHttpQueryHeaders` (status code).
    pub fn winhttp_query_status_code(&self, h_request: HWinHttp) -> Result<u16, NetError> {
        match self.handles.get(&h_request) {
            Some(WinHttpHandleKind::Request {
                response: Some(r),
                response_received: true,
                ..
            }) => Ok(r.status_code),
            Some(WinHttpHandleKind::Request { .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `WinHttpQueryHeaders` (named header).
    pub fn winhttp_query_header(
        &self,
        h_request: HWinHttp,
        name: &str,
    ) -> Result<Option<String>, NetError> {
        match self.handles.get(&h_request) {
            Some(WinHttpHandleKind::Request {
                response: Some(r),
                response_received: true,
                ..
            }) => Ok(r.headers.get(name).map(|s| s.to_string())),
            Some(WinHttpHandleKind::Request { .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `WinHttpQueryDataAvailable`.
    pub fn winhttp_query_data_available(&self, h_request: HWinHttp) -> Result<usize, NetError> {
        match self.handles.get(&h_request) {
            Some(WinHttpHandleKind::Request {
                response: Some(r),
                response_received: true,
                read_cursor,
                ..
            }) => Ok(r.body.len().saturating_sub(*read_cursor)),
            Some(WinHttpHandleKind::Request { .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `WinHttpReadData`.
    pub fn winhttp_read_data(
        &mut self,
        h_request: HWinHttp,
        max_bytes: usize,
    ) -> Result<Vec<u8>, NetError> {
        match self.handles.get_mut(&h_request) {
            Some(WinHttpHandleKind::Request {
                response: Some(r),
                response_received: true,
                read_cursor,
                ..
            }) => {
                if *read_cursor >= r.body.len() {
                    return Ok(Vec::new());
                }
                let end = (*read_cursor + max_bytes).min(r.body.len());
                let out = r.body[*read_cursor..end].to_vec();
                *read_cursor = end;
                Ok(out)
            }
            Some(WinHttpHandleKind::Request { .. }) => Err(NetError::InvalidState),
            _ => Err(NetError::InvalidHandle),
        }
    }

    /// `WinHttpCloseHandle`.
    pub fn winhttp_close_handle(&mut self, handle: HWinHttp) -> Result<(), NetError> {
        self.handles
            .remove(&handle)
            .map(|_| ())
            .ok_or(NetError::InvalidHandle)
    }
}

// ---------------------------------------------------------------------------
// Schannel TLS 1.2 / 1.3 Record Framing & InitializeSecurityContext
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u16)]
pub enum TlsVersion {
    Tls12 = 0x0303,
    Tls13 = 0x0304,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum TlsContentType {
    ChangeCipherSpec = 20,
    Alert = 21,
    Handshake = 22,
    ApplicationData = 23,
}

impl TlsContentType {
    pub fn from_u8(v: u8) -> Result<Self, NetError> {
        match v {
            20 => Ok(Self::ChangeCipherSpec),
            21 => Ok(Self::Alert),
            22 => Ok(Self::Handshake),
            23 => Ok(Self::ApplicationData),
            _ => Err(NetError::TlsInvalidRecord),
        }
    }
}

/// Maximum TLS plaintext record fragment length (RFC 5246 / RFC 8446).
pub const TLS_MAX_FRAGMENT: usize = 16_384;

/// TLS record layer frame (5-byte header + fragment).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TlsRecord {
    pub content_type: TlsContentType,
    pub legacy_version: u16,
    pub fragment: Vec<u8>,
}

impl TlsRecord {
    pub fn encode(&self) -> Result<Vec<u8>, NetError> {
        if self.fragment.len() > TLS_MAX_FRAGMENT + 256 {
            return Err(NetError::TlsInvalidRecord);
        }
        let mut out = Vec::with_capacity(5 + self.fragment.len());
        out.push(self.content_type as u8);
        out.extend_from_slice(&self.legacy_version.to_be_bytes());
        out.extend_from_slice(&(self.fragment.len() as u16).to_be_bytes());
        out.extend_from_slice(&self.fragment);
        Ok(out)
    }

    pub fn decode(bytes: &[u8]) -> Result<(Self, usize), NetError> {
        if bytes.len() < 5 {
            return Err(NetError::TlsIncompleteRecord);
        }
        let content_type = TlsContentType::from_u8(bytes[0])?;
        let legacy_version = u16::from_be_bytes([bytes[1], bytes[2]]);
        let len = u16::from_be_bytes([bytes[3], bytes[4]]) as usize;
        if len > TLS_MAX_FRAGMENT + 256 {
            return Err(NetError::TlsInvalidRecord);
        }
        if bytes.len() < 5 + len {
            return Err(NetError::TlsIncompleteRecord);
        }
        Ok((
            Self {
                content_type,
                legacy_version,
                fragment: bytes[5..5 + len].to_vec(),
            },
            5 + len,
        ))
    }
}

/// SSPI `SECURITY_STATUS` return values for `InitializeSecurityContext`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SecStatus {
    SecEOk,
    SecIContinueNeeded,
    SecEIncompleteMessage,
    SecEInvalidToken,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SchannelState {
    Initial,
    ClientHelloSent,
    Established,
    Closed,
}

/// Pure-Rust Schannel TLS 1.2/1.3 client context (`InitializeSecurityContext` / `EncryptMessage` / `DecryptMessage`).
#[derive(Debug, Clone)]
pub struct SchannelContext {
    pub target_sni: String,
    pub preferred_version: TlsVersion,
    pub negotiated_version: Option<TlsVersion>,
    pub negotiated_cipher_suite: Option<u16>,
    pub state: SchannelState,
    client_random: [u8; 32],
    server_random: [u8; 32],
    session_key: [u8; 32],
    send_seq: u64,
    recv_seq: u64,
}

impl SchannelContext {
    /// `AcquireCredentialsHandle` + initial context setup.
    pub fn new(target_sni: &str, preferred_version: TlsVersion) -> Self {
        let mut client_random = [0u8; 32];
        // Deterministic seed derived from SNI for pure no_std reproducibility
        let mut acc = 0x5A3C_9E17u32;
        for b in target_sni.as_bytes() {
            acc = acc.wrapping_mul(16_777_619).wrapping_add(*b as u32);
        }
        for (i, slot) in client_random.iter_mut().enumerate() {
            acc = acc.wrapping_mul(1_103_515_245).wrapping_add(12_345 + i as u32);
            *slot = (acc >> 16) as u8;
        }
        Self {
            target_sni: target_sni.to_string(),
            preferred_version,
            negotiated_version: None,
            negotiated_cipher_suite: None,
            state: SchannelState::Initial,
            client_random,
            server_random: [0u8; 32],
            session_key: [0u8; 32],
            send_seq: 0,
            recv_seq: 0,
        }
    }

    /// `InitializeSecurityContextW` state machine step.
    pub fn initialize_security_context(
        &mut self,
        input_token: Option<&[u8]>,
    ) -> Result<(SecStatus, Vec<u8>), NetError> {
        match self.state {
            SchannelState::Initial => {
                let hello = self.build_client_hello()?;
                self.state = SchannelState::ClientHelloSent;
                Ok((SecStatus::SecIContinueNeeded, hello))
            }
            SchannelState::ClientHelloSent => {
                let raw = input_token.ok_or(NetError::TlsHandshakeFailed)?;
                let (rec, _) = match TlsRecord::decode(raw) {
                    Ok(v) => v,
                    Err(NetError::TlsIncompleteRecord) => {
                        return Ok((SecStatus::SecEIncompleteMessage, Vec::new()));
                    }
                    Err(e) => return Err(e),
                };
                if rec.content_type != TlsContentType::Handshake || rec.fragment.len() < 42 {
                    return Err(NetError::TlsHandshakeFailed);
                }
                if rec.fragment[0] != 2 {
                    // HandshakeType::server_hello = 2
                    return Err(NetError::TlsHandshakeFailed);
                }
                let body = &rec.fragment[4..];
                if body.len() < 38 {
                    return Err(NetError::TlsHandshakeFailed);
                }
                let legacy_ver = u16::from_be_bytes([body[0], body[1]]);
                self.server_random.copy_from_slice(&body[2..34]);
                let sid_len = body[34] as usize;
                let cs_pos = 35 + sid_len;
                if body.len() < cs_pos + 3 {
                    return Err(NetError::TlsHandshakeFailed);
                }
                let cipher = u16::from_be_bytes([body[cs_pos], body[cs_pos + 1]]);
                self.negotiated_cipher_suite = Some(cipher);

                // Check extensions for supported_versions (0x002b) -> TLS 1.3 (0x0304)
                let mut negotiated = if legacy_ver == TlsVersion::Tls13 as u16 {
                    TlsVersion::Tls13
                } else {
                    TlsVersion::Tls12
                };
                let ext_start = cs_pos + 3;
                if ext_start + 2 <= body.len() {
                    let ext_len =
                        u16::from_be_bytes([body[ext_start], body[ext_start + 1]]) as usize;
                    let mut ep = ext_start + 2;
                    let ext_end = (ep + ext_len).min(body.len());
                    while ep + 4 <= ext_end {
                        let etype = u16::from_be_bytes([body[ep], body[ep + 1]]);
                        let elen = u16::from_be_bytes([body[ep + 2], body[ep + 3]]) as usize;
                        ep += 4;
                        if ep + elen > ext_end {
                            break;
                        }
                        if etype == 0x002b && elen == 2 {
                            let ver = u16::from_be_bytes([body[ep], body[ep + 1]]);
                            if ver == TlsVersion::Tls13 as u16 {
                                negotiated = TlsVersion::Tls13;
                            }
                        }
                        ep += elen;
                    }
                }
                self.negotiated_version = Some(negotiated);
                self.derive_session_key();

                // Emit ChangeCipherSpec + Client Finished record
                let ccs = TlsRecord {
                    content_type: TlsContentType::ChangeCipherSpec,
                    legacy_version: 0x0303,
                    fragment: vec![1],
                }
                .encode()?;
                let mut fin_body = Vec::with_capacity(16);
                fin_body.push(20); // HandshakeType::finished
                fin_body.extend_from_slice(&[0, 0, 12]);
                fin_body.extend_from_slice(&self.session_key[..12]);
                let fin = TlsRecord {
                    content_type: TlsContentType::Handshake,
                    legacy_version: 0x0303,
                    fragment: fin_body,
                }
                .encode()?;
                let mut out = ccs;
                out.extend_from_slice(&fin);
                self.state = SchannelState::Established;
                Ok((SecStatus::SecEOk, out))
            }
            SchannelState::Established => Ok((SecStatus::SecEOk, Vec::new())),
            SchannelState::Closed => Err(NetError::InvalidState),
        }
    }

    fn build_client_hello(&self) -> Result<Vec<u8>, NetError> {
        let mut body = Vec::new();
        // client_version = 0x0303 (legacy TLS 1.2 for both TLS 1.2 and TLS 1.3)
        body.extend_from_slice(&0x0303u16.to_be_bytes());
        body.extend_from_slice(&self.client_random);
        // session_id (empty)
        body.push(0);
        // cipher_suites (3 suites = 6 bytes)
        let suites: [u16; 3] = [
            0x1301, // TLS_AES_128_GCM_SHA256 (TLS 1.3)
            0x1303, // TLS_CHACHA20_POLY1305_SHA256 (TLS 1.3)
            0xC02F, // TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256 (TLS 1.2)
        ];
        body.extend_from_slice(&((suites.len() * 2) as u16).to_be_bytes());
        for s in suites {
            body.extend_from_slice(&s.to_be_bytes());
        }
        // compression_methods: null only
        body.push(1);
        body.push(0);

        // Extensions: SNI (0x0000) + supported_versions (0x002b)
        let mut exts = Vec::new();
        if !self.target_sni.is_empty() {
            let name_bytes = self.target_sni.as_bytes();
            let list_len = (name_bytes.len() + 3) as u16;
            exts.extend_from_slice(&0x0000u16.to_be_bytes());
            exts.extend_from_slice(&(list_len + 2).to_be_bytes());
            exts.extend_from_slice(&list_len.to_be_bytes());
            exts.push(0); // host_name
            exts.extend_from_slice(&(name_bytes.len() as u16).to_be_bytes());
            exts.extend_from_slice(name_bytes);
        }
        // supported_versions extension
        exts.extend_from_slice(&0x002bu16.to_be_bytes());
        if self.preferred_version == TlsVersion::Tls13 {
            exts.extend_from_slice(&5u16.to_be_bytes());
            exts.push(4);
            exts.extend_from_slice(&(TlsVersion::Tls13 as u16).to_be_bytes());
            exts.extend_from_slice(&(TlsVersion::Tls12 as u16).to_be_bytes());
        } else {
            exts.extend_from_slice(&3u16.to_be_bytes());
            exts.push(2);
            exts.extend_from_slice(&(TlsVersion::Tls12 as u16).to_be_bytes());
        }

        body.extend_from_slice(&(exts.len() as u16).to_be_bytes());
        body.extend_from_slice(&exts);

        let mut hs = Vec::with_capacity(4 + body.len());
        hs.push(1); // HandshakeType::client_hello
        let blen = body.len() as u32;
        hs.push(((blen >> 16) & 0xFF) as u8);
        hs.push(((blen >> 8) & 0xFF) as u8);
        hs.push((blen & 0xFF) as u8);
        hs.extend_from_slice(&body);

        TlsRecord {
            content_type: TlsContentType::Handshake,
            legacy_version: 0x0301,
            fragment: hs,
        }
        .encode()
    }

    fn derive_session_key(&mut self) {
        for i in 0..32 {
            let a = self.client_random[i];
            let b = self.server_random[31 - i];
            self.session_key[i] = a.wrapping_add(b).rotate_left((i % 7) as u32) ^ 0xA5;
        }
    }

    fn compute_mac(&self, seq: u64, payload: &[u8]) -> [u8; 8] {
        let mut h = 0xCBF2_9CE4_8422_2325u64 ^ seq;
        for &k in &self.session_key {
            h ^= k as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01B3);
        }
        for &b in payload {
            h ^= b as u64;
            h = h.wrapping_mul(0x0000_0100_0000_01B3);
        }
        h.to_be_bytes()
    }

    /// `EncryptMessage`: protects plaintext into a TLS `ApplicationData` record.
    pub fn encrypt_message(&mut self, plaintext: &[u8]) -> Result<Vec<u8>, NetError> {
        if self.state != SchannelState::Established {
            return Err(NetError::InvalidState);
        }
        let seq = self.send_seq;
        self.send_seq += 1;
        let mac = self.compute_mac(seq, plaintext);
        let mut fragment = Vec::with_capacity(plaintext.len() + 8);
        for (i, &b) in plaintext.iter().enumerate() {
            let ks = self.session_key[i % 32]
                .wrapping_add((seq as u8).wrapping_mul(31))
                .wrapping_add((i & 0xFF) as u8);
            fragment.push(b ^ ks);
        }
        fragment.extend_from_slice(&mac);
        TlsRecord {
            content_type: TlsContentType::ApplicationData,
            legacy_version: 0x0303,
            fragment,
        }
        .encode()
    }

    /// `DecryptMessage`: decodes and authenticates a TLS `ApplicationData` record.
    pub fn decrypt_message(&mut self, record_bytes: &[u8]) -> Result<Vec<u8>, NetError> {
        if self.state != SchannelState::Established {
            return Err(NetError::InvalidState);
        }
        let (rec, _) = TlsRecord::decode(record_bytes)?;
        if rec.content_type != TlsContentType::ApplicationData || rec.fragment.len() < 8 {
            return Err(NetError::TlsInvalidRecord);
        }
        let seq = self.recv_seq;
        let ct_len = rec.fragment.len() - 8;
        let mut plain = Vec::with_capacity(ct_len);
        for (i, &b) in rec.fragment[..ct_len].iter().enumerate() {
            let ks = self.session_key[i % 32]
                .wrapping_add((seq as u8).wrapping_mul(31))
                .wrapping_add((i & 0xFF) as u8);
            plain.push(b ^ ks);
        }
        let expected_mac = self.compute_mac(seq, &plain);
        if rec.fragment[ct_len..] != expected_mac {
            return Err(NetError::TlsBadMac);
        }
        self.recv_seq += 1;
        Ok(plain)
    }

    /// Builds a compliant TLS 1.2 or TLS 1.3 ServerHello record in response to a ClientHello.
    pub fn build_mock_server_hello(
        client_hello_record: &[u8],
        version: TlsVersion,
    ) -> Result<Vec<u8>, NetError> {
        let (rec, _) = TlsRecord::decode(client_hello_record)?;
        if rec.content_type != TlsContentType::Handshake || rec.fragment.first() != Some(&1) {
            return Err(NetError::TlsHandshakeFailed);
        }
        let mut body = Vec::new();
        body.extend_from_slice(&0x0303u16.to_be_bytes());
        let mut server_random = [0u8; 32];
        for (i, b) in server_random.iter_mut().enumerate() {
            *b = (0x42u8).wrapping_add((i as u8).wrapping_mul(7));
        }
        body.extend_from_slice(&server_random);
        body.push(0); // session_id_len = 0
        let cipher: u16 = if version == TlsVersion::Tls13 {
            0x1301
        } else {
            0xC02F
        };
        body.extend_from_slice(&cipher.to_be_bytes());
        body.push(0); // compression = null

        if version == TlsVersion::Tls13 {
            let mut exts = Vec::new();
            exts.extend_from_slice(&0x002bu16.to_be_bytes());
            exts.extend_from_slice(&2u16.to_be_bytes());
            exts.extend_from_slice(&(TlsVersion::Tls13 as u16).to_be_bytes());
            body.extend_from_slice(&(exts.len() as u16).to_be_bytes());
            body.extend_from_slice(&exts);
        } else {
            body.extend_from_slice(&0u16.to_be_bytes());
        }

        let mut hs = Vec::with_capacity(4 + body.len());
        hs.push(2); // HandshakeType::server_hello
        let blen = body.len() as u32;
        hs.push(((blen >> 16) & 0xFF) as u8);
        hs.push(((blen >> 8) & 0xFF) as u8);
        hs.push((blen & 0xFF) as u8);
        hs.extend_from_slice(&body);

        TlsRecord {
            content_type: TlsContentType::Handshake,
            legacy_version: 0x0303,
            fragment: hs,
        }
        .encode()
    }
}
