//! Windows `setupapi.dll` `.INF` parser, section evaluator, and `DeviceInfoSet`.
//!
//! Supports `[Section]` headers (case-insensitive, repeated sections merge), `;` comments
//! outside quotes, trailing `\` line continuation, `key = field, field` and keyless lines,
//! double-quoted strings with `""` escaping, `[Strings]` / `[Strings.<langid>]` `%Token%`
//! substitution, directory IDs, `SetupOpenInfFile`/`SetupFindFirstLine`/`SetupFindNextLine`/
//! `SetupGetStringField`/`SetupGetIntField`, `CopyFiles`/`AddReg`/`DelReg` evaluators, and
//! `SetupDiGetClassDevs`/`SetupDiEnumDeviceInfo`.

use std::collections::HashMap;

use super::{Guid, RegValue, SetupError, SetupResult, WinRegRoot};

pub const INF_STYLE_NONE: u32 = 0;
pub const INF_STYLE_OLDNT: u32 = 1;
pub const INF_STYLE_WIN4: u32 = 2;

pub const DIGCF_DEFAULT: u32 = 0x0000_0001;
pub const DIGCF_PRESENT: u32 = 0x0000_0002;
pub const DIGCF_ALLCLASSES: u32 = 0x0000_0004;
pub const DIGCF_PROFILE: u32 = 0x0000_0008;
pub const DIGCF_DEVICEINTERFACE: u32 = 0x0000_0010;

pub const FLG_ADDREG_BINVALUETYPE: u32 = 0x0000_0001;
pub const FLG_ADDREG_NOCLOBBER: u32 = 0x0000_0002;
pub const FLG_ADDREG_DELVAL: u32 = 0x0000_0004;
pub const FLG_ADDREG_APPEND: u32 = 0x0000_0008;
pub const FLG_ADDREG_KEYONLY: u32 = 0x0000_0010;
pub const FLG_ADDREG_TYPE_SZ: u32 = 0x0000_0000;
pub const FLG_ADDREG_TYPE_BINARY: u32 = 0x0000_0001;
pub const FLG_ADDREG_TYPE_MULTI_SZ: u32 = 0x0001_0000;
pub const FLG_ADDREG_TYPE_EXPAND_SZ: u32 = 0x0002_0000;
pub const FLG_ADDREG_TYPE_DWORD: u32 = 0x0001_0001;
pub const FLG_ADDREG_TYPE_NONE: u32 = 0x0002_0001;

const FLG_ADDREG_TYPE_MASK: u32 = 0xFFFF_0000 | FLG_ADDREG_BINVALUETYPE;

/// A single parsed line inside an INF section.
/// Raw key and fields have outer quotes removed while `%Token%` placeholders remain intact
/// until field retrieval so `[Strings]` can appear later in the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InfLine {
    pub key: Option<String>,
    pub fields: Vec<String>,
}

impl InfLine {
    /// Returns the effective key of the line.
    /// A keyless line with exactly one field exposes that field as key (field 0).
    pub fn line_key(&self) -> Option<&str> {
        if let Some(ref k) = self.key {
            Some(k.as_str())
        } else if self.fields.len() == 1 {
            Some(self.fields[0].as_str())
        } else {
            None
        }
    }
}

/// A named section inside an INF file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InfSection {
    pub name: String,
    pub lines: Vec<InfLine>,
}

/// Decode raw `.INF` file bytes (UTF-16LE BOM, UTF-16BE BOM, UTF-8 BOM, or Windows-1252).
pub fn decode_inf(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let mut units = Vec::with_capacity((bytes.len() - 2) / 2);
        let mut i = 2;
        while i + 1 < bytes.len() {
            units.push(u16::from_le_bytes([bytes[i], bytes[i + 1]]));
            i += 2;
        }
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF {
        let mut units = Vec::with_capacity((bytes.len() - 2) / 2);
        let mut i = 2;
        while i + 1 < bytes.len() {
            units.push(u16::from_be_bytes([bytes[i], bytes[i + 1]]));
            i += 2;
        }
        return String::from_utf16_lossy(&units);
    }
    if bytes.len() >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF {
        return String::from_utf8_lossy(&bytes[3..]).into_owned();
    }
    decode_cp1252(bytes)
}

fn decode_cp1252(bytes: &[u8]) -> String {
    const CP1252_HIGH: [char; 32] = [
        '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}',
        '\u{2021}', '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}',
        '\u{017D}', '\u{008F}', '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}',
        '\u{2022}', '\u{2013}', '\u{2014}', '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}',
        '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
    ];
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if (0x80..=0x9F).contains(&b) {
            out.push(CP1252_HIGH[(b - 0x80) as usize]);
        } else {
            out.push(b as char);
        }
    }
    out
}

/// Parsed Windows `.INF` file.
#[derive(Debug, Clone)]
pub struct InfFile {
    pub path: String,
    pub sections: Vec<InfSection>,
    by_name: HashMap<String, usize>,
    strings_cache: HashMap<String, String>,
    dirids: HashMap<u32, String>,
}

impl InfFile {
    /// Parse an `.INF` file from UTF-8 text.
    pub fn parse(path: impl Into<String>, text: &str) -> Self {
        let mut inf = Self {
            path: path.into(),
            sections: Vec::new(),
            by_name: HashMap::new(),
            strings_cache: HashMap::new(),
            dirids: default_dirids(),
        };
        parse_into(&mut inf, text);
        inf.rebuild_string_table();
        inf
    }

    /// Decode and parse an `.INF` file from raw bytes.
    pub fn parse_bytes(path: impl Into<String>, bytes: &[u8]) -> Self {
        let text = decode_inf(bytes);
        Self::parse(path, &text)
    }

    /// Override or register a Windows directory ID (e.g. `10` -> `C:\Windows`).
    pub fn set_dirid(&mut self, id: u32, path: impl Into<String>) {
        self.dirids.insert(id, path.into());
    }

    /// Resolve a directory ID to its configured path.
    pub fn resolve_dirid(&self, id: u32) -> Option<&str> {
        self.dirids.get(&id).map(String::as_str)
    }

    fn add_section(&mut self, name: &str) -> usize {
        let key = name.to_ascii_lowercase();
        if let Some(&idx) = self.by_name.get(&key) {
            return idx;
        }
        let idx = self.sections.len();
        self.by_name.insert(key, idx);
        self.sections.push(InfSection {
            name: name.to_string(),
            lines: Vec::new(),
        });
        idx
    }

    /// Case-insensitive section index lookup.
    pub fn section_index(&self, name: &str) -> Option<usize> {
        self.by_name.get(&name.to_ascii_lowercase()).copied()
    }

    /// Case-insensitive section lookup.
    pub fn section(&self, name: &str) -> Option<&InfSection> {
        self.section_index(name).map(|i| &self.sections[i])
    }

    /// List all section names in order of first appearance.
    pub fn section_names(&self) -> Vec<&str> {
        self.sections.iter().map(|s| s.name.as_str()).collect()
    }

    /// Returns `INF_STYLE_WIN4` if `[Version]` has a recognized Windows 4/NT signature,
    /// otherwise `INF_STYLE_OLDNT`.
    pub fn style(&self) -> u32 {
        match self
            .version_value("Signature")
            .map(|s| s.to_ascii_lowercase())
            .as_deref()
        {
            Some("$chicago$") | Some("$windows nt$") | Some("$windows 95$") => INF_STYLE_WIN4,
            _ => INF_STYLE_OLDNT,
        }
    }

    /// Read a key from `[Version]` with `%Token%` substitution.
    pub fn version_value(&self, key: &str) -> Option<String> {
        let sec = self.section("Version")?;
        let line = sec
            .lines
            .iter()
            .find(|l| l.line_key().is_some_and(|k| k.eq_ignore_ascii_case(key)))?;
        let raw = line.fields.first().map(String::as_str).unwrap_or("");
        Some(self.subst(raw))
    }

    fn rebuild_string_table(&mut self) {
        let mut names: Vec<String> = self
            .sections
            .iter()
            .map(|s| s.name.clone())
            .filter(|n| is_strings_section_name(n))
            .collect();
        // Plain [Strings] first, then localized [Strings.<langid>] overriding it.
        names.sort_by_key(|n| n.len());
        let mut table = HashMap::new();
        for name in names {
            if let Some(sec) = self.section(&name) {
                for line in &sec.lines {
                    if let Some(ref k) = line.key {
                        table.insert(k.to_ascii_lowercase(), line.fields.join(","));
                    }
                }
            }
        }
        self.strings_cache = table;
    }

    /// Expand `%Token%` placeholders using `[Strings]`, directory IDs, and `%%` -> `%`.
    pub fn subst(&self, raw: &str) -> String {
        if !raw.contains('%') {
            return raw.to_string();
        }
        let mut out = String::with_capacity(raw.len());
        let bytes = raw.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'%' {
                if let Some(rel_end) = raw[i + 1..].find('%') {
                    let token = &raw[i + 1..i + 1 + rel_end];
                    if token.is_empty() {
                        out.push('%');
                    } else if let Some(val) = self.strings_cache.get(&token.to_ascii_lowercase()) {
                        out.push_str(val);
                    } else if token.bytes().all(|b| b.is_ascii_digit()) {
                        if let Ok(id) = token.parse::<u32>() {
                            if let Some(dir) = self.dirids.get(&id) {
                                out.push_str(dir);
                            } else {
                                out.push('%');
                                out.push_str(token);
                                out.push('%');
                            }
                        } else {
                            out.push('%');
                            out.push_str(token);
                            out.push('%');
                        }
                    } else {
                        out.push('%');
                        out.push_str(token);
                        out.push('%');
                    }
                    i += rel_end + 2;
                    continue;
                }
            }
            let ch = raw[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }
        out
    }

    /// Read field `index` of a line with `%Token%` substitution.
    /// Index 0 returns the key; indices >= 1 return `fields[index - 1]`.
    pub fn field(&self, line: &InfLine, index: usize) -> Option<String> {
        if index == 0 {
            line.line_key().map(|k| self.subst(k))
        } else {
            line.fields.get(index - 1).map(|f| self.subst(f))
        }
    }

    /// Parse an integer field (decimal or `0x` hexadecimal).
    pub fn int_field(&self, line: &InfLine, index: usize) -> Option<i64> {
        let s = self.field(line, index)?;
        parse_inf_int(&s)
    }

    /// Read remaining fields from `start_index` (1-based) as a `REG_MULTI_SZ` list.
    pub fn multi_sz_field(&self, line: &InfLine, start_index: usize) -> Vec<String> {
        if start_index == 0 || start_index > line.fields.len() {
            return Vec::new();
        }
        line.fields[start_index - 1..]
            .iter()
            .map(|f| self.subst(f))
            .filter(|s| !s.is_empty())
            .collect()
    }

    /// Evaluate `[DestinationDirs]` into a map of lowercased section name -> resolved path.
    pub fn evaluate_destination_dirs(&self) -> HashMap<String, String> {
        let mut map = HashMap::new();
        let Some(sec) = self.section("DestinationDirs") else {
            return map;
        };
        for line in &sec.lines {
            let Some(sec_key) = line.line_key() else {
                continue;
            };
            let Some(dirid_str) = self.field(line, 1) else {
                continue;
            };
            let base = if let Some(id) = parse_inf_int(&dirid_str).and_then(|v| u32::try_from(v).ok())
            {
                self.dirids
                    .get(&id)
                    .cloned()
                    .unwrap_or_else(|| format!("%{id}%"))
            } else {
                dirid_str
            };
            let subdir = self.field(line, 2).unwrap_or_default();
            let full = join_win_path(&base, &subdir);
            map.insert(sec_key.to_ascii_lowercase(), full);
        }
        map
    }

    /// Evaluate a `CopyFiles` section into concrete file copy operations.
    pub fn evaluate_copy_files_section(&self, section_name: &str) -> Vec<CopyFileOp> {
        let dest_dirs = self.evaluate_destination_dirs();
        let default_dir = dest_dirs
            .get("defaultdestdir")
            .cloned()
            .unwrap_or_else(|| "C:\\Windows\\System32".to_string());
        let target_dir = dest_dirs
            .get(&section_name.to_ascii_lowercase())
            .cloned()
            .unwrap_or(default_dir);

        let Some(sec) = self.section(section_name) else {
            return Vec::new();
        };
        let mut ops = Vec::new();
        for line in &sec.lines {
            let dst = self.field(line, 1).unwrap_or_default();
            if dst.is_empty() {
                continue;
            }
            let src = self
                .field(line, 2)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| dst.clone());
            // Field 3 is optional temporary file name; field 4 is copy flags.
            let flags = self
                .field(line, 4)
                .and_then(|s| parse_inf_int(&s))
                .map(|v| v as u32)
                .unwrap_or(0);
            ops.push(CopyFileOp {
                destination_file: dst,
                source_file: src,
                destination_dir: target_dir.clone(),
                flags,
            });
        }
        ops
    }

    /// Evaluate an `AddReg` section into concrete registry write operations.
    pub fn evaluate_add_reg_section(&self, section_name: &str) -> Vec<AddRegOp> {
        let Some(sec) = self.section(section_name) else {
            return Vec::new();
        };
        let mut ops = Vec::new();
        for line in &sec.lines {
            let Some(root_str) = self.field(line, 1) else {
                continue;
            };
            let Some(root) = WinRegRoot::parse(&root_str) else {
                continue;
            };
            let subkey = self.field(line, 2).unwrap_or_default();
            let value_name = self.field(line, 3).filter(|s| !s.is_empty());
            let flags = self
                .field(line, 4)
                .and_then(|s| parse_inf_int(&s))
                .map(|v| v as u32)
                .unwrap_or(0);

            let value = if (flags & FLG_ADDREG_KEYONLY) != 0 || (flags & FLG_ADDREG_DELVAL) != 0 {
                None
            } else {
                Some(decode_add_reg_value(self, line, flags))
            };

            ops.push(AddRegOp {
                root,
                subkey,
                value_name,
                flags,
                value,
            });
        }
        ops
    }

    /// Evaluate a `DelReg` section into concrete registry delete operations.
    pub fn evaluate_del_reg_section(&self, section_name: &str) -> Vec<DelRegOp> {
        let Some(sec) = self.section(section_name) else {
            return Vec::new();
        };
        let mut ops = Vec::new();
        for line in &sec.lines {
            let Some(root_str) = self.field(line, 1) else {
                continue;
            };
            let Some(root) = WinRegRoot::parse(&root_str) else {
                continue;
            };
            let subkey = self.field(line, 2).unwrap_or_default();
            let value_name = self.field(line, 3).filter(|s| !s.is_empty());
            let flags = self
                .field(line, 4)
                .and_then(|s| parse_inf_int(&s))
                .map(|v| v as u32)
                .unwrap_or(0);
            ops.push(DelRegOp {
                root,
                subkey,
                value_name,
                flags,
            });
        }
        ops
    }

    /// Evaluate an install section (e.g. `[DefaultInstall]`), resolving its `CopyFiles`,
    /// `AddReg`, and `DelReg` directives.
    pub fn evaluate_install_section(&self, install_section: &str) -> SetupResult<InstallSectionPlan> {
        let sec = self
            .section(install_section)
            .ok_or_else(|| SetupError::SectionNotFound(install_section.to_string()))?;
        let dest_dirs = self.evaluate_destination_dirs();
        let default_dir = dest_dirs
            .get("defaultdestdir")
            .cloned()
            .unwrap_or_else(|| "C:\\Windows\\System32".to_string());

        let mut plan = InstallSectionPlan::default();
        for line in &sec.lines {
            let Some(directive) = line.line_key() else {
                continue;
            };
            if directive.eq_ignore_ascii_case("CopyFiles") {
                for idx in 1..=line.fields.len() {
                    if let Some(target) = self.field(line, idx) {
                        if let Some(inline_file) = target.strip_prefix('@') {
                            if !inline_file.is_empty() {
                                plan.copy_files.push(CopyFileOp {
                                    destination_file: inline_file.to_string(),
                                    source_file: inline_file.to_string(),
                                    destination_dir: default_dir.clone(),
                                    flags: 0,
                                });
                            }
                        } else if !target.is_empty() {
                            plan.copy_files
                                .extend(self.evaluate_copy_files_section(&target));
                        }
                    }
                }
            } else if directive.eq_ignore_ascii_case("AddReg") {
                for idx in 1..=line.fields.len() {
                    if let Some(target) = self.field(line, idx) {
                        if !target.is_empty() {
                            plan.add_reg.extend(self.evaluate_add_reg_section(&target));
                        }
                    }
                }
            } else if directive.eq_ignore_ascii_case("DelReg") {
                for idx in 1..=line.fields.len() {
                    if let Some(target) = self.field(line, idx) {
                        if !target.is_empty() {
                            plan.del_reg.extend(self.evaluate_del_reg_section(&target));
                        }
                    }
                }
            }
        }
        Ok(plan)
    }
}

fn decode_add_reg_value(inf: &InfFile, line: &InfLine, flags: u32) -> RegValue {
    match flags & FLG_ADDREG_TYPE_MASK {
        FLG_ADDREG_TYPE_DWORD => {
            if line.fields.len() >= 8 {
                let b0 = parse_hex_byte(&inf.field(line, 5).unwrap_or_default()).unwrap_or(0);
                let b1 = parse_hex_byte(&inf.field(line, 6).unwrap_or_default()).unwrap_or(0);
                let b2 = parse_hex_byte(&inf.field(line, 7).unwrap_or_default()).unwrap_or(0);
                let b3 = parse_hex_byte(&inf.field(line, 8).unwrap_or_default()).unwrap_or(0);
                RegValue::Dword(u32::from_le_bytes([b0, b1, b2, b3]))
            } else {
                let v = inf
                    .field(line, 5)
                    .and_then(|s| parse_inf_int(&s))
                    .unwrap_or(0) as u32;
                RegValue::Dword(v)
            }
        }
        FLG_ADDREG_TYPE_BINARY => {
            let mut bytes = Vec::new();
            for idx in 5..=line.fields.len() {
                if let Some(f) = inf.field(line, idx) {
                    if let Some(b) = parse_hex_byte(&f) {
                        bytes.push(b);
                    }
                }
            }
            RegValue::Binary(bytes)
        }
        FLG_ADDREG_TYPE_NONE => {
            let mut bytes = Vec::new();
            for idx in 5..=line.fields.len() {
                if let Some(f) = inf.field(line, idx) {
                    if let Some(b) = parse_hex_byte(&f) {
                        bytes.push(b);
                    }
                }
            }
            RegValue::None(bytes)
        }
        FLG_ADDREG_TYPE_MULTI_SZ => RegValue::MultiSz(inf.multi_sz_field(line, 5)),
        FLG_ADDREG_TYPE_EXPAND_SZ => RegValue::ExpandSz(inf.field(line, 5).unwrap_or_default()),
        _ => RegValue::Sz(inf.field(line, 5).unwrap_or_default()),
    }
}

/// Evaluated `CopyFiles` entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CopyFileOp {
    pub destination_file: String,
    pub source_file: String,
    pub destination_dir: String,
    pub flags: u32,
}

/// Evaluated `AddReg` entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AddRegOp {
    pub root: WinRegRoot,
    pub subkey: String,
    pub value_name: Option<String>,
    pub flags: u32,
    pub value: Option<RegValue>,
}

/// Evaluated `DelReg` entry.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelRegOp {
    pub root: WinRegRoot,
    pub subkey: String,
    pub value_name: Option<String>,
    pub flags: u32,
}

/// Combined actions resolved from an INF install section.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InstallSectionPlan {
    pub copy_files: Vec<CopyFileOp>,
    pub add_reg: Vec<AddRegOp>,
    pub del_reg: Vec<DelRegOp>,
}

/// Cursor returned by `SetupFindFirstLine` / `SetupFindNextLine` / `SetupGetLineByIndex`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InfContext {
    pub file_index: usize,
    pub section_index: usize,
    pub line_index: usize,
}

/// SetupAPI `HINF` handle holding a primary INF file and any appended INF files.
#[derive(Debug, Clone)]
pub struct InfHandle {
    files: Vec<InfFile>,
}

impl InfHandle {
    /// Open an INF file (`SetupOpenInfFile`), validating style and optional `[Version] Class`.
    pub fn setup_open_inf_file(
        path: impl Into<String>,
        text: &str,
        class_filter: Option<&str>,
        style: u32,
    ) -> SetupResult<Self> {
        let path_str = path.into();
        if path_str.is_empty() {
            return Err(SetupError::InvalidParameter("empty INF path".to_string()));
        }
        let inf = InfFile::parse(path_str, text);
        let want = style & (INF_STYLE_OLDNT | INF_STYLE_WIN4);
        if want == INF_STYLE_WIN4 && inf.style() != INF_STYLE_WIN4 {
            return Err(SetupError::WrongInfStyle);
        }
        if let Some(expected) = class_filter.filter(|c| !c.is_empty()) {
            let actual = inf.version_value("Class").unwrap_or_default();
            if !actual.eq_ignore_ascii_case(expected) {
                return Err(SetupError::ClassMismatch {
                    expected: expected.to_string(),
                    actual,
                });
            }
        }
        Ok(Self { files: vec![inf] })
    }

    /// Append another INF file to this handle (`SetupOpenAppendInfFile`).
    pub fn setup_append_inf_file(&mut self, path: impl Into<String>, text: &str) {
        self.files.push(InfFile::parse(path, text));
    }

    /// Access the primary INF file.
    pub fn primary(&self) -> &InfFile {
        &self.files[0]
    }

    /// Mutable access to the primary INF file (for `set_dirid`, etc.).
    pub fn primary_mut(&mut self) -> &mut InfFile {
        &mut self.files[0]
    }

    fn seek(
        &self,
        section: &str,
        key: Option<&str>,
        from_file: usize,
        from_line: usize,
    ) -> SetupResult<InfContext> {
        let mut saw_section = false;
        for fi in from_file..self.files.len() {
            let inf = &self.files[fi];
            let Some(si) = inf.section_index(section) else {
                continue;
            };
            saw_section = true;
            let lines = &inf.sections[si].lines;
            let start = if fi == from_file { from_line } else { 0 };
            for (li, line) in lines.iter().enumerate().skip(start) {
                if key_matches(line, key, inf) {
                    return Ok(InfContext {
                        file_index: fi,
                        section_index: si,
                        line_index: li,
                    });
                }
            }
        }
        if saw_section {
            Err(SetupError::LineNotFound(
                key.unwrap_or("<any>").to_string(),
            ))
        } else {
            Err(SetupError::SectionNotFound(section.to_string()))
        }
    }

    /// `SetupFindFirstLine`: locate the first line in `section`, optionally matching `key`.
    pub fn setup_find_first_line(
        &self,
        section: &str,
        key: Option<&str>,
    ) -> SetupResult<InfContext> {
        self.seek(section, key, 0, 0)
    }

    /// `SetupFindNextLine`: advance to the next line in the same section.
    pub fn setup_find_next_line(&self, ctx: &InfContext) -> SetupResult<InfContext> {
        self.setup_find_next_match_line(ctx, None)
    }

    /// `SetupFindNextMatchLine`: advance to the next line in the same section matching `key`.
    pub fn setup_find_next_match_line(
        &self,
        ctx: &InfContext,
        key: Option<&str>,
    ) -> SetupResult<InfContext> {
        let inf = self
            .files
            .get(ctx.file_index)
            .ok_or(SetupError::InvalidHandle)?;
        let sec = inf
            .sections
            .get(ctx.section_index)
            .ok_or_else(|| SetupError::InvalidParameter("invalid context section".to_string()))?;
        let name = sec.name.clone();
        self.seek(&name, key, ctx.file_index, ctx.line_index + 1)
    }

    /// `SetupGetLineCount`: total number of lines across all attached INF files for `section`.
    pub fn setup_get_line_count(&self, section: &str) -> SetupResult<usize> {
        let mut total = 0usize;
        let mut found = false;
        for inf in &self.files {
            if let Some(sec) = inf.section(section) {
                found = true;
                total += sec.lines.len();
            }
        }
        if found {
            Ok(total)
        } else {
            Err(SetupError::SectionNotFound(section.to_string()))
        }
    }

    /// `SetupGetLineByIndex`: fetch the Nth line of `section` across attached INF files.
    pub fn setup_get_line_by_index(
        &self,
        section: &str,
        mut index: usize,
    ) -> SetupResult<InfContext> {
        let mut saw_section = false;
        for (fi, inf) in self.files.iter().enumerate() {
            let Some(si) = inf.section_index(section) else {
                continue;
            };
            saw_section = true;
            let len = inf.sections[si].lines.len();
            if index < len {
                return Ok(InfContext {
                    file_index: fi,
                    section_index: si,
                    line_index: index,
                });
            }
            index -= len;
        }
        if saw_section {
            Err(SetupError::LineNotFound(format!("index {index}")))
        } else {
            Err(SetupError::SectionNotFound(section.to_string()))
        }
    }

    fn resolve_ctx(&self, ctx: &InfContext) -> SetupResult<(&InfFile, &InfLine)> {
        let inf = self
            .files
            .get(ctx.file_index)
            .ok_or(SetupError::InvalidHandle)?;
        let line = inf
            .sections
            .get(ctx.section_index)
            .and_then(|s| s.lines.get(ctx.line_index))
            .ok_or_else(|| SetupError::InvalidParameter("invalid INF context".to_string()))?;
        Ok((inf, line))
    }

    /// `SetupGetFieldCount`: number of fields after the key on the context line.
    pub fn setup_get_field_count(&self, ctx: &InfContext) -> SetupResult<usize> {
        let (_, line) = self.resolve_ctx(ctx)?;
        Ok(line.fields.len())
    }

    /// `SetupGetStringField`: read field `field_index` (0 = key, 1.. = values) with substitution.
    pub fn setup_get_string_field(
        &self,
        ctx: &InfContext,
        field_index: usize,
    ) -> SetupResult<String> {
        let (inf, line) = self.resolve_ctx(ctx)?;
        inf.field(line, field_index).ok_or_else(|| {
            SetupError::InvalidParameter(format!("field index {field_index} out of range"))
        })
    }

    /// `SetupGetIntField`: read field `field_index` parsed as a signed 64-bit integer.
    pub fn setup_get_int_field(&self, ctx: &InfContext, field_index: usize) -> SetupResult<i64> {
        let (inf, line) = self.resolve_ctx(ctx)?;
        inf.int_field(line, field_index).ok_or_else(|| {
            SetupError::InvalidParameter(format!("field index {field_index} is not an integer"))
        })
    }

    /// `SetupGetMultiSzField`: read fields from `field_index` (1-based) as a string list.
    pub fn setup_get_multi_sz_field(
        &self,
        ctx: &InfContext,
        field_index: usize,
    ) -> SetupResult<Vec<String>> {
        let (inf, line) = self.resolve_ctx(ctx)?;
        if field_index == 0 || field_index > line.fields.len() {
            return Err(SetupError::InvalidParameter(format!(
                "multi-sz start index {field_index} out of range"
            )));
        }
        Ok(inf.multi_sz_field(line, field_index))
    }

    /// `SetupGetBinaryField`: read hex byte fields starting at `field_index` (1-based).
    pub fn setup_get_binary_field(
        &self,
        ctx: &InfContext,
        field_index: usize,
    ) -> SetupResult<Vec<u8>> {
        let (inf, line) = self.resolve_ctx(ctx)?;
        if field_index == 0 || field_index > line.fields.len() {
            return Err(SetupError::InvalidParameter(format!(
                "binary start index {field_index} out of range"
            )));
        }
        let mut out = Vec::new();
        for idx in field_index..=line.fields.len() {
            let raw = inf.field(line, idx).unwrap_or_default();
            let b = parse_hex_byte(&raw).ok_or_else(|| {
                SetupError::InvalidParameter(format!("invalid hex byte '{raw}' at field {idx}"))
            })?;
            out.push(b);
        }
        Ok(out)
    }
}

fn key_matches(line: &InfLine, key: Option<&str>, inf: &InfFile) -> bool {
    let Some(target) = key else {
        return true;
    };
    line.line_key()
        .is_some_and(|k| inf.subst(k).eq_ignore_ascii_case(target))
}

/// Single device entry (`SP_DEVINFO_DATA` + properties) inside a `DeviceInfoSet`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceInfoData {
    pub dev_inst: u32,
    pub instance_id: String,
    pub class_guid: Guid,
    pub description: String,
    pub enumerator: String,
    pub present: bool,
    pub interfaces: Vec<Guid>,
    pub properties: HashMap<u32, Vec<u8>>,
}

/// System PnP device registry queried by `SetupDiGetClassDevs`.
#[derive(Debug, Clone, Default)]
pub struct DeviceRegistry {
    next_dev_inst: u32,
    devices: Vec<DeviceInfoData>,
}

impl DeviceRegistry {
    pub fn new() -> Self {
        Self {
            next_dev_inst: 1,
            devices: Vec::new(),
        }
    }

    /// Register a PnP device in the system registry and return its `dev_inst` handle.
    pub fn register_device(
        &mut self,
        instance_id: impl Into<String>,
        class_guid: Guid,
        description: impl Into<String>,
        present: bool,
    ) -> u32 {
        let id = instance_id.into();
        let enumerator = id.split('\\').next().unwrap_or("").to_string();
        let dev_inst = self.next_dev_inst;
        self.next_dev_inst = self.next_dev_inst.saturating_add(1);
        self.devices.push(DeviceInfoData {
            dev_inst,
            instance_id: id,
            class_guid,
            description: description.into(),
            enumerator,
            present,
            interfaces: Vec::new(),
            properties: HashMap::new(),
        });
        dev_inst
    }

    /// Attach a device interface GUID to a registered device.
    pub fn add_interface(&mut self, dev_inst: u32, interface_guid: Guid) -> bool {
        if let Some(dev) = self.devices.iter_mut().find(|d| d.dev_inst == dev_inst) {
            if !dev.interfaces.contains(&interface_guid) {
                dev.interfaces.push(interface_guid);
            }
            true
        } else {
            false
        }
    }

    pub fn devices(&self) -> &[DeviceInfoData] {
        &self.devices
    }
}

/// SetupAPI `HDEVINFO` device information set (`SetupDiGetClassDevs` / `SetupDiEnumDeviceInfo`).
#[derive(Debug, Clone)]
pub struct DeviceInfoSet {
    class_guid: Option<Guid>,
    elements: Vec<DeviceInfoData>,
    next_dev_inst: u32,
}

impl DeviceInfoSet {
    /// `SetupDiCreateDeviceInfoList`: create an empty device info set optionally bound to a class.
    pub fn setup_di_create_device_info_list(class_guid: Option<Guid>) -> Self {
        Self {
            class_guid,
            elements: Vec::new(),
            next_dev_inst: 0x1000,
        }
    }

    /// `SetupDiGetClassDevs`: build a device information set filtered by class GUID,
    /// enumerator name, and `DIGCF_*` flags.
    pub fn setup_di_get_class_devs(
        registry: &DeviceRegistry,
        class_guid: Option<Guid>,
        enumerator: Option<&str>,
        flags: u32,
    ) -> SetupResult<Self> {
        let all_classes = (flags & DIGCF_ALLCLASSES) != 0;
        let by_interface = (flags & DIGCF_DEVICEINTERFACE) != 0;
        let present_only = (flags & DIGCF_PRESENT) != 0;

        if class_guid.is_none() && !all_classes && !by_interface {
            return Err(SetupError::InvalidParameter(
                "ClassGuid is required unless DIGCF_ALLCLASSES or DIGCF_DEVICEINTERFACE is set"
                    .to_string(),
            ));
        }

        let mut elements = Vec::new();
        for dev in registry.devices() {
            if present_only && !dev.present {
                continue;
            }
            if let Some(enum_filter) = enumerator.filter(|e| !e.is_empty()) {
                if !dev.enumerator.eq_ignore_ascii_case(enum_filter) {
                    continue;
                }
            }
            if !all_classes {
                if let Some(target_guid) = class_guid {
                    let matched = if by_interface {
                        dev.interfaces.contains(&target_guid)
                    } else {
                        dev.class_guid == target_guid
                    };
                    if !matched {
                        continue;
                    }
                }
            }
            elements.push(dev.clone());
        }

        let max_inst = elements.iter().map(|d| d.dev_inst).max().unwrap_or(0x1000);
        Ok(Self {
            class_guid: if all_classes { None } else { class_guid },
            elements,
            next_dev_inst: max_inst.saturating_add(1),
        })
    }

    /// `SetupDiCreateDeviceInfo`: append a new device element to the set.
    pub fn setup_di_create_device_info(
        &mut self,
        instance_id: impl Into<String>,
        class_guid: Guid,
        description: impl Into<String>,
    ) -> SetupResult<u32> {
        let id = instance_id.into();
        if id.is_empty() {
            return Err(SetupError::InvalidParameter(
                "empty device instance id".to_string(),
            ));
        }
        if let Some(set_guid) = self.class_guid {
            if set_guid != class_guid {
                return Err(SetupError::ClassMismatch {
                    expected: set_guid.format_braced(),
                    actual: class_guid.format_braced(),
                });
            }
        }
        let dev_inst = self.next_dev_inst;
        self.next_dev_inst = self.next_dev_inst.saturating_add(1);
        let enumerator = id.split('\\').next().unwrap_or("").to_string();
        self.elements.push(DeviceInfoData {
            dev_inst,
            instance_id: id,
            class_guid,
            description: description.into(),
            enumerator,
            present: true,
            interfaces: Vec::new(),
            properties: HashMap::new(),
        });
        Ok(dev_inst)
    }

    /// `SetupDiEnumDeviceInfo`: retrieve the device at `member_index`.
    pub fn setup_di_enum_device_info(&self, member_index: usize) -> SetupResult<&DeviceInfoData> {
        self.elements
            .get(member_index)
            .ok_or(SetupError::NoMoreItems)
    }

    /// `SetupDiSetDeviceRegistryProperty`: store raw property bytes for a device element.
    pub fn setup_di_set_device_registry_property(
        &mut self,
        dev_inst: u32,
        property: u32,
        data: Vec<u8>,
    ) -> SetupResult<()> {
        let dev = self
            .elements
            .iter_mut()
            .find(|d| d.dev_inst == dev_inst)
            .ok_or_else(|| SetupError::InvalidParameter("unknown dev_inst".to_string()))?;
        dev.properties.insert(property, data);
        Ok(())
    }

    /// `SetupDiGetDeviceRegistryProperty`: read raw property bytes for a device element.
    pub fn setup_di_get_device_registry_property(
        &self,
        dev_inst: u32,
        property: u32,
    ) -> Option<&[u8]> {
        self.elements
            .iter()
            .find(|d| d.dev_inst == dev_inst)
            .and_then(|d| d.properties.get(&property))
            .map(Vec::as_slice)
    }

    pub fn class_guid(&self) -> Option<Guid> {
        self.class_guid
    }

    pub fn len(&self) -> usize {
        self.elements.len()
    }

    pub fn is_empty(&self) -> bool {
        self.elements.is_empty()
    }
}

// ---------------------------------------------------------------------------
// Internal parsing helpers

fn default_dirids() -> HashMap<u32, String> {
    let mut m = HashMap::new();
    m.insert(10, "C:\\Windows".to_string());
    m.insert(11, "C:\\Windows\\System32".to_string());
    m.insert(12, "C:\\Windows\\System32\\drivers".to_string());
    m.insert(17, "C:\\Windows\\INF".to_string());
    m.insert(18, "C:\\Windows\\Help".to_string());
    m.insert(20, "C:\\Windows\\Fonts".to_string());
    m.insert(24, "C:\\".to_string());
    m.insert(30, "C:\\".to_string());
    m.insert(16422, "C:\\Program Files".to_string());
    m.insert(16426, "C:\\Program Files (x86)".to_string());
    m.insert(16425, "C:\\Windows\\SysWOW64".to_string());
    m
}

fn is_strings_section_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower == "strings" {
        return true;
    }
    if let Some(rest) = lower.strip_prefix("strings.") {
        return !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_hexdigit());
    }
    false
}

fn parse_into(inf: &mut InfFile, text: &str) {
    let normalized = text.replace("\r\n", "\n").replace('\r', "\n");
    let physical: Vec<&str> = normalized.split('\n').collect();
    let mut current_section: Option<usize> = None;
    let mut pending = String::new();

    for (i, &phys) in physical.iter().enumerate() {
        let combined = if pending.is_empty() {
            phys.to_string()
        } else {
            let mut s = std::mem::take(&mut pending);
            s.push_str(phys.trim_start());
            s
        };
        let (body, continued) = strip_comment(&combined);
        if continued && i + 1 < physical.len() {
            pending = body;
            continue;
        }
        let line = body.trim();
        if line.is_empty() {
            continue;
        }
        if let Some(rest) = line.strip_prefix('[') {
            let name = match rest.find(']') {
                Some(end) => rest[..end].trim(),
                None => rest.trim(),
            };
            current_section = Some(inf.add_section(name));
            continue;
        }
        if let Some(sec_idx) = current_section {
            inf.sections[sec_idx].lines.push(split_line(line));
        }
    }
}

fn strip_comment(s: &str) -> (String, bool) {
    let mut in_quote = false;
    let mut end = s.len();
    for (idx, ch) in s.char_indices() {
        if ch == '"' {
            in_quote = !in_quote;
        } else if ch == ';' && !in_quote {
            end = idx;
            break;
        }
    }
    let body = s[..end].trim_end();
    if !in_quote {
        if let Some(without_slash) = body.strip_suffix('\\') {
            return (without_slash.trim_end().to_string(), true);
        }
    }
    (body.to_string(), false)
}

fn split_line(line: &str) -> InfLine {
    let mut fields: Vec<String> = Vec::new();
    let mut key: Option<String> = None;
    let mut cur = String::new();
    let mut quoted = false;
    let mut in_quote = false;
    let mut pending_space = String::new();

    let chars: Vec<char> = line.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if in_quote {
            if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    cur.push('"');
                    i += 2;
                    continue;
                }
                in_quote = false;
            } else {
                cur.push(ch);
            }
            i += 1;
            continue;
        }

        if ch == '"' {
            if !quoted && cur.trim().is_empty() {
                cur.clear();
            } else {
                cur.push_str(&pending_space);
            }
            pending_space.clear();
            in_quote = true;
            quoted = true;
        } else if ch == ',' {
            fields.push(if quoted {
                std::mem::take(&mut cur)
            } else {
                let v = cur.trim().to_string();
                cur.clear();
                v
            });
            quoted = false;
            pending_space.clear();
        } else if ch == '=' && key.is_none() && fields.is_empty() {
            key = Some(if quoted {
                std::mem::take(&mut cur)
            } else {
                let v = cur.trim().to_string();
                cur.clear();
                v
            });
            quoted = false;
            pending_space.clear();
        } else if ch == ' ' || ch == '\t' {
            if quoted {
                pending_space.push(ch);
            } else {
                cur.push(ch);
            }
        } else {
            cur.push_str(&pending_space);
            pending_space.clear();
            cur.push(ch);
        }
        i += 1;
    }

    if !cur.trim().is_empty() || quoted || !fields.is_empty() {
        fields.push(if quoted {
            cur
        } else {
            cur.trim().to_string()
        });
    }

    InfLine { key, fields }
}

fn parse_inf_int(s: &str) -> Option<i64> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(hex) = trimmed
        .strip_prefix("0x")
        .or_else(|| trimmed.strip_prefix("0X"))
    {
        i64::from_str_radix(hex, 16).ok()
    } else if let Some(neg_hex) = trimmed
        .strip_prefix("-0x")
        .or_else(|| trimmed.strip_prefix("-0X"))
    {
        i64::from_str_radix(neg_hex, 16).ok().map(|v| -v)
    } else {
        trimmed.parse::<i64>().ok()
    }
}

fn parse_hex_byte(s: &str) -> Option<u8> {
    let t = s.trim();
    let hex = t
        .strip_prefix("0x")
        .or_else(|| t.strip_prefix("0X"))
        .unwrap_or(t);
    u8::from_str_radix(hex, 16).ok()
}

fn join_win_path(base: &str, subdir: &str) -> String {
    let sub = subdir.trim().trim_start_matches(['\\', '/']);
    if sub.is_empty() {
        return base.to_string();
    }
    let clean_base = base.trim_end_matches(['\\', '/']);
    format!("{clean_base}\\{}", sub.replace('/', "\\"))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_INF: &str = r#"
; Sample Windows INF file
[Version]
Signature = "$Windows NT$"
Class = Display
ClassGUID = {4D36E968-E325-11CE-BFC1-08002BE10318}
Provider = %Mfg%

[DestinationDirs]
DefaultDestDir = 11
DriverFiles = 12,vibe

[DefaultInstall]
CopyFiles = DriverFiles, @readme.txt
AddReg = Vibe.AddReg
DelReg = Vibe.DelReg

[DriverFiles]
vibe.sys, vibe_src.sys,, 2
vibe.dll

[Vibe.AddReg]
HKLM, "Software\vibeOS\Display", "Provider", 0x00000000, %Mfg%
HKLM, "Software\vibeOS\Display", "Enabled", 0x00010001, 1
HKLM, "Software\vibeOS\Display", "Paths", 0x00010000, "%10%\foo", "%11%\bar"
HKLM, "Software\vibeOS\Display", "RawBytes", 0x00000001, 0a, 1b, ff

[Vibe.DelReg]
HKLM, "Software\vibeOS\Legacy", "OldValue"

[Numbers]
small = 42, -7, 0x1A
continued = "hello", \
            "world; not a comment", "" ; trailing comment
escaped = "Say ""Hi"" %%100"

[Strings]
Mfg = "vibeOS Labs"

[Strings.0409]
Mfg = "vibeOS Labs US"
"#;

    #[test]
    fn parse_inf_sections_strings_and_continuations() {
        let inf = InfFile::parse("vibe.inf", SAMPLE_INF);
        assert_eq!(inf.style(), INF_STYLE_WIN4);
        assert_eq!(inf.version_value("Class").as_deref(), Some("Display"));
        // Localized [Strings.0409] overrides plain [Strings].
        assert_eq!(
            inf.version_value("Provider").as_deref(),
            Some("vibeOS Labs US")
        );

        let nums = inf.section("numbers").unwrap();
        assert_eq!(nums.lines.len(), 3);
        assert_eq!(inf.int_field(&nums.lines[0], 1), Some(42));
        assert_eq!(inf.int_field(&nums.lines[0], 2), Some(-7));
        assert_eq!(inf.int_field(&nums.lines[0], 3), Some(0x1A));

        assert_eq!(inf.field(&nums.lines[1], 1).as_deref(), Some("hello"));
        assert_eq!(
            inf.field(&nums.lines[1], 2).as_deref(),
            Some("world; not a comment")
        );
        assert_eq!(inf.field(&nums.lines[1], 3).as_deref(), Some(""));
        assert_eq!(
            inf.field(&nums.lines[2], 1).as_deref(),
            Some("Say \"Hi\" %100")
        );
    }

    #[test]
    fn decode_inf_handles_utf16le_utf8_and_cp1252() {
        let mut utf16le = vec![0xFF, 0xFE];
        for unit in "[Version]\r\nSignature=\"$Chicago$\"".encode_utf16() {
            utf16le.extend_from_slice(&unit.to_le_bytes());
        }
        let inf = InfFile::parse_bytes("u16.inf", &utf16le);
        assert_eq!(inf.style(), INF_STYLE_WIN4);

        let mut utf8_bom = vec![0xEF, 0xBB, 0xBF];
        utf8_bom.extend_from_slice(b"[Version]\nSignature=\"$Windows NT$\"\n");
        let inf8 = InfFile::parse_bytes("u8.inf", &utf8_bom);
        assert_eq!(inf8.style(), INF_STYLE_WIN4);
    }

    #[test]
    fn setupapi_open_find_and_field_apis() {
        assert_eq!(
            InfHandle::setup_open_inf_file("vibe.inf", SAMPLE_INF, Some("Net"), INF_STYLE_WIN4)
                .unwrap_err(),
            SetupError::ClassMismatch {
                expected: "Net".to_string(),
                actual: "Display".to_string(),
            }
        );

        let mut handle =
            InfHandle::setup_open_inf_file("vibe.inf", SAMPLE_INF, Some("Display"), INF_STYLE_WIN4)
                .unwrap();
        handle.setup_append_inf_file("extra.inf", "[DriverFiles]\nextra.dll\n");

        assert_eq!(handle.setup_get_line_count("DriverFiles").unwrap(), 3);

        let c0 = handle.setup_find_first_line("DriverFiles", None).unwrap();
        assert_eq!(handle.setup_get_string_field(&c0, 1).unwrap(), "vibe.sys");
        assert_eq!(
            handle.setup_get_string_field(&c0, 2).unwrap(),
            "vibe_src.sys"
        );
        assert_eq!(handle.setup_get_int_field(&c0, 4).unwrap(), 2);

        let c1 = handle.setup_find_next_line(&c0).unwrap();
        assert_eq!(handle.setup_get_string_field(&c1, 0).unwrap(), "vibe.dll");

        let c2 = handle.setup_find_next_line(&c1).unwrap();
        assert_eq!(handle.setup_get_string_field(&c2, 1).unwrap(), "extra.dll");

        assert_eq!(
            handle.setup_find_next_line(&c2).unwrap_err(),
            SetupError::LineNotFound("<any>".to_string())
        );

        let by_idx = handle.setup_get_line_by_index("DriverFiles", 2).unwrap();
        assert_eq!(
            handle.setup_get_string_field(&by_idx, 1).unwrap(),
            "extra.dll"
        );

        let num_ctx = handle
            .setup_find_first_line("Numbers", Some("small"))
            .unwrap();
        assert_eq!(handle.setup_get_field_count(&num_ctx).unwrap(), 3);
        assert_eq!(handle.setup_get_int_field(&num_ctx, 3).unwrap(), 26);
    }

    #[test]
    fn evaluate_install_section_copy_addreg_delreg() {
        let inf = InfFile::parse("vibe.inf", SAMPLE_INF);
        let plan = inf.evaluate_install_section("DefaultInstall").unwrap();

        assert_eq!(plan.copy_files.len(), 3);
        assert_eq!(plan.copy_files[0].destination_file, "vibe.sys");
        assert_eq!(plan.copy_files[0].source_file, "vibe_src.sys");
        assert_eq!(
            plan.copy_files[0].destination_dir,
            "C:\\Windows\\System32\\drivers\\vibe"
        );
        assert_eq!(plan.copy_files[0].flags, 2);
        assert_eq!(plan.copy_files[2].destination_file, "readme.txt");
        assert_eq!(plan.copy_files[2].destination_dir, "C:\\Windows\\System32");

        assert_eq!(plan.add_reg.len(), 4);
        assert_eq!(plan.add_reg[0].root, WinRegRoot::Hklm);
        assert_eq!(
            plan.add_reg[0].value,
            Some(RegValue::Sz("vibeOS Labs US".to_string()))
        );
        assert_eq!(plan.add_reg[1].value, Some(RegValue::Dword(1)));
        assert_eq!(
            plan.add_reg[2].value,
            Some(RegValue::MultiSz(vec![
                "C:\\Windows\\foo".to_string(),
                "C:\\Windows\\System32\\bar".to_string(),
            ]))
        );
        assert_eq!(
            plan.add_reg[3].value,
            Some(RegValue::Binary(vec![0x0A, 0x1B, 0xFF]))
        );

        assert_eq!(plan.del_reg.len(), 1);
        assert_eq!(plan.del_reg[0].root, WinRegRoot::Hklm);
        assert_eq!(plan.del_reg[0].subkey, "Software\\vibeOS\\Legacy");
        assert_eq!(plan.del_reg[0].value_name.as_deref(), Some("OldValue"));
    }

    #[test]
    fn device_info_set_get_class_devs_and_enum() {
        let display_guid = Guid::parse("{4D36E968-E325-11CE-BFC1-08002BE10318}").unwrap();
        let net_guid = Guid::parse("{4D36E972-E325-11CE-BFC1-08002BE10318}").unwrap();

        let mut reg = DeviceRegistry::new();
        let d1 = reg.register_device(
            "PCI\\VEN_1234&DEV_1111\\0001",
            display_guid,
            "vibeOS SVGA Adapter",
            true,
        );
        let _d2 = reg.register_device(
            "PCI\\VEN_8086&DEV_100E\\0002",
            net_guid,
            "Intel E1000 NIC",
            true,
        );
        let _d3 = reg.register_device(
            "ROOT\\DISPLAY\\0000",
            display_guid,
            "Disconnected Display",
            false,
        );

        let mut set = DeviceInfoSet::setup_di_get_class_devs(
            &reg,
            Some(display_guid),
            Some("PCI"),
            DIGCF_PRESENT,
        )
        .unwrap();
        assert_eq!(set.len(), 1);
        assert_eq!(set.class_guid(), Some(display_guid));

        let dev = set.setup_di_enum_device_info(0).unwrap();
        assert_eq!(dev.dev_inst, d1);
        assert_eq!(dev.description, "vibeOS SVGA Adapter");
        assert_eq!(
            set.setup_di_enum_device_info(1).unwrap_err(),
            SetupError::NoMoreItems
        );

        set.setup_di_set_device_registry_property(d1, 0, b"vibeOS SVGA\0".to_vec())
            .unwrap();
        assert_eq!(
            set.setup_di_get_device_registry_property(d1, 0),
            Some(b"vibeOS SVGA\0".as_slice())
        );

        let all_set =
            DeviceInfoSet::setup_di_get_class_devs(&reg, None, None, DIGCF_ALLCLASSES).unwrap();
        assert_eq!(all_set.len(), 3);
    }
}
