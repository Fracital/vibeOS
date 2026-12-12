//! Enterprise management subsystems for vibeOS.
//!
//! Zero external crate dependencies, portable across `x86_64` and `wasm32-unknown-unknown`.
//!
//! Modules:
//! - [`gpo_wua`]: Group Policy (`gpedit`/`gpapi.dll`) LSDOU engine + `.pol` (`PReg`)
//!   binary parser/serializer, and Windows Update Agent (`wuauserv`/`wuapi.dll`) with
//!   offline/disabled-by-default vibeOS policy.
//! - [`dism_vss`]: DISM/CBS (`dism.exe`/`cbs`) optional features, packages, and `sfc /scannow`
//!   integrity verifier, plus `vssapi.dll` (`IVssBackupComponents`) Shadow Copy COM.

pub mod dism_vss;
pub mod gpo_wua;

pub use dism_vss::{
    CbsPackage, CbsPackageState, DismCbsEngine, DismError, E_INVALIDARG, FeatureChangeResult,
    FeatureState, OptionalFeature, ProtectedFileRecord, SfcScanReport, SfcViolation,
    VSS_E_BAD_STATE, VSS_E_OBJECT_NOT_FOUND, VSS_E_VOLUME_NOT_SUPPORTED,
    VSS_MS_SOFTWARE_PROVIDER_ID, VssBackupComponents, VssBackupState, VssBackupType, VssComClient,
    VssDeleteResult, VssError, VssSnapshotProperties, VssSnapshotState, VssWriterMetadata,
    VssWriterState, fnv1a_64,
};
pub use gpo_wua::{
    AppliedGpoInfo, EffectiveRegistryValue, GpoLinkFlags, GpoScope, GpoTarget, GroupPolicyEngine,
    GroupPolicyObject, OperationResultCode, PREG_SIGNATURE, PREG_VERSION, PRegEntry, PRegError,
    RP_FORCE, RefreshPolicyResult, RegValueType, SearchResult, UpdateHistoryEntry, UpdateOperation,
    UpdateRecord, UpdateSearcher, UpdateSession, UpdateSeverity, UpdateType, WindowsUpdateAgent,
    WuaError, WuaPolicyMode, parse_preg, serialize_preg,
};

/// Unified enterprise management stack combining GPO, WUA, DISM/CBS, and VSS.
#[derive(Debug, Clone, Default)]
pub struct EnterpriseMgmtStack {
    pub gpo: GroupPolicyEngine,
    pub wua: WindowsUpdateAgent,
    pub dism: DismCbsEngine,
    pub vss: VssComClient,
}

impl EnterpriseMgmtStack {
    pub fn new() -> Self {
        let mut stack = Self {
            gpo: GroupPolicyEngine::new(),
            wua: WindowsUpdateAgent::new(),
            dism: DismCbsEngine::new(),
            vss: VssComClient::new(),
        };
        stack.sync_policies();
        stack
    }

    /// Refreshes Machine Group Policy and applies resulting settings to `wuauserv`.
    pub fn sync_policies(&mut self) -> RefreshPolicyResult {
        let res = self.gpo.refresh_policy_ex(true, RP_FORCE);
        self.wua.apply_gpo(&self.gpo);
        res
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preg_binary_round_trip_and_validation() {
        let entries = vec![
            PRegEntry::dword(
                r"Software\Policies\Microsoft\Windows\WindowsUpdate\AU",
                "NoAutoUpdate",
                1,
            ),
            PRegEntry::qword(r"Software\Policies\VibeOS", "QuotaBytes", 0x0001_0002_0003_0004),
            PRegEntry::sz(
                r"Software\Policies\Microsoft\Windows\System",
                "LegalNoticeText",
                "Authorized vibeOS users only",
            ),
            PRegEntry::expand_sz(r"Software\Policies\VibeOS", "LogDir", r"%SystemRoot%\Logs"),
            PRegEntry::binary(r"Software\Policies\VibeOS", "Blob", vec![0xDE, 0xAD, 0xBE, 0xEF]),
            PRegEntry::delete_value(r"Software\Policies\VibeOS", "Obsolete"),
        ];

        let raw = serialize_preg(&entries);
        assert_eq!(&raw[0..4], &PREG_SIGNATURE);
        assert_eq!(
            u32::from_le_bytes([raw[4], raw[5], raw[6], raw[7]]),
            PREG_VERSION
        );

        let parsed = parse_preg(&raw).expect("valid PReg stream must parse");
        assert_eq!(parsed, entries);
        assert_eq!(parsed[0].as_dword(), Some(1));
        assert_eq!(parsed[1].as_qword(), Some(0x0001_0002_0003_0004));
        assert_eq!(
            parsed[2].as_sz().as_deref(),
            Some("Authorized vibeOS users only")
        );
        assert_eq!(parsed[3].as_sz().as_deref(), Some(r"%SystemRoot%\Logs"));

        assert_eq!(parse_preg(b"BAD!"), Err(PRegError::InvalidHeader));
        let mut bad_ver = raw.clone();
        bad_ver[4..8].copy_from_slice(&2u32.to_le_bytes());
        assert_eq!(parse_preg(&bad_ver), Err(PRegError::UnsupportedVersion(2)));
        assert_eq!(
            parse_preg(&raw[..raw.len() - 2]),
            Err(PRegError::UnexpectedEof)
        );
    }

    #[test]
    fn gpo_lsdou_precedence_block_inheritance_and_enforced() {
        let mut engine = GroupPolicyEngine::new_empty();
        let key = r"Software\Policies\TestApp";

        let ou_root = GpoScope::OrganizationalUnit {
            depth: 0,
            dn: "OU=Engineering,DC=vibe,DC=local".to_string(),
        };
        let ou_child = GpoScope::OrganizationalUnit {
            depth: 1,
            dn: "OU=Workstations,OU=Engineering,DC=vibe,DC=local".to_string(),
        };

        engine.add_gpo(GroupPolicyObject {
            guid: "{11111111-0000-0000-0000-000000000001}".to_string(),
            display_name: "Local Policy".to_string(),
            scope: GpoScope::Local,
            link_order: 1,
            flags: GpoLinkFlags::default(),
            version: 1,
            machine_enabled: true,
            user_enabled: false,
            machine_entries: vec![
                PRegEntry::dword(key, "Mode", 1),
                PRegEntry::dword(key, "LocalOnly", 10),
                PRegEntry::dword(key, "RemovedByChild", 99),
            ],
            user_entries: Vec::new(),
        });

        engine.add_gpo(GroupPolicyObject {
            guid: "{22222222-0000-0000-0000-000000000002}".to_string(),
            display_name: "Domain Default".to_string(),
            scope: GpoScope::Domain,
            link_order: 2,
            flags: GpoLinkFlags::default(),
            version: 1,
            machine_enabled: true,
            user_enabled: false,
            machine_entries: vec![
                PRegEntry::dword(key, "Mode", 2),
                PRegEntry::dword(key, "DomainSetting", 20),
            ],
            user_entries: Vec::new(),
        });

        engine.add_gpo(GroupPolicyObject {
            guid: "{33333333-0000-0000-0000-000000000003}".to_string(),
            display_name: "Domain Enforced Security".to_string(),
            scope: GpoScope::Domain,
            link_order: 1,
            flags: GpoLinkFlags {
                enabled: true,
                enforced: true,
            },
            version: 1,
            machine_enabled: true,
            user_enabled: false,
            machine_entries: vec![PRegEntry::dword(key, "EnforcedLock", 1)],
            user_entries: Vec::new(),
        });

        engine.add_gpo(GroupPolicyObject {
            guid: "{44444444-0000-0000-0000-000000000004}".to_string(),
            display_name: "Engineering OU".to_string(),
            scope: ou_root.clone(),
            link_order: 1,
            flags: GpoLinkFlags::default(),
            version: 1,
            machine_enabled: true,
            user_enabled: false,
            machine_entries: vec![
                PRegEntry::dword(key, "Mode", 3),
                PRegEntry::dword(key, "EnforcedLock", 0),
            ],
            user_entries: Vec::new(),
        });

        engine.add_gpo(GroupPolicyObject {
            guid: "{55555555-0000-0000-0000-000000000005}".to_string(),
            display_name: "Workstations Child OU".to_string(),
            scope: ou_child.clone(),
            link_order: 1,
            flags: GpoLinkFlags::default(),
            version: 1,
            machine_enabled: true,
            user_enabled: false,
            machine_entries: vec![
                PRegEntry::dword(key, "Mode", 4),
                PRegEntry::delete_value(key, "RemovedByChild"),
            ],
            user_entries: Vec::new(),
        });

        // Without BlockInheritance: L -> D -> OU0 -> OU1 -> Domain Enforced.
        let list = engine.get_applied_gpo_list(GpoTarget::Machine);
        assert_eq!(list.len(), 5);
        assert_eq!(list[0].display_name, "Local Policy");
        assert_eq!(list[4].display_name, "Domain Enforced Security");

        let res = engine.refresh_policy_ex(true, RP_FORCE);
        assert_eq!(res.applied_count, 5);
        assert!(res.forced);
        assert_eq!(
            engine
                .rsop_value(GpoTarget::Machine, key, "Mode")
                .and_then(EffectiveRegistryValue::as_dword),
            Some(4)
        );
        // Enforced Domain GPO overrides OU attempt to clear EnforcedLock.
        assert_eq!(
            engine
                .rsop_value(GpoTarget::Machine, key, "EnforcedLock")
                .and_then(EffectiveRegistryValue::as_dword),
            Some(1)
        );
        // **del.RemovedByChild removes Local Policy value.
        assert!(
            engine
                .rsop_value(GpoTarget::Machine, key, "RemovedByChild")
                .is_none()
        );

        // Enable BlockInheritance on child OU: blocks Local, Domain Default, and Engineering OU,
        // while Domain Enforced Security still applies!
        engine.set_block_inheritance(ou_child, true);
        let blocked_list = engine.get_applied_gpo_list(GpoTarget::Machine);
        assert_eq!(blocked_list.len(), 2);
        assert_eq!(blocked_list[0].display_name, "Workstations Child OU");
        assert_eq!(blocked_list[1].display_name, "Domain Enforced Security");

        engine.refresh_policy_ex(true, 0);
        assert!(
            engine
                .rsop_value(GpoTarget::Machine, key, "DomainSetting")
                .is_none()
        );
        assert_eq!(
            engine
                .rsop_value(GpoTarget::Machine, key, "EnforcedLock")
                .and_then(EffectiveRegistryValue::as_dword),
            Some(1)
        );

        // Export and re-import .pol into a GPO.
        let pol_bytes = engine
            .export_pol("{55555555-0000-0000-0000-000000000005}", GpoTarget::Machine)
            .expect("GPO must export .pol");
        let imported = engine
            .import_pol(
                "{55555555-0000-0000-0000-000000000005}",
                GpoTarget::Machine,
                &pol_bytes,
            )
            .expect("exported .pol must re-import");
        assert_eq!(imported, 2);
    }

    #[test]
    fn windows_update_agent_offline_default_and_searcher() {
        let mut agent = WindowsUpdateAgent::new();
        assert_eq!(agent.service_name(), "wuauserv");
        assert_eq!(agent.policy_mode(), WuaPolicyMode::DisabledOffline);
        assert!(!agent.reboot_pending());

        agent.add_catalog_update(UpdateRecord {
            update_id: "u-0002".to_string(),
            kb_article: "KB5035001".to_string(),
            title: "2024-02 Security Update for Windows 11".to_string(),
            description: "Security fixes".to_string(),
            update_type: UpdateType::Software,
            severity: UpdateSeverity::Critical,
            is_installed: false,
            is_hidden: false,
            is_downloaded: false,
            reboot_required: true,
            size_bytes: 512_000_000,
        });
        agent.add_catalog_update(UpdateRecord {
            update_id: "u-0003".to_string(),
            kb_article: "KB5035002".to_string(),
            title: "VirtIO Display Driver Update".to_string(),
            description: "Graphics driver".to_string(),
            update_type: UpdateType::Driver,
            severity: UpdateSeverity::Moderate,
            is_installed: false,
            is_hidden: false,
            is_downloaded: false,
            reboot_required: false,
            size_bytes: 12_000_000,
        });

        // Under default DisabledOffline policy, installing is rejected and online search never stalls.
        assert_eq!(
            agent.install_update("u-0002", "TestClient", 1_706_000_000),
            Err(WuaError::ServiceDisabledOffline)
        );
        let session = agent.create_session("TestClient");
        assert!(!session.online);
        let mut online_searcher = session.create_update_searcher();
        online_searcher.online = true;
        let blocked_res = online_searcher
            .search(&agent, "IsInstalled=0 and Type='Software'")
            .expect("offline search should succeed immediately");
        assert!(blocked_res.updates.is_empty());
        assert!(!blocked_res.warnings.is_empty());

        // Switching to AutoInstallNeverReboot allows searching and installing without triggering reboot.
        agent.set_policy_mode(WuaPolicyMode::AutoInstallNeverReboot);
        let active_session = agent.create_session("vibeOS.Updater");
        let searcher = active_session.create_update_searcher();
        let sw_pending = searcher
            .search(&agent, "IsInstalled=0 and Type='Software'")
            .expect("criteria query should parse");
        assert_eq!(sw_pending.updates.len(), 1);
        assert_eq!(sw_pending.updates[0].kb_article, "KB5035001");

        let code = agent
            .install_update("u-0002", "vibeOS.Updater", 1_706_000_000)
            .expect("install should succeed");
        assert_eq!(code, OperationResultCode::Succeeded);
        assert!(!agent.reboot_pending());

        assert_eq!(searcher.get_total_history_count(&agent), 2);
        let recent = searcher.query_history(&agent, 0, 1);
        assert_eq!(recent[0].update_id, "u-0002");
    }

    #[test]
    fn dism_features_dependencies_packages_and_sfc() {
        let mut dism = DismCbsEngine::new();

        // Required inventory items must exist.
        for name in [
            "NetFx3",
            "NetFx4-AdvSrvs",
            "Microsoft-Windows-Subsystem-Linux",
            "VirtualMachinePlatform",
            "Containers",
        ] {
            assert!(
                dism.get_feature(name).is_some(),
                "expected feature {name} in inventory"
            );
        }
        assert!(dism.get_packages().len() >= 4);

        // Enabling WSL without enable_parents fails because VirtualMachinePlatform is Staged.
        let err = dism
            .enable_feature("Microsoft-Windows-Subsystem-Linux", false)
            .unwrap_err();
        assert_eq!(
            err,
            DismError::MissingParentFeature {
                feature: "Microsoft-Windows-Subsystem-Linux".to_string(),
                parent: "VirtualMachinePlatform".to_string(),
            }
        );

        // Enabling WSL with enable_parents=true enables VirtualMachinePlatform first, then WSL.
        let enabled = dism
            .enable_feature("Microsoft-Windows-Subsystem-Linux", true)
            .expect("enable with parents should succeed");
        assert_eq!(
            enabled.affected_features,
            vec![
                "VirtualMachinePlatform".to_string(),
                "Microsoft-Windows-Subsystem-Linux".to_string(),
            ]
        );
        assert!(enabled.restart_required);
        assert_eq!(
            dism.get_feature("VirtualMachinePlatform").unwrap().state,
            FeatureState::Installed
        );

        // Disabling VirtualMachinePlatform without disable_dependents fails while WSL is enabled.
        let dep_err = dism
            .disable_feature("VirtualMachinePlatform", false)
            .unwrap_err();
        assert!(matches!(
            dep_err,
            DismError::DependentFeaturesEnabled { .. }
        ));

        // Disabling with disable_dependents=true disables both.
        let disabled = dism
            .disable_feature("VirtualMachinePlatform", true)
            .expect("disable with dependents should succeed");
        assert_eq!(disabled.affected_features.len(), 2);
        assert_eq!(
            dism.get_feature("Microsoft-Windows-Subsystem-Linux")
                .unwrap()
                .state,
            FeatureState::Staged
        );

        // sfc /scannow clean -> corrupt -> detect -> repair -> clean.
        let clean = dism.sfc_scannow(false);
        assert!(clean.integrity_clean);
        assert!(clean.violations.is_empty());

        assert!(dism.update_protected_file_bytes(
            r"C:\Windows\System32\ntdll.dll",
            b"corrupted-binary-payload"
        ));
        let verify_only = dism.sfc_scannow(false);
        assert!(!verify_only.integrity_clean);
        assert_eq!(verify_only.violations.len(), 1);
        assert_eq!(verify_only.repaired_count, 0);

        let repaired = dism.sfc_scannow(true);
        assert!(repaired.integrity_clean);
        assert_eq!(repaired.repaired_count, 1);
        assert!(dism.sfc_scannow(false).integrity_clean);
    }

    #[test]
    fn vss_backup_components_full_lifecycle() {
        let mut vss = VssComClient::new();
        assert_eq!(vss.state(), VssBackupState::Uninitialized);
        assert_eq!(
            vss.gather_writer_metadata().unwrap_err().hresult(),
            VSS_E_BAD_STATE
        );

        vss.initialize_for_backup(None).unwrap();
        vss.set_backup_state(true, true, VssBackupType::Full)
            .unwrap();
        let writers = vss.gather_writer_metadata().unwrap();
        assert!(writers.len() >= 4);

        let set_id = vss.start_snapshot_set().unwrap();
        assert_eq!(
            vss.add_to_snapshot_set("invalid-vol", None)
                .unwrap_err()
                .hresult(),
            VSS_E_VOLUME_NOT_SUPPORTED
        );

        let snap_c = vss.add_to_snapshot_set(r"C:\", None).unwrap();
        let snap_d = vss.add_to_snapshot_set(r"D:\", None).unwrap();
        let created = vss.do_snapshot_set().unwrap();
        assert_eq!(created, vec![snap_c.clone(), snap_d.clone()]);

        let props = vss.get_snapshot_properties(&snap_c).unwrap();
        assert_eq!(props.snapshot_set_id, set_id);
        assert_eq!(props.snapshots_count, 2);
        assert_eq!(props.original_volume_name, r"C:\");
        assert_eq!(props.status, VssSnapshotState::Created);
        assert!(
            props
                .snapshot_device_object
                .starts_with(r"\\?\GLOBALROOT\Device\HarddiskVolumeShadowCopy")
        );

        // Delete entire snapshot set.
        let del = vss.delete_snapshots(&set_id, true).unwrap();
        assert_eq!(del.deleted_snapshots, 2);
        assert!(vss.list_snapshots().is_empty());
        assert_eq!(
            vss.get_snapshot_properties(&snap_c).unwrap_err().hresult(),
            VSS_E_OBJECT_NOT_FOUND
        );
    }

    #[test]
    fn enterprise_stack_syncs_gpo_to_wua() {
        let mut stack = EnterpriseMgmtStack::new();
        assert_eq!(stack.wua.policy_mode(), WuaPolicyMode::DisabledOffline);

        // Domain GPO enables updates without auto-reboot.
        let au_key = r"Software\Policies\Microsoft\Windows\WindowsUpdate\AU";
        stack.gpo.add_gpo(GroupPolicyObject {
            guid: "{99999999-0000-0000-0000-000000000009}".to_string(),
            display_name: "Domain WUA Policy".to_string(),
            scope: GpoScope::Domain,
            link_order: 1,
            flags: GpoLinkFlags::default(),
            version: 1,
            machine_enabled: true,
            user_enabled: false,
            machine_entries: vec![
                PRegEntry::dword(au_key, "NoAutoUpdate", 0),
                PRegEntry::dword(au_key, "NoAutoRebootWithLoggedOnUsers", 1),
            ],
            user_entries: Vec::new(),
        });

        let refresh = stack.sync_policies();
        assert_eq!(refresh.applied_count, 2);
        assert_eq!(
            stack.wua.policy_mode(),
            WuaPolicyMode::AutoInstallNeverReboot
        );
    }
}
