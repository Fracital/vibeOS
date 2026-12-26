//! Microsoft Management Console (`mmc`) `.MSC` console file detector,
//! XML metadata extractor, and Windows 2000 built-in snap-in CLSID classifier.

pub const MSC_FORMAT_UNKNOWN: u32 = 0;
pub const MSC_FORMAT_CFB: u32 = 1; // Legacy OLE2 Compound File Binary (Win2k early)
pub const MSC_FORMAT_XML: u32 = 2; // XML `<MMC_ConsoleFile>` (Win2k/XP)

const CFB_MAGIC: [u8; 8] = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

pub fn detect_format(buf: &[u8]) -> u32 {
    if buf.len() >= 8 && buf[..8] == CFB_MAGIC {
        return MSC_FORMAT_CFB;
    }
    if find_bytes(buf, b"<MMC_ConsoleFile").is_some() {
        return MSC_FORMAT_XML;
    }
    MSC_FORMAT_UNKNOWN
}

pub fn find_bytes(hay: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || needle.len() > hay.len() {
        return None;
    }
    let limit = hay.len() - needle.len();
    for i in 0..=limit {
        if &hay[i..i + needle.len()] == needle {
            return Some(i);
        }
    }
    None
}

pub fn extract_attr<'a>(xml: &'a [u8], attr_name: &[u8]) -> Option<&'a [u8]> {
    let mut off = 0usize;
    while off < xml.len() {
        let rel = find_bytes(&xml[off..], attr_name)?;
        let pos = off + rel;
        let after = pos + attr_name.len();
        if after + 2 <= xml.len() && xml[after] == b'=' && (xml[after + 1] == b'"' || xml[after + 1] == b'\'') {
            let quote = xml[after + 1];
            let start = after + 2;
            if let Some(end_rel) = xml[start..].iter().position(|&c| c == quote) {
                return Some(&xml[start..start + end_rel]);
            }
            return None;
        }
        off = after;
    }
    None
}

pub fn count_tag(xml: &[u8], open_tag: &[u8]) -> u32 {
    let mut count = 0u32;
    let mut off = 0usize;
    while off + open_tag.len() <= xml.len() {
        match find_bytes(&xml[off..], open_tag) {
            Some(rel) => {
                count += 1;
                off += rel + open_tag.len();
            }
            None => break,
        }
    }
    count
}

fn eq_ci(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    for i in 0..a.len() {
        if a[i].to_ascii_uppercase() != b[i].to_ascii_uppercase() {
            return false;
        }
    }
    true
}

/// Classifies common Windows 2000 MMC snap-in CLSIDs.
pub fn classify_snapin_clsid(clsid: &[u8]) -> &'static [u8] {
    if eq_ci(clsid, b"{58221C67-EA27-11CF-ADCF-00AA00A80033}") {
        b"Computer Management"
    } else if eq_ci(clsid, b"{975797FC-4E2A-11D0-B702-00C04FD8DBF7}") {
        b"Event Viewer"
    } else if eq_ci(clsid, b"{8EAD3A12-B2C1-11D0-83AA-00A0C92C9D5D}") {
        b"Disk Management"
    } else if eq_ci(clsid, b"{5D6179C8-17EC-11D1-9AA9-00C04FD8FE93}") {
        b"Local Users and Groups"
    } else if eq_ci(clsid, b"{74246BFC-4C96-11D0-ABEF-0020AF6B0B7A}") {
        b"Device Manager"
    } else if eq_ci(clsid, b"{58221C66-EA27-11CF-ADCF-00AA00A80033}") {
        b"Services"
    } else if eq_ci(clsid, b"{7478EF61-8C46-11D1-8D99-00A0C913CAD4}") {
        b"Performance"
    } else {
        b"Custom Snap-in"
    }
}
