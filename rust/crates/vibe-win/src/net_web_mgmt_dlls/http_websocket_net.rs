//! HTTP Server API (`httpapi.dll`), WebIO HTTP/1.1 connection pool (`webio.dll`),
//! RFC 6455 WebSocket codec (`websocket.dll`), Network Store Interface (`nsi.dll`,
//! `winnsi.dll`), Network List Manager (`netprofm.dll`), NLA (`nlaapi.dll`),
//! Windows Connection Manager (`wcmapi.dll`), 802.3 Wired AutoConfig (`dot3api.dll`),
//! EAP Host Peer Proxy (`eappprxy.dll`), On-Demand Route Helper
//! (`ondemandconnroutehelper.dll`), and ICMP Echo (`icmp.dll`).

use std::collections::{BTreeMap, VecDeque};

// ---------------------------------------------------------------------------
// Common Win32 / IP status codes
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_NOT_ENOUGH_MEMORY: u32 = 8;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_ALREADY_EXISTS: u32 = 183;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;
pub const ERROR_NOT_FOUND: u32 = 1168;
pub const IP_SUCCESS: u32 = 0;
pub const IP_DEST_HOST_UNREACHABLE: u32 = 11003;
pub const IP_REQ_TIMED_OUT: u32 = 11010;

// ---------------------------------------------------------------------------
// 1. httpapi.dll + webio.dll
// ---------------------------------------------------------------------------

pub const HTTP_INITIALIZE_SERVER: u32 = 0x0000_0001;
pub const HTTP_INITIALIZE_CONFIG: u32 = 0x0000_0002;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HttpApiVersion {
    pub major: u16,
    pub minor: u16,
}

impl HttpApiVersion {
    pub const V1: Self = Self { major: 1, minor: 0 };
    pub const V2: Self = Self { major: 2, minor: 0 };
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpRequest {
    pub request_id: u64,
    pub method: String,
    pub raw_url: String,
    pub host: String,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status_code: u16,
    pub reason: String,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
}

impl HttpResponse {
    pub fn ok_text(body: impl Into<String>) -> Self {
        let bytes = body.into().into_bytes();
        let mut headers = BTreeMap::new();
        headers.insert("Content-Type".to_string(), "text/plain; charset=utf-8".to_string());
        headers.insert("Content-Length".to_string(), bytes.len().to_string());
        Self {
            status_code: 200,
            reason: "OK".to_string(),
            headers,
            body: bytes,
        }
    }
}

#[derive(Debug, Clone)]
struct HttpRequestQueue {
    urls: Vec<String>,
    pending: VecDeque<HttpRequest>,
    sent_responses: BTreeMap<u64, HttpResponse>,
}

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct WebIoPoolKey {
    pub host: String,
    pub port: u16,
    pub tls: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebIoConnection {
    pub conn_id: u64,
    pub key: WebIoPoolKey,
    pub requests_served: u64,
    pub keep_alive: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct WebIoPoolStats {
    pub pool_hits: u64,
    pub pool_misses: u64,
    pub active_connections: usize,
    pub idle_connections: usize,
}

/// Combined state for `httpapi.dll` (HTTP Server API) and `webio.dll` (HTTP/1.1 connection pool).
#[derive(Debug, Clone)]
pub struct HttpApiWebIo {
    http_initialized: bool,
    http_flags: u32,
    http_version: HttpApiVersion,
    next_handle: u64,
    next_request_id: u64,
    queues: BTreeMap<u64, HttpRequestQueue>,
    webio_initialized: bool,
    next_conn_id: u64,
    max_idle_per_host: usize,
    idle_pool: BTreeMap<WebIoPoolKey, VecDeque<WebIoConnection>>,
    active_conns: BTreeMap<u64, WebIoConnection>,
    pool_hits: u64,
    pool_misses: u64,
}

impl Default for HttpApiWebIo {
    fn default() -> Self {
        Self::new()
    }
}

impl HttpApiWebIo {
    pub fn new() -> Self {
        Self {
            http_initialized: false,
            http_flags: 0,
            http_version: HttpApiVersion::V1,
            next_handle: 0x1000,
            next_request_id: 1,
            queues: BTreeMap::new(),
            webio_initialized: false,
            next_conn_id: 1,
            max_idle_per_host: 6,
            idle_pool: BTreeMap::new(),
            active_conns: BTreeMap::new(),
            pool_hits: 0,
            pool_misses: 0,
        }
    }

    // --- httpapi.dll ---

    pub fn http_initialize(&mut self, version: HttpApiVersion, flags: u32) -> u32 {
        if version.major == 0 || version.major > 2 {
            return ERROR_INVALID_PARAMETER;
        }
        if flags & !(HTTP_INITIALIZE_SERVER | HTTP_INITIALIZE_CONFIG) != 0 {
            return ERROR_INVALID_PARAMETER;
        }
        self.http_initialized = true;
        self.http_version = version;
        self.http_flags |= flags;
        ERROR_SUCCESS
    }

    pub fn http_terminate(&mut self, flags: u32) -> u32 {
        if !self.http_initialized {
            return ERROR_INVALID_PARAMETER;
        }
        self.http_flags &= !flags;
        if self.http_flags == 0 {
            self.http_initialized = false;
            self.queues.clear();
        }
        ERROR_SUCCESS
    }

    pub fn http_create_http_handle(&mut self) -> Result<u64, u32> {
        if !self.http_initialized {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let handle = self.next_handle;
        self.next_handle += 4;
        self.queues.insert(
            handle,
            HttpRequestQueue {
                urls: Vec::new(),
                pending: VecDeque::new(),
                sent_responses: BTreeMap::new(),
            },
        );
        Ok(handle)
    }

    pub fn http_close_handle(&mut self, req_queue_handle: u64) -> u32 {
        if self.queues.remove(&req_queue_handle).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    pub fn http_add_url(&mut self, req_queue_handle: u64, fully_qualified_url: &str) -> u32 {
        if !fully_qualified_url.starts_with("http://") && !fully_qualified_url.starts_with("https://")
        {
            return ERROR_INVALID_PARAMETER;
        }
        for q in self.queues.values() {
            if q.urls.iter().any(|u| u.eq_ignore_ascii_case(fully_qualified_url)) {
                return ERROR_ALREADY_EXISTS;
            }
        }
        let Some(queue) = self.queues.get_mut(&req_queue_handle) else {
            return ERROR_INVALID_HANDLE;
        };
        queue.urls.push(fully_qualified_url.to_string());
        ERROR_SUCCESS
    }

    pub fn http_remove_url(&mut self, req_queue_handle: u64, fully_qualified_url: &str) -> u32 {
        let Some(queue) = self.queues.get_mut(&req_queue_handle) else {
            return ERROR_INVALID_HANDLE;
        };
        let before = queue.urls.len();
        queue
            .urls
            .retain(|u| !u.eq_ignore_ascii_case(fully_qualified_url));
        if queue.urls.len() == before {
            ERROR_NOT_FOUND
        } else {
            ERROR_SUCCESS
        }
    }

    /// Dispatches an incoming HTTP request into the queue whose registered URL prefix matches.
    pub fn http_enqueue_request(
        &mut self,
        req_queue_handle: u64,
        method: &str,
        raw_url: &str,
        host: &str,
        headers: BTreeMap<String, String>,
        body: Vec<u8>,
    ) -> Result<u64, u32> {
        let Some(queue) = self.queues.get_mut(&req_queue_handle) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        let request_id = self.next_request_id;
        self.next_request_id += 1;
        queue.pending.push_back(HttpRequest {
            request_id,
            method: method.to_string(),
            raw_url: raw_url.to_string(),
            host: host.to_string(),
            headers,
            body,
        });
        Ok(request_id)
    }

    pub fn http_receive_http_request(&mut self, req_queue_handle: u64) -> Result<HttpRequest, u32> {
        let Some(queue) = self.queues.get_mut(&req_queue_handle) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        queue.pending.pop_front().ok_or(ERROR_NO_MORE_ITEMS)
    }

    pub fn http_send_http_response(
        &mut self,
        req_queue_handle: u64,
        request_id: u64,
        response: HttpResponse,
    ) -> Result<usize, u32> {
        let Some(queue) = self.queues.get_mut(&req_queue_handle) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        let wire = Self::format_http11_response(&response);
        let bytes_sent = wire.len();
        queue.sent_responses.insert(request_id, response);
        Ok(bytes_sent)
    }

    pub fn http_get_sent_response(
        &self,
        req_queue_handle: u64,
        request_id: u64,
    ) -> Option<&HttpResponse> {
        self.queues
            .get(&req_queue_handle)
            .and_then(|q| q.sent_responses.get(&request_id))
    }

    pub fn format_http11_response(resp: &HttpResponse) -> Vec<u8> {
        let mut out = format!("HTTP/1.1 {} {}\r\n", resp.status_code, resp.reason);
        for (k, v) in &resp.headers {
            out.push_str(k);
            out.push_str(": ");
            out.push_str(v);
            out.push_str("\r\n");
        }
        out.push_str("\r\n");
        let mut bytes = out.into_bytes();
        bytes.extend_from_slice(&resp.body);
        bytes
    }

    // --- webio.dll ---

    pub fn web_initialize(&mut self) -> u32 {
        self.webio_initialized = true;
        ERROR_SUCCESS
    }

    pub fn web_terminate(&mut self) -> u32 {
        self.webio_initialized = false;
        self.idle_pool.clear();
        self.active_conns.clear();
        ERROR_SUCCESS
    }

    pub fn web_acquire_connection(
        &mut self,
        host: &str,
        port: u16,
        tls: bool,
    ) -> Result<WebIoConnection, u32> {
        if !self.webio_initialized || host.is_empty() || port == 0 {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let key = WebIoPoolKey {
            host: host.to_ascii_lowercase(),
            port,
            tls,
        };
        if let Some(bucket) = self.idle_pool.get_mut(&key)
            && let Some(mut conn) = bucket.pop_front()
        {
            conn.requests_served += 1;
            self.pool_hits += 1;
            self.active_conns.insert(conn.conn_id, conn.clone());
            return Ok(conn);
        }
        let conn = WebIoConnection {
            conn_id: self.next_conn_id,
            key,
            requests_served: 1,
            keep_alive: true,
        };
        self.next_conn_id += 1;
        self.pool_misses += 1;
        self.active_conns.insert(conn.conn_id, conn.clone());
        Ok(conn)
    }

    pub fn web_release_connection(&mut self, conn_id: u64, reusable: bool) -> u32 {
        let Some(conn) = self.active_conns.remove(&conn_id) else {
            return ERROR_INVALID_HANDLE;
        };
        if reusable && conn.keep_alive {
            let bucket = self.idle_pool.entry(conn.key.clone()).or_default();
            if bucket.len() < self.max_idle_per_host {
                bucket.push_back(conn);
            }
        }
        ERROR_SUCCESS
    }

    pub fn web_pool_stats(&self) -> WebIoPoolStats {
        let idle_connections = self.idle_pool.values().map(VecDeque::len).sum();
        WebIoPoolStats {
            pool_hits: self.pool_hits,
            pool_misses: self.pool_misses,
            active_connections: self.active_conns.len(),
            idle_connections,
        }
    }
}

// ---------------------------------------------------------------------------
// 2. websocket.dll (RFC 6455 exact codec + SHA-1 + Base64)
// ---------------------------------------------------------------------------

pub const WS_RFC6455_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum WebSocketOpcode {
    Continuation = 0x0,
    Text = 0x1,
    Binary = 0x2,
    Close = 0x8,
    Ping = 0x9,
    Pong = 0xA,
}

impl WebSocketOpcode {
    pub fn from_u8(v: u8) -> Result<Self, WebSocketError> {
        match v {
            0x0 => Ok(Self::Continuation),
            0x1 => Ok(Self::Text),
            0x2 => Ok(Self::Binary),
            0x8 => Ok(Self::Close),
            0x9 => Ok(Self::Ping),
            0xA => Ok(Self::Pong),
            _ => Err(WebSocketError::InvalidOpcode(v)),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WebSocketError {
    IncompleteFrame,
    InvalidOpcode(u8),
    InvalidPayloadLength,
    InvalidHandshake,
    InvalidHandle,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebSocketFrame {
    pub fin: bool,
    pub rsv1: bool,
    pub rsv2: bool,
    pub rsv3: bool,
    pub opcode: WebSocketOpcode,
    pub mask: Option<[u8; 4]>,
    pub payload: Vec<u8>,
}

impl WebSocketFrame {
    pub fn text(msg: &str, mask: Option<[u8; 4]>) -> Self {
        Self {
            fin: true,
            rsv1: false,
            rsv2: false,
            rsv3: false,
            opcode: WebSocketOpcode::Text,
            mask,
            payload: msg.as_bytes().to_vec(),
        }
    }

    pub fn binary(data: Vec<u8>, mask: Option<[u8; 4]>) -> Self {
        Self {
            fin: true,
            rsv1: false,
            rsv2: false,
            rsv3: false,
            opcode: WebSocketOpcode::Binary,
            mask,
            payload: data,
        }
    }

    pub fn close(code: u16, reason: &str, mask: Option<[u8; 4]>) -> Self {
        let mut payload = Vec::with_capacity(2 + reason.len());
        payload.extend_from_slice(&code.to_be_bytes());
        payload.extend_from_slice(reason.as_bytes());
        Self {
            fin: true,
            rsv1: false,
            rsv2: false,
            rsv3: false,
            opcode: WebSocketOpcode::Close,
            mask,
            payload,
        }
    }

    pub fn ping(data: Vec<u8>, mask: Option<[u8; 4]>) -> Self {
        Self {
            fin: true,
            rsv1: false,
            rsv2: false,
            rsv3: false,
            opcode: WebSocketOpcode::Ping,
            mask,
            payload: data,
        }
    }

    pub fn pong(data: Vec<u8>, mask: Option<[u8; 4]>) -> Self {
        Self {
            fin: true,
            rsv1: false,
            rsv2: false,
            rsv3: false,
            opcode: WebSocketOpcode::Pong,
            mask,
            payload: data,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WebSocketRole {
    Client,
    Server,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WebSocketSession {
    pub handle: u64,
    pub role: WebSocketRole,
    pub handshake_complete: bool,
    pub subprotocol: Option<String>,
}

/// Zero-dependency RFC 6455 WebSocket implementation (`websocket.dll`).
#[derive(Debug, Clone, Default)]
pub struct WebSocketCodec {
    next_handle: u64,
    sessions: BTreeMap<u64, WebSocketSession>,
}

impl WebSocketCodec {
    pub fn new() -> Self {
        Self {
            next_handle: 1,
            sessions: BTreeMap::new(),
        }
    }

    /// FIPS 180-4 SHA-1 hash used by RFC 6455 handshake (`Sec-WebSocket-Accept`).
    pub fn sha1(data: &[u8]) -> [u8; 20] {
        let mut h0: u32 = 0x6745_2301;
        let mut h1: u32 = 0xEFCD_AB89;
        let mut h2: u32 = 0x98BA_DCFE;
        let mut h3: u32 = 0x1032_5476;
        let mut h4: u32 = 0xC3D2_E1F0;

        let bit_len = (data.len() as u64).wrapping_mul(8);
        let mut msg = data.to_vec();
        msg.push(0x80);
        while (msg.len() % 64) != 56 {
            msg.push(0x00);
        }
        msg.extend_from_slice(&bit_len.to_be_bytes());

        for chunk in msg.chunks_exact(64) {
            let mut w = [0u32; 80];
            for i in 0..16 {
                let off = i * 4;
                w[i] = u32::from_be_bytes([
                    chunk[off],
                    chunk[off + 1],
                    chunk[off + 2],
                    chunk[off + 3],
                ]);
            }
            for i in 16..80 {
                w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
            }

            let mut a = h0;
            let mut b = h1;
            let mut c = h2;
            let mut d = h3;
            let mut e = h4;

            for (i, &wi) in w.iter().enumerate() {
                let (f, k) = match i {
                    0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                    20..=39 => (b ^ c ^ d, 0x6ED9_EBA1u32),
                    40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC_u32),
                    _ => (b ^ c ^ d, 0xCA62_C1D6u32),
                };
                let temp = a
                    .rotate_left(5)
                    .wrapping_add(f)
                    .wrapping_add(e)
                    .wrapping_add(k)
                    .wrapping_add(wi);
                e = d;
                d = c;
                c = b.rotate_left(30);
                b = a;
                a = temp;
            }

            h0 = h0.wrapping_add(a);
            h1 = h1.wrapping_add(b);
            h2 = h2.wrapping_add(c);
            h3 = h3.wrapping_add(d);
            h4 = h4.wrapping_add(e);
        }

        let mut out = [0u8; 20];
        out[0..4].copy_from_slice(&h0.to_be_bytes());
        out[4..8].copy_from_slice(&h1.to_be_bytes());
        out[8..12].copy_from_slice(&h2.to_be_bytes());
        out[12..16].copy_from_slice(&h3.to_be_bytes());
        out[16..20].copy_from_slice(&h4.to_be_bytes());
        out
    }

    /// RFC 4648 standard Base64 encoder.
    pub fn base64_encode(input: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
        let mut i = 0;
        while i + 3 <= input.len() {
            let n = ((input[i] as u32) << 16)
                | ((input[i + 1] as u32) << 8)
                | (input[i + 2] as u32);
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
            out.push(TABLE[(n & 0x3F) as usize] as char);
            i += 3;
        }
        let rem = input.len() - i;
        if rem == 1 {
            let n = (input[i] as u32) << 16;
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push('=');
            out.push('=');
        } else if rem == 2 {
            let n = ((input[i] as u32) << 16) | ((input[i + 1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
            out.push(TABLE[((n >> 6) & 0x3F) as usize] as char);
            out.push('=');
        }
        out
    }

    /// Computes RFC 6455 `Sec-WebSocket-Accept` from `Sec-WebSocket-Key`.
    pub fn compute_accept_key(sec_websocket_key: &str) -> String {
        let mut combined = String::with_capacity(sec_websocket_key.len() + WS_RFC6455_GUID.len());
        combined.push_str(sec_websocket_key.trim());
        combined.push_str(WS_RFC6455_GUID);
        let digest = Self::sha1(combined.as_bytes());
        Self::base64_encode(&digest)
    }

    pub fn build_server_handshake(sec_websocket_key: &str, protocol: Option<&str>) -> String {
        let accept = Self::compute_accept_key(sec_websocket_key);
        let mut resp = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n"
        );
        if let Some(proto) = protocol {
            resp.push_str(&format!("Sec-WebSocket-Protocol: {proto}\r\n"));
        }
        resp.push_str("\r\n");
        resp
    }

    pub fn validate_server_handshake(
        sec_websocket_key: &str,
        response: &str,
    ) -> Result<(), WebSocketError> {
        let expected_accept = Self::compute_accept_key(sec_websocket_key);
        let mut lines = response.split("\r\n");
        let status = lines.next().ok_or(WebSocketError::InvalidHandshake)?;
        if !status.starts_with("HTTP/1.1 101") {
            return Err(WebSocketError::InvalidHandshake);
        }
        let mut has_upgrade = false;
        let mut has_connection = false;
        let mut has_accept = false;
        for line in lines {
            if line.is_empty() {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                let key = k.trim();
                let val = v.trim();
                if key.eq_ignore_ascii_case("Upgrade") && val.eq_ignore_ascii_case("websocket") {
                    has_upgrade = true;
                } else if key.eq_ignore_ascii_case("Connection")
                    && val.to_ascii_lowercase().contains("upgrade")
                {
                    has_connection = true;
                } else if key.eq_ignore_ascii_case("Sec-WebSocket-Accept")
                    && val == expected_accept
                {
                    has_accept = true;
                }
            }
        }
        if has_upgrade && has_connection && has_accept {
            Ok(())
        } else {
            Err(WebSocketError::InvalidHandshake)
        }
    }

    /// Encodes a single RFC 6455 frame with 7/16/64-bit length and optional 4-byte XOR mask.
    pub fn encode_frame(frame: &WebSocketFrame) -> Vec<u8> {
        let b0 = ((frame.fin as u8) << 7)
            | ((frame.rsv1 as u8) << 6)
            | ((frame.rsv2 as u8) << 5)
            | ((frame.rsv3 as u8) << 4)
            | (frame.opcode as u8);

        let mask_bit = if frame.mask.is_some() { 0x80u8 } else { 0x00u8 };
        let len = frame.payload.len();
        let mut out = Vec::with_capacity(14 + len);
        out.push(b0);

        if len <= 125 {
            out.push(mask_bit | (len as u8));
        } else if len <= 65_535 {
            out.push(mask_bit | 126);
            out.extend_from_slice(&(len as u16).to_be_bytes());
        } else {
            out.push(mask_bit | 127);
            out.extend_from_slice(&(len as u64).to_be_bytes());
        }

        if let Some(mask_key) = frame.mask {
            out.extend_from_slice(&mask_key);
            for (i, &byte) in frame.payload.iter().enumerate() {
                out.push(byte ^ mask_key[i & 3]);
            }
        } else {
            out.extend_from_slice(&frame.payload);
        }
        out
    }

    /// Decodes a single RFC 6455 frame and returns `(frame, bytes_consumed)`.
    pub fn decode_frame(buf: &[u8]) -> Result<(WebSocketFrame, usize), WebSocketError> {
        if buf.len() < 2 {
            return Err(WebSocketError::IncompleteFrame);
        }
        let b0 = buf[0];
        let b1 = buf[1];
        let fin = (b0 & 0x80) != 0;
        let rsv1 = (b0 & 0x40) != 0;
        let rsv2 = (b0 & 0x20) != 0;
        let rsv3 = (b0 & 0x10) != 0;
        let opcode = WebSocketOpcode::from_u8(b0 & 0x0F)?;
        let masked = (b1 & 0x80) != 0;
        let len7 = b1 & 0x7F;

        let mut offset = 2usize;
        let payload_len: usize = match len7 {
            0..=125 => len7 as usize,
            126 => {
                if buf.len() < offset + 2 {
                    return Err(WebSocketError::IncompleteFrame);
                }
                let v = u16::from_be_bytes([buf[offset], buf[offset + 1]]) as usize;
                offset += 2;
                v
            }
            127 => {
                if buf.len() < offset + 8 {
                    return Err(WebSocketError::IncompleteFrame);
                }
                let raw = u64::from_be_bytes([
                    buf[offset],
                    buf[offset + 1],
                    buf[offset + 2],
                    buf[offset + 3],
                    buf[offset + 4],
                    buf[offset + 5],
                    buf[offset + 6],
                    buf[offset + 7],
                ]);
                if raw & (1u64 << 63) != 0 {
                    return Err(WebSocketError::InvalidPayloadLength);
                }
                offset += 8;
                usize::try_from(raw).map_err(|_| WebSocketError::InvalidPayloadLength)?
            }
            _ => unreachable!(),
        };

        let mask = if masked {
            if buf.len() < offset + 4 {
                return Err(WebSocketError::IncompleteFrame);
            }
            let key = [
                buf[offset],
                buf[offset + 1],
                buf[offset + 2],
                buf[offset + 3],
            ];
            offset += 4;
            Some(key)
        } else {
            None
        };

        let end = offset
            .checked_add(payload_len)
            .ok_or(WebSocketError::InvalidPayloadLength)?;
        if buf.len() < end {
            return Err(WebSocketError::IncompleteFrame);
        }

        let mut payload = buf[offset..end].to_vec();
        if let Some(mask_key) = mask {
            for (i, byte) in payload.iter_mut().enumerate() {
                *byte ^= mask_key[i & 3];
            }
        }

        Ok((
            WebSocketFrame {
                fin,
                rsv1,
                rsv2,
                rsv3,
                opcode,
                mask,
                payload,
            },
            end,
        ))
    }

    pub fn websocket_create_client_handle(&mut self) -> u64 {
        let handle = self.next_handle;
        self.next_handle += 1;
        self.sessions.insert(
            handle,
            WebSocketSession {
                handle,
                role: WebSocketRole::Client,
                handshake_complete: false,
                subprotocol: None,
            },
        );
        handle
    }

    pub fn websocket_create_server_handle(&mut self) -> u64 {
        let handle = self.next_handle;
        self.next_handle += 1;
        self.sessions.insert(
            handle,
            WebSocketSession {
                handle,
                role: WebSocketRole::Server,
                handshake_complete: false,
                subprotocol: None,
            },
        );
        handle
    }

    pub fn websocket_complete_handshake(
        &mut self,
        handle: u64,
        subprotocol: Option<String>,
    ) -> Result<(), WebSocketError> {
        let session = self
            .sessions
            .get_mut(&handle)
            .ok_or(WebSocketError::InvalidHandle)?;
        session.handshake_complete = true;
        session.subprotocol = subprotocol;
        Ok(())
    }

    pub fn websocket_delete_handle(&mut self, handle: u64) -> bool {
        self.sessions.remove(&handle).is_some()
    }
}

// ---------------------------------------------------------------------------
// 3. nsi.dll, winnsi.dll, netprofm.dll, nlaapi.dll, wcmapi.dll, dot3api.dll,
//    eappprxy.dll, ondemandconnroutehelper.dll, icmp.dll
// ---------------------------------------------------------------------------

pub const NLM_CONNECTIVITY_DISCONNECTED: u32 = 0x0000;
pub const NLM_CONNECTIVITY_IPV4_NOTRAFFIC: u32 = 0x0001;
pub const NLM_CONNECTIVITY_IPV6_NOTRAFFIC: u32 = 0x0002;
pub const NLM_CONNECTIVITY_IPV4_SUBNET: u32 = 0x0010;
pub const NLM_CONNECTIVITY_IPV4_LOCALNETWORK: u32 = 0x0020;
pub const NLM_CONNECTIVITY_IPV4_INTERNET: u32 = 0x0040;
pub const NLM_CONNECTIVITY_IPV6_SUBNET: u32 = 0x0100;
pub const NLM_CONNECTIVITY_IPV6_LOCALNETWORK: u32 = 0x0200;
pub const NLM_CONNECTIVITY_IPV6_INTERNET: u32 = 0x0400;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum NsiModuleId {
    Ipv4,
    Ipv6,
    Tcp,
    Ndis,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum NsiStore {
    Active,
    Persistent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NlmNetworkCategory {
    Public,
    Private,
    DomainAuthenticated,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NlmNetworkProfile {
    pub guid: String,
    pub name: String,
    pub category: NlmNetworkCategory,
    pub connectivity: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NlaNetworkLocation {
    pub name: String,
    pub domain: String,
    pub interface_index: u32,
    pub internet_reachable: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WcmMediaType {
    Ethernet,
    Wifi,
    Cellular,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WcmCostType {
    Unrestricted,
    Fixed,
    Variable,
    OverDataLimit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WcmProfileInfo {
    pub profile_name: String,
    pub media_type: WcmMediaType,
    pub cost_type: WcmCostType,
    pub interface_index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Dot3InterfaceInfo {
    pub guid: String,
    pub description: String,
    pub connected: bool,
    pub auth_enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EapSession {
    pub session_id: u32,
    pub method_type: u8,
    pub authenticated: bool,
    pub packets_processed: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IcmpEchoReply {
    pub address: [u8; 4],
    pub status: u32,
    pub round_trip_time_ms: u32,
    pub ttl: u8,
    pub data: Vec<u8>,
}

/// Network Store Interface (`nsi.dll`/`winnsi.dll`), Network List Manager (`netprofm.dll`),
/// NLA (`nlaapi.dll`), WCM (`wcmapi.dll`), 802.3 (`dot3api.dll`), EAP (`eappprxy.dll`),
/// On-Demand Route Helper (`ondemandconnroutehelper.dll`), and ICMP (`icmp.dll`).
#[derive(Debug, Clone)]
pub struct NetStateNsiNla {
    nsi_store: BTreeMap<(NsiStore, NsiModuleId, u32, Vec<u8>), Vec<u8>>,
    nlm_networks: Vec<NlmNetworkProfile>,
    nla_locations: Vec<NlaNetworkLocation>,
    nla_lookups: BTreeMap<u64, usize>,
    next_nla_handle: u64,
    wcm_profiles: Vec<WcmProfileInfo>,
    wcm_properties: BTreeMap<String, Vec<u8>>,
    dot3_handles: BTreeMap<u64, bool>,
    next_dot3_handle: u64,
    dot3_interfaces: Vec<Dot3InterfaceInfo>,
    eap_sessions: BTreeMap<u32, EapSession>,
    next_eap_session: u32,
    route_table: BTreeMap<String, u32>,
    default_interface_index: u32,
    icmp_handles: BTreeMap<u64, bool>,
    next_icmp_handle: u64,
}

impl Default for NetStateNsiNla {
    fn default() -> Self {
        Self::new()
    }
}

impl NetStateNsiNla {
    pub fn new() -> Self {
        let mut nsi_store = BTreeMap::new();
        // Seed default IPv4 interface entry (ifIndex = 12, 10.0.2.15)
        nsi_store.insert(
            (NsiStore::Active, NsiModuleId::Ipv4, 1, vec![0, 0, 0, 12]),
            vec![10, 0, 2, 15],
        );

        let nlm_networks = vec![NlmNetworkProfile {
            guid: "{A1B2C3D4-E5F6-4789-ABCD-0123456789AB}".to_string(),
            name: "vibeOS Ethernet".to_string(),
            category: NlmNetworkCategory::Private,
            connectivity: NLM_CONNECTIVITY_IPV4_LOCALNETWORK | NLM_CONNECTIVITY_IPV4_INTERNET,
        }];

        let nla_locations = vec![NlaNetworkLocation {
            name: "vibeOS Ethernet".to_string(),
            domain: "localdomain".to_string(),
            interface_index: 12,
            internet_reachable: true,
        }];

        let wcm_profiles = vec![WcmProfileInfo {
            profile_name: "Ethernet0".to_string(),
            media_type: WcmMediaType::Ethernet,
            cost_type: WcmCostType::Unrestricted,
            interface_index: 12,
        }];

        let dot3_interfaces = vec![Dot3InterfaceInfo {
            guid: "{11111111-2222-3333-4444-555555555555}".to_string(),
            description: "vibeOS Virtual Gigabit Ethernet".to_string(),
            connected: true,
            auth_enabled: false,
        }];

        let mut route_table = BTreeMap::new();
        route_table.insert("localhost".to_string(), 1);
        route_table.insert("127.0.0.1".to_string(), 1);

        Self {
            nsi_store,
            nlm_networks,
            nla_locations,
            nla_lookups: BTreeMap::new(),
            next_nla_handle: 1,
            wcm_profiles,
            wcm_properties: BTreeMap::new(),
            dot3_handles: BTreeMap::new(),
            next_dot3_handle: 1,
            dot3_interfaces,
            eap_sessions: BTreeMap::new(),
            next_eap_session: 1,
            route_table,
            default_interface_index: 12,
            icmp_handles: BTreeMap::new(),
            next_icmp_handle: 1,
        }
    }

    // --- nsi.dll & winnsi.dll ---

    pub fn nsi_set_parameter(
        &mut self,
        store: NsiStore,
        module: NsiModuleId,
        object_index: u32,
        key: Vec<u8>,
        value: Vec<u8>,
    ) -> u32 {
        self.nsi_store
            .insert((store, module, object_index, key), value);
        ERROR_SUCCESS
    }

    pub fn nsi_get_parameter(
        &self,
        store: NsiStore,
        module: NsiModuleId,
        object_index: u32,
        key: &[u8],
    ) -> Result<Vec<u8>, u32> {
        self.nsi_store
            .get(&(store, module, object_index, key.to_vec()))
            .cloned()
            .ok_or(ERROR_NOT_FOUND)
    }

    pub fn nsi_enumerate_objects_all_parameters(
        &self,
        store: NsiStore,
        module: NsiModuleId,
        object_index: u32,
    ) -> Vec<(Vec<u8>, Vec<u8>)> {
        self.nsi_store
            .iter()
            .filter(|((s, m, obj, _), _)| *s == store && *m == module && *obj == object_index)
            .map(|((_, _, _, k), v)| (k.clone(), v.clone()))
            .collect()
    }

    /// `winnsi.dll` RPC client wrapper over `nsi.dll`.
    pub fn winnsi_get_all_parameters(
        &self,
        store: NsiStore,
        module: NsiModuleId,
        object_index: u32,
        key: &[u8],
    ) -> Result<Vec<u8>, u32> {
        self.nsi_get_parameter(store, module, object_index, key)
    }

    // --- netprofm.dll (INetworkListManager) ---

    pub fn nlm_get_connectivity(&self) -> u32 {
        let mut mask = NLM_CONNECTIVITY_DISCONNECTED;
        for net in &self.nlm_networks {
            mask |= net.connectivity;
        }
        mask
    }

    pub fn nlm_is_connected_to_internet(&self) -> bool {
        let c = self.nlm_get_connectivity();
        (c & (NLM_CONNECTIVITY_IPV4_INTERNET | NLM_CONNECTIVITY_IPV6_INTERNET)) != 0
    }

    pub fn nlm_get_networks(&self) -> &[NlmNetworkProfile] {
        &self.nlm_networks
    }

    pub fn nlm_set_connectivity(&mut self, connectivity: u32) {
        if let Some(first) = self.nlm_networks.first_mut() {
            first.connectivity = connectivity;
        }
    }

    // --- nlaapi.dll ---

    pub fn nla_lookup_service_begin(&mut self) -> u64 {
        let handle = self.next_nla_handle;
        self.next_nla_handle += 1;
        self.nla_lookups.insert(handle, 0);
        handle
    }

    pub fn nla_lookup_service_next(&mut self, handle: u64) -> Result<NlaNetworkLocation, u32> {
        let Some(idx) = self.nla_lookups.get_mut(&handle) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        if *idx >= self.nla_locations.len() {
            return Err(ERROR_NO_MORE_ITEMS);
        }
        let loc = self.nla_locations[*idx].clone();
        *idx += 1;
        Ok(loc)
    }

    pub fn nla_lookup_service_end(&mut self, handle: u64) -> u32 {
        if self.nla_lookups.remove(&handle).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    // --- wcmapi.dll ---

    pub fn wcm_get_profile_list(&self) -> &[WcmProfileInfo] {
        &self.wcm_profiles
    }

    pub fn wcm_set_property(&mut self, name: &str, value: Vec<u8>) -> u32 {
        if name.is_empty() {
            return ERROR_INVALID_PARAMETER;
        }
        self.wcm_properties.insert(name.to_string(), value);
        ERROR_SUCCESS
    }

    pub fn wcm_query_property(&self, name: &str) -> Result<Vec<u8>, u32> {
        self.wcm_properties
            .get(name)
            .cloned()
            .ok_or(ERROR_NOT_FOUND)
    }

    // --- dot3api.dll ---

    pub fn dot3_open_handle(&mut self) -> u64 {
        let h = self.next_dot3_handle;
        self.next_dot3_handle += 1;
        self.dot3_handles.insert(h, true);
        h
    }

    pub fn dot3_enum_interfaces(&self, handle: u64) -> Result<Vec<Dot3InterfaceInfo>, u32> {
        if !self.dot3_handles.contains_key(&handle) {
            return Err(ERROR_INVALID_HANDLE);
        }
        Ok(self.dot3_interfaces.clone())
    }

    pub fn dot3_close_handle(&mut self, handle: u64) -> u32 {
        if self.dot3_handles.remove(&handle).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    // --- eappprxy.dll ---

    pub fn eap_host_peer_begin_session(&mut self, method_type: u8) -> u32 {
        let id = self.next_eap_session;
        self.next_eap_session += 1;
        self.eap_sessions.insert(
            id,
            EapSession {
                session_id: id,
                method_type,
                authenticated: false,
                packets_processed: 0,
            },
        );
        id
    }

    pub fn eap_host_peer_process_received_packet(
        &mut self,
        session_id: u32,
        packet: &[u8],
    ) -> Result<bool, u32> {
        let Some(sess) = self.eap_sessions.get_mut(&session_id) else {
            return Err(ERROR_INVALID_HANDLE);
        };
        if packet.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        sess.packets_processed += 1;
        // EAP code 3 = Success per RFC 3748
        if packet[0] == 3 {
            sess.authenticated = true;
        }
        Ok(sess.authenticated)
    }

    pub fn eap_host_peer_end_session(&mut self, session_id: u32) -> u32 {
        if self.eap_sessions.remove(&session_id).is_some() {
            ERROR_SUCCESS
        } else {
            ERROR_INVALID_HANDLE
        }
    }

    // --- ondemandconnroutehelper.dll ---

    pub fn on_demand_get_routing_interface(&self, destination_host: &str) -> Result<u32, u32> {
        if destination_host.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let lower = destination_host.to_ascii_lowercase();
        if let Some(&if_idx) = self.route_table.get(&lower) {
            return Ok(if_idx);
        }
        Ok(self.default_interface_index)
    }

    // --- icmp.dll ---

    pub fn icmp_create_file(&mut self) -> u64 {
        let h = self.next_icmp_handle;
        self.next_icmp_handle += 1;
        self.icmp_handles.insert(h, true);
        h
    }

    pub fn icmp_close_handle(&mut self, handle: u64) -> bool {
        self.icmp_handles.remove(&handle).is_some()
    }

    pub fn icmp_send_echo(
        &self,
        handle: u64,
        destination_ip: [u8; 4],
        request_data: &[u8],
        timeout_ms: u32,
    ) -> Result<IcmpEchoReply, u32> {
        if !self.icmp_handles.contains_key(&handle) {
            return Err(ERROR_INVALID_HANDLE);
        }
        if timeout_ms == 0 {
            return Err(IP_REQ_TIMED_OUT);
        }
        if destination_ip == [0, 0, 0, 0] {
            return Err(IP_DEST_HOST_UNREACHABLE);
        }
        let is_loopback = destination_ip[0] == 127;
        Ok(IcmpEchoReply {
            address: destination_ip,
            status: IP_SUCCESS,
            round_trip_time_ms: if is_loopback { 0 } else { 1 },
            ttl: if is_loopback { 128 } else { 64 },
            data: request_data.to_vec(),
        })
    }
}
