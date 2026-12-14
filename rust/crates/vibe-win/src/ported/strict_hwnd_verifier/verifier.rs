//! Deterministic HWND allocator and strict lockstep trace verifier.
//!
//! When `VIBEOS_STRICT_HWND=1` is set (or `assert_strict_or_panic` is called directly),
//! any divergence in allocation order, class name, parent HWND, title, style, ex-style,
//! owner executable, or handle count produces an immediate diagnostic failure.

use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fmt;

use super::traces::{HwndAllocSpec, TitlePattern};

/// 32-bit Win32 window handle value.
pub type Hwnd = u32;

/// First handle value issued by the deterministic allocator.
pub const DEFAULT_BASE_HWND: Hwnd = 0x0001_0000;

/// Handle stride matching Win32 USER32 handle table slot alignment.
pub const DEFAULT_HWND_STRIDE: Hwnd = 0x0000_0002;

/// Deterministic HWND allocator for reproducible lockstep verification.
#[derive(Debug, Clone)]
pub struct HwndAllocator {
    next_handle: Hwnd,
    stride: Hwnd,
    live: BTreeSet<Hwnd>,
    total_allocated: usize,
}

impl Default for HwndAllocator {
    fn default() -> Self {
        Self::new()
    }
}

impl HwndAllocator {
    pub fn new() -> Self {
        Self::with_base(DEFAULT_BASE_HWND, DEFAULT_HWND_STRIDE)
    }

    pub fn with_base(base: Hwnd, stride: Hwnd) -> Self {
        assert!(base != 0, "HWND base must be non-zero");
        assert!(stride != 0, "HWND stride must be non-zero");
        Self {
            next_handle: base,
            stride,
            live: BTreeSet::new(),
            total_allocated: 0,
        }
    }

    /// Allocates the next deterministic HWND and marks it live.
    pub fn alloc(&mut self) -> Hwnd {
        let hwnd = self.next_handle;
        self.next_handle = self
            .next_handle
            .checked_add(self.stride)
            .expect("HWND allocator exhausted 32-bit handle space");
        self.live.insert(hwnd);
        self.total_allocated += 1;
        hwnd
    }

    /// Registers an externally allocated HWND as live.
    pub fn track_external(&mut self, hwnd: Hwnd) {
        if hwnd != 0 && self.live.insert(hwnd) {
            self.total_allocated += 1;
        }
        if hwnd >= self.next_handle {
            if let Some(next) = hwnd.checked_add(self.stride) {
                self.next_handle = next;
            }
        }
    }

    /// Marks `hwnd` destroyed. Returns true if it was live.
    pub fn release(&mut self, hwnd: Hwnd) -> bool {
        self.live.remove(&hwnd)
    }

    pub fn is_live(&self, hwnd: Hwnd) -> bool {
        self.live.contains(&hwnd)
    }

    pub fn live_count(&self) -> usize {
        self.live.len()
    }

    pub fn allocated_count(&self) -> usize {
        self.total_allocated
    }
}

/// Recorded `CreateWindowEx` allocation event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedHwndCreate {
    pub seq_index: usize,
    pub hwnd: Hwnd,
    pub class_name: String,
    pub parent_hwnd: Option<Hwnd>,
    pub parent_seq: Option<usize>,
    pub title: String,
    pub style: u32,
    pub ex_style: u32,
    pub owner_exe: String,
    pub destroyed: bool,
}

/// Specific discrepancy detected between a recorded HWND and a ground-truth spec.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MismatchKind {
    SpecSeqOrderInvalid {
        expected_index: usize,
        spec_seq_index: usize,
    },
    ClassMismatch {
        expected: &'static str,
        actual: String,
    },
    ParentMismatch {
        expected: Option<usize>,
        actual: Option<usize>,
    },
    UnknownParentHwnd {
        hwnd: Hwnd,
        parent_hwnd: Hwnd,
    },
    TitleMismatch {
        expected: TitlePattern,
        actual: String,
    },
    StyleBitsMissing {
        required: u32,
        actual: u32,
        missing: u32,
    },
    ExStyleBitsMissing {
        required: u32,
        actual: u32,
        missing: u32,
    },
    OwnerExeMismatch {
        expected: &'static str,
        actual: String,
    },
    MissingHwnd {
        expected_class: &'static str,
        expected_parent_seq: Option<usize>,
    },
    ExtraHwnd {
        actual_hwnd: Hwnd,
        actual_class: String,
        actual_parent_seq: Option<usize>,
    },
}

/// A single strict verification failure at sequence position `seq_index`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HwndMismatch {
    pub seq_index: usize,
    pub kind: MismatchKind,
    pub message: String,
}

impl fmt::Display for HwndMismatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl Error for HwndMismatch {}

fn fmt_parent_seq(parent: Option<usize>) -> String {
    match parent {
        Some(idx) => format!("#{idx}"),
        None => "None".to_string(),
    }
}

/// Returns true when `VIBEOS_STRICT_HWND` is set to a truthy value (`1`, `true`, `yes`, `on`).
pub fn strict_mode_enabled() -> bool {
    match std::env::var("VIBEOS_STRICT_HWND") {
        Ok(val) => parse_strict_env_flag(&val),
        Err(_) => false,
    }
}

/// Parses a `VIBEOS_STRICT_HWND` flag value.
pub fn parse_strict_env_flag(val: &str) -> bool {
    matches!(
        val.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

/// Records `CreateWindowEx` / `DestroyWindow` operations and verifies exact lockstep parity.
#[derive(Debug, Clone)]
pub struct StrictHwndVerifier {
    allocator: HwndAllocator,
    records: Vec<RecordedHwndCreate>,
    hwnd_to_seq: BTreeMap<Hwnd, usize>,
}

impl Default for StrictHwndVerifier {
    fn default() -> Self {
        Self::new()
    }
}

impl StrictHwndVerifier {
    pub fn new() -> Self {
        Self::with_allocator(HwndAllocator::new())
    }

    pub fn with_allocator(allocator: HwndAllocator) -> Self {
        Self {
            allocator,
            records: Vec::new(),
            hwnd_to_seq: BTreeMap::new(),
        }
    }

    pub fn allocator(&self) -> &HwndAllocator {
        &self.allocator
    }

    pub fn records(&self) -> &[RecordedHwndCreate] {
        &self.records
    }

    pub fn live_count(&self) -> usize {
        self.allocator.live_count()
    }

    /// Looks up the sequence index for a previously recorded HWND.
    pub fn seq_for_hwnd(&self, hwnd: Hwnd) -> Option<usize> {
        self.hwnd_to_seq.get(&hwnd).copied()
    }

    /// Allocates a deterministic HWND and records a `CreateWindowEx` event.
    pub fn record_create(
        &mut self,
        class_name: &str,
        parent_hwnd: Option<Hwnd>,
        title: &str,
        style: u32,
        ex_style: u32,
        owner_exe: &str,
    ) -> Hwnd {
        let hwnd = self.allocator.alloc();
        self.push_record(hwnd, class_name, parent_hwnd, title, style, ex_style, owner_exe);
        hwnd
    }

    /// Records a `CreateWindowEx` event using a caller-supplied HWND.
    pub fn record_create_with_hwnd(
        &mut self,
        hwnd: Hwnd,
        class_name: &str,
        parent_hwnd: Option<Hwnd>,
        title: &str,
        style: u32,
        ex_style: u32,
        owner_exe: &str,
    ) -> usize {
        self.allocator.track_external(hwnd);
        self.push_record(hwnd, class_name, parent_hwnd, title, style, ex_style, owner_exe)
    }

    fn push_record(
        &mut self,
        hwnd: Hwnd,
        class_name: &str,
        parent_hwnd: Option<Hwnd>,
        title: &str,
        style: u32,
        ex_style: u32,
        owner_exe: &str,
    ) -> usize {
        let seq_index = self.records.len();
        let parent_seq = parent_hwnd.and_then(|p| self.hwnd_to_seq.get(&p).copied());
        self.hwnd_to_seq.insert(hwnd, seq_index);
        self.records.push(RecordedHwndCreate {
            seq_index,
            hwnd,
            class_name: class_name.to_string(),
            parent_hwnd,
            parent_seq,
            title: title.to_string(),
            style,
            ex_style,
            owner_exe: owner_exe.to_string(),
            destroyed: false,
        });
        seq_index
    }

    /// Records a `DestroyWindow` event for `hwnd`. Returns true if it was live.
    pub fn record_destroy(&mut self, hwnd: Hwnd) -> bool {
        let released = self.allocator.release(hwnd);
        if let Some(&seq) = self.hwnd_to_seq.get(&hwnd) {
            if let Some(rec) = self.records.get_mut(seq) {
                rec.destroyed = true;
            }
        }
        released
    }

    /// Clears all recorded allocations and resets the deterministic HWND allocator.
    pub fn reset(&mut self) {
        self.allocator = HwndAllocator::new();
        self.records.clear();
        self.hwnd_to_seq.clear();
    }

    /// Replays an expected trace verbatim into this verifier, returning the allocated HWNDs.
    pub fn replay_conforming_trace(&mut self, trace: &[HwndAllocSpec]) -> Vec<Hwnd> {
        let mut hwnds = Vec::with_capacity(trace.len());
        for spec in trace {
            let parent_hwnd = spec.parent_seq.map(|p| hwnds[p]);
            let hwnd = self.record_create(
                spec.class_name,
                parent_hwnd,
                spec.title_pattern.sample_title(),
                spec.required_style_bits,
                spec.required_ex_style_bits,
                spec.owner_exe,
            );
            hwnds.push(hwnd);
        }
        hwnds
    }

    /// Verifies recorded allocations against `expected` in strict lockstep order.
    pub fn verify_against_trace(&self, expected: &[HwndAllocSpec]) -> Result<(), Vec<HwndMismatch>> {
        let mut mismatches = Vec::new();
        let common_len = expected.len().min(self.records.len());

        for i in 0..common_len {
            let spec = &expected[i];
            let rec = &self.records[i];

            if spec.seq_index != i {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::SpecSeqOrderInvalid {
                        expected_index: i,
                        spec_seq_index: spec.seq_index,
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: trace spec has non-contiguous seq_index={}",
                        spec.seq_index
                    ),
                });
            }

            if let Some(parent_hwnd) = rec.parent_hwnd {
                if rec.parent_seq.is_none() {
                    mismatches.push(HwndMismatch {
                        seq_index: i,
                        kind: MismatchKind::UnknownParentHwnd {
                            hwnd: rec.hwnd,
                            parent_hwnd,
                        },
                        message: format!(
                            "[STRICT HWND FREAKOUT] seq #{i}: class=\"{}\" hwnd=0x{:08X} references unrecorded parent hwnd=0x{:08X}",
                            rec.class_name, rec.hwnd, parent_hwnd
                        ),
                    });
                }
            }

            if rec.class_name != spec.class_name {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::ClassMismatch {
                        expected: spec.class_name,
                        actual: rec.class_name.clone(),
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: expected class=\"{}\" parent={}, got class=\"{}\" parent={}",
                        spec.class_name,
                        fmt_parent_seq(spec.parent_seq),
                        rec.class_name,
                        fmt_parent_seq(rec.parent_seq),
                    ),
                });
            }

            if rec.parent_seq != spec.parent_seq {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::ParentMismatch {
                        expected: spec.parent_seq,
                        actual: rec.parent_seq,
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: expected class=\"{}\" parent={}, got class=\"{}\" parent={}",
                        spec.class_name,
                        fmt_parent_seq(spec.parent_seq),
                        rec.class_name,
                        fmt_parent_seq(rec.parent_seq),
                    ),
                });
            }

            if !spec.title_pattern.matches(&rec.title) {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::TitleMismatch {
                        expected: spec.title_pattern,
                        actual: rec.title.clone(),
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: class=\"{}\" title mismatch: expected {}, got \"{}\"",
                        rec.class_name, spec.title_pattern, rec.title
                    ),
                });
            }

            let missing_style = spec.required_style_bits & !rec.style;
            if missing_style != 0 {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::StyleBitsMissing {
                        required: spec.required_style_bits,
                        actual: rec.style,
                        missing: missing_style,
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: class=\"{}\" missing WS_* bits 0x{:08X} (required=0x{:08X}, got=0x{:08X})",
                        rec.class_name, missing_style, spec.required_style_bits, rec.style
                    ),
                });
            }

            let missing_ex_style = spec.required_ex_style_bits & !rec.ex_style;
            if missing_ex_style != 0 {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::ExStyleBitsMissing {
                        required: spec.required_ex_style_bits,
                        actual: rec.ex_style,
                        missing: missing_ex_style,
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: class=\"{}\" missing WS_EX_* bits 0x{:08X} (required=0x{:08X}, got=0x{:08X})",
                        rec.class_name, missing_ex_style, spec.required_ex_style_bits, rec.ex_style
                    ),
                });
            }

            if !rec.owner_exe.eq_ignore_ascii_case(spec.owner_exe) {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::OwnerExeMismatch {
                        expected: spec.owner_exe,
                        actual: rec.owner_exe.clone(),
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: class=\"{}\" owner_exe mismatch: expected \"{}\", got \"{}\"",
                        rec.class_name, spec.owner_exe, rec.owner_exe
                    ),
                });
            }
        }

        if self.records.len() < expected.len() {
            for (i, spec) in expected.iter().enumerate().skip(self.records.len()) {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::MissingHwnd {
                        expected_class: spec.class_name,
                        expected_parent_seq: spec.parent_seq,
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: missing HWND: expected class=\"{}\" parent={}, got <none> (recorded {} of {} handles)",
                        spec.class_name,
                        fmt_parent_seq(spec.parent_seq),
                        self.records.len(),
                        expected.len(),
                    ),
                });
            }
        } else if self.records.len() > expected.len() {
            for (i, rec) in self.records.iter().enumerate().skip(expected.len()) {
                mismatches.push(HwndMismatch {
                    seq_index: i,
                    kind: MismatchKind::ExtraHwnd {
                        actual_hwnd: rec.hwnd,
                        actual_class: rec.class_name.clone(),
                        actual_parent_seq: rec.parent_seq,
                    },
                    message: format!(
                        "[STRICT HWND FREAKOUT] seq #{i}: unexpected extra HWND 0x{:08X}: got class=\"{}\" parent={} (expected {} handles, recorded {})",
                        rec.hwnd,
                        rec.class_name,
                        fmt_parent_seq(rec.parent_seq),
                        expected.len(),
                        self.records.len(),
                    ),
                });
            }
        }

        if mismatches.is_empty() {
            Ok(())
        } else {
            Err(mismatches)
        }
    }

    /// Formats a multi-line freakout report leading with the first diverging handle.
    pub fn format_freakout(
        &self,
        expected: &[HwndAllocSpec],
        mismatches: &[HwndMismatch],
    ) -> String {
        let mut out = String::new();
        if let Some(first) = mismatches.first() {
            out.push_str(&first.message);
            out.push('\n');
        }
        out.push_str(&format!(
            "Total mismatches: {} (expected {} HWNDs, recorded {} HWNDs)\n",
            mismatches.len(),
            expected.len(),
            self.records.len()
        ));
        for (idx, m) in mismatches.iter().enumerate() {
            out.push_str(&format!("  [{idx}] {m}\n"));
        }
        out
    }

    /// Verifies against `expected` and immediately panics with a freakout diff on any mismatch.
    pub fn assert_strict_or_panic(&self, expected: &[HwndAllocSpec]) {
        if let Err(mismatches) = self.verify_against_trace(expected) {
            panic!("{}", self.format_freakout(expected, &mismatches));
        }
    }

    /// Runs `assert_strict_or_panic` only when `VIBEOS_STRICT_HWND` is enabled.
    pub fn assert_if_strict_enabled(&self, expected: &[HwndAllocSpec]) {
        if strict_mode_enabled() {
            self.assert_strict_or_panic(expected);
        }
    }
}
