//! `imm32.dll` Input Method Manager (IMM32) for vibeOS.
//!
//! Manages per-window Input Method Contexts (`HIMC`), open/close state,
//! conversion and sentence modes, active composition and result strings,
//! cursor position, composition/candidate window placement, candidate lists,
//! and `ImmNotifyIME` finalize/cancel actions.
//!
//! Zero external crate dependencies; compiles cleanly for `x86_64` and
//! `wasm32-unknown-unknown`.

use std::collections::{BTreeMap, BTreeSet};

/// Window handle type matching Win32 `HWND`.
pub type Hwnd = u64;
/// Input Method Context handle matching Win32 `HIMC`.
pub type Himc = u64;

// GetCompositionString / WM_IME_COMPOSITION lParam bitflags.
pub const GCS_COMPREADSTR: u32 = 0x0001;
pub const GCS_COMPREADATTR: u32 = 0x0002;
pub const GCS_COMPREADCLAUSE: u32 = 0x0004;
pub const GCS_COMPSTR: u32 = 0x0008;
pub const GCS_COMPATTR: u32 = 0x0010;
pub const GCS_COMPCLAUSE: u32 = 0x0020;
pub const GCS_CURSORPOS: u32 = 0x0080;
pub const GCS_DELTASTART: u32 = 0x0100;
pub const GCS_RESULTREADSTR: u32 = 0x0200;
pub const GCS_RESULTREADCLAUSE: u32 = 0x0400;
pub const GCS_RESULTSTR: u32 = 0x0800;
pub const GCS_RESULTCLAUSE: u32 = 0x1000;

// SetCompositionString dwIndex values.
pub const SCS_SETSTR: u32 = GCS_COMPREADSTR | GCS_COMPSTR;
pub const SCS_CHANGEATTR: u32 = GCS_COMPREADATTR | GCS_COMPATTR;
pub const SCS_CHANGECLAUSE: u32 = GCS_COMPREADCLAUSE | GCS_COMPCLAUSE;
pub const SCS_SETREVERTSTRING: u32 = 0x0001_0000;
pub const SCS_QUERYREVERTSTRING: u32 = 0x0002_0000;

// Composition / Candidate form styles.
pub const CFS_DEFAULT: u32 = 0x0000;
pub const CFS_RECT: u32 = 0x0001;
pub const CFS_POINT: u32 = 0x0002;
pub const CFS_FORCE_POSITION: u32 = 0x0020;
pub const CFS_CANDIDATEPOS: u32 = 0x0040;
pub const CFS_EXCLUDE: u32 = 0x0080;

// ImmNotifyIME dwAction values.
pub const NI_OPENCANDIDATE: u32 = 0x0010;
pub const NI_CLOSECANDIDATE: u32 = 0x0011;
pub const NI_SELECTCANDIDATESTR: u32 = 0x0012;
pub const NI_CHANGECANDIDATELIST: u32 = 0x0013;
pub const NI_FINALIZECONVERSIONRESULT: u32 = 0x0014;
pub const NI_COMPOSITIONSTR: u32 = 0x0015;
pub const NI_SETCANDIDATE_PAGESTART: u32 = 0x0016;
pub const NI_SETCANDIDATE_PAGESIZE: u32 = 0x0017;
pub const NI_IMEMENUSELECTED: u32 = 0x0018;

// ImmNotifyIME dwIndex values for NI_COMPOSITIONSTR.
pub const CPS_COMPLETE: u32 = 0x0001;
pub const CPS_CONVERT: u32 = 0x0002;
pub const CPS_REVERT: u32 = 0x0003;
pub const CPS_CANCEL: u32 = 0x0004;

// Conversion mode flags (IME_CMODE_*).
pub const IME_CMODE_ALPHANUMERIC: u32 = 0x0000;
pub const IME_CMODE_NATIVE: u32 = 0x0001;
pub const IME_CMODE_KATAKANA: u32 = 0x0002;
pub const IME_CMODE_FULLSHAPE: u32 = 0x0008;
pub const IME_CMODE_ROMAN: u32 = 0x0010;
pub const IME_CMODE_CHARCODE: u32 = 0x0020;
pub const IME_CMODE_HANJACONVERT: u32 = 0x0040;
pub const IME_CMODE_NOCONVERSION: u32 = 0x0100;

// Sentence mode flags (IME_SMODE_*).
pub const IME_SMODE_NONE: u32 = 0x0000;
pub const IME_SMODE_PLAURALCLAUSE: u32 = 0x0001;
pub const IME_SMODE_SINGLECONVERT: u32 = 0x0002;
pub const IME_SMODE_AUTOMATIC: u32 = 0x0004;
pub const IME_SMODE_PHRASEPREDICT: u32 = 0x0008;

// Candidate list styles (IME_CAND_*).
pub const IME_CAND_UNKNOWN: u32 = 0x0000;
pub const IME_CAND_READ: u32 = 0x0001;
pub const IME_CAND_CODE: u32 = 0x0002;
pub const IME_CAND_MEANING: u32 = 0x0003;
pub const IME_CAND_RADICAL: u32 = 0x0004;
pub const IME_CAND_STROKE: u32 = 0x0005;

// Composition attribute values (ATTR_*).
pub const ATTR_INPUT: u8 = 0x00;
pub const ATTR_TARGET_CONVERTED: u8 = 0x01;
pub const ATTR_CONVERTED: u8 = 0x02;
pub const ATTR_TARGET_NOTCONVERTED: u8 = 0x03;
pub const ATTR_INPUT_ERROR: u8 = 0x04;
pub const ATTR_FIXEDCONVERTED: u8 = 0x05;

// Win32 WM_IME_* message constants for notification tracking.
pub const WM_IME_STARTCOMPOSITION: u32 = 0x010D;
pub const WM_IME_ENDCOMPOSITION: u32 = 0x010E;
pub const WM_IME_COMPOSITION: u32 = 0x010F;
pub const WM_IME_SETCONTEXT: u32 = 0x0281;
pub const WM_IME_NOTIFY: u32 = 0x0282;

// IMN_* notification subcodes for WM_IME_NOTIFY.
pub const IMN_CLOSESTATUSWINDOW: u32 = 0x0001;
pub const IMN_OPENSTATUSWINDOW: u32 = 0x0002;
pub const IMN_CHANGECANDIDATE: u32 = 0x0003;
pub const IMN_CLOSECANDIDATE: u32 = 0x0004;
pub const IMN_OPENCANDIDATE: u32 = 0x0005;
pub const IMN_SETCONVERSIONMODE: u32 = 0x0006;
pub const IMN_SETSENTENCEMODE: u32 = 0x0007;
pub const IMN_SETOPENSTATUS: u32 = 0x0008;
pub const IMN_SETCANDIDATEPOS: u32 = 0x0009;
pub const IMN_SETCOMPOSITIONWINDOW: u32 = 0x000B;

/// 2D point used by `COMPOSITIONFORM` and `CANDIDATEFORM`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ImmPoint {
    pub x: i32,
    pub y: i32,
}

/// Rectangle used by `COMPOSITIONFORM` and `CANDIDATEFORM`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ImmRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

/// Win32 `COMPOSITIONFORM` specifying where the IME composition window appears.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CompositionForm {
    pub style: u32,
    pub current_pos: ImmPoint,
    pub area: ImmRect,
}

/// Win32 `CANDIDATEFORM` specifying candidate window placement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct CandidateForm {
    pub index: u32,
    pub style: u32,
    pub current_pos: ImmPoint,
    pub area: ImmRect,
}

/// Win32 `CANDIDATELIST` holding candidate strings and pagination state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CandidateList {
    pub style: u32,
    pub selection: u32,
    pub page_start: u32,
    pub page_size: u32,
    pub candidates: Vec<String>,
    pub visible: bool,
}

impl Default for CandidateList {
    fn default() -> Self {
        Self {
            style: IME_CAND_READ,
            selection: 0,
            page_start: 0,
            page_size: 9,
            candidates: Vec::new(),
            visible: false,
        }
    }
}

impl CandidateList {
    /// Create a candidate list populated with candidate strings.
    pub fn new(style: u32, candidates: Vec<String>) -> Self {
        Self {
            style,
            selection: 0,
            page_start: 0,
            page_size: 9,
            candidates,
            visible: true,
        }
    }

    /// Number of candidate strings in the list.
    pub fn count(&self) -> u32 {
        self.candidates.len() as u32
    }

    /// Currently selected candidate string, if any.
    pub fn selected_str(&self) -> Option<&str> {
        self.candidates.get(self.selection as usize).map(String::as_str)
    }

    /// Slice of candidates visible on the current page.
    pub fn current_page(&self) -> &[String] {
        let start = (self.page_start as usize).min(self.candidates.len());
        let end = start
            .saturating_add(self.page_size as usize)
            .min(self.candidates.len());
        &self.candidates[start..end]
    }
}

/// Value returned by `ImmGetCompositionString`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CompositionData {
    Text(String),
    CursorPos(u32),
    DeltaStart(u32),
    Attributes(Vec<u8>),
    Clauses(Vec<u32>),
}

impl CompositionData {
    /// Extract text if this is a string value.
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::Text(s) => Some(s.as_str()),
            _ => None,
        }
    }

    /// Extract cursor or delta position if this is an integer offset.
    pub fn as_u32(&self) -> Option<u32> {
        match self {
            Self::CursorPos(v) | Self::DeltaStart(v) => Some(*v),
            _ => None,
        }
    }

    /// Encode text payloads as UTF-16LE bytes (matching `ImmGetCompositionStringW`).
    pub fn to_utf16_bytes(&self) -> Option<Vec<u8>> {
        match self {
            Self::Text(s) => {
                let mut out = Vec::with_capacity(s.len() * 2);
                for unit in s.encode_utf16() {
                    out.extend_from_slice(&unit.to_le_bytes());
                }
                Some(out)
            }
            _ => None,
        }
    }
}

/// Recorded IME window notification emitted when context state changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ImmNotificationEvent {
    pub hwnd: Hwnd,
    pub message: u32,
    pub wparam: u64,
    pub lparam: u64,
}

/// Per-window Input Method Context (`IMC`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImcContext {
    pub himc: Himc,
    pub hwnd: Option<Hwnd>,
    pub open: bool,
    pub conversion_mode: u32,
    pub sentence_mode: u32,
    pub comp_str: String,
    pub comp_read_str: String,
    pub comp_attr: Vec<u8>,
    pub comp_clauses: Vec<u32>,
    pub result_str: String,
    pub result_read_str: String,
    pub cursor_pos: u32,
    pub delta_start: u32,
    pub composition_form: CompositionForm,
    pub candidate_lists: Vec<CandidateList>,
    pub candidate_forms: Vec<CandidateForm>,
    pub ref_count: u32,
    pub composing: bool,
}

impl ImcContext {
    /// Create a new closed IMC context with default conversion settings.
    pub fn new(himc: Himc, hwnd: Option<Hwnd>) -> Self {
        Self {
            himc,
            hwnd,
            open: false,
            conversion_mode: IME_CMODE_ALPHANUMERIC,
            sentence_mode: IME_SMODE_PHRASEPREDICT,
            comp_str: String::new(),
            comp_read_str: String::new(),
            comp_attr: Vec::new(),
            comp_clauses: Vec::new(),
            result_str: String::new(),
            result_read_str: String::new(),
            cursor_pos: 0,
            delta_start: 0,
            composition_form: CompositionForm::default(),
            candidate_lists: vec![CandidateList::default()],
            candidate_forms: vec![CandidateForm::default()],
            ref_count: 0,
            composing: false,
        }
    }
}

/// Central `imm32.dll` Input Method Manager.
#[derive(Debug, Default)]
pub struct ImmManager {
    next_himc: Himc,
    contexts: BTreeMap<Himc, ImcContext>,
    hwnd_to_himc: BTreeMap<Hwnd, Himc>,
    /// Windows explicitly disassociated via `imm_associate_context(hwnd, None)`.
    disabled_hwnds: BTreeSet<Hwnd>,
    events: Vec<ImmNotificationEvent>,
}

impl ImmManager {
    /// Create a new `ImmManager`.
    pub fn new() -> Self {
        Self {
            next_himc: 0x0010_0001,
            contexts: BTreeMap::new(),
            hwnd_to_himc: BTreeMap::new(),
            disabled_hwnds: BTreeSet::new(),
            events: Vec::new(),
        }
    }

    fn alloc_himc(&mut self) -> Himc {
        let h = self.next_himc;
        self.next_himc = self.next_himc.wrapping_add(1);
        if self.next_himc == 0 {
            self.next_himc = 1;
        }
        h
    }

    fn push_event(&mut self, hwnd: Option<Hwnd>, message: u32, wparam: u64, lparam: u64) {
        if let Some(h) = hwnd {
            self.events.push(ImmNotificationEvent {
                hwnd: h,
                message,
                wparam,
                lparam,
            });
        }
    }

    /// `ImmCreateContext`: allocate a standalone input context.
    pub fn imm_create_context(&mut self) -> Himc {
        let himc = self.alloc_himc();
        self.contexts.insert(himc, ImcContext::new(himc, None));
        himc
    }

    /// `ImmDestroyContext`: destroy an unassociated context (or detach it first).
    pub fn imm_destroy_context(&mut self, himc: Himc) -> bool {
        if let Some(ctx) = self.contexts.remove(&himc) {
            if let Some(hwnd) = ctx.hwnd {
                if self.hwnd_to_himc.get(&hwnd) == Some(&himc) {
                    self.hwnd_to_himc.remove(&hwnd);
                }
            }
            true
        } else {
            false
        }
    }

    /// `ImmGetContext`: retrieve the `HIMC` associated with `hwnd`.
    ///
    /// If the window has no context yet and has not been explicitly disabled via
    /// `imm_associate_context(hwnd, None)`, a default context is created and bound.
    pub fn imm_get_context(&mut self, hwnd: Hwnd) -> Option<Himc> {
        if hwnd == 0 || self.disabled_hwnds.contains(&hwnd) {
            return None;
        }
        let himc = if let Some(&existing) = self.hwnd_to_himc.get(&hwnd) {
            existing
        } else {
            let new_h = self.alloc_himc();
            self.contexts.insert(new_h, ImcContext::new(new_h, Some(hwnd)));
            self.hwnd_to_himc.insert(hwnd, new_h);
            new_h
        };
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            ctx.ref_count = ctx.ref_count.saturating_add(1);
            Some(himc)
        } else {
            None
        }
    }

    /// `ImmReleaseContext`: release a reference obtained from `imm_get_context`.
    pub fn imm_release_context(&mut self, hwnd: Hwnd, himc: Himc) -> bool {
        if hwnd == 0 || himc == 0 {
            return false;
        }
        if self.hwnd_to_himc.get(&hwnd) != Some(&himc) {
            return false;
        }
        if let Some(ctx) = self.contexts.get_mut(&himc) {
            if ctx.ref_count > 0 {
                ctx.ref_count -= 1;
                return true;
            }
        }
        false
    }

    /// `ImmAssociateContext`: associate `himc` with `hwnd`, or disable IME if `None`.
    ///
    /// Returns the previously associated `HIMC`, if any.
    pub fn imm_associate_context(&mut self, hwnd: Hwnd, himc: Option<Himc>) -> Option<Himc> {
        if hwnd == 0 {
            return None;
        }
        let prev = self.hwnd_to_himc.remove(&hwnd);
        if let Some(old_h) = prev {
            if let Some(old_ctx) = self.contexts.get_mut(&old_h) {
                if old_ctx.hwnd == Some(hwnd) {
                    old_ctx.hwnd = None;
                }
            }
        }

        match himc {
            Some(new_h) if self.contexts.contains_key(&new_h) => {
                self.disabled_hwnds.remove(&hwnd);
                if let Some(ctx) = self.contexts.get_mut(&new_h) {
                    if let Some(other_hwnd) = ctx.hwnd {
                        if other_hwnd != hwnd && self.hwnd_to_himc.get(&other_hwnd) == Some(&new_h)
                        {
                            self.hwnd_to_himc.remove(&other_hwnd);
                        }
                    }
                    ctx.hwnd = Some(hwnd);
                }
                self.hwnd_to_himc.insert(hwnd, new_h);
                self.push_event(Some(hwnd), WM_IME_SETCONTEXT, 1, 0);
            }
            None => {
                self.disabled_hwnds.insert(hwnd);
                self.push_event(Some(hwnd), WM_IME_SETCONTEXT, 0, 0);
            }
            Some(_) => {
                // Invalid HIMC handle; restore previous association if one existed.
                if let Some(old_h) = prev {
                    self.hwnd_to_himc.insert(hwnd, old_h);
                    if let Some(old_ctx) = self.contexts.get_mut(&old_h) {
                        old_ctx.hwnd = Some(hwnd);
                    }
                }
            }
        }

        prev
    }

    /// `ImmSetOpenStatus`: open or close the IME for `himc`.
    pub fn imm_set_open_status(&mut self, himc: Himc, open: bool) -> bool {
        let hwnd = match self.contexts.get_mut(&himc) {
            Some(ctx) => {
                let changed = ctx.open != open;
                ctx.open = open;
                if open && ctx.conversion_mode == IME_CMODE_ALPHANUMERIC {
                    ctx.conversion_mode = IME_CMODE_NATIVE;
                }
                if !changed {
                    return true;
                }
                ctx.hwnd
            }
            None => return false,
        };
        self.push_event(hwnd, WM_IME_NOTIFY, IMN_SETOPENSTATUS as u64, open as u64);
        true
    }

    /// `ImmGetOpenStatus`: query whether the IME is open for `himc`.
    pub fn imm_get_open_status(&self, himc: Himc) -> bool {
        self.contexts.get(&himc).map(|c| c.open).unwrap_or(false)
    }

    /// `ImmSetConversionStatus`: set conversion and sentence modes.
    pub fn imm_set_conversion_status(
        &mut self,
        himc: Himc,
        conversion: u32,
        sentence: u32,
    ) -> bool {
        let hwnd = match self.contexts.get_mut(&himc) {
            Some(ctx) => {
                ctx.conversion_mode = conversion;
                ctx.sentence_mode = sentence;
                ctx.hwnd
            }
            None => return false,
        };
        self.push_event(
            hwnd,
            WM_IME_NOTIFY,
            IMN_SETCONVERSIONMODE as u64,
            conversion as u64,
        );
        self.push_event(
            hwnd,
            WM_IME_NOTIFY,
            IMN_SETSENTENCEMODE as u64,
            sentence as u64,
        );
        true
    }

    /// `ImmGetConversionStatus`: read `(conversion_mode, sentence_mode)`.
    pub fn imm_get_conversion_status(&self, himc: Himc) -> Option<(u32, u32)> {
        self.contexts
            .get(&himc)
            .map(|c| (c.conversion_mode, c.sentence_mode))
    }

    /// `ImmSetCompositionString`: update composition and/or reading string.
    ///
    /// Supports `SCS_SETSTR`, `GCS_COMPSTR`, `GCS_COMPREADSTR`, and `GCS_RESULTSTR`.
    pub fn imm_set_composition_string(
        &mut self,
        himc: Himc,
        index: u32,
        comp: Option<&str>,
        read: Option<&str>,
    ) -> bool {
        let (hwnd, started, flags) = match self.contexts.get_mut(&himc) {
            Some(ctx) => {
                let was_composing = ctx.composing;
                let mut changed_flags = 0u32;

                if index == SCS_SETSTR || (index & GCS_COMPSTR) != 0 {
                    if let Some(s) = comp {
                        let char_count = s.chars().count() as u32;
                        ctx.comp_str = s.to_string();
                        ctx.comp_attr = vec![ATTR_INPUT; char_count as usize];
                        ctx.comp_clauses = if char_count > 0 {
                            vec![0, char_count]
                        } else {
                            Vec::new()
                        };
                        ctx.cursor_pos = char_count;
                        ctx.delta_start = 0;
                        ctx.composing = !s.is_empty();
                        changed_flags |= GCS_COMPSTR | GCS_COMPATTR | GCS_COMPCLAUSE | GCS_CURSORPOS;
                    }
                }

                if index == SCS_SETSTR || (index & GCS_COMPREADSTR) != 0 {
                    if let Some(r) = read {
                        ctx.comp_read_str = r.to_string();
                        changed_flags |= GCS_COMPREADSTR;
                    }
                }

                if (index & GCS_RESULTSTR) != 0 {
                    if let Some(res) = comp {
                        ctx.result_str = res.to_string();
                        changed_flags |= GCS_RESULTSTR;
                    }
                    if let Some(res_read) = read {
                        ctx.result_read_str = res_read.to_string();
                        changed_flags |= GCS_RESULTREADSTR;
                    }
                }

                let started = !was_composing && ctx.composing;
                (ctx.hwnd, started, changed_flags)
            }
            None => return false,
        };

        if started {
            self.push_event(hwnd, WM_IME_STARTCOMPOSITION, 0, 0);
        }
        if flags != 0 {
            self.push_event(hwnd, WM_IME_COMPOSITION, 0, flags as u64);
        }
        true
    }

    /// Update the composition cursor position (in Unicode scalar values, clamped to `comp_str`).
    pub fn imm_set_cursor_pos(&mut self, himc: Himc, pos: u32) -> bool {
        let hwnd = match self.contexts.get_mut(&himc) {
            Some(ctx) => {
                let max_pos = ctx.comp_str.chars().count() as u32;
                ctx.cursor_pos = pos.min(max_pos);
                ctx.hwnd
            }
            None => return false,
        };
        self.push_event(hwnd, WM_IME_COMPOSITION, 0, GCS_CURSORPOS as u64);
        true
    }

    /// `ImmGetCompositionString`: retrieve composition text, result text, cursor position,
    /// delta start, attributes, or clause boundaries.
    pub fn imm_get_composition_string(
        &self,
        himc: Himc,
        index: u32,
    ) -> Option<CompositionData> {
        let ctx = self.contexts.get(&himc)?;
        match index {
            GCS_COMPSTR => Some(CompositionData::Text(ctx.comp_str.clone())),
            GCS_COMPREADSTR => Some(CompositionData::Text(ctx.comp_read_str.clone())),
            GCS_RESULTSTR => Some(CompositionData::Text(ctx.result_str.clone())),
            GCS_RESULTREADSTR => Some(CompositionData::Text(ctx.result_read_str.clone())),
            GCS_CURSORPOS => Some(CompositionData::CursorPos(ctx.cursor_pos)),
            GCS_DELTASTART => Some(CompositionData::DeltaStart(ctx.delta_start)),
            GCS_COMPATTR => Some(CompositionData::Attributes(ctx.comp_attr.clone())),
            GCS_COMPCLAUSE => Some(CompositionData::Clauses(ctx.comp_clauses.clone())),
            _ => None,
        }
    }

    /// Populate or replace a candidate list slot (typically index 0) on `himc`.
    pub fn imm_set_candidate_list(
        &mut self,
        himc: Himc,
        list_index: usize,
        list: CandidateList,
    ) -> bool {
        let hwnd = match self.contexts.get_mut(&himc) {
            Some(ctx) => {
                if list_index >= ctx.candidate_lists.len() {
                    ctx.candidate_lists
                        .resize_with(list_index + 1, CandidateList::default);
                }
                ctx.candidate_lists[list_index] = list;
                ctx.hwnd
            }
            None => return false,
        };
        self.push_event(
            hwnd,
            WM_IME_NOTIFY,
            IMN_CHANGECANDIDATE as u64,
            1u64 << (list_index.min(31)),
        );
        true
    }

    /// `ImmGetCandidateList`: retrieve the candidate list at `list_index`.
    pub fn imm_get_candidate_list(&self, himc: Himc, list_index: usize) -> Option<&CandidateList> {
        self.contexts
            .get(&himc)
            .and_then(|ctx| ctx.candidate_lists.get(list_index))
    }

    /// `ImmSetCompositionWindow`: set the composition window position and style.
    pub fn imm_set_composition_window(&mut self, himc: Himc, form: CompositionForm) -> bool {
        let hwnd = match self.contexts.get_mut(&himc) {
            Some(ctx) => {
                ctx.composition_form = form;
                ctx.hwnd
            }
            None => return false,
        };
        self.push_event(hwnd, WM_IME_NOTIFY, IMN_SETCOMPOSITIONWINDOW as u64, 0);
        true
    }

    /// `ImmGetCompositionWindow`: read the current composition window placement.
    pub fn imm_get_composition_window(&self, himc: Himc) -> Option<CompositionForm> {
        self.contexts.get(&himc).map(|c| c.composition_form)
    }

    /// `ImmSetCandidateWindow`: set candidate window placement for `form.index`.
    pub fn imm_set_candidate_window(&mut self, himc: Himc, form: CandidateForm) -> bool {
        let idx = form.index as usize;
        let hwnd = match self.contexts.get_mut(&himc) {
            Some(ctx) => {
                if idx >= ctx.candidate_forms.len() {
                    ctx.candidate_forms
                        .resize_with(idx + 1, CandidateForm::default);
                }
                ctx.candidate_forms[idx] = form;
                ctx.hwnd
            }
            None => return false,
        };
        self.push_event(
            hwnd,
            WM_IME_NOTIFY,
            IMN_SETCANDIDATEPOS as u64,
            1u64 << (idx.min(31)),
        );
        true
    }

    /// `ImmNotifyIME`: drive IME composition completion, cancellation, conversion,
    /// revert, or candidate list selection/paging.
    pub fn imm_notify_ime(&mut self, himc: Himc, action: u32, index: u32, value: u32) -> bool {
        if !self.contexts.contains_key(&himc) {
            return false;
        }
        match action {
            NI_COMPOSITIONSTR => match index {
                CPS_COMPLETE => {
                    let (hwnd, had_comp) = {
                        let ctx = self.contexts.get_mut(&himc).expect("checked");
                        let had = ctx.composing || !ctx.comp_str.is_empty();
                        if !ctx.comp_str.is_empty() {
                            ctx.result_str = std::mem::take(&mut ctx.comp_str);
                        }
                        if !ctx.comp_read_str.is_empty() {
                            ctx.result_read_str = std::mem::take(&mut ctx.comp_read_str);
                        }
                        ctx.comp_attr.clear();
                        ctx.comp_clauses.clear();
                        ctx.cursor_pos = 0;
                        ctx.delta_start = 0;
                        ctx.composing = false;
                        for list in &mut ctx.candidate_lists {
                            list.visible = false;
                        }
                        (ctx.hwnd, had)
                    };
                    if had_comp {
                        self.push_event(hwnd, WM_IME_COMPOSITION, 0, GCS_RESULTSTR as u64);
                        self.push_event(hwnd, WM_IME_ENDCOMPOSITION, 0, 0);
                    }
                    true
                }
                CPS_CANCEL => {
                    let (hwnd, had_comp) = {
                        let ctx = self.contexts.get_mut(&himc).expect("checked");
                        let had = ctx.composing || !ctx.comp_str.is_empty();
                        ctx.comp_str.clear();
                        ctx.comp_read_str.clear();
                        ctx.comp_attr.clear();
                        ctx.comp_clauses.clear();
                        ctx.cursor_pos = 0;
                        ctx.delta_start = 0;
                        ctx.composing = false;
                        for list in &mut ctx.candidate_lists {
                            list.visible = false;
                        }
                        (ctx.hwnd, had)
                    };
                    if had_comp {
                        self.push_event(hwnd, WM_IME_ENDCOMPOSITION, 0, 0);
                    }
                    true
                }
                CPS_CONVERT => {
                    let hwnd = {
                        let ctx = self.contexts.get_mut(&himc).expect("checked");
                        if let Some(first) = ctx
                            .candidate_lists
                            .first()
                            .and_then(|l| l.selected_str())
                            .map(str::to_string)
                        {
                            let len = first.chars().count() as u32;
                            ctx.comp_str = first;
                            ctx.comp_attr = vec![ATTR_TARGET_CONVERTED; len as usize];
                            ctx.cursor_pos = len;
                        } else {
                            for attr in &mut ctx.comp_attr {
                                *attr = ATTR_CONVERTED;
                            }
                        }
                        ctx.hwnd
                    };
                    self.push_event(
                        hwnd,
                        WM_IME_COMPOSITION,
                        0,
                        (GCS_COMPSTR | GCS_COMPATTR) as u64,
                    );
                    true
                }
                CPS_REVERT => {
                    let hwnd = {
                        let ctx = self.contexts.get_mut(&himc).expect("checked");
                        if !ctx.comp_read_str.is_empty() {
                            ctx.comp_str = ctx.comp_read_str.clone();
                            let len = ctx.comp_str.chars().count() as u32;
                            ctx.comp_attr = vec![ATTR_INPUT; len as usize];
                            ctx.cursor_pos = len;
                        }
                        ctx.hwnd
                    };
                    self.push_event(
                        hwnd,
                        WM_IME_COMPOSITION,
                        0,
                        (GCS_COMPSTR | GCS_COMPATTR) as u64,
                    );
                    true
                }
                _ => false,
            },
            NI_OPENCANDIDATE => {
                let slot = index as usize;
                let hwnd = {
                    let ctx = self.contexts.get_mut(&himc).expect("checked");
                    if let Some(list) = ctx.candidate_lists.get_mut(slot) {
                        list.visible = true;
                        ctx.hwnd
                    } else {
                        return false;
                    }
                };
                self.push_event(
                    hwnd,
                    WM_IME_NOTIFY,
                    IMN_OPENCANDIDATE as u64,
                    1u64 << (slot.min(31)),
                );
                true
            }
            NI_CLOSECANDIDATE => {
                let slot = index as usize;
                let hwnd = {
                    let ctx = self.contexts.get_mut(&himc).expect("checked");
                    if let Some(list) = ctx.candidate_lists.get_mut(slot) {
                        list.visible = false;
                        ctx.hwnd
                    } else {
                        return false;
                    }
                };
                self.push_event(
                    hwnd,
                    WM_IME_NOTIFY,
                    IMN_CLOSECANDIDATE as u64,
                    1u64 << (slot.min(31)),
                );
                true
            }
            NI_SELECTCANDIDATESTR => {
                let slot = index as usize;
                let hwnd = {
                    let ctx = self.contexts.get_mut(&himc).expect("checked");
                    let chosen = match ctx.candidate_lists.get_mut(slot) {
                        Some(list) if (value as usize) < list.candidates.len() => {
                            list.selection = value;
                            list.candidates[value as usize].clone()
                        }
                        _ => return false,
                    };
                    let len = chosen.chars().count() as u32;
                    ctx.comp_str = chosen;
                    ctx.comp_attr = vec![ATTR_TARGET_CONVERTED; len as usize];
                    ctx.cursor_pos = len;
                    ctx.composing = len > 0;
                    ctx.hwnd
                };
                self.push_event(
                    hwnd,
                    WM_IME_COMPOSITION,
                    0,
                    (GCS_COMPSTR | GCS_COMPATTR | GCS_CURSORPOS) as u64,
                );
                true
            }
            NI_SETCANDIDATE_PAGESTART => {
                let slot = index as usize;
                let ctx = self.contexts.get_mut(&himc).expect("checked");
                if let Some(list) = ctx.candidate_lists.get_mut(slot) {
                    list.page_start = value.min(list.count());
                    true
                } else {
                    false
                }
            }
            NI_SETCANDIDATE_PAGESIZE => {
                let slot = index as usize;
                let ctx = self.contexts.get_mut(&himc).expect("checked");
                if let Some(list) = ctx.candidate_lists.get_mut(slot) {
                    list.page_size = value.max(1);
                    true
                } else {
                    false
                }
            }
            NI_FINALIZECONVERSIONRESULT => self.imm_notify_ime(himc, NI_COMPOSITIONSTR, CPS_COMPLETE, 0),
            _ => false,
        }
    }

    /// Read-only access to an `ImcContext`.
    pub fn context(&self, himc: Himc) -> Option<&ImcContext> {
        self.contexts.get(&himc)
    }

    /// Drain recorded `WM_IME_*` notification events.
    pub fn drain_events(&mut self) -> Vec<ImmNotificationEvent> {
        std::mem::take(&mut self.events)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn context_lifecycle_and_association() {
        let mut imm = ImmManager::new();
        let hwnd = 0x1001;

        let h1 = imm.imm_get_context(hwnd).expect("default context");
        assert_eq!(imm.context(h1).unwrap().ref_count, 1);
        assert_eq!(imm.imm_get_context(hwnd), Some(h1));
        assert_eq!(imm.context(h1).unwrap().ref_count, 2);
        assert!(imm.imm_release_context(hwnd, h1));
        assert!(imm.imm_release_context(hwnd, h1));
        assert!(!imm.imm_release_context(hwnd, h1));

        // Disassociate disables IME for hwnd.
        assert_eq!(imm.imm_associate_context(hwnd, None), Some(h1));
        assert_eq!(imm.imm_get_context(hwnd), None);

        // Associate a custom context re-enables IME.
        let custom = imm.imm_create_context();
        assert_eq!(imm.imm_associate_context(hwnd, Some(custom)), None);
        assert_eq!(imm.imm_get_context(hwnd), Some(custom));
        assert!(imm.imm_destroy_context(h1));
    }

    #[test]
    fn composition_candidates_and_notify_complete_cancel() {
        let mut imm = ImmManager::new();
        let hwnd = 0x2002;
        let himc = imm.imm_get_context(hwnd).unwrap();

        assert!(!imm.imm_get_open_status(himc));
        assert!(imm.imm_set_open_status(himc, true));
        assert!(imm.imm_get_open_status(himc));

        assert!(imm.imm_set_composition_window(
            himc,
            CompositionForm {
                style: CFS_POINT,
                current_pos: ImmPoint { x: 120, y: 80 },
                area: ImmRect::default(),
            }
        ));
        assert_eq!(
            imm.imm_get_composition_window(himc).unwrap().current_pos,
            ImmPoint { x: 120, y: 80 }
        );

        assert!(imm.imm_set_composition_string(himc, SCS_SETSTR, Some("にほん"), Some("nihon")));
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_COMPSTR)
                .unwrap()
                .as_str(),
            Some("にほん")
        );
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_CURSORPOS)
                .unwrap()
                .as_u32(),
            Some(3)
        );
        assert!(imm.imm_set_cursor_pos(himc, 2));
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_CURSORPOS)
                .unwrap()
                .as_u32(),
            Some(2)
        );

        let list = CandidateList::new(
            IME_CAND_READ,
            vec!["日本".into(), "二本".into(), "にほん".into()],
        );
        assert!(imm.imm_set_candidate_list(himc, 0, list));
        assert_eq!(imm.imm_get_candidate_list(himc, 0).unwrap().count(), 3);

        // Select candidate 0 ("日本") and complete composition.
        assert!(imm.imm_notify_ime(himc, NI_SELECTCANDIDATESTR, 0, 0));
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_COMPSTR)
                .unwrap()
                .as_str(),
            Some("日本")
        );
        assert!(imm.imm_notify_ime(himc, NI_COMPOSITIONSTR, CPS_COMPLETE, 0));
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_COMPSTR)
                .unwrap()
                .as_str(),
            Some("")
        );
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_RESULTSTR)
                .unwrap()
                .as_str(),
            Some("日本")
        );

        // Start a new composition and cancel it.
        assert!(imm.imm_set_composition_string(himc, SCS_SETSTR, Some("てすと"), Some("tesuto")));
        assert!(imm.imm_notify_ime(himc, NI_COMPOSITIONSTR, CPS_CANCEL, 0));
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_COMPSTR)
                .unwrap()
                .as_str(),
            Some("")
        );
        // Result string remains from prior completed composition.
        assert_eq!(
            imm.imm_get_composition_string(himc, GCS_RESULTSTR)
                .unwrap()
                .as_str(),
            Some("日本")
        );

        let events = imm.drain_events();
        assert!(events.iter().any(|e| e.message == WM_IME_STARTCOMPOSITION));
        assert!(events.iter().any(|e| e.message == WM_IME_ENDCOMPOSITION));
    }
}
