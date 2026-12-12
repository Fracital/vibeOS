//! Zero-dependency Rust implementations of legacy Windows debug, image helper,
//! multi-language, and text services framework DLLs:
//! - `imagehlp.dll`, `dbghelp.dll` (`ImageHlpDbgHelp`)
//! - `mlang.dll`, `msctf.dll` (`MLangCtfHost`)

use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// imagehlp.dll + dbghelp.dll
// ---------------------------------------------------------------------------

/// `SYMOPT_*` flags for `SymSetOptions`.
pub mod symopt_flags {
    pub const SYMOPT_CASE_INSENSITIVE: u32 = 0x0000_0001;
    pub const SYMOPT_UNDNAME: u32 = 0x0000_0002;
    pub const SYMOPT_DEFERRED_LOADS: u32 = 0x0000_0004;
    pub const SYMOPT_LOAD_LINES: u32 = 0x0000_0010;
}

/// `UNDNAME_*` flags for `UnDecorateSymbolName`.
pub mod undname_flags {
    pub const UNDNAME_COMPLETE: u32 = 0x0000;
    pub const UNDNAME_NO_LEADING_UNDERSCORES: u32 = 0x0001;
    pub const UNDNAME_NO_MS_KEYWORDS: u32 = 0x0002;
    pub const UNDNAME_NO_FUNCTION_RETURNS: u32 = 0x0004;
    pub const UNDNAME_NO_ACCESS_SPECIFIERS: u32 = 0x0080;
    pub const UNDNAME_NAME_ONLY: u32 = 0x1000;
}

/// `MINIDUMP_TYPE` flags for `MiniDumpWriteDump`.
pub mod minidump_type {
    pub const MINI_DUMP_NORMAL: u32 = 0x0000_0000;
    pub const MINI_DUMP_WITH_DATA_SEGS: u32 = 0x0000_0001;
    pub const MINI_DUMP_WITH_FULL_MEMORY: u32 = 0x0000_0002;
    pub const MINI_DUMP_WITH_HANDLE_DATA: u32 = 0x0000_0004;
}

/// Result of `CheckSumMappedFile`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PeChecksumResult {
    pub header_sum: u32,
    pub check_sum: u32,
    pub checksum_offset: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DbgHelpError {
    ImageTooSmall,
    InvalidDosSignature,
    InvalidPeSignature,
    InvalidOptionalHeader,
    NotInitialized,
    ModuleNotFound,
}

/// Computes the exact Windows PE `CheckSumMappedFile` 16-bit folded-carry checksum
/// matching Microsoft's `imagehlp.dll` / `ChkSum` algorithm.
pub fn checksum_mapped_file(image: &[u8]) -> Result<PeChecksumResult, DbgHelpError> {
    if image.len() < 0x40 {
        return Err(DbgHelpError::ImageTooSmall);
    }
    if &image[0..2] != b"MZ" {
        return Err(DbgHelpError::InvalidDosSignature);
    }

    let e_lfanew = u32::from_le_bytes([image[0x3C], image[0x3D], image[0x3E], image[0x3F]]) as usize;
    let checksum_offset = e_lfanew
        .checked_add(4 + 20 + 64)
        .ok_or(DbgHelpError::InvalidOptionalHeader)?;

    if e_lfanew.checked_add(26).is_none_or(|end| end > image.len()) {
        return Err(DbgHelpError::InvalidPeSignature);
    }
    if &image[e_lfanew..e_lfanew + 4] != b"PE\0\0" {
        return Err(DbgHelpError::InvalidPeSignature);
    }
    if checksum_offset
        .checked_add(4)
        .is_none_or(|end| end > image.len())
    {
        return Err(DbgHelpError::InvalidOptionalHeader);
    }

    let opt_magic = u16::from_le_bytes([image[e_lfanew + 24], image[e_lfanew + 25]]);
    if opt_magic != 0x010B && opt_magic != 0x020B {
        return Err(DbgHelpError::InvalidOptionalHeader);
    }

    let header_sum = u32::from_le_bytes([
        image[checksum_offset],
        image[checksum_offset + 1],
        image[checksum_offset + 2],
        image[checksum_offset + 3],
    ]);

    let mut sum: u32 = 0;
    let mut offset = 0usize;
    while offset < image.len() {
        let lo = if offset >= checksum_offset && offset < checksum_offset + 4 {
            0u8
        } else {
            image[offset]
        };
        let hi = if offset + 1 >= image.len()
            || (offset + 1 >= checksum_offset && offset + 1 < checksum_offset + 4)
        {
            0u8
        } else {
            image[offset + 1]
        };
        let word = u16::from_le_bytes([lo, hi]) as u32;
        sum += word;
        sum = (sum & 0xFFFF) + (sum >> 16);
        offset += 2;
    }

    // Final 16-bit end-around carry fold and length addition.
    sum = (sum & 0xFFFF) + (sum >> 16);
    let check_sum = sum.wrapping_add(image.len() as u32);

    Ok(PeChecksumResult {
        header_sum,
        check_sum,
        checksum_offset,
    })
}

/// Computes and writes the updated PE checksum back into `OptionalHeader.CheckSum`.
pub fn update_pe_checksum(image: &mut [u8]) -> Result<PeChecksumResult, DbgHelpError> {
    let res = checksum_mapped_file(image)?;
    let bytes = res.check_sum.to_le_bytes();
    image[res.checksum_offset..res.checksum_offset + 4].copy_from_slice(&bytes);
    Ok(PeChecksumResult {
        header_sum: res.check_sum,
        check_sum: res.check_sum,
        checksum_offset: res.checksum_offset,
    })
}

/// Demangles an MSVC C++ decorated symbol name (`UnDecorateSymbolName`).
pub fn undecorate_symbol_name(decorated: &str, flags: u32) -> String {
    if !decorated.starts_with('?') {
        return decorated.to_string();
    }

    let mut parser = MsvcDemangler::new(&decorated[1..]);
    match parser.parse_symbol(flags) {
        Some(result) => result,
        None => decorated.to_string(),
    }
}

struct MsvcDemangler<'a> {
    bytes: &'a [u8],
    pos: usize,
    backrefs: Vec<String>,
}

impl<'a> MsvcDemangler<'a> {
    fn new(input: &'a str) -> Self {
        Self {
            bytes: input.as_bytes(),
            pos: 0,
            backrefs: Vec::new(),
        }
    }

    fn peek(&self) -> Option<u8> {
        self.bytes.get(self.pos).copied()
    }

    fn next_byte(&mut self) -> Option<u8> {
        let b = self.peek()?;
        self.pos += 1;
        Some(b)
    }

    fn consume_if(&mut self, expected: u8) -> bool {
        if self.peek() == Some(expected) {
            self.pos += 1;
            true
        } else {
            false
        }
    }

    fn parse_symbol(&mut self, flags: u32) -> Option<String> {
        let mut special_op: Option<&'static str> = None;
        let mut is_ctor = false;
        let mut is_dtor = false;

        if self.consume_if(b'?') {
            match self.next_byte()? {
                b'0' => is_ctor = true,
                b'1' => is_dtor = true,
                b'2' => special_op = Some("operator new"),
                b'3' => special_op = Some("operator delete"),
                b'4' => special_op = Some("operator="),
                b'8' => special_op = Some("operator=="),
                b'9' => special_op = Some("operator!="),
                b'_' => {
                    if self.next_byte() == Some(b'7') {
                        special_op = Some("`vftable'");
                    } else {
                        special_op = Some("`special'");
                    }
                }
                _ => return None,
            }
        }

        let mut parts: Vec<String> = Vec::new();
        while let Some(b) = self.peek() {
            if b == b'@' {
                self.pos += 1;
                break;
            }
            if b.is_ascii_digit() {
                self.pos += 1;
                let idx = (b - b'0') as usize;
                let name = self.backrefs.get(idx)?.clone();
                parts.push(name);
            } else {
                let seg = self.read_until_at()?;
                if self.backrefs.len() < 10 {
                    self.backrefs.push(seg.clone());
                }
                parts.push(seg);
            }
        }

        if parts.is_empty() && special_op.is_none() {
            return None;
        }

        // MSVC encodes scopes inner-to-outer; reverse to outer::inner.
        parts.reverse();

        let qualified_name = if is_ctor {
            let class_name = parts.last()?.clone();
            parts.push(class_name);
            parts.join("::")
        } else if is_dtor {
            let class_name = parts.last()?.clone();
            parts.push(format!("~{class_name}"));
            parts.join("::")
        } else if let Some(op) = special_op {
            if parts.is_empty() {
                op.to_string()
            } else {
                parts.push(op.to_string());
                parts.join("::")
            }
        } else {
            parts.join("::")
        };

        if (flags & undname_flags::UNDNAME_NAME_ONLY) != 0 || self.peek().is_none() {
            return Some(qualified_name);
        }

        // Parse access / storage class code
        let storage = self.next_byte()?;
        let (access_prefix, is_member, is_static) = match storage {
            b'Y' => ("", false, false),
            b'Q' => ("public: ", true, false),
            b'I' => ("protected: ", true, false),
            b'A' => ("private: ", true, false),
            b'S' => ("public: static ", true, true),
            b'K' => ("protected: static ", true, true),
            b'C' => ("private: static ", true, true),
            b'U' => ("public: virtual ", true, false),
            b'M' => ("protected: virtual ", true, false),
            b'E' => ("private: virtual ", true, false),
            _ => return Some(qualified_name),
        };

        let mut this_const = false;
        if is_member && !is_static {
            // Optional 64-bit __ptr64 qualifier 'E'
            let _ = self.consume_if(b'E');
            if let Some(cv) = self.next_byte()
                && cv == b'B'
            {
                this_const = true;
            }
        }

        let callconv = match self.next_byte()? {
            b'A' => "__cdecl",
            b'E' => "__thiscall",
            b'G' => "__stdcall",
            b'I' => "__fastcall",
            _ => "__cdecl",
        };

        let ret_type = if is_ctor || is_dtor {
            let _ = self.consume_if(b'@');
            None
        } else {
            Some(self.parse_type()?)
        };

        let mut params: Vec<String> = Vec::new();
        if self.consume_if(b'X') {
            params.push("void".to_string());
            let _ = self.consume_if(b'Z');
        } else {
            while let Some(b) = self.peek() {
                if b == b'@' {
                    self.pos += 1;
                    let _ = self.consume_if(b'Z');
                    break;
                }
                if b == b'Z' {
                    self.pos += 1;
                    break;
                }
                params.push(self.parse_type()?);
            }
        }

        let mut out = String::new();
        if (flags & undname_flags::UNDNAME_NO_ACCESS_SPECIFIERS) == 0 {
            out.push_str(access_prefix);
        }
        if (flags & undname_flags::UNDNAME_NO_FUNCTION_RETURNS) == 0
            && let Some(ret) = ret_type
        {
            out.push_str(&ret);
            out.push(' ');
        }
        if (flags & undname_flags::UNDNAME_NO_MS_KEYWORDS) == 0 {
            out.push_str(callconv);
            out.push(' ');
        }
        out.push_str(&qualified_name);
        out.push('(');
        out.push_str(&params.join(", "));
        out.push(')');
        if this_const {
            out.push_str(" const");
        }
        Some(out)
    }

    fn read_until_at(&mut self) -> Option<String> {
        let start = self.pos;
        while let Some(b) = self.peek() {
            if b == b'@' {
                let s = std::str::from_utf8(&self.bytes[start..self.pos]).ok()?;
                self.pos += 1;
                return Some(s.to_string());
            }
            self.pos += 1;
        }
        None
    }

    fn parse_type(&mut self) -> Option<String> {
        match self.next_byte()? {
            b'X' => Some("void".to_string()),
            b'D' => Some("char".to_string()),
            b'E' => Some("unsigned char".to_string()),
            b'F' => Some("short".to_string()),
            b'G' => Some("unsigned short".to_string()),
            b'H' => Some("int".to_string()),
            b'I' => Some("unsigned int".to_string()),
            b'J' => Some("long".to_string()),
            b'K' => Some("unsigned long".to_string()),
            b'M' => Some("float".to_string()),
            b'N' => Some("double".to_string()),
            b'_' => match self.next_byte()? {
                b'N' => Some("bool".to_string()),
                b'W' => Some("wchar_t".to_string()),
                b'J' => Some("__int64".to_string()),
                b'K' => Some("unsigned __int64".to_string()),
                _ => Some("int".to_string()),
            },
            b'P' | b'Q' => {
                // Pointer: optional 'E' (__ptr64), then cv ('A' mutable, 'B' const)
                let _ = self.consume_if(b'E');
                let is_const = match self.next_byte()? {
                    b'B' => true,
                    b'A' => false,
                    _ => false,
                };
                let inner = self.parse_type()?;
                if is_const {
                    Some(format!("{inner} const *"))
                } else {
                    Some(format!("{inner} *"))
                }
            }
            b'A' => {
                let _ = self.consume_if(b'E');
                let is_const = self.next_byte()? == b'B';
                let inner = self.parse_type()?;
                if is_const {
                    Some(format!("{inner} const &"))
                } else {
                    Some(format!("{inner} &"))
                }
            }
            b'V' | b'U' => {
                let mut parts = Vec::new();
                while let Some(b) = self.peek() {
                    if b == b'@' {
                        self.pos += 1;
                        break;
                    }
                    parts.push(self.read_until_at()?);
                }
                parts.reverse();
                Some(parts.join("::"))
            }
            _ => None,
        }
    }
}

/// Symbol metadata returned by `SymFromAddr` and `SymFromName`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SymbolInfo {
    pub name: String,
    pub address: u64,
    pub size: u32,
    pub mod_base: u64,
    pub flags: u32,
}

/// Loaded module tracked by `ImageHlpDbgHelp`.
#[derive(Debug, Clone)]
pub struct LoadedModule {
    pub base_of_dll: u64,
    pub size_of_image: u32,
    pub module_name: String,
    pub image_name: String,
    pub time_date_stamp: u32,
    pub checksum: u32,
    pub symbols: Vec<SymbolInfo>,
}

/// Frame descriptor used by `StackWalk64`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct StackFrame64 {
    pub addr_pc: u64,
    pub addr_return: u64,
    pub addr_frame: u64,
    pub addr_stack: u64,
    pub params: [u64; 4],
}

/// Host implementing `imagehlp.dll` and `dbghelp.dll`.
#[derive(Debug, Clone, Default)]
pub struct ImageHlpDbgHelp {
    initialized: bool,
    pub options: u32,
    pub search_path: String,
    modules: BTreeMap<u64, LoadedModule>,
}

impl ImageHlpDbgHelp {
    pub fn sym_initialize(&mut self, user_search_path: Option<&str>) {
        self.initialized = true;
        self.search_path = user_search_path.unwrap_or_default().to_string();
        self.modules.clear();
    }

    pub fn sym_cleanup(&mut self) -> bool {
        let was_init = self.initialized;
        self.initialized = false;
        self.modules.clear();
        was_init
    }

    pub fn sym_set_options(&mut self, options: u32) -> u32 {
        let prev = self.options;
        self.options = options;
        prev
    }

    pub fn sym_load_module_ex_w(
        &mut self,
        image_name: impl Into<String>,
        module_name: impl Into<String>,
        base_of_dll: u64,
        size_of_image: u32,
        time_date_stamp: u32,
        checksum: u32,
    ) -> Result<u64, DbgHelpError> {
        if !self.initialized {
            return Err(DbgHelpError::NotInitialized);
        }
        self.modules.insert(
            base_of_dll,
            LoadedModule {
                base_of_dll,
                size_of_image,
                module_name: module_name.into(),
                image_name: image_name.into(),
                time_date_stamp,
                checksum,
                symbols: Vec::new(),
            },
        );
        Ok(base_of_dll)
    }

    pub fn sym_add_symbol(
        &mut self,
        mod_base: u64,
        name: impl Into<String>,
        address: u64,
        size: u32,
    ) -> Result<(), DbgHelpError> {
        let module = self
            .modules
            .get_mut(&mod_base)
            .ok_or(DbgHelpError::ModuleNotFound)?;
        module.symbols.push(SymbolInfo {
            name: name.into(),
            address,
            size,
            mod_base,
            flags: 0,
        });
        module.symbols.sort_by_key(|s| s.address);
        Ok(())
    }

    /// Resolves `address` to the nearest preceding symbol and returns `(SymbolInfo, displacement)`.
    pub fn sym_from_addr(&self, address: u64) -> Option<(SymbolInfo, u64)> {
        if !self.initialized {
            return None;
        }
        let module = self.modules.values().find(|m| {
            address >= m.base_of_dll && address < m.base_of_dll.saturating_add(m.size_of_image as u64)
        })?;

        let sym = module
            .symbols
            .iter()
            .rev()
            .find(|s| s.address <= address)?;

        let mut info = sym.clone();
        if (self.options & symopt_flags::SYMOPT_UNDNAME) != 0 {
            info.name = undecorate_symbol_name(&info.name, undname_flags::UNDNAME_NAME_ONLY);
        }
        Some((info, address - sym.address))
    }

    /// Looks up a symbol by `"symbol"` or `"module!symbol"`.
    pub fn sym_from_name(&self, query: &str) -> Option<SymbolInfo> {
        if !self.initialized {
            return None;
        }
        let case_insensitive = (self.options & symopt_flags::SYMOPT_CASE_INSENSITIVE) != 0;
        let (mod_filter, sym_name) = match query.split_once('!') {
            Some((m, s)) => (Some(m), s),
            None => (None, query),
        };

        for module in self.modules.values() {
            if let Some(mf) = mod_filter
                && !module.module_name.eq_ignore_ascii_case(mf)
            {
                continue;
            }
            for sym in &module.symbols {
                let matched = if case_insensitive {
                    sym.name.eq_ignore_ascii_case(sym_name)
                } else {
                    sym.name == sym_name
                };
                if matched {
                    return Some(sym.clone());
                }
            }
        }
        None
    }

    /// Walks a frame-pointer stack chain (`StackWalk64`) using a caller-supplied memory reader.
    /// `is_64bit`: `true` for x64 RBP chain (8-byte slots), `false` for x86 EBP chain (4-byte slots).
    pub fn stack_walk64<F>(
        &self,
        is_64bit: bool,
        frame: &mut StackFrame64,
        mut read_memory: F,
    ) -> bool
    where
        F: FnMut(u64, &mut [u8]) -> bool,
    {
        if frame.addr_frame == 0 {
            return false;
        }

        let ptr_size: u64 = if is_64bit { 8 } else { 4 };
        let mut raw = [0u8; 16];
        let slice = &mut raw[..(ptr_size as usize * 2)];
        if !read_memory(frame.addr_frame, slice) {
            return false;
        }

        let (next_frame, ret_addr) = if is_64bit {
            let nf = u64::from_le_bytes(slice[0..8].try_into().unwrap());
            let ra = u64::from_le_bytes(slice[8..16].try_into().unwrap());
            (nf, ra)
        } else {
            let nf = u32::from_le_bytes(slice[0..4].try_into().unwrap()) as u64;
            let ra = u32::from_le_bytes(slice[4..8].try_into().unwrap()) as u64;
            (nf, ra)
        };

        if ret_addr == 0 {
            return false;
        }

        // Guard against corrupted/non-monotonic frame chains.
        if next_frame != 0 && next_frame <= frame.addr_frame {
            return false;
        }

        frame.addr_return = ret_addr;
        frame.addr_pc = ret_addr;
        frame.addr_stack = frame.addr_frame.saturating_add(ptr_size * 2);
        frame.addr_frame = next_frame;
        true
    }

    /// Builds a valid Windows `MDMP` minidump buffer (`MiniDumpWriteDump`) with
    /// `MINIDUMP_HEADER`, `MINIDUMP_DIRECTORY`, `SystemInfoStream` (7), and `ModuleListStream` (4).
    pub fn minidump_write_dump(
        &self,
        timestamp: u32,
        dump_flags: u32,
        processor_arch: u16,
        num_processors: u8,
    ) -> Vec<u8> {
        let mut buf = Vec::new();
        let num_streams: u32 = 2;
        let header_size: u32 = 32;
        let dir_size: u32 = num_streams * 12;
        let sysinfo_rva: u32 = header_size + dir_size;
        let sysinfo_size: u32 = 56;
        let modlist_rva: u32 = sysinfo_rva + sysinfo_size;

        // Build ModuleListStream payload (4-byte count + 108 bytes per MINIDUMP_MODULE)
        let mut mod_stream = Vec::new();
        mod_stream.extend_from_slice(&(self.modules.len() as u32).to_le_bytes());
        for m in self.modules.values() {
            mod_stream.extend_from_slice(&m.base_of_dll.to_le_bytes()); // BaseOfImage (8)
            mod_stream.extend_from_slice(&m.size_of_image.to_le_bytes()); // SizeOfImage (4)
            mod_stream.extend_from_slice(&m.checksum.to_le_bytes()); // CheckSum (4)
            mod_stream.extend_from_slice(&m.time_date_stamp.to_le_bytes()); // TimeDateStamp (4)
            mod_stream.extend_from_slice(&0u32.to_le_bytes()); // ModuleNameRva (4)
            mod_stream.extend_from_slice(&[0u8; 52]); // VS_FIXEDFILEINFO (52)
            mod_stream.extend_from_slice(&[0u8; 32]); // CvRecord + MiscRecord + Reserved (32)
        }
        let modlist_size = mod_stream.len() as u32;

        // MINIDUMP_HEADER (32 bytes)
        buf.extend_from_slice(b"MDMP"); // Signature
        buf.extend_from_slice(&0x0000_A793u32.to_le_bytes()); // Version
        buf.extend_from_slice(&num_streams.to_le_bytes()); // NumberOfStreams
        buf.extend_from_slice(&header_size.to_le_bytes()); // StreamDirectoryRva
        buf.extend_from_slice(&0u32.to_le_bytes()); // CheckSum
        buf.extend_from_slice(&timestamp.to_le_bytes()); // TimeDateStamp
        buf.extend_from_slice(&(dump_flags as u64).to_le_bytes()); // Flags

        // Stream directory entry 0: SystemInfoStream (7)
        buf.extend_from_slice(&7u32.to_le_bytes());
        buf.extend_from_slice(&sysinfo_size.to_le_bytes());
        buf.extend_from_slice(&sysinfo_rva.to_le_bytes());

        // Stream directory entry 1: ModuleListStream (4)
        buf.extend_from_slice(&4u32.to_le_bytes());
        buf.extend_from_slice(&modlist_size.to_le_bytes());
        buf.extend_from_slice(&modlist_rva.to_le_bytes());

        // MINIDUMP_SYSTEM_INFO (56 bytes)
        let mut sysinfo = [0u8; 56];
        sysinfo[0..2].copy_from_slice(&processor_arch.to_le_bytes());
        sysinfo[6] = num_processors;
        sysinfo[7] = 1; // VER_NT_WORKSTATION
        sysinfo[8..12].copy_from_slice(&10u32.to_le_bytes()); // MajorVersion
        sysinfo[12..16].copy_from_slice(&0u32.to_le_bytes()); // MinorVersion
        sysinfo[16..20].copy_from_slice(&19045u32.to_le_bytes()); // BuildNumber
        sysinfo[20..24].copy_from_slice(&2u32.to_le_bytes()); // VER_PLATFORM_WIN32_NT
        buf.extend_from_slice(&sysinfo);

        // ModuleListStream
        buf.extend_from_slice(&mod_stream);
        buf
    }
}

// ---------------------------------------------------------------------------
// mlang.dll (IMultiLanguage2) + msctf.dll (ITfThreadMgr / ITfInputProcessorProfiles)
// ---------------------------------------------------------------------------

/// `MIMECPINFO` descriptor returned by `IMultiLanguage2::GetCodePageInfo`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct MimeCodePageInfo {
    pub code_page: u32,
    pub family_code_page: u32,
    pub description: &'static str,
    pub web_charset: &'static str,
    pub header_charset: &'static str,
    pub body_charset: &'static str,
}

/// `DetectEncodingInfo` returned by `IMultiLanguage2::DetectInputCodepage`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DetectEncodingInfo {
    pub lang_id: u32,
    pub code_page: u32,
    pub doc_percent: i32,
    pub confidence: i32,
}

const CODEPAGE_TABLE: &[MimeCodePageInfo] = &[
    MimeCodePageInfo {
        code_page: 65001,
        family_code_page: 1200,
        description: "Unicode (UTF-8)",
        web_charset: "utf-8",
        header_charset: "utf-8",
        body_charset: "utf-8",
    },
    MimeCodePageInfo {
        code_page: 1200,
        family_code_page: 1200,
        description: "Unicode (UTF-16LE)",
        web_charset: "utf-16",
        header_charset: "utf-16",
        body_charset: "utf-16",
    },
    MimeCodePageInfo {
        code_page: 1201,
        family_code_page: 1200,
        description: "Unicode (UTF-16BE)",
        web_charset: "unicodeFFFE",
        header_charset: "unicodeFFFE",
        body_charset: "unicodeFFFE",
    },
    MimeCodePageInfo {
        code_page: 1252,
        family_code_page: 1252,
        description: "Western European (Windows)",
        web_charset: "Windows-1252",
        header_charset: "Windows-1252",
        body_charset: "iso-8859-1",
    },
    MimeCodePageInfo {
        code_page: 932,
        family_code_page: 932,
        description: "Japanese (Shift-JIS)",
        web_charset: "shift_jis",
        header_charset: "iso-2022-jp",
        body_charset: "iso-2022-jp",
    },
    MimeCodePageInfo {
        code_page: 936,
        family_code_page: 936,
        description: "Chinese Simplified (GB2312)",
        web_charset: "gb2312",
        header_charset: "gb2312",
        body_charset: "gb2312",
    },
    MimeCodePageInfo {
        code_page: 20127,
        family_code_page: 1252,
        description: "US-ASCII",
        web_charset: "us-ascii",
        header_charset: "us-ascii",
        body_charset: "us-ascii",
    },
    MimeCodePageInfo {
        code_page: 28591,
        family_code_page: 1252,
        description: "Western European (ISO)",
        web_charset: "iso-8859-1",
        header_charset: "iso-8859-1",
        body_charset: "iso-8859-1",
    },
];

/// Windows-1252 mapping for bytes `0x80..=0x9F`.
const CP1252_80_9F: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

/// `IMultiLanguage2` implementation (`mlang.dll`).
#[derive(Debug, Clone, Default)]
pub struct MultiLanguage2;

impl MultiLanguage2 {
    pub fn get_code_page_info(&self, code_page: u32) -> Option<MimeCodePageInfo> {
        CODEPAGE_TABLE
            .iter()
            .copied()
            .find(|info| info.code_page == code_page)
    }

    pub fn get_charset_info(&self, charset: &str) -> Option<MimeCodePageInfo> {
        let lower = charset.trim().to_ascii_lowercase();
        CODEPAGE_TABLE.iter().copied().find(|info| {
            info.web_charset.eq_ignore_ascii_case(&lower)
                || info.body_charset.eq_ignore_ascii_case(&lower)
                || info.header_charset.eq_ignore_ascii_case(&lower)
        })
    }

    /// Detects the input codepage (`UTF-8`, `UTF-16LE`, `UTF-16BE`, `Shift-JIS`, `Windows-1252`, `US-ASCII`).
    pub fn detect_input_codepage(&self, bytes: &[u8]) -> Vec<DetectEncodingInfo> {
        if bytes.is_empty() {
            return vec![DetectEncodingInfo {
                lang_id: 0x0409,
                code_page: 20127,
                doc_percent: 100,
                confidence: 100,
            }];
        }

        // BOM checks first.
        if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
            return vec![DetectEncodingInfo {
                lang_id: 0,
                code_page: 65001,
                doc_percent: 100,
                confidence: 100,
            }];
        }
        if bytes.starts_with(&[0xFF, 0xFE]) {
            return vec![DetectEncodingInfo {
                lang_id: 0,
                code_page: 1200,
                doc_percent: 100,
                confidence: 100,
            }];
        }
        if bytes.starts_with(&[0xFE, 0xFF]) {
            return vec![DetectEncodingInfo {
                lang_id: 0,
                code_page: 1201,
                doc_percent: 100,
                confidence: 100,
            }];
        }

        // Heuristic BOM-less UTF-16 detection via zero bytes in even/odd positions.
        if bytes.len() >= 4 && bytes.len().is_multiple_of(2) {
            let mut even_zeros = 0usize;
            let mut odd_zeros = 0usize;
            for (i, &b) in bytes.iter().enumerate() {
                if b == 0 {
                    if i % 2 == 0 {
                        even_zeros += 1;
                    } else {
                        odd_zeros += 1;
                    }
                }
            }
            let pairs = bytes.len() / 2;
            if odd_zeros * 4 >= pairs * 3 && even_zeros == 0 {
                return vec![DetectEncodingInfo {
                    lang_id: 0,
                    code_page: 1200,
                    doc_percent: 100,
                    confidence: 95,
                }];
            }
            if even_zeros * 4 >= pairs * 3 && odd_zeros == 0 {
                return vec![DetectEncodingInfo {
                    lang_id: 0,
                    code_page: 1201,
                    doc_percent: 100,
                    confidence: 95,
                }];
            }
        }

        if bytes.iter().all(|&b| b < 0x80) {
            return vec![DetectEncodingInfo {
                lang_id: 0x0409,
                code_page: 20127,
                doc_percent: 100,
                confidence: 100,
            }];
        }

        let mut results = Vec::new();

        if std::str::from_utf8(bytes).is_ok() {
            results.push(DetectEncodingInfo {
                lang_id: 0,
                code_page: 65001,
                doc_percent: 100,
                confidence: 98,
            });
        }

        let sjis_score = score_shift_jis(bytes);
        if sjis_score > 0 {
            results.push(DetectEncodingInfo {
                lang_id: 0x0411,
                code_page: 932,
                doc_percent: 100,
                confidence: sjis_score,
            });
        }

        results.push(DetectEncodingInfo {
            lang_id: 0x0409,
            code_page: 1252,
            doc_percent: 100,
            confidence: if results.is_empty() { 90 } else { 40 },
        });

        results.sort_by(|a, b| b.confidence.cmp(&a.confidence));
        results
    }

    /// Converts bytes from a supported codepage into a Rust UTF-8 `String`.
    pub fn convert_string_to_unicode(&self, src_cp: u32, bytes: &[u8]) -> Option<String> {
        match src_cp {
            65001 | 20127 => Some(String::from_utf8_lossy(bytes).into_owned()),
            1200 => {
                let slice = bytes.strip_prefix(&[0xFF, 0xFE]).unwrap_or(bytes);
                let units: Vec<u16> = slice
                    .chunks_exact(2)
                    .map(|c| u16::from_le_bytes([c[0], c[1]]))
                    .collect();
                Some(String::from_utf16_lossy(&units))
            }
            1201 => {
                let slice = bytes.strip_prefix(&[0xFE, 0xFF]).unwrap_or(bytes);
                let units: Vec<u16> = slice
                    .chunks_exact(2)
                    .map(|c| u16::from_be_bytes([c[0], c[1]]))
                    .collect();
                Some(String::from_utf16_lossy(&units))
            }
            1252 | 28591 => {
                let mut out = String::with_capacity(bytes.len());
                for &b in bytes {
                    if src_cp == 1252 && (0x80..=0x9F).contains(&b) {
                        out.push(CP1252_80_9F[(b - 0x80) as usize]);
                    } else {
                        out.push(b as char);
                    }
                }
                Some(out)
            }
            _ => None,
        }
    }
}

fn score_shift_jis(bytes: &[u8]) -> i32 {
    let mut i = 0usize;
    let mut valid_pairs = 0usize;
    let mut invalid_non_ascii = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if b < 0x80 {
            i += 1;
        } else if (0xA1..=0xDF).contains(&b) {
            // Half-width katakana
            i += 1;
        } else if ((0x81..=0x9F).contains(&b) || (0xE0..=0xEF).contains(&b)) && i + 1 < bytes.len()
        {
            let b2 = bytes[i + 1];
            if (0x40..=0x7E).contains(&b2) || (0x80..=0xFC).contains(&b2) {
                valid_pairs += 1;
                i += 2;
            } else {
                invalid_non_ascii += 1;
                i += 1;
            }
        } else {
            invalid_non_ascii += 1;
            i += 1;
        }
    }

    if valid_pairs > 0 && invalid_non_ascii == 0 {
        95
    } else if valid_pairs > invalid_non_ascii * 2 {
        70
    } else {
        0
    }
}

/// Language profile entry managed by `ITfInputProcessorProfiles` (`msctf.dll`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TfLanguageProfile {
    pub lang_id: u16,
    pub clsid: String,
    pub guid_profile: String,
    pub description: String,
    pub enabled: bool,
    pub active: bool,
}

/// Active IME composition state in `ITfThreadMgr` (`msctf.dll`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TfComposition {
    pub doc_mgr_id: u32,
    pub text: String,
    pub cursor_pos: usize,
    pub active: bool,
}

/// `ITfThreadMgr` and `ITfInputProcessorProfiles` state (`msctf.dll`).
#[derive(Debug, Clone)]
pub struct CtfThreadMgr {
    activate_count: u32,
    next_client_id: u32,
    next_doc_id: u32,
    focused_doc: Option<u32>,
    documents: Vec<u32>,
    current_lang_id: u16,
    profiles: Vec<TfLanguageProfile>,
    composition: Option<TfComposition>,
}

impl Default for CtfThreadMgr {
    fn default() -> Self {
        Self {
            activate_count: 0,
            next_client_id: 1,
            next_doc_id: 1,
            focused_doc: None,
            documents: Vec::new(),
            current_lang_id: 0x0409, // en-US
            profiles: vec![TfLanguageProfile {
                lang_id: 0x0409,
                clsid: "{00000000-0000-0000-0000-000000000000}".to_string(),
                guid_profile: "{00000000-0000-0000-0000-000000000001}".to_string(),
                description: "English (United States)".to_string(),
                enabled: true,
                active: true,
            }],
            composition: None,
        }
    }
}

impl CtfThreadMgr {
    pub fn activate(&mut self) -> u32 {
        self.activate_count += 1;
        let cid = self.next_client_id;
        self.next_client_id += 1;
        cid
    }

    pub fn deactivate(&mut self) -> bool {
        if self.activate_count > 0 {
            self.activate_count -= 1;
            true
        } else {
            false
        }
    }

    pub fn is_active(&self) -> bool {
        self.activate_count > 0
    }

    pub fn create_document_mgr(&mut self) -> u32 {
        let id = self.next_doc_id;
        self.next_doc_id += 1;
        self.documents.push(id);
        id
    }

    pub fn set_focus(&mut self, doc_mgr_id: Option<u32>) -> bool {
        match doc_mgr_id {
            Some(id) if self.documents.contains(&id) => {
                self.focused_doc = Some(id);
                true
            }
            None => {
                self.focused_doc = None;
                true
            }
            _ => false,
        }
    }

    pub fn get_focus(&self) -> Option<u32> {
        self.focused_doc
    }

    pub fn register_language_profile(
        &mut self,
        lang_id: u16,
        clsid: impl Into<String>,
        guid_profile: impl Into<String>,
        description: impl Into<String>,
    ) {
        self.profiles.push(TfLanguageProfile {
            lang_id,
            clsid: clsid.into(),
            guid_profile: guid_profile.into(),
            description: description.into(),
            enabled: true,
            active: false,
        });
    }

    pub fn change_current_language(&mut self, lang_id: u16) -> bool {
        if !self.profiles.iter().any(|p| p.lang_id == lang_id && p.enabled) {
            return false;
        }
        self.current_lang_id = lang_id;
        for p in &mut self.profiles {
            p.active = p.lang_id == lang_id;
        }
        true
    }

    pub fn get_current_language(&self) -> u16 {
        self.current_lang_id
    }

    pub fn start_composition(&mut self, doc_mgr_id: u32) -> bool {
        if !self.documents.contains(&doc_mgr_id) {
            return false;
        }
        self.composition = Some(TfComposition {
            doc_mgr_id,
            text: String::new(),
            cursor_pos: 0,
            active: true,
        });
        true
    }

    pub fn update_composition(&mut self, text: impl Into<String>, cursor_pos: usize) -> bool {
        if let Some(comp) = &mut self.composition
            && comp.active
        {
            comp.text = text.into();
            comp.cursor_pos = cursor_pos.min(comp.text.len());
            return true;
        }
        false
    }

    pub fn end_composition(&mut self) -> Option<String> {
        self.composition.take().map(|c| c.text)
    }

    pub fn active_composition(&self) -> Option<&TfComposition> {
        self.composition.as_ref()
    }
}

/// Combined host for `mlang.dll` (`IMultiLanguage2`) and `msctf.dll` (`ITfThreadMgr` / `ITfInputProcessorProfiles`).
#[derive(Debug, Clone, Default)]
pub struct MLangCtfHost {
    pub mlang: MultiLanguage2,
    pub ctf: CtfThreadMgr,
}
