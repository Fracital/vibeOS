#![forbid(unsafe_code)]

//! Core Real-EXE Replacement + Native-Port Lockstep Co-Execution engine.
//!
//! Coordinates two co-executing representations of every Windows application
//! window across both `vibe-wasm` and `vibe-box`:
//!
//! 1. The real x86 PE `.exe` running from a host `.vab` app bundle (streaming
//!    its live GDI RGBA framebuffer) or an in-process PE-reassembled
//!    `RecompAppInstance`.
//! 2. The instant native-port shadow renderer that paints frame 0 while the
//!    real `.exe` warms up and continues ticking in lockstep for window state,
//!    focus, and telemetry parity.
//!
//! Uses `core` and `alloc` only so both WASM and native hosts share one exact
//! implementation with zero external dependencies.

use alloc::collections::VecDeque;
use alloc::string::{String, ToString};
use alloc::vec::Vec;
use core::fmt::Write as _;

/// Controls whether a window renders from the real PE `.exe` or explicitly
/// opts out to the native-port shadow renderer only.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum ExeReplacementMode {
    /// Default mode: real `.exe` surface (or in-process recompiled PE) is
    /// primary, with the native port acting as an instant warm-up shadow and
    /// lockstep tick partner.
    #[default]
    RealExePrimary,
    /// Explicit opt-out: always present the native-port shadow renderer even
    /// if a real `.exe` surface or recompiled instance is available.
    NativePortShadowOnly,
}

impl ExeReplacementMode {
    /// Stable lowercase identifier for JSON telemetry.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RealExePrimary => "real_exe_primary",
            Self::NativePortShadowOnly => "native_port_shadow_only",
        }
    }
}

/// Which renderer currently owns the pixels presented for a window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveExeRenderer {
    /// Live streamed x86 PE `.exe` GDI RGBA framebuffer from a host `.vab`.
    RealExeVabSurface,
    /// In-process PE-reassembled `RecompAppInstance`.
    RealExeRecomp,
    /// Instant first-frame native-port shadow while the real `.exe` warms up
    /// (or when `NativePortShadowOnly` is selected).
    NativePortShadow,
}

impl ActiveExeRenderer {
    /// Stable lowercase identifier for JSON telemetry.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RealExeVabSurface => "real_exe_vab_surface",
            Self::RealExeRecomp => "real_exe_recomp",
            Self::NativePortShadow => "native_port_shadow",
        }
    }
}

/// Host-bound co-execution lifecycle and input events emitted by `vibe-wasm`
/// or `vibe-box` to drive the real `.exe` runner in lockstep.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ExeCoExecEvent {
    /// Launch or attach a real `.exe` window for `win_id`.
    Open {
        win_id: u32,
        exe: String,
        bundle_id: String,
        edition: u32,
        w: u32,
        h: u32,
    },
    /// Resize the client area of `win_id`.
    Resize { win_id: u32, w: u32, h: u32 },
    /// Forward a pointer move or button change in client coordinates.
    Pointer {
        win_id: u32,
        x: i32,
        y: i32,
        buttons: u32,
    },
    /// Forward a keyboard scancode and optional decoded character.
    Key {
        win_id: u32,
        scancode: u32,
        ch: Option<char>,
        down: bool,
    },
    /// Close and tear down the real `.exe` instance for `win_id`.
    Close { win_id: u32 },
}

impl ExeCoExecEvent {
    /// Serialize this single event to a compact JSON object string.
    pub fn to_json(&self) -> String {
        let mut out = String::with_capacity(128);
        self.write_json(&mut out);
        out
    }

    fn write_json(&self, out: &mut String) {
        match self {
            Self::Open {
                win_id,
                exe,
                bundle_id,
                edition,
                w,
                h,
            } => {
                out.push_str("{\"type\":\"open\",\"win_id\":");
                let _ = write!(out, "{win_id}");
                out.push_str(",\"exe\":");
                push_json_string(out, exe);
                out.push_str(",\"bundle_id\":");
                push_json_string(out, bundle_id);
                let _ = write!(out, ",\"edition\":{edition},\"w\":{w},\"h\":{h}}}");
            }
            Self::Resize { win_id, w, h } => {
                let _ = write!(
                    out,
                    "{{\"type\":\"resize\",\"win_id\":{win_id},\"w\":{w},\"h\":{h}}}"
                );
            }
            Self::Pointer {
                win_id,
                x,
                y,
                buttons,
            } => {
                let _ = write!(
                    out,
                    "{{\"type\":\"pointer\",\"win_id\":{win_id},\"x\":{x},\"y\":{y},\"buttons\":{buttons}}}"
                );
            }
            Self::Key {
                win_id,
                scancode,
                ch,
                down,
            } => {
                let _ = write!(
                    out,
                    "{{\"type\":\"key\",\"win_id\":{win_id},\"scancode\":{scancode},\"ch\":"
                );
                match ch {
                    Some(c) => {
                        let mut buf = [0u8; 4];
                        let s = c.encode_utf8(&mut buf);
                        push_json_string(out, s);
                    }
                    None => out.push_str("null"),
                }
                let _ = write!(out, ",\"down\":{down}}}");
            }
            Self::Close { win_id } => {
                let _ = write!(out, "{{\"type\":\"close\",\"win_id\":{win_id}}}");
            }
        }
    }
}

/// Snapshot of co-execution telemetry for a single window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExeCoExecTelemetry {
    pub mode: ExeReplacementMode,
    pub active_renderer: ActiveExeRenderer,
    pub exe_name: String,
    pub vab_bundle_id: Option<String>,
    pub exe_surface_w: u32,
    pub exe_surface_h: u32,
    pub exe_surface_rev: u64,
    pub exe_frames_rendered: u64,
    pub native_port_ticks: u64,
    pub has_recomp_instance: bool,
    pub has_live_exe_surface: bool,
}

impl ExeCoExecTelemetry {
    /// Format the telemetry fields as comma-separated JSON object members
    /// (without surrounding `{}`), suitable for embedding in a larger object.
    pub fn to_json_fields(&self) -> String {
        let mut out = String::with_capacity(256);
        out.push_str("\"mode\":");
        push_json_string(&mut out, self.mode.as_str());
        out.push_str(",\"active_renderer\":");
        push_json_string(&mut out, self.active_renderer.as_str());
        out.push_str(",\"exe_name\":");
        push_json_string(&mut out, &self.exe_name);
        out.push_str(",\"vab_bundle_id\":");
        match &self.vab_bundle_id {
            Some(id) => push_json_string(&mut out, id),
            None => out.push_str("null"),
        }
        let _ = write!(
            out,
            ",\"exe_surface_w\":{},\"exe_surface_h\":{},\"exe_surface_rev\":{},\"exe_frames_rendered\":{},\"native_port_ticks\":{},\"has_recomp_instance\":{},\"has_live_exe_surface\":{}",
            self.exe_surface_w,
            self.exe_surface_h,
            self.exe_surface_rev,
            self.exe_frames_rendered,
            self.native_port_ticks,
            self.has_recomp_instance,
            self.has_live_exe_surface,
        );
        out
    }

    /// Format the telemetry snapshot as a standalone JSON object.
    pub fn to_json(&self) -> String {
        let fields = self.to_json_fields();
        let mut out = String::with_capacity(fields.len() + 2);
        out.push('{');
        out.push_str(&fields);
        out.push('}');
        out
    }
}

/// Per-window Real-EXE Replacement + Native-Port Lockstep Co-Execution state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExeCoExecWindowState {
    pub mode: ExeReplacementMode,
    pub exe_name: String,
    pub vab_bundle_id: Option<String>,
    pub exe_surface_rgba: Vec<u8>,
    pub exe_surface_w: u32,
    pub exe_surface_h: u32,
    pub exe_surface_rev: u64,
    pub exe_frames_rendered: u64,
    pub native_port_ticks: u64,
    pub has_recomp_instance: bool,
}

impl Default for ExeCoExecWindowState {
    fn default() -> Self {
        Self {
            mode: ExeReplacementMode::RealExePrimary,
            exe_name: String::new(),
            vab_bundle_id: None,
            exe_surface_rgba: Vec::new(),
            exe_surface_w: 0,
            exe_surface_h: 0,
            exe_surface_rev: 0,
            exe_frames_rendered: 0,
            native_port_ticks: 0,
            has_recomp_instance: false,
        }
    }
}

impl ExeCoExecWindowState {
    /// Create a new window state in default `RealExePrimary` mode and resolve
    /// the corresponding `.vab` bundle key for `exe_name` and `edition_id`.
    pub fn new(exe_name: impl Into<String>, edition_id: u32) -> Self {
        Self::with_mode(exe_name, edition_id, ExeReplacementMode::default())
    }

    /// Create a new window state with an explicit replacement mode.
    pub fn with_mode(
        exe_name: impl Into<String>,
        edition_id: u32,
        mode: ExeReplacementMode,
    ) -> Self {
        let exe_name = exe_name.into();
        let vab_bundle_id =
            resolve_vab_bundle_for_exe(&exe_name, edition_id).map(ToString::to_string);
        Self {
            mode,
            exe_name,
            vab_bundle_id,
            exe_surface_rgba: Vec::new(),
            exe_surface_w: 0,
            exe_surface_h: 0,
            exe_surface_rev: 0,
            exe_frames_rendered: 0,
            native_port_ticks: 0,
            has_recomp_instance: false,
        }
    }

    /// True when `exe_surface_rgba` holds a non-empty RGBA buffer whose byte
    /// length matches `exe_surface_w * exe_surface_h * 4`.
    pub fn has_valid_exe_surface(&self) -> bool {
        if self.exe_surface_w == 0 || self.exe_surface_h == 0 || self.exe_surface_rgba.is_empty() {
            return false;
        }
        let expected = (self.exe_surface_w as usize)
            .checked_mul(self.exe_surface_h as usize)
            .and_then(|px| px.checked_mul(4));
        expected == Some(self.exe_surface_rgba.len())
    }

    /// Determine which renderer is currently active for this window.
    pub fn active_renderer(&self) -> ActiveExeRenderer {
        match self.mode {
            ExeReplacementMode::NativePortShadowOnly => ActiveExeRenderer::NativePortShadow,
            ExeReplacementMode::RealExePrimary => {
                if self.has_valid_exe_surface() {
                    ActiveExeRenderer::RealExeVabSurface
                } else if self.has_recomp_instance {
                    ActiveExeRenderer::RealExeRecomp
                } else {
                    ActiveExeRenderer::NativePortShadow
                }
            }
        }
    }

    /// Upload a live RGBA framebuffer produced by the host real `.exe` runner.
    ///
    /// Returns `false` without mutating existing state when dimensions are zero
    /// or `rgba.len() != w * h * 4`.
    pub fn set_exe_surface(&mut self, rgba: &[u8], w: u32, h: u32) -> bool {
        if w == 0 || h == 0 {
            return false;
        }
        let expected = (w as usize)
            .checked_mul(h as usize)
            .and_then(|px| px.checked_mul(4));
        if expected != Some(rgba.len()) {
            return false;
        }
        self.exe_surface_rgba.clear();
        self.exe_surface_rgba.extend_from_slice(rgba);
        self.exe_surface_w = w;
        self.exe_surface_h = h;
        self.exe_surface_rev = self.exe_surface_rev.wrapping_add(1);
        self.exe_frames_rendered = self.exe_frames_rendered.saturating_add(1);
        true
    }

    /// Drop the streamed real `.exe` framebuffer so the window falls back to
    /// `RealExeRecomp` (if present) or `NativePortShadow`.
    pub fn clear_exe_surface(&mut self) {
        self.exe_surface_rgba.clear();
        self.exe_surface_w = 0;
        self.exe_surface_h = 0;
        self.exe_surface_rev = self.exe_surface_rev.wrapping_add(1);
    }

    /// Record one lockstep tick of the native-port shadow engine.
    pub fn record_native_port_tick(&mut self) {
        self.native_port_ticks = self.native_port_ticks.saturating_add(1);
    }

    /// Record one rendered frame from the real `.exe` (either streamed VAB
    /// surface or in-process `RecompAppInstance`).
    pub fn record_exe_frame(&mut self) {
        self.exe_frames_rendered = self.exe_frames_rendered.saturating_add(1);
    }

    /// Build an `ExeCoExecEvent::Open` if this window resolved to a `.vab` bundle.
    pub fn open_event(&self, win_id: u32, edition: u32, w: u32, h: u32) -> Option<ExeCoExecEvent> {
        let bundle_id = self.vab_bundle_id.as_ref()?.clone();
        Some(ExeCoExecEvent::Open {
            win_id,
            exe: self.exe_name.clone(),
            bundle_id,
            edition,
            w,
            h,
        })
    }

    /// Capture a telemetry summary snapshot for this window.
    pub fn telemetry(&self) -> ExeCoExecTelemetry {
        ExeCoExecTelemetry {
            mode: self.mode,
            active_renderer: self.active_renderer(),
            exe_name: self.exe_name.clone(),
            vab_bundle_id: self.vab_bundle_id.clone(),
            exe_surface_w: self.exe_surface_w,
            exe_surface_h: self.exe_surface_h,
            exe_surface_rev: self.exe_surface_rev,
            exe_frames_rendered: self.exe_frames_rendered,
            native_port_ticks: self.native_port_ticks,
            has_recomp_instance: self.has_recomp_instance,
            has_live_exe_surface: self.has_valid_exe_surface(),
        }
    }

    /// Return comma-separated JSON fields describing this window's co-execution
    /// telemetry (suitable for embedding inside an existing JSON object).
    pub fn telemetry_json_fields(&self) -> String {
        self.telemetry().to_json_fields()
    }

    /// Return a standalone JSON object describing this window's co-execution
    /// telemetry.
    pub fn telemetry_json(&self) -> String {
        self.telemetry().to_json()
    }
}

/// Bounded ring queue of host-bound [`ExeCoExecEvent`] items.
///
/// Both `vibe-wasm` and `vibe-box` push window lifecycle and input events here
/// and drain them as a JSON array to drive the host real `.exe` runner.
#[derive(Debug, Clone)]
pub struct ExeCoExecEventQueue {
    events: VecDeque<ExeCoExecEvent>,
    max_len: usize,
}

impl Default for ExeCoExecEventQueue {
    fn default() -> Self {
        Self::new()
    }
}

impl ExeCoExecEventQueue {
    /// Default queue capacity before oldest events are evicted.
    pub const DEFAULT_MAX_LEN: usize = 4096;

    /// Create a queue with [`Self::DEFAULT_MAX_LEN`] capacity.
    pub fn new() -> Self {
        Self::with_max_len(Self::DEFAULT_MAX_LEN)
    }

    /// Create a queue with a custom maximum capacity (0 means unbounded).
    pub fn with_max_len(max_len: usize) -> Self {
        Self {
            events: VecDeque::new(),
            max_len,
        }
    }

    /// Push an event onto the back of the queue, evicting the oldest event if
    /// the queue is at its configured capacity.
    pub fn push(&mut self, event: ExeCoExecEvent) {
        if self.max_len > 0 && self.events.len() >= self.max_len {
            self.events.pop_front();
        }
        self.events.push_back(event);
    }

    /// Number of queued events awaiting drain.
    pub fn len(&self) -> usize {
        self.events.len()
    }

    /// True when no events are queued.
    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }

    /// Drop all queued events without serializing them.
    pub fn clear(&mut self) {
        self.events.clear();
    }

    /// Drain all queued events into a `Vec<ExeCoExecEvent>`.
    pub fn drain_vec(&mut self) -> Vec<ExeCoExecEvent> {
        self.events.drain(..).collect()
    }

    /// Drain all pending events and serialize them as a valid JSON array.
    pub fn drain_json(&mut self) -> String {
        if self.events.is_empty() {
            return String::from("[]");
        }
        let mut out = String::with_capacity(self.events.len() * 64 + 2);
        out.push('[');
        let mut first = true;
        while let Some(ev) = self.events.pop_front() {
            if !first {
                out.push(',');
            }
            first = false;
            ev.write_json(&mut out);
        }
        out.push(']');
        out
    }
}

/// Complete list of exact `.vab` bundle keys present in
/// `public/app-bundles/index.json`.
pub const ALL_VAB_BUNDLE_KEYS: &[&str] = &[
    "vapp-atomicftp@win2k",
    "vapp-atomicweb@win2k",
    "vapp-audacity@win2k",
    "vapp-blender@win2k-1.60",
    "vapp-cavestory@win2k",
    "vapp-charmap@winxp",
    "vapp-cinebench@win2k-2000",
    "vapp-cmd@winxp",
    "vapp-dev-cpp@win2k",
    "vapp-dxdiag@winxp",
    "vapp-everything@win7",
    "vapp-explorer@winxp",
    "vapp-fasm@win95-17332",
    "vapp-foxit@win7",
    "vapp-freecell@winxp",
    "vapp-freeciv@win2k-2.1.11",
    "vapp-frontpage-express@win95",
    "vapp-hover@win95",
    "vapp-hpsw@win2k",
    "vapp-hypertrm@win2k",
    "vapp-idafree@win2k",
    "vapp-inkscape@win2k",
    "vapp-internet-explorer@win2k",
    "vapp-jasspa@win2k",
    "vapp-lynx@win2k",
    "vapp-madonion@win2k",
    "vapp-messenger@winme",
    "vapp-microsoft-chat@win98",
    "vapp-milkytracker@win2k",
    "vapp-movie-maker@winxp",
    "vapp-mshearts@winxp",
    "vapp-msn-gaming-zone@winme",
    "vapp-mspaint@winxp",
    "vapp-nethack@win2k",
    "vapp-netmeeting@win2k",
    "vapp-netshow@win95",
    "vapp-notepad@winxp",
    "vapp-notepadpp@win2k",
    "vapp-online-services@winme",
    "vapp-oracle-java@win7",
    "vapp-outlook-express@win2k",
    "vapp-pce@win2k",
    "vapp-picoxt@win2k",
    "vapp-pinball@winxp",
    "vapp-plus@winme",
    "vapp-real@win95",
    "vapp-regedit@winxp",
    "vapp-skifree@win32-freeware",
    "vapp-sndrec32@win2k",
    "vapp-sndvol32@winxp",
    "vapp-sol@winxp",
    "vapp-spider@winxp",
    "vapp-superpi@win95",
    "vapp-taskmgr@winxp",
    "vapp-vfp@winnt351",
    "vapp-websvr@winme",
    "vapp-winamp@win2k",
    "vapp-windows-accessories@winxp",
    "vapp-windows-mail@win7",
    "vapp-windows-media-player@winxp",
    "vapp-windows-messaging@win95",
    "vapp-windows-photo-viewer@win7",
    "vapp-windows-sidebar@win7",
    "vapp-winmine@winxp",
    "vapp-winrar@win7",
    "vapp-winver@winxp",
    "vapp-winzip@win2k",
    "vapp-wordpad@winxp",
    "vapp-xaos@win2k-3.1",
    "win10-cmd@win10",
    "win10-notepad@win10",
    "win11-cmd@win11",
    "win11-notepad@win11",
    "win11-powershell@win11",
    "win2k-calc@winxp",
    "win2k-freecell@winxp",
    "win2k-hle-desktop",
    "win2k-notepad@winxp",
    "win2k-regedit@winxp",
    "win2k-sol@winxp",
    "win2k-taskmgr@winxp",
    "win2k-winmine@winxp",
    "win7-calc@win7",
    "win7-cmd@win7",
    "win7-notepad@win7",
    "win7-snippingtool@win7",
    "win95-hle-desktop",
    "winme-hle-desktop",
    "winnt4-hle-desktop",
    "winxp-charmap@winxp",
    "winxp-clipbrd@winxp",
    "winxp-cmd@winxp",
    "winxp-dxdiag@winxp",
    "winxp-hle-desktop",
    "winxp-mplay32@winxp",
    "winxp-mshearts@winxp",
    "winxp-mspaint@winxp",
    "winxp-osk@winxp",
    "winxp-pinball@winxp",
    "winxp-sndvol32@winxp",
    "winxp-spider@winxp",
    "winxp-winver@winxp",
    "winxp-wordpad@win2k",
    "winxp-wordpad@winxp",
];

/// Map any Windows executable name, path, or app id plus numeric edition id to
/// its exact `.vab` bundle key in `public/app-bundles/index.json`.
///
/// Edition id convention (matching `recomp_edition_id`):
/// - `0`: Windows 3.1
/// - `1`: Windows 95
/// - `2`: Windows 98
/// - `3`: Windows ME
/// - `4`: Windows NT 4.0
/// - `5`: Windows 2000
/// - `6`: Windows XP
/// - `7`: Windows Vista
/// - `8`: Windows 7
/// - `9`: Windows 8 / 8.1
/// - `10`: Windows 10
/// - `11`: Windows 11
pub fn resolve_vab_bundle_for_exe(exe_or_id: &str, edition_id: u32) -> Option<&'static str> {
    let trimmed = exe_or_id.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Fast path: if caller already passed an exact bundle key (case-insensitive).
    let lower_full = trimmed.to_ascii_lowercase();
    if let Some(&exact) = ALL_VAB_BUNDLE_KEYS
        .iter()
        .find(|&&k| k == lower_full.as_str())
    {
        return Some(exact);
    }

    // Strip any Windows or Unix directory prefix and optional `.exe` / `.com` / `.cpl` suffix.
    let base = lower_full
        .rsplit(|c| c == '\\' || c == '/')
        .next()
        .unwrap_or(lower_full.as_str());
    let stem = base
        .strip_suffix(".exe")
        .or_else(|| base.strip_suffix(".com"))
        .or_else(|| base.strip_suffix(".cpl"))
        .unwrap_or(base);

    let bundle = match stem {
        // Text editors & word processors
        "notepad" => match edition_id {
            0..=5 => "win2k-notepad@winxp",
            6 => "vapp-notepad@winxp",
            7..=9 => "win7-notepad@win7",
            10 => "win10-notepad@win10",
            _ => "win11-notepad@win11",
        },
        "win2k-notepad" => "win2k-notepad@winxp",
        "vapp-notepad" => "vapp-notepad@winxp",
        "win7-notepad" => "win7-notepad@win7",
        "win10-notepad" => "win10-notepad@win10",
        "win11-notepad" => "win11-notepad@win11",

        "wordpad" | "write" | "winxp-wordpad" => {
            if edition_id <= 5 {
                "winxp-wordpad@win2k"
            } else {
                "winxp-wordpad@winxp"
            }
        }
        "vapp-wordpad" => "vapp-wordpad@winxp",

        // Shells, command prompts, PowerShell, file managers
        "cmd" | "command" | "conhost" | "wt" | "terminal" => match edition_id {
            0..=6 => "winxp-cmd@winxp",
            7..=9 => "win7-cmd@win7",
            10 => "win10-cmd@win10",
            _ => "win11-cmd@win11",
        },
        "vapp-cmd" => "vapp-cmd@winxp",
        "winxp-cmd" => "winxp-cmd@winxp",
        "win7-cmd" => "win7-cmd@win7",
        "win10-cmd" => "win10-cmd@win10",
        "win11-cmd" => "win11-cmd@win11",

        "powershell" | "pwsh" | "powershell_ise" | "win11-powershell" => {
            "win11-powershell@win11"
        }

        "explorer" | "vapp-explorer" => "vapp-explorer@winxp",
        "control" | "desk" | "sysdm" | "appwiz" | "ncpa" | "timedate" | "inetcpl" => {
            "vapp-explorer@winxp"
        }
        "progman" | "winfile" => match edition_id {
            0..=2 => "win95-hle-desktop",
            3 => "winme-hle-desktop",
            4 => "winnt4-hle-desktop",
            5 => "win2k-hle-desktop",
            _ => "winxp-hle-desktop",
        },

        // Calculators & paint
        "calc" | "calculator" => {
            if edition_id <= 6 {
                "win2k-calc@winxp"
            } else {
                "win7-calc@win7"
            }
        }
        "win2k-calc" => "win2k-calc@winxp",
        "win7-calc" => "win7-calc@win7",

        "mspaint" | "pbrush" | "paint" | "winxp-mspaint" => "winxp-mspaint@winxp",
        "vapp-mspaint" => "vapp-mspaint@winxp",

        // System utilities & admin tools
        "taskmgr" => {
            if edition_id <= 5 {
                "win2k-taskmgr@winxp"
            } else {
                "vapp-taskmgr@winxp"
            }
        }
        "win2k-taskmgr" => "win2k-taskmgr@winxp",
        "vapp-taskmgr" => "vapp-taskmgr@winxp",

        "regedit" | "regedt32" => {
            if edition_id <= 5 {
                "win2k-regedit@winxp"
            } else {
                "vapp-regedit@winxp"
            }
        }
        "win2k-regedit" => "win2k-regedit@winxp",
        "vapp-regedit" => "vapp-regedit@winxp",

        "charmap" | "winxp-charmap" => "winxp-charmap@winxp",
        "vapp-charmap" => "vapp-charmap@winxp",

        "clipbrd" | "clipbook" | "winxp-clipbrd" => "winxp-clipbrd@winxp",
        "dxdiag" | "winxp-dxdiag" => "winxp-dxdiag@winxp",
        "vapp-dxdiag" => "vapp-dxdiag@winxp",
        "osk" | "winxp-osk" => "winxp-osk@winxp",
        "snippingtool" | "win7-snippingtool" => "win7-snippingtool@win7",
        "winver" | "winxp-winver" => "winxp-winver@winxp",
        "vapp-winver" => "vapp-winver@winxp",
        "hypertrm" | "hyperterminal" | "vapp-hypertrm" => "vapp-hypertrm@win2k",
        "accessories" | "windows-accessories" | "vapp-windows-accessories" => {
            "vapp-windows-accessories@winxp"
        }
        "sidebar" | "windows-sidebar" | "vapp-windows-sidebar" => "vapp-windows-sidebar@win7",
        "photoviewer" | "windows-photo-viewer" | "vapp-windows-photo-viewer" => {
            "vapp-windows-photo-viewer@win7"
        }

        // Media & audio
        "wmplayer" | "mplayer2" | "mediaplayer" | "windows-media-player"
        | "vapp-windows-media-player" => "vapp-windows-media-player@winxp",
        "mplay32" | "winxp-mplay32" => "winxp-mplay32@winxp",
        "sndvol32" | "sndvol" | "winxp-sndvol32" => "winxp-sndvol32@winxp",
        "vapp-sndvol32" => "vapp-sndvol32@winxp",
        "sndrec32" | "soundrecorder" | "vapp-sndrec32" => "vapp-sndrec32@win2k",
        "moviemk" | "movie-maker" | "vapp-movie-maker" => "vapp-movie-maker@winxp",
        "nsplayer" | "netshow" | "vapp-netshow" => "vapp-netshow@win95",

        // Browsers, mail, chat & communications
        "iexplore" | "ie" | "internet-explorer" | "vapp-internet-explorer" => {
            "vapp-internet-explorer@win2k"
        }
        "msimn" | "wab" | "outlook-express" | "vapp-outlook-express" => {
            "vapp-outlook-express@win2k"
        }
        "winmail" | "windows-mail" | "vapp-windows-mail" => "vapp-windows-mail@win7",
        "exchng32" | "windows-messaging" | "vapp-windows-messaging" => {
            "vapp-windows-messaging@win95"
        }
        "msmsgs" | "messenger" | "vapp-messenger" => "vapp-messenger@winme",
        "cchat" | "microsoft-chat" | "vapp-microsoft-chat" => "vapp-microsoft-chat@win98",
        "conf" | "netmeeting" | "vapp-netmeeting" => "vapp-netmeeting@win2k",
        "fpxpress" | "frontpage-express" | "vapp-frontpage-express" => {
            "vapp-frontpage-express@win95"
        }

        // Classic Windows games
        "winmine" | "minesweeper" => {
            if edition_id <= 5 {
                "win2k-winmine@winxp"
            } else {
                "vapp-winmine@winxp"
            }
        }
        "win2k-winmine" => "win2k-winmine@winxp",
        "vapp-winmine" => "vapp-winmine@winxp",

        "freecell" => {
            if edition_id <= 5 {
                "win2k-freecell@winxp"
            } else {
                "vapp-freecell@winxp"
            }
        }
        "win2k-freecell" => "win2k-freecell@winxp",
        "vapp-freecell" => "vapp-freecell@winxp",

        "sol" | "solitaire" => {
            if edition_id <= 5 {
                "win2k-sol@winxp"
            } else {
                "vapp-sol@winxp"
            }
        }
        "win2k-sol" => "win2k-sol@winxp",
        "vapp-sol" => "vapp-sol@winxp",

        "spider" | "winxp-spider" => "winxp-spider@winxp",
        "vapp-spider" => "vapp-spider@winxp",

        "mshearts" | "hearts" | "winxp-mshearts" => "winxp-mshearts@winxp",
        "vapp-mshearts" => "vapp-mshearts@winxp",

        "pinball" | "winxp-pinball" => "winxp-pinball@winxp",
        "vapp-pinball" => "vapp-pinball@winxp",

        "hover" | "vapp-hover" => "vapp-hover@win95",
        "ski32" | "skifree" | "vapp-skifree" => "vapp-skifree@win32-freeware",
        "zclientm" | "msn-gaming-zone" | "vapp-msn-gaming-zone" => "vapp-msn-gaming-zone@winme",

        // Third-party & developer applications
        "devcpp" | "dev-cpp" | "vapp-dev-cpp" => "vapp-dev-cpp@win2k",
        "notepad++" | "notepadpp" | "vapp-notepadpp" => "vapp-notepadpp@win2k",
        "audacity" | "vapp-audacity" => "vapp-audacity@win2k",
        "idafree" | "idag" | "ida" | "ida64" | "vapp-idafree" => "vapp-idafree@win2k",
        "blender" | "vapp-blender" => "vapp-blender@win2k-1.60",
        "cavestory" | "doukutsu" | "vapp-cavestory" => "vapp-cavestory@win2k",
        "cinebench" | "vapp-cinebench" => "vapp-cinebench@win2k-2000",
        "everything" | "vapp-everything" => "vapp-everything@win7",
        "fasm" | "fasmw" | "vapp-fasm" => "vapp-fasm@win95-17332",
        "foxit" | "foxitreader" | "vapp-foxit" => "vapp-foxit@win7",
        "freeciv" | "civclient" | "vapp-freeciv" => "vapp-freeciv@win2k-2.1.11",
        "inkscape" | "vapp-inkscape" => "vapp-inkscape@win2k",
        "jasspa" | "me32" | "vapp-jasspa" => "vapp-jasspa@win2k",
        "lynx" | "vapp-lynx" => "vapp-lynx@win2k",
        "madonion" | "3dmark" | "3dmark2000" | "vapp-madonion" => "vapp-madonion@win2k",
        "milkytracker" | "vapp-milkytracker" => "vapp-milkytracker@win2k",
        "nethack" | "nethackw" | "vapp-nethack" => "vapp-nethack@win2k",
        "java" | "javaw" | "oracle-java" | "vapp-oracle-java" => "vapp-oracle-java@win7",
        "pce" | "pce-ibmpc" | "vapp-pce" => "vapp-pce@win2k",
        "picoxt" | "vapp-picoxt" => "vapp-picoxt@win2k",
        "realplay" | "realplayer" | "vapp-real" => "vapp-real@win95",
        "superpi" | "super_pi" | "vapp-superpi" => "vapp-superpi@win95",
        "vfp" | "foxpro" | "vapp-vfp" => "vapp-vfp@winnt351",
        "winamp" | "vapp-winamp" => "vapp-winamp@win2k",
        "winrar" | "rar" | "vapp-winrar" => "vapp-winrar@win7",
        "winzip" | "winzip32" | "vapp-winzip" => "vapp-winzip@win2k",
        "xaos" | "vapp-xaos" => "vapp-xaos@win2k-3.1",
        "atomicftp" | "vapp-atomicftp" => "vapp-atomicftp@win2k",
        "atomicweb" | "vapp-atomicweb" => "vapp-atomicweb@win2k",
        "hpsw" | "vapp-hpsw" => "vapp-hpsw@win2k",
        "websvr" | "vapp-websvr" => "vapp-websvr@winme",
        "plus" | "vapp-plus" => "vapp-plus@winme",
        "online-services" | "vapp-online-services" => "vapp-online-services@winme",

        _ => return None,
    };

    Some(bundle)
}

fn push_json_string(out: &mut String, s: &str) {
    out.push('"');
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{08}' => out.push_str("\\b"),
            '\u{0C}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

#[cfg(test)]
mod tests {
    use super::*;
    use alloc::vec;

    const BUNDLE_INDEX_JSON: &str = include_str!("../../../../public/app-bundles/index.json");

    fn assert_bundle_exists_in_index(key: &str) {
        let needle = alloc::format!("\"{key}\":{{");
        assert!(
            BUNDLE_INDEX_JSON.contains(&needle),
            "bundle key `{key}` is missing from public/app-bundles/index.json"
        );
    }

    #[test]
    fn default_mode_is_real_exe_primary() {
        assert_eq!(
            ExeReplacementMode::default(),
            ExeReplacementMode::RealExePrimary
        );
        let state = ExeCoExecWindowState::new("notepad.exe", 6);
        assert_eq!(state.mode, ExeReplacementMode::RealExePrimary);
        assert_eq!(state.active_renderer(), ActiveExeRenderer::NativePortShadow);
        assert_eq!(state.vab_bundle_id.as_deref(), Some("vapp-notepad@winxp"));

        let default_state = ExeCoExecWindowState::default();
        assert_eq!(default_state.mode, ExeReplacementMode::RealExePrimary);
    }

    #[test]
    fn all_known_vab_bundle_keys_exist_in_index_json() {
        for &key in ALL_VAB_BUNDLE_KEYS {
            assert_bundle_exists_in_index(key);
            assert_eq!(resolve_vab_bundle_for_exe(key, 6), Some(key));
        }
    }

    #[test]
    fn inbox_and_third_party_exes_map_to_real_vab_bundles() {
        let exes = [
            "notepad.exe",
            "calc.exe",
            "mspaint.exe",
            "taskmgr.exe",
            "explorer.exe",
            "wordpad.exe",
            "regedit.exe",
            "cmd.exe",
            "powershell.exe",
            "control.exe",
            "charmap.exe",
            "clipbrd.exe",
            "osk.exe",
            "snippingtool.exe",
            "winver.exe",
            "winmine.exe",
            "freecell.exe",
            "sol.exe",
            "spider.exe",
            "mshearts.exe",
            "pinball.exe",
            "hover.exe",
            "skifree.exe",
            "devcpp.exe",
            "notepad++.exe",
            "audacity.exe",
            "idafree.exe",
            "iexplore.exe",
            "wmplayer.exe",
            "sndvol32.exe",
            "sndrec32.exe",
            "mplay32.exe",
            "dxdiag.exe",
            "hypertrm.exe",
            "winfile.exe",
            "progman.exe",
            "blender.exe",
            "cavestory.exe",
            "cinebench.exe",
            "everything.exe",
            "fasm.exe",
            "foxit.exe",
            "freeciv.exe",
            "inkscape.exe",
            "jasspa.exe",
            "lynx.exe",
            "madonion.exe",
            "milkytracker.exe",
            "nethack.exe",
            "javaw.exe",
            "pce.exe",
            "picoxt.exe",
            "realplay.exe",
            "superpi.exe",
            "vfp.exe",
            "winamp.exe",
            "winrar.exe",
            "winzip.exe",
            "xaos.exe",
            "atomicftp.exe",
            "atomicweb.exe",
            "hpsw.exe",
            "websvr.exe",
            "C:\\WINDOWS\\system32\\NOTEPAD.EXE",
            "/usr/bin/notepad++.exe",
        ];

        for edition in [0u32, 1, 3, 4, 5, 6, 8, 10, 11] {
            for exe in exes {
                let resolved = resolve_vab_bundle_for_exe(exe, edition).unwrap_or_else(|| {
                    panic!("expected real .vab bundle for `{exe}` on edition {edition}")
                });
                assert_bundle_exists_in_index(resolved);
            }
        }

        // Verify edition-specific picks for flagship inbox apps.
        assert_eq!(
            resolve_vab_bundle_for_exe("notepad.exe", 5),
            Some("win2k-notepad@winxp")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("notepad.exe", 6),
            Some("vapp-notepad@winxp")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("notepad.exe", 8),
            Some("win7-notepad@win7")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("notepad.exe", 10),
            Some("win10-notepad@win10")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("notepad.exe", 11),
            Some("win11-notepad@win11")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("calc.exe", 6),
            Some("win2k-calc@winxp")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("calc.exe", 8),
            Some("win7-calc@win7")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("cmd.exe", 11),
            Some("win11-cmd@win11")
        );
        assert_eq!(
            resolve_vab_bundle_for_exe("powershell.exe", 11),
            Some("win11-powershell@win11")
        );
        assert_eq!(resolve_vab_bundle_for_exe("", 6), None);
        assert_eq!(resolve_vab_bundle_for_exe("nonexistent_xyz.exe", 6), None);
    }

    #[test]
    fn surface_upload_switches_renderer_while_native_port_ticks_in_lockstep() {
        let mut state = ExeCoExecWindowState::new("mspaint.exe", 6);
        assert_eq!(state.active_renderer(), ActiveExeRenderer::NativePortShadow);

        // Native port ticks immediately on frame 0 while real .exe warms up.
        state.record_native_port_tick();
        state.record_native_port_tick();
        assert_eq!(state.native_port_ticks, 2);

        // If recomp instance attaches before VAB surface arrives, renderer switches to RealExeRecomp.
        state.has_recomp_instance = true;
        assert_eq!(state.active_renderer(), ActiveExeRenderer::RealExeRecomp);
        state.record_exe_frame();
        assert_eq!(state.exe_frames_rendered, 1);

        // Reject invalid surface sizes without mutating state.
        assert!(!state.set_exe_surface(&[0u8; 12], 2, 2));
        assert!(!state.set_exe_surface(&[], 0, 2));
        assert_eq!(state.active_renderer(), ActiveExeRenderer::RealExeRecomp);

        // Valid 2x2 RGBA surface upload switches active renderer to RealExeVabSurface.
        let rgba = vec![0xFFu8; 2 * 2 * 4];
        assert!(state.set_exe_surface(&rgba, 2, 2));
        assert_eq!(state.active_renderer(), ActiveExeRenderer::RealExeVabSurface);
        assert_eq!(state.exe_surface_w, 2);
        assert_eq!(state.exe_surface_h, 2);
        assert_eq!(state.exe_surface_rev, 1);
        assert_eq!(state.exe_frames_rendered, 2);

        // Native port continues ticking in lockstep while real .exe surface is active.
        state.record_native_port_tick();
        assert_eq!(state.native_port_ticks, 3);
        assert_eq!(state.active_renderer(), ActiveExeRenderer::RealExeVabSurface);

        // Telemetry reflects lockstep counters and active renderer.
        let telem = state.telemetry();
        assert_eq!(telem.active_renderer, ActiveExeRenderer::RealExeVabSurface);
        assert_eq!(telem.native_port_ticks, 3);
        assert_eq!(telem.exe_frames_rendered, 2);
        assert!(telem.has_live_exe_surface);
        let json = state.telemetry_json();
        assert!(json.contains("\"mode\":\"real_exe_primary\""));
        assert!(json.contains("\"active_renderer\":\"real_exe_vab_surface\""));
        assert!(json.contains("\"vab_bundle_id\":\"winxp-mspaint@winxp\""));
        assert!(json.contains("\"native_port_ticks\":3"));

        // Explicit opt-out forces NativePortShadow even with live surface.
        state.mode = ExeReplacementMode::NativePortShadowOnly;
        assert_eq!(state.active_renderer(), ActiveExeRenderer::NativePortShadow);

        // Clearing surface falls back to RealExeRecomp when mode returns to RealExePrimary.
        state.mode = ExeReplacementMode::RealExePrimary;
        state.clear_exe_surface();
        assert_eq!(state.active_renderer(), ActiveExeRenderer::RealExeRecomp);
        assert_eq!(state.exe_surface_rev, 2);
    }

    #[test]
    fn event_queue_drain_json_serializes_all_event_variants() {
        let mut q = ExeCoExecEventQueue::new();
        assert_eq!(q.drain_json(), "[]");

        q.push(ExeCoExecEvent::Open {
            win_id: 7,
            exe: String::from("notepad++.exe"),
            bundle_id: String::from("vapp-notepadpp@win2k"),
            edition: 6,
            w: 800,
            h: 600,
        });
        q.push(ExeCoExecEvent::Resize {
            win_id: 7,
            w: 1024,
            h: 768,
        });
        q.push(ExeCoExecEvent::Pointer {
            win_id: 7,
            x: 120,
            y: -4,
            buttons: 1,
        });
        q.push(ExeCoExecEvent::Key {
            win_id: 7,
            scancode: 0x1E,
            ch: Some('a'),
            down: true,
        });
        q.push(ExeCoExecEvent::Key {
            win_id: 7,
            scancode: 0x1C,
            ch: Some('\n'),
            down: true,
        });
        q.push(ExeCoExecEvent::Key {
            win_id: 7,
            scancode: 0x2A,
            ch: None,
            down: false,
        });
        q.push(ExeCoExecEvent::Close { win_id: 7 });

        assert_eq!(q.len(), 7);
        let json = q.drain_json();
        assert!(q.is_empty());

        let expected = concat!(
            "[",
            "{\"type\":\"open\",\"win_id\":7,\"exe\":\"notepad++.exe\",\"bundle_id\":\"vapp-notepadpp@win2k\",\"edition\":6,\"w\":800,\"h\":600},",
            "{\"type\":\"resize\",\"win_id\":7,\"w\":1024,\"h\":768},",
            "{\"type\":\"pointer\",\"win_id\":7,\"x\":120,\"y\":-4,\"buttons\":1},",
            "{\"type\":\"key\",\"win_id\":7,\"scancode\":30,\"ch\":\"a\",\"down\":true},",
            "{\"type\":\"key\",\"win_id\":7,\"scancode\":28,\"ch\":\"\\n\",\"down\":true},",
            "{\"type\":\"key\",\"win_id\":7,\"scancode\":42,\"ch\":null,\"down\":false},",
            "{\"type\":\"close\",\"win_id\":7}",
            "]"
        );
        assert_eq!(json, expected);
        assert_eq!(q.drain_json(), "[]");
    }

    #[test]
    fn event_queue_evicts_oldest_at_capacity() {
        let mut q = ExeCoExecEventQueue::with_max_len(2);
        q.push(ExeCoExecEvent::Close { win_id: 1 });
        q.push(ExeCoExecEvent::Close { win_id: 2 });
        q.push(ExeCoExecEvent::Close { win_id: 3 });
        assert_eq!(q.len(), 2);
        assert_eq!(
            q.drain_json(),
            "[{\"type\":\"close\",\"win_id\":2},{\"type\":\"close\",\"win_id\":3}]"
        );
    }
}
