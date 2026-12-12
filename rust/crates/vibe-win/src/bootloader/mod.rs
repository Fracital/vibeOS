//! 100% Rust Windows Bootloaders for vibeOS across every era:
//! - [`io_sys`]: `IO.SYS` / `MSDOS.SYS` / `CONFIG.SYS` / `AUTOEXEC.BAT` / `VMM32.VXD` / `WIN.COM`
//!   (MS-DOS, Windows 1.x to 3.x, Windows 95 / 98 / Me).
//! - [`ntldr`]: `NTLDR` / `boot.ini` / `NTDETECT.COM` and `Start == 0` boot driver collector
//!   (Windows NT 3.1 / 3.51 / 4.0 / 2000 / XP).
//! - [`bootmgr`]: `bootmgr` / `BCD` / `winload.exe` / `winresume.exe` and `LOADER_PARAMETER_BLOCK`
//!   builder (Windows Vista / 7 / 8.1 / 10 / 11).

pub mod bootmgr;
pub mod io_sys;
pub mod ntldr;

pub use bootmgr::{
    BcdBootStatusPolicy, BcdDeviceLocator, BcdElementType, BcdElementValue, BcdNxPolicy,
    BcdObject, BcdObjectType, BcdPaePolicy, BcdStore, E820Entry, E820Type, GUID_BOOTMGR,
    GUID_CURRENT, GUID_MEMDIAG, GUID_NTLDR, GUID_RESUME, HypervisorEnlightenments,
    HypervisorLaunchType, LoadedModuleEntry, LoaderParameterBlock, MemoryDescriptor,
    MemoryDescriptorType, NlsDataBlock, WinloadContext, WinloadError, WinresumeContext,
    e820_to_memory_descriptors,
};
pub use io_sys::{
    AutoexecBat, AutoexecCommand, ConfigDeviceEntry, ConfigSys, IoSysBootPlan, MsdosSys, SystemIni,
    Vmm32VxdList, VxdLoadEntry, WinIni,
};
pub use ntldr::{
    ArcAdapterKind, ArcPath, BootDriverEntry, BootDriverList, BootIni, BootIniEntry, BootIniError,
    BootIniFlags, DetectedDiskSpec, DetectedResource, HardwareClass, HardwareNode, HardwareType,
    NoExecutePolicy, NtDetectHardware, NtldrBootPlan, RegistryServiceRecord, SafeBootMode,
    ServiceStartType,
};

/// Sequential stages of the Windows boot pipeline.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum BootStage {
    FirmwarePost,
    BootSector,
    BootLoaderInit,
    ConfigParse,
    HardwareDetect,
    KernelLoad,
    DriverLoad,
    Phase0Handoff,
    GuiLaunch,
}

impl BootStage {
    /// Ordered sequence of boot stages from firmware handoff to GUI launch.
    pub const SEQUENCE: &'static [BootStage] = &[
        Self::FirmwarePost,
        Self::BootSector,
        Self::BootLoaderInit,
        Self::ConfigParse,
        Self::HardwareDetect,
        Self::KernelLoad,
        Self::DriverLoad,
        Self::Phase0Handoff,
        Self::GuiLaunch,
    ];
}

/// Which Windows bootloader family handles a given [`OsBootTarget`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum BootLoaderKind {
    IoSys,
    Ntldr,
    Bootmgr,
}

/// Supported DOS and Windows operating system boot targets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum OsBootTarget {
    Dos,
    Win1x,
    Win3x,
    Win9x,
    Nt3x,
    Nt4,
    Win2k,
    WinXp,
    Vista,
    Win7,
    Win81,
    Win10,
    Win11,
}

impl OsBootTarget {
    pub const ALL: &'static [OsBootTarget] = &[
        Self::Dos,
        Self::Win1x,
        Self::Win3x,
        Self::Win9x,
        Self::Nt3x,
        Self::Nt4,
        Self::Win2k,
        Self::WinXp,
        Self::Vista,
        Self::Win7,
        Self::Win81,
        Self::Win10,
        Self::Win11,
    ];

    /// Select the bootloader family for this OS target.
    pub const fn loader_kind(self) -> BootLoaderKind {
        match self {
            Self::Dos | Self::Win1x | Self::Win3x | Self::Win9x => BootLoaderKind::IoSys,
            Self::Nt3x | Self::Nt4 | Self::Win2k | Self::WinXp => BootLoaderKind::Ntldr,
            Self::Vista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => {
                BootLoaderKind::Bootmgr
            }
        }
    }

    pub const fn is_nt(self) -> bool {
        !matches!(self.loader_kind(), BootLoaderKind::IoSys)
    }

    pub const fn is_64bit_capable(self) -> bool {
        matches!(
            self,
            Self::WinXp | Self::Vista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11
        )
    }

    pub const fn default_system_root(self) -> &'static str {
        match self {
            Self::Dos => "C:\\DOS",
            Self::Win1x | Self::Win3x | Self::Win9x => "C:\\WINDOWS",
            Self::Nt3x | Self::Nt4 | Self::Win2k => "\\WINNT",
            Self::WinXp | Self::Vista | Self::Win7 | Self::Win81 | Self::Win10 | Self::Win11 => {
                "\\WINDOWS"
            }
        }
    }

    pub const fn display_name(self) -> &'static str {
        match self {
            Self::Dos => "MS-DOS",
            Self::Win1x => "Windows 1.x",
            Self::Win3x => "Windows 3.x",
            Self::Win9x => "Windows 9x",
            Self::Nt3x => "Windows NT 3.x",
            Self::Nt4 => "Windows NT 4.0",
            Self::Win2k => "Windows 2000",
            Self::WinXp => "Windows XP",
            Self::Vista => "Windows Vista",
            Self::Win7 => "Windows 7",
            Self::Win81 => "Windows 8.1",
            Self::Win10 => "Windows 10",
            Self::Win11 => "Windows 11",
        }
    }
}

/// Era-specific payload produced by the selected bootloader.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BootPayload {
    IoSys(IoSysBootPlan),
    Ntldr(NtldrBootPlan),
    Bootmgr(WinloadContext),
}

/// Unified boot execution plan for any DOS or Windows target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootPlan {
    pub target: OsBootTarget,
    pub loader_kind: BootLoaderKind,
    pub stage: BootStage,
    pub stages_completed: Vec<BootStage>,
    pub payload: BootPayload,
}

impl BootPlan {
    /// Build a ready-to-handoff default `BootPlan` for any [`OsBootTarget`].
    pub fn for_target(target: OsBootTarget, ram_mb: u64, is_uefi: bool) -> Self {
        let loader_kind = target.loader_kind();
        let payload = match loader_kind {
            BootLoaderKind::IoSys => BootPayload::IoSys(IoSysBootPlan::standard_for(target)),
            BootLoaderKind::Ntldr => {
                let mut ini = BootIni::default_xp();
                if matches!(target, OsBootTarget::Nt3x | OsBootTarget::Nt4 | OsBootTarget::Win2k) {
                    let arc = ArcPath::standard_winnt();
                    let raw = arc.to_string();
                    ini.default_path = raw.clone();
                    ini.entries[0].raw_path = raw;
                    ini.entries[0].arc_path = Some(arc);
                    ini.entries[0].title = target.display_name().to_string();
                }
                let hw = NtDetectHardware::standard_pc().with_memory_mb(ram_mb as u32);
                let services = BootDriverList::standard_xp_services();
                let plan = NtldrBootPlan::build(ini, &hw, &services)
                    .expect("default BootIni always has a default entry");
                BootPayload::Ntldr(plan)
            }
            BootLoaderKind::Bootmgr => {
                let store = BcdStore::standard_windows(target, is_uefi);
                let e820 = WinloadContext::standard_e820(ram_mb);
                let ctx = WinloadContext::from_bcd(
                    target,
                    &store,
                    &e820,
                    0x000E_0000,
                    &["acpi.sys", "pci.sys", "storahci.sys", "ntfs.sys"],
                )
                .expect("standard BCD store and E820 map always build a valid WinloadContext");
                BootPayload::Bootmgr(ctx)
            }
        };

        let mut plan = Self {
            target,
            loader_kind,
            stage: BootStage::FirmwarePost,
            stages_completed: Vec::new(),
            payload,
        };
        plan.advance_to(BootStage::Phase0Handoff);
        plan
    }

    /// Record stage transitions up to and including `next_stage`.
    pub fn advance_to(&mut self, next_stage: BootStage) {
        for &s in BootStage::SEQUENCE {
            if s <= next_stage && !self.stages_completed.contains(&s) {
                self.stages_completed.push(s);
            }
        }
        if next_stage > self.stage {
            self.stage = next_stage;
        }
    }

    /// Access the `LOADER_PARAMETER_BLOCK` if this plan uses `bootmgr` / `winload`.
    pub fn loader_block(&self) -> Option<&LoaderParameterBlock> {
        match &self.payload {
            BootPayload::Bootmgr(ctx) => Some(&ctx.loader_block),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_os_boot_targets_map_to_expected_bootloader() {
        assert_eq!(OsBootTarget::Dos.loader_kind(), BootLoaderKind::IoSys);
        assert_eq!(OsBootTarget::Win1x.loader_kind(), BootLoaderKind::IoSys);
        assert_eq!(OsBootTarget::Win3x.loader_kind(), BootLoaderKind::IoSys);
        assert_eq!(OsBootTarget::Win9x.loader_kind(), BootLoaderKind::IoSys);

        assert_eq!(OsBootTarget::Nt3x.loader_kind(), BootLoaderKind::Ntldr);
        assert_eq!(OsBootTarget::Nt4.loader_kind(), BootLoaderKind::Ntldr);
        assert_eq!(OsBootTarget::Win2k.loader_kind(), BootLoaderKind::Ntldr);
        assert_eq!(OsBootTarget::WinXp.loader_kind(), BootLoaderKind::Ntldr);

        assert_eq!(OsBootTarget::Vista.loader_kind(), BootLoaderKind::Bootmgr);
        assert_eq!(OsBootTarget::Win7.loader_kind(), BootLoaderKind::Bootmgr);
        assert_eq!(OsBootTarget::Win81.loader_kind(), BootLoaderKind::Bootmgr);
        assert_eq!(OsBootTarget::Win10.loader_kind(), BootLoaderKind::Bootmgr);
        assert_eq!(OsBootTarget::Win11.loader_kind(), BootLoaderKind::Bootmgr);
    }

    #[test]
    fn boot_plan_builds_for_every_target_in_matrix() {
        for &target in OsBootTarget::ALL {
            let is_uefi = matches!(target, OsBootTarget::Win10 | OsBootTarget::Win11);
            let mut plan = BootPlan::for_target(target, 1024, is_uefi);

            assert_eq!(plan.target, target);
            assert_eq!(plan.loader_kind, target.loader_kind());
            assert_eq!(plan.stage, BootStage::Phase0Handoff);
            assert!(plan.stages_completed.contains(&BootStage::FirmwarePost));
            assert!(plan.stages_completed.contains(&BootStage::Phase0Handoff));

            plan.advance_to(BootStage::GuiLaunch);
            assert_eq!(plan.stage, BootStage::GuiLaunch);
            assert_eq!(plan.stages_completed.len(), BootStage::SEQUENCE.len());

            match target.loader_kind() {
                BootLoaderKind::IoSys => assert!(matches!(plan.payload, BootPayload::IoSys(_))),
                BootLoaderKind::Ntldr => assert!(matches!(plan.payload, BootPayload::Ntldr(_))),
                BootLoaderKind::Bootmgr => {
                    let lpb = plan.loader_block().expect("bootmgr has loader block");
                    assert_eq!(lpb.kernel_path, "\\Windows\\system32\\ntoskrnl.exe");
                }
            }
        }
    }
}
