//! PE32 / PE32+ image loader backed by `vibe-pe`, resolving executable sections and IAT thunks.

use std::collections::BTreeMap;
use std::fmt;
use vibe_pe::pe::{machine, ParseOptions, PeImage};

const IMAGE_SCN_CNT_CODE: u32 = 0x0000_0020;
const IMAGE_SCN_MEM_EXECUTE: u32 = 0x2000_0000;

/// Architecture-neutral IAT thunk using 64-bit virtual addresses (supports PE32 and PE32+).
#[derive(Debug, Clone)]
pub struct IatThunk64 {
    pub thunk_id: u32,
    pub iat_va: u64,
    pub dll: String,
    pub name: String,
    pub ordinal: Option<u16>,
    pub delay_load: bool,
}

/// Exported function entry extracted from `PeImage.exports`.
#[derive(Debug, Clone)]
pub struct ExportedFunc64 {
    pub va: u64,
    pub rva: u32,
    pub ordinal: u32,
    pub name: Option<String>,
}

/// Architecture-neutral loaded PE image (PE32 `0x014c` or PE32+ `0x8664`) with 64-bit VAs.
#[derive(Debug, Clone)]
pub struct LoadedPe {
    pub path: String,
    pub data: Vec<u8>,
    pub machine: u16,
    pub is_pe32_plus: bool,
    pub image_base: u64,
    pub size_of_image: u32,
    pub entry_rva: u32,
    pub entry_va: u64,
    pub sections: Vec<ExecSection>,
    pub iat_by_va: BTreeMap<u64, IatThunk64>,
    pub thunks: Vec<IatThunk64>,
    pub exports: Vec<ExportedFunc64>,
}

/// Legacy PE32-only IAT thunk kept for compatibility with `lift.rs` and `main.rs`.
#[derive(Debug, Clone)]
pub struct IatThunk {
    pub thunk_id: u32,
    pub iat_va: u32,
    pub dll: String,
    pub name: String,
    pub ordinal: Option<u16>,
    pub delay_load: bool,
}

/// Legacy PE32-only loaded image kept for compatibility with `lift.rs` and `main.rs`.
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

impl LoadedPe {
    pub fn from_file(path: &str) -> Result<Self, LoadError> {
        let data = std::fs::read(path)
            .map_err(|e| LoadError(format!("failed to read {}: {}", path, e)))?;
        Self::from_bytes(path.to_string(), data)
    }

    pub fn from_bytes(path: String, data: Vec<u8>) -> Result<Self, LoadError> {
        let img = PeImage::parse_with(&data, &ParseOptions::LOADER)
            .map_err(|e| LoadError(format!("PE parse error in {}: {}", path, e)))?;

        let pe_machine = img.coff.machine;
        let is_pe32_plus = img.is_pe32_plus();
        match pe_machine {
            machine::I386 => {
                if is_pe32_plus {
                    return Err(LoadError(format!(
                        "{} has inconsistent header: machine i386 (0x014c) with PE32+ optional header",
                        path
                    )));
                }
            }
            machine::AMD64 => {
                if !is_pe32_plus {
                    return Err(LoadError(format!(
                        "{} has inconsistent header: machine amd64 (0x8664) with PE32 optional header",
                        path
                    )));
                }
            }
            other => {
                return Err(LoadError(format!(
                    "{} has unsupported machine 0x{:04x} (expected i386 0x014c or amd64 0x8664)",
                    path, other
                )));
            }
        }

        let image_base = img.optional.image_base;
        let size_of_image = img.optional.size_of_image;
        let entry_rva = img.optional.address_of_entry_point;
        let entry_va = image_base.wrapping_add(entry_rva as u64);

        let sections = img
            .sections
            .iter()
            .map(|s| {
                let span = s.virtual_size.max(s.size_of_raw_data);
                let executable =
                    (s.characteristics & (IMAGE_SCN_CNT_CODE | IMAGE_SCN_MEM_EXECUTE)) != 0;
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
                let iat_va = image_base.wrapping_add(f.iat_rva as u64);
                if iat_by_va.contains_key(&iat_va) {
                    continue;
                }
                let name = match (&f.name, f.ordinal) {
                    (Some(n), _) => n.clone(),
                    (None, Some(ord)) => format!("ord_{}", ord),
                    (None, None) => format!("iat_0x{:08x}", iat_va),
                };
                let thunk = IatThunk64 {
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
                let iat_va = image_base.wrapping_add(f.iat_rva as u64);
                if iat_by_va.contains_key(&iat_va) {
                    continue;
                }
                let name = match (&f.name, f.ordinal) {
                    (Some(n), _) => n.clone(),
                    (None, Some(ord)) => format!("ord_{}", ord),
                    (None, None) => format!("delay_0x{:08x}", iat_va),
                };
                let thunk = IatThunk64 {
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

        let mut exports = Vec::new();
        if let Some(exp) = &img.exports {
            let mut names_by_ord: BTreeMap<u32, String> = BTreeMap::new();
            for n in &exp.names {
                names_by_ord.entry(n.ordinal).or_insert_with(|| n.name.clone());
            }
            for f in &exp.functions {
                if f.rva == 0 || f.forwarder.is_some() {
                    continue;
                }
                exports.push(ExportedFunc64 {
                    va: image_base.wrapping_add(f.rva as u64),
                    rva: f.rva,
                    ordinal: f.ordinal,
                    name: names_by_ord.get(&f.ordinal).cloned(),
                });
            }
        }

        Ok(LoadedPe {
            path,
            data,
            machine: pe_machine,
            is_pe32_plus,
            image_base,
            size_of_image,
            entry_rva,
            entry_va,
            sections,
            iat_by_va,
            thunks,
            exports,
        })
    }

    pub fn bitness(&self) -> u32 {
        if self.machine == machine::AMD64 || self.is_pe32_plus {
            64
        } else {
            32
        }
    }

    pub fn is_exec_va(&self, va: u64) -> bool {
        if va < self.image_base {
            return false;
        }
        let rva64 = va - self.image_base;
        let Ok(rva) = u32::try_from(rva64) else {
            return false;
        };
        self.sections
            .iter()
            .any(|s| s.executable && rva >= s.rva_start && rva < s.rva_end)
    }

    pub fn read_slice_va(&self, va: u64, max_len: usize) -> Option<&[u8]> {
        if va < self.image_base {
            return None;
        }
        let rva = u32::try_from(va - self.image_base).ok()?;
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

    pub fn lookup_iat(&self, va: u64) -> Option<&IatThunk64> {
        self.iat_by_va.get(&va)
    }

    /// All non-forwarder exported function VAs.
    pub fn export_vas(&self) -> Vec<u64> {
        self.exports.iter().map(|e| e.va).collect()
    }

    /// Non-forwarder exported function VAs that fall inside an executable section.
    pub fn exec_export_vas(&self) -> Vec<u64> {
        self.exports
            .iter()
            .filter(|e| self.is_exec_va(e.va))
            .map(|e| e.va)
            .collect()
    }

    /// Downcast a PE32 `LoadedPe` into the legacy `LoadedPe32` representation.
    pub fn try_to_pe32(self) -> Result<LoadedPe32, LoadError> {
        if self.is_pe32_plus || self.machine != machine::I386 {
            return Err(LoadError(format!(
                "{} is PE32+ (64-bit, machine 0x{:04x}); legacy LoadedPe32 requires PE32 (0x014c)",
                self.path, self.machine
            )));
        }
        let image_base = self.image_base as u32;
        let entry_va = self.entry_va as u32;
        let mut iat_by_va = BTreeMap::new();
        let mut thunks = Vec::with_capacity(self.thunks.len());
        for t in self.thunks {
            let t32 = IatThunk {
                thunk_id: t.thunk_id,
                iat_va: t.iat_va as u32,
                dll: t.dll,
                name: t.name,
                ordinal: t.ordinal,
                delay_load: t.delay_load,
            };
            iat_by_va.insert(t32.iat_va, t32.clone());
            thunks.push(t32);
        }
        Ok(LoadedPe32 {
            path: self.path,
            data: self.data,
            image_base,
            size_of_image: self.size_of_image,
            entry_rva: self.entry_rva,
            entry_va,
            sections: self.sections,
            iat_by_va,
            thunks,
        })
    }
}

impl LoadedPe32 {
    pub fn from_file(path: &str) -> Result<Self, LoadError> {
        LoadedPe::from_file(path)?.try_to_pe32()
    }

    pub fn from_bytes(path: String, data: Vec<u8>) -> Result<Self, LoadError> {
        LoadedPe::from_bytes(path, data)?.try_to_pe32()
    }

    /// Promote a legacy `LoadedPe32` into the architecture-neutral `LoadedPe`.
    pub fn to_loaded_pe(&self) -> LoadedPe {
        let mut iat_by_va = BTreeMap::new();
        let mut thunks = Vec::with_capacity(self.thunks.len());
        for t in &self.thunks {
            let t64 = IatThunk64 {
                thunk_id: t.thunk_id,
                iat_va: t.iat_va as u64,
                dll: t.dll.clone(),
                name: t.name.clone(),
                ordinal: t.ordinal,
                delay_load: t.delay_load,
            };
            iat_by_va.insert(t64.iat_va, t64.clone());
            thunks.push(t64);
        }
        LoadedPe {
            path: self.path.clone(),
            data: self.data.clone(),
            machine: machine::I386,
            is_pe32_plus: false,
            image_base: self.image_base as u64,
            size_of_image: self.size_of_image,
            entry_rva: self.entry_rva,
            entry_va: self.entry_va as u64,
            sections: self.sections.clone(),
            iat_by_va,
            thunks,
            exports: Vec::new(),
        }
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
