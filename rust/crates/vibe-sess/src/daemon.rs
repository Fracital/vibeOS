//! The vibeBox daemon client: the framed unix-socket JSON-RPC transport the
//! session service speaks to `vibebox daemon`, plus the MCP tool catalogue
//! that comes straight out of the daemon's own `mcp` bridge.
//!
//! The daemon owns the real vibeOS runtime (guest VMs, snapshots, the native
//! desktop, the managed worktree instances). The session service never
//! reimplements any of it: it forwards tool calls over this transport.
//!
//! Frame layout, matching rust/crates/vibe-box/src/ipc.rs:
//! `[json_len: u32 LE][bin_len: u32 LE][json_utf8][binary]`

use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

/// Maximum accepted JSON payload size per frame.
const MAX_JSON_FRAME_BYTES: usize = 64 * 1024 * 1024;

/// The socket the daemon listens on, the same resolution order the daemon uses:
/// `VIBEBOX_SOCKET`, then `$XDG_RUNTIME_DIR/vibebox/vibebox.sock`, then the
/// cache directory.
pub fn default_socket_path() -> PathBuf {
	if let Some(p) = std::env::var_os("VIBEBOX_SOCKET")
		&& !p.is_empty()
	{
		return PathBuf::from(p);
	}
	#[cfg(unix)]
	{
		if let Some(xdg) = std::env::var_os("XDG_RUNTIME_DIR")
			&& !xdg.is_empty()
		{
			return PathBuf::from(xdg).join("vibebox").join("vibebox.sock");
		}
		cache_dir().join("vibebox.sock")
	}
	#[cfg(windows)]
	{
		PathBuf::from(r"\\.\pipe\vibebox")
	}
}

/// The vibeBox cache root, matching `snapcache::cache_dir`.
pub fn cache_dir() -> PathBuf {
	if let Some(d) = std::env::var_os("VIBEBOX_CACHE") {
		return PathBuf::from(d);
	}
	if let Some(d) = std::env::var_os("XDG_CACHE_HOME") {
		return PathBuf::from(d).join("vibebox");
	}
	PathBuf::from(std::env::var_os("HOME").unwrap_or_default()).join(".cache/vibebox")
}

/// A JSON-RPC-like request frame sent to the daemon.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct RpcRequest {
	id: u64,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	session_id: Option<String>,
	method: String,
	params: Value,
}

/// A JSON-RPC-like response frame returned by the daemon.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct RpcResponse {
	id: u64,
	ok: bool,
	#[serde(default)]
	result: Option<Value>,
	#[serde(default)]
	error: Option<String>,
}

fn write_json_frame<W: Write>(w: &mut W, value: &Value) -> io::Result<()> {
	let body = serde_json::to_vec(value).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
	if body.len() > MAX_JSON_FRAME_BYTES {
		return Err(io::Error::new(
			io::ErrorKind::InvalidInput,
			format!("IPC JSON frame too large: {} bytes", body.len()),
		));
	}
	let mut hdr = [0u8; 8];
	hdr[0..4].copy_from_slice(&(body.len() as u32).to_le_bytes());
	hdr[4..8].copy_from_slice(&0u32.to_le_bytes());
	w.write_all(&hdr)?;
	if !body.is_empty() {
		w.write_all(&body)?;
	}
	w.flush()
}

fn read_frame<R: Read>(r: &mut R) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
	let mut hdr = [0u8; 8];
	let mut read = 0usize;
	while read < 8 {
		match r.read(&mut hdr[read..])? {
			0 if read == 0 => return Ok(None),
			0 => {
				return Err(io::Error::new(
					io::ErrorKind::UnexpectedEof,
					"truncated IPC frame header",
				));
			}
			n => read += n,
		}
	}
	let json_len = u32::from_le_bytes(hdr[0..4].try_into().unwrap_or([0; 4])) as usize;
	let bin_len = u32::from_le_bytes(hdr[4..8].try_into().unwrap_or([0; 4])) as usize;
	if json_len > MAX_JSON_FRAME_BYTES {
		return Err(io::Error::new(
			io::ErrorKind::InvalidInput,
			format!("IPC JSON frame too large: {} bytes", json_len),
		));
	}
	let mut json_buf = vec![0u8; json_len];
	if json_len > 0 {
		r.read_exact(&mut json_buf)?;
	}
	let mut bin_buf = vec![0u8; bin_len];
	if bin_len > 0 {
		r.read_exact(&mut bin_buf)?;
	}
	Ok(Some((json_buf, bin_buf)))
}

fn read_json_frame<R: Read>(r: &mut R) -> io::Result<Option<RpcResponse>> {
	let Some((json_buf, _bin)) = read_frame(r)? else {
		return Ok(None);
	};
	let resp: RpcResponse = serde_json::from_slice(&json_buf)
		.map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("IPC JSON decode: {e}")))?;
	Ok(Some(resp))
}

/// A connection to a running `vibebox daemon`.
pub struct DaemonClient {
	stream: Box<dyn ReadWrite>,
	next_id: u64,
	session_id: String,
}

/// The read+write half of a socket, so the client can own either a
/// `UnixStream` or a `TcpStream` without a second code path.
pub trait ReadWrite: Read + Write + Send {}
impl<T: Read + Write + Send> ReadWrite for T {}

impl DaemonClient {
	/// Connects to the daemon socket, without starting one.
	pub fn connect(path: &Path) -> Result<Self, String> {
		let stream = connect_socket(path)?;
		Ok(Self {
			stream: Box::new(stream),
			next_id: 1,
			session_id: "vibe-sess".to_string(),
		})
	}

	/// Sets the daemon-side session id every call carries. The daemon scopes
	/// VMs to it, so one session service keeps its own guests apart.
	pub fn set_session_id(&mut self, session_id: &str) {
		self.session_id = session_id.to_string();
	}

	/// Calls one daemon method and returns its result.
	pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
		let id = self.next_id;
		self.next_id += 1;
		let req = RpcRequest {
			id,
			session_id: Some(self.session_id.clone()),
			method: method.to_string(),
			params,
		};
		write_json_frame(
			&mut self.stream,
			&serde_json::to_value(&req).map_err(|e| format!("ipc encode {method}: {e}"))?,
		)
		.map_err(|e| format!("ipc write {method}: {e}"))?;
		let Some(resp) = read_json_frame(&mut self.stream)
			.map_err(|e| format!("ipc read {method}: {e}"))?
		else {
			return Err(format!("ipc {method}: daemon closed connection"));
		};
		if resp.ok {
			Ok(resp.result.unwrap_or(Value::Null))
		} else {
			Err(resp
				.error
				.unwrap_or_else(|| format!("ipc {method}: unknown error")))
		}
	}

	/// Pings the daemon, used by the health check.
	pub fn ping(&mut self) -> Result<Value, String> {
		self.call("ping", json!({}))
	}
}

#[cfg(unix)]
fn connect_socket(path: &Path) -> Result<std::os::unix::net::UnixStream, String> {
	std::os::unix::net::UnixStream::connect(path)
		.map_err(|e| format!("connect {}: {e}", path.display()))
}

#[cfg(not(unix))]
fn connect_socket(path: &Path) -> Result<std::net::TcpStream, String> {
	std::net::TcpStream::connect(path).map_err(|e| format!("connect {}: {e}", path.display()))
}

/// Locates the `vibebox` binary. `VIBEBOX_BIN` wins, then the directory of
/// this executable, then `PATH`.
pub fn find_vibebox_bin() -> Option<PathBuf> {
	if let Some(p) = std::env::var_os("VIBEBOX_BIN") {
		let p = PathBuf::from(p);
		if p.is_file() {
			return Some(p);
		}
	}
	if let Ok(exe) = std::env::current_exe()
		&& let Some(dir) = exe.parent()
	{
		let cand = dir.join("vibebox");
		if cand.is_file() {
			return Some(cand);
		}
	}
	let path = std::env::var_os("PATH")?;
	for dir in std::env::split_paths(&path) {
		let cand = dir.join("vibebox");
		if cand.is_file() {
			return Some(cand);
		}
	}
	None
}

/// The MCP tool catalogue, read from the real `vibebox mcp` bridge so the
/// session service never drifts from the suite it fronts.
///
/// `vibebox mcp` speaks newline-delimited JSON-RPC 2.0 over stdio
/// (rust/crates/vibe-box/src/mcp.rs), so this writes an `initialize` and a
/// `tools/list` request and reads the two answers back.
pub fn tool_catalogue(bin: &Path, socket: &Path) -> Result<Vec<Value>, String> {
	let mut child = spawn_mcp(bin, socket)?;
	let mut stdin = child.stdin.take().ok_or("vibebox mcp: no stdin")?;
	let mut stdout = child.stdout.take().ok_or("vibebox mcp: no stdout")?;
	let mut reader = io::BufReader::new(&mut stdout);

	let init = json!({
		"jsonrpc": "2.0",
		"id": 1,
		"method": "initialize",
		"params": { "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": { "name": "vibe-sess", "version": env!("CARGO_PKG_VERSION") } }
	});
	let list = json!({
		"jsonrpc": "2.0",
		"id": 2,
		"method": "tools/list",
		"params": {}
	});
	write_mcp_requests(&mut stdin, &[&init, &list])?;

	let mut tools: Option<Vec<Value>> = None;
	let mut line = String::new();
	loop {
		line.clear();
		let n = reader
			.read_line(&mut line)
			.map_err(|e| format!("vibebox mcp read: {e}"))?;
		if n == 0 {
			break;
		}
		let trimmed = line.trim();
		if trimmed.is_empty() {
			continue;
		}
		let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
			continue;
		};
		if msg.get("id").and_then(Value::as_u64) != Some(2) {
			continue;
		}
		if let Some(err) = msg.get("error") {
			return Err(format!("vibebox mcp tools/list error: {err}"));
		}
		tools = msg
			.get("result")
			.and_then(|r| r.get("tools"))
			.and_then(Value::as_array)
			.cloned();
		break;
	}
	let _ = child.kill();
	let _ = child.wait();

	tools.ok_or_else(|| "vibebox mcp tools/list returned no tools".to_string())
}

/// Starts a `vibebox mcp` bridge process.
fn spawn_mcp(
	bin: &Path,
	socket: &Path,
) -> Result<std::process::Child, String> {
	std::process::Command::new(bin)
		.arg("mcp")
		.arg("--socket")
		.arg(socket)
		.stdin(std::process::Stdio::piped())
		.stdout(std::process::Stdio::piped())
		.stderr(std::process::Stdio::null())
		.spawn()
		.map_err(|e| format!("spawn {} mcp: {e}", bin.display()))
}

/// Writes the JSON-RPC requests of one MCP exchange.
fn write_mcp_requests<W: Write>(stdin: &mut W, requests: &[&Value]) -> Result<(), String> {
	for request in requests {
		let line = serde_json::to_string(request).map_err(|e| e.to_string())?;
		stdin
			.write_all(format!("{line}\n").as_bytes())
			.map_err(|e| format!("vibebox mcp write: {e}"))?;
	}
	stdin.flush().map_err(|e| format!("vibebox mcp flush: {e}"))
}

/// Calls one tool through the MCP bridge.
///
/// The four `app_*` tools are not daemon methods: the bridge runs them
/// through `tooling/mcp-app-runner.mjs`, which drives a real Win32 app under
/// the X86HleKernel (rust/crates/vibe-box/src/mcp.rs:200 and :227). Every
/// other tool is a daemon method and goes straight over the socket.
pub fn call_tool_via_mcp(
	bin: &Path,
	socket: &Path,
	name: &str,
	arguments: &Value,
) -> Result<Value, String> {
	let mut child = spawn_mcp(bin, socket)?;
	let mut stdin = child.stdin.take().ok_or("vibebox mcp: no stdin")?;
	let mut stdout = child.stdout.take().ok_or("vibebox mcp: no stdout")?;
	let mut reader = io::BufReader::new(&mut stdout);

	let init = json!({
		"jsonrpc": "2.0",
		"id": 1,
		"method": "initialize",
		"params": { "protocolVersion": "2024-11-05", "capabilities": {}, "clientInfo": { "name": "vibe-sess", "version": env!("CARGO_PKG_VERSION") } }
	});
	let call = json!({
		"jsonrpc": "2.0",
		"id": 2,
		"method": "tools/call",
		"params": { "name": name, "arguments": arguments }
	});
	write_mcp_requests(&mut stdin, &[&init, &call])?;
	drop(stdin);

	let mut result: Option<Value> = None;
	let mut failure: Option<String> = None;
	let mut line = String::new();
	loop {
		line.clear();
		let n = reader
			.read_line(&mut line)
			.map_err(|e| format!("vibebox mcp read: {e}"))?;
		if n == 0 {
			break;
		}
		let trimmed = line.trim();
		if trimmed.is_empty() {
			continue;
		}
		let Ok(msg) = serde_json::from_str::<Value>(trimmed) else {
			continue;
		};
		if msg.get("id").and_then(Value::as_u64) != Some(2) {
			continue;
		}
		if let Some(err) = msg.get("error") {
			failure = Some(format!("vibebox mcp tools/call error: {err}"));
			break;
		}
		result = msg.get("result").cloned();
		break;
	}
	let _ = child.kill();
	let _ = child.wait();

	if let Some(err) = failure {
		return Err(err);
	}
	let result = result.ok_or_else(|| "vibebox mcp tools/call returned nothing".to_string())?;
	// The bridge wraps a failed tool call in content with isError set.
	if result.get("isError").and_then(Value::as_bool).unwrap_or(false) {
		let text = result
			.get("content")
			.and_then(Value::as_array)
			.and_then(|items| items.first())
			.and_then(|item| item.get("text"))
			.and_then(Value::as_str)
			.unwrap_or("tool call failed");
		return Err(text.to_string());
	}
	// Unwrap the MCP text content envelope back into the tool's own result.
	if let Some(items) = result.get("content").and_then(Value::as_array)
		&& let Some(text) = items.first().and_then(|item| item.get("text")).and_then(Value::as_str)
		&& let Ok(parsed) = serde_json::from_str::<Value>(text)
	{
		return Ok(parsed);
	}
	Ok(result)
}

/// How long to wait for the daemon to answer a call. Long enough for a guest
/// boot, short enough that a wedged daemon does not hang a request forever.
pub const CALL_TIMEOUT: Duration = Duration::from_secs(120);

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn frame_round_trips() {
		// The frame layout is the daemon's: 4 byte JSON length, 4 byte binary
		// length, then the JSON bytes (rust/crates/vibe-box/src/ipc.rs:119).
		let req = RpcRequest {
			id: 7,
			session_id: Some("s".into()),
			method: "ping".into(),
			params: json!({ "a": 1 }),
		};
		let mut buf = Vec::new();
		write_json_frame(&mut buf, &serde_json::to_value(&req).unwrap()).unwrap();

		let mut cursor = io::Cursor::new(buf);
		let (json_bytes, bin_bytes) = read_frame(&mut cursor).unwrap().unwrap();
		assert!(bin_bytes.is_empty());
		let decoded: RpcRequest = serde_json::from_slice(&json_bytes).unwrap();
		assert_eq!(decoded.id, 7);
		assert_eq!(decoded.method, "ping");
		assert_eq!(decoded.session_id.as_deref(), Some("s"));
	}

	#[test]
	fn response_frame_decodes() {
		let resp = RpcResponse {
			id: 3,
			ok: true,
			result: Some(json!({ "pong": true })),
			error: None,
		};
		let mut buf = Vec::new();
		write_json_frame(&mut buf, &serde_json::to_value(&resp).unwrap()).unwrap();
		let mut cursor = io::Cursor::new(buf);
		let decoded = read_json_frame(&mut cursor).unwrap().unwrap();
		assert!(decoded.ok);
		assert_eq!(decoded.id, 3);
	}
}
