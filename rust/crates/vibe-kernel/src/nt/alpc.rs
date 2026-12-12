//! NT LPC/ALPC Inter-Process Message Bus.
//! Registers and resolves named ports such as `\SmApiPort`, `\Windows\ApiPort`,
//! `\LsaAuthenticationPort`, and `\RPC Control\*` through `NtObjectManager`.

use alloc::boxed::Box;
use alloc::collections::{BTreeMap, BTreeSet};
use alloc::string::String;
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
