//! The vibeOS session: the thing a remote caller drives.
//!
//! A session is one guest, owned by the vibeBox daemon. The service never
//! runs a guest itself: it creates the guest through the daemon, then forwards
//! every drive call (typing, mouse, screenshot, resize, registers, memory)
//! to the same daemon over the same socket.
//!
//! Two kinds of session exist:
//!
//! - A `vm` session, a vibeDOS machine from a preset or a snapshot, driven
//!   through the `vm_*` tools.
//! - A `desktop` session, the real vibeOS desktop (the native runtime in
//!   rust/crates/vibe-box/native/desktop/entry.ts) run headless by the real
//!   `vibebox desktop` binary, with its frames served as PNG over HTTP.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Instant;

use serde_json::{Value, json};

use crate::daemon::DaemonClient;
use crate::desktop::LiveDesktop;
use crate::jobs::JobQueue;

/// The kinds of session the service hands out.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SessionKind {
	/// A vibeDOS guest machine, driven through the `vm_*` tools.
	Vm,
	/// The vibeOS desktop, run headless by `vibebox desktop`.
	Desktop,
}

impl SessionKind {
	pub fn as_str(self) -> &'static str {
		match self {
			SessionKind::Vm => "vm",
			SessionKind::Desktop => "desktop",
		}
	}

	pub fn parse(value: &str) -> Option<Self> {
		match value {
			"vm" => Some(SessionKind::Vm),
			"desktop" => Some(SessionKind::Desktop),
			_ => None,
		}
	}
}

/// One live session.
#[derive(Clone, Debug)]
pub struct Session {
	pub id: String,
	pub kind: SessionKind,
	/// The daemon-side vm id, for a `vm` session.
	pub vm_id: Option<String>,
	/// The preset or snapshot the guest booted from.
	pub preset: Option<String>,
	/// Optional caller-supplied label for the session.
	pub label: Option<String>,
	/// The host path of the guest, for a `desktop` session.
	pub host_path: Option<PathBuf>,
	/// The width and height the guest renders at.
	pub width: u32,
	pub height: u32,
	/// Hash of the most recently captured screenshot frame, if any.
	pub last_frame_hash: Option<String>,
	pub created_at: Instant,
	pub owner: String,
	/// The session id the daemon sees, so the daemon scopes the guest to it.
	pub daemon_session: String,
}

impl Session {
	/// The public view of a session.
	pub fn to_json(&self) -> Value {
		json!({
			"session_id": self.id,
			"kind": self.kind.as_str(),
			"vm_id": self.vm_id,
			"preset": self.preset,
			"label": self.label,
			"host_path": self.host_path.as_ref().map(|p| p.display().to_string()),
			"width": self.width,
			"height": self.height,
			"frame_hash": self.last_frame_hash,
			"owner": self.owner,
			"age_secs": self.created_at.elapsed().as_secs(),
		})
	}
}

/// The live sessions and the daemon client they talk through.
pub struct SessionStore {
	sessions: Mutex<BTreeMap<String, Session>>,
	desktops: Mutex<BTreeMap<String, LiveDesktop>>,
	client: Mutex<Option<DaemonClient>>,
	socket: PathBuf,
	queue: Arc<JobQueue>,
	desktop_dir: PathBuf,
}

impl SessionStore {
	/// Creates the store. `socket` is the daemon socket, `queue` the job
	/// queue, `desktop_dir` where desktop frames are written.
	pub fn new(socket: PathBuf, queue: Arc<JobQueue>, desktop_dir: PathBuf) -> Self {
		Self {
			sessions: Mutex::new(BTreeMap::new()),
			desktops: Mutex::new(BTreeMap::new()),
			client: Mutex::new(None),
			socket,
			queue,
			desktop_dir,
		}
	}

	/// The daemon socket path.
	pub fn socket(&self) -> &Path {
		&self.socket
	}

	/// The job queue.
	pub fn queue(&self) -> &Arc<JobQueue> {
		&self.queue
	}

	/// Runs one daemon call, reconnecting once if the daemon went away.
	pub fn call(&self, method: &str, params: Value) -> Result<Value, String> {
		let mut guard = self.client.lock().unwrap_or_else(|e| e.into_inner());
		if guard.is_none() {
			*guard = Some(DaemonClient::connect(&self.socket)?);
		}
		let client = guard.as_mut().expect("client was just connected");
		match client.call(method, params.clone()) {
			Ok(v) => Ok(v),
			Err(e) if e.contains("closed connection") || e.contains("Broken pipe") => {
				// The daemon restarted: reconnect and retry once.
				let mut fresh = DaemonClient::connect(&self.socket)?;
				let out = fresh.call(method, params)?;
				*guard = Some(fresh);
				Ok(out)
			}
			Err(e) => Err(e),
		}
	}

	/// Sets the daemon-side session id, so the daemon scopes VMs to it.
	pub fn set_daemon_session(&self, session_id: &str) {
		let mut guard = self.client.lock().unwrap_or_else(|e| e.into_inner());
		if let Some(client) = guard.as_mut() {
			client.set_session_id(session_id);
		}
	}

	/// Lists every session.
	pub fn list(&self) -> Vec<Session> {
		self.sessions
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.values()
			.cloned()
			.collect()
	}

	/// One session by id.
	pub fn get(&self, id: &str) -> Option<Session> {
		self.sessions
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.get(id)
			.cloned()
	}

	/// The guest a session drives: the vm id for a `vm` session, the session id
	/// for a desktop session.
	pub fn target_of(&self, session: &Session) -> String {
		session
			.vm_id
			.clone()
			.unwrap_or_else(|| session.id.clone())
	}

	/// Creates a `vm` session: a guest booted from a preset or a snapshot.
	pub fn create_vm(
		&self,
		preset: &str,
		owner: &str,
		label: Option<String>,
	) -> Result<Session, String> {
		let daemon_session = format!("vibe-sess-{}", next_id());
		self.set_daemon_session(&daemon_session);
		let created = self.call("vm_create", json!({ "preset": preset }))?;
		let vm_id = created
			.get("vm_id")
			.and_then(Value::as_str)
			.ok_or_else(|| format!("vm_create returned no vm_id: {created}"))?
			.to_string();

		let session = Session {
			id: format!("sess-{}", next_id()),
			kind: SessionKind::Vm,
			vm_id: Some(vm_id),
			preset: Some(preset.to_string()),
			label,
			host_path: None,
			width: created
				.get("width")
				.and_then(Value::as_u64)
				.unwrap_or(640) as u32,
			height: created
				.get("height")
				.and_then(Value::as_u64)
				.unwrap_or(480) as u32,
			last_frame_hash: None,
			created_at: Instant::now(),
			owner: owner.to_string(),
			daemon_session,
		};
		self.sessions
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.insert(session.id.clone(), session.clone());
		Ok(session)
	}

	/// Creates a `desktop` session: the real vibeOS desktop, live.
	///
	/// The desktop is the windowed native runtime on its own Xvfb display,
	/// with a window manager so real X input reaches it. It is driven over
	/// HTTP with keys, clicks and screenshots, not a single headless render.
	pub fn create_desktop(
		&self,
		width: u32,
		height: u32,
		owner: &str,
		label: Option<String>,
	) -> Result<Session, String> {
		let bin = crate::daemon::find_vibebox_bin().ok_or_else(|| {
			"vibebox binary not found: set VIBEBOX_BIN or put vibebox on PATH".to_string()
		})?;
		let id = format!("sess-{}", next_id());
		let dir = self.desktop_dir.join(format!("desktop-{id}"));
		let display_number = crate::desktop::free_display_number();
		let desktop = LiveDesktop::start(&bin, &dir, width, height, display_number)?;

		let session = Session {
			id: id.clone(),
			kind: SessionKind::Desktop,
			vm_id: None,
			preset: None,
			label,
			host_path: Some(dir),
			width,
			height,
			last_frame_hash: None,
			created_at: Instant::now(),
			owner: owner.to_string(),
			daemon_session: format!("vibe-sess-{}", next_id()),
		};
		self.sessions
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.insert(session.id.clone(), session.clone());
		self.desktops
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.insert(id, desktop);
		Ok(session)
	}

	/// Destroys a session: the guest goes away with it.
	pub fn destroy(&self, id: &str) -> Result<(), String> {
		let session = self
			.sessions
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.remove(id);
		let Some(session) = session else {
			return Err(format!("session '{id}' not found"));
		};
		if let Some(vm_id) = &session.vm_id {
			self.call("vm_destroy", json!({ "vm_id": vm_id }))?;
		}
		// The live desktop stops its runtime, its window manager and its
		// display with it.
		if let Some(mut desktop) = self
			.desktops
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.remove(id)
		{
			desktop.stop();
		}
		if let Some(path) = &session.host_path {
			let _ = std::fs::remove_dir_all(path);
		}
		Ok(())
	}

	/// Records the latest screenshot frame hash for a session.
	pub fn record_frame_hash(&self, id: &str, hash: String) {
		if let Some(session) = self
			.sessions
			.lock()
			.unwrap_or_else(|e| e.into_inner())
			.get_mut(id)
		{
			session.last_frame_hash = Some(hash);
		}
	}

	/// The PNG bytes of a session's current frame.
	///
	/// A `vm` session asks the daemon for a fresh screenshot; a `desktop`
	/// session serves the frame the desktop wrote.
	pub fn screenshot(&self, session: &Session) -> Result<Vec<u8>, String> {
		let png = match session.kind {
			SessionKind::Vm => {
				let target = self.target_of(session);
				let shot = self.call(
					"vm_screenshot",
					json!({ "vm_id": target, "format": "base64" }),
				)?;
				let b64 = shot
					.get("base64")
					.and_then(Value::as_str)
					.ok_or_else(|| format!("vm_screenshot returned no image: {shot}"))?;
				decode_base64(b64)?
			}
			SessionKind::Desktop => {
				let desktops = self.desktops.lock().unwrap_or_else(|e| e.into_inner());
				let desktop = desktops
					.get(&session.id)
					.ok_or_else(|| format!("desktop session {} is gone", session.id))?;
				desktop.screenshot()?
			}
		};
		let hash = fnv1a_64_hex(&png);
		self.record_frame_hash(&session.id, hash);
		Ok(png)
	}

	/// Sends a key chord to a VM session.
	pub fn vm_key(&self, session: &Session, chord: &str) -> Result<(), String> {
		let target = self.target_of(session);
		self.call("vm_key_chord", json!({ "vm_id": target, "chord": chord }))
			.map(|_| ())
	}

	/// Types text into a VM session.
	pub fn vm_type_text(&self, session: &Session, text: &str) -> Result<(), String> {
		let target = self.target_of(session);
		self.call("vm_type_text", json!({ "vm_id": target, "text": text }))
			.map(|_| ())
	}

	/// Clicks at guest coordinates in a VM session.
	pub fn vm_click(&self, session: &Session, x: u32, y: u32, button: &str) -> Result<(), String> {
		let target = self.target_of(session);
		self.call(
			"vm_mouse_click",
			json!({ "vm_id": target, "x": x, "y": y, "button": button }),
		)
		.map(|_| ())
	}

	/// Moves the pointer in a VM session.
	pub fn vm_move(&self, session: &Session, x: u32, y: u32) -> Result<(), String> {
		let target = self.target_of(session);
		self.call("vm_mouse_move", json!({ "vm_id": target, "x": x, "y": y }))
			.map(|_| ())
	}

	/// Scrolls the mouse wheel in a VM session.
	pub fn vm_wheel(&self, session: &Session, notches: i32) -> Result<(), String> {
		let target = self.target_of(session);
		self.call(
			"vm_mouse_wheel",
			json!({ "vm_id": target, "notches": notches }),
		)
		.map(|_| ())
	}

	/// Sends a key chord to a desktop session.
	pub fn desktop_key(&self, id: &str, chord: &str) -> Result<(), String> {
		let desktops = self.desktops.lock().unwrap_or_else(|e| e.into_inner());
		let desktop = desktops
			.get(id)
			.ok_or_else(|| format!("desktop session '{id}' is gone"))?;
		desktop.key(chord)
	}

	/// Types text into a desktop session.
	pub fn desktop_type_text(&self, id: &str, text: &str) -> Result<(), String> {
		let desktops = self.desktops.lock().unwrap_or_else(|e| e.into_inner());
		let desktop = desktops
			.get(id)
			.ok_or_else(|| format!("desktop session '{id}' is gone"))?;
		desktop.type_text(text)
	}

	/// Clicks in a desktop session, in window coordinates.
	pub fn desktop_click(
		&self,
		id: &str,
		x: u32,
		y: u32,
		button: u8,
	) -> Result<(), String> {
		let desktops = self.desktops.lock().unwrap_or_else(|e| e.into_inner());
		let desktop = desktops
			.get(id)
			.ok_or_else(|| format!("desktop session '{id}' is gone"))?;
		desktop.mouse_click(x, y, button)
	}

	/// Moves the pointer in a desktop session.
	pub fn desktop_move(&self, id: &str, x: u32, y: u32) -> Result<(), String> {
		let desktops = self.desktops.lock().unwrap_or_else(|e| e.into_inner());
		let desktop = desktops
			.get(id)
			.ok_or_else(|| format!("desktop session '{id}' is gone"))?;
		desktop.mouse_move(x, y)
	}

	/// Scrolls the mouse wheel in a desktop session.
	pub fn desktop_wheel(&self, id: &str, up: i32) -> Result<(), String> {
		let desktops = self.desktops.lock().unwrap_or_else(|e| e.into_inner());
		let desktop = desktops
			.get(id)
			.ok_or_else(|| format!("desktop session '{id}' is gone"))?;
		desktop.mouse_wheel(up)
	}
}

/// The vibeOS repo root, the same resolution the vibebox binary uses.
pub fn repo_root() -> PathBuf {
	if let Some(p) = std::env::var_os("VIBEOS_ROOT") {
		return PathBuf::from(p);
	}
	if let Ok(mut cur) = std::env::current_dir() {
		loop {
			if cur.join("public/vibedos-states").is_dir() {
				return cur;
			}
			if !cur.pop() {
				break;
			}
		}
	}
	PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

/// A cheap process-unique counter for ids.
fn next_id() -> u64 {
	use std::sync::atomic::{AtomicU64, Ordering};
	static COUNTER: AtomicU64 = AtomicU64::new(1);
	COUNTER.fetch_add(1, Ordering::Relaxed)
}

/// Fast 64-bit FNV-1a hash formatted as 16 lowercase hex characters.
pub fn fnv1a_64_hex(bytes: &[u8]) -> String {
	const OFFSET_BASIS: u64 = 0xcbf29ce484222325;
	const PRIME: u64 = 0x00000100000001b3;
	let mut hash = OFFSET_BASIS;
	for &b in bytes {
		hash ^= u64::from(b);
		hash = hash.wrapping_mul(PRIME);
	}
	format!("{hash:016x}")
}

/// Encodes bytes as standard base64 with `=` padding.
pub fn encode_base64(bytes: &[u8]) -> String {
	const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
	for chunk in bytes.chunks(3) {
		let b0 = u32::from(chunk[0]);
		let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
		let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
		let n = (b0 << 16) | (b1 << 8) | b2;
		out.push(TABLE[((n >> 18) & 63) as usize] as char);
		out.push(TABLE[((n >> 12) & 63) as usize] as char);
		if chunk.len() > 1 {
			out.push(TABLE[((n >> 6) & 63) as usize] as char);
		} else {
			out.push('=');
		}
		if chunk.len() > 2 {
			out.push(TABLE[(n & 63) as usize] as char);
		} else {
			out.push('=');
		}
	}
	out
}

/// Decodes standard base64.
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
	const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
	let mut out = Vec::with_capacity(input.len() / 4 * 3);
	let mut buffer = 0u32;
	let mut bits = 0u32;
	for c in input.bytes() {
		if c == b'=' || c == b'\n' || c == b'\r' {
			continue;
		}
		let Some(pos) = TABLE.iter().position(|t| *t == c) else {
			return Err(format!("invalid base64 character: {}", c as char));
		};
		buffer = (buffer << 6) | pos as u32;
		bits += 6;
		if bits >= 8 {
			bits -= 8;
			out.push(((buffer >> bits) & 0xff) as u8);
		}
	}
	Ok(out)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn base64_round_trip() {
		for sample in [b"".as_slice(), b"a", b"ab", b"abc", b"vibeOS", b"vibeOS!"] {
			let encoded = encode_base64(sample);
			assert_eq!(decode_base64(&encoded).unwrap(), sample);
		}
	}

	#[test]
	fn fnv1a_64_matches_known_vectors() {
		assert_eq!(fnv1a_64_hex(b""), "cbf29ce484222325");
		assert_eq!(fnv1a_64_hex(b"foobar"), "85944171f73967e8");
		assert_ne!(fnv1a_64_hex(b"frame-a"), fnv1a_64_hex(b"frame-b"));
	}
}
