use std::fs;
use std::path::Path;

use vibe_win::help::{StompWebViewBridge, WEBVIEW2_RUNTIME_VERSION, WebView2Host, compare_browser_versions};
use vibe_win::media_codec_dlls::{DmoMediaType, MsDmoRuntime, S_OK};
use vibe_win::pe_native_loader::{
    DllMainReason, LoadedModuleKind, NativeModuleLinker, PeFormat, ProcLookup,
};

const STAGE_DIR: &str = "/tmp/roblox-studio-build/stage/RobloxStudio";

const LOCAL_DLLS: &[&str] = &[
    "Qt5Core.dll",
    "Qt5Gui.dll",
    "Qt5Widgets.dll",
    "Qt5Network.dll",
    "Qt5Qml.dll",
    "Qt5QmlModels.dll",
    "Qt5Quick.dll",
    "Qt5Xml.dll",
    "QtitanBase.dll",
    "QtitanDocking.dll",
    "QtitanRibbon.dll",
    "libfbxsdk.dll",
    "sgCore.dll",
];

#[test]
fn roblox_studio_pe32_load_and_full_import_resolution() {
    let stage = Path::new(STAGE_DIR);
    let exe_path = stage.join("RobloxStudioBeta.exe");
    assert!(
        exe_path.is_file(),
        "missing real staged binary: {}",
        exe_path.display()
    );

    let mut linker = NativeModuleLinker::with_vibe_win_defaults();

    // Register all real local DLLs present in the RobloxStudio staging directory.
    for dll in LOCAL_DLLS {
        let path = stage.join(dll);
        let bytes = fs::read(&path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
        linker.register_image(dll, bytes);
    }

    // Register the real RobloxStudioBeta.exe PE32 binary (94.9 MB).
    let exe_bytes = fs::read(&exe_path)
        .unwrap_or_else(|e| panic!("failed to read {}: {e}", exe_path.display()));
    linker.register_image("RobloxStudioBeta.exe", exe_bytes);

    // Load RobloxStudioBeta.exe, recursively loading all 13 local DLLs + binding every IAT entry.
    let exe_handle = linker
        .ldr_load_dll("RobloxStudioBeta.exe")
        .expect("RobloxStudioBeta.exe and all local DLLs must resolve 100% of imports");
    assert_ne!(exe_handle, 0);

    // Verify mapped PE32 image, entry point VA, TLS directory, and bound IAT slots.
    let (entry_rva, entry_va) = {
        let exe_mod = linker
            .get_module(exe_handle)
            .expect("loaded RobloxStudioBeta.exe module must be registered");
        let LoadedModuleKind::Pe(pe_mod) = &exe_mod.kind else {
            panic!("expected PE image for RobloxStudioBeta.exe");
        };
        assert_eq!(pe_mod.mapped.format, PeFormat::Pe32);
        assert_ne!(pe_mod.pe.optional.address_of_entry_point, 0);
        assert!(pe_mod.pe.tls.is_some(), "expected TLS directory on RobloxStudioBeta.exe");
        (
            pe_mod.pe.optional.address_of_entry_point,
            pe_mod.mapped.entry_point_va,
        )
    };

    let mut total_dll_descs = 0usize;
    let mut total_iat_entries = 0usize;
    let mut bound_nonzero = 0usize;

    let mut all_modules: Vec<&str> = Vec::with_capacity(LOCAL_DLLS.len() + 1);
    all_modules.extend_from_slice(LOCAL_DLLS);
    all_modules.push("RobloxStudioBeta.exe");

    for mod_name in &all_modules {
        let m = linker
            .get_module_by_name(mod_name)
            .unwrap_or_else(|| panic!("module {mod_name} was not loaded"));
        assert!(
            m.dll_main_attached,
            "module {mod_name} did not complete DLL_PROCESS_ATTACH"
        );
        let LoadedModuleKind::Pe(pm) = &m.kind else {
            panic!("expected PE module for {mod_name}");
        };
        for desc in &pm.pe.imports {
            total_dll_descs += 1;
            for entry in &desc.entries {
                total_iat_entries += 1;
                let va = pm
                    .mapped
                    .read_pointer_at_rva(entry.iat_rva)
                    .unwrap_or_else(|e| {
                        panic!("failed reading IAT at 0x{:X} in {mod_name}: {e}", entry.iat_rva)
                    });
                assert_ne!(va, 0, "unbound IAT slot 0x{:X} in {mod_name} ({})", entry.iat_rva, desc.dll_name);
                bound_nonzero += 1;
            }
        }
    }

    assert_eq!(bound_nonzero, total_iat_entries);
    assert!(
        total_iat_entries >= 15_000,
        "expected >= 15000 bound IAT entries across RobloxStudioBeta.exe + local DLLs, got {total_iat_entries}"
    );

    // Verify DllMain(DLL_PROCESS_ATTACH) order ended with RobloxStudioBeta.exe.
    let events = linker.dll_main_log();
    assert!(!events.is_empty());
    let last = events.last().unwrap();
    assert_eq!(last.module_name, "robloxstudiobeta.exe");
    assert_eq!(last.reason, DllMainReason::ProcessAttach);

    // Verify msdmo.dll exports resolve and execute cleanly via MsDmoRuntime.
    let msdmo = linker.ldr_load_dll("msdmo.dll").expect("msdmo.dll must load");
    assert_ne!(
        linker
            .ldr_get_procedure_address(msdmo, ProcLookup::ByName("MoInitMediaType"))
            .unwrap(),
        0
    );
    assert_ne!(
        linker
            .ldr_get_procedure_address(msdmo, ProcLookup::ByName("MoFreeMediaType"))
            .unwrap(),
        0
    );
    let mut dmo = MsDmoRuntime::new();
    let mut mt = DmoMediaType::default();
    assert_eq!(dmo.mo_init_media_type(&mut mt, 40), S_OK);
    assert_eq!(mt.cb_format, 40);
    assert_ne!(mt.pb_format, 0);
    assert_eq!(dmo.mo_free_media_type(&mut mt), S_OK);
    assert_eq!(mt.pb_format, 0);

    // Verify WebView2Loader.dll exports resolve and execute cleanly via WebView2Host + STomp bridge.
    let wv2_dll = linker
        .ldr_load_dll("WebView2Loader.dll")
        .expect("WebView2Loader.dll must load");
    for sym in [
        "GetAvailableCoreWebView2BrowserVersionString",
        "CreateCoreWebView2EnvironmentWithOptions",
        "CompareBrowserVersions",
    ] {
        assert_ne!(
            linker
                .ldr_get_procedure_address(wv2_dll, ProcLookup::ByName(sym))
                .unwrap(),
            0,
            "missing WebView2Loader.dll export {sym}"
        );
    }

    let mut host = WebView2Host::new();
    let ver = host
        .get_available_core_webview2_browser_version_string(None)
        .unwrap();
    assert_eq!(ver, WEBVIEW2_RUNTIME_VERSION);
    assert_eq!(compare_browser_versions(&ver, "132.0.0.0").unwrap(), 1);
    assert_eq!(compare_browser_versions(&ver, &ver).unwrap(), 0);
    assert_eq!(compare_browser_versions("120.0.0.0", &ver).unwrap(), -1);

    let bridge = StompWebViewBridge::default();
    let env_id = host
        .create_core_webview2_environment_with_options(None, None, Some(&bridge), None)
        .unwrap();
    let env = host.environment(env_id).unwrap();
    assert_eq!(env.stomp_bridge.as_ref(), Some(&bridge));
    assert!(env.additional_browser_arguments.contains("--stomp-bridge=/stomp/"));
    assert!(env.additional_browser_arguments.contains("--wisp-relay=wss://wisp.baby/"));

    println!(
        "MILESTONE: RobloxStudioBeta.exe loaded at 0x{exe_handle:08X}, entry_rva=0x{entry_rva:08X}, entry_va=0x{entry_va:08X}, modules={}, import_descs={total_dll_descs}, iat_bound={bound_nonzero}/{total_iat_entries}",
        all_modules.len(),
    );
}
