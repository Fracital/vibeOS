//! Freestanding Rust port of `src/nt/pe.ts` (PE32 and PE32+ executable/DLL header,
//! section table, RVA-to-file-offset, and import directory parser).
//!
//! Compiles to standalone `wasm32-unknown-unknown` with zero host imports and zero
//! heap allocations. Every field layout, bound, error case, and truncation rule
//! matches `src/nt/pe.ts` byte-for-byte.

#![cfg_attr(all(not(test), target_arch = "wasm32"), no_std)]

#[cfg(all(not(test), target_arch = "wasm32"))]
#[panic_handler]
fn panic(_info: &core::panic::PanicInfo<'_>) -> ! {
    loop {}
}

pub const PE_WASM_VERSION: u32 = 1;

const DOS_MAGIC: u16 = 0x5a4d; // 'MZ'
const PE_SIGNATURE: u32 = 0x0000_4550; // 'PE\0\0'
const PE32_MAGIC: u16 = 0x010b;
const PE32_PLUS_MAGIC: u16 = 0x020b;

const IMAGE_FILE_EXECUTABLE_IMAGE: u16 = 0x0002;
const IMAGE_FILE_DLL: u16 = 0x2000;

pub const PE_BUF_CAP: usize = 2 * 1024 * 1024; // 2 MiB
pub const MAX_DATA_DIRS: usize = 16;
pub const MAX_SECTIONS: usize = 96;
pub const MAX_IMPORT_DESCS: usize = 256;
pub const MAX_IMPORT_FUNCS_PER_DESC: usize = 1024;
pub const MAX_IMPORT_FUNCS_TOTAL: usize = 4096;
pub const MAX_ASCIIZ_LEN: usize = 256;

// Error codes returned by pe_get_error_code().
pub const ERR_NONE: u32 = 0;
pub const ERR_TOO_SMALL: u32 = 1;
pub const ERR_BAD_DOS_MAGIC: u32 = 2;
pub const ERR_BAD_LFANEW: u32 = 3;
pub const ERR_BAD_PE_SIG: u32 = 4;
pub const ERR_BAD_OPT_HEADER_SIZE: u32 = 5;
pub const ERR_BAD_OPT_MAGIC: u32 = 6;
pub const ERR_PE32_PLUS_OPT_TOO_SMALL: u32 = 7;
pub const ERR_TRUNCATED_SECTION: u32 = 8;

pub const UNMAPPED_NAME: u32 = 0xffff_ffff;
pub const FUNC_KIND_NAME: u32 = 0;
pub const FUNC_KIND_ORDINAL: u32 = 1;

#[repr(C)]
#[derive(Copy, Clone)]
pub struct PeHeaderOut {
    pub e_lfanew: u32,
    pub machine: u32,
    pub number_of_sections: u32,
    pub time_date_stamp: u32,
    pub characteristics: u32,
    pub is_dll: u32,
    pub is_executable: u32,
    pub is_pe32_plus: u32,
    pub entry_point_rva: u32,
    pub image_base_lo: u32,
    pub image_base_hi: u32,
    pub section_alignment: u32,
    pub file_alignment: u32,
    pub major_os_version: u32,
    pub minor_os_version: u32,
    pub size_of_image: u32,
    pub size_of_headers: u32,
    pub subsystem: u32,
    pub dll_characteristics: u32,
    pub data_dir_count: u32,
    pub section_count: u32,
    pub import_count: u32,
    pub import_func_count: u32,
    pub error_code: u32,
}

impl PeHeaderOut {
    pub const fn zeroed() -> Self {
        Self {
            e_lfanew: 0,
            machine: 0,
            number_of_sections: 0,
            time_date_stamp: 0,
            characteristics: 0,
            is_dll: 0,
            is_executable: 0,
            is_pe32_plus: 0,
            entry_point_rva: 0,
            image_base_lo: 0,
            image_base_hi: 0,
            section_alignment: 0,
            file_alignment: 0,
            major_os_version: 0,
            minor_os_version: 0,
            size_of_image: 0,
            size_of_headers: 0,
            subsystem: 0,
            dll_characteristics: 0,
            data_dir_count: 0,
            section_count: 0,
            import_count: 0,
            import_func_count: 0,
            error_code: 0,
        }
    }
}

#[repr(C)]
#[derive(Copy, Clone)]
pub struct PeDataDirOut {
    pub virtual_address: u32,
    pub size: u32,
}

impl PeDataDirOut {
    pub const fn zeroed() -> Self {
        Self {
            virtual_address: 0,
            size: 0,
        }
    }
}

/// 32 bytes per section entry.
#[repr(C)]
#[derive(Copy, Clone)]
pub struct PeSectionOut {
    pub name: [u8; 8],
    pub virtual_size: u32,
    pub virtual_address: u32,
    pub size_of_raw_data: u32,
    pub pointer_to_raw_data: u32,
    pub characteristics: u32,
    pub name_len: u32,
}

impl PeSectionOut {
    pub const fn zeroed() -> Self {
        Self {
            name: [0; 8],
            virtual_size: 0,
            virtual_address: 0,
            size_of_raw_data: 0,
            pointer_to_raw_data: 0,
            characteristics: 0,
            name_len: 0,
        }
    }
}

/// 20 bytes per import descriptor.
#[repr(C)]
#[derive(Copy, Clone)]
pub struct PeImportDescOut {
    pub dll_name_off: u32,
    pub dll_name_len: u32,
    pub dll_name_rva: u32,
    pub func_start: u32,
    pub func_count: u32,
}

impl PeImportDescOut {
    pub const fn zeroed() -> Self {
        Self {
            dll_name_off: 0,
            dll_name_len: 0,
            dll_name_rva: 0,
            func_start: 0,
            func_count: 0,
        }
    }
}

/// 12 bytes per imported function entry.
#[repr(C)]
#[derive(Copy, Clone)]
pub struct PeImportFuncOut {
    pub kind: u32,
    pub val: u32, // offset into buf when kind==0, ordinal when kind==1
    pub len: u32, // byte length when kind==0, 0 when kind==1
}

impl PeImportFuncOut {
    pub const fn zeroed() -> Self {
        Self {
            kind: 0,
            val: 0,
            len: 0,
        }
    }
}

pub struct PeParserState {
    pub buf: [u8; PE_BUF_CAP],
    pub buf_len: usize,
    pub header: PeHeaderOut,
    pub data_dirs: [PeDataDirOut; MAX_DATA_DIRS],
    pub sections: [PeSectionOut; MAX_SECTIONS],
    pub imports: [PeImportDescOut; MAX_IMPORT_DESCS],
    pub import_funcs: [PeImportFuncOut; MAX_IMPORT_FUNCS_TOTAL],
}

#[inline]
fn read_u16_le(bytes: &[u8], off: usize) -> u16 {
    u16::from_le_bytes([bytes[off], bytes[off + 1]])
}

#[inline]
fn read_u32_le(bytes: &[u8], off: usize) -> u32 {
    u32::from_le_bytes([bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]])
}

#[inline]
fn read_u64_le(bytes: &[u8], off: usize) -> u64 {
    u64::from_le_bytes([
        bytes[off],
        bytes[off + 1],
        bytes[off + 2],
        bytes[off + 3],
        bytes[off + 4],
        bytes[off + 5],
        bytes[off + 6],
        bytes[off + 7],
    ])
}

#[inline]
fn asciiz_len(bytes: &[u8], off: usize, max_len: usize) -> usize {
    if off >= bytes.len() {
        return 0;
    }
    let limit = core::cmp::min(bytes.len(), off.saturating_add(max_len));
    let mut end = off;
    while end < limit && bytes[end] != 0 {
        end += 1;
    }
    end - off
}

impl PeParserState {
    pub const fn new() -> Self {
        Self {
            buf: [0; PE_BUF_CAP],
            buf_len: 0,
            header: PeHeaderOut::zeroed(),
            data_dirs: [PeDataDirOut::zeroed(); MAX_DATA_DIRS],
            sections: [PeSectionOut::zeroed(); MAX_SECTIONS],
            imports: [PeImportDescOut::zeroed(); MAX_IMPORT_DESCS],
            import_funcs: [PeImportFuncOut::zeroed(); MAX_IMPORT_FUNCS_TOTAL],
        }
    }

    pub fn is_pe_binary(&self) -> bool {
        let len = self.buf_len;
        if len < 0x40 {
            return false;
        }
        let bytes = &self.buf[..len];
        if read_u16_le(bytes, 0) != DOS_MAGIC {
            return false;
        }
        let lfanew = read_u32_le(bytes, 0x3c) as usize;
        if lfanew.saturating_add(4) > len {
            return false;
        }
        read_u32_le(bytes, lfanew) == PE_SIGNATURE
    }

    pub fn rva_to_file_offset(&self, rva: u32) -> Option<u32> {
        if rva == 0 {
            return None;
        }
        let count = self.header.section_count as usize;
        for i in 0..count {
            let sec = &self.sections[i];
            let span = core::cmp::max(sec.virtual_size, sec.size_of_raw_data);
            let end = sec.virtual_address.wrapping_add(span);
            if rva >= sec.virtual_address && (rva as u64) < (sec.virtual_address as u64 + span as u64) {
                let _ = end;
                let delta = rva - sec.virtual_address;
                if delta < sec.size_of_raw_data {
                    return Some(sec.pointer_to_raw_data.wrapping_add(delta));
                }
                return None;
            }
        }
        None
    }

    pub fn parse(&mut self) -> bool {
        self.header = PeHeaderOut::zeroed();
        let len = self.buf_len;
        if len < 0x40 {
            self.header.error_code = ERR_TOO_SMALL;
            return false;
        }
        let bytes = &self.buf[..len];
        if read_u16_le(bytes, 0) != DOS_MAGIC {
            self.header.error_code = ERR_BAD_DOS_MAGIC;
            return false;
        }

        let e_lfanew = read_u32_le(bytes, 0x3c);
        let e_lfanew_usize = e_lfanew as usize;
        if e_lfanew < 0x40 || e_lfanew_usize.saturating_add(24) > len {
            self.header.error_code = ERR_BAD_LFANEW;
            return false;
        }

        if read_u32_le(bytes, e_lfanew_usize) != PE_SIGNATURE {
            self.header.error_code = ERR_BAD_PE_SIG;
            return false;
        }

        let coff_offset = e_lfanew_usize + 4;
        let machine = read_u16_le(bytes, coff_offset);
        let number_of_sections = read_u16_le(bytes, coff_offset + 2);
        let time_date_stamp = read_u32_le(bytes, coff_offset + 4);
        let size_of_optional_header = read_u16_le(bytes, coff_offset + 16);
        let characteristics = read_u16_le(bytes, coff_offset + 18);

        let opt_offset = coff_offset + 20;
        if size_of_optional_header < 96
            || opt_offset.saturating_add(size_of_optional_header as usize) > len
        {
            self.header.error_code = ERR_BAD_OPT_HEADER_SIZE;
            return false;
        }

        let opt_magic = read_u16_le(bytes, opt_offset);
        if opt_magic != PE32_MAGIC && opt_magic != PE32_PLUS_MAGIC {
            self.header.error_code = ERR_BAD_OPT_MAGIC;
            return false;
        }
        let is_pe32_plus = opt_magic == PE32_PLUS_MAGIC;
        if is_pe32_plus && size_of_optional_header < 112 {
            self.header.error_code = ERR_PE32_PLUS_OPT_TOO_SMALL;
            return false;
        }

        let entry_point_rva = read_u32_le(bytes, opt_offset + 16);
        let (image_base_lo, image_base_hi) = if is_pe32_plus {
            let v = read_u64_le(bytes, opt_offset + 24);
            (v as u32, (v >> 32) as u32)
        } else {
            (read_u32_le(bytes, opt_offset + 28), 0)
        };
        let section_alignment = read_u32_le(bytes, opt_offset + 32);
        let file_alignment = read_u32_le(bytes, opt_offset + 36);
        let major_os_version = read_u16_le(bytes, opt_offset + 40);
        let minor_os_version = read_u16_le(bytes, opt_offset + 42);
        let size_of_image = read_u32_le(bytes, opt_offset + 56);
        let size_of_headers = read_u32_le(bytes, opt_offset + 60);
        let subsystem = read_u16_le(bytes, opt_offset + 68);
        let dll_characteristics = read_u16_le(bytes, opt_offset + 70);

        let num_rva_offset = if is_pe32_plus {
            opt_offset + 108
        } else {
            opt_offset + 92
        };
        let data_dir_offset = if is_pe32_plus {
            opt_offset + 112
        } else {
            opt_offset + 96
        };
        let raw_num_rva = read_u32_le(bytes, num_rva_offset) as usize;
        let num_rva = core::cmp::min(raw_num_rva, MAX_DATA_DIRS);
        let opt_end = opt_offset + size_of_optional_header as usize;

        let mut dir_count = 0usize;
        for i in 0..num_rva {
            let entry_off = data_dir_offset + i * 8;
            if entry_off + 8 > opt_end {
                break;
            }
            self.data_dirs[dir_count] = PeDataDirOut {
                virtual_address: read_u32_le(bytes, entry_off),
                size: read_u32_le(bytes, entry_off + 4),
            };
            dir_count += 1;
        }

        let section_table_offset = opt_end;
        let mut sec_count = 0usize;
        for i in 0..(number_of_sections as usize) {
            let off = section_table_offset.saturating_add(i * 40);
            if off.saturating_add(40) > len {
                self.header.error_code = ERR_TRUNCATED_SECTION;
                return false;
            }
            if sec_count < MAX_SECTIONS {
                let mut name = [0u8; 8];
                let mut nlen = 0usize;
                while nlen < 8 && bytes[off + nlen] != 0 {
                    name[nlen] = bytes[off + nlen];
                    nlen += 1;
                }
                self.sections[sec_count] = PeSectionOut {
                    name,
                    virtual_size: read_u32_le(bytes, off + 8),
                    virtual_address: read_u32_le(bytes, off + 12),
                    size_of_raw_data: read_u32_le(bytes, off + 16),
                    pointer_to_raw_data: read_u32_le(bytes, off + 20),
                    characteristics: read_u32_le(bytes, off + 36),
                    name_len: nlen as u32,
                };
                sec_count += 1;
            }
        }

        self.header = PeHeaderOut {
            e_lfanew,
            machine: machine as u32,
            number_of_sections: number_of_sections as u32,
            time_date_stamp,
            characteristics: characteristics as u32,
            is_dll: if (characteristics & IMAGE_FILE_DLL) != 0 { 1 } else { 0 },
            is_executable: if (characteristics & IMAGE_FILE_EXECUTABLE_IMAGE) != 0 {
                1
            } else {
                0
            },
            is_pe32_plus: if is_pe32_plus { 1 } else { 0 },
            entry_point_rva,
            image_base_lo,
            image_base_hi,
            section_alignment,
            file_alignment,
            major_os_version: major_os_version as u32,
            minor_os_version: minor_os_version as u32,
            size_of_image,
            size_of_headers,
            subsystem: subsystem as u32,
            dll_characteristics: dll_characteristics as u32,
            data_dir_count: dir_count as u32,
            section_count: sec_count as u32,
            import_count: 0,
            import_func_count: 0,
            error_code: ERR_NONE,
        };

        // Import Directory Table (Data Directory index 1).
        let mut import_count = 0usize;
        let mut func_total = 0usize;
        if dir_count > 1 {
            let import_dir = self.data_dirs[1];
            if import_dir.virtual_address > 0 && import_dir.size > 0 {
                if let Some(import_file_off) = self.rva_to_file_offset(import_dir.virtual_address) {
                    let mut desc_off = import_file_off as usize;
                    for _d in 0..MAX_IMPORT_DESCS {
                        if desc_off.saturating_add(20) > len {
                            break;
                        }
                        let orig_first_thunk = read_u32_le(bytes, desc_off);
                        let time_date_stamp_imp = read_u32_le(bytes, desc_off + 4);
                        let forwarder_chain = read_u32_le(bytes, desc_off + 8);
                        let name_rva = read_u32_le(bytes, desc_off + 12);
                        let first_thunk = read_u32_le(bytes, desc_off + 16);
                        if orig_first_thunk == 0
                            && time_date_stamp_imp == 0
                            && forwarder_chain == 0
                            && name_rva == 0
                            && first_thunk == 0
                        {
                            break;
                        }

                        let (dll_name_off, dll_name_len) = match self.rva_to_file_offset(name_rva) {
                            Some(off) => {
                                let o = off as usize;
                                (off, asciiz_len(bytes, o, MAX_ASCIIZ_LEN) as u32)
                            }
                            None => (UNMAPPED_NAME, 0),
                        };

                        let func_start = func_total;
                        let mut func_count = 0usize;
                        let thunk_rva = if orig_first_thunk != 0 {
                            orig_first_thunk
                        } else {
                            first_thunk
                        };
                        if let Some(thunk_off) = self.rva_to_file_offset(thunk_rva) {
                            let stride = if is_pe32_plus { 8usize } else { 4usize };
                            let base = thunk_off as usize;
                            for t in 0..MAX_IMPORT_FUNCS_PER_DESC {
                                let cur = base.saturating_add(t * stride);
                                if cur.saturating_add(stride) > len {
                                    break;
                                }
                                if func_total >= MAX_IMPORT_FUNCS_TOTAL {
                                    break;
                                }
                                if is_pe32_plus {
                                    let val = read_u64_le(bytes, cur);
                                    if val == 0 {
                                        break;
                                    }
                                    if (val & 0x8000_0000_0000_0000u64) != 0 {
                                        self.import_funcs[func_total] = PeImportFuncOut {
                                            kind: FUNC_KIND_ORDINAL,
                                            val: (val & 0xffff) as u32,
                                            len: 0,
                                        };
                                        func_total += 1;
                                        func_count += 1;
                                    } else {
                                        let hn_rva = (val & 0x7fff_ffffu64) as u32;
                                        if let Some(hn_off) = self.rva_to_file_offset(hn_rva) {
                                            let h = hn_off as usize;
                                            if h.saturating_add(2) < len {
                                                let nlen =
                                                    asciiz_len(bytes, h + 2, MAX_ASCIIZ_LEN) as u32;
                                                self.import_funcs[func_total] = PeImportFuncOut {
                                                    kind: FUNC_KIND_NAME,
                                                    val: (h + 2) as u32,
                                                    len: nlen,
                                                };
                                                func_total += 1;
                                                func_count += 1;
                                            }
                                        }
                                    }
                                } else {
                                    let val = read_u32_le(bytes, cur);
                                    if val == 0 {
                                        break;
                                    }
                                    if (val & 0x8000_0000u32) != 0 {
                                        self.import_funcs[func_total] = PeImportFuncOut {
                                            kind: FUNC_KIND_ORDINAL,
                                            val: val & 0xffff,
                                            len: 0,
                                        };
                                        func_total += 1;
                                        func_count += 1;
                                    } else if let Some(hn_off) = self.rva_to_file_offset(val) {
                                        let h = hn_off as usize;
                                        if h.saturating_add(2) < len {
                                            let nlen =
                                                asciiz_len(bytes, h + 2, MAX_ASCIIZ_LEN) as u32;
                                            self.import_funcs[func_total] = PeImportFuncOut {
                                                kind: FUNC_KIND_NAME,
                                                val: (h + 2) as u32,
                                                len: nlen,
                                            };
                                            func_total += 1;
                                            func_count += 1;
                                        }
                                    }
                                }
                            }
                        }

                        self.imports[import_count] = PeImportDescOut {
                            dll_name_off,
                            dll_name_len,
                            dll_name_rva: name_rva,
                            func_start: func_start as u32,
                            func_count: func_count as u32,
                        };
                        import_count += 1;
                        desc_off += 20;
                    }
                }
            }
        }

        self.header.import_count = import_count as u32;
        self.header.import_func_count = func_total as u32;
        true
    }
}

impl Default for PeParserState {
    fn default() -> Self {
        Self::new()
    }
}

static mut STATE: PeParserState = PeParserState::new();

#[inline]
#[allow(static_mut_refs)]
fn state_mut() -> &'static mut PeParserState {
    unsafe { &mut STATE }
}

#[inline]
#[allow(static_mut_refs)]
fn state_ref() -> &'static PeParserState {
    unsafe { &STATE }
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_get_version() -> u32 {
    PE_WASM_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_buf_ptr() -> *mut u8 {
    state_mut().buf.as_mut_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_buf_cap() -> u32 {
    PE_BUF_CAP as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_set_buf_len(len: u32) -> u32 {
    let clamped = core::cmp::min(len as usize, PE_BUF_CAP);
    state_mut().buf_len = clamped;
    clamped as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_is_binary() -> u32 {
    if state_ref().is_pe_binary() { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_parse() -> u32 {
    if state_mut().parse() { 1 } else { 0 }
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_parse_batch(count: u32) -> u32 {
    let s = state_mut();
    let mut ok = 0u32;
    for _ in 0..count {
        if s.parse() {
            ok = ok.wrapping_add(1);
        }
    }
    ok
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_get_error_code() -> u32 {
    state_ref().header.error_code
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_header_out_ptr() -> *const PeHeaderOut {
    &state_ref().header
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_data_dirs_out_ptr() -> *const PeDataDirOut {
    state_ref().data_dirs.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_sections_out_ptr() -> *const PeSectionOut {
    state_ref().sections.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_imports_out_ptr() -> *const PeImportDescOut {
    state_ref().imports.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_import_funcs_out_ptr() -> *const PeImportFuncOut {
    state_ref().import_funcs.as_ptr()
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_rva_to_file_offset(rva: u32) -> i32 {
    match state_ref().rva_to_file_offset(rva) {
        Some(off) => off as i32,
        None => -1,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn pe_import_count() -> u32 {
    state_ref().header.import_count
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put_u16(buf: &mut [u8], off: usize, v: u16) {
        buf[off..off + 2].copy_from_slice(&v.to_le_bytes());
    }

    fn put_u32(buf: &mut [u8], off: usize, v: u32) {
        buf[off..off + 4].copy_from_slice(&v.to_le_bytes());
    }

    fn put_u64(buf: &mut [u8], off: usize, v: u64) {
        buf[off..off + 8].copy_from_slice(&v.to_le_bytes());
    }

    fn put_str(buf: &mut [u8], off: usize, s: &[u8]) {
        buf[off..off + s.len()].copy_from_slice(s);
    }

    fn build_synthetic_pe32() -> Vec<u8> {
        let mut b = vec![0u8; 0x600];
        put_u16(&mut b, 0, DOS_MAGIC);
        put_u32(&mut b, 0x3c, 0x80);
        put_u32(&mut b, 0x80, PE_SIGNATURE);
        put_u16(&mut b, 0x84, 0x014c); // i386
        put_u16(&mut b, 0x86, 2); // 2 sections
        put_u32(&mut b, 0x88, 0x6100_1234);
        put_u16(&mut b, 0x94, 0xe0); // opt header size
        put_u16(&mut b, 0x96, 0x0102);

        let opt = 0x98;
        put_u16(&mut b, opt, PE32_MAGIC);
        put_u32(&mut b, opt + 16, 0x1000); // entry point
        put_u32(&mut b, opt + 28, 0x0040_0000); // image base
        put_u32(&mut b, opt + 32, 0x1000); // section align
        put_u32(&mut b, opt + 36, 0x0200); // file align
        put_u16(&mut b, opt + 40, 5);
        put_u16(&mut b, opt + 42, 1);
        put_u32(&mut b, opt + 56, 0x3000); // size of image
        put_u32(&mut b, opt + 60, 0x0200); // size of headers
        put_u16(&mut b, opt + 68, 2); // WINDOWS_GUI
        put_u32(&mut b, opt + 92, 16); // num rva and sizes
        // DataDir[1] = Import directory at RVA 0x2000, size 40
        put_u32(&mut b, opt + 96 + 8, 0x2000);
        put_u32(&mut b, opt + 96 + 12, 40);

        let sec = opt + 0xe0;
        // .text
        put_str(&mut b, sec, b".text");
        put_u32(&mut b, sec + 8, 0x150);
        put_u32(&mut b, sec + 12, 0x1000);
        put_u32(&mut b, sec + 16, 0x200);
        put_u32(&mut b, sec + 20, 0x200);
        put_u32(&mut b, sec + 36, 0x6000_0020);
        // .rdata
        let s2 = sec + 40;
        put_str(&mut b, s2, b".rdata");
        put_u32(&mut b, s2 + 8, 0x200);
        put_u32(&mut b, s2 + 12, 0x2000);
        put_u32(&mut b, s2 + 16, 0x200);
        put_u32(&mut b, s2 + 20, 0x400);
        put_u32(&mut b, s2 + 36, 0x4000_0040);

        // Import descriptor at 0x400 (RVA 0x2000)
        put_u32(&mut b, 0x400, 0x2040); // orig first thunk
        put_u32(&mut b, 0x40c, 0x2060); // name RVA
        put_u32(&mut b, 0x410, 0x2040); // first thunk
        // Thunk table at 0x440 (RVA 0x2040)
        put_u32(&mut b, 0x440, 0x2080); // hint/name RVA
        put_u32(&mut b, 0x444, 0x8000_002a); // Ordinal#42
        put_u32(&mut b, 0x448, 0); // terminator
        // DLL name at 0x460 (RVA 0x2060)
        put_str(&mut b, 0x460, b"KERNEL32.dll\0");
        // Hint/Name at 0x480 (RVA 0x2080)
        put_u16(&mut b, 0x480, 7);
        put_str(&mut b, 0x482, b"ExitProcess\0");
        b
    }

    fn build_synthetic_pe64() -> Vec<u8> {
        let mut b = vec![0u8; 0x600];
        put_u16(&mut b, 0, DOS_MAGIC);
        put_u32(&mut b, 0x3c, 0x80);
        put_u32(&mut b, 0x80, PE_SIGNATURE);
        put_u16(&mut b, 0x84, 0x8664); // AMD64
        put_u16(&mut b, 0x86, 1); // 1 section
        put_u16(&mut b, 0x94, 0xf0); // opt header size
        put_u16(&mut b, 0x96, 0x2002); // DLL + executable

        let opt = 0x98;
        put_u16(&mut b, opt, PE32_PLUS_MAGIC);
        put_u32(&mut b, opt + 16, 0x1000);
        put_u64(&mut b, opt + 24, 0x0000_0001_4000_0000);
        put_u32(&mut b, opt + 32, 0x1000);
        put_u32(&mut b, opt + 36, 0x0200);
        put_u32(&mut b, opt + 56, 0x2000);
        put_u32(&mut b, opt + 60, 0x0200);
        put_u16(&mut b, opt + 68, 3); // CUI
        put_u32(&mut b, opt + 108, 16);
        put_u32(&mut b, opt + 112 + 8, 0x1000);
        put_u32(&mut b, opt + 112 + 12, 40);

        let sec = opt + 0xf0;
        put_str(&mut b, sec, b".rdata");
        put_u32(&mut b, sec + 8, 0x200);
        put_u32(&mut b, sec + 12, 0x1000);
        put_u32(&mut b, sec + 16, 0x200);
        put_u32(&mut b, sec + 20, 0x400);
        put_u32(&mut b, sec + 36, 0x4000_0040);

        put_u32(&mut b, 0x400, 0x1040);
        put_u32(&mut b, 0x40c, 0x1060);
        put_u64(&mut b, 0x440, 0x8000_0000_0000_0009); // Ordinal#9
        put_u64(&mut b, 0x448, 0x1080);
        put_u64(&mut b, 0x450, 0);
        put_str(&mut b, 0x460, b"USER32.dll\0");
        put_u16(&mut b, 0x480, 1);
        put_str(&mut b, 0x482, b"MessageBoxW\0");
        b
    }

    #[test]
    fn parses_pe32_headers_sections_and_imports() {
        let pe = build_synthetic_pe32();
        let mut s = Box::new(PeParserState::new());
        s.buf[..pe.len()].copy_from_slice(&pe);
        s.buf_len = pe.len();
        assert!(s.is_pe_binary());
        assert!(s.parse());
        assert_eq!(s.header.error_code, ERR_NONE);
        assert_eq!(s.header.machine, 0x014c);
        assert_eq!(s.header.is_pe32_plus, 0);
        assert_eq!(s.header.is_dll, 0);
        assert_eq!(s.header.is_executable, 1);
        assert_eq!(s.header.image_base_lo, 0x0040_0000);
        assert_eq!(s.header.image_base_hi, 0);
        assert_eq!(s.header.section_count, 2);
        assert_eq!(s.header.data_dir_count, 16);
        assert_eq!(s.rva_to_file_offset(0x2060), Some(0x460));
        assert_eq!(s.header.import_count, 1);
        let desc = s.imports[0];
        let name_end = desc.dll_name_off as usize + desc.dll_name_len as usize;
        assert_eq!(&s.buf[desc.dll_name_off as usize..name_end], b"KERNEL32.dll");
        assert_eq!(desc.func_count, 2);
        let f0 = s.import_funcs[0];
        assert_eq!(f0.kind, FUNC_KIND_NAME);
        assert_eq!(
            &s.buf[f0.val as usize..f0.val as usize + f0.len as usize],
            b"ExitProcess"
        );
        let f1 = s.import_funcs[1];
        assert_eq!(f1.kind, FUNC_KIND_ORDINAL);
        assert_eq!(f1.val, 42);
    }

    #[test]
    fn parses_pe32_plus_64bit_image_base_and_ordinals() {
        let pe = build_synthetic_pe64();
        let mut s = Box::new(PeParserState::new());
        s.buf[..pe.len()].copy_from_slice(&pe);
        s.buf_len = pe.len();
        assert!(s.parse());
        assert_eq!(s.header.machine, 0x8664);
        assert_eq!(s.header.is_pe32_plus, 1);
        assert_eq!(s.header.is_dll, 1);
        assert_eq!(s.header.image_base_lo, 0x4000_0000);
        assert_eq!(s.header.image_base_hi, 0x0000_0001);
        assert_eq!(s.header.import_count, 1);
        let f0 = s.import_funcs[0];
        assert_eq!(f0.kind, FUNC_KIND_ORDINAL);
        assert_eq!(f0.val, 9);
        let f1 = s.import_funcs[1];
        assert_eq!(f1.kind, FUNC_KIND_NAME);
        assert_eq!(
            &s.buf[f1.val as usize..f1.val as usize + f1.len as usize],
            b"MessageBoxW"
        );
    }

    #[test]
    fn rejects_invalid_and_truncated_images() {
        let mut s = Box::new(PeParserState::new());
        s.buf_len = 16;
        assert!(!s.is_pe_binary());
        assert!(!s.parse());
        assert_eq!(s.header.error_code, ERR_TOO_SMALL);

        s.buf_len = 0x80;
        assert!(!s.parse());
        assert_eq!(s.header.error_code, ERR_BAD_DOS_MAGIC);

        put_u16(&mut s.buf, 0, DOS_MAGIC);
        put_u32(&mut s.buf, 0x3c, 0x10);
        assert!(!s.parse());
        assert_eq!(s.header.error_code, ERR_BAD_LFANEW);

        put_u32(&mut s.buf, 0x3c, 0x40);
        put_u32(&mut s.buf, 0x40, 0x1234_5678);
        assert!(!s.parse());
        assert_eq!(s.header.error_code, ERR_BAD_PE_SIG);
    }

    #[test]
    fn rva_to_file_offset_handles_zero_and_unmapped() {
        let pe = build_synthetic_pe32();
        let mut s = Box::new(PeParserState::new());
        s.buf[..pe.len()].copy_from_slice(&pe);
        s.buf_len = pe.len();
        assert!(s.parse());
        assert_eq!(s.rva_to_file_offset(0), None);
        assert_eq!(s.rva_to_file_offset(0x9000), None);
        assert_eq!(s.rva_to_file_offset(0x1004), Some(0x204));
        assert_eq!(s.rva_to_file_offset(0x11ff), Some(0x3ff));
        assert_eq!(s.rva_to_file_offset(0x1200), None);
    }
}
