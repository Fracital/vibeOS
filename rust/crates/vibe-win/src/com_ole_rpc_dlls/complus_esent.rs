//! Zero-dependency Rust implementation of COM+, OLE2, Accessibility, TypeLib,
//! RPC Name Service, and JET Blue ESE Database DLLs:
//! `clbcatq.dll`, `comsvcs.dll`, `oleacc.dll`, `olepro32.dll`, `oledlg.dll`,
//! `stdole2.tlb`, `rpcns4.dll`, and `esent.dll`.

use std::cmp::Ordering;
use std::collections::BTreeMap;

// ---------------------------------------------------------------------------
// COM+ Catalog (clbcatq.dll), Object Context (comsvcs.dll),
// Accessibility (oleacc.dll), OLE Property/Color/Font/Pic (olepro32.dll),
// OLE UI Dialogs (oledlg.dll), stdole2.tlb, RPC Name Service (rpcns4.dll)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComPlusActivation {
    Inproc,
    Server,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ComPlusTransactionOption {
    Disabled,
    NotSupported,
    Supported,
    Required,
    RequiresNew,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThreadingModel {
    Apartment,
    Free,
    Both,
    Neutral,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComPlusApplication {
    pub app_id: String,
    pub name: String,
    pub activation: ComPlusActivation,
    pub roles: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComPlusComponent {
    pub clsid: String,
    pub prog_id: String,
    pub app_id: String,
    pub dll_path: String,
    pub threading: ThreadingModel,
    pub transaction: ComPlusTransactionOption,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransactionVote {
    Commit = 0,
    Abort = 1,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ComObjectContext {
    pub context_id: u64,
    pub in_transaction: bool,
    pub consistent: bool,
    pub done: bool,
    pub caller_roles: Vec<String>,
}

impl ComObjectContext {
    pub fn set_complete(&mut self) {
        self.consistent = true;
        self.done = true;
    }

    pub fn set_abort(&mut self) {
        self.consistent = false;
        self.done = true;
    }

    pub fn enable_commit(&mut self) {
        self.consistent = true;
        self.done = false;
    }

    pub fn disable_commit(&mut self) {
        self.consistent = false;
        self.done = false;
    }

    pub fn get_my_transaction_vote(&self) -> TransactionVote {
        if self.consistent {
            TransactionVote::Commit
        } else {
            TransactionVote::Abort
        }
    }

    pub fn is_caller_in_role(&self, role: &str) -> bool {
        self.caller_roles
            .iter()
            .any(|r| r.eq_ignore_ascii_case(role))
    }
}

// --- oleacc.dll ---

pub const OBJID_WINDOW: i32 = 0x0000_0000;
pub const OBJID_TITLEBAR: i32 = -2;
pub const OBJID_MENU: i32 = -3;
pub const OBJID_CLIENT: i32 = -4;

pub const ROLE_SYSTEM_TITLEBAR: u32 = 0x01;
pub const ROLE_SYSTEM_MENUBAR: u32 = 0x02;
pub const ROLE_SYSTEM_WINDOW: u32 = 0x09;
pub const ROLE_SYSTEM_CLIENT: u32 = 0x0A;
pub const ROLE_SYSTEM_MENUITEM: u32 = 0x0C;
pub const ROLE_SYSTEM_LIST: u32 = 0x21;
pub const ROLE_SYSTEM_TEXT: u32 = 0x2A;
pub const ROLE_SYSTEM_PUSHBUTTON: u32 = 0x2B;

pub const STATE_SYSTEM_UNAVAILABLE: u32 = 0x0000_0001;
pub const STATE_SYSTEM_SELECTED: u32 = 0x0000_0002;
pub const STATE_SYSTEM_FOCUSED: u32 = 0x0000_0004;
pub const STATE_SYSTEM_PRESSED: u32 = 0x0000_0008;
pub const STATE_SYSTEM_INVISIBLE: u32 = 0x0000_8000;
pub const STATE_SYSTEM_FOCUSABLE: u32 = 0x0010_0000;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessibleRect {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccessibleNode {
    pub id: u64,
    pub hwnd: u64,
    pub obj_id: i32,
    pub name: String,
    pub value: String,
    pub description: String,
    pub role: u32,
    pub state: u32,
    pub bounds: AccessibleRect,
    pub children: Vec<u64>,
}

pub fn get_role_text_w(role: u32) -> &'static str {
    match role {
        ROLE_SYSTEM_TITLEBAR => "title bar",
        ROLE_SYSTEM_MENUBAR => "menu bar",
        ROLE_SYSTEM_WINDOW => "window",
        ROLE_SYSTEM_CLIENT => "client",
        ROLE_SYSTEM_MENUITEM => "menu item",
        ROLE_SYSTEM_LIST => "list",
        ROLE_SYSTEM_TEXT => "editable text",
        ROLE_SYSTEM_PUSHBUTTON => "push button",
        _ => "unknown",
    }
}

pub fn get_state_text_w(state: u32) -> Vec<&'static str> {
    let mut out = Vec::new();
    if (state & STATE_SYSTEM_UNAVAILABLE) != 0 {
        out.push("unavailable");
    }
    if (state & STATE_SYSTEM_SELECTED) != 0 {
        out.push("selected");
    }
    if (state & STATE_SYSTEM_FOCUSED) != 0 {
        out.push("focused");
    }
    if (state & STATE_SYSTEM_PRESSED) != 0 {
        out.push("pressed");
    }
    if (state & STATE_SYSTEM_INVISIBLE) != 0 {
        out.push("invisible");
    }
    if (state & STATE_SYSTEM_FOCUSABLE) != 0 {
        out.push("focusable");
    }
    out
}

// --- olepro32.dll ---

pub const OLE_COLOR_SYSCOLOR_MASK: u32 = 0x8000_0000;
pub const COLOR_WINDOW: u32 = 5;
pub const COLOR_WINDOWTEXT: u32 = 8;
pub const COLOR_HIGHLIGHT: u32 = 13;
pub const COLOR_BTNFACE: u32 = 15;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OleFontDesc {
    pub handle: u64,
    pub name: String,
    pub size_cy: i64, // 10,000 units per point (CY)
    pub weight: u16,
    pub charset: u16,
    pub italic: bool,
    pub underline: bool,
    pub strikethrough: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OlePictureType {
    None = 0,
    Bitmap = 1,
    Metafile = 2,
    Icon = 3,
    EnhMetafile = 4,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OlePictureDesc {
    pub handle: u64,
    pub pic_type: OlePictureType,
    pub width: i32,
    pub height: i32,
    pub owns_handle: bool,
}

pub fn ole_translate_color(ole_color: u32) -> u32 {
    if (ole_color & OLE_COLOR_SYSCOLOR_MASK) != 0 {
        let sys_idx = ole_color & 0xFFFF;
        match sys_idx {
            COLOR_WINDOW => 0x00FF_FFFF,
            COLOR_WINDOWTEXT => 0x0000_0000,
            COLOR_HIGHLIGHT => 0x00D7_7800,
            COLOR_BTNFACE => 0x00F0_F0F0,
            _ => 0x00C0_C0C0,
        }
    } else {
        ole_color & 0x00FF_FFFF
    }
}

// --- oledlg.dll ---

pub const OLEUI_OK: u32 = 1;
pub const OLEUI_CANCEL: u32 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OleUiInsertObjectRequest {
    pub caption: String,
    pub default_clsid: Option<String>,
    pub create_from_file: bool,
    pub file_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OleUiInsertObjectResult {
    pub status: u32,
    pub selected_clsid: String,
    pub file_path: String,
}

// --- stdole2.tlb ---

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TypeKind {
    Record,
    Interface,
    Dispatch,
    Alias,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TypeMemberMeta {
    pub name: String,
    pub dispid: i32,
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StdOleTypeInfo {
    pub name: String,
    pub guid: String,
    pub kind: TypeKind,
    pub members: Vec<TypeMemberMeta>,
}

#[derive(Debug, Clone)]
pub struct StdOleTypeLib {
    pub lib_id: String,
    pub major_version: u16,
    pub minor_version: u16,
    pub types: Vec<StdOleTypeInfo>,
}

impl Default for StdOleTypeLib {
    fn default() -> Self {
        Self::standard_stdole2()
    }
}

impl StdOleTypeLib {
    pub fn standard_stdole2() -> Self {
        Self {
            lib_id: "{00020430-0000-0000-C000-000000000046}".to_string(),
            major_version: 2,
            minor_version: 0,
            types: vec![
                StdOleTypeInfo {
                    name: "IUnknown".to_string(),
                    guid: "{00000000-0000-0000-C000-000000000046}".to_string(),
                    kind: TypeKind::Interface,
                    members: vec![
                        TypeMemberMeta {
                            name: "QueryInterface".to_string(),
                            dispid: 0x6000_0000,
                            signature: "HRESULT(REFIID, void**)".to_string(),
                        },
                        TypeMemberMeta {
                            name: "AddRef".to_string(),
                            dispid: 0x6000_0001,
                            signature: "ULONG()".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Release".to_string(),
                            dispid: 0x6000_0002,
                            signature: "ULONG()".to_string(),
                        },
                    ],
                },
                StdOleTypeInfo {
                    name: "IDispatch".to_string(),
                    guid: "{00020400-0000-0000-C000-000000000046}".to_string(),
                    kind: TypeKind::Interface,
                    members: vec![
                        TypeMemberMeta {
                            name: "GetTypeInfoCount".to_string(),
                            dispid: 0x6001_0000,
                            signature: "HRESULT(UINT*)".to_string(),
                        },
                        TypeMemberMeta {
                            name: "GetTypeInfo".to_string(),
                            dispid: 0x6001_0001,
                            signature: "HRESULT(UINT, LCID, ITypeInfo**)".to_string(),
                        },
                        TypeMemberMeta {
                            name: "GetIDsOfNames".to_string(),
                            dispid: 0x6001_0002,
                            signature: "HRESULT(REFIID, LPOLESTR*, UINT, LCID, DISPID*)".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Invoke".to_string(),
                            dispid: 0x6001_0003,
                            signature: "HRESULT(DISPID, REFIID, LCID, WORD, DISPPARAMS*, VARIANT*, EXCEPINFO*, UINT*)".to_string(),
                        },
                    ],
                },
                StdOleTypeInfo {
                    name: "IEnumVARIANT".to_string(),
                    guid: "{00020404-0000-0000-C000-000000000046}".to_string(),
                    kind: TypeKind::Interface,
                    members: vec![
                        TypeMemberMeta {
                            name: "Next".to_string(),
                            dispid: 0x6001_0000,
                            signature: "HRESULT(ULONG, VARIANT*, ULONG*)".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Skip".to_string(),
                            dispid: 0x6001_0001,
                            signature: "HRESULT(ULONG)".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Reset".to_string(),
                            dispid: 0x6001_0002,
                            signature: "HRESULT()".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Clone".to_string(),
                            dispid: 0x6001_0003,
                            signature: "HRESULT(IEnumVARIANT**)".to_string(),
                        },
                    ],
                },
                StdOleTypeInfo {
                    name: "IFont".to_string(),
                    guid: "{BEF6E002-A874-101A-8BBA-00AA00300CAB}".to_string(),
                    kind: TypeKind::Interface,
                    members: vec![
                        TypeMemberMeta {
                            name: "Name".to_string(),
                            dispid: 0,
                            signature: "BSTR".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Size".to_string(),
                            dispid: 2,
                            signature: "CURRENCY".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Bold".to_string(),
                            dispid: 3,
                            signature: "BOOL".to_string(),
                        },
                    ],
                },
                StdOleTypeInfo {
                    name: "IPicture".to_string(),
                    guid: "{7BF80980-BF32-101A-8BBB-00AA00300CAB}".to_string(),
                    kind: TypeKind::Interface,
                    members: vec![
                        TypeMemberMeta {
                            name: "Handle".to_string(),
                            dispid: 0,
                            signature: "OLE_HANDLE".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Type".to_string(),
                            dispid: 3,
                            signature: "SHORT".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Width".to_string(),
                            dispid: 4,
                            signature: "OLE_XSIZE_HIMETRIC".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Height".to_string(),
                            dispid: 5,
                            signature: "OLE_YSIZE_HIMETRIC".to_string(),
                        },
                    ],
                },
                StdOleTypeInfo {
                    name: "Font".to_string(),
                    guid: "{BEF6E003-A874-101A-8BBA-00AA00300CAB}".to_string(),
                    kind: TypeKind::Dispatch,
                    members: vec![
                        TypeMemberMeta {
                            name: "Name".to_string(),
                            dispid: 0,
                            signature: "BSTR".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Size".to_string(),
                            dispid: 2,
                            signature: "CURRENCY".to_string(),
                        },
                    ],
                },
                StdOleTypeInfo {
                    name: "Picture".to_string(),
                    guid: "{7BF80981-BF32-101A-8BBB-00AA00300CAB}".to_string(),
                    kind: TypeKind::Dispatch,
                    members: vec![
                        TypeMemberMeta {
                            name: "Handle".to_string(),
                            dispid: 0,
                            signature: "OLE_HANDLE".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Render".to_string(),
                            dispid: 6,
                            signature: "void(int, long, long, long, long, long, long, long, long, void*)".to_string(),
                        },
                    ],
                },
                StdOleTypeInfo {
                    name: "GUID".to_string(),
                    guid: "{00000000-0000-0000-0000-000000000000}".to_string(),
                    kind: TypeKind::Record,
                    members: vec![
                        TypeMemberMeta {
                            name: "Data1".to_string(),
                            dispid: 0,
                            signature: "unsigned long".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Data2".to_string(),
                            dispid: 1,
                            signature: "unsigned short".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Data3".to_string(),
                            dispid: 2,
                            signature: "unsigned short".to_string(),
                        },
                        TypeMemberMeta {
                            name: "Data4".to_string(),
                            dispid: 3,
                            signature: "unsigned char[8]".to_string(),
                        },
                    ],
                },
            ],
        }
    }

    pub fn get_type_info_count(&self) -> usize {
        self.types.len()
    }

    pub fn get_type_info_by_name(&self, name: &str) -> Option<&StdOleTypeInfo> {
        self.types
            .iter()
            .find(|t| t.name.eq_ignore_ascii_case(name))
    }

    pub fn get_type_info_by_guid(&self, guid: &str) -> Option<&StdOleTypeInfo> {
        self.types
            .iter()
            .find(|t| t.guid.eq_ignore_ascii_case(guid))
    }
}

// --- rpcns4.dll (RPC Name Service) ---

pub const RPC_S_OK: u32 = 0;
pub const RPC_S_NO_MORE_BINDINGS: u32 = 1806;
pub const RPC_S_ENTRY_NOT_FOUND: u32 = 1761;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RpcNsBindingEntry {
    pub entry_name: String,
    pub interface_uuid: String,
    pub string_binding: String,
    pub object_uuids: Vec<String>,
}

#[derive(Debug, Clone)]
struct RpcNsImportContext {
    results: Vec<RpcNsBindingEntry>,
    cursor: usize,
}

#[derive(Debug, Clone)]
pub struct ComPlusOleHost {
    // clbcatq.dll
    applications: BTreeMap<String, ComPlusApplication>,
    components: BTreeMap<String, ComPlusComponent>,
    // comsvcs.dll
    context_stack: Vec<ComObjectContext>,
    next_context_id: u64,
    // oleacc.dll
    accessible_nodes: BTreeMap<u64, AccessibleNode>,
    lresult_table: BTreeMap<isize, u64>,
    next_acc_id: u64,
    next_lresult: isize,
    // olepro32.dll
    fonts: BTreeMap<u64, OleFontDesc>,
    pictures: BTreeMap<u64, OlePictureDesc>,
    next_ole_handle: u64,
    // stdole2.tlb
    pub stdole2: StdOleTypeLib,
    // rpcns4.dll
    ns_entries: BTreeMap<String, Vec<RpcNsBindingEntry>>,
    ns_groups: BTreeMap<String, Vec<String>>,
    ns_imports: BTreeMap<u64, RpcNsImportContext>,
    next_ns_handle: u64,
}

impl Default for ComPlusOleHost {
    fn default() -> Self {
        Self::new()
    }
}

impl ComPlusOleHost {
    pub fn new() -> Self {
        let mut host = Self {
            applications: BTreeMap::new(),
            components: BTreeMap::new(),
            context_stack: Vec::new(),
            next_context_id: 1,
            accessible_nodes: BTreeMap::new(),
            lresult_table: BTreeMap::new(),
            next_acc_id: 1,
            next_lresult: 0x1000,
            fonts: BTreeMap::new(),
            pictures: BTreeMap::new(),
            next_ole_handle: 0x2000,
            stdole2: StdOleTypeLib::standard_stdole2(),
            ns_entries: BTreeMap::new(),
            ns_groups: BTreeMap::new(),
            ns_imports: BTreeMap::new(),
            next_ns_handle: 1,
        };
        // Seed built-in COM+ System Application (matches real clbcatq.dll catalog).
        host.register_application(ComPlusApplication {
            app_id: "{02D4B3F1-FD88-11D1-960D-00805FC79235}".to_string(),
            name: "System Application".to_string(),
            activation: ComPlusActivation::Server,
            roles: vec!["Administrator".to_string(), "Reader".to_string()],
        });
        host
    }

    // --- clbcatq.dll ---

    pub fn register_application(&mut self, app: ComPlusApplication) {
        self.applications
            .insert(app.app_id.to_ascii_uppercase(), app);
    }

    pub fn get_application(&self, app_id: &str) -> Option<&ComPlusApplication> {
        self.applications.get(&app_id.to_ascii_uppercase())
    }

    pub fn register_component(&mut self, comp: ComPlusComponent) -> Result<(), String> {
        let app_key = comp.app_id.to_ascii_uppercase();
        if !self.applications.contains_key(&app_key) {
            return Err(format!("COM+ application '{}' not found", comp.app_id));
        }
        self.components
            .insert(comp.clsid.to_ascii_uppercase(), comp);
        Ok(())
    }

    pub fn get_component_by_clsid(&self, clsid: &str) -> Option<&ComPlusComponent> {
        self.components.get(&clsid.to_ascii_uppercase())
    }

    pub fn get_component_by_progid(&self, prog_id: &str) -> Option<&ComPlusComponent> {
        self.components
            .values()
            .find(|c| c.prog_id.eq_ignore_ascii_case(prog_id))
    }

    pub fn list_components_in_app(&self, app_id: &str) -> Vec<&ComPlusComponent> {
        self.components
            .values()
            .filter(|c| c.app_id.eq_ignore_ascii_case(app_id))
            .collect()
    }

    pub fn delete_component(&mut self, clsid: &str) -> bool {
        self.components
            .remove(&clsid.to_ascii_uppercase())
            .is_some()
    }

    // --- comsvcs.dll ---

    pub fn enter_object_context(
        &mut self,
        in_transaction: bool,
        caller_roles: Vec<String>,
    ) -> u64 {
        let id = self.next_context_id;
        self.next_context_id += 1;
        self.context_stack.push(ComObjectContext {
            context_id: id,
            in_transaction,
            consistent: true,
            done: false,
            caller_roles,
        });
        id
    }

    pub fn co_get_object_context(&self) -> Option<&ComObjectContext> {
        self.context_stack.last()
    }

    pub fn co_get_object_context_mut(&mut self) -> Option<&mut ComObjectContext> {
        self.context_stack.last_mut()
    }

    pub fn leave_object_context(&mut self) -> Option<ComObjectContext> {
        self.context_stack.pop()
    }

    // --- oleacc.dll ---

    pub fn register_accessible_node(
        &mut self,
        hwnd: u64,
        obj_id: i32,
        name: impl Into<String>,
        role: u32,
        state: u32,
        bounds: AccessibleRect,
    ) -> u64 {
        let id = self.next_acc_id;
        self.next_acc_id += 1;
        self.accessible_nodes.insert(
            id,
            AccessibleNode {
                id,
                hwnd,
                obj_id,
                name: name.into(),
                value: String::new(),
                description: String::new(),
                role,
                state,
                bounds,
                children: Vec::new(),
            },
        );
        id
    }

    pub fn accessible_object_from_window(
        &self,
        hwnd: u64,
        obj_id: i32,
    ) -> Option<&AccessibleNode> {
        self.accessible_nodes
            .values()
            .find(|n| n.hwnd == hwnd && n.obj_id == obj_id)
    }

    pub fn lresult_from_object(&mut self, acc_id: u64) -> Option<isize> {
        if !self.accessible_nodes.contains_key(&acc_id) {
            return None;
        }
        let lres = self.next_lresult;
        self.next_lresult += 1;
        self.lresult_table.insert(lres, acc_id);
        Some(lres)
    }

    pub fn object_from_lresult(&self, lresult: isize) -> Option<&AccessibleNode> {
        let acc_id = self.lresult_table.get(&lresult)?;
        self.accessible_nodes.get(acc_id)
    }

    // --- olepro32.dll ---

    pub fn ole_create_font_indirect(
        &mut self,
        name: impl Into<String>,
        size_cy: i64,
        weight: u16,
    ) -> u64 {
        let handle = self.next_ole_handle;
        self.next_ole_handle += 1;
        self.fonts.insert(
            handle,
            OleFontDesc {
                handle,
                name: name.into(),
                size_cy,
                weight,
                charset: 1, // DEFAULT_CHARSET
                italic: false,
                underline: false,
                strikethrough: false,
            },
        );
        handle
    }

    pub fn get_font(&self, handle: u64) -> Option<&OleFontDesc> {
        self.fonts.get(&handle)
    }

    pub fn ole_create_picture_indirect(
        &mut self,
        pic_type: OlePictureType,
        width: i32,
        height: i32,
        owns_handle: bool,
    ) -> u64 {
        let handle = self.next_ole_handle;
        self.next_ole_handle += 1;
        self.pictures.insert(
            handle,
            OlePictureDesc {
                handle,
                pic_type,
                width,
                height,
                owns_handle,
            },
        );
        handle
    }

    pub fn get_picture(&self, handle: u64) -> Option<&OlePictureDesc> {
        self.pictures.get(&handle)
    }

    // --- oledlg.dll ---

    pub fn ole_ui_insert_object_w(
        &self,
        req: &OleUiInsertObjectRequest,
    ) -> OleUiInsertObjectResult {
        if let Some(clsid) = &req.default_clsid {
            OleUiInsertObjectResult {
                status: OLEUI_OK,
                selected_clsid: clsid.clone(),
                file_path: req.file_path.clone(),
            }
        } else if req.create_from_file && !req.file_path.is_empty() {
            OleUiInsertObjectResult {
                status: OLEUI_OK,
                selected_clsid: "{0003000C-0000-0000-C000-000000000046}".to_string(),
                file_path: req.file_path.clone(),
            }
        } else {
            OleUiInsertObjectResult {
                status: OLEUI_CANCEL,
                selected_clsid: String::new(),
                file_path: String::new(),
            }
        }
    }

    // --- rpcns4.dll ---

    pub fn rpc_ns_binding_export_w(&mut self, entry: RpcNsBindingEntry) -> u32 {
        let key = entry.entry_name.to_ascii_lowercase();
        self.ns_entries.entry(key).or_default().push(entry);
        RPC_S_OK
    }

    pub fn rpc_ns_binding_unexport_w(
        &mut self,
        entry_name: &str,
        interface_uuid: Option<&str>,
    ) -> u32 {
        let key = entry_name.to_ascii_lowercase();
        let Some(list) = self.ns_entries.get_mut(&key) else {
            return RPC_S_ENTRY_NOT_FOUND;
        };
        if let Some(uuid) = interface_uuid {
            list.retain(|e| !e.interface_uuid.eq_ignore_ascii_case(uuid));
        } else {
            list.clear();
        }
        RPC_S_OK
    }

    pub fn rpc_ns_group_mbr_add_w(&mut self, group_name: &str, member_name: &str) -> u32 {
        let key = group_name.to_ascii_lowercase();
        let members = self.ns_groups.entry(key).or_default();
        if !members.iter().any(|m| m.eq_ignore_ascii_case(member_name)) {
            members.push(member_name.to_string());
        }
        RPC_S_OK
    }

    pub fn rpc_ns_binding_import_begin_w(
        &mut self,
        entry_name: Option<&str>,
        interface_uuid: Option<&str>,
    ) -> u64 {
        let mut results = Vec::new();
        match entry_name {
            Some(name) => {
                let key = name.to_ascii_lowercase();
                if let Some(list) = self.ns_entries.get(&key) {
                    results.extend(list.iter().cloned());
                }
                if let Some(members) = self.ns_groups.get(&key) {
                    for m in members {
                        if let Some(list) = self.ns_entries.get(&m.to_ascii_lowercase()) {
                            results.extend(list.iter().cloned());
                        }
                    }
                }
            }
            None => {
                for list in self.ns_entries.values() {
                    results.extend(list.iter().cloned());
                }
            }
        }
        if let Some(uuid) = interface_uuid {
            results.retain(|e| e.interface_uuid.eq_ignore_ascii_case(uuid));
        }
        let handle = self.next_ns_handle;
        self.next_ns_handle += 1;
        self.ns_imports
            .insert(handle, RpcNsImportContext { results, cursor: 0 });
        handle
    }

    pub fn rpc_ns_binding_import_next(&mut self, handle: u64) -> Result<RpcNsBindingEntry, u32> {
        let Some(ctx) = self.ns_imports.get_mut(&handle) else {
            return Err(RPC_S_ENTRY_NOT_FOUND);
        };
        if ctx.cursor >= ctx.results.len() {
            return Err(RPC_S_NO_MORE_BINDINGS);
        }
        let item = ctx.results[ctx.cursor].clone();
        ctx.cursor += 1;
        Ok(item)
    }

    pub fn rpc_ns_binding_import_done(&mut self, handle: u64) -> u32 {
        self.ns_imports.remove(&handle);
        RPC_S_OK
    }
}

// ---------------------------------------------------------------------------
// JET Blue ESE Database Engine (esent.dll)
// ---------------------------------------------------------------------------

pub type JetErr = i32;

pub const JET_ERR_SUCCESS: JetErr = 0;
pub const JET_ERR_INVALID_PARAMETER: JetErr = -1003;
pub const JET_ERR_INVALID_INSTANCE: JetErr = -1028;
pub const JET_ERR_INSTANCE_NAME_IN_USE: JetErr = -1075;
pub const JET_ERR_INVALID_SESID: JetErr = -1104;
pub const JET_ERR_NOT_IN_TRANSACTION: JetErr = -1103;
pub const JET_ERR_DATABASE_DUPLICATE: JetErr = -1201;
pub const JET_ERR_DATABASE_NOT_FOUND: JetErr = -1203;
pub const JET_ERR_TABLE_DUPLICATE: JetErr = -1303;
pub const JET_ERR_TABLE_NOT_FOUND: JetErr = -1305;
pub const JET_ERR_INDEX_DUPLICATE: JetErr = -1403;
pub const JET_ERR_INDEX_NOT_FOUND: JetErr = -1404;
pub const JET_ERR_COLUMN_DUPLICATE: JetErr = -1502;
pub const JET_ERR_COLUMN_NOT_FOUND: JetErr = -1503;
pub const JET_ERR_NO_CURRENT_RECORD: JetErr = -1603;
pub const JET_ERR_RECORD_NOT_FOUND: JetErr = -1601;
pub const JET_ERR_KEY_DUPLICATE: JetErr = -1605;
pub const JET_ERR_UPDATE_NOT_PREPARED: JetErr = -1607;

pub const JET_BIT_COLUMN_AUTOINCREMENT: u32 = 0x0000_0010;
pub const JET_BIT_COLUMN_NOT_NULL: u32 = 0x0000_0008;

pub const JET_BIT_INDEX_UNIQUE: u32 = 0x0000_0001;
pub const JET_BIT_INDEX_PRIMARY: u32 = 0x0000_0002;

pub const JET_BIT_ROLLBACK_ALL: u32 = 0x0000_0001;

pub const JET_PREP_INSERT: u32 = 0;
pub const JET_PREP_REPLACE: u32 = 2;
pub const JET_PREP_CANCEL: u32 = 3;

pub const JET_MOVE_FIRST: i32 = i32::MIN;
pub const JET_MOVE_LAST: i32 = i32::MAX;
pub const JET_MOVE_NEXT: i32 = 1;
pub const JET_MOVE_PREVIOUS: i32 = -1;

pub const JET_BIT_SEEK_EQ: u32 = 0x0000_0001;
pub const JET_BIT_SEEK_LE: u32 = 0x0000_0002;
pub const JET_BIT_SEEK_LT: u32 = 0x0000_0004;
pub const JET_BIT_SEEK_GE: u32 = 0x0000_0008;
pub const JET_BIT_SEEK_GT: u32 = 0x0000_0010;

pub type JetInstance = u64;
pub type JetSesid = u64;
pub type JetDbid = u64;
pub type JetTableid = u64;
pub type JetColumnid = u32;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JetColtyp {
    Bit = 1,
    UnsignedByte = 2,
    Short = 3,
    Long = 4,
    Currency = 5,
    IEEESingle = 6,
    IEEEDouble = 7,
    DateTime = 8,
    Binary = 9,
    Text = 10,
    LongBinary = 11,
    LongText = 12,
    UnsignedLong = 14,
    LongLong = 15,
    Guid = 16,
    UnsignedShort = 17,
}

#[derive(Debug, Clone)]
pub struct JetColumnDef {
    pub column_id: JetColumnid,
    pub name: String,
    pub coltyp: JetColtyp,
    pub cb_max: usize,
    pub grbit: u32,
    pub default_value: Option<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub struct JetIndexKeySegment {
    pub column_name: String,
    pub descending: bool,
}

#[derive(Debug, Clone)]
pub struct JetIndexDef {
    pub name: String,
    pub keys: Vec<JetIndexKeySegment>,
    pub grbit: u32,
}

#[derive(Debug, Clone)]
struct JetRecord {
    row_id: u64,
    columns: BTreeMap<JetColumnid, Vec<u8>>,
}

#[derive(Debug, Clone)]
struct JetTableData {
    name: String,
    next_column_id: JetColumnid,
    next_row_id: u64,
    autoinc_counters: BTreeMap<JetColumnid, i32>,
    columns: Vec<JetColumnDef>,
    indexes: Vec<JetIndexDef>,
    records: Vec<JetRecord>,
}

impl JetTableData {
    fn new(name: String) -> Self {
        Self {
            name,
            next_column_id: 1,
            next_row_id: 1,
            autoinc_counters: BTreeMap::new(),
            columns: Vec::new(),
            indexes: Vec::new(),
            records: Vec::new(),
        }
    }

    fn find_column_by_name(&self, name: &str) -> Option<&JetColumnDef> {
        self.columns
            .iter()
            .find(|c| c.name.eq_ignore_ascii_case(name))
    }

    fn find_column_by_id(&self, id: JetColumnid) -> Option<&JetColumnDef> {
        self.columns.iter().find(|c| c.column_id == id)
    }

    fn find_index(&self, name: &str) -> Option<&JetIndexDef> {
        self.indexes
            .iter()
            .find(|idx| idx.name.eq_ignore_ascii_case(name))
    }

    fn primary_index(&self) -> Option<&JetIndexDef> {
        self.indexes
            .iter()
            .find(|idx| (idx.grbit & JET_BIT_INDEX_PRIMARY) != 0)
    }

    fn compare_records_by_index(
        &self,
        a: &JetRecord,
        b: &JetRecord,
        index: &JetIndexDef,
    ) -> Ordering {
        for seg in &index.keys {
            let Some(col) = self.find_column_by_name(&seg.column_name) else {
                continue;
            };
            let va = a.columns.get(&col.column_id).map(Vec::as_slice).unwrap_or(&[]);
            let vb = b.columns.get(&col.column_id).map(Vec::as_slice).unwrap_or(&[]);
            let ord = compare_column_bytes(col.coltyp, va, vb);
            let ord = if seg.descending { ord.reverse() } else { ord };
            if ord != Ordering::Equal {
                return ord;
            }
        }
        a.row_id.cmp(&b.row_id)
    }

    fn ordered_row_ids(&self, index_name: Option<&str>) -> Vec<u64> {
        let index = match index_name {
            Some(name) => self.find_index(name),
            None => self.primary_index(),
        };
        let mut rows: Vec<&JetRecord> = self.records.iter().collect();
        if let Some(idx) = index {
            rows.sort_by(|a, b| self.compare_records_by_index(a, b, idx));
        } else {
            rows.sort_by_key(|r| r.row_id);
        }
        rows.into_iter().map(|r| r.row_id).collect()
    }

    fn check_unique_constraints(
        &self,
        candidate: &BTreeMap<JetColumnid, Vec<u8>>,
        exclude_row_id: Option<u64>,
    ) -> Result<(), JetErr> {
        for idx in &self.indexes {
            if (idx.grbit & (JET_BIT_INDEX_UNIQUE | JET_BIT_INDEX_PRIMARY)) == 0 {
                continue;
            }
            for existing in &self.records {
                if Some(existing.row_id) == exclude_row_id {
                    continue;
                }
                let mut all_equal = true;
                for seg in &idx.keys {
                    let Some(col) = self.find_column_by_name(&seg.column_name) else {
                        all_equal = false;
                        break;
                    };
                    let va = candidate
                        .get(&col.column_id)
                        .map(Vec::as_slice)
                        .unwrap_or(&[]);
                    let vb = existing
                        .columns
                        .get(&col.column_id)
                        .map(Vec::as_slice)
                        .unwrap_or(&[]);
                    if compare_column_bytes(col.coltyp, va, vb) != Ordering::Equal {
                        all_equal = false;
                        break;
                    }
                }
                if all_equal {
                    return Err(JET_ERR_KEY_DUPLICATE);
                }
            }
        }
        Ok(())
    }
}

fn compare_column_bytes(coltyp: JetColtyp, a: &[u8], b: &[u8]) -> Ordering {
    match coltyp {
        JetColtyp::Long if a.len() == 4 && b.len() == 4 => {
            let ia = i32::from_le_bytes([a[0], a[1], a[2], a[3]]);
            let ib = i32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            ia.cmp(&ib)
        }
        JetColtyp::UnsignedLong if a.len() == 4 && b.len() == 4 => {
            let ua = u32::from_le_bytes([a[0], a[1], a[2], a[3]]);
            let ub = u32::from_le_bytes([b[0], b[1], b[2], b[3]]);
            ua.cmp(&ub)
        }
        JetColtyp::LongLong | JetColtyp::Currency if a.len() == 8 && b.len() == 8 => {
            let ia = i64::from_le_bytes([a[0], a[1], a[2], a[3], a[4], a[5], a[6], a[7]]);
            let ib = i64::from_le_bytes([b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7]]);
            ia.cmp(&ib)
        }
        JetColtyp::Short if a.len() == 2 && b.len() == 2 => {
            let ia = i16::from_le_bytes([a[0], a[1]]);
            let ib = i16::from_le_bytes([b[0], b[1]]);
            ia.cmp(&ib)
        }
        _ => a.cmp(b),
    }
}

fn parse_index_key_spec(spec: &str) -> Result<Vec<JetIndexKeySegment>, JetErr> {
    let mut segments = Vec::new();
    for part in spec.split('\0') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        if let Some(col) = p.strip_prefix('+') {
            segments.push(JetIndexKeySegment {
                column_name: col.to_string(),
                descending: false,
            });
        } else if let Some(col) = p.strip_prefix('-') {
            segments.push(JetIndexKeySegment {
                column_name: col.to_string(),
                descending: true,
            });
        } else {
            return Err(JET_ERR_INVALID_PARAMETER);
        }
    }
    if segments.is_empty() {
        return Err(JET_ERR_INVALID_PARAMETER);
    }
    Ok(segments)
}

#[derive(Debug, Clone)]
struct JetDatabaseData {
    path: String,
    tables: BTreeMap<String, JetTableData>,
}

#[derive(Debug, Clone)]
struct JetInstanceState {
    name: String,
    initialized: bool,
    databases: BTreeMap<String, JetDatabaseData>,
}

#[derive(Debug, Clone)]
struct JetSessionState {
    instance: JetInstance,
    // Stack of transaction savepoints: each savepoint snapshots the instance's databases.
    tx_savepoints: Vec<BTreeMap<String, JetDatabaseData>>,
}

#[derive(Debug, Clone)]
struct JetOpenDb {
    sesid: JetSesid,
    db_key: String,
}

#[derive(Debug, Clone)]
struct JetPendingUpdate {
    prep: u32,
    target_row_id: Option<u64>,
    staged: BTreeMap<JetColumnid, Vec<u8>>,
}

#[derive(Debug, Clone)]
struct JetCursor {
    sesid: JetSesid,
    db_key: String,
    table_key: String,
    current_index: Option<String>,
    current_row_id: Option<u64>,
    pending_update: Option<JetPendingUpdate>,
    search_key: Vec<Vec<u8>>,
}

#[derive(Debug, Clone)]
pub struct EsentDatabase {
    instances: BTreeMap<JetInstance, JetInstanceState>,
    sessions: BTreeMap<JetSesid, JetSessionState>,
    open_dbs: BTreeMap<JetDbid, JetOpenDb>,
    cursors: BTreeMap<JetTableid, JetCursor>,
    next_id: u64,
}

impl Default for EsentDatabase {
    fn default() -> Self {
        Self::new()
    }
}

impl EsentDatabase {
    pub fn new() -> Self {
        Self {
            instances: BTreeMap::new(),
            sessions: BTreeMap::new(),
            open_dbs: BTreeMap::new(),
            cursors: BTreeMap::new(),
            next_id: 1,
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    pub fn jet_create_instance_w(&mut self, name: &str) -> Result<JetInstance, JetErr> {
        if self
            .instances
            .values()
            .any(|inst| inst.name.eq_ignore_ascii_case(name))
        {
            return Err(JET_ERR_INSTANCE_NAME_IN_USE);
        }
        let id = self.alloc_id();
        self.instances.insert(
            id,
            JetInstanceState {
                name: name.to_string(),
                initialized: false,
                databases: BTreeMap::new(),
            },
        );
        Ok(id)
    }

    pub fn jet_init(&mut self, instance: JetInstance) -> JetErr {
        let Some(inst) = self.instances.get_mut(&instance) else {
            return JET_ERR_INVALID_INSTANCE;
        };
        inst.initialized = true;
        JET_ERR_SUCCESS
    }

    pub fn jet_term(&mut self, instance: JetInstance) -> JetErr {
        if self.instances.remove(&instance).is_none() {
            return JET_ERR_INVALID_INSTANCE;
        }
        let dead_sessions: Vec<JetSesid> = self
            .sessions
            .iter()
            .filter(|(_, s)| s.instance == instance)
            .map(|(&id, _)| id)
            .collect();
        for sid in dead_sessions {
            self.sessions.remove(&sid);
            self.open_dbs.retain(|_, db| db.sesid != sid);
            self.cursors.retain(|_, c| c.sesid != sid);
        }
        JET_ERR_SUCCESS
    }

    pub fn jet_begin_session(&mut self, instance: JetInstance) -> Result<JetSesid, JetErr> {
        let Some(inst) = self.instances.get(&instance) else {
            return Err(JET_ERR_INVALID_INSTANCE);
        };
        if !inst.initialized {
            return Err(JET_ERR_INVALID_INSTANCE);
        }
        let sesid = self.alloc_id();
        self.sessions.insert(
            sesid,
            JetSessionState {
                instance,
                tx_savepoints: Vec::new(),
            },
        );
        Ok(sesid)
    }

    pub fn jet_end_session(&mut self, sesid: JetSesid) -> JetErr {
        if self.sessions.remove(&sesid).is_none() {
            return JET_ERR_INVALID_SESID;
        }
        self.open_dbs.retain(|_, db| db.sesid != sesid);
        self.cursors.retain(|_, c| c.sesid != sesid);
        JET_ERR_SUCCESS
    }

    pub fn jet_create_database_w(
        &mut self,
        sesid: JetSesid,
        filename: &str,
    ) -> Result<JetDbid, JetErr> {
        let inst_id = self
            .sessions
            .get(&sesid)
            .ok_or(JET_ERR_INVALID_SESID)?
            .instance;
        let db_key = filename.to_ascii_lowercase();
        let inst = self
            .instances
            .get_mut(&inst_id)
            .ok_or(JET_ERR_INVALID_INSTANCE)?;
        if inst.databases.contains_key(&db_key) {
            return Err(JET_ERR_DATABASE_DUPLICATE);
        }
        inst.databases.insert(
            db_key.clone(),
            JetDatabaseData {
                path: filename.to_string(),
                tables: BTreeMap::new(),
            },
        );
        let dbid = self.alloc_id();
        self.open_dbs.insert(dbid, JetOpenDb { sesid, db_key });
        Ok(dbid)
    }

    pub fn jet_open_database_w(
        &mut self,
        sesid: JetSesid,
        filename: &str,
    ) -> Result<JetDbid, JetErr> {
        let inst_id = self
            .sessions
            .get(&sesid)
            .ok_or(JET_ERR_INVALID_SESID)?
            .instance;
        let db_key = filename.to_ascii_lowercase();
        let inst = self
            .instances
            .get(&inst_id)
            .ok_or(JET_ERR_INVALID_INSTANCE)?;
        if !inst.databases.contains_key(&db_key) {
            return Err(JET_ERR_DATABASE_NOT_FOUND);
        }
        let dbid = self.alloc_id();
        self.open_dbs.insert(dbid, JetOpenDb { sesid, db_key });
        Ok(dbid)
    }

    pub fn jet_close_database(&mut self, dbid: JetDbid) -> JetErr {
        if self.open_dbs.remove(&dbid).is_some() {
            JET_ERR_SUCCESS
        } else {
            JET_ERR_DATABASE_NOT_FOUND
        }
    }

    pub fn jet_create_table(
        &mut self,
        sesid: JetSesid,
        dbid: JetDbid,
        table_name: &str,
    ) -> Result<JetTableid, JetErr> {
        let inst_id = self
            .sessions
            .get(&sesid)
            .ok_or(JET_ERR_INVALID_SESID)?
            .instance;
        let db_key = self
            .open_dbs
            .get(&dbid)
            .filter(|d| d.sesid == sesid)
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)?
            .db_key
            .clone();
        let table_key = table_name.to_ascii_lowercase();
        let inst = self
            .instances
            .get_mut(&inst_id)
            .ok_or(JET_ERR_INVALID_INSTANCE)?;
        let db = inst
            .databases
            .get_mut(&db_key)
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)?;
        if db.tables.contains_key(&table_key) {
            return Err(JET_ERR_TABLE_DUPLICATE);
        }
        db.tables
            .insert(table_key.clone(), JetTableData::new(table_name.to_string()));
        let tableid = self.alloc_id();
        self.cursors.insert(
            tableid,
            JetCursor {
                sesid,
                db_key,
                table_key,
                current_index: None,
                current_row_id: None,
                pending_update: None,
                search_key: Vec::new(),
            },
        );
        Ok(tableid)
    }

    pub fn jet_open_table(
        &mut self,
        sesid: JetSesid,
        dbid: JetDbid,
        table_name: &str,
    ) -> Result<JetTableid, JetErr> {
        let inst_id = self
            .sessions
            .get(&sesid)
            .ok_or(JET_ERR_INVALID_SESID)?
            .instance;
        let db_key = self
            .open_dbs
            .get(&dbid)
            .filter(|d| d.sesid == sesid)
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)?
            .db_key
            .clone();
        let table_key = table_name.to_ascii_lowercase();
        let inst = self
            .instances
            .get(&inst_id)
            .ok_or(JET_ERR_INVALID_INSTANCE)?;
        let db = inst
            .databases
            .get(&db_key)
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)?;
        let table = db.tables.get(&table_key).ok_or(JET_ERR_TABLE_NOT_FOUND)?;
        let first_row = table.ordered_row_ids(None).into_iter().next();
        let tableid = self.alloc_id();
        self.cursors.insert(
            tableid,
            JetCursor {
                sesid,
                db_key,
                table_key,
                current_index: None,
                current_row_id: first_row,
                pending_update: None,
                search_key: Vec::new(),
            },
        );
        Ok(tableid)
    }

    pub fn jet_close_table(&mut self, tableid: JetTableid) -> JetErr {
        if self.cursors.remove(&tableid).is_some() {
            JET_ERR_SUCCESS
        } else {
            JET_ERR_TABLE_NOT_FOUND
        }
    }

    fn resolve_table_mut(
        &mut self,
        sesid: JetSesid,
        tableid: JetTableid,
    ) -> Result<&mut JetTableData, JetErr> {
        let inst_id = self
            .sessions
            .get(&sesid)
            .ok_or(JET_ERR_INVALID_SESID)?
            .instance;
        let cursor = self
            .cursors
            .get(&tableid)
            .filter(|c| c.sesid == sesid)
            .ok_or(JET_ERR_TABLE_NOT_FOUND)?;
        let db_key = cursor.db_key.clone();
        let table_key = cursor.table_key.clone();
        self.instances
            .get_mut(&inst_id)
            .ok_or(JET_ERR_INVALID_INSTANCE)?
            .databases
            .get_mut(&db_key)
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)?
            .tables
            .get_mut(&table_key)
            .ok_or(JET_ERR_TABLE_NOT_FOUND)
    }

    fn resolve_table(
        &self,
        sesid: JetSesid,
        tableid: JetTableid,
    ) -> Result<&JetTableData, JetErr> {
        let inst_id = self
            .sessions
            .get(&sesid)
            .ok_or(JET_ERR_INVALID_SESID)?
            .instance;
        let cursor = self
            .cursors
            .get(&tableid)
            .filter(|c| c.sesid == sesid)
            .ok_or(JET_ERR_TABLE_NOT_FOUND)?;
        self.instances
            .get(&inst_id)
            .ok_or(JET_ERR_INVALID_INSTANCE)?
            .databases
            .get(&cursor.db_key)
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)?
            .tables
            .get(&cursor.table_key)
            .ok_or(JET_ERR_TABLE_NOT_FOUND)
    }

    pub fn jet_add_column(
        &mut self,
        sesid: JetSesid,
        tableid: JetTableid,
        name: &str,
        coltyp: JetColtyp,
        cb_max: usize,
        grbit: u32,
        default_value: Option<Vec<u8>>,
    ) -> Result<JetColumnid, JetErr> {
        let table = self.resolve_table_mut(sesid, tableid)?;
        if table.find_column_by_name(name).is_some() {
            return Err(JET_ERR_COLUMN_DUPLICATE);
        }
        let column_id = table.next_column_id;
        table.next_column_id += 1;
        if (grbit & JET_BIT_COLUMN_AUTOINCREMENT) != 0 {
            table.autoinc_counters.insert(column_id, 1);
        }
        table.columns.push(JetColumnDef {
            column_id,
            name: name.to_string(),
            coltyp,
            cb_max,
            grbit,
            default_value,
        });
        Ok(column_id)
    }

    pub fn jet_create_index(
        &mut self,
        sesid: JetSesid,
        tableid: JetTableid,
        index_name: &str,
        grbit: u32,
        key_spec: &str,
    ) -> JetErr {
        let keys = match parse_index_key_spec(key_spec) {
            Ok(k) => k,
            Err(e) => return e,
        };
        let table = match self.resolve_table_mut(sesid, tableid) {
            Ok(t) => t,
            Err(e) => return e,
        };
        if table.find_index(index_name).is_some() {
            return JET_ERR_INDEX_DUPLICATE;
        }
        for seg in &keys {
            if table.find_column_by_name(&seg.column_name).is_none() {
                return JET_ERR_COLUMN_NOT_FOUND;
            }
        }
        table.indexes.push(JetIndexDef {
            name: index_name.to_string(),
            keys,
            grbit,
        });
        JET_ERR_SUCCESS
    }

    pub fn jet_set_current_index(
        &mut self,
        sesid: JetSesid,
        tableid: JetTableid,
        index_name: Option<&str>,
    ) -> JetErr {
        if let Some(name) = index_name {
            let table = match self.resolve_table(sesid, tableid) {
                Ok(t) => t,
                Err(e) => return e,
            };
            if table.find_index(name).is_none() {
                return JET_ERR_INDEX_NOT_FOUND;
            }
        }
        let Some(cursor) = self.cursors.get_mut(&tableid) else {
            return JET_ERR_TABLE_NOT_FOUND;
        };
        cursor.current_index = index_name.map(str::to_string);
        cursor.search_key.clear();
        JET_ERR_SUCCESS
    }

    pub fn jet_begin_transaction(&mut self, sesid: JetSesid) -> JetErr {
        let Some(inst_id) = self.sessions.get(&sesid).map(|s| s.instance) else {
            return JET_ERR_INVALID_SESID;
        };
        let Some(snapshot) = self.instances.get(&inst_id).map(|i| i.databases.clone()) else {
            return JET_ERR_INVALID_INSTANCE;
        };
        if let Some(sess) = self.sessions.get_mut(&sesid) {
            sess.tx_savepoints.push(snapshot);
        }
        JET_ERR_SUCCESS
    }

    pub fn jet_commit_transaction(&mut self, sesid: JetSesid) -> JetErr {
        let Some(sess) = self.sessions.get_mut(&sesid) else {
            return JET_ERR_INVALID_SESID;
        };
        if sess.tx_savepoints.pop().is_none() {
            return JET_ERR_NOT_IN_TRANSACTION;
        }
        JET_ERR_SUCCESS
    }

    pub fn jet_rollback(&mut self, sesid: JetSesid, grbit: u32) -> JetErr {
        let Some(sess) = self.sessions.get_mut(&sesid) else {
            return JET_ERR_INVALID_SESID;
        };
        if sess.tx_savepoints.is_empty() {
            return JET_ERR_NOT_IN_TRANSACTION;
        }
        let inst_id = sess.instance;
        let restored = if (grbit & JET_BIT_ROLLBACK_ALL) != 0 {
            let first = sess.tx_savepoints.remove(0);
            sess.tx_savepoints.clear();
            first
        } else {
            sess.tx_savepoints.pop().unwrap()
        };
        if let Some(inst) = self.instances.get_mut(&inst_id) {
            inst.databases = restored;
        }
        // Clear pending updates on cursors belonging to this session.
        for c in self.cursors.values_mut() {
            if c.sesid == sesid {
                c.pending_update = None;
            }
        }
        JET_ERR_SUCCESS
    }

    pub fn jet_prepare_update(
        &mut self,
        sesid: JetSesid,
        tableid: JetTableid,
        prep: u32,
    ) -> JetErr {
        if prep == JET_PREP_CANCEL {
            let Some(cursor) = self.cursors.get_mut(&tableid).filter(|c| c.sesid == sesid) else {
                return JET_ERR_TABLE_NOT_FOUND;
            };
            cursor.pending_update = None;
            return JET_ERR_SUCCESS;
        }

        let current_row = match self.cursors.get(&tableid).filter(|c| c.sesid == sesid) {
            Some(c) => c.current_row_id,
            None => return JET_ERR_TABLE_NOT_FOUND,
        };

        let table = match self.resolve_table(sesid, tableid) {
            Ok(t) => t,
            Err(e) => return e,
        };

        let (staged, target_row_id) = match prep {
            JET_PREP_INSERT => {
                let mut defaults = BTreeMap::new();
                for col in &table.columns {
                    if let Some(def) = &col.default_value {
                        defaults.insert(col.column_id, def.clone());
                    }
                }
                (defaults, None)
            }
            JET_PREP_REPLACE => {
                let Some(rid) = current_row else {
                    return JET_ERR_NO_CURRENT_RECORD;
                };
                let Some(rec) = table.records.iter().find(|r| r.row_id == rid) else {
                    return JET_ERR_NO_CURRENT_RECORD;
                };
                (rec.columns.clone(), Some(rid))
            }
            _ => return JET_ERR_INVALID_PARAMETER,
        };

        if let Some(cursor) = self.cursors.get_mut(&tableid) {
            cursor.pending_update = Some(JetPendingUpdate {
                prep,
                target_row_id,
                staged,
            });
        }
        JET_ERR_SUCCESS
    }

    pub fn jet_set_column(
        &mut self,
        sesid: JetSesid,
        tableid: JetTableid,
        column_id: JetColumnid,
        data: &[u8],
    ) -> JetErr {
        {
            let table = match self.resolve_table(sesid, tableid) {
                Ok(t) => t,
                Err(e) => return e,
            };
            if table.find_column_by_id(column_id).is_none() {
                return JET_ERR_COLUMN_NOT_FOUND;
            }
        }
        let Some(cursor) = self.cursors.get_mut(&tableid).filter(|c| c.sesid == sesid) else {
            return JET_ERR_TABLE_NOT_FOUND;
        };
        let Some(pending) = cursor.pending_update.as_mut() else {
            return JET_ERR_UPDATE_NOT_PREPARED;
        };
        pending.staged.insert(column_id, data.to_vec());
        JET_ERR_SUCCESS
    }

    pub fn jet_update(&mut self, sesid: JetSesid, tableid: JetTableid) -> JetErr {
        let pending = {
            let Some(cursor) = self.cursors.get_mut(&tableid).filter(|c| c.sesid == sesid) else {
                return JET_ERR_TABLE_NOT_FOUND;
            };
            let Some(p) = cursor.pending_update.take() else {
                return JET_ERR_UPDATE_NOT_PREPARED;
            };
            p
        };

        let new_row_id = {
            let table = match self.resolve_table_mut(sesid, tableid) {
                Ok(t) => t,
                Err(e) => return e,
            };

            let mut cols = pending.staged;
            if pending.prep == JET_PREP_INSERT {
                for col in &table.columns {
                    if (col.grbit & JET_BIT_COLUMN_AUTOINCREMENT) != 0
                        && !cols.contains_key(&col.column_id)
                    {
                        let next_val = table
                            .autoinc_counters
                            .entry(col.column_id)
                            .or_insert(1);
                        let v = *next_val;
                        *next_val += 1;
                        cols.insert(col.column_id, v.to_le_bytes().to_vec());
                    }
                }
            }

            if let Err(e) = table.check_unique_constraints(&cols, pending.target_row_id) {
                return e;
            }

            match pending.prep {
                JET_PREP_INSERT => {
                    let row_id = table.next_row_id;
                    table.next_row_id += 1;
                    table.records.push(JetRecord {
                        row_id,
                        columns: cols,
                    });
                    row_id
                }
                JET_PREP_REPLACE => {
                    let Some(rid) = pending.target_row_id else {
                        return JET_ERR_NO_CURRENT_RECORD;
                    };
                    let Some(rec) = table.records.iter_mut().find(|r| r.row_id == rid) else {
                        return JET_ERR_NO_CURRENT_RECORD;
                    };
                    rec.columns = cols;
                    rid
                }
                _ => return JET_ERR_INVALID_PARAMETER,
            }
        };

        if let Some(cursor) = self.cursors.get_mut(&tableid) {
            cursor.current_row_id = Some(new_row_id);
        }
        JET_ERR_SUCCESS
    }

    pub fn jet_delete(&mut self, sesid: JetSesid, tableid: JetTableid) -> JetErr {
        let Some(rid) = self
            .cursors
            .get(&tableid)
            .filter(|c| c.sesid == sesid)
            .and_then(|c| c.current_row_id)
        else {
            return JET_ERR_NO_CURRENT_RECORD;
        };
        let table = match self.resolve_table_mut(sesid, tableid) {
            Ok(t) => t,
            Err(e) => return e,
        };
        let before = table.records.len();
        table.records.retain(|r| r.row_id != rid);
        if table.records.len() == before {
            return JET_ERR_NO_CURRENT_RECORD;
        }
        if let Some(cursor) = self.cursors.get_mut(&tableid) {
            cursor.current_row_id = None;
        }
        JET_ERR_SUCCESS
    }

    pub fn jet_move(&mut self, sesid: JetSesid, tableid: JetTableid, c_row: i32) -> JetErr {
        let (index_name, cur_rid) = {
            let Some(c) = self.cursors.get(&tableid).filter(|c| c.sesid == sesid) else {
                return JET_ERR_TABLE_NOT_FOUND;
            };
            (c.current_index.clone(), c.current_row_id)
        };
        let ordered = {
            let table = match self.resolve_table(sesid, tableid) {
                Ok(t) => t,
                Err(e) => return e,
            };
            table.ordered_row_ids(index_name.as_deref())
        };
        if ordered.is_empty() {
            if let Some(c) = self.cursors.get_mut(&tableid) {
                c.current_row_id = None;
            }
            return JET_ERR_NO_CURRENT_RECORD;
        }

        let target_idx: Option<usize> = if c_row == JET_MOVE_FIRST {
            Some(0)
        } else if c_row == JET_MOVE_LAST {
            Some(ordered.len() - 1)
        } else {
            let cur_pos = cur_rid.and_then(|rid| ordered.iter().position(|&r| r == rid));
            match cur_pos {
                Some(pos) => {
                    let next = pos as isize + c_row as isize;
                    if next >= 0 && (next as usize) < ordered.len() {
                        Some(next as usize)
                    } else {
                        None
                    }
                }
                None => {
                    if c_row > 0 {
                        Some(0)
                    } else {
                        None
                    }
                }
            }
        };

        let Some(c) = self.cursors.get_mut(&tableid) else {
            return JET_ERR_TABLE_NOT_FOUND;
        };
        if let Some(idx) = target_idx {
            c.current_row_id = Some(ordered[idx]);
            JET_ERR_SUCCESS
        } else {
            c.current_row_id = None;
            JET_ERR_NO_CURRENT_RECORD
        }
    }

    pub fn jet_retrieve_column(
        &self,
        sesid: JetSesid,
        tableid: JetTableid,
        column_id: JetColumnid,
    ) -> Result<Option<Vec<u8>>, JetErr> {
        let cursor = self
            .cursors
            .get(&tableid)
            .filter(|c| c.sesid == sesid)
            .ok_or(JET_ERR_TABLE_NOT_FOUND)?;
        let rid = cursor.current_row_id.ok_or(JET_ERR_NO_CURRENT_RECORD)?;
        let table = self.resolve_table(sesid, tableid)?;
        if table.find_column_by_id(column_id).is_none() {
            return Err(JET_ERR_COLUMN_NOT_FOUND);
        }
        let rec = table
            .records
            .iter()
            .find(|r| r.row_id == rid)
            .ok_or(JET_ERR_NO_CURRENT_RECORD)?;
        Ok(rec.columns.get(&column_id).cloned())
    }

    pub fn jet_make_key(
        &mut self,
        sesid: JetSesid,
        tableid: JetTableid,
        data: &[u8],
        new_key: bool,
    ) -> JetErr {
        let Some(cursor) = self.cursors.get_mut(&tableid).filter(|c| c.sesid == sesid) else {
            return JET_ERR_TABLE_NOT_FOUND;
        };
        if new_key {
            cursor.search_key.clear();
        }
        cursor.search_key.push(data.to_vec());
        JET_ERR_SUCCESS
    }

    pub fn jet_seek(&mut self, sesid: JetSesid, tableid: JetTableid, grbit: u32) -> JetErr {
        let (index_name, search_key) = {
            let Some(c) = self.cursors.get(&tableid).filter(|c| c.sesid == sesid) else {
                return JET_ERR_TABLE_NOT_FOUND;
            };
            (c.current_index.clone(), c.search_key.clone())
        };
        if search_key.is_empty() {
            return JET_ERR_INVALID_PARAMETER;
        }

        let found_row = {
            let table = match self.resolve_table(sesid, tableid) {
                Ok(t) => t,
                Err(e) => return e,
            };
            let index = match index_name.as_deref() {
                Some(name) => match table.find_index(name) {
                    Some(i) => i,
                    None => return JET_ERR_INDEX_NOT_FOUND,
                },
                None => match table.primary_index() {
                    Some(i) => i,
                    None => return JET_ERR_INDEX_NOT_FOUND,
                },
            };

            let ordered = table.ordered_row_ids(Some(&index.name));
            let cmp_row_to_key = |row_id: u64| -> Ordering {
                let rec = table.records.iter().find(|r| r.row_id == row_id).unwrap();
                for (seg_idx, key_bytes) in search_key.iter().enumerate() {
                    let Some(seg) = index.keys.get(seg_idx) else {
                        break;
                    };
                    let Some(col) = table.find_column_by_name(&seg.column_name) else {
                        continue;
                    };
                    let val = rec
                        .columns
                        .get(&col.column_id)
                        .map(Vec::as_slice)
                        .unwrap_or(&[]);
                    let ord = compare_column_bytes(col.coltyp, val, key_bytes);
                    let ord = if seg.descending { ord.reverse() } else { ord };
                    if ord != Ordering::Equal {
                        return ord;
                    }
                }
                Ordering::Equal
            };

            if (grbit & JET_BIT_SEEK_EQ) != 0 {
                ordered
                    .into_iter()
                    .find(|&rid| cmp_row_to_key(rid) == Ordering::Equal)
            } else if (grbit & JET_BIT_SEEK_GE) != 0 {
                ordered
                    .into_iter()
                    .find(|&rid| matches!(cmp_row_to_key(rid), Ordering::Equal | Ordering::Greater))
            } else if (grbit & JET_BIT_SEEK_GT) != 0 {
                ordered
                    .into_iter()
                    .find(|&rid| cmp_row_to_key(rid) == Ordering::Greater)
            } else if (grbit & JET_BIT_SEEK_LE) != 0 {
                ordered
                    .into_iter()
                    .rev()
                    .find(|&rid| matches!(cmp_row_to_key(rid), Ordering::Equal | Ordering::Less))
            } else if (grbit & JET_BIT_SEEK_LT) != 0 {
                ordered
                    .into_iter()
                    .rev()
                    .find(|&rid| cmp_row_to_key(rid) == Ordering::Less)
            } else {
                return JET_ERR_INVALID_PARAMETER;
            }
        };

        let Some(c) = self.cursors.get_mut(&tableid) else {
            return JET_ERR_TABLE_NOT_FOUND;
        };
        c.search_key.clear();
        if let Some(rid) = found_row {
            c.current_row_id = Some(rid);
            JET_ERR_SUCCESS
        } else {
            JET_ERR_RECORD_NOT_FOUND
        }
    }

    pub fn table_record_count(
        &self,
        sesid: JetSesid,
        tableid: JetTableid,
    ) -> Result<usize, JetErr> {
        Ok(self.resolve_table(sesid, tableid)?.records.len())
    }

    pub fn table_name(&self, sesid: JetSesid, tableid: JetTableid) -> Result<&str, JetErr> {
        Ok(self.resolve_table(sesid, tableid)?.name.as_str())
    }

    pub fn database_path(&self, sesid: JetSesid, dbid: JetDbid) -> Result<&str, JetErr> {
        let inst_id = self
            .sessions
            .get(&sesid)
            .ok_or(JET_ERR_INVALID_SESID)?
            .instance;
        let db_key = self
            .open_dbs
            .get(&dbid)
            .filter(|d| d.sesid == sesid)
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)?
            .db_key
            .as_str();
        self.instances
            .get(&inst_id)
            .ok_or(JET_ERR_INVALID_INSTANCE)?
            .databases
            .get(db_key)
            .map(|db| db.path.as_str())
            .ok_or(JET_ERR_DATABASE_NOT_FOUND)
    }
}
