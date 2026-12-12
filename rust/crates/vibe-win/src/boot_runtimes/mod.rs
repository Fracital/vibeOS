//! Zero-dependency `#![forbid(unsafe_code)]` 1:1 Rust rewrite of the core
//! Windows boot and OS operation runtimes: `rpcrt4.dll` (+ `rpcss.exe`),
//! `userenv.dll`, `wtsapi32.dll`, `powrprof.dll`, `cfgmgr32.dll`,
//! `propsys.dll`, and `urlmon.dll`.

#![forbid(unsafe_code)]

pub mod cfgmgr_propsys_urlmon;
pub mod rpc_userenv_wts_power;

pub use cfgmgr_propsys_urlmon::{
    CfgMgr32Host, DevInst, DevPropKey, DevPropValue, InternetSecurityManager, PropSysHost,
    PropValue, PropertyKey, PropertyStore, PropertyStoreId, UrlMonHost, UrlMoniker, UrlMonikerId,
    UrlZone, CM_GETIDLIST_FILTER_CLASS, CM_GETIDLIST_FILTER_ENUMERATOR, CM_GETIDLIST_FILTER_NONE,
    CM_GETIDLIST_FILTER_PRESENT, CM_LOCATE_DEVNODE_CANCELREMOVE, CM_LOCATE_DEVNODE_NORMAL,
    CM_LOCATE_DEVNODE_PHANTOM, CR_BUFFER_SMALL, CR_INVALID_DEVICE_ID, CR_INVALID_DEVNODE,
    CR_INVALID_FLAG, CR_INVALID_POINTER, CR_NO_SUCH_DEVNODE, CR_NO_SUCH_VALUE, CR_OUT_OF_MEMORY,
    CR_SUCCESS, DEVPKEY_DEVICE_CLASS, DEVPKEY_DEVICE_CLASS_GUID, DEVPKEY_DEVICE_COMPATIBLE_IDS,
    DEVPKEY_DEVICE_DEVICE_DESC, DEVPKEY_DEVICE_DRIVER, DEVPKEY_DEVICE_FRIENDLY_NAME,
    DEVPKEY_DEVICE_HARDWARE_IDS, DEVPKEY_DEVICE_INSTANCE_ID, DEVPKEY_DEVICE_LOCATION_INFO,
    DEVPKEY_DEVICE_MANUFACTURER, DEVPKEY_DEVICE_SERVICE, DN_DISABLEABLE, DN_DRIVER_LOADED,
    DN_ENUM_LOADED, DN_HAS_PROBLEM, DN_NT_DRIVER, DN_NT_ENUMERATOR, DN_ROOT_ENUMERATED,
    DN_STARTED, E_INVALIDARG, FMFD_DEFAULT, FMFD_ENABLEMIMESNIFFING, FMFD_IGNOREMIMETEXTPLAIN,
    FMFD_RESPECTTEXTPLAIN, FMFD_RETURNUPDATEDIMGMIMES, FMFD_URLASFILENAME, GUID_DEVCLASS_DISPLAY,
    GUID_DEVCLASS_HDC, GUID_DEVCLASS_HIDCLASS, GUID_DEVCLASS_KEYBOARD, GUID_DEVCLASS_MOUSE,
    GUID_DEVCLASS_SYSTEM, INET_E_INVALID_URL, MK_E_SYNTAX, PKEY_APP_USER_MODEL_ID,
    PKEY_APP_USER_MODEL_RELAUNCH_COMMAND, PKEY_APP_USER_MODEL_RELAUNCH_DISPLAY_NAME, PKEY_AUTHOR,
    PKEY_DATE_CREATED, PKEY_DATE_MODIFIED, PKEY_ITEM_NAME_DISPLAY, PKEY_ITEM_PATH_DISPLAY,
    PKEY_ITEM_TYPE, PKEY_ITEM_TYPE_TEXT, PKEY_KIND, PKEY_SIZE, PKEY_TITLE, STG_E_ACCESSDENIED,
    S_OK, TYPE_E_ELEMENTNOTFOUND, URLACTION_COOKIES, URLACTION_DOWNLOAD_SIGNED_ACTIVEX,
    URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX, URLACTION_SCRIPT_RUN, URLACTION_SHELL_EXECUTE_HIGHRISK,
    URLPOLICY_ALLOW, URLPOLICY_DISALLOW, URLPOLICY_QUERY, URL_MK_LEGACY, URL_MK_NO_CANONICALIZE,
    URL_MK_UNIFORM,
};
pub use rpc_userenv_wts_power::{
    from_utf16_nul, to_utf16_nul, EnvBlockHandle, Guid, NdrCallResult, NtPowerInfoOutput,
    PowerInformationLevel, PowrProfHost, ProcessorPowerInformation, ProfileHandle, ProfileInfoW,
    RpcBindingHandle, RpcCallContext, RpcEndpoint, RpcInterface, RpcProcHandler,
    RpcProtocolSequence, RpcRt4Host, RpcStringBinding, RpcSyntaxId, SuspendRecord,
    SystemBatteryState, SystemPowerCapabilities, SystemPowerInformation, UserEnvHost, UserToken,
    WtsApiHost, WtsConnectStateClass, WtsInfoClass, WtsNotification, WtsProcessInfoW,
    WtsSessionInfoValue, WtsSessionInfoW, DEFAULT_USER_TOKEN, ERROR_ALREADY_EXISTS,
    ERROR_FILE_NOT_FOUND, ERROR_INSUFFICIENT_BUFFER, ERROR_INVALID_DATA, ERROR_INVALID_HANDLE,
    ERROR_INVALID_PARAMETER, ERROR_NOT_FOUND, ERROR_NOT_SUPPORTED, ERROR_NO_SUCH_USER,
    ERROR_SUCCESS, GUID_MAX_POWER_SAVINGS, GUID_MIN_POWER_SAVINGS,
    GUID_PROCESSOR_SETTINGS_SUBGROUP, GUID_PROCTHROTTLEMAX, GUID_PROCTHROTTLEMIN,
    GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT, GUID_TYPICAL_POWER_SAVINGS,
    GUID_VIDEO_POWERDOWN_TIMEOUT, GUID_VIDEO_SUBGROUP, IID_RPC_EPMAPPER, NOTIFY_FOR_ALL_SESSIONS,
    NOTIFY_FOR_THIS_SESSION, PI_APPLYPOLICY, PI_NOUI, RPC_IF_ALLOW_CALLBACKS_WITH_NO_AUTH,
    RPC_IF_ALLOW_LOCAL_ONLY, RPC_IF_ALLOW_SECURE_ONLY, RPC_IF_ALLOW_UNKNOWN_AUTHORITY,
    RPC_IF_AUTOLISTEN, RPC_IF_OLE, RPC_S_ALREADY_REGISTERED, RPC_S_CALL_FAILED,
    RPC_S_DUPLICATE_ENDPOINT, RPC_S_INVALID_BINDING, RPC_S_INVALID_ENDPOINT_FORMAT,
    RPC_S_INVALID_RPC_PROTSEQ, RPC_S_INVALID_STRING_BINDING, RPC_S_INVALID_STRING_UUID,
    RPC_S_OK, RPC_S_PROCNUM_OUT_OF_RANGE, RPC_S_PROTSEQ_NOT_SUPPORTED, RPC_S_SERVER_UNAVAILABLE,
    RPC_S_UNKNOWN_IF, RPC_S_UUID_LOCAL_ONLY, RPC_S_WRONG_KIND_OF_BINDING, SYSTEM_USER_TOKEN,
    WM_WTSSESSION_CHANGE, WTS_CONSOLE_CONNECT, WTS_CONSOLE_DISCONNECT, WTS_CURRENT_SERVER_HANDLE,
    WTS_CURRENT_SESSION, WTS_REMOTE_CONNECT, WTS_REMOTE_DISCONNECT, WTS_SESSION_LOCK,
    WTS_SESSION_LOGOFF, WTS_SESSION_LOGON, WTS_SESSION_UNLOCK,
};

/// Unified host aggregating all 7 core Windows boot and OS operation runtime DLLs.
#[derive(Debug, Clone)]
pub struct BootRuntimesHost {
    pub rpc: RpcRt4Host,
    pub userenv: UserEnvHost,
    pub wts: WtsApiHost,
    pub power: PowrProfHost,
    pub cfgmgr: CfgMgr32Host,
    pub propsys: PropSysHost,
    pub urlmon: UrlMonHost,
}

impl Default for BootRuntimesHost {
    fn default() -> Self {
        Self::new()
    }
}

impl BootRuntimesHost {
    pub fn new() -> Self {
        Self {
            rpc: RpcRt4Host::new(),
            userenv: UserEnvHost::new(),
            wts: WtsApiHost::new(),
            power: PowrProfHost::new(),
            cfgmgr: CfgMgr32Host::new(),
            propsys: PropSysHost::new(),
            urlmon: UrlMonHost::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn rpcrt4_endpoints_bindings_ndr_dispatch_and_uuids() {
        let mut rpc = RpcRt4Host::new();

        // Register endpoints across all 3 protocol sequences.
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncalrpc", 64, "ntsvcs", None),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncacn_np", 64, r"\pipe\svcctl", None),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncacn_ip_tcp", 64, "49152", None),
            RPC_S_OK
        );
        assert_eq!(
            rpc.rpc_server_use_protseq_ep_w("ncalrpc", 64, "ntsvcs", None),
            RPC_S_DUPLICATE_ENDPOINT
        );

        let svcctl_uuid = Guid::parse("367abb81-9844-35f1-ad32-98f038001003").unwrap();
        assert_eq!(
            rpc.rpc_server_register_if_ex(
                RpcSyntaxId::new(svcctl_uuid, 2, 0),
                RPC_IF_AUTOLISTEN | RPC_IF_ALLOW_LOCAL_ONLY,
                64,
                0x4000,
            ),
            RPC_S_OK
        );

        rpc.register_proc_handler(svcctl_uuid, 15, |ctx, payload| {
            let mut resp = Vec::new();
            resp.push(if ctx.is_ndr64 { 64 } else { 32 });
            resp.extend_from_slice(payload);
            Ok(resp)
        });

        let sb = RpcRt4Host::rpc_string_binding_compose_w(
            None,
            "ncalrpc",
            None,
            Some("ntsvcs"),
            None,
        )
        .unwrap();
        assert_eq!(sb, "ncalrpc:[ntsvcs]");
        let binding = rpc.rpc_binding_from_string_binding_w(&sb).unwrap();

        let res2 = rpc.ndr_client_call2(binding, svcctl_uuid, 15, b"OpenSCManagerW");
        assert_eq!(res2.status, RPC_S_OK);
        assert_eq!(res2.output_stub_data[0], 32);
        assert_eq!(&res2.output_stub_data[1..], b"OpenSCManagerW");

        let res3 = rpc.ndr_client_call3(binding, svcctl_uuid, 15, b"StartServiceW");
        assert_eq!(res3.status, RPC_S_OK);
        assert_eq!(res3.output_stub_data[0], 64);
        assert_eq!(&res3.output_stub_data[1..], b"StartServiceW");

        // Unknown proc number fails cleanly.
        let bad = rpc.ndr_client_call2(binding, svcctl_uuid, 99, b"");
        assert_eq!(bad.status, RPC_S_PROCNUM_OUT_OF_RANGE);

        assert_eq!(rpc.rpc_binding_free(binding), RPC_S_OK);
        assert_eq!(rpc.rpc_binding_free(binding), RPC_S_INVALID_BINDING);

        // UUID creation, sequential ordering, and string round-trip.
        let (st_v4, u4) = rpc.uuid_create();
        assert_eq!(st_v4, RPC_S_OK);
        assert_eq!((u4.data3 >> 12) & 0xF, 4);
        let u4_str = RpcRt4Host::uuid_to_string_w(&u4);
        assert_eq!(RpcRt4Host::uuid_from_string_w(&u4_str).unwrap(), u4);

        let (st_s1, s1) = rpc.uuid_create_sequential();
        let (st_s2, s2) = rpc.uuid_create_sequential();
        assert_eq!(st_s1, RPC_S_OK);
        assert_eq!(st_s2, RPC_S_OK);
        assert_eq!((s1.data3 >> 12) & 0xF, 1);
        assert_eq!(s2.data1, s1.data1 + 1);
    }

    #[test]
    fn userenv_profile_lifecycle_and_environment_expansion() {
        let mut userenv = UserEnvHost::new();

        assert_eq!(userenv.get_profiles_directory_w(), r"C:\Users");
        assert_eq!(
            userenv.get_user_profile_directory_w(DEFAULT_USER_TOKEN).unwrap(),
            r"C:\Users\User"
        );

        let mut pinfo = ProfileInfoW::new("User");
        let h_prof = userenv
            .load_user_profile_w(DEFAULT_USER_TOKEN, &mut pinfo)
            .unwrap();
        assert_ne!(h_prof, ProfileHandle(0));
        assert!(userenv.is_profile_loaded(DEFAULT_USER_TOKEN));

        let mut inherit = BTreeMap::new();
        inherit.insert("VIBEOS_BUILD".into(), "wave114".into());
        let (env_h, utf16_block) = userenv
            .create_environment_block(Some(DEFAULT_USER_TOKEN), Some(&inherit))
            .unwrap();
        assert!(utf16_block.ends_with(&[0, 0]));
        let env_map = userenv.env_block_map(env_h).unwrap();
        assert_eq!(env_map.get("USERNAME").unwrap(), "User");
        assert_eq!(env_map.get("VIBEOS_BUILD").unwrap(), "wave114");

        let expanded = userenv
            .expand_environment_strings_for_user_w(
                Some(DEFAULT_USER_TOKEN),
                r"%USERPROFILE%\Desktop\%UNKNOWN_VAR%",
            )
            .unwrap();
        assert_eq!(expanded, r"C:\Users\User\Desktop\%UNKNOWN_VAR%");

        userenv.destroy_environment_block(env_h).unwrap();
        assert_eq!(
            userenv.destroy_environment_block(env_h),
            Err(ERROR_INVALID_HANDLE)
        );

        userenv
            .unload_user_profile(DEFAULT_USER_TOKEN, h_prof)
            .unwrap();
        assert!(!userenv.is_profile_loaded(DEFAULT_USER_TOKEN));
    }

    #[test]
    fn wtsapi32_sessions_processes_notifications_and_logoff() {
        let mut wts = WtsApiHost::new();

        let sessions = wts.wts_enumerate_sessions_w();
        assert_eq!(sessions.len(), 2);
        assert_eq!(sessions[0].session_id, 0);
        assert_eq!(sessions[1].session_id, 1);

        let procs = wts.wts_enumerate_processes_w();
        assert!(procs.iter().any(|p| p.process_name == "explorer.exe" && p.session_id == 1));
        assert!(procs.iter().any(|p| p.process_name == "services.exe" && p.session_id == 0));

        assert_eq!(
            wts.wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::UserName)
                .unwrap(),
            WtsSessionInfoValue::Str("User".into())
        );
        assert_eq!(
            wts.wts_query_session_information_w(1, WtsInfoClass::ConnectState)
                .unwrap(),
            WtsSessionInfoValue::ConnectState(WtsConnectStateClass::Active)
        );

        wts.wts_register_session_notification(0x1234, NOTIFY_FOR_ALL_SESSIONS)
            .unwrap();
        wts.wts_disconnect_session(1, true).unwrap();
        assert_eq!(
            wts.wts_query_session_information_w(1, WtsInfoClass::ConnectState)
                .unwrap(),
            WtsSessionInfoValue::ConnectState(WtsConnectStateClass::Disconnected)
        );

        let notes = wts.drain_notifications();
        assert_eq!(notes.len(), 1);
        assert_eq!(notes[0].hwnd, 0x1234);
        assert_eq!(notes[0].event_code, WTS_CONSOLE_DISCONNECT);

        wts.wts_logoff_session(1, true).unwrap();
        let notes2 = wts.drain_notifications();
        assert_eq!(notes2.len(), 1);
        assert_eq!(notes2[0].event_code, WTS_SESSION_LOGOFF);
        assert!(wts
            .wts_enumerate_processes_w()
            .iter()
            .all(|p| p.session_id != 1));

        wts.wts_unregister_session_notification(0x1234).unwrap();
    }

    #[test]
    fn powrprof_schemes_nt_power_info_and_suspend() {
        let mut power = PowrProfHost::new();

        assert_eq!(power.power_get_active_scheme(), GUID_TYPICAL_POWER_SAVINGS);
        assert_eq!(
            power
                .power_read_ac_value_index(None, GUID_VIDEO_SUBGROUP, GUID_VIDEO_POWERDOWN_TIMEOUT)
                .unwrap(),
            600
        );

        power.power_set_active_scheme(GUID_MIN_POWER_SAVINGS).unwrap();
        assert_eq!(power.active_scheme_name(), "High performance");
        assert_eq!(
            power
                .power_read_ac_value_index(None, GUID_SLEEP_SUBGROUP, GUID_STANDBY_TIMEOUT)
                .unwrap(),
            0
        );

        power.power_set_active_scheme(GUID_MAX_POWER_SAVINGS).unwrap();
        let NtPowerInfoOutput::ProcessorInfo(cpus) = power
            .call_nt_power_information(PowerInformationLevel::ProcessorInformation)
            .unwrap()
        else {
            panic!("expected ProcessorInfo");
        };
        assert_eq!(cpus.len(), 4);
        assert_eq!(cpus[0].mhz_limit, (3600 * 70) / 100);

        let caps = power.get_pwr_capabilities();
        assert!(caps.system_s3 && caps.system_s4 && caps.ac_on_line);

        let s3 = power.set_suspend_state(false, false, false).unwrap();
        assert_eq!(s3.acpi_state, 3);
        let s4 = power.set_suspend_state(true, false, true).unwrap();
        assert_eq!(s4.acpi_state, 4);
        assert_eq!(power.suspend_history().len(), 2);
    }

    #[test]
    fn cfgmgr32_pnp_device_tree_traversal_and_properties() {
        let cfg = CfgMgr32Host::new();

        let root = cfg.cm_locate_devnode_w(None, CM_LOCATE_DEVNODE_NORMAL).unwrap();
        assert_eq!(cfg.cm_get_device_id_w(root).unwrap(), r"HTREE\ROOT\0");

        let hal = cfg.cm_get_child(root).unwrap();
        assert_eq!(cfg.cm_get_device_id_w(hal).unwrap(), r"ROOT\ACPI_HAL\0000");
        assert_eq!(cfg.cm_get_parent(hal).unwrap(), root);

        // Walk all children under ACPI_HAL via CM_Get_Child + CM_Get_Sibling.
        let mut child_ids = Vec::new();
        let mut cur = cfg.cm_get_child(hal).unwrap();
        loop {
            child_ids.push(cfg.cm_get_device_id_w(cur).unwrap());
            match cfg.cm_get_sibling(cur) {
                Ok(next) => cur = next,
                Err(CR_NO_SUCH_DEVNODE) => break,
                Err(e) => panic!("unexpected sibling error: {e}"),
            }
        }
        assert_eq!(child_ids.len(), 6);
        assert!(child_ids.iter().any(|id| id.contains("VEN_80EE&DEV_BEEF")));
        assert!(child_ids.iter().any(|id| id.contains("VEN_80EE&DEV_CAFE")));
        assert!(child_ids.iter().any(|id| id.contains("VEN_8086&DEV_7111")));
        assert!(child_ids.iter().any(|id| id.contains("VID_0627&PID_0001")));
        assert!(child_ids.iter().any(|id| id.contains("PNP0303")));
        assert!(child_ids.iter().any(|id| id.contains("PNP0F13")));

        let pci_list = cfg
            .cm_get_device_id_list_w(Some("PCI"), CM_GETIDLIST_FILTER_ENUMERATOR)
            .unwrap();
        assert_eq!(pci_list.len(), 3);

        let svga = cfg
            .cm_locate_devnode_w(Some(r"PCI\VEN_80EE&DEV_BEEF"), CM_LOCATE_DEVNODE_NORMAL)
            .unwrap();
        let (status, problem) = cfg.cm_get_devnode_status(svga).unwrap();
        assert_ne!(status & DN_STARTED, 0);
        assert_eq!(problem, 0);
        assert_eq!(
            cfg.cm_get_devnode_property_w(svga, &DEVPKEY_DEVICE_SERVICE)
                .unwrap(),
            DevPropValue::String("VBoxWddm".into())
        );
    }

    #[test]
    fn propsys_canonical_keys_and_property_store() {
        let mut ps = PropSysHost::new();

        let k_name = ps
            .ps_get_property_key_from_name("System.ItemNameDisplay")
            .unwrap();
        let k_size = ps.ps_get_property_key_from_name("System.Size").unwrap();
        let k_mod = ps
            .ps_get_property_key_from_name("System.DateModified")
            .unwrap();
        let k_type = ps
            .ps_get_property_key_from_name("System.ItemTypeText")
            .unwrap();
        let k_aumid = ps
            .ps_get_property_key_from_name("System.AppUserModel.ID")
            .unwrap();
        assert_eq!(k_name, PKEY_ITEM_NAME_DISPLAY);
        assert_eq!(k_size, PKEY_SIZE);
        assert_eq!(k_mod, PKEY_DATE_MODIFIED);
        assert_eq!(k_type, PKEY_ITEM_TYPE_TEXT);
        assert_eq!(k_aumid, PKEY_APP_USER_MODEL_ID);
        assert_eq!(
            ps.ps_get_property_key_from_name("System.DoesNotExist"),
            Err(TYPE_E_ELEMENTNOTFOUND)
        );

        let store_id = ps.ps_create_memory_property_store();
        let store = ps.store_mut(store_id).unwrap();
        store
            .set_value(k_name, PropValue::String("explorer.exe".into()))
            .unwrap();
        store.set_value(k_size, PropValue::U64(4_821_504)).unwrap();
        store
            .set_value(k_aumid, PropValue::String("Microsoft.Windows.Explorer".into()))
            .unwrap();

        assert!(store.is_dirty());
        assert_eq!(store.get_count(), 3);
        assert_eq!(
            store.get_value(&k_name),
            PropValue::String("explorer.exe".into())
        );
        // Not committed yet.
        assert_eq!(store.get_committed_value(&k_name), PropValue::Empty);

        store.commit().unwrap();
        assert!(!store.is_dirty());
        assert_eq!(
            store.get_committed_value(&k_name),
            PropValue::String("explorer.exe".into())
        );

        let first_key = store.get_at(0).unwrap();
        assert_ne!(store.get_value(&first_key), PropValue::Empty);
    }

    #[test]
    fn urlmon_mime_sniffing_security_zones_ua_and_monikers() {
        let mut urlmon = UrlMonHost::new();

        // Magic-byte MIME sniffing across all 10 required formats.
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"\x89PNG\r\n\x1a\nxxxx"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/png"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"\xFF\xD8\xFF\xE0JFIF"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/jpeg"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"GIF89a\x01\x00"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/gif"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"BM\x36\x00\x00\x00"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/bmp"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"RIFF\x24\x00\x00\x00WEBP"), None, FMFD_DEFAULT)
                .unwrap(),
            "image/webp"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"  <!DOCTYPE html><html>"), None, FMFD_DEFAULT)
                .unwrap(),
            "text/html"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"<?xml version=\"1.0\"?>"), None, FMFD_DEFAULT)
                .unwrap(),
            "text/xml"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"%PDF-1.7\n"), None, FMFD_DEFAULT)
                .unwrap(),
            "application/pdf"
        );
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(b"PK\x03\x04\x14\x00"), None, FMFD_DEFAULT)
                .unwrap(),
            "application/x-zip-compressed"
        );
        let mut pe_stub = vec![0u8; 72];
        pe_stub[0] = b'M';
        pe_stub[1] = b'Z';
        pe_stub[60..64].copy_from_slice(&64u32.to_le_bytes());
        pe_stub[64..68].copy_from_slice(b"PE\0\0");
        assert_eq!(
            urlmon
                .find_mime_from_data(None, Some(&pe_stub), None, FMFD_DEFAULT)
                .unwrap(),
            "application/x-msdownload"
        );

        // Security Zones
        urlmon
            .security_manager_mut()
            .set_zone_mapping(UrlZone::Trusted, "*.vibeos.internal")
            .unwrap();
        urlmon
            .security_manager_mut()
            .set_zone_mapping(UrlZone::Restricted, "malware.example")
            .unwrap();
        let sec = urlmon.co_internet_create_security_manager();
        assert_eq!(
            sec.map_url_to_zone(r"C:\Windows\explorer.exe").unwrap(),
            UrlZone::LocalMachine
        );
        assert_eq!(
            sec.map_url_to_zone("http://intranet/portal").unwrap(),
            UrlZone::Intranet
        );
        assert_eq!(
            sec.map_url_to_zone("https://app.vibeos.internal/").unwrap(),
            UrlZone::Trusted
        );
        assert_eq!(
            sec.map_url_to_zone("https://example.com/").unwrap(),
            UrlZone::Internet
        );
        assert_eq!(
            sec.map_url_to_zone("http://malware.example/").unwrap(),
            UrlZone::Restricted
        );
        assert_eq!(
            sec.process_url_action("http://malware.example/", URLACTION_SCRIPT_RUN)
                .unwrap(),
            URLPOLICY_DISALLOW
        );

        // User-Agent & Monikers
        let ua = urlmon.obtain_user_agent_string(None);
        assert!(ua.contains("Trident/7.0"));

        let base = urlmon
            .create_url_moniker_ex(None, "https://vibeos.dev/apps/shell/index.html", URL_MK_UNIFORM)
            .unwrap();
        let rel = urlmon
            .create_url_moniker_ex(Some(base), "../assets/icon.png", URL_MK_UNIFORM)
            .unwrap();
        assert_eq!(
            urlmon.moniker(rel).unwrap().display_name,
            "https://vibeos.dev/apps/assets/icon.png"
        );
    }

    #[test]
    fn boot_runtimes_host_end_to_end_session_boot() {
        let mut host = BootRuntimesHost::new();

        // Verify all 7 subsystems cooperate during a simulated Windows user session boot.
        let mut pinfo = ProfileInfoW::new("User");
        let h_prof = host
            .userenv
            .load_user_profile_w(DEFAULT_USER_TOKEN, &mut pinfo)
            .unwrap();
        let desktop_path = host
            .userenv
            .expand_environment_strings_for_user_w(Some(DEFAULT_USER_TOKEN), r"%USERPROFILE%\Desktop")
            .unwrap();
        assert_eq!(desktop_path, r"C:\Users\User\Desktop");

        let active_user = host
            .wts
            .wts_query_session_information_w(WTS_CURRENT_SESSION, WtsInfoClass::UserName)
            .unwrap();
        assert_eq!(active_user, WtsSessionInfoValue::Str("User".into()));

        let store_id = host.propsys.ps_create_memory_property_store();
        let k_path = host
            .propsys
            .ps_get_property_key_from_name("System.ItemPathDisplay")
            .unwrap();
        host.propsys
            .store_mut(store_id)
            .unwrap()
            .set_value(k_path, PropValue::String(desktop_path.clone()))
            .unwrap();
        host.propsys.store_mut(store_id).unwrap().commit().unwrap();

        let zone = host
            .urlmon
            .co_internet_create_security_manager()
            .map_url_to_zone(&desktop_path)
            .unwrap();
        assert_eq!(zone, UrlZone::LocalMachine);

        let svga = host
            .cfgmgr
            .cm_locate_devnode_w(Some(r"PCI\VEN_80EE&DEV_BEEF\0"), CM_LOCATE_DEVNODE_NORMAL)
            .unwrap();
        assert_eq!(
            host.cfgmgr
                .cm_get_devnode_property_w(svga, &DEVPKEY_DEVICE_CLASS)
                .unwrap(),
            DevPropValue::String("Display".into())
        );

        assert_eq!(
            host.power.power_get_active_scheme(),
            GUID_TYPICAL_POWER_SAVINGS
        );
        assert!(host.rpc.endpoints().len() >= 3);

        host.userenv
            .unload_user_profile(DEFAULT_USER_TOKEN, h_prof)
            .unwrap();
    }
}
