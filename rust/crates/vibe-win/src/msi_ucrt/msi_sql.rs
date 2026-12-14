//! `msi.dll` Relational SQL Database Engine.
//!
//! Implements the Windows Installer SQL dialect (`SELECT`, `INSERT INTO`,
//! `UPDATE`, `DELETE FROM`, `CREATE TABLE`, `ALTER TABLE`, `DROP TABLE`)
//! with `WHERE`, `ORDER BY`, `DISTINCT`, multi-table joins, `?` parameter
//! placeholders, virtual `_Tables` / `_Columns` catalog queries, 1-based
//! `MsiRecord` field access, formatted string expansion, and standard MSI
//! schema tables (`Property`, `Feature`, `Component`, `File`, `Directory`,
//! `Shortcut`, `Registry`, `Media`, `InstallExecuteSequence`,
//! `FeatureComponents`).

#![forbid(unsafe_code)]

use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::fmt;

/// Error returned by MSI database and SQL operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MsiError {
    SqlSyntax(String),
    TableNotFound(String),
    TableAlreadyExists(String),
    ColumnNotFound(String),
    TypeMismatch(String),
    DuplicatePrimaryKey(String),
    ConstraintViolation(String),
    NoMoreItems,
    InvalidHandle,
    InvalidParameter(String),
}

impl fmt::Display for MsiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::SqlSyntax(msg) => write!(f, "MSI SQL syntax error: {msg}"),
            Self::TableNotFound(t) => write!(f, "MSI table not found: {t}"),
            Self::TableAlreadyExists(t) => write!(f, "MSI table already exists: {t}"),
            Self::ColumnNotFound(c) => write!(f, "MSI column not found: {c}"),
            Self::TypeMismatch(msg) => write!(f, "MSI type mismatch: {msg}"),
            Self::DuplicatePrimaryKey(msg) => write!(f, "MSI duplicate primary key: {msg}"),
            Self::ConstraintViolation(msg) => write!(f, "MSI constraint violation: {msg}"),
            Self::NoMoreItems => write!(f, "ERROR_NO_MORE_ITEMS"),
            Self::InvalidHandle => write!(f, "ERROR_INVALID_HANDLE"),
            Self::InvalidParameter(msg) => write!(f, "ERROR_INVALID_PARAMETER: {msg}"),
        }
    }
}

pub type MsiResult<T> = Result<T, MsiError>;

/// MSI column data type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MsiColumnType {
    /// 16-bit signed integer (`SHORT`).
    Short,
    /// 32-bit signed integer (`LONG` / `INT` / `INTEGER`).
    Long,
    /// Fixed or variable length string (`CHAR(n)` / `LONGCHAR`).
    String(Option<usize>),
    /// Binary stream (`OBJECT`).
    Binary,
}

/// Column definition within an [`MsiTable`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiColumnDef {
    pub name: String,
    pub col_type: MsiColumnType,
    pub nullable: bool,
    pub primary_key: bool,
    pub localizable: bool,
    pub temporary: bool,
}

impl MsiColumnDef {
    pub fn new(name: &str, col_type: MsiColumnType) -> Self {
        Self {
            name: name.to_string(),
            col_type,
            nullable: true,
            primary_key: false,
            localizable: false,
            temporary: false,
        }
    }

    pub fn not_null(mut self) -> Self {
        self.nullable = false;
        self
    }

    pub fn primary_key(mut self) -> Self {
        self.primary_key = true;
        self.nullable = false;
        self
    }

    pub fn localizable(mut self) -> Self {
        self.localizable = true;
        self
    }

    pub fn temporary(mut self) -> Self {
        self.temporary = true;
        self
    }
}

/// Scalar value stored in an MSI table cell or [`MsiRecord`] field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MsiValue {
    Null,
    Integer(i32),
    String(String),
    Binary(Vec<u8>),
}

impl MsiValue {
    pub fn is_null(&self) -> bool {
        matches!(self, Self::Null)
    }

    pub fn as_i32(&self) -> Option<i32> {
        match self {
            Self::Integer(v) => Some(*v),
            Self::String(s) => s.trim().parse::<i32>().ok(),
            _ => None,
        }
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn to_display_string(&self) -> String {
        match self {
            Self::Null => String::new(),
            Self::Integer(v) => v.to_string(),
            Self::String(s) => s.clone(),
            Self::Binary(b) => format!("<binary:{} bytes>", b.len()),
        }
    }

    /// Total ordering used by `ORDER BY` (NULL sorts before non-NULL).
    pub fn cmp_order(&self, other: &Self) -> Ordering {
        match (self, other) {
            (Self::Null, Self::Null) => Ordering::Equal,
            (Self::Null, _) => Ordering::Less,
            (_, Self::Null) => Ordering::Greater,
            (Self::Integer(a), Self::Integer(b)) => a.cmp(b),
            (Self::String(a), Self::String(b)) => a.cmp(b),
            (Self::Binary(a), Self::Binary(b)) => a.cmp(b),
            (a, b) => a.to_display_string().cmp(&b.to_display_string()),
        }
    }

    /// SQL comparison in `WHERE` expressions. Returns `None` if either side is `Null`.
    pub fn sql_cmp(&self, other: &Self) -> Option<Ordering> {
        if self.is_null() || other.is_null() {
            return None;
        }
        match (self, other) {
            (Self::Integer(a), Self::Integer(b)) => Some(a.cmp(b)),
            (Self::String(a), Self::String(b)) => Some(a.cmp(b)),
            (Self::Binary(a), Self::Binary(b)) => Some(a.cmp(b)),
            (Self::Integer(a), Self::String(b)) => {
                if let Ok(bi) = b.parse::<i32>() {
                    Some(a.cmp(&bi))
                } else {
                    Some(a.to_string().cmp(b))
                }
            }
            (Self::String(a), Self::Integer(b)) => {
                if let Ok(ai) = a.parse::<i32>() {
                    Some(ai.cmp(b))
                } else {
                    Some(a.cmp(&b.to_string()))
                }
            }
            _ => None,
        }
    }

    fn coerce_for_column(&self, col: &MsiColumnDef) -> MsiResult<MsiValue> {
        if self.is_null() {
            if !col.nullable {
                return Err(MsiError::ConstraintViolation(format!(
                    "column '{}' cannot be NULL",
                    col.name
                )));
            }
            return Ok(MsiValue::Null);
        }
        match &col.col_type {
            MsiColumnType::Short => {
                let v = self.as_i32().ok_or_else(|| {
                    MsiError::TypeMismatch(format!("column '{}' expects SHORT", col.name))
                })?;
                if v < i16::MIN as i32 || v > i16::MAX as i32 {
                    return Err(MsiError::TypeMismatch(format!(
                        "value {v} out of SHORT range for column '{}'",
                        col.name
                    )));
                }
                Ok(MsiValue::Integer(v))
            }
            MsiColumnType::Long => {
                let v = self.as_i32().ok_or_else(|| {
                    MsiError::TypeMismatch(format!("column '{}' expects LONG", col.name))
                })?;
                Ok(MsiValue::Integer(v))
            }
            MsiColumnType::String(max_len) => {
                let s = match self {
                    MsiValue::String(s) => s.clone(),
                    MsiValue::Integer(v) => v.to_string(),
                    _ => {
                        return Err(MsiError::TypeMismatch(format!(
                            "column '{}' expects STRING",
                            col.name
                        )));
                    }
                };
                if let Some(limit) = max_len {
                    if s.chars().count() > *limit {
                        return Err(MsiError::ConstraintViolation(format!(
                            "string length exceeds limit {limit} for column '{}'",
                            col.name
                        )));
                    }
                }
                Ok(MsiValue::String(s))
            }
            MsiColumnType::Binary => match self {
                MsiValue::Binary(b) => Ok(MsiValue::Binary(b.clone())),
                MsiValue::String(s) => Ok(MsiValue::Binary(s.as_bytes().to_vec())),
                _ => Err(MsiError::TypeMismatch(format!(
                    "column '{}' expects BINARY",
                    col.name
                ))),
            },
        }
    }
}

/// MSI record with 1-based field indexing (`MsiCreateRecord`).
///
/// Field 0 is reserved for the format template string, matching `msi.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiRecord {
    /// Index 0 is the format string; indices `1..=field_count` are data fields.
    fields: Vec<MsiValue>,
}

impl MsiRecord {
    /// Equivalent to `MsiCreateRecord(cParams)`.
    pub fn new(field_count: usize) -> Self {
        Self {
            fields: vec![MsiValue::Null; field_count + 1],
        }
    }

    /// Build a record from a list of 1-based field values.
    pub fn from_values(values: Vec<MsiValue>) -> Self {
        let mut fields = Vec::with_capacity(values.len() + 1);
        fields.push(MsiValue::Null);
        fields.extend(values);
        Self { fields }
    }

    /// Equivalent to `MsiRecordGetFieldCount`.
    pub fn field_count(&self) -> usize {
        self.fields.len().saturating_sub(1)
    }

    /// Equivalent to `MsiRecordIsNull`.
    pub fn is_null(&self, field: usize) -> bool {
        self.fields
            .get(field)
            .map(MsiValue::is_null)
            .unwrap_or(true)
    }

    /// Equivalent to `MsiRecordSetString`.
    pub fn set_string(&mut self, field: usize, value: impl Into<String>) -> MsiResult<()> {
        if field >= self.fields.len() {
            return Err(MsiError::InvalidParameter(format!(
                "field {field} out of range (count {})",
                self.field_count()
            )));
        }
        self.fields[field] = MsiValue::String(value.into());
        Ok(())
    }

    /// Equivalent to `MsiRecordSetInteger`.
    pub fn set_integer(&mut self, field: usize, value: i32) -> MsiResult<()> {
        if field >= self.fields.len() {
            return Err(MsiError::InvalidParameter(format!(
                "field {field} out of range (count {})",
                self.field_count()
            )));
        }
        self.fields[field] = MsiValue::Integer(value);
        Ok(())
    }

    /// Set a binary stream field.
    pub fn set_binary(&mut self, field: usize, data: Vec<u8>) -> MsiResult<()> {
        if field >= self.fields.len() {
            return Err(MsiError::InvalidParameter(format!(
                "field {field} out of range (count {})",
                self.field_count()
            )));
        }
        self.fields[field] = MsiValue::Binary(data);
        Ok(())
    }

    /// Set any [`MsiValue`] directly.
    pub fn set_value(&mut self, field: usize, value: MsiValue) -> MsiResult<()> {
        if field >= self.fields.len() {
            return Err(MsiError::InvalidParameter(format!(
                "field {field} out of range (count {})",
                self.field_count()
            )));
        }
        self.fields[field] = value;
        Ok(())
    }

    /// Equivalent to `MsiRecordGetString`.
    pub fn get_string(&self, field: usize) -> Option<String> {
        self.fields.get(field).and_then(|v| match v {
            MsiValue::Null => None,
            MsiValue::String(s) => Some(s.clone()),
            MsiValue::Integer(n) => Some(n.to_string()),
            MsiValue::Binary(_) => None,
        })
    }

    /// Equivalent to `MsiRecordGetInteger`.
    pub fn get_integer(&self, field: usize) -> Option<i32> {
        self.fields.get(field).and_then(MsiValue::as_i32)
    }

    /// Get raw [`MsiValue`] for a 1-based field (or field 0).
    pub fn get_value(&self, field: usize) -> Option<&MsiValue> {
        self.fields.get(field)
    }

    /// Equivalent to `MsiRecordDataSize`.
    pub fn data_size(&self, field: usize) -> usize {
        match self.fields.get(field) {
            Some(MsiValue::String(s)) => s.len(),
            Some(MsiValue::Binary(b)) => b.len(),
            Some(MsiValue::Integer(_)) => 4,
            _ => 0,
        }
    }

    /// Equivalent to `MsiRecordClearData`.
    pub fn clear(&mut self) {
        for slot in &mut self.fields {
            *slot = MsiValue::Null;
        }
    }

    /// Equivalent to `MsiFormatRecord`: expands `[1]`, `[2]`, ... placeholders
    /// using field 0 as template, plus `[PropertyName]`, `[#FileKey]`,
    /// `[!FileKey]`, `[$ComponentKey]`, `[\x]` escapes, `[~]`, and `{...}`
    /// conditional groups when `db` is provided.
    pub fn format_record(&self, db: Option<&MsiDatabase>) -> String {
        let template = match self.get_string(0) {
            Some(t) => t,
            None => return String::new(),
        };
        self.format_template(&template, db)
    }

    fn format_template(&self, template: &str, db: Option<&MsiDatabase>) -> String {
        let (out, _) = self.format_segment(template, db);
        out
    }

    /// Formats a template segment and returns `(rendered, had_nonempty_ref)`.
    fn format_segment(&self, template: &str, db: Option<&MsiDatabase>) -> (String, bool) {
        let mut out = String::with_capacity(template.len());
        let bytes = template.as_bytes();
        let mut i = 0;
        let mut saw_ref = false;
        let mut any_nonempty_ref = false;

        while i < bytes.len() {
            if bytes[i] == b'{' {
                if let Some(close_rel) = find_matching_brace(&template[i + 1..]) {
                    let inner = &template[i + 1..i + 1 + close_rel];
                    let (inner_out, inner_kept) = self.format_segment(inner, db);
                    if inner_kept {
                        out.push_str(&inner_out);
                        any_nonempty_ref = true;
                    }
                    i += close_rel + 2;
                    continue;
                }
            }
            if bytes[i] == b'[' {
                // MSI escape sequence `[\x]` (including `[\]]`, `[\[]`, `[\{]`, `[\}]`).
                if i + 2 < bytes.len() && bytes[i + 1] == b'\\' {
                    if let Some(esc_ch) = template[i + 2..].chars().next() {
                        let after = i + 2 + esc_ch.len_utf8();
                        if after < bytes.len() && bytes[after] == b']' {
                            out.push(esc_ch);
                            i = after + 1;
                            continue;
                        }
                    }
                }
                if let Some(end) = template[i + 1..].find(']') {
                    let key = &template[i + 1..i + 1 + end];
                    if key == "~" {
                        out.push('\0');
                    } else if let Ok(idx) = key.parse::<usize>() {
                        saw_ref = true;
                        if let Some(s) = self.get_string(idx) {
                            if !s.is_empty() {
                                any_nonempty_ref = true;
                            }
                            out.push_str(&s);
                        }
                    } else if let Some(file_key) = key.strip_prefix('#') {
                        saw_ref = true;
                        if let Some(database) = db {
                            if let Some(path) = database.resolve_file_path(file_key) {
                                if !path.is_empty() {
                                    any_nonempty_ref = true;
                                }
                                out.push_str(&path);
                            }
                        }
                    } else if let Some(file_key) = key.strip_prefix('!') {
                        saw_ref = true;
                        if let Some(database) = db {
                            if let Some(path) = database.resolve_file_short_path(file_key) {
                                if !path.is_empty() {
                                    any_nonempty_ref = true;
                                }
                                out.push_str(&path);
                            }
                        }
                    } else if let Some(comp_key) = key.strip_prefix('$') {
                        saw_ref = true;
                        if let Some(database) = db {
                            if let Some(dir) = database.resolve_component_directory(comp_key) {
                                if !dir.is_empty() {
                                    any_nonempty_ref = true;
                                }
                                out.push_str(&dir);
                            }
                        }
                    } else {
                        saw_ref = true;
                        if let Some(database) = db {
                            if let Some(prop) = database.get_property(key) {
                                if !prop.is_empty() {
                                    any_nonempty_ref = true;
                                }
                                out.push_str(&prop);
                            } else if let Some(dir) = database.resolve_directory(key) {
                                any_nonempty_ref = true;
                                out.push_str(&dir);
                                if !dir.ends_with('\\') {
                                    out.push('\\');
                                }
                            }
                        }
                    }
                    i += end + 2;
                    continue;
                }
            }
            let ch = template[i..].chars().next().unwrap();
            out.push(ch);
            i += ch.len_utf8();
        }

        let keep = !saw_ref || any_nonempty_ref;
        (out, keep)
    }
}

/// Find the byte offset of the matching `}` for an opening `{`, skipping `[\}]`.
fn find_matching_brace(s: &str) -> Option<usize> {
    let bytes = s.as_bytes();
    let mut depth = 1usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'[' {
            if i + 2 < bytes.len() && bytes[i + 1] == b'\\' {
                if let Some(esc_ch) = s[i + 2..].chars().next() {
                    let after = i + 2 + esc_ch.len_utf8();
                    if after < bytes.len() && bytes[after] == b']' {
                        i = after + 1;
                        continue;
                    }
                }
            }
            if let Some(end) = s[i + 1..].find(']') {
                i += end + 2;
                continue;
            }
        }
        if bytes[i] == b'{' {
            depth += 1;
        } else if bytes[i] == b'}' {
            depth -= 1;
            if depth == 0 {
                return Some(i);
            }
        }
        i += 1;
    }
    None
}

/// Split an MSI `Filename` or `DefaultDir` target segment (`short|long`) into `(short, long)`.
pub fn parse_msi_filename(raw: &str) -> (String, String) {
    let target = raw.split(':').next().unwrap_or(raw);
    if let Some((short, long)) = target.split_once('|') {
        (short.to_string(), long.to_string())
    } else {
        (target.to_string(), target.to_string())
    }
}

/// Standard Windows Installer system folder property defaults.
fn standard_folder_path(id: &str) -> Option<&'static str> {
    match id {
        "TARGETDIR" | "WindowsVolume" => Some("C:"),
        "WindowsFolder" => Some("C:\\Windows"),
        "SystemFolder" | "System64Folder" => Some("C:\\Windows\\System32"),
        "System16Folder" => Some("C:\\Windows\\System"),
        "ProgramFilesFolder" | "ProgramFiles64Folder" => Some("C:\\Program Files"),
        "CommonFilesFolder" | "CommonFiles64Folder" => Some("C:\\Program Files\\Common Files"),
        "ProgramMenuFolder" => Some("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs"),
        "StartMenuFolder" => Some("C:\\ProgramData\\Microsoft\\Windows\\Start Menu"),
        "StartupFolder" => {
            Some("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\StartUp")
        }
        "DesktopFolder" => Some("C:\\Users\\Public\\Desktop"),
        "AppDataFolder" => Some("C:\\Users\\Default\\AppData\\Roaming"),
        "LocalAppDataFolder" => Some("C:\\Users\\Default\\AppData\\Local"),
        "CommonAppDataFolder" => Some("C:\\ProgramData"),
        "TempFolder" => Some("C:\\Windows\\Temp"),
        "FontsFolder" => Some("C:\\Windows\\Fonts"),
        "PersonalFolder" => Some("C:\\Users\\Default\\Documents"),
        "FavoritesFolder" => Some("C:\\Users\\Default\\Favorites"),
        "SendToFolder" => Some("C:\\Users\\Default\\AppData\\Roaming\\Microsoft\\Windows\\SendTo"),
        "TemplateFolder" => Some("C:\\ProgramData\\Microsoft\\Windows\\Templates"),
        "AdminToolsFolder" => {
            Some("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Administrative Tools")
        }
        _ => None,
    }
}

/// Resolved file row produced by joining `File`, `Component`, and `Directory`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiFileEntry {
    pub file_key: String,
    pub component: String,
    pub directory_id: String,
    pub short_name: String,
    pub long_name: String,
    pub target_path: String,
    pub file_size: i32,
    pub version: Option<String>,
    pub language: Option<String>,
    pub attributes: i32,
    pub sequence: i32,
}

/// Resolved shortcut row produced from the `Shortcut`, `Directory`, `Component`, and `File` tables.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiShortcutEntry {
    pub shortcut_key: String,
    pub directory_id: String,
    pub directory_path: String,
    pub short_name: String,
    pub long_name: String,
    pub lnk_path: String,
    pub component: String,
    pub target: String,
    pub arguments: Option<String>,
    pub description: Option<String>,
    pub hotkey: Option<i32>,
    pub icon: Option<String>,
    pub icon_index: Option<i32>,
    pub show_cmd: Option<i32>,
    pub working_dir: Option<String>,
}

/// Relational table inside an [`MsiDatabase`].
#[derive(Debug, Clone)]
pub struct MsiTable {
    pub name: String,
    pub columns: Vec<MsiColumnDef>,
    pub rows: Vec<Vec<MsiValue>>,
    pub temporary: bool,
}

impl MsiTable {
    pub fn new(name: impl Into<String>, columns: Vec<MsiColumnDef>) -> Self {
        Self {
            name: name.into(),
            columns,
            rows: Vec::new(),
            temporary: false,
        }
    }

    pub fn column_index(&self, name: &str) -> Option<usize> {
        self.columns.iter().position(|c| c.name == name)
    }

    pub fn primary_key_indices(&self) -> Vec<usize> {
        self.columns
            .iter()
            .enumerate()
            .filter_map(|(i, c)| if c.primary_key { Some(i) } else { None })
            .collect()
    }

    pub fn insert_row(&mut self, values: Vec<MsiValue>) -> MsiResult<()> {
        if values.len() != self.columns.len() {
            return Err(MsiError::InvalidParameter(format!(
                "table '{}' expects {} columns, got {}",
                self.name,
                self.columns.len(),
                values.len()
            )));
        }
        let mut coerced = Vec::with_capacity(self.columns.len());
        for (val, col) in values.iter().zip(&self.columns) {
            coerced.push(val.coerce_for_column(col)?);
        }

        let pk_indices = self.primary_key_indices();
        if !pk_indices.is_empty() {
            for existing in &self.rows {
                if pk_indices.iter().all(|&idx| existing[idx] == coerced[idx]) {
                    let key_desc: Vec<String> = pk_indices
                        .iter()
                        .map(|&idx| coerced[idx].to_display_string())
                        .collect();
                    return Err(MsiError::DuplicatePrimaryKey(format!(
                        "table '{}' key ({})",
                        self.name,
                        key_desc.join(", ")
                    )));
                }
            }
        }

        self.rows.push(coerced);
        Ok(())
    }
}

/// In-memory Windows Installer relational SQL database (`MSIHANDLE`).
#[derive(Debug, Clone, Default)]
pub struct MsiDatabase {
    tables: BTreeMap<String, MsiTable>,
}

impl MsiDatabase {
    /// Create an empty MSI database with no tables.
    pub fn new() -> Self {
        Self {
            tables: BTreeMap::new(),
        }
    }

    /// Create an MSI database pre-populated with standard Windows Installer tables:
    /// `Property`, `Feature`, `Component`, `File`, `Directory`, `Shortcut`,
    /// `Registry`, `Media`, `InstallExecuteSequence`, and `FeatureComponents`.
    pub fn with_standard_schema() -> Self {
        let mut db = Self::new();

        db.create_table(MsiTable::new(
            "Property",
            vec![
                MsiColumnDef::new("Property", MsiColumnType::String(Some(72))).primary_key(),
                MsiColumnDef::new("Value", MsiColumnType::String(None)).not_null(),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "Feature",
            vec![
                MsiColumnDef::new("Feature", MsiColumnType::String(Some(38))).primary_key(),
                MsiColumnDef::new("Feature_Parent", MsiColumnType::String(Some(38))),
                MsiColumnDef::new("Title", MsiColumnType::String(Some(64))).localizable(),
                MsiColumnDef::new("Description", MsiColumnType::String(Some(255))).localizable(),
                MsiColumnDef::new("Display", MsiColumnType::Short),
                MsiColumnDef::new("Level", MsiColumnType::Short).not_null(),
                MsiColumnDef::new("Directory_", MsiColumnType::String(Some(72))),
                MsiColumnDef::new("Attributes", MsiColumnType::Short).not_null(),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "Component",
            vec![
                MsiColumnDef::new("Component", MsiColumnType::String(Some(72))).primary_key(),
                MsiColumnDef::new("ComponentId", MsiColumnType::String(Some(38))),
                MsiColumnDef::new("Directory_", MsiColumnType::String(Some(72))).not_null(),
                MsiColumnDef::new("Attributes", MsiColumnType::Short).not_null(),
                MsiColumnDef::new("Condition", MsiColumnType::String(Some(255))),
                MsiColumnDef::new("KeyPath", MsiColumnType::String(Some(72))),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "File",
            vec![
                MsiColumnDef::new("File", MsiColumnType::String(Some(72))).primary_key(),
                MsiColumnDef::new("Component_", MsiColumnType::String(Some(72))).not_null(),
                MsiColumnDef::new("FileName", MsiColumnType::String(Some(255))).not_null(),
                MsiColumnDef::new("FileSize", MsiColumnType::Long).not_null(),
                MsiColumnDef::new("Version", MsiColumnType::String(Some(72))),
                MsiColumnDef::new("Language", MsiColumnType::String(Some(20))),
                MsiColumnDef::new("Attributes", MsiColumnType::Short),
                MsiColumnDef::new("Sequence", MsiColumnType::Short).not_null(),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "Directory",
            vec![
                MsiColumnDef::new("Directory", MsiColumnType::String(Some(72))).primary_key(),
                MsiColumnDef::new("Directory_Parent", MsiColumnType::String(Some(72))),
                MsiColumnDef::new("DefaultDir", MsiColumnType::String(Some(255))).not_null(),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "Registry",
            vec![
                MsiColumnDef::new("Registry", MsiColumnType::String(Some(72))).primary_key(),
                MsiColumnDef::new("Root", MsiColumnType::Short).not_null(),
                MsiColumnDef::new("Key", MsiColumnType::String(Some(255))).not_null(),
                MsiColumnDef::new("Name", MsiColumnType::String(Some(255))),
                MsiColumnDef::new("Value", MsiColumnType::String(None)),
                MsiColumnDef::new("Component_", MsiColumnType::String(Some(72))).not_null(),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "InstallExecuteSequence",
            vec![
                MsiColumnDef::new("Action", MsiColumnType::String(Some(72))).primary_key(),
                MsiColumnDef::new("Condition", MsiColumnType::String(Some(255))),
                MsiColumnDef::new("Sequence", MsiColumnType::Short),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "FeatureComponents",
            vec![
                MsiColumnDef::new("Feature_", MsiColumnType::String(Some(38))).primary_key(),
                MsiColumnDef::new("Component_", MsiColumnType::String(Some(72))).primary_key(),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "Shortcut",
            vec![
                MsiColumnDef::new("Shortcut", MsiColumnType::String(Some(72))).primary_key(),
                MsiColumnDef::new("Directory_", MsiColumnType::String(Some(72))).not_null(),
                MsiColumnDef::new("Name", MsiColumnType::String(Some(128)))
                    .not_null()
                    .localizable(),
                MsiColumnDef::new("Component_", MsiColumnType::String(Some(72))).not_null(),
                MsiColumnDef::new("Target", MsiColumnType::String(Some(72))).not_null(),
                MsiColumnDef::new("Arguments", MsiColumnType::String(Some(255))),
                MsiColumnDef::new("Description", MsiColumnType::String(Some(255))).localizable(),
                MsiColumnDef::new("Hotkey", MsiColumnType::Short),
                MsiColumnDef::new("Icon_", MsiColumnType::String(Some(72))),
                MsiColumnDef::new("IconIndex", MsiColumnType::Short),
                MsiColumnDef::new("ShowCmd", MsiColumnType::Short),
                MsiColumnDef::new("WkDir", MsiColumnType::String(Some(72))),
            ],
        ))
        .unwrap();

        db.create_table(MsiTable::new(
            "Media",
            vec![
                MsiColumnDef::new("DiskId", MsiColumnType::Short).primary_key(),
                MsiColumnDef::new("LastSequence", MsiColumnType::Short).not_null(),
                MsiColumnDef::new("DiskPrompt", MsiColumnType::String(Some(64))).localizable(),
                MsiColumnDef::new("Cabinet", MsiColumnType::String(Some(255))),
                MsiColumnDef::new("VolumeLabel", MsiColumnType::String(Some(32))),
                MsiColumnDef::new("Source", MsiColumnType::String(Some(72))),
            ],
        ))
        .unwrap();

        db
    }

    pub fn create_table(&mut self, table: MsiTable) -> MsiResult<()> {
        if self.tables.contains_key(&table.name) {
            return Err(MsiError::TableAlreadyExists(table.name));
        }
        self.tables.insert(table.name.clone(), table);
        Ok(())
    }

    pub fn drop_table(&mut self, name: &str) -> MsiResult<()> {
        self.tables
            .remove(name)
            .map(|_| ())
            .ok_or_else(|| MsiError::TableNotFound(name.to_string()))
    }

    pub fn get_table(&self, name: &str) -> Option<&MsiTable> {
        self.tables.get(name)
    }

    pub fn get_table_mut(&mut self, name: &str) -> Option<&mut MsiTable> {
        self.tables.get_mut(name)
    }

    pub fn table_names(&self) -> Vec<&str> {
        self.tables.keys().map(String::as_str).collect()
    }

    /// Look up a value in the standard `Property` table.
    pub fn get_property(&self, name: &str) -> Option<String> {
        let table = self.tables.get("Property")?;
        let key_idx = table.column_index("Property")?;
        let val_idx = table.column_index("Value")?;
        for row in &table.rows {
            if row[key_idx].as_str() == Some(name) {
                return Some(row[val_idx].to_display_string());
            }
        }
        None
    }

    /// Insert or update a value in the standard `Property` table.
    pub fn set_property(&mut self, name: &str, value: &str) -> MsiResult<()> {
        let table = self
            .tables
            .get_mut("Property")
            .ok_or_else(|| MsiError::TableNotFound("Property".to_string()))?;
        let key_idx = table
            .column_index("Property")
            .ok_or_else(|| MsiError::ColumnNotFound("Property".to_string()))?;
        let val_idx = table
            .column_index("Value")
            .ok_or_else(|| MsiError::ColumnNotFound("Value".to_string()))?;
        for row in &mut table.rows {
            if row[key_idx].as_str() == Some(name) {
                row[val_idx] = MsiValue::String(value.to_string());
                return Ok(());
            }
        }
        table.insert_row(vec![
            MsiValue::String(name.to_string()),
            MsiValue::String(value.to_string()),
        ])
    }

    /// Remove a property from the standard `Property` table. Returns `true` if a row was deleted.
    pub fn delete_property(&mut self, name: &str) -> MsiResult<bool> {
        let mut params = MsiRecord::new(1);
        params.set_string(1, name)?;
        let mut view = self.open_view("DELETE FROM `Property` WHERE `Property` = ?")?;
        let deleted = view.execute(self, Some(&params))?;
        Ok(deleted > 0)
    }

    /// Query all entries in the `Property` table via SQL, sorted by property name.
    pub fn list_properties(&self) -> MsiResult<BTreeMap<String, String>> {
        let rows = self.query_sql(
            "SELECT `Property`, `Value` FROM `Property` ORDER BY `Property` ASC",
            None,
        )?;
        let mut props = BTreeMap::new();
        for rec in rows {
            if let Some(key) = rec.get_string(1) {
                props.insert(key, rec.get_string(2).unwrap_or_default());
            }
        }
        Ok(props)
    }

    /// Expand an MSI Formatted string (`[Property]`, `[#File]`, `[!File]`, `[$Comp]`, `{...}`).
    pub fn format_string(&self, template: &str) -> String {
        let mut rec = MsiRecord::new(0);
        let _ = rec.set_string(0, template);
        rec.format_record(Some(self))
    }

    /// Resolve a `Directory` table entry to a Windows path by walking `Directory_Parent`,
    /// applying `Property` overrides (such as command-line `INSTALLDIR=...`) and standard
    /// Windows Installer system folder properties.
    pub fn resolve_directory(&self, dir_id: &str) -> Option<String> {
        let table = self.tables.get("Directory")?;
        let id_idx = table.column_index("Directory")?;
        let parent_idx = table.column_index("Directory_Parent")?;
        let def_idx = table.column_index("DefaultDir")?;

        let mut parts: Vec<String> = Vec::new();
        let mut visited: Vec<String> = Vec::new();
        let mut current = dir_id.to_string();

        while visited.len() < 64 {
            if visited.iter().any(|v| v == &current) {
                break;
            }
            visited.push(current.clone());

            let row = table
                .rows
                .iter()
                .find(|r| r[id_idx].as_str() == Some(current.as_str()))?;

            // Explicit Property override (e.g. INSTALLDIR=D:\Apps) terminates the parent walk.
            if let Some(prop_val) = self.get_property(&current) {
                let trimmed = prop_val.trim_end_matches('\\');
                if !trimmed.is_empty() {
                    parts.push(trimmed.to_string());
                    break;
                }
            }

            let parent_opt = row[parent_idx].as_str().filter(|p| !p.is_empty());

            // Standard Windows Installer folder properties (ProgramFilesFolder, DesktopFolder,
            // ProgramMenuFolder, SystemFolder, etc.) resolve directly when anchored at
            // TARGETDIR or root, matching CostFinalize.
            if current != "TARGETDIR"
                && matches!(parent_opt, None | Some("TARGETDIR"))
            {
                if let Some(std_path) = standard_folder_path(&current) {
                    parts.push(std_path.to_string());
                    break;
                }
            }

            let default_dir = row[def_idx].as_str().unwrap_or(".");
            let (_, long_name) = parse_msi_filename(default_dir);
            if long_name != "." && !long_name.is_empty() && long_name != "SourceDir" {
                parts.push(long_name);
            }

            match parent_opt {
                Some(parent) if parent != current => {
                    current = parent.to_string();
                }
                _ => {
                    if let Some(std_path) = standard_folder_path(&current) {
                        parts.push(std_path.to_string());
                    }
                    break;
                }
            }
        }

        parts.reverse();
        if parts.is_empty() {
            Some("C:\\".to_string())
        } else {
            let joined = parts.join("\\");
            if joined.len() == 2 && joined.as_bytes()[1] == b':' {
                Some(format!("{joined}\\"))
            } else {
                Some(joined)
            }
        }
    }

    /// Query every row of the `Directory` table via SQL and resolve each directory ID
    /// to its full Windows path.
    pub fn resolve_all_directories(&self) -> MsiResult<BTreeMap<String, String>> {
        let rows = self.query_sql(
            "SELECT `Directory` FROM `Directory` ORDER BY `Directory` ASC",
            None,
        )?;
        let mut out = BTreeMap::new();
        for rec in rows {
            if let Some(dir_id) = rec.get_string(1) {
                if let Some(path) = self.resolve_directory(&dir_id) {
                    out.insert(dir_id, path);
                }
            }
        }
        Ok(out)
    }

    /// Resolve a `Component` primary key to its target directory path via SQL.
    pub fn resolve_component_directory(&self, component: &str) -> Option<String> {
        let mut params = MsiRecord::new(1);
        params.set_string(1, component).ok()?;
        let rows = self
            .query_sql(
                "SELECT `Directory_` FROM `Component` WHERE `Component` = ?",
                Some(&params),
            )
            .ok()?;
        let dir_id = rows.first()?.get_string(1)?;
        self.resolve_directory(&dir_id)
    }

    /// Resolve a `File` primary key to its full installed Windows path (`dir\long_name`).
    pub fn resolve_file_path(&self, file_key: &str) -> Option<String> {
        let (dir_path, _, long_name) = self.resolve_file_parts(file_key)?;
        Some(join_win_path(&dir_path, &long_name))
    }

    /// Resolve a `File` primary key to its short (8.3) installed Windows path (`dir\short_name`).
    pub fn resolve_file_short_path(&self, file_key: &str) -> Option<String> {
        let (dir_path, short_name, _) = self.resolve_file_parts(file_key)?;
        Some(join_win_path(&dir_path, &short_name))
    }

    fn resolve_file_parts(&self, file_key: &str) -> Option<(String, String, String)> {
        let mut params = MsiRecord::new(1);
        params.set_string(1, file_key).ok()?;
        let rows = self
            .query_sql(
                "SELECT File.FileName, Component.Directory_ FROM File, Component \
                 WHERE File.Component_ = Component.Component AND File.File = ?",
                Some(&params),
            )
            .ok()?;
        let rec = rows.first()?;
        let raw_name = rec.get_string(1)?;
        let dir_id = rec.get_string(2)?;
        let dir_path = self.resolve_directory(&dir_id)?;
        let (short_name, long_name) = parse_msi_filename(&raw_name);
        Some((dir_path, short_name, long_name))
    }

    /// Query all installable files by joining `File` and `Component` ordered by `Sequence`.
    pub fn query_files(&self) -> MsiResult<Vec<MsiFileEntry>> {
        let rows = self.query_sql(
            "SELECT File.File, File.Component_, File.FileName, File.FileSize, \
                    File.Version, File.Language, File.Attributes, File.Sequence, \
                    Component.Directory_ \
             FROM File, Component \
             WHERE File.Component_ = Component.Component \
             ORDER BY File.Sequence ASC",
            None,
        )?;
        Ok(self.hydrate_file_entries(rows))
    }

    /// Query all files belonging to a specific `Component` ordered by `Sequence`.
    pub fn query_files_for_component(&self, component: &str) -> MsiResult<Vec<MsiFileEntry>> {
        let mut params = MsiRecord::new(1);
        params.set_string(1, component)?;
        let rows = self.query_sql(
            "SELECT File.File, File.Component_, File.FileName, File.FileSize, \
                    File.Version, File.Language, File.Attributes, File.Sequence, \
                    Component.Directory_ \
             FROM File, Component \
             WHERE File.Component_ = Component.Component AND File.Component_ = ? \
             ORDER BY File.Sequence ASC",
            Some(&params),
        )?;
        Ok(self.hydrate_file_entries(rows))
    }

    /// Query all files belonging to a specific `Feature` via a 3-way join across
    /// `FeatureComponents`, `Component`, and `File`, ordered by `Sequence`.
    pub fn query_files_for_feature(&self, feature: &str) -> MsiResult<Vec<MsiFileEntry>> {
        let mut params = MsiRecord::new(1);
        params.set_string(1, feature)?;
        let rows = self.query_sql(
            "SELECT File.File, File.Component_, File.FileName, File.FileSize, \
                    File.Version, File.Language, File.Attributes, File.Sequence, \
                    Component.Directory_ \
             FROM FeatureComponents, Component, File \
             WHERE FeatureComponents.Component_ = Component.Component \
               AND File.Component_ = Component.Component \
               AND FeatureComponents.Feature_ = ? \
             ORDER BY File.Sequence ASC",
            Some(&params),
        )?;
        Ok(self.hydrate_file_entries(rows))
    }

    fn hydrate_file_entries(&self, rows: Vec<MsiRecord>) -> Vec<MsiFileEntry> {
        let mut out = Vec::with_capacity(rows.len());
        for rec in rows {
            let file_key = rec.get_string(1).unwrap_or_default();
            let component = rec.get_string(2).unwrap_or_default();
            let raw_name = rec.get_string(3).unwrap_or_default();
            let file_size = rec.get_integer(4).unwrap_or(0);
            let version = rec.get_string(5);
            let language = rec.get_string(6);
            let attributes = rec.get_integer(7).unwrap_or(0);
            let sequence = rec.get_integer(8).unwrap_or(0);
            let directory_id = rec.get_string(9).unwrap_or_default();

            let (short_name, long_name) = parse_msi_filename(&raw_name);
            let dir_path = self
                .resolve_directory(&directory_id)
                .unwrap_or_else(|| "C:\\".to_string());
            let target_path = join_win_path(&dir_path, &long_name);

            out.push(MsiFileEntry {
                file_key,
                component,
                directory_id,
                short_name,
                long_name,
                target_path,
                file_size,
                version,
                language,
                attributes,
                sequence,
            });
        }
        out
    }

    /// Query all rows from the `Shortcut` table, resolving directories, `.lnk` paths,
    /// targets (`[#FileKey]`, formatted paths, or advertised feature keypaths), arguments,
    /// descriptions, and working directories.
    pub fn query_shortcuts(&self) -> MsiResult<Vec<MsiShortcutEntry>> {
        let rows = self.query_sql(
            "SELECT `Shortcut`, `Directory_`, `Name`, `Component_`, `Target`, \
                    `Arguments`, `Description`, `Hotkey`, `Icon_`, `IconIndex`, \
                    `ShowCmd`, `WkDir` \
             FROM `Shortcut` \
             ORDER BY `Shortcut` ASC",
            None,
        )?;
        Ok(self.hydrate_shortcut_entries(rows))
    }

    /// Query all shortcuts belonging to a specific `Component`.
    pub fn query_shortcuts_for_component(
        &self,
        component: &str,
    ) -> MsiResult<Vec<MsiShortcutEntry>> {
        let mut params = MsiRecord::new(1);
        params.set_string(1, component)?;
        let rows = self.query_sql(
            "SELECT `Shortcut`, `Directory_`, `Name`, `Component_`, `Target`, \
                    `Arguments`, `Description`, `Hotkey`, `Icon_`, `IconIndex`, \
                    `ShowCmd`, `WkDir` \
             FROM `Shortcut` \
             WHERE `Component_` = ? \
             ORDER BY `Shortcut` ASC",
            Some(&params),
        )?;
        Ok(self.hydrate_shortcut_entries(rows))
    }

    fn hydrate_shortcut_entries(&self, rows: Vec<MsiRecord>) -> Vec<MsiShortcutEntry> {
        let mut out = Vec::with_capacity(rows.len());
        for rec in rows {
            let shortcut_key = rec.get_string(1).unwrap_or_default();
            let directory_id = rec.get_string(2).unwrap_or_default();
            let raw_name = rec.get_string(3).unwrap_or_default();
            let component = rec.get_string(4).unwrap_or_default();
            let raw_target = rec.get_string(5).unwrap_or_default();
            let arguments = rec.get_string(6).map(|a| self.format_string(&a));
            let description = rec.get_string(7).map(|d| self.format_string(&d));
            let hotkey = rec.get_integer(8);
            let icon = rec.get_string(9);
            let icon_index = rec.get_integer(10);
            let show_cmd = rec.get_integer(11);
            let raw_wkdir = rec.get_string(12);

            let (short_name, long_name) = parse_msi_filename(&raw_name);
            let directory_path = self
                .resolve_directory(&directory_id)
                .unwrap_or_else(|| "C:\\".to_string());
            let lnk_filename = if long_name.to_ascii_lowercase().ends_with(".lnk") {
                long_name.clone()
            } else {
                format!("{long_name}.lnk")
            };
            let lnk_path = join_win_path(&directory_path, &lnk_filename);

            let target = self.resolve_shortcut_target(&raw_target, &component);
            let working_dir = raw_wkdir.map(|wk| {
                self.resolve_directory(&wk)
                    .unwrap_or_else(|| self.format_string(&wk))
            });

            out.push(MsiShortcutEntry {
                shortcut_key,
                directory_id,
                directory_path,
                short_name,
                long_name,
                lnk_path,
                component,
                target,
                arguments,
                description,
                hotkey,
                icon,
                icon_index,
                show_cmd,
                working_dir,
            });
        }
        out
    }

    /// Resolve a `Shortcut.Target` value.
    ///
    /// In Windows Installer, non-advertised shortcuts use Formatted syntax (`[#FileKey]`,
    /// `[INSTALLDIR]app.exe`), while advertised shortcuts name a `Feature` and launch the
    /// `KeyPath` file of the shortcut's owning `Component`.
    fn resolve_shortcut_target(&self, raw_target: &str, component: &str) -> String {
        if raw_target.contains('[') {
            return self.format_string(raw_target);
        }
        // Check if `raw_target` matches a Feature name and resolve the Component's KeyPath.
        let mut fparams = MsiRecord::new(1);
        if fparams.set_string(1, raw_target).is_ok() {
            if let Ok(frows) = self.query_sql(
                "SELECT `Feature` FROM `Feature` WHERE `Feature` = ?",
                Some(&fparams),
            ) {
                if !frows.is_empty() {
                    let mut cparams = MsiRecord::new(1);
                    if cparams.set_string(1, component).is_ok() {
                        if let Ok(crows) = self.query_sql(
                            "SELECT `KeyPath` FROM `Component` WHERE `Component` = ?",
                            Some(&cparams),
                        ) {
                            if let Some(keypath) = crows.first().and_then(|r| r.get_string(1)) {
                                if let Some(path) = self.resolve_file_path(&keypath) {
                                    return path;
                                }
                            }
                        }
                    }
                }
            }
        }
        self.format_string(raw_target)
    }

    /// Execute a read-only `SELECT` SQL query without requiring mutable access to the database.
    pub fn query_sql(
        &self,
        sql: &str,
        params: Option<&MsiRecord>,
    ) -> MsiResult<Vec<MsiRecord>> {
        let tokens = tokenize(sql)?;
        let stmt = Parser::new(tokens).parse_statement()?;
        match stmt {
            SqlStatement::Select(sel) => {
                let mut param_cursor = 1usize;
                let (_, rows) = exec_select(self, &sel, params, &mut param_cursor)?;
                Ok(rows)
            }
            _ => Err(MsiError::InvalidParameter(
                "query_sql only accepts SELECT statements".to_string(),
            )),
        }
    }

    /// Equivalent to `MsiDatabaseOpenView`.
    pub fn open_view(&self, sql: &str) -> MsiResult<MsiView> {
        let tokens = tokenize(sql)?;
        let stmt = Parser::new(tokens).parse_statement()?;
        Ok(MsiView {
            stmt,
            columns: Vec::new(),
            results: Vec::new(),
            cursor: 0,
            executed: false,
        })
    }

    /// Convenience helper: open a view, execute it with optional parameters, and return all fetched rows.
    pub fn execute_sql(
        &mut self,
        sql: &str,
        params: Option<&MsiRecord>,
    ) -> MsiResult<Vec<MsiRecord>> {
        let mut view = self.open_view(sql)?;
        view.execute(self, params)?;
        Ok(view.fetch_all())
    }
}

fn join_win_path(dir: &str, name: &str) -> String {
    let trimmed = dir.trim_end_matches('\\');
    if trimmed.is_empty() {
        name.to_string()
    } else {
        format!("{trimmed}\\{name}")
    }
}

/// Prepared and executable SQL view (`MsiDatabaseOpenView` / `MsiViewExecute` / `MsiViewFetch`).
#[derive(Debug, Clone)]
pub struct MsiView {
    stmt: SqlStatement,
    columns: Vec<MsiColumnDef>,
    results: Vec<MsiRecord>,
    cursor: usize,
    executed: bool,
}

impl MsiView {
    /// Equivalent to `MsiViewExecute`. Returns the number of affected or selected rows.
    pub fn execute(
        &mut self,
        db: &mut MsiDatabase,
        params: Option<&MsiRecord>,
    ) -> MsiResult<usize> {
        self.results.clear();
        self.columns.clear();
        self.cursor = 0;

        let mut param_cursor = 1usize;
        let count = match &self.stmt {
            SqlStatement::Select(sel) => {
                let (cols, rows) = exec_select(db, sel, params, &mut param_cursor)?;
                self.columns = cols;
                let n = rows.len();
                self.results = rows;
                n
            }
            SqlStatement::Insert(ins) => exec_insert(db, ins, params, &mut param_cursor)?,
            SqlStatement::Update(upd) => exec_update(db, upd, params, &mut param_cursor)?,
            SqlStatement::Delete(del) => exec_delete(db, del, params, &mut param_cursor)?,
            SqlStatement::CreateTable(ct) => {
                let mut table = MsiTable::new(&ct.name, ct.columns.clone());
                table.temporary = ct.temporary;
                db.create_table(table)?;
                0
            }
            SqlStatement::AlterTable(alt) => exec_alter_table(db, alt)?,
            SqlStatement::DropTable(name) => {
                db.drop_table(name)?;
                0
            }
        };

        self.executed = true;
        Ok(count)
    }

    /// Equivalent to `MsiViewFetch`.
    pub fn fetch(&mut self) -> MsiResult<MsiRecord> {
        if !self.executed {
            return Err(MsiError::InvalidHandle);
        }
        if self.cursor >= self.results.len() {
            return Err(MsiError::NoMoreItems);
        }
        let rec = self.results[self.cursor].clone();
        self.cursor += 1;
        Ok(rec)
    }

    /// Drain all remaining rows from this view.
    pub fn fetch_all(&mut self) -> Vec<MsiRecord> {
        let mut out = Vec::new();
        while let Ok(rec) = self.fetch() {
            out.push(rec);
        }
        out
    }

    /// Equivalent to `MsiViewGetColumnInfo`.
    pub fn column_info(&self) -> &[MsiColumnDef] {
        &self.columns
    }

    /// Equivalent to `MsiViewClose`.
    pub fn close(&mut self) {
        self.results.clear();
        self.cursor = 0;
        self.executed = false;
    }
}

// ============================================================================
// SQL AST
// ============================================================================

#[derive(Debug, Clone)]
enum SqlStatement {
    Select(SelectStmt),
    Insert(InsertStmt),
    Update(UpdateStmt),
    Delete(DeleteStmt),
    CreateTable(CreateTableStmt),
    AlterTable(AlterTableStmt),
    DropTable(String),
}

#[derive(Debug, Clone)]
enum AlterAction {
    AddColumn(MsiColumnDef),
    Hold,
    Free,
}

#[derive(Debug, Clone)]
struct AlterTableStmt {
    name: String,
    action: AlterAction,
}

#[derive(Debug, Clone)]
enum SelectItem {
    Wildcard,
    TableWildcard(String),
    Column(ColumnRef),
}

#[derive(Debug, Clone)]
struct ColumnRef {
    table: Option<String>,
    column: String,
}

#[derive(Debug, Clone)]
struct OrderByItem {
    col: ColumnRef,
    descending: bool,
}

#[derive(Debug, Clone)]
struct SelectStmt {
    distinct: bool,
    items: Vec<SelectItem>,
    from: Vec<String>,
    where_clause: Option<Expr>,
    order_by: Vec<OrderByItem>,
}

#[derive(Debug, Clone)]
struct InsertStmt {
    table: String,
    columns: Vec<String>,
    values: Vec<ValueExpr>,
    temporary: bool,
}

#[derive(Debug, Clone)]
struct UpdateStmt {
    table: String,
    assignments: Vec<(String, ValueExpr)>,
    where_clause: Option<Expr>,
}

#[derive(Debug, Clone)]
struct DeleteStmt {
    table: String,
    where_clause: Option<Expr>,
}

#[derive(Debug, Clone)]
struct CreateTableStmt {
    name: String,
    columns: Vec<MsiColumnDef>,
    temporary: bool,
}

#[derive(Debug, Clone)]
enum ValueExpr {
    Literal(MsiValue),
    Placeholder,
    Column(ColumnRef),
}

#[derive(Debug, Clone)]
enum CompareOp {
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
}

#[derive(Debug, Clone)]
enum Expr {
    Compare {
        left: ValueExpr,
        op: CompareOp,
        right: ValueExpr,
    },
    IsNull {
        expr: ValueExpr,
        negated: bool,
    },
    And(Box<Expr>, Box<Expr>),
    Or(Box<Expr>, Box<Expr>),
    Not(Box<Expr>),
}

// ============================================================================
// Tokenizer
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    Ident(String),
    QuotedIdent(String),
    StringLit(String),
    IntLit(i32),
    Question,
    Star,
    Comma,
    Dot,
    LParen,
    RParen,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    Semicolon,
}

fn tokenize(sql: &str) -> MsiResult<Vec<Token>> {
    let mut tokens = Vec::new();
    let chars: Vec<char> = sql.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let c = chars[i];
        if c.is_whitespace() {
            i += 1;
            continue;
        }
        match c {
            '?' => {
                tokens.push(Token::Question);
                i += 1;
            }
            '*' => {
                tokens.push(Token::Star);
                i += 1;
            }
            ',' => {
                tokens.push(Token::Comma);
                i += 1;
            }
            '.' => {
                tokens.push(Token::Dot);
                i += 1;
            }
            '(' => {
                tokens.push(Token::LParen);
                i += 1;
            }
            ')' => {
                tokens.push(Token::RParen);
                i += 1;
            }
            ';' => {
                tokens.push(Token::Semicolon);
                i += 1;
            }
            '=' => {
                tokens.push(Token::Eq);
                i += 1;
            }
            '!' => {
                if i + 1 < chars.len() && chars[i + 1] == '=' {
                    tokens.push(Token::Ne);
                    i += 2;
                } else {
                    return Err(MsiError::SqlSyntax("unexpected '!'".to_string()));
                }
            }
            '<' => {
                if i + 1 < chars.len() && chars[i + 1] == '>' {
                    tokens.push(Token::Ne);
                    i += 2;
                } else if i + 1 < chars.len() && chars[i + 1] == '=' {
                    tokens.push(Token::Le);
                    i += 2;
                } else {
                    tokens.push(Token::Lt);
                    i += 1;
                }
            }
            '>' => {
                if i + 1 < chars.len() && chars[i + 1] == '=' {
                    tokens.push(Token::Ge);
                    i += 2;
                } else {
                    tokens.push(Token::Gt);
                    i += 1;
                }
            }
            '`' => {
                i += 1;
                let mut ident = String::new();
                while i < chars.len() && chars[i] != '`' {
                    ident.push(chars[i]);
                    i += 1;
                }
                if i >= chars.len() {
                    return Err(MsiError::SqlSyntax(
                        "unterminated backtick identifier".to_string(),
                    ));
                }
                i += 1;
                tokens.push(Token::QuotedIdent(ident));
            }
            '\'' => {
                i += 1;
                let mut s = String::new();
                let mut closed = false;
                while i < chars.len() {
                    if chars[i] == '\'' {
                        if i + 1 < chars.len() && chars[i + 1] == '\'' {
                            s.push('\'');
                            i += 2;
                        } else {
                            i += 1;
                            closed = true;
                            break;
                        }
                    } else {
                        s.push(chars[i]);
                        i += 1;
                    }
                }
                if !closed {
                    return Err(MsiError::SqlSyntax(
                        "unterminated string literal".to_string(),
                    ));
                }
                tokens.push(Token::StringLit(s));
            }
            '-' | '0'..='9' => {
                let start = i;
                if c == '-' {
                    i += 1;
                    if i >= chars.len() || !chars[i].is_ascii_digit() {
                        return Err(MsiError::SqlSyntax("unexpected '-'".to_string()));
                    }
                }
                while i < chars.len() && chars[i].is_ascii_digit() {
                    i += 1;
                }
                let text: String = chars[start..i].iter().collect();
                let val = text
                    .parse::<i32>()
                    .map_err(|_| MsiError::SqlSyntax(format!("invalid integer: {text}")))?;
                tokens.push(Token::IntLit(val));
            }
            c if c.is_ascii_alphabetic() || c == '_' => {
                let start = i;
                while i < chars.len() && (chars[i].is_ascii_alphanumeric() || chars[i] == '_') {
                    i += 1;
                }
                let text: String = chars[start..i].iter().collect();
                tokens.push(Token::Ident(text));
            }
            other => {
                return Err(MsiError::SqlSyntax(format!(
                    "unexpected character '{other}'"
                )));
            }
        }
    }
    Ok(tokens)
}

// ============================================================================
// Recursive-Descent Parser
// ============================================================================

struct Parser {
    tokens: Vec<Token>,
    pos: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, pos: 0 }
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.pos)
    }

    fn next(&mut self) -> Option<Token> {
        if self.pos < self.tokens.len() {
            let t = self.tokens[self.pos].clone();
            self.pos += 1;
            Some(t)
        } else {
            None
        }
    }

    fn eat_keyword(&mut self, kw: &str) -> bool {
        if let Some(Token::Ident(s)) = self.peek() {
            if s.eq_ignore_ascii_case(kw) {
                self.pos += 1;
                return true;
            }
        }
        false
    }

    fn expect_keyword(&mut self, kw: &str) -> MsiResult<()> {
        if self.eat_keyword(kw) {
            Ok(())
        } else {
            Err(MsiError::SqlSyntax(format!("expected keyword '{kw}'")))
        }
    }

    fn expect_ident(&mut self) -> MsiResult<String> {
        match self.next() {
            Some(Token::Ident(s)) | Some(Token::QuotedIdent(s)) => Ok(s),
            other => Err(MsiError::SqlSyntax(format!(
                "expected identifier, found {other:?}"
            ))),
        }
    }

    fn expect_token(&mut self, expected: Token) -> MsiResult<()> {
        match self.next() {
            Some(t) if t == expected => Ok(()),
            other => Err(MsiError::SqlSyntax(format!(
                "expected {expected:?}, found {other:?}"
            ))),
        }
    }

    fn parse_column_ref(&mut self) -> MsiResult<ColumnRef> {
        let first = self.expect_ident()?;
        if matches!(self.peek(), Some(Token::Dot)) {
            self.next();
            let col = self.expect_ident()?;
            Ok(ColumnRef {
                table: Some(first),
                column: col,
            })
        } else {
            Ok(ColumnRef {
                table: None,
                column: first,
            })
        }
    }

    fn parse_statement(&mut self) -> MsiResult<SqlStatement> {
        let stmt = if self.eat_keyword("SELECT") {
            SqlStatement::Select(self.parse_select()?)
        } else if self.eat_keyword("INSERT") {
            SqlStatement::Insert(self.parse_insert()?)
        } else if self.eat_keyword("UPDATE") {
            SqlStatement::Update(self.parse_update()?)
        } else if self.eat_keyword("DELETE") {
            SqlStatement::Delete(self.parse_delete()?)
        } else if self.eat_keyword("CREATE") {
            SqlStatement::CreateTable(self.parse_create_table()?)
        } else if self.eat_keyword("ALTER") {
            SqlStatement::AlterTable(self.parse_alter_table()?)
        } else if self.eat_keyword("DROP") {
            self.expect_keyword("TABLE")?;
            let name = self.expect_ident()?;
            SqlStatement::DropTable(name)
        } else {
            return Err(MsiError::SqlSyntax(format!(
                "unsupported SQL statement starting with {:?}",
                self.peek()
            )));
        };

        while matches!(self.peek(), Some(Token::Semicolon)) {
            self.next();
        }
        if self.pos < self.tokens.len() {
            return Err(MsiError::SqlSyntax(format!(
                "unexpected trailing token {:?}",
                self.peek()
            )));
        }
        Ok(stmt)
    }

    fn parse_select(&mut self) -> MsiResult<SelectStmt> {
        let distinct = self.eat_keyword("DISTINCT");
        let mut items = Vec::new();
        loop {
            if matches!(self.peek(), Some(Token::Star)) {
                self.next();
                items.push(SelectItem::Wildcard);
            } else {
                let first = self.expect_ident()?;
                if matches!(self.peek(), Some(Token::Dot)) {
                    self.next();
                    if matches!(self.peek(), Some(Token::Star)) {
                        self.next();
                        items.push(SelectItem::TableWildcard(first));
                    } else {
                        let col = self.expect_ident()?;
                        items.push(SelectItem::Column(ColumnRef {
                            table: Some(first),
                            column: col,
                        }));
                    }
                } else {
                    items.push(SelectItem::Column(ColumnRef {
                        table: None,
                        column: first,
                    }));
                }
            }
            if matches!(self.peek(), Some(Token::Comma)) {
                self.next();
            } else {
                break;
            }
        }

        self.expect_keyword("FROM")?;
        let mut from = Vec::new();
        let mut where_clause: Option<Expr> = None;
        from.push(self.expect_ident()?);
        loop {
            if matches!(self.peek(), Some(Token::Comma)) {
                self.next();
                from.push(self.expect_ident()?);
            } else if self.eat_keyword("INNER") {
                self.expect_keyword("JOIN")?;
                from.push(self.expect_ident()?);
                if self.eat_keyword("ON") {
                    let on_expr = self.parse_expr()?;
                    where_clause = Some(match where_clause {
                        Some(prev) => Expr::And(Box::new(prev), Box::new(on_expr)),
                        None => on_expr,
                    });
                }
            } else if self.eat_keyword("JOIN") {
                from.push(self.expect_ident()?);
                if self.eat_keyword("ON") {
                    let on_expr = self.parse_expr()?;
                    where_clause = Some(match where_clause {
                        Some(prev) => Expr::And(Box::new(prev), Box::new(on_expr)),
                        None => on_expr,
                    });
                }
            } else {
                break;
            }
        }

        if self.eat_keyword("WHERE") {
            let w = self.parse_expr()?;
            where_clause = Some(match where_clause {
                Some(prev) => Expr::And(Box::new(prev), Box::new(w)),
                None => w,
            });
        }

        let mut order_by = Vec::new();
        if self.eat_keyword("ORDER") {
            self.expect_keyword("BY")?;
            loop {
                let col = self.parse_column_ref()?;
                let descending = if self.eat_keyword("DESC") {
                    true
                } else {
                    self.eat_keyword("ASC");
                    false
                };
                order_by.push(OrderByItem { col, descending });
                if matches!(self.peek(), Some(Token::Comma)) {
                    self.next();
                } else {
                    break;
                }
            }
        }

        Ok(SelectStmt {
            distinct,
            items,
            from,
            where_clause,
            order_by,
        })
    }

    fn parse_insert(&mut self) -> MsiResult<InsertStmt> {
        self.expect_keyword("INTO")?;
        let table = self.expect_ident()?;
        let mut columns = Vec::new();
        if matches!(self.peek(), Some(Token::LParen)) {
            self.next();
            loop {
                columns.push(self.expect_ident()?);
                if matches!(self.peek(), Some(Token::Comma)) {
                    self.next();
                } else {
                    break;
                }
            }
            self.expect_token(Token::RParen)?;
        }

        self.expect_keyword("VALUES")?;
        self.expect_token(Token::LParen)?;
        let mut values = Vec::new();
        loop {
            values.push(self.parse_value_expr()?);
            if matches!(self.peek(), Some(Token::Comma)) {
                self.next();
            } else {
                break;
            }
        }
        self.expect_token(Token::RParen)?;
        let temporary = self.eat_keyword("TEMPORARY");

        Ok(InsertStmt {
            table,
            columns,
            values,
            temporary,
        })
    }

    fn parse_update(&mut self) -> MsiResult<UpdateStmt> {
        let table = self.expect_ident()?;
        self.expect_keyword("SET")?;
        let mut assignments = Vec::new();
        loop {
            let col = self.expect_ident()?;
            self.expect_token(Token::Eq)?;
            let val = self.parse_value_expr()?;
            assignments.push((col, val));
            if matches!(self.peek(), Some(Token::Comma)) {
                self.next();
            } else {
                break;
            }
        }
        let where_clause = if self.eat_keyword("WHERE") {
            Some(self.parse_expr()?)
        } else {
            None
        };
        Ok(UpdateStmt {
            table,
            assignments,
            where_clause,
        })
    }

    fn parse_delete(&mut self) -> MsiResult<DeleteStmt> {
        self.expect_keyword("FROM")?;
        let table = self.expect_ident()?;
        let where_clause = if self.eat_keyword("WHERE") {
            Some(self.parse_expr()?)
        } else {
            None
        };
        Ok(DeleteStmt {
            table,
            where_clause,
        })
    }

    fn parse_create_table(&mut self) -> MsiResult<CreateTableStmt> {
        self.expect_keyword("TABLE")?;
        let name = self.expect_ident()?;
        self.expect_token(Token::LParen)?;

        let mut columns = Vec::new();
        let mut pk_names: Vec<String> = Vec::new();

        loop {
            if self.eat_keyword("PRIMARY") {
                self.expect_keyword("KEY")?;
                loop {
                    pk_names.push(self.expect_ident()?);
                    if matches!(self.peek(), Some(Token::Comma)) {
                        self.next();
                    } else {
                        break;
                    }
                }
                break;
            }

            let col_name = self.expect_ident()?;
            let col_type = self.parse_column_type()?;
            let mut def = MsiColumnDef::new(&col_name, col_type);

            loop {
                if self.eat_keyword("NOT") {
                    self.expect_keyword("NULL")?;
                    def.nullable = false;
                } else if self.eat_keyword("LOCALIZABLE") {
                    def.localizable = true;
                } else if self.eat_keyword("TEMPORARY") {
                    def.temporary = true;
                } else {
                    break;
                }
            }
            columns.push(def);

            if matches!(self.peek(), Some(Token::Comma)) {
                self.next();
            } else if self.eat_keyword("PRIMARY") {
                self.expect_keyword("KEY")?;
                loop {
                    pk_names.push(self.expect_ident()?);
                    if matches!(self.peek(), Some(Token::Comma)) {
                        self.next();
                    } else {
                        break;
                    }
                }
                break;
            } else {
                break;
            }
        }

        self.expect_token(Token::RParen)?;
        let temporary = self.eat_keyword("HOLD");

        for pk in &pk_names {
            let col = columns
                .iter_mut()
                .find(|c| &c.name == pk)
                .ok_or_else(|| MsiError::ColumnNotFound(pk.clone()))?;
            col.primary_key = true;
            col.nullable = false;
        }

        Ok(CreateTableStmt {
            name,
            columns,
            temporary,
        })
    }

    fn parse_alter_table(&mut self) -> MsiResult<AlterTableStmt> {
        self.expect_keyword("TABLE")?;
        let name = self.expect_ident()?;
        if self.eat_keyword("ADD") {
            let col_name = self.expect_ident()?;
            let col_type = self.parse_column_type()?;
            let mut def = MsiColumnDef::new(&col_name, col_type);
            loop {
                if self.eat_keyword("NOT") {
                    self.expect_keyword("NULL")?;
                    def.nullable = false;
                } else if self.eat_keyword("LOCALIZABLE") {
                    def.localizable = true;
                } else if self.eat_keyword("TEMPORARY") {
                    def.temporary = true;
                } else {
                    break;
                }
            }
            Ok(AlterTableStmt {
                name,
                action: AlterAction::AddColumn(def),
            })
        } else if self.eat_keyword("HOLD") {
            Ok(AlterTableStmt {
                name,
                action: AlterAction::Hold,
            })
        } else if self.eat_keyword("FREE") {
            Ok(AlterTableStmt {
                name,
                action: AlterAction::Free,
            })
        } else {
            Err(MsiError::SqlSyntax(format!(
                "expected ADD, HOLD, or FREE in ALTER TABLE, found {:?}",
                self.peek()
            )))
        }
    }

    fn parse_column_type(&mut self) -> MsiResult<MsiColumnType> {
        let ty = self.expect_ident()?;
        let upper = ty.to_ascii_uppercase();
        match upper.as_str() {
            "SHORT" => Ok(MsiColumnType::Short),
            "LONG" | "INT" | "INTEGER" => Ok(MsiColumnType::Long),
            "LONGCHAR" => Ok(MsiColumnType::String(None)),
            "OBJECT" => Ok(MsiColumnType::Binary),
            "CHAR" | "CHARACTER" => {
                let mut len = None;
                if matches!(self.peek(), Some(Token::LParen)) {
                    self.next();
                    match self.next() {
                        Some(Token::IntLit(n)) if n >= 0 => {
                            len = if n == 0 { None } else { Some(n as usize) };
                        }
                        other => {
                            return Err(MsiError::SqlSyntax(format!(
                                "expected CHAR length, found {other:?}"
                            )));
                        }
                    }
                    self.expect_token(Token::RParen)?;
                }
                Ok(MsiColumnType::String(len))
            }
            _ => Err(MsiError::SqlSyntax(format!("unknown MSI column type '{ty}'"))),
        }
    }

    fn parse_value_expr(&mut self) -> MsiResult<ValueExpr> {
        match self.peek() {
            Some(Token::Question) => {
                self.next();
                Ok(ValueExpr::Placeholder)
            }
            Some(Token::IntLit(v)) => {
                let val = *v;
                self.next();
                Ok(ValueExpr::Literal(MsiValue::Integer(val)))
            }
            Some(Token::StringLit(s)) => {
                let val = s.clone();
                self.next();
                Ok(ValueExpr::Literal(MsiValue::String(val)))
            }
            Some(Token::Ident(s)) if s.eq_ignore_ascii_case("NULL") => {
                self.next();
                Ok(ValueExpr::Literal(MsiValue::Null))
            }
            Some(Token::Ident(_)) | Some(Token::QuotedIdent(_)) => {
                Ok(ValueExpr::Column(self.parse_column_ref()?))
            }
            other => Err(MsiError::SqlSyntax(format!(
                "expected value expression, found {other:?}"
            ))),
        }
    }

    fn parse_expr(&mut self) -> MsiResult<Expr> {
        self.parse_or()
    }

    fn parse_or(&mut self) -> MsiResult<Expr> {
        let mut left = self.parse_and()?;
        while self.eat_keyword("OR") {
            let right = self.parse_and()?;
            left = Expr::Or(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_and(&mut self) -> MsiResult<Expr> {
        let mut left = self.parse_not()?;
        while self.eat_keyword("AND") {
            let right = self.parse_not()?;
            left = Expr::And(Box::new(left), Box::new(right));
        }
        Ok(left)
    }

    fn parse_not(&mut self) -> MsiResult<Expr> {
        if self.eat_keyword("NOT") {
            let inner = self.parse_not()?;
            Ok(Expr::Not(Box::new(inner)))
        } else {
            self.parse_primary_expr()
        }
    }

    fn parse_primary_expr(&mut self) -> MsiResult<Expr> {
        if matches!(self.peek(), Some(Token::LParen)) {
            self.next();
            let inner = self.parse_expr()?;
            self.expect_token(Token::RParen)?;
            return Ok(inner);
        }

        let left = self.parse_value_expr()?;
        if self.eat_keyword("IS") {
            let negated = self.eat_keyword("NOT");
            self.expect_keyword("NULL")?;
            return Ok(Expr::IsNull {
                expr: left,
                negated,
            });
        }

        let op = match self.next() {
            Some(Token::Eq) => CompareOp::Eq,
            Some(Token::Ne) => CompareOp::Ne,
            Some(Token::Lt) => CompareOp::Lt,
            Some(Token::Le) => CompareOp::Le,
            Some(Token::Gt) => CompareOp::Gt,
            Some(Token::Ge) => CompareOp::Ge,
            other => {
                return Err(MsiError::SqlSyntax(format!(
                    "expected comparison operator, found {other:?}"
                )));
            }
        };
        let right = self.parse_value_expr()?;
        Ok(Expr::Compare { left, op, right })
    }
}

// ============================================================================
// Query Execution
// ============================================================================

struct RowContext<'a> {
    tables: &'a [(&'a str, &'a [MsiColumnDef])],
    values: Vec<MsiValue>,
}

impl<'a> RowContext<'a> {
    fn resolve_column(&self, col: &ColumnRef) -> MsiResult<&MsiValue> {
        let mut offset = 0usize;
        for &(tname, cols) in self.tables {
            if col.table.as_deref().is_none_or(|t| t == tname) {
                if let Some(pos) = cols.iter().position(|c| c.name == col.column) {
                    return Ok(&self.values[offset + pos]);
                }
            }
            offset += cols.len();
        }
        Err(MsiError::ColumnNotFound(col.column.clone()))
    }
}

fn bind_value_expr(
    expr: &ValueExpr,
    params: Option<&MsiRecord>,
    param_cursor: &mut usize,
) -> MsiResult<ValueExpr> {
    match expr {
        ValueExpr::Placeholder => {
            let rec = params.ok_or_else(|| {
                MsiError::InvalidParameter("SQL query contains '?' but no parameter record provided".to_string())
            })?;
            let val = rec
                .get_value(*param_cursor)
                .cloned()
                .ok_or_else(|| {
                    MsiError::InvalidParameter(format!(
                        "missing parameter for placeholder #{param_cursor}"
                    ))
                })?;
            *param_cursor += 1;
            Ok(ValueExpr::Literal(val))
        }
        other => Ok(other.clone()),
    }
}

fn bind_expr(
    expr: &Expr,
    params: Option<&MsiRecord>,
    param_cursor: &mut usize,
) -> MsiResult<Expr> {
    match expr {
        Expr::Compare { left, op, right } => Ok(Expr::Compare {
            left: bind_value_expr(left, params, param_cursor)?,
            op: op.clone(),
            right: bind_value_expr(right, params, param_cursor)?,
        }),
        Expr::IsNull { expr, negated } => Ok(Expr::IsNull {
            expr: bind_value_expr(expr, params, param_cursor)?,
            negated: *negated,
        }),
        Expr::And(a, b) => Ok(Expr::And(
            Box::new(bind_expr(a, params, param_cursor)?),
            Box::new(bind_expr(b, params, param_cursor)?),
        )),
        Expr::Or(a, b) => Ok(Expr::Or(
            Box::new(bind_expr(a, params, param_cursor)?),
            Box::new(bind_expr(b, params, param_cursor)?),
        )),
        Expr::Not(inner) => Ok(Expr::Not(Box::new(bind_expr(
            inner,
            params,
            param_cursor,
        )?))),
    }
}

fn eval_value(expr: &ValueExpr, ctx: &RowContext<'_>) -> MsiResult<MsiValue> {
    match expr {
        ValueExpr::Literal(v) => Ok(v.clone()),
        ValueExpr::Column(c) => Ok(ctx.resolve_column(c)?.clone()),
        ValueExpr::Placeholder => Err(MsiError::InvalidParameter(
            "unbound placeholder".to_string(),
        )),
    }
}

fn eval_expr(expr: &Expr, ctx: &RowContext<'_>) -> MsiResult<bool> {
    match expr {
        Expr::Compare { left, op, right } => {
            let lv = eval_value(left, ctx)?;
            let rv = eval_value(right, ctx)?;
            let Some(ord) = lv.sql_cmp(&rv) else {
                return Ok(false);
            };
            Ok(match op {
                CompareOp::Eq => ord == Ordering::Equal,
                CompareOp::Ne => ord != Ordering::Equal,
                CompareOp::Lt => ord == Ordering::Less,
                CompareOp::Le => ord != Ordering::Greater,
                CompareOp::Gt => ord == Ordering::Greater,
                CompareOp::Ge => ord != Ordering::Less,
            })
        }
        Expr::IsNull { expr, negated } => {
            let v = eval_value(expr, ctx)?;
            Ok(if *negated { !v.is_null() } else { v.is_null() })
        }
        Expr::And(a, b) => Ok(eval_expr(a, ctx)? && eval_expr(b, ctx)?),
        Expr::Or(a, b) => Ok(eval_expr(a, ctx)? || eval_expr(b, ctx)?),
        Expr::Not(inner) => Ok(!eval_expr(inner, ctx)?),
    }
}

/// Encode an `MsiColumnDef` into the Windows Installer `_Columns.Type` 16-bit bitmask.
fn encode_msi_column_type(col: &MsiColumnDef) -> i32 {
    let mut bits: i32 = match &col.col_type {
        MsiColumnType::Short => 0x0502,
        MsiColumnType::Long => 0x0504,
        MsiColumnType::String(len) => 0x0100 | (len.unwrap_or(0).min(255) as i32),
        MsiColumnType::Binary => 0x0900,
    };
    if col.nullable {
        bits |= 0x1000;
    }
    if col.localizable {
        bits |= 0x0200;
    }
    if col.primary_key {
        bits |= 0x2000;
    }
    bits
}

/// Build the virtual Windows Installer `_Tables` or `_Columns` system catalog table.
fn build_catalog_table(db: &MsiDatabase, name: &str) -> Option<MsiTable> {
    match name {
        "_Tables" => {
            let mut tbl = MsiTable::new(
                "_Tables",
                vec![MsiColumnDef::new("Name", MsiColumnType::String(Some(64))).primary_key()],
            );
            for tname in db.table_names() {
                let _ = tbl.insert_row(vec![MsiValue::String(tname.to_string())]);
            }
            Some(tbl)
        }
        "_Columns" => {
            let mut tbl = MsiTable::new(
                "_Columns",
                vec![
                    MsiColumnDef::new("Table", MsiColumnType::String(Some(64))).primary_key(),
                    MsiColumnDef::new("Number", MsiColumnType::Short).primary_key(),
                    MsiColumnDef::new("Name", MsiColumnType::String(Some(64))).not_null(),
                    MsiColumnDef::new("Type", MsiColumnType::Short).not_null(),
                ],
            );
            for tname in db.table_names() {
                if let Some(table) = db.get_table(tname) {
                    for (idx, col) in table.columns.iter().enumerate() {
                        let _ = tbl.insert_row(vec![
                            MsiValue::String(tname.to_string()),
                            MsiValue::Integer((idx + 1) as i32),
                            MsiValue::String(col.name.clone()),
                            MsiValue::Integer(encode_msi_column_type(col)),
                        ]);
                    }
                }
            }
            Some(tbl)
        }
        _ => None,
    }
}

fn exec_alter_table(db: &mut MsiDatabase, alt: &AlterTableStmt) -> MsiResult<usize> {
    let table = db
        .get_table_mut(&alt.name)
        .ok_or_else(|| MsiError::TableNotFound(alt.name.clone()))?;
    match &alt.action {
        AlterAction::AddColumn(col) => {
            if table.column_index(&col.name).is_some() {
                return Err(MsiError::ConstraintViolation(format!(
                    "column '{}' already exists in table '{}'",
                    col.name, table.name
                )));
            }
            if !col.nullable && !table.rows.is_empty() {
                return Err(MsiError::ConstraintViolation(format!(
                    "cannot add NOT NULL column '{}' to non-empty table '{}'",
                    col.name, table.name
                )));
            }
            table.columns.push(col.clone());
            for row in &mut table.rows {
                row.push(MsiValue::Null);
            }
            Ok(0)
        }
        AlterAction::Hold => {
            table.temporary = true;
            Ok(0)
        }
        AlterAction::Free => {
            table.temporary = false;
            Ok(0)
        }
    }
}

fn exec_select(
    db: &MsiDatabase,
    sel: &SelectStmt,
    params: Option<&MsiRecord>,
    param_cursor: &mut usize,
) -> MsiResult<(Vec<MsiColumnDef>, Vec<MsiRecord>)> {
    enum TableSource<'a> {
        Borrowed(&'a MsiTable),
        Virtual(MsiTable),
    }
    impl<'a> TableSource<'a> {
        fn as_table(&self) -> &MsiTable {
            match self {
                Self::Borrowed(t) => t,
                Self::Virtual(t) => t,
            }
        }
    }

    let mut source_holders: Vec<TableSource<'_>> = Vec::with_capacity(sel.from.len());
    for name in &sel.from {
        if let Some(t) = db.get_table(name) {
            source_holders.push(TableSource::Borrowed(t));
        } else if let Some(vt) = build_catalog_table(db, name) {
            source_holders.push(TableSource::Virtual(vt));
        } else {
            return Err(MsiError::TableNotFound(name.clone()));
        }
    }
    let source_tables: Vec<&MsiTable> = source_holders.iter().map(TableSource::as_table).collect();

    let table_meta: Vec<(&str, &[MsiColumnDef])> = source_tables
        .iter()
        .map(|t| (t.name.as_str(), t.columns.as_slice()))
        .collect();

    let bound_where = match &sel.where_clause {
        Some(w) => Some(bind_expr(w, params, param_cursor)?),
        None => None,
    };

    // Build cartesian product across FROM tables.
    let mut joined_rows: Vec<Vec<MsiValue>> = vec![Vec::new()];
    for table in &source_tables {
        let mut next_rows = Vec::with_capacity(joined_rows.len() * table.rows.len());
        for prefix in &joined_rows {
            for r in &table.rows {
                let mut combined = prefix.clone();
                combined.extend(r.iter().cloned());
                next_rows.push(combined);
            }
        }
        joined_rows = next_rows;
    }

    // Filter with WHERE.
    let mut matched: Vec<RowContext<'_>> = Vec::new();
    for values in joined_rows {
        let ctx = RowContext {
            tables: &table_meta,
            values,
        };
        let keep = match &bound_where {
            Some(expr) => eval_expr(expr, &ctx)?,
            None => true,
        };
        if keep {
            matched.push(ctx);
        }
    }

    // Sort with ORDER BY.
    if !sel.order_by.is_empty() {
        // Validate order-by columns upfront.
        for item in &sel.order_by {
            let mut found = false;
            for &(tname, cols) in &table_meta {
                if item.col.table.as_deref().is_none_or(|t| t == tname)
                    && cols.iter().any(|c| c.name == item.col.column)
                {
                    found = true;
                    break;
                }
            }
            if !found {
                return Err(MsiError::ColumnNotFound(item.col.column.clone()));
            }
        }
        matched.sort_by(|a, b| {
            for item in &sel.order_by {
                let va = a.resolve_column(&item.col).unwrap();
                let vb = b.resolve_column(&item.col).unwrap();
                let ord = va.cmp_order(vb);
                if ord != Ordering::Equal {
                    return if item.descending { ord.reverse() } else { ord };
                }
            }
            Ordering::Equal
        });
    }

    // Resolve projected columns.
    let mut out_cols: Vec<MsiColumnDef> = Vec::new();
    let mut projection: Vec<ColumnRef> = Vec::new();
    for item in &sel.items {
        match item {
            SelectItem::Wildcard => {
                for &(tname, cols) in &table_meta {
                    for c in cols {
                        out_cols.push(c.clone());
                        projection.push(ColumnRef {
                            table: Some(tname.to_string()),
                            column: c.name.clone(),
                        });
                    }
                }
            }
            SelectItem::TableWildcard(target_table) => {
                let mut found = false;
                for &(tname, cols) in &table_meta {
                    if tname == target_table {
                        found = true;
                        for c in cols {
                            out_cols.push(c.clone());
                            projection.push(ColumnRef {
                                table: Some(tname.to_string()),
                                column: c.name.clone(),
                            });
                        }
                    }
                }
                if !found {
                    return Err(MsiError::TableNotFound(target_table.clone()));
                }
            }
            SelectItem::Column(cref) => {
                let mut found = None;
                for &(tname, cols) in &table_meta {
                    if cref.table.as_deref().is_none_or(|t| t == tname) {
                        if let Some(c) = cols.iter().find(|c| c.name == cref.column) {
                            found = Some(c.clone());
                            break;
                        }
                    }
                }
                let def = found.ok_or_else(|| MsiError::ColumnNotFound(cref.column.clone()))?;
                out_cols.push(def);
                projection.push(cref.clone());
            }
        }
    }

    // Project into MsiRecords, applying DISTINCT if requested.
    let mut records: Vec<MsiRecord> = Vec::with_capacity(matched.len());
    for ctx in &matched {
        let mut vals = Vec::with_capacity(projection.len());
        for cref in &projection {
            vals.push(ctx.resolve_column(cref)?.clone());
        }
        let rec = MsiRecord::from_values(vals);
        if !sel.distinct || !records.contains(&rec) {
            records.push(rec);
        }
    }

    Ok((out_cols, records))
}

fn exec_insert(
    db: &mut MsiDatabase,
    ins: &InsertStmt,
    params: Option<&MsiRecord>,
    param_cursor: &mut usize,
) -> MsiResult<usize> {
    let mut bound_vals = Vec::with_capacity(ins.values.len());
    for v in &ins.values {
        match bind_value_expr(v, params, param_cursor)? {
            ValueExpr::Literal(val) => bound_vals.push(val),
            _ => {
                return Err(MsiError::SqlSyntax(
                    "INSERT VALUES must be literals or '?'".to_string(),
                ));
            }
        }
    }

    let table = db
        .get_table_mut(&ins.table)
        .ok_or_else(|| MsiError::TableNotFound(ins.table.clone()))?;

    let row = if ins.columns.is_empty() {
        bound_vals
    } else {
        if ins.columns.len() != bound_vals.len() {
            return Err(MsiError::SqlSyntax(format!(
                "INSERT column count ({}) != value count ({})",
                ins.columns.len(),
                bound_vals.len()
            )));
        }
        let mut full = vec![MsiValue::Null; table.columns.len()];
        for (col_name, val) in ins.columns.iter().zip(bound_vals) {
            let idx = table
                .column_index(col_name)
                .ok_or_else(|| MsiError::ColumnNotFound(col_name.clone()))?;
            full[idx] = val;
        }
        full
    };

    if ins.temporary {
        table.temporary = true;
    }
    table.insert_row(row)?;
    Ok(1)
}

fn exec_update(
    db: &mut MsiDatabase,
    upd: &UpdateStmt,
    params: Option<&MsiRecord>,
    param_cursor: &mut usize,
) -> MsiResult<usize> {
    let mut bound_assigns = Vec::with_capacity(upd.assignments.len());
    for (col, expr) in &upd.assignments {
        bound_assigns.push((col.clone(), bind_value_expr(expr, params, param_cursor)?));
    }
    let bound_where = match &upd.where_clause {
        Some(w) => Some(bind_expr(w, params, param_cursor)?),
        None => None,
    };

    let table = db
        .get_table_mut(&upd.table)
        .ok_or_else(|| MsiError::TableNotFound(upd.table.clone()))?;

    let mut assign_indices = Vec::with_capacity(bound_assigns.len());
    for (col_name, expr) in &bound_assigns {
        let idx = table
            .column_index(col_name)
            .ok_or_else(|| MsiError::ColumnNotFound(col_name.clone()))?;
        assign_indices.push((idx, expr.clone()));
    }

    let cols_snapshot = table.columns.clone();
    let pk_indices = table.primary_key_indices();
    let tname = table.name.clone();
    let table_meta = [(tname.as_str(), cols_snapshot.as_slice())];

    let mut next_rows = table.rows.clone();
    let mut updated = 0usize;
    for row in &mut next_rows {
        let ctx = RowContext {
            tables: &table_meta,
            values: row.clone(),
        };
        let matches = match &bound_where {
            Some(expr) => eval_expr(expr, &ctx)?,
            None => true,
        };
        if matches {
            for (idx, expr) in &assign_indices {
                let raw = eval_value(expr, &ctx)?;
                row[*idx] = raw.coerce_for_column(&cols_snapshot[*idx])?;
            }
            updated += 1;
        }
    }

    // Verify primary key uniqueness across all rows before committing the update.
    if !pk_indices.is_empty() && updated > 0 {
        for i in 0..next_rows.len() {
            for j in (i + 1)..next_rows.len() {
                if pk_indices.iter().all(|&idx| next_rows[i][idx] == next_rows[j][idx]) {
                    let key_desc: Vec<String> = pk_indices
                        .iter()
                        .map(|&idx| next_rows[j][idx].to_display_string())
                        .collect();
                    return Err(MsiError::DuplicatePrimaryKey(format!(
                        "table '{}' key ({})",
                        tname,
                        key_desc.join(", ")
                    )));
                }
            }
        }
    }

    table.rows = next_rows;
    Ok(updated)
}

fn exec_delete(
    db: &mut MsiDatabase,
    del: &DeleteStmt,
    params: Option<&MsiRecord>,
    param_cursor: &mut usize,
) -> MsiResult<usize> {
    let bound_where = match &del.where_clause {
        Some(w) => Some(bind_expr(w, params, param_cursor)?),
        None => None,
    };

    let table = db
        .get_table_mut(&del.table)
        .ok_or_else(|| MsiError::TableNotFound(del.table.clone()))?;

    let cols_snapshot = table.columns.clone();
    let tname = table.name.clone();
    let table_meta = [(tname.as_str(), cols_snapshot.as_slice())];

    let before = table.rows.len();
    let mut kept = Vec::with_capacity(before);
    for row in table.rows.drain(..) {
        let ctx = RowContext {
            tables: &table_meta,
            values: row.clone(),
        };
        let matches = match &bound_where {
            Some(expr) => eval_expr(expr, &ctx)?,
            None => true,
        };
        if !matches {
            kept.push(row);
        }
    }
    let deleted = before - kept.len();
    table.rows = kept;
    Ok(deleted)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_schema_and_crud_sql() {
        let mut db = MsiDatabase::with_standard_schema();
        assert!(db.get_table("Property").is_some());
        assert!(db.get_table("Feature").is_some());
        assert!(db.get_table("Component").is_some());
        assert!(db.get_table("File").is_some());
        assert!(db.get_table("Directory").is_some());
        assert!(db.get_table("Registry").is_some());
        assert!(db.get_table("InstallExecuteSequence").is_some());

        // INSERT with parameterized '?' placeholders.
        let mut params = MsiRecord::new(2);
        params.set_string(1, "ProductName").unwrap();
        params.set_string(2, "vibeOS SDK").unwrap();
        db.execute_sql(
            "INSERT INTO `Property` (`Property`, `Value`) VALUES (?, ?)",
            Some(&params),
        )
        .unwrap();

        db.execute_sql(
            "INSERT INTO Property (Property, Value) VALUES ('ProductVersion', '1.4.2')",
            None,
        )
        .unwrap();

        // SELECT with WHERE and ORDER BY.
        let rows = db
            .execute_sql(
                "SELECT `Property`, `Value` FROM `Property` ORDER BY `Property` ASC",
                None,
            )
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].get_string(1).as_deref(), Some("ProductName"));
        assert_eq!(rows[0].get_string(2).as_deref(), Some("vibeOS SDK"));
        assert_eq!(rows[1].get_string(1).as_deref(), Some("ProductVersion"));

        // UPDATE with '?' placeholders.
        let mut upd_params = MsiRecord::new(2);
        upd_params.set_string(1, "2.0.0").unwrap();
        upd_params.set_string(2, "ProductVersion").unwrap();
        let mut view = db
            .open_view("UPDATE `Property` SET `Value` = ? WHERE `Property` = ?")
            .unwrap();
        assert_eq!(view.execute(&mut db, Some(&upd_params)).unwrap(), 1);
        assert_eq!(db.get_property("ProductVersion").as_deref(), Some("2.0.0"));

        // DELETE with WHERE.
        let mut del_view = db
            .open_view("DELETE FROM `Property` WHERE `Property` = 'ProductName'")
            .unwrap();
        assert_eq!(del_view.execute(&mut db, None).unwrap(), 1);
        assert!(db.get_property("ProductName").is_none());
    }

    #[test]
    fn create_table_primary_key_and_join() {
        let mut db = MsiDatabase::with_standard_schema();
        db.execute_sql(
            "CREATE TABLE `CustomAction` (`Action` CHAR(72) NOT NULL, `Type` SHORT NOT NULL, `Source` CHAR(72), PRIMARY KEY `Action`)",
            None,
        )
        .unwrap();

        db.execute_sql(
            "INSERT INTO CustomAction (Action, Type, Source) VALUES ('RunHelper', 51, 'HelperExe')",
            None,
        )
        .unwrap();

        // Duplicate primary key must fail.
        let dup = db.execute_sql(
            "INSERT INTO CustomAction (Action, Type, Source) VALUES ('RunHelper', 51, 'Other')",
            None,
        );
        assert!(matches!(dup, Err(MsiError::DuplicatePrimaryKey(_))));

        // Multi-table join between File and Component.
        db.execute_sql(
            "INSERT INTO Component (Component, ComponentId, Directory_, Attributes, Condition, KeyPath) VALUES ('MainComp', '{11111111-1111-1111-1111-111111111111}', 'INSTALLDIR', 0, NULL, 'AppExe')",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) VALUES ('AppExe', 'MainComp', 'app.exe', 65536, '1.0.0.0', '1033', 512, 1)",
            None,
        )
        .unwrap();

        let joined = db
            .execute_sql(
                "SELECT File.FileName, Component.Directory_ FROM File, Component WHERE File.Component_ = Component.Component AND File.FileSize > 1024",
                None,
            )
            .unwrap();
        assert_eq!(joined.len(), 1);
        assert_eq!(joined[0].get_string(1).as_deref(), Some("app.exe"));
        assert_eq!(joined[0].get_string(2).as_deref(), Some("INSTALLDIR"));
    }

    #[test]
    fn directory_resolution_and_record_formatting() {
        let mut db = MsiDatabase::with_standard_schema();
        db.set_property("ProductName", "vibeApp").unwrap();
        db.execute_sql(
            "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('TARGETDIR', NULL, 'SourceDir')",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('ProgramFilesFolder', 'TARGETDIR', 'PFiles|Program Files')",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('INSTALLDIR', 'ProgramFilesFolder', 'VIBEAPP|vibeApp')",
            None,
        )
        .unwrap();

        assert_eq!(
            db.resolve_directory("INSTALLDIR").as_deref(),
            Some("C:\\Program Files\\vibeApp")
        );

        let mut rec = MsiRecord::new(2);
        rec.set_string(0, "Installing [ProductName] file [1] ([2] bytes)")
            .unwrap();
        rec.set_string(1, "app.exe").unwrap();
        rec.set_integer(2, 4096).unwrap();
        assert_eq!(
            rec.format_record(Some(&db)),
            "Installing vibeApp file app.exe (4096 bytes)"
        );
    }

    fn build_sample_installer_db() -> MsiDatabase {
        let mut db = MsiDatabase::with_standard_schema();
        db.set_property("ProductName", "Acme Studio").unwrap();
        db.set_property("ProductVersion", "3.2.1").unwrap();
        db.set_property("Manufacturer", "Acme Corp").unwrap();

        // Standard MSI Directory tree.
        for (id, parent, def) in [
            ("TARGETDIR", None, "SourceDir"),
            ("ProgramFilesFolder", Some("TARGETDIR"), "PFiles|Program Files"),
            ("INSTALLDIR", Some("ProgramFilesFolder"), "ACME~1|Acme Studio:src"),
            ("BinDir", Some("INSTALLDIR"), "bin"),
            ("ProgramMenuFolder", Some("TARGETDIR"), "Programs"),
            ("AppMenuDir", Some("ProgramMenuFolder"), "ACME~1|Acme Studio"),
            ("DesktopFolder", Some("TARGETDIR"), "Desktop"),
            ("SystemFolder", Some("TARGETDIR"), "System32"),
        ] {
            let mut rec = MsiRecord::new(3);
            rec.set_string(1, id).unwrap();
            if let Some(p) = parent {
                rec.set_string(2, p).unwrap();
            }
            rec.set_string(3, def).unwrap();
            db.execute_sql(
                "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES (?, ?, ?)",
                Some(&rec),
            )
            .unwrap();
        }

        // Features.
        db.execute_sql(
            "INSERT INTO Feature (Feature, Feature_Parent, Title, Description, Display, Level, Directory_, Attributes) \
             VALUES ('MainFeature', NULL, 'Main Application', 'Core binaries', 1, 1, 'INSTALLDIR', 0)",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO Feature (Feature, Feature_Parent, Title, Description, Display, Level, Directory_, Attributes) \
             VALUES ('DocsFeature', 'MainFeature', 'Documentation', 'User guide', 2, 1, 'INSTALLDIR', 0)",
            None,
        )
        .unwrap();

        // Components.
        db.execute_sql(
            "INSERT INTO Component (Component, ComponentId, Directory_, Attributes, Condition, KeyPath) \
             VALUES ('CoreBinComp', '{AAAAAAAA-1111-2222-3333-444444444444}', 'BinDir', 0, NULL, 'AcmeExe')",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO Component (Component, ComponentId, Directory_, Attributes, Condition, KeyPath) \
             VALUES ('DocsComp', '{BBBBBBBB-1111-2222-3333-444444444444}', 'INSTALLDIR', 0, NULL, 'ManualPdf')",
            None,
        )
        .unwrap();

        // FeatureComponents.
        db.execute_sql(
            "INSERT INTO FeatureComponents (Feature_, Component_) VALUES ('MainFeature', 'CoreBinComp')",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO FeatureComponents (Feature_, Component_) VALUES ('DocsFeature', 'DocsComp')",
            None,
        )
        .unwrap();

        // Files.
        db.execute_sql(
            "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) \
             VALUES ('AcmeExe', 'CoreBinComp', 'ACME~1.EXE|AcmeStudio.exe', 1048576, '3.2.1.0', '1033', 512, 2)",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) \
             VALUES ('CoreDll', 'CoreBinComp', 'acmecore.dll', 262144, '3.2.1.0', '1033', 512, 1)",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO File (File, Component_, FileName, FileSize, Version, Language, Attributes, Sequence) \
             VALUES ('ManualPdf', 'DocsComp', 'USERGU~1.PDF|User Guide.pdf', 524288, NULL, NULL, 512, 3)",
            None,
        )
        .unwrap();

        // Shortcuts: one non-advertised ([#FileKey]), one advertised (Feature -> Component KeyPath).
        db.execute_sql(
            "INSERT INTO Shortcut (Shortcut, Directory_, Name, Component_, Target, Arguments, Description, Hotkey, Icon_, IconIndex, ShowCmd, WkDir) \
             VALUES ('DesktopShortcut', 'DesktopFolder', 'ACME~1|Acme Studio', 'CoreBinComp', '[#AcmeExe]', '--mode [ProductVersion]', 'Launch [ProductName]', 0, 'AppIcon', 0, 1, 'BinDir')",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO Shortcut (Shortcut, Directory_, Name, Component_, Target, Arguments, Description, Hotkey, Icon_, IconIndex, ShowCmd, WkDir) \
             VALUES ('StartMenuShortcut', 'AppMenuDir', 'ACME~1.LNK|Acme Studio.lnk', 'CoreBinComp', 'MainFeature', NULL, 'Start Menu entry for [ProductName]', NULL, NULL, NULL, 1, 'INSTALLDIR')",
            None,
        )
        .unwrap();

        db
    }

    #[test]
    fn property_table_queries_and_deletion() {
        let mut db = build_sample_installer_db();
        let props = db.list_properties().unwrap();
        assert_eq!(props.len(), 3);
        assert_eq!(props.get("Manufacturer").map(String::as_str), Some("Acme Corp"));
        assert_eq!(props.get("ProductName").map(String::as_str), Some("Acme Studio"));
        assert_eq!(props.get("ProductVersion").map(String::as_str), Some("3.2.1"));

        assert!(db.delete_property("Manufacturer").unwrap());
        assert!(!db.delete_property("Manufacturer").unwrap());
        assert!(db.get_property("Manufacturer").is_none());
        assert_eq!(db.list_properties().unwrap().len(), 2);
    }

    #[test]
    fn directory_table_standard_folders_overrides_and_cycles() {
        let mut db = build_sample_installer_db();
        let all = db.resolve_all_directories().unwrap();
        assert_eq!(all.get("TARGETDIR").map(String::as_str), Some("C:\\"));
        assert_eq!(
            all.get("ProgramFilesFolder").map(String::as_str),
            Some("C:\\Program Files")
        );
        assert_eq!(
            all.get("INSTALLDIR").map(String::as_str),
            Some("C:\\Program Files\\Acme Studio")
        );
        assert_eq!(
            all.get("BinDir").map(String::as_str),
            Some("C:\\Program Files\\Acme Studio\\bin")
        );
        assert_eq!(
            all.get("DesktopFolder").map(String::as_str),
            Some("C:\\Users\\Public\\Desktop")
        );
        assert_eq!(
            all.get("AppMenuDir").map(String::as_str),
            Some("C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Acme Studio")
        );
        assert_eq!(
            all.get("SystemFolder").map(String::as_str),
            Some("C:\\Windows\\System32")
        );

        // Command-line property override for INSTALLDIR propagates to child directories.
        db.set_property("INSTALLDIR", "D:\\CustomApps\\Acme\\").unwrap();
        assert_eq!(
            db.resolve_directory("INSTALLDIR").as_deref(),
            Some("D:\\CustomApps\\Acme")
        );
        assert_eq!(
            db.resolve_directory("BinDir").as_deref(),
            Some("D:\\CustomApps\\Acme\\bin")
        );

        // Missing directory returns None.
        assert_eq!(db.resolve_directory("NoSuchDir"), None);

        // Cyclic Directory_Parent terminates cleanly.
        db.execute_sql(
            "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('CycleA', 'CycleB', 'a')",
            None,
        )
        .unwrap();
        db.execute_sql(
            "INSERT INTO Directory (Directory, Directory_Parent, DefaultDir) VALUES ('CycleB', 'CycleA', 'b')",
            None,
        )
        .unwrap();
        assert!(db.resolve_directory("CycleA").is_some());
    }

    #[test]
    fn file_table_queries_and_multi_table_joins() {
        let db = build_sample_installer_db();

        // All files ordered by Sequence.
        let files = db.query_files().unwrap();
        assert_eq!(files.len(), 3);
        assert_eq!(files[0].file_key, "CoreDll");
        assert_eq!(files[0].sequence, 1);
        assert_eq!(
            files[0].target_path,
            "C:\\Program Files\\Acme Studio\\bin\\acmecore.dll"
        );
        assert_eq!(files[1].file_key, "AcmeExe");
        assert_eq!(files[1].short_name, "ACME~1.EXE");
        assert_eq!(files[1].long_name, "AcmeStudio.exe");
        assert_eq!(
            files[1].target_path,
            "C:\\Program Files\\Acme Studio\\bin\\AcmeStudio.exe"
        );
        assert_eq!(files[2].file_key, "ManualPdf");
        assert_eq!(
            files[2].target_path,
            "C:\\Program Files\\Acme Studio\\User Guide.pdf"
        );

        // Filter by component and by feature.
        let comp_files = db.query_files_for_component("CoreBinComp").unwrap();
        assert_eq!(comp_files.len(), 2);
        let feat_files = db.query_files_for_feature("DocsFeature").unwrap();
        assert_eq!(feat_files.len(), 1);
        assert_eq!(feat_files[0].file_key, "ManualPdf");

        // Direct path resolution helpers.
        assert_eq!(
            db.resolve_file_path("AcmeExe").as_deref(),
            Some("C:\\Program Files\\Acme Studio\\bin\\AcmeStudio.exe")
        );
        assert_eq!(
            db.resolve_file_short_path("AcmeExe").as_deref(),
            Some("C:\\Program Files\\Acme Studio\\bin\\ACME~1.EXE")
        );

        // 3-table INNER JOIN ... ON ... INNER JOIN ... ON ... with Table.* projection.
        let rows = db
            .query_sql(
                "SELECT File.File, Directory.Directory FROM File \
                 INNER JOIN Component ON File.Component_ = Component.Component \
                 INNER JOIN Directory ON Component.Directory_ = Directory.Directory \
                 WHERE File.FileSize >= 500000 ORDER BY File.Sequence ASC",
                None,
            )
            .unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].get_string(1).as_deref(), Some("AcmeExe"));
        assert_eq!(rows[0].get_string(2).as_deref(), Some("BinDir"));
        assert_eq!(rows[1].get_string(1).as_deref(), Some("ManualPdf"));
        assert_eq!(rows[1].get_string(2).as_deref(), Some("INSTALLDIR"));

        let star_rows = db
            .query_sql(
                "SELECT File.* FROM File INNER JOIN Component ON File.Component_ = Component.Component WHERE Component.Component = 'DocsComp'",
                None,
            )
            .unwrap();
        assert_eq!(star_rows.len(), 1);
        assert_eq!(star_rows[0].field_count(), 8);
        assert_eq!(star_rows[0].get_string(1).as_deref(), Some("ManualPdf"));
    }

    #[test]
    fn shortcut_table_queries_and_target_resolution() {
        let db = build_sample_installer_db();
        let shortcuts = db.query_shortcuts().unwrap();
        assert_eq!(shortcuts.len(), 2);

        // Sorted by Shortcut key: DesktopShortcut, StartMenuShortcut.
        let desktop = &shortcuts[0];
        assert_eq!(desktop.shortcut_key, "DesktopShortcut");
        assert_eq!(desktop.directory_path, "C:\\Users\\Public\\Desktop");
        assert_eq!(desktop.short_name, "ACME~1");
        assert_eq!(desktop.long_name, "Acme Studio");
        assert_eq!(
            desktop.lnk_path,
            "C:\\Users\\Public\\Desktop\\Acme Studio.lnk"
        );
        assert_eq!(
            desktop.target,
            "C:\\Program Files\\Acme Studio\\bin\\AcmeStudio.exe"
        );
        assert_eq!(desktop.arguments.as_deref(), Some("--mode 3.2.1"));
        assert_eq!(desktop.description.as_deref(), Some("Launch Acme Studio"));
        assert_eq!(
            desktop.working_dir.as_deref(),
            Some("C:\\Program Files\\Acme Studio\\bin")
        );
        assert_eq!(desktop.show_cmd, Some(1));

        // Advertised shortcut targets Feature -> resolves Component's KeyPath file.
        let start_menu = &shortcuts[1];
        assert_eq!(start_menu.shortcut_key, "StartMenuShortcut");
        assert_eq!(
            start_menu.lnk_path,
            "C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Acme Studio\\Acme Studio.lnk"
        );
        assert_eq!(
            start_menu.target,
            "C:\\Program Files\\Acme Studio\\bin\\AcmeStudio.exe"
        );
        assert_eq!(
            start_menu.working_dir.as_deref(),
            Some("C:\\Program Files\\Acme Studio")
        );

        assert_eq!(db.query_shortcuts_for_component("CoreBinComp").unwrap().len(), 2);
        assert_eq!(db.query_shortcuts_for_component("DocsComp").unwrap().len(), 0);
    }

    #[test]
    fn formatted_strings_catalog_tables_alter_and_update_pk() {
        let mut db = build_sample_installer_db();

        // Formatted string expansion: [#File], [!File], [$Comp], [Dir], escapes, {conditional}.
        assert_eq!(
            db.format_string("[#AcmeExe] / [!AcmeExe]"),
            "C:\\Program Files\\Acme Studio\\bin\\AcmeStudio.exe / C:\\Program Files\\Acme Studio\\bin\\ACME~1.EXE"
        );
        assert_eq!(
            db.format_string("[$CoreBinComp]"),
            "C:\\Program Files\\Acme Studio\\bin"
        );
        assert_eq!(
            db.format_string("[INSTALLDIR]readme.txt"),
            "C:\\Program Files\\Acme Studio\\readme.txt"
        );
        assert_eq!(
            db.format_string("[\\[]ProductName[\\]] = [ProductName]{ (missing: [NoSuchProp])}{ v[ProductVersion]}"),
            "[ProductName] = Acme Studio v3.2.1"
        );
        assert_eq!(db.format_string("a[~]b"), "a\0b");

        // Virtual _Tables and _Columns catalog queries.
        let tables = db
            .query_sql("SELECT Name FROM _Tables ORDER BY Name ASC", None)
            .unwrap();
        let table_names: Vec<String> = tables
            .iter()
            .filter_map(|r| r.get_string(1))
            .collect();
        assert!(table_names.contains(&"Shortcut".to_string()));
        assert!(table_names.contains(&"Property".to_string()));
        assert!(table_names.contains(&"File".to_string()));
        assert!(table_names.contains(&"Directory".to_string()));

        let cols = db
            .query_sql(
                "SELECT Number, Name, Type FROM _Columns WHERE Table = 'Shortcut' ORDER BY Number ASC",
                None,
            )
            .unwrap();
        assert_eq!(cols.len(), 12);
        assert_eq!(cols[0].get_integer(1), Some(1));
        assert_eq!(cols[0].get_string(2).as_deref(), Some("Shortcut"));

        // ALTER TABLE ADD column.
        db.execute_sql("ALTER TABLE `Property` ADD `Comment` CHAR(64)", None)
            .unwrap();
        let altered = db
            .query_sql(
                "SELECT Name FROM _Columns WHERE Table = 'Property' ORDER BY Number ASC",
                None,
            )
            .unwrap();
        assert_eq!(altered.len(), 3);
        assert_eq!(altered[2].get_string(1).as_deref(), Some("Comment"));

        // UPDATE violating primary key uniqueness must fail atomically.
        let err = db.execute_sql(
            "UPDATE `Property` SET `Property` = 'ProductName' WHERE `Property` = 'ProductVersion'",
            None,
        );
        assert!(matches!(err, Err(MsiError::DuplicatePrimaryKey(_))));
        assert_eq!(db.get_property("ProductVersion").as_deref(), Some("3.2.1"));
    }
}
