//! Wave 146: 20 Core Networking, Audio/Graphics (WDDM), and Security/Transaction
//! `#![no_std]` NT Kernel `.sys` Drivers (`#![no_std]` + `alloc`):
//!
//! 1. `net_stack` (11 drivers):
//!    - `ndis.sys`, `tcpip.sys`, `afd.sys`, `netbt.sys`, `netio.sys`,
//!      `fwpkclnt.sys`, `wfplwfs.sys`, `http.sys`, `srv2.sys`, `mrxsmb.sys`, `rdbss.sys`
//! 2. `audio_gfx` (4 drivers):
//!    - `portcls.sys`, `hdaudbus.sys`, `dxgkrnl.sys`, `dxgmms2.sys`
//! 3. `sec_tx` (5 drivers):
//!    - `cng.sys`, `ksecdd.sys`, `ksecpkg.sys`, `clfs.sys`, `tm.sys`

extern crate alloc;

pub mod audio_gfx;
pub mod net_stack;
pub mod sec_tx;

use alloc::vec::Vec;

pub use audio_gfx::{
	AudioGfxDrivers, AudioStreamState, DxgKrnlDriver, DxgMms2Driver, DxgkAdapter, DxgkAllocation,
	DxgkContext, DxgkDevice, DxgkFence, HdAudBusDriver, HdaCodec, HdaCorbVerb, HdaRirbResponse,
	HdaWidget, HdaWidgetType, PagingOpKind, PagingQueueOp, PortClsDriver, PortClsMixerState,
	PortClsPortType, PortClsSubdevice, VidMmAllocationState, VidMmSegment, VidMmSegmentKind,
	VidPnMode, HDA_PARAM_FUNC_GROUP_TYPE, HDA_PARAM_NODE_COUNT, HDA_PARAM_REVISION_ID,
	HDA_PARAM_VENDOR_ID, HDA_VERB_GET_CONNECT_SELECT, HDA_VERB_GET_PARAMETER,
	HDA_VERB_SET_CONNECT_SELECT, HDA_VERB_SET_PIN_WIDGET_CTRL, HDA_VERB_SET_STREAM_CHANNEL,
};
pub use net_stack::{
	internet_checksum, AfdDriver, AfdEndpoint, AfdEndpointState, ArpEntry, ArpState, FcbEntry,
	FwpAction, FwpCallout, FwpFilter, FwpInjectionHandle, FwpLayer, FwpkClntDriver, HttpCacheEntry,
	HttpRequest, HttpSysDriver, HttpUrlGroup, HttpVersion, IpAddr, LwfPacketVerdict,
	MinirdrRegistration, MrxSmbDriver, NdisDriver, NdisMediaState, NdisMiniportAdapter,
	NdisProtocolBinding, NdisVersion, NetBiosNameEntry, NetBufferList, NetStackDrivers,
	NetbtDatagram, NetbtDriver, NetbtSession, NetioDriver, NsiModuleProvider, RdbssDriver,
	RouteEntry, Smb2Dialect, Smb2Session, Smb2TreeConnect, SmbLeaseState, SmbMount, SmbOpenLease,
	SmbOplockLevel, Srv2Driver, SrvOpenEntry, TcpControlBlock, TcpEvent, TcpState, TcpipDriver,
	TransportProto, WfpLwfsDriver, WskClientRegistration, AFD_POLL_ACCEPT, AFD_POLL_CONNECT,
	AFD_POLL_DISCONNECT, AFD_POLL_RECEIVE, AFD_POLL_SEND, IOCTL_AFD_BIND, IOCTL_AFD_CONNECT,
	IOCTL_AFD_POLL, IOCTL_AFD_RECV, IOCTL_AFD_SEND, IOCTL_AFD_START_LISTEN,
	NDIS_PACKET_TYPE_BROADCAST, NDIS_PACKET_TYPE_DIRECTED, NDIS_PACKET_TYPE_MULTICAST,
	NDIS_PACKET_TYPE_PROMISCUOUS, OID_802_3_CURRENT_ADDRESS, OID_802_3_PERMANENT_ADDRESS,
	OID_GEN_CURRENT_PACKET_FILTER, OID_GEN_LINK_SPEED, OID_GEN_MAXIMUM_FRAME_SIZE,
	OID_GEN_MEDIA_CONNECT_STATUS, OID_GEN_MEDIA_SUPPORTED, OID_GEN_RCV_OK, OID_GEN_XMIT_OK,
};
pub use sec_tx::{
	aes128_gcm_decrypt, aes128_gcm_encrypt, hmac_sha256, sha256, BcryptAlgKind, BcryptAlgProvider,
	ClfsContainer, ClfsDriver, ClfsLogFile, ClfsLogRecord, ClfsLsn, CngDriver, EnlistmentVote,
	KsecDdDriver, KsecPkgDriver, KtmEnlistment, KtmTransaction, KtmTxState, SecContextHandle,
	SecCredentialHandle, SecTxDrivers, SecurityInterfaceTable, SecurityPackageInfo,
	SecurityPackageKind, SidAccountEntry, TmDriver, BCRYPT_AES_ALGORITHM,
	BCRYPT_HMAC_SHA256_ALGORITHM, BCRYPT_RNG_ALGORITHM, BCRYPT_SHA256_ALGORITHM,
	IOCTL_KSEC_CONNECT_LSA, IOCTL_KSEC_DECRYPT_MEMORY, IOCTL_KSEC_ENCRYPT_MEMORY,
	IOCTL_KSEC_RANDOM_FILL_BUFFER,
};

pub const NET_GFX_SEC_DRIVER_COUNT: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NetGfxSecCategory {
	Networking,
	AudioGraphics,
	SecurityTransaction,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NetGfxSecDriverDescriptor {
	pub image_name: &'static str,
	pub driver_path: &'static str,
	pub device_path: &'static str,
	pub category: NetGfxSecCategory,
	pub loaded: bool,
	pub load_order: u32,
}

/// Central registry holding all 20 Networking, Audio/Graphics, and Security/Transaction
/// NT kernel `.sys` drivers and their live state.
#[derive(Debug, Clone)]
pub struct NetGfxSecDriversRegistry {
	pub drivers: Vec<NetGfxSecDriverDescriptor>,
	pub net: NetStackDrivers,
	pub audio_gfx: AudioGfxDrivers,
	pub sec_tx: SecTxDrivers,
}

impl Default for NetGfxSecDriversRegistry {
	fn default() -> Self {
		Self::new()
	}
}

impl NetGfxSecDriversRegistry {
	pub fn new() -> Self {
		let specs: [(&'static str, &'static str, &'static str, NetGfxSecCategory);
			NET_GFX_SEC_DRIVER_COUNT] = [
			// Networking Stack (11)
			("ndis.sys", NdisDriver::DRIVER_PATH, NdisDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("tcpip.sys", TcpipDriver::DRIVER_PATH, TcpipDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("afd.sys", AfdDriver::DRIVER_PATH, AfdDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("netbt.sys", NetbtDriver::DRIVER_PATH, NetbtDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("netio.sys", NetioDriver::DRIVER_PATH, NetioDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("fwpkclnt.sys", FwpkClntDriver::DRIVER_PATH, FwpkClntDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("wfplwfs.sys", WfpLwfsDriver::DRIVER_PATH, WfpLwfsDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("http.sys", HttpSysDriver::DRIVER_PATH, HttpSysDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("srv2.sys", Srv2Driver::DRIVER_PATH, Srv2Driver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("mrxsmb.sys", MrxSmbDriver::DRIVER_PATH, MrxSmbDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			("rdbss.sys", RdbssDriver::DRIVER_PATH, RdbssDriver::DEVICE_PATH, NetGfxSecCategory::Networking),
			// Audio & Graphics/WDDM (4)
			("portcls.sys", PortClsDriver::DRIVER_PATH, PortClsDriver::DEVICE_PATH, NetGfxSecCategory::AudioGraphics),
			("hdaudbus.sys", HdAudBusDriver::DRIVER_PATH, HdAudBusDriver::DEVICE_PATH, NetGfxSecCategory::AudioGraphics),
			("dxgkrnl.sys", DxgKrnlDriver::DRIVER_PATH, DxgKrnlDriver::DEVICE_PATH, NetGfxSecCategory::AudioGraphics),
			("dxgmms2.sys", DxgMms2Driver::DRIVER_PATH, DxgMms2Driver::DEVICE_PATH, NetGfxSecCategory::AudioGraphics),
			// Kernel Security & Transaction (5)
			("cng.sys", CngDriver::DRIVER_PATH, CngDriver::DEVICE_PATH, NetGfxSecCategory::SecurityTransaction),
			("ksecdd.sys", KsecDdDriver::DRIVER_PATH, KsecDdDriver::DEVICE_PATH, NetGfxSecCategory::SecurityTransaction),
			("ksecpkg.sys", KsecPkgDriver::DRIVER_PATH, KsecPkgDriver::DEVICE_PATH, NetGfxSecCategory::SecurityTransaction),
			("clfs.sys", ClfsDriver::DRIVER_PATH, ClfsDriver::DEVICE_PATH, NetGfxSecCategory::SecurityTransaction),
			("tm.sys", TmDriver::DRIVER_PATH, TmDriver::DEVICE_PATH, NetGfxSecCategory::SecurityTransaction),
		];

		let mut drivers = Vec::with_capacity(NET_GFX_SEC_DRIVER_COUNT);
		for (idx, (image_name, driver_path, device_path, category)) in specs.into_iter().enumerate() {
			drivers.push(NetGfxSecDriverDescriptor {
				image_name,
				driver_path,
				device_path,
				category,
				loaded: true,
				load_order: (idx + 1) as u32,
			});
		}

		Self {
			drivers,
			net: NetStackDrivers::new(),
			audio_gfx: AudioGfxDrivers::new(),
			sec_tx: SecTxDrivers::new(),
		}
	}

	pub fn find_driver(&self, image_name: &str) -> Option<&NetGfxSecDriverDescriptor> {
		self.drivers
			.iter()
			.find(|d| d.image_name.eq_ignore_ascii_case(image_name))
	}

	pub fn loaded_count(&self) -> usize {
		self.drivers.iter().filter(|d| d.loaded).count()
	}

	pub fn drivers_in_category(&self, category: NetGfxSecCategory) -> Vec<&NetGfxSecDriverDescriptor> {
		self.drivers
			.iter()
			.filter(|d| d.category == category)
			.collect()
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;
	use crate::nt::status::{STATUS_ACCESS_DENIED, STATUS_INVALID_PARAMETER, STATUS_SUCCESS};

	#[test]
	fn registry_registers_all_20_unique_drivers() {
		let reg = NetGfxSecDriversRegistry::new();
		assert_eq!(reg.drivers.len(), NET_GFX_SEC_DRIVER_COUNT);
		assert_eq!(reg.loaded_count(), 20);
		assert_eq!(reg.drivers_in_category(NetGfxSecCategory::Networking).len(), 11);
		assert_eq!(reg.drivers_in_category(NetGfxSecCategory::AudioGraphics).len(), 4);
		assert_eq!(reg.drivers_in_category(NetGfxSecCategory::SecurityTransaction).len(), 5);

		let expected = [
			"ndis.sys", "tcpip.sys", "afd.sys", "netbt.sys", "netio.sys",
			"fwpkclnt.sys", "wfplwfs.sys", "http.sys", "srv2.sys", "mrxsmb.sys", "rdbss.sys",
			"portcls.sys", "hdaudbus.sys", "dxgkrnl.sys", "dxgmms2.sys",
			"cng.sys", "ksecdd.sys", "ksecpkg.sys", "clfs.sys", "tm.sys",
		];
		for name in expected {
			assert!(reg.find_driver(name).is_some(), "missing {name}");
		}
	}

	#[test]
	fn ndis_miniport_protocol_oid_and_nbl_ring() {
		let mut ndis = NdisDriver::new();
		let nic = ndis.ndis_m_register_miniport_driver(
			"e1000e",
			NdisVersion::Ndis685,
			[0x00, 0x1B, 0x21, 0xAA, 0xBB, 0xCC],
			1500,
			10_000_000,
		);
		let proto = ndis.ndis_register_protocol_driver("TCPIP", NdisVersion::Ndis685);
		assert!(ndis.protocols[&proto].bound_adapters.contains(&nic));

		let mac = ndis.query_oid(nic, OID_802_3_CURRENT_ADDRESS).unwrap();
		assert_eq!(mac, vec![0x00, 0x1B, 0x21, 0xAA, 0xBB, 0xCC]);

		let filter = (NDIS_PACKET_TYPE_DIRECTED | NDIS_PACKET_TYPE_PROMISCUOUS).to_le_bytes();
		assert_eq!(ndis.set_oid(nic, OID_GEN_CURRENT_PACKET_FILTER, &filter), STATUS_SUCCESS);
		assert_eq!(ndis.query_oid(nic, OID_GEN_CURRENT_PACKET_FILTER).unwrap(), filter);

		let tx_id = ndis.send_net_buffer_list(nic, 0x0800, vec![0x45, 0x00]).unwrap();
		assert!(tx_id > 0);
		let rx_id = ndis.indicate_receive_net_buffer_list(nic, 0x0806, vec![1, 2, 3]).unwrap();
		assert!(rx_id > tx_id);
		let popped = ndis.pop_rx_nbl(nic).unwrap();
		assert_eq!(popped.ether_type, 0x0806);
		assert_eq!(popped.payload, vec![1, 2, 3]);
	}

	#[test]
	fn tcpip_routing_arp_ports_icmp_and_tcp_state_machine() {
		let mut tcpip = TcpipDriver::new();
		let r_local = tcpip.lookup_route([10, 0, 2, 42]).unwrap();
		assert_eq!(r_local.prefix_len, 24);
		let r_default = tcpip.lookup_route([1, 1, 1, 1]).unwrap();
		assert_eq!(r_default.gateway, [10, 0, 2, 2]);
		assert_eq!(tcpip.arp_resolve([10, 0, 2, 2]), Some([0x52, 0x55, 0x0A, 0x00, 0x02, 0x02]));

		let p80 = tcpip.bind_port(TransportProto::Tcp, 80, 100).unwrap();
		assert_eq!(p80, 80);
		assert!(tcpip.bind_port(TransportProto::Tcp, 80, 101).is_err());
		let eph = tcpip.bind_port(TransportProto::Udp, 0, 102).unwrap();
		assert!(eph >= 49152);

		let tcb_id = tcpip.create_tcb(IpAddr::V4([10, 0, 2, 15]), eph, IpAddr::V4([1, 1, 1, 1]), 443);
		let tcb = tcpip.tcbs.get_mut(&tcb_id).unwrap();
		assert_eq!(tcb.transition(TcpEvent::ActiveOpen), TcpState::SynSent);
		assert_eq!(tcb.transition(TcpEvent::RecvSynAck), TcpState::Established);
		assert_eq!(tcb.transition(TcpEvent::AppClose), TcpState::FinWait1);
		assert_eq!(tcb.transition(TcpEvent::RecvAck), TcpState::FinWait2);
		assert_eq!(tcb.transition(TcpEvent::RecvFin), TcpState::TimeWait);
		assert_eq!(tcb.transition(TcpEvent::Timeout2Msl), TcpState::Closed);

		let echo = tcpip.handle_icmp_echo(0x1234, 1, b"ping");
		assert_eq!(echo[0], 0);
		assert_eq!(internet_checksum(&echo), 0);
	}

	#[test]
	fn afd_ioctl_bind_connect_send_recv_and_poll() {
		let mut afd = AfdDriver::new();
		let h = afd.open_endpoint(TransportProto::Tcp);
		let mut addr = [10u8, 0, 2, 15, 0, 0];
		addr[4..6].copy_from_slice(&8080u16.to_le_bytes());
		assert!(afd.dispatch_ioctl(IOCTL_AFD_BIND, h, &addr).is_ok());

		let mut remote = [10u8, 0, 2, 2, 0, 0];
		remote[4..6].copy_from_slice(&80u16.to_le_bytes());
		assert!(afd.dispatch_ioctl(IOCTL_AFD_CONNECT, h, &remote).is_ok());

		let sent = afd.dispatch_ioctl(IOCTL_AFD_SEND, h, b"GET / HTTP/1.1\r\n").unwrap();
		assert_eq!(u32::from_le_bytes([sent[0], sent[1], sent[2], sent[3]]), 16);

		assert_eq!(afd.inject_recv_data(h, b"HTTP/1.1 200 OK"), STATUS_SUCCESS);
		let poll_mask = (AFD_POLL_RECEIVE | AFD_POLL_SEND).to_le_bytes();
		let ready_bytes = afd.dispatch_ioctl(IOCTL_AFD_POLL, h, &poll_mask).unwrap();
		let ready = u32::from_le_bytes([ready_bytes[0], ready_bytes[1], ready_bytes[2], ready_bytes[3]]);
		assert_eq!(ready & AFD_POLL_RECEIVE, AFD_POLL_RECEIVE);
		assert_eq!(ready & AFD_POLL_SEND, AFD_POLL_SEND);

		let recvd = afd.dispatch_ioctl(IOCTL_AFD_RECV, h, &15u32.to_le_bytes()).unwrap();
		assert_eq!(recvd, b"HTTP/1.1 200 OK");
	}

	#[test]
	fn netbt_names_sessions_and_netio_nsi_wsk_framing() {
		let mut netbt = NetbtDriver::new();
		assert_eq!(netbt.resolve_name("vibeos", 0x20), Some([10, 0, 2, 15]));
		let sid = netbt.open_session("VIBEOS", "FILESRV", [10, 0, 2, 20]);
		assert!(netbt.sessions[&sid].established);
		netbt.send_datagram("VIBEOS", "WORKGROUP", b"hello".to_vec());
		assert_eq!(netbt.datagrams.len(), 1);

		let mut netio = NetioDriver::new();
		assert_eq!(netio.nsi_set_parameter(1, 0x10, vec![1, 2, 3, 4]), STATUS_SUCCESS);
		assert_eq!(netio.nsi_get_parameter(1, 0x10), Some(&[1u8, 2, 3, 4][..]));
		let wsk = netio.wsk_register("http.sys", 1, 0);
		assert_eq!(netio.wsk_capture_provider_npi(wsk), STATUS_SUCCESS);
		assert!(netio.wsk_clients[&wsk].provider_captured);
		let frame = NetioDriver::build_ipv4_udp_frame([10, 0, 2, 15], [10, 0, 2, 2], 12345, 53, b"dns");
		assert_eq!(frame.len(), 20 + 8 + 3);
		assert_eq!(internet_checksum(&frame[..20]), 0);
		assert_eq!(netio.wsk_deregister(wsk), STATUS_SUCCESS);
	}

	#[test]
	fn fwpkclnt_and_wfplwfs_callout_and_packet_filtering() {
		let mut fwp = FwpkClntDriver::new();
		let mut lwf = WfpLwfsDriver::new();
		let cid = fwp.fwps_callout_register(0xDEAD_BEEF, FwpLayer::OutboundIpPacketV4, FwpAction::Block);
		let inj = fwp.fwps_injection_handle_create(2);
		assert!(fwp.injection_handles.contains_key(&inj));

		fwp.add_filter(
			FwpLayer::OutboundIpPacketV4,
			100,
			Some(23),
			FwpAction::CalloutTerminating,
			Some(cid),
		);
		lwf.block_port(445);

		assert_eq!(
			lwf.inspect_packet(&mut fwp, FwpLayer::OutboundIpPacketV4, 23, 64),
			LwfPacketVerdict::Block
		);
		assert_eq!(fwp.callouts[&cid].invocations, 1);
		assert_eq!(
			lwf.inspect_packet(&mut fwp, FwpLayer::OutboundIpPacketV4, 445, 64),
			LwfPacketVerdict::Block
		);
		assert_eq!(
			lwf.inspect_packet(&mut fwp, FwpLayer::OutboundIpPacketV4, 443, 64),
			LwfPacketVerdict::Permit
		);
		assert_eq!(
			lwf.inspect_packet(&mut fwp, FwpLayer::OutboundIpPacketV4, 443, 0),
			LwfPacketVerdict::DropMalformed
		);
	}

	#[test]
	fn http_sys_url_group_queue_and_kernel_cache() {
		let mut http = HttpSysDriver::new();
		let q = http.create_request_queue();
		let g = http.create_url_group(q).unwrap();
		assert_eq!(http.add_url_to_group(g, "https://localhost:443/api/"), STATUS_SUCCESS);
		http.cache_response("https://localhost:443/api/health", 200, "text/plain", b"ok".to_vec());

		let hit = http
			.handle_incoming_request(HttpVersion::Http2, "GET", "https://localhost:443/api/health", Vec::new())
			.unwrap()
			.unwrap();
		assert_eq!(hit.status_code, 200);
		assert_eq!(hit.hits, 1);

		let miss = http
			.handle_incoming_request(HttpVersion::Http11, "POST", "https://localhost:443/api/items", b"{}".to_vec())
			.unwrap();
		assert!(miss.is_none());
		let queued = http.pop_request(q).unwrap();
		assert_eq!(queued.method, "POST");
		assert_eq!(queued.body, b"{}");
	}

	#[test]
	fn srv2_mrxsmb_and_rdbss_smb_stack() {
		let mut srv2 = Srv2Driver::new();
		let dialect = srv2.negotiate(&[Smb2Dialect::Smb202, Smb2Dialect::Smb311]).unwrap();
		assert_eq!(dialect, Smb2Dialect::Smb311);
		let sess = srv2.session_setup("vida", dialect);
		assert!(srv2.sessions[&sess].signing_required);
		let tree = srv2.tree_connect(sess, "C$").unwrap();
		assert_eq!(srv2.trees[&tree].share_name, "C$");

		let mut mrx = MrxSmbDriver::new();
		let mount = mrx.mount_unc(r"\\filesrv\share", dialect).unwrap();
		let fid = mrx
			.acquire_lease(
				mount,
				"docs\\spec.txt",
				SmbLeaseState {
					read_caching: true,
					handle_caching: true,
					write_caching: true,
				},
			)
			.unwrap();
		assert_eq!(
			mrx.break_lease(
				fid,
				SmbLeaseState {
					read_caching: true,
					handle_caching: false,
					write_caching: false,
				},
			),
			STATUS_SUCCESS
		);
		assert!(mrx.leases[&fid].break_pending);

		let mut rdbss = RdbssDriver::new();
		let mid = rdbss.rx_register_minirdr(r"\Device\WebDavRedirector", 0x0002);
		assert!(rdbss.minirdrs.contains_key(&mid));
		let (fcb1, so1) = rdbss.open_or_create_fcb_srv_open(r"\filesrv\share\a.txt", 0x120089, 4096);
		let (fcb2, so2) = rdbss.open_or_create_fcb_srv_open(r"\filesrv\share\a.txt", 0x120089, 4096);
		assert_eq!(fcb1, fcb2);
		assert_eq!(rdbss.fcb_cache[r"\filesrv\share\a.txt"].ref_count, 2);
		assert_eq!(rdbss.close_srv_open(so1), STATUS_SUCCESS);
		assert_eq!(rdbss.close_srv_open(so2), STATUS_SUCCESS);
		assert_eq!(rdbss.fcb_cache[r"\filesrv\share\a.txt"].ref_count, 0);
	}

	#[test]
	fn portcls_and_hdaudbus_audio_stack() {
		let mut portcls = PortClsDriver::new();
		let sub = portcls.pc_register_subdevice("HdmiOut", PortClsPortType::WaveRt, 48_000, 2, 24);
		assert_eq!(portcls.set_stream_state(sub, AudioStreamState::Run), STATUS_SUCCESS);
		assert_eq!(portcls.write_pcm_frames(sub, &[0x11, 0x22, 0x33, 0x44]).unwrap(), 4);
		portcls.set_mixer_volume(-600, true);
		assert_eq!(portcls.write_pcm_frames(sub, &[0xFF, 0xFF]).unwrap(), 2);
		assert_eq!(&portcls.subdevices[&sub].ring_buffer[4..6], &[0, 0]);

		let mut hda = HdAudBusDriver::new();
		let vendor = hda
			.corb_send_verb(HdaCorbVerb {
				codec_addr: 0,
				nid: 0,
				verb: HDA_VERB_GET_PARAMETER,
				payload: HDA_PARAM_VENDOR_ID,
			})
			.unwrap();
		assert_eq!(vendor, 0x10EC_0887);
		assert_eq!(hda.rirb_pop_response().unwrap().response, 0x10EC_0887);

		let _ = hda
			.corb_send_verb(HdaCorbVerb {
				codec_addr: 0,
				nid: 4,
				verb: HDA_VERB_SET_CONNECT_SELECT,
				payload: 1,
			})
			.unwrap();
		let sel = hda
			.corb_send_verb(HdaCorbVerb {
				codec_addr: 0,
				nid: 4,
				verb: HDA_VERB_GET_CONNECT_SELECT,
				payload: 0,
			})
			.unwrap();
		assert_eq!(sel, 1);
		assert_eq!(hda.assign_stream_tag(1, 0x0011), STATUS_SUCCESS);
		assert_eq!(hda.assign_stream_tag(0, 0x0011), STATUS_INVALID_PARAMETER);
	}

	#[test]
	fn dxgkrnl_and_dxgmms2_wddm_lifecycle() {
		let mut dxgk = DxgKrnlDriver::new();
		let mut mms2 = DxgMms2Driver::new();

		let adapter = 1;
		assert_eq!(
			dxgk.set_vidpn_mode(
				adapter,
				VidPnMode {
					source_id: 0,
					target_id: 0,
					width: 1920,
					height: 1080,
					refresh_hz: 60,
					bpp: 32,
				},
			),
			STATUS_SUCCESS
		);
		let dev = dxgk.d3dkmt_create_device(adapter, 4242).unwrap();
		let ctx = dxgk.d3dkmt_create_context(dev, 0).unwrap();
		let alloc = dxgk.d3dkmt_create_allocation(dev, 8192, 1, true).unwrap();
		let fence = dxgk.d3dkmt_create_fence(0);

		let gpu_va = mms2.map_gpu_va(alloc, 1, 8192, 0x0002_0000_0000).unwrap();
		assert_eq!(mms2.translate_gpu_va(gpu_va + 0x123), Some(0x0002_0000_0123));
		let paging_fence = mms2.make_resident(alloc).unwrap();
		assert_eq!(mms2.segments[&1].used_bytes, 8192);
		assert_eq!(mms2.flush_paging_queue(), paging_fence);

		assert_eq!(dxgk.d3dkmt_submit_command(ctx, Some((fence, 7))), STATUS_SUCCESS);
		assert_eq!(dxgk.fences[&fence].fence_value, 7);
		assert_eq!(dxgk.d3dkmt_wait_for_vertical_blank_event(adapter).unwrap(), 1);

		assert_eq!(mms2.evict(alloc), STATUS_SUCCESS);
		assert_eq!(mms2.segments[&1].used_bytes, 0);
	}

	#[test]
	fn cng_sha256_hmac_aes128_gcm_and_rng() {
		let mut cng = CngDriver::new();
		let h_sha = cng.bcrypt_open_algorithm_provider(BCRYPT_SHA256_ALGORITHM).unwrap();
		let h_hmac = cng.bcrypt_open_algorithm_provider(BCRYPT_HMAC_SHA256_ALGORITHM).unwrap();
		let h_aes = cng.bcrypt_open_algorithm_provider(BCRYPT_AES_ALGORITHM).unwrap();

		// NIST FIPS 180-4 test vector: SHA-256("abc")
		let digest = cng.bcrypt_hash_sha256(h_sha, b"abc").unwrap();
		assert_eq!(
			digest,
			[
				0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea,
				0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22, 0x23,
				0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c,
				0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00, 0x15, 0xad,
			]
		);

		let mac = cng.bcrypt_hmac_sha256(h_hmac, b"key", b"The quick brown fox jumps over the lazy dog").unwrap();
		assert_eq!(
			mac,
			[
				0xf7, 0xbc, 0x83, 0xf4, 0x30, 0x53, 0x84, 0x24,
				0xb1, 0x32, 0x98, 0xe6, 0xaa, 0x6f, 0xb1, 0x43,
				0xef, 0x4d, 0x59, 0xa1, 0x49, 0x46, 0x17, 0x59,
				0x97, 0x47, 0x9d, 0xbc, 0x2d, 0x1a, 0x3c, 0xd8,
			]
		);

		let key = [0x42u8; 16];
		let nonce = [0x13u8; 12];
		let (ct, mut tag) = cng
			.bcrypt_aes128_gcm_encrypt(h_aes, &key, &nonce, b"aad", b"kernel secret payload")
			.unwrap();
		let pt = cng
			.bcrypt_aes128_gcm_decrypt(h_aes, &key, &nonce, b"aad", &ct, &tag)
			.unwrap();
		assert_eq!(pt, b"kernel secret payload");
		tag[0] ^= 1;
		assert_eq!(
			cng.bcrypt_aes128_gcm_decrypt(h_aes, &key, &nonce, b"aad", &ct, &tag),
			Err(STATUS_ACCESS_DENIED)
		);

		let mut rnd = [0u8; 32];
		assert_eq!(cng.bcrypt_gen_random(&mut rnd), STATUS_SUCCESS);
		assert!(rnd.iter().any(|&b| b != 0));
	}

	#[test]
	fn ksecdd_and_ksecpkg_sspi_and_seal_unseal() {
		let mut ksecdd = KsecDdDriver::new();
		let sys = ksecdd.sec_lookup_account_sid("S-1-5-18").unwrap();
		assert_eq!(sys.account_name, "SYSTEM");
		assert!(ksecdd.dispatch_ioctl(IOCTL_KSEC_CONNECT_LSA, &[]).is_ok());
		let iface = ksecdd.init_security_interface_w(4);
		assert!(iface.lsa_connected);
		assert_eq!(iface.package_count, 4);

		let enc = ksecdd.dispatch_ioctl(IOCTL_KSEC_ENCRYPT_MEMORY, b"cred-blob").unwrap();
		let dec = ksecdd.dispatch_ioctl(IOCTL_KSEC_DECRYPT_MEMORY, &enc).unwrap();
		assert_eq!(dec, b"cred-blob");
		let rnd = ksecdd.dispatch_ioctl(IOCTL_KSEC_RANDOM_FILL_BUFFER, &16u32.to_le_bytes()).unwrap();
		assert_eq!(rnd.len(), 16);

		let mut pkg = KsecPkgDriver::new();
		assert_eq!(pkg.packages.len(), 4);
		let cred = pkg.acquire_credentials_handle(SecurityPackageKind::Kerberos, "vida@VIBE.LOCAL");
		let (ctx, tok) = pkg.initialize_security_context(cred, "cifs/filesrv.vibe.local").unwrap();
		assert_eq!(pkg.accept_security_context(ctx, &tok), STATUS_SUCCESS);
		let (ct, tag) = pkg.seal_message(ctx, b"smb3-session-payload").unwrap();
		let pt = pkg.unseal_message(ctx, &ct, &tag).unwrap();
		assert_eq!(pt, b"smb3-session-payload");
	}

	#[test]
	fn clfs_log_containers_lsn_and_tm_2pc_commit_and_rollback() {
		let mut clfs = ClfsDriver::new();
		let log = clfs.clfs_create_log_file(r"\??\C:\tx.blf");
		let cid = clfs.clfs_add_log_container(log, r"\??\C:\tx.blf.001", 65536).unwrap();
		assert_eq!(cid, 1);
		let lsn1 = clfs.clfs_reserve_and_append_log(log, b"tx1:prepare".to_vec()).unwrap();
		let lsn2 = clfs.clfs_reserve_and_append_log(log, b"tx1:commit".to_vec()).unwrap();
		assert!(lsn2 > lsn1);
		let rec2 = clfs.clfs_read_log_record(log, lsn2).unwrap();
		assert_eq!(rec2.prev_lsn, Some(lsn1));
		assert_eq!(rec2.data, b"tx1:commit");

		let mut tm = TmDriver::new();
		let tx1 = tm.tm_create_transaction("ntfs+reg update");
		let e1 = tm.tm_create_enlistment(tx1, "NTFS").unwrap();
		let e2 = tm.tm_create_enlistment(tx1, "Registry").unwrap();
		assert_eq!(tm.tm_prepare_transaction(tx1), STATUS_SUCCESS);
		assert_eq!(tm.transactions[&tx1].state, KtmTxState::Preparing);
		assert_eq!(tm.tm_prepare_complete(e1), STATUS_SUCCESS);
		assert_eq!(tm.transactions[&tx1].state, KtmTxState::Preparing);
		assert_eq!(tm.tm_prepare_complete(e2), STATUS_SUCCESS);
		assert_eq!(tm.transactions[&tx1].state, KtmTxState::Prepared);
		assert_eq!(tm.tm_commit_transaction(tx1), STATUS_SUCCESS);
		assert_eq!(tm.transactions[&tx1].state, KtmTxState::Committed);
		assert_eq!(tm.enlistments[&e1].vote, EnlistmentVote::Committed);

		let tx2 = tm.tm_create_transaction("aborted update");
		let e3 = tm.tm_create_enlistment(tx2, "NTFS").unwrap();
		assert_eq!(tm.tm_rollback_transaction(tx2), STATUS_SUCCESS);
		assert_eq!(tm.transactions[&tx2].state, KtmTxState::RolledBack);
		assert_eq!(tm.enlistments[&e3].vote, EnlistmentVote::Aborted);
	}
}
