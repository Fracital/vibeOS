//! Windows 10/11 API-Set Schema v6 resolver, Side-by-Side (SxS) Manifest and
//! Activation Context manager, and Native Module Linker (`LdrLoadDll`,
//! `LdrGetProcedureAddress`, `LdrUnloadDll`, `LdrResolveDelayLoadedAPI`).

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use super::apiset_schema_v6::{
    API_SET_SCHEMA_VERSION, schema_v6_host_exception, schema_v6_lookup, schema_v6_table,
};
use super::pe_ne_parser::{
    ExecutableImage, ImportLookup, MappedImage, NeImage, ParseError, PeFormat, PeImage,
    apply_relocations, map_image, parse_executable,
};
use super::tls_seh_runtime::{
    ExceptionContext, ExceptionDispatchResult, ExceptionRecord, FunctionEntryLookup, SehRuntime,
    TlsRuntime,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkError {
    Parse(ParseError),
    ModuleNotFound(String),
    SymbolNotFound { module: String, symbol: String },
    OrdinalNotFound { module: String, ordinal: u16 },
    ForwarderCycle(String),
    InvalidForwarder(String),
    InvalidHandle(u64),
    ContextNotFound(u32),
    InvalidCookie(u32),
    DelayImportNotFound { module: String, dll: String },
    UnsupportedExecutable(String),
}

impl fmt::Display for LinkError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Parse(e) => write!(f, "PE/NE parse error: {e}"),
            Self::ModuleNotFound(m) => write!(f, "module not found: {m}"),
            Self::SymbolNotFound { module, symbol } => {
                write!(f, "symbol '{symbol}' not found in '{module}'")
            }
            Self::OrdinalNotFound { module, ordinal } => {
                write!(f, "ordinal #{ordinal} not found in '{module}'")
            }
            Self::ForwarderCycle(chain) => write!(f, "forwarder cycle detected: {chain}"),
            Self::InvalidForwarder(s) => write!(f, "malformed forwarder string: '{s}'"),
            Self::InvalidHandle(h) => write!(f, "invalid module handle 0x{h:016X}"),
            Self::ContextNotFound(id) => write!(f, "activation context {id} not found"),
            Self::InvalidCookie(c) => write!(f, "invalid activation cookie {c}"),
            Self::DelayImportNotFound { module, dll } => {
                write!(f, "delay import '{dll}' not declared by '{module}'")
            }
            Self::UnsupportedExecutable(msg) => write!(f, "unsupported executable: {msg}"),
        }
    }
}

impl std::error::Error for LinkError {}

impl From<ParseError> for LinkError {
    fn from(value: ParseError) -> Self {
        Self::Parse(value)
    }
}

pub fn normalize_dll_name(name: &str) -> String {
    let lower = name.trim().to_ascii_lowercase();
    let base = lower
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(lower.as_str());
    if base.ends_with(".dll") || base.ends_with(".exe") || base.ends_with(".drv") || base.ends_with(".ocx") {
        base.to_string()
    } else {
        format!("{base}.dll")
    }
}

// ---------------------------------------------------------------------------
// Windows 10/11 API-Set Schema v6 Resolver
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct ApiSetResolver {
    exact_overrides: BTreeMap<String, String>,
    prefix_overrides: Vec<(String, String)>,
    host_exceptions: BTreeMap<(String, String), String>,
}

impl Default for ApiSetResolver {
    fn default() -> Self {
        Self::new()
    }
}

impl ApiSetResolver {
    pub fn new() -> Self {
        Self {
            exact_overrides: BTreeMap::new(),
            prefix_overrides: Vec::new(),
            host_exceptions: BTreeMap::new(),
        }
    }

    pub fn is_api_set(name: &str) -> bool {
        let lower = name.trim().to_ascii_lowercase();
        lower.starts_with("api-") || lower.starts_with("ext-")
    }

    /// Strips `.dll` and the Schema v6 trailing version contract (`-lX-Y-Z` or `-lX-Y`).
    pub fn strip_version_suffix(name: &str) -> String {
        let lower = name.trim().to_ascii_lowercase();
        let no_ext = lower.strip_suffix(".dll").unwrap_or(&lower);
        if let Some(idx) = no_ext.rfind("-l") {
            let suffix = &no_ext[idx + 2..];
            let valid_ver = !suffix.is_empty()
                && suffix
                    .bytes()
                    .all(|b| b.is_ascii_digit() || b == b'-');
            if valid_ver {
                return no_ext[..idx].to_string();
            }
        }
        no_ext.to_string()
    }

    pub fn register_override(&mut self, virtual_name: &str, host_dll: &str) {
        let key = Self::strip_version_suffix(virtual_name);
        self.exact_overrides
            .insert(key, normalize_dll_name(host_dll));
    }

    pub fn register_prefix_override(&mut self, prefix: &str, host_dll: &str) {
        self.prefix_overrides.push((
            prefix.trim().to_ascii_lowercase(),
            normalize_dll_name(host_dll),
        ));
    }

    /// Registers a Schema v6 host-specific exception (when `parent_dll` imports `virtual_name`).
    pub fn register_host_exception(
        &mut self,
        virtual_name: &str,
        parent_dll: &str,
        host_dll: &str,
    ) {
        self.host_exceptions.insert(
            (
                Self::strip_version_suffix(virtual_name),
                normalize_dll_name(parent_dll),
            ),
            normalize_dll_name(host_dll),
        );
    }

    pub fn resolve(&self, virtual_dll: &str) -> Option<String> {
        self.resolve_with_parent(virtual_dll, None)
    }

    pub fn schema_version(&self) -> u32 {
        API_SET_SCHEMA_VERSION
    }

    pub fn builtin_contract_count(&self) -> usize {
        schema_v6_table().len()
    }

    pub fn resolve_with_parent(
        &self,
        virtual_dll: &str,
        parent_dll: Option<&str>,
    ) -> Option<String> {
        if !Self::is_api_set(virtual_dll) {
            return None;
        }
        let stem = Self::strip_version_suffix(virtual_dll);

        if let Some(parent) = parent_dll {
            let p_norm = normalize_dll_name(parent);
            if let Some(host) = self.host_exceptions.get(&(stem.clone(), p_norm.clone())) {
                return Some(host.clone());
            }
            if let Some(host) = schema_v6_host_exception(&stem, &p_norm) {
                return Some(host.to_string());
            }
        }

        if let Some(host) = self.exact_overrides.get(&stem) {
            return Some(host.clone());
        }

        for (prefix, host) in &self.prefix_overrides {
            if stem.starts_with(prefix) {
                return Some(host.clone());
            }
        }

        schema_v6_lookup(&stem).map(str::to_string)
    }

    pub fn resolve_or_self(&self, dll: &str) -> String {
        self.resolve(dll).unwrap_or_else(|| normalize_dll_name(dll))
    }
}

// ---------------------------------------------------------------------------
// Side-by-Side (SxS) Manifest & Activation Context Manager
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AssemblyIdentity {
    pub name: String,
    pub version: String,
    pub processor_architecture: Option<String>,
    pub public_key_token: Option<String>,
    pub assembly_type: Option<String>,
    pub language: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DpiAwareness {
    Unaware,
    SystemAware,
    PerMonitor,
    PerMonitorV2,
    GdiScaled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecutionLevel {
    AsInvoker,
    HighestAvailable,
    RequireAdministrator,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SupportedOs {
    WindowsVista,
    Windows7,
    Windows8,
    Windows81,
    Windows10Or11,
    Unknown(String),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedManifest {
    pub identity: Option<AssemblyIdentity>,
    pub dependencies: Vec<AssemblyIdentity>,
    pub dpi_awareness: DpiAwareness,
    pub execution_level: ExecutionLevel,
    pub ui_access: bool,
    pub supported_os: Vec<SupportedOs>,
    pub long_path_aware: bool,
    pub utf8_code_page: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivationContext {
    pub id: u32,
    pub manifest: ParsedManifest,
    pub dll_redirections: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
pub struct ActCtxManager {
    next_id: u32,
    next_cookie: u32,
    contexts: BTreeMap<u32, ActivationContext>,
    active_stack: Vec<(u32, u32)>, // (cookie, ctx_id)
}

impl Default for ActCtxManager {
    fn default() -> Self {
        Self::new()
    }
}

impl ActCtxManager {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            next_cookie: 100,
            contexts: BTreeMap::new(),
            active_stack: Vec::new(),
        }
    }

    pub fn parse_manifest_xml(xml: &str) -> ParsedManifest {
        let xml = xml.strip_prefix('\u{FEFF}').unwrap_or(xml);
        let mut identity: Option<AssemblyIdentity> = None;
        let mut dependencies: Vec<AssemblyIdentity> = Vec::new();
        let mut dpi_awareness = DpiAwareness::Unaware;
        let mut execution_level = ExecutionLevel::AsInvoker;
        let mut ui_access = false;
        let mut supported_os = Vec::new();
        let mut long_path_aware = false;
        let mut utf8_code_page = false;

        let mut in_dependent_assembly = false;
        let mut idx = 0usize;
        let bytes = xml.as_bytes();

        while idx < bytes.len() {
            let Some(lt_rel) = xml[idx..].find('<') else {
                break;
            };
            let tag_start = idx + lt_rel;
            if xml[tag_start..].starts_with("<!--") {
                if let Some(end_rel) = xml[tag_start + 4..].find("-->") {
                    idx = tag_start + 4 + end_rel + 3;
                    continue;
                } else {
                    break;
                }
            }
            let Some(gt_rel) = xml[tag_start..].find('>') else {
                break;
            };
            let tag_end = tag_start + gt_rel;
            let raw_tag = xml[tag_start + 1..tag_end].trim();
            idx = tag_end + 1;

            if raw_tag.starts_with('?') || raw_tag.starts_with('!') {
                continue;
            }

            let is_closing = raw_tag.starts_with('/');
            let is_self_closing = raw_tag.ends_with('/');
            let inner = raw_tag
                .trim_start_matches('/')
                .trim_end_matches('/')
                .trim();

            let (full_name, attr_str) = match inner.find(|c: char| c.is_ascii_whitespace()) {
                Some(pos) => (&inner[..pos], &inner[pos..]),
                None => (inner, ""),
            };
            let local_name = full_name.rsplit(':').next().unwrap_or(full_name);

            if is_closing {
                if local_name.eq_ignore_ascii_case("dependentAssembly") {
                    in_dependent_assembly = false;
                }
                continue;
            }

            if local_name.eq_ignore_ascii_case("dependentAssembly") && !is_self_closing {
                in_dependent_assembly = true;
                continue;
            }

            if local_name.eq_ignore_ascii_case("assemblyIdentity") {
                let attrs = parse_xml_attributes(attr_str);
                let asm = AssemblyIdentity {
                    name: attrs.get("name").cloned().unwrap_or_default(),
                    version: attrs.get("version").cloned().unwrap_or_default(),
                    processor_architecture: attrs.get("processorarchitecture").cloned(),
                    public_key_token: attrs.get("publickeytoken").cloned(),
                    assembly_type: attrs.get("type").cloned(),
                    language: attrs.get("language").cloned(),
                };
                if in_dependent_assembly {
                    dependencies.push(asm);
                } else if identity.is_none() {
                    identity = Some(asm);
                }
                continue;
            }

            if local_name.eq_ignore_ascii_case("requestedExecutionLevel") {
                let attrs = parse_xml_attributes(attr_str);
                if let Some(level) = attrs.get("level") {
                    execution_level = match level.to_ascii_lowercase().as_str() {
                        "requireadministrator" => ExecutionLevel::RequireAdministrator,
                        "highestavailable" => ExecutionLevel::HighestAvailable,
                        _ => ExecutionLevel::AsInvoker,
                    };
                }
                if let Some(uia) = attrs.get("uiaccess") {
                    ui_access = uia.eq_ignore_ascii_case("true");
                }
                continue;
            }

            if local_name.eq_ignore_ascii_case("supportedOS") {
                let attrs = parse_xml_attributes(attr_str);
                if let Some(guid) = attrs.get("id") {
                    let g = guid.to_ascii_lowercase();
                    let os = match g.as_str() {
                        "{e2011457-1546-43c5-a5fe-008deee3d3f0}" => SupportedOs::WindowsVista,
                        "{35138b9a-5d96-4fbd-8e2d-a2440225f93a}" => SupportedOs::Windows7,
                        "{4a2f28e3-53b9-4441-ba9c-d69d4a4a6e38}" => SupportedOs::Windows8,
                        "{1f676c76-80e1-4239-95bb-83d0f6d0da78}" => SupportedOs::Windows81,
                        "{8e0f7a12-bfb3-4fe8-b9a5-48fd50a15a9a}" => SupportedOs::Windows10Or11,
                        _ => SupportedOs::Unknown(guid.clone()),
                    };
                    supported_os.push(os);
                }
                continue;
            }

            if !is_self_closing {
                let text = read_element_text(xml, idx);
                let trimmed = text.trim();
                if local_name.eq_ignore_ascii_case("dpiAwareness") {
                    // Comma-separated preference list; pick first recognized value.
                    for token in trimmed.split(',') {
                        match token.trim().to_ascii_lowercase().as_str() {
                            "permonitorv2" => {
                                dpi_awareness = DpiAwareness::PerMonitorV2;
                                break;
                            }
                            "permonitor" => {
                                dpi_awareness = DpiAwareness::PerMonitor;
                                break;
                            }
                            "system" => {
                                dpi_awareness = DpiAwareness::SystemAware;
                                break;
                            }
                            "unaware" => {
                                dpi_awareness = DpiAwareness::Unaware;
                                break;
                            }
                            _ => {}
                        }
                    }
                } else if local_name.eq_ignore_ascii_case("dpiAware")
                    && dpi_awareness == DpiAwareness::Unaware
                {
                    match trimmed.to_ascii_lowercase().as_str() {
                        "true/pm" => dpi_awareness = DpiAwareness::PerMonitor,
                        "true" => dpi_awareness = DpiAwareness::SystemAware,
                        "false" => dpi_awareness = DpiAwareness::Unaware,
                        _ => {}
                    }
                } else if local_name.eq_ignore_ascii_case("gdiScaling")
                    && trimmed.eq_ignore_ascii_case("true")
                    && dpi_awareness == DpiAwareness::Unaware
                {
                    dpi_awareness = DpiAwareness::GdiScaled;
                } else if local_name.eq_ignore_ascii_case("longPathAware") {
                    long_path_aware = trimmed.eq_ignore_ascii_case("true");
                } else if local_name.eq_ignore_ascii_case("activeCodePage") {
                    utf8_code_page = trimmed.eq_ignore_ascii_case("utf-8");
                }
            }
        }

        ParsedManifest {
            identity,
            dependencies,
            dpi_awareness,
            execution_level,
            ui_access,
            supported_os,
            long_path_aware,
            utf8_code_page,
        }
    }

    pub fn create_context(&mut self, xml: &str) -> u32 {
        let manifest = Self::parse_manifest_xml(xml);
        let mut dll_redirections = BTreeMap::new();
        for dep in &manifest.dependencies {
            if dep
                .name
                .eq_ignore_ascii_case("Microsoft.Windows.Common-Controls")
                && dep.version.starts_with("6.")
            {
                dll_redirections.insert(
                    "comctl32.dll".to_string(),
                    "comctl32_v6.dll".to_string(),
                );
            }
        }
        let id = self.next_id;
        self.next_id += 1;
        self.contexts.insert(
            id,
            ActivationContext {
                id,
                manifest,
                dll_redirections,
            },
        );
        id
    }

    pub fn get_context(&self, ctx_id: u32) -> Option<&ActivationContext> {
        self.contexts.get(&ctx_id)
    }

    pub fn activate(&mut self, ctx_id: u32) -> Result<u32, LinkError> {
        if !self.contexts.contains_key(&ctx_id) {
            return Err(LinkError::ContextNotFound(ctx_id));
        }
        let cookie = self.next_cookie;
        self.next_cookie += 1;
        self.active_stack.push((cookie, ctx_id));
        Ok(cookie)
    }

    pub fn deactivate(&mut self, cookie: u32) -> Result<(), LinkError> {
        match self.active_stack.last() {
            Some(&(top_cookie, _)) if top_cookie == cookie => {
                self.active_stack.pop();
                Ok(())
            }
            _ => Err(LinkError::InvalidCookie(cookie)),
        }
    }

    pub fn current_context(&self) -> Option<&ActivationContext> {
        let &(_, ctx_id) = self.active_stack.last()?;
        self.contexts.get(&ctx_id)
    }

    pub fn uses_comctl32_v6(&self) -> bool {
        self.current_context()
            .is_some_and(|ctx| ctx.dll_redirections.contains_key("comctl32.dll"))
    }

    pub fn resolve_sxs_dll(&self, dll_name: &str) -> Option<&str> {
        let norm = normalize_dll_name(dll_name);
        self.current_context()?
            .dll_redirections
            .get(&norm)
            .map(String::as_str)
    }
}

fn read_element_text(xml: &str, start: usize) -> &str {
    match xml[start..].find('<') {
        Some(rel) => &xml[start..start + rel],
        None => &xml[start..],
    }
}

fn parse_xml_attributes(input: &str) -> BTreeMap<String, String> {
    let mut map = BTreeMap::new();
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let name_start = i;
        while i < bytes.len() && bytes[i] != b'=' && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let key = input[name_start..i].to_ascii_lowercase();
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1; // skip '='
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let quote = bytes[i];
        if quote == b'"' || quote == b'\'' {
            i += 1;
            let val_start = i;
            while i < bytes.len() && bytes[i] != quote {
                i += 1;
            }
            let val = input[val_start..i].to_string();
            if i < bytes.len() {
                i += 1;
            }
            map.insert(key, val);
        }
    }
    map
}

// ---------------------------------------------------------------------------
// Native Module Linker (LdrLoadDll / LdrGetProcedureAddress / LdrUnloadDll /
// LdrResolveDelayLoadedAPI)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProcLookup<'a> {
    ByName(&'a str),
    ByOrdinal(u16),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DllMainReason {
    ProcessDetach = 0,
    ProcessAttach = 1,
    ThreadAttach = 2,
    ThreadDetach = 3,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DllMainEvent {
    pub module_name: String,
    pub handle: u64,
    pub reason: DllMainReason,
}

#[derive(Debug, Clone)]
pub struct HostExport {
    pub name: String,
    pub ordinal: Option<u16>,
    pub address: u64,
    pub forwarder: Option<String>,
}

#[derive(Debug, Clone)]
pub struct HostModule {
    pub name: String,
    pub handle: u64,
    pub exports_by_name: BTreeMap<String, HostExport>,
    pub exports_by_ordinal: BTreeMap<u16, HostExport>,
}

#[derive(Debug, Clone)]
pub struct MappedPeModule {
    pub pe: PeImage,
    pub mapped: MappedImage,
}

#[derive(Debug, Clone)]
pub enum LoadedModuleKind {
    Host(HostModule),
    Pe(Box<MappedPeModule>),
    Ne(Box<NeImage>),
}

#[derive(Debug, Clone)]
pub struct LoadedModule {
    pub handle: u64,
    pub name: String,
    pub ref_count: usize,
    pub dependencies: Vec<String>,
    pub actctx_id: Option<u32>,
    pub dll_main_attached: bool,
    pub kind: LoadedModuleKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DelayLoadNotify {
    StartProcessing,
    PreLoadLibrary,
    PreGetProcAddress,
    EndProcessing,
    Unloaded,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DelayLoadEvent {
    pub caller_module: String,
    pub target_dll: String,
    pub iat_rva: u32,
    pub notify: DelayLoadNotify,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedExport {
    pub final_module: String,
    pub final_symbol: Option<String>,
    pub final_ordinal: Option<u16>,
    pub address: u64,
    pub forwarder_chain: Vec<String>,
}

pub struct NativeModuleLinker {
    pub apiset: ApiSetResolver,
    pub actctx: ActCtxManager,
    pub tls: TlsRuntime,
    pub seh: SehRuntime,
    image_store: BTreeMap<String, Vec<u8>>,
    modules_by_name: BTreeMap<String, LoadedModule>,
    handle_to_name: BTreeMap<u64, String>,
    loading_stack: Vec<String>,
    dll_main_events: Vec<DllMainEvent>,
    delay_load_events: Vec<DelayLoadEvent>,
    next_host_handle: u64,
    next_pe32_base: u64,
    next_pe64_base: u64,
    next_ne_handle: u64,
}

impl Default for NativeModuleLinker {
    fn default() -> Self {
        Self::new()
    }
}

impl NativeModuleLinker {
    pub fn new() -> Self {
        Self {
            apiset: ApiSetResolver::new(),
            actctx: ActCtxManager::new(),
            tls: TlsRuntime::new(),
            seh: SehRuntime::new(),
            image_store: BTreeMap::new(),
            modules_by_name: BTreeMap::new(),
            handle_to_name: BTreeMap::new(),
            loading_stack: Vec::new(),
            dll_main_events: Vec::new(),
            delay_load_events: Vec::new(),
            next_host_handle: 0x7FF0_0000_0000,
            next_pe32_base: 0x1000_0000,
            next_pe64_base: 0x0000_0001_4000_0000,
            next_ne_handle: 0x0001_0000,
        }
    }

    /// Creates a `NativeModuleLinker` pre-populated with standard `vibe-win` host DLLs,
    /// forwarded exports (`KERNEL32.HeapAlloc -> NTDLL.RtlAllocateHeap`, etc.), and
    /// classic ordinal-to-name export tables (`ws2_32.dll`, `comctl32.dll`, `oleaut32.dll`).
    pub fn with_vibe_win_defaults() -> Self {
        let mut linker = Self::new();
        linker.register_default_vibe_win_dlls();
        linker
    }

    pub fn delay_load_log(&self) -> &[DelayLoadEvent] {
        &self.delay_load_events
    }

    pub fn register_image(&mut self, name: &str, bytes: Vec<u8>) {
        self.image_store.insert(normalize_dll_name(name), bytes);
    }

    pub fn register_host_dll(&mut self, name: &str) -> u64 {
        let norm = normalize_dll_name(name);
        if let Some(existing) = self.modules_by_name.get(&norm) {
            return existing.handle;
        }
        let handle = self.next_host_handle;
        self.next_host_handle += 0x0010_0000;
        let host = HostModule {
            name: norm.clone(),
            handle,
            exports_by_name: BTreeMap::new(),
            exports_by_ordinal: BTreeMap::new(),
        };
        let loaded = LoadedModule {
            handle,
            name: norm.clone(),
            ref_count: 1,
            dependencies: Vec::new(),
            actctx_id: None,
            dll_main_attached: true,
            kind: LoadedModuleKind::Host(host),
        };
        self.handle_to_name.insert(handle, norm.clone());
        self.modules_by_name.insert(norm, loaded);
        handle
    }

    pub fn has_host_export(&self, dll_name: &str, export_name: &str, ordinal: Option<u16>) -> bool {
        let norm = normalize_dll_name(dll_name);
        if let Some(LoadedModule {
            kind: LoadedModuleKind::Host(host),
            ..
        }) = self.modules_by_name.get(&norm)
        {
            if host
                .exports_by_name
                .contains_key(&export_name.to_ascii_lowercase())
            {
                return true;
            }
            if let Some(ord) = ordinal {
                if host.exports_by_ordinal.contains_key(&ord) {
                    return true;
                }
            }
        }
        false
    }

    pub fn register_host_export(
        &mut self,
        dll_name: &str,
        export_name: &str,
        ordinal: Option<u16>,
        address: u64,
    ) {
        self.register_host_symbol(dll_name, export_name, ordinal, address, None);
    }

    pub fn register_host_forwarder(
        &mut self,
        dll_name: &str,
        export_name: &str,
        ordinal: Option<u16>,
        forwarder_target: &str,
    ) {
        self.register_host_symbol(
            dll_name,
            export_name,
            ordinal,
            0,
            Some(forwarder_target.to_string()),
        );
    }

    fn register_host_symbol(
        &mut self,
        dll_name: &str,
        export_name: &str,
        ordinal: Option<u16>,
        address: u64,
        forwarder: Option<String>,
    ) {
        self.register_host_dll(dll_name);
        let norm = normalize_dll_name(dll_name);
        if let Some(LoadedModule {
            kind: LoadedModuleKind::Host(host),
            ..
        }) = self.modules_by_name.get_mut(&norm)
        {
            let sym = HostExport {
                name: export_name.to_string(),
                ordinal,
                address,
                forwarder,
            };
            host.exports_by_name
                .insert(export_name.to_ascii_lowercase(), sym.clone());
            if let Some(ord) = ordinal {
                host.exports_by_ordinal.insert(ord, sym);
            }
        }
    }

    pub fn get_module(&self, handle: u64) -> Option<&LoadedModule> {
        let name = self.handle_to_name.get(&handle)?;
        self.modules_by_name.get(name)
    }

    pub fn get_module_by_name(&self, name: &str) -> Option<&LoadedModule> {
        let resolved = self.resolve_module_name(name, None);
        self.modules_by_name.get(&resolved)
    }

    pub fn dll_main_log(&self) -> &[DllMainEvent] {
        &self.dll_main_events
    }

    fn resolve_module_name(&self, name: &str, parent: Option<&str>) -> String {
        if let Some(sxs) = self.actctx.resolve_sxs_dll(name) {
            if self.modules_by_name.contains_key(sxs) || self.image_store.contains_key(sxs) {
                return sxs.to_string();
            }
        }
        if let Some(host) = self.apiset.resolve_with_parent(name, parent) {
            return host;
        }
        normalize_dll_name(name)
    }

    fn base_collides(&self, candidate: u64, span: u64) -> bool {
        self.modules_by_name.values().any(|m| match &m.kind {
            LoadedModuleKind::Pe(p) => {
                let m_start = p.mapped.base_address;
                let m_end = m_start.saturating_add(p.mapped.memory.len() as u64);
                candidate < m_end && candidate.saturating_add(span) > m_start
            }
            _ => m.handle == candidate,
        })
    }

    fn allocate_load_base(&mut self, pe: &PeImage) -> u64 {
        let preferred = pe.optional.image_base;
        let span = (pe.optional.size_of_image as u64).max(0x1000);
        if preferred != 0 && !self.base_collides(preferred, span) {
            return preferred;
        }
        let aligned = (span + 0xFFFF) & !0xFFFF;
        loop {
            let candidate = match pe.optional.format {
                PeFormat::Pe32 => {
                    let base = self.next_pe32_base;
                    self.next_pe32_base = self.next_pe32_base.wrapping_add(aligned);
                    base
                }
                PeFormat::Pe32Plus => {
                    let base = self.next_pe64_base;
                    self.next_pe64_base = self.next_pe64_base.wrapping_add(aligned);
                    base
                }
            };
            if !self.base_collides(candidate, span) {
                return candidate;
            }
        }
    }

    /// `LdrLoadDll`: loads a PE32, PE32+, or Win16 NE module (or returns an already-loaded
    /// host/mapped module), resolves API-Sets and SxS manifests, recursively loads dependencies
    /// with circular-dependency protection, binds all IAT entries, and records `DllMain`
    /// (`DLL_PROCESS_ATTACH`) in topological dependency order.
    pub fn ldr_load_dll(&mut self, name: &str) -> Result<u64, LinkError> {
        self.ldr_load_dll_internal(name, None)
    }

    fn ldr_load_dll_internal(
        &mut self,
        name: &str,
        parent: Option<&str>,
    ) -> Result<u64, LinkError> {
        let resolved_name = self.resolve_module_name(name, parent);

        if let Some(existing) = self.modules_by_name.get_mut(&resolved_name) {
            existing.ref_count += 1;
            return Ok(existing.handle);
        }

        let raw_bytes = self
            .image_store
            .get(&resolved_name)
            .cloned()
            .ok_or_else(|| LinkError::ModuleNotFound(resolved_name.clone()))?;

        match parse_executable(&raw_bytes)? {
            ExecutableImage::Pe(pe) => self.load_pe_module(resolved_name, pe, &raw_bytes),
            ExecutableImage::Ne(ne) => self.load_ne_module(resolved_name, ne),
            ExecutableImage::Mz(_) => Err(LinkError::UnsupportedExecutable(
                "pure DOS MZ image has no PE/NE loader tables".to_string(),
            )),
        }
    }

    fn load_ne_module(&mut self, name: String, ne: NeImage) -> Result<u64, LinkError> {
        let handle = self.next_ne_handle;
        self.next_ne_handle += 0x1000;
        let deps: Vec<String> = ne.module_refs.iter().map(|m| normalize_dll_name(m)).collect();
        let loaded = LoadedModule {
            handle,
            name: name.clone(),
            ref_count: 1,
            dependencies: deps,
            actctx_id: None,
            dll_main_attached: true,
            kind: LoadedModuleKind::Ne(Box::new(ne)),
        };
        self.handle_to_name.insert(handle, name.clone());
        self.modules_by_name.insert(name.clone(), loaded);
        self.dll_main_events.push(DllMainEvent {
            module_name: name,
            handle,
            reason: DllMainReason::ProcessAttach,
        });
        Ok(handle)
    }

    fn load_pe_module(
        &mut self,
        name: String,
        pe: PeImage,
        raw_bytes: &[u8],
    ) -> Result<u64, LinkError> {
        let load_base = self.allocate_load_base(&pe);
        let mut mapped = map_image(&pe, raw_bytes, Some(load_base))?;
        apply_relocations(&pe, &mut mapped)?;

        // Extract and register embedded RT_MANIFEST if present
        let manifests = pe.extract_manifests(raw_bytes);
        let actctx_id = manifests.first().map(|xml| self.actctx.create_context(xml));
        let actctx_cookie = match actctx_id {
            Some(id) => Some(self.actctx.activate(id)?),
            None => None,
        };

        let handle = mapped.base_address;
        let imports_snapshot = pe.imports.clone();

        // Register module BEFORE loading dependencies so circular imports resolve cleanly!
        let loaded = LoadedModule {
            handle,
            name: name.clone(),
            ref_count: 1,
            dependencies: Vec::new(),
            actctx_id,
            dll_main_attached: false,
            kind: LoadedModuleKind::Pe(Box::new(MappedPeModule { pe, mapped })),
        };
        self.handle_to_name.insert(handle, name.clone());
        self.modules_by_name.insert(name.clone(), loaded);
        self.loading_stack.push(name.clone());

        // Phase 1: Load dependencies and collect IAT bindings
        let mut dep_names = Vec::new();
        let mut iat_patches: Vec<(u32, u64)> = Vec::new();

        let bind_result: Result<(), LinkError> = (|| {
            for desc in &imports_snapshot {
                let dep_handle = self.ldr_load_dll_internal(&desc.dll_name, Some(&name))?;
                if let Some(dep_canonical) = self.handle_to_name.get(&dep_handle).cloned() {
                    if !dep_names.contains(&dep_canonical) {
                        dep_names.push(dep_canonical);
                    }
                }
                for entry in &desc.entries {
                    let lookup = match &entry.lookup {
                        ImportLookup::ByName { name: sym, .. } => ProcLookup::ByName(sym),
                        ImportLookup::ByOrdinal(ord) => ProcLookup::ByOrdinal(*ord),
                    };
                    let addr = self.ldr_get_procedure_address(dep_handle, lookup)?;
                    iat_patches.push((entry.iat_rva, addr));
                }
            }
            Ok(())
        })();

        self.loading_stack.pop();
        if let Some(cookie) = actctx_cookie {
            let _ = self.actctx.deactivate(cookie);
        }

        if let Err(err) = bind_result {
            self.modules_by_name.remove(&name);
            self.handle_to_name.remove(&handle);
            return Err(err);
        }

        // Phase 2: Write bound addresses into the module's IAT, run TLS callbacks, and record DllMain
        let tls_dir_opt = if let Some(module) = self.modules_by_name.get_mut(&name) {
            module.dependencies = dep_names;
            let mut tls_out = None;
            if let LoadedModuleKind::Pe(pe_mod) = &mut module.kind {
                for (iat_rva, target_va) in iat_patches {
                    pe_mod.mapped.write_pointer_at_rva(iat_rva, target_va)?;
                }
                if let Some(tls_dir) = pe_mod.pe.tls.clone() {
                    let _ = self
                        .tls
                        .register_pe_tls(&name, handle, &tls_dir, &mut pe_mod.mapped);
                    tls_out = Some(tls_dir);
                }
            }
            module.dll_main_attached = true;
            tls_out
        } else {
            None
        };
        let _ = tls_dir_opt;

        self.dll_main_events.push(DllMainEvent {
            module_name: name,
            handle,
            reason: DllMainReason::ProcessAttach,
        });

        Ok(handle)
    }

    /// `LdrGetProcedureAddress`: resolves an exported symbol by name or ordinal from
    /// a loaded host or PE/NE module, transparently following DLL forwarder chains
    /// (including API-Set virtual DLL targets and ordinal forwarders like `NTDLL.#42`).
    pub fn ldr_get_procedure_address(
        &mut self,
        handle: u64,
        lookup: ProcLookup<'_>,
    ) -> Result<u64, LinkError> {
        let mut visited = BTreeSet::new();
        self.resolve_proc_recursive(handle, lookup, &mut visited)
    }

    fn resolve_proc_recursive(
        &mut self,
        handle: u64,
        lookup: ProcLookup<'_>,
        visited: &mut BTreeSet<String>,
    ) -> Result<u64, LinkError> {
        let mod_name = self
            .handle_to_name
            .get(&handle)
            .cloned()
            .ok_or(LinkError::InvalidHandle(handle))?;

        let visit_key = match lookup {
            ProcLookup::ByName(n) => format!("{mod_name}!{}", n.to_ascii_lowercase()),
            ProcLookup::ByOrdinal(o) => format!("{mod_name}!#{o}"),
        };
        if !visited.insert(visit_key.clone()) {
            return Err(LinkError::ForwarderCycle(visit_key));
        }

        enum Resolution {
            Address(u64),
            Forwarder(String),
        }

        let res = {
            let module = self
                .modules_by_name
                .get(&mod_name)
                .ok_or(LinkError::InvalidHandle(handle))?;
            match &module.kind {
                LoadedModuleKind::Host(host) => {
                    let sym = match lookup {
                        ProcLookup::ByName(n) => host.exports_by_name.get(&n.to_ascii_lowercase()),
                        ProcLookup::ByOrdinal(o) => host.exports_by_ordinal.get(&o),
                    };
                    let sym = sym.ok_or_else(|| match lookup {
                        ProcLookup::ByName(n) => LinkError::SymbolNotFound {
                            module: mod_name.clone(),
                            symbol: n.to_string(),
                        },
                        ProcLookup::ByOrdinal(o) => LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: o,
                        },
                    })?;
                    if let Some(fwd) = &sym.forwarder {
                        Resolution::Forwarder(fwd.clone())
                    } else {
                        Resolution::Address(sym.address)
                    }
                }
                LoadedModuleKind::Pe(pe_mod) => {
                    let exp_dir = pe_mod.pe.exports.as_ref().ok_or_else(|| match lookup {
                        ProcLookup::ByName(n) => LinkError::SymbolNotFound {
                            module: mod_name.clone(),
                            symbol: n.to_string(),
                        },
                        ProcLookup::ByOrdinal(o) => LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: o,
                        },
                    })?;
                    let found = match lookup {
                        ProcLookup::ByName(n) => exp_dir.exports.iter().find(|e| {
                            e.name
                                .as_deref()
                                .is_some_and(|en| en.eq_ignore_ascii_case(n))
                        }),
                        ProcLookup::ByOrdinal(o) => exp_dir.exports.iter().find(|e| e.ordinal == o),
                    };
                    let sym = found.ok_or_else(|| match lookup {
                        ProcLookup::ByName(n) => LinkError::SymbolNotFound {
                            module: mod_name.clone(),
                            symbol: n.to_string(),
                        },
                        ProcLookup::ByOrdinal(o) => LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: o,
                        },
                    })?;
                    if let Some(fwd) = &sym.forwarder {
                        Resolution::Forwarder(fwd.clone())
                    } else {
                        Resolution::Address(pe_mod.mapped.base_address.wrapping_add(sym.rva as u64))
                    }
                }
                LoadedModuleKind::Ne(ne) => {
                    let ord = match lookup {
                        ProcLookup::ByName(n) => {
                            ne.find_export_ordinal(n).ok_or_else(|| LinkError::SymbolNotFound {
                                module: mod_name.clone(),
                                symbol: n.to_string(),
                            })?
                        }
                        ProcLookup::ByOrdinal(o) => o,
                    };
                    let entry = ne
                        .find_entry_by_ordinal(ord)
                        .ok_or_else(|| LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: ord,
                        })?;
                    let addr = handle
                        .wrapping_add(((entry.segment as u64) << 16) | (entry.offset as u64));
                    Resolution::Address(addr)
                }
            }
        };

        match res {
            Resolution::Address(addr) => Ok(addr),
            Resolution::Forwarder(fwd) => {
                let (target_dll, target_sym) = fwd
                    .rsplit_once('.')
                    .ok_or_else(|| LinkError::InvalidForwarder(fwd.clone()))?;
                let target_handle = self.ldr_load_dll_internal(target_dll, Some(&mod_name))?;
                if let Some(ord_str) = target_sym.strip_prefix('#') {
                    let ord: u16 = ord_str
                        .parse()
                        .map_err(|_| LinkError::InvalidForwarder(fwd.clone()))?;
                    self.resolve_proc_recursive(target_handle, ProcLookup::ByOrdinal(ord), visited)
                } else {
                    self.resolve_proc_recursive(
                        target_handle,
                        ProcLookup::ByName(target_sym),
                        visited,
                    )
                }
            }
        }
    }

    /// `LdrUnloadDll`: decrements reference count and unloads the module (and any
    /// unreferenced dependencies) in reverse topological order, recording
    /// `DllMain(DLL_PROCESS_DETACH)`. Returns `Ok(true)` if the module was unloaded.
    pub fn ldr_unload_dll(&mut self, handle: u64) -> Result<bool, LinkError> {
        let mod_name = self
            .handle_to_name
            .get(&handle)
            .cloned()
            .ok_or(LinkError::InvalidHandle(handle))?;

        let (should_unload, deps) = {
            let module = self
                .modules_by_name
                .get_mut(&mod_name)
                .ok_or(LinkError::InvalidHandle(handle))?;
            if matches!(module.kind, LoadedModuleKind::Host(_)) {
                if module.ref_count > 1 {
                    module.ref_count -= 1;
                }
                return Ok(false);
            }
            module.ref_count = module.ref_count.saturating_sub(1);
            if module.ref_count > 0 {
                return Ok(false);
            }
            (true, module.dependencies.clone())
        };

        if should_unload {
            self.tls.unregister_pe_tls(handle);
            self.dll_main_events.push(DllMainEvent {
                module_name: mod_name.clone(),
                handle,
                reason: DllMainReason::ProcessDetach,
            });
            self.modules_by_name.remove(&mod_name);
            self.handle_to_name.remove(&handle);

            for dep_name in deps {
                if let Some(dep_handle) = self.modules_by_name.get(&dep_name).map(|m| m.handle) {
                    let _ = self.ldr_unload_dll(dep_handle);
                }
            }
            return Ok(true);
        }
        Ok(false)
    }

    /// `LdrResolveDelayLoadedAPI`: lazily loads the delay-imported DLL, resolves the
    /// requested procedure, patches the delay-load IAT slot in the caller's mapped image,
    /// and returns the bound address.
    pub fn ldr_resolve_delay_loaded_api(
        &mut self,
        caller_handle: u64,
        dll_name: &str,
        lookup: ProcLookup<'_>,
    ) -> Result<u64, LinkError> {
        let caller_name = self
            .handle_to_name
            .get(&caller_handle)
            .cloned()
            .ok_or(LinkError::InvalidHandle(caller_handle))?;

        let (iat_rva, module_handle_rva) = {
            let caller = self
                .modules_by_name
                .get(&caller_name)
                .ok_or(LinkError::InvalidHandle(caller_handle))?;
            let LoadedModuleKind::Pe(pe_mod) = &caller.kind else {
                return Err(LinkError::DelayImportNotFound {
                    module: caller_name,
                    dll: dll_name.to_string(),
                });
            };
            let target_norm = normalize_dll_name(dll_name);
            let desc = pe_mod
                .pe
                .delay_imports
                .iter()
                .find(|d| normalize_dll_name(&d.dll_name) == target_norm)
                .ok_or_else(|| LinkError::DelayImportNotFound {
                    module: caller_name.clone(),
                    dll: dll_name.to_string(),
                })?;

            let entry = desc
                .entries
                .iter()
                .find(|e| match (&e.lookup, lookup) {
                    (ImportLookup::ByName { name: en, .. }, ProcLookup::ByName(req)) => {
                        en.eq_ignore_ascii_case(req)
                    }
                    (ImportLookup::ByOrdinal(eo), ProcLookup::ByOrdinal(req)) => *eo == req,
                    _ => false,
                })
                .ok_or_else(|| match lookup {
                    ProcLookup::ByName(s) => LinkError::SymbolNotFound {
                        module: dll_name.to_string(),
                        symbol: s.to_string(),
                    },
                    ProcLookup::ByOrdinal(o) => LinkError::OrdinalNotFound {
                        module: dll_name.to_string(),
                        ordinal: o,
                    },
                })?;
            (entry.iat_rva, desc.module_handle_rva)
        };

        let target_handle = self.ldr_load_dll_internal(dll_name, Some(&caller_name))?;
        let proc_addr = self.ldr_get_procedure_address(target_handle, lookup)?;

        if let Some(LoadedModule {
            kind: LoadedModuleKind::Pe(pe_mod),
            ..
        }) = self.modules_by_name.get_mut(&caller_name)
        {
            pe_mod.mapped.write_pointer_at_rva(iat_rva, proc_addr)?;
            if module_handle_rva != 0 {
                let _ = pe_mod
                    .mapped
                    .write_pointer_at_rva(module_handle_rva, target_handle);
            }
        }

        Ok(proc_addr)
    }

    /// `__delayLoadHelper2`: MSVC / Windows on-demand delay-load helper.
    /// Given `caller_handle` and the RVA of the delay-load IAT slot being invoked,
    /// locates the matching `DelayImportDescriptor` and `ImportEntry`, checks if the
    /// target DLL handle is already cached at `module_handle_rva`, lazily loads it
    /// via `LdrLoadDll` if needed, resolves the procedure via `LdrGetProcedureAddress`,
    /// patches the delay IAT slot, and records `DelayLoadEvent` notifications.
    pub fn delay_load_helper2(
        &mut self,
        caller_handle: u64,
        iat_entry_rva: u32,
    ) -> Result<u64, LinkError> {
        let caller_name = self
            .handle_to_name
            .get(&caller_handle)
            .cloned()
            .ok_or(LinkError::InvalidHandle(caller_handle))?;

        let (dll_name, module_handle_rva, cached_handle, entry_lookup) = {
            let caller = self
                .modules_by_name
                .get(&caller_name)
                .ok_or(LinkError::InvalidHandle(caller_handle))?;
            let LoadedModuleKind::Pe(pe_mod) = &caller.kind else {
                return Err(LinkError::DelayImportNotFound {
                    module: caller_name,
                    dll: format!("iat_rva:0x{iat_entry_rva:X}"),
                });
            };
            let mut found = None;
            for desc in &pe_mod.pe.delay_imports {
                if let Some(entry) = desc.entries.iter().find(|e| e.iat_rva == iat_entry_rva) {
                    let cached = if desc.module_handle_rva != 0 {
                        pe_mod
                            .mapped
                            .read_pointer_at_rva(desc.module_handle_rva)
                            .unwrap_or(0)
                    } else {
                        0
                    };
                    found = Some((
                        desc.dll_name.clone(),
                        desc.module_handle_rva,
                        cached,
                        entry.lookup.clone(),
                    ));
                    break;
                }
            }
            found.ok_or_else(|| LinkError::DelayImportNotFound {
                module: caller_name.clone(),
                dll: format!("iat_rva:0x{iat_entry_rva:X}"),
            })?
        };

        self.delay_load_events.push(DelayLoadEvent {
            caller_module: caller_name.clone(),
            target_dll: dll_name.clone(),
            iat_rva: iat_entry_rva,
            notify: DelayLoadNotify::StartProcessing,
        });

        let target_handle = if cached_handle != 0 && self.handle_to_name.contains_key(&cached_handle)
        {
            cached_handle
        } else {
            self.delay_load_events.push(DelayLoadEvent {
                caller_module: caller_name.clone(),
                target_dll: dll_name.clone(),
                iat_rva: iat_entry_rva,
                notify: DelayLoadNotify::PreLoadLibrary,
            });
            let h = self.ldr_load_dll_internal(&dll_name, Some(&caller_name))?;
            if module_handle_rva != 0 {
                if let Some(LoadedModule {
                    kind: LoadedModuleKind::Pe(pe_mod),
                    ..
                }) = self.modules_by_name.get_mut(&caller_name)
                {
                    let _ = pe_mod.mapped.write_pointer_at_rva(module_handle_rva, h);
                }
            }
            h
        };

        self.delay_load_events.push(DelayLoadEvent {
            caller_module: caller_name.clone(),
            target_dll: dll_name.clone(),
            iat_rva: iat_entry_rva,
            notify: DelayLoadNotify::PreGetProcAddress,
        });

        let lookup = match &entry_lookup {
            ImportLookup::ByName { name, .. } => ProcLookup::ByName(name),
            ImportLookup::ByOrdinal(ord) => ProcLookup::ByOrdinal(*ord),
        };
        let proc_addr = self.ldr_get_procedure_address(target_handle, lookup)?;

        if let Some(LoadedModule {
            kind: LoadedModuleKind::Pe(pe_mod),
            ..
        }) = self.modules_by_name.get_mut(&caller_name)
        {
            pe_mod.mapped.write_pointer_at_rva(iat_entry_rva, proc_addr)?;
        }

        self.delay_load_events.push(DelayLoadEvent {
            caller_module: caller_name,
            target_dll: dll_name,
            iat_rva: iat_entry_rva,
            notify: DelayLoadNotify::EndProcessing,
        });

        Ok(proc_addr)
    }

    /// `__FUnloadDelayLoadedDLL2`: restores the caller's delay-load IAT from
    /// `unload_iat_rva` (if present, else zeros the slots), clears `module_handle_rva`,
    /// and calls `LdrUnloadDll` on the cached handle.
    pub fn unload_delay_loaded_dll(
        &mut self,
        caller_handle: u64,
        dll_name: &str,
    ) -> Result<bool, LinkError> {
        let caller_name = self
            .handle_to_name
            .get(&caller_handle)
            .cloned()
            .ok_or(LinkError::InvalidHandle(caller_handle))?;

        let target_norm = normalize_dll_name(dll_name);
        let (cached_handle, desc_iat_rva) = {
            let caller = self
                .modules_by_name
                .get_mut(&caller_name)
                .ok_or(LinkError::InvalidHandle(caller_handle))?;
            let LoadedModuleKind::Pe(pe_mod) = &mut caller.kind else {
                return Err(LinkError::DelayImportNotFound {
                    module: caller_name,
                    dll: dll_name.to_string(),
                });
            };
            let desc = pe_mod
                .pe
                .delay_imports
                .iter()
                .find(|d| normalize_dll_name(&d.dll_name) == target_norm)
                .ok_or_else(|| LinkError::DelayImportNotFound {
                    module: caller_name.clone(),
                    dll: dll_name.to_string(),
                })?;

            let cached = if desc.module_handle_rva != 0 {
                pe_mod
                    .mapped
                    .read_pointer_at_rva(desc.module_handle_rva)
                    .unwrap_or(0)
            } else {
                0
            };

            let step: u32 = match pe_mod.mapped.format {
                PeFormat::Pe32 => 4,
                PeFormat::Pe32Plus => 8,
            };
            for (idx, entry) in desc.entries.iter().enumerate() {
                let restored = if desc.unload_iat_rva != 0 {
                    pe_mod
                        .mapped
                        .read_pointer_at_rva(desc.unload_iat_rva.saturating_add((idx as u32) * step))
                        .unwrap_or(0)
                } else {
                    0
                };
                let _ = pe_mod.mapped.write_pointer_at_rva(entry.iat_rva, restored);
            }
            if desc.module_handle_rva != 0 {
                let _ = pe_mod
                    .mapped
                    .write_pointer_at_rva(desc.module_handle_rva, 0);
            }
            (cached, desc.iat_rva)
        };

        self.delay_load_events.push(DelayLoadEvent {
            caller_module: caller_name,
            target_dll: dll_name.to_string(),
            iat_rva: desc_iat_rva,
            notify: DelayLoadNotify::Unloaded,
        });

        if cached_handle != 0 && self.handle_to_name.contains_key(&cached_handle) {
            return self.ldr_unload_dll(cached_handle);
        }
        Ok(false)
    }

    /// Notifies all loaded modules and TLS callbacks of a new thread (`DLL_THREAD_ATTACH`).
    pub fn notify_thread_attach(&mut self, thread_id: u32) {
        self.tls.attach_thread(thread_id);
        let mods: Vec<(String, u64)> = self
            .modules_by_name
            .values()
            .filter(|m| matches!(m.kind, LoadedModuleKind::Pe(_)) && m.dll_main_attached)
            .map(|m| (m.name.clone(), m.handle))
            .collect();
        for (module_name, handle) in mods {
            self.dll_main_events.push(DllMainEvent {
                module_name,
                handle,
                reason: DllMainReason::ThreadAttach,
            });
        }
    }

    /// Notifies all loaded modules and TLS callbacks of a thread exit (`DLL_THREAD_DETACH`).
    pub fn notify_thread_detach(&mut self, thread_id: u32) {
        self.tls.detach_thread(thread_id);
        let mods: Vec<(String, u64)> = self
            .modules_by_name
            .values()
            .filter(|m| matches!(m.kind, LoadedModuleKind::Pe(_)) && m.dll_main_attached)
            .map(|m| (m.name.clone(), m.handle))
            .collect();
        for (module_name, handle) in mods.into_iter().rev() {
            self.dll_main_events.push(DllMainEvent {
                module_name,
                handle,
                reason: DllMainReason::ThreadDetach,
            });
        }
    }

    /// `RtlLookupFunctionEntry` across all loaded PE32+ modules and dynamic tables.
    pub fn rtl_lookup_function_entry(&self, control_pc: u64) -> Option<FunctionEntryLookup> {
        let pe_mods: Vec<(&PeImage, &MappedImage)> = self
            .modules_by_name
            .values()
            .filter_map(|m| match &m.kind {
                LoadedModuleKind::Pe(p) => Some((&p.pe, &p.mapped)),
                _ => None,
            })
            .collect();
        self.seh.rtl_lookup_function_entry(control_pc, &pe_mods)
    }

    /// Dispatches an exception through VEH -> VCH -> x64 `.pdata` `RtlLookupFunctionEntry`.
    pub fn dispatch_exception(
        &self,
        record: &ExceptionRecord,
        context: &mut ExceptionContext,
    ) -> ExceptionDispatchResult {
        let pe_mods: Vec<(&PeImage, &MappedImage)> = self
            .modules_by_name
            .values()
            .filter_map(|m| match &m.kind {
                LoadedModuleKind::Pe(p) => Some((&p.pe, &p.mapped)),
                _ => None,
            })
            .collect();
        self.seh.dispatch_exception(record, context, &pe_mods)
    }

    /// Resolves an export ordinal to its symbol name in a loaded Host, PE, or NE module.
    pub fn resolve_ordinal_to_name(&self, handle: u64, ordinal: u16) -> Option<String> {
        let mod_name = self.handle_to_name.get(&handle)?;
        let module = self.modules_by_name.get(mod_name)?;
        match &module.kind {
            LoadedModuleKind::Host(host) => host
                .exports_by_ordinal
                .get(&ordinal)
                .map(|e| e.name.clone()),
            LoadedModuleKind::Pe(pe_mod) => pe_mod
                .pe
                .exports
                .as_ref()?
                .exports
                .iter()
                .find(|e| e.ordinal == ordinal)
                .and_then(|e| e.name.clone()),
            LoadedModuleKind::Ne(ne) => ne
                .resident_names
                .iter()
                .chain(ne.non_resident_names.iter())
                .find(|n| n.ordinal == ordinal)
                .map(|n| n.name.clone()),
        }
    }

    /// Resolves an export symbol name to its ordinal in a loaded Host, PE, or NE module.
    pub fn resolve_name_to_ordinal(&self, handle: u64, name: &str) -> Option<u16> {
        let mod_name = self.handle_to_name.get(&handle)?;
        let module = self.modules_by_name.get(mod_name)?;
        match &module.kind {
            LoadedModuleKind::Host(host) => host
                .exports_by_name
                .get(&name.to_ascii_lowercase())
                .and_then(|e| e.ordinal),
            LoadedModuleKind::Pe(pe_mod) => pe_mod
                .pe
                .exports
                .as_ref()?
                .exports
                .iter()
                .find(|e| {
                    e.name
                        .as_deref()
                        .is_some_and(|en| en.eq_ignore_ascii_case(name))
                })
                .map(|e| e.ordinal),
            LoadedModuleKind::Ne(ne) => ne.find_export_ordinal(name),
        }
    }

    /// Resolves an export and returns the full forwarder resolution chain and final target metadata.
    pub fn resolve_forwarder_chain(
        &mut self,
        handle: u64,
        lookup: ProcLookup<'_>,
    ) -> Result<ResolvedExport, LinkError> {
        let mut visited = BTreeSet::new();
        let mut chain = Vec::new();
        self.resolve_forwarder_chain_recursive(handle, lookup, &mut visited, &mut chain)
    }

    fn resolve_forwarder_chain_recursive(
        &mut self,
        handle: u64,
        lookup: ProcLookup<'_>,
        visited: &mut BTreeSet<String>,
        chain: &mut Vec<String>,
    ) -> Result<ResolvedExport, LinkError> {
        let mod_name = self
            .handle_to_name
            .get(&handle)
            .cloned()
            .ok_or(LinkError::InvalidHandle(handle))?;

        let visit_key = match lookup {
            ProcLookup::ByName(n) => format!("{mod_name}!{}", n.to_ascii_lowercase()),
            ProcLookup::ByOrdinal(o) => format!("{mod_name}!#{o}"),
        };
        if !visited.insert(visit_key.clone()) {
            return Err(LinkError::ForwarderCycle(visit_key));
        }

        enum Step {
            Resolved {
                symbol: Option<String>,
                ordinal: Option<u16>,
                address: u64,
            },
            Forward(String),
        }

        let step = {
            let module = self
                .modules_by_name
                .get(&mod_name)
                .ok_or(LinkError::InvalidHandle(handle))?;
            match &module.kind {
                LoadedModuleKind::Host(host) => {
                    let sym = match lookup {
                        ProcLookup::ByName(n) => host.exports_by_name.get(&n.to_ascii_lowercase()),
                        ProcLookup::ByOrdinal(o) => host.exports_by_ordinal.get(&o),
                    }
                    .ok_or_else(|| match lookup {
                        ProcLookup::ByName(n) => LinkError::SymbolNotFound {
                            module: mod_name.clone(),
                            symbol: n.to_string(),
                        },
                        ProcLookup::ByOrdinal(o) => LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: o,
                        },
                    })?;
                    if let Some(fwd) = &sym.forwarder {
                        Step::Forward(fwd.clone())
                    } else {
                        Step::Resolved {
                            symbol: Some(sym.name.clone()),
                            ordinal: sym.ordinal,
                            address: sym.address,
                        }
                    }
                }
                LoadedModuleKind::Pe(pe_mod) => {
                    let exp_dir = pe_mod.pe.exports.as_ref().ok_or_else(|| match lookup {
                        ProcLookup::ByName(n) => LinkError::SymbolNotFound {
                            module: mod_name.clone(),
                            symbol: n.to_string(),
                        },
                        ProcLookup::ByOrdinal(o) => LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: o,
                        },
                    })?;
                    let sym = match lookup {
                        ProcLookup::ByName(n) => exp_dir.exports.iter().find(|e| {
                            e.name
                                .as_deref()
                                .is_some_and(|en| en.eq_ignore_ascii_case(n))
                        }),
                        ProcLookup::ByOrdinal(o) => exp_dir.exports.iter().find(|e| e.ordinal == o),
                    }
                    .ok_or_else(|| match lookup {
                        ProcLookup::ByName(n) => LinkError::SymbolNotFound {
                            module: mod_name.clone(),
                            symbol: n.to_string(),
                        },
                        ProcLookup::ByOrdinal(o) => LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: o,
                        },
                    })?;
                    if let Some(fwd) = &sym.forwarder {
                        Step::Forward(fwd.clone())
                    } else {
                        Step::Resolved {
                            symbol: sym.name.clone(),
                            ordinal: Some(sym.ordinal),
                            address: pe_mod.mapped.base_address.wrapping_add(sym.rva as u64),
                        }
                    }
                }
                LoadedModuleKind::Ne(ne) => {
                    let ord = match lookup {
                        ProcLookup::ByName(n) => {
                            ne.find_export_ordinal(n).ok_or_else(|| LinkError::SymbolNotFound {
                                module: mod_name.clone(),
                                symbol: n.to_string(),
                            })?
                        }
                        ProcLookup::ByOrdinal(o) => o,
                    };
                    let entry = ne.find_entry_by_ordinal(ord).ok_or_else(|| {
                        LinkError::OrdinalNotFound {
                            module: mod_name.clone(),
                            ordinal: ord,
                        }
                    })?;
                    let addr = handle
                        .wrapping_add(((entry.segment as u64) << 16) | (entry.offset as u64));
                    Step::Resolved {
                        symbol: self.resolve_ordinal_to_name(handle, ord),
                        ordinal: Some(ord),
                        address: addr,
                    }
                }
            }
        };

        match step {
            Step::Resolved {
                symbol,
                ordinal,
                address,
            } => Ok(ResolvedExport {
                final_module: mod_name,
                final_symbol: symbol,
                final_ordinal: ordinal,
                address,
                forwarder_chain: chain.clone(),
            }),
            Step::Forward(fwd) => {
                chain.push(fwd.clone());
                let (target_dll, target_sym) = fwd
                    .rsplit_once('.')
                    .ok_or_else(|| LinkError::InvalidForwarder(fwd.clone()))?;
                let target_handle = self.ldr_load_dll_internal(target_dll, Some(&mod_name))?;
                if let Some(ord_str) = target_sym.strip_prefix('#') {
                    let ord: u16 = ord_str
                        .parse()
                        .map_err(|_| LinkError::InvalidForwarder(fwd.clone()))?;
                    self.resolve_forwarder_chain_recursive(
                        target_handle,
                        ProcLookup::ByOrdinal(ord),
                        visited,
                        chain,
                    )
                } else {
                    self.resolve_forwarder_chain_recursive(
                        target_handle,
                        ProcLookup::ByName(target_sym),
                        visited,
                        chain,
                    )
                }
            }
        }
    }

    /// Registers the standard `vibe-win` host DLLs with canonical Windows forwarded
    /// exports and classic ordinal-to-name mappings.
    pub fn register_default_vibe_win_dlls(&mut self) {
        let ntdll_base = self.register_host_dll("ntdll.dll");
        let kbase_base = self.register_host_dll("kernelbase.dll");
        let _k32_base = self.register_host_dll("kernel32.dll");
        let ucrt_base = self.register_host_dll("ucrtbase.dll");
        let user32_base = self.register_host_dll("user32.dll");
        let gdi32_base = self.register_host_dll("gdi32.dll");
        let sechost_base = self.register_host_dll("sechost.dll");
        let _advapi_base = self.register_host_dll("advapi32.dll");
        let combase_base = self.register_host_dll("combase.dll");
        let _ole32_base = self.register_host_dll("ole32.dll");
        let oleaut_base = self.register_host_dll("oleaut32.dll");
        let shcore_base = self.register_host_dll("shcore.dll");
        let shell32_base = self.register_host_dll("shell32.dll");
        let _shlwapi_base = self.register_host_dll("shlwapi.dll");
        let ws2_base = self.register_host_dll("ws2_32.dll");
        let rpc_base = self.register_host_dll("rpcrt4.dll");
        let comctl_base = self.register_host_dll("comctl32.dll");
        let comctl6_base = self.register_host_dll("comctl32_v6.dll");

        // NTDLL canonical exports
        let ntdll_exports: &[(&str, u16)] = &[
            ("RtlAllocateHeap", 100),
            ("RtlFreeHeap", 101),
            ("RtlReAllocateHeap", 102),
            ("RtlSizeHeap", 103),
            ("RtlEnterCriticalSection", 110),
            ("RtlLeaveCriticalSection", 111),
            ("RtlTryEnterCriticalSection", 112),
            ("RtlDeleteCriticalSection", 113),
            ("RtlInitializeCriticalSection", 114),
            ("RtlInitializeSListHead", 120),
            ("RtlInterlockedFlushSList", 121),
            ("RtlAcquireSRWLockExclusive", 122),
            ("RtlReleaseSRWLockExclusive", 123),
            ("RtlSleepConditionVariableSRW", 124),
            ("RtlWakeAllConditionVariable", 125),
            ("RtlCaptureContext", 130),
            ("RtlUnwind", 131),
            ("RtlUnwindEx", 132),
            ("RtlLookupFunctionEntry", 133),
            ("RtlAddVectoredExceptionHandler", 134),
            ("RtlRemoveVectoredExceptionHandler", 135),
            ("RtlDecodePointer", 140),
            ("RtlEncodePointer", 141),
            ("RtlSetLastError", 142),
            ("RtlGetLastError", 143),
            ("LdrLoadDll", 150),
            ("LdrGetProcedureAddress", 151),
            ("LdrUnloadDll", 152),
            ("NtAllocateVirtualMemory", 160),
            ("NtFreeVirtualMemory", 161),
            ("NtClose", 162),
        ];
        for (i, &(name, ord)) in ntdll_exports.iter().enumerate() {
            self.register_host_export(
                "ntdll.dll",
                name,
                Some(ord),
                ntdll_base + 0x1000 + (i as u64) * 0x10,
            );
        }

        // KERNELBASE canonical exports
        let kbase_exports: &[(&str, u16)] = &[
            ("GetProcAddress", 10),
            ("LoadLibraryA", 11),
            ("LoadLibraryW", 12),
            ("LoadLibraryExW", 13),
            ("FreeLibrary", 14),
            ("VirtualAlloc", 20),
            ("VirtualFree", 21),
            ("VirtualProtect", 22),
            ("CreateFileW", 30),
            ("ReadFile", 31),
            ("WriteFile", 32),
            ("CloseHandle", 33),
            ("GetCurrentProcessId", 40),
            ("GetCurrentThreadId", 41),
            ("TlsAlloc", 50),
            ("TlsGetValue", 51),
            ("TlsSetValue", 52),
            ("TlsFree", 53),
            ("RegOpenKeyExW", 60),
            ("RegQueryValueExW", 61),
            ("RegCloseKey", 62),
            ("ResolveDelayLoadedAPI", 70),
        ];
        for (i, &(name, ord)) in kbase_exports.iter().enumerate() {
            self.register_host_export(
                "kernelbase.dll",
                name,
                Some(ord),
                kbase_base + 0x1000 + (i as u64) * 0x10,
            );
        }

        // KERNEL32 forwarded exports -> NTDLL and KERNELBASE (matching Windows 10/11)
        let k32_forwarders: &[(&str, u16, &str)] = &[
            ("HeapAlloc", 100, "NTDLL.RtlAllocateHeap"),
            ("HeapFree", 101, "NTDLL.RtlFreeHeap"),
            ("HeapReAlloc", 102, "NTDLL.RtlReAllocateHeap"),
            ("HeapSize", 103, "NTDLL.RtlSizeHeap"),
            ("EnterCriticalSection", 110, "NTDLL.RtlEnterCriticalSection"),
            ("LeaveCriticalSection", 111, "NTDLL.RtlLeaveCriticalSection"),
            ("TryEnterCriticalSection", 112, "NTDLL.RtlTryEnterCriticalSection"),
            ("DeleteCriticalSection", 113, "NTDLL.RtlDeleteCriticalSection"),
            ("InitializeCriticalSection", 114, "NTDLL.RtlInitializeCriticalSection"),
            ("InitializeSListHead", 120, "NTDLL.RtlInitializeSListHead"),
            ("InterlockedFlushSList", 121, "NTDLL.RtlInterlockedFlushSList"),
            ("AcquireSRWLockExclusive", 122, "NTDLL.RtlAcquireSRWLockExclusive"),
            ("ReleaseSRWLockExclusive", 123, "NTDLL.RtlReleaseSRWLockExclusive"),
            ("SleepConditionVariableSRW", 124, "NTDLL.RtlSleepConditionVariableSRW"),
            ("WakeAllConditionVariable", 125, "NTDLL.RtlWakeAllConditionVariable"),
            ("RtlCaptureContext", 130, "NTDLL.RtlCaptureContext"),
            ("RtlUnwind", 131, "NTDLL.RtlUnwind"),
            ("RtlUnwindEx", 132, "NTDLL.RtlUnwindEx"),
            ("RtlLookupFunctionEntry", 133, "NTDLL.RtlLookupFunctionEntry"),
            ("AddVectoredExceptionHandler", 134, "NTDLL.RtlAddVectoredExceptionHandler"),
            ("RemoveVectoredExceptionHandler", 135, "NTDLL.RtlRemoveVectoredExceptionHandler"),
            ("DecodePointer", 140, "NTDLL.RtlDecodePointer"),
            ("EncodePointer", 141, "NTDLL.RtlEncodePointer"),
            ("SetLastError", 142, "NTDLL.RtlSetLastError"),
            ("GetLastError", 143, "NTDLL.RtlGetLastError"),
            ("GetProcAddress", 200, "KERNELBASE.GetProcAddress"),
            ("LoadLibraryA", 201, "KERNELBASE.LoadLibraryA"),
            ("LoadLibraryW", 202, "KERNELBASE.LoadLibraryW"),
            ("LoadLibraryExW", 203, "KERNELBASE.LoadLibraryExW"),
            ("FreeLibrary", 204, "KERNELBASE.FreeLibrary"),
            ("VirtualAlloc", 210, "KERNELBASE.VirtualAlloc"),
            ("VirtualFree", 211, "KERNELBASE.VirtualFree"),
            ("VirtualProtect", 212, "KERNELBASE.VirtualProtect"),
            ("CreateFileW", 220, "KERNELBASE.CreateFileW"),
            ("ReadFile", 221, "KERNELBASE.ReadFile"),
            ("WriteFile", 222, "KERNELBASE.WriteFile"),
            ("CloseHandle", 223, "KERNELBASE.CloseHandle"),
            ("GetCurrentProcessId", 230, "KERNELBASE.GetCurrentProcessId"),
            ("GetCurrentThreadId", 231, "KERNELBASE.GetCurrentThreadId"),
            ("TlsAlloc", 240, "KERNELBASE.TlsAlloc"),
            ("TlsGetValue", 241, "KERNELBASE.TlsGetValue"),
            ("TlsSetValue", 242, "KERNELBASE.TlsSetValue"),
            ("TlsFree", 243, "KERNELBASE.TlsFree"),
        ];
        for &(name, ord, target) in k32_forwarders {
            self.register_host_forwarder("kernel32.dll", name, Some(ord), target);
        }

        // UCRTBASE exports
        for (i, &name) in ["malloc", "free", "calloc", "realloc", "memcpy", "memmove", "strlen", "printf", "exit"]
            .iter()
            .enumerate()
        {
            self.register_host_export(
                "ucrtbase.dll",
                name,
                Some((i + 1) as u16),
                ucrt_base + 0x1000 + (i as u64) * 0x10,
            );
        }

        // USER32 & GDI32 exports
        for (i, &name) in ["CreateWindowExW", "DefWindowProcW", "DispatchMessageW", "GetMessageW", "MessageBoxW", "PostQuitMessage"]
            .iter()
            .enumerate()
        {
            self.register_host_export(
                "user32.dll",
                name,
                Some((i + 1) as u16),
                user32_base + 0x1000 + (i as u64) * 0x10,
            );
        }
        for (i, &name) in ["CreateCompatibleDC", "CreateDIBSection", "BitBlt", "SelectObject", "DeleteObject"]
            .iter()
            .enumerate()
        {
            self.register_host_export(
                "gdi32.dll",
                name,
                Some((i + 1) as u16),
                gdi32_base + 0x1000 + (i as u64) * 0x10,
            );
        }

        // SECHOST & ADVAPI32 forwarders
        self.register_host_export("sechost.dll", "OpenSCManagerW", Some(1), sechost_base + 0x1000);
        self.register_host_export("sechost.dll", "CloseServiceHandle", Some(2), sechost_base + 0x1010);
        self.register_host_forwarder("advapi32.dll", "OpenSCManagerW", Some(10), "SECHOST.OpenSCManagerW");
        self.register_host_forwarder("advapi32.dll", "CloseServiceHandle", Some(11), "SECHOST.CloseServiceHandle");
        self.register_host_forwarder("advapi32.dll", "RegOpenKeyExW", Some(20), "KERNELBASE.RegOpenKeyExW");
        self.register_host_forwarder("advapi32.dll", "RegQueryValueExW", Some(21), "KERNELBASE.RegQueryValueExW");
        self.register_host_forwarder("advapi32.dll", "RegCloseKey", Some(22), "KERNELBASE.RegCloseKey");

        // COMBASE & OLE32 forwarders
        for (i, &name) in ["CoInitializeEx", "CoUninitialize", "CoCreateInstance", "CoTaskMemAlloc", "CoTaskMemFree"]
            .iter()
            .enumerate()
        {
            self.register_host_export(
                "combase.dll",
                name,
                Some((i + 1) as u16),
                combase_base + 0x1000 + (i as u64) * 0x10,
            );
            self.register_host_forwarder(
                "ole32.dll",
                name,
                Some((i + 1) as u16),
                &format!("COMBASE.{name}"),
            );
        }

        // SHCORE, SHELL32, SHLWAPI forwarders
        self.register_host_export("shcore.dll", "SetProcessDpiAwareness", Some(1), shcore_base + 0x1000);
        self.register_host_export("shcore.dll", "SHCreateMemStream", Some(12), shcore_base + 0x1010);
        self.register_host_forwarder("shlwapi.dll", "SHCreateMemStream", Some(12), "SHCORE.SHCreateMemStream");
        self.register_host_export("shell32.dll", "ShellExecuteW", Some(1), shell32_base + 0x1000);
        self.register_host_export("shell32.dll", "SHGetKnownFolderPath", Some(2), shell32_base + 0x1010);

        // RPCRT4
        self.register_host_export("rpcrt4.dll", "UuidCreate", Some(1), rpc_base + 0x1000);

        // Classic Win32 ordinal exports: WS2_32.DLL (Winsock2 standard ordinals)
        let ws2_ordinals: &[(&str, u16)] = &[
            ("accept", 1),
            ("bind", 2),
            ("closesocket", 3),
            ("connect", 4),
            ("recv", 16),
            ("send", 19),
            ("socket", 23),
            ("WSAStartup", 115),
            ("WSACleanup", 116),
        ];
        for (i, &(name, ord)) in ws2_ordinals.iter().enumerate() {
            self.register_host_export(
                "ws2_32.dll",
                name,
                Some(ord),
                ws2_base + 0x1000 + (i as u64) * 0x10,
            );
        }

        // Classic Win32 ordinal exports: OLEAUT32.DLL
        let oleaut_ordinals: &[(&str, u16)] = &[
            ("SysAllocString", 2),
            ("SysFreeString", 6),
            ("VariantInit", 8),
            ("VariantClear", 9),
        ];
        for (i, &(name, ord)) in oleaut_ordinals.iter().enumerate() {
            self.register_host_export(
                "oleaut32.dll",
                name,
                Some(ord),
                oleaut_base + 0x1000 + (i as u64) * 0x10,
            );
        }

        // Classic Win32 ordinal exports: COMCTL32.DLL (v5 & SxS v6)
        self.register_host_export("comctl32.dll", "InitCommonControls", Some(17), comctl_base + 0x1000);
        self.register_host_export("comctl32.dll", "InitCommonControlsEx", Some(18), comctl_base + 0x1010);
        self.register_host_export("comctl32_v6.dll", "InitCommonControls", Some(17), comctl6_base + 0x1000);
        self.register_host_export("comctl32_v6.dll", "InitCommonControlsEx", Some(18), comctl6_base + 0x1010);
        self.register_host_export("comctl32_v6.dll", "TaskDialogIndirect", Some(345), comctl6_base + 0x1020);

        super::win32_crt_exports::register_extended_win32_crt_exports(self);
    }
}
