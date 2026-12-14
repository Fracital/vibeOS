#![forbid(unsafe_code)]

//! UI-state visual output cache and loud runtime irregularity guard for vibeDOS.
//!
//! Caches rendered RGBA frames keyed by deterministic UI state (app, Windows
//! edition, viewport dimensions, open menu path, and content state hash) and
//! detects runtime irregularities loudly instead of letting them fail silently.

use std::fmt;

const FNV1A_64_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV1A_64_PRIME: u64 = 0x0000_0100_0000_01b3;

pub const EDITION_WIN31: u32 = 0x0310;
pub const EDITION_WIN95: u32 = 0x0400;
pub const EDITION_WIN98: u32 = 0x0410;
pub const EDITION_WINME: u32 = 0x0490;
pub const EDITION_WIN2000: u32 = 0x0500;
pub const EDITION_WINXP: u32 = 0x0501;
pub const EDITION_WINVISTA: u32 = 0x0600;
pub const EDITION_WIN7: u32 = 0x0601;
pub const EDITION_WIN8: u32 = 0x0602;
pub const EDITION_WIN10: u32 = 0x0a00;
pub const EDITION_WIN11: u32 = 0x0b00;

pub fn is_win10_edition(edition_id: u32) -> bool {
    edition_id == EDITION_WIN10 || edition_id == 10
}

pub fn is_win11_edition(edition_id: u32) -> bool {
    edition_id == EDITION_WIN11 || edition_id == 11
}

pub fn is_modern_windows_edition(edition_id: u32) -> bool {
    is_win10_edition(edition_id) || is_win11_edition(edition_id)
}

/// Deterministic 64-bit FNV-1a hash over raw bytes.
pub fn fnv1a_64_bytes(bytes: &[u8]) -> u64 {
    let mut hash = FNV1A_64_OFFSET_BASIS;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(FNV1A_64_PRIME);
    }
    hash
}

fn fnv1a_feed(hash: &mut u64, bytes: &[u8]) {
    for &b in bytes {
        *hash ^= u64::from(b);
        *hash = hash.wrapping_mul(FNV1A_64_PRIME);
    }
}

/// Deterministic FNV-1a hash over all fields of a UI state key.
pub fn hash_ui_state(
    app_id: &str,
    edition_id: u32,
    width: u32,
    height: u32,
    open_menu_path: &[u32],
    state_hash: u64,
) -> u64 {
    let mut hash = FNV1A_64_OFFSET_BASIS;
    fnv1a_feed(&mut hash, &(app_id.len() as u64).to_le_bytes());
    fnv1a_feed(&mut hash, app_id.as_bytes());
    fnv1a_feed(&mut hash, &[0xff]);
    fnv1a_feed(&mut hash, &edition_id.to_le_bytes());
    fnv1a_feed(&mut hash, &width.to_le_bytes());
    fnv1a_feed(&mut hash, &height.to_le_bytes());
    fnv1a_feed(&mut hash, &(open_menu_path.len() as u64).to_le_bytes());
    for &menu_id in open_menu_path {
        fnv1a_feed(&mut hash, &menu_id.to_le_bytes());
    }
    fnv1a_feed(&mut hash, &[0xfe]);
    fnv1a_feed(&mut hash, &state_hash.to_le_bytes());
    hash
}

/// Key uniquely identifying a rendered UI state for visual output caching.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct UiStateKey {
    pub app_id: String,
    pub edition_id: u32,
    pub width: u32,
    pub height: u32,
    pub open_menu_path: Vec<u32>,
    pub state_hash: u64,
}

impl UiStateKey {
    pub fn new(
        app_id: impl Into<String>,
        edition_id: u32,
        width: u32,
        height: u32,
        open_menu_path: Vec<u32>,
        state_hash: u64,
    ) -> Self {
        Self {
            app_id: app_id.into(),
            edition_id,
            width,
            height,
            open_menu_path,
            state_hash,
        }
    }

    /// Deterministic FNV-1a fingerprint of this UI state key.
    pub fn fingerprint(&self) -> u64 {
        hash_ui_state(
            &self.app_id,
            self.edition_id,
            self.width,
            self.height,
            &self.open_menu_path,
            self.state_hash,
        )
    }

    pub fn with_menu_path(&self, open_menu_path: Vec<u32>) -> Self {
        Self {
            app_id: self.app_id.clone(),
            edition_id: self.edition_id,
            width: self.width,
            height: self.height,
            open_menu_path,
            state_hash: self.state_hash,
        }
    }

    pub fn with_state_hash(&self, state_hash: u64) -> Self {
        Self {
            app_id: self.app_id.clone(),
            edition_id: self.edition_id,
            width: self.width,
            height: self.height,
            open_menu_path: self.open_menu_path.clone(),
            state_hash,
        }
    }
}

/// Counters and residency summary for `VisualOutputCache`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct VisualCacheStats {
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
    pub invalidations: u64,
    pub entries: usize,
    pub total_bytes: usize,
}

/// Bounded LRU cache mapping `UiStateKey` to rendered RGBA pixel bytes and frame hash.
///
/// Entries are ordered from least-recently used (index 0) to most-recently used (last).
#[derive(Clone, Debug)]
pub struct VisualOutputCache {
    capacity: usize,
    entries: Vec<(UiStateKey, Vec<u8>, u64)>,
    hits: u64,
    misses: u64,
    evictions: u64,
    invalidations: u64,
}

impl VisualOutputCache {
    pub fn new(capacity: usize) -> Self {
        Self {
            capacity,
            entries: Vec::with_capacity(capacity.min(256)),
            hits: 0,
            misses: 0,
            evictions: 0,
            invalidations: 0,
        }
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn hits(&self) -> u64 {
        self.hits
    }

    pub fn misses(&self) -> u64 {
        self.misses
    }

    pub fn evictions(&self) -> u64 {
        self.evictions
    }

    pub fn invalidations(&self) -> u64 {
        self.invalidations
    }

    pub fn stats(&self) -> VisualCacheStats {
        let total_bytes = self.entries.iter().map(|(_, buf, _)| buf.len()).sum();
        VisualCacheStats {
            hits: self.hits,
            misses: self.misses,
            evictions: self.evictions,
            invalidations: self.invalidations,
            entries: self.entries.len(),
            total_bytes,
        }
    }

    /// Look up a cached frame without mutating LRU order or counters.
    pub fn peek(&self, key: &UiStateKey) -> Option<(&[u8], u64)> {
        self.entries
            .iter()
            .find(|(k, _, _)| k == key)
            .map(|(_, pixels, frame_hash)| (pixels.as_slice(), *frame_hash))
    }

    /// Look up a cached frame, promoting it to most-recently used on hit.
    pub fn get(&mut self, key: &UiStateKey) -> Option<(&[u8], u64)> {
        if let Some(pos) = self.entries.iter().position(|(k, _, _)| k == key) {
            self.hits += 1;
            let entry = self.entries.remove(pos);
            self.entries.push(entry);
            let (_, pixels, frame_hash) = self.entries.last().expect("just pushed");
            Some((pixels.as_slice(), *frame_hash))
        } else {
            self.misses += 1;
            None
        }
    }

    /// Insert a frame with a precomputed `frame_hash`, evicting the LRU entry when full.
    pub fn insert(&mut self, key: UiStateKey, pixels: Vec<u8>, frame_hash: u64) {
        if let Some(pos) = self.entries.iter().position(|(k, _, _)| k == &key) {
            self.entries.remove(pos);
            self.entries.push((key, pixels, frame_hash));
            return;
        }
        if self.capacity == 0 {
            self.evictions += 1;
            return;
        }
        if self.entries.len() >= self.capacity {
            self.entries.remove(0);
            self.evictions += 1;
        }
        self.entries.push((key, pixels, frame_hash));
    }

    /// Compute the deterministic FNV-1a frame hash for `pixels` and insert into the cache.
    pub fn insert_frame(&mut self, key: UiStateKey, pixels: Vec<u8>) -> u64 {
        let frame_hash = fnv1a_64_bytes(&pixels);
        self.insert(key, pixels, frame_hash);
        frame_hash
    }

    /// Return cached pixels on hit, or invoke `render`, store the result, and return it.
    ///
    /// Returns `(pixels, frame_hash, was_hit)`.
    pub fn get_or_render<F>(&mut self, key: UiStateKey, render: F) -> (&[u8], u64, bool)
    where
        F: FnOnce() -> Vec<u8>,
    {
        if let Some(pos) = self.entries.iter().position(|(k, _, _)| k == &key) {
            self.hits += 1;
            let entry = self.entries.remove(pos);
            self.entries.push(entry);
            let (_, pixels, frame_hash) = self.entries.last().expect("just pushed");
            return (pixels.as_slice(), *frame_hash, true);
        }
        self.misses += 1;
        let pixels = render();
        let frame_hash = fnv1a_64_bytes(&pixels);
        self.insert(key, pixels, frame_hash);
        if let Some((_, stored, hash)) = self.entries.last() {
            (stored.as_slice(), *hash, false)
        } else {
            (&[], frame_hash, false)
        }
    }

    /// Invalidate all cached frames belonging to `app_id`.
    pub fn invalidate_app(&mut self, app_id: &str) -> usize {
        let before = self.entries.len();
        self.entries.retain(|(k, _, _)| k.app_id != app_id);
        let removed = before - self.entries.len();
        self.invalidations += removed as u64;
        removed
    }

    /// Invalidate all cached frames for a specific Windows edition.
    pub fn invalidate_edition(&mut self, edition_id: u32) -> usize {
        let before = self.entries.len();
        self.entries.retain(|(k, _, _)| k.edition_id != edition_id);
        let removed = before - self.entries.len();
        self.invalidations += removed as u64;
        removed
    }

    /// Invalidate all cached frames for `app_id` whose open menu path starts with `menu_prefix`.
    pub fn invalidate_menu_prefix(&mut self, app_id: &str, menu_prefix: &[u32]) -> usize {
        let before = self.entries.len();
        self.entries.retain(|(k, _, _)| {
            !(k.app_id == app_id && k.open_menu_path.starts_with(menu_prefix))
        });
        let removed = before - self.entries.len();
        self.invalidations += removed as u64;
        removed
    }

    /// Remove all cached entries and record them as invalidations.
    pub fn clear(&mut self) {
        let removed = self.entries.len();
        self.entries.clear();
        self.invalidations += removed as u64;
    }
}

/// Specific runtime irregularity detected during vibeDOS execution or rendering.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RuntimeIrregularity {
    WrongWin32ApiOrder {
        app: String,
        expected: String,
        actual: String,
    },
    WrongHwndOrder {
        app: String,
        index: usize,
        expected_ctrl_id: u32,
        actual_ctrl_id: u32,
    },
    WrongDrawCall {
        app: String,
        detail: String,
    },
    WrongFontRendering {
        app: String,
        edition_id: u32,
        detail: String,
    },
    FakeAppFallback {
        requested_app: String,
        fallback_app: String,
    },
    MenuRenderIrregularity {
        app: String,
        menu_id: u32,
        detail: String,
    },
    EraUiIrregularity {
        edition_id: u32,
        component: String,
        detail: String,
    },
}

impl RuntimeIrregularity {
    pub fn kind_name(&self) -> &'static str {
        match self {
            Self::WrongWin32ApiOrder { .. } => "WrongWin32ApiOrder",
            Self::WrongHwndOrder { .. } => "WrongHwndOrder",
            Self::WrongDrawCall { .. } => "WrongDrawCall",
            Self::WrongFontRendering { .. } => "WrongFontRendering",
            Self::FakeAppFallback { .. } => "FakeAppFallback",
            Self::MenuRenderIrregularity { .. } => "MenuRenderIrregularity",
            Self::EraUiIrregularity { .. } => "EraUiIrregularity",
        }
    }

    pub fn format_loud(&self) -> String {
        format!("[VIBEOS-RUNTIME-IRREGULARITY] {self}")
    }
}

impl fmt::Display for RuntimeIrregularity {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::WrongWin32ApiOrder {
                app,
                expected,
                actual,
            } => write!(
                f,
                "WrongWin32ApiOrder(app={app}): expected Win32 API '{expected}', got '{actual}'"
            ),
            Self::WrongHwndOrder {
                app,
                index,
                expected_ctrl_id,
                actual_ctrl_id,
            } => write!(
                f,
                "WrongHwndOrder(app={app}, index={index}): expected control id {expected_ctrl_id}, got {actual_ctrl_id}"
            ),
            Self::WrongDrawCall { app, detail } => {
                write!(f, "WrongDrawCall(app={app}): {detail}")
            }
            Self::WrongFontRendering {
                app,
                edition_id,
                detail,
            } => write!(
                f,
                "WrongFontRendering(app={app}, edition_id={edition_id}): {detail}"
            ),
            Self::FakeAppFallback {
                requested_app,
                fallback_app,
            } => write!(
                f,
                "FakeAppFallback: requested app '{requested_app}' illegally fell back to '{fallback_app}'"
            ),
            Self::MenuRenderIrregularity {
                app,
                menu_id,
                detail,
            } => write!(
                f,
                "MenuRenderIrregularity(app={app}, menu_id={menu_id}): {detail}"
            ),
            Self::EraUiIrregularity {
                edition_id,
                component,
                detail,
            } => write!(
                f,
                "EraUiIrregularity(edition_id=0x{edition_id:04x}, component={component}): {detail}"
            ),
        }
    }
}

/// Snapshot of era-sensitive shell and app UI state checked by `check_era_ui_rules`.
#[derive(Clone, Debug)]
pub struct EraUiObservation {
    pub edition_id: u32,
    pub app: String,
    pub desktop_shortcuts: Vec<String>,
    pub classic_menubar_items: Vec<String>,
    pub taskbar_icons_bilinear_premultiplied: bool,
    pub taskbar_icon_dark_alpha_halo: bool,
}

impl Default for EraUiObservation {
    fn default() -> Self {
        Self {
            edition_id: EDITION_WIN11,
            app: String::new(),
            desktop_shortcuts: Vec::new(),
            classic_menubar_items: Vec::new(),
            taskbar_icons_bilinear_premultiplied: true,
            taskbar_icon_dark_alpha_halo: false,
        }
    }
}

impl std::error::Error for RuntimeIrregularity {}

fn parse_strict_env() -> bool {
    std::env::var("VIBEOS_STRICT_RUNTIME")
        .map(|v| {
            let trimmed = v.trim();
            trimmed == "1" || trimmed.eq_ignore_ascii_case("true")
        })
        .unwrap_or(false)
}

fn normalize_app_token(raw: &str) -> String {
    raw.trim()
        .trim_matches('"')
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase()
}

fn is_notepad_fallback(resolved_norm: &str) -> bool {
    matches!(
        resolved_norm,
        "notepad" | "notepad.exe" | "wasmappkind::notepad" | "untitled - notepad"
    )
}

fn is_systeminfo_fallback(resolved_norm: &str) -> bool {
    matches!(
        resolved_norm,
        "systeminfo"
            | "msinfo32"
            | "msinfo32.exe"
            | "wasmappkind::systeminfo"
            | "system information"
    )
}

fn is_placeholder_fallback(resolved_norm: &str) -> bool {
    matches!(resolved_norm, "stub" | "fake" | "placeholder" | "fallback")
}

/// Loud runtime irregularity detector and collector for vibeDOS apps and menus.
#[derive(Clone, Debug)]
pub struct RuntimeIrregularityGuard {
    pub strict_mode: bool,
    irregularities: Vec<RuntimeIrregularity>,
    emit_stderr: bool,
}

impl Default for RuntimeIrregularityGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl RuntimeIrregularityGuard {
    /// Construct a guard whose `strict_mode` is read from `VIBEOS_STRICT_RUNTIME=1`.
    pub fn new() -> Self {
        Self {
            strict_mode: parse_strict_env(),
            irregularities: Vec::new(),
            emit_stderr: true,
        }
    }

    /// Construct a guard with an explicit `strict_mode` flag.
    pub fn with_strict_mode(strict_mode: bool) -> Self {
        Self {
            strict_mode,
            irregularities: Vec::new(),
            emit_stderr: true,
        }
    }

    /// Control whether diagnostics are immediately printed to stderr when recorded.
    pub fn with_stderr_logging(mut self, enabled: bool) -> Self {
        self.emit_stderr = enabled;
        self
    }

    pub fn irregularities(&self) -> &[RuntimeIrregularity] {
        &self.irregularities
    }

    pub fn is_clean(&self) -> bool {
        self.irregularities.is_empty()
    }

    pub fn clear(&mut self) {
        self.irregularities.clear();
    }

    fn record(&mut self, irregularity: RuntimeIrregularity) -> Result<(), RuntimeIrregularity> {
        if self.emit_stderr {
            eprintln!("{}", irregularity.format_loud());
        }
        self.irregularities.push(irregularity.clone());
        Err(irregularity)
    }

    /// Verify that Win32 API calls occurred in the exact expected lifecycle order.
    pub fn check_win32_call_order(
        &mut self,
        app: &str,
        expected: &[&str],
        actual: &[&str],
    ) -> Result<(), RuntimeIrregularity> {
        let max_len = expected.len().max(actual.len());
        for i in 0..max_len {
            let exp = expected.get(i).copied().unwrap_or("<end-of-sequence>");
            let act = actual.get(i).copied().unwrap_or("<missing-call>");
            if exp != act {
                return self.record(RuntimeIrregularity::WrongWin32ApiOrder {
                    app: app.to_string(),
                    expected: format!("{exp} (at step {i})"),
                    actual: format!("{act} (at step {i})"),
                });
            }
        }
        Ok(())
    }

    /// Verify that child HWND control IDs match the expected dialog/window creation order.
    pub fn check_hwnd_order(
        &mut self,
        app: &str,
        expected_ctrl_ids: &[u32],
        actual_ctrl_ids: &[u32],
    ) -> Result<(), RuntimeIrregularity> {
        let max_len = expected_ctrl_ids.len().max(actual_ctrl_ids.len());
        for i in 0..max_len {
            let exp = expected_ctrl_ids.get(i).copied().unwrap_or(0);
            let act = actual_ctrl_ids.get(i).copied().unwrap_or(0);
            if exp != act {
                return self.record(RuntimeIrregularity::WrongHwndOrder {
                    app: app.to_string(),
                    index: i,
                    expected_ctrl_id: exp,
                    actual_ctrl_id: act,
                });
            }
        }
        Ok(())
    }

    /// Validate a GDI/DWM draw call's operation name, dimensions, and surface intersection.
    #[allow(clippy::too_many_arguments)]
    pub fn check_draw_call(
        &mut self,
        app: &str,
        draw_op: &str,
        x: i32,
        y: i32,
        w: i32,
        h: i32,
        surface_w: u32,
        surface_h: u32,
    ) -> Result<(), RuntimeIrregularity> {
        if draw_op.trim().is_empty() {
            return self.record(RuntimeIrregularity::WrongDrawCall {
                app: app.to_string(),
                detail: "empty draw operation name".to_string(),
            });
        }
        if surface_w == 0 || surface_h == 0 {
            return self.record(RuntimeIrregularity::WrongDrawCall {
                app: app.to_string(),
                detail: format!(
                    "draw op '{draw_op}' targeted zero-sized surface ({surface_w}x{surface_h})"
                ),
            });
        }
        if w <= 0 || h <= 0 {
            return self.record(RuntimeIrregularity::WrongDrawCall {
                app: app.to_string(),
                detail: format!(
                    "draw op '{draw_op}' has non-positive dimensions ({w}x{h}) at ({x}, {y})"
                ),
            });
        }
        let right = i64::from(x) + i64::from(w);
        let bottom = i64::from(y) + i64::from(h);
        if right <= 0 || bottom <= 0 || i64::from(x) >= i64::from(surface_w) || i64::from(y) >= i64::from(surface_h) {
            return self.record(RuntimeIrregularity::WrongDrawCall {
                app: app.to_string(),
                detail: format!(
                    "draw op '{draw_op}' rect ({x}, {y}, {w}x{h}) falls completely outside surface ({surface_w}x{surface_h})"
                ),
            });
        }
        Ok(())
    }

    /// Validate edition-specific font rendering parameters and non-empty glyph coverage.
    #[allow(clippy::too_many_arguments)]
    pub fn check_font_rendering(
        &mut self,
        app: &str,
        edition_id: u32,
        font_name: &str,
        point_size: i32,
        expected_dpi: u32,
        actual_dpi: u32,
        glyph_pixels_drawn: usize,
    ) -> Result<(), RuntimeIrregularity> {
        if font_name.trim().is_empty() {
            return self.record(RuntimeIrregularity::WrongFontRendering {
                app: app.to_string(),
                edition_id,
                detail: "empty font family name".to_string(),
            });
        }
        if point_size <= 0 || point_size > 256 {
            return self.record(RuntimeIrregularity::WrongFontRendering {
                app: app.to_string(),
                edition_id,
                detail: format!("invalid point size {point_size} for font '{font_name}'"),
            });
        }
        if expected_dpi == 0 || actual_dpi != expected_dpi {
            return self.record(RuntimeIrregularity::WrongFontRendering {
                app: app.to_string(),
                edition_id,
                detail: format!(
                    "DPI mismatch for font '{font_name}': expected {expected_dpi}, got {actual_dpi}"
                ),
            });
        }
        if glyph_pixels_drawn == 0 {
            return self.record(RuntimeIrregularity::WrongFontRendering {
                app: app.to_string(),
                edition_id,
                detail: format!(
                    "font '{font_name}' at {point_size}pt rendered 0 glyph pixels"
                ),
            });
        }
        Ok(())
    }

    /// Ensure launching `requested_app` never silently falls back to Notepad, SystemInfo, or a stub.
    pub fn check_no_fake_fallback(
        &mut self,
        requested_app: &str,
        resolved_app: &str,
    ) -> Result<(), RuntimeIrregularity> {
        let req_norm = normalize_app_token(requested_app);
        let res_norm = normalize_app_token(resolved_app);

        if is_placeholder_fallback(&res_norm) {
            return self.record(RuntimeIrregularity::FakeAppFallback {
                requested_app: requested_app.to_string(),
                fallback_app: resolved_app.to_string(),
            });
        }

        let req_is_notepad = matches!(req_norm.as_str(), "notepad" | "notepad.exe");
        if is_notepad_fallback(&res_norm) && !req_is_notepad {
            return self.record(RuntimeIrregularity::FakeAppFallback {
                requested_app: requested_app.to_string(),
                fallback_app: resolved_app.to_string(),
            });
        }

        let req_is_sysinfo = matches!(req_norm.as_str(), "systeminfo" | "msinfo32" | "msinfo32.exe");
        if is_systeminfo_fallback(&res_norm) && !req_is_sysinfo {
            return self.record(RuntimeIrregularity::FakeAppFallback {
                requested_app: requested_app.to_string(),
                fallback_app: resolved_app.to_string(),
            });
        }

        Ok(())
    }

    /// Validate that a popup or dropdown menu has items, positive size, fits in the viewport,
    /// and does not overlap the bottom taskbar strip of height `taskbar_height`.
    #[allow(clippy::too_many_arguments)]
    pub fn check_menu_render_bounds(
        &mut self,
        app: &str,
        menu_id: u32,
        menu_x: i32,
        menu_y: i32,
        menu_w: i32,
        menu_h: i32,
        viewport_w: u32,
        viewport_h: u32,
        taskbar_height: u32,
        item_count: usize,
    ) -> Result<(), RuntimeIrregularity> {
        if item_count == 0 {
            return self.record(RuntimeIrregularity::MenuRenderIrregularity {
                app: app.to_string(),
                menu_id,
                detail: "menu has 0 visible items".to_string(),
            });
        }
        if menu_w <= 0 || menu_h <= 0 {
            return self.record(RuntimeIrregularity::MenuRenderIrregularity {
                app: app.to_string(),
                menu_id,
                detail: format!("menu has non-positive size ({menu_w}x{menu_h})"),
            });
        }
        let right = i64::from(menu_x) + i64::from(menu_w);
        let bottom = i64::from(menu_y) + i64::from(menu_h);
        if menu_x < 0
            || menu_y < 0
            || right > i64::from(viewport_w)
            || bottom > i64::from(viewport_h)
        {
            return self.record(RuntimeIrregularity::MenuRenderIrregularity {
                app: app.to_string(),
                menu_id,
                detail: format!(
                    "menu rect ({menu_x}, {menu_y}, {menu_w}x{menu_h}) exceeds viewport ({viewport_w}x{viewport_h})"
                ),
            });
        }
        let work_area_bottom = i64::from(viewport_h).saturating_sub(i64::from(taskbar_height));
        if taskbar_height > 0 && bottom > work_area_bottom {
            return self.record(RuntimeIrregularity::MenuRenderIrregularity {
                app: app.to_string(),
                menu_id,
                detail: format!(
                    "menu bottom ({bottom}) overlaps taskbar (work area bottom {work_area_bottom}, taskbar_height={taskbar_height})"
                ),
            });
        }
        Ok(())
    }

    /// Check era-specific UI invariants for desktop shortcuts, Win11 WinUI 3 Task Manager chrome,
    /// and taskbar icon resampling quality.
    pub fn check_era_ui_rules(
        &mut self,
        obs: &EraUiObservation,
    ) -> Result<(), RuntimeIrregularity> {
        let mut first_err: Option<RuntimeIrregularity> = None;
        let mut push_err = |guard: &mut Self, err: RuntimeIrregularity| {
            let _ = guard.record(err.clone());
            if first_err.is_none() {
                first_err = Some(err);
            }
        };

        if is_modern_windows_edition(obs.edition_id) {
            for shortcut in &obs.desktop_shortcuts {
                let norm = shortcut.trim().to_ascii_lowercase();
                if matches!(
                    norm.as_str(),
                    "task manager"
                        | "taskmgr"
                        | "taskmgr.exe"
                        | "registry editor"
                        | "regedit"
                        | "regedit.exe"
                        | "system information"
                        | "msinfo32"
                        | "msinfo32.exe"
                        | "command prompt"
                        | "cmd.exe"
                ) {
                    push_err(
                        self,
                        RuntimeIrregularity::EraUiIrregularity {
                            edition_id: obs.edition_id,
                            component: "desktop_shortcuts".to_string(),
                            detail: format!(
                                "unexpected Win32 system shortcut '{shortcut}' placed on modern Windows desktop"
                            ),
                        },
                    );
                }
            }
        }

        let app_norm = normalize_app_token(&obs.app);
        if is_win11_edition(obs.edition_id)
            && matches!(app_norm.as_str(), "taskmgr" | "taskmgr.exe" | "task manager")
            && !obs.classic_menubar_items.is_empty()
        {
            push_err(
                self,
                RuntimeIrregularity::EraUiIrregularity {
                    edition_id: obs.edition_id,
                    component: "taskmgr_menubar".to_string(),
                    detail: format!(
                        "Win11 WinUI 3 Task Manager must not render classic Win32 menu bar items ({})",
                        obs.classic_menubar_items.join("/")
                    ),
                },
            );
        }

        if !obs.taskbar_icons_bilinear_premultiplied {
            push_err(
                self,
                RuntimeIrregularity::EraUiIrregularity {
                    edition_id: obs.edition_id,
                    component: "taskbar_icons".to_string(),
                    detail: "taskbar icons rendered without bilinear premultiplied resampling"
                        .to_string(),
                },
            );
        }

        if obs.taskbar_icon_dark_alpha_halo {
            push_err(
                self,
                RuntimeIrregularity::EraUiIrregularity {
                    edition_id: obs.edition_id,
                    component: "taskbar_icons".to_string(),
                    detail: "taskbar icons exhibit dark alpha halos on semi-transparent edges"
                        .to_string(),
                },
            );
        }

        match first_err {
            Some(err) => Err(err),
            None => Ok(()),
        }
    }

    /// Print loud `[VIBEOS-RUNTIME-IRREGULARITY]` diagnostics and return the summary if any
    /// irregularities were recorded.
    pub fn scream_summary(&self) -> Option<String> {
        if self.irregularities.is_empty() {
            return None;
        }
        let mut out = format!(
            "[VIBEOS-RUNTIME-IRREGULARITY] DETECTED {} IRREGULARIT{} (strict_mode={}):\n",
            self.irregularities.len(),
            if self.irregularities.len() == 1 {
                "Y"
            } else {
                "IES"
            },
            self.strict_mode
        );
        for (idx, item) in self.irregularities.iter().enumerate() {
            out.push_str(&format!(
                "  {}. [VIBEOS-RUNTIME-IRREGULARITY] {}\n",
                idx + 1,
                item
            ));
        }
        if self.emit_stderr {
            eprint!("{out}");
        }
        Some(out)
    }

    /// Return `Err(summary)` when any irregularity has been recorded, or `Ok(())` when clean.
    pub fn enforce(&self) -> Result<(), String> {
        match self.scream_summary() {
            Some(summary) => Err(summary),
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fnv1a_ui_state_hash_is_deterministic_and_sensitive() {
        let h1 = hash_ui_state("notepad", 0x0501, 1024, 768, &[100, 102], 0xdead_beef);
        let h2 = hash_ui_state("notepad", 0x0501, 1024, 768, &[100, 102], 0xdead_beef);
        assert_eq!(h1, h2);

        let diff_menu = hash_ui_state("notepad", 0x0501, 1024, 768, &[100, 103], 0xdead_beef);
        let diff_edition = hash_ui_state("notepad", 0x0601, 1024, 768, &[100, 102], 0xdead_beef);
        let diff_size = hash_ui_state("notepad", 0x0501, 800, 600, &[100, 102], 0xdead_beef);
        let diff_state = hash_ui_state("notepad", 0x0501, 1024, 768, &[100, 102], 0xcafe_babe);

        assert_ne!(h1, diff_menu);
        assert_ne!(h1, diff_edition);
        assert_ne!(h1, diff_size);
        assert_ne!(h1, diff_state);

        let key = UiStateKey::new("notepad", 0x0501, 1024, 768, vec![100, 102], 0xdead_beef);
        assert_eq!(key.fingerprint(), h1);
    }

    #[test]
    fn visual_output_cache_hits_misses_evictions_and_menu_invalidation() {
        let mut cache = VisualOutputCache::new(2);
        let base_key = UiStateKey::new("explorer", 0x0501, 1024, 768, vec![], 1);
        let file_menu_key = base_key.with_menu_path(vec![10]);
        let file_sub_key = base_key.with_menu_path(vec![10, 20]);

        assert!(cache.get(&base_key).is_none());
        assert_eq!(cache.misses(), 1);
        assert_eq!(cache.hits(), 0);

        let base_hash = cache.insert_frame(base_key.clone(), vec![1, 2, 3, 4]);
        let menu_hash = cache.insert_frame(file_menu_key.clone(), vec![5, 6, 7, 8]);
        assert_ne!(base_hash, menu_hash);
        assert_eq!(cache.len(), 2);

        // Touch base_key so file_menu_key becomes LRU.
        let (pixels, hash) = cache.get(&base_key).expect("cache hit for base_key");
        assert_eq!(pixels, &[1, 2, 3, 4]);
        assert_eq!(hash, base_hash);
        assert_eq!(cache.hits(), 1);

        // Inserting a third key evicts file_menu_key (the LRU entry).
        let _ = cache.insert_frame(file_sub_key.clone(), vec![9, 10, 11, 12]);
        assert_eq!(cache.evictions(), 1);
        assert!(cache.peek(&file_menu_key).is_none());
        assert!(cache.peek(&base_key).is_some());
        assert!(cache.peek(&file_sub_key).is_some());

        // Menu prefix invalidation removes only entries under menu [10, ...].
        let removed = cache.invalidate_menu_prefix("explorer", &[10]);
        assert_eq!(removed, 1);
        assert_eq!(cache.invalidations(), 1);
        assert!(cache.peek(&file_sub_key).is_none());
        assert!(cache.peek(&base_key).is_some());

        // Changing content state hash produces a miss until rendered.
        let edited_key = base_key.with_state_hash(2);
        let mut render_calls = 0usize;
        let (rendered, _, was_hit) = cache.get_or_render(edited_key.clone(), || {
            render_calls += 1;
            vec![42, 43, 44, 45]
        });
        assert!(!was_hit);
        assert_eq!(render_calls, 1);
        assert_eq!(rendered, &[42, 43, 44, 45]);

        let (cached, _, was_hit_2) = cache.get_or_render(edited_key, || {
            render_calls += 1;
            vec![99, 99, 99, 99]
        });
        assert!(was_hit_2);
        assert_eq!(render_calls, 1);
        assert_eq!(cached, &[42, 43, 44, 45]);
    }

    #[test]
    fn guard_detects_all_seven_irregularity_kinds_loudly() {
        let mut guard = RuntimeIrregularityGuard::with_strict_mode(true).with_stderr_logging(false);
        assert!(guard.is_clean());
        assert!(guard.scream_summary().is_none());
        assert!(guard.enforce().is_ok());

        // 1. WrongWin32ApiOrder
        assert!(guard
            .check_win32_call_order(
                "notepad",
                &["RegisterClassW", "CreateWindowExW", "ShowWindow", "UpdateWindow"],
                &["RegisterClassW", "CreateWindowExW", "ShowWindow", "UpdateWindow"],
            )
            .is_ok());
        let err1 = guard
            .check_win32_call_order(
                "notepad",
                &["RegisterClassW", "CreateWindowExW", "ShowWindow"],
                &["CreateWindowExW", "RegisterClassW", "ShowWindow"],
            )
            .expect_err("must detect out-of-order Win32 API calls");
        assert_eq!(err1.kind_name(), "WrongWin32ApiOrder");

        // 2. WrongHwndOrder
        assert!(guard
            .check_hwnd_order("calc", &[101, 102, 103], &[101, 102, 103])
            .is_ok());
        let err2 = guard
            .check_hwnd_order("calc", &[101, 102, 103], &[101, 999, 103])
            .expect_err("must detect wrong child HWND control ID order");
        assert_eq!(
            err2,
            RuntimeIrregularity::WrongHwndOrder {
                app: "calc".to_string(),
                index: 1,
                expected_ctrl_id: 102,
                actual_ctrl_id: 999,
            }
        );

        // 3. WrongDrawCall
        assert!(guard
            .check_draw_call("mspaint", "BitBlt", 10, 20, 100, 80, 1024, 768)
            .is_ok());
        let err3 = guard
            .check_draw_call("mspaint", "BitBlt", 1200, 900, 100, 80, 1024, 768)
            .expect_err("must detect completely off-surface draw call");
        assert_eq!(err3.kind_name(), "WrongDrawCall");

        // 4. WrongFontRendering
        assert!(guard
            .check_font_rendering("explorer", 0x0501, "Tahoma", 8, 96, 96, 128)
            .is_ok());
        let err4 = guard
            .check_font_rendering("explorer", 0x0501, "Tahoma", 8, 96, 144, 128)
            .expect_err("must detect DPI mismatch in font rendering");
        assert_eq!(err4.kind_name(), "WrongFontRendering");

        // 5. FakeAppFallback
        assert!(guard.check_no_fake_fallback("notepad", "notepad.exe").is_ok());
        assert!(guard.check_no_fake_fallback("msinfo32", "SystemInfo").is_ok());
        assert!(guard
            .check_no_fake_fallback("dev-cpp", "vapp-dev-cpp")
            .is_ok());
        let err5a = guard
            .check_no_fake_fallback("dev-cpp", "WasmAppKind::Notepad")
            .expect_err("dev-cpp must never fall back to Notepad");
        assert_eq!(err5a.kind_name(), "FakeAppFallback");
        let err5b = guard
            .check_no_fake_fallback("notepad++", "notepad.exe")
            .expect_err("notepad++ must never fall back to Notepad");
        assert_eq!(err5b.kind_name(), "FakeAppFallback");
        let err5c = guard
            .check_no_fake_fallback("idafree", "SystemInfo")
            .expect_err("idafree must never fall back to SystemInfo");
        assert_eq!(err5c.kind_name(), "FakeAppFallback");
        let err5d = guard
            .check_no_fake_fallback("prism-launcher", "Notepad")
            .expect_err("prism-launcher must never fall back to Notepad");
        assert_eq!(err5d.kind_name(), "FakeAppFallback");

        // 6. MenuRenderIrregularity (off-screen clipping + taskbar overlap)
        assert!(guard
            .check_menu_render_bounds("notepad", 10, 4, 24, 160, 120, 1024, 768, 48, 5)
            .is_ok());
        let err6a = guard
            .check_menu_render_bounds("notepad", 10, 950, 700, 160, 120, 1024, 768, 48, 5)
            .expect_err("must detect clipped menu bounds");
        assert_eq!(err6a.kind_name(), "MenuRenderIrregularity");
        let err6b = guard
            .check_menu_render_bounds("explorer", 11, 100, 620, 180, 130, 1024, 768, 48, 6)
            .expect_err("must detect context menu overlapping taskbar");
        assert_eq!(err6b.kind_name(), "MenuRenderIrregularity");

        // 7. EraUiIrregularity
        let err7 = guard
            .check_era_ui_rules(&EraUiObservation {
                edition_id: EDITION_WIN11,
                app: "taskmgr".to_string(),
                desktop_shortcuts: vec!["Recycle Bin".to_string(), "Task Manager".to_string()],
                classic_menubar_items: vec![
                    "File".to_string(),
                    "Options".to_string(),
                    "View".to_string(),
                    "Help".to_string(),
                ],
                taskbar_icons_bilinear_premultiplied: false,
                taskbar_icon_dark_alpha_halo: true,
            })
            .expect_err("must detect Win11 era UI irregularities");
        assert_eq!(err7.kind_name(), "EraUiIrregularity");

        // Verify loud scream summary contains every irregularity kind and header tag.
        assert_eq!(guard.irregularities().len(), 14);
        let summary = guard
            .scream_summary()
            .expect("scream_summary must return Some when irregularities exist");
        assert!(summary.contains("[VIBEOS-RUNTIME-IRREGULARITY]"));
        assert!(summary.contains("WrongWin32ApiOrder"));
        assert!(summary.contains("WrongHwndOrder"));
        assert!(summary.contains("WrongDrawCall"));
        assert!(summary.contains("WrongFontRendering"));
        assert!(summary.contains("FakeAppFallback"));
        assert!(summary.contains("MenuRenderIrregularity"));
        assert!(summary.contains("EraUiIrregularity"));
        assert!(guard.enforce().is_err());
    }

    #[test]
    fn era_ui_rules_catch_win11_taskmgr_classic_menubar_and_desktop_shortcut() {
        let mut guard = RuntimeIrregularityGuard::with_strict_mode(true).with_stderr_logging(false);

        // Clean Win11 Task Manager observation passes.
        assert!(guard
            .check_era_ui_rules(&EraUiObservation {
                edition_id: EDITION_WIN11,
                app: "taskmgr.exe".to_string(),
                desktop_shortcuts: vec!["Recycle Bin".to_string(), "Edge".to_string()],
                classic_menubar_items: vec![],
                taskbar_icons_bilinear_premultiplied: true,
                taskbar_icon_dark_alpha_halo: false,
            })
            .is_ok());
        assert!(guard.is_clean());

        // Classic WinXP Task Manager is allowed to have File/Options/View/Help menu bar.
        assert!(guard
            .check_era_ui_rules(&EraUiObservation {
                edition_id: EDITION_WINXP,
                app: "taskmgr.exe".to_string(),
                desktop_shortcuts: vec!["Task Manager".to_string()],
                classic_menubar_items: vec![
                    "File".to_string(),
                    "Options".to_string(),
                    "View".to_string(),
                    "Help".to_string(),
                ],
                taskbar_icons_bilinear_premultiplied: true,
                taskbar_icon_dark_alpha_halo: false,
            })
            .is_ok());
        assert!(guard.is_clean());

        // Win11 with Task Manager desktop shortcut + classic File/Options/View/Help menubar must fail loudly.
        let err = guard
            .check_era_ui_rules(&EraUiObservation {
                edition_id: EDITION_WIN11,
                app: "taskmgr.exe".to_string(),
                desktop_shortcuts: vec!["Recycle Bin".to_string(), "Task Manager".to_string()],
                classic_menubar_items: vec![
                    "File".to_string(),
                    "Options".to_string(),
                    "View".to_string(),
                    "Help".to_string(),
                ],
                taskbar_icons_bilinear_premultiplied: true,
                taskbar_icon_dark_alpha_halo: false,
            })
            .expect_err("Win11 Task Manager classic menubar and desktop shortcut must trigger EraUiIrregularity");
        assert_eq!(err.kind_name(), "EraUiIrregularity");
        assert_eq!(guard.irregularities().len(), 2);

        let summary = guard
            .scream_summary()
            .expect("scream_summary must report both Win11 era irregularities");
        assert!(summary.contains("[VIBEOS-RUNTIME-IRREGULARITY]"));
        assert!(summary.contains("desktop_shortcuts"));
        assert!(summary.contains("taskmgr_menubar"));
        assert!(summary.contains("File/Options/View/Help"));
    }

    #[test]
    fn cache_invalidates_by_app_and_edition() {
        let mut cache = VisualOutputCache::new(8);
        let k_xp_np = UiStateKey::new("notepad", 0x0501, 640, 480, vec![], 1);
        let k_xp_calc = UiStateKey::new("calc", 0x0501, 320, 240, vec![], 1);
        let k_w10_np = UiStateKey::new("notepad", 0x0a00, 640, 480, vec![], 1);

        cache.insert_frame(k_xp_np.clone(), vec![1; 16]);
        cache.insert_frame(k_xp_calc.clone(), vec![2; 16]);
        cache.insert_frame(k_w10_np.clone(), vec![3; 16]);

        assert_eq!(cache.invalidate_app("notepad"), 2);
        assert!(cache.peek(&k_xp_np).is_none());
        assert!(cache.peek(&k_w10_np).is_none());
        assert!(cache.peek(&k_xp_calc).is_some());

        assert_eq!(cache.invalidate_edition(0x0501), 1);
        assert!(cache.is_empty());
        assert_eq!(cache.stats().invalidations, 3);
    }
}
