#![forbid(unsafe_code)]

//! Wave 137: Zero-dependency safe Rust rewrite of 16 Windows Storage, Volume,
//! Virtual Disk, ZIP/CAB, Backup, and Filesystem Utility DLLs:
//! `fmifs.dll`, `ifsutil.dll`, `untfs.dll`, `ufat.dll`, `vdsutil.dll`,
//! `vssapi.dll`, `virtdisk.dll`, `fveapi.dll`, `srclient.dll`, `wbengine.dll`,
//! `zipfldr.dll`, `cabview.dll`, `cscapi.dll`, `davclnt.dll`, `efsadu.dll`,
//! and `wevtfwd.dll`.

pub mod backup_csc_dav_fve;
pub mod virtdisk_zip_fs;

pub use backup_csc_dav_fve::*;
pub use virtdisk_zip_fs::*;

/// Unified facade owning all 16 storage, virtual disk, archive, backup, and filesystem DLLs.
pub struct StorageDiskFsSuite {
    pub virtdisk: VirtDiskHost,
    pub zipfldr: ZipFldrEngine,
    pub fs_utils: FsFormatCheckDlls,
    pub backup: VssBackupRestore,
    pub fve_csc_dav: FveCscDavEfs,
}

impl Default for StorageDiskFsSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl StorageDiskFsSuite {
    pub const COVERED_DLLS: &'static [&'static str] = &[
        "fmifs.dll",
        "ifsutil.dll",
        "untfs.dll",
        "ufat.dll",
        "vdsutil.dll",
        "vssapi.dll",
        "virtdisk.dll",
        "fveapi.dll",
        "srclient.dll",
        "wbengine.dll",
        "zipfldr.dll",
        "cabview.dll",
        "cscapi.dll",
        "davclnt.dll",
        "efsadu.dll",
        "wevtfwd.dll",
    ];

    pub fn new() -> Self {
        Self {
            virtdisk: VirtDiskHost::new(),
            zipfldr: ZipFldrEngine::new(),
            fs_utils: FsFormatCheckDlls::new(),
            backup: VssBackupRestore::new(),
            fve_csc_dav: FveCscDavEfs::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        Self::COVERED_DLLS
    }

    pub fn has_dll(name: &str) -> bool {
        Self::COVERED_DLLS
            .iter()
            .any(|d| d.eq_ignore_ascii_case(name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn test_suite_covers_all_16_dlls() {
        let _suite = StorageDiskFsSuite::new();
        assert_eq!(StorageDiskFsSuite::covered_dlls().len(), 16);
        for dll in [
            "fmifs.dll",
            "ifsutil.dll",
            "untfs.dll",
            "ufat.dll",
            "vdsutil.dll",
            "vssapi.dll",
            "virtdisk.dll",
            "fveapi.dll",
            "srclient.dll",
            "wbengine.dll",
            "zipfldr.dll",
            "cabview.dll",
            "cscapi.dll",
            "davclnt.dll",
            "efsadu.dll",
            "wevtfwd.dll",
        ] {
            assert!(StorageDiskFsSuite::has_dll(dll), "missing {dll}");
            assert!(StorageDiskFsSuite::has_dll(&dll.to_ascii_uppercase()));
        }
        assert!(!StorageDiskFsSuite::has_dll("nonexistent.dll"));
    }

    #[test]
    fn test_vhd_conectix_footer_checksum_and_lifecycle() {
        let mut suite = StorageDiskFsSuite::new();
        let size = 64 * 1024 * 1024; // 64 MiB
        let handle = suite
            .virtdisk
            .create_virtual_disk(r"C:\vm\data.vhd", VirtualDiskFormat::Vhd, size, VhdDiskType::Fixed)
            .expect("create VHD");

        let raw = suite.virtdisk.disk_raw_bytes(handle).expect("raw VHD bytes").to_vec();
        assert_eq!(raw.len(), VHD_FOOTER_SIZE);
        assert_eq!(&raw[0..8], b"conectix");

        // Verify exact one's-complement checksum
        let parsed = VhdFooter::parse(&raw).expect("parse VHD footer");
        assert_eq!(parsed.current_size, size);
        assert_eq!(parsed.disk_type, VhdDiskType::Fixed);
        assert_eq!(parsed.data_offset, VHD_FIXED_DATA_OFFSET);
        assert!(parsed.geometry.cylinders > 0);

        // Corrupt 1 byte and verify checksum rejection
        let mut corrupted = raw.clone();
        corrupted[40] ^= 0x01;
        assert!(matches!(
            VhdFooter::parse(&corrupted),
            Err(StorageError::ChecksumMismatch { .. })
        ));

        // Open, Attach, GetVirtualDiskInformation, Detach
        let h2 = suite
            .virtdisk
            .open_virtual_disk(r"C:\vm\data.vhd", 0x000F_0000)
            .expect("open VHD");
        let phys = suite.virtdisk.attach_virtual_disk(h2, 0).expect("attach VHD");
        assert!(phys.starts_with(r"\\.\PhysicalDrive"));
        let info = suite
            .virtdisk
            .get_virtual_disk_information(h2)
            .expect("get VHD info");
        assert!(info.attached);
        assert_eq!(info.format, VirtualDiskFormat::Vhd);
        assert_eq!(info.virtual_size, size);
        assert_eq!(info.physical_path.as_deref(), Some(phys.as_str()));

        suite.virtdisk.detach_virtual_disk(h2).expect("detach VHD");
        let info_after = suite
            .virtdisk
            .get_virtual_disk_information(h2)
            .expect("get VHD info after detach");
        assert!(!info_after.attached);
        assert!(info_after.physical_path.is_none());
    }

    #[test]
    fn test_vhdx_header_parse_and_crc32c_validation() {
        let mut suite = StorageDiskFsSuite::new();
        let handle = suite
            .virtdisk
            .create_virtual_disk(
                r"C:\vm\os.vhdx",
                VirtualDiskFormat::Vhdx,
                128 * 1024 * 1024,
                VhdDiskType::Dynamic,
            )
            .expect("create VHDX");

        let raw = suite.virtdisk.disk_raw_bytes(handle).expect("raw VHDX bytes").to_vec();
        assert_eq!(&raw[0..8], b"vhdxfile");
        assert_eq!(&raw[VHDX_HEADER1_OFFSET..VHDX_HEADER1_OFFSET + 4], b"head");
        assert_eq!(&raw[VHDX_HEADER2_OFFSET..VHDX_HEADER2_OFFSET + 4], b"head");
        assert_eq!(&raw[VHDX_REGION1_OFFSET..VHDX_REGION1_OFFSET + 4], b"regi");

        let parsed = VhdxHeaderInfo::parse(&raw).expect("parse VHDX");
        assert_eq!(parsed.creator, "vibeOS virtdisk.dll");
        assert_eq!(parsed.sequence_number, 2); // Header 2 has higher sequence number
        assert_eq!(parsed.version, 1);

        // Corrupt Header 2: parser must fall back to valid Header 1
        let mut one_bad = raw.clone();
        one_bad[VHDX_HEADER2_OFFSET + 16] ^= 0xFF;
        let fallback = VhdxHeaderInfo::parse(&one_bad).expect("fallback to VHDX header 1");
        assert_eq!(fallback.sequence_number, 1);

        // Corrupt both headers: must fail with ChecksumMismatch
        one_bad[VHDX_HEADER1_OFFSET + 16] ^= 0xFF;
        assert!(matches!(
            VhdxHeaderInfo::parse(&one_bad),
            Err(StorageError::ChecksumMismatch { .. })
        ));
    }

    #[test]
    fn test_zipfldr_pkzip_store_crc32_roundtrip() {
        // Known IEEE 802.3 CRC-32 check value
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);

        let mut suite = StorageDiskFsSuite::new();
        let files: Vec<(&str, &[u8])> = vec![
            ("readme.txt", b"Hello from vibeOS zipfldr.dll!"),
            ("bin/data.bin", &[0u8, 1, 2, 3, 250, 251, 252, 255]),
            ("empty.txt", b""),
        ];
        let zip_bytes = suite.zipfldr.create_zip_store(&files, "vibeOS archive");

        // Verify PKZIP signatures exist in the generated stream
        assert_eq!(&zip_bytes[0..4], &PKZIP_LOCAL_SIG);
        assert!(zip_bytes.windows(4).any(|w| w == PKZIP_CENTRAL_SIG));
        assert!(zip_bytes.windows(4).any(|w| w == PKZIP_EOCD_SIG));

        let parsed = suite.zipfldr.read_zip(&zip_bytes).expect("read PKZIP");
        assert_eq!(parsed.comment, "vibeOS archive");
        assert_eq!(parsed.entries.len(), 3);
        assert_eq!(parsed.entries[0].name, "readme.txt");
        assert_eq!(parsed.entries[0].data, b"Hello from vibeOS zipfldr.dll!");
        assert_eq!(parsed.entries[1].name, "bin/data.bin");
        assert_eq!(parsed.entries[1].data, &[0u8, 1, 2, 3, 250, 251, 252, 255]);
        assert_eq!(parsed.entries[2].name, "empty.txt");
        assert!(parsed.entries[2].data.is_empty());

        // Flip a payload bit and verify CRC-32 mismatch error
        let mut tampered = zip_bytes.clone();
        let offset = 30 + "readme.txt".len();
        tampered[offset] ^= 0x80;
        assert!(matches!(
            suite.zipfldr.read_zip(&tampered),
            Err(StorageError::ChecksumMismatch { .. })
        ));
    }

    #[test]
    fn test_cabview_mscf_roundtrip() {
        let mut suite = StorageDiskFsSuite::new();
        let cab = suite
            .zipfldr
            .create_cab_store(&[("setup.inf", b"[Version]\r\nSignature=$CHICAGO$\r\n"), ("app.exe", b"MZ\x90\x00")]);
        assert_eq!(&cab[0..4], b"MSCF");

        let parsed = suite.zipfldr.read_cab(&cab).expect("read CAB");
        assert_eq!(parsed.files.len(), 2);
        assert_eq!(parsed.files[0].name, "setup.inf");
        assert_eq!(parsed.files[0].data, b"[Version]\r\nSignature=$CHICAGO$\r\n");
        assert_eq!(parsed.files[1].name, "app.exe");
        assert_eq!(parsed.files[1].data, b"MZ\x90\x00");
    }

    #[test]
    fn test_untfs_ntfs_boot_sector_mft_and_fmifs() {
        let mut suite = StorageDiskFsSuite::new();
        let kind = suite
            .fs_utils
            .format_ex("C:", "NTFS", "SYSTEM", 256 * 1024 * 1024, Some(4096))
            .expect("FormatEx NTFS");
        assert_eq!(kind, FileSystemKind::Ntfs);

        let vol = suite.fs_utils.get_ntfs_volume("C:").expect("NTFS volume");
        assert_eq!(&vol.boot_sector[3..11], b"NTFS    ");
        assert_eq!(&vol.boot_sector[510..512], &[0x55, 0xAA]);
        assert_eq!(vol.info.bytes_per_sector, 512);
        assert_eq!(vol.info.sectors_per_cluster, 8);
        assert_eq!(vol.info.mft_record_size, 1024);
        assert_eq!(&vol.mft_record0[0..4], b"FILE");

        let report = suite
            .fs_utils
            .chkdsk_ntfs(&vol.boot_sector, &vol.mft_record0);
        assert!(report.clean);
        assert_eq!(report.errors_found, 0);

        suite
            .fs_utils
            .enable_volume_compression("C:", true)
            .expect("enable NTFS compression");
        assert!(suite.fs_utils.is_volume_compressed("C:"));
    }

    #[test]
    fn test_ufat_fat32_bpb_and_vdsutil() {
        let mut suite = StorageDiskFsSuite::new();
        let kind = suite
            .fs_utils
            .format_ex("E:", "FAT32", "usbdrive", 512 * 1024 * 1024, None)
            .expect("FormatEx FAT32");
        assert_eq!(kind, FileSystemKind::Fat32);

        let vol = suite.fs_utils.get_fat32_volume("E:").expect("FAT32 volume");
        assert_eq!(&vol.boot_sector[3..11], b"MSDOS5.0");
        assert_eq!(&vol.boot_sector[82..90], b"FAT32   ");
        assert_eq!(vol.info.volume_label, "USBDRIVE");
        assert_eq!(vol.info.root_cluster, 2);
        assert_eq!(vol.info.num_fats, 2);

        let report = suite.fs_utils.chkdsk_fat32(&vol.boot_sector);
        assert!(report.clean);

        let part = suite.fs_utils.vds_register_partition(
            0,
            1024 * 1024,
            512 * 1024 * 1024,
            Some(FileSystemKind::Fat32),
            "USBDRIVE",
        );
        assert_eq!(part.partition_number, 1);
        assert_eq!(suite.fs_utils.vds_list_partitions(0).len(), 1);
    }

    #[test]
    fn test_srclient_restore_points_lifecycle() {
        let mut suite = StorageDiskFsSuite::new();
        let begin = suite.backup.sr_set_restore_point_w(&RestorePointInfo {
            event_type: RestorePointEventType::BeginSystemChange,
            restore_point_type: RestorePointType::ApplicationInstall,
            sequence_number: 0,
            description: "Install VibeApp 1.0".to_string(),
        });
        assert_eq!(begin.n_status, ERROR_SUCCESS);
        assert_eq!(begin.ll_sequence_number, 1);

        let end = suite.backup.sr_set_restore_point_w(&RestorePointInfo {
            event_type: RestorePointEventType::EndSystemChange,
            restore_point_type: RestorePointType::ApplicationInstall,
            sequence_number: begin.ll_sequence_number,
            description: String::new(),
        });
        assert_eq!(end.n_status, ERROR_SUCCESS);
        assert_eq!(suite.backup.list_restore_points().len(), 1);
        assert!(suite.backup.list_restore_points()[0].completed);

        assert_eq!(suite.backup.sr_remove_restore_point(1), ERROR_SUCCESS);
        assert!(suite.backup.list_restore_points().is_empty());
        assert_eq!(suite.backup.sr_remove_restore_point(999), ERROR_FILE_NOT_FOUND);
    }

    #[test]
    fn test_vssapi_and_wbengine_backup_restore() {
        let mut suite = StorageDiskFsSuite::new();
        let mut live_files = BTreeMap::new();
        live_files.insert("C:\\config.ini".to_string(), b"mode=prod".to_vec());
        live_files.insert("C:\\db.dat".to_string(), vec![1, 2, 3, 4]);

        let backup = suite
            .backup
            .start_backup(r"\\backup-srv\daily", "C:", live_files)
            .expect("wbengine backup");
        assert_eq!(backup.total_bytes, 13);
        assert_eq!(suite.backup.list_active_snapshots().len(), 1);

        let restored = suite
            .backup
            .restore_backup(backup.backup_id)
            .expect("wbengine restore");
        assert_eq!(restored.get("C:\\config.ini").map(Vec::as_slice), Some(&b"mode=prod"[..]));
        assert_eq!(restored.get("C:\\db.dat").map(Vec::as_slice), Some(&[1u8, 2, 3, 4][..]));

        suite
            .backup
            .delete_snapshot(&backup.snapshot_id)
            .expect("delete VSS snapshot");
        assert!(suite.backup.get_snapshot(&backup.snapshot_id).is_none());
    }

    #[test]
    fn test_davclnt_url_to_unc_and_back() {
        let mut suite = StorageDiskFsSuite::new();
        let unc_ssl = suite
            .fve_csc_dav
            .dav_get_unc_from_http_path("https://files.example.com/docs/spec.pdf")
            .expect("HTTPS -> UNC");
        assert_eq!(unc_ssl, r"\\files.example.com@SSL\DavWWWRoot\docs\spec.pdf");
        assert_eq!(
            suite
                .fve_csc_dav
                .dav_get_http_from_unc_path(&unc_ssl)
                .expect("UNC -> HTTPS"),
            "https://files.example.com/docs/spec.pdf"
        );

        let unc_ssl_port = suite
            .fve_csc_dav
            .dav_get_unc_from_http_path("https://dav.local:8443/team/notes.txt")
            .expect("HTTPS custom port -> UNC");
        assert_eq!(unc_ssl_port, r"\\dav.local@SSL@8443\DavWWWRoot\team\notes.txt");
        assert_eq!(
            suite
                .fve_csc_dav
                .dav_get_http_from_unc_path(&unc_ssl_port)
                .expect("UNC custom port -> HTTPS"),
            "https://dav.local:8443/team/notes.txt"
        );

        let unc_http = suite
            .fve_csc_dav
            .dav_get_unc_from_http_path("http://intranet:8080/share")
            .expect("HTTP custom port -> UNC");
        assert_eq!(unc_http, r"\\intranet@8080\DavWWWRoot\share");

        let mapped = suite
            .fve_csc_dav
            .dav_add_connection("https://files.example.com/docs", Some("Z:"))
            .expect("DavAddConnection");
        assert_eq!(mapped, r"\\files.example.com@SSL\DavWWWRoot\docs");
        assert_eq!(suite.fve_csc_dav.dav_list_connections().len(), 1);
        suite
            .fve_csc_dav
            .dav_delete_connection(&mapped)
            .expect("DavDeleteConnection");
        assert!(suite.fve_csc_dav.dav_list_connections().is_empty());
    }

    #[test]
    fn test_fveapi_bitlocker_and_cscapi_offline_files() {
        let mut suite = StorageDiskFsSuite::new();

        // BitLocker fveapi.dll
        let initial = suite.fve_csc_dav.fve_get_status("D:");
        assert_eq!(initial.conversion_status, FveConversionStatus::FullyDecrypted);
        suite.fve_csc_dav.fve_enable_encryption(
            "D:",
            FveEncryptionMethod::XtsAes256,
            "REC-1234-5678",
        );
        suite.fve_csc_dav.fve_lock_volume("D:").expect("lock D:");
        assert!(suite.fve_csc_dav.fve_get_status("D:").is_locked);
        assert!(matches!(
            suite.fve_csc_dav.fve_unlock_volume("D:", "WRONG"),
            Err(BackupError::AccessDenied(_))
        ));
        suite
            .fve_csc_dav
            .fve_unlock_volume("D:", "REC-1234-5678")
            .expect("unlock D:");
        assert!(!suite.fve_csc_dav.fve_get_status("D:").is_locked);

        // Offline Files cscapi.dll
        assert_eq!(suite.fve_csc_dav.offline_files_query_status(), (false, false));
        suite.fve_csc_dav.offline_files_enable(true);
        assert_eq!(suite.fve_csc_dav.offline_files_query_status(), (true, true));
        suite
            .fve_csc_dav
            .csc_pin_file(r"\\srv\share\plan.txt", b"v1".to_vec())
            .expect("pin file");
        suite
            .fve_csc_dav
            .csc_write_offline(r"\\srv\share\plan.txt", b"v2".to_vec())
            .expect("edit offline");
        assert_eq!(
            suite.fve_csc_dav.csc_read_cached(r"\\srv\share\plan.txt"),
            Some(&b"v2"[..])
        );
        let synced = suite.fve_csc_dav.csc_sync_all();
        assert_eq!(synced, vec![r"\\srv\share\plan.txt".to_string()]);
        assert!(suite.fve_csc_dav.csc_sync_all().is_empty());
    }

    #[test]
    fn test_efsadu_and_wevtfwd() {
        let mut suite = StorageDiskFsSuite::new();

        // EFS efsadu.dll
        suite.fve_csc_dav.efs_encrypt_file(
            r"C:\Users\vida\secret.txt",
            EfsCertificate {
                thumbprint: "AA11".to_string(),
                user_sid: "S-1-5-21-1001".to_string(),
                display_name: "vida".to_string(),
            },
        );
        suite
            .fve_csc_dav
            .efs_add_user(
                r"C:\Users\vida\secret.txt",
                EfsCertificate {
                    thumbprint: "BB22".to_string(),
                    user_sid: "S-1-5-21-500".to_string(),
                    display_name: "RecoveryAgent".to_string(),
                },
            )
            .expect("add EFS user");
        assert_eq!(
            suite
                .fve_csc_dav
                .efs_query_users(r"C:\Users\vida\secret.txt")
                .len(),
            2
        );
        suite
            .fve_csc_dav
            .efs_remove_user(r"C:\Users\vida\secret.txt", "BB22")
            .expect("remove EFS user");
        assert_eq!(
            suite
                .fve_csc_dav
                .efs_query_users(r"C:\Users\vida\secret.txt")
                .len(),
            1
        );

        // Event Forwarding wevtfwd.dll
        suite.fve_csc_dav.wevt_create_subscription(
            "SecurityCollector",
            "http://siem.local:5985/wsman",
            "Security",
            "*[System[(EventID=4624)]]",
        );
        let delivered = suite.fve_csc_dav.wevt_forward_event(
            "Security",
            4624,
            "Microsoft-Windows-Security-Auditing",
            "An account was successfully logged on.",
        );
        assert_eq!(delivered, 1);
        assert_eq!(suite.fve_csc_dav.wevt_forwarded_events().len(), 1);
        assert!(suite.fve_csc_dav.wevt_disable_subscription("SecurityCollector"));
        assert_eq!(
            suite
                .fve_csc_dav
                .wevt_forward_event("Security", 4625, "Auditing", "Logon failed"),
            0
        );
    }
}
