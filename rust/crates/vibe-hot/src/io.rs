//! C-ABI WASM exports wrapping `vibe-io`: Wisp v2.1 + VLAN 0xE6 packet encode/decode,
//! IEEE CRC32, MBR partition parsing, FAT BPB parsing, and NTFS boot/data-run/LZNT1 helpers.

use vibe_io::block::partition::{crc32_ieee, parse_mbr_sector};
use vibe_io::fs::fat::{FatBpb, FatType};
use vibe_io::fs::ntfs::{NtfsBootSector, decode_runs, lznt1_decompress};
use vibe_io::net::wisp::{StreamType, VlanCommand, VlanEvent, WispPacket};

use crate::set_result;

fn parse_stream_type(code: u32) -> Option<StreamType> {
	StreamType::from_u8(code as u8).ok()
}

// ---------------------------------------------------------------------------
// Wisp v2.1 + VLAN 0xE6 packet encode / decode
// ---------------------------------------------------------------------------

/// Encodes a Wisp `CONNECT` packet into the shared result buffer.
/// `stream_type`: `1` = TCP, `2` = UDP, `3` = Term.
///
/// # Safety
/// `host_ptr` must be valid for `host_len` readable bytes when `host_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_net_pkt_encode_connect(
	stream_id: u32,
	stream_type: u32,
	port: u16,
	host_ptr: *const u8,
	host_len: usize,
) -> i32 {
	let Some(st) = parse_stream_type(stream_type) else {
		return -1;
	};
	let host_bytes = if host_ptr.is_null() || host_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(host_ptr, host_len) }
	};
	let Ok(host) = std::str::from_utf8(host_bytes) else {
		return -1;
	};
	let pkt = WispPacket::Connect {
		stream_id,
		stream_type: st,
		port,
		host: host.to_string(),
	};
	set_result(pkt.encode())
}

/// Encodes a Wisp `DATA` packet into the shared result buffer.
///
/// # Safety
/// `payload_ptr` must be valid for `payload_len` readable bytes when `payload_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_net_pkt_encode_data(
	stream_id: u32,
	payload_ptr: *const u8,
	payload_len: usize,
) -> i32 {
	let payload = if payload_ptr.is_null() || payload_len == 0 {
		Vec::new()
	} else {
		unsafe { std::slice::from_raw_parts(payload_ptr, payload_len) }.to_vec()
	};
	let pkt = WispPacket::Data { stream_id, payload };
	set_result(pkt.encode())
}

/// Encodes a Wisp `CLOSE` packet into the shared result buffer.
#[unsafe(no_mangle)]
pub extern "C" fn hot_net_pkt_encode_close(stream_id: u32, reason: u8) -> i32 {
	let pkt = WispPacket::Close { stream_id, reason };
	set_result(pkt.encode())
}

/// Encodes a VLAN 0xE6 `JOIN` command packet into the shared result buffer.
///
/// # Safety
/// `room_ptr`, `name_ptr`, and `key_ptr` must be valid for their respective lengths when non-zero.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_net_pkt_encode_vlan_join(
	room_ptr: *const u8,
	room_len: usize,
	name_ptr: *const u8,
	name_len: usize,
	key_ptr: *const u8,
	key_len: usize,
) -> i32 {
	let room_bytes = if room_ptr.is_null() || room_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(room_ptr, room_len) }
	};
	let name_bytes = if name_ptr.is_null() || name_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(name_ptr, name_len) }
	};
	let (Ok(room), Ok(name)) = (std::str::from_utf8(room_bytes), std::str::from_utf8(name_bytes)) else {
		return -1;
	};
	let mut client_key = [0u8; 16];
	if !key_ptr.is_null() && key_len > 0 {
		let src = unsafe { std::slice::from_raw_parts(key_ptr, key_len.min(16)) };
		client_key[..src.len()].copy_from_slice(src);
	}
	let pkt = VlanCommand::Join {
		room: room.to_string(),
		name: name.to_string(),
		client_key,
	}
	.to_packet();
	set_result(pkt.encode())
}

/// Encodes a VLAN 0xE6 `LISTEN` command packet into the shared result buffer.
/// `proto`: `1` = TCP, `2` = UDP.
#[unsafe(no_mangle)]
pub extern "C" fn hot_net_pkt_encode_vlan_listen(proto: u32, port: u16) -> i32 {
	let Some(st) = parse_stream_type(proto) else {
		return -1;
	};
	let pkt = VlanCommand::Listen { proto: st, port }.to_packet();
	set_result(pkt.encode())
}

/// Decodes any Wisp v1 / v2.1 wire packet.
///
/// Writes 4 `u32` metadata values to `out_meta` (if non-null):
/// - `meta[0]`: packet tag (`1`=Connect, `2`=Data, `3`=Continue, `4`=Close, `5`=Info, `6`=Lane,
///   `0xE2`=Credit, `0xE4`=UploadCredit, `0xE5`=TwispResize, `0xE6`=Vlan)
/// - `meta[1]`: `stream_id`
/// - `meta[2]`: field 1 (`stream_type` / `buffer_remaining` / `reason` / `major` / `lane_index` /
///   `limit_lo` / `rows` / `vlan_op`)
/// - `meta[3]`: field 2 (`port` / `minor` / `limit_hi` / `cols`)
///
/// Variable payload (host UTF-8 for Connect, data bytes for Data, body bytes for Vlan, raw
/// extensions for Info) is stored in the shared result buffer and its byte length is returned,
/// or `-1` on decode error.
///
/// # Safety
/// `pkt_ptr` must be valid for `pkt_len` readable bytes; `out_meta` if non-null must fit 4 `u32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_net_pkt_decode(
	pkt_ptr: *const u8,
	pkt_len: usize,
	out_meta: *mut u32,
) -> i32 {
	if pkt_ptr.is_null() || pkt_len == 0 {
		return -1;
	}
	let bytes = unsafe { std::slice::from_raw_parts(pkt_ptr, pkt_len) };
	let Ok(pkt) = WispPacket::decode(bytes) else {
		return -1;
	};
	let (tag, stream_id, f1, f2, payload): (u32, u32, u32, u32, Vec<u8>) = match pkt {
		WispPacket::Connect {
			stream_id,
			stream_type,
			port,
			host,
		} => (1, stream_id, stream_type as u32, port as u32, host.into_bytes()),
		WispPacket::Data { stream_id, payload } => (2, stream_id, 0, 0, payload),
		WispPacket::Continue {
			stream_id,
			buffer_remaining,
		} => (3, stream_id, buffer_remaining, 0, Vec::new()),
		WispPacket::Close { stream_id, reason } => (4, stream_id, reason as u32, 0, Vec::new()),
		WispPacket::Info(info) => {
			let mut ext_buf = Vec::new();
			for ext in &info.extensions {
				ext_buf.push(ext.id);
				ext_buf.extend_from_slice(&(ext.payload.len() as u32).to_le_bytes());
				ext_buf.extend_from_slice(&ext.payload);
			}
			(
				5,
				0,
				info.major as u32,
				info.minor as u32,
				ext_buf,
			)
		}
		WispPacket::Lane { index } => (6, 0, index as u32, 0, Vec::new()),
		WispPacket::Credit { stream_id, limit } => (
			0xE2,
			stream_id,
			limit as u32,
			(limit >> 32) as u32,
			Vec::new(),
		),
		WispPacket::UploadCredit { stream_id, limit } => (
			0xE4,
			stream_id,
			limit as u32,
			(limit >> 32) as u32,
			Vec::new(),
		),
		WispPacket::TwispResize {
			stream_id,
			rows,
			cols,
		} => (0xE5, stream_id, rows as u32, cols as u32, Vec::new()),
		WispPacket::Vlan {
			stream_id,
			op,
			body,
		} => (0xE6, stream_id, op as u32, 0, body),
	};
	if !out_meta.is_null() {
		let m = unsafe { std::slice::from_raw_parts_mut(out_meta, 4) };
		m[0] = tag;
		m[1] = stream_id;
		m[2] = f1;
		m[3] = f2;
	}
	set_result(payload)
}

/// Decodes a server-to-client VLAN 0xE6 `ACCEPT` event body.
///
/// Writes 6 `u32`s to `out_fields` (if non-null):
/// `[stream_id, proto, src_vip_be_u32, src_port, dst_vip_be_u32, dst_port]`.
/// Returns `0` on success, `-1` if the event is not `VlanEvent::Accept` or is invalid.
///
/// # Safety
/// `body_ptr` must be valid for `body_len` bytes when `body_len > 0`;
/// `out_fields` if non-null must fit 6 `u32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_net_pkt_decode_vlan_accept(
	stream_id: u32,
	op: u8,
	body_ptr: *const u8,
	body_len: usize,
	out_fields: *mut u32,
) -> i32 {
	let body = if body_ptr.is_null() || body_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(body_ptr, body_len) }
	};
	let Ok(ev) = VlanEvent::decode(stream_id, op, body) else {
		return -1;
	};
	match ev {
		VlanEvent::Accept {
			stream_id,
			proto,
			src_vip,
			src_port,
			dst_vip,
			dst_port,
		} => {
			if !out_fields.is_null() {
				let out = unsafe { std::slice::from_raw_parts_mut(out_fields, 6) };
				out[0] = stream_id;
				out[1] = proto as u32;
				out[2] = u32::from_be_bytes(src_vip.octets());
				out[3] = src_port as u32;
				out[4] = u32::from_be_bytes(dst_vip.octets());
				out[5] = dst_port as u32;
			}
			0
		}
		_ => -1,
	}
}

// ---------------------------------------------------------------------------
// Block / FAT / NTFS fast path helpers
// ---------------------------------------------------------------------------

/// Computes IEEE 802.3 CRC32 over a byte slice.
///
/// # Safety
/// `data_ptr` must be valid for `data_len` readable bytes when `data_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_io_crc32_ieee(data_ptr: *const u8, data_len: usize) -> u32 {
	if data_ptr.is_null() || data_len == 0 {
		return crc32_ieee(&[]);
	}
	let slice = unsafe { std::slice::from_raw_parts(data_ptr, data_len) };
	crc32_ieee(slice)
}

/// Parses a 512-byte MBR sector.
///
/// If `out_entries` is non-null, writes 18 `u64`s:
/// `[disk_signature, is_protective_gpt (0/1), (status, partition_type, start_lba, sector_count) * 4]`.
/// Returns the count of non-empty primary partitions (`0..=4`), or `-1` on invalid MBR.
///
/// # Safety
/// `sector_ptr` must be valid for `sector_len` bytes; `out_entries` if non-null must fit 18 `u64`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_io_parse_mbr(
	sector_ptr: *const u8,
	sector_len: usize,
	out_entries: *mut u64,
) -> i32 {
	if sector_ptr.is_null() || sector_len < 512 {
		return -1;
	}
	let slice = unsafe { std::slice::from_raw_parts(sector_ptr, sector_len) };
	let Ok(mbr) = parse_mbr_sector(slice) else {
		return -1;
	};
	if !out_entries.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_entries, 18) };
		out[0] = mbr.disk_signature as u64;
		out[1] = if mbr.is_protective_gpt { 1 } else { 0 };
		for (i, p) in mbr.primary.iter().enumerate() {
			let base = 2 + i * 4;
			out[base] = p.status as u64;
			out[base + 1] = p.partition_type as u64;
			out[base + 2] = p.start_lba;
			out[base + 3] = p.sector_count;
		}
	}
	mbr.primary.iter().filter(|p| !p.is_empty()).count() as i32
}

/// Parses a 512-byte FAT12/16/32 boot sector BPB.
///
/// If `out_fields` is non-null, writes 12 `u32`s:
/// `[fat_type (12/16/32), bytes_per_sector, sectors_per_cluster, cluster_bytes, reserved_sectors,
///   num_fats, root_entry_count, total_sectors, fat_size_sectors, root_dir_sectors,
///   first_data_sector, root_cluster]`.
/// Stores the UTF-8 volume label in the shared result buffer and returns its byte length, or `-1` on error.
///
/// # Safety
/// `boot_ptr` must be valid for `boot_len` bytes; `out_fields` if non-null must fit 12 `u32`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_io_parse_fat_bpb(
	boot_ptr: *const u8,
	boot_len: usize,
	out_fields: *mut u32,
) -> i32 {
	if boot_ptr.is_null() || boot_len < 512 {
		return -1;
	}
	let slice = unsafe { std::slice::from_raw_parts(boot_ptr, boot_len) };
	let Ok(bpb) = FatBpb::parse(slice) else {
		return -1;
	};
	if !out_fields.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_fields, 12) };
		out[0] = match bpb.fat_type {
			FatType::Fat12 => 12,
			FatType::Fat16 => 16,
			FatType::Fat32 => 32,
		};
		out[1] = bpb.bytes_per_sector;
		out[2] = bpb.sectors_per_cluster;
		out[3] = bpb.cluster_bytes as u32;
		out[4] = bpb.reserved_sectors;
		out[5] = bpb.num_fats;
		out[6] = bpb.root_entry_count;
		out[7] = bpb.total_sectors;
		out[8] = bpb.fat_size_sectors;
		out[9] = bpb.root_dir_sectors;
		out[10] = bpb.first_data_sector;
		out[11] = bpb.root_cluster;
	}
	set_result(bpb.volume_label.into_bytes())
}

/// Parses a 512-byte NTFS `$Boot` sector.
///
/// If `out_fields` is non-null, writes 9 `u64`s:
/// `[bytes_per_sector, sectors_per_cluster, cluster_bytes, total_sectors, mft_lcn,
///   mft_mirr_lcn, record_bytes, index_bytes, volume_serial]`.
/// Returns `0` on success, `-1` on error.
///
/// # Safety
/// `boot_ptr` must be valid for `boot_len` bytes; `out_fields` if non-null must fit 9 `u64`s.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_io_parse_ntfs_boot(
	boot_ptr: *const u8,
	boot_len: usize,
	out_fields: *mut u64,
) -> i32 {
	if boot_ptr.is_null() || boot_len < 512 {
		return -1;
	}
	let slice = unsafe { std::slice::from_raw_parts(boot_ptr, boot_len) };
	let Ok(boot) = NtfsBootSector::parse(slice) else {
		return -1;
	};
	if !out_fields.is_null() {
		let out = unsafe { std::slice::from_raw_parts_mut(out_fields, 9) };
		out[0] = boot.bytes_per_sector as u64;
		out[1] = boot.sectors_per_cluster as u64;
		out[2] = boot.cluster_bytes as u64;
		out[3] = boot.total_sectors;
		out[4] = boot.mft_lcn;
		out[5] = boot.mft_mirr_lcn;
		out[6] = boot.record_bytes as u64;
		out[7] = boot.index_bytes as u64;
		out[8] = boot.volume_serial;
	}
	0
}

/// Decodes NTFS non-resident data runs starting at `start_vcn`.
///
/// Writes packed triples `[vcn: u64 LE, lcn: u64 LE (u64::MAX if sparse), length: u64 LE]`
/// into the shared result buffer and returns the number of decoded runs (`>= 0`).
///
/// # Safety
/// `runs_ptr` must be valid for `runs_len` readable bytes when `runs_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_io_ntfs_decode_runs(
	runs_ptr: *const u8,
	runs_len: usize,
	start_vcn: u64,
) -> i32 {
	let slice = if runs_ptr.is_null() || runs_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(runs_ptr, runs_len) }
	};
	let runs = decode_runs(slice, start_vcn);
	let count = runs.len();
	let mut out = Vec::with_capacity(count * 24);
	for r in runs {
		out.extend_from_slice(&r.vcn.to_le_bytes());
		out.extend_from_slice(&r.lcn.unwrap_or(u64::MAX).to_le_bytes());
		out.extend_from_slice(&r.length.to_le_bytes());
	}
	if set_result(out) < 0 {
		return -1;
	}
	count as i32
}

/// Decompresses an NTFS LZNT1 compressed stream into the shared result buffer.
/// Returns byte length (`>= 0`) or `-1` on error.
///
/// # Safety
/// `in_ptr` must be valid for `in_len` readable bytes when `in_len > 0`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn hot_io_ntfs_lznt1_decompress(in_ptr: *const u8, in_len: usize) -> i32 {
	let slice = if in_ptr.is_null() || in_len == 0 {
		&[][..]
	} else {
		unsafe { std::slice::from_raw_parts(in_ptr, in_len) }
	};
	let Ok(out) = lznt1_decompress(slice) else {
		return -1;
	};
	set_result(out)
}
