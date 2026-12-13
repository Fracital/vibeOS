//! Authentic Windows OS-Level Overlays & Components across WinXP through Win11.
//!
//! Zero external dependencies, `#![forbid(unsafe_code)]`, native +
//! `wasm32-unknown-unknown` clean.

#![forbid(unsafe_code)]

pub mod clipboard_emoji;
pub mod logon;
pub mod osd;
pub mod security_screen;
pub mod snip;
pub mod toast;
pub mod types;
pub mod uac;

pub use clipboard_emoji::{
    ClipboardContent, ClipboardEmojiOverlay, ClipboardEntry, PickerGlyph, PickerTab,
    DEFAULT_CLIPBOARD_CAPACITY,
};
pub use logon::{
    AuthCredentialKind, LogonResult, LogonStage, LogonUiState, QuickStatusBadge, UserAccount,
};
pub use osd::{
    HardwareOsdState, MediaTransportCommand, OsdKind, OsdStyle, PlaybackStatus, SmtcMediaInfo,
};
pub use security_screen::{
    ChangePasswordForm, SecurityOption, SecurityOptionsScreen, SecurityScreenOutcome,
};
pub use snip::{ScreenSnipOverlay, SnipCaptureResult, SnipMode, SnipPhase};
pub use toast::{
    FocusAssistMode, ToastAction, ToastEvent, ToastInput, ToastNotification,
    ToastNotificationManager, ToastPriority, MAX_VISIBLE_TOASTS,
};
pub use types::{
    OverlayLayoutBox, PowerMenuAction, Rect, Rgba, RgbaSurface, SystemUtilityAction,
    WindowsEdition,
};
pub use uac::{
    PublisherTrust, UacDecision, UacHeaderStyle, UacLevel, UacPromptState, UacRequest,
};

/// Active top-most modal overlay layer for Z-order and input routing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ActiveOverlayLayer {
    SecurityOptions,
    LogonUi,
    UacConsent,
    ScreenSnip,
    DesktopOverlays,
}

/// Unified coordinator holding all Windows OS-level overlays for a desktop session.
#[derive(Debug, Clone)]
pub struct SystemOverlaysManager {
    pub edition: WindowsEdition,
    pub viewport: Rect,
    pub logon: LogonUiState,
    pub uac: Option<UacPromptState>,
    pub toasts: ToastNotificationManager,
    pub clipboard_emoji: ClipboardEmojiOverlay,
    pub snip: ScreenSnipOverlay,
    pub osd: HardwareOsdState,
    pub security_screen: SecurityOptionsScreen,
}

impl SystemOverlaysManager {
    pub fn new(edition: WindowsEdition, viewport: Rect, users: Vec<UserAccount>) -> Self {
        Self {
            edition,
            viewport,
            logon: LogonUiState::new(edition, users),
            uac: None,
            toasts: ToastNotificationManager::new(edition),
            clipboard_emoji: ClipboardEmojiOverlay::new(edition),
            snip: ScreenSnipOverlay::new(edition),
            osd: HardwareOsdState::new(edition),
            security_screen: SecurityOptionsScreen::new(edition),
        }
    }

    /// Returns the highest-priority active overlay layer for input dispatch.
    pub fn top_layer(&self) -> ActiveOverlayLayer {
        if self.security_screen.active {
            ActiveOverlayLayer::SecurityOptions
        } else if !matches!(self.logon.stage, LogonStage::SignedIn { .. }) {
            ActiveOverlayLayer::LogonUi
        } else if self.uac.as_ref().map(|u| u.is_pending()).unwrap_or(false) {
            ActiveOverlayLayer::UacConsent
        } else if self.snip.is_active() {
            ActiveOverlayLayer::ScreenSnip
        } else {
            ActiveOverlayLayer::DesktopOverlays
        }
    }

    /// Raises a UAC elevation prompt under `level`.
    pub fn request_uac(&mut self, level: UacLevel, request: UacRequest) -> UacDecision {
        let state = UacPromptState::new(self.edition, level, request);
        let decision = state.decision;
        self.uac = Some(state);
        decision
    }

    /// Advances all time-based overlay animations and timers by `dt_ms`.
    pub fn tick(&mut self, dt_ms: u32) {
        self.logon.tick(dt_ms);
        if let Some(uac) = self.uac.as_mut() {
            uac.tick(dt_ms);
        }
        self.toasts.tick(dt_ms);
        self.osd.tick(dt_ms);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_viewport() -> Rect {
        Rect::new(0, 0, 1280, 720)
    }

    fn sample_users() -> Vec<UserAccount> {
        let mut alice = UserAccount::new(1, "alice", "Alice Vance");
        alice.password = Some("hunter2".to_string());
        alice.pin = Some("1337".to_string());
        alice.password_hint = Some("classic IRC joke".to_string());
        alice.unread_mail_count = 4;

        let mut guest = UserAccount::new(2, "guest", "Guest");
        guest.is_admin = false;
        guest.unread_mail_count = 0;

        vec![alice, guest]
    }

    #[test]
    fn test_winxp_welcome_tiles_and_turn_off_dialog() {
        let mut logon = LogonUiState::new(WindowsEdition::WinXP, sample_users());
        assert_eq!(logon.stage, LogonStage::XpWelcome);

        let boxes = logon.layout_boxes(sample_viewport());
        assert!(boxes.iter().any(|b| b.id == "xp_user_1" && b.label.contains("4 unread mail")));
        assert!(boxes.iter().any(|b| b.id == "xp_turn_off" && b.label == "Turn off computer"));

        // Open and cancel Turn off computer dialog.
        assert!(logon.xp_open_turn_off());
        assert_eq!(logon.stage, LogonStage::XpTurnOffDialog);
        let dialog_boxes = logon.layout_boxes(sample_viewport());
        assert!(dialog_boxes.iter().any(|b| b.label == "Stand By"));
        assert!(dialog_boxes.iter().any(|b| b.label == "Turn Off"));
        assert!(dialog_boxes.iter().any(|b| b.label == "Restart"));
        assert!(logon.xp_cancel_turn_off());
        assert_eq!(logon.stage, LogonStage::XpWelcome);

        // Clicking passwordless Guest signs in immediately on WinXP.
        let res = logon.select_user(2);
        assert_eq!(res, LogonResult::Authenticated { user_id: 2 });
        assert_eq!(logon.stage, LogonStage::SignedIn { user_id: 2 });
    }

    #[test]
    fn test_lock_screen_dismiss_to_signin_and_failed_password_shake_hint() {
        let mut logon = LogonUiState::new(WindowsEdition::Win11, sample_users());
        assert_eq!(logon.stage, LogonStage::LockScreen);
        logon.set_clock("09:41", "Saturday, December 12");
        logon.add_quick_status_badge(QuickStatusBadge {
            app_id: "mail".to_string(),
            label: "Mail".to_string(),
            count: 3,
            detail_text: Some("3 unread messages".to_string()),
        });

        let lock_boxes = logon.layout_boxes(sample_viewport());
        assert!(lock_boxes.iter().any(|b| b.id == "lock_clock" && b.label.contains("09:41")));
        assert!(lock_boxes.iter().any(|b| b.id == "lock_badge_mail" && b.label == "Mail: 3"));

        // Slide up to dismiss Lock Screen.
        assert!(logon.dismiss_lock_screen());
        logon.tick(300);
        assert_eq!(logon.stage, LogonStage::SignIn);

        // Switch to Password mode and enter wrong password.
        logon.set_credential_kind(AuthCredentialKind::Password);
        for ch in "wrong".chars() {
            logon.type_char(ch);
        }
        let fail = logon.submit_credential();
        match fail {
            LogonResult::Failed { attempts, hint, .. } => {
                assert_eq!(attempts, 1);
                assert_eq!(hint.as_deref(), Some("classic IRC joke"));
            }
            other => panic!("expected Failed, got {:?}", other),
        }
        assert!(logon.show_password_hint);
        assert!(logon.shake_timer_ms > 0);
        assert_ne!(logon.shake_offset_px(), 0);

        // Shake settles back to 0 after animation completes.
        logon.tick(500);
        assert_eq!(logon.shake_offset_px(), 0);

        // Sign-In screen includes bottom-left user switcher and bottom-right utilities.
        let signin_boxes = logon.layout_boxes(sample_viewport());
        assert!(signin_boxes.iter().any(|b| b.id == "switcher_user_1"));
        assert!(signin_boxes.iter().any(|b| b.id == "switcher_user_2"));
        assert!(signin_boxes.iter().any(|b| b.id == "utility_network"));
        assert!(signin_boxes.iter().any(|b| b.id == "utility_ease_of_access"));
        assert!(signin_boxes.iter().any(|b| b.id == "utility_power"));

        // Enter correct password -> SignedIn.
        for ch in "hunter2".chars() {
            logon.type_char(ch);
        }
        assert_eq!(
            logon.submit_credential(),
            LogonResult::Authenticated { user_id: 1 }
        );
        assert_eq!(logon.stage, LogonStage::SignedIn { user_id: 1 });
    }

    #[test]
    fn test_lock_screen_drag_gesture_and_pin_signin() {
        let mut logon = LogonUiState::new(WindowsEdition::Win10, sample_users());
        assert!(!logon.drag_lock_screen(100, 720));
        assert_eq!(logon.stage, LogonStage::LockScreen);
        assert!(logon.drag_lock_screen(300, 720));
        assert_eq!(logon.stage, LogonStage::SignIn);

        // PIN mode ignores non-digits and accepts valid PIN.
        logon.set_credential_kind(AuthCredentialKind::Pin);
        for ch in "1a3b3c7".chars() {
            logon.type_char(ch);
        }
        assert_eq!(logon.input_buffer, "1337");
        assert_eq!(
            logon.submit_credential(),
            LogonResult::Authenticated { user_id: 1 }
        );
    }

    #[test]
    fn test_uac_verified_vs_unknown_publisher_and_details() {
        let verified_req = UacRequest {
            app_name: "Visual Studio Installer".to_string(),
            publisher_trust: PublisherTrust::Verified {
                publisher: "Microsoft Corporation".to_string(),
                certificate_issuer: "Microsoft Code Signing PCA 2011".to_string(),
                thumbprint: "AA:BB:CC:DD".to_string(),
            },
            file_origin: "Hard drive on this computer".to_string(),
            command_line: "\"C:\\Program Files\\VS\\setup.exe\" --elevate".to_string(),
            is_windows_setting: false,
            requires_admin_credentials: false,
        };
        let mut uac_v = UacPromptState::new(WindowsEdition::Win11, UacLevel::Default, verified_req);
        assert_eq!(uac_v.header_style, UacHeaderStyle::BlueVerified);
        assert_eq!(uac_v.header_color(), Rgba::rgb(0x00, 0x5A, 0x9E));
        assert!(uac_v.secure_desktop_active);
        assert!(uac_v.dim_secure_desktop);
        assert_eq!(
            uac_v.prompt_question(),
            "Do you want to allow this app to make changes to your device?"
        );
        assert!(uac_v.detail_lines().is_empty());
        uac_v.toggle_details();
        let details = uac_v.detail_lines();
        assert!(details.iter().any(|l| l.contains("setup.exe")));
        assert!(details.iter().any(|l| l.contains("AA:BB:CC:DD")));
        assert_eq!(uac_v.approve(), UacDecision::Approved);
        assert!(!uac_v.secure_desktop_active);

        let unknown_req = UacRequest {
            app_name: "unsigned_tool.exe".to_string(),
            publisher_trust: PublisherTrust::Unknown,
            file_origin: "Downloaded from the Internet".to_string(),
            command_line: "C:\\Downloads\\unsigned_tool.exe".to_string(),
            is_windows_setting: false,
            requires_admin_credentials: false,
        };
        let mut uac_u = UacPromptState::new(WindowsEdition::Win10, UacLevel::AlwaysNotify, unknown_req);
        assert_eq!(uac_u.header_style, UacHeaderStyle::AmberUnknown);
        assert_eq!(uac_u.header_color(), Rgba::rgb(0xD8, 0x96, 0x00));
        assert_eq!(uac_u.publisher_line(), "Publisher: Unknown");
        assert_eq!(uac_u.deny(), UacDecision::Denied);
    }

    #[test]
    fn test_uac_levels_dimming_and_auto_elevation() {
        let os_setting = UacRequest {
            app_name: "Device Manager".to_string(),
            publisher_trust: PublisherTrust::WindowsComponent {
                component_name: "mmc.exe".to_string(),
            },
            file_origin: "Hard drive on this computer".to_string(),
            command_line: "C:\\Windows\\System32\\mmc.exe devmgmt.msc".to_string(),
            is_windows_setting: true,
            requires_admin_credentials: false,
        };

        // Default auto-elevates Windows settings, AlwaysNotify prompts.
        let def_uac = UacPromptState::new(WindowsEdition::Win11, UacLevel::Default, os_setting.clone());
        assert_eq!(def_uac.decision, UacDecision::AutoElevated);
        let strict_uac =
            UacPromptState::new(WindowsEdition::Win11, UacLevel::AlwaysNotify, os_setting.clone());
        assert_eq!(strict_uac.decision, UacDecision::Pending);
        assert!(strict_uac.dim_secure_desktop);

        // DefaultNoDim prompts for non-OS apps without dimming Secure Desktop.
        let mut app_req = os_setting.clone();
        app_req.is_windows_setting = false;
        let nodim = UacPromptState::new(WindowsEdition::Win10, UacLevel::DefaultNoDim, app_req.clone());
        assert_eq!(nodim.decision, UacDecision::Pending);
        assert!(!nodim.dim_secure_desktop);

        // NeverNotify auto-elevates everything.
        let never = UacPromptState::new(WindowsEdition::Win10, UacLevel::NeverNotify, app_req);
        assert_eq!(never.decision, UacDecision::AutoElevated);

        // Secure Desktop dimming darkens pixels on active dim prompt.
        let white = RgbaSurface::solid(4, 4, Rgba::rgb(255, 255, 255));
        let dimmed = strict_uac.render_secure_desktop_backdrop(&white);
        let px = dimmed.get_pixel(0, 0).expect("pixel exists");
        assert!(px.r < 120 && px.g < 120 && px.b < 120);
    }

    #[test]
    fn test_toast_queue_max_three_visible_and_overflow_promotion() {
        let mut mgr = ToastNotificationManager::new(WindowsEdition::Win11);
        let mut ids = Vec::new();
        for i in 1..=5 {
            let mut input = ToastInput::new("app.mail", "Mail", format!("Message {}", i));
            input.body_lines.push(format!("Body line {}", i));
            input.actions.push(ToastAction::new("open", "Open"));
            input.duration_ms = 3_000;
            ids.push(mgr.enqueue(input, i * 100));
        }

        assert_eq!(mgr.visible.len(), MAX_VISIBLE_TOASTS);
        assert_eq!(mgr.pending_queue.len(), 2);

        // Layout rects stack bottom-right above taskbar.
        mgr.tick(200);
        let rects = mgr.layout_rects(sample_viewport());
        assert_eq!(rects.len(), 3);
        assert!(rects[0].1.y > rects[1].1.y);
        assert!(rects[1].1.y > rects[2].1.y);

        // Invoke action on first toast -> promotes #4.
        assert!(mgr.invoke_action(ids[0], "open"));
        assert_eq!(mgr.visible.len(), 3);
        assert_eq!(mgr.pending_queue.len(), 1);
        assert_eq!(mgr.visible[2].id, ids[3]);

        // Dismiss #2 -> promotes #5.
        assert!(mgr.dismiss(ids[1]));
        assert_eq!(mgr.visible.len(), 3);
        assert_eq!(mgr.pending_queue.len(), 0);
        assert_eq!(mgr.visible[2].id, ids[4]);

        // Timeout clears remaining visible toasts into history archive.
        mgr.tick(3_500);
        assert!(mgr.visible.is_empty());
        assert_eq!(mgr.history_archive.len(), 5);
    }

    #[test]
    fn test_toast_focus_assist_priority_and_alarms_only() {
        let mut mgr = ToastNotificationManager::new(WindowsEdition::Win10);
        mgr.set_focus_assist(FocusAssistMode::PriorityOnly);
        mgr.add_priority_app("app.teams");

        let normal = ToastInput::new("app.news", "News", "Breaking");
        let priority_app = ToastInput::new("app.teams", "Teams", "Standup");
        let mut alarm = ToastInput::new("app.clock", "Alarms & Clock", "Wake up");
        alarm.priority = ToastPriority::Alarm;

        mgr.enqueue(normal, 10);
        mgr.enqueue(priority_app, 20);
        mgr.enqueue(alarm.clone(), 30);

        // News suppressed to history; Teams and Alarm visible.
        assert_eq!(mgr.visible.len(), 2);
        assert_eq!(mgr.suppressed_count, 1);
        assert_eq!(mgr.history_archive.len(), 1);
        assert_eq!(mgr.history_archive[0].app_id, "app.news");

        // Switch to AlarmsOnly: only Alarm gets through.
        mgr.set_focus_assist(FocusAssistMode::AlarmsOnly);
        let mut prio = ToastInput::new("app.teams", "Teams", "Direct ping");
        prio.priority = ToastPriority::Priority;
        mgr.enqueue(prio, 40);
        assert_eq!(mgr.visible.len(), 2);
        assert_eq!(mgr.suppressed_count, 2);

        mgr.enqueue(alarm, 50);
        assert_eq!(mgr.visible.len(), 3);
    }

    #[test]
    fn test_clipboard_history_pin_clear_all_delete_and_paste() {
        let mut overlay = ClipboardEmojiOverlay::new(WindowsEdition::Win11);
        overlay.max_clipboard_entries = 3;

        let id1 = overlay.push_text("first", 1);
        let id2 = overlay.push_text("second", 2);
        let id3 = overlay.push_text("third", 3);
        assert_eq!(overlay.toggle_pin(id1), Some(true));

        // Pushing a 4th item evicts oldest UNPINNED (id2), preserving pinned id1.
        let id4 = overlay.push_text("fourth", 4);
        assert_eq!(overlay.clipboard_entries.len(), 3);
        assert!(overlay.clipboard_entries.iter().any(|e| e.id == id1));
        assert!(!overlay.clipboard_entries.iter().any(|e| e.id == id2));
        assert!(overlay.clipboard_entries.iter().any(|e| e.id == id3));
        assert!(overlay.clipboard_entries.iter().any(|e| e.id == id4));

        // Clear all preserves pinned entries.
        overlay.clear_all();
        assert_eq!(overlay.clipboard_entries.len(), 1);
        assert_eq!(overlay.clipboard_entries[0].id, id1);

        // Open Win+V, paste-and-close returns content and closes overlay.
        overlay.open_clipboard();
        assert!(overlay.open);
        let pasted = overlay.paste_entry(id1);
        assert_eq!(pasted, Some(ClipboardContent::Text("first".to_string())));
        assert!(!overlay.open);

        // Explicit delete removes even a pinned item.
        assert!(overlay.delete_entry(id1));
        assert!(overlay.clipboard_entries.is_empty());
    }

    #[test]
    fn test_emoji_kaomoji_symbol_picker_search_and_mru() {
        let mut overlay = ClipboardEmojiOverlay::new(WindowsEdition::Win11);
        overlay.open_emoji();
        assert!(overlay.open);
        assert_eq!(overlay.active_tab, PickerTab::Emoji);

        overlay.set_search_query("rocket");
        let hits = overlay.filtered_glyphs();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].glyph, "\u{1F680}");

        // Select emoji -> recorded in recently_used.
        assert_eq!(
            overlay.select_glyph("\u{1F680}"),
            Some("\u{1F680}".to_string())
        );

        // Switch to Kaomoji tab and search shrug.
        overlay.set_tab(PickerTab::Kaomoji);
        overlay.set_search_query("shrug");
        let khits = overlay.filtered_glyphs();
        assert_eq!(khits.len(), 1);
        let shrug = khits[0].glyph.clone();
        assert_eq!(overlay.select_glyph(&shrug), Some(shrug.clone()));

        // Switch to Symbols tab and search infinity.
        overlay.set_tab(PickerTab::Symbols);
        overlay.set_search_query("infinity");
        let shits = overlay.filtered_glyphs();
        assert_eq!(shits.len(), 1);
        assert_eq!(shits[0].glyph, "∞");

        // MRU order has shrug most recent, then rocket.
        assert_eq!(overlay.recently_used[0], shrug);
        assert_eq!(overlay.recently_used[1], "\u{1F680}");
    }

    #[test]
    fn test_screen_snip_rectangular_crop_and_clipboard_push() {
        // Create a 16x16 desktop with a distinctive 4x4 red square at (6, 4).
        let mut desktop = RgbaSurface::solid(16, 16, Rgba::rgb(20, 40, 80));
        for y in 4..8 {
            for x in 6..10 {
                desktop.set_pixel(x, y, Rgba::rgb(250, 10, 20));
            }
        }

        let mut snip = ScreenSnipOverlay::new(WindowsEdition::Win11);
        let mut clip = ClipboardEmojiOverlay::new(WindowsEdition::Win11);

        snip.activate(desktop, vec![Rect::new(2, 2, 10, 10)]);
        assert!(snip.is_active());
        let toolbar = snip.toolbar_boxes(sample_viewport());
        assert_eq!(toolbar.len(), 5);
        assert_eq!(toolbar[0].label, "Rectangular Snip");
        assert_eq!(toolbar[4].label, "Close");

        // Drag in reverse (bottom-right to top-left) over the 4x4 red square.
        snip.pointer_down(10, 8);
        snip.pointer_move(8, 6);
        let capture = snip
            .pointer_up_to_clipboard(6, 4, &mut clip, 900)
            .expect("capture succeeds");

        assert_eq!(capture.mode, SnipMode::Rectangular);
        assert_eq!(capture.region, Rect::new(6, 4, 4, 4));
        assert_eq!(capture.surface.width, 4);
        assert_eq!(capture.surface.height, 4);
        assert_eq!(
            capture.surface.get_pixel(0, 0),
            Some(Rgba::rgb(250, 10, 20))
        );
        assert_eq!(
            capture.surface.get_pixel(3, 3),
            Some(Rgba::rgb(250, 10, 20))
        );

        // Verify the cropped RGBA image was pushed directly into Clipboard History.
        assert_eq!(clip.clipboard_entries.len(), 1);
        match &clip.clipboard_entries[0].content {
            ClipboardContent::Image { label, surface } => {
                assert_eq!(label, "Screen Snip (4x4)");
                assert_eq!(surface, &capture.surface);
            }
            other => panic!("expected Image clipboard entry, got {:?}", other),
        }
    }

    #[test]
    fn test_screen_snip_window_and_fullscreen_modes() {
        let desktop = RgbaSurface::solid(20, 12, Rgba::rgb(100, 150, 200));
        let mut snip = ScreenSnipOverlay::new(WindowsEdition::Win10);
        let mut clip = ClipboardEmojiOverlay::new(WindowsEdition::Win10);

        let win_rect = Rect::new(4, 2, 8, 6);
        snip.activate(desktop.clone(), vec![win_rect]);
        snip.set_mode(SnipMode::Window);
        snip.pointer_move(6, 4);
        let cap = snip
            .pointer_up_to_clipboard(6, 4, &mut clip, 100)
            .expect("window capture");
        assert_eq!(cap.region, win_rect);
        assert_eq!(cap.surface.width, 8);
        assert_eq!(cap.surface.height, 6);

        // Fullscreen capture.
        snip.activate(desktop, vec![]);
        let full = snip
            .capture_fullscreen_to_clipboard(&mut clip, 200)
            .expect("fullscreen capture");
        assert_eq!(full.surface.width, 20);
        assert_eq!(full.surface.height, 12);
        assert_eq!(clip.clipboard_entries.len(), 2);
    }

    #[test]
    fn test_hardware_osd_win10_top_left_with_smtc_controls() {
        let mut osd = HardwareOsdState::new(WindowsEdition::Win10);
        assert_eq!(osd.style(), OsdStyle::TopLeftVerticalWithSmtc);

        osd.set_media_info(Some(SmtcMediaInfo {
            app_name: "Spotify".to_string(),
            title: "Midnight City".to_string(),
            artist: "M83".to_string(),
            album_art_id: "art_m83".to_string(),
            status: PlaybackStatus::Playing,
            can_previous: true,
            can_next: true,
        }));
        osd.adjust_volume(10);
        assert!(osd.visible);
        assert!(osd.shows_smtc_card());
        assert_eq!(osd.volume, 60);

        let boxes = osd.layout_boxes(sample_viewport());
        let bar = boxes.iter().find(|b| b.id == "osd_bar").expect("bar");
        let card = boxes.iter().find(|b| b.id == "smtc_card").expect("card");
        assert_eq!(bar.rect.x, 48);
        assert_eq!(bar.rect.y, 48);
        assert!(card.rect.x > bar.rect.right());
        assert!(boxes.iter().any(|b| b.id == "smtc_prev"));
        assert!(boxes.iter().any(|b| b.id == "smtc_play_pause" && b.label == "Pause"));
        assert!(boxes.iter().any(|b| b.id == "smtc_next"));

        // Toggle Play/Pause via SMTC command.
        assert_eq!(
            osd.send_media_command(MediaTransportCommand::PlayPause),
            Some(MediaTransportCommand::PlayPause)
        );
        assert_eq!(osd.media.as_ref().unwrap().status, PlaybackStatus::Paused);
    }

    #[test]
    fn test_hardware_osd_win11_bottom_center_pill_and_auto_fade() {
        let mut osd = HardwareOsdState::new(WindowsEdition::Win11);
        assert_eq!(osd.style(), OsdStyle::BottomCenterRoundedPill);

        osd.show_brightness(80);
        assert!(osd.visible);
        assert_eq!(osd.opacity, 1.0);

        let boxes = osd.layout_boxes(sample_viewport());
        assert_eq!(boxes.len(), 1);
        assert_eq!(boxes[0].id, "osd_pill");
        // Centered horizontally in 1280px viewport (200px pill -> x = 540).
        assert_eq!(boxes[0].rect.x, 540);
        assert!(boxes[0].rect.bottom() < sample_viewport().bottom() - 48);

        // Hold phase keeps opacity 1.0; fade phase interpolates down to 0.0 and hides.
        osd.tick(2_400);
        assert!(osd.visible);
        assert_eq!(osd.opacity, 1.0);

        osd.tick(150);
        assert!(osd.visible);
        assert!(osd.opacity > 0.4 && osd.opacity < 0.6);

        osd.tick(200);
        assert!(!osd.visible);
        assert_eq!(osd.opacity, 0.0);
    }

    #[test]
    fn test_ctrl_alt_del_security_screen_options_navigation_and_password_change() {
        let mut sec = SecurityOptionsScreen::new(WindowsEdition::Win11);
        sec.open();
        assert!(sec.active);

        let opts = sec.available_options();
        assert_eq!(
            opts,
            vec![
                SecurityOption::Lock,
                SecurityOption::SwitchUser,
                SecurityOption::SignOut,
                SecurityOption::ChangePassword,
                SecurityOption::TaskManager,
                SecurityOption::Cancel,
            ]
        );

        let boxes = sec.layout_boxes(sample_viewport());
        assert!(boxes.iter().any(|b| b.label == "Lock"));
        assert!(boxes.iter().any(|b| b.label == "Switch user"));
        assert!(boxes.iter().any(|b| b.label == "Sign out"));
        assert!(boxes.iter().any(|b| b.label == "Change a password"));
        assert!(boxes.iter().any(|b| b.label == "Task Manager"));
        assert!(boxes.iter().any(|b| b.label == "Cancel"));
        assert!(boxes.iter().any(|b| b.id == "sec_utility_network"));
        assert!(boxes.iter().any(|b| b.id == "sec_utility_ease_of_access"));
        assert!(boxes.iter().any(|b| b.id == "sec_utility_power"));

        // Navigate down 4 times -> Task Manager, then activate.
        for _ in 0..4 {
            sec.move_down();
        }
        assert_eq!(
            sec.activate_selected(),
            Some(SecurityScreenOutcome::OptionSelected(
                SecurityOption::TaskManager
            ))
        );
        assert!(!sec.active);

        // Reopen and test Change a password flow.
        sec.open();
        sec.select_option(SecurityOption::ChangePassword);
        assert!(sec.change_password.active);
        sec.change_password.old_password = "wrong".to_string();
        sec.change_password.new_password = "newpass".to_string();
        sec.change_password.confirm_password = "newpass".to_string();
        assert!(matches!(
            sec.submit_password_change("oldpass"),
            SecurityScreenOutcome::PasswordChangeError(_)
        ));

        sec.change_password.old_password = "oldpass".to_string();
        assert_eq!(
            sec.submit_password_change("oldpass"),
            SecurityScreenOutcome::PasswordChanged
        );
        assert!(!sec.change_password.active);

        // Trigger bottom-right Power Restart.
        let util = sec.trigger_utility(SystemUtilityAction::Power(PowerMenuAction::Restart));
        assert_eq!(
            util,
            Some(SecurityScreenOutcome::UtilityTriggered(
                SystemUtilityAction::Power(PowerMenuAction::Restart)
            ))
        );
    }

    #[test]
    fn test_system_overlays_manager_modal_priority() {
        let mut mgr = SystemOverlaysManager::new(
            WindowsEdition::Win11,
            sample_viewport(),
            sample_users(),
        );
        // Starts at Lock Screen.
        assert_eq!(mgr.top_layer(), ActiveOverlayLayer::LogonUi);

        // Ctrl+Alt+Del preempts even Logon UI.
        mgr.security_screen.open();
        assert_eq!(mgr.top_layer(), ActiveOverlayLayer::SecurityOptions);
        mgr.security_screen.close();

        // Sign in -> DesktopOverlays.
        mgr.logon.complete_lock_dismiss();
        mgr.logon.set_credential_kind(AuthCredentialKind::Pin);
        for ch in "1337".chars() {
            mgr.logon.type_char(ch);
        }
        assert_eq!(
            mgr.logon.submit_credential(),
            LogonResult::Authenticated { user_id: 1 }
        );
        assert_eq!(mgr.top_layer(), ActiveOverlayLayer::DesktopOverlays);

        // Screen Snip becomes top layer when active.
        mgr.snip
            .activate(RgbaSurface::solid(8, 8, Rgba::rgb(10, 10, 10)), vec![]);
        assert_eq!(mgr.top_layer(), ActiveOverlayLayer::ScreenSnip);

        // Pending UAC preempts Screen Snip.
        let req = UacRequest {
            app_name: "installer.exe".to_string(),
            publisher_trust: PublisherTrust::Unknown,
            file_origin: "Internet".to_string(),
            command_line: "installer.exe".to_string(),
            is_windows_setting: false,
            requires_admin_credentials: false,
        };
        assert_eq!(mgr.request_uac(UacLevel::Default, req), UacDecision::Pending);
        assert_eq!(mgr.top_layer(), ActiveOverlayLayer::UacConsent);
    }

    #[test]
    fn test_edition_capability_matrix() {
        assert!(WindowsEdition::WinXP.uses_xp_welcome());
        assert!(!WindowsEdition::WinXP.has_uac());
        assert!(!WindowsEdition::WinXP.has_lock_screen());

        assert!(WindowsEdition::WinVista.has_uac());
        assert!(!WindowsEdition::WinVista.has_toast_notifications());

        assert!(WindowsEdition::Win7.has_lock_screen());
        assert!(WindowsEdition::Win8_1.has_toast_notifications());
        assert!(WindowsEdition::Win8_1.uses_top_left_osd());

        assert!(WindowsEdition::Win10.has_clipboard_and_emoji_overlay());
        assert!(WindowsEdition::Win10.has_screen_snip_overlay());
        assert!(WindowsEdition::Win10.uses_top_left_osd());

        assert!(WindowsEdition::Win11.uses_win11_pill_osd());
        assert_eq!(WindowsEdition::Win11.taskbar_height(), 48);
    }
}
