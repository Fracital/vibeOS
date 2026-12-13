#![forbid(unsafe_code)]

//! Wave 145: Zero-dependency safe Rust rewrite of 14 WMI, Power, Hardware,
//! Plug-and-Play, SetupAPI, Error Reporting, and Event Log Windows DLLs:
//! `wbemprox.dll`, `wbemcomn.dll`, `wbemsvc.dll`, `fastprox.dll`,
//! `powrprof.dll`, `umpdc.dll`, `cfgmgr32.dll`, `devobj.dll`, `devrtl.dll`,
//! `setupapi.dll`, `newdev.dll`, `wer.dll`, `faultrep.dll`, and `wevtapi.dll`.

pub mod pnp_setup_newdev;
pub mod power_pdc;
pub mod wer_fault_evt;
pub mod wmi_stack;

pub use pnp_setup_newdev::{
    CM_DRP_CLASS, CM_DRP_CLASSGUID, CM_DRP_COMPATIBLEIDS, CM_DRP_DEVICEDESC, CM_DRP_DRIVER,
    CM_DRP_ENUMERATOR_NAME, CM_DRP_FRIENDLYNAME, CM_DRP_HARDWAREID, CM_DRP_LOCATION_INFORMATION,
    CM_DRP_MFG, CM_DRP_SERVICE, CR_BUFFER_SMALL, CR_FAILURE, CR_INVALID_DATA, CR_INVALID_DEVNODE,
    CR_NO_MORE_SUBKEYS, CR_NO_SUCH_DEVNODE, CR_NO_SUCH_VALUE, CR_SUCCESS, CfgMgr32State,
    CmNotificationRegistration, CmNotifyFilterType, DIGCF_ALLCLASSES, DIGCF_DEFAULT,
    DIGCF_DEVICEINTERFACE, DIGCF_PRESENT, DIGCF_PROFILE, DIIRFLAG_FORCE_INF, DIIRFLAG_PRE_INSTALL,
    DN_DRIVER_LOADED, DN_HAS_PROBLEM, DN_NT_DRIVER, DN_NT_ENUMERATOR, DN_ROOT_ENUMERATED,
    DN_STARTED, DevNode, DevObjInfoData, DevObjState, DevRtlLog, DeviceInterfaceEntry,
    DriverInstallOutcome, DriverRevision, GUID_DEVCLASS_DISKDRIVE, GUID_DEVCLASS_DISPLAY,
    GUID_DEVCLASS_HIDCLASS, GUID_DEVCLASS_NET, GUID_DEVCLASS_SYSTEM,
    GUID_DEVINTERFACE_DISPLAY_ADAPTER, GUID_DEVINTERFACE_DISK, GUID_DEVINTERFACE_HID,
    GUID_DEVINTERFACE_NET, INSTALLFLAG_FORCE, INSTALLFLAG_NONINTERACTIVE, INSTALLFLAG_READONLY,
    InfContext, InfLine, NewDevState, ROLLBACK_FLAG_NO_UI, SPDRP_CLASS, SPDRP_CLASSGUID,
    SPDRP_DEVICEDESC, SPDRP_DRIVER, SPDRP_ENUMERATOR_NAME, SPDRP_FRIENDLYNAME, SPDRP_HARDWAREID,
    SPDRP_MFG, SPDRP_SERVICE, SetupApiState, SpDevInfoData, SpDeviceInterfaceData,
    SpDeviceInterfaceDetailData, TextLogEntry, TextLogLevel,
};
pub use power_pdc::{
    GUID_DISK_POWERDOWN_TIMEOUT, GUID_DISK_SUBGROUP, GUID_MAX_POWER_SAVINGS,
    GUID_MIN_POWER_SAVINGS, GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX,
    GUID_PROCTHROTTLEMIN, GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT, GUID_TYPICAL_POWER_SAVINGS,
    GUID_VIDEO_POWERDOWN_TIMEOUT, GUID_VIDEO_SUBGROUP, NtPowerInfoResult, PdcActivationClient,
    PdcResiliencyState, PdcTaskClient, PowerInformationLevel, PowerScheme, PowerSettingValue,
    PowrProfState, SuspendTransition, SystemPowerStatus, UmpdcState,
};
pub use wer_fault_evt::{
    EFaultRepRetVal, EVT_LEVEL_CRITICAL, EVT_LEVEL_ERROR, EVT_LEVEL_INFORMATION,
    EVT_LEVEL_VERBOSE, EVT_LEVEL_WARNING, EVT_QUERY_CHANNEL_PATH, EVT_QUERY_FORWARD_DIRECTION,
    EVT_QUERY_REVERSE_DIRECTION, EVT_RENDER_EVENT_VALUES, EVT_RENDER_EVENT_XML,
    EVT_SUBSCRIBE_START_AT_OLDEST_RECORD, EVT_SUBSCRIBE_TO_FUTURE_EVENTS, EvtChannelConfig,
    EvtEventRecord, EvtRenderOutput, FaultExceptionInfo, FaultRepState, RuntimeExceptionModule,
    WerAttachedFile, WerConsent, WerFileType, WerReportInfo, WerReportRecord, WerReportType,
    WerState, WerSubmitResult, WevtApiState,
};
pub use wmi_stack::{
    CLSID_WBEM_LOCATOR, CWbemObject, CimType, CimValue, EnumWbemClassObject, FastProxObject,
    IID_IWBEM_CLASS_OBJECT, IID_IWBEM_LOCATOR, IID_IWBEM_SERVICES, WBEM_E_ACCESS_DENIED,
    WBEM_E_FAILED, WBEM_E_INVALID_CLASS, WBEM_E_INVALID_NAMESPACE, WBEM_E_INVALID_PARAMETER,
    WBEM_E_INVALID_QUERY, WBEM_E_INVALID_QUERY_TYPE, WBEM_E_NOT_FOUND, WBEM_E_TYPE_MISMATCH,
    WBEM_FLAG_DEEP, WBEM_FLAG_FORWARD_ONLY, WBEM_FLAG_NONSYSTEM_ONLY,
    WBEM_FLAG_RETURN_IMMEDIATELY, WBEM_FLAG_SHALLOW, WBEM_FLAG_SYSTEM_ONLY,
    WBEM_FLAVOR_FLAG_PROPAGATE_TO_DERIVED_CLASS, WBEM_FLAVOR_FLAG_PROPAGATE_TO_INSTANCE,
    WBEM_FLAVOR_ORIGIN_LOCAL, WBEM_FLAVOR_ORIGIN_SYSTEM, WBEM_S_FALSE, WBEM_S_NO_ERROR,
    WbemError, WbemLocator, WbemQualifier, WbemQualifierSet, WbemResult, WbemServices, WqlExpr,
    WqlLiteral, WqlOp, WqlQuery, eval_wql_expr, parse_wql,
};

pub const COVERED_DLLS: [&str; 14] = [
    "wbemprox.dll",
    "wbemcomn.dll",
    "wbemsvc.dll",
    "fastprox.dll",
    "powrprof.dll",
    "umpdc.dll",
    "cfgmgr32.dll",
    "devobj.dll",
    "devrtl.dll",
    "setupapi.dll",
    "newdev.dll",
    "wer.dll",
    "faultrep.dll",
    "wevtapi.dll",
];

/// Unified facade owning all 14 WMI, Power, Hardware/PnP, SetupAPI, WER,
/// FaultRep, and Windows Event Log DLL subsystems.
#[derive(Debug, Clone)]
pub struct WmiPnpDiagSuite {
    pub wmi: WbemLocator,
    pub powrprof: PowrProfState,
    pub umpdc: UmpdcState,
    pub cfgmgr32: CfgMgr32State,
    pub devobj: DevObjState,
    pub devrtl: DevRtlLog,
    pub setupapi: SetupApiState,
    pub newdev: NewDevState,
    pub wer: WerState,
    pub faultrep: FaultRepState,
    pub wevtapi: WevtApiState,
}

impl Default for WmiPnpDiagSuite {
    fn default() -> Self {
        Self::new()
    }
}

impl WmiPnpDiagSuite {
    pub fn new() -> Self {
        Self {
            wmi: WbemLocator::new(),
            powrprof: PowrProfState::new(),
            umpdc: UmpdcState::new(),
            cfgmgr32: CfgMgr32State::new(),
            devobj: DevObjState::new(),
            devrtl: DevRtlLog::default(),
            setupapi: SetupApiState::new(),
            newdev: NewDevState::new(),
            wer: WerState::new(),
            faultrep: FaultRepState::new(),
            wevtapi: WevtApiState::new(),
        }
    }

    pub fn covered_dlls() -> &'static [&'static str] {
        &COVERED_DLLS
    }

    pub fn has_dll(name: &str) -> bool {
        COVERED_DLLS.iter().any(|d| d.eq_ignore_ascii_case(name))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn test_suite_covers_all_14_dlls() {
        let _suite = WmiPnpDiagSuite::new();
        assert_eq!(WmiPnpDiagSuite::covered_dlls().len(), 14);
        for dll in COVERED_DLLS {
            assert!(WmiPnpDiagSuite::has_dll(dll), "missing {dll}");
            assert!(WmiPnpDiagSuite::has_dll(&dll.to_ascii_uppercase()));
        }
        assert!(!WmiPnpDiagSuite::has_dll("nonexistent.dll"));
    }

    // 1. wbemprox.dll
    #[test]
    fn test_wbemprox_locator_connect_server_namespaces() {
        let locator = WbemLocator::new();
        assert_eq!(WbemLocator::clsid(), CLSID_WBEM_LOCATOR);

        let cimv2 = locator
            .connect_server("ROOT\\CIMV2", None, None, None, 0, None)
            .expect("ROOT\\CIMV2");
        assert_eq!(cimv2.namespace, "ROOT\\CIMV2");

        // Leading machine prefix and forward slashes normalize cleanly
        let cimv2_unc = locator
            .connect_server("\\\\.\\root/cimv2", None, None, None, 0, None)
            .expect("normalized ROOT\\CIMV2");
        assert_eq!(cimv2_unc.namespace, "ROOT\\CIMV2");

        let wmi = locator
            .connect_server("ROOT\\WMI", None, None, None, 0, None)
            .expect("ROOT\\WMI");
        assert_eq!(wmi.namespace, "ROOT\\WMI");

        let sec2 = locator
            .connect_server("ROOT\\SecurityCenter2", None, None, None, 0, None)
            .expect("ROOT\\SecurityCenter2");
        assert_eq!(sec2.namespace, "ROOT\\SecurityCenter2");

        let err = locator
            .connect_server("ROOT\\DoesNotExist", None, None, None, 0, None)
            .unwrap_err();
        assert_eq!(err.code, WBEM_E_INVALID_NAMESPACE);
    }

    // 2. wbemcomn.dll
    #[test]
    fn test_wbemcomn_wql_parser_evaluator_and_cim_coercion() {
        let coerced_u32 = CimValue::String("4096".into())
            .coerce_to(CimType::UInt32)
            .unwrap();
        assert_eq!(coerced_u32, CimValue::UInt32(4096));

        let coerced_bool = CimValue::String("true".into())
            .coerce_to(CimType::Boolean)
            .unwrap();
        assert_eq!(coerced_bool, CimValue::Boolean(true));

        let bad_coerce = CimValue::String("not-a-number".into()).coerce_to(CimType::SInt32);
        assert_eq!(bad_coerce.unwrap_err().code, WBEM_E_TYPE_MISMATCH);

        let mut obj = CWbemObject::new("ROOT\\CIMV2", "Win32_Processor", "Win32_Processor.DeviceID=\"CPU0\"");
        obj.set_property("Name", CimValue::String("vibeOS Virtual x86_64 Processor".into()));
        obj.set_property("NumberOfCores", CimValue::UInt32(4));
        obj.set_property("OptionalTag", CimValue::Null);

        let q = parse_wql(
            "SELECT Name, NumberOfCores FROM Win32_Processor WHERE (NumberOfCores >= 4 AND Name LIKE '%Virtual%') AND OptionalTag IS NULL",
        )
        .expect("valid WQL");
        assert_eq!(q.from_class, "Win32_Processor");
        assert_eq!(q.columns, vec!["Name", "NumberOfCores"]);
        assert!(eval_wql_expr(q.where_clause.as_ref().unwrap(), &obj));

        let q_false = parse_wql("SELECT * FROM Win32_Processor WHERE NumberOfCores > 8").unwrap();
        assert!(!eval_wql_expr(q_false.where_clause.as_ref().unwrap(), &obj));
    }

    // 3. wbemsvc.dll
    #[test]
    fn test_wbemsvc_builtin_win32_providers_and_queries() {
        let locator = WbemLocator::new();
        let cimv2 = locator
            .connect_server("ROOT\\CIMV2", None, None, None, 0, None)
            .unwrap();

        for cls in [
            "Win32_OperatingSystem",
            "Win32_Processor",
            "Win32_ComputerSystem",
            "Win32_VideoController",
            "Win32_DiskDrive",
            "Win32_NetworkAdapter",
        ] {
            let mut en = cimv2
                .create_instance_enum(cls, WBEM_FLAG_FORWARD_ONLY)
                .unwrap_or_else(|e| panic!("missing provider for {cls}: {:?}", e));
            let (items, hr) = en.next(1);
            assert_eq!(hr, WBEM_S_NO_ERROR);
            assert_eq!(items.len(), 1);
        }

        let mut q = cimv2
            .exec_query(
                "WQL",
                "SELECT Caption, BuildNumber FROM Win32_OperatingSystem WHERE OSType = 18",
                WBEM_FLAG_RETURN_IMMEDIATELY,
            )
            .unwrap();
        let (rows, _) = q.next(10);
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0].get("BuildNumber").unwrap().0,
            CimValue::String("22631".into())
        );

        let nic = cimv2
            .get_object("Win32_NetworkAdapter.DeviceID=\"1\"")
            .unwrap();
        assert_eq!(
            nic.get("NetEnabled").unwrap().0,
            CimValue::Boolean(true)
        );

        // SecurityCenter2 query
        let sec2 = locator
            .connect_server("ROOT\\SecurityCenter2", None, None, None, 0, None)
            .unwrap();
        let mut av = sec2
            .exec_query("WQL", "SELECT displayName FROM AntiVirusProduct", 0)
            .unwrap();
        let (av_rows, _) = av.next(5);
        assert_eq!(av_rows.len(), 1);
        assert_eq!(
            av_rows[0].get("displayName").unwrap().0,
            CimValue::String("Windows Defender".into())
        );
    }

    // 4. fastprox.dll
    #[test]
    fn test_fastprox_enumeration_qualifiers_and_marshaling() {
        let mut raw = CWbemObject::new("ROOT\\CIMV2", "Win32_Custom", "Win32_Custom.Id=1");
        raw.set_property("Id", CimValue::UInt32(1));
        raw.set_property("Label", CimValue::String("Alpha".into()));
        let mut obj = FastProxObject::from_wbem_object(raw);

        obj.put("Count", CimValue::String("42".into()), Some(CimType::UInt32))
            .unwrap();
        assert_eq!(obj.get("Count").unwrap().0, CimValue::UInt32(42));

        obj.get_property_qualifier_set_mut("Id")
            .unwrap()
            .put("key", CimValue::Boolean(true), WBEM_FLAVOR_FLAG_PROPAGATE_TO_INSTANCE)
            .unwrap();
        assert_eq!(
            obj.property_qualifiers["id"].get("key").unwrap().value,
            CimValue::Boolean(true)
        );

        obj.begin_enumeration(WBEM_FLAG_NONSYSTEM_ONLY).unwrap();
        let mut seen = Vec::new();
        while let Some((name, _, _, _)) = obj.next().unwrap() {
            seen.push(name);
        }
        obj.end_enumeration().unwrap();
        assert!(seen.contains(&"Id".to_string()));
        assert!(seen.contains(&"Label".to_string()));
        assert!(seen.contains(&"Count".to_string()));
        assert!(!seen.iter().any(|n| n.starts_with("__")));

        // Binary wire marshal / unmarshal round-trip
        let wire = obj.marshal();
        let decoded = FastProxObject::unmarshal(&wire).unwrap();
        assert_eq!(decoded.get("Id").unwrap().0, CimValue::UInt32(1));
        assert_eq!(decoded.get("Count").unwrap().0, CimValue::UInt32(42));
        assert_eq!(
            decoded.get("Label").unwrap().0,
            CimValue::String("Alpha".into())
        );
    }

    // 5. powrprof.dll
    #[test]
    fn test_powrprof_schemes_ac_values_nt_info_and_suspend() {
        let mut pp = PowrProfState::new();
        assert_eq!(
            pp.power_get_active_scheme().unwrap(),
            GUID_TYPICAL_POWER_SAVINGS
        );
        assert_eq!(pp.power_enumerate_schemes().len(), 3);

        assert_eq!(pp.power_set_active_scheme(GUID_MIN_POWER_SAVINGS), 0);
        assert_eq!(
            pp.power_read_friendly_name(GUID_MIN_POWER_SAVINGS).unwrap(),
            "High performance"
        );

        assert_eq!(
            pp.power_write_ac_value_index(
                GUID_MIN_POWER_SAVINGS,
                GUID_VIDEO_SUBGROUP,
                GUID_VIDEO_POWERDOWN_TIMEOUT,
                1200,
            ),
            0
        );
        assert_eq!(
            pp.power_read_ac_value(
                None,
                GUID_VIDEO_SUBGROUP,
                GUID_VIDEO_POWERDOWN_TIMEOUT,
            )
            .unwrap(),
            1200
        );

        let status = pp.get_system_power_status();
        assert_eq!(status.ac_line_status, 1);

        let caps = pp
            .call_nt_power_information(PowerInformationLevel::SystemPowerCapabilities)
            .unwrap();
        assert!(matches!(
            caps,
            NtPowerInfoResult::SystemPowerCapabilities {
                system_s3: true,
                ao_ac: true,
                ..
            }
        ));

        assert!(pp.set_suspend_state(false, false, false));
        assert_eq!(pp.suspend_history.len(), 1);
        assert!(pp.last_wake_time > pp.last_sleep_time);
    }

    // 6. umpdc.dll
    #[test]
    fn test_umpdc_activation_task_clients_and_modern_standby() {
        let mut pdc = UmpdcState::new();
        assert_eq!(pdc.state, PdcResiliencyState::Active);

        let act = pdc
            .pdc_activation_client_register("WindowsUpdateAgent")
            .unwrap();
        let task = pdc.pdc_task_client_register("BackgroundSync").unwrap();

        assert_eq!(pdc.pdc_activation_client_activity_request(act, true), 0);
        assert_eq!(pdc.pdc_task_client_request(task, true, 30_000), 0);
        assert_eq!(pdc.active_blocker_count(), 2);

        // Screen off with active blockers enters ScreenOff (not Resiliency yet)
        pdc.set_display_state(false);
        assert_eq!(pdc.state, PdcResiliencyState::ScreenOff);

        // Releasing blockers transitions into Resiliency
        assert_eq!(pdc.pdc_activation_client_activity_request(act, false), 0);
        assert_eq!(pdc.pdc_task_client_request(task, false, 0), 0);
        assert_eq!(pdc.state, PdcResiliencyState::Resiliency);

        // Unregistering all clients allows DRIPS
        assert_eq!(pdc.pdc_activation_client_unregister(act), 0);
        assert_eq!(pdc.pdc_task_client_unregister(task), 0);
        assert_eq!(pdc.state, PdcResiliencyState::Drips);

        // Turning display back on returns to Active
        pdc.set_display_state(true);
        assert_eq!(pdc.state, PdcResiliencyState::Active);
    }

    // 7. cfgmgr32.dll
    #[test]
    fn test_cfgmgr32_devnode_tree_interfaces_and_notifications() {
        let mut cfg = CfgMgr32State::new();
        let root = cfg.cm_locate_devnode_w(None).unwrap();
        assert_eq!(cfg.cm_get_device_id_w(root).unwrap(), "HTREE\\ROOT\\0");

        let first_child = cfg.cm_get_child(root).unwrap();
        assert_eq!(cfg.cm_get_parent(first_child).unwrap(), root);
        let sibling = cfg.cm_get_sibling(first_child).unwrap();
        assert_ne!(first_child, sibling);

        let (status, problem) = cfg.cm_get_devnode_status(first_child).unwrap();
        assert_ne!(status & DN_STARTED, 0);
        assert_eq!(problem, 0);

        let desc = cfg
            .cm_get_devnode_registry_property_w(first_child, CM_DRP_DEVICEDESC)
            .unwrap();
        assert!(desc.contains("PCI"));

        let displays = cfg
            .cm_get_device_interface_list_w(GUID_DEVINTERFACE_DISPLAY_ADAPTER, None, true)
            .unwrap();
        assert_eq!(displays.len(), 1);

        let nh = cfg
            .cm_register_notification(CmNotifyFilterType::DeviceInterface, GUID_DEVINTERFACE_HID)
            .unwrap();
        let new_dev = cfg.add_devnode(
            Some(root),
            "HID\\VID_1234&PID_5678\\0",
            "Test HID Gamepad",
            GUID_DEVCLASS_HIDCLASS,
            "HIDClass",
            "vibeOS",
            "hidusb",
            "HID",
            "HID\\VID_1234&PID_5678",
        );
        cfg.add_interface(new_dev, GUID_DEVINTERFACE_HID, "\\\\?\\HID#TEST#0");
        let events = cfg.notification_events(nh).unwrap();
        assert_eq!(events.len(), 1);
        assert!(events[0].contains("INTERFACE_ARRIVAL"));
        assert_eq!(cfg.cm_unregister_notification(nh), CR_SUCCESS);
    }

    // 8. devobj.dll
    #[test]
    fn test_devobj_device_info_list_and_properties() {
        let mut cfg = CfgMgr32State::new();
        let mut devobj = DevObjState::new();
        let list = devobj.dev_obj_create_device_info_list(&cfg, Some(GUID_DEVCLASS_NET));
        let item = devobj.dev_obj_enum_device_info(list, 0).unwrap();
        assert_eq!(
            devobj
                .dev_obj_get_device_property(&cfg, list, item.devinst, "DEVPKEY_DEVICE_SERVICE")
                .unwrap(),
            "e1000e"
        );
        assert_eq!(
            devobj.dev_obj_set_device_property(
                &mut cfg,
                list,
                item.devinst,
                "DEVPKEY_CUSTOM_TAG",
                "vibe-nic"
            ),
            0
        );
        assert_eq!(
            devobj
                .dev_obj_get_device_property(&cfg, list, item.devinst, "DEVPKEY_CUSTOM_TAG")
                .unwrap(),
            "vibe-nic"
        );
        assert!(devobj.dev_obj_destroy_device_info_list(list));
    }

    // 9. devrtl.dll
    #[test]
    fn test_devrtl_thread_log_token_and_ring_buffer() {
        let mut log = DevRtlLog::new(16);
        assert_eq!(log.dev_rtl_get_thread_log_token(42), 0);
        log.dev_rtl_set_thread_log_token(42, 0xCAFE);
        assert_eq!(log.dev_rtl_get_thread_log_token(42), 0xCAFE);

        for i in 0..20 {
            log.dev_rtl_write_text_log(
                0xCAFE,
                TextLogLevel::Info,
                "pnp",
                &format!("event {i}"),
            );
        }
        assert_eq!(log.len(), 16);
        let text = log.format_log();
        assert!(text.contains("event 19"));
        assert!(!text.contains("event 0\n"));
    }

    // 10. setupapi.dll
    #[test]
    fn test_setupapi_device_enumeration_interfaces_and_inf_parser() {
        let cfg = CfgMgr32State::new();
        let mut setup = SetupApiState::new();

        let hdev = setup.setup_di_get_class_devs_w(
            &cfg,
            Some(GUID_DEVINTERFACE_DISPLAY_ADAPTER),
            None,
            DIGCF_PRESENT | DIGCF_DEVICEINTERFACE,
        );
        let dev = setup.setup_di_enum_device_info(hdev, 0).unwrap();
        let desc = setup
            .setup_di_get_device_registry_property_w(&cfg, hdev, &dev, SPDRP_DEVICEDESC)
            .unwrap();
        assert_eq!(desc, "vibeOS WDDM Display Adapter");

        let iface = setup
            .setup_di_enum_device_interfaces(hdev, GUID_DEVINTERFACE_DISPLAY_ADAPTER, 0)
            .unwrap();
        let detail = setup
            .setup_di_get_device_interface_detail_w(&cfg, hdev, &iface)
            .unwrap();
        assert!(detail.device_path.contains("VEN_1234"));
        assert!(setup.setup_di_destroy_device_info_list(hdev));

        // INF parsing with comments and %String% expansion
        let inf_text = r#"
; vibeOS sample driver INF
[Version]
Signature = "$Windows NT$"
Class = Display
Provider = %MfgName%

[Strings]
MfgName = "vibeOS Hardware Labs"
"#;
        let hinf = setup.setup_open_inf_file_w(inf_text).unwrap();
        let ctx = setup
            .setup_find_first_line_w(hinf, "Version", Some("Provider"))
            .unwrap();
        assert_eq!(
            setup.setup_get_string_field_w(&ctx, 1).unwrap(),
            "vibeOS Hardware Labs"
        );
        assert!(setup.setup_close_inf_file(hinf));
    }

    // 11. newdev.dll
    #[test]
    fn test_newdev_silent_install_update_and_rollback_zero_popups() {
        let mut cfg = CfgMgr32State::new();
        let mut log = DevRtlLog::default();
        let mut newdev = NewDevState::new();

        // DiInstallDriverW
        let out = newdev
            .di_install_driver_w(
                &mut cfg,
                &mut log,
                "C:\\Drivers\\vibedisp_v2.inf",
                "11.0.26100.2",
                "vibedisp",
                "vibeOS",
                DIIRFLAG_FORCE_INF,
            )
            .unwrap();
        assert!(out.installed && out.silent);
        assert_eq!(out.wizard_popups_shown, 0);
        assert_eq!(out.affected_devinsts.len(), 1);
        let gpu_devinst = out.affected_devinsts[0];
        assert_eq!(
            cfg.get_node(gpu_devinst)
                .unwrap()
                .active_driver
                .as_ref()
                .unwrap()
                .driver_version,
            "11.0.26100.2"
        );

        // UpdateDriverForPlugAndPlayDevicesW
        let upd = newdev
            .update_driver_for_plug_and_play_devices_w(
                &mut cfg,
                &mut log,
                "PCI\\VEN_1234&DEV_1111",
                "C:\\Drivers\\vibedisp_v3.inf",
                "11.0.26100.3",
                INSTALLFLAG_FORCE | INSTALLFLAG_NONINTERACTIVE,
            )
            .unwrap();
        assert_eq!(upd.wizard_popups_shown, 0);
        assert_eq!(
            cfg.get_node(gpu_devinst)
                .unwrap()
                .active_driver
                .as_ref()
                .unwrap()
                .driver_version,
            "11.0.26100.3"
        );

        // DiRollbackDriver restores 11.0.26100.2
        let rb = newdev
            .di_rollback_driver(&mut cfg, &mut log, gpu_devinst, ROLLBACK_FLAG_NO_UI)
            .unwrap();
        assert!(rb.silent);
        assert_eq!(rb.wizard_popups_shown, 0);
        assert_eq!(
            cfg.get_node(gpu_devinst)
                .unwrap()
                .active_driver
                .as_ref()
                .unwrap()
                .driver_version,
            "11.0.26100.2"
        );
        assert_eq!(newdev.wizard_popups_shown, 0);
    }

    // 12. wer.dll
    #[test]
    fn test_wer_report_lifecycle_and_runtime_exception_module() {
        let mut wer = WerState::new();
        assert_eq!(
            wer.wer_register_runtime_exception_module("C:\\Windows\\System32\\clr_wer.dll", 77),
            0
        );
        assert_eq!(wer.runtime_exception_modules.len(), 1);

        let h = wer
            .wer_report_create(
                "APPCRASH",
                WerReportType::ApplicationCrash,
                WerReportInfo {
                    application_name: "notepad.exe".into(),
                    application_path: "C:\\Windows\\notepad.exe".into(),
                    description: "Access violation".into(),
                    friendly_event_name: "Stopped working".into(),
                },
            )
            .unwrap();
        assert_eq!(wer.wer_report_set_parameter(h, 0, "P1", "notepad.exe"), 0);
        assert_eq!(
            wer.wer_report_add_file(h, "C:\\Temp\\crash.dmp", WerFileType::Minidump, 0),
            0
        );
        let res = wer.wer_report_submit(h, WerConsent::Approved, 0).unwrap();
        assert_eq!(res, WerSubmitResult::ReportQueued);
        assert_eq!(wer.wer_report_close_handle(h), 0);

        assert_eq!(wer.local_store.len(), 1);
        assert_eq!(wer.local_store[0].files.len(), 1);
        assert_eq!(wer.local_store[0].parameters[&0].1, "notepad.exe");
    }

    // 13. faultrep.dll
    #[test]
    fn test_faultrep_excluded_apps_and_report_fault() {
        let mut wer = WerState::new();
        let mut fr = FaultRepState::new();

        assert!(fr.add_er_excluded_application_w("legacy_game.exe"));
        let skipped = fr.report_fault(
            &mut wer,
            FaultExceptionInfo {
                application_name: "C:\\Games\\LEGACY_GAME.EXE".into(),
                module_name: "d3d9.dll".into(),
                exception_code: 0xC000_0005,
                exception_address: 0x0040_1234,
            },
            0,
        );
        assert_eq!(skipped, EFaultRepRetVal::FrRvOkHeadless);
        assert!(wer.local_store.is_empty());

        let reported = fr.report_fault(
            &mut wer,
            FaultExceptionInfo {
                application_name: "app.exe".into(),
                module_name: "ntdll.dll".into(),
                exception_code: 0xC000_0005,
                exception_address: 0x7700_0100,
            },
            0,
        );
        assert_eq!(reported, EFaultRepRetVal::FrRvOkQueued);
        assert_eq!(wer.local_store.len(), 1);
        assert_eq!(fr.reported_faults.len(), 1);
    }

    // 14. wevtapi.dll
    #[test]
    fn test_wevtapi_query_render_subscribe_and_channel_config() {
        let mut evt = WevtApiState::new();
        let sess = evt.evt_open_session(Some("localhost"));

        // Channel config open & save
        let cfg_h = evt.evt_open_channel_config(Some(sess), "System").unwrap();
        assert!(evt.get_channel_config(cfg_h).unwrap().enabled);
        assert_eq!(evt.save_channel_config(cfg_h, true, 64 * 1024 * 1024), 0);
        assert!(evt.evt_close(cfg_h));

        // Subscribe to future System events with EventID=7040
        let sub_h = evt
            .evt_subscribe(
                Some(sess),
                "System",
                Some("*[System[EventID=7040]]"),
                EVT_SUBSCRIBE_TO_FUTURE_EVENTS,
            )
            .unwrap();
        assert!(evt.subscription_events(sub_h).unwrap().is_empty());

        evt.publish_event(
            "System",
            "Service Control Manager",
            7040,
            EVT_LEVEL_INFORMATION,
            "Start type changed.",
            BTreeMap::new(),
        );
        assert_eq!(evt.subscription_events(sub_h).unwrap().len(), 1);

        // Query Application errors and render XML + Values
        let q_h = evt
            .evt_query(
                Some(sess),
                "Application",
                Some("*[System[(Level=1 or Level=2)]]"),
                EVT_QUERY_CHANNEL_PATH | EVT_QUERY_FORWARD_DIRECTION,
            )
            .unwrap();
        let handles = evt.evt_next(q_h, 5).unwrap();
        assert_eq!(handles.len(), 1);

        let xml = evt.evt_render(handles[0], EVT_RENDER_EVENT_XML).unwrap();
        match xml {
            EvtRenderOutput::Xml(s) => {
                assert!(s.contains("<EventID>1000</EventID>"));
                assert!(s.contains("<Channel>Application</Channel>"));
            }
            _ => panic!("expected XML render output"),
        }

        let vals = evt.evt_render(handles[0], EVT_RENDER_EVENT_VALUES).unwrap();
        match vals {
            EvtRenderOutput::Values(map) => {
                assert_eq!(map.get("EventID").map(String::as_str), Some("1000"));
            }
            _ => panic!("expected Values render output"),
        }

        assert!(evt.evt_close(handles[0]));
        assert!(evt.evt_close(q_h));
        assert!(evt.evt_close(sub_h));
        assert!(evt.evt_close(sess));
    }
}
