//! NT ALPC / LPC Port Subsystem top-level re-export and tests.
//!
//! Provides both the callback-driven `AlpcBus` and the queue-based `AlpcPortManager`
//! (`nt_alpc_create_port`, `nt_alpc_connect_port`, `nt_alpc_accept_connect_port`,
//! `nt_alpc_send_wait_receive_port`, `PortMessage` framing, and shared section views).

pub use crate::nt::alpc::*;

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;

	#[test]
	fn port_message_64_binary_framing_roundtrip() {
		let mut msg = PortMessage::new(LPC_REQUEST, 0x1234, 0x5678, vec![0xDE, 0xAD, 0xBE, 0xEF]);
		msg.message_id = 42;
		msg.callback_id = 7;

		let bytes = msg.to_bytes_64();
		assert_eq!(bytes.len(), PORT_MESSAGE_HEADER_SIZE_64 + 4);
		let decoded = PortMessage::from_bytes_64(&bytes).expect("valid PORT_MESSAGE");
		assert_eq!(decoded, msg);
	}

	#[test]
	fn alpc_queued_handshake_request_reply_and_section_view() {
		let mut mgr = AlpcPortManager::new();

		// CSRSS creates \Windows\ApiPort
		let conn_port = mgr
			.nt_alpc_create_port(Some(PORT_WINDOWS_API), 400, AlpcPortAttributes::default())
			.unwrap();

		// Explorer connects to \Windows\ApiPort
		let (client_port, conn_msg_id) = mgr
			.nt_alpc_connect_port(PORT_WINDOWS_API, 1200, 1204, b"HELLO_CSRSS".to_vec(), None)
			.unwrap();

		// CSRSS receives the LPC_CONNECTION_REQUEST
		let (conn_req, _) = mgr
			.nt_alpc_send_wait_receive_port(conn_port, 0, None, None, true)
			.unwrap()
			.expect("connection request queued");
		assert_eq!(conn_req.msg_type, LPC_CONNECTION_REQUEST);
		assert_eq!(conn_req.message_id, conn_msg_id);
		assert_eq!(conn_req.payload, b"HELLO_CSRSS");

		// CSRSS accepts connection with port_context = 0xCAFE
		let server_comm = mgr
			.nt_alpc_accept_connect_port(
				conn_port,
				conn_msg_id,
				true,
				0xCAFE,
				b"WELCOME".to_vec(),
				None,
			)
			.unwrap()
			.expect("accepted server comm port");

		// Explorer receives the connection reply
		let (conn_reply, _) = mgr
			.nt_alpc_send_wait_receive_port(client_port, 0, None, None, true)
			.unwrap()
			.expect("connection reply queued");
		assert_eq!(conn_reply.msg_type, LPC_REPLY);
		assert_eq!(conn_reply.payload, b"WELCOME");

		// Explorer creates a shared ALPC section + view and writes bulk payload
		let sec = mgr.nt_alpc_create_port_section(client_port, 4096).unwrap();
		let view = mgr
			.nt_alpc_create_section_view(client_port, sec, 0, 1024)
			.unwrap();
		mgr.write_section_view(view.view_base, 0, b"DWM_SURFACE_FRAME")
			.unwrap();

		// Explorer sends LPC_REQUEST referencing the section view
		let req = PortMessage::new(LPC_REQUEST, 1200, 1204, b"PRESENT".to_vec());
		let send_attr = AlpcMessageAttributes {
			context_value: 0,
			data_view: Some(view),
		};
		mgr.nt_alpc_send_wait_receive_port(client_port, 0, Some(req), Some(send_attr), false)
			.unwrap();

		// CSRSS dequeues request on connection port, sees context 0xCAFE and reads section view
		let (srv_rx, srv_attr) = mgr
			.nt_alpc_send_wait_receive_port(conn_port, 0, None, None, true)
			.unwrap()
			.expect("request queued");
		assert_eq!(srv_rx.msg_type, LPC_REQUEST);
		let srv_attr = srv_attr.unwrap();
		assert_eq!(srv_attr.context_value, 0xCAFE);
		let rx_view = srv_attr.data_view.unwrap();
		assert_eq!(
			mgr.read_section_view(rx_view.view_base, 0, 17).unwrap(),
			b"DWM_SURFACE_FRAME"
		);

		// CSRSS replies via server_comm port
		let mut rep = PortMessage::new(LPC_REPLY, 400, 404, b"OK".to_vec());
		rep.message_id = srv_rx.message_id;
		mgr.nt_alpc_send_wait_receive_port(
			server_comm,
			ALPC_MSGFLG_REPLY_MESSAGE,
			Some(rep),
			None,
			false,
		)
		.unwrap();

		let (cli_rx, _) = mgr
			.nt_alpc_send_wait_receive_port(client_port, 0, None, None, true)
			.unwrap()
			.expect("reply queued");
		assert_eq!(cli_rx.msg_type, LPC_REPLY);
		assert_eq!(cli_rx.message_id, srv_rx.message_id);
		assert_eq!(cli_rx.payload, b"OK");

		// Clean up view & disconnect -> server sees LPC_PORT_CLOSED
		mgr.nt_alpc_delete_section_view(client_port, view.view_base)
			.unwrap();
		mgr.nt_alpc_disconnect_port(client_port).unwrap();
		let (closed_msg, closed_attr) = mgr
			.nt_alpc_send_wait_receive_port(conn_port, 0, None, None, true)
			.unwrap()
			.expect("port closed notification");
		assert_eq!(closed_msg.msg_type, LPC_PORT_CLOSED);
		assert_eq!(closed_attr.unwrap().context_value, 0xCAFE);
	}
}
