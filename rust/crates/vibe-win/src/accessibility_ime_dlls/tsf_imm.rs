//! `msctf.dll` (Text Services Framework / TSF) and `imm32.dll` (Input Method Manager).

use std::collections::{BTreeMap, BTreeSet};

use super::msaa_uia::{Point, Rect, E_FAIL, E_INVALIDARG};

// ============================================================================
// 3. msctf.dll (Text Services Framework)
// ============================================================================

/// TSF GUID representation for CLSIDs, categories, and display attribute atoms.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TfGuid(pub String);

impl TfGuid {
    pub fn new(id: &str) -> Self {
        Self(id.to_ascii_uppercase())
    }
}

/// TSF display attribute styling (`TF_DISPLAYATTRIBUTE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TfDisplayAttribute {
    pub guid: TfGuid,
    pub description: String,
    pub text_color_rgb: u32,
    pub bg_color_rgb: u32,
    pub underline_style: TfLineStyle,
    pub underline_bold: bool,
    pub attr_info: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TfLineStyle {
    None,
    Solid,
    Dot,
    Dash,
    Squiggle,
}

/// Active composition span within an `ITfContext`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TfComposition {
    pub composition_id: u64,
    pub start_offset: usize,
    pub end_offset: usize,
    pub text: String,
    pub display_attr_guid: Option<TfGuid>,
    pub active: bool,
}

/// `ITfContext` holding document text, selection range, and compositions.
#[derive(Debug, Clone)]
pub struct TfContext {
    pub context_id: u64,
    pub doc_mgr_id: u64,
    pub text: String,
    pub selection_start: usize,
    pub selection_end: usize,
    pub compositions: BTreeMap<u64, TfComposition>,
    pub edit_session_depth: u32,
}

/// `ITfDocumentMgr` owning a stack of `ITfContext` objects.
#[derive(Debug, Clone)]
pub struct TfDocumentMgr {
    pub doc_mgr_id: u64,
    pub thread_mgr_id: u64,
    pub context_stack: Vec<u64>,
}

/// `ITfThreadMgr` per-thread TSF manager.
#[derive(Debug, Clone)]
pub struct TfThreadMgr {
    pub thread_mgr_id: u64,
    pub thread_id: u32,
    pub client_id: u32,
    pub active: bool,
    pub focus_doc_mgr: Option<u64>,
    pub doc_mgrs: Vec<u64>,
}

/// Registered TSF language profile (`ITfInputProcessorProfiles`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TfLanguageProfile {
    pub clsid: TfGuid,
    pub lang_id: u16,
    pub profile_guid: TfGuid,
    pub description: String,
    pub enabled: bool,
    pub active: bool,
}

/// `ITfCategoryMgr` GUID-to-category and GUID-to-atom registry.
#[derive(Debug, Clone, Default)]
pub struct TfCategoryMgr {
    next_atom: u32,
    categories: BTreeMap<TfGuid, BTreeSet<TfGuid>>,
    guid_to_atom: BTreeMap<TfGuid, u32>,
    atom_to_guid: BTreeMap<u32, TfGuid>,
}

impl TfCategoryMgr {
    pub fn new() -> Self {
        Self {
            next_atom: 0xC000,
            categories: BTreeMap::new(),
            guid_to_atom: BTreeMap::new(),
            atom_to_guid: BTreeMap::new(),
        }
    }

    pub fn register_category(&mut self, clsid: TfGuid, category: TfGuid) {
        self.categories.entry(category).or_default().insert(clsid);
    }

    pub fn is_in_category(&self, clsid: &TfGuid, category: &TfGuid) -> bool {
        self.categories
            .get(category)
            .map(|set| set.contains(clsid))
            .unwrap_or(false)
    }

    pub fn register_guid(&mut self, guid: TfGuid) -> u32 {
        if let Some(&atom) = self.guid_to_atom.get(&guid) {
            return atom;
        }
        let atom = self.next_atom;
        self.next_atom += 1;
        self.guid_to_atom.insert(guid.clone(), atom);
        self.atom_to_guid.insert(atom, guid);
        atom
    }

    pub fn get_guid(&self, atom: u32) -> Option<&TfGuid> {
        self.atom_to_guid.get(&atom)
    }
}

/// `ITfDisplayAttributeMgr` registry.
#[derive(Debug, Clone, Default)]
pub struct TfDisplayAttributeMgr {
    attributes: BTreeMap<TfGuid, TfDisplayAttribute>,
}

impl TfDisplayAttributeMgr {
    pub fn new() -> Self {
        let mut mgr = Self {
            attributes: BTreeMap::new(),
        };
        mgr.register_attribute(TfDisplayAttribute {
            guid: TfGuid::new("{00000001-0000-0000-0000-000000000001}"),
            description: "Input".to_string(),
            text_color_rgb: 0x000000,
            bg_color_rgb: 0xFFFFFF,
            underline_style: TfLineStyle::Dot,
            underline_bold: false,
            attr_info: 0,
        });
        mgr.register_attribute(TfDisplayAttribute {
            guid: TfGuid::new("{00000002-0000-0000-0000-000000000002}"),
            description: "TargetConverted".to_string(),
            text_color_rgb: 0xFFFFFF,
            bg_color_rgb: 0x0078D7,
            underline_style: TfLineStyle::Solid,
            underline_bold: true,
            attr_info: 1,
        });
        mgr
    }

    pub fn register_attribute(&mut self, attr: TfDisplayAttribute) {
        self.attributes.insert(attr.guid.clone(), attr);
    }

    pub fn get_display_attribute_info(&self, guid: &TfGuid) -> Option<&TfDisplayAttribute> {
        self.attributes.get(guid)
    }

    pub fn count(&self) -> usize {
        self.attributes.len()
    }
}

/// `ITfInputProcessorProfiles` manager.
#[derive(Debug, Clone, Default)]
pub struct TfInputProcessorProfiles {
    pub current_lang_id: u16,
    pub profiles: Vec<TfLanguageProfile>,
}

impl TfInputProcessorProfiles {
    pub fn new() -> Self {
        Self {
            current_lang_id: 0x0409, // en-US
            profiles: vec![
                TfLanguageProfile {
                    clsid: TfGuid::new("{00000000-0000-0000-0000-000000000409}"),
                    lang_id: 0x0409,
                    profile_guid: TfGuid::new("{10000000-0000-0000-0000-000000000409}"),
                    description: "English (United States) - US".to_string(),
                    enabled: true,
                    active: true,
                },
                TfLanguageProfile {
                    clsid: TfGuid::new("{03B5835F-F03C-411B-9CE2-AA23E1171E36}"),
                    lang_id: 0x0411,
                    profile_guid: TfGuid::new("{A76C93D9-5523-4E90-AAFA-4DB112F9AC76}"),
                    description: "Microsoft IME (Japanese)".to_string(),
                    enabled: true,
                    active: false,
                },
            ],
        }
    }

    pub fn register_profile(&mut self, profile: TfLanguageProfile) {
        self.profiles.push(profile);
    }

    pub fn change_current_language(&mut self, lang_id: u16) -> Result<(), i32> {
        let mut found = false;
        for p in &mut self.profiles {
            if p.lang_id == lang_id && p.enabled {
                p.active = true;
                found = true;
            } else {
                p.active = false;
            }
        }
        if found {
            self.current_lang_id = lang_id;
            Ok(())
        } else {
            Err(E_INVALIDARG)
        }
    }

    pub fn active_profile(&self) -> Option<&TfLanguageProfile> {
        self.profiles.iter().find(|p| p.active)
    }
}

/// `msctf.dll` TSF runtime.
#[derive(Debug, Clone)]
pub struct MsCtfDll {
    next_id: u64,
    next_client_id: u32,
    thread_mgrs: BTreeMap<u64, TfThreadMgr>,
    thread_to_mgr: BTreeMap<u32, u64>,
    doc_mgrs: BTreeMap<u64, TfDocumentMgr>,
    contexts: BTreeMap<u64, TfContext>,
    profiles: Option<TfInputProcessorProfiles>,
    display_attr_mgr: Option<TfDisplayAttributeMgr>,
    category_mgr: Option<TfCategoryMgr>,
}

impl Default for MsCtfDll {
    fn default() -> Self {
        Self::new()
    }
}

impl MsCtfDll {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            next_client_id: 100,
            thread_mgrs: BTreeMap::new(),
            thread_to_mgr: BTreeMap::new(),
            doc_mgrs: BTreeMap::new(),
            contexts: BTreeMap::new(),
            profiles: None,
            display_attr_mgr: None,
            category_mgr: None,
        }
    }

    fn alloc_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// `TF_CreateThreadMgr(pptim)`
    pub fn tf_create_thread_mgr(&mut self, thread_id: u32) -> Result<u64, i32> {
        if thread_id == 0 {
            return Err(E_INVALIDARG);
        }
        if let Some(&existing) = self.thread_to_mgr.get(&thread_id) {
            return Ok(existing);
        }
        let id = self.alloc_id();
        let client_id = self.next_client_id;
        self.next_client_id += 1;
        self.thread_mgrs.insert(
            id,
            TfThreadMgr {
                thread_mgr_id: id,
                thread_id,
                client_id,
                active: false,
                focus_doc_mgr: None,
                doc_mgrs: Vec::new(),
            },
        );
        self.thread_to_mgr.insert(thread_id, id);
        Ok(id)
    }

    /// `TF_GetThreadMgr(pptim)`
    pub fn tf_get_thread_mgr(&self, thread_id: u32) -> Result<u64, i32> {
        self.thread_to_mgr.get(&thread_id).copied().ok_or(E_FAIL)
    }

    /// `ITfThreadMgr::Activate`
    pub fn activate_thread_mgr(&mut self, thread_mgr_id: u64) -> Result<u32, i32> {
        let tm = self
            .thread_mgrs
            .get_mut(&thread_mgr_id)
            .ok_or(E_INVALIDARG)?;
        tm.active = true;
        Ok(tm.client_id)
    }

    /// `ITfThreadMgr::CreateDocumentMgr`
    pub fn create_document_mgr(&mut self, thread_mgr_id: u64) -> Result<u64, i32> {
        if !self.thread_mgrs.contains_key(&thread_mgr_id) {
            return Err(E_INVALIDARG);
        }
        let doc_id = self.alloc_id();
        self.doc_mgrs.insert(
            doc_id,
            TfDocumentMgr {
                doc_mgr_id: doc_id,
                thread_mgr_id,
                context_stack: Vec::new(),
            },
        );
        if let Some(tm) = self.thread_mgrs.get_mut(&thread_mgr_id) {
            tm.doc_mgrs.push(doc_id);
        }
        Ok(doc_id)
    }

    /// `ITfThreadMgr::SetFocus`
    pub fn set_focus(&mut self, thread_mgr_id: u64, doc_mgr_id: Option<u64>) -> Result<(), i32> {
        if let Some(doc_id) = doc_mgr_id {
            if !self.doc_mgrs.contains_key(&doc_id) {
                return Err(E_INVALIDARG);
            }
        }
        let tm = self
            .thread_mgrs
            .get_mut(&thread_mgr_id)
            .ok_or(E_INVALIDARG)?;
        tm.focus_doc_mgr = doc_mgr_id;
        Ok(())
    }

    /// `ITfDocumentMgr::CreateContext` + `Push`
    pub fn create_and_push_context(&mut self, doc_mgr_id: u64) -> Result<u64, i32> {
        if !self.doc_mgrs.contains_key(&doc_mgr_id) {
            return Err(E_INVALIDARG);
        }
        let ctx_id = self.alloc_id();
        self.contexts.insert(
            ctx_id,
            TfContext {
                context_id: ctx_id,
                doc_mgr_id,
                text: String::new(),
                selection_start: 0,
                selection_end: 0,
                compositions: BTreeMap::new(),
                edit_session_depth: 0,
            },
        );
        if let Some(doc) = self.doc_mgrs.get_mut(&doc_mgr_id) {
            doc.context_stack.push(ctx_id);
        }
        Ok(ctx_id)
    }

    /// `ITfContextComposition::StartComposition`
    pub fn start_composition(
        &mut self,
        context_id: u64,
        initial_text: &str,
        display_attr_guid: Option<TfGuid>,
    ) -> Result<u64, i32> {
        if !self.contexts.contains_key(&context_id) {
            return Err(E_INVALIDARG);
        }
        let comp_id = self.alloc_id();
        let ctx = self.contexts.get_mut(&context_id).ok_or(E_INVALIDARG)?;
        let start = ctx.text.len();
        ctx.text.push_str(initial_text);
        let end = ctx.text.len();
        ctx.selection_start = end;
        ctx.selection_end = end;
        ctx.compositions.insert(
            comp_id,
            TfComposition {
                composition_id: comp_id,
                start_offset: start,
                end_offset: end,
                text: initial_text.to_string(),
                display_attr_guid,
                active: true,
            },
        );
        Ok(comp_id)
    }

    /// Updates composition text and finalizes (`ITfComposition::EndComposition`).
    pub fn end_composition(
        &mut self,
        context_id: u64,
        composition_id: u64,
        committed_text: &str,
    ) -> Result<(), i32> {
        let ctx = self.contexts.get_mut(&context_id).ok_or(E_INVALIDARG)?;
        let comp = ctx
            .compositions
            .get_mut(&composition_id)
            .ok_or(E_INVALIDARG)?;
        if !comp.active {
            return Err(E_FAIL);
        }
        let start = comp.start_offset.min(ctx.text.len());
        let end = comp.end_offset.min(ctx.text.len());
        ctx.text.replace_range(start..end, committed_text);
        comp.text = committed_text.to_string();
        comp.end_offset = start + committed_text.len();
        comp.active = false;
        ctx.selection_start = comp.end_offset;
        ctx.selection_end = comp.end_offset;
        Ok(())
    }

    pub fn context(&self, context_id: u64) -> Option<&TfContext> {
        self.contexts.get(&context_id)
    }

    pub fn thread_mgr(&self, thread_mgr_id: u64) -> Option<&TfThreadMgr> {
        self.thread_mgrs.get(&thread_mgr_id)
    }

    /// `TF_CreateInputProcessorProfiles(ppipr)`
    pub fn tf_create_input_processor_profiles(&mut self) -> &mut TfInputProcessorProfiles {
        self.profiles
            .get_or_insert_with(TfInputProcessorProfiles::new)
    }

    /// `TF_CreateDisplayAttributeMgr(ppdam)`
    pub fn tf_create_display_attribute_mgr(&mut self) -> &mut TfDisplayAttributeMgr {
        self.display_attr_mgr
            .get_or_insert_with(TfDisplayAttributeMgr::new)
    }

    /// `TF_CreateCategoryMgr(ppcat)`
    pub fn tf_create_category_mgr(&mut self) -> &mut TfCategoryMgr {
        self.category_mgr.get_or_insert_with(TfCategoryMgr::new)
    }
}

// ============================================================================
// 4. imm32.dll (Input Method Manager)
// ============================================================================

/// Composition string flags (`GCS_*`).
pub const GCS_COMPREADSTR: u32 = 0x0001;
pub const GCS_COMPSTR: u32 = 0x0008;
pub const GCS_CURSORPOS: u32 = 0x0080;
pub const GCS_RESULTREADSTR: u32 = 0x0200;
pub const GCS_RESULTSTR: u32 = 0x0800;

/// `ImmSetCompositionStringW` flags (`SCS_*`).
pub const SCS_SETSTR: u32 = 0x0009;
pub const SCS_CHANGEATTR: u32 = 0x0012;
pub const SCS_CHANGECLAUSE: u32 = 0x0024;

/// `ImmNotifyIME` actions (`NI_*`).
pub const NI_OPENCANDIDATE: u32 = 0x0010;
pub const NI_CLOSECANDIDATE: u32 = 0x0011;
pub const NI_SELECTCANDIDATESTR: u32 = 0x0012;
pub const NI_CHANGECANDIDATELIST: u32 = 0x0013;
pub const NI_COMPOSITIONSTR: u32 = 0x0015;

/// `ImmNotifyIME` sub-indices for `NI_COMPOSITIONSTR` (`CPS_*`).
pub const CPS_COMPLETE: u32 = 0x0001;
pub const CPS_CONVERT: u32 = 0x0002;
pub const CPS_REVERT: u32 = 0x0003;
pub const CPS_CANCEL: u32 = 0x0004;

/// `COMPOSITIONFORM`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CompositionForm {
    pub style: u32,
    pub current_pos: Point,
    pub area: Rect,
}

/// `CANDIDATEFORM`
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CandidateForm {
    pub index: u32,
    pub style: u32,
    pub current_pos: Point,
    pub area: Rect,
}

/// An Input Context (`HIMC`) managed by `imm32.dll`.
#[derive(Debug, Clone)]
pub struct ImmContext {
    pub himc: u64,
    pub open: bool,
    pub conversion_mode: u32,
    pub sentence_mode: u32,
    pub comp_str: String,
    pub comp_read_str: String,
    pub result_str: String,
    pub result_read_str: String,
    pub cursor_pos: u32,
    pub composition_form: CompositionForm,
    pub candidate_forms: BTreeMap<u32, CandidateForm>,
    pub candidates: Vec<String>,
    pub selected_candidate: usize,
    pub candidate_open: bool,
    pub ref_count: u32,
}

impl ImmContext {
    pub fn new(himc: u64) -> Self {
        Self {
            himc,
            open: false,
            conversion_mode: 0,
            sentence_mode: 0,
            comp_str: String::new(),
            comp_read_str: String::new(),
            result_str: String::new(),
            result_read_str: String::new(),
            cursor_pos: 0,
            composition_form: CompositionForm::default(),
            candidate_forms: BTreeMap::new(),
            candidates: Vec::new(),
            selected_candidate: 0,
            candidate_open: false,
            ref_count: 0,
        }
    }
}

/// `imm32.dll` state machine implementing full HIMC lifecycle and composition APIs.
#[derive(Debug, Clone)]
pub struct Imm32Dll {
    next_himc: u64,
    contexts: BTreeMap<u64, ImmContext>,
    hwnd_to_himc: BTreeMap<u64, u64>,
}

impl Default for Imm32Dll {
    fn default() -> Self {
        Self::new()
    }
}

impl Imm32Dll {
    pub fn new() -> Self {
        Self {
            next_himc: 0x0001_0000,
            contexts: BTreeMap::new(),
            hwnd_to_himc: BTreeMap::new(),
        }
    }

    /// `ImmCreateContext()`
    pub fn imm_create_context(&mut self) -> u64 {
        let himc = self.next_himc;
        self.next_himc += 4;
        self.contexts.insert(himc, ImmContext::new(himc));
        himc
    }

    /// `ImmDestroyContext(hIMC)`
    pub fn imm_destroy_context(&mut self, himc: u64) -> bool {
        self.hwnd_to_himc.retain(|_, v| *v != himc);
        self.contexts.remove(&himc).is_some()
    }

    /// `ImmAssociateContext(hWnd, hIMC)` returns previous HIMC (or 0).
    pub fn imm_associate_context(&mut self, hwnd: u64, himc: u64) -> u64 {
        if hwnd == 0 {
            return 0;
        }
        if himc == 0 {
            return self.hwnd_to_himc.remove(&hwnd).unwrap_or(0);
        }
        if !self.contexts.contains_key(&himc) {
            return 0;
        }
        self.hwnd_to_himc.insert(hwnd, himc).unwrap_or(0)
    }

    /// `ImmGetContext(hWnd)`
    pub fn imm_get_context(&mut self, hwnd: u64) -> u64 {
        if hwnd == 0 {
            return 0;
        }
        let himc = if let Some(&existing) = self.hwnd_to_himc.get(&hwnd) {
            existing
        } else {
            let created = self.imm_create_context();
            self.hwnd_to_himc.insert(hwnd, created);
            created
        };
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            ctx.ref_count = ctx.ref_count.saturating_add(1);
        }
        himc
    }

    /// `ImmReleaseContext(hWnd, hIMC)`
    pub fn imm_release_context(&mut self, hwnd: u64, himc: u64) -> bool {
        if hwnd == 0 {
            return false;
        }
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            ctx.ref_count = ctx.ref_count.saturating_sub(1);
            true
        } else {
            false
        }
    }

    /// `ImmGetOpenStatus(hIMC)`
    pub fn imm_get_open_status(&self, himc: u64) -> bool {
        self.contexts.get(&himc).map(|c| c.open).unwrap_or(false)
    }

    /// `ImmSetOpenStatus(hIMC, fOpen)`
    pub fn imm_set_open_status(&mut self, himc: u64, open: bool) -> bool {
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            ctx.open = open;
            true
        } else {
            false
        }
    }

    /// `ImmSetCompositionStringW(hIMC, dwIndex, lpComp, dwCompLen, lpRead, dwReadLen)`
    pub fn imm_set_composition_string_w(
        &mut self,
        himc: u64,
        index: u32,
        comp: Option<&str>,
        read: Option<&str>,
    ) -> bool {
        let Some(ctx) = self.contexts.get_mut(&himc) else {
            return false;
        };
        if index == SCS_SETSTR {
            if let Some(s) = comp {
                ctx.comp_str = s.to_string();
                ctx.cursor_pos = s.chars().count() as u32;
            }
            if let Some(r) = read {
                ctx.comp_read_str = r.to_string();
            }
            true
        } else {
            matches!(index, SCS_CHANGEATTR | SCS_CHANGECLAUSE)
        }
    }

    /// `ImmGetCompositionStringW(hIMC, dwIndex, lpBuf, dwBufLen)`
    pub fn imm_get_composition_string_w(&self, himc: u64, index: u32) -> Option<String> {
        let ctx = self.contexts.get(&himc)?;
        match index {
            GCS_COMPSTR => Some(ctx.comp_str.clone()),
            GCS_COMPREADSTR => Some(ctx.comp_read_str.clone()),
            GCS_RESULTSTR => Some(ctx.result_str.clone()),
            GCS_RESULTREADSTR => Some(ctx.result_read_str.clone()),
            _ => None,
        }
    }

    /// `ImmSetCompositionWindow(hIMC, lpCompForm)`
    pub fn imm_set_composition_window(&mut self, himc: u64, form: CompositionForm) -> bool {
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            ctx.composition_form = form;
            true
        } else {
            false
        }
    }

    /// `ImmSetCandidateWindow(hIMC, lpCandidate)`
    pub fn imm_set_candidate_window(&mut self, himc: u64, form: CandidateForm) -> bool {
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            ctx.candidate_forms.insert(form.index, form);
            true
        } else {
            false
        }
    }

    /// Populates candidate strings for an HIMC.
    pub fn set_candidates(&mut self, himc: u64, candidates: Vec<String>) -> bool {
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            ctx.candidates = candidates;
            ctx.selected_candidate = 0;
            true
        } else {
            false
        }
    }

    /// `ImmNotifyIME(hIMC, dwAction, dwIndex, dwValue)`
    pub fn imm_notify_ime(&mut self, himc: u64, action: u32, index: u32, value: u32) -> bool {
        let Some(ctx) = self.contexts.get_mut(&himc) else {
            return false;
        };
        match action {
            NI_OPENCANDIDATE => {
                ctx.candidate_open = true;
                true
            }
            NI_CLOSECANDIDATE => {
                ctx.candidate_open = false;
                true
            }
            NI_SELECTCANDIDATESTR => {
                let idx = value as usize;
                if idx < ctx.candidates.len() {
                    ctx.selected_candidate = idx;
                    ctx.comp_str = ctx.candidates[idx].clone();
                    true
                } else {
                    false
                }
            }
            NI_CHANGECANDIDATELIST => true,
            NI_COMPOSITIONSTR => match index {
                CPS_COMPLETE => {
                    ctx.result_str = std::mem::take(&mut ctx.comp_str);
                    ctx.result_read_str = std::mem::take(&mut ctx.comp_read_str);
                    ctx.cursor_pos = 0;
                    ctx.candidate_open = false;
                    true
                }
                CPS_CONVERT => {
                    if let Some(first) = ctx.candidates.get(ctx.selected_candidate) {
                        ctx.comp_str = first.clone();
                    }
                    true
                }
                CPS_REVERT => {
                    if !ctx.comp_read_str.is_empty() {
                        ctx.comp_str = ctx.comp_read_str.clone();
                    }
                    true
                }
                CPS_CANCEL => {
                    ctx.comp_str.clear();
                    ctx.comp_read_str.clear();
                    ctx.cursor_pos = 0;
                    ctx.candidate_open = false;
                    true
                }
                _ => false,
            },
            _ => false,
        }
    }

    pub fn context(&self, himc: u64) -> Option<&ImmContext> {
        self.contexts.get(&himc)
    }
}
