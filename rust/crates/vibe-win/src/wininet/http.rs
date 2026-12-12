//! WinINet (`wininet.dll`) and WinHTTP (`winhttp.dll`) HTTP client sessions.
//!
//! Both sessions share an internal handle table, header manipulation engine,
//! `CookieJar`, and `HttpCache`, and emit `HttpOutAction` events onto an outbound
//! queue so browser (`stompFetch`), Wisp relay, or native transports can execute
//! network I/O asynchronously and feed responses back via `deliver_response`.

use std::collections::{BTreeMap, VecDeque};

use super::cookie::{CacheLookup, CookieJar, HttpCache, parse_set_cookie};
use super::url::{UrlComponents, internet_crack_url, internet_create_url};
use super::{
    HInternet, HTTP_ADDREQ_FLAG_ADD, HTTP_ADDREQ_FLAG_ADD_IF_NEW, HTTP_ADDREQ_FLAG_COALESCE,
    HTTP_ADDREQ_FLAG_COALESCE_WITH_SEMICOLON, HTTP_ADDREQ_FLAG_REPLACE,
    HTTP_QUERY_CACHE_CONTROL, HTTP_QUERY_CONTENT_LENGTH, HTTP_QUERY_CONTENT_TYPE, HTTP_QUERY_CUSTOM,
    HTTP_QUERY_DATE, HTTP_QUERY_ETAG, HTTP_QUERY_FLAG_NUMBER, HTTP_QUERY_FLAG_REQUEST_HEADERS,
    HTTP_QUERY_LOCATION, HTTP_QUERY_RAW_HEADERS, HTTP_QUERY_RAW_HEADERS_CRLF, HTTP_QUERY_SERVER,
    HTTP_QUERY_SET_COOKIE, HTTP_QUERY_STATUS_CODE, HTTP_QUERY_STATUS_TEXT, HTTP_QUERY_USER_AGENT,
    INTERNET_FLAG_NO_CACHE_WRITE, INTERNET_FLAG_NO_COOKIES, INTERNET_FLAG_RELOAD,
    INTERNET_FLAG_SECURE, INTERNET_SERVICE_HTTP, InternetScheme, WINHTTP_FLAG_SECURE, WinInetError,
    WinInetResult,
};

/// Outbound transport action emitted by `WinInetSession` / `WinHttpSession`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HttpOutAction {
    SendRequest {
        request_handle: HInternet,
        url: String,
        method: String,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
        is_https: bool,
        timeout_ms: u32,
    },
    CloseHandle {
        handle: HInternet,
    },
}

/// Response delivered back by the host transport for a pending request handle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponseData {
    pub status: u16,
    pub status_text: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

/// Value returned by `HttpQueryInfo` / `WinHttpQueryHeaders`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HttpQueryValue {
    String(String),
    Number(u32),
}

/// Per-session / per-request timeouts in milliseconds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HttpTimeouts {
    pub resolve_ms: u32,
    pub connect_ms: u32,
    pub send_ms: u32,
    pub receive_ms: u32,
}

impl Default for HttpTimeouts {
    fn default() -> Self {
        Self {
            resolve_ms: 0,
            connect_ms: 60_000,
            send_ms: 30_000,
            receive_ms: 30_000,
        }
    }
}

#[derive(Debug, Clone)]
struct SessionHandleData {
    user_agent: String,
    access_type: u32,
    proxy_name: String,
    proxy_bypass: String,
    flags: u32,
    timeouts: HttpTimeouts,
    options: BTreeMap<u32, u64>,
}

#[derive(Debug, Clone)]
struct ConnectHandleData {
    session_handle: HInternet,
    host: String,
    port: u16,
    username: String,
    password: String,
    service: u32,
    flags: u32,
    options: BTreeMap<u32, u64>,
}

#[derive(Debug, Clone)]
struct RequestHandleData {
    connect_handle: HInternet,
    session_handle: HInternet,
    method: String,
    direct_url: Option<String>,
    object_name: String,
    http_version: String,
    is_https: bool,
    flags: u32,
    /// Lowercased header name -> (Original Name, Value)
    request_headers: BTreeMap<String, (String, String)>,
    request_body: Vec<u8>,
    expected_body_len: usize,
    sent: bool,
    received: bool,
    failed: Option<WinInetError>,
    resolved_url: String,
    response_status: u16,
    response_status_text: String,
    response_headers: Vec<(String, String)>,
    response_body: Vec<u8>,
    read_offset: usize,
    timeouts: HttpTimeouts,
    options: BTreeMap<u32, u64>,
}

#[derive(Debug, Clone)]
enum HandleEntry {
    Session(SessionHandleData),
    Connect(ConnectHandleData),
    Request(RequestHandleData),
}

/// Shared HTTP state machine backing both `WinInetSession` and `WinHttpSession`.
#[derive(Debug, Clone)]
struct HttpCore {
    next_handle: u32,
    handles: BTreeMap<HInternet, HandleEntry>,
    actions: VecDeque<HttpOutAction>,
    cookie_jar: CookieJar,
    cache: HttpCache,
    now_secs: u64,
}

impl Default for HttpCore {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpCore {
    fn new() -> Self {
        Self {
            next_handle: 0x0001_0001,
            handles: BTreeMap::new(),
            actions: VecDeque::new(),
            cookie_jar: CookieJar::new(),
            cache: HttpCache::default(),
            now_secs: 1_700_000_000,
        }
    }

    fn alloc_handle(&mut self) -> HInternet {
        let h = HInternet(self.next_handle);
        self.next_handle = self.next_handle.wrapping_add(1).max(1);
        h
    }

    fn open_session(
        &mut self,
        user_agent: &str,
        access_type: u32,
        proxy_name: &str,
        proxy_bypass: &str,
        flags: u32,
    ) -> HInternet {
        let h = self.alloc_handle();
        self.handles.insert(
            h,
            HandleEntry::Session(SessionHandleData {
                user_agent: user_agent.to_string(),
                access_type,
                proxy_name: proxy_name.to_string(),
                proxy_bypass: proxy_bypass.to_string(),
                flags,
                timeouts: HttpTimeouts::default(),
                options: BTreeMap::new(),
            }),
        );
        h
    }

    fn connect(
        &mut self,
        session: HInternet,
        host: &str,
        port: u16,
        username: &str,
        password: &str,
        service: u32,
        flags: u32,
    ) -> WinInetResult<HInternet> {
        match self.handles.get(&session) {
            Some(HandleEntry::Session(_)) => {}
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        }
        if host.trim().is_empty() {
            return Err(WinInetError::InvalidParameter("empty host".to_string()));
        }
        let h = self.alloc_handle();
        self.handles.insert(
            h,
            HandleEntry::Connect(ConnectHandleData {
                session_handle: session,
                host: host.trim().to_string(),
                port,
                username: username.to_string(),
                password: password.to_string(),
                service,
                flags,
                options: BTreeMap::new(),
            }),
        );
        Ok(h)
    }

    #[allow(clippy::too_many_arguments)]
    fn open_request(
        &mut self,
        connect: HInternet,
        verb: &str,
        object_name: &str,
        http_version: &str,
        referrer: Option<&str>,
        accept_types: &[&str],
        flags: u32,
    ) -> WinInetResult<HInternet> {
        let (session_handle, conn_port) = match self.handles.get(&connect) {
            Some(HandleEntry::Connect(c)) => (c.session_handle, c.port),
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };
        let timeouts = match self.handles.get(&session_handle) {
            Some(HandleEntry::Session(s)) => s.timeouts,
            _ => HttpTimeouts::default(),
        };

        let is_https = (flags & INTERNET_FLAG_SECURE) != 0 || conn_port == 443;
        let mut request_headers = BTreeMap::new();
        if let Some(r) = referrer {
            if !r.is_empty() {
                request_headers.insert("referer".to_string(), ("Referer".to_string(), r.to_string()));
            }
        }
        if !accept_types.is_empty() {
            request_headers.insert(
                "accept".to_string(),
                ("Accept".to_string(), accept_types.join(", ")),
            );
        }

        let h = self.alloc_handle();
        self.handles.insert(
            h,
            HandleEntry::Request(RequestHandleData {
                connect_handle: connect,
                session_handle,
                method: if verb.is_empty() {
                    "GET".to_string()
                } else {
                    verb.to_ascii_uppercase()
                },
                direct_url: None,
                object_name: if object_name.is_empty() {
                    "/".to_string()
                } else {
                    object_name.to_string()
                },
                http_version: if http_version.is_empty() {
                    "HTTP/1.1".to_string()
                } else {
                    http_version.to_string()
                },
                is_https,
                flags,
                request_headers,
                request_body: Vec::new(),
                expected_body_len: 0,
                sent: false,
                received: false,
                failed: None,
                resolved_url: String::new(),
                response_status: 0,
                response_status_text: String::new(),
                response_headers: Vec::new(),
                response_body: Vec::new(),
                read_offset: 0,
                timeouts,
                options: BTreeMap::new(),
            }),
        );
        Ok(h)
    }

    fn open_url(
        &mut self,
        session: HInternet,
        url: &str,
        extra_headers: Option<&str>,
        flags: u32,
    ) -> WinInetResult<HInternet> {
        let timeouts = match self.handles.get(&session) {
            Some(HandleEntry::Session(s)) => s.timeouts,
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };
        let parts = internet_crack_url(url, 0)?;
        let is_https = matches!(parts.scheme_id, InternetScheme::Https)
            || (flags & INTERNET_FLAG_SECURE) != 0;

        let h = self.alloc_handle();
        self.handles.insert(
            h,
            HandleEntry::Request(RequestHandleData {
                connect_handle: HInternet::NULL,
                session_handle: session,
                method: "GET".to_string(),
                direct_url: Some(url.to_string()),
                object_name: parts.request_target(),
                http_version: "HTTP/1.1".to_string(),
                is_https,
                flags,
                request_headers: BTreeMap::new(),
                request_body: Vec::new(),
                expected_body_len: 0,
                sent: false,
                received: false,
                failed: None,
                resolved_url: url.to_string(),
                response_status: 0,
                response_status_text: String::new(),
                response_headers: Vec::new(),
                response_body: Vec::new(),
                read_offset: 0,
                timeouts,
                options: BTreeMap::new(),
            }),
        );
        if let Some(hdrs) = extra_headers {
            if !hdrs.is_empty() {
                self.add_request_headers(h, hdrs, HTTP_ADDREQ_FLAG_ADD)?;
            }
        }
        self.dispatch_request(h)?;
        Ok(h)
    }

    fn add_request_headers(
        &mut self,
        request: HInternet,
        raw_headers: &str,
        modifiers: u32,
    ) -> WinInetResult<()> {
        let req = match self.handles.get_mut(&request) {
            Some(HandleEntry::Request(r)) => r,
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };

        for line in raw_headers.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Some(colon) = trimmed.find(':') else {
                continue;
            };
            let name = trimmed[..colon].trim();
            let value = trimmed[colon + 1..].trim();
            if name.is_empty() {
                continue;
            }
            let key = name.to_ascii_lowercase();

            if (modifiers & HTTP_ADDREQ_FLAG_ADD_IF_NEW) != 0
                && req.request_headers.contains_key(&key)
            {
                continue;
            }
            if (modifiers & HTTP_ADDREQ_FLAG_REPLACE) != 0 {
                if value.is_empty() {
                    req.request_headers.remove(&key);
                } else {
                    req.request_headers
                        .insert(key, (name.to_string(), value.to_string()));
                }
            } else if (modifiers & HTTP_ADDREQ_FLAG_COALESCE_WITH_SEMICOLON) != 0 {
                req.request_headers
                    .entry(key)
                    .and_modify(|(_, v)| {
                        v.push_str("; ");
                        v.push_str(value);
                    })
                    .or_insert_with(|| (name.to_string(), value.to_string()));
            } else if (modifiers & HTTP_ADDREQ_FLAG_COALESCE) != 0 {
                req.request_headers
                    .entry(key)
                    .and_modify(|(_, v)| {
                        v.push_str(", ");
                        v.push_str(value);
                    })
                    .or_insert_with(|| (name.to_string(), value.to_string()));
            } else {
                // Default / HTTP_ADDREQ_FLAG_ADD
                req.request_headers
                    .insert(key, (name.to_string(), value.to_string()));
            }
        }
        Ok(())
    }

    fn build_request_url(&self, req: &RequestHandleData) -> WinInetResult<String> {
        if let Some(ref direct) = req.direct_url {
            return Ok(direct.clone());
        }
        let conn = match self.handles.get(&req.connect_handle) {
            Some(HandleEntry::Connect(c)) => c,
            _ => return Err(WinInetError::InvalidHandle),
        };
        let scheme_id = if req.is_https {
            InternetScheme::Https
        } else {
            InternetScheme::Http
        };
        let port = if conn.port != 0 {
            conn.port
        } else {
            scheme_id.default_port()
        };

        let (path, query) = match req.object_name.find('?') {
            Some(idx) => (&req.object_name[..idx], &req.object_name[idx + 1..]),
            None => (req.object_name.as_str(), ""),
        };

        let comps = UrlComponents {
            scheme: scheme_id.as_str().to_string(),
            scheme_id,
            host: conn.host.clone(),
            port,
            explicit_port: port != (if req.is_https { 443 } else { 80 }),
            user: conn.username.clone(),
            password: conn.password.clone(),
            path: path.to_string(),
            query: query.to_string(),
            fragment: String::new(),
        };
        internet_create_url(&comps, 0)
    }

    fn send_request(
        &mut self,
        request: HInternet,
        extra_headers: Option<&str>,
        optional_body: &[u8],
        total_length: usize,
    ) -> WinInetResult<()> {
        if let Some(hdrs) = extra_headers {
            if !hdrs.is_empty() {
                self.add_request_headers(request, hdrs, HTTP_ADDREQ_FLAG_ADD)?;
            }
        }
        let should_dispatch = {
            let req = match self.handles.get_mut(&request) {
                Some(HandleEntry::Request(r)) => r,
                Some(_) => return Err(WinInetError::IncorrectHandleType),
                None => return Err(WinInetError::InvalidHandle),
            };
            if !optional_body.is_empty() {
                req.request_body.extend_from_slice(optional_body);
            }
            req.expected_body_len = total_length.max(req.request_body.len());
            req.request_body.len() >= req.expected_body_len
        };

        if should_dispatch {
            self.dispatch_request(request)?;
        }
        Ok(())
    }

    fn write_data(&mut self, request: HInternet, data: &[u8]) -> WinInetResult<usize> {
        let should_dispatch = {
            let req = match self.handles.get_mut(&request) {
                Some(HandleEntry::Request(r)) => r,
                Some(_) => return Err(WinInetError::IncorrectHandleType),
                None => return Err(WinInetError::InvalidHandle),
            };
            req.request_body.extend_from_slice(data);
            !req.sent && req.expected_body_len > 0 && req.request_body.len() >= req.expected_body_len
        };
        if should_dispatch {
            self.dispatch_request(request)?;
        }
        Ok(data.len())
    }

    fn dispatch_request(&mut self, request: HInternet) -> WinInetResult<()> {
        let (url, method, is_https, flags, session_handle, timeout_ms, mut headers_map, body) = {
            let req = match self.handles.get(&request) {
                Some(HandleEntry::Request(r)) => r,
                Some(_) => return Err(WinInetError::IncorrectHandleType),
                None => return Err(WinInetError::InvalidHandle),
            };
            let url = self.build_request_url(req)?;
            (
                url,
                req.method.clone(),
                req.is_https,
                req.flags,
                req.session_handle,
                req.timeouts.receive_ms,
                req.request_headers.clone(),
                req.request_body.clone(),
            )
        };

        // Attach session User-Agent if caller did not set one
        if !headers_map.contains_key("user-agent") {
            if let Some(HandleEntry::Session(s)) = self.handles.get(&session_handle) {
                if !s.user_agent.is_empty() {
                    headers_map.insert(
                        "user-agent".to_string(),
                        ("User-Agent".to_string(), s.user_agent.clone()),
                    );
                }
            }
        }

        // Attach matching cookies unless INTERNET_FLAG_NO_COOKIES
        if (flags & INTERNET_FLAG_NO_COOKIES) == 0 && !headers_map.contains_key("cookie") {
            if let Ok(cookie_hdr) = self.cookie_jar.internet_get_cookie(&url, true, self.now_secs) {
                headers_map.insert("cookie".to_string(), ("Cookie".to_string(), cookie_hdr));
            }
        }

        // Check HTTP cache for GET/HEAD unless INTERNET_FLAG_RELOAD
        let can_use_cache = matches!(method.as_str(), "GET" | "HEAD")
            && (flags & INTERNET_FLAG_RELOAD) == 0;
        if can_use_cache {
            match self.cache.lookup(&url, self.now_secs) {
                CacheLookup::Fresh(entry) => {
                    let cached = HttpResponseData {
                        status: entry.status,
                        status_text: entry.status_text.clone(),
                        headers: entry.headers.clone(),
                        body: if method == "HEAD" {
                            Vec::new()
                        } else {
                            entry.body.clone()
                        },
                    };
                    if let Some(HandleEntry::Request(r)) = self.handles.get_mut(&request) {
                        r.resolved_url = url;
                        r.sent = true;
                        r.received = true;
                        r.response_status = cached.status;
                        r.response_status_text = cached.status_text;
                        r.response_headers = cached.headers;
                        r.response_body = cached.body;
                        r.read_offset = 0;
                    }
                    return Ok(());
                }
                CacheLookup::StaleNeedsRevalidation {
                    etag,
                    last_modified,
                    ..
                } => {
                    if let Some(et) = etag {
                        headers_map
                            .entry("if-none-match".to_string())
                            .or_insert_with(|| ("If-None-Match".to_string(), et));
                    }
                    if let Some(lm) = last_modified {
                        headers_map
                            .entry("if-modified-since".to_string())
                            .or_insert_with(|| ("If-Modified-Since".to_string(), lm));
                    }
                }
                CacheLookup::Miss => {}
            }
        }

        let headers: Vec<(String, String)> = headers_map.into_values().collect();
        if let Some(HandleEntry::Request(r)) = self.handles.get_mut(&request) {
            r.resolved_url = url.clone();
            r.sent = true;
        }

        self.actions.push_back(HttpOutAction::SendRequest {
            request_handle: request,
            url,
            method,
            headers,
            body,
            is_https,
            timeout_ms,
        });
        Ok(())
    }

    fn deliver_response(
        &mut self,
        request: HInternet,
        response: HttpResponseData,
    ) -> WinInetResult<()> {
        let (url, method, flags) = match self.handles.get(&request) {
            Some(HandleEntry::Request(r)) => (r.resolved_url.clone(), r.method.clone(), r.flags),
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };

        // Ingest Set-Cookie headers into the cookie jar
        if (flags & INTERNET_FLAG_NO_COOKIES) == 0 {
            if let Ok(parts) = internet_crack_url(&url, 0) {
                for (k, v) in &response.headers {
                    if k.eq_ignore_ascii_case("set-cookie") {
                        if let Ok(c) = parse_set_cookie(v, &parts.host, &parts.path, self.now_secs)
                        {
                            self.cookie_jar.insert_cookie(c, self.now_secs);
                        }
                    }
                }
            }
        }

        // Handle 304 Not Modified against cached entry
        let final_response = if response.status == 304
            && self
                .cache
                .revalidate_304(&url, &response.headers, self.now_secs)
        {
            match self.cache.lookup(&url, self.now_secs) {
                CacheLookup::Fresh(e) | CacheLookup::StaleNeedsRevalidation { entry: e, .. } => {
                    HttpResponseData {
                        status: e.status,
                        status_text: e.status_text.clone(),
                        headers: e.headers.clone(),
                        body: e.body.clone(),
                    }
                }
                CacheLookup::Miss => response,
            }
        } else {
            if method == "GET" && (flags & INTERNET_FLAG_NO_CACHE_WRITE) == 0 {
                self.cache.store(
                    &url,
                    response.status,
                    &response.status_text,
                    &response.headers,
                    response.body.clone(),
                    self.now_secs,
                );
            }
            response
        };

        if let Some(HandleEntry::Request(r)) = self.handles.get_mut(&request) {
            r.received = true;
            r.failed = None;
            r.response_status = final_response.status;
            r.response_status_text = final_response.status_text;
            r.response_headers = final_response.headers;
            r.response_body = final_response.body;
            r.read_offset = 0;
        }
        Ok(())
    }

    fn deliver_error(&mut self, request: HInternet, error: WinInetError) -> WinInetResult<()> {
        let req = match self.handles.get_mut(&request) {
            Some(HandleEntry::Request(r)) => r,
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };
        req.received = true;
        req.failed = Some(error);
        Ok(())
    }

    fn receive_response(&mut self, request: HInternet) -> WinInetResult<()> {
        let need_dispatch = match self.handles.get(&request) {
            Some(HandleEntry::Request(r)) => !r.sent,
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };
        if need_dispatch {
            self.dispatch_request(request)?;
        }
        let req = match self.handles.get(&request) {
            Some(HandleEntry::Request(r)) => r,
            _ => return Err(WinInetError::InvalidHandle),
        };
        if let Some(ref err) = req.failed {
            return Err(err.clone());
        }
        if !req.received {
            return Err(WinInetError::IncorrectHandleState);
        }
        Ok(())
    }

    fn query_headers(
        &self,
        request: HInternet,
        info_level: u32,
        custom_name: Option<&str>,
    ) -> WinInetResult<HttpQueryValue> {
        let req = match self.handles.get(&request) {
            Some(HandleEntry::Request(r)) => r,
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };

        let base_level = info_level & 0xffff;
        let as_number = (info_level & HTTP_QUERY_FLAG_NUMBER) != 0;
        let is_req_hdrs = (info_level & HTTP_QUERY_FLAG_REQUEST_HEADERS) != 0;

        if !is_req_hdrs && !req.received {
            return Err(WinInetError::IncorrectHandleState);
        }

        let text = match base_level {
            HTTP_QUERY_STATUS_CODE => req.response_status.to_string(),
            HTTP_QUERY_STATUS_TEXT => req.response_status_text.clone(),
            HTTP_QUERY_RAW_HEADERS | HTTP_QUERY_RAW_HEADERS_CRLF => {
                let sep = if base_level == HTTP_QUERY_RAW_HEADERS_CRLF {
                    "\r\n"
                } else {
                    "\0"
                };
                let mut out = format!(
                    "{} {} {}{sep}",
                    req.http_version, req.response_status, req.response_status_text
                );
                for (k, v) in &req.response_headers {
                    out.push_str(k);
                    out.push_str(": ");
                    out.push_str(v);
                    out.push_str(sep);
                }
                out.push_str(sep);
                out
            }
            _ => {
                let target_name = match base_level {
                    HTTP_QUERY_CONTENT_TYPE => "content-type",
                    HTTP_QUERY_CONTENT_LENGTH => "content-length",
                    HTTP_QUERY_DATE => "date",
                    HTTP_QUERY_LOCATION => "location",
                    HTTP_QUERY_SERVER => "server",
                    HTTP_QUERY_USER_AGENT => "user-agent",
                    HTTP_QUERY_SET_COOKIE => "set-cookie",
                    HTTP_QUERY_CACHE_CONTROL => "cache-control",
                    HTTP_QUERY_ETAG => "etag",
                    HTTP_QUERY_CUSTOM => custom_name
                        .filter(|s| !s.is_empty())
                        .ok_or(WinInetError::InvalidQueryRequest(info_level))?,
                    _ => return Err(WinInetError::InvalidQueryRequest(info_level)),
                };

                if is_req_hdrs {
                    req.request_headers
                        .get(&target_name.to_ascii_lowercase())
                        .map(|(_, v)| v.clone())
                        .ok_or_else(|| WinInetError::HeaderNotFound(target_name.to_string()))?
                } else {
                    req.response_headers
                        .iter()
                        .find(|(k, _)| k.eq_ignore_ascii_case(target_name))
                        .map(|(_, v)| v.clone())
                        .or_else(|| {
                            if base_level == HTTP_QUERY_CONTENT_LENGTH {
                                Some(req.response_body.len().to_string())
                            } else {
                                None
                            }
                        })
                        .ok_or_else(|| WinInetError::HeaderNotFound(target_name.to_string()))?
                }
            }
        };

        if as_number {
            let n = text.trim().parse::<u32>().unwrap_or(0);
            Ok(HttpQueryValue::Number(n))
        } else {
            Ok(HttpQueryValue::String(text))
        }
    }

    fn query_data_available(&self, request: HInternet) -> WinInetResult<usize> {
        let req = match self.handles.get(&request) {
            Some(HandleEntry::Request(r)) => r,
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };
        Ok(req.response_body.len().saturating_sub(req.read_offset))
    }

    fn read_data(&mut self, request: HInternet, max_bytes: usize) -> WinInetResult<Vec<u8>> {
        let req = match self.handles.get_mut(&request) {
            Some(HandleEntry::Request(r)) => r,
            Some(_) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        };
        let remaining = req.response_body.len().saturating_sub(req.read_offset);
        let to_read = remaining.min(max_bytes);
        let slice = req.response_body[req.read_offset..req.read_offset + to_read].to_vec();
        req.read_offset += to_read;
        Ok(slice)
    }

    fn set_timeouts(&mut self, handle: HInternet, timeouts: HttpTimeouts) -> WinInetResult<()> {
        match self.handles.get_mut(&handle) {
            Some(HandleEntry::Session(s)) => s.timeouts = timeouts,
            Some(HandleEntry::Request(r)) => r.timeouts = timeouts,
            Some(HandleEntry::Connect(_)) => return Err(WinInetError::IncorrectHandleType),
            None => return Err(WinInetError::InvalidHandle),
        }
        Ok(())
    }

    fn set_option(&mut self, handle: HInternet, option: u32, value: u64) -> WinInetResult<()> {
        match self.handles.get_mut(&handle) {
            Some(HandleEntry::Session(s)) => {
                s.options.insert(option, value);
            }
            Some(HandleEntry::Connect(c)) => {
                c.options.insert(option, value);
            }
            Some(HandleEntry::Request(r)) => {
                r.options.insert(option, value);
            }
            None => return Err(WinInetError::InvalidHandle),
        }
        Ok(())
    }

    fn query_option(&self, handle: HInternet, option: u32) -> WinInetResult<u64> {
        let map = match self.handles.get(&handle) {
            Some(HandleEntry::Session(s)) => &s.options,
            Some(HandleEntry::Connect(c)) => &c.options,
            Some(HandleEntry::Request(r)) => &r.options,
            None => return Err(WinInetError::InvalidHandle),
        };
        Ok(map.get(&option).copied().unwrap_or(0))
    }

    fn close_handle(&mut self, handle: HInternet) -> WinInetResult<()> {
        if self.handles.remove(&handle).is_none() {
            return Err(WinInetError::InvalidHandle);
        }
        self.actions
            .push_back(HttpOutAction::CloseHandle { handle });
        Ok(())
    }

    fn drain_actions(&mut self) -> Vec<HttpOutAction> {
        self.actions.drain(..).collect()
    }
}

// ---------------------------------------------------------------------------
// WinInetSession (`wininet.dll`)
// ---------------------------------------------------------------------------

/// `wininet.dll` HTTP client session.
#[derive(Debug, Clone, Default)]
pub struct WinInetSession {
    core: HttpCore,
}

impl WinInetSession {
    pub fn new() -> Self {
        Self {
            core: HttpCore::new(),
        }
    }

    pub fn set_clock(&mut self, now_secs: u64) {
        self.core.now_secs = now_secs;
    }

    pub fn cookie_jar(&self) -> &CookieJar {
        &self.core.cookie_jar
    }

    pub fn cookie_jar_mut(&mut self) -> &mut CookieJar {
        &mut self.core.cookie_jar
    }

    pub fn cache(&self) -> &HttpCache {
        &self.core.cache
    }

    pub fn cache_mut(&mut self) -> &mut HttpCache {
        &mut self.core.cache
    }

    pub fn drain_actions(&mut self) -> Vec<HttpOutAction> {
        self.core.drain_actions()
    }

    pub fn deliver_response(
        &mut self,
        request: HInternet,
        response: HttpResponseData,
    ) -> WinInetResult<()> {
        self.core.deliver_response(request, response)
    }

    pub fn deliver_error(
        &mut self,
        request: HInternet,
        error: WinInetError,
    ) -> WinInetResult<()> {
        self.core.deliver_error(request, error)
    }

    /// `InternetOpenA` / `InternetOpenW`.
    pub fn internet_open(
        &mut self,
        user_agent: &str,
        access_type: u32,
        proxy_name: &str,
        proxy_bypass: &str,
        flags: u32,
    ) -> HInternet {
        self.core
            .open_session(user_agent, access_type, proxy_name, proxy_bypass, flags)
    }

    /// `InternetConnectA` / `InternetConnectW`.
    #[allow(clippy::too_many_arguments)]
    pub fn internet_connect(
        &mut self,
        session: HInternet,
        host: &str,
        port: u16,
        username: &str,
        password: &str,
        service: u32,
        flags: u32,
    ) -> WinInetResult<HInternet> {
        self.core
            .connect(session, host, port, username, password, service, flags)
    }

    /// `HttpOpenRequestA` / `HttpOpenRequestW`.
    #[allow(clippy::too_many_arguments)]
    pub fn http_open_request(
        &mut self,
        connect: HInternet,
        verb: &str,
        object_name: &str,
        version: &str,
        referrer: Option<&str>,
        accept_types: &[&str],
        flags: u32,
    ) -> WinInetResult<HInternet> {
        self.core.open_request(
            connect,
            verb,
            object_name,
            version,
            referrer,
            accept_types,
            flags,
        )
    }

    /// `InternetOpenUrlA` / `InternetOpenUrlW`.
    pub fn internet_open_url(
        &mut self,
        session: HInternet,
        url: &str,
        headers: Option<&str>,
        flags: u32,
    ) -> WinInetResult<HInternet> {
        self.core.open_url(session, url, headers, flags)
    }

    /// `HttpAddRequestHeadersA` / `HttpAddRequestHeadersW`.
    pub fn http_add_request_headers(
        &mut self,
        request: HInternet,
        headers: &str,
        modifiers: u32,
    ) -> WinInetResult<()> {
        self.core.add_request_headers(request, headers, modifiers)
    }

    /// `HttpSendRequestA` / `HttpSendRequestW`.
    pub fn http_send_request(
        &mut self,
        request: HInternet,
        extra_headers: Option<&str>,
        optional_body: &[u8],
    ) -> WinInetResult<()> {
        self.core
            .send_request(request, extra_headers, optional_body, optional_body.len())
    }

    /// `HttpQueryInfoA` / `HttpQueryInfoW`.
    pub fn http_query_info(
        &self,
        request: HInternet,
        info_level: u32,
        custom_name: Option<&str>,
    ) -> WinInetResult<HttpQueryValue> {
        self.core.query_headers(request, info_level, custom_name)
    }

    /// `InternetQueryDataAvailable`.
    pub fn internet_query_data_available(&self, request: HInternet) -> WinInetResult<usize> {
        self.core.query_data_available(request)
    }

    /// `InternetReadFile`.
    pub fn internet_read_file(
        &mut self,
        request: HInternet,
        max_bytes: usize,
    ) -> WinInetResult<Vec<u8>> {
        self.core.read_data(request, max_bytes)
    }

    /// `InternetCloseHandle`.
    pub fn internet_close_handle(&mut self, handle: HInternet) -> WinInetResult<()> {
        self.core.close_handle(handle)
    }
}

// ---------------------------------------------------------------------------
// WinHttpSession (`winhttp.dll`)
// ---------------------------------------------------------------------------

/// `winhttp.dll` HTTP client session.
#[derive(Debug, Clone, Default)]
pub struct WinHttpSession {
    core: HttpCore,
}

impl WinHttpSession {
    pub fn new() -> Self {
        Self {
            core: HttpCore::new(),
        }
    }

    pub fn set_clock(&mut self, now_secs: u64) {
        self.core.now_secs = now_secs;
    }

    pub fn cookie_jar(&self) -> &CookieJar {
        &self.core.cookie_jar
    }

    pub fn cookie_jar_mut(&mut self) -> &mut CookieJar {
        &mut self.core.cookie_jar
    }

    pub fn cache(&self) -> &HttpCache {
        &self.core.cache
    }

    pub fn cache_mut(&mut self) -> &mut HttpCache {
        &mut self.core.cache
    }

    pub fn drain_actions(&mut self) -> Vec<HttpOutAction> {
        self.core.drain_actions()
    }

    pub fn deliver_response(
        &mut self,
        request: HInternet,
        response: HttpResponseData,
    ) -> WinInetResult<()> {
        self.core.deliver_response(request, response)
    }

    pub fn deliver_error(
        &mut self,
        request: HInternet,
        error: WinInetError,
    ) -> WinInetResult<()> {
        self.core.deliver_error(request, error)
    }

    /// `WinHttpOpen`.
    pub fn winhttp_open(
        &mut self,
        user_agent: &str,
        access_type: u32,
        proxy_name: &str,
        proxy_bypass: &str,
        flags: u32,
    ) -> HInternet {
        self.core
            .open_session(user_agent, access_type, proxy_name, proxy_bypass, flags)
    }

    /// `WinHttpConnect`.
    pub fn winhttp_connect(
        &mut self,
        session: HInternet,
        server_name: &str,
        server_port: u16,
    ) -> WinInetResult<HInternet> {
        self.core.connect(
            session,
            server_name,
            server_port,
            "",
            "",
            INTERNET_SERVICE_HTTP,
            0,
        )
    }

    /// `WinHttpOpenRequest`.
    #[allow(clippy::too_many_arguments)]
    pub fn winhttp_open_request(
        &mut self,
        connect: HInternet,
        verb: &str,
        object_name: &str,
        version: &str,
        referrer: Option<&str>,
        accept_types: &[&str],
        flags: u32,
    ) -> WinInetResult<HInternet> {
        let mapped_flags = if (flags & WINHTTP_FLAG_SECURE) != 0 {
            flags | INTERNET_FLAG_SECURE
        } else {
            flags
        };
        self.core.open_request(
            connect,
            verb,
            object_name,
            version,
            referrer,
            accept_types,
            mapped_flags,
        )
    }

    /// `WinHttpAddRequestHeaders`.
    pub fn winhttp_add_request_headers(
        &mut self,
        request: HInternet,
        headers: &str,
        modifiers: u32,
    ) -> WinInetResult<()> {
        self.core.add_request_headers(request, headers, modifiers)
    }

    /// `WinHttpSendRequest`. If `total_length > optional_body.len()`, network dispatch
    /// is deferred until `winhttp_write_data` supplies the remaining bytes or
    /// `winhttp_receive_response` is called.
    pub fn winhttp_send_request(
        &mut self,
        request: HInternet,
        extra_headers: Option<&str>,
        optional_body: &[u8],
        total_length: usize,
    ) -> WinInetResult<()> {
        self.core
            .send_request(request, extra_headers, optional_body, total_length)
    }

    /// `WinHttpWriteData`.
    pub fn winhttp_write_data(&mut self, request: HInternet, data: &[u8]) -> WinInetResult<usize> {
        self.core.write_data(request, data)
    }

    /// `WinHttpReceiveResponse`.
    pub fn winhttp_receive_response(&mut self, request: HInternet) -> WinInetResult<()> {
        self.core.receive_response(request)
    }

    /// `WinHttpQueryHeaders`.
    pub fn winhttp_query_headers(
        &self,
        request: HInternet,
        info_level: u32,
        custom_name: Option<&str>,
    ) -> WinInetResult<HttpQueryValue> {
        self.core.query_headers(request, info_level, custom_name)
    }

    /// `WinHttpQueryDataAvailable`.
    pub fn winhttp_query_data_available(&self, request: HInternet) -> WinInetResult<usize> {
        self.core.query_data_available(request)
    }

    /// `WinHttpReadData`.
    pub fn winhttp_read_data(
        &mut self,
        request: HInternet,
        max_bytes: usize,
    ) -> WinInetResult<Vec<u8>> {
        self.core.read_data(request, max_bytes)
    }

    /// `WinHttpSetTimeouts`.
    pub fn winhttp_set_timeouts(
        &mut self,
        handle: HInternet,
        timeouts: HttpTimeouts,
    ) -> WinInetResult<()> {
        self.core.set_timeouts(handle, timeouts)
    }

    /// `WinHttpSetOption`.
    pub fn winhttp_set_option(
        &mut self,
        handle: HInternet,
        option: u32,
        value: u64,
    ) -> WinInetResult<()> {
        self.core.set_option(handle, option, value)
    }

    /// `WinHttpQueryOption`.
    pub fn winhttp_query_option(&self, handle: HInternet, option: u32) -> WinInetResult<u64> {
        self.core.query_option(handle, option)
    }

    /// `WinHttpCloseHandle`.
    pub fn winhttp_close_handle(&mut self, handle: HInternet) -> WinInetResult<()> {
        self.core.close_handle(handle)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::INTERNET_OPEN_TYPE_DIRECT;

    #[test]
    fn wininet_full_request_lifecycle_with_cookies_and_cache() {
        let mut inet = WinInetSession::new();
        inet.set_clock(1_700_000_000);

        let h_sess = inet.internet_open("vibeOS/1.0", INTERNET_OPEN_TYPE_DIRECT, "", "", 0);
        let h_conn = inet
            .internet_connect(h_sess, "example.com", 443, "", "", INTERNET_SERVICE_HTTP, 0)
            .unwrap();
        let h_req = inet
            .http_open_request(
                h_conn,
                "GET",
                "/hello",
                "HTTP/1.1",
                Some("https://example.com/"),
                &["text/plain"],
                INTERNET_FLAG_SECURE,
            )
            .unwrap();
        inet.http_add_request_headers(h_req, "X-Test: one\r\n", HTTP_ADDREQ_FLAG_ADD)
            .unwrap();
        inet.http_add_request_headers(h_req, "X-Test: two\r\n", HTTP_ADDREQ_FLAG_COALESCE)
            .unwrap();
        inet.http_send_request(h_req, None, &[]).unwrap();

        let actions = inet.drain_actions();
        assert_eq!(actions.len(), 1);
        match &actions[0] {
            HttpOutAction::SendRequest {
                request_handle,
                url,
                method,
                headers,
                is_https,
                ..
            } => {
                assert_eq!(*request_handle, h_req);
                assert_eq!(url, "https://example.com/hello");
                assert_eq!(method, "GET");
                assert!(*is_https);
                assert!(headers.iter().any(|(k, v)| k == "X-Test" && v == "one, two"));
                assert!(headers.iter().any(|(k, v)| k == "User-Agent" && v == "vibeOS/1.0"));
            }
            other => panic!("unexpected action: {other:?}"),
        }

        inet.deliver_response(
            h_req,
            HttpResponseData {
                status: 200,
                status_text: "OK".to_string(),
                headers: vec![
                    ("Content-Type".into(), "text/plain".into()),
                    ("Cache-Control".into(), "max-age=60".into()),
                    ("Set-Cookie".into(), "token=xyz; Path=/; Secure".into()),
                ],
                body: b"hello world".to_vec(),
            },
        )
        .unwrap();

        assert_eq!(
            inet.http_query_info(h_req, HTTP_QUERY_STATUS_CODE | HTTP_QUERY_FLAG_NUMBER, None)
                .unwrap(),
            HttpQueryValue::Number(200)
        );
        assert_eq!(
            inet.http_query_info(h_req, HTTP_QUERY_CONTENT_TYPE, None)
                .unwrap(),
            HttpQueryValue::String("text/plain".to_string())
        );
        assert_eq!(inet.internet_query_data_available(h_req).unwrap(), 11);
        assert_eq!(inet.internet_read_file(h_req, 5).unwrap(), b"hello");
        assert_eq!(inet.internet_read_file(h_req, 32).unwrap(), b" world");
        assert_eq!(inet.internet_query_data_available(h_req).unwrap(), 0);

        // Second request to same URL hits fresh HTTP cache with zero outbound actions
        let h_req2 = inet
            .internet_open_url(h_sess, "https://example.com/hello", None, 0)
            .unwrap();
        assert!(inet.drain_actions().is_empty());
        assert_eq!(inet.internet_read_file(h_req2, 64).unwrap(), b"hello world");

        // Forced reload bypasses cache and attaches the stored cookie
        let h_req3 = inet
            .internet_open_url(
                h_sess,
                "https://example.com/hello",
                None,
                INTERNET_FLAG_RELOAD,
            )
            .unwrap();
        let reload_actions = inet.drain_actions();
        assert_eq!(reload_actions.len(), 1);
        if let HttpOutAction::SendRequest { headers, .. } = &reload_actions[0] {
            assert!(headers.iter().any(|(k, v)| k == "Cookie" && v == "token=xyz"));
        } else {
            panic!("expected SendRequest");
        }

        inet.internet_close_handle(h_req3).unwrap();
        inet.internet_close_handle(h_req2).unwrap();
        inet.internet_close_handle(h_req).unwrap();
        inet.internet_close_handle(h_conn).unwrap();
        inet.internet_close_handle(h_sess).unwrap();
        assert!(inet.internet_close_handle(h_req).is_err());
    }

    #[test]
    fn winhttp_streaming_post_and_custom_header_query() {
        let mut wh = WinHttpSession::new();
        let h_sess = wh.winhttp_open("WinHTTP-Test", 1, "", "", 0);
        let h_conn = wh.winhttp_connect(h_sess, "api.local", 8080).unwrap();
        let h_req = wh
            .winhttp_open_request(h_conn, "POST", "/submit", "HTTP/1.1", None, &[], 0)
            .unwrap();

        // SendRequest declares 10 bytes total, provides 4 -> defers dispatch until WriteData completes
        wh.winhttp_send_request(h_req, Some("Content-Type: application/octet-stream\r\n"), b"part", 10)
            .unwrap();
        assert!(wh.drain_actions().is_empty());

        let written = wh.winhttp_write_data(h_req, b"-12345").unwrap();
        assert_eq!(written, 6);

        let actions = wh.drain_actions();
        assert_eq!(actions.len(), 1);
        if let HttpOutAction::SendRequest { body, url, method, .. } = &actions[0] {
            assert_eq!(url, "http://api.local:8080/submit");
            assert_eq!(method, "POST");
            assert_eq!(body, b"part-12345");
        } else {
            panic!("expected SendRequest");
        }

        wh.deliver_response(
            h_req,
            HttpResponseData {
                status: 201,
                status_text: "Created".into(),
                headers: vec![("X-Request-Id".into(), "req-42".into())],
                body: b"ok".to_vec(),
            },
        )
        .unwrap();
        wh.winhttp_receive_response(h_req).unwrap();

        assert_eq!(
            wh.winhttp_query_headers(h_req, HTTP_QUERY_CUSTOM, Some("X-Request-Id"))
                .unwrap(),
            HttpQueryValue::String("req-42".into())
        );
        assert_eq!(wh.winhttp_query_data_available(h_req).unwrap(), 2);
        assert_eq!(wh.winhttp_read_data(h_req, 16).unwrap(), b"ok");
    }
}
