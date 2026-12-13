//! Language Bar, CTF Loader, and Touch Keyboard Services:
//! - `msutb.dll` (Language Bar / Tipbar)
//! - `ctfmon.exe` (CTF Loader daemon)
//! - `tabtip.exe` (Touch Keyboard & Handwriting Panel)

use std::collections::BTreeMap;

use super::msaa_uia::{Point, E_INVALIDARG};

// ============================================================================
// 9. msutb.dll (Language Bar)
// ============================================================================

/// Docking mode of the Windows Language Bar (`TF_LBI_*` / `TF_SFT_*`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LangBarDockMode {
    Hidden,
    DockedInTaskbar,
    Floating,
    Minimized,
}

/// Thread-local state block returned by `msutb.dll!GetLibTls`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MsUtbTls {
    pub thread_id: u32,
    pub popup_open: bool,
    pub active_tipbar_hwnd: u64,
    pub last_lang_id: u16,
}

/// Registered Text Input Processor (TIP) button on the Language Bar.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LangBarTipButton {
    pub button_id: u32,
    pub guid: String,
    pub text: String,
    pub tooltip: String,
    pub enabled: bool,
    pub pressed: bool,
    pub hidden: bool,
}

/// `msutb.dll` Language Bar state machine.
#[derive(Debug, Clone)]
pub struct MsUtbDll {
    tls_slots: BTreeMap<u32, MsUtbTls>,
    dock_mode: LangBarDockMode,
    floating_pos: Point,
    transparency_alpha: u8,
    popup_tipbar_open: bool,
    buttons: BTreeMap<u32, LangBarTipButton>,
    next_button_id: u32,
}

impl Default for MsUtbDll {
    fn default() -> Self {
        Self::new()
    }
}

impl MsUtbDll {
    pub fn new() -> Self {
        let mut dll = Self {
            tls_slots: BTreeMap::new(),
            dock_mode: LangBarDockMode::DockedInTaskbar,
            floating_pos: Point { x: 960, y: 12 },
            transparency_alpha: 255,
            popup_tipbar_open: false,
            buttons: BTreeMap::new(),
            next_button_id: 1,
        };
        dll.register_tip_button(
            "{GUID_LBI_INPUTMODE}",
            "ENG",
            "Input language indicator",
        );
        dll
    }

    /// `msutb.dll!GetLibTls`
    pub fn get_lib_tls(&mut self, thread_id: u32) -> &mut MsUtbTls {
        self.tls_slots.entry(thread_id).or_insert(MsUtbTls {
            thread_id,
            popup_open: false,
            active_tipbar_hwnd: 0,
            last_lang_id: 0x0409,
        })
    }

    /// Opens the popup tipbar menu (e.g., language selector flyout).
    pub fn open_popup_tipbar(&mut self, thread_id: u32, hwnd: u64) {
        self.popup_tipbar_open = true;
        let tls = self.get_lib_tls(thread_id);
        tls.popup_open = true;
        tls.active_tipbar_hwnd = hwnd;
    }

    /// `msutb.dll!ClosePopupTipbar`
    pub fn close_popup_tipbar(&mut self) -> bool {
        let was_open = self.popup_tipbar_open;
        self.popup_tipbar_open = false;
        for tls in self.tls_slots.values_mut() {
            tls.popup_open = false;
        }
        was_open
    }

    pub fn is_popup_open(&self) -> bool {
        self.popup_tipbar_open
    }

    /// Switches between floating, docked-in-taskbar, minimized, and hidden states.
    pub fn set_dock_mode(&mut self, mode: LangBarDockMode) {
        self.dock_mode = mode;
    }

    pub fn dock_mode(&self) -> LangBarDockMode {
        self.dock_mode
    }

    pub fn set_floating_position(&mut self, pos: Point) {
        self.floating_pos = pos;
    }

    pub fn floating_position(&self) -> Point {
        self.floating_pos
    }

    pub fn set_transparency(&mut self, alpha: u8) {
        self.transparency_alpha = alpha;
    }

    pub fn transparency(&self) -> u8 {
        self.transparency_alpha
    }

    /// Registers a TIP button on the Language Bar.
    pub fn register_tip_button(&mut self, guid: &str, text: &str, tooltip: &str) -> u32 {
        let id = self.next_button_id;
        self.next_button_id += 1;
        self.buttons.insert(
            id,
            LangBarTipButton {
                button_id: id,
                guid: guid.to_string(),
                text: text.to_string(),
                tooltip: tooltip.to_string(),
                enabled: true,
                pressed: false,
                hidden: false,
            },
        );
        id
    }

    pub fn set_button_text(&mut self, button_id: u32, text: &str) -> bool {
        if let Some(btn) = self.buttons.get_mut(&button_id) {
            btn.text = text.to_string();
            true
        } else {
            false
        }
    }

    pub fn button(&self, button_id: u32) -> Option<&LangBarTipButton> {
        self.buttons.get(&button_id)
    }

    pub fn button_count(&self) -> usize {
        self.buttons.len()
    }
}

// ============================================================================
// 10. ctfmon.exe (CTF Loader daemon)
// ============================================================================

/// Broadcast notification emitted when the keyboard layout changes (`WM_INPUTLANGCHANGE`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutSwitchBroadcast {
    pub session_id: u32,
    pub old_hkl: u32,
    pub new_hkl: u32,
    pub lang_tag: String,
    pub target_hwnds: Vec<u64>,
}

/// Per-session state monitored by `ctfmon.exe`.
#[derive(Debug, Clone)]
pub struct CtfMonSession {
    pub session_id: u32,
    pub active_hkl: u32,
    pub active_lang_tag: String,
    pub installed_hkls: Vec<(u32, String)>,
    pub langbar_running: bool,
    pub watched_hwnds: Vec<u64>,
}

/// `ctfmon.exe` CTF Loader daemon.
#[derive(Debug, Clone)]
pub struct CtfMonExe {
    running: bool,
    sessions: BTreeMap<u32, CtfMonSession>,
    broadcast_history: Vec<LayoutSwitchBroadcast>,
}

impl Default for CtfMonExe {
    fn default() -> Self {
        Self::new()
    }
}

impl CtfMonExe {
    pub fn new() -> Self {
        Self {
            running: false,
            sessions: BTreeMap::new(),
            broadcast_history: Vec::new(),
        }
    }

    /// Starts the CTF Loader daemon for a logon session.
    pub fn start_session(&mut self, session_id: u32) {
        self.running = true;
        self.sessions.entry(session_id).or_insert(CtfMonSession {
            session_id,
            active_hkl: 0x0409_0409,
            active_lang_tag: "en-US".to_string(),
            installed_hkls: vec![
                (0x0409_0409, "en-US".to_string()),
                (0x0411_0411, "ja-JP".to_string()),
                (0x0804_0804, "zh-CN".to_string()),
            ],
            langbar_running: true,
            watched_hwnds: Vec::new(),
        });
    }

    pub fn stop_session(&mut self, session_id: u32) -> bool {
        let removed = self.sessions.remove(&session_id).is_some();
        if self.sessions.is_empty() {
            self.running = false;
        }
        removed
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    pub fn attach_window(&mut self, session_id: u32, hwnd: u64) -> Result<(), i32> {
        let session = self.sessions.get_mut(&session_id).ok_or(E_INVALIDARG)?;
        if !session.watched_hwnds.contains(&hwnd) {
            session.watched_hwnds.push(hwnd);
        }
        Ok(())
    }

    /// Switches keyboard layout in a session and broadcasts `WM_INPUTLANGCHANGE`
    /// to all watched top-level windows.
    pub fn switch_keyboard_layout(
        &mut self,
        session_id: u32,
        new_hkl: u32,
    ) -> Result<LayoutSwitchBroadcast, i32> {
        let session = self.sessions.get_mut(&session_id).ok_or(E_INVALIDARG)?;
        let lang_tag = session
            .installed_hkls
            .iter()
            .find(|(hkl, _)| *hkl == new_hkl)
            .map(|(_, tag)| tag.clone())
            .ok_or(E_INVALIDARG)?;
        let old_hkl = session.active_hkl;
        session.active_hkl = new_hkl;
        session.active_lang_tag = lang_tag.clone();

        let broadcast = LayoutSwitchBroadcast {
            session_id,
            old_hkl,
            new_hkl,
            lang_tag,
            target_hwnds: session.watched_hwnds.clone(),
        };
        self.broadcast_history.push(broadcast.clone());
        Ok(broadcast)
    }

    /// Cycles to the next installed keyboard layout (Win+Space / Alt+Shift).
    pub fn cycle_keyboard_layout(
        &mut self,
        session_id: u32,
    ) -> Result<LayoutSwitchBroadcast, i32> {
        let next_hkl = {
            let session = self.sessions.get(&session_id).ok_or(E_INVALIDARG)?;
            if session.installed_hkls.is_empty() {
                return Err(E_INVALIDARG);
            }
            let pos = session
                .installed_hkls
                .iter()
                .position(|(hkl, _)| *hkl == session.active_hkl)
                .unwrap_or(0);
            let next_idx = (pos + 1) % session.installed_hkls.len();
            session.installed_hkls[next_idx].0
        };
        self.switch_keyboard_layout(session_id, next_hkl)
    }

    pub fn session(&self, session_id: u32) -> Option<&CtfMonSession> {
        self.sessions.get(&session_id)
    }

    pub fn broadcast_history(&self) -> &[LayoutSwitchBroadcast] {
        &self.broadcast_history
    }
}

// ============================================================================
// 11. tabtip.exe (Touch Keyboard & Handwriting Panel service)
// ============================================================================

/// Layout modes supported by `tabtip.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabTipLayout {
    Default,
    Narrow,
    Split,
    Traditional,
    Handwriting,
}

/// Docking mode of the Touch Keyboard panel.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TabTipDockMode {
    Docked,
    Floating,
}

/// `tabtip.exe` implementing `ITipInvocation::Toggle`, docking, and layout switching.
#[derive(Debug, Clone)]
pub struct TabTipExe {
    visible: bool,
    dock_mode: TabTipDockMode,
    layout: TabTipLayout,
    target_hwnd: u64,
    floating_pos: Point,
    auto_invoke_on_focus: bool,
    toggle_count: u64,
}

impl Default for TabTipExe {
    fn default() -> Self {
        Self::new()
    }
}

impl TabTipExe {
    pub fn new() -> Self {
        Self {
            visible: false,
            dock_mode: TabTipDockMode::Docked,
            layout: TabTipLayout::Default,
            target_hwnd: 0,
            floating_pos: Point { x: 240, y: 520 },
            auto_invoke_on_focus: true,
            toggle_count: 0,
        }
    }

    /// `ITipInvocation::Toggle(hwnd)`
    pub fn toggle(&mut self, hwnd: u64) -> bool {
        self.target_hwnd = hwnd;
        self.visible = !self.visible;
        self.toggle_count += 1;
        self.visible
    }

    pub fn show(&mut self, hwnd: u64) {
        self.target_hwnd = hwnd;
        self.visible = true;
    }

    pub fn hide(&mut self) {
        self.visible = false;
    }

    pub fn is_visible(&self) -> bool {
        self.visible
    }

    pub fn set_dock_mode(&mut self, mode: TabTipDockMode) {
        self.dock_mode = mode;
    }

    pub fn dock_mode(&self) -> TabTipDockMode {
        self.dock_mode
    }

    pub fn set_layout(&mut self, layout: TabTipLayout) {
        self.layout = layout;
    }

    pub fn layout(&self) -> TabTipLayout {
        self.layout
    }

    pub fn set_floating_pos(&mut self, pos: Point) {
        self.floating_pos = pos;
    }

    pub fn floating_pos(&self) -> Point {
        self.floating_pos
    }

    pub fn set_auto_invoke(&mut self, enabled: bool) {
        self.auto_invoke_on_focus = enabled;
    }

    pub fn auto_invoke(&self) -> bool {
        self.auto_invoke_on_focus
    }

    pub fn toggle_count(&self) -> u64 {
        self.toggle_count
    }

    pub fn target_hwnd(&self) -> u64 {
        self.target_hwnd
    }
}
