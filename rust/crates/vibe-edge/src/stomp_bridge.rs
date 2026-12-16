//! Stomp proxy transport bridge (`/scripts/stomp/`, Wisp relay, XOR/Plain codec,
//! cookies, redirects, headers, download transport hook) and vibeDOS suite shortcut
//! launch alignment (`msedge` / `legacy-edge` from Win 1.01 `.COM` port `0x51A`,
//! Win 95-11 PE32 `.EXE` CPUID `0x40000099`, and native vibeOS desktop).

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use crate::models::StorageFileRef;
use crate::services::download_coordinator::{
    BackgroundTransferStatus, DownloadOperationHandle, DownloadProgress, DownloadTransport,
    WebErrorStatus,
};
use crate::theme::WindowsCompatEra;
use crate::util::{Guid, extract_uri_host, extract_uri_scheme, percent_decode};

// =============================================================================
// vibeDOS Suite Shortcut Launch Alignment (Win 1.01 .. Win 11 + Native Desktop)
// =============================================================================

/// Hardware/hypervisor launch channel used by vibeDOS suite shortcuts to open Edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum VibeDosLaunchChannel {
    /// Win 1.01 / DOS 16-bit `.COM` stub writing launch payload to I/O port `0x51A`.
    ComPort0x51A,
    /// Win 95 through Win 11 PE32 `.EXE` stub invoking CPUID leaf `0x40000099`.
    Pe32Cpuid0x40000099,
    /// Native vibeOS desktop / Start menu / protocol launcher.
    NativeDesktop,
}

impl VibeDosLaunchChannel {
    pub const DOS_LAUNCH_IO_PORT: u16 = 0x051A;
    pub const WIN32_LAUNCH_CPUID_LEAF: u32 = 0x4000_0099;
}

/// Canonical app identity and launch descriptor for Legacy Edge across every
/// Windows edition and vibeDOS suite shortcut.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EdgeLaunchDescriptor {
    pub app_id: String,
    pub canonical_exe: String,
    pub channel: VibeDosLaunchChannel,
    pub compat_era: WindowsCompatEra,
    pub initial_url: Option<String>,
    pub in_private: bool,
}

impl EdgeLaunchDescriptor {
    pub const CANONICAL_APP_ID: &'static str = "msedge";
    pub const LEGACY_APP_ID: &'static str = "legacy-edge";
    pub const CANONICAL_EXE: &'static str = "msedge.exe";

    /// Returns true if `token` identifies Microsoft Edge / Legacy Edge from any
    /// vibeDOS shortcut, Start menu entry, or command line.
    pub fn matches_app_alias(token: &str) -> bool {
        let lower = token.trim().to_ascii_lowercase();
        let basename = lower
            .rsplit(['\\', '/'])
            .next()
            .unwrap_or(lower.as_str());
        matches!(
            basename,
            "msedge"
                | "msedge.exe"
                | "legacy-edge"
                | "legacyedge"
                | "legacyedge.exe"
                | "microsoft-edge"
                | "edge"
                | "edge.com"
                | "edge.exe"
                | "msedge.com"
                | "iexplore"
                | "iexplore.exe"
                | "iexplore.com"
        )
    }

    /// Resolves a launch request from any vibeDOS channel into a normalized `EdgeLaunchDescriptor`.
    pub fn resolve(
        command_or_id: &str,
        channel: VibeDosLaunchChannel,
        compat_era: WindowsCompatEra,
        args: &[&str],
    ) -> Option<Self> {
        if !Self::matches_app_alias(command_or_id) {
            return None;
        }
        let mut initial_url = None;
        let mut in_private = false;
        for arg in args {
            let trimmed = arg.trim();
            if trimmed.eq_ignore_ascii_case("--inprivate")
                || trimmed.eq_ignore_ascii_case("-private")
                || trimmed.eq_ignore_ascii_case("/inprivate")
            {
                in_private = true;
            } else if !trimmed.starts_with('-') && !trimmed.is_empty() && initial_url.is_none() {
                initial_url = Some(trimmed.to_string());
            }
        }
        Some(Self {
            app_id: Self::CANONICAL_APP_ID.to_string(),
            canonical_exe: Self::CANONICAL_EXE.to_string(),
            channel,
            compat_era,
            initial_url,
            in_private,
        })
    }
}

// =============================================================================
// Stomp Proxy Configuration & URL Codec
// =============================================================================

/// URL encoding codec used by `/scripts/stomp/`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
pub enum StompCodec {
    #[default]
    Xor,
    Plain,
}

impl StompCodec {
    pub fn encode(self, url: &str) -> String {
        match self {
            Self::Plain => percent_encode_component(url),
            Self::Xor => {
                let mut xored = String::with_capacity(url.len());
                for (i, ch) in url.chars().enumerate() {
                    if i % 2 == 1 && ch.is_ascii() {
                        xored.push((ch as u8 ^ 2) as char);
                    } else {
                        xored.push(ch);
                    }
                }
                percent_encode_component(&xored)
            }
        }
    }

    pub fn decode(self, encoded: &str) -> String {
        let unescaped = percent_decode(encoded);
        match self {
            Self::Plain => unescaped,
            Self::Xor => {
                let mut out = String::with_capacity(unescaped.len());
                for (i, ch) in unescaped.chars().enumerate() {
                    if i % 2 == 1 && ch.is_ascii() {
                        out.push((ch as u8 ^ 2) as char);
                    } else {
                        out.push(ch);
                    }
                }
                out
            }
        }
    }
}

/// Configuration matching `src/dom/browser.ts` Stomp + Wisp relay wiring.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StompConfig {
    pub directory: String,
    pub service_worker: String,
    pub codec: StompCodec,
    #[serde(rename = "relay_url")]
    pub wisp_relay_url: String,
    pub allow_direct_ip: bool,
    pub max_redirects: usize,
    pub user_agent: String,
}

impl Default for StompConfig {
    fn default() -> Self {
        #[cfg(target_arch = "wasm32")]
        {
            Self {
                directory: "/".to_string(),
                service_worker: String::new(),
                codec: StompCodec::Xor,
                wisp_relay_url: String::new(),
                allow_direct_ip: true,
                max_redirects: 20,
                user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.19041".to_string(),
            }
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            Self {
                directory: "/scripts/stomp/".to_string(),
                service_worker: "vibeos-isolation-sw.js".to_string(),
                codec: StompCodec::Xor,
                wisp_relay_url: "wss://wisp.baby/".to_string(),
                allow_direct_ip: true,
                max_redirects: 20,
                user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/70.0.3538.102 Safari/537.36 Edge/18.19041".to_string(),
            }
        }
    }
}

impl StompConfig {
    /// Encodes a target URL into a Stomp proxied path under `self.directory`.
    pub fn encode_url(&self, target_url: &str) -> String {
        let dir = if self.directory.ends_with('/') {
            self.directory.as_str()
        } else {
            "/"
        };
        format!("{dir}service/{}", self.codec.encode(target_url))
    }

    /// Decodes a Stomp proxied path back into the original target URL.
    pub fn decode_url(&self, stomp_path: &str) -> Option<String> {
        let dir = if self.directory.ends_with('/') {
            self.directory.as_str()
        } else {
            "/"
        };
        let prefix = format!("{dir}service/");
        let encoded = stomp_path.strip_prefix(&prefix)?;
        Some(self.codec.decode(encoded))
    }
}

// =============================================================================
// HTTP Request / Response / Cookies / Redirects
// =============================================================================

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StompRequest {
    pub method: String,
    pub url: String,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
    pub follow_redirects: bool,
}

impl StompRequest {
    pub fn get(url: impl Into<String>) -> Self {
        Self {
            method: "GET".to_string(),
            url: url.into(),
            headers: BTreeMap::new(),
            body: Vec::new(),
            follow_redirects: true,
        }
    }

    pub fn with_header(mut self, name: impl Into<String>, value: impl Into<String>) -> Self {
        self.headers.insert(name.into(), value.into());
        self
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StompResponse {
    pub status: u16,
    pub final_url: String,
    pub headers: BTreeMap<String, String>,
    pub set_cookies: Vec<String>,
    pub body: Vec<u8>,
    pub redirect_chain: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum StompError {
    InvalidUrl(String),
    TooManyRedirects(usize),
    Transport(WebErrorStatus, String),
}

/// A parsed HTTP cookie stored in `StompCookieJar`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StompCookie {
    pub name: String,
    pub value: String,
    pub domain: String,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    pub same_site: Option<String>,
    pub expires_at: Option<i64>,
}

/// Cookie jar used by `StompFetchBridge` across proxied navigations and downloads.
#[derive(Debug, Default, Clone)]
pub struct StompCookieJar {
    cookies: Vec<StompCookie>,
}

impl StompCookieJar {
    pub fn new() -> Self {
        Self::default()
    }

    /// Parses a `Set-Cookie` header for `request_url` and stores or removes the cookie.
    pub fn store_set_cookie(&mut self, request_url: &str, header: &str, now_unix_secs: i64) {
        let Some(host) = extract_uri_host(request_url) else {
            return;
        };
        let mut parts = header.split(';');
        let Some(nv) = parts.next() else {
            return;
        };
        let Some((raw_name, raw_value)) = nv.split_once('=') else {
            return;
        };
        let name = raw_name.trim().to_string();
        if name.is_empty() {
            return;
        }
        let value = raw_value.trim().to_string();
        let mut domain = host;
        let mut path = "/".to_string();
        let mut secure = false;
        let mut http_only = false;
        let mut same_site = None;
        let mut expires_at = None;

        for attr in parts {
            let trimmed = attr.trim();
            if trimmed.eq_ignore_ascii_case("secure") {
                secure = true;
            } else if trimmed.eq_ignore_ascii_case("httponly") {
                http_only = true;
            } else if let Some((k, v)) = trimmed.split_once('=') {
                let k_low = k.trim().to_ascii_lowercase();
                let v_trim = v.trim();
                match k_low.as_str() {
                    "domain" => {
                        let d = v_trim.trim_start_matches('.').to_ascii_lowercase();
                        if !d.is_empty() {
                            domain = d;
                        }
                    }
                    "path" => {
                        if !v_trim.is_empty() {
                            path = v_trim.to_string();
                        }
                    }
                    "samesite" => same_site = Some(v_trim.to_string()),
                    "max-age" => {
                        if let Ok(delta) = v_trim.parse::<i64>() {
                            expires_at = Some(now_unix_secs.saturating_add(delta));
                        }
                    }
                    _ => {}
                }
            }
        }

        // Remove any prior cookie with same (name, domain, path).
        self.cookies
            .retain(|c| !(c.name == name && c.domain == domain && c.path == path));

        if expires_at.is_none_or(|exp| exp > now_unix_secs) {
            self.cookies.push(StompCookie {
                name,
                value,
                domain,
                path,
                secure,
                http_only,
                same_site,
                expires_at,
            });
        }
    }

    /// Builds the `Cookie` request header value for `request_url`.
    pub fn cookie_header_for(&self, request_url: &str, now_unix_secs: i64) -> Option<String> {
        let host = extract_uri_host(request_url)?;
        let is_https = extract_uri_scheme(request_url)
            .is_some_and(|s| s.eq_ignore_ascii_case("https"));
        let req_path = extract_uri_path(request_url);

        let pairs: Vec<String> = self
            .cookies
            .iter()
            .filter(|c| c.expires_at.is_none_or(|exp| exp > now_unix_secs))
            .filter(|c| !c.secure || is_https)
            .filter(|c| domain_matches(&host, &c.domain))
            .filter(|c| req_path.starts_with(&c.path))
            .map(|c| format!("{}={}", c.name, c.value))
            .collect();

        if pairs.is_empty() {
            None
        } else {
            Some(pairs.join("; "))
        }
    }

    pub fn len(&self) -> usize {
        self.cookies.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cookies.is_empty()
    }

    pub fn clear(&mut self) {
        self.cookies.clear();
    }
}

/// Low-level transport trait implemented by the host Stomp/Wisp bridge (browser JS,
/// native vibeBox runtime, or `MockStompTransport` in tests).
pub trait StompTransport: Send + Sync {
    fn send(&self, request: &StompRequest) -> Result<StompResponse, StompError>;
}

/// High-level Stomp fetch bridge that applies default headers, cookies, URL rewriting,
/// and HTTP redirect following (301/302/303/307/308).
pub struct StompFetchBridge {
    config: StompConfig,
    transport: Arc<dyn StompTransport>,
    cookies: Mutex<StompCookieJar>,
}

impl StompFetchBridge {
    pub fn new(config: StompConfig, transport: Arc<dyn StompTransport>) -> Self {
        Self {
            config,
            transport,
            cookies: Mutex::new(StompCookieJar::new()),
        }
    }

    pub fn config(&self) -> &StompConfig {
        &self.config
    }

    pub fn rewrite_url(&self, target_url: &str) -> String {
        self.config.encode_url(target_url)
    }

    pub fn unrewrite_url(&self, stomp_path: &str) -> Option<String> {
        self.config.decode_url(stomp_path)
    }

    /// Executes a request through Stomp with cookie injection, `Set-Cookie` capture,
    /// and redirect resolution.
    pub fn fetch(
        &self,
        mut request: StompRequest,
        now_unix_secs: i64,
    ) -> Result<StompResponse, StompError> {
        if extract_uri_scheme(&request.url).is_none() {
            return Err(StompError::InvalidUrl(request.url));
        }

        let mut redirect_chain = Vec::new();
        for hop in 0..=self.config.max_redirects {
            if !request
                .headers
                .keys()
                .any(|k| k.eq_ignore_ascii_case("user-agent"))
            {
                request
                    .headers
                    .insert("User-Agent".to_string(), self.config.user_agent.clone());
            }

            if let Ok(jar) = self.cookies.lock()
                && let Some(cookie_hdr) = jar.cookie_header_for(&request.url, now_unix_secs)
            {
                request.headers.insert("Cookie".to_string(), cookie_hdr);
            }

            let mut response = self.transport.send(&request)?;

            if let Ok(mut jar) = self.cookies.lock() {
                for sc in &response.set_cookies {
                    jar.store_set_cookie(&request.url, sc, now_unix_secs);
                }
            }

            let is_redirect = matches!(response.status, 301 | 302 | 303 | 307 | 308);
            if request.follow_redirects && is_redirect {
                let location = response
                    .headers
                    .iter()
                    .find(|(k, _)| k.eq_ignore_ascii_case("location"))
                    .map(|(_, v)| v.clone());
                if let Some(loc) = location {
                    if hop >= self.config.max_redirects {
                        return Err(StompError::TooManyRedirects(self.config.max_redirects));
                    }
                    let next_url = resolve_redirect_url(&request.url, &loc);
                    redirect_chain.push(request.url.clone());
                    request.url = next_url;
                    // RFC 7231: 303 always switches to GET; 301/302 switch POST -> GET.
                    if response.status == 303
                        || (matches!(response.status, 301 | 302)
                            && request.method.eq_ignore_ascii_case("POST"))
                    {
                        request.method = "GET".to_string();
                        request.body.clear();
                    }
                    request.headers.remove("Cookie");
                    continue;
                }
            }

            response.final_url = request.url;
            response.redirect_chain = redirect_chain;
            return Ok(response);
        }

        Err(StompError::TooManyRedirects(self.config.max_redirects))
    }

    pub fn clear_cookies(&self) {
        if let Ok(mut jar) = self.cookies.lock() {
            jar.clear();
        }
    }
}

/// `DownloadTransport` adapter that runs Legacy Edge downloads through `StompFetchBridge`.
pub struct StompDownloadTransport {
    bridge: Arc<StompFetchBridge>,
    operations: Mutex<HashMap<Guid, DownloadOperationHandle>>,
}

impl StompDownloadTransport {
    pub fn new(bridge: Arc<StompFetchBridge>) -> Self {
        Self {
            bridge,
            operations: Mutex::new(HashMap::new()),
        }
    }
}

impl DownloadTransport for StompDownloadTransport {
    fn get_current_downloads(&self) -> Result<Vec<DownloadOperationHandle>, WebErrorStatus> {
        Ok(self
            .operations
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default())
    }

    fn create_download(
        &self,
        source_url: &str,
        destination: &StorageFileRef,
    ) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let req = StompRequest::get(source_url);
        let resp = self.bridge.fetch(req, 0).map_err(|e| match e {
            StompError::Transport(status, _) => status,
            StompError::InvalidUrl(_) => WebErrorStatus::HostNameNotResolved,
            StompError::TooManyRedirects(_) => WebErrorStatus::Unknown,
        })?;

        let status = match resp.status {
            200..=299 => BackgroundTransferStatus::Completed,
            401 => return Err(WebErrorStatus::Unauthorized),
            403 => return Err(WebErrorStatus::Forbidden),
            404 => return Err(WebErrorStatus::NotFound),
            502 => return Err(WebErrorStatus::BadGateway),
            503 => return Err(WebErrorStatus::ServiceUnavailable),
            504 => return Err(WebErrorStatus::GatewayTimeout),
            _ => BackgroundTransferStatus::Error,
        };

        let len = resp.body.len() as u64;
        let handle = DownloadOperationHandle {
            guid: Guid::new_v4(),
            requested_uri: resp.final_url,
            result_file: Some(destination.clone()),
            progress: DownloadProgress {
                bytes_received: len,
                total_bytes_to_receive: len,
                status,
                current_web_error: None,
            },
        };
        if let Ok(mut g) = self.operations.lock() {
            g.insert(handle.guid, handle.clone());
        }
        Ok(handle)
    }

    fn pause(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let mut g = self
            .operations
            .lock()
            .map_err(|_| WebErrorStatus::Unknown)?;
        let op = g.get_mut(&operation_guid).ok_or(WebErrorStatus::NotFound)?;
        op.progress.status = BackgroundTransferStatus::PausedByApplication;
        Ok(op.clone())
    }

    fn resume(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let mut g = self
            .operations
            .lock()
            .map_err(|_| WebErrorStatus::Unknown)?;
        let op = g.get_mut(&operation_guid).ok_or(WebErrorStatus::NotFound)?;
        op.progress.status = BackgroundTransferStatus::Running;
        Ok(op.clone())
    }

    fn cancel(&self, operation_guid: Guid) -> Result<DownloadOperationHandle, WebErrorStatus> {
        let mut g = self
            .operations
            .lock()
            .map_err(|_| WebErrorStatus::Unknown)?;
        let op = g.get_mut(&operation_guid).ok_or(WebErrorStatus::NotFound)?;
        op.progress.status = BackgroundTransferStatus::Canceled;
        Ok(op.clone())
    }

    fn get_operation(&self, operation_guid: Guid) -> Option<DownloadOperationHandle> {
        self.operations.lock().ok()?.get(&operation_guid).cloned()
    }
}

/// Deterministic mock `StompTransport` for unit and differential tests.
#[derive(Debug, Default)]
pub struct MockStompTransport {
    routes: Mutex<HashMap<String, StompResponse>>,
    requests_seen: Mutex<Vec<StompRequest>>,
}

impl MockStompTransport {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn add_route(&self, url: impl Into<String>, response: StompResponse) {
        if let Ok(mut g) = self.routes.lock() {
            g.insert(url.into(), response);
        }
    }

    pub fn requests_seen(&self) -> Vec<StompRequest> {
        self.requests_seen
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }
}

impl StompTransport for MockStompTransport {
    fn send(&self, request: &StompRequest) -> Result<StompResponse, StompError> {
        if let Ok(mut log) = self.requests_seen.lock() {
            log.push(request.clone());
        }
        let guard = self
            .routes
            .lock()
            .map_err(|_| StompError::Transport(WebErrorStatus::Unknown, "lock poisoned".into()))?;
        guard.get(&request.url).cloned().ok_or_else(|| {
            StompError::Transport(
                WebErrorStatus::NotFound,
                format!("no mock route for {}", request.url),
            )
        })
    }
}

/// Resolves a `Location` header against a base URL (handles absolute, scheme-relative,
/// root-relative, and relative paths).
pub fn resolve_redirect_url(base_url: &str, location: &str) -> String {
    let loc = location.trim();
    if extract_uri_scheme(loc).is_some() {
        return loc.to_string();
    }
    if let Some(rest) = loc.strip_prefix("//") {
        let scheme = extract_uri_scheme(base_url).unwrap_or_else(|| "https".to_string());
        return format!("{scheme}://{rest}");
    }
    let Some(scheme_pos) = base_url.find("://") else {
        return loc.to_string();
    };
    let after_scheme = &base_url[scheme_pos + 3..];
    let origin_end = after_scheme
        .find(['/', '?', '#'])
        .map(|i| scheme_pos + 3 + i)
        .unwrap_or(base_url.len());
    let origin = &base_url[..origin_end];
    if loc.starts_with('/') {
        format!("{origin}{loc}")
    } else {
        let base_path = &base_url[origin_end..];
        let dir = base_path
            .rsplit_once('/')
            .map(|(prefix, _)| prefix)
            .unwrap_or("");
        format!("{origin}{dir}/{loc}")
    }
}

fn extract_uri_path(url: &str) -> String {
    let Some(scheme_pos) = url.find("://") else {
        return "/".to_string();
    };
    let after_scheme = &url[scheme_pos + 3..];
    match after_scheme.find('/') {
        Some(idx) => {
            let p = &after_scheme[idx..];
            let end = p.find(['?', '#']).unwrap_or(p.len());
            p[..end].to_string()
        }
        None => "/".to_string(),
    }
}

fn domain_matches(host: &str, cookie_domain: &str) -> bool {
    let h = host.to_ascii_lowercase();
    let d = cookie_domain.to_ascii_lowercase();
    h == d || h.ends_with(&format!(".{d}"))
}

fn percent_encode_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for byte in input.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(&mut out, "%{byte:02X}");
        }
    }
    out
}
