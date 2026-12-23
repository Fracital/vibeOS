//! A small blocking HTTP/1.1 server on `std::net::TcpListener`.
//!
//! The repo rule (AGENTS.md) forbids new crates.io dependencies, so the HTTP
//! layer is written here instead of pulling in a web framework. It serves
//! loopback only: the bearer token is the boundary, and the holyWisp edge
//! fronts it from outside.

use std::collections::BTreeMap;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

/// Largest request body accepted, in bytes. A tool call with a big text
/// payload is the largest thing a caller sends.
pub const MAX_BODY_BYTES: usize = 32 * 1024 * 1024;

/// Largest request head accepted, in bytes.
const MAX_HEAD_BYTES: usize = 64 * 1024;

/// A parsed request.
pub struct Request {
	pub method: String,
	pub path: String,
	pub query: BTreeMap<String, String>,
	pub headers: BTreeMap<String, String>,
	pub body: Vec<u8>,
}

impl Request {
	/// The `Authorization: Bearer <token>` value, if the header is present.
	pub fn bearer(&self) -> Option<&str> {
		let raw = self.headers.get("authorization")?;
		let rest = raw.strip_prefix("Bearer ").or_else(|| raw.strip_prefix("bearer "))?;
		Some(rest.trim())
	}

	/// A path segment by index, counting from zero.
	pub fn segment(&self, index: usize) -> Option<&str> {
		self.path.split('/').filter(|s| !s.is_empty()).nth(index)
	}

	/// The number of non-empty path segments.
	pub fn segment_count(&self) -> usize {
		self.path.split('/').filter(|s| !s.is_empty()).count()
	}
}

/// A response the handler wants sent back.
pub struct Response {
	pub status: u16,
	pub content_type: String,
	pub headers: Vec<(String, String)>,
	pub body: Vec<u8>,
}

impl Response {
	pub fn json(status: u16, value: &serde_json::Value) -> Self {
		let body = serde_json::to_vec_pretty(value).unwrap_or_else(|_| b"{}".to_vec());
		Self {
			status,
			content_type: "application/json".to_string(),
			headers: Vec::new(),
			body,
		}
	}

	pub fn error(status: u16, message: &str) -> Self {
		Self::json(
			status,
			&serde_json::json!({ "error": { "status": status, "message": message } }),
		)
	}

	pub fn bytes(status: u16, content_type: &str, body: Vec<u8>) -> Self {
		Self {
			status,
			content_type: content_type.to_string(),
			headers: Vec::new(),
			body,
		}
	}

	pub fn not_modified(etag: &str) -> Self {
		Self {
			status: 304,
			content_type: String::new(),
			headers: vec![("ETag".to_string(), etag.to_string())],
			body: Vec::new(),
		}
	}

	pub fn with_header(mut self, name: &str, value: &str) -> Self {
		self.headers.push((name.to_string(), value.to_string()));
		self
	}
}

fn reason(status: u16) -> &'static str {
	match status {
		200 => "OK",
		201 => "Created",
		204 => "No Content",
		304 => "Not Modified",
		400 => "Bad Request",
		401 => "Unauthorized",
		403 => "Forbidden",
		404 => "Not Found",
		405 => "Method Not Allowed",
		409 => "Conflict",
		413 => "Payload Too Large",
		500 => "Internal Server Error",
		503 => "Service Unavailable",
		_ => "Unknown",
	}
}

/// The handler every request goes through.
pub type Handler = Arc<dyn Fn(Request) -> Response + Send + Sync>;

/// Reads one request off the stream. Returns `None` on a clean EOF.
fn read_request(stream: &mut TcpStream) -> io::Result<Option<Request>> {
	let mut reader = BufReader::new(stream.try_clone()?);

	let mut head = Vec::new();
	let mut byte = [0u8; 1];
	loop {
		let n = reader.read(&mut byte)?;
		if n == 0 {
			if head.is_empty() {
				return Ok(None);
			}
			return Err(io::Error::new(
				io::ErrorKind::UnexpectedEof,
				"connection closed mid-request",
			));
		}
		head.push(byte[0]);
		if head.len() >= 4 && head[head.len() - 4..] == *b"\r\n\r\n" {
			break;
		}
		if head.len() > MAX_HEAD_BYTES {
			return Err(io::Error::new(
				io::ErrorKind::InvalidData,
				"request head too large",
			));
		}
	}

	let head_text = String::from_utf8_lossy(&head).to_string();
	let mut lines = head_text.split("\r\n");
	let request_line = lines.next().unwrap_or_default();
	let mut parts = request_line.split_whitespace();
	let method = parts.next().unwrap_or_default().to_string();
	let target = parts.next().unwrap_or_default().to_string();

	let mut headers = BTreeMap::new();
	for line in lines {
		if line.is_empty() {
			continue;
		}
		if let Some((name, value)) = line.split_once(':') {
			headers.insert(name.trim().to_ascii_lowercase(), value.trim().to_string());
		}
	}

	let (path, query_text) = match target.split_once('?') {
		Some((p, q)) => (p.to_string(), q.to_string()),
		None => (target.clone(), String::new()),
	};
	let mut query = BTreeMap::new();
	for pair in query_text.split('&') {
		if pair.is_empty() {
			continue;
		}
		let (k, v) = match pair.split_once('=') {
			Some((k, v)) => (k, v),
			None => (pair, ""),
		};
		query.insert(percent_decode(k), percent_decode(v));
	}

	let content_length: usize = headers
		.get("content-length")
		.and_then(|v| v.trim().parse().ok())
		.unwrap_or(0);
	if content_length > MAX_BODY_BYTES {
		return Err(io::Error::new(
			io::ErrorKind::InvalidData,
			"request body too large",
		));
	}
	let mut body = vec![0u8; content_length];
	if content_length > 0 {
		reader.read_exact(&mut body)?;
	}

	Ok(Some(Request {
		method,
		path,
		query,
		headers,
		body,
	}))
}

/// Decodes `%xx` escapes and `+` as space.
fn percent_decode(input: &str) -> String {
	let bytes = input.as_bytes();
	let mut out = Vec::with_capacity(bytes.len());
	let mut i = 0;
	while i < bytes.len() {
		match bytes[i] {
			b'%' if i + 2 < bytes.len() => {
				let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).unwrap_or("");
				match u8::from_str_radix(hex, 16) {
					Ok(b) => {
						out.push(b);
						i += 3;
					}
					Err(_) => {
						out.push(bytes[i]);
						i += 1;
					}
				}
			}
			b'+' => {
				out.push(b' ');
				i += 1;
			}
			b => {
				out.push(b);
				i += 1;
			}
		}
	}
	String::from_utf8_lossy(&out).to_string()
}

fn write_response(stream: &mut TcpStream, response: &Response) -> io::Result<()> {
	let no_body = matches!(response.status, 204 | 304) && response.body.is_empty();
	let mut head = if no_body {
		format!(
			"HTTP/1.1 {} {}\r\nConnection: close\r\n",
			response.status,
			reason(response.status),
		)
	} else {
		format!(
			"HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n",
			response.status,
			reason(response.status),
			response.content_type,
			response.body.len()
		)
	};
	for (name, value) in &response.headers {
		head.push_str(name);
		head.push_str(": ");
		head.push_str(value);
		head.push_str("\r\n");
	}
	head.push_str("\r\n");
	stream.write_all(head.as_bytes())?;
	if !no_body && !response.body.is_empty() {
		stream.write_all(&response.body)?;
	}
	stream.flush()
}

/// Binds the listener. `port` 0 picks a free port, which the caller reads back
/// with `local_addr`.
pub fn bind(host: IpAddr, port: u16) -> io::Result<TcpListener> {
	TcpListener::bind(SocketAddr::new(host, port))
}

/// Serves connections until the listener fails. One thread per connection:
/// the request rate here is a human driving a guest, not a load test.
pub fn serve(listener: TcpListener, handler: Handler) {
	for stream in listener.incoming() {
		let Ok(mut stream) = stream else {
			continue;
		};
		let handler = Arc::clone(&handler);
		std::thread::spawn(move || {
			let _ = stream.set_read_timeout(Some(Duration::from_secs(300)));
			let _ = stream.set_write_timeout(Some(Duration::from_secs(300)));
			let response = match read_request(&mut stream) {
				Ok(Some(request)) => handler(request),
				Ok(None) => return,
				Err(e) => Response::error(400, &format!("bad request: {e}")),
			};
			let _ = write_response(&mut stream, &response);
			let _ = stream.shutdown(std::net::Shutdown::Both);
		});
	}
}

/// The loopback address the service binds by default.
pub fn loopback_addr() -> IpAddr {
	IpAddr::V4(Ipv4Addr::LOCALHOST)
}

/// The IPv6 loopback, for `--host ::1`.
pub fn loopback_addr_v6() -> IpAddr {
	IpAddr::V6(Ipv6Addr::LOCALHOST)
}

/// Reads a line from a `BufRead`, used by the log stream reader.
pub fn read_line<R: BufRead>(reader: &mut R, buf: &mut String) -> io::Result<usize> {
	reader.read_line(buf)
}
