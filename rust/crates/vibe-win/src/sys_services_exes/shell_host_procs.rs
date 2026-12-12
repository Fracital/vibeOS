use std::collections::{BTreeMap, VecDeque};

// ---------------------------------------------------------------------------
// 1. shellexperiencehost.exe (Action Center, Quick Settings, Flyouts, Toasts)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ShellFlyoutKind {
    ActionCenter,
    QuickSettings,
    ClockCalendar,
    NetworkList,
    VolumeMixer,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToastNotification {
    pub toast_id: u64,
    pub app_id: String,
    pub title: String,
    pub body: String,
    pub dismissed: bool,
}

#[derive(Debug, Clone, Default)]
pub struct ShellExperienceState {
    next_toast_id: u64,
    active_flyout: Option<ShellFlyoutKind>,
    toasts: BTreeMap<u64, ToastNotification>,
}

impl ShellExperienceState {
    pub fn new() -> Self {
        Self {
            next_toast_id: 1,
            active_flyout: None,
            toasts: BTreeMap::new(),
        }
    }

    pub fn open_flyout(&mut self, kind: ShellFlyoutKind) {
        self.active_flyout = Some(kind);
    }

    pub fn close_flyout(&mut self) {
        self.active_flyout = None;
    }

    pub fn active_flyout(&self) -> Option<ShellFlyoutKind> {
        self.active_flyout
    }

    pub fn push_toast(&mut self, app_id: &str, title: &str, body: &str) -> u64 {
        let id = self.next_toast_id;
        self.next_toast_id += 1;
        self.toasts.insert(
            id,
            ToastNotification {
                toast_id: id,
                app_id: app_id.to_string(),
                title: title.to_string(),
                body: body.to_string(),
                dismissed: false,
            },
        );
        id
    }

    pub fn dismiss_toast(&mut self, toast_id: u64) -> bool {
        if let Some(t) = self.toasts.get_mut(&toast_id) {
            t.dismissed = true;
            true
        } else {
            false
        }
    }

    pub fn active_toast_count(&self) -> usize {
        self.toasts.values().filter(|t| !t.dismissed).count()
    }
}

// ---------------------------------------------------------------------------
// 2. startmenuexperiencehost.exe (Win10/11 Start Menu)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct StartMenuExperienceState {
    pub is_open: bool,
    pub all_apps_view: bool,
    pub search_query: String,
    pinned_apps: Vec<String>,
}

impl Default for StartMenuExperienceState {
    fn default() -> Self {
        Self::new()
    }
}

impl StartMenuExperienceState {
    pub fn new() -> Self {
        Self {
            is_open: false,
            all_apps_view: false,
            search_query: String::new(),
            pinned_apps: vec![
                "Microsoft.Windows.Explorer".to_string(),
                "Microsoft.WindowsTerminal".to_string(),
                "Microsoft.WindowsNotepad".to_string(),
            ],
        }
    }

    pub fn toggle(&mut self) -> bool {
        self.is_open = !self.is_open;
        if !self.is_open {
            self.all_apps_view = false;
            self.search_query.clear();
        }
        self.is_open
    }

    pub fn open_all_apps(&mut self) {
        self.is_open = true;
        self.all_apps_view = true;
    }

    pub fn set_search_query(&mut self, query: &str) {
        self.is_open = true;
        self.search_query = query.to_string();
    }

    pub fn pin_app(&mut self, aumid: &str) -> bool {
        if self.pinned_apps.iter().any(|p| p == aumid) {
            return false;
        }
        self.pinned_apps.push(aumid.to_string());
        true
    }

    pub fn unpin_app(&mut self, aumid: &str) -> bool {
        let before = self.pinned_apps.len();
        self.pinned_apps.retain(|p| p != aumid);
        self.pinned_apps.len() < before
    }

    pub fn pinned_apps(&self) -> &[String] {
        &self.pinned_apps
    }
}

// ---------------------------------------------------------------------------
// 3. applicationframehost.exe (UWP / Modern App Frame Host)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UwpLifecycleState {
    Running,
    Suspended,
    Closed,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UwpFrameWindow {
    pub frame_id: u64,
    pub aumid: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub back_button_visible: bool,
    pub lifecycle: UwpLifecycleState,
}

#[derive(Debug, Clone, Default)]
pub struct ApplicationFrameHostState {
    next_frame_id: u64,
    frames: BTreeMap<u64, UwpFrameWindow>,
    focused_frame: Option<u64>,
}

impl ApplicationFrameHostState {
    pub fn new() -> Self {
        Self {
            next_frame_id: 1,
            frames: BTreeMap::new(),
            focused_frame: None,
        }
    }

    pub fn create_frame(&mut self, aumid: &str, title: &str, width: u32, height: u32) -> u64 {
        let id = self.next_frame_id;
        self.next_frame_id += 1;
        self.frames.insert(
            id,
            UwpFrameWindow {
                frame_id: id,
                aumid: aumid.to_string(),
                title: title.to_string(),
                width,
                height,
                back_button_visible: false,
                lifecycle: UwpLifecycleState::Running,
            },
        );
        self.focused_frame = Some(id);
        id
    }

    pub fn activate_frame(&mut self, frame_id: u64) -> bool {
        if let Some(frame) = self.frames.get_mut(&frame_id) {
            if frame.lifecycle == UwpLifecycleState::Closed {
                return false;
            }
            frame.lifecycle = UwpLifecycleState::Running;
            self.focused_frame = Some(frame_id);
            true
        } else {
            false
        }
    }

    pub fn resize_frame(&mut self, frame_id: u64, width: u32, height: u32) -> bool {
        if let Some(frame) = self.frames.get_mut(&frame_id) {
            frame.width = width;
            frame.height = height;
            true
        } else {
            false
        }
    }

    pub fn suspend_frame(&mut self, frame_id: u64) -> bool {
        if let Some(frame) = self.frames.get_mut(&frame_id) {
            if frame.lifecycle == UwpLifecycleState::Running {
                frame.lifecycle = UwpLifecycleState::Suspended;
                if self.focused_frame == Some(frame_id) {
                    self.focused_frame = None;
                }
                return true;
            }
        }
        false
    }

    pub fn close_frame(&mut self, frame_id: u64) -> bool {
        if let Some(frame) = self.frames.get_mut(&frame_id) {
            frame.lifecycle = UwpLifecycleState::Closed;
            if self.focused_frame == Some(frame_id) {
                self.focused_frame = None;
            }
            true
        } else {
            false
        }
    }

    pub fn frame(&self, frame_id: u64) -> Option<&UwpFrameWindow> {
        self.frames.get(&frame_id)
    }

    pub fn focused_frame(&self) -> Option<u64> {
        self.focused_frame
    }
}

// ---------------------------------------------------------------------------
// 4. textinputhost.exe (IME, Touch Keyboard, Emoji Picker, Clipboard History)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextInputPanel {
    Hidden,
    TouchKeyboard,
    EmojiPicker,
    ClipboardHistory,
    ImeCandidates,
}

#[derive(Debug, Clone)]
pub struct TextInputHostState {
    pub active_panel: TextInputPanel,
    pub composition_buffer: String,
    pub last_committed_text: String,
    clipboard_history: VecDeque<String>,
    max_clipboard_entries: usize,
}

impl Default for TextInputHostState {
    fn default() -> Self {
        Self::new()
    }
}

impl TextInputHostState {
    pub fn new() -> Self {
        Self {
            active_panel: TextInputPanel::Hidden,
            composition_buffer: String::new(),
            last_committed_text: String::new(),
            clipboard_history: VecDeque::new(),
            max_clipboard_entries: 25,
        }
    }

    pub fn open_panel(&mut self, panel: TextInputPanel) {
        self.active_panel = panel;
    }

    pub fn begin_composition(&mut self, initial: &str) {
        self.active_panel = TextInputPanel::ImeCandidates;
        self.composition_buffer = initial.to_string();
    }

    pub fn commit_composition(&mut self) -> String {
        let committed = std::mem::take(&mut self.composition_buffer);
        self.last_committed_text = committed.clone();
        self.active_panel = TextInputPanel::Hidden;
        committed
    }

    pub fn push_clipboard_entry(&mut self, text: &str) {
        if self.clipboard_history.len() >= self.max_clipboard_entries {
            self.clipboard_history.pop_back();
        }
        self.clipboard_history.push_front(text.to_string());
    }

    pub fn clipboard_entries(&self) -> &VecDeque<String> {
        &self.clipboard_history
    }
}

// ---------------------------------------------------------------------------
// 5. lockapp.exe (Lock Screen Host with vibeOS Always-Unlocked Policy)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockScreenPolicy {
    AlwaysUnlocked,
}

#[derive(Debug, Clone)]
pub struct LockAppState {
    pub policy: LockScreenPolicy,
    locked: bool,
    pub lock_requests_bypassed: u64,
    pub last_bypass_reason: Option<String>,
}

impl Default for LockAppState {
    fn default() -> Self {
        Self::new()
    }
}

impl LockAppState {
    pub fn new() -> Self {
        Self {
            policy: LockScreenPolicy::AlwaysUnlocked,
            locked: false,
            lock_requests_bypassed: 0,
            last_bypass_reason: None,
        }
    }

    /// vibeOS policy guarantees the session stays unlocked. Any lock request
    /// (Win+L, idle timeout, screen saver, LockWorkStation) is bypassed
    /// immediately without blocking interactive desktop input.
    pub fn request_lock(&mut self, reason: &str) -> bool {
        self.lock_requests_bypassed += 1;
        self.last_bypass_reason = Some(reason.to_string());
        self.locked = false;
        false
    }

    pub fn is_locked(&self) -> bool {
        self.locked
    }
}

// ---------------------------------------------------------------------------
// 6. widgetservice.exe (Windows 11 Widgets Board Host, dormant until opened)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WidgetCard {
    pub widget_id: String,
    pub provider: String,
    pub payload_json: String,
    pub last_refresh_tick: u64,
}

#[derive(Debug, Clone, Default)]
pub struct WidgetServiceState {
    pub board_open: bool,
    widgets: BTreeMap<String, WidgetCard>,
    pub refresh_count: u64,
}

impl WidgetServiceState {
    pub fn new() -> Self {
        let mut s = Self::default();
        s.register_widget("weather", "vibeOS.Weather", "{\"temp_c\":22}", 0);
        s
    }

    pub fn register_widget(&mut self, widget_id: &str, provider: &str, payload_json: &str, tick: u64) {
        self.widgets.insert(
            widget_id.to_string(),
            WidgetCard {
                widget_id: widget_id.to_string(),
                provider: provider.to_string(),
                payload_json: payload_json.to_string(),
                last_refresh_tick: tick,
            },
        );
    }

    pub fn toggle_board(&mut self) -> bool {
        self.board_open = !self.board_open;
        self.board_open
    }

    pub fn refresh_widget(&mut self, widget_id: &str, payload_json: &str, tick: u64) -> bool {
        if let Some(card) = self.widgets.get_mut(widget_id) {
            card.payload_json = payload_json.to_string();
            card.last_refresh_tick = tick;
            self.refresh_count += 1;
            true
        } else {
            false
        }
    }

    pub fn widget(&self, widget_id: &str) -> Option<&WidgetCard> {
        self.widgets.get(widget_id)
    }
}

// ---------------------------------------------------------------------------
// 7. sihost.exe (Shell Infrastructure Host)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskbarGeometry {
    pub edge: String,
    pub height_px: u32,
    pub auto_hide: bool,
}

#[derive(Debug, Clone)]
pub struct ShellInfrastructureHostState {
    pub dark_mode: bool,
    pub accent_rgb: u32,
    pub taskbar: TaskbarGeometry,
    pub theme_change_epoch: u64,
}

impl Default for ShellInfrastructureHostState {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellInfrastructureHostState {
    pub fn new() -> Self {
        Self {
            dark_mode: false,
            accent_rgb: 0x00_0078_D7,
            taskbar: TaskbarGeometry {
                edge: "Bottom".to_string(),
                height_px: 26,
                auto_hide: false,
            },
            theme_change_epoch: 0,
        }
    }

    pub fn set_theme(&mut self, dark_mode: bool, accent_rgb: u32) {
        self.dark_mode = dark_mode;
        self.accent_rgb = accent_rgb;
        self.theme_change_epoch += 1;
    }

    pub fn set_taskbar_height(&mut self, height_px: u32, auto_hide: bool) {
        self.taskbar.height_px = height_px;
        self.taskbar.auto_hide = auto_hide;
    }
}

// ---------------------------------------------------------------------------
// 8. fontdrvhost.exe (User-Mode Font Driver Host / UMFD)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LoadedFontFace {
    pub family_name: String,
    pub file_path: String,
    pub units_per_em: u16,
    pub glyph_count: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GlyphMetrics {
    pub codepoint: char,
    pub advance_width: u16,
    pub bearing_x: i16,
    pub bearing_y: i16,
}

#[derive(Debug, Clone)]
pub struct FontDriverHostState {
    fonts: BTreeMap<String, LoadedFontFace>,
}

impl Default for FontDriverHostState {
    fn default() -> Self {
        Self::new()
    }
}

impl FontDriverHostState {
    pub fn new() -> Self {
        let mut s = Self {
            fonts: BTreeMap::new(),
        };
        s.load_font_face("Segoe UI", "C:\\Windows\\Fonts\\segoeui.ttf", 2048, 4096);
        s.load_font_face("Consolas", "C:\\Windows\\Fonts\\consola.ttf", 2048, 2740);
        s
    }

    pub fn load_font_face(&mut self, family_name: &str, file_path: &str, units_per_em: u16, glyph_count: u32) {
        self.fonts.insert(
            family_name.to_lowercase(),
            LoadedFontFace {
                family_name: family_name.to_string(),
                file_path: file_path.to_string(),
                units_per_em,
                glyph_count,
            },
        );
    }

    pub fn unload_font_face(&mut self, family_name: &str) -> bool {
        self.fonts.remove(&family_name.to_lowercase()).is_some()
    }

    pub fn lookup_glyph_metrics(&self, family_name: &str, ch: char) -> Option<GlyphMetrics> {
        let face = self.fonts.get(&family_name.to_lowercase())?;
        let base_adv = if face.family_name.eq_ignore_ascii_case("Consolas") {
            face.units_per_em / 2
        } else if ch == ' ' {
            face.units_per_em / 4
        } else {
            (face.units_per_em * 55) / 100
        };
        Some(GlyphMetrics {
            codepoint: ch,
            advance_width: base_adv,
            bearing_x: 32,
            bearing_y: (face.units_per_em as i16) * 3 / 4,
        })
    }

    pub fn loaded_font_count(&self) -> usize {
        self.fonts.len()
    }
}

// ---------------------------------------------------------------------------
// Aggregate container: ModernShellHostProcs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
pub struct ModernShellHostProcs {
    pub shell_experience: ShellExperienceState,
    pub start_menu: StartMenuExperienceState,
    pub app_frame_host: ApplicationFrameHostState,
    pub text_input: TextInputHostState,
    pub lock_app: LockAppState,
    pub widget_service: WidgetServiceState,
    pub sihost: ShellInfrastructureHostState,
    pub font_driver_host: FontDriverHostState,
}

impl ModernShellHostProcs {
    pub fn new() -> Self {
        Self {
            shell_experience: ShellExperienceState::new(),
            start_menu: StartMenuExperienceState::new(),
            app_frame_host: ApplicationFrameHostState::new(),
            text_input: TextInputHostState::new(),
            lock_app: LockAppState::new(),
            widget_service: WidgetServiceState::new(),
            sihost: ShellInfrastructureHostState::new(),
            font_driver_host: FontDriverHostState::new(),
        }
    }
}
