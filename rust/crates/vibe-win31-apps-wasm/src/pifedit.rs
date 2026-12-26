//! Windows 3.1 PIF Editor core grounded in `WIN31/WIN31/WIN386R/PIFEDIT/PIF.H`.

pub const PIF_SIZE: usize = 367; // Base PIFOLD286STR size before checksum/ext headers
pub const PIF_EXT_HEADER_SIZE: usize = 22; // extsig[16] + next(2) + offset(2) + size(2)
pub const PIF_LAST_HEADER_PTR: u16 = 0xFFFF;

pub const STD_HDR_SIG: &[u8; 16] = b"MICROSOFT PIFEX\0";
pub const W386_HDR_SIG: &[u8; 16] = b"WINDOWS 386 3.0\0";
pub const W286_HDR_SIG_30: &[u8; 16] = b"WINDOWS 286 3.0\0";

// Bits of PfW386Flags from PIF.H
pub const F_ENABLE_CLOSE: u32 = 0x0000_0001;
pub const F_BACKGROUND: u32 = 0x0000_0002;
pub const F_EXCLUSIVE: u32 = 0x0000_0004;
pub const F_FULLSCREEN: u32 = 0x0000_0008;
pub const F_ALTTAB_DIS: u32 = 0x0000_0020;
pub const F_ALTESC_DIS: u32 = 0x0000_0040;
pub const F_ALTSPACE_DIS: u32 = 0x0000_0080;
pub const F_ALTENTER_DIS: u32 = 0x0000_0100;
pub const F_ALTPRTSC_DIS: u32 = 0x0000_0200;
pub const F_PRTSC_DIS: u32 = 0x0000_0400;
pub const F_CTRLESC_DIS: u32 = 0x0000_0800;
pub const F_POLLING_DETECT: u32 = 0x0000_1000;

/// Computes the 8-bit additive checksum over bytes `2..367` of a PIF record.
#[inline]
pub fn pif_checksum(bytes: &[u8]) -> u8 {
    if bytes.len() < PIF_SIZE {
        return 0;
    }
    let mut sum = 0u8;
    let mut i = 2usize;
    while i < PIF_SIZE {
        sum = sum.wrapping_add(bytes[i]);
        i += 1;
    }
    sum
}

/// Validates a PIF buffer and checks for `MICROSOFT PIFEX` / `WINDOWS 386 3.0` / `WINDOWS 286 3.0`.
/// Returns bitmask: bit 0 = checksum valid, bit 1 = has PIFEX, bit 2 = has W386 ext, bit 3 = has W286 ext.
pub fn validate_pif(bytes: &[u8]) -> u32 {
    if bytes.len() < PIF_SIZE {
        return 0;
    }
    let mut flags = 0u32;
    if bytes[1] == pif_checksum(bytes) {
        flags |= 1;
    }
    let mut off = PIF_SIZE;
    let mut steps = 0u32;
    while off + PIF_EXT_HEADER_SIZE <= bytes.len() && steps < 16 {
        let sig = &bytes[off..off + 16];
        if sig == STD_HDR_SIG {
            flags |= 2;
        } else if sig == W386_HDR_SIG {
            flags |= 4;
        } else if sig == W286_HDR_SIG_30 {
            flags |= 8;
        }
        let next = u16::from_le_bytes([bytes[off + 16], bytes[off + 17]]);
        if next == PIF_LAST_HEADER_PTR || next as usize <= off {
            break;
        }
        off = next as usize;
        steps += 1;
    }
    flags
}
