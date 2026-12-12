use std::collections::{BTreeMap, VecDeque};

// Standard WinRT / COM HRESULT values.
pub const S_OK: u32 = 0x0000_0000;
pub const E_FAIL: u32 = 0x8000_4005;
pub const E_INVALIDARG: u32 = 0x8007_0057;
pub const E_BOUNDS: u32 = 0x8000_000B;
pub const E_ACCESSDENIED: u32 = 0x8007_0005;
pub const E_FILENOTFOUND: u32 = 0x8007_0002;
pub const E_ALREADYEXISTS: u32 = 0x8007_00B7;
pub const RO_E_METADATA_NAME_NOT_FOUND: u32 = 0x8000_000F;
pub const RO_E_METADATA_INVALID_TYPE_FORMAT: u32 = 0x8000_0012;
pub const RO_E_CLOSED: u32 = 0x8000_0013;

pub type HResult = u32;

// -----------------------------------------------------------------------------
// wintypes.dll + rometadata.dll: WinTypesRoMeta
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinMdTypeKind {
    RuntimeClass,
    Interface,
    Struct,
    Enum,
    Delegate,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoMetaDataTypeInfo {
    pub full_name: String,
    pub namespace: String,
    pub simple_name: String,
    pub winmd_file: String,
    pub type_def_token: u32,
    pub kind: WinMdTypeKind,
    pub base_type: Option<String>,
    pub methods: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoResolvedNamespace {
    pub namespace: String,
    pub metadata_files: Vec<String>,
    pub direct_sub_namespaces: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedWinRtType {
    pub raw_name: String,
    pub base_name: String,
    pub generic_args: Vec<ParsedWinRtType>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum PropertyValue {
    Empty,
    UInt8(u8),
    Int16(i16),
    UInt16(u16),
    Int32(i32),
    UInt32(u32),
    Int64(i64),
    UInt64(u64),
    Single(f32),
    Double(f64),
    Boolean(bool),
    String(String),
    Guid([u8; 16]),
    Bytes(Vec<u8>),
    PropertySet(BTreeMap<String, PropertyValue>),
}

#[derive(Debug, Clone)]
pub struct PropertySetSerializer {
    pub serializer_id: u32,
}

impl PropertySetSerializer {
    const MAGIC: &'static [u8; 4] = b"WTPS";
    const VERSION: u16 = 1;

    pub fn serialize(&self, props: &BTreeMap<String, PropertyValue>) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(Self::MAGIC);
        out.extend_from_slice(&Self::VERSION.to_le_bytes());
        write_property_map(&mut out, props);
        out
    }

    pub fn deserialize(&self, data: &[u8]) -> Result<BTreeMap<String, PropertyValue>, HResult> {
        if data.len() < 6 || &data[0..4] != Self::MAGIC {
            return Err(E_INVALIDARG);
        }
        let version = u16::from_le_bytes([data[4], data[5]]);
        if version != Self::VERSION {
            return Err(E_INVALIDARG);
        }
        let mut cursor = 6usize;
        let map = read_property_map(data, &mut cursor)?;
        if cursor != data.len() {
            return Err(E_INVALIDARG);
        }
        Ok(map)
    }
}

fn write_u32(out: &mut Vec<u8>, v: u32) {
    out.extend_from_slice(&v.to_le_bytes());
}

fn read_u32(data: &[u8], cursor: &mut usize) -> Result<u32, HResult> {
    if *cursor + 4 > data.len() {
        return Err(E_BOUNDS);
    }
    let v = u32::from_le_bytes([
        data[*cursor],
        data[*cursor + 1],
        data[*cursor + 2],
        data[*cursor + 3],
    ]);
    *cursor += 4;
    Ok(v)
}

fn write_string(out: &mut Vec<u8>, s: &str) {
    let bytes = s.as_bytes();
    write_u32(out, bytes.len() as u32);
    out.extend_from_slice(bytes);
}

fn read_string(data: &[u8], cursor: &mut usize) -> Result<String, HResult> {
    let len = read_u32(data, cursor)? as usize;
    if *cursor + len > data.len() {
        return Err(E_BOUNDS);
    }
    let slice = &data[*cursor..*cursor + len];
    *cursor += len;
    String::from_utf8(slice.to_vec()).map_err(|_| E_INVALIDARG)
}

fn write_property_map(out: &mut Vec<u8>, map: &BTreeMap<String, PropertyValue>) {
    write_u32(out, map.len() as u32);
    for (k, v) in map {
        write_string(out, k);
        write_property_value(out, v);
    }
}

fn read_property_map(
    data: &[u8],
    cursor: &mut usize,
) -> Result<BTreeMap<String, PropertyValue>, HResult> {
    let count = read_u32(data, cursor)? as usize;
    let mut map = BTreeMap::new();
    for _ in 0..count {
        let key = read_string(data, cursor)?;
        let val = read_property_value(data, cursor)?;
        map.insert(key, val);
    }
    Ok(map)
}

fn write_property_value(out: &mut Vec<u8>, val: &PropertyValue) {
    match val {
        PropertyValue::Empty => out.push(0),
        PropertyValue::UInt8(v) => {
            out.push(1);
            out.push(*v);
        }
        PropertyValue::Int16(v) => {
            out.push(2);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::UInt16(v) => {
            out.push(3);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::Int32(v) => {
            out.push(4);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::UInt32(v) => {
            out.push(5);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::Int64(v) => {
            out.push(6);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::UInt64(v) => {
            out.push(7);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::Single(v) => {
            out.push(8);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::Double(v) => {
            out.push(9);
            out.extend_from_slice(&v.to_le_bytes());
        }
        PropertyValue::Boolean(v) => {
            out.push(10);
            out.push(u8::from(*v));
        }
        PropertyValue::String(s) => {
            out.push(11);
            write_string(out, s);
        }
        PropertyValue::Guid(g) => {
            out.push(12);
            out.extend_from_slice(g);
        }
        PropertyValue::Bytes(b) => {
            out.push(13);
            write_u32(out, b.len() as u32);
            out.extend_from_slice(b);
        }
        PropertyValue::PropertySet(m) => {
            out.push(14);
            write_property_map(out, m);
        }
    }
}

fn read_property_value(data: &[u8], cursor: &mut usize) -> Result<PropertyValue, HResult> {
    if *cursor >= data.len() {
        return Err(E_BOUNDS);
    }
    let tag = data[*cursor];
    *cursor += 1;
    match tag {
        0 => Ok(PropertyValue::Empty),
        1 => {
            if *cursor + 1 > data.len() {
                return Err(E_BOUNDS);
            }
            let v = data[*cursor];
            *cursor += 1;
            Ok(PropertyValue::UInt8(v))
        }
        2 => {
            if *cursor + 2 > data.len() {
                return Err(E_BOUNDS);
            }
            let v = i16::from_le_bytes([data[*cursor], data[*cursor + 1]]);
            *cursor += 2;
            Ok(PropertyValue::Int16(v))
        }
        3 => {
            if *cursor + 2 > data.len() {
                return Err(E_BOUNDS);
            }
            let v = u16::from_le_bytes([data[*cursor], data[*cursor + 1]]);
            *cursor += 2;
            Ok(PropertyValue::UInt16(v))
        }
        4 => {
            let v = read_u32(data, cursor)? as i32;
            Ok(PropertyValue::Int32(v))
        }
        5 => Ok(PropertyValue::UInt32(read_u32(data, cursor)?)),
        6 => {
            if *cursor + 8 > data.len() {
                return Err(E_BOUNDS);
            }
            let mut buf = [0u8; 8];
            buf.copy_from_slice(&data[*cursor..*cursor + 8]);
            *cursor += 8;
            Ok(PropertyValue::Int64(i64::from_le_bytes(buf)))
        }
        7 => {
            if *cursor + 8 > data.len() {
                return Err(E_BOUNDS);
            }
            let mut buf = [0u8; 8];
            buf.copy_from_slice(&data[*cursor..*cursor + 8]);
            *cursor += 8;
            Ok(PropertyValue::UInt64(u64::from_le_bytes(buf)))
        }
        8 => {
            let bits = read_u32(data, cursor)?;
            Ok(PropertyValue::Single(f32::from_bits(bits)))
        }
        9 => {
            if *cursor + 8 > data.len() {
                return Err(E_BOUNDS);
            }
            let mut buf = [0u8; 8];
            buf.copy_from_slice(&data[*cursor..*cursor + 8]);
            *cursor += 8;
            Ok(PropertyValue::Double(f64::from_le_bytes(buf)))
        }
        10 => {
            if *cursor + 1 > data.len() {
                return Err(E_BOUNDS);
            }
            let b = data[*cursor] != 0;
            *cursor += 1;
            Ok(PropertyValue::Boolean(b))
        }
        11 => Ok(PropertyValue::String(read_string(data, cursor)?)),
        12 => {
            if *cursor + 16 > data.len() {
                return Err(E_BOUNDS);
            }
            let mut g = [0u8; 16];
            g.copy_from_slice(&data[*cursor..*cursor + 16]);
            *cursor += 16;
            Ok(PropertyValue::Guid(g))
        }
        13 => {
            let len = read_u32(data, cursor)? as usize;
            if *cursor + len > data.len() {
                return Err(E_BOUNDS);
            }
            let b = data[*cursor..*cursor + len].to_vec();
            *cursor += len;
            Ok(PropertyValue::Bytes(b))
        }
        14 => Ok(PropertyValue::PropertySet(read_property_map(data, cursor)?)),
        _ => Err(E_INVALIDARG),
    }
}

#[derive(Debug, Clone)]
pub struct WinTypesRoMeta {
    winmd_root: String,
    types: BTreeMap<String, RoMetaDataTypeInfo>,
    next_token: u32,
    next_serializer_id: u32,
}

impl Default for WinTypesRoMeta {
    fn default() -> Self {
        Self::new()
    }
}

impl WinTypesRoMeta {
    pub fn new() -> Self {
        let mut engine = Self {
            winmd_root: "C:\\Windows\\System32\\WinMetadata".to_string(),
            types: BTreeMap::new(),
            next_token: 0x0200_0001,
            next_serializer_id: 1,
        };
        engine.seed_builtin_metadata();
        engine
    }

    fn seed_builtin_metadata(&mut self) {
        let builtins: &[(&str, &str, WinMdTypeKind, Option<&str>, &[&str])] = &[
            (
                "Windows.Foundation.PropertyValue",
                "Windows.Foundation.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["CreateString", "CreateInt32", "CreateBoolean"],
            ),
            (
                "Windows.Foundation.Collections.PropertySet",
                "Windows.Foundation.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["Insert", "Lookup", "Remove", "HasKey"],
            ),
            (
                "Windows.Storage.StorageFolder",
                "Windows.Storage.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["CreateFileAsync", "CreateFolderAsync", "GetFileAsync", "GetFilesAsync"],
            ),
            (
                "Windows.Storage.StorageFile",
                "Windows.Storage.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["OpenAsync", "CopyAsync", "DeleteAsync"],
            ),
            (
                "Windows.Storage.ApplicationData",
                "Windows.Storage.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["get_Current", "get_LocalFolder", "get_RoamingFolder", "get_TemporaryFolder"],
            ),
            (
                "Windows.Storage.KnownFolders",
                "Windows.Storage.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["get_DocumentsLibrary", "get_PicturesLibrary", "get_MusicLibrary"],
            ),
            (
                "Windows.System.DispatcherQueueController",
                "Windows.System.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["CreateOnDedicatedThread", "ShutdownQueueAsync", "get_DispatcherQueue"],
            ),
            (
                "Windows.UI.Core.CoreWindow",
                "Windows.UI.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["GetForCurrentThread", "Activate", "Close"],
            ),
            (
                "Windows.UI.ViewManagement.ApplicationView",
                "Windows.UI.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["GetForCurrentView", "TryEnterFullScreenMode", "ExitFullScreenMode"],
            ),
            (
                "Windows.UI.ViewManagement.UIViewSettings",
                "Windows.UI.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["GetForCurrentView", "get_UserInteractionMode"],
            ),
            (
                "Windows.UI.ViewManagement.UISettings",
                "Windows.UI.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["GetColorValue", "add_ColorValuesChanged"],
            ),
            (
                "Windows.UI.Xaml.Application",
                "Windows.UI.Xaml.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["Start", "LoadComponent", "Exit"],
            ),
            (
                "Windows.UI.Xaml.Window",
                "Windows.UI.Xaml.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["get_Current", "Activate", "Close", "put_Content"],
            ),
            (
                "Windows.UI.Text.Core.CoreTextServicesManager",
                "Windows.UI.winmd",
                WinMdTypeKind::RuntimeClass,
                None,
                &["GetForCurrentView", "CreateEditContext"],
            ),
        ];

        for &(full_name, winmd_name, kind, base_type, methods) in builtins {
            self.register_type(full_name, winmd_name, kind, base_type, methods);
        }
    }

    pub fn register_type(
        &mut self,
        full_name: &str,
        winmd_name: &str,
        kind: WinMdTypeKind,
        base_type: Option<&str>,
        methods: &[&str],
    ) -> u32 {
        let (ns, simple) = split_namespace_and_type(full_name);
        let token = self.next_token;
        self.next_token += 1;
        let full_winmd = if winmd_name.contains('\\') || winmd_name.contains('/') {
            winmd_name.to_string()
        } else {
            format!("{}\\{}", self.winmd_root, winmd_name)
        };
        self.types.insert(
            full_name.to_string(),
            RoMetaDataTypeInfo {
                full_name: full_name.to_string(),
                namespace: ns,
                simple_name: simple,
                winmd_file: full_winmd,
                type_def_token: token,
                kind,
                base_type: base_type.map(|s| s.to_string()),
                methods: methods.iter().map(|s| (*s).to_string()).collect(),
            },
        );
        token
    }

    /// Implements `wintypes.dll!RoResolveNamespace`.
    pub fn ro_resolve_namespace(
        &self,
        namespace: &str,
        windows_meta_data_dir: Option<&str>,
        package_graph_dirs: &[&str],
    ) -> Result<RoResolvedNamespace, HResult> {
        let trimmed = namespace.trim();
        if trimmed.is_empty() || trimmed.starts_with('.') || trimmed.ends_with('.') {
            return Err(E_INVALIDARG);
        }

        let prefix = format!("{}.", trimmed);
        let mut files: Vec<String> = Vec::new();
        let mut sub_ns: Vec<String> = Vec::new();
        let mut matched = false;

        for info in self.types.values() {
            if info.namespace == trimmed {
                matched = true;
                let file = if let Some(override_dir) = windows_meta_data_dir {
                    let fname = info
                        .winmd_file
                        .rsplit('\\')
                        .next()
                        .unwrap_or(&info.winmd_file);
                    format!("{}\\{}", override_dir.trim_end_matches('\\'), fname)
                } else {
                    info.winmd_file.clone()
                };
                if !files.contains(&file) {
                    files.push(file);
                }
            } else if let Some(rest) = info.namespace.strip_prefix(&prefix) {
                matched = true;
                if let Some(child) = rest.split('.').next() {
                    let child_full = format!("{}.{}", trimmed, child);
                    if !sub_ns.contains(&child_full) {
                        sub_ns.push(child_full);
                    }
                }
            }
        }

        // Also check package graph directories if provided for custom app namespaces.
        if !matched && !package_graph_dirs.is_empty() && !trimmed.starts_with("Windows.") {
            let pkg_file = format!(
                "{}\\{}.winmd",
                package_graph_dirs[0].trim_end_matches('\\'),
                trimmed
            );
            files.push(pkg_file);
            matched = true;
        }

        if !matched {
            return Err(RO_E_METADATA_NAME_NOT_FOUND);
        }

        files.sort();
        sub_ns.sort();
        Ok(RoResolvedNamespace {
            namespace: trimmed.to_string(),
            metadata_files: files,
            direct_sub_namespaces: sub_ns,
        })
    }

    /// Implements `wintypes.dll!RoGetMetaDataFile` + `rometadata.dll` metadata lookup.
    pub fn ro_get_meta_data_file(&self, type_name: &str) -> Result<RoMetaDataTypeInfo, HResult> {
        let base = if let Some(idx) = type_name.find('<') {
            &type_name[..idx]
        } else {
            type_name
        };
        self.types
            .get(base.trim())
            .cloned()
            .ok_or(RO_E_METADATA_NAME_NOT_FOUND)
    }

    /// Implements `wintypes.dll!RoParseTypeName`.
    /// Returns both the flat WinRT parts vector and the structured parsed tree.
    pub fn ro_parse_type_name(
        &self,
        type_name: &str,
    ) -> Result<(Vec<String>, ParsedWinRtType), HResult> {
        let trimmed = type_name.trim();
        if trimmed.is_empty() {
            return Err(E_INVALIDARG);
        }
        let parsed = parse_winrt_type_recursive(trimmed)?;
        let mut flat = Vec::new();
        flatten_parsed_type(&parsed, &mut flat);
        Ok((flat, parsed))
    }

    /// Implements `wintypes.dll!RoCreatePropertySetSerializer`.
    pub fn ro_create_property_set_serializer(&mut self) -> PropertySetSerializer {
        let id = self.next_serializer_id;
        self.next_serializer_id += 1;
        PropertySetSerializer { serializer_id: id }
    }
}

fn split_namespace_and_type(full_name: &str) -> (String, String) {
    if let Some(pos) = full_name.rfind('.') {
        (full_name[..pos].to_string(), full_name[pos + 1..].to_string())
    } else {
        (String::new(), full_name.to_string())
    }
}

fn parse_winrt_type_recursive(input: &str) -> Result<ParsedWinRtType, HResult> {
    let s = input.trim();
    if s.is_empty() {
        return Err(RO_E_METADATA_INVALID_TYPE_FORMAT);
    }

    if let Some(open_idx) = s.find('<') {
        if !s.ends_with('>') {
            return Err(RO_E_METADATA_INVALID_TYPE_FORMAT);
        }
        let base = s[..open_idx].trim();
        if base.is_empty() || base.contains('>') || base.contains(',') {
            return Err(RO_E_METADATA_INVALID_TYPE_FORMAT);
        }
        let inner = &s[open_idx + 1..s.len() - 1];
        if inner.trim().is_empty() {
            return Err(RO_E_METADATA_INVALID_TYPE_FORMAT);
        }

        let mut args = Vec::new();
        let mut depth = 0usize;
        let mut start = 0usize;
        for (i, ch) in inner.char_indices() {
            match ch {
                '<' => depth += 1,
                '>' => {
                    if depth == 0 {
                        return Err(RO_E_METADATA_INVALID_TYPE_FORMAT);
                    }
                    depth -= 1;
                }
                ',' if depth == 0 => {
                    let arg_str = inner[start..i].trim();
                    args.push(parse_winrt_type_recursive(arg_str)?);
                    start = i + 1;
                }
                _ => {}
            }
        }
        if depth != 0 {
            return Err(RO_E_METADATA_INVALID_TYPE_FORMAT);
        }
        let last_arg = inner[start..].trim();
        args.push(parse_winrt_type_recursive(last_arg)?);

        Ok(ParsedWinRtType {
            raw_name: s.to_string(),
            base_name: base.to_string(),
            generic_args: args,
        })
    } else {
        if s.contains('>') || s.contains(',') {
            return Err(RO_E_METADATA_INVALID_TYPE_FORMAT);
        }
        Ok(ParsedWinRtType {
            raw_name: s.to_string(),
            base_name: s.to_string(),
            generic_args: Vec::new(),
        })
    }
}

fn flatten_parsed_type(parsed: &ParsedWinRtType, out: &mut Vec<String>) {
    if parsed.generic_args.is_empty() {
        out.push(parsed.base_name.clone());
    } else {
        // WinRT RoParseTypeName uses backtick-arity for parameterized base names.
        out.push(format!("{}`{}", parsed.base_name, parsed.generic_args.len()));
        for arg in &parsed.generic_args {
            flatten_parsed_type(arg, out);
        }
    }
}

// -----------------------------------------------------------------------------
// twinapi.dll + twinapi.appcore.dll + coremessaging.dll + coreuicomponents.dll
// + windows.ui.dll + windows.ui.xaml.dll + textinputframework.dll + inputhost.dll
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DispatcherQueueThreadType {
    Dedicated = 1,
    Current = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DispatcherQueueApartmentType {
    None = 0,
    Asta = 1,
    Sta = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DispatcherQueuePriority {
    Low = -10,
    Normal = 0,
    High = 10,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DispatcherQueueOptions {
    pub thread_type: DispatcherQueueThreadType,
    pub apartment_type: DispatcherQueueApartmentType,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QueuedWorkItem {
    pub id: u64,
    pub priority: DispatcherQueuePriority,
    pub label: String,
}

#[derive(Debug, Clone)]
pub struct DispatcherQueueController {
    pub controller_id: u32,
    pub options: DispatcherQueueOptions,
    pub shutdown: bool,
    pending_high: VecDeque<QueuedWorkItem>,
    pending_normal: VecDeque<QueuedWorkItem>,
    pending_low: VecDeque<QueuedWorkItem>,
    executed: Vec<u64>,
    next_work_id: u64,
}

impl DispatcherQueueController {
    pub fn try_enqueue(&mut self, label: &str) -> Result<u64, HResult> {
        self.try_enqueue_with_priority(DispatcherQueuePriority::Normal, label)
    }

    pub fn try_enqueue_with_priority(
        &mut self,
        priority: DispatcherQueuePriority,
        label: &str,
    ) -> Result<u64, HResult> {
        if self.shutdown {
            return Err(RO_E_CLOSED);
        }
        let id = self.next_work_id;
        self.next_work_id += 1;
        let item = QueuedWorkItem {
            id,
            priority,
            label: label.to_string(),
        };
        match priority {
            DispatcherQueuePriority::High => self.pending_high.push_back(item),
            DispatcherQueuePriority::Normal => self.pending_normal.push_back(item),
            DispatcherQueuePriority::Low => self.pending_low.push_back(item),
        }
        Ok(id)
    }

    pub fn pump_one(&mut self) -> Option<QueuedWorkItem> {
        let item = self
            .pending_high
            .pop_front()
            .or_else(|| self.pending_normal.pop_front())
            .or_else(|| self.pending_low.pop_front())?;
        self.executed.push(item.id);
        Some(item)
    }

    pub fn pump_all(&mut self) -> Vec<QueuedWorkItem> {
        let mut drained = Vec::new();
        while let Some(item) = self.pump_one() {
            drained.push(item);
        }
        drained
    }

    pub fn pending_count(&self) -> usize {
        self.pending_high.len() + self.pending_normal.len() + self.pending_low.len()
    }

    pub fn executed_ids(&self) -> &[u64] {
        &self.executed
    }

    pub fn shutdown_queue_async(&mut self) -> Vec<QueuedWorkItem> {
        let remaining = self.pump_all();
        self.shutdown = true;
        remaining
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct RectF {
    pub x: f32,
    pub y: f32,
    pub width: f32,
    pub height: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub enum CoreWindowEvent {
    Activated { active: bool },
    SizeChanged { width: f32, height: f32 },
    VisibilityChanged { visible: bool },
    PointerPressed { pointer_id: u32, x: f32, y: f32 },
    PointerMoved { pointer_id: u32, x: f32, y: f32 },
    PointerReleased { pointer_id: u32, x: f32, y: f32 },
    KeyDown { virtual_key: u32 },
    KeyUp { virtual_key: u32 },
    CharacterReceived { key_code: char },
    Closed,
}

#[derive(Debug, Clone)]
pub struct CoreWindowState {
    pub window_id: u32,
    pub bounds: RectF,
    pub visible: bool,
    pub activated: bool,
    pub closed: bool,
    pub pointer_position: (f32, f32),
    pub event_queue: VecDeque<CoreWindowEvent>,
    pub processed_events: Vec<CoreWindowEvent>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplicationViewMode {
    Default,
    CompactOverlay,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DisplayOrientation {
    Landscape,
    Portrait,
    LandscapeFlipped,
    PortraitFlipped,
}

#[derive(Debug, Clone, PartialEq)]
pub struct DisplayInformation {
    pub logical_dpi: f32,
    pub raw_pixels_per_view_pixel: f32,
    pub resolution_scale_percent: u32,
    pub screen_width_raw_px: u32,
    pub screen_height_raw_px: u32,
    pub orientation: DisplayOrientation,
    pub stereo_enabled: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApplicationViewInfo {
    pub view_id: u32,
    pub title: String,
    pub is_full_screen_mode: bool,
    pub view_mode: ApplicationViewMode,
    pub visible_bounds: RectF,
    pub preferred_min_size: (f32, f32),
    pub display: DisplayInformation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AppTheme {
    Light,
    Dark,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UserInteractionMode {
    Mouse,
    Touch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UIColorType {
    Background,
    Foreground,
    Accent,
    AccentLight1,
    AccentDark1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RgbaColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

#[derive(Debug, Clone, PartialEq)]
pub struct UIViewSettingsInfo {
    pub interaction_mode: UserInteractionMode,
    pub theme: AppTheme,
    pub animations_enabled: bool,
    pub text_scale_factor: f32,
}

#[derive(Debug, Clone, PartialEq)]
pub struct XamlRootState {
    pub rasterization_scale: f32,
    pub size: (f32, f32),
    pub is_host_visible: bool,
    pub visual_element_count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextInputScope {
    Default,
    Url,
    EmailSmtpAddress,
    Number,
    Search,
    Password,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextCompositionState {
    pub target_window_id: u32,
    pub input_scope: TextInputScope,
    pub active: bool,
    pub composing_text: String,
    pub committed_history: Vec<String>,
    pub candidates: Vec<String>,
    pub cursor_offset: usize,
    pub input_host_connected: bool,
}

#[derive(Debug, Clone)]
pub struct TwinApiCoreUi {
    dispatchers: BTreeMap<u32, DispatcherQueueController>,
    windows: BTreeMap<u32, CoreWindowState>,
    views: BTreeMap<u32, ApplicationViewInfo>,
    ui_settings: UIViewSettingsInfo,
    accent_color: RgbaColor,
    xaml_root: XamlRootState,
    text_input: TextCompositionState,
    next_id: u32,
}

impl Default for TwinApiCoreUi {
    fn default() -> Self {
        Self::new()
    }
}

impl TwinApiCoreUi {
    pub fn new() -> Self {
        let mut mgr = Self {
            dispatchers: BTreeMap::new(),
            windows: BTreeMap::new(),
            views: BTreeMap::new(),
            ui_settings: UIViewSettingsInfo {
                interaction_mode: UserInteractionMode::Mouse,
                theme: AppTheme::Dark,
                animations_enabled: true,
                text_scale_factor: 1.0,
            },
            accent_color: RgbaColor {
                r: 0x00,
                g: 0x78,
                b: 0xD4,
                a: 0xFF,
            },
            xaml_root: XamlRootState {
                rasterization_scale: 1.0,
                size: (1280.0, 720.0),
                is_host_visible: true,
                visual_element_count: 1,
            },
            text_input: TextCompositionState {
                target_window_id: 1,
                input_scope: TextInputScope::Default,
                active: false,
                composing_text: String::new(),
                committed_history: Vec::new(),
                candidates: Vec::new(),
                cursor_offset: 0,
                input_host_connected: true,
            },
            next_id: 1,
        };
        // Create default primary CoreWindow + ApplicationView (id 1).
        let _ = mgr.create_core_window("vibeOS App", 1280.0, 720.0);
        mgr
    }

    /// Implements `coremessaging.dll!CreateDispatcherQueueController`.
    pub fn create_dispatcher_queue_controller(
        &mut self,
        options: DispatcherQueueOptions,
    ) -> Result<u32, HResult> {
        if options.thread_type == DispatcherQueueThreadType::Current
            && options.apartment_type == DispatcherQueueApartmentType::Asta
        {
            return Err(E_INVALIDARG);
        }
        let id = self.next_id;
        self.next_id += 1;
        self.dispatchers.insert(
            id,
            DispatcherQueueController {
                controller_id: id,
                options,
                shutdown: false,
                pending_high: VecDeque::new(),
                pending_normal: VecDeque::new(),
                pending_low: VecDeque::new(),
                executed: Vec::new(),
                next_work_id: 1,
            },
        );
        Ok(id)
    }

    pub fn dispatcher_mut(&mut self, controller_id: u32) -> Option<&mut DispatcherQueueController> {
        self.dispatchers.get_mut(&controller_id)
    }

    pub fn create_core_window(&mut self, title: &str, width: f32, height: f32) -> u32 {
        let id = self.next_id;
        self.next_id += 1;
        let bounds = RectF {
            x: 0.0,
            y: 0.0,
            width,
            height,
        };
        self.windows.insert(
            id,
            CoreWindowState {
                window_id: id,
                bounds,
                visible: true,
                activated: true,
                closed: false,
                pointer_position: (0.0, 0.0),
                event_queue: VecDeque::new(),
                processed_events: Vec::new(),
            },
        );
        self.views.insert(
            id,
            ApplicationViewInfo {
                view_id: id,
                title: title.to_string(),
                is_full_screen_mode: false,
                view_mode: ApplicationViewMode::Default,
                visible_bounds: bounds,
                preferred_min_size: (320.0, 200.0),
                display: DisplayInformation {
                    logical_dpi: 96.0,
                    raw_pixels_per_view_pixel: 1.0,
                    resolution_scale_percent: 100,
                    screen_width_raw_px: 1920,
                    screen_height_raw_px: 1080,
                    orientation: DisplayOrientation::Landscape,
                    stereo_enabled: false,
                },
            },
        );
        id
    }

    /// Routes an event into a `CoreWindow` (`windows.ui.dll` / `twinapi.appcore.dll`).
    pub fn post_core_window_event(
        &mut self,
        window_id: u32,
        event: CoreWindowEvent,
    ) -> Result<(), HResult> {
        let win = self.windows.get_mut(&window_id).ok_or(E_INVALIDARG)?;
        if win.closed {
            return Err(RO_E_CLOSED);
        }
        win.event_queue.push_back(event);
        Ok(())
    }

    /// Processes all queued `CoreWindow` events and updates window/view state.
    pub fn process_core_window_events(
        &mut self,
        window_id: u32,
    ) -> Result<Vec<CoreWindowEvent>, HResult> {
        let win = self.windows.get_mut(&window_id).ok_or(E_INVALIDARG)?;
        let mut handled = Vec::new();
        while let Some(ev) = win.event_queue.pop_front() {
            match &ev {
                CoreWindowEvent::Activated { active } => win.activated = *active,
                CoreWindowEvent::SizeChanged { width, height } => {
                    win.bounds.width = *width;
                    win.bounds.height = *height;
                    if let Some(view) = self.views.get_mut(&window_id) {
                        view.visible_bounds.width = *width;
                        view.visible_bounds.height = *height;
                    }
                    self.xaml_root.size = (*width, *height);
                }
                CoreWindowEvent::VisibilityChanged { visible } => {
                    win.visible = *visible;
                    self.xaml_root.is_host_visible = *visible;
                }
                CoreWindowEvent::PointerPressed { x, y, .. }
                | CoreWindowEvent::PointerMoved { x, y, .. }
                | CoreWindowEvent::PointerReleased { x, y, .. } => {
                    win.pointer_position = (*x, *y);
                }
                CoreWindowEvent::Closed => {
                    win.closed = true;
                    win.visible = false;
                }
                CoreWindowEvent::KeyDown { .. }
                | CoreWindowEvent::KeyUp { .. }
                | CoreWindowEvent::CharacterReceived { .. } => {}
            }
            win.processed_events.push(ev.clone());
            handled.push(ev);
        }
        Ok(handled)
    }

    pub fn core_window(&self, window_id: u32) -> Option<&CoreWindowState> {
        self.windows.get(&window_id)
    }

    pub fn application_view(&self, view_id: u32) -> Option<&ApplicationViewInfo> {
        self.views.get(&view_id)
    }

    pub fn try_enter_full_screen_mode(&mut self, view_id: u32) -> Result<bool, HResult> {
        let view = self.views.get_mut(&view_id).ok_or(E_INVALIDARG)?;
        view.is_full_screen_mode = true;
        view.visible_bounds = RectF {
            x: 0.0,
            y: 0.0,
            width: view.display.screen_width_raw_px as f32 / view.display.raw_pixels_per_view_pixel,
            height: view.display.screen_height_raw_px as f32
                / view.display.raw_pixels_per_view_pixel,
        };
        Ok(true)
    }

    pub fn exit_full_screen_mode(&mut self, view_id: u32) -> Result<(), HResult> {
        let view = self.views.get_mut(&view_id).ok_or(E_INVALIDARG)?;
        view.is_full_screen_mode = false;
        if let Some(win) = self.windows.get(&view_id) {
            view.visible_bounds = win.bounds;
        }
        Ok(())
    }

    pub fn set_display_dpi(&mut self, view_id: u32, logical_dpi: f32) -> Result<(), HResult> {
        if logical_dpi < 72.0 || logical_dpi > 480.0 {
            return Err(E_INVALIDARG);
        }
        let view = self.views.get_mut(&view_id).ok_or(E_INVALIDARG)?;
        let scale = logical_dpi / 96.0;
        view.display.logical_dpi = logical_dpi;
        view.display.raw_pixels_per_view_pixel = scale;
        view.display.resolution_scale_percent = (scale * 100.0).round() as u32;
        self.xaml_root.rasterization_scale = scale;
        Ok(())
    }

    /// `UIViewSettings` + `UISettings` theme detection (`windows.ui.dll` / `twinapi.appcore.dll`).
    pub fn ui_view_settings(&self) -> &UIViewSettingsInfo {
        &self.ui_settings
    }

    pub fn set_app_theme(&mut self, theme: AppTheme) {
        self.ui_settings.theme = theme;
    }

    pub fn set_interaction_mode(&mut self, mode: UserInteractionMode) {
        self.ui_settings.interaction_mode = mode;
    }

    pub fn is_dark_theme(&self) -> bool {
        self.ui_settings.theme == AppTheme::Dark
    }

    pub fn get_ui_color_value(&self, color_type: UIColorType) -> RgbaColor {
        match color_type {
            UIColorType::Background => match self.ui_settings.theme {
                AppTheme::Dark => RgbaColor {
                    r: 0x00,
                    g: 0x00,
                    b: 0x00,
                    a: 0xFF,
                },
                AppTheme::Light => RgbaColor {
                    r: 0xFF,
                    g: 0xFF,
                    b: 0xFF,
                    a: 0xFF,
                },
            },
            UIColorType::Foreground => match self.ui_settings.theme {
                AppTheme::Dark => RgbaColor {
                    r: 0xFF,
                    g: 0xFF,
                    b: 0xFF,
                    a: 0xFF,
                },
                AppTheme::Light => RgbaColor {
                    r: 0x00,
                    g: 0x00,
                    b: 0x00,
                    a: 0xFF,
                },
            },
            UIColorType::Accent => self.accent_color,
            UIColorType::AccentLight1 => RgbaColor {
                r: self.accent_color.r.saturating_add(40),
                g: self.accent_color.g.saturating_add(40),
                b: self.accent_color.b.saturating_add(40),
                a: 0xFF,
            },
            UIColorType::AccentDark1 => RgbaColor {
                r: self.accent_color.r.saturating_sub(32),
                g: self.accent_color.g.saturating_sub(32),
                b: self.accent_color.b.saturating_sub(32),
                a: 0xFF,
            },
        }
    }

    pub fn xaml_root(&self) -> &XamlRootState {
        &self.xaml_root
    }

    pub fn attach_xaml_visual_elements(&mut self, count: u32) {
        self.xaml_root.visual_element_count =
            self.xaml_root.visual_element_count.saturating_add(count);
    }

    /// `textinputframework.dll` + `inputhost.dll` composition bridge.
    pub fn text_input_start_composition(
        &mut self,
        target_window_id: u32,
        scope: TextInputScope,
    ) -> Result<(), HResult> {
        if !self.windows.contains_key(&target_window_id) {
            return Err(E_INVALIDARG);
        }
        self.text_input.target_window_id = target_window_id;
        self.text_input.input_scope = scope;
        self.text_input.active = true;
        self.text_input.composing_text.clear();
        self.text_input.candidates.clear();
        self.text_input.cursor_offset = 0;
        Ok(())
    }

    pub fn text_input_update_composition(
        &mut self,
        composing: &str,
        candidates: &[&str],
    ) -> Result<(), HResult> {
        if !self.text_input.active {
            return Err(E_FAIL);
        }
        self.text_input.composing_text = composing.to_string();
        self.text_input.cursor_offset = composing.chars().count();
        self.text_input.candidates = candidates.iter().map(|s| (*s).to_string()).collect();
        Ok(())
    }

    /// Commits active IME composition and routes `CharacterReceived` events to the target `CoreWindow`.
    pub fn text_input_commit_composition(&mut self, final_text: Option<&str>) -> Result<String, HResult> {
        if !self.text_input.active {
            return Err(E_FAIL);
        }
        let committed = final_text
            .map(|s| s.to_string())
            .unwrap_or_else(|| self.text_input.composing_text.clone());
        self.text_input.active = false;
        self.text_input.composing_text.clear();
        self.text_input.candidates.clear();
        self.text_input.cursor_offset = 0;
        self.text_input.committed_history.push(committed.clone());

        let target_id = self.text_input.target_window_id;
        for ch in committed.chars() {
            let _ = self.post_core_window_event(
                target_id,
                CoreWindowEvent::CharacterReceived { key_code: ch },
            );
        }
        Ok(committed)
    }

    pub fn text_input_cancel_composition(&mut self) {
        self.text_input.active = false;
        self.text_input.composing_text.clear();
        self.text_input.candidates.clear();
        self.text_input.cursor_offset = 0;
    }

    pub fn text_input_state(&self) -> &TextCompositionState {
        &self.text_input
    }
}

// -----------------------------------------------------------------------------
// windows.storage.dll: WindowsStorageRuntime
// -----------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CreationCollisionOption {
    GenerateUniqueName,
    ReplaceExisting,
    FailIfExists,
    OpenIfExists,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KnownFolderId {
    DocumentsLibrary,
    PicturesLibrary,
    MusicLibrary,
    VideosLibrary,
    Downloads,
    Desktop,
    AppCaptures,
    SavedPictures,
    CameraRoll,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageFile {
    pub name: String,
    pub path: String,
    pub content_type: String,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StorageFolder {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ApplicationDataState {
    pub package_family_name: String,
    pub local_folder: StorageFolder,
    pub roaming_folder: StorageFolder,
    pub temporary_folder: StorageFolder,
    pub local_cache_folder: StorageFolder,
    pub local_settings: BTreeMap<String, PropertyValue>,
    pub roaming_settings: BTreeMap<String, PropertyValue>,
}

#[derive(Debug, Clone)]
pub struct WindowsStorageRuntime {
    user_name: String,
    folders: BTreeMap<String, StorageFolder>,
    files: BTreeMap<String, StorageFile>,
    current_app_data: ApplicationDataState,
}

impl Default for WindowsStorageRuntime {
    fn default() -> Self {
        Self::new("User", "vibeOS.DefaultApp_8wekyb3d8bbwe")
    }
}

impl WindowsStorageRuntime {
    pub fn new(user_name: &str, package_family_name: &str) -> Self {
        let base_pkg = format!(
            "C:\\Users\\{}\\AppData\\Local\\Packages\\{}",
            user_name, package_family_name
        );
        let local = StorageFolder {
            name: "LocalState".to_string(),
            path: format!("{}\\LocalState", base_pkg),
        };
        let roaming = StorageFolder {
            name: "RoamingState".to_string(),
            path: format!("{}\\RoamingState", base_pkg),
        };
        let temp = StorageFolder {
            name: "TempState".to_string(),
            path: format!("{}\\TempState", base_pkg),
        };
        let cache = StorageFolder {
            name: "LocalCache".to_string(),
            path: format!("{}\\LocalCache", base_pkg),
        };

        let mut rt = Self {
            user_name: user_name.to_string(),
            folders: BTreeMap::new(),
            files: BTreeMap::new(),
            current_app_data: ApplicationDataState {
                package_family_name: package_family_name.to_string(),
                local_folder: local.clone(),
                roaming_folder: roaming.clone(),
                temporary_folder: temp.clone(),
                local_cache_folder: cache.clone(),
                local_settings: BTreeMap::new(),
                roaming_settings: BTreeMap::new(),
            },
        };

        // Seed application data folders and standard known folders.
        for f in [local, roaming, temp, cache] {
            rt.ensure_folder_record(&f.path);
        }
        for kf in [
            KnownFolderId::DocumentsLibrary,
            KnownFolderId::PicturesLibrary,
            KnownFolderId::MusicLibrary,
            KnownFolderId::VideosLibrary,
            KnownFolderId::Downloads,
            KnownFolderId::Desktop,
            KnownFolderId::AppCaptures,
            KnownFolderId::SavedPictures,
            KnownFolderId::CameraRoll,
        ] {
            let p = rt.known_folder_path(kf);
            rt.ensure_folder_record(&p);
        }
        rt
    }

    fn normalize_key(path: &str) -> String {
        path.trim_end_matches('\\').to_ascii_lowercase()
    }

    fn ensure_folder_record(&mut self, path: &str) -> StorageFolder {
        let clean = path.trim_end_matches('\\').to_string();
        let name = clean
            .rsplit('\\')
            .next()
            .unwrap_or(&clean)
            .to_string();
        let folder = StorageFolder {
            name,
            path: clean.clone(),
        };
        self.folders.insert(Self::normalize_key(&clean), folder.clone());
        folder
    }

    fn known_folder_path(&self, id: KnownFolderId) -> String {
        let u = &self.user_name;
        match id {
            KnownFolderId::DocumentsLibrary => format!("C:\\Users\\{}\\Documents", u),
            KnownFolderId::PicturesLibrary => format!("C:\\Users\\{}\\Pictures", u),
            KnownFolderId::MusicLibrary => format!("C:\\Users\\{}\\Music", u),
            KnownFolderId::VideosLibrary => format!("C:\\Users\\{}\\Videos", u),
            KnownFolderId::Downloads => format!("C:\\Users\\{}\\Downloads", u),
            KnownFolderId::Desktop => format!("C:\\Users\\{}\\Desktop", u),
            KnownFolderId::AppCaptures => format!("C:\\Users\\{}\\Videos\\Captures", u),
            KnownFolderId::SavedPictures => format!("C:\\Users\\{}\\Pictures\\Saved Pictures", u),
            KnownFolderId::CameraRoll => format!("C:\\Users\\{}\\Pictures\\Camera Roll", u),
        }
    }

    /// `Windows.Storage.ApplicationData::Current`.
    pub fn application_data_current(&self) -> &ApplicationDataState {
        &self.current_app_data
    }

    pub fn application_data_current_mut(&mut self) -> &mut ApplicationDataState {
        &mut self.current_app_data
    }

    /// `Windows.Storage.KnownFolders`.
    pub fn get_known_folder(&self, id: KnownFolderId) -> StorageFolder {
        let path = self.known_folder_path(id);
        self.folders
            .get(&Self::normalize_key(&path))
            .cloned()
            .unwrap_or_else(|| StorageFolder {
                name: path.rsplit('\\').next().unwrap_or("").to_string(),
                path,
            })
    }

    pub fn create_folder(
        &mut self,
        parent_path: &str,
        folder_name: &str,
        option: CreationCollisionOption,
    ) -> Result<StorageFolder, HResult> {
        if folder_name.is_empty() || folder_name.contains('\\') || folder_name.contains('/') {
            return Err(E_INVALIDARG);
        }
        let parent_key = Self::normalize_key(parent_path);
        if !self.folders.contains_key(&parent_key) {
            return Err(E_FILENOTFOUND);
        }

        let candidate = format!("{}\\{}", parent_path.trim_end_matches('\\'), folder_name);
        let key = Self::normalize_key(&candidate);
        if self.folders.contains_key(&key) {
            match option {
                CreationCollisionOption::FailIfExists => return Err(E_ALREADYEXISTS),
                CreationCollisionOption::OpenIfExists | CreationCollisionOption::ReplaceExisting => {
                    return Ok(self.folders[&key].clone());
                }
                CreationCollisionOption::GenerateUniqueName => {
                    for n in 2..=1000u32 {
                        let unique = format!(
                            "{}\\{} ({})",
                            parent_path.trim_end_matches('\\'),
                            folder_name,
                            n
                        );
                        if !self.folders.contains_key(&Self::normalize_key(&unique)) {
                            return Ok(self.ensure_folder_record(&unique));
                        }
                    }
                    return Err(E_FAIL);
                }
            }
        }
        Ok(self.ensure_folder_record(&candidate))
    }

    pub fn create_file(
        &mut self,
        parent_path: &str,
        file_name: &str,
        option: CreationCollisionOption,
    ) -> Result<StorageFile, HResult> {
        if file_name.is_empty() || file_name.contains('\\') || file_name.contains('/') {
            return Err(E_INVALIDARG);
        }
        let parent_key = Self::normalize_key(parent_path);
        if !self.folders.contains_key(&parent_key) {
            return Err(E_FILENOTFOUND);
        }

        let mut final_name = file_name.to_string();
        let mut candidate = format!("{}\\{}", parent_path.trim_end_matches('\\'), final_name);
        let mut key = Self::normalize_key(&candidate);

        if self.files.contains_key(&key) {
            match option {
                CreationCollisionOption::FailIfExists => return Err(E_ALREADYEXISTS),
                CreationCollisionOption::OpenIfExists => return Ok(self.files[&key].clone()),
                CreationCollisionOption::ReplaceExisting => {}
                CreationCollisionOption::GenerateUniqueName => {
                    let (stem, ext) = split_stem_ext(file_name);
                    let mut found = false;
                    for n in 2..=1000u32 {
                        let next_name = if ext.is_empty() {
                            format!("{} ({})", stem, n)
                        } else {
                            format!("{} ({}).{}", stem, n, ext)
                        };
                        let next_path =
                            format!("{}\\{}", parent_path.trim_end_matches('\\'), next_name);
                        let next_key = Self::normalize_key(&next_path);
                        if !self.files.contains_key(&next_key) {
                            final_name = next_name;
                            candidate = next_path;
                            key = next_key;
                            found = true;
                            break;
                        }
                    }
                    if !found {
                        return Err(E_FAIL);
                    }
                }
            }
        }

        let file = StorageFile {
            content_type: guess_content_type(&final_name).to_string(),
            name: final_name,
            path: candidate,
            data: Vec::new(),
        };
        self.files.insert(key, file.clone());
        Ok(file)
    }

    pub fn write_text(&mut self, file_path: &str, content: &str) -> Result<(), HResult> {
        let key = Self::normalize_key(file_path);
        let file = self.files.get_mut(&key).ok_or(E_FILENOTFOUND)?;
        file.data = content.as_bytes().to_vec();
        Ok(())
    }

    pub fn read_text(&self, file_path: &str) -> Result<String, HResult> {
        let key = Self::normalize_key(file_path);
        let file = self.files.get(&key).ok_or(E_FILENOTFOUND)?;
        String::from_utf8(file.data.clone()).map_err(|_| E_INVALIDARG)
    }

    pub fn get_file(&self, parent_path: &str, file_name: &str) -> Result<StorageFile, HResult> {
        let full = format!("{}\\{}", parent_path.trim_end_matches('\\'), file_name);
        self.files
            .get(&Self::normalize_key(&full))
            .cloned()
            .ok_or(E_FILENOTFOUND)
    }

    pub fn get_files(&self, parent_path: &str) -> Result<Vec<StorageFile>, HResult> {
        let parent_key = Self::normalize_key(parent_path);
        if !self.folders.contains_key(&parent_key) {
            return Err(E_FILENOTFOUND);
        }
        let prefix = format!("{}\\", parent_key);
        let mut out = Vec::new();
        for (k, file) in &self.files {
            if let Some(rest) = k.strip_prefix(&prefix) {
                if !rest.contains('\\') {
                    out.push(file.clone());
                }
            }
        }
        Ok(out)
    }

    pub fn get_folders(&self, parent_path: &str) -> Result<Vec<StorageFolder>, HResult> {
        let parent_key = Self::normalize_key(parent_path);
        if !self.folders.contains_key(&parent_key) {
            return Err(E_FILENOTFOUND);
        }
        let prefix = format!("{}\\", parent_key);
        let mut out = Vec::new();
        for (k, folder) in &self.folders {
            if let Some(rest) = k.strip_prefix(&prefix) {
                if !rest.contains('\\') {
                    out.push(folder.clone());
                }
            }
        }
        Ok(out)
    }

    pub fn delete_file(&mut self, file_path: &str) -> Result<(), HResult> {
        let key = Self::normalize_key(file_path);
        self.files.remove(&key).map(|_| ()).ok_or(E_FILENOTFOUND)
    }
}

fn split_stem_ext(file_name: &str) -> (&str, &str) {
    if let Some(pos) = file_name.rfind('.') {
        (&file_name[..pos], &file_name[pos + 1..])
    } else {
        (file_name, "")
    }
}

fn guess_content_type(file_name: &str) -> &'static str {
    let ext = split_stem_ext(file_name).1.to_ascii_lowercase();
    match ext.as_str() {
        "txt" | "log" => "text/plain",
        "json" => "application/json",
        "xml" => "application/xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "mp4" => "video/mp4",
        "mp3" => "audio/mpeg",
        _ => "application/octet-stream",
    }
}
