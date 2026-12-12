//! NT Kernel Hyper-V Virtualization & WSL1 Pico-Process Subsystems (`#![no_std]` + `alloc`):
//! - `vmbus`: Hyper-V VMBus (`vmbus.sys`) lock-free style ring buffers with wrap-around
//!   8-byte aligned packet framing and previous-index trailer, synthetic channel offers
//!   (`NetVsc`, `StorVsc`, `SynthHid`, `SynthVid`, `Heartbeat`, `TimeSync`, `Shutdown`),
//!   GPADL management, and `winhv.sys` TLFS Hypercall Dispatcher (`HvCallPostMessage`,
//!   `HvCallSignalEvent`, `HvCallFlushVirtualAddressSpace`, `HvCallFlushVirtualAddressList`,
//!   `HvCallNotifyLongSpinWait`, `HvCallSendSyntheticClusterIpi`).
//! - `lxcore`: WSL1 (`lxcore.sys`) Pico-process manager and Linux x86-64 syscall translation
//!   bridge (`read`, `write`, `open`, `close`, `stat`, `mmap`, `brk`, `getpid`, `uname`,
//!   `getcwd`, `chdir`, `getuid`, `exit`, `exit_group`) into virtual VFS and NT-compatible
//!   `NTSTATUS` responses.

extern crate alloc;

pub mod lxcore;
pub mod vmbus;

use core::fmt;

pub use lxcore::{
	linux_errno_to_ntstatus, normalize_linux_path, nt_path_for_linux_path, LxFdTarget,
	LxFileDescriptor, LxInstance, LxMmapRegion, LxStat, LxSyscallFrame, LxSyscallResult,
	LxUtsName, LxVfsNode, LxVfsNodeKind, PicoProcess, PicoProcessState, EACCES, EBADF, EEXIST,
	EFAULT, EINTR, EINVAL, EIO, EISDIR, EMFILE, ENOENT, ENOMEM, ENOSYS, ENOTDIR, EPERM, ERANGE,
	ESRCH, LX_DEFAULT_BRK_LIMIT, LX_DEFAULT_BRK_START, LX_DEFAULT_MMAP_BASE, LX_MAX_FDS,
	LX_PAGE_SIZE, LX_STAT_BYTES, LX_UTSNAME_BYTES, MAP_ANONYMOUS, MAP_FIXED, MAP_PRIVATE,
	MAP_SHARED, O_ACCMODE, O_APPEND, O_CREAT, O_EXCL, O_RDONLY, O_RDWR, O_TRUNC, O_WRONLY,
	PROT_EXEC, PROT_NONE, PROT_READ, PROT_WRITE, SIGKILL, SIGSTOP, SIGTERM, SYS_BRK, SYS_CHDIR,
	SYS_CLOSE, SYS_EXIT, SYS_EXIT_GROUP, SYS_GETCWD, SYS_GETPID, SYS_GETUID, SYS_MMAP, SYS_OPEN,
	SYS_READ, SYS_STAT, SYS_UNAME, SYS_WRITE, S_IFCHR, S_IFDIR, S_IFMT, S_IFREG,
};
pub use vmbus::{
	GpadlDescriptor, HvHypercallInput, HvHypercallResult, HvPostedMessage, HvTlbFlushRecord,
	HypercallDispatcher, VmBusChannel, VmBusChannelOffer, VmBusChannelState, VmBusDeviceType,
	VmBusGuid, VmBusManager, VmBusPacket, VmBusRingBuffer, VmPacketDescriptor,
	HV_CALL_FLUSH_VIRTUAL_ADDRESS_LIST, HV_CALL_FLUSH_VIRTUAL_ADDRESS_SPACE,
	HV_CALL_NOTIFY_LONG_SPIN_WAIT, HV_CALL_POST_MESSAGE, HV_CALL_SEND_SYNTHETIC_CLUSTER_IPI,
	HV_CALL_SIGNAL_EVENT, HV_FLUSH_ALL_PROCESSORS, HV_FLUSH_ALL_VIRTUAL_ADDRESS_SPACES,
	HV_FLUSH_NON_GLOBAL_MAPPINGS_ONLY, HV_MESSAGE_PAYLOAD_BYTE_COUNT, HV_STATUS_ACCESS_DENIED,
	HV_STATUS_INSUFFICIENT_BUFFERS, HV_STATUS_INVALID_ALIGNMENT, HV_STATUS_INVALID_CONNECTION_ID,
	HV_STATUS_INVALID_HYPERCALL_CODE, HV_STATUS_INVALID_HYPERCALL_INPUT,
	HV_STATUS_INVALID_PARAMETER, HV_STATUS_INVALID_PORT_ID, HV_STATUS_INVALID_VP_INDEX,
	HV_STATUS_SUCCESS, VMBUS_DATA_PACKET_FLAG_COMPLETION_REQUESTED, VMBUS_GUID_HEARTBEAT,
	VMBUS_GUID_NETVSC, VMBUS_GUID_SHUTDOWN, VMBUS_GUID_STORVSC, VMBUS_GUID_SYNTHHID,
	VMBUS_GUID_SYNTHVID, VMBUS_GUID_TIMESYNC, VMBUS_MIN_RING_SIZE, VMBUS_PACKET_ALIGN,
	VMPACKET_ADDITIONAL_DATA, VMPACKET_ADD_XFER_PAGESET, VMPACKET_CANCEL_REQUEST, VMPACKET_COMP,
	VMPACKET_DATA_INBAND, VMPACKET_DATA_USING_ADDITIONAL_PKT, VMPACKET_DATA_USING_GPADL,
	VMPACKET_DATA_USING_GPA_DIRECT, VMPACKET_DATA_USING_XFER_PAGES, VMPACKET_ESTABLISH_GPADL,
	VMPACKET_HEADER_SIZE, VMPACKET_INVALID, VMPACKET_RM_XFER_PAGESET, VMPACKET_SYNCH,
	VMPACKET_TEARDOWN_GPADL, VMPACKET_TRAILER_SIZE,
};

/// Common error type shared across Hyper-V VMBus (`vmbus.sys`), Hypercalls (`winhv.sys`),
/// and WSL1 (`lxcore.sys`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VirtHypervError {
	InvalidParameter,
	InsufficientResources,
	RingBufferFull,
	CorruptRingBuffer,
	ChannelNotFound,
	ChannelAlreadyOpen,
	ChannelNotOpen,
	ChannelClosed,
	GpadlNotFound,
	NotFound,
	AlreadyExists,
	ProcessNotFound,
}

impl VirtHypervError {
	/// Maps this virtualization driver error to its canonical Windows `NTSTATUS` code.
	pub const fn to_ntstatus(self) -> u32 {
		match self {
			Self::InvalidParameter => 0xC000_000D,      // STATUS_INVALID_PARAMETER
			Self::InsufficientResources => 0xC000_009A, // STATUS_INSUFFICIENT_RESOURCES
			Self::RingBufferFull => 0xC000_009A,        // STATUS_INSUFFICIENT_RESOURCES
			Self::CorruptRingBuffer => 0xC000_0102,     // STATUS_FILE_CORRUPT_ERROR
			Self::ChannelNotFound => 0xC000_0034,       // STATUS_OBJECT_NAME_NOT_FOUND
			Self::ChannelAlreadyOpen => 0xC000_0035,    // STATUS_OBJECT_NAME_COLLISION
			Self::ChannelNotOpen => 0xC000_00A3,        // STATUS_DEVICE_NOT_READY
			Self::ChannelClosed => 0xC000_0120,         // STATUS_CANCELLED
			Self::GpadlNotFound => 0xC000_0225,         // STATUS_NOT_FOUND
			Self::NotFound => 0xC000_0034,              // STATUS_OBJECT_NAME_NOT_FOUND
			Self::AlreadyExists => 0xC000_0035,         // STATUS_OBJECT_NAME_COLLISION
			Self::ProcessNotFound => 0xC000_000B,       // STATUS_INVALID_CID
		}
	}
}

impl fmt::Display for VirtHypervError {
	fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
		match self {
			Self::InvalidParameter => f.write_str("invalid parameter"),
			Self::InsufficientResources => f.write_str("insufficient resources"),
			Self::RingBufferFull => f.write_str("vmbus ring buffer full"),
			Self::CorruptRingBuffer => f.write_str("corrupt vmbus ring buffer"),
			Self::ChannelNotFound => f.write_str("vmbus channel not found"),
			Self::ChannelAlreadyOpen => f.write_str("vmbus channel already open"),
			Self::ChannelNotOpen => f.write_str("vmbus channel not open"),
			Self::ChannelClosed => f.write_str("vmbus channel closed"),
			Self::GpadlNotFound => f.write_str("vmbus gpadl not found"),
			Self::NotFound => f.write_str("object not found"),
			Self::AlreadyExists => f.write_str("object already exists"),
			Self::ProcessNotFound => f.write_str("pico process not found"),
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use alloc::vec;
	use alloc::vec::Vec;

	#[test]
	fn vmbus_ring_buffer_framing_alignment_and_wraparound() {
		let mut ring = VmBusRingBuffer::new(VMBUS_MIN_RING_SIZE).expect("create 4 KiB ring");
		assert_eq!(ring.capacity(), 4096);
		assert_eq!(ring.available_read(), 0);
		assert!(ring.read_packet().unwrap().is_none());

		// Write unaligned payload (5 bytes -> padded to 8 bytes; total 16 + 8 + 8 = 32 bytes).
		ring.write_packet(
			VMPACKET_DATA_INBAND,
			VMBUS_DATA_PACKET_FLAG_COMPLETION_REQUESTED,
			0x1122_3344_5566_7788,
			b"hello",
		)
		.expect("write first packet");
		assert_eq!(ring.write_index(), 32);

		let pkt = ring.read_packet().unwrap().expect("read first packet");
		assert_eq!(pkt.descriptor.packet_type, VMPACKET_DATA_INBAND);
		assert_eq!(pkt.descriptor.data_offset8, 2);
		assert_eq!(pkt.descriptor.length8, 3); // (16 + 8) / 8
		assert_eq!(
			pkt.descriptor.flags,
			VMBUS_DATA_PACKET_FLAG_COMPLETION_REQUESTED
		);
		assert_eq!(pkt.descriptor.trans_id, 0x1122_3344_5566_7788);
		assert_eq!(&pkt.payload[..5], b"hello");
		assert_eq!(&pkt.payload[5..], &[0, 0, 0]);
		assert_eq!(pkt.prev_write_index, 0);
		assert_eq!(ring.read_index(), 32);

		// Drive wrap-around across the 4096-byte boundary with 1000-byte payloads.
		let blob: Vec<u8> = (0..1000).map(|i| (i % 251) as u8).collect();
		for round in 0u64..10 {
			let prev_w = ring.write_index() as u64;
			ring.write_packet(VMPACKET_COMP, 0, round + 1, &blob)
				.expect("write wrap packet");
			let got = ring.read_packet().unwrap().expect("read wrap packet");
			assert_eq!(got.descriptor.packet_type, VMPACKET_COMP);
			assert_eq!(got.descriptor.trans_id, round + 1);
			assert_eq!(got.payload, blob);
			assert_eq!(got.prev_write_index, prev_w);
		}
		assert_eq!(ring.available_read(), 0);

		// Fill until RingBufferFull and verify pending_send_sz is recorded.
		let mut count = 0usize;
		loop {
			match ring.write_packet(VMPACKET_DATA_INBAND, 0, count as u64, &blob) {
				Ok(()) => count += 1,
				Err(VirtHypervError::RingBufferFull) => break,
				Err(e) => panic!("unexpected error: {e}"),
			}
		}
		assert!(count >= 3);
		assert_eq!(ring.pending_send_sz(), VmBusRingBuffer::framed_size(blob.len()) as u32);
	}

	#[test]
	fn vmbus_manager_offers_gpadls_and_bidirectional_packets() {
		let mut mgr = VmBusManager::new();
		let types = [
			VmBusDeviceType::NetVsc,
			VmBusDeviceType::StorVsc,
			VmBusDeviceType::SynthHid,
			VmBusDeviceType::SynthVid,
			VmBusDeviceType::Heartbeat,
			VmBusDeviceType::TimeSync,
			VmBusDeviceType::Shutdown,
		];
		let mut ids = Vec::new();
		for (i, dev) in types.iter().enumerate() {
			let inst = VmBusGuid([i as u8; 16]);
			let id = mgr
				.offer_channel(*dev, inst, 0x200 + i as u32, i as u8)
				.expect("offer channel");
			ids.push(id);
		}
		assert_eq!(mgr.list_offers().len(), 7);
		assert_eq!(mgr.channels_by_type(VmBusDeviceType::NetVsc), vec![ids[0]]);
		assert_eq!(
			VmBusDeviceType::from_guid(VMBUS_GUID_STORVSC),
			VmBusDeviceType::StorVsc
		);

		let net_id = ids[0];
		// Sending before open fails.
		assert_eq!(
			mgr.send_packet(net_id, VMPACKET_DATA_INBAND, 0, 1, b"nope"),
			Err(VirtHypervError::ChannelNotOpen)
		);

		let ring_gpadl = mgr
			.open_channel(net_id, 4096, 4096, b"netvsc-init")
			.expect("open netvsc");
		assert!(ring_gpadl >= 1);

		// Register an extra data GPADL (e.g. NetVSC receive buffer).
		let rx_gpadl = mgr
			.establish_gpadl(net_id, 0, 16384, vec![0x5000, 0x5001, 0x5002, 0x5003])
			.expect("establish gpadl");
		assert_ne!(rx_gpadl, ring_gpadl);
		assert_eq!(mgr.get_channel(net_id).unwrap().gpadls.len(), 2);

		// Guest -> Host request, Host -> Guest completion.
		mgr.send_packet(
			net_id,
			VMPACKET_DATA_INBAND,
			VMBUS_DATA_PACKET_FLAG_COMPLETION_REQUESTED,
			42,
			b"RNDIS_INIT",
		)
		.expect("guest send");
		let host_got = mgr
			.host_recv_packet(net_id)
			.unwrap()
			.expect("host recv");
		assert_eq!(host_got.descriptor.trans_id, 42);
		assert_eq!(&host_got.payload[..10], b"RNDIS_INIT");

		mgr.host_send_packet(net_id, VMPACKET_COMP, 0, 42, b"RNDIS_OK")
			.expect("host comp");
		let guest_got = mgr.recv_packet(net_id).unwrap().expect("guest recv");
		assert_eq!(guest_got.descriptor.packet_type, VMPACKET_COMP);
		assert_eq!(guest_got.descriptor.trans_id, 42);
		assert_eq!(guest_got.payload, b"RNDIS_OK");

		mgr.teardown_gpadl(net_id, rx_gpadl).expect("teardown gpadl");
		assert_eq!(mgr.get_channel(net_id).unwrap().gpadls.len(), 1);

		mgr.close_channel(net_id).expect("close channel");
		assert_eq!(
			mgr.get_channel(net_id).unwrap().offer.state,
			VmBusChannelState::Closed
		);
		assert_eq!(
			mgr.send_packet(net_id, VMPACKET_DATA_INBAND, 0, 43, b"after"),
			Err(VirtHypervError::ChannelNotOpen)
		);
	}

	#[test]
	fn hypercall_dispatcher_handles_all_six_tlfs_calls() {
		let mut hv = HypercallDispatcher::new(8);
		hv.register_message_connection(1);
		hv.register_event_connection(7);

		// 1. HvCallPostMessage (0x005C) via raw TLFS encoding
		let mut post_buf = Vec::new();
		post_buf.extend_from_slice(&1u32.to_le_bytes()); // connection_id
		post_buf.extend_from_slice(&0u32.to_le_bytes()); // reserved
		post_buf.extend_from_slice(&0x0001u32.to_le_bytes()); // message_type
		post_buf.extend_from_slice(&5u32.to_le_bytes()); // payload_size
		post_buf.extend_from_slice(b"vmbus");
		let ctl = HvHypercallInput {
			call_code: HV_CALL_POST_MESSAGE,
			fast: false,
			rep_count: 0,
			rep_start_index: 0,
		}
		.encode();
		assert_eq!(hv.dispatch_raw(0, ctl, &post_buf).status, HV_STATUS_SUCCESS);
		let msg = hv.pop_message(1).expect("posted message");
		assert_eq!(msg.message_type, 1);
		assert_eq!(msg.payload, b"vmbus");

		// 2. HvCallSignalEvent (0x005D)
		let mut sig_buf = [0u8; 8];
		sig_buf[0..4].copy_from_slice(&7u32.to_le_bytes());
		sig_buf[4..6].copy_from_slice(&3u16.to_le_bytes());
		let sig_ctl = HvHypercallInput {
			call_code: HV_CALL_SIGNAL_EVENT,
			fast: true,
			rep_count: 0,
			rep_start_index: 0,
		}
		.encode();
		assert_eq!(hv.dispatch_raw(0, sig_ctl, &sig_buf).status, HV_STATUS_SUCCESS);
		assert_eq!(hv.pop_event(7), Some(3));

		// 3. HvCallFlushVirtualAddressSpace (0x0002)
		let res = hv.flush_virtual_address_space(0x1A000, HV_FLUSH_ALL_PROCESSORS, 0);
		assert_eq!(res.status, HV_STATUS_SUCCESS);

		// 4. HvCallFlushVirtualAddressList (0x0003) via raw dispatch with rep_count=2
		let mut list_buf = Vec::new();
		list_buf.extend_from_slice(&0x2B000u64.to_le_bytes());
		list_buf.extend_from_slice(&0u64.to_le_bytes());
		list_buf.extend_from_slice(&0b11u64.to_le_bytes());
		list_buf.extend_from_slice(&0xFFFF_8000_0000_1000u64.to_le_bytes());
		list_buf.extend_from_slice(&0xFFFF_8000_0000_2000u64.to_le_bytes());
		let list_ctl = HvHypercallInput {
			call_code: HV_CALL_FLUSH_VIRTUAL_ADDRESS_LIST,
			fast: false,
			rep_count: 2,
			rep_start_index: 0,
		}
		.encode();
		let list_res = hv.dispatch_raw(0, list_ctl, &list_buf);
		assert_eq!(list_res.status, HV_STATUS_SUCCESS);
		assert_eq!(list_res.reps_completed, 2);
		assert_eq!(hv.tlb_flushes().len(), 2);
		assert_eq!(hv.tlb_flushes()[1].gva_ranges.len(), 2);

		// 5. HvCallNotifyLongSpinWait (0x0008)
		let spin_res = hv.notify_long_spin_wait(2, 4096);
		assert_eq!(spin_res.status, HV_STATUS_SUCCESS);
		assert_eq!(hv.spin_wait_stats(2), (1, 4096));

		// 6. HvCallSendSyntheticClusterIpi (0x000B)
		let ipi_res = hv.send_synthetic_cluster_ipi(0x30, 0b0101);
		assert_eq!(ipi_res.status, HV_STATUS_SUCCESS);
		assert_eq!(hv.pop_ipi(0), Some(0x30));
		assert_eq!(hv.pop_ipi(1), None);
		assert_eq!(hv.pop_ipi(2), Some(0x30));

		// Error cases
		assert_eq!(
			hv.post_message(999, 1, b"x").status,
			HV_STATUS_INVALID_CONNECTION_ID
		);
		assert_eq!(
			hv.send_synthetic_cluster_ipi(0x30, 1u64 << 20).status,
			HV_STATUS_INVALID_VP_INDEX
		);
		assert_eq!(hv.dispatch_raw(0, 0xFFFF, &[]).status, HV_STATUS_INVALID_HYPERCALL_CODE);
	}

	#[test]
	fn lxcore_pico_process_syscalls_and_vfs_bridge() {
		let mut lx = LxInstance::new("vibeos-wsl");
		lx.mkdir("/home", 0o755).unwrap();
		lx.mkdir("/home/vida", 0o755).unwrap();
		assert_eq!(
			nt_path_for_linux_path("/mnt/c/Windows/System32"),
			"\\??\\C:\\Windows\\System32"
		);
		assert_eq!(
			nt_path_for_linux_path("/home/vida/test.txt"),
			"\\??\\LxRoot\\home\\vida\\test.txt"
		);

		let pid = lx
			.spawn_pico_process(0, 1000, 1000, "/home/vida", &[("HOME", "/home/vida")])
			.expect("spawn pico process");

		// SYS_GETPID & SYS_GETUID
		let r_pid = lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: SYS_GETPID,
				..Default::default()
			},
		);
		assert_eq!(r_pid.rax, pid as i64);
		assert_eq!(r_pid.nt_status, 0);

		let r_uid = lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: SYS_GETUID,
				..Default::default()
			},
		);
		assert_eq!(r_uid.rax, 1000);

		// SYS_BRK: query then grow heap by 8192 bytes
		let brk0 = lx
			.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_BRK,
					rdi: 0,
					..Default::default()
				},
			)
			.rax as u64;
		let brk1 = lx
			.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_BRK,
					rdi: brk0 + 8192,
					..Default::default()
				},
			)
			.rax as u64;
		assert_eq!(brk1, brk0 + 8192);

		// SYS_UNAME into brk buffer
		let r_uname = lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: SYS_UNAME,
				rdi: brk0,
				..Default::default()
			},
		);
		assert_eq!(r_uname.rax, 0);
		let uts_raw = lx.process(pid).unwrap().read_user_bytes(brk0, LX_UTSNAME_BYTES).unwrap();
		assert!(uts_raw[0..5] == *b"Linux");
		assert!(uts_raw[65..75] == *b"vibeos-wsl");

		// SYS_GETCWD & SYS_CHDIR
		let cwd_buf = brk0 + 512;
		let r_cwd = lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: SYS_GETCWD,
				rdi: cwd_buf,
				rsi: 256,
				..Default::default()
			},
		);
		assert_eq!(r_cwd.rax, 11); // "/home/vida\0"
		assert_eq!(
			lx.process(pid).unwrap().read_user_cstr(cwd_buf, 256).unwrap(),
			"/home/vida"
		);

		let tmp_path_addr = brk0 + 1024;
		lx.process_mut(pid)
			.unwrap()
			.write_user_bytes(tmp_path_addr, b"/tmp\0")
			.unwrap();
		assert_eq!(
			lx.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_CHDIR,
					rdi: tmp_path_addr,
					..Default::default()
				}
			)
			.rax,
			0
		);

		// SYS_OPEN (O_CREAT | O_RDWR) -> SYS_WRITE -> SYS_CLOSE -> SYS_STAT -> SYS_OPEN -> SYS_READ
		let file_path_addr = brk0 + 1280;
		lx.process_mut(pid)
			.unwrap()
			.write_user_bytes(file_path_addr, b"hello.txt\0")
			.unwrap();
		let fd = lx
			.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_OPEN,
					rdi: file_path_addr,
					rsi: (O_CREAT | O_RDWR) as u64,
					rdx: 0o644,
					..Default::default()
				},
			)
			.rax;
		assert_eq!(fd, 3);

		let payload_addr = brk0 + 1536;
		lx.process_mut(pid)
			.unwrap()
			.write_user_bytes(payload_addr, b"WSL1 Pico-Process")
			.unwrap();
		assert_eq!(
			lx.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_WRITE,
					rdi: fd as u64,
					rsi: payload_addr,
					rdx: 17,
					..Default::default()
				}
			)
			.rax,
			17
		);
		assert_eq!(
			lx.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_CLOSE,
					rdi: fd as u64,
					..Default::default()
				}
			)
			.rax,
			0
		);

		// SYS_STAT verifies file size = 17
		let stat_addr = brk0 + 2048;
		assert_eq!(
			lx.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_STAT,
					rdi: file_path_addr,
					rsi: stat_addr,
					..Default::default()
				}
			)
			.rax,
			0
		);
		let stat_bytes = lx
			.process(pid)
			.unwrap()
			.read_user_bytes(stat_addr, LX_STAT_BYTES)
			.unwrap();
		let st_size = i64::from_le_bytes(stat_bytes[48..56].try_into().unwrap());
		assert_eq!(st_size, 17);

		// SYS_MMAP anonymous + file-backed readback
		let mmap_addr = lx
			.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_MMAP,
					rdi: 0,
					rsi: 4096,
					rdx: (PROT_READ | PROT_WRITE) as u64,
					r10: (MAP_PRIVATE | MAP_ANONYMOUS) as u64,
					r8: (-1i64) as u64,
					r9: 0,
				},
			)
			.rax as u64;
		assert!(mmap_addr >= LX_DEFAULT_MMAP_BASE);

		let fd2 = lx
			.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_OPEN,
					rdi: file_path_addr,
					rsi: O_RDONLY as u64,
					rdx: 0,
					..Default::default()
				},
			)
			.rax;
		let read_n = lx
			.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_READ,
					rdi: fd2 as u64,
					rsi: mmap_addr,
					rdx: 64,
					..Default::default()
				},
			)
			.rax;
		assert_eq!(read_n, 17);
		assert_eq!(
			lx.process(pid).unwrap().read_user_bytes(mmap_addr, 17).unwrap(),
			b"WSL1 Pico-Process"
		);

		// Write to stdout (fd 1)
		assert_eq!(
			lx.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_WRITE,
					rdi: 1,
					rsi: mmap_addr,
					rdx: 17,
					..Default::default()
				}
			)
			.rax,
			17
		);
		assert_eq!(lx.process(pid).unwrap().stdout_buf, b"WSL1 Pico-Process");

		// Unimplemented syscall returns -ENOSYS and STATUS_NOT_IMPLEMENTED
		let r_nosys = lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: 9999,
				..Default::default()
			},
		);
		assert_eq!(r_nosys.rax, -ENOSYS);
		assert_eq!(r_nosys.nt_status, 0xC000_0002);

		// Signals & SYS_EXIT_GROUP
		lx.send_signal(pid, SIGTERM).unwrap();
		assert_eq!(lx.process(pid).unwrap().next_deliverable_signal(), Some(SIGTERM));

		let r_exit = lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: SYS_EXIT_GROUP,
				rdi: 0,
				..Default::default()
			},
		);
		assert!(r_exit.process_exited);
		assert_eq!(lx.process(pid).unwrap().state, PicoProcessState::Exited(0));
	}

	#[test]
	fn integration_wsl_output_over_vmbus_and_hypercall_signal() {
		let mut vmbus = VmBusManager::new();
		let mut hv = HypercallDispatcher::new(4);
		let mut lx = LxInstance::new("vibeos-host");

		let ch_id = vmbus
			.offer_channel(VmBusDeviceType::NetVsc, VmBusGuid([0xAA; 16]), 10, 0)
			.unwrap();
		vmbus.open_channel(ch_id, 4096, 4096, b"").unwrap();
		hv.register_event_connection(10);

		let pid = lx.spawn_pico_process(0, 0, 0, "/", &[]).unwrap();
		let buf = lx
			.dispatch_syscall(
				pid,
				LxSyscallFrame {
					rax: SYS_MMAP,
					rdi: 0,
					rsi: 4096,
					rdx: (PROT_READ | PROT_WRITE) as u64,
					r10: (MAP_PRIVATE | MAP_ANONYMOUS) as u64,
					r8: (-1i64) as u64,
					r9: 0,
				},
			)
			.rax as u64;
		lx.process_mut(pid)
			.unwrap()
			.write_user_bytes(buf, b"ping-hyperv")
			.unwrap();
		lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: SYS_WRITE,
				rdi: 1,
				rsi: buf,
				rdx: 11,
				..Default::default()
			},
		);

		let out = lx.process(pid).unwrap().stdout_buf.clone();
		vmbus
			.send_packet(ch_id, VMPACKET_DATA_INBAND, 0, 100, &out)
			.unwrap();
		assert_eq!(hv.signal_event(10, 0).status, HV_STATUS_SUCCESS);

		assert_eq!(hv.pop_event(10), Some(0));
		let pkt = vmbus.host_recv_packet(ch_id).unwrap().unwrap();
		assert_eq!(&pkt.payload[..11], b"ping-hyperv");

		// Cleanly exit Pico-process via SYS_EXIT
		let ex = lx.dispatch_syscall(
			pid,
			LxSyscallFrame {
				rax: SYS_EXIT,
				rdi: 42,
				..Default::default()
			},
		);
		assert!(ex.process_exited);
		assert_eq!(lx.process(pid).unwrap().state, PicoProcessState::Exited(42));
	}
}
