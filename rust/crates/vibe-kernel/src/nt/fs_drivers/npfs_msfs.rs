//! NT Named Pipe Filesystem (`npfs.sys`, `\Device\NamedPipe`) and
//! Mailslot Filesystem (`msfs.sys`, `\Device\Mailslot`).
//!
//! Pure `#![no_std]` + `alloc` implementation of:
//! - `NpfsDriver`: byte-stream and message-mode named pipes, multi-instance
//!   management (`max_instances`), server connect/disconnect, client open,
//!   read/write, non-destructive `peek_named_pipe`, and `transact_named_pipe`.
//! - `MsfsDriver`: unidirectional broadcast datagram mailslots with FIFO
//!   delivery, `get_mailslot_info`, and `max_message_size` enforcement.

use alloc::collections::{BTreeMap, VecDeque};
use alloc::string::String;
use alloc::vec::Vec;

use super::FsError;

pub const NPFS_DEVICE_NAME: &str = "\\Device\\NamedPipe";
pub const MSFS_DEVICE_NAME: &str = "\\Device\\Mailslot";

/// Sentinel matching Win32 `PIPE_UNLIMITED_INSTANCES`.
pub const PIPE_UNLIMITED_INSTANCES: u32 = 255;

/// Pipe transmission mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipeType {
	Byte,
	Message,
}

/// Pipe read mode (a `Message` pipe may be read in either `Byte` or `Message` mode).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipeReadMode {
	Byte,
	Message,
}

/// Pipe directionality from the server's perspective.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipeAccess {
	/// Client writes, server reads (`PIPE_ACCESS_INBOUND`).
	Inbound,
	/// Server writes, client reads (`PIPE_ACCESS_OUTBOUND`).
	Outbound,
	/// Both ends can read and write (`PIPE_ACCESS_DUPLEX`).
	Duplex,
}

/// Lifecycle state of a single named pipe instance.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipeInstanceState {
	Listening,
	Connected,
	Disconnected,
	Closing,
}

/// Which end of a pipe instance a handle refers to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PipeEnd {
	Server,
	Client,
}

/// Configuration passed to `NpfsDriver::create_named_pipe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PipeConfig {
	pub pipe_type: PipeType,
	pub read_mode: PipeReadMode,
	pub access: PipeAccess,
	pub max_instances: u32,
	pub in_buffer_size: usize,
	pub out_buffer_size: usize,
}

impl Default for PipeConfig {
	fn default() -> Self {
		Self {
			pipe_type: PipeType::Byte,
			read_mode: PipeReadMode::Byte,
			access: PipeAccess::Duplex,
			max_instances: PIPE_UNLIMITED_INSTANCES,
			in_buffer_size: 4096,
			out_buffer_size: 4096,
		}
	}
}

/// Opaque handle to one end of a named pipe instance.
pub type PipeHandle = u64;

/// Result of `NpfsDriver::read` or `NpfsDriver::transact_named_pipe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PipeReadResult {
	pub data: Vec<u8>,
	/// True when a message-mode read truncated the message (`STATUS_BUFFER_OVERFLOW`).
	pub more_data: bool,
}

/// Result of `NpfsDriver::peek_named_pipe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PeekResult {
	pub data: Vec<u8>,
	pub total_bytes_avail: usize,
	pub bytes_left_this_message: usize,
}

/// Summary metadata for a named pipe.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PipeInfo {
	pub name: String,
	pub pipe_type: PipeType,
	pub access: PipeAccess,
	pub max_instances: u32,
	pub current_instances: u32,
	pub in_buffer_size: usize,
	pub out_buffer_size: usize,
}

#[derive(Debug, Clone)]
enum PipeBuffer {
	Byte(VecDeque<u8>),
	Message(VecDeque<Vec<u8>>),
}

impl PipeBuffer {
	fn new(pipe_type: PipeType) -> Self {
		match pipe_type {
			PipeType::Byte => Self::Byte(VecDeque::new()),
			PipeType::Message => Self::Message(VecDeque::new()),
		}
	}

	fn clear(&mut self) {
		match self {
			Self::Byte(q) => q.clear(),
			Self::Message(q) => q.clear(),
		}
	}

	fn total_bytes(&self) -> usize {
		match self {
			Self::Byte(q) => q.len(),
			Self::Message(q) => q.iter().map(Vec::len).sum(),
		}
	}

	fn is_empty(&self) -> bool {
		match self {
			Self::Byte(q) => q.is_empty(),
			Self::Message(q) => q.is_empty(),
		}
	}

	fn write(&mut self, data: &[u8]) {
		match self {
			Self::Byte(q) => q.extend(data.iter().copied()),
			Self::Message(q) => q.push_back(data.to_vec()),
		}
	}

	fn read(&mut self, max_len: usize, read_mode: PipeReadMode) -> PipeReadResult {
		match self {
			Self::Byte(q) => {
				let take = max_len.min(q.len());
				let mut out = Vec::with_capacity(take);
				for _ in 0..take {
					if let Some(b) = q.pop_front() {
						out.push(b);
					}
				}
				PipeReadResult {
					data: out,
					more_data: false,
				}
			}
			Self::Message(q) => match read_mode {
				PipeReadMode::Message => {
					let Some(front) = q.front_mut() else {
						return PipeReadResult {
							data: Vec::new(),
							more_data: false,
						};
					};
					if max_len >= front.len() {
						let msg = q.pop_front().unwrap_or_default();
						PipeReadResult {
							data: msg,
							more_data: false,
						}
					} else {
						let remainder = front.split_off(max_len);
						let head = core::mem::replace(front, remainder);
						PipeReadResult {
							data: head,
							more_data: true,
						}
					}
				}
				PipeReadMode::Byte => {
					let mut out = Vec::new();
					let mut remaining = max_len;
					while remaining > 0 {
						let Some(front) = q.front_mut() else {
							break;
						};
						if remaining >= front.len() {
							let msg = q.pop_front().unwrap_or_default();
							remaining -= msg.len();
							out.extend_from_slice(&msg);
						} else {
							let tail = front.split_off(remaining);
							let head = core::mem::replace(front, tail);
							out.extend_from_slice(&head);
							remaining = 0;
						}
					}
					PipeReadResult {
						data: out,
						more_data: false,
					}
				}
			},
		}
	}

	fn peek(&self, max_len: usize) -> PeekResult {
		let total_bytes_avail = self.total_bytes();
		match self {
			Self::Byte(q) => {
				let take = max_len.min(q.len());
				let mut data = Vec::with_capacity(take);
				for &b in q.iter().take(take) {
					data.push(b);
				}
				PeekResult {
					data,
					total_bytes_avail,
					bytes_left_this_message: 0,
				}
			}
			Self::Message(q) => {
				if let Some(front) = q.front() {
					let take = max_len.min(front.len());
					let data = front[..take].to_vec();
					let bytes_left_this_message = front.len().saturating_sub(take);
					PeekResult {
						data,
						total_bytes_avail,
						bytes_left_this_message,
					}
				} else {
					PeekResult {
						data: Vec::new(),
						total_bytes_avail: 0,
						bytes_left_this_message: 0,
					}
				}
			}
		}
	}
}

#[derive(Debug, Clone)]
struct PipeInstance {
	id: u64,
	state: PipeInstanceState,
	server_open: bool,
	client_open: bool,
	server_read_mode: PipeReadMode,
	client_read_mode: PipeReadMode,
	c2s: PipeBuffer,
	s2c: PipeBuffer,
}

#[derive(Debug, Clone)]
struct NamedPipeEntry {
	display_name: String,
	pipe_type: PipeType,
	access: PipeAccess,
	max_instances: u32,
	in_buffer_size: usize,
	out_buffer_size: usize,
	instances: Vec<PipeInstance>,
}

#[derive(Debug, Clone)]
struct PipeHandleTarget {
	key: String,
	instance_id: u64,
	end: PipeEnd,
}

/// Normalize a named pipe path into an uppercase lookup key, stripping optional
/// `\\.\pipe\` or `\Device\NamedPipe\` prefixes.
fn normalize_pipe_name(name: &str) -> Result<(String, String), FsError> {
	let trimmed = name.trim();
	if trimmed.is_empty() {
		return Err(FsError::InvalidName);
	}
	let stripped = strip_ascii_prefix(trimmed, "\\\\.\\pipe\\")
		.or_else(|| strip_ascii_prefix(trimmed, "\\Device\\NamedPipe\\"))
		.or_else(|| strip_ascii_prefix(trimmed, "//./pipe/"))
		.unwrap_or(trimmed);
	let stripped = stripped.trim_start_matches(['\\', '/']);
	if stripped.is_empty() {
		return Err(FsError::InvalidName);
	}
	let key: String = stripped.chars().map(|c| c.to_ascii_uppercase()).collect();
	Ok((key, String::from(stripped)))
}

fn strip_ascii_prefix<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
	if s.len() < prefix.len() {
		return None;
	}
	let head = s.get(..prefix.len())?;
	if head.eq_ignore_ascii_case(prefix) {
		Some(&s[prefix.len()..])
	} else {
		None
	}
}

/// NT Named Pipe Filesystem Driver (`npfs.sys`).
#[derive(Debug, Default)]
pub struct NpfsDriver {
	pipes: BTreeMap<String, NamedPipeEntry>,
	handles: BTreeMap<PipeHandle, PipeHandleTarget>,
	next_handle: u64,
	next_instance_id: u64,
}

impl NpfsDriver {
	pub fn new() -> Self {
		Self {
			pipes: BTreeMap::new(),
			handles: BTreeMap::new(),
			next_handle: 1,
			next_instance_id: 1,
		}
	}

	fn alloc_handle(&mut self) -> PipeHandle {
		let h = self.next_handle;
		self.next_handle += 1;
		h
	}

	fn alloc_instance_id(&mut self) -> u64 {
		let id = self.next_instance_id;
		self.next_instance_id += 1;
		id
	}

	/// Server-side `NtCreateNamedPipeFile` / `CreateNamedPipeW`.
	pub fn create_named_pipe(
		&mut self,
		name: &str,
		config: PipeConfig,
	) -> Result<PipeHandle, FsError> {
		if config.max_instances == 0 {
			return Err(FsError::InvalidParameter);
		}
		if config.pipe_type == PipeType::Byte && config.read_mode == PipeReadMode::Message {
			return Err(FsError::InvalidParameter);
		}
		let (key, display_name) = normalize_pipe_name(name)?;

		let instance_id = self.alloc_instance_id();
		let entry = self.pipes.entry(key.clone()).or_insert_with(|| NamedPipeEntry {
			display_name,
			pipe_type: config.pipe_type,
			access: config.access,
			max_instances: config.max_instances,
			in_buffer_size: config.in_buffer_size,
			out_buffer_size: config.out_buffer_size,
			instances: Vec::new(),
		});

		if entry.pipe_type != config.pipe_type || entry.access != config.access {
			return Err(FsError::InvalidParameter);
		}
		if entry.instances.len() as u32 >= entry.max_instances {
			return Err(FsError::NoMoreInstances);
		}

		entry.instances.push(PipeInstance {
			id: instance_id,
			state: PipeInstanceState::Listening,
			server_open: true,
			client_open: false,
			server_read_mode: config.read_mode,
			client_read_mode: PipeReadMode::Byte,
			c2s: PipeBuffer::new(entry.pipe_type),
			s2c: PipeBuffer::new(entry.pipe_type),
		});

		let handle = self.alloc_handle();
		self.handles.insert(
			handle,
			PipeHandleTarget {
				key,
				instance_id,
				end: PipeEnd::Server,
			},
		);
		Ok(handle)
	}

	/// Server-side `FSCTL_PIPE_LISTEN` (`ConnectNamedPipe`).
	pub fn connect_named_pipe(
		&mut self,
		server_handle: PipeHandle,
	) -> Result<PipeInstanceState, FsError> {
		let target = self
			.handles
			.get(&server_handle)
			.cloned()
			.ok_or(FsError::NotFound)?;
		if target.end != PipeEnd::Server {
			return Err(FsError::AccessDenied);
		}
		let entry = self.pipes.get_mut(&target.key).ok_or(FsError::NotFound)?;
		let inst = entry
			.instances
			.iter_mut()
			.find(|i| i.id == target.instance_id)
			.ok_or(FsError::NotFound)?;
		match inst.state {
			PipeInstanceState::Disconnected => {
				inst.c2s.clear();
				inst.s2c.clear();
				inst.state = PipeInstanceState::Listening;
				Ok(PipeInstanceState::Listening)
			}
			PipeInstanceState::Listening => Ok(PipeInstanceState::Listening),
			PipeInstanceState::Connected => Ok(PipeInstanceState::Connected),
			PipeInstanceState::Closing => Err(FsError::PipeClosing),
		}
	}

	/// Server-side `FSCTL_PIPE_DISCONNECT` (`DisconnectNamedPipe`).
	pub fn disconnect_named_pipe(&mut self, server_handle: PipeHandle) -> Result<(), FsError> {
		let target = self
			.handles
			.get(&server_handle)
			.cloned()
			.ok_or(FsError::NotFound)?;
		if target.end != PipeEnd::Server {
			return Err(FsError::AccessDenied);
		}
		let entry = self.pipes.get_mut(&target.key).ok_or(FsError::NotFound)?;
		let inst = entry
			.instances
			.iter_mut()
			.find(|i| i.id == target.instance_id)
			.ok_or(FsError::NotFound)?;
		inst.c2s.clear();
		inst.s2c.clear();
		inst.client_open = false;
		inst.state = PipeInstanceState::Disconnected;
		Ok(())
	}

	/// Client-side `NtCreateFile` on `\Device\NamedPipe\<name>`.
	pub fn open_pipe(&mut self, name: &str) -> Result<PipeHandle, FsError> {
		let (key, _) = normalize_pipe_name(name)?;
		let entry = self.pipes.get_mut(&key).ok_or(FsError::NotFound)?;
		let inst = entry
			.instances
			.iter_mut()
			.find(|i| i.state == PipeInstanceState::Listening)
			.ok_or(FsError::PipeBusy)?;
		inst.state = PipeInstanceState::Connected;
		inst.client_open = true;
		inst.client_read_mode = match entry.pipe_type {
			PipeType::Byte => PipeReadMode::Byte,
			PipeType::Message => PipeReadMode::Byte,
		};
		let instance_id = inst.id;
		let handle = self.alloc_handle();
		self.handles.insert(
			handle,
			PipeHandleTarget {
				key,
				instance_id,
				end: PipeEnd::Client,
			},
		);
		Ok(handle)
	}

	/// Changes the read mode (`SetNamedPipeHandleState`) for a handle.
	pub fn set_read_mode(
		&mut self,
		handle: PipeHandle,
		mode: PipeReadMode,
	) -> Result<(), FsError> {
		let target = self.handles.get(&handle).cloned().ok_or(FsError::NotFound)?;
		let entry = self.pipes.get_mut(&target.key).ok_or(FsError::NotFound)?;
		if entry.pipe_type == PipeType::Byte && mode == PipeReadMode::Message {
			return Err(FsError::InvalidParameter);
		}
		let inst = entry
			.instances
			.iter_mut()
			.find(|i| i.id == target.instance_id)
			.ok_or(FsError::NotFound)?;
		match target.end {
			PipeEnd::Server => inst.server_read_mode = mode,
			PipeEnd::Client => inst.client_read_mode = mode,
		}
		Ok(())
	}

	/// Writes bytes (or a discrete message in message mode) to a connected pipe.
	pub fn write(&mut self, handle: PipeHandle, data: &[u8]) -> Result<usize, FsError> {
		let target = self.handles.get(&handle).cloned().ok_or(FsError::NotFound)?;
		let entry = self.pipes.get_mut(&target.key).ok_or(FsError::NotFound)?;
		let access = entry.access;
		let inst = entry
			.instances
			.iter_mut()
			.find(|i| i.id == target.instance_id)
			.ok_or(FsError::NotFound)?;

		match (target.end, access) {
			(PipeEnd::Server, PipeAccess::Inbound) => return Err(FsError::AccessDenied),
			(PipeEnd::Client, PipeAccess::Outbound) => return Err(FsError::AccessDenied),
			_ => {}
		}

		match inst.state {
			PipeInstanceState::Connected => {}
			PipeInstanceState::Listening => return Err(FsError::PipeNotConnected),
			PipeInstanceState::Disconnected => return Err(FsError::PipeDisconnected),
			PipeInstanceState::Closing => return Err(FsError::PipeClosing),
		}

		let buf = match target.end {
			PipeEnd::Server => {
				if !inst.client_open {
					return Err(FsError::PipeDisconnected);
				}
				&mut inst.s2c
			}
			PipeEnd::Client => {
				if !inst.server_open {
					return Err(FsError::PipeDisconnected);
				}
				&mut inst.c2s
			}
		};
		buf.write(data);
		Ok(data.len())
	}

	/// Reads up to `max_len` bytes from a pipe instance.
	pub fn read(&mut self, handle: PipeHandle, max_len: usize) -> Result<PipeReadResult, FsError> {
		let target = self.handles.get(&handle).cloned().ok_or(FsError::NotFound)?;
		let entry = self.pipes.get_mut(&target.key).ok_or(FsError::NotFound)?;
		let access = entry.access;
		let inst = entry
			.instances
			.iter_mut()
			.find(|i| i.id == target.instance_id)
			.ok_or(FsError::NotFound)?;

		match (target.end, access) {
			(PipeEnd::Server, PipeAccess::Outbound) => return Err(FsError::AccessDenied),
			(PipeEnd::Client, PipeAccess::Inbound) => return Err(FsError::AccessDenied),
			_ => {}
		}

		if inst.state == PipeInstanceState::Listening {
			return Err(FsError::PipeNotConnected);
		}
		if inst.state == PipeInstanceState::Disconnected {
			return Err(FsError::PipeDisconnected);
		}

		let (buf, mode, peer_open) = match target.end {
			PipeEnd::Server => (&mut inst.c2s, inst.server_read_mode, inst.client_open),
			PipeEnd::Client => (&mut inst.s2c, inst.client_read_mode, inst.server_open),
		};

		if buf.is_empty() {
			if !peer_open || inst.state == PipeInstanceState::Closing {
				return Err(FsError::PipeDisconnected);
			}
			return Err(FsError::PipeEmpty);
		}
		Ok(buf.read(max_len, mode))
	}

	/// Non-destructive `FSCTL_PIPE_PEEK` (`PeekNamedPipe`).
	pub fn peek_named_pipe(
		&self,
		handle: PipeHandle,
		max_len: usize,
	) -> Result<PeekResult, FsError> {
		let target = self.handles.get(&handle).ok_or(FsError::NotFound)?;
		let entry = self.pipes.get(&target.key).ok_or(FsError::NotFound)?;
		let inst = entry
			.instances
			.iter()
			.find(|i| i.id == target.instance_id)
			.ok_or(FsError::NotFound)?;

		if inst.state == PipeInstanceState::Listening {
			return Err(FsError::PipeNotConnected);
		}
		if inst.state == PipeInstanceState::Disconnected {
			return Err(FsError::PipeDisconnected);
		}

		let buf = match target.end {
			PipeEnd::Server => &inst.c2s,
			PipeEnd::Client => &inst.s2c,
		};
		Ok(buf.peek(max_len))
	}

	/// Atomic message-mode `FSCTL_PIPE_TRANSCEIVE` (`TransactNamedPipe`):
	/// writes `write_data` and reads the queued reply message.
	pub fn transact_named_pipe(
		&mut self,
		handle: PipeHandle,
		write_data: &[u8],
		max_read: usize,
	) -> Result<PipeReadResult, FsError> {
		let target = self.handles.get(&handle).cloned().ok_or(FsError::NotFound)?;
		let entry = self.pipes.get(&target.key).ok_or(FsError::NotFound)?;
		if entry.pipe_type != PipeType::Message {
			return Err(FsError::InvalidParameter);
		}
		let inst = entry
			.instances
			.iter()
			.find(|i| i.id == target.instance_id)
			.ok_or(FsError::NotFound)?;
		let read_mode = match target.end {
			PipeEnd::Server => inst.server_read_mode,
			PipeEnd::Client => inst.client_read_mode,
		};
		if read_mode != PipeReadMode::Message {
			return Err(FsError::InvalidParameter);
		}

		self.write(handle, write_data)?;
		self.read(handle, max_read)
	}

	/// Closes a server or client handle. Reclaims the instance and pipe when empty.
	pub fn close_handle(&mut self, handle: PipeHandle) -> Result<(), FsError> {
		let target = self.handles.remove(&handle).ok_or(FsError::NotFound)?;
		let remove_pipe = if let Some(entry) = self.pipes.get_mut(&target.key) {
			if let Some(pos) = entry.instances.iter().position(|i| i.id == target.instance_id) {
				let inst = &mut entry.instances[pos];
				match target.end {
					PipeEnd::Server => inst.server_open = false,
					PipeEnd::Client => inst.client_open = false,
				}
				if !inst.server_open && !inst.client_open {
					entry.instances.remove(pos);
				} else {
					inst.state = PipeInstanceState::Closing;
				}
			}
			entry.instances.is_empty()
		} else {
			false
		};
		if remove_pipe {
			self.pipes.remove(&target.key);
		}
		Ok(())
	}

	/// Queries metadata for a named pipe.
	pub fn query_pipe_info(&self, name: &str) -> Result<PipeInfo, FsError> {
		let (key, _) = normalize_pipe_name(name)?;
		let entry = self.pipes.get(&key).ok_or(FsError::NotFound)?;
		Ok(PipeInfo {
			name: entry.display_name.clone(),
			pipe_type: entry.pipe_type,
			access: entry.access,
			max_instances: entry.max_instances,
			current_instances: entry.instances.len() as u32,
			in_buffer_size: entry.in_buffer_size,
			out_buffer_size: entry.out_buffer_size,
		})
	}
}

/// Opaque handle to a server-side mailslot.
pub type MailslotHandle = u64;

/// Metadata returned by `MsfsDriver::get_mailslot_info`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MailslotInfo {
	/// Maximum allowed message size in bytes (0 means unlimited).
	pub max_message_size: usize,
	/// Size in bytes of the next queued message, or `None` if empty.
	pub next_size: Option<usize>,
	/// Number of messages currently queued.
	pub message_count: usize,
	/// Read timeout in milliseconds (`u32::MAX` for infinite).
	pub read_timeout_ms: u32,
}

#[derive(Debug, Clone)]
struct MailslotEntry {
	handle: MailslotHandle,
	max_message_size: usize,
	read_timeout_ms: u32,
	messages: VecDeque<Vec<u8>>,
}

fn normalize_mailslot_name(name: &str) -> Result<String, FsError> {
	let trimmed = name.trim();
	if trimmed.is_empty() {
		return Err(FsError::InvalidName);
	}
	let stripped = strip_ascii_prefix(trimmed, "\\\\.\\mailslot\\")
		.or_else(|| strip_ascii_prefix(trimmed, "\\\\*\\mailslot\\"))
		.or_else(|| strip_ascii_prefix(trimmed, "\\Device\\Mailslot\\"))
		.or_else(|| strip_ascii_prefix(trimmed, "//./mailslot/"))
		.unwrap_or(trimmed);
	let stripped = stripped.trim_start_matches(['\\', '/']);
	if stripped.is_empty() {
		return Err(FsError::InvalidName);
	}
	Ok(stripped.chars().map(|c| c.to_ascii_uppercase()).collect())
}

/// NT Mailslot Filesystem Driver (`msfs.sys`).
#[derive(Debug, Default)]
pub struct MsfsDriver {
	slots: BTreeMap<String, MailslotEntry>,
	handle_to_key: BTreeMap<MailslotHandle, String>,
	next_handle: u64,
}

impl MsfsDriver {
	pub fn new() -> Self {
		Self {
			slots: BTreeMap::new(),
			handle_to_key: BTreeMap::new(),
			next_handle: 1,
		}
	}

	/// Creates a unidirectional server mailslot (`NtCreateMailslotFile`).
	/// `max_message_size == 0` permits messages of any size.
	pub fn create_mailslot(
		&mut self,
		name: &str,
		max_message_size: usize,
		read_timeout_ms: u32,
	) -> Result<MailslotHandle, FsError> {
		let key = normalize_mailslot_name(name)?;
		if self.slots.contains_key(&key) {
			return Err(FsError::AlreadyExists);
		}
		let handle = self.next_handle;
		self.next_handle += 1;
		self.slots.insert(
			key.clone(),
			MailslotEntry {
				handle,
				max_message_size,
				read_timeout_ms,
				messages: VecDeque::new(),
			},
		);
		self.handle_to_key.insert(handle, key);
		Ok(handle)
	}

	/// Writes a datagram to a mailslot by name. If `name` starts with `*`
	/// (for example `*\alerts` or `\\*\mailslot\alerts`), broadcasts to all
	/// matching slots; otherwise delivers to the exact normalized slot.
	pub fn write_mailslot(&mut self, name: &str, data: &[u8]) -> Result<usize, FsError> {
		let is_wildcard = name.trim().starts_with("\\\\*\\") || name.trim().starts_with("*\\");
		let key = normalize_mailslot_name(name)?;
		if is_wildcard {
			let mut delivered = 0usize;
			for (slot_key, entry) in self.slots.iter_mut() {
				if slot_key == &key || slot_key.ends_with(&key) {
					if entry.max_message_size > 0 && data.len() > entry.max_message_size {
						return Err(FsError::MessageTooLarge);
					}
					entry.messages.push_back(data.to_vec());
					delivered += 1;
				}
			}
			if delivered == 0 {
				return Err(FsError::NotFound);
			}
			return Ok(data.len());
		}

		let entry = self.slots.get_mut(&key).ok_or(FsError::NotFound)?;
		if entry.max_message_size > 0 && data.len() > entry.max_message_size {
			return Err(FsError::MessageTooLarge);
		}
		entry.messages.push_back(data.to_vec());
		Ok(data.len())
	}

	/// Reads the next datagram from a mailslot handle.
	/// Returns `Err(FsError::BufferTooSmall)` without consuming the message if
	/// `max_len` is smaller than the next datagram.
	pub fn read_mailslot(
		&mut self,
		handle: MailslotHandle,
		max_len: usize,
	) -> Result<Vec<u8>, FsError> {
		let key = self
			.handle_to_key
			.get(&handle)
			.cloned()
			.ok_or(FsError::NotFound)?;
		let entry = self.slots.get_mut(&key).ok_or(FsError::NotFound)?;
		let Some(front) = entry.messages.front() else {
			return Err(FsError::EndOfFile);
		};
		if max_len < front.len() {
			return Err(FsError::BufferTooSmall);
		}
		Ok(entry.messages.pop_front().unwrap_or_default())
	}

	/// Queries current queue depth, next message size, and limits (`GetMailslotInfo`).
	pub fn get_mailslot_info(&self, handle: MailslotHandle) -> Result<MailslotInfo, FsError> {
		let key = self.handle_to_key.get(&handle).ok_or(FsError::NotFound)?;
		let entry = self.slots.get(key).ok_or(FsError::NotFound)?;
		Ok(MailslotInfo {
			max_message_size: entry.max_message_size,
			next_size: entry.messages.front().map(Vec::len),
			message_count: entry.messages.len(),
			read_timeout_ms: entry.read_timeout_ms,
		})
	}

	/// Closes and removes a mailslot handle.
	pub fn close_mailslot(&mut self, handle: MailslotHandle) -> Result<(), FsError> {
		let key = self
			.handle_to_key
			.remove(&handle)
			.ok_or(FsError::NotFound)?;
		if let Some(entry) = self.slots.get(&key) {
			if entry.handle == handle {
				self.slots.remove(&key);
			}
		}
		Ok(())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn npfs_byte_stream_duplex_and_peek() {
		let mut npfs = NpfsDriver::new();
		let srv = npfs
			.create_named_pipe(r"\\.\pipe\TestByte", PipeConfig::default())
			.unwrap();
		let cli = npfs.open_pipe(r"\Device\NamedPipe\testbyte").unwrap();

		assert_eq!(npfs.write(cli, b"hello ").unwrap(), 6);
		assert_eq!(npfs.write(cli, b"world").unwrap(), 5);

		let peek = npfs.peek_named_pipe(srv, 5).unwrap();
		assert_eq!(peek.data, b"hello");
		assert_eq!(peek.total_bytes_avail, 11);
		assert_eq!(peek.bytes_left_this_message, 0);

		let r1 = npfs.read(srv, 4).unwrap();
		assert_eq!(r1.data, b"hell");
		assert!(!r1.more_data);

		let r2 = npfs.read(srv, 32).unwrap();
		assert_eq!(r2.data, b"o world");

		assert_eq!(npfs.write(srv, b"ack").unwrap(), 3);
		assert_eq!(npfs.read(cli, 16).unwrap().data, b"ack");

		npfs.disconnect_named_pipe(srv).unwrap();
		assert_eq!(npfs.read(cli, 8), Err(FsError::PipeDisconnected));
		assert_eq!(
			npfs.connect_named_pipe(srv).unwrap(),
			PipeInstanceState::Listening
		);
	}

	#[test]
	fn npfs_message_mode_truncation_and_transact() {
		let mut npfs = NpfsDriver::new();
		let cfg = PipeConfig {
			pipe_type: PipeType::Message,
			read_mode: PipeReadMode::Message,
			access: PipeAccess::Duplex,
			max_instances: 2,
			in_buffer_size: 1024,
			out_buffer_size: 1024,
		};
		let srv = npfs.create_named_pipe("RpcPipe", cfg).unwrap();
		let cli = npfs.open_pipe("rpcpipe").unwrap();
		npfs.set_read_mode(cli, PipeReadMode::Message).unwrap();

		npfs.write(cli, b"0123456789").unwrap();
		let peek = npfs.peek_named_pipe(srv, 4).unwrap();
		assert_eq!(peek.data, b"0123");
		assert_eq!(peek.total_bytes_avail, 10);
		assert_eq!(peek.bytes_left_this_message, 6);

		let part1 = npfs.read(srv, 4).unwrap();
		assert_eq!(part1.data, b"0123");
		assert!(part1.more_data);

		let part2 = npfs.read(srv, 16).unwrap();
		assert_eq!(part2.data, b"456789");
		assert!(!part2.more_data);

		// Pre-stage server reply, then run transact_named_pipe from client.
		npfs.write(srv, b"PONG").unwrap();
		let tx = npfs.transact_named_pipe(cli, b"PING", 32).unwrap();
		assert_eq!(tx.data, b"PONG");
		assert!(!tx.more_data);
		assert_eq!(npfs.read(srv, 32).unwrap().data, b"PING");
	}

	#[test]
	fn npfs_max_instances_and_busy() {
		let mut npfs = NpfsDriver::new();
		let cfg = PipeConfig {
			max_instances: 2,
			..PipeConfig::default()
		};
		let s1 = npfs.create_named_pipe("Limited", cfg).unwrap();
		let s2 = npfs.create_named_pipe("LIMITED", cfg).unwrap();
		assert_eq!(
			npfs.create_named_pipe("limited", cfg),
			Err(FsError::NoMoreInstances)
		);

		let c1 = npfs.open_pipe("limited").unwrap();
		let c2 = npfs.open_pipe("limited").unwrap();
		assert_eq!(npfs.open_pipe("limited"), Err(FsError::PipeBusy));

		let info = npfs.query_pipe_info("limited").unwrap();
		assert_eq!(info.max_instances, 2);
		assert_eq!(info.current_instances, 2);

		npfs.close_handle(c1).unwrap();
		npfs.close_handle(s1).unwrap();
		npfs.close_handle(c2).unwrap();
		npfs.close_handle(s2).unwrap();
		assert_eq!(npfs.query_pipe_info("limited"), Err(FsError::NotFound));
	}

	#[test]
	fn msfs_mailslot_fifo_limits_and_broadcast() {
		let mut msfs = MsfsDriver::new();
		let h1 = msfs
			.create_mailslot(r"\\.\mailslot\cluster\alerts", 16, 5000)
			.unwrap();
		let h2 = msfs
			.create_mailslot(r"\Device\Mailslot\node2\alerts", 16, 5000)
			.unwrap();

		assert_eq!(
			msfs.create_mailslot("cluster\\alerts", 16, 0),
			Err(FsError::AlreadyExists)
		);

		// Oversized message rejected.
		assert_eq!(
			msfs.write_mailslot("cluster\\alerts", &[0xAA; 17]),
			Err(FsError::MessageTooLarge)
		);

		// Wildcard broadcast delivers to both slots ending in "ALERTS".
		msfs.write_mailslot(r"\\*\mailslot\alerts", b"reboot").unwrap();
		msfs.write_mailslot("cluster\\alerts", b"ok").unwrap();

		let info = msfs.get_mailslot_info(h1).unwrap();
		assert_eq!(info.max_message_size, 16);
		assert_eq!(info.next_size, Some(6));
		assert_eq!(info.message_count, 2);
		assert_eq!(info.read_timeout_ms, 5000);

		// Buffer too small leaves message intact.
		assert_eq!(msfs.read_mailslot(h1, 3), Err(FsError::BufferTooSmall));
		assert_eq!(msfs.read_mailslot(h1, 16).unwrap(), b"reboot");
		assert_eq!(msfs.read_mailslot(h1, 16).unwrap(), b"ok");
		assert_eq!(msfs.read_mailslot(h1, 16), Err(FsError::EndOfFile));

		// Second slot also received the broadcast.
		assert_eq!(msfs.read_mailslot(h2, 16).unwrap(), b"reboot");

		msfs.close_mailslot(h1).unwrap();
		msfs.close_mailslot(h2).unwrap();
		assert_eq!(msfs.get_mailslot_info(h1), Err(FsError::NotFound));
	}
}
