//! Volume Mixer & Audio Flyout (`VolumeMixerFlyout`).

use super::{Rect, WindowsEdition};

/// Output audio endpoint kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AudioDeviceKind {
    Speakers,
    Headphones,
    Hdmi,
    Virtual,
}

/// Output audio playback device shown in the Volume flyout device picker.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AudioOutputDevice {
    pub id: String,
    pub name: String,
    pub kind: AudioDeviceKind,
    pub is_default: bool,
    pub is_available: bool,
}

impl AudioOutputDevice {
    pub fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        kind: AudioDeviceKind,
        is_default: bool,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            kind,
            is_default,
            is_available: true,
        }
    }
}

/// Per-application Volume Mixer channel (`WASAPI` `ISimpleAudioVolume` model).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MixerChannel {
    pub app_id: String,
    pub display_name: String,
    pub icon_id: u32,
    /// Channel volume `0..=100`.
    pub volume: u8,
    pub muted: bool,
    /// Instantaneous peak meter `0..=100` for visual VU bar.
    pub peak_level: u8,
}

impl MixerChannel {
    pub fn new(
        app_id: impl Into<String>,
        display_name: impl Into<String>,
        icon_id: u32,
        volume: u8,
    ) -> Self {
        Self {
            app_id: app_id.into(),
            display_name: display_name.into(),
            icon_id,
            volume: volume.min(100),
            muted: false,
            peak_level: 0,
        }
    }
}

/// Speaker tray icon level derived from master volume and mute state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VolumeIconLevel {
    Muted,
    Low,
    Medium,
    High,
}

/// Master Volume & per-app Volume Mixer flyout controller.
#[derive(Debug, Clone)]
pub struct VolumeMixerFlyout {
    pub edition: WindowsEdition,
    pub is_open: bool,
    pub mixer_expanded: bool,
    pub master_volume: u8,
    pub master_muted: bool,
    pub devices: Vec<AudioOutputDevice>,
    pub channels: Vec<MixerChannel>,
}

impl VolumeMixerFlyout {
    pub fn new(edition: WindowsEdition) -> Self {
        Self {
            edition,
            is_open: false,
            mixer_expanded: false,
            master_volume: 65,
            master_muted: false,
            devices: vec![
                AudioOutputDevice::new(
                    "dev_speakers",
                    "Speakers (vibeDOS High Definition Audio)",
                    AudioDeviceKind::Speakers,
                    true,
                ),
                AudioOutputDevice::new(
                    "dev_headphones",
                    "Headphones",
                    AudioDeviceKind::Headphones,
                    false,
                ),
            ],
            channels: vec![
                MixerChannel::new("system_sounds", "System Sounds", 201, 100),
                MixerChannel::new("explorer.exe", "explorer.exe", 202, 100),
                MixerChannel::new("cmd.exe", "cmd.exe", 203, 100),
            ],
        }
    }

    pub fn open(&mut self) {
        self.is_open = true;
    }

    pub fn close(&mut self) {
        self.is_open = false;
    }

    pub fn toggle(&mut self) {
        self.is_open = !self.is_open;
    }

    pub fn set_mixer_expanded(&mut self, expanded: bool) {
        self.mixer_expanded = expanded;
    }

    /// Sets master volume clamped to `0..=100`. Raising volume above 0 unmutes master.
    pub fn set_master_volume(&mut self, volume: u8) {
        self.master_volume = volume.min(100);
        if self.master_volume > 0 && self.master_muted {
            self.master_muted = false;
        }
    }

    /// Adjusts master volume by a signed delta (e.g., `+2` or `-2` for volume keys / mouse wheel).
    pub fn step_master_volume(&mut self, delta: i16) {
        let next = (i16::from(self.master_volume) + delta).clamp(0, 100) as u8;
        self.set_master_volume(next);
    }

    pub fn toggle_master_mute(&mut self) -> bool {
        self.master_muted = !self.master_muted;
        self.master_muted
    }

    pub fn icon_level(&self) -> VolumeIconLevel {
        if self.master_muted || self.master_volume == 0 {
            VolumeIconLevel::Muted
        } else if self.master_volume <= 33 {
            VolumeIconLevel::Low
        } else if self.master_volume <= 66 {
            VolumeIconLevel::Medium
        } else {
            VolumeIconLevel::High
        }
    }

    pub fn active_device(&self) -> Option<&AudioOutputDevice> {
        self.devices.iter().find(|d| d.is_default)
    }

    /// Switches the default audio output device.
    pub fn select_output_device(&mut self, device_id: &str) -> bool {
        let exists_and_available = self
            .devices
            .iter()
            .any(|d| d.id == device_id && d.is_available);
        if !exists_and_available {
            return false;
        }
        for dev in &mut self.devices {
            dev.is_default = dev.id == device_id;
        }
        true
    }

    pub fn add_or_update_channel(&mut self, channel: MixerChannel) {
        if let Some(existing) = self.channels.iter_mut().find(|c| c.app_id == channel.app_id) {
            *existing = channel;
        } else {
            self.channels.push(channel);
        }
    }

    pub fn remove_channel(&mut self, app_id: &str) -> bool {
        let before = self.channels.len();
        self.channels.retain(|c| c.app_id != app_id);
        self.channels.len() != before
    }

    pub fn channel(&self, app_id: &str) -> Option<&MixerChannel> {
        self.channels.iter().find(|c| c.app_id == app_id)
    }

    pub fn set_channel_volume(&mut self, app_id: &str, volume: u8) -> bool {
        if let Some(ch) = self.channels.iter_mut().find(|c| c.app_id == app_id) {
            ch.volume = volume.min(100);
            if ch.volume > 0 && ch.muted {
                ch.muted = false;
            }
            true
        } else {
            false
        }
    }

    pub fn toggle_channel_mute(&mut self, app_id: &str) -> Option<bool> {
        let ch = self.channels.iter_mut().find(|c| c.app_id == app_id)?;
        ch.muted = !ch.muted;
        Some(ch.muted)
    }

    pub fn set_channel_peak(&mut self, app_id: &str, peak: u8) -> bool {
        if let Some(ch) = self.channels.iter_mut().find(|c| c.app_id == app_id) {
            ch.peak_level = peak.min(100);
            true
        } else {
            false
        }
    }

    /// Effective output gain `0..=100` for an application channel (`master * channel / 100`, or `0` if muted).
    pub fn effective_channel_volume(&self, app_id: &str) -> Option<u8> {
        let ch = self.channel(app_id)?;
        if self.master_muted || ch.muted {
            return Some(0);
        }
        let scaled = (u16::from(self.master_volume) * u16::from(ch.volume)) / 100;
        Some(scaled as u8)
    }

    /// Computes anchored popup rect for the Volume flyout (or expanded Volume Mixer).
    pub fn popup_rect(&self, monitor: Rect, taskbar_rect: Rect) -> Rect {
        let width = if self.mixer_expanded {
            360.max(96 + (self.channels.len() as i32) * 76)
        } else {
            360
        };
        let height = if self.mixer_expanded { 260 } else { 104 };
        let x = (monitor.right() - width - 12).max(monitor.x + 4);
        let y = if taskbar_rect.y > monitor.y + monitor.height / 2 {
            (taskbar_rect.y - height - 12).max(monitor.y + 4)
        } else {
            (taskbar_rect.bottom() + 12).min(monitor.bottom() - height - 4)
        };
        Rect::new(x, y, width, height)
    }
}
