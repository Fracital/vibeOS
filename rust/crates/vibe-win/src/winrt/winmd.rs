//! Minimal ECMA-335 `.winmd` Metadata Registry for Windows 11 WinRT.
//!
//! Indexes namespaces, `TypeDef` entries (`RuntimeClass`, `Interface`,
//! `Struct`, `Enum`, `Delegate`), GUID/IID lookup, method signatures,
//! `RoResolveNamespace` queries, and ECMA-335 `BSJB` metadata root header
//! inspection.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use super::{E_INVALIDARG, Guid, HResult, RO_E_METADATA_NAME_NOT_FOUND};

/// ECMA-335 CLI metadata root signature (`"BSJB"` little-endian `0x424A5342`).
pub const ECMA335_BSJB_SIGNATURE: u32 = 0x424A_5342;

/// ECMA-335 `TypeAttributes` bitflags.
pub const TYPE_ATTR_PUBLIC: u32 = 0x0000_0001;
pub const TYPE_ATTR_INTERFACE: u32 = 0x0000_0020;
pub const TYPE_ATTR_ABSTRACT: u32 = 0x0000_0080;
pub const TYPE_ATTR_SEALED: u32 = 0x0000_0100;
pub const TYPE_ATTR_WINDOWS_RUNTIME: u32 = 0x0000_4000;

/// Parsed ECMA-335 CLI metadata root header (`BSJB`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ecma335Header {
    pub major_version: u16,
    pub minor_version: u16,
    pub version_string: String,
    pub stream_count: u16,
    pub stream_names: Vec<String>,
}

/// Parses an ECMA-335 metadata root (`BSJB`) block from raw `.winmd` bytes.
pub fn parse_bsjb_header(data: &[u8]) -> Option<Ecma335Header> {
    if data.len() < 20 {
        return None;
    }
    let sig = u32::from_le_bytes([data[0], data[1], data[2], data[3]]);
    if sig != ECMA335_BSJB_SIGNATURE {
        return None;
    }
    let major_version = u16::from_le_bytes([data[4], data[5]]);
    let minor_version = u16::from_le_bytes([data[6], data[7]]);
    // Bytes 8..12 are reserved (0).
    let ver_len = u32::from_le_bytes([data[12], data[13], data[14], data[15]]) as usize;
    let ver_end = 16usize.checked_add(ver_len)?;
    if ver_end.checked_add(4)? > data.len() {
        return None;
    }
    let raw_ver = &data[16..ver_end];
    let trimmed_ver = raw_ver
        .iter()
        .position(|&b| b == 0)
        .map(|idx| &raw_ver[..idx])
        .unwrap_or(raw_ver);
    let version_string = String::from_utf8_lossy(trimmed_ver).into_owned();

    // Flags (2 bytes) + Streams count (2 bytes) follow the padded version string.
    let stream_count = u16::from_le_bytes([data[ver_end + 2], data[ver_end + 3]]);
    let mut cursor = ver_end + 4;
    let mut stream_names = Vec::with_capacity(stream_count as usize);

    for _ in 0..stream_count {
        if cursor.checked_add(8)? > data.len() {
            return None;
        }
        // Offset (4 bytes) + Size (4 bytes)
        cursor += 8;
        let name_start = cursor;
        let nul_rel = data[name_start..].iter().position(|&b| b == 0)?;
        let name = String::from_utf8_lossy(&data[name_start..name_start + nul_rel]).into_owned();
        stream_names.push(name);
        // Advance past NUL and align to 4-byte boundary.
        let name_with_nul = nul_rel + 1;
        let aligned = (name_with_nul + 3) & !3;
        cursor = name_start.checked_add(aligned)?;
        if cursor > data.len() {
            return None;
        }
    }

    Some(Ecma335Header {
        major_version,
        minor_version,
        version_string,
        stream_count,
        stream_names,
    })
}

/// Classification of a WinRT `.winmd` `TypeDef`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TypeDefKind {
    RuntimeClass,
    Interface,
    Struct,
    Enum,
    Delegate,
}

/// Single parameter in a WinRT method signature.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MethodParam {
    pub name: String,
    pub type_name: String,
    pub is_out: bool,
    pub is_retval: bool,
}

impl MethodParam {
    pub fn input(name: &str, type_name: &str) -> Self {
        Self {
            name: name.to_string(),
            type_name: type_name.to_string(),
            is_out: false,
            is_retval: false,
        }
    }

    pub fn out_retval(name: &str, type_name: &str) -> Self {
        Self {
            name: name.to_string(),
            type_name: type_name.to_string(),
            is_out: true,
            is_retval: true,
        }
    }
}

/// WinRT method signature descriptor inside a `TypeDef`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MethodSig {
    pub name: String,
    pub return_type: String,
    pub params: Vec<MethodParam>,
    pub is_static: bool,
    pub vtable_slot: u16,
}

/// Minimal ECMA-335 `TypeDef` metadata record.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TypeDef {
    /// ECMA-335 TypeDef metadata token (`0x0200_xxxx`).
    pub token: u32,
    pub namespace: String,
    pub name: String,
    pub kind: TypeDefKind,
    pub flags: u32,
    pub guid: Option<Guid>,
    pub base_type: Option<String>,
    pub interfaces: Vec<String>,
    pub methods: Vec<MethodSig>,
    pub enum_values: Vec<(String, i64)>,
    pub fields: Vec<(String, String)>,
    pub winmd_file: String,
}

impl TypeDef {
    /// Returns the fully qualified WinRT type name (`Namespace.Name`).
    pub fn full_name(&self) -> String {
        if self.namespace.is_empty() {
            self.name.clone()
        } else {
            format!("{}.{}", self.namespace, self.name)
        }
    }
}

/// Result returned by `WinMdRegistry::ro_resolve_namespace`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolveNamespaceResult {
    pub meta_data_file_paths: Vec<String>,
    pub sub_namespaces: Vec<String>,
}

/// Default Windows 11 system WinMetadata directory.
pub const DEFAULT_WINMETADATA_DIR: &str = r"C:\Windows\System32\WinMetadata";

/// Minimal ECMA-335 `.winmd` metadata registry for Windows 11 WinRT queries.
#[derive(Debug, Default)]
pub struct WinMdRegistry {
    next_token_rid: u32,
    types_by_full_name: BTreeMap<String, TypeDef>,
    types_by_guid: HashMap<Guid, String>,
    namespaces: BTreeMap<String, Vec<String>>,
    winmd_files_by_namespace: BTreeMap<String, BTreeSet<String>>,
}

impl WinMdRegistry {
    /// Creates a `WinMdRegistry` pre-populated with core Windows 11 WinRT
    /// namespaces, interfaces, runtime classes, structs, enums, and delegates.
    pub fn new() -> Self {
        let mut reg = Self {
            next_token_rid: 1,
            types_by_full_name: BTreeMap::new(),
            types_by_guid: HashMap::new(),
            namespaces: BTreeMap::new(),
            winmd_files_by_namespace: BTreeMap::new(),
        };
        reg.seed_win11_metadata();
        reg
    }

    fn alloc_token(&mut self) -> u32 {
        let tok = 0x0200_0000 | self.next_token_rid;
        self.next_token_rid += 1;
        tok
    }

    /// Registers a `TypeDef` in the namespace, full-name, and GUID indices.
    pub fn register_type(&mut self, mut typedef: TypeDef) {
        if typedef.token == 0 {
            typedef.token = self.alloc_token();
        }
        let full = typedef.full_name();
        if let Some(guid) = typedef.guid {
            self.types_by_guid.insert(guid, full.clone());
        }
        self.namespaces
            .entry(typedef.namespace.clone())
            .or_default()
            .push(full.clone());
        self.winmd_files_by_namespace
            .entry(typedef.namespace.clone())
            .or_default()
            .insert(typedef.winmd_file.clone());
        self.types_by_full_name.insert(full, typedef);
    }

    /// Looks up a `TypeDef` by fully qualified name (for example
    /// `"Windows.System.DispatcherQueue"`).
    pub fn get_type(&self, full_name: &str) -> Option<&TypeDef> {
        self.types_by_full_name.get(full_name)
    }

    /// Looks up a `TypeDef` by its interface or delegate GUID/IID.
    pub fn get_type_by_guid(&self, guid: Guid) -> Option<&TypeDef> {
        let full = self.types_by_guid.get(&guid)?;
        self.types_by_full_name.get(full)
    }

    /// Returns the GUID/IID associated with `full_name`, if present.
    pub fn get_guid_for_type(&self, full_name: &str) -> Option<Guid> {
        self.types_by_full_name.get(full_name).and_then(|t| t.guid)
    }

    /// Lists all `TypeDef`s directly in `namespace`.
    pub fn list_types_in_namespace(&self, namespace: &str) -> Vec<&TypeDef> {
        match self.namespaces.get(namespace) {
            Some(names) => names
                .iter()
                .filter_map(|n| self.types_by_full_name.get(n))
                .collect(),
            None => Vec::new(),
        }
    }

    /// Finds a method signature by type full name and method name.
    pub fn get_method(&self, full_name: &str, method_name: &str) -> Option<&MethodSig> {
        self.types_by_full_name
            .get(full_name)?
            .methods
            .iter()
            .find(|m| m.name == method_name)
    }

    /// Returns total registered `TypeDef` count.
    pub fn type_count(&self) -> usize {
        self.types_by_full_name.len()
    }

    /// `RoResolveNamespace`: resolves a WinRT namespace into its `.winmd`
    /// metadata file paths and immediate child sub-namespaces.
    pub fn ro_resolve_namespace(
        &self,
        namespace: &str,
        windows_meta_data_dir: Option<&str>,
    ) -> Result<ResolveNamespaceResult, HResult> {
        if namespace.is_empty() || namespace.starts_with('.') || namespace.ends_with('.') {
            return Err(E_INVALIDARG);
        }

        let base_dir = windows_meta_data_dir.unwrap_or(DEFAULT_WINMETADATA_DIR);
        let prefix = format!("{namespace}.");

        let mut files: BTreeSet<String> = BTreeSet::new();
        let mut sub_ns: BTreeSet<String> = BTreeSet::new();
        let mut found = false;

        if let Some(exact_files) = self.winmd_files_by_namespace.get(namespace) {
            found = true;
            for f in exact_files {
                files.insert(format!(r"{base_dir}\{f}"));
            }
        }

        for ns in self.namespaces.keys() {
            if let Some(rest) = ns.strip_prefix(&prefix) {
                found = true;
                let child = rest.split('.').next().unwrap_or(rest);
                if !child.is_empty() {
                    sub_ns.insert(child.to_string());
                }
            }
        }

        if !found {
            return Err(RO_E_METADATA_NAME_NOT_FOUND);
        }

        Ok(ResolveNamespaceResult {
            meta_data_file_paths: files.into_iter().collect(),
            sub_namespaces: sub_ns.into_iter().collect(),
        })
    }

    fn seed_win11_metadata(&mut self) {
        // Windows.Foundation
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.Foundation".into(),
            name: "IStringable".into(),
            kind: TypeDefKind::Interface,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_INTERFACE | TYPE_ATTR_ABSTRACT | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x9636_9F54,
                0x8EB6,
                0x48F0,
                [0xAB, 0xCE, 0xC1, 0xB2, 0x11, 0xE6, 0x27, 0xC3],
            )),
            base_type: None,
            interfaces: Vec::new(),
            methods: vec![MethodSig {
                name: "ToString".into(),
                return_type: "HSTRING".into(),
                params: vec![MethodParam::out_retval("value", "HSTRING")],
                is_static: false,
                vtable_slot: 6,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.Foundation.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.Foundation".into(),
            name: "IClosable".into(),
            kind: TypeDefKind::Interface,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_INTERFACE | TYPE_ATTR_ABSTRACT | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x30D5_A829,
                0x7FA4,
                0x4026,
                [0x83, 0xBB, 0xD7, 0x5B, 0xAE, 0x4E, 0xA9, 0x9E],
            )),
            base_type: None,
            interfaces: Vec::new(),
            methods: vec![MethodSig {
                name: "Close".into(),
                return_type: "Void".into(),
                params: Vec::new(),
                is_static: false,
                vtable_slot: 6,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.Foundation.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.Foundation".into(),
            name: "Rect".into(),
            kind: TypeDefKind::Struct,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: None,
            base_type: Some("System.ValueType".into()),
            interfaces: Vec::new(),
            methods: Vec::new(),
            enum_values: Vec::new(),
            fields: vec![
                ("X".into(), "Single".into()),
                ("Y".into(), "Single".into()),
                ("Width".into(), "Single".into()),
                ("Height".into(), "Single".into()),
            ],
            winmd_file: "Windows.Foundation.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.Foundation".into(),
            name: "Size".into(),
            kind: TypeDefKind::Struct,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: None,
            base_type: Some("System.ValueType".into()),
            interfaces: Vec::new(),
            methods: Vec::new(),
            enum_values: Vec::new(),
            fields: vec![
                ("Width".into(), "Single".into()),
                ("Height".into(), "Single".into()),
            ],
            winmd_file: "Windows.Foundation.winmd".into(),
        });

        // Windows.System
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.System".into(),
            name: "DispatcherQueuePriority".into(),
            kind: TypeDefKind::Enum,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: None,
            base_type: Some("System.Enum".into()),
            interfaces: Vec::new(),
            methods: Vec::new(),
            enum_values: vec![
                ("Low".into(), -10),
                ("Normal".into(), 0),
                ("High".into(), 10),
            ],
            fields: Vec::new(),
            winmd_file: "Windows.System.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.System".into(),
            name: "DispatcherQueueHandler".into(),
            kind: TypeDefKind::Delegate,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0xDFA2_DC9C,
                0x1A2D,
                0x4917,
                [0x98, 0xF2, 0x93, 0x9A, 0xF1, 0xD6, 0xE0, 0xC8],
            )),
            base_type: Some("System.MulticastDelegate".into()),
            interfaces: Vec::new(),
            methods: vec![MethodSig {
                name: "Invoke".into(),
                return_type: "Void".into(),
                params: Vec::new(),
                is_static: false,
                vtable_slot: 3,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.System.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.System".into(),
            name: "IDispatcherQueue".into(),
            kind: TypeDefKind::Interface,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_INTERFACE | TYPE_ATTR_ABSTRACT | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x603E_88E4,
                0xA338,
                0x4FFE,
                [0xA4, 0x57, 0xA5, 0xCF, 0xB9, 0xCE, 0xB8, 0x99],
            )),
            base_type: None,
            interfaces: Vec::new(),
            methods: vec![
                MethodSig {
                    name: "CreateTimer".into(),
                    return_type: "Windows.System.DispatcherQueueTimer".into(),
                    params: vec![MethodParam::out_retval(
                        "result",
                        "Windows.System.DispatcherQueueTimer",
                    )],
                    is_static: false,
                    vtable_slot: 6,
                },
                MethodSig {
                    name: "TryEnqueue".into(),
                    return_type: "Boolean".into(),
                    params: vec![
                        MethodParam::input("callback", "Windows.System.DispatcherQueueHandler"),
                        MethodParam::out_retval("result", "Boolean"),
                    ],
                    is_static: false,
                    vtable_slot: 7,
                },
                MethodSig {
                    name: "TryEnqueueWithPriority".into(),
                    return_type: "Boolean".into(),
                    params: vec![
                        MethodParam::input("priority", "Windows.System.DispatcherQueuePriority"),
                        MethodParam::input("callback", "Windows.System.DispatcherQueueHandler"),
                        MethodParam::out_retval("result", "Boolean"),
                    ],
                    is_static: false,
                    vtable_slot: 8,
                },
            ],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.System.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.System".into(),
            name: "DispatcherQueue".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: None,
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.System.IDispatcherQueue".into()],
            methods: vec![MethodSig {
                name: "GetForCurrentThread".into(),
                return_type: "Windows.System.DispatcherQueue".into(),
                params: vec![MethodParam::out_retval(
                    "result",
                    "Windows.System.DispatcherQueue",
                )],
                is_static: true,
                vtable_slot: 6,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.System.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.System".into(),
            name: "DispatcherQueueController".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x22F3_4E66,
                0x50DB,
                0x4E36,
                [0xA9, 0x8D, 0x61, 0xC0, 0x1B, 0x38, 0x4D, 0x20],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.System.IDispatcherQueueController".into()],
            methods: vec![MethodSig {
                name: "ShutdownQueueAsync".into(),
                return_type: "Windows.Foundation.IAsyncAction".into(),
                params: Vec::new(),
                is_static: false,
                vtable_slot: 7,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.System.winmd".into(),
        });

        // Windows.UI.Core
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.UI.Core".into(),
            name: "CoreWindow".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x79B9_D5F2,
                0x879E,
                0x4B89,
                [0xB7, 0x98, 0x79, 0xE4, 0x75, 0x78, 0x03, 0x0B],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.UI.Core.ICoreWindow".into()],
            methods: vec![MethodSig {
                name: "Activate".into(),
                return_type: "Void".into(),
                params: Vec::new(),
                is_static: false,
                vtable_slot: 21,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.UI.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.UI.Core".into(),
            name: "CoreDispatcher".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x60DB_2FA8,
                0xB705,
                0x4FDE,
                [0xA7, 0xD6, 0xEB, 0xBB, 0x18, 0x91, 0xD3, 0x9E],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.UI.Core.ICoreDispatcher".into()],
            methods: vec![MethodSig {
                name: "ProcessEvents".into(),
                return_type: "Void".into(),
                params: vec![MethodParam::input(
                    "options",
                    "Windows.UI.Core.CoreProcessEventsOption",
                )],
                is_static: false,
                vtable_slot: 7,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.UI.winmd".into(),
        });

        // Windows.UI.ViewManagement
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.UI.ViewManagement".into(),
            name: "ApplicationView".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0xD222_D519,
                0x4361,
                0x451E,
                [0x96, 0xC4, 0x60, 0xF4, 0xF9, 0x74, 0x2D, 0xB0],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.UI.ViewManagement.IApplicationView".into()],
            methods: vec![MethodSig {
                name: "TryResizeView".into(),
                return_type: "Boolean".into(),
                params: vec![
                    MethodParam::input("value", "Windows.Foundation.Size"),
                    MethodParam::out_retval("result", "Boolean"),
                ],
                is_static: false,
                vtable_slot: 10,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.UI.winmd".into(),
        });

        // Windows.UI.Xaml & Windows.UI.Xaml.Controls
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.UI.Xaml".into(),
            name: "Application".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x74B8_61A1,
                0x7487,
                0x46A9,
                [0x9A, 0x6E, 0xC7, 0x8B, 0x51, 0x27, 0x26, 0xC5],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.UI.Xaml.IApplication".into()],
            methods: vec![MethodSig {
                name: "Start".into(),
                return_type: "Void".into(),
                params: vec![MethodParam::input(
                    "callback",
                    "Windows.UI.Xaml.ApplicationInitializationCallback",
                )],
                is_static: true,
                vtable_slot: 6,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.UI.Xaml.winmd".into(),
        });

        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.UI.Xaml.Controls".into(),
            name: "Button".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0x235A_1C31,
                0x9C3D,
                0x4A2B,
                [0x8B, 0x1E, 0x5F, 0x41, 0x79, 0x0A, 0x22, 0x11],
            )),
            base_type: Some("Windows.UI.Xaml.Controls.Primitives.ButtonBase".into()),
            interfaces: vec!["Windows.UI.Xaml.Controls.IButton".into()],
            methods: Vec::new(),
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.UI.Xaml.winmd".into(),
        });

        // Windows.UI.Composition
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.UI.Composition".into(),
            name: "Compositor".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0xB403_CA50,
                0x7F9C,
                0x44F3,
                [0x95, 0xFA, 0x2B, 0x13, 0x31, 0x9F, 0x5C, 0x06],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec![
                "Windows.UI.Composition.ICompositor".into(),
                "Windows.Foundation.IClosable".into(),
            ],
            methods: vec![MethodSig {
                name: "CreateSpriteVisual".into(),
                return_type: "Windows.UI.Composition.SpriteVisual".into(),
                params: vec![MethodParam::out_retval(
                    "result",
                    "Windows.UI.Composition.SpriteVisual",
                )],
                is_static: false,
                vtable_slot: 14,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.UI.winmd".into(),
        });

        // Windows.Storage
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.Storage".into(),
            name: "StorageFile".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0xFA3F_6186,
                0x4214,
                0x428C,
                [0xA6, 0x4C, 0x14, 0xC9, 0xAC, 0x73, 0x15, 0xEA],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.Storage.IStorageFile".into()],
            methods: vec![MethodSig {
                name: "GetFileFromPathAsync".into(),
                return_type: "Windows.Foundation.IAsyncOperation`1".into(),
                params: vec![MethodParam::input("path", "HSTRING")],
                is_static: true,
                vtable_slot: 6,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.Storage.winmd".into(),
        });

        // Windows.Data.Xml.Dom
        self.register_type(TypeDef {
            token: 0,
            namespace: "Windows.Data.Xml.Dom".into(),
            name: "XmlDocument".into(),
            kind: TypeDefKind::RuntimeClass,
            flags: TYPE_ATTR_PUBLIC | TYPE_ATTR_SEALED | TYPE_ATTR_WINDOWS_RUNTIME,
            guid: Some(Guid::new(
                0xF7F3_A506,
                0x1E87,
                0x42D6,
                [0xBC, 0xFB, 0xB8, 0xC8, 0x09, 0xFA, 0x54, 0x94],
            )),
            base_type: Some("System.Object".into()),
            interfaces: vec!["Windows.Data.Xml.Dom.IXmlDocument".into()],
            methods: vec![MethodSig {
                name: "LoadXml".into(),
                return_type: "Void".into(),
                params: vec![MethodParam::input("xml", "HSTRING")],
                is_static: false,
                vtable_slot: 6,
            }],
            enum_values: Vec::new(),
            fields: Vec::new(),
            winmd_file: "Windows.Data.winmd".into(),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winmd_namespace_resolution_and_guid_lookup() {
        let reg = WinMdRegistry::new();
        assert!(reg.type_count() >= 15);

        let ui = reg.ro_resolve_namespace("Windows.UI", None).unwrap();
        assert!(ui.sub_namespaces.contains(&"Xaml".to_string()));
        assert!(ui.sub_namespaces.contains(&"Composition".to_string()));
        assert!(ui.sub_namespaces.contains(&"Core".to_string()));
        assert!(ui.sub_namespaces.contains(&"ViewManagement".to_string()));

        let xml = reg
            .ro_resolve_namespace("Windows.Data.Xml.Dom", Some(r"D:\WinMD"))
            .unwrap();
        assert_eq!(xml.meta_data_file_paths, vec![r"D:\WinMD\Windows.Data.winmd"]);

        assert_eq!(
            reg.ro_resolve_namespace("Windows.DoesNotExist", None),
            Err(RO_E_METADATA_NAME_NOT_FOUND)
        );
        assert_eq!(reg.ro_resolve_namespace("", None), Err(E_INVALIDARG));

        let method = reg
            .get_method("Windows.System.IDispatcherQueue", "TryEnqueueWithPriority")
            .unwrap();
        assert_eq!(method.vtable_slot, 8);
        assert_eq!(method.params.len(), 3);

        let iid = reg
            .get_guid_for_type("Windows.Foundation.IClosable")
            .unwrap();
        assert_eq!(
            reg.get_type_by_guid(iid).map(|t| t.full_name()),
            Some("Windows.Foundation.IClosable".to_string())
        );
    }

    #[test]
    fn parse_ecma335_bsjb_header() {
        let mut raw = Vec::new();
        raw.extend_from_slice(&ECMA335_BSJB_SIGNATURE.to_le_bytes());
        raw.extend_from_slice(&1u16.to_le_bytes()); // major
        raw.extend_from_slice(&1u16.to_le_bytes()); // minor
        raw.extend_from_slice(&0u32.to_le_bytes()); // reserved
        let ver = b"WindowsRuntime 1.4\0\0"; // 20 bytes (4-byte aligned)
        raw.extend_from_slice(&(ver.len() as u32).to_le_bytes());
        raw.extend_from_slice(ver);
        raw.extend_from_slice(&0u16.to_le_bytes()); // flags
        raw.extend_from_slice(&2u16.to_le_bytes()); // 2 streams

        // Stream 1: "#~"
        raw.extend_from_slice(&0x100u32.to_le_bytes());
        raw.extend_from_slice(&0x200u32.to_le_bytes());
        raw.extend_from_slice(b"#~\0\0");
        // Stream 2: "#Strings"
        raw.extend_from_slice(&0x300u32.to_le_bytes());
        raw.extend_from_slice(&0x100u32.to_le_bytes());
        raw.extend_from_slice(b"#Strings\0\0\0\0");

        let hdr = parse_bsjb_header(&raw).expect("valid BSJB header must parse");
        assert_eq!(hdr.major_version, 1);
        assert_eq!(hdr.minor_version, 1);
        assert_eq!(hdr.version_string, "WindowsRuntime 1.4");
        assert_eq!(hdr.stream_count, 2);
        assert_eq!(hdr.stream_names, vec!["#~", "#Strings"]);
    }
}
