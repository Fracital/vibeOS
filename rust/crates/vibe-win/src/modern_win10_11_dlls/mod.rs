#![forbid(unsafe_code)]

pub mod appcompat_policy_licensing;
pub mod winrt_appcore_storage;

pub use appcompat_policy_licensing::*;
pub use winrt_appcore_storage::*;

/// All 19 modern Windows 7 / 8.1 / 10 / 11 runtime, UI, storage, appcompat,
/// licensing, and policy DLLs covered by this subsystem.
pub const SUPPORTED_MODERN_WIN10_11_DLLS: &[&str] = &[
    "twinapi.dll",
    "twinapi.appcore.dll",
    "windows.storage.dll",
    "coremessaging.dll",
    "coreuicomponents.dll",
    "wintypes.dll",
    "rometadata.dll",
    "apphelp.dll",
    "profapi.dll",
    "devobj.dll",
    "winsta.dll",
    "umpdc.dll",
    "slc.dll",
    "sppc.dll",
    "policymanager.dll",
    "textinputframework.dll",
    "inputhost.dll",
    "windows.ui.dll",
    "windows.ui.xaml.dll",
];

#[derive(Debug, Clone)]
pub struct ModernWin1011Runtime {
    pub wintypes: WinTypesRoMeta,
    pub core_ui: TwinApiCoreUi,
    pub storage: WindowsStorageRuntime,
    pub apphelp: AppHelpShimEngine,
    pub sys_services: ModernSysServicesDlls,
}

impl Default for ModernWin1011Runtime {
    fn default() -> Self {
        Self::new()
    }
}

impl ModernWin1011Runtime {
    pub fn new() -> Self {
        Self {
            wintypes: WinTypesRoMeta::new(),
            core_ui: TwinApiCoreUi::new(),
            storage: WindowsStorageRuntime::default(),
            apphelp: AppHelpShimEngine::new(),
            sys_services: ModernSysServicesDlls::new(),
        }
    }

    pub fn supported_dlls() -> &'static [&'static str] {
        SUPPORTED_MODERN_WIN10_11_DLLS
    }

    pub fn is_dll_supported(dll_name: &str) -> bool {
        let lower = dll_name.trim().to_ascii_lowercase();
        let with_ext = if lower.ends_with(".dll") {
            lower
        } else {
            format!("{}.dll", lower)
        };
        SUPPORTED_MODERN_WIN10_11_DLLS.contains(&with_ext.as_str())
    }

    pub fn query_export_owner(export_name: &str) -> Option<&'static str> {
        match export_name {
            "RoResolveNamespace"
            | "RoGetMetaDataFile"
            | "RoParseTypeName"
            | "RoCreatePropertySetSerializer" => Some("wintypes.dll"),
            "MetaDataGetDispenser" => Some("rometadata.dll"),
            "CreateDispatcherQueueController" => Some("coremessaging.dll"),
            "GetCoreWindowForCurrentThread" => Some("twinapi.appcore.dll"),
            "SdbInitDatabase" | "SdbReleaseDatabase" | "ApphelpCheckShellObject" => {
                Some("apphelp.dll")
            }
            "GetBasicProfileFolderPath" => Some("profapi.dll"),
            "DevObjCreateDeviceInfoList"
            | "DevObjDestroyDeviceInfoList"
            | "DevObjEnumDeviceInfo" => Some("devobj.dll"),
            "WinStationQueryInformationW" | "WinStationEnumerateW" => Some("winsta.dll"),
            "PdcPortOpen" | "PdcActivationClientRegister" => Some("umpdc.dll"),
            "SLGetWindowsInformationDWORD" | "SLIsGenuineLocal" => Some("slc.dll"),
            "PolicyManager_GetPolicyInt" | "PolicyManager_GetPolicyString" => {
                Some("policymanager.dll")
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn test_wintypes_rometadata_resolve_parse_and_serialize() {
        let mut wt = WinTypesRoMeta::new();

        let ns = wt
            .ro_resolve_namespace("Windows.Storage", None, &[])
            .expect("Windows.Storage should resolve");
        assert!(ns
            .metadata_files
            .iter()
            .any(|f| f.ends_with("Windows.Storage.winmd")));

        let ui_ns = wt
            .ro_resolve_namespace("Windows.UI", None, &[])
            .expect("Windows.UI should resolve sub-namespaces");
        assert!(ui_ns
            .direct_sub_namespaces
            .contains(&"Windows.UI.Core".to_string()));
        assert!(ui_ns
            .direct_sub_namespaces
            .contains(&"Windows.UI.Xaml".to_string()));

        let info = wt
            .ro_get_meta_data_file("Windows.Storage.StorageFolder")
            .expect("StorageFolder metadata should exist");
        assert_eq!(info.simple_name, "StorageFolder");
        assert_eq!(info.kind, WinMdTypeKind::RuntimeClass);
        assert!(info.type_def_token >= 0x0200_0001);

        let (flat, parsed) = wt
            .ro_parse_type_name(
                "Windows.Foundation.IAsyncOperation<Windows.Foundation.Collections.IMap<String, Windows.Storage.StorageFile>>",
            )
            .expect("generic WinRT type should parse");
        assert_eq!(
            flat,
            vec![
                "Windows.Foundation.IAsyncOperation`1",
                "Windows.Foundation.Collections.IMap`2",
                "String",
                "Windows.Storage.StorageFile",
            ]
        );
        assert_eq!(parsed.generic_args.len(), 1);
        assert_eq!(parsed.generic_args[0].generic_args.len(), 2);
        assert_eq!(
            wt.ro_parse_type_name("Windows.Foundation.Bad<"),
            Err(RO_E_METADATA_INVALID_TYPE_FORMAT)
        );

        let serializer = wt.ro_create_property_set_serializer();
        let mut props = BTreeMap::new();
        props.insert("Theme".to_string(), PropertyValue::String("Dark".to_string()));
        props.insert("Dpi".to_string(), PropertyValue::UInt32(144));
        props.insert("Enabled".to_string(), PropertyValue::Boolean(true));
        let mut nested = BTreeMap::new();
        nested.insert("Build".to_string(), PropertyValue::Int64(22631));
        props.insert("Meta".to_string(), PropertyValue::PropertySet(nested));

        let bytes = serializer.serialize(&props);
        let decoded = serializer
            .deserialize(&bytes)
            .expect("serialized PropertySet should round-trip");
        assert_eq!(decoded, props);
    }

    #[test]
    fn test_coremessaging_dispatcher_queue_priority_and_shutdown() {
        let mut ui = TwinApiCoreUi::new();
        let ctrl_id = ui
            .create_dispatcher_queue_controller(DispatcherQueueOptions {
                thread_type: DispatcherQueueThreadType::Dedicated,
                apartment_type: DispatcherQueueApartmentType::Sta,
            })
            .expect("Dedicated STA DispatcherQueueController should succeed");

        let ctrl = ui.dispatcher_mut(ctrl_id).unwrap();
        let low = ctrl
            .try_enqueue_with_priority(DispatcherQueuePriority::Low, "telemetry")
            .unwrap();
        let normal = ctrl.try_enqueue("layout").unwrap();
        let high = ctrl
            .try_enqueue_with_priority(DispatcherQueuePriority::High, "input")
            .unwrap();
        assert_eq!(ctrl.pending_count(), 3);

        let drained = ctrl.pump_all();
        assert_eq!(
            drained.iter().map(|i| i.id).collect::<Vec<_>>(),
            vec![high, normal, low]
        );
        assert_eq!(ctrl.executed_ids(), &[high, normal, low]);

        ctrl.shutdown_queue_async();
        assert_eq!(ctrl.try_enqueue("after_shutdown"), Err(RO_E_CLOSED));
    }

    #[test]
    fn test_twinapi_corewindow_applicationview_and_ui_theme() {
        let mut ui = TwinApiCoreUi::new();
        assert!(ui.is_dark_theme());
        assert_eq!(
            ui.get_ui_color_value(UIColorType::Background),
            RgbaColor {
                r: 0,
                g: 0,
                b: 0,
                a: 0xFF
            }
        );

        ui.set_app_theme(AppTheme::Light);
        assert!(!ui.is_dark_theme());
        assert_eq!(
            ui.get_ui_color_value(UIColorType::Background),
            RgbaColor {
                r: 0xFF,
                g: 0xFF,
                b: 0xFF,
                a: 0xFF
            }
        );

        ui.set_display_dpi(1, 144.0).unwrap();
        let view = ui.application_view(1).unwrap();
        assert_eq!(view.display.resolution_scale_percent, 150);
        assert_eq!(ui.xaml_root().rasterization_scale, 1.5);

        ui.post_core_window_event(
            1,
            CoreWindowEvent::SizeChanged {
                width: 1600.0,
                height: 900.0,
            },
        )
        .unwrap();
        ui.post_core_window_event(
            1,
            CoreWindowEvent::PointerPressed {
                pointer_id: 1,
                x: 420.0,
                y: 310.0,
            },
        )
        .unwrap();
        let handled = ui.process_core_window_events(1).unwrap();
        assert_eq!(handled.len(), 2);
        let win = ui.core_window(1).unwrap();
        assert_eq!(win.bounds.width, 1600.0);
        assert_eq!(win.pointer_position, (420.0, 310.0));

        assert!(ui.try_enter_full_screen_mode(1).unwrap());
        assert!(ui.application_view(1).unwrap().is_full_screen_mode);
        ui.exit_full_screen_mode(1).unwrap();
        assert!(!ui.application_view(1).unwrap().is_full_screen_mode);
    }

    #[test]
    fn test_textinputframework_composition_routes_to_corewindow() {
        let mut ui = TwinApiCoreUi::new();
        ui.text_input_start_composition(1, TextInputScope::Search)
            .unwrap();
        ui.text_input_update_composition("vib", &["vibe", "vibeOS"])
            .unwrap();
        assert!(ui.text_input_state().active);
        assert_eq!(ui.text_input_state().candidates.len(), 2);

        let committed = ui.text_input_commit_composition(Some("vibeOS")).unwrap();
        assert_eq!(committed, "vibeOS");
        assert!(!ui.text_input_state().active);

        let events = ui.process_core_window_events(1).unwrap();
        let chars: String = events
            .iter()
            .filter_map(|e| match e {
                CoreWindowEvent::CharacterReceived { key_code } => Some(*key_code),
                _ => None,
            })
            .collect();
        assert_eq!(chars, "vibeOS");
    }

    #[test]
    fn test_windows_storage_appdata_known_folders_and_collision_options() {
        let mut storage = WindowsStorageRuntime::new("Alice", "Contoso.Notes_12345");
        let local_path = storage.application_data_current().local_folder.path.clone();
        let roaming_path = storage
            .application_data_current()
            .roaming_folder
            .path
            .clone();
        let temp_path = storage
            .application_data_current()
            .temporary_folder
            .path
            .clone();
        assert!(local_path.contains("Alice") && local_path.ends_with("LocalState"));
        assert!(roaming_path.ends_with("RoamingState"));
        assert!(temp_path.ends_with("TempState"));

        let docs = storage.get_known_folder(KnownFolderId::DocumentsLibrary);
        assert_eq!(docs.path, "C:\\Users\\Alice\\Documents");

        let sub = storage
            .create_folder(&local_path, "Cache", CreationCollisionOption::FailIfExists)
            .unwrap();
        let f1 = storage
            .create_file(&sub.path, "state.json", CreationCollisionOption::FailIfExists)
            .unwrap();
        assert_eq!(f1.content_type, "application/json");
        storage.write_text(&f1.path, "{\"ok\":true}").unwrap();
        assert_eq!(storage.read_text(&f1.path).unwrap(), "{\"ok\":true}");

        assert_eq!(
            storage.create_file(&sub.path, "state.json", CreationCollisionOption::FailIfExists),
            Err(E_ALREADYEXISTS)
        );
        let f2 = storage
            .create_file(
                &sub.path,
                "state.json",
                CreationCollisionOption::GenerateUniqueName,
            )
            .unwrap();
        assert_eq!(f2.name, "state (2).json");
        assert_eq!(storage.get_files(&sub.path).unwrap().len(), 2);
    }

    #[test]
    fn test_apphelp_sdb_shell_check_and_shim_layers() {
        let mut apphelp = AppHelpShimEngine::new();
        let db = apphelp
            .sdb_init_database(SDB_DATABASE_MAIN_SHIM, None)
            .expect("sysmain.sdb should initialize");
        assert_eq!(db.path, "C:\\Windows\\AppPatch\\sysmain.sdb");
        assert_eq!(apphelp.open_database_count(), 1);

        let blocked = apphelp
            .apphelp_check_shell_object("{00000000-DEAD-BEEF-0000-000000000001}", 0)
            .unwrap();
        assert!(!blocked.allowed);

        let allowed = apphelp
            .apphelp_check_shell_object("{20D04FE0-3AEA-1069-A2D8-08002B30309D}", 0)
            .unwrap();
        assert!(allowed.allowed);

        apphelp.set_registry_compat_layers("C:\\Games\\retro.exe", "~ WINXPSP3 HIGHDPIAWARE");
        let plan = apphelp.resolve_shim_layers("C:\\Games\\retro.exe", Some("RUNASADMIN"));
        assert_eq!(plan.version_lie.unwrap().build, 2600);
        assert_eq!(plan.version_lie.unwrap().sp_major, 3);
        assert_eq!(plan.dpi_awareness, DpiAwarenessShim::HighDpiAware);
        assert!(plan.run_as_admin);
        assert!(plan.applied_shims.contains(&"WinXPSP3VersionLie".to_string()));
        assert!(plan.applied_shims.contains(&"ElevateCreateProcess".to_string()));

        let win8 = apphelp.resolve_shim_layers("tool.exe", Some("WIN8RTM"));
        assert_eq!(win8.version_lie.unwrap().build, 9200);

        let win7 = apphelp.resolve_shim_layers("old_installer.exe", None);
        assert_eq!(win7.version_lie.unwrap().build, 7600);
        assert!(win7.run_as_admin);

        apphelp.sdb_release_database(db.handle_id).unwrap();
        assert_eq!(apphelp.open_database_count(), 0);
    }

    #[test]
    fn test_profapi_and_devobj_enumeration() {
        let mut svc = ModernSysServicesDlls::new();
        assert_eq!(
            svc.get_basic_profile_folder_path(
                BasicProfileFolder::AppDataLocal,
                Some("S-1-5-21-1000000000-1000000000-1000000000-1001"),
            )
            .unwrap(),
            "C:\\Users\\User\\AppData\\Local"
        );
        assert_eq!(
            svc.get_basic_profile_folder_path(BasicProfileFolder::ProgramData, None)
                .unwrap(),
            "C:\\ProgramData"
        );

        let all_h = svc.dev_obj_create_device_info_list(None);
        let first = svc.dev_obj_enum_device_info(all_h, 0).unwrap();
        assert!(first.friendly_name.contains("Display"));
        svc.dev_obj_destroy_device_info_list(all_h).unwrap();

        let net_h = svc.dev_obj_create_device_info_list(Some(
            "{4D36E972-E325-11CE-BFC1-08002BE10318}",
        ));
        let nic = svc.dev_obj_enum_device_info(net_h, 0).unwrap();
        assert!(nic.friendly_name.contains("Network"));
        assert_eq!(
            svc.dev_obj_enum_device_info(net_h, 1),
            Err(ERROR_NO_MORE_ITEMS)
        );
        svc.dev_obj_destroy_device_info_list(net_h).unwrap();
    }

    #[test]
    fn test_winsta_and_umpdc_power_throttling() {
        let mut svc = ModernSysServicesDlls::new();
        let sessions = svc.win_station_enumerate_w();
        assert_eq!(sessions.len(), 2);

        let info = svc
            .win_station_query_information_w(1, WinStationInfoClass::WinStationInformation)
            .unwrap();
        match info {
            WinStationInfoResult::Information(rec) => {
                assert_eq!(rec.station_name, "Console");
                assert_eq!(rec.state, WinStationState::Active);
            }
            _ => panic!("expected WinStationInformation"),
        }
        assert_eq!(
            svc.win_station_query_information_w(1, WinStationInfoClass::WinStationIsSessionRemoteable)
                .unwrap(),
            WinStationInfoResult::IsRemoteable(true)
        );

        let throttle = PowerThrottlingState {
            eco_qos_enabled: true,
            execution_speed_throttled: true,
            ignore_timer_resolution: false,
        };
        svc.set_process_power_throttling(4096, throttle).unwrap();
        assert_eq!(svc.query_process_power_throttling(4096), throttle);

        let client = svc.pdc_activate_resiliency_client();
        assert!(svc.pdc_deactivate_resiliency_client(client));
        svc.set_active_power_scheme(PowerScheme::HighPerformance);
        assert_eq!(svc.active_power_scheme(), PowerScheme::HighPerformance);
    }

    #[test]
    fn test_slc_sppc_genuine_licensing_and_policymanager() {
        let mut svc = ModernSysServicesDlls::new();
        assert_eq!(svc.sl_is_genuine_local(), SlGenuineState::Genuine);
        assert_eq!(
            svc.sl_get_windows_information_dword("Security-SPP-GenuineLocalStatus")
                .unwrap(),
            1
        );
        assert_eq!(
            svc.sl_get_windows_information_dword("License-Status").unwrap(),
            1
        );
        assert_eq!(
            svc.sl_get_windows_information_dword("Kernel-ProductInfo")
                .unwrap(),
            48
        );
        assert_eq!(
            svc.sl_get_windows_information_dword("NonExistent-Policy"),
            Err(SL_E_VALUE_NOT_FOUND)
        );

        assert_eq!(
            svc.policy_manager_get_policy_int("Privacy", "LetAppsRunInBackground")
                .unwrap(),
            1
        );
        assert_eq!(
            svc.policy_manager_get_policy_string("Device", "Edition")
                .unwrap(),
            "Windows 11 Pro"
        );
        assert!(!svc.policy_manager_is_set_by_mdm("System", "AllowTelemetry"));

        svc.policy_manager_set_policy("System", "AllowTelemetry", PolicyValue::Int(0), true);
        assert_eq!(
            svc.policy_manager_get_policy_int("System", "AllowTelemetry")
                .unwrap(),
            0
        );
        assert!(svc.policy_manager_is_set_by_mdm("System", "AllowTelemetry"));
    }

    #[test]
    fn test_modern_win10_11_runtime_covers_all_19_dlls() {
        let rt = ModernWin1011Runtime::new();
        assert_eq!(ModernWin1011Runtime::supported_dlls().len(), 19);
        for dll in [
            "twinapi.dll",
            "twinapi.appcore.dll",
            "windows.storage.dll",
            "coremessaging.dll",
            "coreuicomponents.dll",
            "wintypes.dll",
            "rometadata.dll",
            "apphelp.dll",
            "profapi.dll",
            "devobj.dll",
            "winsta.dll",
            "umpdc.dll",
            "slc.dll",
            "sppc.dll",
            "policymanager.dll",
            "textinputframework.dll",
            "inputhost.dll",
            "windows.ui.dll",
            "windows.ui.xaml.dll",
        ] {
            assert!(
                ModernWin1011Runtime::is_dll_supported(dll),
                "{} should be supported",
                dll
            );
        }
        assert_eq!(
            ModernWin1011Runtime::query_export_owner("SLGetWindowsInformationDWORD"),
            Some("slc.dll")
        );
        assert_eq!(
            ModernWin1011Runtime::query_export_owner("CreateDispatcherQueueController"),
            Some("coremessaging.dll")
        );
        assert_eq!(
            rt.sys_services
                .sl_get_windows_information_dword("License-Status")
                .unwrap(),
            1
        );
    }
}
