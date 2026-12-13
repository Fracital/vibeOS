//! Authentic Windows Hardware Volume, Brightness, and SMTC Media Transport OSD.
//!
//! - Win 8.1 / Win 10: top-left vertical bar OSD paired with the System Media
//!   Transport Controls (SMTC) card (album art, title, artist, Previous /
//!   Play-Pause / Next).
//! - Win 11: bottom-center rounded horizontal pill OSD above the taskbar with
//!   smooth auto-fade timer.

use super::types::{OverlayLayoutBox, Rect, WindowsEdition};

/// Which hardware indicator is currently shown by the OSD.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OsdKind {
    Volume,
    Brightness,
    AirplaneMode,
}

/// Visual layout style determined by the Windows edition.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OsdStyle {
    /// Win 8.1 / Win 10 top-left vertical bar + optional SMTC media card.
    TopLeftVerticalWithSmtc,
    /// Win 11 bottom-center rounded horizontal pill.
    BottomCenterRoundedPill,
    /// Pre-Win8 editions (no shell hardware OSD).
    None,
}

/// SMTC playback state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlaybackStatus {
    Playing,
    Paused,
    Stopped,
}

/// Media transport commands on the SMTC card.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MediaTransportCommand {
    Previous,
    PlayPause,
    Next,
}

/// Metadata displayed in the SMTC media transport card alongside the Volume OSD.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SmtcMediaInfo {
    pub app_name: String,
    pub title: String,
    pub artist: String,
    pub album_art_id: String,
    pub status: PlaybackStatus,
    pub can_previous: bool,
    pub can_next: bool,
}

/// Hardware Volume / Brightness / SMTC Media Transport OSD state.
#[derive(Debug, Clone)]
pub struct HardwareOsdState {
    pub edition: WindowsEdition,
    pub visible: bool,
    pub kind: OsdKind,
    pub volume: u8,
    pub muted: bool,
    pub brightness: u8,
    pub airplane_mode: bool,
    pub media: Option<SmtcMediaInfo>,
    pub hold_duration_ms: u32,
    pub fade_duration_ms: u32,
    pub elapsed_ms: u32,
    pub opacity: f32,
    pub last_media_command: Option<MediaTransportCommand>,
}

impl HardwareOsdState {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            visible: false,
            kind: OsdKind::Volume,
            volume: 50,
            muted: false,
            brightness: 75,
            airplane_mode: false,
            media: None,
            hold_duration_ms: 2_400,
            fade_duration_ms: 300,
            elapsed_ms: 0,
            opacity: 0.0,
            last_media_command: None,
        }
    }

    /// Returns the edition-authentic OSD presentation style.
    pub fn style(&self) -> OsdStyle {
        if self.edition.uses_win11_pill_osd() {
            OsdStyle::BottomCenterRoundedPill
        } else if self.edition.uses_top_left_osd() {
            OsdStyle::TopLeftVerticalWithSmtc
        } else {
            OsdStyle::None
        }
    }

    fn trigger(&mut self, kind: OsdKind) {
        self.kind = kind;
        if self.style() == OsdStyle::None {
            self.visible = false;
            self.opacity = 0.0;
            return;
        }
        self.visible = true;
        self.elapsed_ms = 0;
        self.opacity = 1.0;
    }

    /// Sets volume (0..=100) and mute state, displaying the OSD and resetting auto-fade.
    pub fn show_volume(&mut self, level: u8, muted: bool) {
        self.volume = level.min(100);
        self.muted = muted;
        self.trigger(OsdKind::Volume);
    }

    /// Adjusts volume by `delta` (clamped to 0..=100) and unmutes if raised above zero.
    pub fn adjust_volume(&mut self, delta: i16) {
        let next = (self.volume as i16 + delta).clamp(0, 100) as u8;
        self.volume = next;
        if delta > 0 && self.muted {
            self.muted = false;
        }
        self.trigger(OsdKind::Volume);
    }

    /// Toggles audio mute and displays the Volume OSD.
    pub fn toggle_mute(&mut self) {
        self.muted = !self.muted;
        self.trigger(OsdKind::Volume);
    }

    /// Sets screen brightness (0..=100) and displays the Brightness OSD.
    pub fn show_brightness(&mut self, level: u8) {
        self.brightness = level.min(100);
        self.trigger(OsdKind::Brightness);
    }

    /// Adjusts screen brightness by `delta` (clamped to 0..=100).
    pub fn adjust_brightness(&mut self, delta: i16) {
        self.brightness = (self.brightness as i16 + delta).clamp(0, 100) as u8;
        self.trigger(OsdKind::Brightness);
    }

    /// Toggles airplane mode and shows the OSD.
    pub fn toggle_airplane_mode(&mut self) {
        self.airplane_mode = !self.airplane_mode;
        self.trigger(OsdKind::AirplaneMode);
    }

    /// Sets or clears active SMTC media session metadata.
    pub fn set_media_info(&mut self, info: Option<SmtcMediaInfo>) {
        self.media = info;
    }

    /// Returns true if the SMTC card should appear beside the OSD.
    pub fn shows_smtc_card(&self) -> bool {
        self.visible
            && self.style() == OsdStyle::TopLeftVerticalWithSmtc
            && self.kind == OsdKind::Volume
            && self.media.is_some()
    }

    /// Sends a Prev / Play-Pause / Next command to the active SMTC session and resets the fade timer.
    pub fn send_media_command(&mut self, cmd: MediaTransportCommand) -> Option<MediaTransportCommand> {
        let media = self.media.as_mut()?;
        match cmd {
            MediaTransportCommand::Previous if !media.can_previous => return None,
            MediaTransportCommand::Next if !media.can_next => return None,
            MediaTransportCommand::PlayPause => {
                media.status = match media.status {
                    PlaybackStatus::Playing => PlaybackStatus::Paused,
                    PlaybackStatus::Paused | PlaybackStatus::Stopped => PlaybackStatus::Playing,
                };
            }
            MediaTransportCommand::Previous | MediaTransportCommand::Next => {}
        }
        self.last_media_command = Some(cmd);
        if self.visible {
            self.elapsed_ms = 0;
            self.opacity = 1.0;
        }
        Some(cmd)
    }

    /// Advances the auto-fade timer by `dt_ms`.
    pub fn tick(&mut self, dt_ms: u32) {
        if !self.visible {
            return;
        }
        self.elapsed_ms = self.elapsed_ms.saturating_add(dt_ms);
        let total = self.hold_duration_ms.saturating_add(self.fade_duration_ms);
        if self.elapsed_ms >= total {
            self.visible = false;
            self.opacity = 0.0;
        } else if self.elapsed_ms > self.hold_duration_ms && self.fade_duration_ms > 0 {
            let fade_elapsed = self.elapsed_ms - self.hold_duration_ms;
            let remaining = self.fade_duration_ms.saturating_sub(fade_elapsed);
            self.opacity = (remaining as f32) / (self.fade_duration_ms as f32);
        } else {
            self.opacity = 1.0;
        }
    }

    /// Computes layout geometry for the OSD bar/pill and optional SMTC media card.
    pub fn layout_boxes(&self, viewport: Rect) -> Vec<OverlayLayoutBox> {
        if !self.visible {
            return Vec::new();
        }
        let mut boxes = Vec::new();
        match self.style() {
            OsdStyle::TopLeftVerticalWithSmtc => {
                let bar_rect = Rect::new(viewport.x + 48, viewport.y + 48, 56, 152);
                let label = match self.kind {
                    OsdKind::Volume => {
                        if self.muted {
                            "Volume (Muted)".to_string()
                        } else {
                            format!("Volume {}", self.volume)
                        }
                    }
                    OsdKind::Brightness => format!("Brightness {}", self.brightness),
                    OsdKind::AirplaneMode => format!(
                        "Airplane mode {}",
                        if self.airplane_mode { "On" } else { "Off" }
                    ),
                };
                boxes.push(OverlayLayoutBox::new(
                    "osd_bar",
                    label,
                    bar_rect,
                    true,
                    false,
                ));
                if let Some(media) = &self.media {
                    if self.kind == OsdKind::Volume {
                        let card_rect = Rect::new(bar_rect.right() + 8, bar_rect.y, 312, 152);
                        boxes.push(OverlayLayoutBox::new(
                            "smtc_card",
                            format!("{} - {}", media.title, media.artist),
                            card_rect,
                            true,
                            false,
                        ));
                        boxes.push(OverlayLayoutBox::new(
                            "smtc_prev",
                            "Previous",
                            Rect::new(card_rect.x + 112, card_rect.bottom() - 44, 40, 32),
                            media.can_previous,
                            false,
                        ));
                        boxes.push(OverlayLayoutBox::new(
                            "smtc_play_pause",
                            if media.status == PlaybackStatus::Playing {
                                "Pause"
                            } else {
                                "Play"
                            },
                            Rect::new(card_rect.x + 160, card_rect.bottom() - 44, 40, 32),
                            true,
                            false,
                        ));
                        boxes.push(OverlayLayoutBox::new(
                            "smtc_next",
                            "Next",
                            Rect::new(card_rect.x + 208, card_rect.bottom() - 44, 40, 32),
                            media.can_next,
                            false,
                        ));
                    }
                }
            }
            OsdStyle::BottomCenterRoundedPill => {
                let pill_w = 200;
                let pill_h = 52;
                let x = viewport.x + (viewport.width - pill_w) / 2;
                let y = viewport.bottom() - self.edition.taskbar_height() - pill_h - 16;
                let label = match self.kind {
                    OsdKind::Volume => {
                        if self.muted {
                            "Volume 0 (Muted)".to_string()
                        } else {
                            format!("Volume {}", self.volume)
                        }
                    }
                    OsdKind::Brightness => format!("Brightness {}", self.brightness),
                    OsdKind::AirplaneMode => format!(
                        "Airplane mode {}",
                        if self.airplane_mode { "On" } else { "Off" }
                    ),
                };
                boxes.push(OverlayLayoutBox::new(
                    "osd_pill",
                    label,
                    Rect::new(x, y, pill_w, pill_h),
                    true,
                    false,
                ));
            }
            OsdStyle::None => {}
        }
        boxes
    }
}
