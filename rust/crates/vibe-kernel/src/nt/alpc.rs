//! NT LPC/ALPC Inter-Process Message Bus.
//! Registers and resolves named ports such as `\SmApiPort`, `\Windows\ApiPort`,
//! `\LsaAuthenticationPort`, and `\RPC Control\*` through `NtObjectManager`.

use alloc::boxed::Box;
use alloc::collections::{BTreeMap, BTreeSet, VecDeque};
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use super::object_manager::{
	normalize_nt_path, AlpcPortBody, NtHandle, NtObjectBody, NtObjectManager, NtObjectType,
	MAX_SYMLINK_DEPTH, OBJ_CASE_INSENSITIVE, OBJ_PERMANENT,
};
use super::status::*;

pub const PORT_SM_API: &str = "\\SmApiPort";
pub const PORT_WINDOWS_API: &str = "\\Windows\\ApiPort";
pub const PORT_LSA_AUTH: &str = "\\LsaAuthenticationPort";
pub const PORT_RPC_EPMAPPER: &str = "\\RPC Control\\epmapper";
pub const PORT_RPC_LRPC: &str = "\\RPC Control\\OLE";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LpcMessageType {
	Request,
	Reply,
	Datagram,
	ConnectionRequest,
	PortClosed,
	ClientDied,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpcMessage {
	pub message_id: u64,
	pub msg_type: LpcMessageType,
	pub client_pid: u32,
	pub client_tid: u32,
	pub opcode: u32,
	pub payload: Vec<u8>,
	pub port_name: String,
	pub connection_id: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpcReply {
	pub message_id: u64,
	pub status: u32,
	pub opcode: u32,
	pub payload: Vec<u8>,
	pub server_pid: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AlpcHandlerContext {
	pub connection_id: u64,
	pub server_pid: u32,
	pub client_pid: u32,
	pub client_tid: u32,
}

pub type AlpcPortHandler = Box<dyn FnMut(&AlpcMessage, AlpcHandlerContext) -> (u32, Vec<u8>)>;
pub type AlpcAcceptCallback = Box<dyn FnMut(u32, u32, &[u8]) -> bool>;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpcCreatePortResult {
	pub status: u32,
	pub port_handle: NtHandle,
	pub port_name: String,
	pub server_pid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpcConnectPortResult {
	pub status: u32,
	pub port_handle: NtHandle,
	pub connection_id: u64,
	pub server_pid: u32,
	pub port_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AlpcPortStats {
	pub port_name: String,
	pub server_pid: u32,
	pub open: bool,
	pub active_connections: usize,
	pub total_connections: u64,
	pub requests_handled: u64,
	pub datagrams_received: u64,
}

struct ServerPortRecord {
	port_name: String,
	server_pid: u32,
	server_handle: NtHandle,
	max_message_length: usize,
	open: bool,
	handler: AlpcPortHandler,
	accept_connection: Option<AlpcAcceptCallback>,
	connections: BTreeSet<u64>,
	total_connections: u64,
	requests_handled: u64,
	datagrams_received: u64,
}

struct ConnectionRecord {
	client_pid: u32,
	client_tid: u32,
	client_handle: NtHandle,
	server_port_id: u64,
	connected: bool,
}

pub struct AlpcBus {
	next_server_port_id: u64,
	next_connection_id: u64,
	next_message_id: u64,
	server_ports: BTreeMap<u64, ServerPortRecord>,
	server_port_by_path: BTreeMap<String, u64>,
	connections: BTreeMap<u64, ConnectionRecord>,
	connection_by_handle: BTreeMap<(u32, NtHandle), u64>,
}

impl Default for AlpcBus {
	fn default() -> Self {
		Self::new()
	}
}

impl AlpcBus {
	pub fn new() -> Self {
		Self {
			next_server_port_id: 1,
			next_connection_id: 1,
			next_message_id: 1,
			server_ports: BTreeMap::new(),
			server_port_by_path: BTreeMap::new(),
			connections: BTreeMap::new(),
			connection_by_handle: BTreeMap::new(),
		}
	}

	pub fn create_port(
		&mut self,
		om: &mut NtObjectManager,
		name: &str,
		server_pid: u32,
		max_message_length: usize,
		permanent: bool,
		handler: AlpcPortHandler,
		accept_connection: Option<AlpcAcceptCallback>,
	) -> AlpcCreatePortResult {
		let port_name = normalize_nt_path(name);
		let server_port_id = self.next_server_port_id;
		self.next_server_port_id += 1;

		let body = NtObjectBody::Port(AlpcPortBody {
			is_server: true,
			port_name: port_name.clone(),
			server_port_id,
			connection_id: None,
		});
		let attrs = OBJ_CASE_INSENSITIVE | if permanent { OBJ_PERMANENT } else { 0 };
		let created = om.create_object(
			NtObjectType::Port,
			Some(&port_name),
			body,
			server_pid,
			0x001f_0001,
			attrs,
			permanent,
			false,
		);
		if created.status != STATUS_SUCCESS {
			return AlpcCreatePortResult {
				status: created.status,
				port_handle: 0,
				port_name,
				server_pid,
			};
		}

		let rec = ServerPortRecord {
			port_name: port_name.clone(),
			server_pid,
			server_handle: created.handle,
			max_message_length: max_message_length.max(256),
			open: true,
			handler,
			accept_connection,
			connections: BTreeSet::new(),
			total_connections: 0,
			requests_handled: 0,
			datagrams_received: 0,
		};
		self.server_port_by_path
			.insert(port_name.to_ascii_lowercase(), server_port_id);
		self.server_ports.insert(server_port_id, rec);

		AlpcCreatePortResult {
			status: STATUS_SUCCESS,
			port_handle: created.handle,
			port_name,
			server_pid,
		}
	}

	pub fn connect_port(
		&mut self,
		om: &mut NtObjectManager,
		name: &str,
		client_pid: u32,
		client_tid: u32,
		connect_data: &[u8],
	) -> AlpcConnectPortResult {
		let resolved = om.resolve_path(name, true, MAX_SYMLINK_DEPTH);
		if resolved.status != STATUS_SUCCESS || !resolved.remaining_path.is_empty() {
			return AlpcConnectPortResult {
				status: if resolved.status == STATUS_SUCCESS {
					STATUS_OBJECT_NAME_NOT_FOUND
				} else {
					resolved.status
				},
				port_handle: 0,
				connection_id: 0,
				server_pid: 0,
				port_name: normalize_nt_path(name),
			};
		}
		let oid = resolved.object_id.unwrap();
		let Some(obj) = om.get_object(oid) else {
			return AlpcConnectPortResult {
				status: STATUS_OBJECT_NAME_NOT_FOUND,
				port_handle: 0,
				connection_id: 0,
				server_pid: 0,
				port_name: resolved.resolved_path,
			};
		};
		let NtObjectBody::Port(port_body) = &obj.body else {
			return AlpcConnectPortResult {
				status: STATUS_OBJECT_TYPE_MISMATCH,
				port_handle: 0,
				connection_id: 0,
				server_pid: 0,
				port_name: resolved.resolved_path,
			};
		};
		if !port_body.is_server {
			return AlpcConnectPortResult {
				status: STATUS_INVALID_PORT_HANDLE,
				port_handle: 0,
				connection_id: 0,
				server_pid: 0,
				port_name: port_body.port_name.clone(),
			};
		}
		let server_port_id = port_body.server_port_id;
		let Some(server) = self.server_ports.get_mut(&server_port_id) else {
			return AlpcConnectPortResult {
				status: STATUS_PORT_DISCONNECTED,
				port_handle: 0,
				connection_id: 0,
				server_pid: 0,
				port_name: resolved.resolved_path,
			};
		};
		if !server.open {
			return AlpcConnectPortResult {
				status: STATUS_PORT_DISCONNECTED,
				port_handle: 0,
				connection_id: 0,
				server_pid: server.server_pid,
				port_name: server.port_name.clone(),
			};
		}
		if let Some(accept) = server.accept_connection.as_mut()
			&& !accept(client_pid, client_tid, connect_data)
		{
			return AlpcConnectPortResult {
				status: STATUS_PORT_CONNECTION_REFUSED,
				port_handle: 0,
				connection_id: 0,
				server_pid: server.server_pid,
				port_name: server.port_name.clone(),
			};
		}

		let connection_id = self.next_connection_id;
		self.next_connection_id += 1;
		let server_pid = server.server_pid;
		let port_name = server.port_name.clone();

		let client_obj = om.create_object(
			NtObjectType::Port,
			None,
			NtObjectBody::Port(AlpcPortBody {
				is_server: false,
				port_name: port_name.clone(),
				server_port_id,
				connection_id: Some(connection_id),
			}),
			client_pid,
			0x001f_0001,
			0,
			false,
			false,
		);
		if client_obj.status != STATUS_SUCCESS {
			return AlpcConnectPortResult {
				status: client_obj.status,
				port_handle: 0,
				connection_id: 0,
				server_pid,
				port_name,
			};
		}

		server.connections.insert(connection_id);
		server.total_connections += 1;
		self.connections.insert(
			connection_id,
			ConnectionRecord {
				client_pid,
				client_tid,
				client_handle: client_obj.handle,
				server_port_id,
				connected: true,
			},
		);
		self.connection_by_handle
			.insert((client_pid, client_obj.handle), connection_id);

		AlpcConnectPortResult {
			status: STATUS_SUCCESS,
			port_handle: client_obj.handle,
			connection_id,
			server_pid,
			port_name,
		}
	}

	pub fn send_wait_receive(
		&mut self,
		client_pid: u32,
		client_handle: NtHandle,
		opcode: u32,
		payload: Vec<u8>,
	) -> AlpcReply {
		let Some(&conn_id) = self.connection_by_handle.get(&(client_pid, client_handle)) else {
			return AlpcReply {
				message_id: 0,
				status: STATUS_INVALID_PORT_HANDLE,
				opcode,
				payload: Vec::new(),
				server_pid: 0,
			};
		};
		let (server_port_id, client_tid, connected) = match self.connections.get(&conn_id) {
			Some(c) => (c.server_port_id, c.client_tid, c.connected),
			None => {
				return AlpcReply {
					message_id: 0,
					status: STATUS_PORT_DISCONNECTED,
					opcode,
					payload: Vec::new(),
					server_pid: 0,
				};
			}
		};
		if !connected {
			return AlpcReply {
				message_id: 0,
				status: STATUS_PORT_DISCONNECTED,
				opcode,
				payload: Vec::new(),
				server_pid: 0,
			};
		}
		let Some(server) = self.server_ports.get_mut(&server_port_id) else {
			return AlpcReply {
				message_id: 0,
				status: STATUS_PORT_DISCONNECTED,
				opcode,
				payload: Vec::new(),
				server_pid: 0,
			};
		};
		if !server.open {
			return AlpcReply {
				message_id: 0,
				status: STATUS_PORT_DISCONNECTED,
				opcode,
				payload: Vec::new(),
				server_pid: server.server_pid,
			};
		}
		if payload.len() > server.max_message_length {
			return AlpcReply {
				message_id: 0,
				status: STATUS_BUFFER_OVERFLOW,
				opcode,
				payload: Vec::new(),
				server_pid: server.server_pid,
			};
		}

		let message_id = self.next_message_id;
		self.next_message_id += 1;
		let msg = AlpcMessage {
			message_id,
			msg_type: LpcMessageType::Request,
			client_pid,
			client_tid,
			opcode,
			payload,
			port_name: server.port_name.clone(),
			connection_id: conn_id,
		};
		let ctx = AlpcHandlerContext {
			connection_id: conn_id,
			server_pid: server.server_pid,
			client_pid,
			client_tid,
		};
		server.requests_handled += 1;
		let (status, reply_payload) = (server.handler)(&msg, ctx);
		AlpcReply {
			message_id,
			status,
			opcode,
			payload: reply_payload,
			server_pid: server.server_pid,
		}
	}

	pub fn send_datagram(
		&mut self,
		client_pid: u32,
		client_handle: NtHandle,
		opcode: u32,
		payload: Vec<u8>,
	) -> (u32, u64) {
		let Some(&conn_id) = self.connection_by_handle.get(&(client_pid, client_handle)) else {
			return (STATUS_INVALID_PORT_HANDLE, 0);
		};
		let Some(conn) = self.connections.get(&conn_id) else {
			return (STATUS_PORT_DISCONNECTED, 0);
		};
		if !conn.connected {
			return (STATUS_PORT_DISCONNECTED, 0);
		}
		let server_port_id = conn.server_port_id;
		let client_tid = conn.client_tid;
		let Some(server) = self.server_ports.get_mut(&server_port_id) else {
			return (STATUS_PORT_DISCONNECTED, 0);
		};
		if !server.open {
			return (STATUS_PORT_DISCONNECTED, 0);
		}
		let message_id = self.next_message_id;
		self.next_message_id += 1;
		let msg = AlpcMessage {
			message_id,
			msg_type: LpcMessageType::Datagram,
			client_pid,
			client_tid,
			opcode,
			payload,
			port_name: server.port_name.clone(),
			connection_id: conn_id,
		};
		let ctx = AlpcHandlerContext {
			connection_id: conn_id,
			server_pid: server.server_pid,
			client_pid,
			client_tid,
		};
		server.datagrams_received += 1;
		let _ = (server.handler)(&msg, ctx);
		(STATUS_SUCCESS, message_id)
	}

	pub fn disconnect_port(
		&mut self,
		om: &mut NtObjectManager,
		client_pid: u32,
		client_handle: NtHandle,
	) -> u32 {
		let Some(conn_id) = self.connection_by_handle.remove(&(client_pid, client_handle)) else {
			return STATUS_INVALID_PORT_HANDLE;
		};
		if let Some(mut conn) = self.connections.remove(&conn_id) {
			conn.connected = false;
			if let Some(server) = self.server_ports.get_mut(&conn.server_port_id) {
				server.connections.remove(&conn_id);
			}
			let _ = om.close_handle(conn.client_pid, conn.client_handle);
		}
		STATUS_SUCCESS
	}

	pub fn close_server_port(&mut self, om: &mut NtObjectManager, name: &str) -> u32 {
		let key = normalize_nt_path(name).to_ascii_lowercase();
		let Some(server_id) = self.server_port_by_path.remove(&key) else {
			return STATUS_OBJECT_NAME_NOT_FOUND;
		};
		let Some(server) = self.server_ports.get_mut(&server_id) else {
			return STATUS_OBJECT_NAME_NOT_FOUND;
		};
		server.open = false;
		let active: Vec<u64> = server.connections.iter().copied().collect();
		server.connections.clear();
		for cid in active {
			if let Some(conn) = self.connections.get_mut(&cid) {
				conn.connected = false;
			}
		}
		let _ = om.close_handle(server.server_pid, server.server_handle);
		STATUS_SUCCESS
	}

	pub fn get_port_stats(&self, name: &str) -> Option<AlpcPortStats> {
		let key = normalize_nt_path(name).to_ascii_lowercase();
		let &id = self.server_port_by_path.get(&key)?;
		let s = self.server_ports.get(&id)?;
		Some(AlpcPortStats {
			port_name: s.port_name.clone(),
			server_pid: s.server_pid,
			open: s.open,
			active_connections: s.connections.len(),
			total_connections: s.total_connections,
			requests_handled: s.requests_handled,
			datagrams_received: s.datagrams_received,
		})
	}

	pub fn list_ports(&self) -> Vec<String> {
		self.server_ports
			.values()
			.filter(|p| p.open)
			.map(|p| p.port_name.clone())
			.collect()
	}
}

// ============================================================================
// Queued NT ALPC Port Manager (PORT_MESSAGE, Section Views, Accept/SendWaitReceive)
// ============================================================================

/// NT 64-bit `PORT_MESSAGE` fixed header size in bytes (40 bytes).
pub const PORT_MESSAGE_HEADER_SIZE_64: usize = 40;
/// NT 32-bit `PORT_MESSAGE` fixed header size in bytes (24 bytes).
pub const PORT_MESSAGE_HEADER_SIZE_32: usize = 24;
/// Message exceeds the port's configured maximum message length.
pub const STATUS_PORT_MESSAGE_TOO_LONG: u32 = 0xC000_002F;

pub const LPC_REQUEST: u16 = 1;
pub const LPC_REPLY: u16 = 2;
pub const LPC_DATAGRAM: u16 = 3;
pub const LPC_LOST_REPLY: u16 = 4;
pub const LPC_PORT_CLOSED: u16 = 5;
pub const LPC_CLIENT_DIED: u16 = 6;
pub const LPC_EXCEPTION: u16 = 7;
pub const LPC_DEBUG_EVENT: u16 = 8;
pub const LPC_ERROR_EVENT: u16 = 9;
pub const LPC_CONNECTION_REQUEST: u16 = 10;

pub const ALPC_MSGFLG_REPLY_MESSAGE: u32 = 0x0000_0001;
pub const ALPC_MSGFLG_LPC_MODE: u32 = 0x0000_0002;
pub const ALPC_MSGFLG_RELEASE_MESSAGE: u32 = 0x0001_0000;
pub const ALPC_MSGFLG_SYNC_REQUEST: u32 = 0x0002_0000;

/// Exact NT `PORT_MESSAGE` frame (header + inline payload).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PortMessage {
	pub msg_type: u16,
	pub data_info_offset: u16,
	pub client_pid: u64,
	pub client_tid: u64,
	pub message_id: u32,
	pub callback_id: u32,
	pub payload: Vec<u8>,
}

impl PortMessage {
	pub fn new(msg_type: u16, client_pid: u64, client_tid: u64, payload: Vec<u8>) -> Self {
		Self {
			msg_type,
			data_info_offset: 0,
			client_pid,
			client_tid,
			message_id: 0,
			callback_id: 0,
			payload,
		}
	}

	pub fn data_length(&self) -> u16 {
		self.payload.len() as u16
	}

	pub fn total_length_64(&self) -> u16 {
		(PORT_MESSAGE_HEADER_SIZE_64 + self.payload.len()) as u16
	}

	/// Serializes into a 64-bit Windows `PORT_MESSAGE` byte buffer.
	pub fn to_bytes_64(&self) -> Vec<u8> {
		let total = PORT_MESSAGE_HEADER_SIZE_64 + self.payload.len();
		let mut buf = vec![0u8; total];
		buf[0..2].copy_from_slice(&self.data_length().to_le_bytes());
		buf[2..4].copy_from_slice(&(total as u16).to_le_bytes());
		buf[4..6].copy_from_slice(&self.msg_type.to_le_bytes());
		buf[6..8].copy_from_slice(&self.data_info_offset.to_le_bytes());
		buf[8..16].copy_from_slice(&self.client_pid.to_le_bytes());
		buf[16..24].copy_from_slice(&self.client_tid.to_le_bytes());
		buf[24..28].copy_from_slice(&self.message_id.to_le_bytes());
		buf[28..32].copy_from_slice(&0u32.to_le_bytes());
		buf[32..36].copy_from_slice(&self.callback_id.to_le_bytes());
		buf[36..40].copy_from_slice(&0u32.to_le_bytes());
		buf[PORT_MESSAGE_HEADER_SIZE_64..].copy_from_slice(&self.payload);
		buf
	}

	/// Parses a 64-bit Windows `PORT_MESSAGE` byte buffer.
	pub fn from_bytes_64(bytes: &[u8]) -> Option<Self> {
		if bytes.len() < PORT_MESSAGE_HEADER_SIZE_64 {
			return None;
		}
		let data_len = u16::from_le_bytes([bytes[0], bytes[1]]) as usize;
		let total_len = u16::from_le_bytes([bytes[2], bytes[3]]) as usize;
		if total_len < PORT_MESSAGE_HEADER_SIZE_64
			|| total_len > bytes.len()
			|| PORT_MESSAGE_HEADER_SIZE_64 + data_len > total_len
		{
			return None;
		}
		let msg_type = u16::from_le_bytes([bytes[4], bytes[5]]);
		let data_info_offset = u16::from_le_bytes([bytes[6], bytes[7]]);
		let client_pid = u64::from_le_bytes(bytes[8..16].try_into().ok()?);
		let client_tid = u64::from_le_bytes(bytes[16..24].try_into().ok()?);
		let message_id = u32::from_le_bytes(bytes[24..28].try_into().ok()?);
		let callback_id = u32::from_le_bytes(bytes[32..36].try_into().ok()?);
		let payload = bytes[PORT_MESSAGE_HEADER_SIZE_64..PORT_MESSAGE_HEADER_SIZE_64 + data_len]
			.to_vec();
		Some(Self {
			msg_type,
			data_info_offset,
			client_pid,
			client_tid,
			message_id,
			callback_id,
			payload,
		})
	}
}

/// Port creation attributes (`ALPC_PORT_ATTRIBUTES`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AlpcPortAttributes {
	pub flags: u32,
	pub max_message_length: usize,
	pub max_section_size: usize,
	pub max_view_size: usize,
	pub max_total_section_size: usize,
}

impl Default for AlpcPortAttributes {
	fn default() -> Self {
		Self {
			flags: 0,
			max_message_length: 4096,
			max_section_size: 1024 * 1024,
			max_view_size: 256 * 1024,
			max_total_section_size: 4 * 1024 * 1024,
		}
	}
}

/// Shared section view attribute attached to an ALPC message (`ALPC_DATA_VIEW_ATTR`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AlpcDataViewAttr {
	pub flags: u32,
	pub section_handle: u64,
	pub view_base: u64,
	pub view_size: usize,
}

/// Optional attributes carried alongside an ALPC message (`ALPC_MESSAGE_ATTRIBUTES`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AlpcMessageAttributes {
	pub context_value: u64,
	pub data_view: Option<AlpcDataViewAttr>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum QueuedPortRole {
	ConnectionPort,
	ServerCommunication { peer_client_port: u64, connection_port: u64 },
	ClientCommunication { peer_server_port: Option<u64>, connection_port: u64 },
}

struct QueuedAlpcPort {
	port_name: Option<String>,
	owner_pid: u32,
	role: QueuedPortRole,
	attributes: AlpcPortAttributes,
	open: bool,
	queue: VecDeque<(PortMessage, Option<AlpcMessageAttributes>)>,
	context_value: u64,
}

struct PendingConnection {
	client_port_handle: u64,
	connection_port_handle: u64,
	client_pid: u32,
	client_tid: u32,
}

struct AlpcPortSection {
	data: Vec<u8>,
}

struct AlpcMappedView {
	section_handle: u64,
	owner_port: u64,
	offset: usize,
	size: usize,
}

/// Queue-based NT ALPC Port Manager supporting `NtAlpcCreatePort`, `NtAlpcConnectPort`,
/// `NtAlpcAcceptConnectPort`, `NtAlpcSendWaitReceivePort`, `PORT_MESSAGE` framing, and
/// shared ALPC section views for CSRSS/LSASS/DWM/Explorer IPC.
#[derive(Default)]
pub struct AlpcPortManager {
	next_port_handle: u64,
	next_message_id: u32,
	next_section_handle: u64,
	next_view_base: u64,
	ports: BTreeMap<u64, QueuedAlpcPort>,
	named_ports: BTreeMap<String, u64>,
	pending_connections: BTreeMap<u32, PendingConnection>,
	sections: BTreeMap<u64, AlpcPortSection>,
	views: BTreeMap<u64, AlpcMappedView>,
}

impl AlpcPortManager {
	pub fn new() -> Self {
		Self {
			next_port_handle: 0x100,
			next_message_id: 1,
			next_section_handle: 0x1000,
			next_view_base: 0x0000_7FF0_0000_0000,
			ports: BTreeMap::new(),
			named_ports: BTreeMap::new(),
			pending_connections: BTreeMap::new(),
			sections: BTreeMap::new(),
			views: BTreeMap::new(),
		}
	}

	fn alloc_port_handle(&mut self) -> u64 {
		let h = self.next_port_handle;
		self.next_port_handle += 4;
		h
	}

	fn alloc_message_id(&mut self) -> u32 {
		let id = self.next_message_id;
		self.next_message_id = self.next_message_id.wrapping_add(1).max(1);
		id
	}

	/// Creates a named or unnamed ALPC connection port (`NtAlpcCreatePort`).
	pub fn nt_alpc_create_port(
		&mut self,
		port_name: Option<&str>,
		server_pid: u32,
		attributes: AlpcPortAttributes,
	) -> Result<u64, u32> {
		let norm_name = port_name.map(normalize_nt_path);
		if let Some(ref name) = norm_name {
			let key = name.to_ascii_lowercase();
			if self.named_ports.contains_key(&key) {
				return Err(STATUS_OBJECT_NAME_COLLISION);
			}
			let handle = self.alloc_port_handle();
			self.named_ports.insert(key, handle);
			self.ports.insert(
				handle,
				QueuedAlpcPort {
					port_name: Some(name.clone()),
					owner_pid: server_pid,
					role: QueuedPortRole::ConnectionPort,
					attributes,
					open: true,
					queue: VecDeque::new(),
					context_value: 0,
				},
			);
			Ok(handle)
		} else {
			let handle = self.alloc_port_handle();
			self.ports.insert(
				handle,
				QueuedAlpcPort {
					port_name: None,
					owner_pid: server_pid,
					role: QueuedPortRole::ConnectionPort,
					attributes,
					open: true,
					queue: VecDeque::new(),
					context_value: 0,
				},
			);
			Ok(handle)
		}
	}

	/// Initiates a client connection to a named ALPC connection port (`NtAlpcConnectPort`).
	///
	/// Enqueues an `LPC_CONNECTION_REQUEST` `PortMessage` onto the server connection port
	/// and returns `(client_port_handle, connection_message_id)`.
	pub fn nt_alpc_connect_port(
		&mut self,
		port_name: &str,
		client_pid: u32,
		client_tid: u32,
		connect_payload: Vec<u8>,
		send_attr: Option<AlpcMessageAttributes>,
	) -> Result<(u64, u32), u32> {
		let key = normalize_nt_path(port_name).to_ascii_lowercase();
		let &conn_port_handle = self
			.named_ports
			.get(&key)
			.ok_or(STATUS_OBJECT_NAME_NOT_FOUND)?;
		let (max_len, open) = {
			let p = self
				.ports
				.get(&conn_port_handle)
				.ok_or(STATUS_INVALID_PORT_HANDLE)?;
			(p.attributes.max_message_length, p.open)
		};
		if !open {
			return Err(STATUS_PORT_DISCONNECTED);
		}
		if connect_payload.len() > max_len {
			return Err(STATUS_PORT_MESSAGE_TOO_LONG);
		}

		let client_handle = self.alloc_port_handle();
		let msg_id = self.alloc_message_id();

		self.ports.insert(
			client_handle,
			QueuedAlpcPort {
				port_name: None,
				owner_pid: client_pid,
				role: QueuedPortRole::ClientCommunication {
					peer_server_port: None,
					connection_port: conn_port_handle,
				},
				attributes: AlpcPortAttributes {
					max_message_length: max_len,
					..AlpcPortAttributes::default()
				},
				open: true,
				queue: VecDeque::new(),
				context_value: 0,
			},
		);

		self.pending_connections.insert(
			msg_id,
			PendingConnection {
				client_port_handle: client_handle,
				connection_port_handle: conn_port_handle,
				client_pid,
				client_tid,
			},
		);

		let mut req = PortMessage::new(
			LPC_CONNECTION_REQUEST,
			client_pid as u64,
			client_tid as u64,
			connect_payload,
		);
		req.message_id = msg_id;
		if let Some(conn_port) = self.ports.get_mut(&conn_port_handle) {
			conn_port.queue.push_back((req, send_attr));
		}

		Ok((client_handle, msg_id))
	}

	/// Accepts or rejects a pending `LPC_CONNECTION_REQUEST` (`NtAlpcAcceptConnectPort`).
	///
	/// When `accept == true`, creates a server communication port bound to the client port,
	/// enqueues the `LPC_REPLY` on the client port, and returns `Ok(Some(server_comm_port))`.
	/// When `accept == false`, closes the pending client port and returns `Ok(None)`.
	pub fn nt_alpc_accept_connect_port(
		&mut self,
		connection_port_handle: u64,
		connection_message_id: u32,
		accept: bool,
		port_context: u64,
		reply_payload: Vec<u8>,
		reply_attr: Option<AlpcMessageAttributes>,
	) -> Result<Option<u64>, u32> {
		let pending = self
			.pending_connections
			.remove(&connection_message_id)
			.ok_or(STATUS_INVALID_PARAMETER)?;
		if pending.connection_port_handle != connection_port_handle {
			return Err(STATUS_INVALID_PORT_HANDLE);
		}
		let (server_pid, attrs) = {
			let cp = self
				.ports
				.get(&connection_port_handle)
				.ok_or(STATUS_INVALID_PORT_HANDLE)?;
			(cp.owner_pid, cp.attributes)
		};

		if !accept {
			if let Some(client) = self.ports.get_mut(&pending.client_port_handle) {
				client.open = false;
				let mut closed = PortMessage::new(
					LPC_PORT_CLOSED,
					server_pid as u64,
					0,
					reply_payload,
				);
				closed.message_id = connection_message_id;
				client.queue.push_back((closed, None));
			}
			return Ok(None);
		}

		let server_comm_handle = self.alloc_port_handle();
		self.ports.insert(
			server_comm_handle,
			QueuedAlpcPort {
				port_name: None,
				owner_pid: server_pid,
				role: QueuedPortRole::ServerCommunication {
					peer_client_port: pending.client_port_handle,
					connection_port: connection_port_handle,
				},
				attributes: attrs,
				open: true,
				queue: VecDeque::new(),
				context_value: port_context,
			},
		);

		if let Some(client) = self.ports.get_mut(&pending.client_port_handle) {
			client.role = QueuedPortRole::ClientCommunication {
				peer_server_port: Some(server_comm_handle),
				connection_port: connection_port_handle,
			};
			let mut reply = PortMessage::new(
				LPC_REPLY,
				pending.client_pid as u64,
				pending.client_tid as u64,
				reply_payload,
			);
			reply.message_id = connection_message_id;
			client.queue.push_back((reply, reply_attr));
		}

		Ok(Some(server_comm_handle))
	}

	/// Sends an optional message and/or dequeues the next waiting message on `port_handle`
	/// (`NtAlpcSendWaitReceivePort`).
	pub fn nt_alpc_send_wait_receive_port(
		&mut self,
		port_handle: u64,
		flags: u32,
		send_message: Option<PortMessage>,
		send_attr: Option<AlpcMessageAttributes>,
		receive: bool,
	) -> Result<Option<(PortMessage, Option<AlpcMessageAttributes>)>, u32> {
		let (role, open, max_len, ctx_val) = {
			let p = self.ports.get(&port_handle).ok_or(STATUS_INVALID_PORT_HANDLE)?;
			(p.role, p.open, p.attributes.max_message_length, p.context_value)
		};
		if !open {
			return Err(STATUS_PORT_DISCONNECTED);
		}

		if let Some(mut msg) = send_message {
			if msg.payload.len() > max_len {
				return Err(STATUS_PORT_MESSAGE_TOO_LONG);
			}
			let is_reply =
				(flags & ALPC_MSGFLG_REPLY_MESSAGE) != 0 || msg.msg_type == LPC_REPLY;
			if !is_reply && msg.message_id == 0 {
				msg.message_id = self.alloc_message_id();
			}

			match role {
				QueuedPortRole::ClientCommunication {
					peer_server_port,
					connection_port,
				} => {
					if peer_server_port.is_none() {
						return Err(STATUS_PORT_DISCONNECTED);
					}
					// In NT ALPC, server receives client requests on its connection port queue
					// tagged with the server communication port's context.
					let mut attr = send_attr.unwrap_or_default();
					if let Some(srv_h) = peer_server_port {
						if let Some(srv) = self.ports.get(&srv_h) {
							if !srv.open {
								return Err(STATUS_PORT_DISCONNECTED);
							}
							if attr.context_value == 0 {
								attr.context_value = srv.context_value;
							}
						}
					}
					let target = self
						.ports
						.get_mut(&connection_port)
						.ok_or(STATUS_PORT_DISCONNECTED)?;
					if !target.open {
						return Err(STATUS_PORT_DISCONNECTED);
					}
					target.queue.push_back((msg, Some(attr)));
				}
				QueuedPortRole::ServerCommunication { peer_client_port, .. } => {
					let mut attr = send_attr;
					if let Some(ref mut a) = attr {
						if a.context_value == 0 {
							a.context_value = ctx_val;
						}
					}
					let target = self
						.ports
						.get_mut(&peer_client_port)
						.ok_or(STATUS_PORT_DISCONNECTED)?;
					if !target.open {
						return Err(STATUS_PORT_DISCONNECTED);
					}
					target.queue.push_back((msg, attr));
				}
				QueuedPortRole::ConnectionPort => {
					return Err(STATUS_INVALID_PORT_HANDLE);
				}
			}
		}

		if receive {
			let port = self
				.ports
				.get_mut(&port_handle)
				.ok_or(STATUS_INVALID_PORT_HANDLE)?;
			Ok(port.queue.pop_front())
		} else {
			Ok(None)
		}
	}

	/// Creates an ALPC port section for zero-copy bulk transfers (`NtAlpcCreatePortSection`).
	pub fn nt_alpc_create_port_section(
		&mut self,
		port_handle: u64,
		size: usize,
	) -> Result<u64, u32> {
		let port = self.ports.get(&port_handle).ok_or(STATUS_INVALID_PORT_HANDLE)?;
		if !port.open {
			return Err(STATUS_PORT_DISCONNECTED);
		}
		if size == 0 || size > port.attributes.max_section_size {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let sh = self.next_section_handle;
		self.next_section_handle += 4;
		self.sections.insert(
			sh,
			AlpcPortSection {
				data: vec![0u8; size],
			},
		);
		Ok(sh)
	}

	/// Maps a view of an ALPC port section (`NtAlpcCreateSectionView`).
	pub fn nt_alpc_create_section_view(
		&mut self,
		port_handle: u64,
		section_handle: u64,
		offset: usize,
		size: usize,
	) -> Result<AlpcDataViewAttr, u32> {
		let port = self.ports.get(&port_handle).ok_or(STATUS_INVALID_PORT_HANDLE)?;
		if !port.open {
			return Err(STATUS_PORT_DISCONNECTED);
		}
		let sec = self
			.sections
			.get(&section_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		if size == 0 || offset.saturating_add(size) > sec.data.len() {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let base = self.next_view_base;
		self.next_view_base += ((size as u64 + 0xFFFF) & !0xFFFF).max(0x10000);
		self.views.insert(
			base,
			AlpcMappedView {
				section_handle,
				owner_port: port_handle,
				offset,
				size,
			},
		);
		Ok(AlpcDataViewAttr {
			flags: 0,
			section_handle,
			view_base: base,
			view_size: size,
		})
	}

	/// Unmaps a previously mapped ALPC section view (`NtAlpcDeleteSectionView`).
	pub fn nt_alpc_delete_section_view(
		&mut self,
		port_handle: u64,
		view_base: u64,
	) -> Result<(), u32> {
		let view = self.views.get(&view_base).ok_or(STATUS_INVALID_PARAMETER)?;
		if view.owner_port != port_handle {
			return Err(STATUS_INVALID_PORT_HANDLE);
		}
		self.views.remove(&view_base);
		Ok(())
	}

	/// Writes bytes into a mapped ALPC section view.
	pub fn write_section_view(&mut self, view_base: u64, offset: usize, data: &[u8]) -> Result<(), u32> {
		let view = self.views.get(&view_base).ok_or(STATUS_INVALID_PARAMETER)?;
		if offset.saturating_add(data.len()) > view.size {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let sec_h = view.section_handle;
		let base_off = view.offset + offset;
		let sec = self.sections.get_mut(&sec_h).ok_or(STATUS_INVALID_HANDLE)?;
		sec.data[base_off..base_off + data.len()].copy_from_slice(data);
		Ok(())
	}

	/// Reads bytes from a mapped ALPC section view.
	pub fn read_section_view(&self, view_base: u64, offset: usize, len: usize) -> Result<&[u8], u32> {
		let view = self.views.get(&view_base).ok_or(STATUS_INVALID_PARAMETER)?;
		if offset.saturating_add(len) > view.size {
			return Err(STATUS_INVALID_PARAMETER);
		}
		let sec = self
			.sections
			.get(&view.section_handle)
			.ok_or(STATUS_INVALID_HANDLE)?;
		let start = view.offset + offset;
		Ok(&sec.data[start..start + len])
	}

	/// Disconnects a port and notifies its peer with `LPC_PORT_CLOSED` (`NtAlpcDisconnectPort`).
	pub fn nt_alpc_disconnect_port(&mut self, port_handle: u64) -> Result<(), u32> {
		let (role, owner_pid, port_name) = {
			let port = self
				.ports
				.get_mut(&port_handle)
				.ok_or(STATUS_INVALID_PORT_HANDLE)?;
			port.open = false;
			(port.role, port.owner_pid, port.port_name.clone())
		};
		if let Some(name) = port_name {
			self.named_ports.remove(&name.to_ascii_lowercase());
		}
		match role {
			QueuedPortRole::ClientCommunication {
				peer_server_port: Some(srv_h),
				connection_port,
			} => {
				let ctx = self.ports.get(&srv_h).map(|p| p.context_value).unwrap_or(0);
				if let Some(conn) = self.ports.get_mut(&connection_port) {
					conn.queue.push_back((
						PortMessage::new(LPC_PORT_CLOSED, owner_pid as u64, 0, Vec::new()),
						Some(AlpcMessageAttributes {
							context_value: ctx,
							data_view: None,
						}),
					));
				}
			}
			QueuedPortRole::ServerCommunication { peer_client_port, .. } => {
				if let Some(client) = self.ports.get_mut(&peer_client_port) {
					client.queue.push_back((
						PortMessage::new(LPC_PORT_CLOSED, owner_pid as u64, 0, Vec::new()),
						None,
					));
				}
			}
			_ => {}
		}
		Ok(())
	}

	pub fn pending_message_count(&self, port_handle: u64) -> usize {
		self.ports.get(&port_handle).map(|p| p.queue.len()).unwrap_or(0)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn alpc_request_reply_datagram_and_disconnect() {
		let mut om = NtObjectManager::new();
		let mut bus = AlpcBus::new();

		let created = bus.create_port(
			&mut om,
			PORT_WINDOWS_API,
			400,
			4096,
			false,
			Box::new(|msg, _ctx| {
				if msg.opcode == 1 {
					let mut out = msg.payload.clone();
					out.reverse();
					(STATUS_SUCCESS, out)
				} else {
					(STATUS_NOT_IMPLEMENTED, Vec::new())
				}
			}),
			Some(Box::new(|_pid, _tid, data| data != b"DENY")),
		);
		assert_eq!(created.status, STATUS_SUCCESS);

		// Denied connection
		let denied = bus.connect_port(&mut om, PORT_WINDOWS_API, 500, 1, b"DENY");
		assert_eq!(denied.status, STATUS_PORT_CONNECTION_REFUSED);

		// Accepted connection
		let conn = bus.connect_port(&mut om, PORT_WINDOWS_API, 500, 1, b"OK");
		assert_eq!(conn.status, STATUS_SUCCESS);

		// Request/reply
		let reply = bus.send_wait_receive(500, conn.port_handle, 1, vec![1, 2, 3, 4]);
		assert_eq!(reply.status, STATUS_SUCCESS);
		assert_eq!(reply.payload, vec![4, 3, 2, 1]);
		assert_eq!(reply.server_pid, 400);

		// Datagram
		let (dg_st, dg_id) = bus.send_datagram(500, conn.port_handle, 2, vec![9]);
		assert_eq!(dg_st, STATUS_SUCCESS);
		assert!(dg_id > 0);

		let stats = bus.get_port_stats(PORT_WINDOWS_API).unwrap();
		assert_eq!(stats.active_connections, 1);
		assert_eq!(stats.requests_handled, 1);
		assert_eq!(stats.datagrams_received, 1);

		// Close server port -> client sees STATUS_PORT_DISCONNECTED
		assert_eq!(bus.close_server_port(&mut om, PORT_WINDOWS_API), STATUS_SUCCESS);
		let after = bus.send_wait_receive(500, conn.port_handle, 1, vec![1]);
		assert_eq!(after.status, STATUS_PORT_DISCONNECTED);
	}
}
