//! `msi.dll`, `msihnd.dll`, and `msiexec.exe` implementation.
//!
//! Covers Windows Installer database/package/product management, custom action
//! dispatching, progress UI callbacks, rollback journaling, and `msiexec.exe`
//! command-line parsing and execution.

use std::collections::BTreeMap;

// Standard Windows Installer return codes.
pub const ERROR_SUCCESS: u32 = 0;
pub const ERROR_INVALID_HANDLE: u32 = 6;
pub const ERROR_INVALID_PARAMETER: u32 = 87;
pub const ERROR_MORE_DATA: u32 = 234;
pub const ERROR_NO_MORE_ITEMS: u32 = 259;
pub const ERROR_INSTALL_USEREXIT: u32 = 1602;
pub const ERROR_INSTALL_FAILURE: u32 = 1603;
pub const ERROR_UNKNOWN_PRODUCT: u32 = 1605;
pub const ERROR_BAD_QUERY_SYNTAX: u32 = 1615;
pub const ERROR_FUNCTION_FAILED: u32 = 1627;
pub const ERROR_INVALID_COMMAND_LINE: u32 = 1639;
pub const ERROR_SUCCESS_REBOOT_REQUIRED: u32 = 3010;

// MsiOpenDatabaseW persistence modes.
pub const MSIDBOPEN_READONLY: u32 = 0;
pub const MSIDBOPEN_TRANSACT: u32 = 1;
pub const MSIDBOPEN_DIRECT: u32 = 2;
pub const MSIDBOPEN_CREATE: u32 = 3;
pub const MSIDBOPEN_CREATEDIRECT: u32 = 4;

/// Product installation state returned by `MsiQueryProductStateW`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum InstallState {
    NotUsed = -7,
    BadConfig = -6,
    Incomplete = -5,
    SourceAbsent = -4,
    MoreData = -3,
    InvalidArg = -2,
    Unknown = -1,
    Broken = 0,
    Advertised = 1,
    Absent = 2,
    Local = 3,
    Source = 4,
    Default = 5,
}

impl InstallState {
    pub fn as_i32(self) -> i32 {
        self as i32
    }
}

/// Handle kind tracked by `MsiState`.
#[derive(Debug, Clone, PartialEq, Eq)]
enum MsiHandleEntry {
    Database(MsiDatabase),
    Package(MsiPackage),
}

/// In-memory representation of an MSI database.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiDatabase {
    pub path: String,
    pub open_mode: u32,
    pub properties: BTreeMap<String, String>,
    pub tables: BTreeMap<String, Vec<BTreeMap<String, String>>>,
    pub dirty: bool,
}

impl MsiDatabase {
    pub fn new(path: impl Into<String>, open_mode: u32) -> Self {
        let path_str = path.into();
        let mut properties = BTreeMap::new();
        properties.insert("ProductName".to_string(), derive_product_name(&path_str));
        properties.insert("ProductVersion".to_string(), "1.0.0.0".to_string());
        properties.insert("Manufacturer".to_string(), "vibeOS Vendor".to_string());
        properties.insert("ProductCode".to_string(), derive_product_code(&path_str));
        Self {
            path: path_str,
            open_mode,
            properties,
            tables: BTreeMap::new(),
            dirty: false,
        }
    }
}

/// Active MSI package session opened via `MsiOpenPackageW`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiPackage {
    pub package_path: String,
    pub product_code: String,
    pub properties: BTreeMap<String, String>,
    pub ignore_machine_state: bool,
}

/// Installed or advertised product entry registered in `MsiState`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiProductRecord {
    pub product_code: String,
    pub product_name: String,
    pub product_version: String,
    pub manufacturer: String,
    pub package_path: String,
    pub state: InstallState,
    pub properties: BTreeMap<String, String>,
    pub requires_reboot: bool,
}

/// `msi.dll` state managing open handles, databases, and installed products.
#[derive(Debug, Clone)]
pub struct MsiState {
    next_handle: u32,
    handles: BTreeMap<u32, MsiHandleEntry>,
    databases: BTreeMap<String, MsiDatabase>,
    products: BTreeMap<String, MsiProductRecord>,
}

impl Default for MsiState {
    fn default() -> Self {
        Self::new()
    }
}

impl MsiState {
    pub fn new() -> Self {
        Self {
            next_handle: 0x100,
            handles: BTreeMap::new(),
            databases: BTreeMap::new(),
            products: BTreeMap::new(),
        }
    }

    fn alloc_handle(&mut self) -> u32 {
        let h = self.next_handle;
        self.next_handle = self.next_handle.wrapping_add(1).max(0x100);
        h
    }

    /// Pre-registers an MSI database in the virtual catalog so `MsiOpenDatabaseW`
    /// and `MsiOpenPackageW` load its custom properties and tables.
    pub fn register_database(&mut self, db: MsiDatabase) {
        let key = normalize_msi_path(&db.path);
        self.databases.insert(key, db);
    }

    /// Pre-registers an installed product record.
    pub fn register_product(&mut self, record: MsiProductRecord) {
        self.products.insert(record.product_code.clone(), record);
    }

    /// `MsiOpenDatabaseW`: opens an MSI database and returns a handle.
    pub fn msi_open_database_w(&mut self, database_path: &str, open_mode: u32) -> Result<u32, u32> {
        if database_path.trim().is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        if open_mode > MSIDBOPEN_CREATEDIRECT {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let key = normalize_msi_path(database_path);
        let db = if let Some(existing) = self.databases.get(&key) {
            let mut cloned = existing.clone();
            cloned.open_mode = open_mode;
            cloned
        } else {
            let fresh = MsiDatabase::new(database_path, open_mode);
            if open_mode == MSIDBOPEN_CREATE || open_mode == MSIDBOPEN_CREATEDIRECT {
                self.databases.insert(key, fresh.clone());
            }
            fresh
        };
        let handle = self.alloc_handle();
        self.handles.insert(handle, MsiHandleEntry::Database(db));
        Ok(handle)
    }

    /// `MsiOpenPackageW`: opens an MSI package session and returns a handle.
    pub fn msi_open_package_w(
        &mut self,
        package_path: &str,
        ignore_machine_state: bool,
    ) -> Result<u32, u32> {
        if package_path.trim().is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        let key = normalize_msi_path(package_path);
        let properties = if let Some(db) = self.databases.get(&key) {
            db.properties.clone()
        } else if let Some(prod) = self
            .products
            .values()
            .find(|p| normalize_msi_path(&p.package_path) == key || p.product_code.eq_ignore_ascii_case(package_path))
        {
            prod.properties.clone()
        } else {
            MsiDatabase::new(package_path, MSIDBOPEN_READONLY).properties
        };
        let product_code = properties
            .get("ProductCode")
            .cloned()
            .unwrap_or_else(|| derive_product_code(package_path));
        let pkg = MsiPackage {
            package_path: package_path.to_string(),
            product_code,
            properties,
            ignore_machine_state,
        };
        let handle = self.alloc_handle();
        self.handles.insert(handle, MsiHandleEntry::Package(pkg));
        Ok(handle)
    }

    /// `MsiInstallProductW`: installs, modifies, or removes a product based on command-line properties.
    pub fn msi_install_product_w(&mut self, package_path: &str, command_line: &str) -> u32 {
        if package_path.trim().is_empty() {
            return ERROR_INVALID_PARAMETER;
        }
        let overrides = parse_property_assignments(command_line);
        if overrides
            .get("SIMULATE_USEREXIT")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
        {
            return ERROR_INSTALL_USEREXIT;
        }
        if overrides
            .get("SIMULATE_FAILURE")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false)
        {
            return ERROR_INSTALL_FAILURE;
        }

        let key = normalize_msi_path(package_path);
        let mut props = if let Some(db) = self.databases.get(&key) {
            db.properties.clone()
        } else if let Some(existing) = self.products.get(package_path) {
            existing.properties.clone()
        } else {
            MsiDatabase::new(package_path, MSIDBOPEN_READONLY).properties
        };

        for (k, v) in overrides {
            props.insert(k, v);
        }

        let product_code = props
            .get("ProductCode")
            .cloned()
            .unwrap_or_else(|| derive_product_code(package_path));

        let removing = props
            .get("REMOVE")
            .map(|v| v.eq_ignore_ascii_case("ALL"))
            .unwrap_or(false);

        let reboot_needed = props
            .get("REBOOT")
            .map(|v| v.eq_ignore_ascii_case("Force"))
            .unwrap_or(false)
            || props
                .get("REBOOT_REQUIRED")
                .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
                .unwrap_or(false);

        if removing {
            if let Some(record) = self.products.get_mut(&product_code) {
                record.state = InstallState::Absent;
                record.requires_reboot = reboot_needed;
                return if reboot_needed {
                    ERROR_SUCCESS_REBOOT_REQUIRED
                } else {
                    ERROR_SUCCESS
                };
            }
            return ERROR_UNKNOWN_PRODUCT;
        }

        let product_name = props
            .get("ProductName")
            .cloned()
            .unwrap_or_else(|| derive_product_name(package_path));
        let product_version = props
            .get("ProductVersion")
            .cloned()
            .unwrap_or_else(|| "1.0.0.0".to_string());
        let manufacturer = props
            .get("Manufacturer")
            .cloned()
            .unwrap_or_else(|| "vibeOS Vendor".to_string());

        let record = MsiProductRecord {
            product_code: product_code.clone(),
            product_name,
            product_version,
            manufacturer,
            package_path: package_path.to_string(),
            state: InstallState::Default,
            properties: props,
            requires_reboot: reboot_needed,
        };
        self.products.insert(product_code, record);

        if reboot_needed {
            ERROR_SUCCESS_REBOOT_REQUIRED
        } else {
            ERROR_SUCCESS
        }
    }

    /// `MsiQueryProductStateW`: queries the install state of a product by ProductCode GUID.
    pub fn msi_query_product_state_w(&self, product_code: &str) -> InstallState {
        if product_code.trim().is_empty() {
            return InstallState::InvalidArg;
        }
        self.products
            .get(product_code)
            .map(|p| p.state)
            .unwrap_or(InstallState::Unknown)
    }

    /// `MsiGetPropertyW`: reads a named property from an open package or database handle.
    pub fn msi_get_property_w(&self, handle: u32, name: &str) -> Result<String, u32> {
        if name.is_empty() {
            return Err(ERROR_INVALID_PARAMETER);
        }
        match self.handles.get(&handle) {
            Some(MsiHandleEntry::Package(pkg)) => {
                Ok(pkg.properties.get(name).cloned().unwrap_or_default())
            }
            Some(MsiHandleEntry::Database(db)) => {
                Ok(db.properties.get(name).cloned().unwrap_or_default())
            }
            None => Err(ERROR_INVALID_HANDLE),
        }
    }

    /// `MsiSetPropertyW`: sets or clears a named property on an open package or database handle.
    pub fn msi_set_property_w(&mut self, handle: u32, name: &str, value: Option<&str>) -> u32 {
        if name.is_empty() {
            return ERROR_INVALID_PARAMETER;
        }
        match self.handles.get_mut(&handle) {
            Some(MsiHandleEntry::Package(pkg)) => {
                match value {
                    Some(v) if !v.is_empty() => {
                        pkg.properties.insert(name.to_string(), v.to_string());
                    }
                    _ => {
                        pkg.properties.remove(name);
                    }
                }
                ERROR_SUCCESS
            }
            Some(MsiHandleEntry::Database(db)) => {
                if db.open_mode == MSIDBOPEN_READONLY {
                    return ERROR_FUNCTION_FAILED;
                }
                match value {
                    Some(v) if !v.is_empty() => {
                        db.properties.insert(name.to_string(), v.to_string());
                    }
                    _ => {
                        db.properties.remove(name);
                    }
                }
                db.dirty = true;
                ERROR_SUCCESS
            }
            None => ERROR_INVALID_HANDLE,
        }
    }

    /// `MsiEnumProductsW`: enumerates installed or advertised products by 0-based index.
    pub fn msi_enum_products_w(&self, index: u32) -> Result<String, u32> {
        let active: Vec<&String> = self
            .products
            .iter()
            .filter(|(_, p)| {
                matches!(
                    p.state,
                    InstallState::Default | InstallState::Local | InstallState::Advertised
                )
            })
            .map(|(code, _)| code)
            .collect();
        active
            .get(index as usize)
            .map(|s| (*s).clone())
            .ok_or(ERROR_NO_MORE_ITEMS)
    }

    /// `MsiCloseHandle`: closes an open MSI handle.
    pub fn msi_close_handle(&mut self, handle: u32) -> u32 {
        if handle == 0 {
            return ERROR_SUCCESS;
        }
        match self.handles.remove(&handle) {
            Some(_) => ERROR_SUCCESS,
            None => ERROR_INVALID_HANDLE,
        }
    }

    /// Returns a product record by product code if present.
    pub fn get_product(&self, product_code: &str) -> Option<&MsiProductRecord> {
        self.products.get(product_code)
    }

    /// Returns count of currently open MSI handles.
    pub fn open_handle_count(&self) -> usize {
        self.handles.len()
    }
}

// ============================================================================
// msihnd.dll: Custom action dispatcher, progress UI callbacks, rollback journal
// ============================================================================

/// Windows Installer custom action execution type.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CustomActionType {
    DllEntry = 1,
    ExeBinary = 2,
    JScript = 5,
    VbScript = 6,
    PropertySet = 51,
    DirectorySet = 35,
    ErrorAbort = 19,
}

/// Custom action definition registered with `msihnd.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomActionEntry {
    pub name: String,
    pub action_type: CustomActionType,
    pub source: String,
    pub target: String,
    pub deferred: bool,
    pub ignore_return: bool,
}

/// Outcome of dispatching a custom action.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CustomActionOutcome {
    pub action_name: String,
    pub exit_code: u32,
    pub property_updates: Vec<(String, String)>,
    pub message: String,
}

/// Windows Installer UI progress message types (`INSTALLMESSAGE_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum InstallMessageKind {
    FatalExit = 0x0000_0000,
    Error = 0x0100_0000,
    Warning = 0x0200_0000,
    User = 0x0300_0000,
    Info = 0x0400_0000,
    ActionStart = 0x0800_0000,
    ActionData = 0x0900_0000,
    Progress = 0x0A00_0000,
    CommonData = 0x0B00_0000,
    Initialize = 0x0C00_0000,
    Terminate = 0x0D00_0000,
}

/// Progress UI level configured for the MSI handler.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProgressUiLevel {
    None,
    Basic,
    Reduced,
    Full,
}

/// Recorded UI progress event emitted by `msihnd.dll`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallProgressEvent {
    pub kind: InstallMessageKind,
    pub ticks_completed: u32,
    pub ticks_total: u32,
    pub text: String,
}

/// Reversible filesystem or registry operation logged in the rollback journal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RollbackOp {
    CreateFile { path: String },
    OverwriteFile { path: String, backup_path: String },
    WriteRegistry { key: String, value_name: String, previous_value: Option<String> },
    RegisterService { service_name: String },
}

/// Single entry in the `msihnd.dll` rollback script.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RollbackEntry {
    pub sequence: u64,
    pub op: RollbackOp,
    pub rolled_back: bool,
}

/// `msihnd.dll` handler state: custom actions, UI progress log, and rollback journal.
#[derive(Debug, Clone)]
pub struct MsiHandlerState {
    pub ui_level: ProgressUiLevel,
    custom_actions: BTreeMap<String, CustomActionEntry>,
    progress_log: Vec<InstallProgressEvent>,
    transaction_active: bool,
    next_rollback_seq: u64,
    rollback_journal: Vec<RollbackEntry>,
    rolled_back_history: Vec<RollbackOp>,
}

impl Default for MsiHandlerState {
    fn default() -> Self {
        Self::new()
    }
}

impl MsiHandlerState {
    pub fn new() -> Self {
        Self {
            ui_level: ProgressUiLevel::Basic,
            custom_actions: BTreeMap::new(),
            progress_log: Vec::new(),
            transaction_active: false,
            next_rollback_seq: 1,
            rollback_journal: Vec::new(),
            rolled_back_history: Vec::new(),
        }
    }

    pub fn set_ui_level(&mut self, level: ProgressUiLevel) {
        self.ui_level = level;
    }

    /// Registers a custom action definition for later dispatch.
    pub fn register_custom_action(&mut self, entry: CustomActionEntry) {
        self.custom_actions.insert(entry.name.clone(), entry);
    }

    /// Dispatches a registered custom action against an open MSI handle (optional).
    pub fn dispatch_custom_action(
        &mut self,
        action_name: &str,
        msi: Option<(&mut MsiState, u32)>,
    ) -> CustomActionOutcome {
        let Some(entry) = self.custom_actions.get(action_name).cloned() else {
            return CustomActionOutcome {
                action_name: action_name.to_string(),
                exit_code: ERROR_FUNCTION_FAILED,
                property_updates: Vec::new(),
                message: format!("Custom action '{}' not found", action_name),
            };
        };

        self.emit_progress(
            InstallMessageKind::ActionStart,
            0,
            100,
            format!("Executing custom action {}", entry.name),
        );

        let mut updates = Vec::new();
        let (exit_code, message) = match entry.action_type {
            CustomActionType::PropertySet | CustomActionType::DirectorySet => {
                if let Some((msi_state, handle)) = msi {
                    let rc = msi_state.msi_set_property_w(handle, &entry.source, Some(&entry.target));
                    if rc == ERROR_SUCCESS {
                        updates.push((entry.source.clone(), entry.target.clone()));
                    }
                    (rc, format!("Set {}={}", entry.source, entry.target))
                } else {
                    updates.push((entry.source.clone(), entry.target.clone()));
                    (ERROR_SUCCESS, format!("Set {}={}", entry.source, entry.target))
                }
            }
            CustomActionType::ErrorAbort => {
                let code = if entry.ignore_return {
                    ERROR_SUCCESS
                } else {
                    ERROR_INSTALL_FAILURE
                };
                (code, entry.target.clone())
            }
            CustomActionType::DllEntry
            | CustomActionType::ExeBinary
            | CustomActionType::JScript
            | CustomActionType::VbScript => (
                ERROR_SUCCESS,
                format!("Completed {} ({})", entry.name, entry.target),
            ),
        };

        self.emit_progress(
            InstallMessageKind::ActionData,
            100,
            100,
            message.clone(),
        );

        CustomActionOutcome {
            action_name: entry.name,
            exit_code,
            property_updates: updates,
            message,
        }
    }

    /// Emits a progress callback event to the internal UI sink.
    pub fn emit_progress(
        &mut self,
        kind: InstallMessageKind,
        ticks_completed: u32,
        ticks_total: u32,
        text: impl Into<String>,
    ) {
        self.progress_log.push(InstallProgressEvent {
            kind,
            ticks_completed,
            ticks_total,
            text: text.into(),
        });
    }

    pub fn progress_events(&self) -> &[InstallProgressEvent] {
        &self.progress_log
    }

    pub fn clear_progress_events(&mut self) {
        self.progress_log.clear();
    }

    /// Starts a rollback-tracked installation transaction.
    pub fn begin_transaction(&mut self) {
        self.transaction_active = true;
        self.rollback_journal.clear();
        self.emit_progress(InstallMessageKind::Initialize, 0, 100, "Transaction started");
    }

    /// Appends an undoable operation to the rollback journal.
    pub fn record_rollback_op(&mut self, op: RollbackOp) -> u64 {
        let seq = self.next_rollback_seq;
        self.next_rollback_seq += 1;
        self.rollback_journal.push(RollbackEntry {
            sequence: seq,
            op,
            rolled_back: false,
        });
        seq
    }

    /// Commits the active transaction and discards the rollback journal.
    pub fn commit_transaction(&mut self) -> usize {
        let count = self.rollback_journal.len();
        self.rollback_journal.clear();
        self.transaction_active = false;
        self.emit_progress(InstallMessageKind::Terminate, 100, 100, "Transaction committed");
        count
    }

    /// Executes rollback in strict LIFO (reverse) order, returning the undone operations.
    pub fn execute_rollback(&mut self) -> Vec<RollbackOp> {
        let mut undone = Vec::new();
        for entry in self.rollback_journal.iter_mut().rev() {
            if !entry.rolled_back {
                entry.rolled_back = true;
                undone.push(entry.op.clone());
                self.rolled_back_history.push(entry.op.clone());
            }
        }
        self.rollback_journal.clear();
        self.transaction_active = false;
        self.emit_progress(
            InstallMessageKind::Warning,
            0,
            100,
            format!("Rolled back {} operations", undone.len()),
        );
        undone
    }

    pub fn is_transaction_active(&self) -> bool {
        self.transaction_active
    }

    pub fn pending_rollback_count(&self) -> usize {
        self.rollback_journal.len()
    }

    pub fn rolled_back_history(&self) -> &[RollbackOp] {
        &self.rolled_back_history
    }
}

// ============================================================================
// msiexec.exe: Windows Installer CLI parser and executor
// ============================================================================

/// Primary operation selected via `msiexec.exe` flags.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiExecAction {
    Install,
    Uninstall,
    Administrative,
    Advertise,
    Repair,
    Patch,
}

/// UI mode selected via `/qn`, `/qb`, `/qr`, `/qf`, `/passive`, or `/quiet`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiExecUiMode {
    Full,
    Reduced,
    Basic,
    Passive,
    Quiet,
}

/// Restart behavior selected via `/norestart`, `/promptrestart`, or `/forcerestart`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MsiExecRestartMode {
    Default,
    NoRestart,
    PromptRestart,
    ForceRestart,
}

/// Parsed `msiexec.exe` command invocation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiExecCommand {
    pub action: MsiExecAction,
    pub target: String,
    pub ui_mode: MsiExecUiMode,
    pub restart_mode: MsiExecRestartMode,
    pub log_path: Option<String>,
    pub properties: BTreeMap<String, String>,
}

/// Result of running a parsed `msiexec.exe` command.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsiExecResult {
    pub exit_code: u32,
    pub stdout: String,
    pub stderr: String,
    pub reboot_required: bool,
}

/// Parses an `msiexec.exe` argument vector (excluding argv[0]).
pub fn parse_msiexec_args(args: &[&str]) -> Result<MsiExecCommand, u32> {
    let mut action: Option<MsiExecAction> = None;
    let mut target: Option<String> = None;
    let mut ui_mode = MsiExecUiMode::Full;
    let mut restart_mode = MsiExecRestartMode::Default;
    let mut log_path: Option<String> = None;
    let mut properties = BTreeMap::new();

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].trim();
        let lower = arg.to_ascii_lowercase();

        if lower == "/i" || lower == "-i" {
            action = Some(MsiExecAction::Install);
            i += 1;
            if i >= args.len() {
                return Err(ERROR_INVALID_COMMAND_LINE);
            }
            target = Some(strip_quotes(args[i]).to_string());
        } else if lower == "/x" || lower == "-x" {
            action = Some(MsiExecAction::Uninstall);
            i += 1;
            if i >= args.len() {
                return Err(ERROR_INVALID_COMMAND_LINE);
            }
            target = Some(strip_quotes(args[i]).to_string());
        } else if lower == "/a" || lower == "-a" {
            action = Some(MsiExecAction::Administrative);
            i += 1;
            if i >= args.len() {
                return Err(ERROR_INVALID_COMMAND_LINE);
            }
            target = Some(strip_quotes(args[i]).to_string());
        } else if lower.starts_with("/j") || lower.starts_with("-j") {
            action = Some(MsiExecAction::Advertise);
            i += 1;
            if i >= args.len() {
                return Err(ERROR_INVALID_COMMAND_LINE);
            }
            target = Some(strip_quotes(args[i]).to_string());
        } else if lower.starts_with("/f") || lower.starts_with("-f") {
            action = Some(MsiExecAction::Repair);
            i += 1;
            if i >= args.len() {
                return Err(ERROR_INVALID_COMMAND_LINE);
            }
            target = Some(strip_quotes(args[i]).to_string());
        } else if lower == "/p" || lower == "-p" {
            action = Some(MsiExecAction::Patch);
            i += 1;
            if i >= args.len() {
                return Err(ERROR_INVALID_COMMAND_LINE);
            }
            target = Some(strip_quotes(args[i]).to_string());
        } else if lower == "/qn" || lower == "-qn" || lower == "/quiet" || lower == "-quiet" {
            ui_mode = MsiExecUiMode::Quiet;
        } else if lower == "/passive" || lower == "-passive" {
            ui_mode = MsiExecUiMode::Passive;
        } else if lower == "/qb" || lower == "-qb" || lower == "/qb!" {
            ui_mode = MsiExecUiMode::Basic;
        } else if lower == "/qr" || lower == "-qr" {
            ui_mode = MsiExecUiMode::Reduced;
        } else if lower == "/qf" || lower == "-qf" {
            ui_mode = MsiExecUiMode::Full;
        } else if lower == "/norestart" || lower == "-norestart" {
            restart_mode = MsiExecRestartMode::NoRestart;
            properties.insert("REBOOT".to_string(), "ReallySuppress".to_string());
        } else if lower == "/promptrestart" || lower == "-promptrestart" {
            restart_mode = MsiExecRestartMode::PromptRestart;
        } else if lower == "/forcerestart" || lower == "-forcerestart" {
            restart_mode = MsiExecRestartMode::ForceRestart;
            properties.insert("REBOOT".to_string(), "Force".to_string());
        } else if lower.starts_with("/l") || lower.starts_with("-l") {
            i += 1;
            if i >= args.len() {
                return Err(ERROR_INVALID_COMMAND_LINE);
            }
            log_path = Some(strip_quotes(args[i]).to_string());
        } else if let Some((k, v)) = split_property_assignment(arg) {
            properties.insert(k, v);
        } else {
            return Err(ERROR_INVALID_COMMAND_LINE);
        }
        i += 1;
    }

    let action = action.ok_or(ERROR_INVALID_COMMAND_LINE)?;
    let target = target.ok_or(ERROR_INVALID_COMMAND_LINE)?;
    if target.is_empty() {
        return Err(ERROR_INVALID_COMMAND_LINE);
    }

    Ok(MsiExecCommand {
        action,
        target,
        ui_mode,
        restart_mode,
        log_path,
        properties,
    })
}

/// Executes an `msiexec.exe` invocation against `MsiState` and `MsiHandlerState`.
pub fn execute_msiexec(
    args: &[&str],
    msi: &mut MsiState,
    handler: &mut MsiHandlerState,
) -> MsiExecResult {
    let cmd = match parse_msiexec_args(args) {
        Ok(c) => c,
        Err(code) => {
            return MsiExecResult {
                exit_code: code,
                stdout: String::new(),
                stderr: format!("msiexec: invalid command line (error {})", code),
                reboot_required: false,
            };
        }
    };

    let ui_level = match cmd.ui_mode {
        MsiExecUiMode::Quiet => ProgressUiLevel::None,
        MsiExecUiMode::Passive | MsiExecUiMode::Basic => ProgressUiLevel::Basic,
        MsiExecUiMode::Reduced => ProgressUiLevel::Reduced,
        MsiExecUiMode::Full => ProgressUiLevel::Full,
    };
    handler.set_ui_level(ui_level);
    handler.begin_transaction();

    let mut effective_props = cmd.properties.clone();
    if cmd.action == MsiExecAction::Uninstall {
        effective_props.insert("REMOVE".to_string(), "ALL".to_string());
    }

    let mut cmdline_parts = Vec::with_capacity(effective_props.len());
    for (k, v) in &effective_props {
        if v.contains(' ') {
            cmdline_parts.push(format!("{}=\"{}\"", k, v));
        } else {
            cmdline_parts.push(format!("{}={}", k, v));
        }
    }
    let prop_cmdline = cmdline_parts.join(" ");

    handler.record_rollback_op(RollbackOp::CreateFile {
        path: cmd.target.clone(),
    });
    handler.emit_progress(
        InstallMessageKind::Progress,
        50,
        100,
        format!("Processing {:?}", cmd.action),
    );

    let mut exit_code = msi.msi_install_product_w(&cmd.target, &prop_cmdline);
    if exit_code == ERROR_SUCCESS && cmd.restart_mode == MsiExecRestartMode::ForceRestart {
        exit_code = ERROR_SUCCESS_REBOOT_REQUIRED;
    }

    let reboot_required = exit_code == ERROR_SUCCESS_REBOOT_REQUIRED;
    if exit_code == ERROR_SUCCESS || reboot_required {
        handler.commit_transaction();
        MsiExecResult {
            exit_code,
            stdout: format!(
                "msiexec: {:?} '{}' completed (code {})",
                cmd.action, cmd.target, exit_code
            ),
            stderr: String::new(),
            reboot_required,
        }
    } else {
        handler.execute_rollback();
        MsiExecResult {
            exit_code,
            stdout: String::new(),
            stderr: format!(
                "msiexec: {:?} '{}' failed with code {}",
                cmd.action, cmd.target, exit_code
            ),
            reboot_required: false,
        }
    }
}

fn normalize_msi_path(path: &str) -> String {
    path.trim().replace('/', "\\").to_ascii_lowercase()
}

fn strip_quotes(s: &str) -> &str {
    let trimmed = s.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    }
}

fn split_property_assignment(token: &str) -> Option<(String, String)> {
    let idx = token.find('=')?;
    let key = token[..idx].trim();
    if key.is_empty() {
        return None;
    }
    let val = strip_quotes(&token[idx + 1..]);
    Some((key.to_string(), val.to_string()))
}

/// Parses a Windows Installer property command line such as
/// `INSTALLDIR="C:\Program Files\App" ALLUSERS=1`.
pub fn parse_property_assignments(command_line: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_quotes = false;

    for ch in command_line.chars() {
        match ch {
            '"' => {
                in_quotes = !in_quotes;
                current.push(ch);
            }
            c if c.is_whitespace() && !in_quotes => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(ch),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }

    for token in tokens {
        if let Some((k, v)) = split_property_assignment(&token) {
            map.insert(k, v);
        }
    }
    map
}

fn derive_product_name(path: &str) -> String {
    let normalized = path.replace('/', "\\");
    let leaf = normalized.rsplit('\\').next().unwrap_or(path);
    leaf.strip_suffix(".msi")
        .or_else(|| leaf.strip_suffix(".MSI"))
        .unwrap_or(leaf)
        .to_string()
}

fn derive_product_code(path: &str) -> String {
    let normalized = normalize_msi_path(path);
    if normalized.starts_with('{') && normalized.ends_with('}') && normalized.len() == 38 {
        return path.trim().to_ascii_uppercase();
    }
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325;
    let mut h2: u64 = 0x1000_0000_01b3_55aa;
    for b in normalized.as_bytes() {
        h1 ^= *b as u64;
        h1 = h1.wrapping_mul(0x0100_0000_01b3);
        h2 = h2.rotate_left(7) ^ (*b as u64).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }
    format!(
        "{{{:08X}-{:04X}-{:04X}-{:04X}-{:012X}}}",
        (h1 >> 32) as u32,
        ((h1 >> 16) & 0xFFFF) as u16,
        (h1 & 0xFFFF) as u16,
        ((h2 >> 48) & 0xFFFF) as u16,
        h2 & 0xFFFF_FFFF_FFFF
    )
}
