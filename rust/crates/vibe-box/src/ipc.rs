//! Fast cross-platform local IPC for the vibeBox daemon and MCP bridge.
//!
//! Transport:
//! - Linux/macOS (`#[cfg(unix)]`): Unix Domain Socket at
//!   `$XDG_RUNTIME_DIR/vibebox/vibebox.sock` (fallback `~/.cache/vibebox/vibebox.sock`),
//!   or a custom `--socket PATH`.
//! - Windows (`#[cfg(windows)]`): Named Pipe `\\.\pipe\vibebox` (or `\\.\pipe\vibebox-<id>`).
//!
//! Framing:
//! `[json_len: u32 LE][bin_len: u32 LE][json_utf8: json_len bytes][binary: bin_len bytes]`
//! Keeps JSON RPC calls under 1 ms while allowing optional zero-base64 binary attachments.

use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::snapcache;

/// Maximum accepted JSON payload size per frame (64 MiB).
pub const MAX_JSON_FRAME_BYTES: usize = 64 * 1024 * 1024;
/// Maximum accepted binary attachment size per frame (256 MiB).
pub const MAX_BIN_FRAME_BYTES: usize = 256 * 1024 * 1024;

/// JSON-RPC-like local IPC request envelope.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RpcRequest {
	pub id: u64,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub session_id: Option<String>,
	pub method: String,
	#[serde(default)]
	pub params: Value,
}

/// JSON-RPC-like local IPC response envelope.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RpcResponse {
	pub id: u64,
	pub ok: bool,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub result: Option<Value>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub error: Option<String>,
}

impl RpcResponse {
	pub fn ok(id: u64, result: Value) -> Self {
		Self { id, ok: true, result: Some(result), error: None }
	}

	pub fn err(id: u64, error: impl Into<String>) -> Self {
		Self { id, ok: false, result: None, error: Some(error.into()) }
	}
}

/// Returns the default IPC socket or named pipe path for the main daemon.
pub fn default_socket_path() -> PathBuf {
	if let Some(p) = std::env::var_os("VIBEBOX_SOCKET") {
		if !p.is_empty() {
			return PathBuf::from(p);
		}
	}
	#[cfg(unix)]
	{
		if let Some(xdg) = std::env::var_os("XDG_RUNTIME_DIR") {
			if !xdg.is_empty() {
				return PathBuf::from(xdg).join("vibebox").join("vibebox.sock");
			}
		}
		snapcache::cache_dir().join("vibebox.sock")
	}
	#[cfg(windows)]
	{
		PathBuf::from(r"\\.\pipe\vibebox")
	}
}

/// Returns an isolated IPC socket or named pipe path for an agent-owned daemon instance.
pub fn instance_socket_path(instance_id: &str) -> PathBuf {
	let safe: String = instance_id
		.chars()
		.map(|c| if c.is_ascii_alphanumeric() || matches!(c, '-' | '_') { c } else { '_' })
		.collect();
	#[cfg(unix)]
	{
		if let Some(xdg) = std::env::var_os("XDG_RUNTIME_DIR") {
			if !xdg.is_empty() {
				return PathBuf::from(xdg).join("vibebox").join(format!("{safe}.sock"));
			}
		}
		snapcache::cache_dir().join("sockets").join(format!("{safe}.sock"))
	}
	#[cfg(windows)]
	{
		PathBuf::from(format!(r"\\.\pipe\vibebox-{safe}"))
	}
}

/// Writes one length-prefixed frame with UTF-8 JSON bytes and an optional raw binary payload.
pub fn write_frame<W: Write>(w: &mut W, json_bytes: &[u8], binary: Option<&[u8]>) -> io::Result<()> {
	let bin = binary.unwrap_or(&[]);
	if json_bytes.len() > MAX_JSON_FRAME_BYTES {
		return Err(io::Error::new(
			io::ErrorKind::InvalidInput,
			format!("IPC JSON frame too large: {} bytes", json_bytes.len()),
		));
	}
	if bin.len() > MAX_BIN_FRAME_BYTES {
		return Err(io::Error::new(
			io::ErrorKind::InvalidInput,
			format!("IPC binary frame too large: {} bytes", bin.len()),
		));
	}
	let mut hdr = [0u8; 8];
	hdr[0..4].copy_from_slice(&(json_bytes.len() as u32).to_le_bytes());
	hdr[4..8].copy_from_slice(&(bin.len() as u32).to_le_bytes());
	w.write_all(&hdr)?;
	if !json_bytes.is_empty() {
		w.write_all(json_bytes)?;
	}
	if !bin.is_empty() {
		w.write_all(bin)?;
	}
	w.flush()
}

/// Reads one length-prefixed frame, returning `(json_bytes, binary_bytes)`.
/// Returns `Ok(None)` on clean EOF before the header starts.
pub fn read_frame<R: Read>(r: &mut R) -> io::Result<Option<(Vec<u8>, Vec<u8>)>> {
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
	let json_len = u32::from_le_bytes(hdr[0..4].try_into().unwrap()) as usize;
	let bin_len = u32::from_le_bytes(hdr[4..8].try_into().unwrap()) as usize;
	if json_len > MAX_JSON_FRAME_BYTES {
		return Err(io::Error::new(
			io::ErrorKind::InvalidData,
			format!("IPC JSON frame exceeds limit: {json_len} bytes"),
		));
	}
	if bin_len > MAX_BIN_FRAME_BYTES {
		return Err(io::Error::new(
			io::ErrorKind::InvalidData,
			format!("IPC binary frame exceeds limit: {bin_len} bytes"),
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

/// Serializes `msg` as JSON and writes it as a length-prefixed IPC frame.
pub fn write_json_frame<W: Write, T: Serialize>(
	w: &mut W,
	msg: &T,
	binary: Option<&[u8]>,
) -> io::Result<()> {
	let bytes = serde_json::to_vec(msg)
		.map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("json encode: {e}")))?;
	write_frame(w, &bytes, binary)
}

/// Reads a length-prefixed IPC frame and deserializes its JSON payload.
pub fn read_json_frame<R: Read, T: for<'de> Deserialize<'de>>(
	r: &mut R,
) -> io::Result<Option<(T, Vec<u8>)>> {
	let Some((json_buf, bin_buf)) = read_frame(r)? else {
		return Ok(None);
	};
	let val = serde_json::from_slice(&json_buf)
		.map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("json decode: {e}")))?;
	Ok(Some((val, bin_buf)))
}

#[cfg(unix)]
mod platform {
	use std::io::{self, Read, Write};
	use std::os::unix::fs::PermissionsExt;
	use std::os::unix::net::{UnixListener, UnixStream};
	use std::path::{Path, PathBuf};
	use std::time::Duration;

	pub struct IpcStream(UnixStream);

	impl IpcStream {
		pub fn connect(path: &Path) -> io::Result<Self> {
			Ok(Self(UnixStream::connect(path)?))
		}

		pub fn set_read_timeout(&self, dur: Option<Duration>) -> io::Result<()> {
			self.0.set_read_timeout(dur)
		}

		pub fn set_write_timeout(&self, dur: Option<Duration>) -> io::Result<()> {
			self.0.set_write_timeout(dur)
		}
	}

	impl Read for IpcStream {
		fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
			self.0.read(buf)
		}
	}

	impl Write for IpcStream {
		fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
			self.0.write(buf)
		}

		fn flush(&mut self) -> io::Result<()> {
			self.0.flush()
		}
	}

	pub struct IpcListener {
		inner: UnixListener,
		path: PathBuf,
	}

	impl IpcListener {
		pub fn bind(path: &Path) -> io::Result<Self> {
			if let Some(parent) = path.parent() {
				std::fs::create_dir_all(parent)?;
			}
			if path.exists() {
				// If an active daemon is already listening, fail instead of clobbering it.
				if UnixStream::connect(path).is_ok() {
					return Err(io::Error::new(
						io::ErrorKind::AddrInUse,
						format!("vibebox daemon already listening at {}", path.display()),
					));
				}
				let _ = std::fs::remove_file(path);
			}
			let inner = UnixListener::bind(path)?;
			let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
			Ok(Self { inner, path: path.to_path_buf() })
		}

		pub fn set_nonblocking(&self, nonblocking: bool) -> io::Result<()> {
			self.inner.set_nonblocking(nonblocking)
		}

		pub fn accept(&self) -> io::Result<IpcStream> {
			let (stream, _) = self.inner.accept()?;
			Ok(IpcStream(stream))
		}

		pub fn path(&self) -> &Path {
			&self.path
		}
	}

	impl Drop for IpcListener {
		fn drop(&mut self) {
			let _ = std::fs::remove_file(&self.path);
		}
	}
}

#[cfg(windows)]
mod platform {
	use std::fs::{File, OpenOptions};
	use std::io::{self, Read, Write};
	use std::path::{Path, PathBuf};
	use std::time::Duration;

	pub struct IpcStream(File);

	impl IpcStream {
		pub fn connect(path: &Path) -> io::Result<Self> {
			let f = OpenOptions::new().read(true).write(true).open(path)?;
			Ok(Self(f))
		}

		pub fn set_read_timeout(&self, _dur: Option<Duration>) -> io::Result<()> {
			Ok(())
		}

		pub fn set_write_timeout(&self, _dur: Option<Duration>) -> io::Result<()> {
			Ok(())
		}
	}

	impl Read for IpcStream {
		fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
			self.0.read(buf)
		}
	}

	impl Write for IpcStream {
		fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
			self.0.write(buf)
		}

		fn flush(&mut self) -> io::Result<()> {
			self.0.flush()
		}
	}

	pub struct IpcListener {
		path: PathBuf,
	}

	impl IpcListener {
		pub fn bind(path: &Path) -> io::Result<Self> {
			Ok(Self { path: path.to_path_buf() })
		}

		pub fn set_nonblocking(&self, _nonblocking: bool) -> io::Result<()> {
			Ok(())
		}

		pub fn accept(&self) -> io::Result<IpcStream> {
			Err(io::Error::new(
				io::ErrorKind::Unsupported,
				"Windows named pipe server requires CreateNamedPipeW integration",
			))
		}

		pub fn path(&self) -> &Path {
			&self.path
		}
	}
}

pub use platform::{IpcListener, IpcStream};

/// Persistent IPC client connected to a running vibebox daemon.
pub struct IpcClient {
	stream: IpcStream,
	next_id: u64,
	session_id: String,
}

impl IpcClient {
	pub fn connect(path: &Path) -> Result<Self, String> {
		let stream = IpcStream::connect(path)
			.map_err(|e| format!("connect {}: {e}", path.display()))?;
		let _ = stream.set_read_timeout(Some(Duration::from_secs(300)));
		let _ = stream.set_write_timeout(Some(Duration::from_secs(30)));
		let session_id = format!("client-{}-{}", std::process::id(), now_millis_u64());
		Ok(Self { stream, next_id: 1, session_id })
	}

	pub fn call(&mut self, method: &str, params: Value) -> Result<Value, String> {
		let (val, _) = self.call_with_binary(method, params, None)?;
		Ok(val)
	}

	pub fn call_with_binary(
		&mut self,
		method: &str,
		params: Value,
		binary: Option<&[u8]>,
	) -> Result<(Value, Vec<u8>), String> {
		let id = self.next_id;
		self.next_id += 1;
		let req = RpcRequest {
			id,
			session_id: Some(self.session_id.clone()),
			method: method.to_string(),
			params,
		};
		write_json_frame(&mut self.stream, &req, binary)
			.map_err(|e| format!("ipc write {method}: {e}"))?;
		let Some((resp, bin)) = read_json_frame::<_, RpcResponse>(&mut self.stream)
			.map_err(|e| format!("ipc read {method}: {e}"))?
		else {
			return Err(format!("ipc {method}: daemon closed connection"));
		};
		if resp.ok {
			Ok((resp.result.unwrap_or(Value::Null), bin))
		} else {
			Err(resp.error.unwrap_or_else(|| format!("ipc {method}: unknown error")))
		}
	}

	pub fn ping(&mut self) -> Result<Value, String> {
		self.call("ping", json!({}))
	}
}

/// Connects to an existing daemon on `socket_path`, or auto-spawns `vibebox daemon --socket PATH`
/// in the background and polls until it responds (up to `wait_timeout`).
pub fn connect_or_autospawn(socket_path: &Path, wait_timeout: Duration) -> Result<IpcClient, String> {
	if let Ok(mut client) = IpcClient::connect(socket_path) {
		if client.ping().is_ok() {
			return Ok(client);
		}
	}

	let exe = std::env::current_exe()
		.map_err(|e| format!("cannot locate vibebox binary for daemon autospawn: {e}"))?;
	let log_dir = snapcache::cache_dir();
	let _ = std::fs::create_dir_all(&log_dir);
	let log_path = log_dir.join("daemon.log");
	let stderr_cfg = std::fs::OpenOptions::new()
		.create(true)
		.append(true)
		.open(&log_path)
		.map(Stdio::from)
		.unwrap_or_else(|_| Stdio::null());

	let mut cmd = Command::new(&exe);
	cmd.arg("daemon")
		.arg("--socket")
		.arg(socket_path)
		.stdin(Stdio::null())
		.stdout(Stdio::null())
		.stderr(stderr_cfg);
	cmd.spawn()
		.map_err(|e| format!("failed to auto-spawn vibebox daemon ({}): {e}", exe.display()))?;

	let deadline = Instant::now() + wait_timeout;
	let mut last_err = String::from("timed out waiting for vibebox daemon");
	while Instant::now() < deadline {
		match IpcClient::connect(socket_path) {
			Ok(mut client) => match client.ping() {
				Ok(_) => return Ok(client),
				Err(e) => last_err = e,
			},
			Err(e) => last_err = e,
		}
		std::thread::sleep(Duration::from_millis(25));
	}
	Err(format!(
		"vibebox daemon did not become ready at {} within {} ms: {last_err}",
		socket_path.display(),
		wait_timeout.as_millis()
	))
}

fn now_millis_u64() -> u64 {
	std::time::SystemTime::now()
		.duration_since(std::time::UNIX_EPOCH)
		.map(|d| d.as_millis() as u64)
		.unwrap_or(0)
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::io::Cursor;

	#[test]
	fn frame_roundtrip_json_and_binary() {
		let req = RpcRequest {
			id: 42,
			session_id: Some("sess-1".into()),
			method: "vm_status".into(),
			params: json!({"vm_id": "vm-1"}),
		};
		let payload = vec![0xDE, 0xAD, 0xBE, 0xEF, 0x01, 0x02];
		let mut buf = Vec::new();
		write_json_frame(&mut buf, &req, Some(&payload)).unwrap();

		let mut cur = Cursor::new(buf);
		let (decoded, bin): (RpcRequest, Vec<u8>) = read_json_frame(&mut cur).unwrap().unwrap();
		assert_eq!(decoded.id, 42);
		assert_eq!(decoded.method, "vm_status");
		assert_eq!(decoded.session_id.as_deref(), Some("sess-1"));
		assert_eq!(decoded.params["vm_id"], "vm-1");
		assert_eq!(bin, payload);

		// Clean EOF after the last frame returns Ok(None).
		let eof: Option<(RpcRequest, Vec<u8>)> = read_json_frame(&mut cur).unwrap();
		assert!(eof.is_none());
	}

	#[test]
	fn frame_roundtrip_json_only() {
		let resp = RpcResponse::ok(7, json!({"pong": true}));
		let mut buf = Vec::new();
		write_json_frame(&mut buf, &resp, None).unwrap();

		let mut cur = Cursor::new(buf);
		let (decoded, bin): (RpcResponse, Vec<u8>) = read_json_frame(&mut cur).unwrap().unwrap();
		assert_eq!(decoded.id, 7);
		assert!(decoded.ok);
		assert!(bin.is_empty());
		assert_eq!(decoded.result.unwrap()["pong"], true);
	}

	#[test]
	fn frame_rejects_oversized_header() {
		let mut bad = Vec::new();
		bad.extend_from_slice(&(u32::MAX).to_le_bytes());
		bad.extend_from_slice(&0u32.to_le_bytes());
		let mut cur = Cursor::new(bad);
		let err = read_frame(&mut cur).unwrap_err();
		assert_eq!(err.kind(), io::ErrorKind::InvalidData);
	}

	#[cfg(unix)]
	#[test]
	fn unix_socket_rpc_roundtrip() {
		let sock = snapcache::cache_dir().join(format!("test-ipc-{}.sock", std::process::id()));
		let _ = std::fs::remove_file(&sock);
		let listener = IpcListener::bind(&sock).unwrap();

		let server = std::thread::spawn(move || {
			let mut stream = listener.accept().unwrap();
			let (req, _): (RpcRequest, Vec<u8>) = read_json_frame(&mut stream).unwrap().unwrap();
			assert_eq!(req.method, "ping");
			let resp = RpcResponse::ok(req.id, json!({"pong": true, "echo": req.params}));
			write_json_frame(&mut stream, &resp, None).unwrap();
		});

		let mut client = IpcClient::connect(&sock).unwrap();
		let res = client.call("ping", json!({"n": 123})).unwrap();
		assert_eq!(res["pong"], true);
		assert_eq!(res["echo"]["n"], 123);
		server.join().unwrap();
		assert!(!sock.exists());
	}
}
