//! PE32 image loader backed by `vibe-pe`, resolving executable sections and IAT thunks.

use std::collections::BTreeMap;
use std::fmt;
use vibe_pe::pe::{machine, ParseOptions, PeImage};

const IMAGE_SCN_CNT_CODE: u32 = 0x0000_0020;
const IMAGE_SCN_MEM_EXECUTE: u32 = 0x2000_0000;

#[derive(Debug, Clone)]
pub struct IatThunk {
    pub thunk_id: u32,
    pub iat_va: u32,
    pub dll: String,
    pub name: String,
    pub ordinal: Option<u16>,
    pub delay_load: bool,
}

#[derive(Debug, Clone)]
pub struct LoadedPe32 {
    pub path: String,
    pub data: Vec<u8>,
    pub image_base: u32,
    pub size_of_image: u32,
    pub entry_rva: u32,
    pub entry_va: u32,
    pub sections: Vec<ExecSection>,
    pub iat_by_va: BTreeMap<u32, IatThunk>,
    pub thunks: Vec<IatThunk>,
}

#[derive(Debug, Clone)]
pub struct ExecSection {
    pub name: String,
    pub rva_start: u32,
    pub rva_end: u32,
    pub raw_offset: usize,
    pub raw_size: usize,
    pub executable: bool,
}

#[derive(Debug)]
pub struct LoadError(pub String);

impl fmt::Display for LoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for LoadError {}

impl LoadedPe32 {
    pub fn from_file(path: &str) -> Result<Self, LoadError> {
        let data = std::fs::read(path)
            .map_err(|e| LoadError(format!("failed to read {}: {}", path, e)))?;
        Self::from_bytes(path.to_string(), data)
    }

    pub fn from_bytes(path: String, data: Vec<u8>) -> Result<Self, LoadError> {
        let img = PeImage::parse_with(&data, &ParseOptions::LOADER)
            .map_err(|e| LoadError(format!("PE parse error in {}: {}", path, e)))?;

        if img.is_pe32_plus() {
            return Err(LoadError(format!(
                "{} is PE32+ (64-bit); vibe-exe2c targets PE32 (x86-32)",
                path
            )));
        }
        if img.coff.machine != machine::I386 {
            return Err(LoadError(format!(
                "{} has unsupported machine 0x{:04x} (expected i386 0x014c)",
                path, img.coff.machine
            )));
        }

        let image_base = img.optional.image_base as u32;
        let size_of_image = img.optional.size_of_image;
        let entry_rva = img.optional.address_of_entry_point;
        let entry_va = image_base.wrapping_add(entry_rva);

        let sections = img
            .sections
            .iter()
            .map(|s| {
                let span = s.virtual_size.max(s.size_of_raw_data);
                let executable = (s.characteristics & (IMAGE_SCN_CNT_CODE | IMAGE_SCN_MEM_EXECUTE)) != 0;
                ExecSection {
                    name: s.name.clone(),
                    rva_start: s.virtual_address,
                    rva_end: s.virtual_address.saturating_add(span),
                    raw_offset: s.pointer_to_raw_data as usize,
                    raw_size: s.size_of_raw_data as usize,
                    executable,
                }
            })
            .collect();

        let mut iat_by_va = BTreeMap::new();
        let mut thunks = Vec::new();
        let mut next_id = 1u32;

        for dll in &img.imports {
            for f in &dll.functions {
                let iat_va = image_base.wrapping_add(f.iat_rva);
                if iat_by_va.contains_key(&iat_va) {
                    continue;
                }
                let name = match (&f.name, f.ordinal) {
                    (Some(n), _) => n.clone(),
                    (None, Some(ord)) => format!("ord_{}", ord),
                    (None, None) => format!("iat_0x{:08x}", iat_va),
                };
                let thunk = IatThunk {
                    thunk_id: next_id,
                    iat_va,
                    dll: dll.dll_name.clone(),
                    name,
                    ordinal: f.ordinal,
                    delay_load: false,
                };
                next_id += 1;
                iat_by_va.insert(iat_va, thunk.clone());
                thunks.push(thunk);
            }
        }

        for dll in &img.delay_imports {
            for f in &dll.functions {
                let iat_va = image_base.wrapping_add(f.iat_rva);
                if iat_by_va.contains_key(&iat_va) {
                    continue;
                }
                let name = match (&f.name, f.ordinal) {
                    (Some(n), _) => n.clone(),
                    (None, Some(ord)) => format!("ord_{}", ord),
                    (None, None) => format!("delay_0x{:08x}", iat_va),
                };
                let thunk = IatThunk {
                    thunk_id: next_id,
                    iat_va,
                    dll: dll.dll_name.clone(),
                    name,
                    ordinal: f.ordinal,
                    delay_load: true,
                };
                next_id += 1;
                iat_by_va.insert(iat_va, thunk.clone());
                thunks.push(thunk);
            }
        }

        Ok(LoadedPe32 {
            path,
            data,
            image_base,
            size_of_image,
            entry_rva,
            entry_va,
            sections,
            iat_by_va,
            thunks,
        })
    }

    pub fn is_exec_va(&self, va: u32) -> bool {
        if va < self.image_base {
            return false;
        }
        let rva = va - self.image_base;
        self.sections
            .iter()
            .any(|s| s.executable && rva >= s.rva_start && rva < s.rva_end)
    }

    pub fn read_slice_va(&self, va: u32, max_len: usize) -> Option<&[u8]> {
        if va < self.image_base {
            return None;
        }
        let rva = va - self.image_base;
        for s in &self.sections {
            if rva >= s.rva_start && rva < s.rva_end {
                let delta = (rva - s.rva_start) as usize;
                if delta >= s.raw_size {
                    return None;
                }
                let start = s.raw_offset.checked_add(delta)?;
                let avail = (s.raw_size - delta).min(max_len);
                let end = start.checked_add(avail)?;
                if end <= self.data.len() {
                    return Some(&self.data[start..end]);
                }
                return None;
            }
        }
        None
    }

    pub fn lookup_iat(&self, va: u32) -> Option<&IatThunk> {
        self.iat_by_va.get(&va)
    }
}
