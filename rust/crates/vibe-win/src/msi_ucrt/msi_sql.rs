//! `msi.dll` Relational SQL Database Engine.
//!
//! Implements the Windows Installer SQL dialect (`SELECT`, `INSERT INTO`,
//! `UPDATE`, `DELETE FROM`, `CREATE TABLE`, `DROP TABLE`) with `WHERE`,
//! `ORDER BY`, `DISTINCT`, multi-table joins, `?` parameter placeholders,
//! 1-based `MsiRecord` field access, and the standard MSI schema tables
//! (`Property`, `Feature`, `Component`, `File`, `Directory`, `Registry`,
//! `InstallExecuteSequence`, `FeatureComponents`).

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
    /// using field 0 as template, and optionally `[PropertyName]` from `db`.
    pub fn format_record(&self, db: Option<&MsiDatabase>) -> String {
        let template = match self.get_string(0) {
            Some(t) => t,
            None => return String::new(),
        };
        let mut out = String::with_capacity(template.len());
        let bytes = template.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'[' {
                if let Some(end) = template[i + 1..].find(']') {
                    let key = &template[i + 1..i + 1 + end];
                    if let Ok(idx) = key.parse::<usize>() {
                        if let Some(s) = self.get_string(idx) {
                            out.push_str(&s);
                        }
                    } else if let Some(database) = db {
                        if let Some(prop) = database.get_property(key) {
                            out.push_str(&prop);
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
        out
    }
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
    /// `Property`, `Feature`, `Component`, `File`, `Directory`, `Registry`,
    /// `InstallExecuteSequence`, and `FeatureComponents`.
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

    /// Resolve a `Directory` table entry to a Windows path by walking `Directory_Parent`.
    pub fn resolve_directory(&self, dir_id: &str) -> Option<String> {
        let table = self.tables.get("Directory")?;
        let id_idx = table.column_index("Directory")?;
        let parent_idx = table.column_index("Directory_Parent")?;
        let def_idx = table.column_index("DefaultDir")?;

        let mut parts = Vec::new();
        let mut current = dir_id.to_string();
        let mut depth = 0;

        while depth < 64 {
            depth += 1;
            let row = table
                .rows
                .iter()
                .find(|r| r[id_idx].as_str() == Some(current.as_str()))?;
            let default_dir = row[def_idx].as_str().unwrap_or(".");
            // MSI DefaultDir syntax: `target:source`, each side can be `short|long`.
            let target_part = default_dir.split(':').next().unwrap_or(default_dir);
            let long_name = target_part.rsplit('|').next().unwrap_or(target_part);
            if long_name != "." && !long_name.is_empty() && long_name != "SourceDir" {
                parts.push(long_name.to_string());
            }
            match row[parent_idx].as_str() {
                Some(parent) if !parent.is_empty() && parent != current => {
                    current = parent.to_string();
                }
                _ => {
                    if let Some(root) = self.get_property(&current) {
                        parts.push(root.trim_end_matches('\\').to_string());
                    } else if current == "TARGETDIR" {
                        parts.push("C:".to_string());
                    } else if current == "ProgramFilesFolder" {
                        parts.push("C:\\Program Files".to_string());
                    } else if current == "SystemFolder" {
                        parts.push("C:\\Windows\\System32".to_string());
                    }
                    break;
                }
            }
        }

        parts.reverse();
        if parts.is_empty() {
            Some("C:\\".to_string())
        } else {
            Some(parts.join("\\"))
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
    DropTable(String),
}

#[derive(Debug, Clone)]
enum SelectItem {
    Wildcard,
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
                items.push(SelectItem::Column(self.parse_column_ref()?));
            }
            if matches!(self.peek(), Some(Token::Comma)) {
                self.next();
            } else {
                break;
            }
        }

        self.expect_keyword("FROM")?;
        let mut from = Vec::new();
        loop {
            from.push(self.expect_ident()?);
            if matches!(self.peek(), Some(Token::Comma)) {
                self.next();
            } else if self.eat_keyword("INNER") {
                self.expect_keyword("JOIN")?;
            } else if self.eat_keyword("JOIN") {
                // Allow bare JOIN followed by table name.
            } else {
                break;
            }
        }

        let mut where_clause = None;
        if self.eat_keyword("ON") {
            let on_expr = self.parse_expr()?;
            where_clause = Some(on_expr);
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

fn exec_select(
    db: &MsiDatabase,
    sel: &SelectStmt,
    params: Option<&MsiRecord>,
    param_cursor: &mut usize,
) -> MsiResult<(Vec<MsiColumnDef>, Vec<MsiRecord>)> {
    let mut source_tables: Vec<&MsiTable> = Vec::with_capacity(sel.from.len());
    for name in &sel.from {
        let t = db
            .get_table(name)
            .ok_or_else(|| MsiError::TableNotFound(name.clone()))?;
        source_tables.push(t);
    }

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
    let tname = table.name.clone();
    let table_meta = [(tname.as_str(), cols_snapshot.as_slice())];

    let mut updated = 0usize;
    for row in &mut table.rows {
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
}
