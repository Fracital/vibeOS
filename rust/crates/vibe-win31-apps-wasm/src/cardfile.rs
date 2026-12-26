//! Windows 3.1 Cardfile core grounded in `WIN31/WIN31/APPS/CARDFILE/{CARDFILE.H, READ.C, WRITE.C}`.

pub const SIG_RRG: [u8; 3] = *b"RRG"; // Win3.1 OLE cardfile signature
pub const SIG_MGC: [u8; 3] = *b"MGC"; // Legacy Win3.0 cardfile signature

pub const LINELENGTH: usize = 40;
pub const CARDLINES: usize = 11;
pub const CARDTEXTSIZE: usize = (LINELENGTH + 1) * CARDLINES; // 451

pub const FNEW: u8 = 0x01;
pub const FDIRTY: u8 = 0x02;
pub const FTMPFILE: u8 = 0x04;

pub const CRD_FORMAT_INVALID: u32 = 0;
pub const CRD_FORMAT_MGC: u32 = 1;
pub const CRD_FORMAT_RRG: u32 = 2;

/// Parses a `.CRD` header prefix: 3-byte magic (`RRG` or `MGC`), optional 4-byte `idObjectMax` (RRG),
/// and 2-byte `cCards`.
/// Returns `(format_id, card_count)`.
pub fn parse_crd_header(bytes: &[u8]) -> (u32, u16) {
    if bytes.len() < 5 {
        return (CRD_FORMAT_INVALID, 0);
    }
    if bytes[0] == SIG_MGC[0] && bytes[1] == SIG_MGC[1] && bytes[2] == SIG_MGC[2] {
        let count = u16::from_le_bytes([bytes[3], bytes[4]]);
        return (CRD_FORMAT_MGC, count);
    }
    if bytes[0] == SIG_RRG[0] && bytes[1] == SIG_RRG[1] && bytes[2] == SIG_RRG[2] {
        if bytes.len() < 9 {
            return (CRD_FORMAT_INVALID, 0);
        }
        let count = u16::from_le_bytes([bytes[7], bytes[8]]);
        return (CRD_FORMAT_RRG, count);
    }
    (CRD_FORMAT_INVALID, 0)
}

#[inline]
fn ascii_lower(b: u8) -> u8 {
    if b >= b'A' && b <= b'Z' { b + 32 } else { b }
}

/// Finds `needle` inside `haystack` starting at `start_off`. Returns offset or `-1`.
pub fn find_text(haystack: &[u8], needle: &[u8], start_off: usize, match_case: bool) -> i32 {
    if needle.is_empty() || needle.len() > haystack.len() || start_off >= haystack.len() {
        return -1;
    }
    let last = haystack.len() - needle.len();
    let mut i = start_off;
    while i <= last {
        let mut ok = true;
        let mut j = 0usize;
        while j < needle.len() {
            let a = haystack[i + j];
            let b = needle[j];
            let eq = if match_case {
                a == b
            } else {
                ascii_lower(a) == ascii_lower(b)
            };
            if !eq {
                ok = false;
                break;
            }
            j += 1;
        }
        if ok {
            return i as i32;
        }
        i += 1;
    }
    -1
}
