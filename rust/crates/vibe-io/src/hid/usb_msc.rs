//! USB Mass Storage Bulk-Only Transport (BOT) and SCSI SPC/SBC command state machine.
//!
//! Matches `src/dos/usbMassStorage.ts` and adds `READ_CAPACITY_16` (0x9E), `REPORT_LUNS` (0xA0),
//! and binary snapshot serialize/deserialize.

use std::collections::BTreeMap;

use super::{
    encode_usb_string_descriptor, BinReader, SnapshotError, UsbInResult, UsbOutResult,
    UsbSetupPacket, SECTOR_SIZE,
};

pub const USB_STORAGE_VENDOR_ID: u16 = 0x0627;
pub const USB_STORAGE_PRODUCT_ID: u16 = 0x0003;
pub const USB_STORAGE_EP_IN: u8 = 1;
pub const USB_STORAGE_EP_OUT: u8 = 2;
pub const BULK_MAX_PACKET: usize = 64;

pub const CBW_SIGNATURE: u32 = 0x4342_5355; // "USBC"
pub const CSW_SIGNATURE: u32 = 0x5342_5355; // "USBS"
pub const CSW_PASSED: u8 = 0;
pub const CSW_FAILED: u8 = 1;
pub const CSW_PHASE_ERROR: u8 = 2;

// SCSI sense keys and additional sense codes
pub const SENSE_NONE: u8 = 0x00;
pub const SENSE_NOT_READY: u8 = 0x02;
pub const SENSE_ILLEGAL_REQUEST: u8 = 0x05;

pub const ASC_INVALID_OPCODE: u8 = 0x20;
pub const ASC_LBA_OUT_OF_RANGE: u8 = 0x21;
pub const ASC_INVALID_FIELD_IN_CDB: u8 = 0x24;
pub const ASC_MEDIUM_NOT_PRESENT: u8 = 0x3A;

// SCSI opcodes
pub const SCSI_TEST_UNIT_READY: u8 = 0x00;
pub const SCSI_REQUEST_SENSE: u8 = 0x03;
pub const SCSI_INQUIRY: u8 = 0x12;
pub const SCSI_MODE_SENSE_6: u8 = 0x1A;
pub const SCSI_START_STOP_UNIT: u8 = 0x1B;
pub const SCSI_PREVENT_ALLOW_MEDIUM_REMOVAL: u8 = 0x1E;
pub const SCSI_READ_FORMAT_CAPACITIES: u8 = 0x23;
pub const SCSI_READ_CAPACITY_10: u8 = 0x25;
pub const SCSI_READ_10: u8 = 0x28;
pub const SCSI_WRITE_10: u8 = 0x2A;
pub const SCSI_VERIFY_10: u8 = 0x2F;
pub const SCSI_SYNCHRONIZE_CACHE_10: u8 = 0x35;
pub const SCSI_MODE_SENSE_10: u8 = 0x5A;
pub const SCSI_SERVICE_ACTION_IN_16: u8 = 0x9E;
pub const SCSI_SA_READ_CAPACITY_16: u8 = 0x10;
pub const SCSI_REPORT_LUNS: u8 = 0xA0;

const SNAPSHOT_MAGIC: [u8; 4] = *b"UMSC";
const SNAPSHOT_VERSION: u32 = 1;
const MAX_SNAPSHOT_BUF: usize = 64 * 1024 * 1024;
const MAX_SNAPSHOT_COW_SECTORS: usize = 131_072;

pub const USB_STORAGE_DEVICE_DESC: [u8; 18] = [
    18,
    0x01,
    0x10,
    0x01, // bcdUSB 1.10
    0x00,
    0x00,
    0x00, // class per interface
    64,   // bMaxPacketSize0
    (USB_STORAGE_VENDOR_ID & 0xFF) as u8,
    (USB_STORAGE_VENDOR_ID >> 8) as u8,
    (USB_STORAGE_PRODUCT_ID & 0xFF) as u8,
    (USB_STORAGE_PRODUCT_ID >> 8) as u8,
    0x00,
    0x01, // bcdDevice 1.00
    1,
    2,
    3, // iManufacturer, iProduct, iSerialNumber (BOT requires a serial)
    1,
];

pub const USB_STORAGE_CONFIG_DESC: [u8; 32] = [
    9,
    0x02,
    32,
    0,
    1,
    1,
    0,
    0x80,
    50,
    // interface: mass storage, SCSI transparent, bulk-only
    9,
    0x04,
    0,
    0,
    2,
    0x08,
    0x06,
    0x50,
    0,
    7,
    0x05,
    0x80 | USB_STORAGE_EP_IN,
    0x02,
    BULK_MAX_PACKET as u8,
    0,
    0,
    7,
    0x05,
    USB_STORAGE_EP_OUT,
    0x02,
    BULK_MAX_PACKET as u8,
    0,
    0,
];

/// Block storage backend for [`UsbMassStorageDevice`].
pub trait UsbStorageBackend {
    fn size_bytes(&self) -> u64;
    fn read_sectors(&mut self, lba: u64, count: u32, out: &mut [u8]) -> bool;
    fn write_sectors(&mut self, _lba: u64, _data: &[u8]) -> bool {
        false
    }
    fn is_read_only(&self) -> bool {
        true
    }
}

/// Simple in-memory block backend useful for tests, RAM disks, and WASM environments.
#[derive(Debug, Clone)]
pub struct MemoryBlockBackend {
    pub data: Vec<u8>,
    pub read_only: bool,
}

impl MemoryBlockBackend {
    pub fn new(sector_count: usize, read_only: bool) -> Self {
        Self {
            data: vec![0u8; sector_count.saturating_mul(SECTOR_SIZE)],
            read_only,
        }
    }

    pub fn from_bytes(data: Vec<u8>, read_only: bool) -> Self {
        Self { data, read_only }
    }
}

impl UsbStorageBackend for MemoryBlockBackend {
    fn size_bytes(&self) -> u64 {
        self.data.len() as u64
    }

    fn read_sectors(&mut self, lba: u64, count: u32, out: &mut [u8]) -> bool {
        let start = match lba.checked_mul(SECTOR_SIZE as u64) {
            Some(v) => v as usize,
            None => return false,
        };
        let len = (count as usize).saturating_mul(SECTOR_SIZE);
        if out.len() < len || start.saturating_add(len) > self.data.len() {
            return false;
        }
        out[..len].copy_from_slice(&self.data[start..start + len]);
        true
    }

    fn write_sectors(&mut self, lba: u64, data: &[u8]) -> bool {
        if self.read_only {
            return false;
        }
        let start = match lba.checked_mul(SECTOR_SIZE as u64) {
            Some(v) => v as usize,
            None => return false,
        };
        if start.saturating_add(data.len()) > self.data.len() {
            return false;
        }
        self.data[start..start + data.len()].copy_from_slice(data);
        true
    }

    fn is_read_only(&self) -> bool {
        self.read_only
    }
}

#[derive(Debug, Clone)]
pub struct UsbMassStorageOptions {
    pub read_only: bool,
    pub vendor: String,
    pub product: String,
}

impl Default for UsbMassStorageOptions {
    fn default() -> Self {
        Self {
            read_only: false,
            vendor: "vibeOS".to_string(),
            product: "USB Drive".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum BotPhase {
    Cbw = 0,
    DataIn = 1,
    DataOut = 2,
    Csw = 3,
}

impl BotPhase {
    fn from_u8(v: u8) -> Result<Self, SnapshotError> {
        match v {
            0 => Ok(Self::Cbw),
            1 => Ok(Self::DataIn),
            2 => Ok(Self::DataOut),
            3 => Ok(Self::Csw),
            _ => Err(SnapshotError::InvalidData("invalid BOT phase")),
        }
    }
}

fn pad_ascii<const N: usize>(s: &str) -> [u8; N] {
    let mut out = [b' '; N];
    let bytes = s.as_bytes();
    let n = bytes.len().min(N);
    out[..n].copy_from_slice(&bytes[..n]);
    out
}

/// USB Mass Storage device (Bulk-Only Transport + SCSI transparent command set).
pub struct UsbMassStorageDevice<B: UsbStorageBackend> {
    pub address: u8,
    pub configuration: u8,
    pending_address: i16,
    ctrl_data: Vec<u8>,
    ctrl_offset: usize,

    backend: B,
    read_only: bool,
    cow: BTreeMap<u64, [u8; SECTOR_SIZE]>,
    vendor: [u8; 8],
    product: [u8; 16],

    // Bulk-Only Transport state
    phase: BotPhase,
    tag: u32,
    expected: u32,
    transferred: u32,
    in_data: Vec<u8>,
    in_offset: usize,
    out_data: Vec<u8>,
    out_lba: u64,
    out_accept: usize,
    status: u8,
    halted_in: bool,
    halted_out: bool,
    sense_key: u8,
    sense_asc: u8,
    prevent_removal: bool,
}

impl<B: UsbStorageBackend> UsbMassStorageDevice<B> {
    pub fn new(backend: B, options: UsbMassStorageOptions) -> Self {
        let read_only = options.read_only || backend.is_read_only();
        Self {
            address: 0,
            configuration: 0,
            pending_address: -1,
            ctrl_data: Vec::new(),
            ctrl_offset: 0,
            backend,
            read_only,
            cow: BTreeMap::new(),
            vendor: pad_ascii::<8>(&options.vendor),
            product: pad_ascii::<16>(&options.product),
            phase: BotPhase::Cbw,
            tag: 0,
            expected: 0,
            transferred: 0,
            in_data: Vec::new(),
            in_offset: 0,
            out_data: Vec::new(),
            out_lba: 0,
            out_accept: 0,
            status: CSW_PASSED,
            halted_in: false,
            halted_out: false,
            sense_key: SENSE_NONE,
            sense_asc: 0,
            prevent_removal: false,
        }
    }

    pub fn backend(&self) -> &B {
        &self.backend
    }

    pub fn backend_mut(&mut self) -> &mut B {
        &mut self.backend
    }

    pub fn total_sectors(&self) -> u64 {
        self.backend.size_bytes() / SECTOR_SIZE as u64
    }

    pub fn cow_sector_count(&self) -> usize {
        self.cow.len()
    }

    pub fn is_halted_in(&self) -> bool {
        self.halted_in
    }

    pub fn is_halted_out(&self) -> bool {
        self.halted_out
    }

    pub fn is_removal_prevented(&self) -> bool {
        self.prevent_removal
    }

    /// Bus reset (port reset): return to default address, unconfigured, BOT idle.
    pub fn reset(&mut self) {
        self.address = 0;
        self.configuration = 0;
        self.pending_address = -1;
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
        self.reset_bot();
    }

    fn reset_bot(&mut self) {
        self.phase = BotPhase::Cbw;
        self.in_data.clear();
        self.in_offset = 0;
        self.out_data.clear();
        self.out_accept = 0;
        self.halted_in = false;
        self.halted_out = false;
    }

    fn string_descriptor(index: u8) -> Option<Vec<u8>> {
        match index {
            0 => Some(vec![4, 0x03, 0x09, 0x04]),
            1 => Some(encode_usb_string_descriptor("vibeDOS")),
            2 => Some(encode_usb_string_descriptor("vibeOS USB Drive")),
            3 => Some(encode_usb_string_descriptor("5649424553544F52")),
            _ => None,
        }
    }

    /// SETUP stage on endpoint 0; returns false to stall the request.
    pub fn setup(&mut self, pkt: &[u8]) -> bool {
        let Some(req) = UsbSetupPacket::parse(pkt) else {
            return false;
        };
        self.ctrl_data.clear();
        self.ctrl_offset = 0;
        let w_len = req.w_length as usize;

        let mut reply = |bytes: &[u8]| -> bool {
            let take = bytes.len().min(w_len);
            self.ctrl_data.clear();
            self.ctrl_data.extend_from_slice(&bytes[..take]);
            true
        };

        match req.request_type() {
            0 => match req.b_request {
                0x00 => {
                    // GET_STATUS
                    let recipient_ep = req.recipient() == 2;
                    let ep = (req.w_index & 0x0F) as u8;
                    let halted = recipient_ep
                        && if ep == USB_STORAGE_EP_IN {
                            self.halted_in
                        } else if ep == USB_STORAGE_EP_OUT {
                            self.halted_out
                        } else {
                            false
                        };
                    reply(&[if halted { 1 } else { 0 }, 0])
                }
                0x01 => {
                    // CLEAR_FEATURE (ENDPOINT_HALT)
                    if req.recipient() == 2 && req.w_value == 0 {
                        let ep = (req.w_index & 0x0F) as u8;
                        if ep == USB_STORAGE_EP_IN {
                            self.halted_in = false;
                        }
                        if ep == USB_STORAGE_EP_OUT {
                            self.halted_out = false;
                        }
                    }
                    true
                }
                0x03 => true, // SET_FEATURE
                0x05 => {
                    // SET_ADDRESS
                    self.pending_address = (req.w_value & 0x7F) as i16;
                    true
                }
                0x06 => {
                    // GET_DESCRIPTOR
                    let desc_type = (req.w_value >> 8) as u8;
                    let desc_index = (req.w_value & 0xFF) as u8;
                    match desc_type {
                        0x01 => reply(&USB_STORAGE_DEVICE_DESC),
                        0x02 => reply(&USB_STORAGE_CONFIG_DESC),
                        0x03 => match Self::string_descriptor(desc_index) {
                            Some(s) => reply(&s),
                            None => false,
                        },
                        _ => false,
                    }
                }
                0x08 => reply(&[self.configuration]), // GET_CONFIGURATION
                0x09 => {
                    // SET_CONFIGURATION
                    self.configuration = (req.w_value & 0xFF) as u8;
                    self.reset_bot();
                    true
                }
                0x0A => reply(&[0]), // GET_INTERFACE
                0x0B => true,        // SET_INTERFACE
                _ => false,
            },
            1 => match req.b_request {
                0xFE => reply(&[0]), // GET MAX LUN: single LUN 0
                0xFF => {
                    // Bulk-Only Mass Storage Reset
                    self.reset_bot();
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    /// DATA or STATUS stage IN on endpoint 0.
    pub fn control_in(&mut self, max_len: usize) -> Vec<u8> {
        if self.pending_address >= 0 && max_len == 0 {
            self.address = (self.pending_address & 0x7F) as u8;
            self.pending_address = -1;
            return Vec::new();
        }
        let avail = self.ctrl_data.len().saturating_sub(self.ctrl_offset);
        let n = max_len.min(avail);
        let out = self.ctrl_data[self.ctrl_offset..self.ctrl_offset + n].to_vec();
        self.ctrl_offset += n;
        out
    }

    /// Bulk OUT transfer on endpoint `endpt`.
    pub fn bulk_out(&mut self, endpt: u8, data: &[u8]) -> UsbOutResult {
        if endpt != USB_STORAGE_EP_OUT || self.configuration == 0 || self.halted_out {
            return UsbOutResult::Stall;
        }
        match self.phase {
            BotPhase::Cbw => {
                self.handle_cbw(data);
                UsbOutResult::Ack
            }
            BotPhase::DataOut => {
                let room = (self.expected.saturating_sub(self.transferred)) as usize;
                let take = room.min(data.len());
                let cur = self.transferred as usize;
                if cur < self.out_accept {
                    let keep = take.min(self.out_accept - cur);
                    self.out_data[cur..cur + keep].copy_from_slice(&data[..keep]);
                }
                self.transferred = self.transferred.saturating_add(take as u32);
                if self.transferred >= self.expected {
                    self.finish_data_out();
                }
                UsbOutResult::Ack
            }
            BotPhase::DataIn | BotPhase::Csw => {
                // An OUT where the device expects to send data or CSW is a phase error (BOT 6.6.1).
                self.halted_out = true;
                UsbOutResult::Stall
            }
        }
    }

    /// Bulk IN transfer on endpoint `endpt`.
    pub fn bulk_in(&mut self, endpt: u8, max_len: usize) -> UsbInResult {
        if endpt != USB_STORAGE_EP_IN || self.configuration == 0 || self.halted_in {
            return UsbInResult::Stall;
        }
        match self.phase {
            BotPhase::DataIn => {
                let remain = self.in_data.len().saturating_sub(self.in_offset);
                if remain > 0 {
                    let exp_rem = self.expected.saturating_sub(self.transferred) as usize;
                    let n = max_len.min(remain).min(exp_rem);
                    let out = self.in_data[self.in_offset..self.in_offset + n].to_vec();
                    self.in_offset += n;
                    self.transferred = self.transferred.saturating_add(n as u32);
                    if self.in_offset >= self.in_data.len()
                        && (self.transferred >= self.expected || n < max_len)
                    {
                        self.phase = BotPhase::Csw;
                    }
                    return UsbInResult::Data(out);
                }
                // Device had less than the host asked for and the last packet was full size:
                // send a zero-length packet to end the host transfer before the CSW.
                self.phase = BotPhase::Csw;
                UsbInResult::Data(Vec::new())
            }
            BotPhase::Csw => {
                let mut csw = vec![0u8; 13];
                csw[0..4].copy_from_slice(&CSW_SIGNATURE.to_le_bytes());
                csw[4..8].copy_from_slice(&self.tag.to_le_bytes());
                let residue = self.expected.saturating_sub(self.transferred);
                csw[8..12].copy_from_slice(&residue.to_le_bytes());
                csw[12] = self.status;
                self.phase = BotPhase::Cbw;
                UsbInResult::Data(csw)
            }
            BotPhase::Cbw | BotPhase::DataOut => UsbInResult::Nak,
        }
    }

    fn set_sense(&mut self, key: u8, asc: u8) {
        self.sense_key = key;
        self.sense_asc = asc;
    }

    fn handle_cbw(&mut self, data: &[u8]) {
        if data.len() != 31 {
            self.halted_in = true;
            self.halted_out = true;
            return;
        }
        let sig = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
        if sig != CBW_SIGNATURE {
            // Invalid CBW: stall both bulk endpoints until a reset recovery (BOT 6.6.1).
            self.halted_in = true;
            self.halted_out = true;
            return;
        }
        self.tag = u32::from_le_bytes([data[4], data[5], data[6], data[7]]);
        self.expected = u32::from_le_bytes([data[8], data[9], data[10], data[11]]);
        let dir_in = (data[12] & 0x80) != 0;
        let cb_len = ((data[14] & 0x1F) as usize).clamp(1, 16);
        let mut cb = [0u8; 16];
        cb[..cb_len].copy_from_slice(&data[15..15 + cb_len]);
        self.transferred = 0;
        self.in_data.clear();
        self.in_offset = 0;
        self.out_accept = 0;
        self.status = CSW_PASSED;
        self.execute(&cb[..cb_len], dir_in);
    }

    fn reply_in(&mut self, data: &[u8], dir_in: bool) {
        if self.expected == 0 {
            self.phase = BotPhase::Csw;
            return;
        }
        if !dir_in {
            self.status = CSW_PHASE_ERROR;
            self.begin_discard_out();
            return;
        }
        let take = data.len().min(self.expected as usize);
        self.in_data.clear();
        self.in_data.extend_from_slice(&data[..take]);
        self.in_offset = 0;
        self.phase = BotPhase::DataIn;
    }

    fn begin_discard_out(&mut self) {
        self.out_accept = 0;
        self.out_data.clear();
        self.phase = if self.expected > 0 {
            BotPhase::DataOut
        } else {
            BotPhase::Csw
        };
    }

    fn fail(&mut self, key: u8, asc: u8, dir_in: bool) {
        self.set_sense(key, asc);
        self.status = CSW_FAILED;
        if self.expected == 0 {
            self.phase = BotPhase::Csw;
        } else if dir_in {
            self.in_data.clear();
            self.in_offset = 0;
            self.phase = BotPhase::DataIn;
        } else {
            self.begin_discard_out();
        }
    }

    fn no_data(&mut self, dir_in: bool) {
        self.set_sense(SENSE_NONE, 0);
        if self.expected == 0 {
            self.phase = BotPhase::Csw;
        } else if dir_in {
            self.reply_in(&[], true);
        } else {
            self.begin_discard_out();
        }
    }

    fn read_blocks(&mut self, lba: u64, count: u32) -> Option<Vec<u8>> {
        let len = (count as usize).checked_mul(SECTOR_SIZE)?;
        let mut data = vec![0u8; len];
        if count > 0 && !self.backend.read_sectors(lba, count, &mut data) {
            return None;
        }
        if !self.cow.is_empty() {
            for i in 0..count as u64 {
                if let Some(sector) = self.cow.get(&(lba + i)) {
                    let off = (i as usize) * SECTOR_SIZE;
                    data[off..off + SECTOR_SIZE].copy_from_slice(sector);
                }
            }
        }
        Some(data)
    }

    fn write_blocks(&mut self, lba: u64, data: &[u8]) {
        if !self.read_only && self.backend.write_sectors(lba, data) {
            return;
        }
        let n = data.len() / SECTOR_SIZE;
        for i in 0..n {
            let mut sec = [0u8; SECTOR_SIZE];
            let off = i * SECTOR_SIZE;
            sec.copy_from_slice(&data[off..off + SECTOR_SIZE]);
            self.cow.insert(lba + i as u64, sec);
        }
    }

    fn execute(&mut self, cb: &[u8], dir_in: bool) {
        let op = cb[0];
        let total = self.total_sectors();
        let cb_u8 = |idx: usize| -> u8 { cb.get(idx).copied().unwrap_or(0) };
        let cb_u16_be = |idx: usize| -> u16 { u16::from_be_bytes([cb_u8(idx), cb_u8(idx + 1)]) };
        let cb_u32_be = |idx: usize| -> u32 {
            u32::from_be_bytes([
                cb_u8(idx),
                cb_u8(idx + 1),
                cb_u8(idx + 2),
                cb_u8(idx + 3),
            ])
        };

        match op {
            SCSI_TEST_UNIT_READY => {
                if total == 0 {
                    self.fail(SENSE_NOT_READY, ASC_MEDIUM_NOT_PRESENT, dir_in);
                } else {
                    self.no_data(dir_in);
                }
            }
            SCSI_REQUEST_SENSE => {
                let mut s = [0u8; 18];
                s[0] = 0x70;
                s[2] = self.sense_key;
                s[7] = 10;
                s[12] = self.sense_asc;
                self.set_sense(SENSE_NONE, 0);
                let alloc = match cb_u8(4) {
                    0 => 18,
                    n => (n as usize).min(18),
                };
                self.reply_in(&s[..alloc], dir_in);
            }
            SCSI_INQUIRY => {
                if (cb_u8(1) & 0x01) != 0 {
                    self.fail(SENSE_ILLEGAL_REQUEST, ASC_INVALID_FIELD_IN_CDB, dir_in);
                    return;
                }
                let mut q = [0u8; 36];
                q[0] = 0x00; // direct access block device
                q[1] = 0x80; // removable medium
                q[2] = 0x04; // SPC-2
                q[3] = 0x02; // response data format 2
                q[4] = 31;
                q[8..16].copy_from_slice(&self.vendor);
                q[16..32].copy_from_slice(&self.product);
                q[32..36].copy_from_slice(b"1.00");
                let alloc = (cb_u16_be(3) as usize).min(36);
                self.reply_in(&q[..alloc], dir_in);
            }
            SCSI_MODE_SENSE_6 => {
                // Header only; WP stays clear because writes land on backend or COW overlay.
                let hdr = [3u8, 0, 0, 0];
                let alloc = (cb_u8(4) as usize).min(4);
                self.reply_in(&hdr[..alloc], dir_in);
            }
            SCSI_MODE_SENSE_10 => {
                let hdr = [0u8, 6, 0, 0, 0, 0, 0, 0];
                let alloc = (cb_u16_be(7) as usize).min(8);
                self.reply_in(&hdr[..alloc], dir_in);
            }
            SCSI_START_STOP_UNIT | SCSI_VERIFY_10 | SCSI_SYNCHRONIZE_CACHE_10 => {
                self.no_data(dir_in);
            }
            SCSI_PREVENT_ALLOW_MEDIUM_REMOVAL => {
                self.prevent_removal = (cb_u8(4) & 0x01) != 0;
                self.no_data(dir_in);
            }
            SCSI_READ_FORMAT_CAPACITIES => {
                let mut r = [0u8; 12];
                r[3] = 8;
                let cap32 = total.min(u32::MAX as u64) as u32;
                r[4..8].copy_from_slice(&cap32.to_be_bytes());
                r[8] = 0x02; // formatted media
                r[10] = (SECTOR_SIZE >> 8) as u8;
                r[11] = (SECTOR_SIZE & 0xFF) as u8;
                let alloc = (cb_u16_be(7) as usize).min(12);
                self.reply_in(&r[..alloc], dir_in);
            }
            SCSI_READ_CAPACITY_10 => {
                if total == 0 {
                    self.fail(SENSE_NOT_READY, ASC_MEDIUM_NOT_PRESENT, dir_in);
                    return;
                }
                let mut r = [0u8; 8];
                let last_lba = (total - 1).min(u32::MAX as u64) as u32;
                r[0..4].copy_from_slice(&last_lba.to_be_bytes());
                r[4..8].copy_from_slice(&(SECTOR_SIZE as u32).to_be_bytes());
                self.reply_in(&r, dir_in);
            }
            SCSI_SERVICE_ACTION_IN_16 => {
                let sa = cb_u8(1) & 0x1F;
                if sa != SCSI_SA_READ_CAPACITY_16 {
                    self.fail(SENSE_ILLEGAL_REQUEST, ASC_INVALID_FIELD_IN_CDB, dir_in);
                    return;
                }
                if total == 0 {
                    self.fail(SENSE_NOT_READY, ASC_MEDIUM_NOT_PRESENT, dir_in);
                    return;
                }
                let mut r = [0u8; 32];
                let last_lba = total - 1;
                r[0..8].copy_from_slice(&last_lba.to_be_bytes());
                r[8..12].copy_from_slice(&(SECTOR_SIZE as u32).to_be_bytes());
                let alloc = (cb_u32_be(10) as usize).min(32);
                self.reply_in(&r[..alloc], dir_in);
            }
            SCSI_REPORT_LUNS => {
                // 8-byte header (LUN list length = 8) + single 8-byte LUN 0 entry = 16 bytes.
                let mut r = [0u8; 16];
                r[0..4].copy_from_slice(&8u32.to_be_bytes());
                let alloc = (cb_u32_be(6) as usize).min(16);
                self.reply_in(&r[..alloc], dir_in);
            }
            SCSI_READ_10 | SCSI_WRITE_10 => {
                let lba = cb_u32_be(2) as u64;
                let count = cb_u16_be(7) as u32;
                if lba.saturating_add(count as u64) > total {
                    self.fail(SENSE_ILLEGAL_REQUEST, ASC_LBA_OUT_OF_RANGE, dir_in);
                    return;
                }
                let bytes = (count as usize).saturating_mul(SECTOR_SIZE);
                if op == SCSI_READ_10 {
                    if bytes > 0 && !dir_in {
                        self.status = CSW_PHASE_ERROR;
                        self.begin_discard_out();
                        return;
                    }
                    self.set_sense(SENSE_NONE, 0);
                    if bytes == 0 {
                        self.reply_in(&[], dir_in);
                    } else if let Some(buf) = self.read_blocks(lba, count) {
                        self.reply_in(&buf, dir_in);
                    } else {
                        self.fail(SENSE_NOT_READY, ASC_MEDIUM_NOT_PRESENT, dir_in);
                    }
                } else {
                    if bytes > 0 && dir_in {
                        self.status = CSW_PHASE_ERROR;
                        self.in_data.clear();
                        self.in_offset = 0;
                        self.phase = BotPhase::DataIn;
                        return;
                    }
                    self.set_sense(SENSE_NONE, 0);
                    if self.expected == 0 || bytes == 0 {
                        self.phase = BotPhase::Csw;
                        return;
                    }
                    self.out_lba = lba;
                    self.out_accept = bytes.min(self.expected as usize);
                    self.out_data = vec![0u8; self.out_accept];
                    self.phase = BotPhase::DataOut;
                }
            }
            _ => {
                self.fail(SENSE_ILLEGAL_REQUEST, ASC_INVALID_OPCODE, dir_in);
            }
        }
    }

    fn finish_data_out(&mut self) {
        if self.out_accept > 0 && self.status == CSW_PASSED {
            let whole = (self.out_accept / SECTOR_SIZE) * SECTOR_SIZE;
            if whole > 0 {
                let buf = std::mem::take(&mut self.out_data);
                self.write_blocks(self.out_lba, &buf[..whole]);
            }
        }
        self.out_data.clear();
        self.out_accept = 0;
        self.phase = BotPhase::Csw;
    }

    /// Serialize complete device, BOT state machine, and COW overlay to a deterministic binary snapshot.
    pub fn to_snapshot(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(128 + self.cow.len() * (8 + SECTOR_SIZE));
        out.extend_from_slice(&SNAPSHOT_MAGIC);
        out.extend_from_slice(&SNAPSHOT_VERSION.to_le_bytes());
        out.push(self.address);
        out.push(self.configuration);
        out.extend_from_slice(&self.pending_address.to_le_bytes());
        out.push(self.phase as u8);
        out.extend_from_slice(&self.tag.to_le_bytes());
        out.extend_from_slice(&self.expected.to_le_bytes());
        out.extend_from_slice(&self.transferred.to_le_bytes());
        out.extend_from_slice(&(self.in_offset as u32).to_le_bytes());
        out.extend_from_slice(&self.out_lba.to_le_bytes());
        out.extend_from_slice(&(self.out_accept as u32).to_le_bytes());
        out.push(self.status);
        out.push(u8::from(self.halted_in));
        out.push(u8::from(self.halted_out));
        out.push(self.sense_key);
        out.push(self.sense_asc);
        out.push(u8::from(self.prevent_removal));

        out.extend_from_slice(&(self.ctrl_data.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.ctrl_data);
        out.extend_from_slice(&(self.ctrl_offset as u32).to_le_bytes());

        out.extend_from_slice(&(self.in_data.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.in_data);

        out.extend_from_slice(&(self.out_data.len() as u32).to_le_bytes());
        out.extend_from_slice(&self.out_data);

        out.extend_from_slice(&(self.cow.len() as u32).to_le_bytes());
        for (&lba, sector) in &self.cow {
            out.extend_from_slice(&lba.to_le_bytes());
            out.extend_from_slice(sector);
        }
        out
    }

    /// Restore device, BOT state machine, and COW overlay from a binary snapshot.
    pub fn from_snapshot(&mut self, data: &[u8]) -> Result<(), SnapshotError> {
        let mut r = BinReader::new(data);
        if r.read_bytes(4)? != SNAPSHOT_MAGIC {
            return Err(SnapshotError::InvalidMagic);
        }
        let ver = r.read_u32()?;
        if ver != SNAPSHOT_VERSION {
            return Err(SnapshotError::UnsupportedVersion(ver));
        }

        let address = r.read_u8()? & 0x7F;
        let configuration = r.read_u8()?;
        let pending_address = r.read_i16()?;
        let phase = BotPhase::from_u8(r.read_u8()?)?;
        let tag = r.read_u32()?;
        let expected = r.read_u32()?;
        let transferred = r.read_u32()?;
        let in_offset = r.read_u32()? as usize;
        let out_lba = r.read_u64()?;
        let out_accept = r.read_u32()? as usize;
        let status = r.read_u8()?;
        let halted_in = r.read_bool()?;
        let halted_out = r.read_bool()?;
        let sense_key = r.read_u8()?;
        let sense_asc = r.read_u8()?;
        let prevent_removal = r.read_bool()?;

        let ctrl_data = r.read_vec(4096)?;
        let ctrl_offset = (r.read_u32()? as usize).min(ctrl_data.len());
        let in_data = r.read_vec(MAX_SNAPSHOT_BUF)?;
        let out_data = r.read_vec(MAX_SNAPSHOT_BUF)?;

        let cow_len = r.read_u32()? as usize;
        if cow_len > MAX_SNAPSHOT_COW_SECTORS {
            return Err(SnapshotError::InvalidData("too many COW sectors"));
        }
        let mut cow = BTreeMap::new();
        for _ in 0..cow_len {
            let lba = r.read_u64()?;
            let sec_slice = r.read_bytes(SECTOR_SIZE)?;
            let mut sec = [0u8; SECTOR_SIZE];
            sec.copy_from_slice(sec_slice);
            cow.insert(lba, sec);
        }

        self.address = address;
        self.configuration = configuration;
        self.pending_address = pending_address;
        self.phase = phase;
        self.tag = tag;
        self.expected = expected;
        self.transferred = transferred;
        self.in_offset = in_offset.min(in_data.len());
        self.out_lba = out_lba;
        self.out_accept = out_accept.min(out_data.len());
        self.status = status;
        self.halted_in = halted_in;
        self.halted_out = halted_out;
        self.sense_key = sense_key;
        self.sense_asc = sense_asc;
        self.prevent_removal = prevent_removal;
        self.ctrl_data = ctrl_data;
        self.ctrl_offset = ctrl_offset;
        self.in_data = in_data;
        self.out_data = out_data;
        self.cow = cow;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_cbw(tag: u32, transfer_len: u32, dir_in: bool, cb: &[u8]) -> [u8; 31] {
        let mut cbw = [0u8; 31];
        cbw[0..4].copy_from_slice(&CBW_SIGNATURE.to_le_bytes());
        cbw[4..8].copy_from_slice(&tag.to_le_bytes());
        cbw[8..12].copy_from_slice(&transfer_len.to_le_bytes());
        cbw[12] = if dir_in { 0x80 } else { 0x00 };
        cbw[13] = 0; // LUN 0
        cbw[14] = cb.len() as u8;
        cbw[15..15 + cb.len()].copy_from_slice(cb);
        cbw
    }

    fn configured_device(sectors: usize, read_only: bool) -> UsbMassStorageDevice<MemoryBlockBackend> {
        let backend = MemoryBlockBackend::new(sectors, read_only);
        let mut dev = UsbMassStorageDevice::new(backend, UsbMassStorageOptions::default());
        // SET_ADDRESS 5
        assert!(dev.setup(&[0x00, 0x05, 5, 0, 0, 0, 0, 0]));
        assert!(dev.control_in(0).is_empty());
        assert_eq!(dev.address, 5);
        // SET_CONFIGURATION 1
        assert!(dev.setup(&[0x00, 0x09, 1, 0, 0, 0, 0, 0]));
        assert_eq!(dev.configuration, 1);
        dev
    }

    fn drain_in(dev: &mut UsbMassStorageDevice<MemoryBlockBackend>, max_pkt: usize) -> (Vec<u8>, [u8; 13]) {
        let mut data = Vec::new();
        loop {
            match dev.bulk_in(USB_STORAGE_EP_IN, max_pkt) {
                UsbInResult::Data(pkt) => {
                    if pkt.len() == 13
                        && u32::from_le_bytes([pkt[0], pkt[1], pkt[2], pkt[3]]) == CSW_SIGNATURE
                    {
                        let mut csw = [0u8; 13];
                        csw.copy_from_slice(&pkt);
                        return (data, csw);
                    }
                    data.extend_from_slice(&pkt);
                }
                other => panic!("unexpected bulk_in result: {:?}", other),
            }
        }
    }

    #[test]
    fn ep0_descriptors_and_bot_class_requests() {
        let mut dev = configured_device(16, false);
        assert!(dev.setup(&[0x80, 0x06, 0x00, 0x01, 0, 0, 18, 0]));
        assert_eq!(dev.control_in(64), USB_STORAGE_DEVICE_DESC);

        assert!(dev.setup(&[0x80, 0x06, 0x00, 0x02, 0, 0, 32, 0]));
        assert_eq!(dev.control_in(64), USB_STORAGE_CONFIG_DESC);

        assert!(dev.setup(&[0xA1, 0xFE, 0, 0, 0, 0, 1, 0]));
        assert_eq!(dev.control_in(8), vec![0]);

        assert!(dev.setup(&[0x21, 0xFF, 0, 0, 0, 0, 0, 0]));
    }

    #[test]
    fn scsi_inquiry_capacities_and_report_luns() {
        let mut dev = configured_device(64, false);

        // INQUIRY
        let cbw = make_cbw(1, 36, true, &[SCSI_INQUIRY, 0, 0, 0, 36, 0]);
        assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
        let (inq, csw) = drain_in(&mut dev, 64);
        assert_eq!(inq.len(), 36);
        assert_eq!(&inq[8..16], b"vibeOS  ");
        assert_eq!(&inq[16..32], b"USB Drive       ");
        assert_eq!(csw[12], CSW_PASSED);

        // READ_FORMAT_CAPACITIES
        let cbw = make_cbw(2, 12, true, &[SCSI_READ_FORMAT_CAPACITIES, 0, 0, 0, 0, 0, 0, 0, 12, 0]);
        assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
        let (fc, csw) = drain_in(&mut dev, 64);
        assert_eq!(u32::from_be_bytes([fc[4], fc[5], fc[6], fc[7]]), 64);
        assert_eq!(csw[12], CSW_PASSED);

        // READ_CAPACITY_10
        let cbw = make_cbw(3, 8, true, &[SCSI_READ_CAPACITY_10, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
        let (cap10, csw) = drain_in(&mut dev, 64);
        assert_eq!(u32::from_be_bytes([cap10[0], cap10[1], cap10[2], cap10[3]]), 63);
        assert_eq!(u32::from_be_bytes([cap10[4], cap10[5], cap10[6], cap10[7]]), 512);
        assert_eq!(csw[12], CSW_PASSED);

        // READ_CAPACITY_16
        let mut cdb16 = [0u8; 16];
        cdb16[0] = SCSI_SERVICE_ACTION_IN_16;
        cdb16[1] = SCSI_SA_READ_CAPACITY_16;
        cdb16[10..14].copy_from_slice(&32u32.to_be_bytes());
        let cbw = make_cbw(4, 32, true, &cdb16);
        assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
        let (cap16, csw) = drain_in(&mut dev, 64);
        assert_eq!(cap16.len(), 32);
        assert_eq!(u64::from_be_bytes(cap16[0..8].try_into().unwrap()), 63);
        assert_eq!(u32::from_be_bytes(cap16[8..12].try_into().unwrap()), 512);
        assert_eq!(csw[12], CSW_PASSED);

        // REPORT_LUNS
        let mut luns_cdb = [0u8; 12];
        luns_cdb[0] = SCSI_REPORT_LUNS;
        luns_cdb[6..10].copy_from_slice(&16u32.to_be_bytes());
        let cbw = make_cbw(5, 16, true, &luns_cdb);
        assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
        let (luns, csw) = drain_in(&mut dev, 64);
        assert_eq!(luns.len(), 16);
        assert_eq!(u32::from_be_bytes([luns[0], luns[1], luns[2], luns[3]]), 8);
        assert_eq!(csw[12], CSW_PASSED);
    }

    #[test]
    fn scsi_read_write_cow_and_snapshot_roundtrip() {
        let mut dev = configured_device(16, true);

        // WRITE_10 to LBA 2 on a read-only device should land in COW overlay
        let cbw = make_cbw(10, 512, false, &[SCSI_WRITE_10, 0, 0, 0, 0, 2, 0, 0, 1, 0]);
        assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
        let mut payload = vec![0xA5u8; 512];
        payload[0] = 0xDE;
        payload[511] = 0xAD;
        for chunk in payload.chunks(64) {
            assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, chunk), UsbOutResult::Ack);
        }
        let (_, csw) = drain_in(&mut dev, 64);
        assert_eq!(csw[12], CSW_PASSED);
        assert_eq!(dev.cow_sector_count(), 1);
        assert_eq!(dev.backend().data[2 * 512], 0x00); // base untouched

        // Snapshot and restore into a fresh device
        let snap = dev.to_snapshot();
        let mut restored = UsbMassStorageDevice::new(
            MemoryBlockBackend::new(16, true),
            UsbMassStorageOptions::default(),
        );
        restored.from_snapshot(&snap).unwrap();
        assert_eq!(restored.address, 5);
        assert_eq!(restored.configuration, 1);
        assert_eq!(restored.cow_sector_count(), 1);

        // READ_10 from LBA 2 returns COW data
        let cbw = make_cbw(11, 512, true, &[SCSI_READ_10, 0, 0, 0, 0, 2, 0, 0, 1, 0]);
        assert_eq!(restored.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
        let (read_back, csw) = drain_in(&mut restored, 64);
        assert_eq!(read_back, payload);
        assert_eq!(csw[12], CSW_PASSED);
    }

    #[test]
    fn scsi_sense_mode_sense_and_error_handling() {
        let mut dev = configured_device(8, false);

        // TEST_UNIT_READY, START_STOP_UNIT, PREVENT_ALLOW, VERIFY_10, MODE_SENSE_6, MODE_SENSE_10
        for (tag, cdb) in [
            (1u32, vec![SCSI_TEST_UNIT_READY, 0, 0, 0, 0, 0]),
            (2, vec![SCSI_START_STOP_UNIT, 0, 0, 0, 1, 0]),
            (3, vec![SCSI_PREVENT_ALLOW_MEDIUM_REMOVAL, 0, 0, 0, 1, 0]),
            (4, vec![SCSI_VERIFY_10, 0, 0, 0, 0, 0, 0, 0, 1, 0]),
        ] {
            let cbw = make_cbw(tag, 0, false, &cdb);
            assert_eq!(dev.bulk_out(USB_STORAGE_EP_OUT, &cbw), UsbOutResult::Ack);
            let (_, csw) = drain_in(&mut dev, 64);
            assert_eq!(csw[12], CSW_PASSED);
        }
        assert!(dev.is_removal_prevented());

        // MODE_SENSE_6 and MODE_SENSE_10
        let cbw = make_cbw(5, 4, true, &[SCSI_MODE_SENSE_6, 0, 0x3F, 0, 4, 0]);
        dev.bulk_out(USB_STORAGE_EP_OUT, &cbw);
        let (ms6, csw) = drain_in(&mut dev, 64);
        assert_eq!(ms6, vec![3, 0, 0, 0]);
        assert_eq!(csw[12], CSW_PASSED);

        let cbw = make_cbw(6, 8, true, &[SCSI_MODE_SENSE_10, 0, 0x3F, 0, 0, 0, 0, 0, 8, 0]);
        dev.bulk_out(USB_STORAGE_EP_OUT, &cbw);
        let (ms10, csw) = drain_in(&mut dev, 64);
        assert_eq!(ms10, vec![0, 6, 0, 0, 0, 0, 0, 0]);
        assert_eq!(csw[12], CSW_PASSED);

        // Out-of-range READ_10 sets ILLEGAL_REQUEST / LBA_OUT_OF_RANGE
        let cbw = make_cbw(7, 512, true, &[SCSI_READ_10, 0, 0, 0, 0, 99, 0, 0, 1, 0]);
        dev.bulk_out(USB_STORAGE_EP_OUT, &cbw);
        let (empty, csw) = drain_in(&mut dev, 64);
        assert!(empty.is_empty());
        assert_eq!(csw[12], CSW_FAILED);

        // REQUEST_SENSE returns sense key 0x05, ASC 0x21 and clears sense
        let cbw = make_cbw(8, 18, true, &[SCSI_REQUEST_SENSE, 0, 0, 0, 18, 0]);
        dev.bulk_out(USB_STORAGE_EP_OUT, &cbw);
        let (sense, csw) = drain_in(&mut dev, 64);
        assert_eq!(sense[0], 0x70);
        assert_eq!(sense[2], SENSE_ILLEGAL_REQUEST);
        assert_eq!(sense[12], ASC_LBA_OUT_OF_RANGE);
        assert_eq!(csw[12], CSW_PASSED);
    }
}
