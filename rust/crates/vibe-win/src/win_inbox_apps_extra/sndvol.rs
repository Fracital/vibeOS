//! `sndvol32.exe` / `sndvol.exe`: Windows Volume Control and Volume Mixer.
//!
//! Implements classic mixer channels (Master, Wave, SW Synth, CD, Microphone),
//! L/R stereo balance, mute, and per-application WASAPI-style volume sessions.

use std::collections::BTreeMap;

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
}
