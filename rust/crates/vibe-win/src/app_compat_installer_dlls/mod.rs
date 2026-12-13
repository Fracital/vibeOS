#![forbid(unsafe_code)]

//! Wave 148: Zero-dependency safe Rust implementation of 14 Installer, MSI,
//! Trust, Servicing, and Activation Windows binaries:
//! `msi.dll`, `msihnd.dll`, `msiexec.exe`, `sfc.dll`, `sfc_os.dll`,
//! `wintrust.dll`, `softpub.dll`, `cryptui.dll`, `appraiser.dll`,
//! `dismapi.dll`, `wuapi.dll`, `wuauserv.dll`, `sppc.dll`, and `sppcext.dll`.

pub mod licensing_spp;
pub mod msi_installer;
pub mod servicing_update;
pub mod sfc_wrp;
pub mod trust_cryptui;

pub use licensing_spp::{
    ActivationChannel, ActivationRequest, ActivationResult, KmsClientConfig, LicenseToken,
    SL_E_INVALID_ARG, SL_E_INVALID_HANDLE, SL_E_KMS_SERVER_NOT_CONFIGURED, SL_E_PKEY_INVALID_KEY,
    SL_E_PRODUCT_SKU_NOT_INSTALLED, SL_E_VALUE_NOT_FOUND, SL_S_OK, SlGenuineState,
    SlLicensingStatus, SlStatusInfo, SppcExtState, SppcState, WINDOWS_APP_SLID,
    WINDOWS_PRO_SKU_SLID,
};
pub use msi_installer::{
    CustomActionEntry, CustomActionOutcome, CustomActionType, ERROR_BAD_QUERY_SYNTAX,
    ERROR_FUNCTION_FAILED, ERROR_INSTALL_FAILURE, ERROR_INSTALL_USEREXIT,
    ERROR_INVALID_COMMAND_LINE, ERROR_INVALID_HANDLE, ERROR_INVALID_PARAMETER, ERROR_MORE_DATA,
    ERROR_NO_MORE_ITEMS, ERROR_SUCCESS, ERROR_SUCCESS_REBOOT_REQUIRED, ERROR_UNKNOWN_PRODUCT,
    InstallMessageKind, InstallProgressEvent, InstallState, MSIDBOPEN_CREATE,
    MSIDBOPEN_CREATEDIRECT, MSIDBOPEN_DIRECT, MSIDBOPEN_READONLY, MSIDBOPEN_TRANSACT, MsiDatabase,
    MsiExecAction, MsiExecCommand, MsiExecRestartMode, MsiExecResult, MsiExecUiMode,
    MsiHandlerState, MsiPackage, MsiProductRecord, MsiState, ProgressUiLevel, RollbackEntry,
    RollbackOp, execute_msiexec, parse_msiexec_args, parse_property_assignments,
};
pub use servicing_update::{
    AppCompatEntry, AppraiserScanReport, AppraiserState, CompatSeverity,
    DISMAPI_E_DISMAPI_NOT_INITIALIZED, DISMAPI_E_INVALID_SESSION_HANDLE,
    DISMAPI_E_OPEN_SESSION_HANDLES, DISMAPI_E_UNKNOWN_FEATURE, DISMAPI_E_UNKNOWN_PACKAGE,
    DismApiState, DismFeatureInfo, DismFeatureState, DismLogLevel, DismPackageInfo, DismSession,
    DownloadResult, ERROR_SUCCESS_REBOOT_REQUIRED_HR, HardwareCheckResult, HardwareProfile,
    InstallationResult, OperationResultCode, S_OK, SearchResult, TelemetryMarker, UpdateKind,
    UpdateRecord, UpdateSession, WU_E_INVALID_CRITERIA, WU_E_NOT_INITIALIZED, WuApiState,
    WuDeferralPolicy, WuItemState, WuQueueItem, WuServicePhase, WuauServState,
};
pub use sfc_wrp::{
    HKEY_CLASSES_ROOT, HKEY_CURRENT_CONFIG, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, HKEY_USERS,
    ProtectedFileData, ProtectedFileEntry, ProtectedKeyEntry, SfcState, WrpFileIntegrityResult,
    WrpRepairItem, WrpRepairStatus, WrpScanSummary, WrpState, WrpVerificationStatus, sha256_bytes,
    sha256_hex,
};
pub use trust_cryptui::{
    AuthenticodeSignature, CERT_E_EXPIRED, CERT_E_REVOKED, CERT_E_UNTRUSTEDROOT, CatAdminContext,
    CatalogEntry, CryptProviderData, CryptProviderSigner, CryptUiCertRecord, CryptUiContextType,
    CryptUiDialogRecord, CryptUiSignInfo, CryptUiSignResult, CryptUiState, DRIVER_ACTION_SUBSYSTEM,
    DRIVER_ACTION_VERIFY, HTTPSPROV_ACTION, HeadlessUiPolicy, SoftpubProvData, SoftpubState,
    TRUST_E_ACTION_UNKNOWN, TRUST_E_BAD_DIGEST, TRUST_E_EXPLICIT_DISTRUST, TRUST_E_NOSIGNATURE,
    TRUST_E_PROVIDER_UNKNOWN, TRUST_E_SUBJECT_FORM_UNKNOWN, TRUST_E_SUBJECT_NOT_TRUSTED,
    TRUST_S_OK, WINTRUST_ACTION_GENERIC_CERT_VERIFY, WINTRUST_ACTION_GENERIC_VERIFY_V2,
    WinTrustData, WinTrustFileInfo, WinTrustState, WtdRevocationChecks, WtdStateAction,
    WtdUiChoice, WtdUnionChoice,
};

pub const COVERED_DLLS: [&str; 14] = [
    "msi.dll",
    "msihnd.dll",
    "msiexec.exe",
    "sfc.dll",
    "sfc_os.dll",
    "wintrust.dll",
    "softpub.dll",
    "cryptui.dll",
    "appraiser.dll",
    "dismapi.dll",
    "wuapi.dll",
    "wuauserv.dll",
    "sppc.dll",
    "sppcext.dll",
];

/// Unified facade owning all 14 Installer, MSI, Trust, Servicing, and
/// Activation Windows binary subsystems.
#[derive(Debug, Clone)]
pub struct AppCompatInstallerSuite {
    pub msi: MsiState,
    pub msihnd: MsiHandlerState,
    pub sfc: SfcState,
    pub sfc_os: WrpState,
    pub wintrust: WinTrustState,
    pub softpub: SoftpubState,
    pub cryptui: CryptUiState,
    pub appraiser: AppraiserState,
    pub dismapi: DismApiState,
    pub wuapi: WuApiState,
    pub wuauserv: WuauServState,
    pub sppc: SppcState,
    pub sppcext: SppcExtState,
}

impl Default for AppCompatInstallerSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl AppCompatInstallerSuite {
    pub fn new() -> Self {
        let sfc = SfcState::new();
        let sfc_os = WrpState::new(&sfc);
        Self {
            msi: MsiState::new(),
            msihnd: MsiHandlerState::new(),
            sfc,
            sfc_os,
            wintrust: WinTrustState::new(),
            softpub: SoftpubState::new(),
            cryptui: CryptUiState::new(),
            appraiser: AppraiserState::new(),
            dismapi: DismApiState::new(),
            wuapi: WuApiState::new(),
            wuauserv: WuauServState::new(),
            sppc: SppcState::new(),
            sppcext: SppcExtState::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        &COVERED_DLLS
    }

    /// Runs `msiexec.exe` against the suite's `msi.dll` and `msihnd.dll`.
    pub fn run_msiexec(&mut self, args: &[&str]) -> MsiExecResult {
        execute_msiexec(args, &mut self.msi, &mut self.msihnd)
    }

    /// Signs a file with `cryptui.dll`, registers it in `wintrust.dll`, and
    /// verifies it through `softpub.dll`.
    pub fn sign_and_verify_binary(&mut self, file_path: &str, bytes: &[u8]) -> i32 {
        let sign_info = CryptUiSignInfo {
            file_path: file_path.to_string(),
            file_bytes: bytes.to_vec(),
            signer_cert_thumbprint: None,
            timestamp_url: Some("http://timestamp.vibeos.local".to_string()),
            no_ui: true,
        };
        let sign_res = self
            .cryptui
            .crypt_ui_wiz_digital_sign(&sign_info, Some(&mut self.wintrust));
        if !sign_res.succeeded {
            return sign_res.hresult;
        }
        let session = match self.softpub.softpub_initialize(file_path) {
            Ok(id) => id,
            Err(e) => return e,
        };
        let load_rc = self
            .softpub
            .softpub_load_signature(session, &self.wintrust, None);
        if load_rc != TRUST_S_OK {
            let _ = self.softpub.softpub_cleanup(session);
            return load_rc;
        }
        let check_rc = self
            .softpub
            .softpub_check_cert(session, &self.wintrust, Some(bytes));
        let _ = self.softpub.softpub_cleanup(session);
        check_rc
    }

    /// Activates a SKU via `sppcext.dll` and synchronizes licensing status with `sppc.dll`.
    pub fn activate_product(&mut self, req: &ActivationRequest) -> ActivationResult {
        self.sppcext.sl_activate_product(req, Some(&mut self.sppc))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covered_dlls_lists_all_14_binaries() {
        assert_eq!(AppCompatInstallerSuite::covered_dlls().len(), 14);
        assert!(COVERED_DLLS.contains(&"msi.dll"));
        assert!(COVERED_DLLS.contains(&"msihnd.dll"));
        assert!(COVERED_DLLS.contains(&"msiexec.exe"));
        assert!(COVERED_DLLS.contains(&"sfc.dll"));
        assert!(COVERED_DLLS.contains(&"sfc_os.dll"));
        assert!(COVERED_DLLS.contains(&"wintrust.dll"));
        assert!(COVERED_DLLS.contains(&"softpub.dll"));
        assert!(COVERED_DLLS.contains(&"cryptui.dll"));
        assert!(COVERED_DLLS.contains(&"appraiser.dll"));
        assert!(COVERED_DLLS.contains(&"dismapi.dll"));
        assert!(COVERED_DLLS.contains(&"wuapi.dll"));
        assert!(COVERED_DLLS.contains(&"wuauserv.dll"));
        assert!(COVERED_DLLS.contains(&"sppc.dll"));
        assert!(COVERED_DLLS.contains(&"sppcext.dll"));
    }

    #[test]
    fn msi_database_package_install_enum_and_properties() {
        let mut msi = MsiState::new();
        let db_h = msi
            .msi_open_database_w(r"C:\Temp\Widget.msi", MSIDBOPEN_CREATE)
            .expect("open db");
        assert_eq!(
            msi.msi_set_property_w(db_h, "ProductName", Some("Widget Pro")),
            ERROR_SUCCESS
        );
        assert_eq!(
            msi.msi_get_property_w(db_h, "ProductName").unwrap(),
            "Widget Pro"
        );
        assert_eq!(msi.msi_close_handle(db_h), ERROR_SUCCESS);
        assert_eq!(msi.msi_close_handle(db_h), ERROR_INVALID_HANDLE);

        let pkg_h = msi
            .msi_open_package_w(r"C:\Temp\Widget.msi", false)
            .expect("open package");
        assert_eq!(
            msi.msi_set_property_w(pkg_h, "INSTALLDIR", Some(r"C:\Program Files\Widget")),
            ERROR_SUCCESS
        );
        assert_eq!(
            msi.msi_get_property_w(pkg_h, "INSTALLDIR").unwrap(),
            r"C:\Program Files\Widget"
        );
        let code = msi.msi_get_property_w(pkg_h, "ProductCode").unwrap();
        assert_eq!(msi.msi_close_handle(pkg_h), ERROR_SUCCESS);

        assert_eq!(
            msi.msi_query_product_state_w(&code),
            InstallState::Unknown
        );
        assert_eq!(
            msi.msi_install_product_w(
                r"C:\Temp\Widget.msi",
                r#"INSTALLDIR="C:\Program Files\Widget" ALLUSERS=1"#
            ),
            ERROR_SUCCESS
        );
        assert_eq!(
            msi.msi_query_product_state_w(&code),
            InstallState::Default
        );
        assert_eq!(msi.msi_enum_products_w(0).unwrap(), code);
        assert_eq!(msi.msi_enum_products_w(1), Err(ERROR_NO_MORE_ITEMS));
    }

    #[test]
    fn msihnd_custom_actions_progress_and_lifo_rollback() {
        let mut msi = MsiState::new();
        let mut handler = MsiHandlerState::new();
        let pkg_h = msi
            .msi_open_package_w(r"C:\Install\App.msi", false)
            .unwrap();

        handler.register_custom_action(CustomActionEntry {
            name: "SetTargetDir".to_string(),
            action_type: CustomActionType::PropertySet,
            source: "TARGETDIR".to_string(),
            target: r"C:\Apps\Demo".to_string(),
            deferred: false,
            ignore_return: false,
        });
        handler.register_custom_action(CustomActionEntry {
            name: "AbortCheck".to_string(),
            action_type: CustomActionType::ErrorAbort,
            source: String::new(),
            target: "Prerequisite missing".to_string(),
            deferred: false,
            ignore_return: false,
        });

        let ok = handler.dispatch_custom_action("SetTargetDir", Some((&mut msi, pkg_h)));
        assert_eq!(ok.exit_code, ERROR_SUCCESS);
        assert_eq!(
            msi.msi_get_property_w(pkg_h, "TARGETDIR").unwrap(),
            r"C:\Apps\Demo"
        );

        let fail = handler.dispatch_custom_action("AbortCheck", Some((&mut msi, pkg_h)));
        assert_eq!(fail.exit_code, ERROR_INSTALL_FAILURE);

        handler.begin_transaction();
        handler.record_rollback_op(RollbackOp::CreateFile {
            path: r"C:\Apps\Demo\a.dll".to_string(),
        });
        handler.record_rollback_op(RollbackOp::RegisterService {
            service_name: "DemoSvc".to_string(),
        });
        assert_eq!(handler.pending_rollback_count(), 2);

        let undone = handler.execute_rollback();
        assert_eq!(undone.len(), 2);
        assert!(matches!(undone[0], RollbackOp::RegisterService { .. }));
        assert!(matches!(undone[1], RollbackOp::CreateFile { .. }));
        assert!(!handler.is_transaction_active());
        assert!(!handler.progress_events().is_empty());
    }

    #[test]
    fn msiexec_cli_parser_and_exit_codes() {
        let mut suite = AppCompatInstallerSuite::new();

        let parsed = parse_msiexec_args(&[
            "/i",
            r"C:\Setup\Tool.msi",
            "/qn",
            "/norestart",
            "ALLUSERS=1",
            r#"INSTALLDIR="C:\Tools\My Tool""#,
        ])
        .expect("parse msiexec");
        assert_eq!(parsed.action, MsiExecAction::Install);
        assert_eq!(parsed.ui_mode, MsiExecUiMode::Quiet);
        assert_eq!(parsed.restart_mode, MsiExecRestartMode::NoRestart);
        assert_eq!(parsed.properties.get("ALLUSERS").map(|s| s.as_str()), Some("1"));
        assert_eq!(
            parsed.properties.get("INSTALLDIR").map(|s| s.as_str()),
            Some(r"C:\Tools\My Tool")
        );

        // Normal install -> 0
        let res_ok = suite.run_msiexec(&[
            "/i",
            r"C:\Setup\Tool.msi",
            "/passive",
            "/norestart",
            "ProductCode={AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}",
        ]);
        assert_eq!(res_ok.exit_code, ERROR_SUCCESS);
        assert_eq!(
            suite
                .msi
                .msi_query_product_state_w("{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}"),
            InstallState::Default
        );

        // User exit -> 1602
        let res_cancel = suite.run_msiexec(&[
            "/i",
            r"C:\Setup\Cancel.msi",
            "/qn",
            "SIMULATE_USEREXIT=1",
        ]);
        assert_eq!(res_cancel.exit_code, ERROR_INSTALL_USEREXIT);

        // Fatal install failure -> 1603
        let res_fail = suite.run_msiexec(&[
            "/i",
            r"C:\Setup\Broken.msi",
            "/qn",
            "SIMULATE_FAILURE=1",
        ]);
        assert_eq!(res_fail.exit_code, ERROR_INSTALL_FAILURE);

        // Reboot required -> 3010
        let res_reboot = suite.run_msiexec(&[
            "/i",
            r"C:\Setup\KernelDriver.msi",
            "/qn",
            "REBOOT_REQUIRED=1",
        ]);
        assert_eq!(res_reboot.exit_code, ERROR_SUCCESS_REBOOT_REQUIRED);
        assert!(res_reboot.reboot_required);

        // Uninstall -> 0 and Absent state
        let res_uninst = suite.run_msiexec(&[
            "/x",
            "{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}",
            "/qn",
        ]);
        assert_eq!(res_uninst.exit_code, ERROR_SUCCESS);
        assert_eq!(
            suite
                .msi
                .msi_query_product_state_w("{AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE}"),
            InstallState::Absent
        );
    }

    #[test]
    fn sfc_and_sfc_os_wrp_verification_and_repair() {
        // Verify SHA-256 test vector ("abc").
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );

        let mut suite = AppCompatInstallerSuite::new();
        assert!(suite.sfc.sfc_is_file_protected(r"C:\Windows\System32\kernel32.dll"));
        assert!(suite.sfc.sfc_is_file_protected(r"c:/windows/system32/NTOSKRNL.EXE"));
        assert!(!suite.sfc.sfc_is_file_protected(r"C:\Users\vida\notes.txt"));

        assert!(suite.sfc.sfc_is_key_protected(
            HKEY_LOCAL_MACHINE,
            r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList"
        ));
        assert!(!suite.sfc.sfc_is_key_protected(HKEY_CURRENT_USER, r"Software\MyApp"));

        let mut count = 0u32;
        let mut cursor = 0u32;
        while let Some(pf) = suite.sfc.sfc_get_next_protected_file(cursor) {
            assert!(!pf.file_name.is_empty());
            cursor = pf.file_number;
            count += 1;
        }
        assert!(count >= 14);

        // Corrupt one file and delete another, then scan and repair via WRP.
        suite
            .sfc_os
            .set_live_file_bytes(r"C:\Windows\System32\cmd.exe", b"tampered".to_vec());
        suite
            .sfc_os
            .remove_live_file(r"C:\Windows\System32\ntdll.dll");

        let summary = suite.sfc_os.scan_all_protected(&suite.sfc, true);
        assert_eq!(summary.corrupted_count, 1);
        assert_eq!(summary.missing_count, 1);
        assert_eq!(summary.queued_for_repair, 2);

        let repaired = suite.sfc_os.process_repair_queue();
        assert_eq!(repaired.len(), 2);
        assert!(repaired.iter().all(|r| r.status == WrpRepairStatus::Repaired));

        let post = suite.sfc_os.scan_all_protected(&suite.sfc, false);
        assert_eq!(post.corrupted_count, 0);
        assert_eq!(post.missing_count, 0);
        assert_eq!(post.intact_count, post.total_checked);
    }

    #[test]
    fn wintrust_softpub_and_cryptui_end_to_end() {
        let mut suite = AppCompatInstallerSuite::new();

        // Headless CryptUI view & cert selection.
        assert!(suite.cryptui.crypt_ui_dlg_view_context(
            CryptUiContextType::Certificate,
            "CN=vibeOS Code Signing",
            Some("View Cert")
        ));
        let cert = suite
            .cryptui
            .crypt_ui_dlg_select_certificate_from_store(Some("Pick Signer"), true)
            .expect("select cert");
        assert!(cert.valid_for_code_signing);

        // Sign a binary via CryptUIWizDigitalSign and verify through Softpub.
        let payload = b"MZ-signed-vibeos-executable";
        let rc = suite.sign_and_verify_binary(r"C:\Program Files\App\app.exe", payload);
        assert_eq!(rc, TRUST_S_OK);

        // Verify via WinVerifyTrustEx + WTHelperProvDataFromStateData.
        let mut wtd = WinTrustData::for_file(r"C:\Program Files\App\app.exe", WtdStateAction::Verify);
        wtd.file_info.as_mut().unwrap().file_bytes = Some(payload.to_vec());
        assert_eq!(
            suite
                .wintrust
                .win_verify_trust_ex(WINTRUST_ACTION_GENERIC_VERIFY_V2, &mut wtd),
            TRUST_S_OK
        );
        let prov = suite
            .wintrust
            .wt_helper_prov_data_from_state_data(wtd.state_data_handle)
            .expect("provider data");
        assert_eq!(prov.signers.len(), 1);
        assert!(prov.signers[0].trusted_root);

        // Close state data handle.
        wtd.state_action = WtdStateAction::Close;
        assert_eq!(
            suite
                .wintrust
                .win_verify_trust(WINTRUST_ACTION_GENERIC_VERIFY_V2, &mut wtd),
            TRUST_S_OK
        );
        assert!(suite
            .wintrust
            .wt_helper_prov_data_from_state_data(wtd.state_data_handle)
            .is_none());

        // Tampered bytes must fail with TRUST_E_BAD_DIGEST.
        let mut bad_wtd =
            WinTrustData::for_file(r"C:\Program Files\App\app.exe", WtdStateAction::Ignore);
        bad_wtd.file_info.as_mut().unwrap().file_bytes = Some(b"MZ-tampered".to_vec());
        assert_eq!(
            suite
                .wintrust
                .win_verify_trust(WINTRUST_ACTION_GENERIC_VERIFY_V2, &mut bad_wtd),
            TRUST_E_BAD_DIGEST
        );

        // Catalog admin context2 hashing and catalog lookup.
        let cat_h = suite
            .wintrust
            .crypt_cat_admin_acquire_context2(None, "SHA256", 0)
            .expect("cat ctx");
        let driver_bytes = b"sys-driver-image";
        let driver_hash = suite
            .wintrust
            .crypt_cat_admin_calc_hash(cat_h, driver_bytes)
            .unwrap();
        suite.wintrust.register_catalog_entry(CatalogEntry {
            catalog_path: r"C:\Windows\System32\CatRoot\vibe.cat".to_string(),
            file_hash: driver_hash.clone(),
            signer_subject: "CN=Microsoft Windows Hardware Compatibility Publisher".to_string(),
            signer_issuer: "Microsoft Windows Production PCA 2011".to_string(),
            thumbprint: "DEADBEEF00112233445566778899AABBCCDDEEFF".to_string(),
        });
        assert!(suite
            .wintrust
            .crypt_cat_admin_enum_catalog_from_hash(cat_h, &driver_hash)
            .is_some());
        assert!(suite.wintrust.crypt_cat_admin_release_context(cat_h));

        // Headless AutoCancel mode returns non-blocking cancel.
        suite.cryptui.policy = HeadlessUiPolicy::AutoCancel;
        assert!(!suite.cryptui.crypt_ui_dlg_view_context(
            CryptUiContextType::Certificate,
            "CN=Test",
            None
        ));
        assert!(suite
            .cryptui
            .crypt_ui_dlg_select_certificate_from_store(None, false)
            .is_none());
    }

    #[test]
    fn appraiser_dismapi_wuapi_and_wuauserv_workflows() {
        let mut suite = AppCompatInstallerSuite::new();

        // 1. appraiser.dll: default hardware is upgrade-eligible, then test hard block.
        let green = suite.appraiser.run_compatibility_scan();
        assert!(green.upgrade_eligible);
        assert_eq!(suite.appraiser.telemetry_marker("UpgEx"), Some("Green"));
        assert_eq!(suite.appraiser.telemetry_marker("GStatus"), Some("2"));

        suite.appraiser.register_app(AppCompatEntry {
            app_name: "LegacyAntiCheat".to_string(),
            version: "1.0".to_string(),
            severity: CompatSeverity::HardBlock,
            reason: "Incompatible kernel driver".to_string(),
        });
        let red = suite.appraiser.run_compatibility_scan();
        assert!(!red.upgrade_eligible);
        assert_eq!(suite.appraiser.telemetry_marker("UpgEx"), Some("Red"));
        assert_eq!(
            suite.appraiser.telemetry_marker("DT_ANY_FMC_BlockingApplication"),
            Some("TRUE")
        );

        // 2. dismapi.dll: initialize, open session, get features/packages, enable, close, shutdown.
        assert_eq!(
            suite.dismapi.dism_open_session("DISM_ONLINE_IMAGE", None, None),
            Err(DISMAPI_E_DISMAPI_NOT_INITIALIZED)
        );
        assert_eq!(
            suite
                .dismapi
                .dism_initialize(DismLogLevel::ErrorsWarnings, Some(r"C:\Windows\Logs\DISM\dism.log")),
            S_OK
        );
        let sess = suite
            .dismapi
            .dism_open_session("DISM_ONLINE_IMAGE", None, None)
            .unwrap();
        let features = suite.dismapi.dism_get_features(sess).unwrap();
        assert!(features.iter().any(|f| f.feature_name == "NetFx3"));
        assert_eq!(suite.dismapi.dism_enable_feature(sess, "NetFx3", true), S_OK);
        assert_eq!(
            suite
                .dismapi
                .dism_enable_feature(sess, "Microsoft-Windows-Subsystem-Linux", true),
            ERROR_SUCCESS_REBOOT_REQUIRED_HR
        );
        let pkgs = suite.dismapi.dism_get_packages(sess).unwrap();
        assert!(!pkgs.is_empty());
        assert_eq!(suite.dismapi.dism_shutdown(), DISMAPI_E_OPEN_SESSION_HANDLES);
        assert_eq!(suite.dismapi.dism_close_session(sess), S_OK);
        assert_eq!(suite.dismapi.dism_shutdown(), S_OK);

        // 3. wuapi.dll: session, search, download, install.
        let wu_sess = suite.wuapi.create_update_session("vibeOS-Updater");
        let search = suite
            .wuapi
            .update_searcher_search(
                wu_sess.session_id,
                "IsInstalled=0 and Type='Software' and IsHidden=0",
            )
            .unwrap();
        assert_eq!(search.updates.len(), 2);
        let ids: Vec<&str> = search.updates.iter().map(|u| u.update_id.as_str()).collect();
        let dl = suite
            .wuapi
            .update_downloader_download(wu_sess.session_id, &ids)
            .unwrap();
        assert_eq!(dl.result_code, OperationResultCode::Succeeded);
        let inst = suite
            .wuapi
            .update_installer_install(wu_sess.session_id, &ids)
            .unwrap();
        assert_eq!(inst.result_code, OperationResultCode::Succeeded);
        assert!(inst.reboot_required);

        // 4. wuauserv.dll: state machine with pause and deferral policy.
        let mut wuauserv = WuauServState::new();
        let fresh_wuapi = WuApiState::new();
        assert_eq!(wuauserv.phase(), WuServicePhase::Stopped);
        assert_eq!(wuauserv.start_service(), WuServicePhase::Idle);

        wuauserv.pause_updates(2_000_000);
        assert_eq!(wuauserv.trigger_scan(&fresh_wuapi, 1_500_000).unwrap(), 0);
        assert_eq!(wuauserv.phase(), WuServicePhase::Paused);

        wuauserv.resume_updates();
        let queued = wuauserv.trigger_scan(&fresh_wuapi, 2_500_000).unwrap();
        assert_eq!(queued, 2);
        assert_eq!(wuauserv.phase(), WuServicePhase::Downloading);
        assert_eq!(wuauserv.step(2_500_001), WuServicePhase::Installing);
        assert_eq!(wuauserv.step(2_500_002), WuServicePhase::PendingReboot);
        assert_eq!(wuauserv.completed_items().len(), 2);
        wuauserv.complete_reboot();
        assert_eq!(wuauserv.phase(), WuServicePhase::Idle);
    }

    #[test]
    fn sppc_and_sppcext_genuine_licensing_and_activation() {
        let mut suite = AppCompatInstallerSuite::new();

        let hslc = suite.sppc.sl_open().expect("SLOpen");
        let statuses = suite
            .sppc
            .sl_get_licensing_status_information(
                hslc,
                Some(WINDOWS_APP_SLID),
                Some(WINDOWS_PRO_SKU_SLID),
            )
            .expect("SLGetLicensingStatusInformation");
        assert_eq!(statuses.len(), 1);
        assert_eq!(statuses[0].status, SlLicensingStatus::Licensed);
        assert_eq!(
            suite
                .sppc
                .sl_get_windows_information_dword("Security-SPP-GenuineLocalStatus")
                .unwrap(),
            1
        );
        assert_eq!(
            suite
                .sppc
                .sl_get_windows_information_dword("Kernel-ProductInfo")
                .unwrap(),
            0x30
        );
        assert_eq!(
            suite.sppc.sl_is_genuine_local(WINDOWS_APP_SLID).unwrap(),
            SlGenuineState::IsGenuine
        );

        // KMS activation fails without configured KMS host, then succeeds after configuration.
        let kms_req = ActivationRequest {
            sku_id: "11111111-aaaa-bbbb-cccc-222222222222".to_string(),
            channel: ActivationChannel::Kms,
            product_key: None,
            now_utc: 1_750_000_000,
        };
        let fail_kms = suite.activate_product(&kms_req);
        assert!(!fail_kms.activated);
        assert_eq!(fail_kms.hresult, SL_E_KMS_SERVER_NOT_CONFIGURED);

        suite.sppcext.configure_kms("kms.vibeos.internal", 1688);
        let ok_kms = suite.activate_product(&kms_req);
        assert!(ok_kms.activated);
        assert_eq!(ok_kms.hresult, SL_S_OK);
        assert!(ok_kms.token.as_ref().unwrap().expires_utc.is_some());

        // MAK activation validates 5x5 key format and caches token.
        let mak_req = ActivationRequest {
            sku_id: WINDOWS_PRO_SKU_SLID.to_string(),
            channel: ActivationChannel::Mak,
            product_key: Some("W269N-WFGWX-YVC9B-4J6C9-T83GX".to_string()),
            now_utc: 1_750_000_100,
        };
        let ok_mak = suite.activate_product(&mak_req);
        assert!(ok_mak.activated);
        assert_eq!(
            suite
                .sppcext
                .get_token(WINDOWS_PRO_SKU_SLID)
                .unwrap()
                .partial_product_key,
            "T83GX"
        );
        assert_eq!(suite.sppc.sl_close(hslc), SL_S_OK);
    }
}
