//! `mrxsmb.sys` and `rdbss.sys` (SMB2/3 Client Redirector & UNC Provider).
//!
//! 100% `#![no_std]` + `alloc`:
//! - `Smb2Protocol`: real SMB2 (`0xFE 'S' 'M' 'B'`) 64-byte header encoder/decoder and
//!   wire payloads for `NEGOTIATE`, `SESSION_SETUP`, `TREE_CONNECT`, `CREATE`, `READ`,
//!   `WRITE`, `QUERY_DIRECTORY`, `CLOSE`, and `TREE_DISCONNECT`, plus an in-memory
//!   `Smb2VirtualServer` for full round-trip wire testing.
//! - `RdbssUncRouter`: parses `\\server\share\path`, mounts UNC tree connections
//!   (`NetUseAdd` / `NetUseDel`), and caches remote opens (`SrvOpen` / `Fobx`).

use alloc::collections::BTreeMap;
use alloc::format;
use alloc::string::{String, ToString};
use alloc::vec;
use alloc::vec::Vec;

use super::{NetDriverError, NetResult};

// ============================================================================
// SMB2 / SMB3 Wire Protocol (MS-SMB2)
// ============================================================================

/// 4-byte SMB2 protocol identifier (`0xFE 'S' 'M' 'B'`).
pub const SMB2_MAGIC: [u8; 4] = [0xFE, b'S', b'M', b'B'];
/// Fixed SMB2 header length in bytes.
pub const SMB2_HEADER_LEN: usize = 64;

/// SMB2 header flags.
pub const SMB2_FLAGS_SERVER_TO_REDIR: u32 = 0x0000_0001;
pub const SMB2_FLAGS_ASYNC_COMMAND: u32 = 0x0000_0002;
pub const SMB2_FLAGS_SIGNED: u32 = 0x0000_0008;

/// SMB2/3 protocol dialects.
pub const SMB2_DIALECT_202: u16 = 0x0202;
pub const SMB2_DIALECT_210: u16 = 0x0210;
pub const SMB2_DIALECT_300: u16 = 0x0300;
pub const SMB2_DIALECT_302: u16 = 0x0302;
pub const SMB2_DIALECT_311: u16 = 0x0311;

/// SMB2 share types returned in `TREE_CONNECT` responses.
pub const SMB2_SHARE_TYPE_DISK: u8 = 0x01;
pub const SMB2_SHARE_TYPE_PIPE: u8 = 0x02;
pub const SMB2_SHARE_TYPE_PRINT: u8 = 0x03;

/// Common SMB2 `CreateDisposition` values (matching NT `FILE_*`).
pub const SMB2_FILE_OPEN: u32 = 1;
pub const SMB2_FILE_CREATE: u32 = 2;
pub const SMB2_FILE_OPEN_IF: u32 = 3;
pub const SMB2_FILE_OVERWRITE: u32 = 4;
pub const SMB2_FILE_OVERWRITE_IF: u32 = 5;

/// Common NTSTATUS values carried in SMB2 headers.
pub const SMB2_STATUS_SUCCESS: u32 = 0x0000_0000;
pub const SMB2_STATUS_NO_MORE_FILES: u32 = 0x8000_0006;
pub const SMB2_STATUS_INVALID_PARAMETER: u32 = 0xC000_000D;
pub const SMB2_STATUS_END_OF_FILE: u32 = 0xC000_0011;
pub const SMB2_STATUS_OBJECT_NAME_NOT_FOUND: u32 = 0xC000_0034;
pub const SMB2_STATUS_OBJECT_NAME_COLLISION: u32 = 0xC000_0035;
pub const SMB2_STATUS_BAD_NETWORK_NAME: u32 = 0xC000_00CC;
pub const SMB2_STATUS_FILE_CLOSED: u32 = 0xC000_0128;
pub const SMB2_STATUS_USER_SESSION_DELETED: u32 = 0xC000_0203;
pub const SMB2_STATUS_NETWORK_NAME_DELETED: u32 = 0xC000_00C9;

/// SMB2 command opcodes (MS-SMB2 Section 2.2.1).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u16)]
pub enum Smb2Command {
	Negotiate = 0x0000,
	SessionSetup = 0x0001,
	TreeConnect = 0x0003,
	TreeDisconnect = 0x0004,
	Create = 0x0005,
	Close = 0x0006,
	Read = 0x0008,
	Write = 0x0009,
	QueryDirectory = 0x000E,
}

impl Smb2Command {
	pub fn from_u16(raw: u16) -> NetResult<Self> {
		match raw {
			0x0000 => Ok(Self::Negotiate),
			0x0001 => Ok(Self::SessionSetup),
			0x0003 => Ok(Self::TreeConnect),
			0x0004 => Ok(Self::TreeDisconnect),
			0x0005 => Ok(Self::Create),
			0x0006 => Ok(Self::Close),
			0x0008 => Ok(Self::Read),
			0x0009 => Ok(Self::Write),
			0x000E => Ok(Self::QueryDirectory),
			_ => Err(NetDriverError::Unsupported),
		}
	}
}

/// 16-byte `SMB2_FILEID` handle returned by `CREATE`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Smb2FileId {
	pub persistent: u64,
	pub volatile: u64,
}

impl Smb2FileId {
	pub fn encode(self) -> [u8; 16] {
		let mut out = [0u8; 16];
		out[0..8].copy_from_slice(&self.persistent.to_le_bytes());
		out[8..16].copy_from_slice(&self.volatile.to_le_bytes());
		out
	}

	pub fn decode(buf: &[u8]) -> NetResult<Self> {
		if buf.len() < 16 {
			return Err(NetDriverError::BufferTooSmall);
		}
		let persistent = u64::from_le_bytes(buf[0..8].try_into().unwrap());
		let volatile = u64::from_le_bytes(buf[8..16].try_into().unwrap());
		Ok(Self {
			persistent,
			volatile,
		})
	}
}

/// 64-byte SMB2 synchronous header (MS-SMB2 Section 2.2.1.2).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Smb2Header {
	pub credit_charge: u16,
	pub status: u32,
	pub command: Smb2Command,
	pub credits: u16,
	pub flags: u32,
	pub next_command: u32,
	pub message_id: u64,
	pub process_id: u32,
	pub tree_id: u32,
	pub session_id: u64,
	pub signature: [u8; 16],
}

impl Smb2Header {
	pub fn new_request(command: Smb2Command, message_id: u64, session_id: u64, tree_id: u32) -> Self {
		Self {
			credit_charge: 1,
			status: 0,
			command,
			credits: 1,
			flags: 0,
			next_command: 0,
			message_id,
			process_id: 0xFEFF,
			tree_id,
			session_id,
			signature: [0u8; 16],
		}
	}

	pub fn new_response(req: &Self, status: u32) -> Self {
		Self {
			credit_charge: req.credit_charge,
			status,
			command: req.command,
			credits: req.credits.max(1),
			flags: SMB2_FLAGS_SERVER_TO_REDIR,
			next_command: 0,
			message_id: req.message_id,
			process_id: req.process_id,
			tree_id: req.tree_id,
			session_id: req.session_id,
			signature: [0u8; 16],
		}
	}

	pub const fn is_response(&self) -> bool {
		(self.flags & SMB2_FLAGS_SERVER_TO_REDIR) != 0
	}

	/// Encodes the header into its exact 64-byte little-endian wire layout.
	pub fn encode(&self) -> [u8; SMB2_HEADER_LEN] {
		let mut buf = [0u8; SMB2_HEADER_LEN];
		buf[0..4].copy_from_slice(&SMB2_MAGIC);
		buf[4..6].copy_from_slice(&(SMB2_HEADER_LEN as u16).to_le_bytes());
		buf[6..8].copy_from_slice(&self.credit_charge.to_le_bytes());
		buf[8..12].copy_from_slice(&self.status.to_le_bytes());
		buf[12..14].copy_from_slice(&(self.command as u16).to_le_bytes());
		buf[14..16].copy_from_slice(&self.credits.to_le_bytes());
		buf[16..20].copy_from_slice(&self.flags.to_le_bytes());
		buf[20..24].copy_from_slice(&self.next_command.to_le_bytes());
		buf[24..32].copy_from_slice(&self.message_id.to_le_bytes());
		buf[32..36].copy_from_slice(&self.process_id.to_le_bytes());
		buf[36..40].copy_from_slice(&self.tree_id.to_le_bytes());
		buf[40..48].copy_from_slice(&self.session_id.to_le_bytes());
		buf[48..64].copy_from_slice(&self.signature);
		buf
	}

	/// Decodes a 64-byte SMB2 wire header.
	pub fn decode(buf: &[u8]) -> NetResult<Self> {
		if buf.len() < SMB2_HEADER_LEN {
			return Err(NetDriverError::BufferTooSmall);
		}
		if buf[0..4] != SMB2_MAGIC {
			return Err(NetDriverError::MalformedPacket);
		}
		let struct_size = u16::from_le_bytes([buf[4], buf[5]]);
		if struct_size != SMB2_HEADER_LEN as u16 {
			return Err(NetDriverError::MalformedPacket);
		}
		let credit_charge = u16::from_le_bytes([buf[6], buf[7]]);
		let status = u32::from_le_bytes(buf[8..12].try_into().unwrap());
		let command = Smb2Command::from_u16(u16::from_le_bytes([buf[12], buf[13]]))?;
		let credits = u16::from_le_bytes([buf[14], buf[15]]);
		let flags = u32::from_le_bytes(buf[16..20].try_into().unwrap());
		let next_command = u32::from_le_bytes(buf[20..24].try_into().unwrap());
		let message_id = u64::from_le_bytes(buf[24..32].try_into().unwrap());
		let process_id = u32::from_le_bytes(buf[32..36].try_into().unwrap());
		let tree_id = u32::from_le_bytes(buf[36..40].try_into().unwrap());
		let session_id = u64::from_le_bytes(buf[40..48].try_into().unwrap());
		let mut signature = [0u8; 16];
		signature.copy_from_slice(&buf[48..64]);

		Ok(Self {
			credit_charge,
			status,
			command,
			credits,
			flags,
			next_command,
			message_id,
			process_id,
			tree_id,
			session_id,
			signature,
		})
	}
}

/// Directory entry encoded inside `QUERY_DIRECTORY` responses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Smb2DirEntry {
	pub name: String,
	pub is_directory: bool,
	pub size: u64,
}

/// Decoded SMB2 command payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Smb2Body {
	NegotiateRequest {
		dialects: Vec<u16>,
		client_guid: [u8; 16],
	},
	NegotiateResponse {
		dialect_revision: u16,
		server_guid: [u8; 16],
		max_transact_size: u32,
		max_read_size: u32,
		max_write_size: u32,
	},
	SessionSetupRequest {
		security_buffer: Vec<u8>,
	},
	SessionSetupResponse {
		session_flags: u16,
		security_buffer: Vec<u8>,
	},
	TreeConnectRequest {
		path: String,
	},
	TreeConnectResponse {
		share_type: u8,
		share_flags: u32,
		capabilities: u32,
		maximal_access: u32,
	},
	TreeDisconnectRequest,
	TreeDisconnectResponse,
	CreateRequest {
		desired_access: u32,
		file_attributes: u32,
		share_access: u32,
		create_disposition: u32,
		create_options: u32,
		name: String,
	},
	CreateResponse {
		file_attributes: u32,
		end_of_file: u64,
		file_id: Smb2FileId,
	},
	ReadRequest {
		length: u32,
		offset: u64,
		file_id: Smb2FileId,
	},
	ReadResponse {
		data: Vec<u8>,
	},
	WriteRequest {
		offset: u64,
		file_id: Smb2FileId,
		data: Vec<u8>,
	},
	WriteResponse {
		count: u32,
	},
	QueryDirectoryRequest {
		file_info_class: u8,
		flags: u8,
		file_id: Smb2FileId,
		search_pattern: String,
	},
	QueryDirectoryResponse {
		entries: Vec<Smb2DirEntry>,
	},
	CloseRequest {
		file_id: Smb2FileId,
	},
	CloseResponse {
		end_of_file: u64,
		file_attributes: u32,
	},
	ErrorResponse {
		error_data: Vec<u8>,
	},
}

/// Complete SMB2 packet (64-byte header + command payload).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Smb2Packet {
	pub header: Smb2Header,
	pub body: Smb2Body,
}

/// Stateless SMB2 wire encoder/decoder namespace.
pub struct Smb2Protocol;

impl Smb2Protocol {
	/// Encodes a complete SMB2 packet (header + payload) into wire bytes.
	pub fn encode(pkt: &Smb2Packet) -> Vec<u8> {
		let mut out = Vec::with_capacity(SMB2_HEADER_LEN + 64);
		out.extend_from_slice(&pkt.header.encode());

		match &pkt.body {
			Smb2Body::NegotiateRequest {
				dialects,
				client_guid,
			} => {
				// StructureSize = 36
				out.extend_from_slice(&36u16.to_le_bytes());
				out.extend_from_slice(&(dialects.len() as u16).to_le_bytes());
				out.extend_from_slice(&1u16.to_le_bytes()); // SecurityMode: signing enabled
				out.extend_from_slice(&0u16.to_le_bytes()); // Reserved
				out.extend_from_slice(&0u32.to_le_bytes()); // Capabilities
				out.extend_from_slice(client_guid);
				out.extend_from_slice(&0u64.to_le_bytes()); // ClientStartTime / NegotiateContext
				for &d in dialects {
					out.extend_from_slice(&d.to_le_bytes());
				}
			}
			Smb2Body::NegotiateResponse {
				dialect_revision,
				server_guid,
				max_transact_size,
				max_read_size,
				max_write_size,
			} => {
				// StructureSize = 65
				out.extend_from_slice(&65u16.to_le_bytes());
				out.extend_from_slice(&1u16.to_le_bytes()); // SecurityMode
				out.extend_from_slice(&dialect_revision.to_le_bytes());
				out.extend_from_slice(&0u16.to_le_bytes()); // NegotiateContextCount
				out.extend_from_slice(server_guid);
				out.extend_from_slice(&0u32.to_le_bytes()); // Capabilities
				out.extend_from_slice(&max_transact_size.to_le_bytes());
				out.extend_from_slice(&max_read_size.to_le_bytes());
				out.extend_from_slice(&max_write_size.to_le_bytes());
				out.extend_from_slice(&0u64.to_le_bytes()); // SystemTime
				out.extend_from_slice(&0u64.to_le_bytes()); // ServerStartTime
				out.extend_from_slice(&0u16.to_le_bytes()); // SecurityBufferOffset
				out.extend_from_slice(&0u16.to_le_bytes()); // SecurityBufferLength
				out.extend_from_slice(&0u32.to_le_bytes()); // NegotiateContextOffset
			}
			Smb2Body::SessionSetupRequest { security_buffer } => {
				// StructureSize = 25
				let sec_offset = (SMB2_HEADER_LEN + 24) as u16;
				out.extend_from_slice(&25u16.to_le_bytes());
				out.push(0); // Flags
				out.push(1); // SecurityMode
				out.extend_from_slice(&0u32.to_le_bytes()); // Capabilities
				out.extend_from_slice(&0u32.to_le_bytes()); // Channel
				out.extend_from_slice(&sec_offset.to_le_bytes());
				out.extend_from_slice(&(security_buffer.len() as u16).to_le_bytes());
				out.extend_from_slice(&0u64.to_le_bytes()); // PreviousSessionId
				out.extend_from_slice(security_buffer);
			}
			Smb2Body::SessionSetupResponse {
				session_flags,
				security_buffer,
			} => {
				// StructureSize = 9
				let sec_offset = (SMB2_HEADER_LEN + 8) as u16;
				out.extend_from_slice(&9u16.to_le_bytes());
				out.extend_from_slice(&session_flags.to_le_bytes());
				out.extend_from_slice(&sec_offset.to_le_bytes());
				out.extend_from_slice(&(security_buffer.len() as u16).to_le_bytes());
				out.extend_from_slice(security_buffer);
			}
			Smb2Body::TreeConnectRequest { path } => {
				// StructureSize = 9
				let path_utf16 = encode_utf16le(path);
				let path_offset = (SMB2_HEADER_LEN + 8) as u16;
				out.extend_from_slice(&9u16.to_le_bytes());
				out.extend_from_slice(&0u16.to_le_bytes()); // Flags/Reserved
				out.extend_from_slice(&path_offset.to_le_bytes());
				out.extend_from_slice(&(path_utf16.len() as u16).to_le_bytes());
				out.extend_from_slice(&path_utf16);
			}
			Smb2Body::TreeConnectResponse {
				share_type,
				share_flags,
				capabilities,
				maximal_access,
			} => {
				// StructureSize = 16
				out.extend_from_slice(&16u16.to_le_bytes());
				out.push(*share_type);
				out.push(0);
				out.extend_from_slice(&share_flags.to_le_bytes());
				out.extend_from_slice(&capabilities.to_le_bytes());
				out.extend_from_slice(&maximal_access.to_le_bytes());
			}
			Smb2Body::TreeDisconnectRequest | Smb2Body::TreeDisconnectResponse => {
				// StructureSize = 4
				out.extend_from_slice(&4u16.to_le_bytes());
				out.extend_from_slice(&0u16.to_le_bytes());
			}
			Smb2Body::CreateRequest {
				desired_access,
				file_attributes,
				share_access,
				create_disposition,
				create_options,
				name,
			} => {
				// StructureSize = 57
				let name_utf16 = encode_utf16le(name);
				let name_offset = (SMB2_HEADER_LEN + 56) as u16;
				out.extend_from_slice(&57u16.to_le_bytes());
				out.push(0); // SecurityFlags
				out.push(0); // RequestedOplockLevel
				out.extend_from_slice(&2u32.to_le_bytes()); // ImpersonationLevel
				out.extend_from_slice(&0u64.to_le_bytes()); // SmbCreateFlags
				out.extend_from_slice(&0u64.to_le_bytes()); // Reserved
				out.extend_from_slice(&desired_access.to_le_bytes());
				out.extend_from_slice(&file_attributes.to_le_bytes());
				out.extend_from_slice(&share_access.to_le_bytes());
				out.extend_from_slice(&create_disposition.to_le_bytes());
				out.extend_from_slice(&create_options.to_le_bytes());
				out.extend_from_slice(&name_offset.to_le_bytes());
				out.extend_from_slice(&(name_utf16.len() as u16).to_le_bytes());
				out.extend_from_slice(&0u32.to_le_bytes()); // CreateContextsOffset
				out.extend_from_slice(&0u32.to_le_bytes()); // CreateContextsLength
				out.extend_from_slice(&name_utf16);
			}
			Smb2Body::CreateResponse {
				file_attributes,
				end_of_file,
				file_id,
			} => {
				// StructureSize = 89
				out.extend_from_slice(&89u16.to_le_bytes());
				out.push(0); // OplockLevel
				out.push(0); // Flags
				out.extend_from_slice(&1u32.to_le_bytes()); // CreateAction
				out.extend_from_slice(&0u64.to_le_bytes()); // CreationTime
				out.extend_from_slice(&0u64.to_le_bytes()); // LastAccessTime
				out.extend_from_slice(&0u64.to_le_bytes()); // LastWriteTime
				out.extend_from_slice(&0u64.to_le_bytes()); // ChangeTime
				out.extend_from_slice(&end_of_file.to_le_bytes()); // AllocationSize
				out.extend_from_slice(&end_of_file.to_le_bytes()); // EndofFile
				out.extend_from_slice(&file_attributes.to_le_bytes());
				out.extend_from_slice(&0u32.to_le_bytes()); // Reserved2
				out.extend_from_slice(&file_id.encode());
				out.extend_from_slice(&0u32.to_le_bytes()); // CreateContextsOffset
				out.extend_from_slice(&0u32.to_le_bytes()); // CreateContextsLength
			}
			Smb2Body::ReadRequest {
				length,
				offset,
				file_id,
			} => {
				// StructureSize = 49
				out.extend_from_slice(&49u16.to_le_bytes());
				out.push(0); // Padding
				out.push(0); // Flags
				out.extend_from_slice(&length.to_le_bytes());
				out.extend_from_slice(&offset.to_le_bytes());
				out.extend_from_slice(&file_id.encode());
				out.extend_from_slice(&0u32.to_le_bytes()); // MinimumCount
				out.extend_from_slice(&0u32.to_le_bytes()); // Channel
				out.extend_from_slice(&0u32.to_le_bytes()); // RemainingBytes
				out.extend_from_slice(&0u16.to_le_bytes()); // ReadChannelInfoOffset
				out.extend_from_slice(&0u16.to_le_bytes()); // ReadChannelInfoLength
				out.push(0); // Buffer (1-byte placeholder)
			}
			Smb2Body::ReadResponse { data } => {
				// StructureSize = 17
				let data_offset = (SMB2_HEADER_LEN + 16) as u8;
				out.extend_from_slice(&17u16.to_le_bytes());
				out.push(data_offset);
				out.push(0);
				out.extend_from_slice(&(data.len() as u32).to_le_bytes());
				out.extend_from_slice(&0u32.to_le_bytes()); // DataRemaining
				out.extend_from_slice(&0u32.to_le_bytes()); // Reserved2
				out.extend_from_slice(data);
			}
			Smb2Body::WriteRequest {
				offset,
				file_id,
				data,
			} => {
				// StructureSize = 49
				let data_offset = (SMB2_HEADER_LEN + 48) as u16;
				out.extend_from_slice(&49u16.to_le_bytes());
				out.extend_from_slice(&data_offset.to_le_bytes());
				out.extend_from_slice(&(data.len() as u32).to_le_bytes());
				out.extend_from_slice(&offset.to_le_bytes());
				out.extend_from_slice(&file_id.encode());
				out.extend_from_slice(&0u32.to_le_bytes()); // Channel
				out.extend_from_slice(&0u32.to_le_bytes()); // RemainingBytes
				out.extend_from_slice(&0u16.to_le_bytes()); // WriteChannelInfoOffset
				out.extend_from_slice(&0u16.to_le_bytes()); // WriteChannelInfoLength
				out.extend_from_slice(&0u32.to_le_bytes()); // Flags
				out.extend_from_slice(data);
			}
			Smb2Body::WriteResponse { count } => {
				// StructureSize = 17
				out.extend_from_slice(&17u16.to_le_bytes());
				out.extend_from_slice(&0u16.to_le_bytes()); // Reserved
				out.extend_from_slice(&count.to_le_bytes());
				out.extend_from_slice(&0u32.to_le_bytes()); // Remaining
				out.extend_from_slice(&0u16.to_le_bytes()); // WriteChannelInfoOffset
				out.extend_from_slice(&0u16.to_le_bytes()); // WriteChannelInfoLength
			}
			Smb2Body::QueryDirectoryRequest {
				file_info_class,
				flags,
				file_id,
				search_pattern,
			} => {
				// StructureSize = 33
				let pat_utf16 = encode_utf16le(search_pattern);
				let pat_offset = (SMB2_HEADER_LEN + 32) as u16;
				out.extend_from_slice(&33u16.to_le_bytes());
				out.push(*file_info_class);
				out.push(*flags);
				out.extend_from_slice(&0u32.to_le_bytes()); // FileIndex
				out.extend_from_slice(&file_id.encode());
				out.extend_from_slice(&pat_offset.to_le_bytes());
				out.extend_from_slice(&(pat_utf16.len() as u16).to_le_bytes());
				out.extend_from_slice(&65536u32.to_le_bytes()); // OutputBufferLength
				out.extend_from_slice(&pat_utf16);
			}
			Smb2Body::QueryDirectoryResponse { entries } => {
				// StructureSize = 9
				let encoded = encode_dir_entries(entries);
				let out_offset = (SMB2_HEADER_LEN + 8) as u16;
				out.extend_from_slice(&9u16.to_le_bytes());
				out.extend_from_slice(&out_offset.to_le_bytes());
				out.extend_from_slice(&(encoded.len() as u32).to_le_bytes());
				out.extend_from_slice(&encoded);
			}
			Smb2Body::CloseRequest { file_id } => {
				// StructureSize = 24
				out.extend_from_slice(&24u16.to_le_bytes());
				out.extend_from_slice(&0u16.to_le_bytes()); // Flags
				out.extend_from_slice(&0u32.to_le_bytes()); // Reserved
				out.extend_from_slice(&file_id.encode());
			}
			Smb2Body::CloseResponse {
				end_of_file,
				file_attributes,
			} => {
				// StructureSize = 60
				out.extend_from_slice(&60u16.to_le_bytes());
				out.extend_from_slice(&0u16.to_le_bytes()); // Flags
				out.extend_from_slice(&0u32.to_le_bytes()); // Reserved
				out.extend_from_slice(&0u64.to_le_bytes()); // CreationTime
				out.extend_from_slice(&0u64.to_le_bytes()); // LastAccessTime
				out.extend_from_slice(&0u64.to_le_bytes()); // LastWriteTime
				out.extend_from_slice(&0u64.to_le_bytes()); // ChangeTime
				out.extend_from_slice(&end_of_file.to_le_bytes()); // AllocationSize
				out.extend_from_slice(&end_of_file.to_le_bytes()); // EndofFile
				out.extend_from_slice(&file_attributes.to_le_bytes());
			}
			Smb2Body::ErrorResponse { error_data } => {
				// StructureSize = 9
				out.extend_from_slice(&9u16.to_le_bytes());
				out.push(0); // ErrorContextCount
				out.push(0); // Reserved
				out.extend_from_slice(&(error_data.len() as u32).to_le_bytes());
				out.extend_from_slice(error_data);
			}
		}

		out
	}

	/// Decodes a complete SMB2 packet from wire bytes.
	pub fn decode(buf: &[u8]) -> NetResult<Smb2Packet> {
		let header = Smb2Header::decode(buf)?;
		let payload = &buf[SMB2_HEADER_LEN..];
		if payload.len() < 4 {
			return Err(NetDriverError::BufferTooSmall);
		}
		let struct_size = u16::from_le_bytes([payload[0], payload[1]]);

		if header.is_response() && header.status != SMB2_STATUS_SUCCESS && struct_size == 9 {
			if payload.len() < 8 {
				return Err(NetDriverError::BufferTooSmall);
			}
			let byte_count = u32::from_le_bytes(payload[4..8].try_into().unwrap()) as usize;
			if payload.len() < 8 + byte_count {
				return Err(NetDriverError::BufferTooSmall);
			}
			return Ok(Smb2Packet {
				header,
				body: Smb2Body::ErrorResponse {
					error_data: payload[8..8 + byte_count].to_vec(),
				},
			});
		}

		let body = match (header.command, header.is_response()) {
			(Smb2Command::Negotiate, false) => {
				if struct_size != 36 || payload.len() < 36 {
					return Err(NetDriverError::MalformedPacket);
				}
				let count = u16::from_le_bytes([payload[2], payload[3]]) as usize;
				let mut client_guid = [0u8; 16];
				client_guid.copy_from_slice(&payload[12..28]);
				if payload.len() < 36 + count * 2 {
					return Err(NetDriverError::BufferTooSmall);
				}
				let mut dialects = Vec::with_capacity(count);
				for i in 0..count {
					let off = 36 + i * 2;
					dialects.push(u16::from_le_bytes([payload[off], payload[off + 1]]));
				}
				Smb2Body::NegotiateRequest {
					dialects,
					client_guid,
				}
			}
			(Smb2Command::Negotiate, true) => {
				if struct_size != 65 || payload.len() < 64 {
					return Err(NetDriverError::MalformedPacket);
				}
				let dialect_revision = u16::from_le_bytes([payload[4], payload[5]]);
				let mut server_guid = [0u8; 16];
				server_guid.copy_from_slice(&payload[8..24]);
				let max_transact_size = u32::from_le_bytes(payload[28..32].try_into().unwrap());
				let max_read_size = u32::from_le_bytes(payload[32..36].try_into().unwrap());
				let max_write_size = u32::from_le_bytes(payload[36..40].try_into().unwrap());
				Smb2Body::NegotiateResponse {
					dialect_revision,
					server_guid,
					max_transact_size,
					max_read_size,
					max_write_size,
				}
			}
			(Smb2Command::SessionSetup, false) => {
				if struct_size != 25 || payload.len() < 24 {
					return Err(NetDriverError::MalformedPacket);
				}
				let sec_off = u16::from_le_bytes([payload[12], payload[13]]) as usize;
				let sec_len = u16::from_le_bytes([payload[14], payload[15]]) as usize;
				let security_buffer = slice_from_packet(buf, sec_off, sec_len)?.to_vec();
				Smb2Body::SessionSetupRequest { security_buffer }
			}
			(Smb2Command::SessionSetup, true) => {
				if struct_size != 9 || payload.len() < 8 {
					return Err(NetDriverError::MalformedPacket);
				}
				let session_flags = u16::from_le_bytes([payload[2], payload[3]]);
				let sec_off = u16::from_le_bytes([payload[4], payload[5]]) as usize;
				let sec_len = u16::from_le_bytes([payload[6], payload[7]]) as usize;
				let security_buffer = slice_from_packet(buf, sec_off, sec_len)?.to_vec();
				Smb2Body::SessionSetupResponse {
					session_flags,
					security_buffer,
				}
			}
			(Smb2Command::TreeConnect, false) => {
				if struct_size != 9 || payload.len() < 8 {
					return Err(NetDriverError::MalformedPacket);
				}
				let path_off = u16::from_le_bytes([payload[4], payload[5]]) as usize;
				let path_len = u16::from_le_bytes([payload[6], payload[7]]) as usize;
				let path_bytes = slice_from_packet(buf, path_off, path_len)?;
				let path = decode_utf16le(path_bytes)?;
				Smb2Body::TreeConnectRequest { path }
			}
			(Smb2Command::TreeConnect, true) => {
				if struct_size != 16 || payload.len() < 16 {
					return Err(NetDriverError::MalformedPacket);
				}
				Smb2Body::TreeConnectResponse {
					share_type: payload[2],
					share_flags: u32::from_le_bytes(payload[4..8].try_into().unwrap()),
					capabilities: u32::from_le_bytes(payload[8..12].try_into().unwrap()),
					maximal_access: u32::from_le_bytes(payload[12..16].try_into().unwrap()),
				}
			}
			(Smb2Command::TreeDisconnect, false) => {
				if struct_size != 4 {
					return Err(NetDriverError::MalformedPacket);
				}
				Smb2Body::TreeDisconnectRequest
			}
			(Smb2Command::TreeDisconnect, true) => {
				if struct_size != 4 {
					return Err(NetDriverError::MalformedPacket);
				}
				Smb2Body::TreeDisconnectResponse
			}
			(Smb2Command::Create, false) => {
				if struct_size != 57 || payload.len() < 56 {
					return Err(NetDriverError::MalformedPacket);
				}
				let desired_access = u32::from_le_bytes(payload[24..28].try_into().unwrap());
				let file_attributes = u32::from_le_bytes(payload[28..32].try_into().unwrap());
				let share_access = u32::from_le_bytes(payload[32..36].try_into().unwrap());
				let create_disposition = u32::from_le_bytes(payload[36..40].try_into().unwrap());
				let create_options = u32::from_le_bytes(payload[40..44].try_into().unwrap());
				let name_off = u16::from_le_bytes([payload[44], payload[45]]) as usize;
				let name_len = u16::from_le_bytes([payload[46], payload[47]]) as usize;
				let name_bytes = slice_from_packet(buf, name_off, name_len)?;
				let name = decode_utf16le(name_bytes)?;
				Smb2Body::CreateRequest {
					desired_access,
					file_attributes,
					share_access,
					create_disposition,
					create_options,
					name,
				}
			}
			(Smb2Command::Create, true) => {
				if struct_size != 89 || payload.len() < 88 {
					return Err(NetDriverError::MalformedPacket);
				}
				let end_of_file = u64::from_le_bytes(payload[48..56].try_into().unwrap());
				let file_attributes = u32::from_le_bytes(payload[56..60].try_into().unwrap());
				let file_id = Smb2FileId::decode(&payload[64..80])?;
				Smb2Body::CreateResponse {
					file_attributes,
					end_of_file,
					file_id,
				}
			}
			(Smb2Command::Read, false) => {
				if struct_size != 49 || payload.len() < 48 {
					return Err(NetDriverError::MalformedPacket);
				}
				let length = u32::from_le_bytes(payload[4..8].try_into().unwrap());
				let offset = u64::from_le_bytes(payload[8..16].try_into().unwrap());
				let file_id = Smb2FileId::decode(&payload[16..32])?;
				Smb2Body::ReadRequest {
					length,
					offset,
					file_id,
				}
			}
			(Smb2Command::Read, true) => {
				if struct_size != 17 || payload.len() < 16 {
					return Err(NetDriverError::MalformedPacket);
				}
				let data_off = payload[2] as usize;
				let data_len = u32::from_le_bytes(payload[4..8].try_into().unwrap()) as usize;
				let data = slice_from_packet(buf, data_off, data_len)?.to_vec();
				Smb2Body::ReadResponse { data }
			}
			(Smb2Command::Write, false) => {
				if struct_size != 49 || payload.len() < 48 {
					return Err(NetDriverError::MalformedPacket);
				}
				let data_off = u16::from_le_bytes([payload[2], payload[3]]) as usize;
				let data_len = u32::from_le_bytes(payload[4..8].try_into().unwrap()) as usize;
				let offset = u64::from_le_bytes(payload[8..16].try_into().unwrap());
				let file_id = Smb2FileId::decode(&payload[16..32])?;
				let data = slice_from_packet(buf, data_off, data_len)?.to_vec();
				Smb2Body::WriteRequest {
					offset,
					file_id,
					data,
				}
			}
			(Smb2Command::Write, true) => {
				if struct_size != 17 || payload.len() < 16 {
					return Err(NetDriverError::MalformedPacket);
				}
				let count = u32::from_le_bytes(payload[4..8].try_into().unwrap());
				Smb2Body::WriteResponse { count }
			}
			(Smb2Command::QueryDirectory, false) => {
				if struct_size != 33 || payload.len() < 32 {
					return Err(NetDriverError::MalformedPacket);
				}
				let file_info_class = payload[2];
				let flags = payload[3];
				let file_id = Smb2FileId::decode(&payload[8..24])?;
				let pat_off = u16::from_le_bytes([payload[24], payload[25]]) as usize;
				let pat_len = u16::from_le_bytes([payload[26], payload[27]]) as usize;
				let pat_bytes = slice_from_packet(buf, pat_off, pat_len)?;
				let search_pattern = decode_utf16le(pat_bytes)?;
				Smb2Body::QueryDirectoryRequest {
					file_info_class,
					flags,
					file_id,
					search_pattern,
				}
			}
			(Smb2Command::QueryDirectory, true) => {
				if struct_size != 9 || payload.len() < 8 {
					return Err(NetDriverError::MalformedPacket);
				}
				let out_off = u16::from_le_bytes([payload[2], payload[3]]) as usize;
				let out_len = u32::from_le_bytes(payload[4..8].try_into().unwrap()) as usize;
				let raw_entries = slice_from_packet(buf, out_off, out_len)?;
				let entries = decode_dir_entries(raw_entries)?;
				Smb2Body::QueryDirectoryResponse { entries }
			}
			(Smb2Command::Close, false) => {
				if struct_size != 24 || payload.len() < 24 {
					return Err(NetDriverError::MalformedPacket);
				}
				let file_id = Smb2FileId::decode(&payload[8..24])?;
				Smb2Body::CloseRequest { file_id }
			}
			(Smb2Command::Close, true) => {
				if struct_size != 60 || payload.len() < 60 {
					return Err(NetDriverError::MalformedPacket);
				}
				let end_of_file = u64::from_le_bytes(payload[48..56].try_into().unwrap());
				let file_attributes = u32::from_le_bytes(payload[56..60].try_into().unwrap());
				Smb2Body::CloseResponse {
					end_of_file,
					file_attributes,
				}
			}
		};

		Ok(Smb2Packet { header, body })
	}
}

fn slice_from_packet(buf: &[u8], offset: usize, len: usize) -> NetResult<&[u8]> {
	if len == 0 {
		return Ok(&[]);
	}
	let end = offset
		.checked_add(len)
		.ok_or(NetDriverError::MalformedPacket)?;
	if end > buf.len() {
		return Err(NetDriverError::BufferTooSmall);
	}
	Ok(&buf[offset..end])
}

fn encode_utf16le(s: &str) -> Vec<u8> {
	let mut out = Vec::with_capacity(s.len() * 2);
	for unit in s.encode_utf16() {
		out.extend_from_slice(&unit.to_le_bytes());
	}
	out
}

fn decode_utf16le(bytes: &[u8]) -> NetResult<String> {
	if bytes.len() % 2 != 0 {
		return Err(NetDriverError::MalformedPacket);
	}
	let mut units = Vec::with_capacity(bytes.len() / 2);
	for chunk in bytes.chunks_exact(2) {
		units.push(u16::from_le_bytes([chunk[0], chunk[1]]));
	}
	String::from_utf16(&units).map_err(|_| NetDriverError::MalformedPacket)
}

fn encode_dir_entries(entries: &[Smb2DirEntry]) -> Vec<u8> {
	let mut out = Vec::new();
	out.extend_from_slice(&(entries.len() as u32).to_le_bytes());
	for e in entries {
		let name_bytes = encode_utf16le(&e.name);
		out.push(u8::from(e.is_directory));
		out.extend_from_slice(&e.size.to_le_bytes());
		out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
		out.extend_from_slice(&name_bytes);
	}
	out
}

fn decode_dir_entries(buf: &[u8]) -> NetResult<Vec<Smb2DirEntry>> {
	if buf.is_empty() {
		return Ok(Vec::new());
	}
	if buf.len() < 4 {
		return Err(NetDriverError::BufferTooSmall);
	}
	let count = u32::from_le_bytes(buf[0..4].try_into().unwrap()) as usize;
	let mut cursor = 4usize;
	let mut out = Vec::with_capacity(count);
	for _ in 0..count {
		if cursor + 11 > buf.len() {
			return Err(NetDriverError::BufferTooSmall);
		}
		let is_directory = buf[cursor] != 0;
		cursor += 1;
		let size = u64::from_le_bytes(buf[cursor..cursor + 8].try_into().unwrap());
		cursor += 8;
		let name_len = u16::from_le_bytes([buf[cursor], buf[cursor + 1]]) as usize;
		cursor += 2;
		if cursor + name_len > buf.len() {
			return Err(NetDriverError::BufferTooSmall);
		}
		let name = decode_utf16le(&buf[cursor..cursor + name_len])?;
		cursor += name_len;
		out.push(Smb2DirEntry {
			name,
			is_directory,
			size,
		});
	}
	Ok(out)
}

// ============================================================================
// In-Memory SMB2 Virtual Server (for round-trip testing)
// ============================================================================

#[derive(Debug, Clone)]
enum VirtualNode {
	File(Vec<u8>),
	Dir,
}

#[derive(Debug, Clone)]
struct VirtualShare {
	share_type: u8,
	/// Normalized relative paths (lowercase keys, original display name stored).
	nodes: BTreeMap<String, (String, VirtualNode)>,
}

#[derive(Debug, Clone)]
struct ServerOpenHandle {
	session_id: u64,
	tree_id: u32,
	share_name: String,
	path_key: String,
	is_dir: bool,
}

/// In-memory SMB2/3 virtual server speaking real SMB2 wire packets.
pub struct Smb2VirtualServer {
	server_name: String,
	server_guid: [u8; 16],
	shares: BTreeMap<String, VirtualShare>,
	next_session_id: u64,
	next_tree_id: u32,
	next_file_id: u64,
	sessions: BTreeMap<u64, u16>,
	trees: BTreeMap<(u64, u32), String>,
	handles: BTreeMap<Smb2FileId, ServerOpenHandle>,
	negotiated_dialect: u16,
}

impl Smb2VirtualServer {
	pub fn new(server_name: &str) -> Self {
		let mut s = Self {
			server_name: server_name.to_ascii_lowercase(),
			server_guid: *b"VIBEOS-SMB2-SRV!",
			shares: BTreeMap::new(),
			next_session_id: 0x1000,
			next_tree_id: 1,
			next_file_id: 1,
			sessions: BTreeMap::new(),
			trees: BTreeMap::new(),
			handles: BTreeMap::new(),
			negotiated_dialect: SMB2_DIALECT_311,
		};
		s.add_share("IPC$", SMB2_SHARE_TYPE_PIPE);
		s
	}

	pub fn server_name(&self) -> &str {
		&self.server_name
	}

	pub fn add_share(&mut self, name: &str, share_type: u8) {
		let key = name.to_ascii_lowercase();
		let mut nodes = BTreeMap::new();
		nodes.insert(String::new(), (String::new(), VirtualNode::Dir));
		self.shares.insert(key, VirtualShare { share_type, nodes });
	}

	pub fn put_file(&mut self, share: &str, rel_path: &str, data: &[u8]) -> NetResult<()> {
		let share_obj = self
			.shares
			.get_mut(&share.to_ascii_lowercase())
			.ok_or(NetDriverError::NotFound)?;
		let norm = normalize_rel_path(rel_path);
		share_obj.nodes.insert(
			norm.to_ascii_lowercase(),
			(norm, VirtualNode::File(data.to_vec())),
		);
		Ok(())
	}

	pub fn create_dir(&mut self, share: &str, rel_path: &str) -> NetResult<()> {
		let share_obj = self
			.shares
			.get_mut(&share.to_ascii_lowercase())
			.ok_or(NetDriverError::NotFound)?;
		let norm = normalize_rel_path(rel_path);
		share_obj
			.nodes
			.insert(norm.to_ascii_lowercase(), (norm, VirtualNode::Dir));
		Ok(())
	}

	/// Processes a raw SMB2 request packet and returns the raw SMB2 response bytes.
	pub fn handle_packet(&mut self, req_bytes: &[u8]) -> Vec<u8> {
		let req = match Smb2Protocol::decode(req_bytes) {
			Ok(p) => p,
			Err(_) => {
				let hdr = Smb2Header::new_request(Smb2Command::Negotiate, 0, 0, 0);
				return Smb2Protocol::encode(&Smb2Packet {
					header: Smb2Header::new_response(&hdr, SMB2_STATUS_INVALID_PARAMETER),
					body: Smb2Body::ErrorResponse {
						error_data: Vec::new(),
					},
				});
			}
		};

		let resp = self.dispatch(req);
		Smb2Protocol::encode(&resp)
	}

	fn error_resp(req: &Smb2Header, status: u32) -> Smb2Packet {
		Smb2Packet {
			header: Smb2Header::new_response(req, status),
			body: Smb2Body::ErrorResponse {
				error_data: Vec::new(),
			},
		}
	}

	fn dispatch(&mut self, req: Smb2Packet) -> Smb2Packet {
		match req.body {
			Smb2Body::NegotiateRequest { dialects, .. } => {
				let supported = [
					SMB2_DIALECT_311,
					SMB2_DIALECT_302,
					SMB2_DIALECT_300,
					SMB2_DIALECT_210,
					SMB2_DIALECT_202,
				];
				let chosen = supported
					.iter()
					.copied()
					.find(|d| dialects.contains(d))
					.unwrap_or(SMB2_DIALECT_202);
				self.negotiated_dialect = chosen;
				Smb2Packet {
					header: Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS),
					body: Smb2Body::NegotiateResponse {
						dialect_revision: chosen,
						server_guid: self.server_guid,
						max_transact_size: 1024 * 1024,
						max_read_size: 1024 * 1024,
						max_write_size: 1024 * 1024,
					},
				}
			}
			Smb2Body::SessionSetupRequest { .. } => {
				let sid = self.next_session_id;
				self.next_session_id += 1;
				self.sessions.insert(sid, self.negotiated_dialect);
				let mut hdr = Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS);
				hdr.session_id = sid;
				Smb2Packet {
					header: hdr,
					body: Smb2Body::SessionSetupResponse {
						session_flags: 0,
						security_buffer: b"NTLMSSP-OK".to_vec(),
					},
				}
			}
			Smb2Body::TreeConnectRequest { path } => {
				if !self.sessions.contains_key(&req.header.session_id) {
					return Self::error_resp(&req.header, SMB2_STATUS_USER_SESSION_DELETED);
				}
				let Ok(unc) = UncPath::parse(&path) else {
					return Self::error_resp(&req.header, SMB2_STATUS_BAD_NETWORK_NAME);
				};
				let share_key = unc.share.to_ascii_lowercase();
				let Some(share) = self.shares.get(&share_key) else {
					return Self::error_resp(&req.header, SMB2_STATUS_BAD_NETWORK_NAME);
				};
				let tid = self.next_tree_id;
				self.next_tree_id += 1;
				self.trees.insert((req.header.session_id, tid), share_key);
				let mut hdr = Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS);
				hdr.tree_id = tid;
				Smb2Packet {
					header: hdr,
					body: Smb2Body::TreeConnectResponse {
						share_type: share.share_type,
						share_flags: 0,
						capabilities: 0,
						maximal_access: 0x001F_01FF,
					},
				}
			}
			Smb2Body::TreeDisconnectRequest => {
				let key = (req.header.session_id, req.header.tree_id);
				if self.trees.remove(&key).is_none() {
					return Self::error_resp(&req.header, SMB2_STATUS_NETWORK_NAME_DELETED);
				}
				self.handles
					.retain(|_, h| !(h.session_id == key.0 && h.tree_id == key.1));
				Smb2Packet {
					header: Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS),
					body: Smb2Body::TreeDisconnectResponse,
				}
			}
			Smb2Body::CreateRequest {
				create_disposition,
				create_options,
				name,
				..
			} => {
				let Some(share_name) = self
					.trees
					.get(&(req.header.session_id, req.header.tree_id))
					.cloned()
				else {
					return Self::error_resp(&req.header, SMB2_STATUS_NETWORK_NAME_DELETED);
				};
				let Some(share) = self.shares.get_mut(&share_name) else {
					return Self::error_resp(&req.header, SMB2_STATUS_BAD_NETWORK_NAME);
				};

				let norm = normalize_rel_path(&name);
				let key = norm.to_ascii_lowercase();
				let wants_dir = (create_options & 0x0000_0001) != 0;
				let exists = share.nodes.contains_key(&key);

				match create_disposition {
					SMB2_FILE_OPEN => {
						if !exists {
							return Self::error_resp(
								&req.header,
								SMB2_STATUS_OBJECT_NAME_NOT_FOUND,
							);
						}
					}
					SMB2_FILE_CREATE => {
						if exists {
							return Self::error_resp(
								&req.header,
								SMB2_STATUS_OBJECT_NAME_COLLISION,
							);
						}
						let node = if wants_dir {
							VirtualNode::Dir
						} else {
							VirtualNode::File(Vec::new())
						};
						share.nodes.insert(key.clone(), (norm, node));
					}
					SMB2_FILE_OPEN_IF => {
						if !exists {
							let node = if wants_dir {
								VirtualNode::Dir
							} else {
								VirtualNode::File(Vec::new())
							};
							share.nodes.insert(key.clone(), (norm, node));
						}
					}
					SMB2_FILE_OVERWRITE | SMB2_FILE_OVERWRITE_IF => {
						if create_disposition == SMB2_FILE_OVERWRITE && !exists {
							return Self::error_resp(
								&req.header,
								SMB2_STATUS_OBJECT_NAME_NOT_FOUND,
							);
						}
						share
							.nodes
							.insert(key.clone(), (norm, VirtualNode::File(Vec::new())));
					}
					_ => return Self::error_resp(&req.header, SMB2_STATUS_INVALID_PARAMETER),
				}

				let (_, node) = share.nodes.get(&key).unwrap();
				let (is_dir, file_attributes, end_of_file) = match node {
					VirtualNode::Dir => (true, 0x10u32, 0u64),
					VirtualNode::File(data) => (false, 0x80u32, data.len() as u64),
				};

				let fid = Smb2FileId {
					persistent: self.next_file_id,
					volatile: self.next_file_id ^ 0xA5A5_5A5A,
				};
				self.next_file_id += 1;
				self.handles.insert(
					fid,
					ServerOpenHandle {
						session_id: req.header.session_id,
						tree_id: req.header.tree_id,
						share_name,
						path_key: key,
						is_dir,
					},
				);

				Smb2Packet {
					header: Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS),
					body: Smb2Body::CreateResponse {
						file_attributes,
						end_of_file,
						file_id: fid,
					},
				}
			}
			Smb2Body::ReadRequest {
				length,
				offset,
				file_id,
			} => {
				let Some(h) = self.handles.get(&file_id) else {
					return Self::error_resp(&req.header, SMB2_STATUS_FILE_CLOSED);
				};
				let Some(share) = self.shares.get(&h.share_name) else {
					return Self::error_resp(&req.header, SMB2_STATUS_BAD_NETWORK_NAME);
				};
				let Some((_, VirtualNode::File(data))) = share.nodes.get(&h.path_key) else {
					return Self::error_resp(&req.header, SMB2_STATUS_INVALID_PARAMETER);
				};
				let off = offset as usize;
				if off >= data.len() {
					return Self::error_resp(&req.header, SMB2_STATUS_END_OF_FILE);
				}
				let end = off.saturating_add(length as usize).min(data.len());
				Smb2Packet {
					header: Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS),
					body: Smb2Body::ReadResponse {
						data: data[off..end].to_vec(),
					},
				}
			}
			Smb2Body::WriteRequest {
				offset,
				file_id,
				data,
			} => {
				let Some(h) = self.handles.get(&file_id).cloned() else {
					return Self::error_resp(&req.header, SMB2_STATUS_FILE_CLOSED);
				};
				let Some(share) = self.shares.get_mut(&h.share_name) else {
					return Self::error_resp(&req.header, SMB2_STATUS_BAD_NETWORK_NAME);
				};
				let Some((_, VirtualNode::File(file_buf))) = share.nodes.get_mut(&h.path_key) else {
					return Self::error_resp(&req.header, SMB2_STATUS_INVALID_PARAMETER);
				};
				let off = offset as usize;
				let needed = off + data.len();
				if needed > file_buf.len() {
					file_buf.resize(needed, 0);
				}
				file_buf[off..needed].copy_from_slice(&data);
				Smb2Packet {
					header: Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS),
					body: Smb2Body::WriteResponse {
						count: data.len() as u32,
					},
				}
			}
			Smb2Body::QueryDirectoryRequest {
				file_id,
				search_pattern,
				..
			} => {
				let Some(h) = self.handles.get(&file_id) else {
					return Self::error_resp(&req.header, SMB2_STATUS_FILE_CLOSED);
				};
				if !h.is_dir {
					return Self::error_resp(&req.header, SMB2_STATUS_INVALID_PARAMETER);
				}
				let Some(share) = self.shares.get(&h.share_name) else {
					return Self::error_resp(&req.header, SMB2_STATUS_BAD_NETWORK_NAME);
				};
				let dir_prefix = if h.path_key.is_empty() {
					String::new()
				} else {
					format!("{}\\", h.path_key)
				};
				let mut entries = Vec::new();
				for (node_key, (display_path, node)) in &share.nodes {
					if node_key.is_empty() || node_key == &h.path_key {
						continue;
					}
					let Some(rest) = node_key.strip_prefix(&dir_prefix) else {
						continue;
					};
					// Direct children only.
					if rest.contains('\\') {
						continue;
					}
					let leaf = display_path
						.rsplit('\\')
						.next()
						.unwrap_or(display_path)
						.to_string();
					if !wildcard_match(&search_pattern, &leaf) {
						continue;
					}
					let (is_directory, size) = match node {
						VirtualNode::Dir => (true, 0),
						VirtualNode::File(b) => (false, b.len() as u64),
					};
					entries.push(Smb2DirEntry {
						name: leaf,
						is_directory,
						size,
					});
				}
				if entries.is_empty() {
					return Self::error_resp(&req.header, SMB2_STATUS_NO_MORE_FILES);
				}
				Smb2Packet {
					header: Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS),
					body: Smb2Body::QueryDirectoryResponse { entries },
				}
			}
			Smb2Body::CloseRequest { file_id } => {
				let Some(h) = self.handles.remove(&file_id) else {
					return Self::error_resp(&req.header, SMB2_STATUS_FILE_CLOSED);
				};
				let (end_of_file, file_attributes) = self
					.shares
					.get(&h.share_name)
					.and_then(|s| s.nodes.get(&h.path_key))
					.map(|(_, n)| match n {
						VirtualNode::Dir => (0u64, 0x10u32),
						VirtualNode::File(b) => (b.len() as u64, 0x80u32),
					})
					.unwrap_or((0, 0x80));
				Smb2Packet {
					header: Smb2Header::new_response(&req.header, SMB2_STATUS_SUCCESS),
					body: Smb2Body::CloseResponse {
						end_of_file,
						file_attributes,
					},
				}
			}
			_ => Self::error_resp(&req.header, SMB2_STATUS_INVALID_PARAMETER),
		}
	}
}

fn normalize_rel_path(path: &str) -> String {
	path.replace('/', "\\")
		.trim_matches('\\')
		.to_string()
}

fn wildcard_match(pattern: &str, text: &str) -> bool {
	if pattern.is_empty() || pattern == "*" || pattern == "*.*" {
		return true;
	}
	let pat: Vec<char> = pattern.to_ascii_lowercase().chars().collect();
	let txt: Vec<char> = text.to_ascii_lowercase().chars().collect();
	let (mut pi, mut ti) = (0usize, 0usize);
	let (mut star_idx, mut match_idx) = (None, 0usize);

	while ti < txt.len() {
		if pi < pat.len() && (pat[pi] == '?' || pat[pi] == txt[ti]) {
			pi += 1;
			ti += 1;
		} else if pi < pat.len() && pat[pi] == '*' {
			star_idx = Some(pi);
			match_idx = ti;
			pi += 1;
		} else if let Some(si) = star_idx {
			pi = si + 1;
			match_idx += 1;
			ti = match_idx;
		} else {
			return false;
		}
	}
	while pi < pat.len() && pat[pi] == '*' {
		pi += 1;
	}
	pi == pat.len()
}

// ============================================================================
// rdbss.sys + mrxsmb.sys: UNC Router, NetUseAdd, SRV_OPEN & FOBX Cache
// ============================================================================

/// Parsed UNC path (`\\server\share\dir\file.txt`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UncPath {
	pub server: String,
	pub share: String,
	pub relative_path: String,
}

impl UncPath {
	/// Parses a UNC path starting with `\\` (or `//`).
	pub fn parse(raw: &str) -> NetResult<Self> {
		let rest = raw
			.strip_prefix("\\\\")
			.or_else(|| raw.strip_prefix("//"))
			.ok_or(NetDriverError::InvalidName)?;
		let normalized = rest.replace('/', "\\");
		let mut parts = normalized.splitn(3, '\\');
		let server = parts.next().unwrap_or("");
		let share = parts.next().unwrap_or("");
		if server.is_empty() || share.is_empty() {
			return Err(NetDriverError::InvalidName);
		}
		let rel = parts.next().unwrap_or("").trim_matches('\\');
		Ok(Self {
			server: server.to_string(),
			share: share.to_string(),
			relative_path: rel.to_string(),
		})
	}

	pub fn tree_root(&self) -> String {
		format!("\\\\{}\\{}", self.server, self.share)
	}
}

/// Mounted UNC tree connection (RDBSS `NET_ROOT` / `V_NET_ROOT`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TreeConnection {
	pub id: u64,
	pub server: String,
	pub share: String,
	pub local_drive: Option<String>,
	pub session_id: u64,
	pub tree_id: u32,
	pub dialect: u16,
}

/// RDBSS `SRV_OPEN`: remote file/directory open cached across `FOBX` handles.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SrvOpen {
	pub id: u64,
	pub tree_conn_id: u64,
	pub relative_path: String,
	pub file_id: Smb2FileId,
	pub is_directory: bool,
	pub end_of_file: u64,
	pub ref_count: u32,
}

/// RDBSS `FOBX` (File Object Extension): per-open client handle state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Fobx {
	pub id: u64,
	pub srv_open_id: u64,
	pub current_offset: u64,
}

/// RDBSS + MRxSmb client redirector and UNC router.
pub struct RdbssUncRouter {
	next_id: u64,
	next_msg_id: u64,
	client_guid: [u8; 16],
	connections: BTreeMap<u64, TreeConnection>,
	srv_opens: BTreeMap<u64, SrvOpen>,
	/// Maps `(tree_conn_id, lowercase_rel_path)` -> `srv_open_id` for open collapsing.
	open_cache: BTreeMap<(u64, String), u64>,
	fobx_table: BTreeMap<u64, Fobx>,
	open_cache_hits: u64,
}

impl Default for RdbssUncRouter {
	fn default() -> Self {
		Self::new()
	}
}

impl RdbssUncRouter {
	pub fn new() -> Self {
		Self {
			next_id: 1,
			next_msg_id: 1,
			client_guid: *b"VIBEOS-MRXSMB-01",
			connections: BTreeMap::new(),
			srv_opens: BTreeMap::new(),
			open_cache: BTreeMap::new(),
			fobx_table: BTreeMap::new(),
			open_cache_hits: 0,
		}
	}

	fn alloc_id(&mut self) -> u64 {
		let id = self.next_id;
		self.next_id += 1;
		id
	}

	fn next_message_id(&mut self) -> u64 {
		let id = self.next_msg_id;
		self.next_msg_id += 1;
		id
	}

	fn exchange(
		&mut self,
		server: &mut Smb2VirtualServer,
		pkt: Smb2Packet,
	) -> NetResult<Smb2Packet> {
		let wire_req = Smb2Protocol::encode(&pkt);
		let wire_resp = server.handle_packet(&wire_req);
		Smb2Protocol::decode(&wire_resp)
	}

	/// `NetUseAdd`: performs SMB2 `NEGOTIATE`, `SESSION_SETUP`, and `TREE_CONNECT`
	/// against `server` and registers the mounted UNC tree connection.
	pub fn net_use_add(
		&mut self,
		unc_root: &str,
		local_drive: Option<&str>,
		server: &mut Smb2VirtualServer,
	) -> NetResult<u64> {
		let unc = UncPath::parse(unc_root)?;

		// 1. NEGOTIATE
		let msg_id = self.next_message_id();
		let neg_resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(Smb2Command::Negotiate, msg_id, 0, 0),
				body: Smb2Body::NegotiateRequest {
					dialects: vec![SMB2_DIALECT_202, SMB2_DIALECT_210, SMB2_DIALECT_300, SMB2_DIALECT_311],
					client_guid: self.client_guid,
				},
			},
		)?;
		let dialect = match neg_resp.body {
			Smb2Body::NegotiateResponse {
				dialect_revision, ..
			} => dialect_revision,
			_ => return Err(NetDriverError::ProtocolError),
		};

		// 2. SESSION_SETUP
		let msg_id = self.next_message_id();
		let sess_resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(Smb2Command::SessionSetup, msg_id, 0, 0),
				body: Smb2Body::SessionSetupRequest {
					security_buffer: b"NTLMSSP-NEGOTIATE".to_vec(),
				},
			},
		)?;
		if sess_resp.header.status != SMB2_STATUS_SUCCESS {
			return Err(NetDriverError::AccessDenied);
		}
		let session_id = sess_resp.header.session_id;

		// 3. TREE_CONNECT
		let msg_id = self.next_message_id();
		let tree_resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(Smb2Command::TreeConnect, msg_id, session_id, 0),
				body: Smb2Body::TreeConnectRequest {
					path: unc.tree_root(),
				},
			},
		)?;
		if tree_resp.header.status != SMB2_STATUS_SUCCESS {
			return Err(NetDriverError::NotFound);
		}
		let tree_id = tree_resp.header.tree_id;

		let conn_id = self.alloc_id();
		self.connections.insert(
			conn_id,
			TreeConnection {
				id: conn_id,
				server: unc.server.to_ascii_lowercase(),
				share: unc.share.to_ascii_lowercase(),
				local_drive: local_drive.map(|d| d.to_ascii_uppercase()),
				session_id,
				tree_id,
				dialect,
			},
		);
		Ok(conn_id)
	}

	/// `NetUseDel`: sends SMB2 `TREE_DISCONNECT` and purges cached opens for this tree.
	pub fn net_use_del(
		&mut self,
		conn_id: u64,
		server: &mut Smb2VirtualServer,
	) -> NetResult<()> {
		let conn = self
			.connections
			.remove(&conn_id)
			.ok_or(NetDriverError::InvalidHandle)?;

		let msg_id = self.next_message_id();
		let resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(
					Smb2Command::TreeDisconnect,
					msg_id,
					conn.session_id,
					conn.tree_id,
				),
				body: Smb2Body::TreeDisconnectRequest,
			},
		)?;
		if resp.header.status != SMB2_STATUS_SUCCESS {
			return Err(NetDriverError::ProtocolError);
		}

		// Clean up SRV_OPEN, open cache, and FOBX entries belonging to this tree.
		let dead_opens: Vec<u64> = self
			.srv_opens
			.values()
			.filter(|o| o.tree_conn_id == conn_id)
			.map(|o| o.id)
			.collect();
		for oid in &dead_opens {
			self.srv_opens.remove(oid);
		}
		self.open_cache.retain(|(cid, _), _| *cid != conn_id);
		self.fobx_table
			.retain(|_, f| !dead_opens.contains(&f.srv_open_id));
		Ok(())
	}

	pub fn get_connection(&self, conn_id: u64) -> Option<&TreeConnection> {
		self.connections.get(&conn_id)
	}

	pub fn open_cache_hits(&self) -> u64 {
		self.open_cache_hits
	}

	/// Resolves a full UNC path to its mounted `TreeConnection`.
	fn resolve_tree(&self, unc: &UncPath) -> NetResult<TreeConnection> {
		let srv = unc.server.to_ascii_lowercase();
		let shr = unc.share.to_ascii_lowercase();
		self.connections
			.values()
			.find(|c| c.server == srv && c.share == shr)
			.cloned()
			.ok_or(NetDriverError::NotFound)
	}

	/// Opens or creates a remote file or directory by UNC path, collapsing onto a
	/// cached `SRV_OPEN` when possible and returning a fresh `FOBX` handle ID.
	pub fn open_unc(
		&mut self,
		unc_path: &str,
		create_disposition: u32,
		is_directory: bool,
		server: &mut Smb2VirtualServer,
	) -> NetResult<u64> {
		let unc = UncPath::parse(unc_path)?;
		let conn = self.resolve_tree(&unc)?;
		let rel_key = unc.relative_path.to_ascii_lowercase();

		// RDBSS SRV_OPEN collapsing for plain open requests.
		if create_disposition == SMB2_FILE_OPEN || create_disposition == SMB2_FILE_OPEN_IF {
			if let Some(&existing_open_id) = self.open_cache.get(&(conn.id, rel_key.clone())) {
				if let Some(open) = self.srv_opens.get_mut(&existing_open_id) {
					open.ref_count += 1;
					self.open_cache_hits += 1;
					let fobx_id = self.alloc_id();
					self.fobx_table.insert(
						fobx_id,
						Fobx {
							id: fobx_id,
							srv_open_id: existing_open_id,
							current_offset: 0,
						},
					);
					return Ok(fobx_id);
				}
			}
		}

		let msg_id = self.next_message_id();
		let create_options = if is_directory { 0x0000_0001 } else { 0x0000_0040 };
		let resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(
					Smb2Command::Create,
					msg_id,
					conn.session_id,
					conn.tree_id,
				),
				body: Smb2Body::CreateRequest {
					desired_access: 0x0012_019F,
					file_attributes: if is_directory { 0x10 } else { 0x80 },
					share_access: 0x07,
					create_disposition,
					create_options,
					name: unc.relative_path.clone(),
				},
			},
		)?;

		if resp.header.status != SMB2_STATUS_SUCCESS {
			return Err(match resp.header.status {
				SMB2_STATUS_OBJECT_NAME_NOT_FOUND => NetDriverError::NotFound,
				SMB2_STATUS_OBJECT_NAME_COLLISION => NetDriverError::AlreadyExists,
				_ => NetDriverError::ProtocolError,
			});
		}

		let (file_id, end_of_file, file_attributes) = match resp.body {
			Smb2Body::CreateResponse {
				file_id,
				end_of_file,
				file_attributes,
			} => (file_id, end_of_file, file_attributes),
			_ => return Err(NetDriverError::ProtocolError),
		};

		let srv_open_id = self.alloc_id();
		self.srv_opens.insert(
			srv_open_id,
			SrvOpen {
				id: srv_open_id,
				tree_conn_id: conn.id,
				relative_path: unc.relative_path,
				file_id,
				is_directory: (file_attributes & 0x10) != 0,
				end_of_file,
				ref_count: 1,
			},
		);
		self.open_cache.insert((conn.id, rel_key), srv_open_id);

		let fobx_id = self.alloc_id();
		self.fobx_table.insert(
			fobx_id,
			Fobx {
				id: fobx_id,
				srv_open_id,
				current_offset: 0,
			},
		);
		Ok(fobx_id)
	}

	/// Reads bytes from an open `FOBX` via SMB2 `READ`, advancing its stream offset.
	pub fn read_fobx(
		&mut self,
		fobx_id: u64,
		length: u32,
		server: &mut Smb2VirtualServer,
	) -> NetResult<Vec<u8>> {
		let (srv_open_id, offset) = {
			let f = self
				.fobx_table
				.get(&fobx_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			(f.srv_open_id, f.current_offset)
		};
		let (conn_id, file_id) = {
			let o = self
				.srv_opens
				.get(&srv_open_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			(o.tree_conn_id, o.file_id)
		};
		let conn = self
			.connections
			.get(&conn_id)
			.cloned()
			.ok_or(NetDriverError::Disconnected)?;

		let msg_id = self.next_message_id();
		let resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(
					Smb2Command::Read,
					msg_id,
					conn.session_id,
					conn.tree_id,
				),
				body: Smb2Body::ReadRequest {
					length,
					offset,
					file_id,
				},
			},
		)?;

		if resp.header.status == SMB2_STATUS_END_OF_FILE {
			return Ok(Vec::new());
		}
		if resp.header.status != SMB2_STATUS_SUCCESS {
			return Err(NetDriverError::ProtocolError);
		}
		let data = match resp.body {
			Smb2Body::ReadResponse { data } => data,
			_ => return Err(NetDriverError::ProtocolError),
		};
		if let Some(f) = self.fobx_table.get_mut(&fobx_id) {
			f.current_offset += data.len() as u64;
		}
		Ok(data)
	}

	/// Writes bytes to an open `FOBX` via SMB2 `WRITE`, advancing its stream offset.
	pub fn write_fobx(
		&mut self,
		fobx_id: u64,
		data: &[u8],
		server: &mut Smb2VirtualServer,
	) -> NetResult<u32> {
		let (srv_open_id, offset) = {
			let f = self
				.fobx_table
				.get(&fobx_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			(f.srv_open_id, f.current_offset)
		};
		let (conn_id, file_id) = {
			let o = self
				.srv_opens
				.get(&srv_open_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			(o.tree_conn_id, o.file_id)
		};
		let conn = self
			.connections
			.get(&conn_id)
			.cloned()
			.ok_or(NetDriverError::Disconnected)?;

		let msg_id = self.next_message_id();
		let resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(
					Smb2Command::Write,
					msg_id,
					conn.session_id,
					conn.tree_id,
				),
				body: Smb2Body::WriteRequest {
					offset,
					file_id,
					data: data.to_vec(),
				},
			},
		)?;

		if resp.header.status != SMB2_STATUS_SUCCESS {
			return Err(NetDriverError::ProtocolError);
		}
		let count = match resp.body {
			Smb2Body::WriteResponse { count } => count,
			_ => return Err(NetDriverError::ProtocolError),
		};
		if let Some(f) = self.fobx_table.get_mut(&fobx_id) {
			f.current_offset += count as u64;
		}
		if let Some(o) = self.srv_opens.get_mut(&srv_open_id) {
			let new_end = offset + count as u64;
			if new_end > o.end_of_file {
				o.end_of_file = new_end;
			}
		}
		Ok(count)
	}

	/// Enumerates entries in an open directory `FOBX` via SMB2 `QUERY_DIRECTORY`.
	pub fn query_directory(
		&mut self,
		fobx_id: u64,
		search_pattern: &str,
		server: &mut Smb2VirtualServer,
	) -> NetResult<Vec<Smb2DirEntry>> {
		let srv_open_id = self
			.fobx_table
			.get(&fobx_id)
			.ok_or(NetDriverError::InvalidHandle)?
			.srv_open_id;
		let (conn_id, file_id) = {
			let o = self
				.srv_opens
				.get(&srv_open_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			(o.tree_conn_id, o.file_id)
		};
		let conn = self
			.connections
			.get(&conn_id)
			.cloned()
			.ok_or(NetDriverError::Disconnected)?;

		let msg_id = self.next_message_id();
		let resp = self.exchange(
			server,
			Smb2Packet {
				header: Smb2Header::new_request(
					Smb2Command::QueryDirectory,
					msg_id,
					conn.session_id,
					conn.tree_id,
				),
				body: Smb2Body::QueryDirectoryRequest {
					file_info_class: 3, // FileBothDirectoryInformation
					flags: 0,
					file_id,
					search_pattern: search_pattern.to_string(),
				},
			},
		)?;

		if resp.header.status == SMB2_STATUS_NO_MORE_FILES {
			return Ok(Vec::new());
		}
		if resp.header.status != SMB2_STATUS_SUCCESS {
			return Err(NetDriverError::ProtocolError);
		}
		match resp.body {
			Smb2Body::QueryDirectoryResponse { entries } => Ok(entries),
			_ => Err(NetDriverError::ProtocolError),
		}
	}

	/// Closes a `FOBX` handle; sends SMB2 `CLOSE` when the underlying `SRV_OPEN`
	/// reference count drops to zero.
	pub fn close_fobx(&mut self, fobx_id: u64, server: &mut Smb2VirtualServer) -> NetResult<()> {
		let fobx = self
			.fobx_table
			.remove(&fobx_id)
			.ok_or(NetDriverError::InvalidHandle)?;

		let should_close_remote = {
			let open = self
				.srv_opens
				.get_mut(&fobx.srv_open_id)
				.ok_or(NetDriverError::InvalidHandle)?;
			open.ref_count = open.ref_count.saturating_sub(1);
			open.ref_count == 0
		};

		if should_close_remote {
			let open = self.srv_opens.remove(&fobx.srv_open_id).unwrap();
			self.open_cache
				.remove(&(open.tree_conn_id, open.relative_path.to_ascii_lowercase()));
			if let Some(conn) = self.connections.get(&open.tree_conn_id).cloned() {
				let msg_id = self.next_message_id();
				let resp = self.exchange(
					server,
					Smb2Packet {
						header: Smb2Header::new_request(
							Smb2Command::Close,
							msg_id,
							conn.session_id,
							conn.tree_id,
						),
						body: Smb2Body::CloseRequest {
							file_id: open.file_id,
						},
					},
				)?;
				if resp.header.status != SMB2_STATUS_SUCCESS {
					return Err(NetDriverError::ProtocolError);
				}
			}
		}
		Ok(())
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn smb2_header_wire_roundtrip() {
		let hdr = Smb2Header {
			credit_charge: 1,
			status: SMB2_STATUS_SUCCESS,
			command: Smb2Command::Create,
			credits: 16,
			flags: SMB2_FLAGS_SIGNED,
			next_command: 0,
			message_id: 42,
			process_id: 0x1234,
			tree_id: 7,
			session_id: 0x1122_3344_5566_7788,
			signature: [0xAB; 16],
		};
		let wire = hdr.encode();
		assert_eq!(wire.len(), 64);
		assert_eq!(&wire[0..4], &SMB2_MAGIC);
		assert_eq!(u16::from_le_bytes([wire[4], wire[5]]), 64);
		let decoded = Smb2Header::decode(&wire).unwrap();
		assert_eq!(decoded, hdr);
	}

	#[test]
	fn rdbss_unc_mount_read_write_query_dir_and_open_cache() {
		let mut srv = Smb2VirtualServer::new("filesrv01");
		srv.add_share("public", SMB2_SHARE_TYPE_DISK);
		srv.create_dir("public", "docs").unwrap();
		srv.put_file("public", "docs\\readme.txt", b"hello smb2")
			.unwrap();
		srv.put_file("public", "docs\\notes.md", b"# notes")
			.unwrap();

		let mut rdbss = RdbssUncRouter::new();
		let conn_id = rdbss
			.net_use_add("\\\\filesrv01\\public", Some("Z:"), &mut srv)
			.unwrap();
		let conn = rdbss.get_connection(conn_id).unwrap();
		assert_eq!(conn.dialect, SMB2_DIALECT_311);
		assert_eq!(conn.local_drive.as_deref(), Some("Z:"));

		// Open existing file twice -> second open collapses onto cached SRV_OPEN.
		let f1 = rdbss
			.open_unc(
				"\\\\filesrv01\\public\\docs\\readme.txt",
				SMB2_FILE_OPEN,
				false,
				&mut srv,
			)
			.unwrap();
		let f2 = rdbss
			.open_unc(
				"\\\\filesrv01\\public\\docs\\readme.txt",
				SMB2_FILE_OPEN,
				false,
				&mut srv,
			)
			.unwrap();
		assert_eq!(rdbss.open_cache_hits(), 1);

		let data = rdbss.read_fobx(f1, 64, &mut srv).unwrap();
		assert_eq!(data, b"hello smb2");
		rdbss.close_fobx(f1, &mut srv).unwrap();
		// Still open via f2!
		let data2 = rdbss.read_fobx(f2, 5, &mut srv).unwrap();
		assert_eq!(data2, b"hello");
		rdbss.close_fobx(f2, &mut srv).unwrap();

		// Create and write a new file.
		let f_new = rdbss
			.open_unc(
				"\\\\filesrv01\\public\\docs\\out.txt",
				SMB2_FILE_CREATE,
				false,
				&mut srv,
			)
			.unwrap();
		let written = rdbss.write_fobx(f_new, b"written over smb2", &mut srv).unwrap();
		assert_eq!(written, 17);
		rdbss.close_fobx(f_new, &mut srv).unwrap();

		// Query directory with *.txt filter.
		let dir_fobx = rdbss
			.open_unc("\\\\filesrv01\\public\\docs", SMB2_FILE_OPEN, true, &mut srv)
			.unwrap();
		let entries = rdbss.query_directory(dir_fobx, "*.txt", &mut srv).unwrap();
		assert_eq!(entries.len(), 2);
		assert!(entries.iter().any(|e| e.name == "readme.txt"));
		assert!(entries.iter().any(|e| e.name == "out.txt"));
		rdbss.close_fobx(dir_fobx, &mut srv).unwrap();

		// Disconnect tree cleanly.
		rdbss.net_use_del(conn_id, &mut srv).unwrap();
		assert!(rdbss.get_connection(conn_id).is_none());
	}
}
