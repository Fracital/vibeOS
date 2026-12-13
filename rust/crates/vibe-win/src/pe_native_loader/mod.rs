//! Zero-emulation native PE32 / PE32+ / Win16 NE / MZ loader, Windows 10/11
//! API-Set Schema v6 resolver, Side-by-Side (SxS) activation context engine,
//! and NT-compatible module linker for `vibe-win`.

#![forbid(unsafe_code)]

pub mod apiset_schema_v6;
pub mod apiset_sxs_linker;
pub mod pe_ne_parser;
pub mod tls_seh_runtime;

pub use apiset_schema_v6::{
    API_SET_SCHEMA_V6_HOST_EXCEPTIONS, API_SET_SCHEMA_V6_TABLE, API_SET_SCHEMA_VERSION,
    schema_v6_host_exception, schema_v6_lookup, schema_v6_table,
};
pub use apiset_sxs_linker::{
    ActCtxManager, ActivationContext, ApiSetResolver, AssemblyIdentity, DelayLoadEvent,
    DelayLoadNotify, DllMainEvent, DllMainReason, DpiAwareness, ExecutionLevel, HostExport,
    HostModule, LinkError, LoadedModule, LoadedModuleKind, MappedPeModule, NativeModuleLinker,
    ParsedManifest, ProcLookup, ResolvedExport, SupportedOs, normalize_dll_name,
};
pub use pe_ne_parser::{
    BoundForwarderRef, BoundImportDescriptor, CoffHeader, DOS_MAGIC, DataDirectory,
    DelayImportDescriptor, DosHeader, ExecutableImage, ExportDirectory, ExportSymbol,
    IMAGE_DIRECTORY_ENTRY_ARCHITECTURE, IMAGE_DIRECTORY_ENTRY_BASERELOC,
    IMAGE_DIRECTORY_ENTRY_BOUND_IMPORT, IMAGE_DIRECTORY_ENTRY_COM_DESCRIPTOR,
    IMAGE_DIRECTORY_ENTRY_DEBUG, IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT,
    IMAGE_DIRECTORY_ENTRY_EXCEPTION, IMAGE_DIRECTORY_ENTRY_EXPORT,
    IMAGE_DIRECTORY_ENTRY_GLOBALPTR, IMAGE_DIRECTORY_ENTRY_IAT, IMAGE_DIRECTORY_ENTRY_IMPORT,
    IMAGE_DIRECTORY_ENTRY_LOAD_CONFIG, IMAGE_DIRECTORY_ENTRY_RESOURCE,
    IMAGE_DIRECTORY_ENTRY_SECURITY, IMAGE_DIRECTORY_ENTRY_TLS, IMAGE_FILE_DLL,
    IMAGE_FILE_EXECUTABLE_IMAGE, IMAGE_FILE_MACHINE_AMD64, IMAGE_FILE_MACHINE_ARM64,
    IMAGE_FILE_MACHINE_I386, IMAGE_REL_BASED_ABSOLUTE, IMAGE_REL_BASED_DIR64,
    IMAGE_REL_BASED_HIGH, IMAGE_REL_BASED_HIGHLOW, IMAGE_REL_BASED_LOW, ImportDescriptor,
    ImportEntry, ImportLookup, LoadConfigDirectory, MappedImage, NE_MAGIC, NeEntryKind,
    NeEntryPoint, NeHeader, NeImage, NeNameEntry, NeResourceEntry, NeResourceType, NeSegment,
    OptionalHeader, PE_SIGNATURE, PE32_MAGIC, PE32PLUS_MAGIC, ParseError, PeFormat, PeImage,
    RT_MANIFEST, RelocationBlock, RelocationEntry, ResourceEntry, ResourceId, RuntimeFunction,
    SectionHeader, TlsDirectory, UNW_FLAG_CHAININFO, UNW_FLAG_EHANDLER, UNW_FLAG_NHANDLER,
    UNW_FLAG_UHANDLER, UnwindCode, UnwindInfo, apply_relocations, map_image, parse_dos_header,
    parse_executable, parse_ne_image, parse_pe_image, parse_unwind_info,
    parse_unwind_info_from_mapped,
};
pub use tls_seh_runtime::{
    DynamicFunctionTable, EXCEPTION_CONTINUE_EXECUTION, EXCEPTION_CONTINUE_SEARCH,
    EXCEPTION_EXECUTE_HANDLER, ExceptionContext, ExceptionDispatchResult, ExceptionDisposition,
    ExceptionRecord, FunctionEntryLookup, STATUS_ACCESS_VIOLATION, STATUS_ARRAY_BOUNDS_EXCEEDED,
    STATUS_BREAKPOINT, STATUS_ILLEGAL_INSTRUCTION, STATUS_INTEGER_DIVIDE_BY_ZERO,
    STATUS_PRIVILEGED_INSTRUCTION, STATUS_SINGLE_STEP, STATUS_STACK_OVERFLOW, SehRuntime,
    StaticTlsModule, TLS_MAX_SLOTS, TLS_MINIMUM_AVAILABLE, TLS_OUT_OF_INDEXES, TlsCallbackEvent,
    TlsError, TlsRuntime, VectoredHandlerEntry, VehCallbackFn, binary_search_runtime_function,
};

#[cfg(test)]
mod tests {
    use super::*;

    fn put_u16(buf: &mut [u8], off: usize, val: u16) {
        buf[off..off + 2].copy_from_slice(&val.to_le_bytes());
    }

    fn put_u32(buf: &mut [u8], off: usize, val: u32) {
        buf[off..off + 4].copy_from_slice(&val.to_le_bytes());
    }

    fn put_u64(buf: &mut [u8], off: usize, val: u64) {
        buf[off..off + 8].copy_from_slice(&val.to_le_bytes());
    }

    fn put_bytes(buf: &mut [u8], off: usize, data: &[u8]) {
        buf[off..off + data.len()].copy_from_slice(data);
    }

    fn put_cstr(buf: &mut [u8], off: usize, s: &str) {
        buf[off..off + s.len()].copy_from_slice(s.as_bytes());
        buf[off + s.len()] = 0;
    }

    /// Helper to build a minimal valid PE32 or PE32+ binary with headers in [0..0x200],
    /// `.text` at RVA 0x1000 (file 0x200..0x400), `.rdata` at RVA 0x2000 (file 0x400..0x800),
    /// `.reloc` at RVA 0x3000 (file 0x800..0xA00), `.rsrc` at RVA 0x4000 (file 0xA00..0xE00).
    struct SyntheticPe {
        buf: Vec<u8>,
        is_pe64: bool,
        dd_off: usize,
    }

    impl SyntheticPe {
        fn new(is_pe64: bool, image_base: u64, is_dll: bool) -> Self {
            let mut buf = vec![0u8; 0xE00];
            // DOS header
            put_u16(&mut buf, 0, DOS_MAGIC);
            put_u32(&mut buf, 0x3C, 0x80); // e_lfanew

            // PE signature
            let pe_off = 0x80;
            put_u32(&mut buf, pe_off, PE_SIGNATURE);

            // COFF header
            let coff_off = pe_off + 4;
            let machine = if is_pe64 {
                IMAGE_FILE_MACHINE_AMD64
            } else {
                IMAGE_FILE_MACHINE_I386
            };
            let opt_size: u16 = if is_pe64 { 240 } else { 224 };
            let chars = IMAGE_FILE_EXECUTABLE_IMAGE | if is_dll { IMAGE_FILE_DLL } else { 0 };
            put_u16(&mut buf, coff_off, machine);
            put_u16(&mut buf, coff_off + 2, 4); // 4 sections
            put_u16(&mut buf, coff_off + 16, opt_size);
            put_u16(&mut buf, coff_off + 18, chars);

            // Optional header
            let opt_off = coff_off + 20;
            put_u16(
                &mut buf,
                opt_off,
                if is_pe64 { PE32PLUS_MAGIC } else { PE32_MAGIC },
            );
            put_u32(&mut buf, opt_off + 16, 0x1000); // AddressOfEntryPoint
            put_u32(&mut buf, opt_off + 20, 0x1000); // BaseOfCode
            if is_pe64 {
                put_u64(&mut buf, opt_off + 24, image_base);
                put_u32(&mut buf, opt_off + 108, 16); // NumberOfRvaAndSizes
            } else {
                put_u32(&mut buf, opt_off + 24, 0x2000); // BaseOfData
                put_u32(&mut buf, opt_off + 28, image_base as u32);
                put_u32(&mut buf, opt_off + 92, 16); // NumberOfRvaAndSizes
            }
            put_u32(&mut buf, opt_off + 32, 0x1000); // SectionAlignment
            put_u32(&mut buf, opt_off + 36, 0x200); // FileAlignment
            put_u32(&mut buf, opt_off + 56, 0x5000); // SizeOfImage
            put_u32(&mut buf, opt_off + 60, 0x200); // SizeOfHeaders
            put_u16(&mut buf, opt_off + 68, 3); // Subsystem CUI

            let dd_off = opt_off + if is_pe64 { 112 } else { 96 };

            // Section headers
            let sec_off = opt_off + opt_size as usize;
            let sections: [(&[u8], u32, u32, u32, u32, u32); 4] = [
                (b".text\0\0\0", 0x200, 0x1000, 0x200, 0x200, 0x6000_0020),
                (b".rdata\0\0", 0x400, 0x2000, 0x400, 0x400, 0x4000_0040),
                (b".reloc\0\0", 0x200, 0x3000, 0x200, 0x800, 0x4200_0040),
                (b".rsrc\0\0\0", 0x400, 0x4000, 0x400, 0xA00, 0x4000_0040),
            ];
            for (i, &(name, vsz, va, rsz, raw, sc)) in sections.iter().enumerate() {
                let s = sec_off + i * 40;
                put_bytes(&mut buf, s, name);
                put_u32(&mut buf, s + 8, vsz);
                put_u32(&mut buf, s + 12, va);
                put_u32(&mut buf, s + 16, rsz);
                put_u32(&mut buf, s + 20, raw);
                put_u32(&mut buf, s + 36, sc);
            }

            Self {
                buf,
                is_pe64,
                dd_off,
            }
        }

        fn set_dir(&mut self, index: usize, rva: u32, size: u32) {
            let off = self.dd_off + index * 8;
            put_u32(&mut self.buf, off, rva);
            put_u32(&mut self.buf, off + 4, size);
        }

        fn rva_to_raw(&self, rva: u32) -> usize {
            if rva >= 0x4000 {
                0xA00 + (rva - 0x4000) as usize
            } else if rva >= 0x3000 {
                0x800 + (rva - 0x3000) as usize
            } else if rva >= 0x2000 {
                0x400 + (rva - 0x2000) as usize
            } else if rva >= 0x1000 {
                0x200 + (rva - 0x1000) as usize
            } else {
                rva as usize
            }
        }

        fn write_u16_rva(&mut self, rva: u32, val: u16) {
            let off = self.rva_to_raw(rva);
            put_u16(&mut self.buf, off, val);
        }

        fn write_u32_rva(&mut self, rva: u32, val: u32) {
            let off = self.rva_to_raw(rva);
            put_u32(&mut self.buf, off, val);
        }

        fn write_u64_rva(&mut self, rva: u32, val: u64) {
            let off = self.rva_to_raw(rva);
            put_u64(&mut self.buf, off, val);
        }

        fn write_cstr_rva(&mut self, rva: u32, s: &str) {
            let off = self.rva_to_raw(rva);
            put_cstr(&mut self.buf, off, s);
        }

        fn write_bytes_rva(&mut self, rva: u32, data: &[u8]) {
            let off = self.rva_to_raw(rva);
            put_bytes(&mut self.buf, off, data);
        }

        fn write_thunk(&mut self, rva: u32, val: u64) {
            if self.is_pe64 {
                self.write_u64_rva(rva, val);
            } else {
                self.write_u32_rva(rva, val as u32);
            }
        }
    }

    #[test]
    fn test_parse_and_relocate_pe32_highlow() {
        let mut img = SyntheticPe::new(false, 0x0040_0000, false);
        // Two absolute 32-bit pointers in .text
        img.write_u32_rva(0x1010, 0x0040_2000);
        img.write_u32_rva(0x1024, 0x0040_1050);

        // Relocation block at RVA 0x3000 for page 0x1000: two HIGHLOW + 1 ABSOLUTE pad
        img.write_u32_rva(0x3000, 0x1000); // page_rva
        img.write_u32_rva(0x3004, 16); // block_size = 8 + 4*2
        img.write_u16_rva(0x3008, ((IMAGE_REL_BASED_HIGHLOW as u16) << 12) | 0x010);
        img.write_u16_rva(0x300A, ((IMAGE_REL_BASED_HIGHLOW as u16) << 12) | 0x024);
        img.write_u16_rva(0x300C, 0x0000); // ABSOLUTE padding
        img.write_u16_rva(0x300E, 0x0000);
        img.set_dir(IMAGE_DIRECTORY_ENTRY_BASERELOC, 0x3000, 16);

        let parsed = parse_executable(&img.buf).expect("parse PE32");
        let ExecutableImage::Pe(pe) = parsed else {
            panic!("expected Pe");
        };
        assert_eq!(pe.optional.format, PeFormat::Pe32);
        assert_eq!(pe.optional.image_base, 0x0040_0000);
        assert_eq!(pe.relocations.len(), 1);

        let mut mapped = map_image(&pe, &img.buf, Some(0x1000_0000)).expect("map");
        let count = apply_relocations(&pe, &mut mapped).expect("relocate");
        assert_eq!(count, 2);
        assert_eq!(mapped.entry_point_va, 0x1000_1000);
        assert_eq!(mapped.read_u32_at_rva(0x1010).unwrap(), 0x1000_2000);
        assert_eq!(mapped.read_u32_at_rva(0x1024).unwrap(), 0x1000_1050);
    }

    #[test]
    fn test_parse_and_relocate_pe32plus_dir64_tls_loadconfig_bound() {
        let preferred = 0x0000_0001_4000_0000u64;
        let mut img = SyntheticPe::new(true, preferred, false);

        // 64-bit pointer in .text to relocate via DIR64
        img.write_u64_rva(0x1008, preferred + 0x2080);

        // Reloc block at 0x3000
        img.write_u32_rva(0x3000, 0x1000);
        img.write_u32_rva(0x3004, 12);
        img.write_u16_rva(0x3008, ((IMAGE_REL_BASED_DIR64 as u16) << 12) | 0x008);
        img.write_u16_rva(0x300A, 0x0000);
        img.set_dir(IMAGE_DIRECTORY_ENTRY_BASERELOC, 0x3000, 12);

        // TLS directory at RVA 0x2000 (40 bytes for PE32+) + callback array at RVA 0x2040
        img.write_u64_rva(0x2000, preferred + 0x2100);
        img.write_u64_rva(0x2008, preferred + 0x2120);
        img.write_u64_rva(0x2010, preferred + 0x2140);
        img.write_u64_rva(0x2018, preferred + 0x2040); // address_of_callbacks
        img.write_u64_rva(0x2040, preferred + 0x1040);
        img.write_u64_rva(0x2048, preferred + 0x1080);
        img.write_u64_rva(0x2050, 0);
        img.set_dir(IMAGE_DIRECTORY_ENTRY_TLS, 0x2000, 40);

        // Load Config at RVA 0x2100 (148 bytes)
        img.write_u32_rva(0x2100, 148);
        img.write_u32_rva(0x2104, 0x6500_0001);
        img.write_u64_rva(0x2100 + 88, preferred + 0x2300); // security_cookie
        img.write_u64_rva(0x2100 + 112, preferred + 0x10C0); // guard_cf_check
        img.write_u32_rva(0x2100 + 144, 0x0000_0100); // guard_flags
        img.set_dir(IMAGE_DIRECTORY_ENTRY_LOAD_CONFIG, 0x2100, 148);

        // Bound Import at RVA 0x2200
        img.write_u32_rva(0x2200, 0x5F00_1234); // timestamp
        img.write_u16_rva(0x2204, 24); // offset_module_name relative to 0x2200
        img.write_u16_rva(0x2206, 1); // 1 forwarder ref
        img.write_u32_rva(0x2208, 0x5F00_5678); // forwarder timestamp
        img.write_u16_rva(0x220C, 38); // forwarder name offset
        // terminator at 0x2210..0x2218 (already zero)
        img.write_cstr_rva(0x2200 + 24, "KERNEL32.DLL");
        img.write_cstr_rva(0x2200 + 38, "NTDLL.DLL");
        img.set_dir(IMAGE_DIRECTORY_ENTRY_BOUND_IMPORT, 0x2200, 48);

        let ExecutableImage::Pe(pe) = parse_executable(&img.buf).expect("parse PE32+") else {
            panic!("expected Pe");
        };
        assert_eq!(pe.optional.format, PeFormat::Pe32Plus);

        let tls = pe.tls.as_ref().expect("tls present");
        assert_eq!(
            tls.callback_vas,
            vec![preferred + 0x1040, preferred + 0x1080]
        );

        let lc = pe.load_config.as_ref().expect("load config present");
        assert_eq!(lc.security_cookie, preferred + 0x2300);
        assert_eq!(lc.guard_cf_check_function_pointer, preferred + 0x10C0);
        assert_eq!(lc.guard_flags, 0x100);

        assert_eq!(pe.bound_imports.len(), 1);
        assert_eq!(pe.bound_imports[0].module_name, "KERNEL32.DLL");
        assert_eq!(pe.bound_imports[0].forwarder_refs.len(), 1);
        assert_eq!(pe.bound_imports[0].forwarder_refs[0].module_name, "NTDLL.DLL");

        let new_base = 0x0000_7FF6_1234_0000u64;
        let mut mapped = map_image(&pe, &img.buf, Some(new_base)).expect("map 64");
        let applied = apply_relocations(&pe, &mut mapped).expect("reloc 64");
        assert_eq!(applied, 1);
        assert_eq!(mapped.read_u64_at_rva(0x1008).unwrap(), new_base + 0x2080);
    }

    #[test]
    fn test_parse_win16_ne_executable() {
        let mut buf = vec![0u8; 0x600];
        // DOS MZ header pointing to NE at 0x80
        put_u16(&mut buf, 0, DOS_MAGIC);
        put_u32(&mut buf, 0x3C, 0x80);

        let ne = 0x80usize;
        put_u16(&mut buf, ne, NE_MAGIC);
        buf[ne + 2] = 5; // linker major
        buf[ne + 3] = 31; // linker minor
        buf[ne + 12] = 0x02; // program_flags
        buf[ne + 13] = 0x80; // app_flags (DLL bit)
        put_u16(&mut buf, ne + 14, 2); // auto_data_seg
        put_u16(&mut buf, ne + 20, 0x0010); // entry IP
        put_u16(&mut buf, ne + 22, 1); // entry CS
        put_u16(&mut buf, ne + 28, 2); // segment_count
        put_u16(&mut buf, ne + 30, 2); // module_ref_count
        put_u16(&mut buf, ne + 32, 32); // non_resident_names_size
        put_u16(&mut buf, ne + 34, 0x40); // segment_table_offset (rel to NE)
        put_u16(&mut buf, ne + 36, 0x50); // resource_table_offset
        put_u16(&mut buf, ne + 38, 0x70); // resident_names_offset
        put_u16(&mut buf, ne + 40, 0x90); // module_ref_table_offset
        put_u16(&mut buf, ne + 42, 0x98); // imported_names_offset
        put_u32(&mut buf, ne + 44, 0x200); // non_resident_names_offset (file-relative)
        put_u16(&mut buf, ne + 50, 4); // alignment_shift = 4 (16-byte sectors)
        buf[ne + 54] = 2; // target_os = Windows
        put_u16(&mut buf, ne + 62, 0x030A); // Windows 3.10

        // Segment table at ne + 0x40 (2 segments * 8 bytes = 16 bytes)
        put_u16(&mut buf, ne + 0x40, 0x30); // sector offset -> 0x300
        put_u16(&mut buf, ne + 0x42, 0x0100); // length
        put_u16(&mut buf, ne + 0x44, 0x0010); // CODE | MOVEABLE
        put_u16(&mut buf, ne + 0x46, 0x0200); // min_alloc
        put_u16(&mut buf, ne + 0x48, 0x40); // sector offset -> 0x400
        put_u16(&mut buf, ne + 0x4A, 0x0080); // length
        put_u16(&mut buf, ne + 0x4C, 0x0001); // DATA
        put_u16(&mut buf, ne + 0x4E, 0x0000); // min_alloc 0 -> 65536

        // Resource table at ne + 0x50
        put_u16(&mut buf, ne + 0x50, 4); // resource shift = 4
        put_u16(&mut buf, ne + 0x52, 0x8003); // RT_ICON (3)
        put_u16(&mut buf, ne + 0x54, 1); // count = 1
        put_u16(&mut buf, ne + 0x5A, 0x50); // offset -> 0x500
        put_u16(&mut buf, ne + 0x5C, 0x04); // len -> 0x40
        put_u16(&mut buf, ne + 0x5E, 0x0C30); // flags
        put_u16(&mut buf, ne + 0x60, 0x8001); // resource ID 1
        put_u16(&mut buf, ne + 0x66, 0x0000); // end of resource types

        // Resident name table at ne + 0x70
        let mut p = ne + 0x70;
        let write_ne_name = |b: &mut [u8], pos: &mut usize, s: &str, ord: u16| {
            b[*pos] = s.len() as u8;
            *pos += 1;
            b[*pos..*pos + s.len()].copy_from_slice(s.as_bytes());
            *pos += s.len();
            put_u16(b, *pos, ord);
            *pos += 2;
        };
        write_ne_name(&mut buf, &mut p, "WIN16APP", 0);
        write_ne_name(&mut buf, &mut p, "WNDPROC", 1);
        buf[p] = 0;

        // Module reference table at ne + 0x90 (2 offsets into imported names)
        put_u16(&mut buf, ne + 0x90, 1); // "KERNEL"
        put_u16(&mut buf, ne + 0x92, 8); // "USER"

        // Imported names table at ne + 0x98
        buf[ne + 0x98] = 0;
        buf[ne + 0x99] = 6;
        put_bytes(&mut buf, ne + 0x9A, b"KERNEL");
        buf[ne + 0xA0] = 4;
        put_bytes(&mut buf, ne + 0xA1, b"USER");
        buf[ne + 0xA5] = 0;

        // Entry table at ne + 0xB0
        put_u16(&mut buf, ne + 4, 0xB0); // entry_table_offset
        put_u16(&mut buf, ne + 6, 15); // entry_table_length
        // Bundle 1: 1 fixed entry in seg 1 at offset 0x0042
        buf[ne + 0xB0] = 1;
        buf[ne + 0xB1] = 1;
        buf[ne + 0xB2] = 0x03; // exported + shared data
        put_u16(&mut buf, ne + 0xB3, 0x0042);
        // Bundle 2: 1 movable entry in seg 2 at offset 0x0123
        buf[ne + 0xB5] = 1;
        buf[ne + 0xB6] = 0xFF;
        buf[ne + 0xB7] = 0x01;
        put_u16(&mut buf, ne + 0xB8, 0x3FCD); // int 3Fh
        buf[ne + 0xBA] = 2;
        put_u16(&mut buf, ne + 0xBB, 0x0123);
        buf[ne + 0xBD] = 0; // terminator

        // Non-resident names at file offset 0x200
        let mut nr = 0x200;
        write_ne_name(&mut buf, &mut nr, "Win16 Sample", 0);
        write_ne_name(&mut buf, &mut nr, "ABOUTDLG", 2);
        buf[nr] = 0;

        let ExecutableImage::Ne(img) = parse_executable(&buf).expect("parse Win16 NE") else {
            panic!("expected Ne");
        };
        assert!(img.is_dll());
        assert_eq!(img.module_name(), Some("WIN16APP"));
        assert_eq!(img.module_description(), Some("Win16 Sample"));
        assert_eq!(img.segments.len(), 2);
        assert_eq!(img.segments[0].file_offset, 0x300);
        assert!(!img.segments[0].is_data());
        assert!(img.segments[1].is_data());
        assert_eq!(img.segments[1].min_alloc, 65536);
        assert_eq!(img.module_refs, vec!["KERNEL", "USER"]);
        assert_eq!(img.imported_names, vec!["KERNEL", "USER"]);
        assert_eq!(img.find_export_ordinal("WNDPROC"), Some(1));
        assert_eq!(img.find_export_ordinal("ABOUTDLG"), Some(2));
        let e1 = img.find_entry_by_ordinal(1).unwrap();
        assert_eq!(e1.kind, NeEntryKind::Fixed);
        assert_eq!(e1.offset, 0x0042);
        let e2 = img.find_entry_by_ordinal(2).unwrap();
        assert_eq!(e2.kind, NeEntryKind::Movable);
        assert_eq!(e2.segment, 2);
        assert_eq!(e2.offset, 0x0123);
        assert_eq!(img.resources.len(), 1);
        assert_eq!(img.resources[0].type_id, 3);
        assert_eq!(img.resources[0].resources[0].file_offset, 0x500);
        assert_eq!(img.resources[0].resources[0].length, 0x40);
    }

    #[test]
    fn test_apiset_schema_v6_resolution() {
        let mut resolver = ApiSetResolver::new();
        assert_eq!(
            resolver.resolve("api-ms-win-core-processthreads-l1-1-2.dll").as_deref(),
            Some("kernelbase.dll")
        );
        assert_eq!(
            resolver.resolve("API-MS-WIN-CORE-COM-L1-1-0.DLL").as_deref(),
            Some("combase.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-core-rtlsupport-l1-2-0.dll").as_deref(),
            Some("ntdll.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-core-sidebyside-l1-1-0.dll").as_deref(),
            Some("kernel32.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-crt-runtime-l1-1-0.dll").as_deref(),
            Some("ucrtbase.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-crt-stdio-l1-1-0.dll").as_deref(),
            Some("ucrtbase.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-security-base-l1-2-0.dll").as_deref(),
            Some("kernelbase.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-security-sddl-l1-1-0.dll").as_deref(),
            Some("sechost.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-security-cryptoapi-l1-1-0.dll").as_deref(),
            Some("advapi32.dll")
        );
        assert_eq!(
            resolver.resolve("api-ms-win-shcore-scaling-l1-1-1.dll").as_deref(),
            Some("shcore.dll")
        );
        assert_eq!(
            resolver.resolve("ext-ms-win-ntuser-window-l1-1-0.dll").as_deref(),
            Some("user32.dll")
        );
        assert_eq!(
            resolver.resolve("ext-ms-win-gdi-dc-l1-2-0.dll").as_deref(),
            Some("gdi32.dll")
        );
        assert_eq!(resolver.resolve("kernel32.dll"), None);

        // Host-specific Schema v6 exception
        resolver.register_host_exception(
            "api-ms-win-core-heap-l1-1-0.dll",
            "kernelbase.dll",
            "ntdll.dll",
        );
        assert_eq!(
            resolver
                .resolve_with_parent("api-ms-win-core-heap-l1-1-0.dll", Some("kernelbase.dll"))
                .as_deref(),
            Some("ntdll.dll")
        );
        assert_eq!(
            resolver
                .resolve_with_parent("api-ms-win-core-heap-l1-1-0.dll", Some("app.exe"))
                .as_deref(),
            Some("kernelbase.dll")
        );
    }

    #[test]
    fn test_sxs_manifest_and_activation_context() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<assembly xmlns="urn:schemas-microsoft-com:asm.v1" manifestVersion="1.0">
  <assemblyIdentity version="1.2.3.4" processorArchitecture="amd64" name="Vibe.SampleApp" type="win32"/>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type="win32" name="Microsoft.Windows.Common-Controls" version="6.0.0.0" processorArchitecture="*" publicKeyToken="6595b64144ccf1df" language="*"/>
    </dependentAssembly>
  </dependency>
  <trustInfo xmlns="urn:schemas-microsoft-com:asm.v3">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level="requireAdministrator" uiAccess="false"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <compatibility xmlns="urn:schemas-microsoft-com:compatibility.v1">
    <application>
      <supportedOS Id="{35138b9a-5d96-4fbd-8e2d-a2440225f93a}"/>
      <supportedOS Id="{1f676c76-80e1-4239-95bb-83d0f6d0da78}"/>
      <supportedOS Id="{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}"/>
    </application>
  </compatibility>
  <application xmlns="urn:schemas-microsoft-com:asm.v3">
    <windowsSettings>
      <dpiAware xmlns="http://schemas.microsoft.com/SMI/2005/WindowsSettings">true</dpiAware>
      <dpiAwareness xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">PerMonitorV2, System</dpiAwareness>
      <longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware>
      <activeCodePage xmlns="http://schemas.microsoft.com/SMI/2019/WindowsSettings">UTF-8</activeCodePage>
    </windowsSettings>
  </application>
</assembly>"#;

        let mut mgr = ActCtxManager::new();
        let ctx_id = mgr.create_context(xml);
        let ctx = mgr.get_context(ctx_id).unwrap();
        assert_eq!(
            ctx.manifest.identity.as_ref().unwrap().name,
            "Vibe.SampleApp"
        );
        assert_eq!(ctx.manifest.dependencies.len(), 1);
        assert_eq!(
            ctx.manifest.dependencies[0].name,
            "Microsoft.Windows.Common-Controls"
        );
        assert_eq!(ctx.manifest.dpi_awareness, DpiAwareness::PerMonitorV2);
        assert_eq!(
            ctx.manifest.execution_level,
            ExecutionLevel::RequireAdministrator
        );
        assert!(ctx.manifest.long_path_aware);
        assert!(ctx.manifest.utf8_code_page);
        assert_eq!(
            ctx.manifest.supported_os,
            vec![
                SupportedOs::Windows7,
                SupportedOs::Windows81,
                SupportedOs::Windows10Or11,
            ]
        );

        assert!(!mgr.uses_comctl32_v6());
        let cookie = mgr.activate(ctx_id).expect("activate");
        assert!(mgr.uses_comctl32_v6());
        assert_eq!(mgr.resolve_sxs_dll("COMCTL32.DLL"), Some("comctl32_v6.dll"));
        mgr.deactivate(cookie).expect("deactivate");
        assert!(!mgr.uses_comctl32_v6());
    }

    #[test]
    fn test_ldr_load_dll_pe32_iat_binding_and_apiset() {
        let mut img = SyntheticPe::new(false, 0x0040_0000, false);

        // Two import descriptors at RVA 0x2000 (2 * 20 + 20 zero terminator = 60 bytes)
        // Descriptor 0: api-ms-win-core-processthreads-l1-1-0.dll -> GetCurrentProcessId (by name)
        img.write_u32_rva(0x2000, 0x2060); // OriginalFirstThunk (INT)
        img.write_u32_rva(0x200C, 0x2100); // Name RVA
        img.write_u32_rva(0x2010, 0x2080); // FirstThunk (IAT)
        // Descriptor 1: ext-ms-win-ntuser-window-l1-1-0.dll -> ordinal #42
        img.write_u32_rva(0x2014, 0x2070); // INT
        img.write_u32_rva(0x2020, 0x2140); // Name RVA
        img.write_u32_rva(0x2024, 0x2090); // IAT

        // INT 0 at 0x2060 -> Hint/Name at 0x2180
        img.write_thunk(0x2060, 0x2180);
        img.write_thunk(0x2064, 0);
        // INT 1 at 0x2070 -> Ordinal 42 (0x8000_002A)
        img.write_thunk(0x2070, 0x8000_002A);
        img.write_thunk(0x2074, 0);

        img.write_cstr_rva(0x2100, "api-ms-win-core-processthreads-l1-1-0.dll");
        img.write_cstr_rva(0x2140, "ext-ms-win-ntuser-window-l1-1-0.dll");
        img.write_u16_rva(0x2180, 0); // hint
        img.write_cstr_rva(0x2182, "GetCurrentProcessId");

        img.set_dir(IMAGE_DIRECTORY_ENTRY_IMPORT, 0x2000, 60);

        let mut linker = NativeModuleLinker::new();
        linker.register_host_export("kernelbase.dll", "GetCurrentProcessId", Some(1), 0x7700_1111);
        linker.register_host_export("user32.dll", "CreateWindowExW", Some(42), 0x7700_2222);
        linker.register_image("hello.exe", img.buf);

        let h = linker.ldr_load_dll("hello.exe").expect("LdrLoadDll");
        let m = linker.get_module(h).unwrap();
        let LoadedModuleKind::Pe(pe_mod) = &m.kind else {
            panic!("expected Pe");
        };
        assert_eq!(pe_mod.mapped.read_u32_at_rva(0x2080).unwrap(), 0x7700_1111);
        assert_eq!(pe_mod.mapped.read_u32_at_rva(0x2090).unwrap(), 0x7700_2222);
    }

    #[test]
    fn test_forwarder_chain_and_cycle_detection() {
        let mut linker = NativeModuleLinker::new();
        linker.register_host_export("ntdll.dll", "RtlAllocateHeap", Some(10), 0x7FFE_9000);
        linker.register_host_forwarder(
            "kernelbase.dll",
            "HeapAlloc",
            Some(5),
            "NTDLL.RtlAllocateHeap",
        );
        linker.register_host_forwarder(
            "kernel32.dll",
            "HeapAlloc",
            Some(100),
            "api-ms-win-core-heap-l1-1-0.HeapAlloc",
        );
        linker.register_host_forwarder("kernel32.dll", "AllocByOrd", None, "NTDLL.#10");

        // Cycle test: cyclicA -> cyclicB -> cyclicA
        linker.register_host_forwarder("cyclic_a.dll", "LoopFn", None, "cyclic_b.LoopFn");
        linker.register_host_forwarder("cyclic_b.dll", "LoopFn", None, "cyclic_a.LoopFn");

        let k32 = linker.ldr_load_dll("kernel32.dll").unwrap();
        let addr = linker
            .ldr_get_procedure_address(k32, ProcLookup::ByName("HeapAlloc"))
            .expect("multi-hop forwarder");
        assert_eq!(addr, 0x7FFE_9000);

        let ord_addr = linker
            .ldr_get_procedure_address(k32, ProcLookup::ByName("AllocByOrd"))
            .expect("ordinal forwarder");
        assert_eq!(ord_addr, 0x7FFE_9000);

        let cyc = linker.ldr_load_dll("cyclic_a.dll").unwrap();
        let err = linker
            .ldr_get_procedure_address(cyc, ProcLookup::ByName("LoopFn"))
            .unwrap_err();
        assert!(matches!(err, LinkError::ForwarderCycle(_)));
    }

    /// Helper to build a PE32 DLL exporting one function and importing one function from `dep_dll`.
    fn build_simple_dll(
        dll_name: &str,
        export_name: &str,
        export_rva: u32,
        dep_dll: Option<(&str, &str)>,
    ) -> Vec<u8> {
        let mut img = SyntheticPe::new(false, 0x1000_0000, true);
        // Export directory at 0x2000 (40 bytes)
        img.write_u32_rva(0x2000 + 12, 0x2050); // dll name
        img.write_u32_rva(0x2000 + 16, 1); // ordinal base
        img.write_u32_rva(0x2000 + 20, 1); // number of functions
        img.write_u32_rva(0x2000 + 24, 1); // number of names
        img.write_u32_rva(0x2000 + 28, 0x2030); // AddressOfFunctions
        img.write_u32_rva(0x2000 + 32, 0x2034); // AddressOfNames
        img.write_u32_rva(0x2000 + 36, 0x2038); // AddressOfNameOrdinals
        img.write_u32_rva(0x2030, export_rva);
        img.write_u32_rva(0x2034, 0x2070);
        img.write_u16_rva(0x2038, 0);
        img.write_cstr_rva(0x2050, dll_name);
        img.write_cstr_rva(0x2070, export_name);
        img.set_dir(IMAGE_DIRECTORY_ENTRY_EXPORT, 0x2000, 0x90);

        if let Some((imp_dll, imp_fn)) = dep_dll {
            // Import directory at 0x2100
            img.write_u32_rva(0x2100, 0x2140); // INT
            img.write_u32_rva(0x210C, 0x2180); // dll name
            img.write_u32_rva(0x2110, 0x2150); // IAT
            img.write_thunk(0x2140, 0x21B0);
            img.write_cstr_rva(0x2180, imp_dll);
            img.write_u16_rva(0x21B0, 0);
            img.write_cstr_rva(0x21B2, imp_fn);
            img.set_dir(IMAGE_DIRECTORY_ENTRY_IMPORT, 0x2100, 40);
        }

        img.buf
    }

    #[test]
    fn test_circular_dll_dependencies_and_topological_dllmain() {
        let gamma = build_simple_dll("gamma.dll", "GammaFn", 0x1010, None);
        // alpha imports beta!BetaFn; beta imports alpha!AlphaFn (circular!)
        let alpha = build_simple_dll("alpha.dll", "AlphaFn", 0x1020, Some(("beta.dll", "BetaFn")));
        let beta = build_simple_dll("beta.dll", "BetaFn", 0x1030, Some(("alpha.dll", "AlphaFn")));

        let mut linker = NativeModuleLinker::new();
        linker.register_image("gamma.dll", gamma);
        linker.register_image("alpha.dll", alpha);
        linker.register_image("beta.dll", beta);

        let h_gamma = linker.ldr_load_dll("gamma.dll").unwrap();
        let h_alpha = linker.ldr_load_dll("alpha.dll").expect("circular load");
        let h_beta = linker.get_module_by_name("beta.dll").unwrap().handle;

        // Verify both IAT slots (0x2150) were bound to each other's relocated export VAs!
        let alpha_iat = match &linker.get_module(h_alpha).unwrap().kind {
            LoadedModuleKind::Pe(p) => p.mapped.read_u32_at_rva(0x2150).unwrap() as u64,
            _ => unreachable!(),
        };
        let beta_iat = match &linker.get_module(h_beta).unwrap().kind {
            LoadedModuleKind::Pe(p) => p.mapped.read_u32_at_rva(0x2150).unwrap() as u64,
            _ => unreachable!(),
        };
        assert_eq!(alpha_iat, h_beta + 0x1030);
        assert_eq!(beta_iat, h_alpha + 0x1020);

        // Verify DllMain attach order: gamma, then beta (dependency), then alpha
        let attach_names: Vec<&str> = linker
            .dll_main_log()
            .iter()
            .filter(|e| e.reason == DllMainReason::ProcessAttach)
            .map(|e| e.module_name.as_str())
            .collect();
        assert_eq!(attach_names, vec!["gamma.dll", "beta.dll", "alpha.dll"]);

        // Unload gamma and verify DLL_PROCESS_DETACH
        assert!(linker.ldr_unload_dll(h_gamma).unwrap());
        assert!(linker.get_module(h_gamma).is_none());
        let last = linker.dll_main_log().last().unwrap();
        assert_eq!(last.module_name, "gamma.dll");
        assert_eq!(last.reason, DllMainReason::ProcessDetach);
    }

    #[test]
    fn test_delay_load_import_resolution() {
        let mut img = SyntheticPe::new(true, 0x0000_0001_4000_0000, false);

        // Delay import descriptor at RVA 0x2000 (32 bytes + 32 zero terminator)
        img.write_u32_rva(0x2000, 1); // attributes (RVA-based)
        img.write_u32_rva(0x2004, 0x2100); // dll_name_rva
        img.write_u32_rva(0x2008, 0x2060); // module_handle_rva
        img.write_u32_rva(0x200C, 0x2080); // iat_rva
        img.write_u32_rva(0x2010, 0x20A0); // int_rva

        img.write_cstr_rva(0x2100, "shell32.dll");
        img.write_thunk(0x20A0, 0x2140); // INT[0] -> Hint/Name
        img.write_thunk(0x20A8, 0);
        img.write_u16_rva(0x2140, 0);
        img.write_cstr_rva(0x2142, "ShellExecuteW");
        img.set_dir(IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT, 0x2000, 64);

        let mut linker = NativeModuleLinker::new();
        linker.register_host_export("shell32.dll", "ShellExecuteW", Some(12), 0x7FF9_CAFE_BABE);
        linker.register_image("delayapp.exe", img.buf);

        let h_app = linker.ldr_load_dll("delayapp.exe").unwrap();
        // Before delay resolution, IAT slot is still 0
        let before = match &linker.get_module(h_app).unwrap().kind {
            LoadedModuleKind::Pe(p) => p.mapped.read_u64_at_rva(0x2080).unwrap(),
            _ => unreachable!(),
        };
        assert_eq!(before, 0);

        let resolved = linker
            .ldr_resolve_delay_loaded_api(
                h_app,
                "shell32.dll",
                ProcLookup::ByName("ShellExecuteW"),
            )
            .expect("delay resolve");
        assert_eq!(resolved, 0x7FF9_CAFE_BABE);

        let after = match &linker.get_module(h_app).unwrap().kind {
            LoadedModuleKind::Pe(p) => p.mapped.read_u64_at_rva(0x2080).unwrap(),
            _ => unreachable!(),
        };
        assert_eq!(after, 0x7FF9_CAFE_BABE);
    }

    #[test]
    fn test_embedded_rt_manifest_extraction_from_pe() {
        let manifest_xml = r#"<assembly manifestVersion="1.0"><dependency><dependentAssembly><assemblyIdentity name="Microsoft.Windows.Common-Controls" version="6.0.0.0"/></dependentAssembly></dependency><application><windowsSettings><dpiAwareness>PerMonitorV2</dpiAwareness></windowsSettings></application></assembly>"#;
        let mut img = SyntheticPe::new(false, 0x0040_0000, false);

        // Build 3-level Resource Directory at RVA 0x4000 (.rsrc):
        // Level 1 (Type) at +0x00: 1 ID entry -> RT_MANIFEST (24), subdir at +0x20
        img.write_u16_rva(0x4000 + 14, 1);
        img.write_u32_rva(0x4000 + 16, RT_MANIFEST);
        img.write_u32_rva(0x4000 + 20, 0x8000_0020);

        // Level 2 (Name) at +0x20: 1 ID entry -> ID 1, subdir at +0x40
        img.write_u16_rva(0x4020 + 14, 1);
        img.write_u32_rva(0x4020 + 16, 1);
        img.write_u32_rva(0x4020 + 20, 0x8000_0040);

        // Level 3 (Lang) at +0x40: 1 ID entry -> 1033 (en-US), leaf data entry at +0x60
        img.write_u16_rva(0x4040 + 14, 1);
        img.write_u32_rva(0x4040 + 16, 1033);
        img.write_u32_rva(0x4040 + 20, 0x0000_0060);

        // Resource Data Entry at +0x60: data at RVA 0x4080
        img.write_u32_rva(0x4060, 0x4080);
        img.write_u32_rva(0x4064, manifest_xml.len() as u32);
        img.write_u32_rva(0x4068, 65001);
        img.write_bytes_rva(0x4080, manifest_xml.as_bytes());

        img.set_dir(IMAGE_DIRECTORY_ENTRY_RESOURCE, 0x4000, 0x300);

        let mut linker = NativeModuleLinker::new();
        linker.register_image("themed.exe", img.buf);

        let h = linker.ldr_load_dll("themed.exe").expect("load themed.exe");
        let ctx_id = linker
            .get_module(h)
            .unwrap()
            .actctx_id
            .expect("embedded RT_MANIFEST should create an ActivationContext");
        let ctx = linker.actctx.get_context(ctx_id).unwrap();
        assert_eq!(ctx.manifest.dpi_awareness, DpiAwareness::PerMonitorV2);
        assert_eq!(
            ctx.dll_redirections.get("comctl32.dll").map(String::as_str),
            Some("comctl32_v6.dll")
        );
    }

    #[test]
    fn test_pure_dos_mz_detection() {
        let mut mz = vec![0u8; 64];
        put_u16(&mut mz, 0, DOS_MAGIC);
        put_u16(&mut mz, 20, 0x0100); // e_ip
        put_u32(&mut mz, 60, 0); // no NE/PE header

        let parsed = parse_executable(&mz).expect("parse pure MZ");
        match parsed {
            ExecutableImage::Mz(dos) => {
                assert_eq!(dos.e_magic, DOS_MAGIC);
                assert_eq!(dos.e_ip, 0x0100);
            }
            _ => panic!("expected pure MZ"),
        }
    }

    #[test]
    fn test_apiset_schema_v6_full_table_coverage() {
        let resolver = ApiSetResolver::new();
        assert_eq!(resolver.schema_version(), 6);
        assert!(resolver.builtin_contract_count() >= 200);

        let cases: &[(&str, &str)] = &[
            ("api-ms-win-core-heap-l1-2-0.dll", "kernelbase.dll"),
            ("api-ms-win-core-file-l2-1-0.dll", "kernelbase.dll"),
            ("api-ms-win-core-synch-l1-2-1.dll", "kernelbase.dll"),
            ("api-ms-win-core-apiquery-l1-1-0.dll", "ntdll.dll"),
            ("api-ms-win-core-winsock-l1-1-0.dll", "ws2_32.dll"),
            ("api-ms-win-core-versionansi-l1-1-0.dll", "version.dll"),
            ("api-ms-win-crt-math-l1-1-0.dll", "ucrtbase.dll"),
            ("api-ms-win-crt-filesystem-l1-1-0.dll", "ucrtbase.dll"),
            ("api-ms-win-crt-multibyte-l1-1-0.dll", "ucrtbase.dll"),
            ("api-ms-win-security-lsapolicy-l1-1-0.dll", "sechost.dll"),
            ("api-ms-win-service-management-l1-1-0.dll", "sechost.dll"),
            ("api-ms-win-shcore-stream-l1-1-0.dll", "shcore.dll"),
            ("api-ms-win-shell-namespace-l1-1-0.dll", "shell32.dll"),
            ("api-ms-win-ole32-ie-l1-1-0.dll", "ole32.dll"),
            ("api-ms-win-rpc-ssl-l1-1-0.dll", "rpcrt4.dll"),
            ("api-ms-win-networking-ws2-l1-1-0.dll", "ws2_32.dll"),
            ("api-ms-win-networking-iphlpapi-l1-1-0.dll", "iphlpapi.dll"),
            ("api-ms-win-mm-time-l1-1-0.dll", "winmm.dll"),
            ("api-ms-win-power-base-l1-1-0.dll", "powrprof.dll"),
            ("ext-ms-win-dwmapi-ext-l1-1-0.dll", "dwmapi.dll"),
            ("ext-ms-win-uxtheme-themes-l1-1-0.dll", "uxtheme.dll"),
            ("ext-ms-win-comctl32-commctrl-l1-1-0.dll", "comctl32.dll"),
            ("ext-ms-win-oleaut32-oleaut-l1-1-0.dll", "oleaut32.dll"),
            ("ext-ms-win-rpc-ssl-l1-1-0.dll", "rpcrt4.dll"),
            ("ext-ms-win-ws2-ws2-l1-1-0.dll", "ws2_32.dll"),
        ];
        for &(contract, expected) in cases {
            assert_eq!(
                resolver.resolve(contract).as_deref(),
                Some(expected),
                "mismatch for {contract}"
            );
        }

        // Built-in Schema v6 host exception check
        assert_eq!(
            resolver
                .resolve_with_parent(
                    "api-ms-win-core-kernel32-legacy-l1-1-0.dll",
                    Some("kernelbase.dll")
                )
                .as_deref(),
            Some("kernel32.dll")
        );
    }

    #[test]
    fn test_delay_load_helper2_and_unload() {
        let mut img = SyntheticPe::new(true, 0x0000_0001_4000_0000, false);

        // Delay import descriptor at RVA 0x2000 with unload_iat_rva
        img.write_u32_rva(0x2000, 1); // attributes (RVA-based)
        img.write_u32_rva(0x2004, 0x2100); // dll_name_rva
        img.write_u32_rva(0x2008, 0x2060); // module_handle_rva
        img.write_u32_rva(0x200C, 0x2080); // iat_rva
        img.write_u32_rva(0x2010, 0x20A0); // int_rva
        img.write_u32_rva(0x2018, 0x20C0); // unload_iat_rva

        img.write_cstr_rva(0x2100, "ws2_32.dll");
        // Two delay-imported entries: WSAStartup (#115) and socket (#23)
        img.write_thunk(0x20A0, 0x8000_0000_0000_0073); // ordinal 115
        img.write_thunk(0x20A8, 0x8000_0000_0000_0017); // ordinal 23
        img.write_thunk(0x20B0, 0);

        // Stub thunks stored in both IAT and Unload IAT
        let stub0 = 0x0000_0001_4000_1010u64;
        let stub1 = 0x0000_0001_4000_1020u64;
        img.write_u64_rva(0x2080, stub0);
        img.write_u64_rva(0x2088, stub1);
        img.write_u64_rva(0x20C0, stub0);
        img.write_u64_rva(0x20C8, stub1);

        img.set_dir(IMAGE_DIRECTORY_ENTRY_DELAY_IMPORT, 0x2000, 64);

        let mut linker = NativeModuleLinker::with_vibe_win_defaults();
        linker.register_image("netapp.exe", img.buf);
        let h_app = linker.ldr_load_dll("netapp.exe").unwrap();

        // Resolve first entry via __delayLoadHelper2
        let addr0 = linker
            .delay_load_helper2(h_app, 0x2080)
            .expect("__delayLoadHelper2 entry 0");
        let expected_wsa = linker
            .ldr_get_procedure_address(
                linker.get_module_by_name("ws2_32.dll").unwrap().handle,
                ProcLookup::ByName("WSAStartup"),
            )
            .unwrap();
        assert_eq!(addr0, expected_wsa);

        // Second entry should reuse cached module handle (no second PreLoadLibrary)
        let pre_load_before = linker
            .delay_load_log()
            .iter()
            .filter(|e| e.notify == DelayLoadNotify::PreLoadLibrary)
            .count();
        assert_eq!(pre_load_before, 1);

        let addr1 = linker
            .delay_load_helper2(h_app, 0x2088)
            .expect("__delayLoadHelper2 entry 1");
        let expected_sock = linker
            .ldr_get_procedure_address(
                linker.get_module_by_name("ws2_32.dll").unwrap().handle,
                ProcLookup::ByName("socket"),
            )
            .unwrap();
        assert_eq!(addr1, expected_sock);

        let pre_load_after = linker
            .delay_load_log()
            .iter()
            .filter(|e| e.notify == DelayLoadNotify::PreLoadLibrary)
            .count();
        assert_eq!(pre_load_after, 1);

        // Unload delay-loaded DLL via __FUnloadDelayLoadedDLL2 and verify IAT restored
        let _ = linker
            .unload_delay_loaded_dll(h_app, "ws2_32.dll")
            .expect("unload delay dll");
        let LoadedModuleKind::Pe(pe_mod) = &linker.get_module(h_app).unwrap().kind else {
            panic!("expected Pe");
        };
        assert_eq!(pe_mod.mapped.read_u64_at_rva(0x2080).unwrap(), stub0);
        assert_eq!(pe_mod.mapped.read_u64_at_rva(0x2088).unwrap(), stub1);
        assert_eq!(pe_mod.mapped.read_u64_at_rva(0x2060).unwrap(), 0);
    }

    #[test]
    fn test_tls_dynamic_slots_static_template_and_callback_dispatch() {
        // 1. Dynamic TLS slot allocation and per-thread isolation
        let mut tls = TlsRuntime::new();
        let idx0 = tls.tls_alloc();
        let idx1 = tls.tls_alloc();
        assert_eq!(idx0, 0);
        assert_eq!(idx1, 1);

        tls.attach_thread(2);
        tls.tls_set_value(1, idx0, 0xAAAA_1111).unwrap();
        tls.tls_set_value(2, idx0, 0xBBBB_2222).unwrap();
        assert_eq!(tls.tls_get_value(1, idx0).unwrap(), 0xAAAA_1111);
        assert_eq!(tls.tls_get_value(2, idx0).unwrap(), 0xBBBB_2222);
        assert_eq!(tls.tls_get_value(2, idx1).unwrap(), 0);

        assert!(tls.tls_free(idx0));
        assert!(!tls.tls_free(idx0));
        assert!(matches!(
            tls.tls_get_value(1, idx0),
            Err(TlsError::InvalidIndex(0))
        ));
        // Freed slot 0 is reused by next TlsAlloc
        assert_eq!(tls.tls_alloc(), 0);

        // 2. PE static TLS template + callbacks + DllMain ordering
        let preferred = 0x0000_0001_4000_0000u64;
        let mut img = SyntheticPe::new(true, preferred, true);

        // Raw TLS template bytes at RVA 0x2100..0x2108 ("VIBETLS!") + 8 bytes zero-fill
        img.write_bytes_rva(0x2100, b"VIBETLS!");
        // TLS Directory at RVA 0x2000
        img.write_u64_rva(0x2000, preferred + 0x2100); // start_address_of_raw_data
        img.write_u64_rva(0x2008, preferred + 0x2108); // end_address_of_raw_data
        img.write_u64_rva(0x2010, preferred + 0x2140); // address_of_index
        img.write_u64_rva(0x2018, preferred + 0x2040); // address_of_callbacks
        img.write_u32_rva(0x2020, 8); // size_of_zero_fill
        // Two TLS callbacks at 0x2040
        img.write_u64_rva(0x2040, preferred + 0x1050);
        img.write_u64_rva(0x2048, preferred + 0x1090);
        img.write_u64_rva(0x2050, 0);
        img.set_dir(IMAGE_DIRECTORY_ENTRY_TLS, 0x2000, 40);

        let mut linker = NativeModuleLinker::new();
        linker.register_image("tlsmod.dll", img.buf);
        let h = linker.ldr_load_dll("tlsmod.dll").expect("load tlsmod");

        // Verify _tls_index was written into mapped image at 0x2140
        let written_idx = match &linker.get_module(h).unwrap().kind {
            LoadedModuleKind::Pe(p) => p.mapped.read_u32_at_rva(0x2140).unwrap(),
            _ => unreachable!(),
        };
        assert_eq!(written_idx, 0);

        // Verify primary thread static TLS block (8 template + 8 zero-fill = 16 bytes)
        let block1 = linker.tls.get_static_tls_data(1, h).unwrap();
        assert_eq!(block1.len(), 16);
        assert_eq!(&block1[..8], b"VIBETLS!");
        assert_eq!(&block1[8..], &[0u8; 8]);

        // Verify ProcessAttach TLS callbacks ran
        let attach_cbs: Vec<u64> = linker
            .tls
            .callback_log()
            .iter()
            .filter(|e| e.reason == DllMainReason::ProcessAttach)
            .map(|e| e.callback_va)
            .collect();
        assert_eq!(attach_cbs, vec![h + 0x1050, h + 0x1090]);

        // Attach & detach worker thread 42
        linker.notify_thread_attach(42);
        let block42 = linker.tls.get_static_tls_data(42, h).unwrap();
        assert_eq!(&block42[..8], b"VIBETLS!");
        linker.notify_thread_detach(42);
        assert!(linker.tls.get_static_tls_data(42, h).is_none());

        // Unload triggers DLL_PROCESS_DETACH TLS callbacks
        assert!(linker.ldr_unload_dll(h).unwrap());
        let reasons: Vec<DllMainReason> = linker
            .tls
            .callback_log()
            .iter()
            .map(|e| e.reason)
            .collect();
        assert_eq!(
            reasons,
            vec![
                DllMainReason::ProcessAttach,
                DllMainReason::ProcessAttach,
                DllMainReason::ThreadAttach,
                DllMainReason::ThreadAttach,
                DllMainReason::ThreadDetach,
                DllMainReason::ThreadDetach,
                DllMainReason::ProcessDetach,
                DllMainReason::ProcessDetach,
            ]
        );
    }

    #[test]
    fn test_seh_x64_exception_directory_rtl_lookup_and_veh_dispatch() {
        let base = 0x0000_0001_4000_0000u64;
        let mut img = SyntheticPe::new(true, base, false);

        // Build 3 RUNTIME_FUNCTION entries in .rdata at RVA 0x2000 (36 bytes)
        // Entry 0: [0x1000..0x1040) -> UNWIND_INFO at 0x2100 (no handler)
        img.write_u32_rva(0x2000, 0x1000);
        img.write_u32_rva(0x2004, 0x1040);
        img.write_u32_rva(0x2008, 0x2100);
        // Entry 1: [0x1040..0x10C0) -> UNWIND_INFO at 0x2120 (UNW_FLAG_EHANDLER -> handler at 0x1180)
        img.write_u32_rva(0x200C, 0x1040);
        img.write_u32_rva(0x2010, 0x10C0);
        img.write_u32_rva(0x2014, 0x2120);
        // Entry 2: [0x1100..0x1160) -> UNWIND_INFO at 0x2100
        img.write_u32_rva(0x2018, 0x1100);
        img.write_u32_rva(0x201C, 0x1160);
        img.write_u32_rva(0x2020, 0x2100);
        img.set_dir(IMAGE_DIRECTORY_ENTRY_EXCEPTION, 0x2000, 36);

        // UNWIND_INFO at 0x2100: version=1, flags=0, prolog=4, codes=1
        img.write_bytes_rva(0x2100, &[0x01, 0x04, 0x01, 0x00, 0x04, 0x22, 0x00, 0x00]);
        // UNWIND_INFO at 0x2120: version=1, flags=UNW_FLAG_EHANDLER (1 << 3 = 0x08 -> 0x09),
        // prolog=8, codes=2, frame_reg=5 (rbp), frame_off=0, 2 unwind codes (4 bytes), handler RVA=0x1180
        img.write_bytes_rva(
            0x2120,
            &[0x09, 0x08, 0x02, 0x05, 0x04, 0x50, 0x08, 0x02],
        );
        img.write_u32_rva(0x2128, 0x1180);

        let mut linker = NativeModuleLinker::new();
        linker.register_image("seh64.exe", img.buf);
        let h = linker.ldr_load_dll("seh64.exe").expect("load seh64");

        // Binary search RtlLookupFunctionEntry inside entry 1
        let found = linker
            .rtl_lookup_function_entry(h + 0x1075)
            .expect("should find RUNTIME_FUNCTION");
        assert_eq!(found.image_base, h);
        assert_eq!(found.runtime_function.begin_address, 0x1040);
        assert_eq!(found.runtime_function.end_address, 0x10C0);
        let ui = found.unwind_info.expect("unwind info parsed");
        assert_eq!(ui.version, 1);
        assert!(ui.has_exception_handler());
        assert_eq!(ui.frame_register, 5);
        assert_eq!(ui.unwind_codes.len(), 2);
        assert_eq!(ui.exception_handler_rva, Some(0x1180));

        // Gap between entry 1 and entry 2 returns None
        assert!(linker.rtl_lookup_function_entry(h + 0x10D0).is_none());

        // Dynamic function table (JIT code)
        let jit_base = 0x0000_0200_0000_0000u64;
        let tbl_id = linker.seh.rtl_add_function_table(
            jit_base,
            vec![RuntimeFunction {
                begin_address: 0x0010,
                end_address: 0x0090,
                unwind_info_address: 0x0100,
            }],
        );
        let jit_hit = linker.rtl_lookup_function_entry(jit_base + 0x0040).unwrap();
        assert_eq!(jit_hit.image_base, jit_base);
        assert!(linker.seh.rtl_delete_function_table(tbl_id));
        assert!(linker.rtl_lookup_function_entry(jit_base + 0x0040).is_none());

        // VEH dispatch: first handler returns ContinueSearch, second handles STATUS_ACCESS_VIOLATION
        fn pass_through(_rec: &ExceptionRecord, _ctx: &mut ExceptionContext) -> ExceptionDisposition {
            ExceptionDisposition::ContinueSearch
        }
        fn handle_av(rec: &ExceptionRecord, ctx: &mut ExceptionContext) -> ExceptionDisposition {
            if rec.exception_code == STATUS_ACCESS_VIOLATION {
                ctx.rip += 4;
                ExceptionDisposition::ContinueExecution
            } else {
                ExceptionDisposition::ContinueSearch
            }
        }

        let h_second = linker
            .seh
            .add_vectored_exception_handler_with_fn(false, 0x7777_0002, handle_av);
        let h_first = linker
            .seh
            .add_vectored_exception_handler_with_fn(true, 0x7777_0001, pass_through);
        let h_vch = linker
            .seh
            .add_vectored_continue_handler(true, 0x7777_0009, None);

        assert_eq!(linker.seh.veh_handlers()[0].handle, h_first);
        assert_eq!(linker.seh.veh_handlers()[1].handle, h_second);

        let av_rec = ExceptionRecord::new(STATUS_ACCESS_VIOLATION, h + 0x1075);
        let mut ctx = ExceptionContext {
            rip: h + 0x1075,
            ..ExceptionContext::default()
        };
        let res = linker.dispatch_exception(&av_rec, &mut ctx);
        assert_eq!(
            res,
            ExceptionDispatchResult::HandledByVeh {
                handle: h_second,
                handler_va: 0x7777_0002,
                vch_invoked: vec![h_vch],
            }
        );
        assert_eq!(ctx.rip, h + 0x1079);

        // Remove the AV handler -> exception falls through VEH to x64 .pdata frame handler!
        assert!(linker.seh.remove_vectored_exception_handler(h_second));
        let mut ctx2 = ExceptionContext {
            rip: h + 0x1075,
            ..ExceptionContext::default()
        };
        let res2 = linker.dispatch_exception(&av_rec, &mut ctx2);
        match res2 {
            ExceptionDispatchResult::FrameHandlerFound {
                image_base,
                handler_va,
                ..
            } => {
                assert_eq!(image_base, h);
                assert_eq!(handler_va, Some(h + 0x1180));
            }
            other => panic!("expected FrameHandlerFound, got {other:?}"),
        }
    }

    #[test]
    fn test_vibe_win_default_forwarders_and_ordinal_resolution() {
        let mut linker = NativeModuleLinker::with_vibe_win_defaults();

        let k32 = linker.ldr_load_dll("kernel32.dll").unwrap();
        let ntdll = linker.ldr_load_dll("ntdll.dll").unwrap();
        let ole32 = linker.ldr_load_dll("ole32.dll").unwrap();
        let ws2 = linker.ldr_load_dll("ws2_32.dll").unwrap();
        let comctl = linker.ldr_load_dll("comctl32.dll").unwrap();

        // KERNEL32.HeapAlloc -> NTDLL.RtlAllocateHeap
        let heap_alloc = linker
            .resolve_forwarder_chain(k32, ProcLookup::ByName("HeapAlloc"))
            .expect("HeapAlloc forwarder");
        assert_eq!(heap_alloc.final_module, "ntdll.dll");
        assert_eq!(heap_alloc.final_symbol.as_deref(), Some("RtlAllocateHeap"));
        assert_eq!(heap_alloc.forwarder_chain, vec!["NTDLL.RtlAllocateHeap"]);
        assert_eq!(
            heap_alloc.address,
            linker
                .ldr_get_procedure_address(ntdll, ProcLookup::ByName("RtlAllocateHeap"))
                .unwrap()
        );

        // KERNEL32.EnterCriticalSection -> NTDLL.RtlEnterCriticalSection
        let enter_cs = linker
            .resolve_forwarder_chain(k32, ProcLookup::ByName("EnterCriticalSection"))
            .expect("EnterCriticalSection forwarder");
        assert_eq!(enter_cs.final_module, "ntdll.dll");
        assert_eq!(
            enter_cs.final_symbol.as_deref(),
            Some("RtlEnterCriticalSection")
        );

        // OLE32.CoInitializeEx -> COMBASE.CoInitializeEx
        let co_init = linker
            .resolve_forwarder_chain(ole32, ProcLookup::ByName("CoInitializeEx"))
            .expect("CoInitializeEx forwarder");
        assert_eq!(co_init.final_module, "combase.dll");
        assert_eq!(co_init.final_symbol.as_deref(), Some("CoInitializeEx"));

        // Ordinal-to-name and name-to-ordinal resolution on ws2_32 & comctl32
        assert_eq!(
            linker.resolve_ordinal_to_name(ws2, 115).as_deref(),
            Some("WSAStartup")
        );
        assert_eq!(linker.resolve_name_to_ordinal(ws2, "socket"), Some(23));
        assert_eq!(
            linker.resolve_ordinal_to_name(comctl, 17).as_deref(),
            Some("InitCommonControls")
        );
    }

    #[test]
    fn test_sxs_manifest_with_bom_and_xml_comments() {
        let xml = "\u{FEFF}<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!-- Comment with <fakeTag> and > inside -->
<assembly xmlns=\"urn:schemas-microsoft-com:asm.v1\" manifestVersion=\"1.0\">
  <assemblyIdentity name=\"Vibe.BomTest\" version=\"2.0.0.0\" processorArchitecture=\"amd64\"/>
  <dependency>
    <dependentAssembly>
      <assemblyIdentity type=\"win32\" name=\"Microsoft.Windows.Common-Controls\" version=\"6.0.0.0\"/>
    </dependentAssembly>
  </dependency>
  <trustInfo xmlns=\"urn:schemas-microsoft-com:asm.v3\">
    <security>
      <requestedPrivileges>
        <requestedExecutionLevel level=\"highestAvailable\" uiAccess=\"true\"/>
      </requestedPrivileges>
    </security>
  </trustInfo>
  <application xmlns=\"urn:schemas-microsoft-com:asm.v3\">
    <windowsSettings>
      <dpiAware>true/pm</dpiAware>
    </windowsSettings>
  </application>
</assembly>";
        let parsed = ActCtxManager::parse_manifest_xml(xml);
        assert_eq!(parsed.identity.unwrap().name, "Vibe.BomTest");
        assert_eq!(parsed.execution_level, ExecutionLevel::HighestAvailable);
        assert!(parsed.ui_access);
        assert_eq!(parsed.dpi_awareness, DpiAwareness::PerMonitor);
        assert_eq!(parsed.dependencies.len(), 1);
        assert_eq!(
            parsed.dependencies[0].name,
            "Microsoft.Windows.Common-Controls"
        );
    }
}
