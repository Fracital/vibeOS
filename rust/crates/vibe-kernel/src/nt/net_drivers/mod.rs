//! NT Kernel Network and Crypto Drivers (`#![no_std]` + `alloc`):
//! - `wfp_http`: Windows Filtering Platform (`fwpkclnt.sys`) layered firewall + stateful
//!   flow tracking, and kernel HTTP server (`http.sys`) URL group routing, fragment cache,
//!   and HTTP/1.1 parser/serializer.
//! - `smb_rdbss`: SMB2/3 client redirector (`mrxsmb.sys`) and UNC router (`rdbss.sys`)
//!   with 64-byte SMB2 wire framing and an in-memory SMB2 virtual server.
//! - `cng_tdx`: Kernel Cryptography Next Generation (`cng.sys`) SHA-256, HMAC-SHA256,
//!   ChaCha20 CSPRNG (`DISPATCH_LEVEL`), and key handle table, plus legacy TDI transport
//!   driver (`tdx.sys`, `\Device\Tcp`, `\Device\Udp`).

extern crate alloc;

pub mod cng_tdx;
pub mod smb_rdbss;
pub mod wfp_http;

use core::fmt;

pub use cng_tdx::{
	chacha20_block, ChaCha20Csprng, CngAlgorithm, CngKernelProvider, CngKeyObject, HmacSha256,
	KernelIrql, Sha256, TdiAddressObject, TdiConnState, TdiConnectionObject, TdiDatagram,
	TdiEventHandlers, TdiTransport, TdxDriver, TDX_TCP_DEVICE, TDX_UDP_DEVICE,
};
pub use smb_rdbss::{
	Fobx, RdbssUncRouter, Smb2Body, Smb2Command, Smb2DirEntry, Smb2FileId, Smb2Header, Smb2Packet,
	Smb2Protocol, Smb2VirtualServer, SrvOpen, TreeConnection, UncPath, SMB2_DIALECT_202,
	SMB2_DIALECT_210, SMB2_DIALECT_300, SMB2_DIALECT_302, SMB2_DIALECT_311, SMB2_FILE_CREATE,
	SMB2_FILE_OPEN, SMB2_FILE_OPEN_IF, SMB2_FILE_OVERWRITE, SMB2_FILE_OVERWRITE_IF,
	SMB2_FLAGS_ASYNC_COMMAND, SMB2_FLAGS_SERVER_TO_REDIR, SMB2_FLAGS_SIGNED, SMB2_HEADER_LEN,
	SMB2_MAGIC, SMB2_SHARE_TYPE_DISK, SMB2_SHARE_TYPE_PIPE, SMB2_SHARE_TYPE_PRINT,
	SMB2_STATUS_BAD_NETWORK_NAME, SMB2_STATUS_END_OF_FILE, SMB2_STATUS_FILE_CLOSED,
	SMB2_STATUS_INVALID_PARAMETER, SMB2_STATUS_NETWORK_NAME_DELETED, SMB2_STATUS_NO_MORE_FILES,
	SMB2_STATUS_OBJECT_NAME_COLLISION, SMB2_STATUS_OBJECT_NAME_NOT_FOUND, SMB2_STATUS_SUCCESS,
	SMB2_STATUS_USER_SESSION_DELETED,
};
pub use wfp_http::{
	parse_http_request, serialize_http_response, HttpCacheFragment, HttpDispatchOutcome,
	HttpHostBinding, HttpRequest, HttpResponse, HttpScheme, HttpSysDriver, HttpUrlPrefix,
	IpProtocol, Ipv4Cidr, PortRange, QueuedHttpRequest, WfpAction, WfpCalloutFn, WfpConnState,
	WfpDecision, WfpEngine, WfpFilter, WfpFilterCondition, WfpFlowKey, WfpLayer, WfpPacketMeta,
	WfpStats, WfpTrackedFlow,
};

/// Result alias for kernel network and crypto drivers.
pub type NetResult<T> = Result<T, NetDriverError>;

/// Common error type shared across `fwpkclnt.sys`, `http.sys`, `mrxsmb.sys`, `rdbss.sys`,
/// `cng.sys`, and `tdx.sys`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetDriverError {
	NotFound,
	AlreadyExists,
	InvalidParameter,
	InvalidHandle,
	InvalidName,
	InvalidState,
	BufferTooSmall,
	MalformedPacket,
	AccessDenied,
	Unsupported,
	AddressInUse,
	Disconnected,
	ProtocolError,
}

impl NetDriverError {
	/// Maps this driver error to its canonical `NTSTATUS` code.
	pub const fn to_ntstatus(self) -> u32 {
		match self {
			Self::NotFound => 0xC000_0034,         // STATUS_OBJECT_NAME_NOT_FOUND
			Self::AlreadyExists => 0xC000_0035,    // STATUS_OBJECT_NAME_COLLISION
			Self::InvalidParameter => 0xC000_000D, // STATUS_INVALID_PARAMETER
			Self::InvalidHandle => 0xC000_0008,    // STATUS_INVALID_HANDLE
			Self::InvalidName => 0xC000_0033,      // STATUS_OBJECT_NAME_INVALID
			Self::InvalidState => 0xC000_0184,     // STATUS_INVALID_DEVICE_STATE
			Self::BufferTooSmall => 0xC000_0023,   // STATUS_BUFFER_TOO_SMALL
			Self::MalformedPacket => 0xC000_000D,  // STATUS_INVALID_PARAMETER
			Self::AccessDenied => 0xC000_0022,     // STATUS_ACCESS_DENIED
			Self::Unsupported => 0xC000_00BB,      // STATUS_NOT_SUPPORTED
			Self::AddressInUse => 0xC000_020A,     // STATUS_ADDRESS_ALREADY_EXISTS
			Self::Disconnected => 0xC000_020C,     // STATUS_CONNECTION_DISCONNECTED
			Self::ProtocolError => 0xC000_0001,    // STATUS_UNSUCCESSFUL
		}
	}
}

impl fmt::Display for NetDriverError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		write!(f, "{:?} (NTSTATUS 0x{:08X})", self, self.to_ntstatus())
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::string::ToString;

	#[test]
	fn integration_wfp_tdx_http_and_cng_signed_response() {
		// 1. WFP permits inbound TCP/8080 from 10.0.0.0/24 and tracks the flow.
		let mut wfp = WfpEngine::new();
		wfp.set_default_action(WfpAction::Block);
		wfp.add_filter(
			"allow_http_8080",
			WfpLayer::AleAuthRecvAcceptV4,
			200,
			WfpAction::Permit,
			WfpFilterCondition {
				remote_ip: Some(Ipv4Cidr::new([10, 0, 0, 0], 24).unwrap()),
				local_port: Some(PortRange::single(8080)),
				protocol: IpProtocol::Tcp,
				..Default::default()
			},
		);

		let ale = WfpPacketMeta {
			layer: WfpLayer::AleAuthRecvAcceptV4,
			local_ip: [10, 0, 0, 1],
			remote_ip: [10, 0, 0, 50],
			local_port: 8080,
			remote_port: 51234,
			protocol: IpProtocol::PROTO_TCP,
			app_id: Some("\\Device\\HarddiskVolume1\\System".to_string()),
		};
		assert_eq!(wfp.classify(&ale, 0).action, WfpAction::Permit);

		// 2. TDX carries the raw HTTP/1.1 request over \Device\Tcp.
		let mut tdx = TdxDriver::new();
		let srv_addr = tdx.open_address(TDX_TCP_DEVICE, [10, 0, 0, 1], 8080).unwrap();
		let cli_addr = tdx.open_address(TDX_TCP_DEVICE, [10, 0, 0, 50], 51234).unwrap();
		let srv_conn = tdx.open_connection(TDX_TCP_DEVICE, 100).unwrap();
		let cli_conn = tdx.open_connection(TDX_TCP_DEVICE, 200).unwrap();
		tdx.associate_address(srv_conn, srv_addr).unwrap();
		tdx.associate_address(cli_conn, cli_addr).unwrap();
		tdx.listen(srv_conn).unwrap();
		tdx.connect(cli_conn, [10, 0, 0, 1], 8080).unwrap();
		tdx.accept(srv_conn, [10, 0, 0, 50], 51234).unwrap();

		let raw_req = b"GET /health HTTP/1.1\r\nHost: kernel.local\r\n\r\n";
		tdx.send(cli_conn, raw_req).unwrap();
		tdx.pump_loopback(cli_conn, srv_conn).unwrap();
		let rx = tdx.receive(srv_conn, 512).unwrap();

		// Packet layer hits stateful WFP entry.
		let pkt_dec = wfp.classify(
			&WfpPacketMeta {
				layer: WfpLayer::InboundIpPacketV4,
				..ale
			},
			rx.len(),
		);
		assert_eq!(pkt_dec.action, WfpAction::Permit);
		assert!(pkt_dec.stateful_hit);

		// 3. HTTP.sys routes the request and CNG signs the response body with HMAC-SHA256.
		let mut http = HttpSysDriver::new();
		let sess = http.create_server_session();
		let grp = http.create_url_group(sess).unwrap();
		let q = http.create_request_queue("kernel_http").unwrap();
		http.bind_url_group_to_queue(grp, q).unwrap();
		http.add_url_to_url_group(grp, "http://+:8080/health/", 77)
			.unwrap();

		let outcome = http
			.receive_raw_request(HttpScheme::Http, 8080, &rx)
			.unwrap();
		let req_id = match outcome {
			HttpDispatchOutcome::Queued {
				request_id,
				url_context,
				..
			} => {
				assert_eq!(url_context, 77);
				request_id
			}
			_ => panic!("expected queued request"),
		};
		let _ = http.dequeue_request(q).unwrap().unwrap();

		let mut cng = CngKernelProvider::default();
		let mut key_bytes = [0u8; 32];
		cng.bcrypt_gen_random(&mut key_bytes, KernelIrql::DispatchLevel)
			.unwrap();
		let alg = cng.open_algorithm_provider(CngAlgorithm::HmacSha256);
		let kh = cng.generate_symmetric_key(alg, &key_bytes, false).unwrap();
		let body = b"ok";
		let tag = cng.hash_data(alg, Some(kh), body).unwrap();
		assert!(HmacSha256::verify(&key_bytes, body, &tag));

		let resp = HttpResponse::ok_text("ok").with_header("X-Integrity", "HMAC-SHA256");
		let wire_resp = http.send_response(q, req_id, &resp).unwrap();
		tdx.send(srv_conn, &wire_resp).unwrap();
		tdx.pump_loopback(srv_conn, cli_conn).unwrap();
		let client_rx = tdx.receive(cli_conn, 1024).unwrap();
		assert!(core::str::from_utf8(&client_rx)
			.unwrap()
			.contains("X-Integrity: HMAC-SHA256"));
	}

	#[test]
	fn integration_smb2_file_hashed_by_cng() {
		let mut srv = Smb2VirtualServer::new("nas01");
		srv.add_share("builds", SMB2_SHARE_TYPE_DISK);
		srv.put_file("builds", "kernel.bin", b"abc").unwrap();

		let mut rdbss = RdbssUncRouter::new();
		let conn_id = rdbss
			.net_use_add("\\\\nas01\\builds", None, &mut srv)
			.unwrap();
		let f = rdbss
			.open_unc("\\\\nas01\\builds\\kernel.bin", SMB2_FILE_OPEN, false, &mut srv)
			.unwrap();
		let bytes = rdbss.read_fobx(f, 128, &mut srv).unwrap();
		rdbss.close_fobx(f, &mut srv).unwrap();
		rdbss.net_use_del(conn_id, &mut srv).unwrap();

		let mut cng = CngKernelProvider::default();
		let sha_alg = cng.open_algorithm_provider(CngAlgorithm::Sha256);
		let digest = cng.hash_data(sha_alg, None, &bytes).unwrap();
		assert_eq!(digest, Sha256::digest(b"abc"));
	}
}
