//! WinINet / WinHTTP HTTP client, URL/cookie/cache engine, and RPCRT4 DCE/RPC runtime.
//!
//! Pure-Rust, zero-dependency implementation targeting both `x86_64` and
//! `wasm32-unknown-unknown`.

#![allow(dead_code)]

use std::fmt;

pub mod cookie;
pub mod http;
pub mod rpc;
pub mod url;

pub use cookie::{
    CacheControl, CacheLookup, Cookie, CookieJar, HttpCache, SameSite, UrlCacheEntry,
    domain_matches, parse_http_date, parse_set_cookie, path_matches,
};
pub use http::{
    HttpOutAction, HttpQueryValue, HttpResponseData, HttpTimeouts, WinHttpSession, WinInetSession,
};
pub use rpc::{
    NdrBuffer, RpcBinding, RpcBindingHandle, RpcEndpointEntry, RpcEndpointMapper, RpcRuntime,
    RpcStringBinding, Uuid, rpc_string_binding_compose, rpc_string_binding_parse,
};
pub use url::{
    UrlComponents, internet_canonicalize_url, internet_combine_url, internet_crack_url,
    internet_create_url, percent_decode, percent_decode_lossy, percent_encode,
};

// ---------------------------------------------------------------------------
// Win32 / WinINet / WinHTTP / RPC error codes
// ---------------------------------------------------------------------------

pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_NOT_ENOUGH_MEMORY: u32 = 8;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;

pub const ERROR_INTERNET_OUT_OF_HANDLES: u32 = 12001;
pub const ERROR_INTERNET_TIMEOUT: u32 = 12002;
pub const ERROR_INTERNET_INVALID_URL: u32 = 12005;
pub const ERROR_INTERNET_UNRECOGNIZED_SCHEME: u32 = 12006;
pub const ERROR_INTERNET_NAME_NOT_RESOLVED: u32 = 12007;
pub const ERROR_INTERNET_INCORRECT_HANDLE_TYPE: u32 = 12018;
pub const ERROR_INTERNET_INCORRECT_HANDLE_STATE: u32 = 12019;
pub const ERROR_INTERNET_CANNOT_CONNECT: u32 = 12029;
pub const ERROR_HTTP_HEADER_NOT_FOUND: u32 = 12150;
pub const ERROR_HTTP_INVALID_HEADER: u32 = 12153;
pub const ERROR_HTTP_INVALID_QUERY_REQUEST: u32 = 12154;

pub const RPC_S_OK: u32 = 0;
pub const RPC_S_INVALID_STRING_BINDING: u32 = 1700;
pub const RPC_S_INVALID_BINDING: u32 = 1702;
pub const RPC_S_PROTSEQ_NOT_SUPPORTED: u32 = 1703;
pub const RPC_S_INVALID_STRING_UUID: u32 = 1705;
pub const RPC_S_ENDPOINT_NOT_FOUND: u32 = 1753;
pub const RPC_S_BUFFER_TOO_SMALL: u32 = 1764;
pub const RPC_S_PROCNUM_OUT_OF_RANGE: u32 = 1745;

// ---------------------------------------------------------------------------
// WinINet / WinHTTP scheme and flag constants
// ---------------------------------------------------------------------------

pub const INTERNET_SCHEME_UNKNOWN: i32 = 0;
pub const INTERNET_SCHEME_FTP: i32 = 1;
pub const INTERNET_SCHEME_GOPHER: i32 = 2;
pub const INTERNET_SCHEME_HTTP: i32 = 3;
pub const INTERNET_SCHEME_HTTPS: i32 = 4;
pub const INTERNET_SCHEME_FILE: i32 = 5;
pub const INTERNET_SCHEME_NEWS: i32 = 6;
pub const INTERNET_SCHEME_MAILTO: i32 = 7;
pub const INTERNET_SCHEME_SOCKS: i32 = 8;

pub const WINHTTP_SCHEME_HTTP: i32 = 1;
pub const WINHTTP_SCHEME_HTTPS: i32 = 2;
pub const WINHTTP_SCHEME_FTP: i32 = 3;

pub const INTERNET_SERVICE_FTP: u32 = 1;
pub const INTERNET_SERVICE_GOPHER: u32 = 2;
pub const INTERNET_SERVICE_HTTP: u32 = 3;

pub const INTERNET_OPEN_TYPE_PRECONFIG: u32 = 0;
pub const INTERNET_OPEN_TYPE_DIRECT: u32 = 1;
pub const INTERNET_OPEN_TYPE_PROXY: u32 = 3;

pub const WINHTTP_ACCESS_TYPE_DEFAULT_PROXY: u32 = 0;
pub const WINHTTP_ACCESS_TYPE_NO_PROXY: u32 = 1;
pub const WINHTTP_ACCESS_TYPE_NAMED_PROXY: u32 = 3;

pub const INTERNET_FLAG_SECURE: u32 = 0x0080_0000;
pub const INTERNET_FLAG_NO_CACHE_WRITE: u32 = 0x0400_0000;
pub const INTERNET_FLAG_RELOAD: u32 = 0x8000_0000;
pub const INTERNET_FLAG_NO_COOKIES: u32 = 0x0008_0000;
pub const WINHTTP_FLAG_SECURE: u32 = 0x0080_0000;
pub const WINHTTP_FLAG_ASYNC: u32 = 0x1000_0000;

// Add-header modifiers (shared between WinINet and WinHTTP)
pub const HTTP_ADDREQ_FLAG_COALESCE_WITH_SEMICOLON: u32 = 0x0100_0000;
pub const HTTP_ADDREQ_FLAG_ADD_IF_NEW: u32 = 0x1000_0000;
pub const HTTP_ADDREQ_FLAG_ADD: u32 = 0x2000_0000;
pub const HTTP_ADDREQ_FLAG_COALESCE: u32 = 0x4000_0000;
pub const HTTP_ADDREQ_FLAG_REPLACE: u32 = 0x8000_0000;

// Query info / headers constants (shared between WinINet and WinHTTP)
pub const HTTP_QUERY_CONTENT_TYPE: u32 = 1;
pub const HTTP_QUERY_CONTENT_LENGTH: u32 = 5;
pub const HTTP_QUERY_DATE: u32 = 9;
pub const HTTP_QUERY_STATUS_CODE: u32 = 19;
pub const HTTP_QUERY_STATUS_TEXT: u32 = 20;
pub const HTTP_QUERY_RAW_HEADERS: u32 = 21;
pub const HTTP_QUERY_RAW_HEADERS_CRLF: u32 = 22;
pub const HTTP_QUERY_LOCATION: u32 = 33;
pub const HTTP_QUERY_SERVER: u32 = 37;
pub const HTTP_QUERY_USER_AGENT: u32 = 39;
pub const HTTP_QUERY_SET_COOKIE: u32 = 43;
pub const HTTP_QUERY_CACHE_CONTROL: u32 = 49;
pub const HTTP_QUERY_ETAG: u32 = 54;
pub const HTTP_QUERY_CUSTOM: u32 = 65535;
pub const HTTP_QUERY_FLAG_NUMBER: u32 = 0x2000_0000;
pub const HTTP_QUERY_FLAG_REQUEST_HEADERS: u32 = 0x8000_0000;

// URL canonicalization / crack flags (ICU_*)
pub const ICU_ESCAPE: u32 = 0x8000_0000;
pub const ICU_USERNAME: u32 = 0x4000_0000;
pub const ICU_NO_ENCODE: u32 = 0x2000_0000;
pub const ICU_DECODE: u32 = 0x1000_0000;
pub const ICU_NO_META: u32 = 0x0800_0000;
pub const ICU_ENCODE_SPACES_ONLY: u32 = 0x0400_0000;
pub const ICU_BROWSER_MODE: u32 = 0x0200_0000;

// Cookie flags
pub const INTERNET_COOKIE_HTTPONLY: u32 = 0x0000_2000;
pub const INTERNET_COOKIE_SECURE: u32 = 0x0000_0001;

// ---------------------------------------------------------------------------
// Core shared types
// ---------------------------------------------------------------------------

/// Opaque handle returned by WinINet and WinHTTP session/connect/request APIs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Default)]
pub struct HInternet(pub u32);

impl HInternet {
    pub const NULL: Self = Self(0);

    pub const fn is_null(self) -> bool {
        self.0 == 0
    }
}

/// Recognized URL schemes.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum InternetScheme {
    Unknown,
    Ftp,
    Gopher,
    Http,
    Https,
    File,
    News,
    Mailto,
    Socks,
    Custom(String),
}

impl InternetScheme {
    pub fn from_name(name: &str) -> Self {
        match name.to_ascii_lowercase().as_str() {
            "ftp" => Self::Ftp,
            "gopher" => Self::Gopher,
            "http" => Self::Http,
            "https" => Self::Https,
            "file" => Self::File,
            "news" => Self::News,
            "mailto" => Self::Mailto,
            "socks" => Self::Socks,
            "" => Self::Unknown,
            other => Self::Custom(other.to_string()),
        }
    }

    pub fn as_str(&self) -> &str {
        match self {
            Self::Unknown => "",
            Self::Ftp => "ftp",
            Self::Gopher => "gopher",
            Self::Http => "http",
            Self::Https => "https",
            Self::File => "file",
            Self::News => "news",
            Self::Mailto => "mailto",
            Self::Socks => "socks",
            Self::Custom(s) => s.as_str(),
        }
    }

    pub const fn default_port(&self) -> u16 {
        match self {
            Self::Http => 80,
            Self::Https => 443,
            Self::Ftp => 21,
            Self::Gopher => 70,
            Self::News => 119,
            Self::Socks => 1080,
            _ => 0,
        }
    }

    pub const fn to_wininet_id(&self) -> i32 {
        match self {
            Self::Ftp => INTERNET_SCHEME_FTP,
            Self::Gopher => INTERNET_SCHEME_GOPHER,
            Self::Http => INTERNET_SCHEME_HTTP,
            Self::Https => INTERNET_SCHEME_HTTPS,
            Self::File => INTERNET_SCHEME_FILE,
            Self::News => INTERNET_SCHEME_NEWS,
            Self::Mailto => INTERNET_SCHEME_MAILTO,
            Self::Socks => INTERNET_SCHEME_SOCKS,
            Self::Unknown | Self::Custom(_) => INTERNET_SCHEME_UNKNOWN,
        }
    }

    pub const fn to_winhttp_id(&self) -> i32 {
        match self {
            Self::Http => WINHTTP_SCHEME_HTTP,
            Self::Https => WINHTTP_SCHEME_HTTPS,
            Self::Ftp => WINHTTP_SCHEME_FTP,
            _ => 0,
        }
    }
}

/// Unified error type for WinINet, WinHTTP, Cookie/Cache, and RPCRT4 operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WinInetError {
    InvalidHandle,
    IncorrectHandleType,
    IncorrectHandleState,
    InvalidParameter(String),
    InvalidUrl(String),
    UnrecognizedScheme(String),
    HeaderNotFound(String),
    InvalidHeader(String),
    InvalidQueryRequest(u32),
    CannotConnect(String),
    Timeout,
    BufferTooSmall { needed: usize },
    NoMoreItems,
    InvalidUuid(String),
    InvalidStringBinding(String),
    InvalidBinding,
    ProtseqNotSupported(String),
    EndpointNotFound(String),
    ProcNumOutOfRange(u16),
    NdrError(String),
}

impl WinInetError {
    pub const fn to_win32_error(&self) -> u32 {
        match self {
            Self::InvalidHandle => ERROR_INVALID_HANDLE,
            Self::IncorrectHandleType => ERROR_INTERNET_INCORRECT_HANDLE_TYPE,
            Self::IncorrectHandleState => ERROR_INTERNET_INCORRECT_HANDLE_STATE,
            Self::InvalidParameter(_) => ERROR_INVALID_PARAMETER,
            Self::InvalidUrl(_) => ERROR_INTERNET_INVALID_URL,
            Self::UnrecognizedScheme(_) => ERROR_INTERNET_UNRECOGNIZED_SCHEME,
            Self::HeaderNotFound(_) => ERROR_HTTP_HEADER_NOT_FOUND,
            Self::InvalidHeader(_) => ERROR_HTTP_INVALID_HEADER,
            Self::InvalidQueryRequest(_) => ERROR_HTTP_INVALID_QUERY_REQUEST,
            Self::CannotConnect(_) => ERROR_INTERNET_CANNOT_CONNECT,
            Self::Timeout => ERROR_INTERNET_TIMEOUT,
            Self::BufferTooSmall { .. } => ERROR_INSUFFICIENT_BUFFER,
            Self::NoMoreItems => ERROR_NO_MORE_ITEMS,
            Self::InvalidUuid(_) => RPC_S_INVALID_STRING_UUID,
            Self::InvalidStringBinding(_) => RPC_S_INVALID_STRING_BINDING,
            Self::InvalidBinding => RPC_S_INVALID_BINDING,
            Self::ProtseqNotSupported(_) => RPC_S_PROTSEQ_NOT_SUPPORTED,
            Self::EndpointNotFound(_) => RPC_S_ENDPOINT_NOT_FOUND,
            Self::ProcNumOutOfRange(_) => RPC_S_PROCNUM_OUT_OF_RANGE,
            Self::NdrError(_) => RPC_S_BUFFER_TOO_SMALL,
        }
    }
}

impl fmt::Display for WinInetError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidHandle => write!(f, "invalid handle"),
            Self::IncorrectHandleType => write!(f, "incorrect handle type"),
            Self::IncorrectHandleState => write!(f, "incorrect handle state"),
            Self::InvalidParameter(msg) => write!(f, "invalid parameter: {msg}"),
            Self::InvalidUrl(msg) => write!(f, "invalid URL: {msg}"),
            Self::UnrecognizedScheme(s) => write!(f, "unrecognized scheme: {s}"),
            Self::HeaderNotFound(h) => write!(f, "header not found: {h}"),
            Self::InvalidHeader(h) => write!(f, "invalid header: {h}"),
            Self::InvalidQueryRequest(lvl) => write!(f, "invalid query request: 0x{lvl:08x}"),
            Self::CannotConnect(msg) => write!(f, "cannot connect: {msg}"),
            Self::Timeout => write!(f, "operation timed out"),
            Self::BufferTooSmall { needed } => write!(f, "buffer too small (needed {needed} bytes)"),
            Self::NoMoreItems => write!(f, "no more items"),
            Self::InvalidUuid(s) => write!(f, "invalid UUID: {s}"),
            Self::InvalidStringBinding(s) => write!(f, "invalid RPC string binding: {s}"),
            Self::InvalidBinding => write!(f, "invalid RPC binding handle"),
            Self::ProtseqNotSupported(p) => write!(f, "RPC protocol sequence not supported: {p}"),
            Self::EndpointNotFound(e) => write!(f, "RPC endpoint not found: {e}"),
            Self::ProcNumOutOfRange(n) => write!(f, "RPC procedure number out of range: {n}"),
            Self::NdrError(msg) => write!(f, "NDR marshaling error: {msg}"),
        }
    }
}

impl std::error::Error for WinInetError {}

pub type WinInetResult<T> = Result<T, WinInetError>;
