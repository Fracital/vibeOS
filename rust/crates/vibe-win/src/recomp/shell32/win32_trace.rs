//! Win32 API call-trace recorder and PE `MapDialogRect` shape accuracy verifier.
//!
//! Records deterministic Win32 window, dialog, GDI, Common Controls, and UxTheme
//! call sequences and verifies rendered `PxRect` geometry against authentic PE
//! `DLGTEMPLATE` / `DLGITEMTEMPLATE` bounds mapped with `DialogBaseUnits::map_rect`.

#![forbid(unsafe_code)]

use crate::recomp::{
    DialogBaseUnits, PxRect, RecompDialogSpec, RecompDialogTree,
};

/// Win32 `HWND` window handle.
pub type Hwnd = u32;
/// Win32 `HDC` device context handle.
pub type Hdc = u32;
/// Win32 `HMENU` handle or child control identifier.
pub type Hmenu = u32;
/// Win32 `HINSTANCE` module handle.
pub type Hinstance = u32;
/// Win32 `HBRUSH` brush handle.
pub type Hbrush = u32;
/// Win32 `HIMAGELIST` image list handle.
pub type Himagelist = u32;
/// Win32 `HTHEME` visual style theme handle.
pub type Htheme = u32;
/// Win32 `COLORREF` (`0x00BBGGRR`).
pub type ColorRef = u32;
/// Win32 `WPARAM`.
pub type Wparam = usize;
/// Win32 `LPARAM`.
pub type Lparam = isize;
/// Win32 `LRESULT`.
pub type Lresult = isize;

/// Exact Win32 API call captured by [`Win32CallRecorder`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Win32ApiCall {
    CreateWindowExW {
        ex_style: u32,
        class_name: String,
        window_name: String,
        style: u32,
        rect: PxRect,
        parent: Hwnd,
        menu_or_id: Hmenu,
        instance: Hinstance,
        result_hwnd: Hwnd,
    },
    CreateDialogIndirectParamW {
        instance: Hinstance,
        dialog_res_id: u32,
        parent: Hwnd,
        init_param: Lparam,
        result_hwnd: Hwnd,
    },
    MapDialogRect {
        dialog_hwnd: Hwnd,
        dlu_x: i16,
        dlu_y: i16,
        dlu_cx: i16,
        dlu_cy: i16,
        mapped_rect: PxRect,
        result_ok: bool,
    },
    SetDlgItemTextW {
        dialog_hwnd: Hwnd,
        control_id: u32,
        text: String,
        result_ok: bool,
    },
    SendMessageW {
        hwnd: Hwnd,
        msg: u32,
        wparam: Wparam,
        lparam: Lparam,
        result: Lresult,
    },
    DrawTextW {
        hdc: Hdc,
        text: String,
        rect: PxRect,
        format: u32,
        result_height: i32,
    },
    FillRect {
        hdc: Hdc,
        rect: PxRect,
        brush: Hbrush,
        color: ColorRef,
    },
    DrawEdge {
        hdc: Hdc,
        rect: PxRect,
        edge: u32,
        flags: u32,
        result_ok: bool,
    },
    BitBlt {
        dest_hdc: Hdc,
        dest_rect: PxRect,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        rop: u32,
        result_ok: bool,
    },
    ImageListDrawEx {
        himl: Himagelist,
        index: i32,
        hdc: Hdc,
        rect: PxRect,
        rgb_bk: ColorRef,
        rgb_fg: ColorRef,
        style: u32,
        result_ok: bool,
    },
    DrawThemeBackgroundEx {
        htheme: Htheme,
        hdc: Hdc,
        part_id: i32,
        state_id: i32,
        rect: PxRect,
        clip_rect: Option<PxRect>,
        hresult: i32,
    },
}

impl Win32ApiCall {
    /// Returns the exact Win32 exported symbol name for this call.
    pub const fn api_name(&self) -> &'static str {
        match self {
            Self::CreateWindowExW { .. } => "CreateWindowExW",
            Self::CreateDialogIndirectParamW { .. } => "CreateDialogIndirectParamW",
            Self::MapDialogRect { .. } => "MapDialogRect",
            Self::SetDlgItemTextW { .. } => "SetDlgItemTextW",
            Self::SendMessageW { .. } => "SendMessageW",
            Self::DrawTextW { .. } => "DrawTextW",
            Self::FillRect { .. } => "FillRect",
            Self::DrawEdge { .. } => "DrawEdge",
            Self::BitBlt { .. } => "BitBlt",
            Self::ImageListDrawEx { .. } => "ImageList_DrawEx",
            Self::DrawThemeBackgroundEx { .. } => "DrawThemeBackgroundEx",
        }
    }

    /// Returns the primary `HWND` associated with this call, if any.
    pub const fn target_hwnd(&self) -> Option<Hwnd> {
        match self {
            Self::CreateWindowExW { result_hwnd, .. } => Some(*result_hwnd),
            Self::CreateDialogIndirectParamW { result_hwnd, .. } => Some(*result_hwnd),
            Self::MapDialogRect { dialog_hwnd, .. } => Some(*dialog_hwnd),
            Self::SetDlgItemTextW { dialog_hwnd, .. } => Some(*dialog_hwnd),
            Self::SendMessageW { hwnd, .. } => Some(*hwnd),
            Self::DrawTextW { .. }
            | Self::FillRect { .. }
            | Self::DrawEdge { .. }
            | Self::BitBlt { .. }
            | Self::ImageListDrawEx { .. }
            | Self::DrawThemeBackgroundEx { .. } => None,
        }
    }

    /// Returns the pixel rectangle associated with this call, if any.
    pub const fn bounds(&self) -> Option<PxRect> {
        match self {
            Self::CreateWindowExW { rect, .. }
            | Self::DrawTextW { rect, .. }
            | Self::FillRect { rect, .. }
            | Self::DrawEdge { rect, .. }
            | Self::ImageListDrawEx { rect, .. }
            | Self::DrawThemeBackgroundEx { rect, .. } => Some(*rect),
            Self::MapDialogRect { mapped_rect, .. } => Some(*mapped_rect),
            Self::BitBlt { dest_rect, .. } => Some(*dest_rect),
            Self::CreateDialogIndirectParamW { .. }
            | Self::SetDlgItemTextW { .. }
            | Self::SendMessageW { .. } => None,
        }
    }
}

/// Sequenced Win32 API trace entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Win32CallRecord {
    pub seq: u64,
    pub call: Win32ApiCall,
}

/// Single `HWND` allocation extracted from a [`Win32CallRecorder`] trace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HwndAllocation {
    pub seq: u64,
    pub hwnd: Hwnd,
    pub parent: Hwnd,
    pub control_id: u32,
    pub class_name: String,
    pub rect: PxRect,
    pub is_dialog_root: bool,
}

/// Category of divergence found during call-order diffing.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum CallOrderMismatchKind {
    ApiNameMismatch { expected: String, actual: String },
    CallPayloadMismatch { api_name: &'static str },
    MissingExpectedCall { expected: String },
    UnexpectedActualCall { actual: String },
}

/// Single call-order divergence at a specific trace index.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CallOrderMismatch {
    pub index: usize,
    pub kind: CallOrderMismatchKind,
}

/// Result of comparing two Win32 API call sequences.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CallOrderDiff {
    pub expected_len: usize,
    pub actual_len: usize,
    pub matched_prefix_len: usize,
    pub mismatches: Vec<CallOrderMismatch>,
}

impl CallOrderDiff {
    /// Returns `true` when both call sequences match with zero divergences.
    pub fn is_exact_match(&self) -> bool {
        self.mismatches.is_empty() && self.expected_len == self.actual_len
    }

    /// Returns the first call-order mismatch, if any.
    pub fn first_divergence(&self) -> Option<&CallOrderMismatch> {
        self.mismatches.first()
    }
}

/// Deterministic Win32 API call-trace recorder.
#[derive(Clone, Debug, Default)]
pub struct Win32CallRecorder {
    records: Vec<Win32CallRecord>,
    next_seq: u64,
    enabled: bool,
}

impl Win32CallRecorder {
    /// Creates an enabled recorder with an empty trace buffer.
    pub fn new() -> Self {
        Self {
            records: Vec::new(),
            next_seq: 0,
            enabled: true,
        }
    }

    /// Creates an enabled recorder with pre-allocated capacity.
    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            records: Vec::with_capacity(capacity),
            next_seq: 0,
            enabled: true,
        }
    }

    /// Enables or pauses recording without clearing existing entries.
    pub fn set_enabled(&mut self, enabled: bool) {
        self.enabled = enabled;
    }

    /// Returns whether the recorder is actively capturing calls.
    pub fn is_enabled(&self) -> bool {
        self.enabled
    }

    /// Clears all recorded entries and resets the sequence counter.
    pub fn clear(&mut self) {
        self.records.clear();
        self.next_seq = 0;
    }

    /// Returns the number of recorded API calls.
    pub fn len(&self) -> usize {
        self.records.len()
    }

    /// Returns `true` if no API calls have been recorded.
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    /// Returns the slice of all recorded API calls in exact execution order.
    pub fn records(&self) -> &[Win32CallRecord] {
        &self.records
    }

    /// Appends a [`Win32ApiCall`] and returns its sequence number if enabled.
    pub fn record(&mut self, call: Win32ApiCall) -> Option<u64> {
        if !self.enabled {
            return None;
        }
        let seq = self.next_seq;
        self.next_seq += 1;
        self.records.push(Win32CallRecord { seq, call });
        Some(seq)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn log_create_window_ex_w(
        &mut self,
        ex_style: u32,
        class_name: impl Into<String>,
        window_name: impl Into<String>,
        style: u32,
        rect: PxRect,
        parent: Hwnd,
        menu_or_id: Hmenu,
        instance: Hinstance,
        result_hwnd: Hwnd,
    ) -> Option<u64> {
        self.record(Win32ApiCall::CreateWindowExW {
            ex_style,
            class_name: class_name.into(),
            window_name: window_name.into(),
            style,
            rect,
            parent,
            menu_or_id,
            instance,
            result_hwnd,
        })
    }

    pub fn log_create_dialog_indirect_param_w(
        &mut self,
        instance: Hinstance,
        dialog_res_id: u32,
        parent: Hwnd,
        init_param: Lparam,
        result_hwnd: Hwnd,
    ) -> Option<u64> {
        self.record(Win32ApiCall::CreateDialogIndirectParamW {
            instance,
            dialog_res_id,
            parent,
            init_param,
            result_hwnd,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn log_map_dialog_rect(
        &mut self,
        dialog_hwnd: Hwnd,
        dlu_x: i16,
        dlu_y: i16,
        dlu_cx: i16,
        dlu_cy: i16,
        mapped_rect: PxRect,
        result_ok: bool,
    ) -> Option<u64> {
        self.record(Win32ApiCall::MapDialogRect {
            dialog_hwnd,
            dlu_x,
            dlu_y,
            dlu_cx,
            dlu_cy,
            mapped_rect,
            result_ok,
        })
    }

    pub fn log_set_dlg_item_text_w(
        &mut self,
        dialog_hwnd: Hwnd,
        control_id: u32,
        text: impl Into<String>,
        result_ok: bool,
    ) -> Option<u64> {
        self.record(Win32ApiCall::SetDlgItemTextW {
            dialog_hwnd,
            control_id,
            text: text.into(),
            result_ok,
        })
    }

    pub fn log_send_message_w(
        &mut self,
        hwnd: Hwnd,
        msg: u32,
        wparam: Wparam,
        lparam: Lparam,
        result: Lresult,
    ) -> Option<u64> {
        self.record(Win32ApiCall::SendMessageW {
            hwnd,
            msg,
            wparam,
            lparam,
            result,
        })
    }

    pub fn log_draw_text_w(
        &mut self,
        hdc: Hdc,
        text: impl Into<String>,
        rect: PxRect,
        format: u32,
        result_height: i32,
    ) -> Option<u64> {
        self.record(Win32ApiCall::DrawTextW {
            hdc,
            text: text.into(),
            rect,
            format,
            result_height,
        })
    }

    pub fn log_fill_rect(
        &mut self,
        hdc: Hdc,
        rect: PxRect,
        brush: Hbrush,
        color: ColorRef,
    ) -> Option<u64> {
        self.record(Win32ApiCall::FillRect {
            hdc,
            rect,
            brush,
            color,
        })
    }

    pub fn log_draw_edge(
        &mut self,
        hdc: Hdc,
        rect: PxRect,
        edge: u32,
        flags: u32,
        result_ok: bool,
    ) -> Option<u64> {
        self.record(Win32ApiCall::DrawEdge {
            hdc,
            rect,
            edge,
            flags,
            result_ok,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn log_bit_blt(
        &mut self,
        dest_hdc: Hdc,
        dest_rect: PxRect,
        src_hdc: Hdc,
        src_x: i32,
        src_y: i32,
        rop: u32,
        result_ok: bool,
    ) -> Option<u64> {
        self.record(Win32ApiCall::BitBlt {
            dest_hdc,
            dest_rect,
            src_hdc,
            src_x,
            src_y,
            rop,
            result_ok,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn log_image_list_draw_ex(
        &mut self,
        himl: Himagelist,
        index: i32,
        hdc: Hdc,
        rect: PxRect,
        rgb_bk: ColorRef,
        rgb_fg: ColorRef,
        style: u32,
        result_ok: bool,
    ) -> Option<u64> {
        self.record(Win32ApiCall::ImageListDrawEx {
            himl,
            index,
            hdc,
            rect,
            rgb_bk,
            rgb_fg,
            style,
            result_ok,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn log_draw_theme_background_ex(
        &mut self,
        htheme: Htheme,
        hdc: Hdc,
        part_id: i32,
        state_id: i32,
        rect: PxRect,
        clip_rect: Option<PxRect>,
        hresult: i32,
    ) -> Option<u64> {
        self.record(Win32ApiCall::DrawThemeBackgroundEx {
            htheme,
            hdc,
            part_id,
            state_id,
            rect,
            clip_rect,
            hresult,
        })
    }

    /// Returns the ordered list of Win32 API names recorded so far.
    pub fn api_sequence(&self) -> Vec<&'static str> {
        self.records.iter().map(|r| r.call.api_name()).collect()
    }

    /// Returns all records matching `api_name` in execution order.
    pub fn calls_for_api(&self, api_name: &str) -> Vec<&Win32CallRecord> {
        self.records
            .iter()
            .filter(|r| r.call.api_name() == api_name)
            .collect()
    }

    /// Extracts every dialog and child `HWND` allocation in exact call order.
    pub fn allocated_hwnds(&self) -> Vec<HwndAllocation> {
        let mut out = Vec::new();
        for rec in &self.records {
            match &rec.call {
                Win32ApiCall::CreateDialogIndirectParamW {
                    dialog_res_id,
                    parent,
                    result_hwnd,
                    ..
                } => {
                    out.push(HwndAllocation {
                        seq: rec.seq,
                        hwnd: *result_hwnd,
                        parent: *parent,
                        control_id: *dialog_res_id,
                        class_name: "#32770".to_string(),
                        rect: PxRect {
                            x: 0,
                            y: 0,
                            w: 0,
                            h: 0,
                        },
                        is_dialog_root: true,
                    });
                }
                Win32ApiCall::CreateWindowExW {
                    class_name,
                    rect,
                    parent,
                    menu_or_id,
                    result_hwnd,
                    ..
                } => {
                    out.push(HwndAllocation {
                        seq: rec.seq,
                        hwnd: *result_hwnd,
                        parent: *parent,
                        control_id: *menu_or_id,
                        class_name: class_name.clone(),
                        rect: *rect,
                        is_dialog_root: false,
                    });
                }
                _ => {}
            }
        }
        out
    }

    /// Instantiates a [`RecompDialogTree`] from a PE [`RecompDialogSpec`] while
    /// logging the exact `CreateDialogIndirectParamW`, `MapDialogRect`,
    /// `CreateWindowExW`, and `SetDlgItemTextW` sequence.
    pub fn record_dialog_instantiation(
        &mut self,
        spec: &RecompDialogSpec,
        instance: Hinstance,
        parent: Hwnd,
        base_hwnd: Hwnd,
        base_units: DialogBaseUnits,
    ) -> RecompDialogTree {
        let tree = RecompDialogTree::from_spec(spec, base_hwnd, base_units);
        self.log_create_dialog_indirect_param_w(instance, spec.res_id, parent, 0, tree.root_hwnd);
        self.log_map_dialog_rect(
            tree.root_hwnd,
            0,
            0,
            spec.cx,
            spec.cy,
            tree.client_size,
            true,
        );
        for (ctrl, child) in spec.controls.iter().zip(tree.children.iter()) {
            self.log_map_dialog_rect(
                tree.root_hwnd,
                ctrl.x,
                ctrl.y,
                ctrl.cx,
                ctrl.cy,
                child.rect,
                true,
            );
            self.log_create_window_ex_w(
                ctrl.ex_style,
                ctrl.class_name,
                ctrl.text,
                ctrl.style,
                child.rect,
                tree.root_hwnd,
                ctrl.id,
                instance,
                child.hwnd,
            );
            if !ctrl.text.is_empty() {
                self.log_set_dlg_item_text_w(tree.root_hwnd, ctrl.id, ctrl.text, true);
            }
        }
        tree
    }

    /// Compares this recorder's full call sequence (both API names and arguments)
    /// against `expected`.
    pub fn diff_call_order(&self, expected: &Self) -> CallOrderDiff {
        let expected_len = expected.records.len();
        let actual_len = self.records.len();
        let min_len = expected_len.min(actual_len);
        let mut mismatches = Vec::new();
        let mut matched_prefix_len = 0;
        let mut prefix_broken = false;

        for i in 0..min_len {
            let exp = &expected.records[i].call;
            let act = &self.records[i].call;
            if exp == act {
                if !prefix_broken {
                    matched_prefix_len += 1;
                }
            } else {
                prefix_broken = true;
                let kind = if exp.api_name() != act.api_name() {
                    CallOrderMismatchKind::ApiNameMismatch {
                        expected: exp.api_name().to_string(),
                        actual: act.api_name().to_string(),
                    }
                } else {
                    CallOrderMismatchKind::CallPayloadMismatch {
                        api_name: exp.api_name(),
                    }
                };
                mismatches.push(CallOrderMismatch { index: i, kind });
            }
        }

        if expected_len > actual_len {
            for i in actual_len..expected_len {
                mismatches.push(CallOrderMismatch {
                    index: i,
                    kind: CallOrderMismatchKind::MissingExpectedCall {
                        expected: expected.records[i].call.api_name().to_string(),
                    },
                });
            }
        } else if actual_len > expected_len {
            for i in expected_len..actual_len {
                mismatches.push(CallOrderMismatch {
                    index: i,
                    kind: CallOrderMismatchKind::UnexpectedActualCall {
                        actual: self.records[i].call.api_name().to_string(),
                    },
                });
            }
        }

        CallOrderDiff {
            expected_len,
            actual_len,
            matched_prefix_len,
            mismatches,
        }
    }

    /// Compares only the recorded Win32 API name order against `expected_names`.
    pub fn diff_api_names(&self, expected_names: &[&str]) -> CallOrderDiff {
        let expected_len = expected_names.len();
        let actual_len = self.records.len();
        let min_len = expected_len.min(actual_len);
        let mut mismatches = Vec::new();
        let mut matched_prefix_len = 0;
        let mut prefix_broken = false;

        for i in 0..min_len {
            let exp = expected_names[i];
            let act = self.records[i].call.api_name();
            if exp == act {
                if !prefix_broken {
                    matched_prefix_len += 1;
                }
            } else {
                prefix_broken = true;
                mismatches.push(CallOrderMismatch {
                    index: i,
                    kind: CallOrderMismatchKind::ApiNameMismatch {
                        expected: exp.to_string(),
                        actual: act.to_string(),
                    },
                });
            }
        }

        if expected_len > actual_len {
            for (i, exp) in expected_names.iter().enumerate().skip(actual_len) {
                mismatches.push(CallOrderMismatch {
                    index: i,
                    kind: CallOrderMismatchKind::MissingExpectedCall {
                        expected: (*exp).to_string(),
                    },
                });
            }
        } else if actual_len > expected_len {
            for i in expected_len..actual_len {
                mismatches.push(CallOrderMismatch {
                    index: i,
                    kind: CallOrderMismatchKind::UnexpectedActualCall {
                        actual: self.records[i].call.api_name().to_string(),
                    },
                });
            }
        }

        CallOrderDiff {
            expected_len,
            actual_len,
            matched_prefix_len,
            mismatches,
        }
    }
}

/// Single `HWND` allocation-order mismatch against a PE `DLGTEMPLATE`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HwndOrderMismatch {
    pub index: usize,
    pub expected_control_id: Option<u32>,
    pub actual_control_id: Option<u32>,
    pub expected_hwnd: Option<Hwnd>,
    pub actual_hwnd: Option<Hwnd>,
    pub reason: String,
}

/// Verification report for `HWND` allocation order against a PE `RecompDialogSpec`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HwndOrderReport {
    pub root_hwnd: Hwnd,
    pub expected_count: usize,
    pub actual_count: usize,
    pub strictly_monotonic: bool,
    pub mismatches: Vec<HwndOrderMismatch>,
}

impl HwndOrderReport {
    /// Returns `true` when every `HWND` was allocated in exact `DLGTEMPLATE` order
    /// with strictly monotonic handles starting at `root_hwnd + 1`.
    pub fn is_exact(&self) -> bool {
        self.strictly_monotonic
            && self.expected_count == self.actual_count
            && self.mismatches.is_empty()
    }

    /// Verifies `CreateDialogIndirectParamW` and child `CreateWindowExW` handle
    /// allocation order captured in `recorder` against `spec`.
    pub fn verify_recorder(
        recorder: &Win32CallRecorder,
        spec: &RecompDialogSpec,
        expected_root_hwnd: Hwnd,
    ) -> Self {
        let allocs = recorder.allocated_hwnds();
        let mut mismatches = Vec::new();
        let mut strictly_monotonic = true;

        let root_alloc = allocs.iter().find(|a| a.is_dialog_root);
        let root_hwnd = match root_alloc {
            Some(r) => {
                if r.hwnd != expected_root_hwnd {
                    mismatches.push(HwndOrderMismatch {
                        index: 0,
                        expected_control_id: Some(spec.res_id),
                        actual_control_id: Some(r.control_id),
                        expected_hwnd: Some(expected_root_hwnd),
                        actual_hwnd: Some(r.hwnd),
                        reason: "dialog root HWND mismatch".to_string(),
                    });
                }
                r.hwnd
            }
            None => {
                mismatches.push(HwndOrderMismatch {
                    index: 0,
                    expected_control_id: Some(spec.res_id),
                    actual_control_id: None,
                    expected_hwnd: Some(expected_root_hwnd),
                    actual_hwnd: None,
                    reason: "missing CreateDialogIndirectParamW root allocation".to_string(),
                });
                expected_root_hwnd
            }
        };

        let children: Vec<&HwndAllocation> = allocs.iter().filter(|a| !a.is_dialog_root).collect();
        let expected_count = spec.controls.len();
        let actual_count = children.len();

        let mut prev_hwnd = root_hwnd;
        for (i, child) in children.iter().enumerate() {
            if child.hwnd <= prev_hwnd {
                strictly_monotonic = false;
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: spec.controls.get(i).map(|c| c.id),
                    actual_control_id: Some(child.control_id),
                    expected_hwnd: Some(prev_hwnd.saturating_add(1)),
                    actual_hwnd: Some(child.hwnd),
                    reason: "child HWND not strictly monotonic".to_string(),
                });
            }
            prev_hwnd = child.hwnd;
        }

        let min_len = expected_count.min(actual_count);
        for i in 0..min_len {
            let exp_ctrl = &spec.controls[i];
            let act_child = children[i];
            let exp_hwnd = expected_root_hwnd + 1 + i as u32;
            if act_child.control_id != exp_ctrl.id
                || act_child.hwnd != exp_hwnd
                || act_child.class_name != exp_ctrl.class_name
                || act_child.parent != expected_root_hwnd
            {
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: Some(exp_ctrl.id),
                    actual_control_id: Some(act_child.control_id),
                    expected_hwnd: Some(exp_hwnd),
                    actual_hwnd: Some(act_child.hwnd),
                    reason: format!(
                        "control mismatch at index {i}: expected class {} id {} hwnd 0x{exp_hwnd:X}, got class {} id {} hwnd 0x{:X}",
                        exp_ctrl.class_name,
                        exp_ctrl.id,
                        act_child.class_name,
                        act_child.control_id,
                        act_child.hwnd
                    ),
                });
            }
        }

        if expected_count > actual_count {
            for (i, exp_ctrl) in spec.controls.iter().enumerate().skip(actual_count) {
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: Some(exp_ctrl.id),
                    actual_control_id: None,
                    expected_hwnd: Some(expected_root_hwnd + 1 + i as u32),
                    actual_hwnd: None,
                    reason: "missing child HWND allocation".to_string(),
                });
            }
        } else if actual_count > expected_count {
            for (i, act_child) in children.iter().enumerate().skip(expected_count) {
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: None,
                    actual_control_id: Some(act_child.control_id),
                    expected_hwnd: None,
                    actual_hwnd: Some(act_child.hwnd),
                    reason: "unexpected extra child HWND allocation".to_string(),
                });
            }
        }

        Self {
            root_hwnd,
            expected_count,
            actual_count,
            strictly_monotonic,
            mismatches,
        }
    }

    /// Verifies the child `HWND` allocation order of a [`RecompDialogTree`]
    /// directly against `spec`.
    pub fn verify_tree(tree: &RecompDialogTree, spec: &RecompDialogSpec) -> Self {
        let expected_count = spec.controls.len();
        let actual_count = tree.children.len();
        let mut mismatches = Vec::new();
        let mut strictly_monotonic = true;

        let mut prev_hwnd = tree.root_hwnd;
        for (i, child) in tree.children.iter().enumerate() {
            if child.hwnd <= prev_hwnd {
                strictly_monotonic = false;
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: spec.controls.get(i).map(|c| c.id),
                    actual_control_id: Some(child.control_id),
                    expected_hwnd: Some(prev_hwnd.saturating_add(1)),
                    actual_hwnd: Some(child.hwnd),
                    reason: "tree child HWND not strictly monotonic".to_string(),
                });
            }
            prev_hwnd = child.hwnd;
        }

        let min_len = expected_count.min(actual_count);
        for i in 0..min_len {
            let exp_ctrl = &spec.controls[i];
            let act_child = &tree.children[i];
            let exp_hwnd = tree.root_hwnd + 1 + i as u32;
            if act_child.control_id != exp_ctrl.id
                || act_child.hwnd != exp_hwnd
                || act_child.class_name != exp_ctrl.class_name
            {
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: Some(exp_ctrl.id),
                    actual_control_id: Some(act_child.control_id),
                    expected_hwnd: Some(exp_hwnd),
                    actual_hwnd: Some(act_child.hwnd),
                    reason: "tree control order or HWND mismatch".to_string(),
                });
            }
        }

        if expected_count > actual_count {
            for (i, exp_ctrl) in spec.controls.iter().enumerate().skip(actual_count) {
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: Some(exp_ctrl.id),
                    actual_control_id: None,
                    expected_hwnd: Some(tree.root_hwnd + 1 + i as u32),
                    actual_hwnd: None,
                    reason: "missing tree child HWND".to_string(),
                });
            }
        } else if actual_count > expected_count {
            for (i, act_child) in tree.children.iter().enumerate().skip(expected_count) {
                mismatches.push(HwndOrderMismatch {
                    index: i,
                    expected_control_id: None,
                    actual_control_id: Some(act_child.control_id),
                    expected_hwnd: None,
                    actual_hwnd: Some(act_child.hwnd),
                    reason: "unexpected extra tree child HWND".to_string(),
                });
            }
        }

        Self {
            root_hwnd: tree.root_hwnd,
            expected_count,
            actual_count,
            strictly_monotonic,
            mismatches,
        }
    }
}

/// Signed per-edge pixel delta (`actual - expected`) between two [`PxRect`] values.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RectDelta {
    pub dx: i32,
    pub dy: i32,
    pub dw: i32,
    pub dh: i32,
}

impl RectDelta {
    pub const ZERO: Self = Self {
        dx: 0,
        dy: 0,
        dw: 0,
        dh: 0,
    };

    /// Computes `actual - expected` along x, y, width, and height.
    pub const fn from_rects(expected: PxRect, actual: PxRect) -> Self {
        Self {
            dx: actual.x - expected.x,
            dy: actual.y - expected.y,
            dw: actual.w - expected.w,
            dh: actual.h - expected.h,
        }
    }

    /// Maximum absolute pixel error across x, y, width, and height.
    pub const fn max_abs_px(self) -> u32 {
        let ax = self.dx.unsigned_abs();
        let ay = self.dy.unsigned_abs();
        let aw = self.dw.unsigned_abs();
        let ah = self.dh.unsigned_abs();
        let m1 = if ax > ay { ax } else { ay };
        let m2 = if aw > ah { aw } else { ah };
        if m1 > m2 { m1 } else { m2 }
    }

    /// Sum of absolute pixel errors across x, y, width, and height.
    pub const fn manhattan_px(self) -> u32 {
        self.dx.unsigned_abs()
            + self.dy.unsigned_abs()
            + self.dw.unsigned_abs()
            + self.dh.unsigned_abs()
    }

    /// Returns `true` when all four deltas are exactly 0 px.
    pub const fn is_zero(self) -> bool {
        self.dx == 0 && self.dy == 0 && self.dw == 0 && self.dh == 0
    }
}

/// Per-control shape diff between rendered `PxRect` and real PE `MapDialogRect` bounds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ControlShapeDiff {
    pub control_id: u32,
    pub class_name: String,
    pub expected_rect: PxRect,
    pub actual_rect: Option<PxRect>,
    pub delta: Option<RectDelta>,
    pub missing: bool,
    pub max_px_error: u32,
}

impl ControlShapeDiff {
    /// Returns `true` when this control is present and has 0 px geometry error.
    pub fn is_zero_px_error(&self) -> bool {
        !self.missing && self.max_px_error == 0
    }
}

/// Shape accuracy report comparing rendered `PxRect` bounds against real PE
/// `MapDialogRect` bounds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ShapeDiffReport {
    pub dialog_res_id: u32,
    pub base_units: DialogBaseUnits,
    pub expected_client_rect: PxRect,
    pub actual_client_rect: PxRect,
    pub client_delta: RectDelta,
    pub controls: Vec<ControlShapeDiff>,
    pub unexpected_control_ids: Vec<u32>,
    pub max_px_error: u32,
    pub total_manhattan_px_error: u32,
    pub missing_controls: usize,
    /// Accuracy score in basis points (`10_000` = 100.00% = exact 0-px match).
    pub accuracy_score_bps: u32,
}

impl ShapeDiffReport {
    /// Compares a dialog's rendered client rect and `(control_id, PxRect)` list
    /// against the authentic PE `DLGTEMPLATE` bounds mapped via `base_units.map_rect`.
    ///
    /// Controls are matched in order so repeated IDs (such as `0xFFFF` / `IDC_STATIC`)
    /// pair 1-to-1 with their corresponding PE template entries.
    pub fn compare_rects(
        spec: &RecompDialogSpec,
        base_units: DialogBaseUnits,
        actual_client_rect: PxRect,
        rendered_controls: &[(u32, PxRect)],
    ) -> Self {
        let expected_client_rect = base_units.map_rect(0, 0, spec.cx, spec.cy);
        let client_delta = RectDelta::from_rects(expected_client_rect, actual_client_rect);

        let mut used = vec![false; rendered_controls.len()];
        let mut controls = Vec::with_capacity(spec.controls.len());
        let mut max_px_error = client_delta.max_abs_px();
        let mut total_manhattan_px_error = client_delta.manhattan_px();
        let mut missing_controls = 0usize;

        for ctrl in spec.controls {
            let expected_rect = base_units.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy);
            let matched_idx = rendered_controls
                .iter()
                .enumerate()
                .find(|(idx, (cid, _))| !used[*idx] && *cid == ctrl.id)
                .map(|(idx, _)| idx);

            if let Some(idx) = matched_idx {
                used[idx] = true;
                let actual_rect = rendered_controls[idx].1;
                let delta = RectDelta::from_rects(expected_rect, actual_rect);
                let ctrl_max_err = delta.max_abs_px();
                if ctrl_max_err > max_px_error {
                    max_px_error = ctrl_max_err;
                }
                total_manhattan_px_error += delta.manhattan_px();
                controls.push(ControlShapeDiff {
                    control_id: ctrl.id,
                    class_name: ctrl.class_name.to_string(),
                    expected_rect,
                    actual_rect: Some(actual_rect),
                    delta: Some(delta),
                    missing: false,
                    max_px_error: ctrl_max_err,
                });
            } else {
                missing_controls += 1;
                let fallback_err = expected_rect.w.unsigned_abs().max(expected_rect.h.unsigned_abs()).max(1);
                if fallback_err > max_px_error {
                    max_px_error = fallback_err;
                }
                total_manhattan_px_error +=
                    expected_rect.w.unsigned_abs() + expected_rect.h.unsigned_abs();
                controls.push(ControlShapeDiff {
                    control_id: ctrl.id,
                    class_name: ctrl.class_name.to_string(),
                    expected_rect,
                    actual_rect: None,
                    delta: None,
                    missing: true,
                    max_px_error: fallback_err,
                });
            }
        }

        let mut unexpected_control_ids = Vec::new();
        for (idx, (cid, _)) in rendered_controls.iter().enumerate() {
            if !used[idx] {
                unexpected_control_ids.push(*cid);
            }
        }

        let accuracy_score_bps = compute_accuracy_bps(
            client_delta.max_abs_px(),
            &controls,
            unexpected_control_ids.len(),
        );

        Self {
            dialog_res_id: spec.res_id,
            base_units,
            expected_client_rect,
            actual_client_rect,
            client_delta,
            controls,
            unexpected_control_ids,
            max_px_error,
            total_manhattan_px_error,
            missing_controls,
            accuracy_score_bps,
        }
    }

    /// Compares a live [`RecompDialogTree`] against its PE [`RecompDialogSpec`].
    pub fn compare_tree(tree: &RecompDialogTree, spec: &RecompDialogSpec) -> Self {
        let rendered: Vec<(u32, PxRect)> = tree
            .children
            .iter()
            .map(|c| (c.control_id, c.rect))
            .collect();
        Self::compare_rects(spec, tree.base_units, tree.client_size, &rendered)
    }

    /// Extracts dialog client `MapDialogRect` and child `CreateWindowExW` bounds
    /// from `recorder` and compares them against `spec`.
    pub fn compare_recorder(
        recorder: &Win32CallRecorder,
        spec: &RecompDialogSpec,
        base_units: DialogBaseUnits,
    ) -> Self {
        let mut actual_client_rect = PxRect {
            x: 0,
            y: 0,
            w: 0,
            h: 0,
        };
        let mut found_client = false;
        let mut rendered = Vec::new();

        for rec in recorder.records() {
            match &rec.call {
                Win32ApiCall::MapDialogRect {
                    dlu_x: 0,
                    dlu_y: 0,
                    dlu_cx,
                    dlu_cy,
                    mapped_rect,
                    result_ok: true,
                    ..
                } if !found_client && *dlu_cx == spec.cx && *dlu_cy == spec.cy => {
                    actual_client_rect = *mapped_rect;
                    found_client = true;
                }
                Win32ApiCall::CreateWindowExW {
                    menu_or_id, rect, ..
                } => {
                    rendered.push((*menu_or_id, *rect));
                }
                _ => {}
            }
        }

        Self::compare_rects(spec, base_units, actual_client_rect, &rendered)
    }

    /// Returns `true` if every control and the dialog client area match with
    /// 0 px error, zero missing controls, and zero unexpected extra controls.
    pub fn is_zero_px_error(&self) -> bool {
        self.max_px_error == 0
            && self.total_manhattan_px_error == 0
            && self.missing_controls == 0
            && self.unexpected_control_ids.is_empty()
            && self.accuracy_score_bps == 10_000
    }

    /// Returns the accuracy score as a percentage in `0.0..=100.0`.
    pub fn accuracy_percent(&self) -> f64 {
        self.accuracy_score_bps as f64 / 100.0
    }
}

fn compute_accuracy_bps(
    client_max_err: u32,
    controls: &[ControlShapeDiff],
    unexpected_count: usize,
) -> u32 {
    let any_missing = controls.iter().any(|c| c.missing);
    let any_px_err = client_max_err > 0 || controls.iter().any(|c| c.max_px_error > 0);
    if !any_missing && !any_px_err && unexpected_count == 0 {
        return 10_000;
    }

    let total_slots = (1 + controls.len() + unexpected_count) as u64;
    let mut sum_bps = 10_000u64 / (1 + client_max_err as u64);
    for ctrl in controls {
        if !ctrl.missing {
            sum_bps += 10_000u64 / (1 + ctrl.max_px_error as u64);
        }
    }
    let avg = (sum_bps / total_slots) as u32;
    avg.min(9_999)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recomp::RecompControlSpec;

    const WS_CHILD_VISIBLE: u32 = 0x5000_0000;
    const WS_POPUP_CAPTION: u32 = 0x80C8_0000;

    static SAMPLE_RUN_CONTROLS: &[RecompControlSpec] = &[
        RecompControlSpec {
            id: 0xFFFF,
            class_name: "STATIC",
            text: "Type the name of a program, folder, document, or Internet resource.",
            style: WS_CHILD_VISIBLE,
            ex_style: 0,
            x: 36,
            y: 11,
            cx: 182,
            cy: 18,
        },
        RecompControlSpec {
            id: 0xFFFF,
            class_name: "STATIC",
            text: "&Open:",
            style: WS_CHILD_VISIBLE,
            ex_style: 0,
            x: 7,
            y: 39,
            cx: 24,
            cy: 10,
        },
        RecompControlSpec {
            id: 12298,
            class_name: "EDIT",
            text: "",
            style: WS_CHILD_VISIBLE,
            ex_style: 0x0000_0200,
            x: 36,
            y: 37,
            cx: 183,
            cy: 14,
        },
        RecompControlSpec {
            id: 1,
            class_name: "BUTTON",
            text: "OK",
            style: WS_CHILD_VISIBLE | 0x0001,
            ex_style: 0,
            x: 62,
            y: 63,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: 2,
            class_name: "BUTTON",
            text: "Cancel",
            style: WS_CHILD_VISIBLE,
            ex_style: 0,
            x: 116,
            y: 63,
            cx: 50,
            cy: 14,
        },
        RecompControlSpec {
            id: 12288,
            class_name: "BUTTON",
            text: "&Browse...",
            style: WS_CHILD_VISIBLE,
            ex_style: 0,
            x: 170,
            y: 63,
            cx: 50,
            cy: 14,
        },
    ];

    static SAMPLE_RUN_DIALOG: RecompDialogSpec = RecompDialogSpec {
        res_id: 1003,
        title: "Run",
        font_name: "MS Shell Dlg",
        font_size: 8,
        style: WS_POPUP_CAPTION,
        ex_style: 0,
        x: 0,
        y: 0,
        cx: 227,
        cy: 85,
        controls: SAMPLE_RUN_CONTROLS,
    };

    #[test]
    fn records_all_eleven_win32_apis_in_exact_order() {
        let mut rec = Win32CallRecorder::new();
        let rect = PxRect {
            x: 10,
            y: 20,
            w: 100,
            h: 24,
        };

        rec.log_create_dialog_indirect_param_w(0x0040_0000, 1003, 0, 0, 0x1000);
        rec.log_map_dialog_rect(0x1000, 0, 0, 227, 85, PxRect { x: 0, y: 0, w: 341, h: 138 }, true);
        rec.log_create_window_ex_w(0, "BUTTON", "OK", WS_CHILD_VISIBLE, rect, 0x1000, 1, 0x0040_0000, 0x1001);
        rec.log_set_dlg_item_text_w(0x1000, 1, "OK", true);
        rec.log_send_message_w(0x1001, 0x0030, 0x2000, 1, 0);
        rec.log_fill_rect(0x3000, rect, 0x4000, 0x00C8_D0D4);
        rec.log_draw_edge(0x3000, rect, 0x0005, 0x000F, true);
        rec.log_draw_text_w(0x3000, "OK", rect, 0x0025, 13);
        rec.log_bit_blt(0x3000, rect, 0x3001, 0, 0, 0x00CC_0020, true);
        rec.log_image_list_draw_ex(0x5000, 3, 0x3000, rect, 0xFFFF_FFFF, 0xFFFF_FFFF, 0x0001, true);
        rec.log_draw_theme_background_ex(0x6000, 0x3000, 1, 1, rect, Some(rect), 0);

        let expected = [
            "CreateDialogIndirectParamW",
            "MapDialogRect",
            "CreateWindowExW",
            "SetDlgItemTextW",
            "SendMessageW",
            "FillRect",
            "DrawEdge",
            "DrawTextW",
            "BitBlt",
            "ImageList_DrawEx",
            "DrawThemeBackgroundEx",
        ];

        assert_eq!(rec.len(), 11);
        assert_eq!(rec.api_sequence(), expected);
        assert!(rec.diff_api_names(&expected).is_exact_match());
        assert_eq!(rec.records()[0].seq, 0);
        assert_eq!(rec.records()[10].seq, 10);
        assert_eq!(rec.records()[2].call.target_hwnd(), Some(0x1001));
        assert_eq!(rec.records()[10].call.bounds(), Some(rect));
    }

    #[test]
    fn call_order_diff_detects_exact_match_swaps_payload_and_length() {
        let mut expected = Win32CallRecorder::new();
        let r = PxRect { x: 0, y: 0, w: 50, h: 14 };
        expected.log_fill_rect(1, r, 2, 0x00FF_FFFF);
        expected.log_draw_edge(1, r, 5, 15, true);
        expected.log_draw_text_w(1, "OK", r, 0x25, 11);

        let exact_copy = expected.clone();
        let ok_diff = exact_copy.diff_call_order(&expected);
        assert!(ok_diff.is_exact_match());
        assert_eq!(ok_diff.matched_prefix_len, 3);
        assert!(ok_diff.first_divergence().is_none());

        // Swapped order between DrawEdge and DrawTextW.
        let mut swapped = Win32CallRecorder::new();
        swapped.log_fill_rect(1, r, 2, 0x00FF_FFFF);
        swapped.log_draw_text_w(1, "OK", r, 0x25, 11);
        swapped.log_draw_edge(1, r, 5, 15, true);
        let swap_diff = swapped.diff_call_order(&expected);
        assert!(!swap_diff.is_exact_match());
        assert_eq!(swap_diff.matched_prefix_len, 1);
        assert_eq!(swap_diff.mismatches.len(), 2);
        assert_eq!(
            swap_diff.first_divergence().unwrap().kind,
            CallOrderMismatchKind::ApiNameMismatch {
                expected: "DrawEdge".to_string(),
                actual: "DrawTextW".to_string(),
            }
        );

        // Same API order, different payload on DrawTextW.
        let mut bad_payload = Win32CallRecorder::new();
        bad_payload.log_fill_rect(1, r, 2, 0x00FF_FFFF);
        bad_payload.log_draw_edge(1, r, 5, 15, true);
        bad_payload.log_draw_text_w(1, "Cancel", r, 0x25, 11);
        let payload_diff = bad_payload.diff_call_order(&expected);
        assert!(!payload_diff.is_exact_match());
        assert_eq!(payload_diff.matched_prefix_len, 2);
        assert_eq!(
            payload_diff.first_divergence().unwrap().kind,
            CallOrderMismatchKind::CallPayloadMismatch {
                api_name: "DrawTextW",
            }
        );

        // Truncated trace reports missing call.
        let mut truncated = Win32CallRecorder::new();
        truncated.log_fill_rect(1, r, 2, 0x00FF_FFFF);
        let trunc_diff = truncated.diff_call_order(&expected);
        assert!(!trunc_diff.is_exact_match());
        assert_eq!(trunc_diff.mismatches.len(), 2);
        assert_eq!(
            trunc_diff.mismatches[0].kind,
            CallOrderMismatchKind::MissingExpectedCall {
                expected: "DrawEdge".to_string(),
            }
        );

        // Extra trailing call reports unexpected call.
        let mut extra = expected.clone();
        extra.log_bit_blt(1, r, 2, 0, 0, 0x00CC_0020, true);
        let extra_diff = extra.diff_call_order(&expected);
        assert!(!extra_diff.is_exact_match());
        assert_eq!(extra_diff.mismatches.len(), 1);
        assert_eq!(
            extra_diff.mismatches[0].kind,
            CallOrderMismatchKind::UnexpectedActualCall {
                actual: "BitBlt".to_string(),
            }
        );
    }

    #[test]
    fn hwnd_allocation_order_verification_passes_for_exact_dialog_and_catches_reordering() {
        let mut rec = Win32CallRecorder::new();
        let tree = rec.record_dialog_instantiation(
            &SAMPLE_RUN_DIALOG,
            0x7C9C_0000,
            0,
            0x2000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );

        let rec_report = HwndOrderReport::verify_recorder(&rec, &SAMPLE_RUN_DIALOG, 0x2000);
        assert!(rec_report.is_exact());
        assert_eq!(rec_report.expected_count, SAMPLE_RUN_CONTROLS.len());
        assert_eq!(rec_report.actual_count, SAMPLE_RUN_CONTROLS.len());
        assert!(rec_report.strictly_monotonic);

        let tree_report = HwndOrderReport::verify_tree(&tree, &SAMPLE_RUN_DIALOG);
        assert!(tree_report.is_exact());

        // Swap two child HWNDs to break monotonic allocation order.
        let mut broken_tree = tree.clone();
        broken_tree.children.swap(3, 4);
        let broken_tree_report = HwndOrderReport::verify_tree(&broken_tree, &SAMPLE_RUN_DIALOG);
        assert!(!broken_tree_report.is_exact());
        assert!(!broken_tree_report.strictly_monotonic);
        assert!(!broken_tree_report.mismatches.is_empty());

        // Recorder with out-of-order HWND allocation must also fail verification.
        let mut bad_rec = Win32CallRecorder::new();
        bad_rec.log_create_dialog_indirect_param_w(0x7C9C_0000, 1003, 0, 0, 0x2000);
        for (idx, ctrl) in SAMPLE_RUN_CONTROLS.iter().enumerate() {
            let rect = DialogBaseUnits::MS_SHELL_DLG_8.map_rect(ctrl.x, ctrl.y, ctrl.cx, ctrl.cy);
            // Reverse the last two HWNDs.
            let hwnd = if idx == 4 {
                0x2006
            } else if idx == 5 {
                0x2005
            } else {
                0x2001 + idx as u32
            };
            bad_rec.log_create_window_ex_w(
                ctrl.ex_style,
                ctrl.class_name,
                ctrl.text,
                ctrl.style,
                rect,
                0x2000,
                ctrl.id,
                0x7C9C_0000,
                hwnd,
            );
        }
        let bad_report = HwndOrderReport::verify_recorder(&bad_rec, &SAMPLE_RUN_DIALOG, 0x2000);
        assert!(!bad_report.is_exact());
        assert!(!bad_report.strictly_monotonic);
    }

    #[test]
    fn shape_diff_report_scores_zero_px_error_at_100_percent_and_penalizes_drift() {
        let mut rec = Win32CallRecorder::new();
        let tree = rec.record_dialog_instantiation(
            &SAMPLE_RUN_DIALOG,
            0x7C9C_0000,
            0,
            0x3000,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );

        let tree_shape = ShapeDiffReport::compare_tree(&tree, &SAMPLE_RUN_DIALOG);
        assert!(tree_shape.is_zero_px_error());
        assert_eq!(tree_shape.max_px_error, 0);
        assert_eq!(tree_shape.total_manhattan_px_error, 0);
        assert_eq!(tree_shape.missing_controls, 0);
        assert!(tree_shape.unexpected_control_ids.is_empty());
        assert_eq!(tree_shape.accuracy_score_bps, 10_000);
        assert!((tree_shape.accuracy_percent() - 100.0).abs() < f64::EPSILON);
        assert!(tree_shape.controls.iter().all(|c| c.is_zero_px_error()));

        let rec_shape = ShapeDiffReport::compare_recorder(
            &rec,
            &SAMPLE_RUN_DIALOG,
            DialogBaseUnits::MS_SHELL_DLG_8,
        );
        assert!(rec_shape.is_zero_px_error());
        assert_eq!(rec_shape.accuracy_score_bps, 10_000);

        // Introduce a 2-px horizontal drift on the OK button (control index 3).
        let mut drifted = tree.clone();
        drifted.children[3].rect.x += 2;
        let drift_report = ShapeDiffReport::compare_tree(&drifted, &SAMPLE_RUN_DIALOG);
        assert!(!drift_report.is_zero_px_error());
        assert_eq!(drift_report.max_px_error, 2);
        assert_eq!(drift_report.total_manhattan_px_error, 2);
        assert!(drift_report.accuracy_score_bps < 10_000);
        assert_eq!(drift_report.controls[3].delta, Some(RectDelta { dx: 2, dy: 0, dw: 0, dh: 0 }));

        // Removing a control must be flagged as missing and drop score below 100%.
        let mut missing_tree = tree;
        missing_tree.children.pop();
        let missing_report = ShapeDiffReport::compare_tree(&missing_tree, &SAMPLE_RUN_DIALOG);
        assert!(!missing_report.is_zero_px_error());
        assert_eq!(missing_report.missing_controls, 1);
        assert!(missing_report.controls.last().unwrap().missing);
        assert!(missing_report.accuracy_score_bps < 10_000);
    }

    #[test]
    fn recorder_pause_resume_and_api_filter_behave_deterministically() {
        let mut rec = Win32CallRecorder::with_capacity(4);
        let r = PxRect { x: 1, y: 2, w: 30, h: 12 };
        assert_eq!(rec.log_fill_rect(1, r, 1, 0), Some(0));
        rec.set_enabled(false);
        assert!(!rec.is_enabled());
        assert_eq!(rec.log_fill_rect(1, r, 1, 0), None);
        rec.set_enabled(true);
        assert_eq!(rec.log_send_message_w(0x1000, 0x000C, 0, 0, 1), Some(1));

        assert_eq!(rec.len(), 2);
        assert_eq!(rec.calls_for_api("FillRect").len(), 1);
        assert_eq!(rec.calls_for_api("SendMessageW").len(), 1);

        rec.clear();
        assert!(rec.is_empty());
    }
}
