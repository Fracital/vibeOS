//! Clean-room ACPI namespace driver (`acpi.sys`) and PCIe ECAM bus driver
//! (`pci.sys`), ported from LiberNT's `drivers/acpi` and `drivers/bus`
//! architectures.
//!
//! Covers:
//! - ACPI namespace tree (`\_SB`, `\_SB.PCI0`, `_HID`, `_UID`, `_STA`, `_CRS`
//!   resource descriptors).
//! - PCIe ECAM configuration space (`bus:dev:fn`, 4096-byte extended config).
//! - Standard PCI BAR sizing probe (`0xFFFF_FFFF` write/read) and aligned
//!   MMIO/IO BAR allocation.
//! - MSI and MSI-X vector table configuration and interrupt delivery routing.

use super::alloc::collections::BTreeMap;
use super::alloc::format;
use super::alloc::string::{String, ToString};
use super::alloc::vec;
use super::alloc::vec::Vec;

pub const ACPI_STA_PRESENT: u32 = 0x01;
pub const ACPI_STA_ENABLED: u32 = 0x02;
pub const ACPI_STA_SHOW_IN_UI: u32 = 0x04;
pub const ACPI_STA_FUNCTIONING: u32 = 0x08;
pub const ACPI_STA_DEFAULT_ACTIVE: u32 =
    ACPI_STA_PRESENT | ACPI_STA_ENABLED | ACPI_STA_SHOW_IN_UI | ACPI_STA_FUNCTIONING;

pub const PCI_REG_VENDOR_ID: u16 = 0x00;
pub const PCI_REG_DEVICE_ID: u16 = 0x02;
pub const PCI_REG_COMMAND: u16 = 0x04;
pub const PCI_REG_STATUS: u16 = 0x06;
pub const PCI_REG_CLASS_REV: u16 = 0x08;
pub const PCI_REG_HEADER_TYPE: u16 = 0x0E;
pub const PCI_REG_BAR0: u16 = 0x10;
pub const PCI_REG_CAP_PTR: u16 = 0x34;

pub const PCI_CMD_IO_SPACE: u16 = 1 << 0;
pub const PCI_CMD_MEM_SPACE: u16 = 1 << 1;
pub const PCI_CMD_BUS_MASTER: u16 = 1 << 2;
pub const PCI_CMD_INTX_DISABLE: u16 = 1 << 10;

pub const PCI_CAP_ID_MSI: u8 = 0x05;
pub const PCI_CAP_ID_MSIX: u8 = 0x11;

pub const DEFAULT_ECAM_BASE: u64 = 0xE000_0000;
const DEFAULT_MMIO_ALLOC_BASE: u64 = 0xF000_0000;
const DEFAULT_IO_ALLOC_BASE: u32 = 0xC000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcpiPciError {
    AcpiPathNotFound(String),
    InvalidAcpiPath(String),
    DeviceNotFound(PciBdf),
    InvalidBarIndex(u8),
    BarNotImplemented(u8),
    MsiNotSupported(PciBdf),
    MsixNotSupported(PciBdf),
    MsixVectorOutOfRange { bdf: PciBdf, index: u16, max: u16 },
    InterruptMasked { bdf: PciBdf, index: u16 },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcpiObjectType {
    Scope,
    Device,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcpiResourceDescriptor {
    IoPort {
        min_base: u16,
        max_base: u16,
        alignment: u8,
        length: u8,
    },
    Memory32Fixed {
        write_protected: bool,
        base: u32,
        length: u32,
    },
    Memory64Range {
        base: u64,
        length: u64,
        cacheable: bool,
    },
    Irq {
        gsi: u32,
        edge_triggered: bool,
        active_low: bool,
        shared: bool,
    },
    BusNumberRange {
        start_bus: u8,
        end_bus: u8,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AcpiValue {
    Integer(u64),
    String(String),
    Resources(Vec<AcpiResourceDescriptor>),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AcpiNode {
    pub name: String,
    pub full_path: String,
    pub kind: AcpiObjectType,
    pub properties: BTreeMap<String, AcpiValue>,
    pub children: BTreeMap<String, AcpiNode>,
}

impl AcpiNode {
    fn new_scope(name: &str, full_path: &str) -> Self {
        Self {
            name: name.to_string(),
            full_path: full_path.to_string(),
            kind: AcpiObjectType::Scope,
            properties: BTreeMap::new(),
            children: BTreeMap::new(),
        }
    }

    fn new_device(
        name: &str,
        full_path: &str,
        hid: &str,
        uid: u64,
        sta: u32,
        crs: Vec<AcpiResourceDescriptor>,
    ) -> Self {
        let mut properties = BTreeMap::new();
        properties.insert("_HID".to_string(), AcpiValue::String(hid.to_string()));
        properties.insert("_UID".to_string(), AcpiValue::Integer(uid));
        properties.insert("_STA".to_string(), AcpiValue::Integer(sta as u64));
        properties.insert("_CRS".to_string(), AcpiValue::Resources(crs));
        Self {
            name: name.to_string(),
            full_path: full_path.to_string(),
            kind: AcpiObjectType::Device,
            properties,
            children: BTreeMap::new(),
        }
    }
}

/// ACPI Namespace Tree (`acpi.sys`).
#[derive(Debug, Clone)]
pub struct AcpiNamespace {
    pub root: AcpiNode,
}

impl Default for AcpiNamespace {
    fn default() -> Self {
        Self::new_standard_pc()
    }
}

impl AcpiNamespace {
    /// Builds a standard PC ACPI namespace with `\_SB`, `\_SB.PCI0`, and core root devices.
    pub fn new_standard_pc() -> Self {
        let mut root = AcpiNode::new_scope("\\", "\\");
        let sb = AcpiNode::new_scope("_SB", "\\_SB");
        root.children.insert("_SB".to_string(), sb);

        let mut ns = Self { root };
        let _ = ns.add_device(
            "\\_SB",
            "PCI0",
            "PNP0A08",
            0,
            ACPI_STA_DEFAULT_ACTIVE,
            vec![
                AcpiResourceDescriptor::BusNumberRange {
                    start_bus: 0,
                    end_bus: 255,
                },
                AcpiResourceDescriptor::IoPort {
                    min_base: 0x0CF8,
                    max_base: 0x0CF8,
                    alignment: 1,
                    length: 8,
                },
                AcpiResourceDescriptor::Memory64Range {
                    base: DEFAULT_ECAM_BASE,
                    length: 0x1000_0000,
                    cacheable: false,
                },
            ],
        );
        let _ = ns.add_device(
            "\\_SB.PCI0",
            "XHCI",
            "PNP0D10",
            0,
            ACPI_STA_DEFAULT_ACTIVE,
            vec![
                AcpiResourceDescriptor::Memory32Fixed {
                    write_protected: false,
                    base: 0xF000_0000,
                    length: 0x10000,
                },
                AcpiResourceDescriptor::Irq {
                    gsi: 16,
                    edge_triggered: false,
                    active_low: true,
                    shared: true,
                },
            ],
        );
        let _ = ns.add_device(
            "\\_SB.PCI0",
            "NVME",
            "PNP0C02",
            0,
            ACPI_STA_DEFAULT_ACTIVE,
            vec![
                AcpiResourceDescriptor::Memory32Fixed {
                    write_protected: false,
                    base: 0xF001_0000,
                    length: 0x4000,
                },
                AcpiResourceDescriptor::Irq {
                    gsi: 17,
                    edge_triggered: false,
                    active_low: true,
                    shared: false,
                },
            ],
        );
        ns
    }

    pub fn add_device(
        &mut self,
        parent_path: &str,
        name: &str,
        hid: &str,
        uid: u64,
        sta: u32,
        crs: Vec<AcpiResourceDescriptor>,
    ) -> Result<String, AcpiPciError> {
        let segments = split_acpi_path(parent_path)?;
        let parent = self.resolve_mut_segments(&segments, parent_path)?;
        let full_path = if parent.full_path == "\\" {
            format!("\\{}", name)
        } else {
            format!("{}.{}", parent.full_path, name)
        };
        let node = AcpiNode::new_device(name, &full_path, hid, uid, sta, crs);
        parent.children.insert(name.to_string(), node);
        Ok(full_path)
    }

    pub fn resolve(&self, path: &str) -> Option<&AcpiNode> {
        let segments = split_acpi_path(path).ok()?;
        let mut cur = &self.root;
        for seg in segments {
            cur = cur.children.get(&seg)?;
        }
        Some(cur)
    }

    pub fn eval_hid(&self, path: &str) -> Option<&str> {
        match self.resolve(path)?.properties.get("_HID")? {
            AcpiValue::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn eval_uid(&self, path: &str) -> Option<u64> {
        match self.resolve(path)?.properties.get("_UID")? {
            AcpiValue::Integer(v) => Some(*v),
            _ => None,
        }
    }

    pub fn eval_sta(&self, path: &str) -> Option<u32> {
        match self.resolve(path)?.properties.get("_STA")? {
            AcpiValue::Integer(v) => Some(*v as u32),
            _ => None,
        }
    }

    pub fn eval_crs(&self, path: &str) -> Option<&[AcpiResourceDescriptor]> {
        match self.resolve(path)?.properties.get("_CRS")? {
            AcpiValue::Resources(r) => Some(r.as_slice()),
            _ => None,
        }
    }

    pub fn enumerate_present_devices(&self) -> Vec<String> {
        let mut out = Vec::new();
        collect_present_devices(&self.root, &mut out);
        out
    }

    fn resolve_mut_segments(
        &mut self,
        segments: &[String],
        orig_path: &str,
    ) -> Result<&mut AcpiNode, AcpiPciError> {
        let mut cur = &mut self.root;
        for seg in segments {
            cur = cur
                .children
                .get_mut(seg)
                .ok_or_else(|| AcpiPciError::AcpiPathNotFound(orig_path.to_string()))?;
        }
        Ok(cur)
    }
}

fn split_acpi_path(path: &str) -> Result<Vec<String>, AcpiPciError> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err(AcpiPciError::InvalidAcpiPath(path.to_string()));
    }
    let stripped = trimmed.strip_prefix('\\').unwrap_or(trimmed);
    if stripped.is_empty() {
        return Ok(Vec::new());
    }
    let mut parts = Vec::new();
    for seg in stripped.split('.') {
        if seg.is_empty() {
            return Err(AcpiPciError::InvalidAcpiPath(path.to_string()));
        }
        parts.push(seg.to_string());
    }
    Ok(parts)
}

fn collect_present_devices(node: &AcpiNode, out: &mut Vec<String>) {
    if node.kind == AcpiObjectType::Device {
        let sta = match node.properties.get("_STA") {
            Some(AcpiValue::Integer(v)) => *v as u32,
            _ => ACPI_STA_DEFAULT_ACTIVE,
        };
        if (sta & (ACPI_STA_PRESENT | ACPI_STA_ENABLED)) == (ACPI_STA_PRESENT | ACPI_STA_ENABLED) {
            out.push(node.full_path.clone());
        }
    }
    for child in node.children.values() {
        collect_present_devices(child, out);
    }
}

/// PCIe Bus:Device.Function address.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct PciBdf {
    pub bus: u8,
    pub device: u8,
    pub function: u8,
}

impl PciBdf {
    pub const fn new(bus: u8, device: u8, function: u8) -> Self {
        Self {
            bus,
            device: device & 0x1F,
            function: function & 0x07,
        }
    }

    /// Computes the byte offset into PCIe ECAM MMIO space for `reg` (0..4096).
    pub const fn ecam_offset(&self, reg: u16) -> u64 {
        ((self.bus as u64) << 20)
            | ((self.device as u64) << 15)
            | ((self.function as u64) << 12)
            | ((reg as u64) & 0x0FFF)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PciBarKind {
    Io32,
    Mem32,
    Mem64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PciBar {
    pub index: u8,
    pub kind: PciBarKind,
    pub prefetchable: bool,
    pub size: u64,
    pub base_address: u64,
    pub sizing_probe_lo: bool,
    pub sizing_probe_hi: bool,
}

impl PciBar {
    pub fn new_mem32(index: u8, size: u64, prefetchable: bool) -> Self {
        Self {
            index,
            kind: PciBarKind::Mem32,
            prefetchable,
            size: size.max(16).next_power_of_two(),
            base_address: 0,
            sizing_probe_lo: false,
            sizing_probe_hi: false,
        }
    }

    pub fn new_mem64(index: u8, size: u64, prefetchable: bool) -> Self {
        Self {
            index,
            kind: PciBarKind::Mem64,
            prefetchable,
            size: size.max(16).next_power_of_two(),
            base_address: 0,
            sizing_probe_lo: false,
            sizing_probe_hi: false,
        }
    }

    pub fn new_io(index: u8, size: u64) -> Self {
        Self {
            index,
            kind: PciBarKind::Io32,
            prefetchable: false,
            size: size.max(4).next_power_of_two(),
            base_address: 0,
            sizing_probe_lo: false,
            sizing_probe_hi: false,
        }
    }

    fn flags_bits(&self) -> u32 {
        match self.kind {
            PciBarKind::Io32 => 0x1,
            PciBarKind::Mem32 => {
                if self.prefetchable {
                    0x8
                } else {
                    0x0
                }
            }
            PciBarKind::Mem64 => {
                0x4 | if self.prefetchable { 0x8 } else { 0x0 }
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiConfig {
    pub enabled: bool,
    pub message_address: u64,
    pub message_data: u32,
    pub vector: u8,
    pub target_apic_id: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsixTableEntry {
    pub index: u16,
    pub message_address: u64,
    pub message_data: u32,
    pub masked: bool,
    pub vector: u8,
    pub target_apic_id: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsixConfig {
    pub enabled: bool,
    pub function_mask: bool,
    pub table_bar: u8,
    pub table_offset: u32,
    pub entries: Vec<MsixTableEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InterruptDelivery {
    pub source_bdf: PciBdf,
    pub vector: u8,
    pub target_apic_id: u8,
    pub is_msix: bool,
    pub msix_entry: Option<u16>,
}

/// 4096-byte PCIe Function configuration space with BARs, MSI, and MSI-X.
#[derive(Debug, Clone)]
pub struct PciDeviceConfig {
    pub bdf: PciBdf,
    pub config_space: Vec<u8>,
    pub bars: [Option<PciBar>; 6],
    pub msi: Option<MsiConfig>,
    pub msix: Option<MsixConfig>,
}

impl PciDeviceConfig {
    pub fn new(
        bdf: PciBdf,
        vendor_id: u16,
        device_id: u16,
        class_code: u8,
        subclass: u8,
        prog_if: u8,
    ) -> Self {
        let mut config_space = vec![0u8; 4096];
        config_space[0..2].copy_from_slice(&vendor_id.to_le_bytes());
        config_space[2..4].copy_from_slice(&device_id.to_le_bytes());
        // Status register: Capabilities List bit (bit 4).
        config_space[6..8].copy_from_slice(&(1u16 << 4).to_le_bytes());
        config_space[8] = 0; // revision
        config_space[9] = prog_if;
        config_space[10] = subclass;
        config_space[11] = class_code;
        config_space[14] = 0x00; // Type 0 endpoint header
        config_space[PCI_REG_CAP_PTR as usize] = 0x40;

        Self {
            bdf,
            config_space,
            bars: [None, None, None, None, None, None],
            msi: None,
            msix: None,
        }
    }

    pub fn with_bar(mut self, bar: PciBar) -> Self {
        let idx = bar.index as usize;
        if idx < 6 {
            let flags = bar.flags_bits();
            let reg = (PCI_REG_BAR0 as usize) + idx * 4;
            self.config_space[reg..reg + 4].copy_from_slice(&flags.to_le_bytes());
            self.bars[idx] = Some(bar);
        }
        self
    }

    pub fn with_msi(mut self) -> Self {
        // Place MSI capability header at 0x40.
        self.config_space[0x40] = PCI_CAP_ID_MSI;
        self.config_space[0x41] = if self.msix.is_some() { 0x60 } else { 0x00 };
        self.msi = Some(MsiConfig {
            enabled: false,
            message_address: 0,
            message_data: 0,
            vector: 0,
            target_apic_id: 0,
        });
        self
    }

    pub fn with_msix(mut self, table_bar: u8, table_offset: u32, table_size: u16) -> Self {
        let count = table_size.max(1);
        let cap_offset = if self.msi.is_some() {
            self.config_space[0x41] = 0x60;
            0x60
        } else {
            self.config_space[PCI_REG_CAP_PTR as usize] = 0x60;
            0x60
        };
        self.config_space[cap_offset] = PCI_CAP_ID_MSIX;
        self.config_space[cap_offset + 1] = 0x00;
        let msg_ctrl = count - 1;
        self.config_space[cap_offset + 2..cap_offset + 4].copy_from_slice(&msg_ctrl.to_le_bytes());
        let bir_and_off = (table_offset & !0x7) | ((table_bar as u32) & 0x7);
        self.config_space[cap_offset + 4..cap_offset + 8]
            .copy_from_slice(&bir_and_off.to_le_bytes());

        let mut entries = Vec::with_capacity(count as usize);
        for i in 0..count {
            entries.push(MsixTableEntry {
                index: i,
                message_address: 0,
                message_data: 0,
                masked: true,
                vector: 0,
                target_apic_id: 0,
            });
        }
        self.msix = Some(MsixConfig {
            enabled: false,
            function_mask: false,
            table_bar,
            table_offset,
            entries,
        });
        self
    }

    pub fn read_u32(&self, offset: u16) -> u32 {
        let off = (offset & !3) as usize;
        if off + 4 > self.config_space.len() {
            return 0xFFFF_FFFF;
        }
        // Handle BAR reads (offsets 0x10..0x28).
        if (0x10..0x28).contains(&off) {
            let bar_idx = (off - 0x10) / 4;
            if let Some(bar) = &self.bars[bar_idx] {
                if bar.sizing_probe_lo {
                    let mask = (!(bar.size - 1) as u32) & !0xF;
                    return mask | bar.flags_bits();
                }
                return ((bar.base_address as u32) & !0xF) | bar.flags_bits();
            }
            // High 32 bits of a preceding 64-bit BAR.
            if bar_idx > 0 {
                if let Some(prev) = &self.bars[bar_idx - 1] {
                    if prev.kind == PciBarKind::Mem64 {
                        if prev.sizing_probe_hi {
                            return (!(prev.size - 1) >> 32) as u32;
                        }
                        return (prev.base_address >> 32) as u32;
                    }
                }
            }
            return 0;
        }
        u32::from_le_bytes([
            self.config_space[off],
            self.config_space[off + 1],
            self.config_space[off + 2],
            self.config_space[off + 3],
        ])
    }

    pub fn write_u32(&mut self, offset: u16, value: u32) {
        let off = (offset & !3) as usize;
        if off + 4 > self.config_space.len() {
            return;
        }
        // Handle BAR writes (sizing probe or base address programming).
        if (0x10..0x28).contains(&off) {
            let bar_idx = (off - 0x10) / 4;
            if let Some(bar) = &mut self.bars[bar_idx] {
                if value == 0xFFFF_FFFF {
                    bar.sizing_probe_lo = true;
                } else {
                    bar.sizing_probe_lo = false;
                    let mask = !(bar.size - 1);
                    let hi = bar.base_address & 0xFFFF_FFFF_0000_0000;
                    bar.base_address = hi | ((value as u64) & 0xFFFF_FFF0 & mask);
                    let raw = ((bar.base_address as u32) & !0xF) | bar.flags_bits();
                    self.config_space[off..off + 4].copy_from_slice(&raw.to_le_bytes());
                }
                return;
            }
            if bar_idx > 0 {
                if let Some(prev) = &mut self.bars[bar_idx - 1] {
                    if prev.kind == PciBarKind::Mem64 {
                        if value == 0xFFFF_FFFF {
                            prev.sizing_probe_hi = true;
                        } else {
                            prev.sizing_probe_hi = false;
                            let lo = prev.base_address & 0x0000_0000_FFFF_FFFF;
                            prev.base_address = lo | ((value as u64) << 32);
                            self.config_space[off..off + 4].copy_from_slice(&value.to_le_bytes());
                        }
                        return;
                    }
                }
            }
            return;
        }
        self.config_space[off..off + 4].copy_from_slice(&value.to_le_bytes());
    }
}

/// PCIe ECAM Host Bridge Controller (`pci.sys`).
#[derive(Debug, Clone)]
pub struct PcieEcamController {
    pub ecam_base: u64,
    pub mmio_cursor: u64,
    pub io_cursor: u32,
    pub devices: BTreeMap<PciBdf, PciDeviceConfig>,
    pub delivered_interrupts: Vec<InterruptDelivery>,
}

impl Default for PcieEcamController {
    fn default() -> Self {
        Self::new(DEFAULT_ECAM_BASE)
    }
}

impl PcieEcamController {
    pub fn new(ecam_base: u64) -> Self {
        Self {
            ecam_base,
            mmio_cursor: DEFAULT_MMIO_ALLOC_BASE,
            io_cursor: DEFAULT_IO_ALLOC_BASE,
            devices: BTreeMap::new(),
            delivered_interrupts: Vec::new(),
        }
    }

    pub fn register_device(&mut self, device: PciDeviceConfig) {
        self.devices.insert(device.bdf, device);
    }

    pub fn ecam_read_u32(&self, bdf: PciBdf, offset: u16) -> u32 {
        self.devices
            .get(&bdf)
            .map(|d| d.read_u32(offset))
            .unwrap_or(0xFFFF_FFFF)
    }

    pub fn ecam_write_u32(&mut self, bdf: PciBdf, offset: u16, value: u32) {
        if let Some(dev) = self.devices.get_mut(&bdf) {
            dev.write_u32(offset, value);
        }
    }

    /// Executes the standard PCI BAR sizing sequence:
    /// save original -> write `0xFFFF_FFFF` -> read size mask -> restore original.
    pub fn probe_bar_size(&mut self, bdf: PciBdf, bar_index: u8) -> Result<u64, AcpiPciError> {
        if bar_index >= 6 {
            return Err(AcpiPciError::InvalidBarIndex(bar_index));
        }
        if !self.devices.contains_key(&bdf) {
            return Err(AcpiPciError::DeviceNotFound(bdf));
        }
        let reg = PCI_REG_BAR0 + (bar_index as u16) * 4;
        let orig_lo = self.ecam_read_u32(bdf, reg);
        let is_io = (orig_lo & 1) != 0;
        let is_mem64 = !is_io && ((orig_lo >> 1) & 0x3) == 0x2;

        self.ecam_write_u32(bdf, reg, 0xFFFF_FFFF);
        let mask_lo = self.ecam_read_u32(bdf, reg);
        self.ecam_write_u32(bdf, reg, orig_lo);

        if mask_lo == 0 {
            return Err(AcpiPciError::BarNotImplemented(bar_index));
        }

        if is_mem64 && bar_index < 5 {
            let reg_hi = reg + 4;
            let orig_hi = self.ecam_read_u32(bdf, reg_hi);
            self.ecam_write_u32(bdf, reg_hi, 0xFFFF_FFFF);
            let mask_hi = self.ecam_read_u32(bdf, reg_hi);
            self.ecam_write_u32(bdf, reg_hi, orig_hi);

            let full_mask = ((mask_hi as u64) << 32) | ((mask_lo & !0xF) as u64);
            Ok((!full_mask).wrapping_add(1))
        } else {
            let masked = if is_io {
                mask_lo & !0x3
            } else {
                mask_lo & !0xF
            };
            Ok(((!masked).wrapping_add(1)) as u64)
        }
    }

    /// Probes and allocates aligned MMIO/IO addresses for all implemented BARs on `bdf`,
    /// then enables Bus Master + Memory/IO decode in the PCI Command register.
    pub fn allocate_bars(&mut self, bdf: PciBdf) -> Result<Vec<(u8, u64, u64)>, AcpiPciError> {
        let bar_kinds: [Option<PciBarKind>; 6] = {
            let dev = self
                .devices
                .get(&bdf)
                .ok_or(AcpiPciError::DeviceNotFound(bdf))?;
            let mut kinds = [None; 6];
            for (i, bar) in dev.bars.iter().enumerate() {
                kinds[i] = bar.as_ref().map(|b| b.kind);
            }
            kinds
        };

        let mut allocated = Vec::new();
        let mut enable_io = false;
        let mut enable_mem = false;
        let mut i = 0u8;
        while i < 6 {
            if let Some(kind) = bar_kinds[i as usize] {
                let size = self.probe_bar_size(bdf, i)?;
                let reg = PCI_REG_BAR0 + (i as u16) * 4;
                match kind {
                    PciBarKind::Io32 => {
                        let base = align_up_u32(self.io_cursor, size as u32);
                        self.io_cursor = base.saturating_add(size as u32);
                        self.ecam_write_u32(bdf, reg, base | 1);
                        allocated.push((i, base as u64, size));
                        enable_io = true;
                        i += 1;
                    }
                    PciBarKind::Mem32 => {
                        let base = align_up_u64(self.mmio_cursor, size);
                        self.mmio_cursor = base.saturating_add(size);
                        self.ecam_write_u32(bdf, reg, base as u32);
                        allocated.push((i, base, size));
                        enable_mem = true;
                        i += 1;
                    }
                    PciBarKind::Mem64 => {
                        let base = align_up_u64(self.mmio_cursor, size);
                        self.mmio_cursor = base.saturating_add(size);
                        self.ecam_write_u32(bdf, reg, base as u32);
                        self.ecam_write_u32(bdf, reg + 4, (base >> 32) as u32);
                        allocated.push((i, base, size));
                        enable_mem = true;
                        i += 2; // 64-bit BAR consumes two consecutive BAR slots.
                    }
                }
            } else {
                i += 1;
            }
        }

        let cmd_status = self.ecam_read_u32(bdf, PCI_REG_COMMAND);
        let mut cmd = (cmd_status & 0xFFFF) as u16;
        cmd |= PCI_CMD_BUS_MASTER;
        if enable_mem {
            cmd |= PCI_CMD_MEM_SPACE;
        }
        if enable_io {
            cmd |= PCI_CMD_IO_SPACE;
        }
        let updated = (cmd_status & 0xFFFF_0000) | (cmd as u32);
        self.ecam_write_u32(bdf, PCI_REG_COMMAND, updated);

        Ok(allocated)
    }

    /// Programs x86 LAPIC MSI message address (`0xFEE0_0000 | (apic << 12)`) and vector.
    pub fn configure_msi(
        &mut self,
        bdf: PciBdf,
        vector: u8,
        target_apic_id: u8,
    ) -> Result<(), AcpiPciError> {
        let dev = self
            .devices
            .get_mut(&bdf)
            .ok_or(AcpiPciError::DeviceNotFound(bdf))?;
        let msi = dev
            .msi
            .as_mut()
            .ok_or(AcpiPciError::MsiNotSupported(bdf))?;
        msi.enabled = true;
        msi.vector = vector;
        msi.target_apic_id = target_apic_id;
        msi.message_address = 0xFEE0_0000u64 | ((target_apic_id as u64) << 12);
        msi.message_data = vector as u32;
        Ok(())
    }

    pub fn fire_msi_interrupt(&mut self, bdf: PciBdf) -> Result<InterruptDelivery, AcpiPciError> {
        let dev = self
            .devices
            .get(&bdf)
            .ok_or(AcpiPciError::DeviceNotFound(bdf))?;
        let msi = dev
            .msi
            .as_ref()
            .ok_or(AcpiPciError::MsiNotSupported(bdf))?;
        if !msi.enabled {
            return Err(AcpiPciError::InterruptMasked { bdf, index: 0 });
        }
        let delivery = InterruptDelivery {
            source_bdf: bdf,
            vector: msi.vector,
            target_apic_id: msi.target_apic_id,
            is_msix: false,
            msix_entry: None,
        };
        self.delivered_interrupts.push(delivery.clone());
        Ok(delivery)
    }

    /// Programs an MSI-X vector table entry and enables MSI-X on the function.
    pub fn configure_msix_vector(
        &mut self,
        bdf: PciBdf,
        entry_index: u16,
        vector: u8,
        target_apic_id: u8,
    ) -> Result<(), AcpiPciError> {
        let dev = self
            .devices
            .get_mut(&bdf)
            .ok_or(AcpiPciError::DeviceNotFound(bdf))?;
        let msix = dev
            .msix
            .as_mut()
            .ok_or(AcpiPciError::MsixNotSupported(bdf))?;
        let max = msix.entries.len() as u16;
        let entry = msix
            .entries
            .get_mut(entry_index as usize)
            .ok_or(AcpiPciError::MsixVectorOutOfRange {
                bdf,
                index: entry_index,
                max,
            })?;
        entry.vector = vector;
        entry.target_apic_id = target_apic_id;
        entry.message_address = 0xFEE0_0000u64 | ((target_apic_id as u64) << 12);
        entry.message_data = vector as u32;
        entry.masked = false;
        msix.enabled = true;
        msix.function_mask = false;

        // Disable legacy INTx when MSI-X is active.
        let cmd_status = dev.read_u32(PCI_REG_COMMAND);
        dev.write_u32(PCI_REG_COMMAND, cmd_status | (PCI_CMD_INTX_DISABLE as u32));
        Ok(())
    }

    pub fn set_msix_vector_masked(
        &mut self,
        bdf: PciBdf,
        entry_index: u16,
        masked: bool,
    ) -> Result<(), AcpiPciError> {
        let dev = self
            .devices
            .get_mut(&bdf)
            .ok_or(AcpiPciError::DeviceNotFound(bdf))?;
        let msix = dev
            .msix
            .as_mut()
            .ok_or(AcpiPciError::MsixNotSupported(bdf))?;
        let max = msix.entries.len() as u16;
        let entry = msix
            .entries
            .get_mut(entry_index as usize)
            .ok_or(AcpiPciError::MsixVectorOutOfRange {
                bdf,
                index: entry_index,
                max,
            })?;
        entry.masked = masked;
        Ok(())
    }

    pub fn fire_msix_interrupt(
        &mut self,
        bdf: PciBdf,
        entry_index: u16,
    ) -> Result<InterruptDelivery, AcpiPciError> {
        let dev = self
            .devices
            .get(&bdf)
            .ok_or(AcpiPciError::DeviceNotFound(bdf))?;
        let msix = dev
            .msix
            .as_ref()
            .ok_or(AcpiPciError::MsixNotSupported(bdf))?;
        let max = msix.entries.len() as u16;
        let entry = msix
            .entries
            .get(entry_index as usize)
            .ok_or(AcpiPciError::MsixVectorOutOfRange {
                bdf,
                index: entry_index,
                max,
            })?;
        if !msix.enabled || msix.function_mask || entry.masked {
            return Err(AcpiPciError::InterruptMasked {
                bdf,
                index: entry_index,
            });
        }
        let delivery = InterruptDelivery {
            source_bdf: bdf,
            vector: entry.vector,
            target_apic_id: entry.target_apic_id,
            is_msix: true,
            msix_entry: Some(entry_index),
        };
        self.delivered_interrupts.push(delivery.clone());
        Ok(delivery)
    }
}

fn align_up_u64(value: u64, align: u64) -> u64 {
    let mask = align.saturating_sub(1);
    (value.saturating_add(mask)) & !mask
}

fn align_up_u32(value: u32, align: u32) -> u32 {
    let mask = align.saturating_sub(1);
    (value.saturating_add(mask)) & !mask
}
