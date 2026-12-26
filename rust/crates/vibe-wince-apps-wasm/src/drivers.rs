//! Windows CE USB/BTH HID report parser and NDIS / 802.11 helper.
//! Grounded in:
//! - `/home/dev/src/WINCE600/PRIVATE/WINCEOS/COMM/BLUETOOTH/PROFILES/HID/BASE/hidpkt.h`
//! - `/home/dev/src/WINCE420/PRIVATE/WINCEOS/COMM/NDISMINI/PCX500/DRV/802_11.h`

pub const BTHHID_TYPICAL_PAYLOAD: usize = 64;

// NDIS 802.11 OIDs (standard NDIS 5.x / WinCE values)
pub const OID_802_11_BSSID: u32 = 0x0d01_0101;
pub const OID_802_11_SSID: u32 = 0x0d01_0102;
pub const OID_802_11_INFRASTRUCTURE_MODE: u32 = 0x0d01_0108;
pub const OID_802_11_FRAGMENTATION_THRESHOLD: u32 = 0x0d01_0209;
pub const OID_802_11_TX_POWER_LEVEL: u32 = 0x0d01_020a;
pub const OID_802_11_RSSI: u32 = 0x0d01_0206;
pub const OID_802_11_RSSI_TRIGGER: u32 = 0x0d01_0207;
pub const OID_802_11_POWER_MODE: u32 = 0x0d01_0216;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HidPacketInfo {
    pub report_type: u8,
    pub report_id: u8,
    pub payload_len: u8,
}

/// Parse a `BTHHIDPacket` frame: byte 0 = header (low nibble report type),
/// optional byte 1 = report ID when `has_report_id != 0`, followed by payload (<= 64 bytes).
pub fn hid_parse_packet(data: &[u8], has_report_id: bool) -> Option<HidPacketInfo> {
    if data.is_empty() {
        return None;
    }
    let header = data[0];
    let report_type = header & 0x0f;
    let (report_id, payload_start) = if has_report_id {
        if data.len() < 2 {
            return None;
        }
        (data[1], 2)
    } else {
        (0, 1)
    };
    let payload_len = (data.len() - payload_start).min(BTHHID_TYPICAL_PAYLOAD) as u8;
    Some(HidPacketInfo {
        report_type,
        report_id,
        payload_len,
    })
}

/// Pack a boot-protocol USB HID keyboard report (8 bytes: `[mod, reserved, k0..k5]`)
/// into a u32 summary: bits 0..7 = modifiers, bits 8..15 = first key, bits 16..23 = active key count.
pub fn hid_decode_boot_kbd(report: &[u8]) -> u32 {
    if report.len() < 8 {
        return 0;
    }
    let mods = report[0] as u32;
    let first_key = report[2] as u32;
    let mut active = 0u32;
    let mut i = 2;
    while i < 8 {
        if report[i] != 0 {
            active += 1;
        }
        i += 1;
    }
    mods | (first_key << 8) | (active << 16)
}

/// Decode a boot-protocol USB HID mouse report (3 or 4 bytes: `[buttons, dx, dy, (wheel)]`).
/// Returns packed `(buttons: u8, dx: i8, dy: i8, wheel: i8)`.
pub fn hid_decode_boot_mouse(report: &[u8]) -> u32 {
    if report.len() < 3 {
        return 0;
    }
    let buttons = report[0] as u32;
    let dx = report[1] as u32;
    let dy = report[2] as u32;
    let wheel = if report.len() >= 4 { report[3] as u32 } else { 0 };
    buttons | (dx << 8) | (dy << 16) | (wheel << 24)
}

/// RFC 1071 one's-complement checksum (used by NDIS IPv4/TCP offload helpers).
pub fn ipv4_checksum(header: &[u8]) -> u16 {
    let mut sum: u32 = 0;
    let mut i = 0;
    while i + 1 < header.len() {
        let word = u16::from_be_bytes([header[i], header[i + 1]]) as u32;
        sum = sum.wrapping_add(word);
        i += 2;
    }
    if i < header.len() {
        sum = sum.wrapping_add((header[i] as u32) << 8);
    }
    while (sum >> 16) != 0 {
        sum = (sum & 0xffff) + (sum >> 16);
    }
    !(sum as u16)
}

/// Parse an Ethernet II header (14 bytes) and return the EtherType (or 0 if too short).
pub fn eth_ethertype(frame: &[u8]) -> u16 {
    if frame.len() < 14 {
        return 0;
    }
    u16::from_be_bytes([frame[12], frame[13]])
}

pub struct Ndis80211State {
    pub bssid: [u8; 6],
    pub ssid_len: u8,
    pub ssid: [u8; 32],
    pub rssi: i32,
    pub rssi_trigger: i32,
    pub infra_mode: u32,
    pub power_mode: u32,
    pub tx_power_mw: u32,
    pub frag_threshold: u32,
}

impl Ndis80211State {
    pub const fn new() -> Self {
        Self {
            bssid: [0; 6],
            ssid_len: 0,
            ssid: [0; 32],
            rssi: -60,
            rssi_trigger: -75,
            infra_mode: 1, // Infrastructure
            power_mode: 0, // CAM (Constantly Awake Mode)
            tx_power_mw: 100,
            frag_threshold: 2346,
        }
    }

    pub fn query_u32(&self, oid: u32) -> i32 {
        match oid {
            OID_802_11_RSSI => self.rssi,
            OID_802_11_RSSI_TRIGGER => self.rssi_trigger,
            OID_802_11_INFRASTRUCTURE_MODE => self.infra_mode as i32,
            OID_802_11_POWER_MODE => self.power_mode as i32,
            OID_802_11_TX_POWER_LEVEL => self.tx_power_mw as i32,
            OID_802_11_FRAGMENTATION_THRESHOLD => self.frag_threshold as i32,
            _ => -1,
        }
    }

    pub fn set_u32(&mut self, oid: u32, val: i32) -> bool {
        match oid {
            OID_802_11_RSSI_TRIGGER => {
                self.rssi_trigger = val;
                true
            }
            OID_802_11_INFRASTRUCTURE_MODE => {
                self.infra_mode = val as u32;
                true
            }
            OID_802_11_POWER_MODE => {
                self.power_mode = val as u32;
                true
            }
            OID_802_11_TX_POWER_LEVEL => {
                if val > 0 && val <= 1000 {
                    self.tx_power_mw = val as u32;
                    true
                } else {
                    false
                }
            }
            OID_802_11_FRAGMENTATION_THRESHOLD => {
                if (256..=2346).contains(&val) {
                    self.frag_threshold = val as u32;
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    /// Evaluate `OID_802_11_RSSI_TRIGGER` event semantics from `802_11.h`.
    pub fn check_rssi_trigger(&self, prev_rssi: i32, new_rssi: i32) -> bool {
        if self.rssi_trigger == new_rssi {
            true
        } else if self.rssi_trigger < prev_rssi {
            new_rssi <= self.rssi_trigger
        } else {
            new_rssi >= self.rssi_trigger
        }
    }
}
