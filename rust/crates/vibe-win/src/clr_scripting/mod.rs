//! Windows scripting engines and .NET CLR hosting/metadata layer for vibeOS.
//!
//! Modules:
//! - [`wsh_powershell`]: `wscript.exe`/`cscript.exe` Windows Script Host (`WScript.Shell`,
//!   `Scripting.FileSystemObject`, `WScript.Network`) and `powershell.exe`/`pwsh`
//!   mini-pipeline and cmdlet engine.
//! - [`mscoree_clr`]: `mscoree.dll` CLR Host (`CLRCreateInstance`, `CorBindToRuntimeEx`,
//!   AppDomain manager, GAC strong-name lookup) and ECMA-335 `IMAGE_COR20_HEADER` / `BSJB`
//!   metadata root and stream directory parser.

pub mod mscoree_clr;
pub mod wsh_powershell;

pub use mscoree_clr::{
    AppDomain, AppDomainManager, AssemblyName, CLASS_E_CLASSNOTAVAILABLE, CLR_E_SHIM_RUNTIMELOAD,
    CLSID_CLR_META_HOST, CLSID_CLR_RUNTIME_HOST, CLSID_COR_RUNTIME_HOST, COMIMAGE_FLAGS_32BITPREFERRED,
    COMIMAGE_FLAGS_32BITREQUIRED, COMIMAGE_FLAGS_IL_LIBRARY, COMIMAGE_FLAGS_ILONLY,
    COMIMAGE_FLAGS_NATIVE_ENTRYPOINT, COMIMAGE_FLAGS_STRONGNAMESIGNED,
    COMIMAGE_FLAGS_TRACKDEBUGDATA, COR_E_FILENOTFOUND, CliMetadataParser, CliMetadataRoot,
    CliParseError, CliStreamHeader, CliTablesHeader, ClrError, ClrFlavor, ClrHost,
    ClrInstanceKind, ClrRuntimeBinding, ClrRuntimeInfo, E_NOINTERFACE, GacCache, GacEntry, Guid,
    IID_ICLR_META_HOST, IID_ICLR_RUNTIME_HOST, IID_ICLR_RUNTIME_INFO, IID_ICOR_RUNTIME_HOST,
    IMAGE_COR20_HEADER_SIZE, ImageCor20Header, ImageDataDirectory, METADATA_ROOT_SIGNATURE,
    ParsedCliImage, S_OK,
};
pub use wsh_powershell::{
    FileSystemObject, FsEntry, PowerShellEngine, PsArg, PsError, PsObject, PsPipeline,
    PsPipelineStage, PsProcess, PsService, PsToken, PsValue, RegValue, TextStream, TextStreamMode,
    WshError, WshExecResult, WshHostMode, WshNetwork, WshRuntime, WshShortcut, WshShell,
    normalize_reg_path, normalize_win_path, parse_pipeline, tokenize_powershell, wildcard_match,
};

#[cfg(test)]
mod integration_tests {
    use super::*;

    /// Build a minimal valid PE32+ image whose DataDirectory[14] points to an
    /// `IMAGE_COR20_HEADER` and a `BSJB` metadata root in `.text`.
    fn build_synthetic_dotnet_pe(version_string: &str) -> Vec<u8> {
        let strings = b"\0HelloWorld\0Main\0";
        let blob = [0x00u8, 0x02, 0x00, 0x01];
        let guid = Guid::new(1, 2, 3, [4, 5, 6, 7, 8, 9, 10, 11]).to_le_bytes();
        let us = [0x00u8, 0x07, b'O', 0, b'k', 0, b'!', 0, 0x00];
        let mut tables = vec![0u8; 24];
        tables[4] = 2;
        tables[8..16].copy_from_slice(&1u64.to_le_bytes()); // Module table
        tables.extend_from_slice(&1u32.to_le_bytes());

        let md = CliMetadataParser::build_metadata_root(
            version_string,
            &[
                ("#~", &tables),
                ("#Strings", strings),
                ("#Blob", &blob),
                ("#GUID", &guid),
                ("#US", &us),
            ],
        );

        let text_rva: u32 = 0x2000;
        let text_raw_ptr: usize = 0x200;
        let cor20_rva: u32 = text_rva;
        let md_rva: u32 = text_rva + 0x80;

        let cor20 = ImageCor20Header {
            cb: 72,
            major_runtime_version: 2,
            minor_runtime_version: 5,
            meta_data: ImageDataDirectory {
                virtual_address: md_rva,
                size: md.len() as u32,
            },
            flags: COMIMAGE_FLAGS_ILONLY | COMIMAGE_FLAGS_STRONGNAMESIGNED,
            entry_point_token_or_rva: 0x0600_0001,
            resources: ImageDataDirectory::default(),
            strong_name_signature: ImageDataDirectory::default(),
            code_manager_table: ImageDataDirectory::default(),
            vtable_fixups: ImageDataDirectory::default(),
            export_address_table_jumps: ImageDataDirectory::default(),
            managed_native_header: ImageDataDirectory::default(),
        };

        let section_raw_size = 0x200 + md.len();
        let mut pe = vec![0u8; text_raw_ptr + section_raw_size];

        // DOS header
        pe[0..2].copy_from_slice(b"MZ");
        let pe_off: usize = 0x80;
        pe[0x3C..0x40].copy_from_slice(&(pe_off as u32).to_le_bytes());

        // PE signature + COFF header
        pe[pe_off..pe_off + 4].copy_from_slice(b"PE\0\0");
        pe[pe_off + 6..pe_off + 8].copy_from_slice(&1u16.to_le_bytes()); // 1 section
        let opt_size: u16 = 240; // PE32+ optional header size
        pe[pe_off + 20..pe_off + 22].copy_from_slice(&opt_size.to_le_bytes());

        // PE32+ Optional header
        let opt_off = pe_off + 24;
        pe[opt_off..opt_off + 2].copy_from_slice(&0x020Bu16.to_le_bytes()); // PE32+
        // DataDirectory[14] at opt_off + 112 + 14*8
        let clr_dir = opt_off + 112 + 14 * 8;
        pe[clr_dir..clr_dir + 4].copy_from_slice(&cor20_rva.to_le_bytes());
        pe[clr_dir + 4..clr_dir + 8].copy_from_slice(&72u32.to_le_bytes());

        // Section header `.text`
        let sec_off = opt_off + opt_size as usize;
        pe[sec_off..sec_off + 5].copy_from_slice(b".text");
        pe[sec_off + 8..sec_off + 12].copy_from_slice(&(section_raw_size as u32).to_le_bytes());
        pe[sec_off + 12..sec_off + 16].copy_from_slice(&text_rva.to_le_bytes());
        pe[sec_off + 16..sec_off + 20].copy_from_slice(&(section_raw_size as u32).to_le_bytes());
        pe[sec_off + 20..sec_off + 24].copy_from_slice(&(text_raw_ptr as u32).to_le_bytes());

        // Write COR20 header and BSJB metadata into `.text`
        pe[text_raw_ptr..text_raw_ptr + 72].copy_from_slice(&cor20.to_bytes());
        pe[text_raw_ptr + 0x80..text_raw_ptr + 0x80 + md.len()].copy_from_slice(&md);

        pe
    }

    #[test]
    fn end_to_end_wsh_powershell_and_clr_pe_hosting() {
        // 1. Parse a managed PE32+ image and bind the requested CLR runtime via mscoree.
        let pe = build_synthetic_dotnet_pe("v4.0.30319");
        let parsed = CliMetadataParser::parse_pe_cli_metadata(&pe).unwrap();
        assert!(parsed.cor20.is_il_only());
        assert!(parsed.cor20.is_strong_name_signed());
        assert_eq!(parsed.cor20.entry_point_token_or_rva, 0x0600_0001);
        assert_eq!(parsed.metadata_root.version_string, "v4.0.30319");
        assert!(parsed.metadata_root.find_stream("#~").is_some());
        assert!(parsed.metadata_root.find_stream("#Strings").is_some());
        assert!(parsed.metadata_root.find_stream("#Blob").is_some());
        assert!(parsed.metadata_root.find_stream("#GUID").is_some());
        assert!(parsed.metadata_root.find_stream("#US").is_some());

        let mut clr = ClrHost::new();
        assert_eq!(
            clr.clr_create_instance(&CLSID_CLR_META_HOST, &IID_ICLR_META_HOST)
                .unwrap(),
            ClrInstanceKind::MetaHost
        );
        let binding = clr
            .cor_bind_to_runtime_ex(Some(&parsed.metadata_root.version_string), Some("svr"), 0)
            .unwrap();
        assert_eq!(binding.version, "v4.0.30319");
        assert_eq!(binding.build_flavor, "svr");
        let mscorlib = clr
            .load_gac_assembly_into_domain(
                binding.default_domain_id,
                "mscorlib, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089",
            )
            .unwrap();

        // 2. Store the resolved CLR path in WSH registry and deploy a shortcut via WshRuntime.
        let mut wsh = WshRuntime::new(WshHostMode::CScript);
        wsh.shell
            .reg_write(
                "HKLM\\SOFTWARE\\Microsoft\\.NETFramework\\ActiveClrDll",
                RegValue::RegSz(binding.clr_dll_path.clone()),
            )
            .unwrap();
        wsh.fso
            .write_file_bytes("C:\\Users\\vida\\HelloWorld.exe", pe)
            .unwrap();

        let desktop = wsh.shell.special_folders("Desktop").unwrap().to_string();
        let lnk_path = wsh.fso.build_path(&desktop, "HelloWorld.lnk");
        let mut lnk = wsh.shell.create_shortcut(&lnk_path).unwrap();
        lnk.target_path = "C:\\Users\\vida\\HelloWorld.exe".to_string();
        wsh.shell.save_shortcut(lnk, &mut wsh.fso).unwrap();

        // 3. Hand the WshRuntime to PowerShellEngine and query registry, filesystem, and services.
        let mut ps = PowerShellEngine::from_wsh(wsh);
        let reg_out = ps
            .execute(
                "Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\.NETFramework' -Name ActiveClrDll",
            )
            .unwrap();
        assert_eq!(
            reg_out[0].get_property("ActiveClrDll"),
            Some(PsValue::String(binding.clr_dll_path))
        );

        let svcs = ps
            .execute("Get-Service | Where-Object { $_.Status -eq 'Running' } | Sort-Object -Property Name")
            .unwrap();
        assert_eq!(svcs.len(), 2);
        assert_eq!(
            svcs[0].get_property("Name"),
            Some(PsValue::String("EventLog".to_string()))
        );

        let log_cmd = format!(
            "Write-Output '{}' | Set-Content -Path C:\\Users\\vida\\gac.log; Get-Content -Path C:\\Users\\vida\\gac.log",
            mscorlib.path
        );
        let logged = ps.execute(&log_cmd).unwrap();
        assert_eq!(logged, vec![PsValue::String(mscorlib.path)]);
    }
}
