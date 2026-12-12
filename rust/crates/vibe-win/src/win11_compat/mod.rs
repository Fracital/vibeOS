//! Windows 11 compatibility DLLs for vibeOS.
//!
//! Modules:
//! - [`shell_storage`]: `shcore.dll` (DPI awareness, `SHCreateMemStream`),
//!   `propsys.dll` (`PropertyKey`, `PropVariant`, `PropertyStore`, canonical names),
//!   and `windows.storage.dll` (`KnownFolders`, `StorageFolder`/`StorageFile`).
//! - [`oleaut_cab`]: `oleaut32.dll` (`BStr`, `Variant`, `SafeArray`, `IDispatch`)
//!   and `cabinet.dll` (`MSCF` `.cab` builder/parser with stored + MSZIP framing).
//! - [`sys_dlls`]: `samlib.dll` (`SamDb`), `ncrypt.dll` (`NCryptKsp`),
//!   `version.dll` (`VersionInfo`), `psapi.dll` (`PsApi`), `wtsapi32.dll` (`WtsApi32`),
//!   and `powrprof.dll` (`PowrProf`).

pub mod oleaut_cab;
pub mod shell_storage;
pub mod sys_dlls;

pub use oleaut_cab::{
    BStr, CabCompression, CabError, CabinetArchive, CabinetBuilder, CfDataBlock, CfFile, CfFolder,
    CfHeader, DispParams, DynamicDispatch, IDispatch, MSCF_SIGNATURE, OleAut32, SafeArray,
    SafeArrayBound, Variant, cfdata_checksum, csum_compute,
};
pub use shell_storage::{
    DeviceScaleFactor, Guid, IStream, KnownFolder, MemStream, MonitorDpiInfo, MonitorDpiType,
    PROCESS_PER_MONITOR_DPI_AWARE_V2, ProcessDpiAwareness, PropSys, PropVariant, PropertyKey,
    PropertyStore, Shcore, StatStg, StorageFile, StorageFolder, StorageItem, StreamSeek,
    WindowsStorage,
};
pub use sys_dlls::{
    GUID_MAX_POWER_SAVINGS, GUID_MIN_POWER_SAVINGS, GUID_TYPICAL_POWER_SAVINGS, NCryptAlgorithm,
    NCryptKeyHandle, NCryptKsp, NCryptProvHandle, NtPowerInfoOutput, PowerInformationLevel,
    PowrProf, ProcessMemoryCountersEx, ProcessModuleInfo, ProcessorPowerInformation, PsApi,
    PsProcessRecord, SamDb, SamDomain, SamHandle, SamUserEntry, Sid, SidNameUse,
    SystemPowerCapabilities, SystemPowerInformation, SystemPowerStatus, VS_FFI_SIGNATURE,
    VerQueryValueResult, VersionInfo, VersionResource, VsFixedFileInfo, WtsApi32, WtsConnectState,
    WtsInfoClass, WtsQueryValue, WtsSessionInfo,
};

#[cfg(test)]
mod integration_tests {
    use super::oleaut_cab::*;
    use super::shell_storage::*;
    use super::sys_dlls::*;

    #[test]
    fn end_to_end_storage_cab_stream_and_ncrypt_signature() {
        // 1. Resolve active console user via WTS and verify account exists in SAM.
        let wts = WtsApi32::new();
        let active_sid = wts.wts_get_active_console_session_id();
        let user_name = match wts
            .wts_query_session_information(active_sid, WtsInfoClass::UserName)
            .unwrap()
        {
            WtsQueryValue::String(s) => s,
            _ => panic!("expected user name"),
        };

        let mut sam = SamDb::new("VIBEOS-PC");
        let srv = sam.sam_connect(None).unwrap();
        let dom_sid = sam
            .sam_lookup_domain_in_sam_server(srv, "VIBEOS-PC")
            .unwrap();
        let dom = sam.sam_open_domain(srv, &dom_sid).unwrap();
        let looked = sam
            .sam_lookup_names_in_domain(dom, &[user_name.as_str()])
            .unwrap();
        assert_eq!(looked[0].1, SidNameUse::User);

        // 2. Create a file in WindowsStorage KnownFolders::Downloads and read its PropSys metadata.
        let mut storage = WindowsStorage::new(&user_name);
        let downloads = storage.get_known_folder_mut(KnownFolder::Downloads);
        downloads.create_file("package.txt", b"win11 package content".to_vec(), 999);
        let file = storage
            .get_file_from_path("C:\\Users\\vida\\Downloads\\package.txt")
            .unwrap();

        let propsys = PropSys::new();
        let size_prop = propsys
            .get_by_name(&file.properties, "System.Size")
            .unwrap();
        assert_eq!(size_prop, PropVariant::U8(file.content.len() as u64));

        // 3. Pack the file into an MSZIP .cab archive and write it into a shcore MemStream.
        let mut cab_builder = CabinetBuilder::new();
        cab_builder
            .set_compression(CabCompression::MsZip)
            .add_file(&file.name, file.content.clone());
        let cab_bytes = cab_builder.build();

        let shcore = Shcore::new();
        let mut stream = shcore.sh_create_mem_stream(None);
        stream.write(&cab_bytes).unwrap();
        assert_eq!(stream.stat().unwrap().cb_size, cab_bytes.len() as u64);
        stream.seek(0, StreamSeek::Set).unwrap();
        let mut read_back = vec![0u8; cab_bytes.len()];
        stream.read(&mut read_back).unwrap();

        let parsed_cab = CabinetArchive::parse(&read_back).unwrap();
        parsed_cab.verify_checksums().unwrap();
        assert_eq!(parsed_cab.extract_file("package.txt").unwrap(), file.content);

        // 4. Sign the archive bytes with NCryptKsp and verify.
        let mut ksp = NCryptKsp::new();
        let prov = ksp.ncrypt_open_storage_provider(None).unwrap();
        let key = ksp
            .ncrypt_create_persisted_key(prov, "RSA", Some("cab-signer"), 0)
            .unwrap();
        ksp.ncrypt_finalize_key(key).unwrap();
        let sig = ksp.ncrypt_sign_hash(key, &read_back[..36]).unwrap();
        ksp.ncrypt_verify_signature(key, &read_back[..36], &sig)
            .unwrap();
    }

    #[test]
    fn oleaut_dispatch_queries_version_psapi_and_power() {
        let vi = VersionInfo::new();
        let psapi = PsApi::new();
        let pwr = PowrProf::new();

        let ntdll_ver = match VersionInfo::ver_query_value(
            vi.get_file_version_info("ntdll.dll").unwrap(),
            "\\StringFileInfo\\040904B0\\FileVersion",
        )
        .unwrap()
        {
            VerQueryValueResult::String(s) => s,
            _ => panic!("expected FileVersion string"),
        };

        let mut obj = DynamicDispatch::new();
        obj.register_property("NtDllVersion", Variant::BStr(BStr::sys_alloc_string(&ntdll_ver)));
        obj.register_property(
            "ProcessCount",
            Variant::I4(psapi.enum_processes().len() as i32),
        );
        obj.register_property(
            "AcOnline",
            Variant::Bool(pwr.get_system_power_status().ac_line_status == 1),
        );

        let ids = obj
            .get_ids_of_names(&["NtDllVersion", "ProcessCount", "AcOnline"])
            .unwrap();
        let v_ver = obj
            .invoke(ids[0], DISPATCH_PROPERTYGET, &DispParams::default())
            .unwrap();
        let v_cnt = obj
            .invoke(ids[1], DISPATCH_PROPERTYGET, &DispParams::default())
            .unwrap();
        let v_ac = obj
            .invoke(ids[2], DISPATCH_PROPERTYGET, &DispParams::default())
            .unwrap();

        assert_eq!(
            v_ver,
            Variant::BStr(BStr::sys_alloc_string("10.0.26100.1"))
        );
        assert_eq!(v_cnt, Variant::I4(2));
        assert_eq!(v_ac, Variant::Bool(true));
    }
}
