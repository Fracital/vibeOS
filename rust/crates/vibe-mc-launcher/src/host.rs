//! Everything the launcher needs from its surroundings. Upstream used ureq, `std::fs`, the
//! system keyring and threads; in the browser those are `fetch` (or the Wisp relay for hosts
//! without CORS), the vibeOS VFS, `localStorage` and timers, all owned by JavaScript.

use anyhow::{bail, Context, Result};
use serde::de::DeserializeOwned;

/// One HTTP answer. 4xx and 5xx are answers too: callers read their bodies (Microsoft's OAuth
/// errors come as 400 with JSON).
#[derive(Clone, Debug)]
pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

impl Response {
    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn json<T: DeserializeOwned>(&self, what: &str) -> Result<T> {
        serde_json::from_slice(&self.body)
            .with_context(|| format!("{what} sent an answer we could not read"))
    }
}

/// The request never got an answer: offline, DNS, relay down, CORS refused. Kept as its own
/// type so a launch can tell "Minecraft is unreachable" from "Minecraft said no".
#[derive(Debug)]
pub struct TransportError(pub String);

impl std::fmt::Display for TransportError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "network error: {}", self.0)
    }
}

impl std::error::Error for TransportError {}

/// Whether an error means the services could not be reached at all.
pub fn is_transport(e: &anyhow::Error) -> bool {
    e.chain().any(|cause| cause.is::<TransportError>())
}

#[allow(async_fn_in_trait)]
pub trait Host {
    /// Fails with [`TransportError`] when no answer came back.
    async fn fetch(
        &self,
        method: &str,
        url: &str,
        headers: &[(String, String)],
        body: Option<Vec<u8>>,
    ) -> Result<Response>;
    /// `None` when the file does not exist.
    async fn read_file(&self, path: &str) -> Result<Option<Vec<u8>>>;
    /// Creates missing parent folders.
    async fn write_file(&self, path: &str, bytes: &[u8]) -> Result<()>;
    /// Names in a folder; empty when it does not exist.
    async fn list_dir(&self, path: &str) -> Result<Vec<String>>;
    fn storage_get(&self, key: &str) -> Result<Option<String>>;
    fn storage_set(&self, key: &str, value: &str) -> Result<()>;
    fn storage_delete(&self, key: &str) -> Result<()>;
    async fn sleep(&self, ms: u64);
    fn progress(&self, step: &str, done: u64, total: u64);
    /// Unix time in seconds.
    fn now(&self) -> u64;
    /// The player pressed Cancel.
    fn is_cancelled(&self) -> bool;
}

fn header(name: &str, value: &str) -> (String, String) {
    (name.to_string(), value.to_string())
}

pub async fn get<H: Host>(host: &H, url: &str, headers: &[(&str, &str)]) -> Result<Response> {
    let headers: Vec<_> = headers.iter().map(|(k, v)| header(k, v)).collect();
    host.fetch("GET", url, &headers, None)
        .await
        .with_context(|| format!("GET {url}"))
}

/// A GET that must answer 200.
pub async fn get_ok<H: Host>(host: &H, url: &str, what: &str) -> Result<Vec<u8>> {
    let response = get(host, url, &[]).await.with_context(|| format!("could not reach {what}"))?;
    if response.status != 200 {
        bail!("{what} answered HTTP {} for {url}", response.status);
    }
    Ok(response.body)
}

pub async fn post_form<H: Host>(host: &H, url: &str, form: &[(&str, &str)]) -> Result<Response> {
    let body = form
        .iter()
        .map(|(k, v)| format!("{}={}", encode(k), encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let headers = [
        header("Content-Type", "application/x-www-form-urlencoded"),
        header("Accept", "application/json"),
    ];
    host.fetch("POST", url, &headers, Some(body.into_bytes()))
        .await
        .with_context(|| format!("POST {url}"))
}

pub async fn post_json<H: Host>(
    host: &H,
    url: &str,
    value: &serde_json::Value,
) -> Result<Response> {
    let headers = [
        header("Content-Type", "application/json"),
        header("Accept", "application/json"),
    ];
    host.fetch("POST", url, &headers, Some(serde_json::to_vec(value)?))
        .await
        .with_context(|| format!("POST {url}"))
}

/// `application/x-www-form-urlencoded` encoding of one key or value.
pub fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Joins a folder and a relative path with `/`, the VFS separator.
pub fn join(dir: &str, rel: &str) -> String {
    let dir = dir.trim_end_matches('/');
    let rel = rel.trim_start_matches('/');
    if dir.is_empty() {
        format!("/{rel}")
    } else {
        format!("{dir}/{rel}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_forms() {
        assert_eq!(encode("XboxLive.signin offline_access"), "XboxLive.signin+offline_access");
        assert_eq!(encode("a&b=c/d"), "a%26b%3Dc%2Fd");
    }

    #[test]
    fn joins_paths() {
        assert_eq!(join("/home/user/.minecraft/", "/versions/x"), "/home/user/.minecraft/versions/x");
        assert_eq!(join("/a", "b/c"), "/a/b/c");
    }
}
