//! Windows 3.1 Write core grounded in `WIN31/WIN31/APPS/WRITE/FILEDEFS.H`.

pub const WRI_MAGIC: u16 = 0o137061; // 0xBE31 (standard Windows Write)
pub const WRI_MAGIC_OLD: u16 = 0o177062; // 0xFE32 (SAND / older Write)
pub const WRI_MAGIC_TOOL: u16 = 0xAB00; // ((0253 << 8) + 0)
pub const WRI_SECTOR_SIZE: usize = 128;

pub const TOOL_MW: u16 = (b'M' as u16) | ((b'W' as u16) << 8);
pub const TOOL_SY: u16 = (b'S' as u16) | ((b'Y' as u16) << 8);
pub const TOOL_HP: u16 = (b'H' as u16) | ((b'P' as u16) << 8);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WriFib {
    pub w_ident: u16,
    pub dty: u16,
    pub w_tool: u16,
    pub fc_mac: u32,
    pub pn_para: u16,
    pub pn_fntb: u16,
    pub pn_sep: u16,
    pub pn_setb: u16,
    pub pn_bftb: u16,
    pub pn_ffntb: u16,
    pub pn_mac: u16,
}

#[inline]
fn le_u16(b: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([b[off], b[off + 1]])
}

#[inline]
fn le_u32(b: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([b[off], b[off + 1], b[off + 2], b[off + 3]])
}

/// Parses a 128-byte Windows Write `.WRI` FIB header.
pub fn parse_fib(bytes: &[u8]) -> Option<WriFib> {
    if bytes.len() < WRI_SECTOR_SIZE {
        return None;
    }
    let w_ident = le_u16(bytes, 0);
    if w_ident != WRI_MAGIC && w_ident != WRI_MAGIC_OLD {
        return None;
    }
    Some(WriFib {
        w_ident,
        dty: le_u16(bytes, 2),
        w_tool: le_u16(bytes, 4),
        fc_mac: le_u32(bytes, 14),
        pn_para: le_u16(bytes, 18),
        pn_fntb: le_u16(bytes, 20),
        pn_sep: le_u16(bytes, 22),
        pn_setb: le_u16(bytes, 24),
        pn_bftb: le_u16(bytes, 26),
        pn_ffntb: le_u16(bytes, 28),
        pn_mac: le_u16(bytes, 96),
    })
}
