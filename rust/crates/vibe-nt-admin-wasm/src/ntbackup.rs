//! NT Backup (`ntbackup`) Microsoft Tape Format (MTF v1.0) header & stream parser.
//! Grounded directly in `/home/dev/src/NT-782/PRIVATE/UTILS/NTBACKUP/INC/MTF.H`
//! and `SRC/CHECKSUM.C`.

pub const MTF_DB_HDR_SIZE: usize = 52;
pub const MTF_STREAM_HDR_SIZE: usize = 22;

pub const MTF_FORMAT_VER_MAJOR: u8 = 1;
pub const MTF_FORMAT_VER_MINOR: u8 = 0;

pub const MTF_BLOCK_UNKNOWN: u32 = 0;
pub const MTF_BLOCK_TAPE: u32 = 1;
pub const MTF_BLOCK_VOLB: u32 = 2;
pub const MTF_BLOCK_SSET: u32 = 3;
pub const MTF_BLOCK_ESET: u32 = 4;
pub const MTF_BLOCK_EOTM: u32 = 5;
pub const MTF_BLOCK_DIRB: u32 = 6;
pub const MTF_BLOCK_FILE: u32 = 7;
pub const MTF_BLOCK_CFIL: u32 = 8;
pub const MTF_BLOCK_ESPB: u32 = 9;
pub const MTF_BLOCK_SSES: u32 = 10;
pub const MTF_BLOCK_ESES: u32 = 11;

#[inline]
fn rd_u16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
fn rd_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

#[inline]
fn rd_u64(b: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        b[off], b[off + 1], b[off + 2], b[off + 3], b[off + 4], b[off + 5], b[off + 6], b[off + 7],
    ])
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MtfDbHdr {
    pub block_type: [u8; 4],
    pub block_type_id: u32,
    pub block_attribs: u32,
    pub offset_to_data: u16,
    pub machine_os_id: u8,
    pub machine_os_version: u8,
    pub displayable_size: u64,
    pub logical_block_address: u64,
    pub session_id: u64,
    pub control_block_id: u32,
    pub string_type: u8,
    pub hdr_chksm: u16,
    pub checksum_ok: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MtfDateTime {
    pub year: u16,
    pub month: u8,
    pub day: u8,
    pub hour: u8,
    pub minute: u8,
    pub second: u8,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MtfStreamHdr {
    pub id: u32,
    pub fs_attribs: u16,
    pub tf_attribs: u16,
    pub data_length: u64,
    pub encr_algor: u16,
    pub comp_algor: u16,
    pub chksum: u16,
}

pub fn classify_block_type(tag: &[u8; 4]) -> u32 {
    match tag {
        b"TAPE" => MTF_BLOCK_TAPE,
        b"VOLB" => MTF_BLOCK_VOLB,
        b"SSET" => MTF_BLOCK_SSET,
        b"ESET" => MTF_BLOCK_ESET,
        b"EOTM" => MTF_BLOCK_EOTM,
        b"DIRB" => MTF_BLOCK_DIRB,
        b"FILE" => MTF_BLOCK_FILE,
        b"CFIL" => MTF_BLOCK_CFIL,
        b"ESPB" => MTF_BLOCK_ESPB,
        b"SSES" => MTF_BLOCK_SSES,
        b"ESES" => MTF_BLOCK_ESES,
        _ => MTF_BLOCK_UNKNOWN,
    }
}

/// Computes the MTF DBLK header checksum per `MTF.H`:
/// XOR each 16-bit word preceding `hdr_chksm` (offset 50, i.e., 25 words).
pub fn compute_header_checksum(hdr: &[u8]) -> u16 {
    if hdr.len() < MTF_DB_HDR_SIZE {
        return 0;
    }
    let mut chk = 0u16;
    let mut i = 0usize;
    while i < 50 {
        chk ^= rd_u16(hdr, i);
        i += 2;
    }
    chk
}

pub fn parse_db_hdr(buf: &[u8]) -> Option<MtfDbHdr> {
    if buf.len() < MTF_DB_HDR_SIZE {
        return None;
    }
    let block_type = [buf[0], buf[1], buf[2], buf[3]];
    let non_zero_type = block_type != [0, 0, 0, 0];
    let hdr_chksm = rd_u16(buf, 50);
    let computed = compute_header_checksum(buf);
    Some(MtfDbHdr {
        block_type,
        block_type_id: classify_block_type(&block_type),
        block_attribs: rd_u32(buf, 4),
        offset_to_data: rd_u16(buf, 8),
        machine_os_id: buf[10],
        machine_os_version: buf[11],
        displayable_size: rd_u64(buf, 12),
        logical_block_address: rd_u64(buf, 20),
        session_id: rd_u64(buf, 28),
        control_block_id: rd_u32(buf, 36),
        string_type: buf[48],
        hdr_chksm,
        checksum_ok: non_zero_type && hdr_chksm == computed,
    })
}

/// Unpacks 5-byte `MTF_DATE_TIME` per `MTF.H` bit diagram:
/// `yyyyyyyy yyyyyymm mmdddddh hhhhmmmm mmssssss`
pub fn unpack_date_time(b: &[u8]) -> Option<MtfDateTime> {
    if b.len() < 5 {
        return None;
    }
    let val: u64 = ((b[0] as u64) << 32)
        | ((b[1] as u64) << 24)
        | ((b[2] as u64) << 16)
        | ((b[3] as u64) << 8)
        | (b[4] as u64);
    let year = ((val >> 26) & 0x3fff) as u16;
    let month = ((val >> 22) & 0x0f) as u8;
    let day = ((val >> 17) & 0x1f) as u8;
    let hour = ((val >> 12) & 0x1f) as u8;
    let minute = ((val >> 6) & 0x3f) as u8;
    let second = (val & 0x3f) as u8;
    Some(MtfDateTime {
        year,
        month,
        day,
        hour,
        minute,
        second,
    })
}

pub fn parse_stream_hdr(buf: &[u8]) -> Option<MtfStreamHdr> {
    if buf.len() < MTF_STREAM_HDR_SIZE {
        return None;
    }
    Some(MtfStreamHdr {
        id: rd_u32(buf, 0),
        fs_attribs: rd_u16(buf, 4),
        tf_attribs: rd_u16(buf, 6),
        data_length: rd_u64(buf, 8),
        encr_algor: rd_u16(buf, 16),
        comp_algor: rd_u16(buf, 18),
        chksum: rd_u16(buf, 20),
    })
}
