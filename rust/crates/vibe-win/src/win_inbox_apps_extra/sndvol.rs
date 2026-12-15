//! `sndvol32.exe` / `sndvol.exe`: Windows Volume Control and Volume Mixer.
//!
//! Implements classic mixer channels (Master, Wave, SW Synth, CD, Microphone),
//! L/R stereo balance, mute, per-application WASAPI-style volume sessions,
//! interactive mouse/keyboard input, and RGBA32 rendering through
//! `crate::ported::text_render`.

use crate::ported::text_render::{TextStyle, draw_text_rgba32, measure_text_px};
use std::collections::BTreeMap;

/// Default profile identity displayed in Volume Mixer.
pub const SNDVOL_OWNER_NAME: &str = "Darcy Reed";
pub const SNDVOL_OWNER_EMAIL: &str = "darcy.reed@vibeos.local";
pub const SNDVOL_USER_PROFILE: &str = r"C:\Users\user";

/// Classic `sndvol32.exe` mixer channel identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum MixerChannelId {
    Master,
    Wave,
    SwSynth,
    CdPlayer,
    Microphone,
}

impl MixerChannelId {
    pub const ALL: [MixerChannelId; 5] = [
        MixerChannelId::Master,
        MixerChannelId::Wave,
        MixerChannelId::SwSynth,
        MixerChannelId::CdPlayer,
        MixerChannelId::Microphone,
    ];

    pub fn display_name(self) -> &'static str {
        match self {
            MixerChannelId::Master => "Volume Control",
            MixerChannelId::Wave => "Wave",
            MixerChannelId::SwSynth => "SW Synth",
            MixerChannelId::CdPlayer => "CD Player",
            MixerChannelId::Microphone => "Microphone",
        }
    }
}

/// State of an individual hardware mixer channel.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MixerChannel {
    pub id: MixerChannelId,
    /// Volume level from 0 to 100.
    pub volume_pct: u8,
    /// Stereo balance from -100 (full left) to +100 (full right).
    pub balance: i8,
    pub muted: bool,
}

impl MixerChannel {
    pub fn new(id: MixerChannelId, volume_pct: u8) -> Self {
        Self {
            id,
            volume_pct: volume_pct.min(100),
            balance: 0,
            muted: false,
        }
    }

    /// Computes effective `(left_pct, right_pct)` after mute and stereo balance.
    pub fn effective_lr_pct(&self) -> (u8, u8) {
        if self.muted || self.volume_pct == 0 {
            return (0, 0);
        }
        let base = self.volume_pct as i32;
        let bal = self.balance.clamp(-100, 100) as i32;
        let left = if bal > 0 {
            (base * (100 - bal)) / 100
        } else {
            base
        };
        let right = if bal < 0 {
            (base * (100 + bal)) / 100
        } else {
            base
        };
        (left.clamp(0, 100) as u8, right.clamp(0, 100) as u8)
    }
}

/// Modern `sndvol.exe` per-application audio session.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AppAudioSession {
    pub pid: u32,
    pub app_name: String,
    pub volume_pct: u8,
    pub muted: bool,
    pub peak_level_pct: u8,
}

/// Combined `sndvol32.exe` / `sndvol.exe` state.
#[derive(Debug, Clone)]
pub struct SndVolApp {
    pub device_name: String,
    pub channels: BTreeMap<MixerChannelId, MixerChannel>,
    pub app_sessions: BTreeMap<u32, AppAudioSession>,
    pub owner_name: String,
    pub owner_email: String,
    pub user_profile: String,
    pub active_tab: usize,
    pub selected_channel: MixerChannelId,
    pub selected_app_pid: u32,
    pub status_message: String,
}

impl Default for SndVolApp {
    fn default() -> Self {
        Self::new()
    }
}

impl SndVolApp {
    pub fn new() -> Self {
        let mut channels = BTreeMap::new();
        channels.insert(
            MixerChannelId::Master,
            MixerChannel::new(MixerChannelId::Master, 80),
        );
        channels.insert(
            MixerChannelId::Wave,
            MixerChannel::new(MixerChannelId::Wave, 100),
        );
        channels.insert(
            MixerChannelId::SwSynth,
            MixerChannel::new(MixerChannelId::SwSynth, 75),
        );
        channels.insert(
            MixerChannelId::CdPlayer,
            MixerChannel::new(MixerChannelId::CdPlayer, 70),
        );
        let mut mic = MixerChannel::new(MixerChannelId::Microphone, 60);
        mic.muted = true;
        channels.insert(MixerChannelId::Microphone, mic);

        let mut app_sessions = BTreeMap::new();
        app_sessions.insert(
            4,
            AppAudioSession {
                pid: 4,
                app_name: "System Sounds".to_string(),
                volume_pct: 100,
                muted: false,
                peak_level_pct: 0,
            },
        );

        Self {
            device_name: "Speakers (High Definition Audio Device)".to_string(),
            channels,
            app_sessions,
            owner_name: SNDVOL_OWNER_NAME.to_string(),
            owner_email: SNDVOL_OWNER_EMAIL.to_string(),
            user_profile: SNDVOL_USER_PROFILE.to_string(),
            active_tab: 0,
            selected_channel: MixerChannelId::Master,
            selected_app_pid: 4,
            status_message: "Volume Control: 80% (L 80% / R 80%)".to_string(),
        }
    }

    pub fn set_channel_volume(&mut self, id: MixerChannelId, volume_pct: u8) {
        if let Some(ch) = self.channels.get_mut(&id) {
            ch.volume_pct = volume_pct.min(100);
        }
    }

    pub fn set_channel_balance(&mut self, id: MixerChannelId, balance: i8) {
        if let Some(ch) = self.channels.get_mut(&id) {
            ch.balance = balance.clamp(-100, 100);
        }
    }

    pub fn set_channel_mute(&mut self, id: MixerChannelId, muted: bool) {
        if let Some(ch) = self.channels.get_mut(&id) {
            ch.muted = muted;
        }
    }

    pub fn upsert_app_session(&mut self, pid: u32, app_name: &str, volume_pct: u8) {
        self.app_sessions.insert(
            pid,
            AppAudioSession {
                pid,
                app_name: app_name.to_string(),
                volume_pct: volume_pct.min(100),
                muted: false,
                peak_level_pct: 0,
            },
        );
    }

    pub fn set_app_mute(&mut self, pid: u32, muted: bool) -> bool {
        if let Some(s) = self.app_sessions.get_mut(&pid) {
            s.muted = muted;
            true
        } else {
            false
        }
    }

    /// Computes effective stereo `(left, right)` percentage for a per-app session,
    /// attenuated by Master volume, Master mute, and Master L/R balance.
    pub fn effective_app_output_lr(&self, pid: u32) -> Option<(u8, u8)> {
        let session = self.app_sessions.get(&pid)?;
        if session.muted {
            return Some((0, 0));
        }
        let master = self.channels.get(&MixerChannelId::Master)?;
        let (ml, mr) = master.effective_lr_pct();
        let l = ((ml as u16 * session.volume_pct as u16) / 100) as u8;
        let r = ((mr as u16 * session.volume_pct as u16) / 100) as u8;
        Some((l, r))
    }

    fn update_channel_status(&mut self, id: MixerChannelId) {
        if let Some(ch) = self.channels.get(&id) {
            let (l, r) = ch.effective_lr_pct();
            let mute_str = if ch.muted { " [Muted]" } else { "" };
            self.status_message = format!(
                "{}: {}%{} (L {}% / R {}%, Bal {:+})",
                id.display_name(),
                ch.volume_pct,
                mute_str,
                l,
                r,
                ch.balance
            );
        }
    }

    fn update_app_status(&mut self, pid: u32) {
        if let Some(s) = self.app_sessions.get(&pid) {
            let mute_str = if s.muted { " [Muted]" } else { "" };
            self.status_message = format!(
                "{} (PID {}): {}%{}",
                s.app_name, s.pid, s.volume_pct, mute_str
            );
        }
    }

    /// Handles a mouse click at `(x, y)` inside a `width x height` viewport.
    pub fn handle_mouse_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> bool {
        let w = width.max(520) as i32;
        let h = height.max(360) as i32;

        // Tab bar at y = 40..66
        if (40..66).contains(&y) {
            if (14..134).contains(&x) {
                self.active_tab = 0;
                self.update_channel_status(self.selected_channel);
                return true;
            }
            if (140..260).contains(&x) {
                self.active_tab = 1;
                if let Some(&first_pid) = self.app_sessions.keys().next() {
                    if !self.app_sessions.contains_key(&self.selected_app_pid) {
                        self.selected_app_pid = first_pid;
                    }
                }
                self.update_app_status(self.selected_app_pid);
                return true;
            }
        }

        let strip_y = 74;
        let strip_h = (h - strip_y - 28).max(220);
        let bal_y = strip_y + 34;
        let slider_top = strip_y + 68;
        let slider_h = (strip_h - 126).max(90);
        let mute_y = strip_y + strip_h - 32;

        if self.active_tab == 0 {
            let count = MixerChannelId::ALL.len() as i32;
            let strip_w = ((w - 28) / count).max(88);
            for (idx, &id) in MixerChannelId::ALL.iter().enumerate() {
                let sx = 14 + (idx as i32) * strip_w;
                if (sx..sx + strip_w - 6).contains(&x) && (strip_y..strip_y + strip_h).contains(&y) {
                    self.selected_channel = id;
                    // Balance slider track (bal_y..bal_y + 20)
                    let bal_x0 = sx + 12;
                    let bal_w = (strip_w - 30).max(40);
                    if (bal_y - 4..bal_y + 18).contains(&y) && (bal_x0..bal_x0 + bal_w).contains(&x)
                    {
                        let rel = ((x - bal_x0) as f32 / (bal_w - 1).max(1) as f32).clamp(0.0, 1.0);
                        let bal = ((rel * 200.0) - 100.0).round() as i8;
                        self.set_channel_balance(id, bal);
                        self.update_channel_status(id);
                        return true;
                    }
                    // Vertical volume slider track
                    if (slider_top..slider_top + slider_h).contains(&y) {
                        let rel = 1.0
                            - ((y - slider_top) as f32 / (slider_h - 1).max(1) as f32)
                                .clamp(0.0, 1.0);
                        let pct = (rel * 100.0).round() as u8;
                        self.set_channel_volume(id, pct);
                        self.update_channel_status(id);
                        return true;
                    }
                    // Mute checkbox
                    if (mute_y - 4..mute_y + 20).contains(&y) {
                        let next_muted = self.channels.get(&id).map(|c| !c.muted).unwrap_or(false);
                        self.set_channel_mute(id, next_muted);
                        self.update_channel_status(id);
                        return true;
                    }
                    self.update_channel_status(id);
                    return true;
                }
            }
        } else {
            let pids: Vec<u32> = self.app_sessions.keys().copied().collect();
            let strip_w = 116;
            for (idx, pid) in pids.into_iter().enumerate() {
                let sx = 14 + (idx as i32) * strip_w;
                if sx + strip_w - 6 > w {
                    break;
                }
                if (sx..sx + strip_w - 6).contains(&x) && (strip_y..strip_y + strip_h).contains(&y) {
                    self.selected_app_pid = pid;
                    if (slider_top..slider_top + slider_h).contains(&y) {
                        let rel = 1.0
                            - ((y - slider_top) as f32 / (slider_h - 1).max(1) as f32)
                                .clamp(0.0, 1.0);
                        let pct = (rel * 100.0).round() as u8;
                        if let Some(s) = self.app_sessions.get_mut(&pid) {
                            s.volume_pct = pct.min(100);
                        }
                        self.update_app_status(pid);
                        return true;
                    }
                    if (mute_y - 4..mute_y + 20).contains(&y) {
                        let next_muted = self
                            .app_sessions
                            .get(&pid)
                            .map(|s| !s.muted)
                            .unwrap_or(false);
                        self.set_app_mute(pid, next_muted);
                        self.update_app_status(pid);
                        return true;
                    }
                    self.update_app_status(pid);
                    return true;
                }
            }
        }

        false
    }

    /// Handles a Win32 virtual key press (`VK_*`).
    pub fn handle_keydown(&mut self, vk: u32) -> bool {
        match vk {
            // VK_TAB: switch between Device Mixer and Applications
            0x09 => {
                self.active_tab = 1 - self.active_tab;
                if self.active_tab == 0 {
                    self.update_channel_status(self.selected_channel);
                } else {
                    if let Some(&first_pid) = self.app_sessions.keys().next() {
                        if !self.app_sessions.contains_key(&self.selected_app_pid) {
                            self.selected_app_pid = first_pid;
                        }
                    }
                    self.update_app_status(self.selected_app_pid);
                }
                true
            }
            // VK_LEFT
            0x25 => {
                if self.active_tab == 0 {
                    let pos = MixerChannelId::ALL
                        .iter()
                        .position(|&c| c == self.selected_channel)
                        .unwrap_or(0);
                    if pos > 0 {
                        self.selected_channel = MixerChannelId::ALL[pos - 1];
                        self.update_channel_status(self.selected_channel);
                        return true;
                    }
                    false
                } else {
                    let pids: Vec<u32> = self.app_sessions.keys().copied().collect();
                    if let Some(pos) = pids.iter().position(|&p| p == self.selected_app_pid) {
                        if pos > 0 {
                            self.selected_app_pid = pids[pos - 1];
                            self.update_app_status(self.selected_app_pid);
                            return true;
                        }
                    }
                    false
                }
            }
            // VK_RIGHT
            0x27 => {
                if self.active_tab == 0 {
                    let pos = MixerChannelId::ALL
                        .iter()
                        .position(|&c| c == self.selected_channel)
                        .unwrap_or(0);
                    if pos + 1 < MixerChannelId::ALL.len() {
                        self.selected_channel = MixerChannelId::ALL[pos + 1];
                        self.update_channel_status(self.selected_channel);
                        return true;
                    }
                    false
                } else {
                    let pids: Vec<u32> = self.app_sessions.keys().copied().collect();
                    if let Some(pos) = pids.iter().position(|&p| p == self.selected_app_pid) {
                        if pos + 1 < pids.len() {
                            self.selected_app_pid = pids[pos + 1];
                            self.update_app_status(self.selected_app_pid);
                            return true;
                        }
                    }
                    false
                }
            }
            // VK_UP: increase volume by 5%
            0x26 => {
                if self.active_tab == 0 {
                    let cur = self
                        .channels
                        .get(&self.selected_channel)
                        .map(|c| c.volume_pct)
                        .unwrap_or(0);
                    self.set_channel_volume(self.selected_channel, cur.saturating_add(5).min(100));
                    self.update_channel_status(self.selected_channel);
                    true
                } else if let Some(s) = self.app_sessions.get_mut(&self.selected_app_pid) {
                    s.volume_pct = s.volume_pct.saturating_add(5).min(100);
                    let pid = self.selected_app_pid;
                    self.update_app_status(pid);
                    true
                } else {
                    false
                }
            }
            // VK_DOWN: decrease volume by 5%
            0x28 => {
                if self.active_tab == 0 {
                    let cur = self
                        .channels
                        .get(&self.selected_channel)
                        .map(|c| c.volume_pct)
                        .unwrap_or(0);
                    self.set_channel_volume(self.selected_channel, cur.saturating_sub(5));
                    self.update_channel_status(self.selected_channel);
                    true
                } else if let Some(s) = self.app_sessions.get_mut(&self.selected_app_pid) {
                    s.volume_pct = s.volume_pct.saturating_sub(5);
                    let pid = self.selected_app_pid;
                    self.update_app_status(pid);
                    true
                } else {
                    false
                }
            }
            // VK_SPACE or 'M': toggle mute
            0x20 | 0x4D => {
                if self.active_tab == 0 {
                    let next = self
                        .channels
                        .get(&self.selected_channel)
                        .map(|c| !c.muted)
                        .unwrap_or(false);
                    self.set_channel_mute(self.selected_channel, next);
                    self.update_channel_status(self.selected_channel);
                    true
                } else {
                    let next = self
                        .app_sessions
                        .get(&self.selected_app_pid)
                        .map(|s| !s.muted)
                        .unwrap_or(false);
                    if self.set_app_mute(self.selected_app_pid, next) {
                        self.update_app_status(self.selected_app_pid);
                        true
                    } else {
                        false
                    }
                }
            }
            // VK_OEM_4 '[': shift balance left
            0xDB => {
                if self.active_tab == 0 {
                    let bal = self
                        .channels
                        .get(&self.selected_channel)
                        .map(|c| c.balance)
                        .unwrap_or(0);
                    self.set_channel_balance(self.selected_channel, bal.saturating_sub(10));
                    self.update_channel_status(self.selected_channel);
                    true
                } else {
                    false
                }
            }
            // VK_OEM_6 ']': shift balance right
            0xDD => {
                if self.active_tab == 0 {
                    let bal = self
                        .channels
                        .get(&self.selected_channel)
                        .map(|c| c.balance)
                        .unwrap_or(0);
                    self.set_channel_balance(self.selected_channel, bal.saturating_add(10));
                    self.update_channel_status(self.selected_channel);
                    true
                } else {
                    false
                }
            }
            _ => false,
        }
    }

    /// Renders Volume Mixer (`sndvol.exe`) to RGBA32 using host TrueType text rendering.
    pub fn render_rgba32(&self, width: u32, height: u32) -> Vec<u8> {
        let w = width.max(520) as usize;
        let h = height.max(360) as usize;
        let mut buf = vec![0u8; w * h * 4];
        let wi = w as i32;
        let hi = h as i32;

        let bg = [0xF0, 0xF0, 0xF0, 0xFF];
        let surface = [0xFF, 0xFF, 0xFF, 0xFF];
        let border = [0xB4, 0xB4, 0xB4, 0xFF];
        let accent = [0x00, 0x67, 0xC0, 0xFF];
        let level_green = [0x2B, 0xA8, 0x4A, 0xFF];
        let fg = [0x1A, 0x1A, 0x1A, 0xFF];
        let muted_fg = [0x58, 0x58, 0x58, 0xFF];

        fill_rect(&mut buf, w, 0, 0, wi, hi, bg);

        // Header banner
        fill_rect(&mut buf, w, 0, 0, wi, 36, surface);
        fill_rect(&mut buf, w, 0, 35, wi, 1, border);
        draw_text_rgba32(
            &mut buf,
            w,
            14,
            9,
            "Volume Mixer",
            fg,
            TextStyle::bold(13.0),
            160,
        );
        let identity = format!(
            "{} | {} | {}",
            self.owner_name, self.owner_email, self.user_profile
        );
        draw_text_rgba32(
            &mut buf,
            w,
            150,
            11,
            &identity,
            muted_fg,
            TextStyle::regular(10.0),
            wi - 12,
        );

        // Tabs
        draw_tab(&mut buf, w, 14, 40, 120, 26, "Device Mixer", self.active_tab == 0, fg, accent);
        draw_tab(&mut buf, w, 140, 40, 120, 26, "Applications", self.active_tab == 1, fg, accent);
        draw_text_rgba32(
            &mut buf,
            w,
            274,
            47,
            &self.device_name,
            muted_fg,
            TextStyle::regular(10.0),
            wi - 12,
        );

        let strip_y = 74;
        let strip_h = (hi - strip_y - 28).max(220);
        let bal_y = strip_y + 34;
        let slider_top = strip_y + 68;
        let slider_h = (strip_h - 126).max(90);
        let mute_y = strip_y + strip_h - 32;

        if self.active_tab == 0 {
            let count = MixerChannelId::ALL.len() as i32;
            let strip_w = ((wi - 28) / count).max(88);
            for (idx, &id) in MixerChannelId::ALL.iter().enumerate() {
                let sx = 14 + (idx as i32) * strip_w;
                let sw = strip_w - 6;
                let selected = id == self.selected_channel;
                fill_rect(&mut buf, w, sx, strip_y, sw, strip_h, surface);
                stroke_rect(
                    &mut buf,
                    w,
                    sx,
                    strip_y,
                    sw,
                    strip_h,
                    if selected { accent } else { border },
                );

                draw_text_rgba32(
                    &mut buf,
                    w,
                    sx + 6,
                    strip_y + 8,
                    id.display_name(),
                    fg,
                    TextStyle::bold(10.0),
                    sx + sw - 4,
                );

                if let Some(ch) = self.channels.get(&id) {
                    // Balance slider
                    let bal_x0 = sx + 12;
                    let bal_w = (sw - 24).max(40);
                    fill_rect(&mut buf, w, bal_x0, bal_y + 5, bal_w, 4, [0xD0, 0xD0, 0xD0, 0xFF]);
                    let bal_norm = ((ch.balance as i32 + 100) as f32 / 200.0).clamp(0.0, 1.0);
                    let bal_thumb_x = bal_x0 + ((bal_w - 8) as f32 * bal_norm) as i32;
                    fill_rect(&mut buf, w, bal_thumb_x, bal_y + 1, 8, 12, accent);

                    // Vertical volume fader
                    let track_x = sx + sw / 2 - 4;
                    fill_rect(&mut buf, w, track_x, slider_top, 8, slider_h, [0xDC, 0xDC, 0xDC, 0xFF]);
                    let fill_h = ((slider_h as u32 * ch.volume_pct as u32) / 100) as i32;
                    let fill_color = if ch.muted {
                        [0xAA, 0xAA, 0xAA, 0xFF]
                    } else {
                        level_green
                    };
                    fill_rect(
                        &mut buf,
                        w,
                        track_x + 1,
                        slider_top + slider_h - fill_h,
                        6,
                        fill_h,
                        fill_color,
                    );
                    let thumb_y = slider_top + slider_h - fill_h - 4;
                    fill_rect(&mut buf, w, track_x - 8, thumb_y, 24, 8, accent);

                    let pct_label = format!("{}%", ch.volume_pct);
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        sx + 8,
                        slider_top + slider_h + 6,
                        &pct_label,
                        fg,
                        TextStyle::regular(10.0),
                        sx + sw - 4,
                    );

                    // Mute checkbox
                    let cb_x = sx + 10;
                    fill_rect(&mut buf, w, cb_x, mute_y, 13, 13, surface);
                    stroke_rect(&mut buf, w, cb_x, mute_y, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
                    if ch.muted {
                        fill_rect(&mut buf, w, cb_x + 3, mute_y + 3, 7, 7, [0xC4, 0x2B, 0x1C, 0xFF]);
                    }
                    draw_text_rgba32(
                        &mut buf,
                        w,
                        cb_x + 18,
                        mute_y,
                        "Mute",
                        fg,
                        TextStyle::regular(10.0),
                        sx + sw - 4,
                    );
                }
            }
        } else {
            let strip_w = 116;
            for (idx, (&pid, sess)) in self.app_sessions.iter().enumerate() {
                let sx = 14 + (idx as i32) * strip_w;
                let sw = strip_w - 6;
                if sx + sw > wi {
                    break;
                }
                let selected = pid == self.selected_app_pid;
                fill_rect(&mut buf, w, sx, strip_y, sw, strip_h, surface);
                stroke_rect(
                    &mut buf,
                    w,
                    sx,
                    strip_y,
                    sw,
                    strip_h,
                    if selected { accent } else { border },
                );
                draw_text_rgba32(
                    &mut buf,
                    w,
                    sx + 6,
                    strip_y + 8,
                    &sess.app_name,
                    fg,
                    TextStyle::bold(10.0),
                    sx + sw - 4,
                );
                let pid_label = format!("PID {}", sess.pid);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    sx + 6,
                    strip_y + 26,
                    &pid_label,
                    muted_fg,
                    TextStyle::regular(9.5),
                    sx + sw - 4,
                );

                let track_x = sx + sw / 2 - 4;
                fill_rect(&mut buf, w, track_x, slider_top, 8, slider_h, [0xDC, 0xDC, 0xDC, 0xFF]);
                let fill_h = ((slider_h as u32 * sess.volume_pct as u32) / 100) as i32;
                let fill_color = if sess.muted {
                    [0xAA, 0xAA, 0xAA, 0xFF]
                } else {
                    level_green
                };
                fill_rect(
                    &mut buf,
                    w,
                    track_x + 1,
                    slider_top + slider_h - fill_h,
                    6,
                    fill_h,
                    fill_color,
                );
                let thumb_y = slider_top + slider_h - fill_h - 4;
                fill_rect(&mut buf, w, track_x - 8, thumb_y, 24, 8, accent);

                let pct_label = format!("{}%", sess.volume_pct);
                draw_text_rgba32(
                    &mut buf,
                    w,
                    sx + 8,
                    slider_top + slider_h + 6,
                    &pct_label,
                    fg,
                    TextStyle::regular(10.0),
                    sx + sw - 4,
                );

                let cb_x = sx + 10;
                fill_rect(&mut buf, w, cb_x, mute_y, 13, 13, surface);
                stroke_rect(&mut buf, w, cb_x, mute_y, 13, 13, [0x44, 0x44, 0x44, 0xFF]);
                if sess.muted {
                    fill_rect(&mut buf, w, cb_x + 3, mute_y + 3, 7, 7, [0xC4, 0x2B, 0x1C, 0xFF]);
                }
                draw_text_rgba32(
                    &mut buf,
                    w,
                    cb_x + 18,
                    mute_y,
                    "Mute",
                    fg,
                    TextStyle::regular(10.0),
                    sx + sw - 4,
                );
            }
        }

        // Status bar
        fill_rect(&mut buf, w, 0, hi - 20, wi, 20, [0xE4, 0xE4, 0xE4, 0xFF]);
        draw_text_rgba32(
            &mut buf,
            w,
            10,
            hi - 16,
            &self.status_message,
            muted_fg,
            TextStyle::regular(10.0),
            wi - 10,
        );

        buf
    }
}

fn fill_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    if w <= 0 || h <= 0 || stride_px == 0 {
        return;
    }
    let height_px = buf.len() / (stride_px * 4);
    let x0 = x.max(0) as usize;
    let y0 = y.max(0) as usize;
    let x1 = (x + w).min(stride_px as i32).max(0) as usize;
    let y1 = (y + h).min(height_px as i32).max(0) as usize;
    for py in y0..y1 {
        let row = py * stride_px * 4;
        for px in x0..x1 {
            let off = row + px * 4;
            buf[off..off + 4].copy_from_slice(&rgba);
        }
    }
}

fn stroke_rect(buf: &mut [u8], stride_px: usize, x: i32, y: i32, w: i32, h: i32, rgba: [u8; 4]) {
    fill_rect(buf, stride_px, x, y, w, 1, rgba);
    fill_rect(buf, stride_px, x, y + h - 1, w, 1, rgba);
    fill_rect(buf, stride_px, x, y, 1, h, rgba);
    fill_rect(buf, stride_px, x + w - 1, y, 1, h, rgba);
}

#[allow(clippy::too_many_arguments)]
fn draw_tab(
    buf: &mut [u8],
    stride_px: usize,
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    label: &str,
    active: bool,
    fg: [u8; 4],
    accent: [u8; 4],
) {
    let bg = if active {
        [0xFF, 0xFF, 0xFF, 0xFF]
    } else {
        [0xE1, 0xE1, 0xE1, 0xFF]
    };
    fill_rect(buf, stride_px, x, y, w, h, bg);
    stroke_rect(buf, stride_px, x, y, w, h, [0xAD, 0xAD, 0xAD, 0xFF]);
    if active {
        fill_rect(buf, stride_px, x, y, w, 3, accent);
    }
    let style = if active {
        TextStyle::bold(10.5)
    } else {
        TextStyle::regular(10.5)
    };
    let tw = measure_text_px(label, style);
    let tx = x + ((w - tw) / 2).max(4);
    draw_text_rgba32(buf, stride_px, tx, y + 7, label, fg, style, x + w - 4);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sndvol_interactive_mouse_keyboard_identity_and_host_text_renderer() {
        use crate::ported::text_render::install_host_text_renderer;
        use std::cell::Cell;

        thread_local! {
            static DRAW_CALLS: Cell<usize> = const { Cell::new(0) };
            static MEASURE_CALLS: Cell<usize> = const { Cell::new(0) };
        }
        fn mock_draw(
            _buf: &mut [u8],
            _stride: usize,
            _x: i32,
            _y: i32,
            _text: &str,
            _fg: [u8; 4],
            _style: TextStyle,
            _max_x: i32,
        ) {
            DRAW_CALLS.with(|c| c.set(c.get() + 1));
        }
        fn mock_measure(text: &str, _style: TextStyle) -> i32 {
            MEASURE_CALLS.with(|c| c.set(c.get() + 1));
            (text.len() as i32) * 7
        }

        let mut app = SndVolApp::new();
        assert_eq!(app.owner_name, "Darcy Reed");
        assert_eq!(app.owner_email, "darcy.reed@vibeos.local");
        assert_eq!(app.user_profile, r"C:\Users\user");

        let w = 540u32;
        let h = 380u32;
        let fb_initial = app.render_rgba32(w, h);

        // Click Master vertical volume slider near bottom (low volume)
        assert!(app.handle_mouse_click(50, 260, w, h));
        let vol_after_click = app.channels.get(&MixerChannelId::Master).unwrap().volume_pct;
        assert!(vol_after_click < 50);
        let fb_vol = app.render_rgba32(w, h);
        assert_ne!(fb_initial, fb_vol);

        // Click Master Mute checkbox
        let strip_h = (h as i32 - 74 - 28).max(220);
        let mute_y = 74 + strip_h - 32;
        assert!(app.handle_mouse_click(36, mute_y + 4, w, h));
        assert!(app.channels.get(&MixerChannelId::Master).unwrap().muted);
        let fb_muted = app.render_rgba32(w, h);
        assert_ne!(fb_vol, fb_muted);

        // Switch to Applications tab via mouse click
        assert!(app.handle_mouse_click(180, 50, w, h));
        assert_eq!(app.active_tab, 1);
        let fb_apps = app.render_rgba32(w, h);
        assert_ne!(fb_muted, fb_apps);

        // Keyboard: Down reduces System Sounds volume, Space mutes it, Tab returns to Device Mixer
        assert!(app.handle_keydown(0x28));
        assert_eq!(app.app_sessions.get(&4).unwrap().volume_pct, 95);
        assert!(app.handle_keydown(0x20));
        assert!(app.app_sessions.get(&4).unwrap().muted);
        let fb_app_kbd = app.render_rgba32(w, h);
        assert_ne!(fb_apps, fb_app_kbd);

        assert!(app.handle_keydown(0x09));
        assert_eq!(app.active_tab, 0);
        assert!(app.handle_keydown(0x27)); // VK_RIGHT -> Wave
        assert_eq!(app.selected_channel, MixerChannelId::Wave);

        // Verify host TrueType text renderer callbacks fire
        DRAW_CALLS.with(|c| c.set(0));
        MEASURE_CALLS.with(|c| c.set(0));
        let _guard = install_host_text_renderer(mock_draw, mock_measure);
        let _ = app.render_rgba32(w, h);
        assert!(DRAW_CALLS.with(|c| c.get()) > 0);
        assert!(MEASURE_CALLS.with(|c| c.get()) > 0);
    }
}
