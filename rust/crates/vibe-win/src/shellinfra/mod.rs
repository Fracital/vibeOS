//! Shell infrastructure, search indexing, WOW64 thunking, and NTVDM/DPMI subsystems.
//!
//! Submodules:
//! - [`sihost`]: `sihost.exe` toast notifications, Action Center / Quick Settings,
//!   and `RuntimeBroker.exe` UWP capability grants & brokered file leases.
//! - [`search_indexer`]: `SearchIndexer.exe` sub-millisecond inverted trigram + prefix
//!   search engine for apps, files, Settings, Control Panel, and Start Menu items.
//! - [`wow64`]: `wow64.dll` 32-on-64 file system & registry redirection and
//!   `PEB32`/`TEB32`/`OBJECT_ATTRIBUTES`/`UNICODE_STRING` thunk helpers.
//! - [`ntvdm`]: `ntvdm.exe` 640 KiB MCB allocator, PSP builder, DOS `INT 21h`
//!   dispatcher, and DPMI 0.9 (`INT 31h`) host.

#![allow(dead_code)]

pub mod ntvdm;
pub mod search_indexer;
pub mod sihost;
pub mod wow64;

pub use ntvdm::{
    CONVENTIONAL_TOP_PARAGRAPH, DEFAULT_FIRST_MCB_SEG, DpmiHost, DpmiMemoryBlock, DosRegisters,
    LdtDescriptor, McbAllocationStrategy, McbAllocator, McbBlock, NtVdm, PspConfig, build_psp,
};
pub use search_indexer::{SearchCategory, SearchDocument, SearchHit, SearchIndexer};
pub use sihost::{
    BrokeredFileLease, FileLeaseAccess, FocusAssistMode, QuickSettings, RuntimeBroker,
    ShellInfraHost, ToastAction, ToastActivationType, ToastDismissReason, ToastNotification,
    ToastPriority, ToastRequest, UwpCapability,
};
pub use wow64::{
    FS_EXEMPT_SUBDIRS, KEY_WOW64_32KEY, KEY_WOW64_64KEY, ObjectAttributes32, ObjectAttributes64,
    Peb32, Peb64, REG_SHARED_SUBKEYS, Teb32, Teb64, UnicodeString32, UnicodeString64,
    Wow64FsRedirector, Wow64FsState, Wow64RegRedirector, Wow64ThunkError,
};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shellinfra_end_to_end_smoke() {
        // 1. sihost + RuntimeBroker
        let mut si = ShellInfraHost::new();
        let toast = si.post_toast(
            ToastRequest::new("Microsoft.Windows.Search", "Indexing complete", "11 items"),
            1_000,
        );
        assert_eq!(si.active_toasts().len(), 1);
        assert!(si.dismiss(toast.id, ToastDismissReason::UserCanceled));

        let mut broker = RuntimeBroker::new();
        broker.grant_capability("Contoso.App_1234", UwpCapability::PicturesLibrary);
        assert!(broker.check_capability_name("Contoso.App_1234", "picturesLibrary"));

        // 2. SearchIndexer
        let idx = SearchIndexer::with_default_windows_entries();
        let hits = idx.query("display", 5);
        assert!(!hits.is_empty());
        assert_eq!(hits[0].category, SearchCategory::Settings);

        // 3. WOW64 FS + Registry redirection
        let fs = Wow64FsRedirector::default();
        let fs_state = Wow64FsState::new();
        assert_eq!(
            fs.redirect_path(r"C:\Windows\System32\user32.dll", &fs_state),
            r"C:\Windows\SysWOW64\user32.dll"
        );
        let reg = Wow64RegRedirector::default();
        assert_eq!(
            reg.redirect_path(r"HKLM\SOFTWARE\Vendor\Key", true, 0),
            r"HKLM\SOFTWARE\Wow6432Node\Vendor\Key"
        );

        // 4. NTVDM + DPMI 0.9
        let mut vdm = NtVdm::new();
        let mut regs = DosRegisters {
            ax: 0x0400,
            ..Default::default()
        };
        vdm.dispatch_int31(&mut regs);
        assert!(!regs.carry());
        assert_eq!(regs.ax, 0x005A); // DPMI 0.90
    }
}
