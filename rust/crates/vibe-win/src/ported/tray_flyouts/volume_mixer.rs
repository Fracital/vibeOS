#![forbid(unsafe_code)]

//! Authentic per-edition Windows Volume and Volume Mixer tray flyouts.
//!
//! Supports four Windows shell eras with era-accurate geometry, materials,
//! audio level meters, and interactive slider/mute/mixer controls:
//! - `VolumeEra::Classic2kXp`: Windows 2000 / XP compact vertical 3D beveled trackbar.
//! - `VolumeEra::Win7Aero`: Windows 7 Aero glass vertical slider with live green
//!   audio level meter and expandable horizontal multi-channel Volume Mixer.
//! - `VolumeEra::Win10Fluent`: Windows 10 Fluent Acrylic horizontal bar with
//!   device header, mute glyph, accent slider, and large numeric volume readout.
//! - `VolumeEra::Win11Mica`: Windows 11 WinUI 3 8px SDF rounded Mica card with
//!   rounded accent slider, circular white-ring thumb, device chevron, and
//!   expandable per-app Volume Mixer sliders.
//!
//! PORT-REF: sndvol32.exe:TrayVolumeDlg:WndProc
//! PORT-REF: SndVol.exe:CSndVolTrayFlyout:Render
//! PORT-REF: SndVolSSO.dll:CVolumeFlyout:OnPaint
//! PORT-REF: Windows.UI.Shell.QuickSettings.dll:AudioMixerFlyout

use alloc::format;
use alloc::string::String;
use alloc::vec;
use alloc::vec::Vec;

use crate::ported::rounded_corners_sdf::{
    draw_elevation_shadow_rgba32, fill_rounded_rect_sdf_rgba32, stroke_rounded_rect_sdf_rgba32,
    CornerRadii, ElevationPreset, Rect, Rgba,
};
use crate::ported::text_render::{
    draw_text_rgba32, install_font_smoothing_mode, measure_text_px, TextStyle,
    WindowsFontSmoothingMode,
};

/// Returns the authentic Windows font smoothing pipeline for `era`.
pub const fn era_font_smoothing_mode(era: VolumeEra) -> WindowsFontSmoothingMode {
    match era {
        VolumeEra::Classic2kXp => WindowsFontSmoothingMode::Aliased1Bit,
        VolumeEra::Win7Aero => WindowsFontSmoothingMode::ClearTypeGdiRgb,
        VolumeEra::Win10Fluent | VolumeEra::Win11Mica => {
            WindowsFontSmoothingMode::DirectWriteClearType
        }
    }
}

/// Windows shell visual era for the tray volume flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum VolumeEra {
    /// Windows 2000 / XP classic 3D beveled vertical volume control.
    Classic2kXp,
    /// Windows 7 Aero glossy glass vertical slider with live green peak meter and Mixer.
    Win7Aero,
    /// Windows 10 Fluent Acrylic horizontal volume bar with large numeric readout.
    Win10Fluent,
    /// Windows 11 WinUI 3 8px SDF rounded Mica card with expandable per-app mixer.
    Win11Mica,
}

/// Classification of an audio mixer channel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AudioChannelKind {
    /// Master output endpoint device (for example "Speakers").
    Device,
    /// Windows System Sounds channel.
    SystemSounds,
    /// Individual application audio session.
    Application,
}

/// Single audio channel in the Volume Mixer.
#[derive(Debug, Clone, PartialEq)]
pub struct AudioChannel {
    /// Stable identifier for the channel (endpoint or session key).
    pub id: String,
    /// Display name rendered in the mixer UI.
    pub name: String,
    /// Channel category (`Device`, `SystemSounds`, or `Application`).
    pub kind: AudioChannelKind,
    /// Volume level in `0..=100`.
    pub volume: u8,
    /// Whether this channel is muted.
    pub muted: bool,
    /// Live instantaneous audio peak meter level in `0.0..=1.0`.
    pub peak_level: f32,
}

impl AudioChannel {
    /// Creates a new audio channel with clamped volume and peak level.
    pub fn new(
        id: impl Into<String>,
        name: impl Into<String>,
        kind: AudioChannelKind,
        volume: u8,
        muted: bool,
        peak_level: f32,
    ) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
            kind,
            volume: volume.min(100),
            muted,
            peak_level: peak_level.clamp(0.0, 1.0),
        }
    }

    /// Creates an output device channel.
    pub fn device(name: impl Into<String>, volume: u8) -> Self {
        Self::new("device.default", name, AudioChannelKind::Device, volume, false, 0.42)
    }

    /// Creates the System Sounds channel.
    pub fn system_sounds(volume: u8) -> Self {
        Self::new(
            "system.sounds",
            "System Sounds",
            AudioChannelKind::SystemSounds,
            volume,
            false,
            0.18,
        )
    }

    /// Creates an application audio session channel.
    pub fn application(id: impl Into<String>, name: impl Into<String>, volume: u8, peak: f32) -> Self {
        Self::new(id, name, AudioChannelKind::Application, volume, false, peak)
    }

    /// Sets channel volume, clamping to `0..=100`.
    pub fn set_volume(&mut self, volume: u8) {
        self.volume = volume.min(100);
    }

    /// Toggles channel mute state and returns the new state.
    pub fn toggle_mute(&mut self) -> bool {
        self.muted = !self.muted;
        self.muted
    }

    /// Effective volume accounting for mute (`0` when muted).
    pub const fn effective_volume(&self) -> u8 {
        if self.muted {
            0
        } else {
            self.volume
        }
    }
}

/// Slider currently captured by an active pointer drag.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SliderTarget {
    /// Master device volume slider.
    Master,
    /// Per-channel mixer slider at the given index in `VolumeFlyoutState::channels`.
    Channel(usize),
}

/// Result of an interactive click or drag event on the volume flyout.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FlyoutAction {
    /// Pointer did not hit an interactive control.
    None,
    /// Master volume changed to the reported value (`0..=100`).
    MasterVolumeChanged(u8),
    /// Master mute toggled to the reported boolean state.
    MasterMuteToggled(bool),
    /// Channel volume changed to the reported value (`0..=100`).
    ChannelVolumeChanged { index: usize, volume: u8 },
    /// Channel mute toggled to the reported boolean state.
    ChannelMuteToggled { index: usize, muted: bool },
    /// Volume Mixer expanded or collapsed.
    MixerToggled(bool),
}

/// Hit-test and rendering geometry for a single mixer channel column or row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ChannelLayout {
    /// Index into `VolumeFlyoutState::channels`.
    pub channel_index: usize,
    /// Bounding rectangle for this channel strip.
    pub bounds: Rect,
    /// Slider track rectangle (vertical for Win7, horizontal for Win11).
    pub slider_track: Rect,
    /// Expanded hit-test rectangle for clicking/dragging the slider.
    pub slider_hit: Rect,
    /// Mute button hit rectangle.
    pub mute_button: Rect,
    /// True when the slider is vertical (bottom = 0, top = 100).
    pub vertical: bool,
}

/// Complete layout geometry shared between renderer and pointer hit-testing.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FlyoutLayout {
    /// Outer flyout card rectangle inside the target buffer.
    pub card: Rect,
    /// Master slider track rectangle.
    pub master_slider: Rect,
    /// Expanded hit-test rectangle for clicking/dragging the master slider.
    pub master_slider_hit: Rect,
    /// Master mute button / checkbox rectangle.
    pub master_mute: Rect,
    /// Mixer expand/collapse link or chevron button rectangle (empty if era has no mixer).
    pub mixer_toggle: Rect,
    /// True when the master slider is vertical (bottom = 0, top = 100).
    pub master_vertical: bool,
    /// Per-channel layout entries when the mixer is expanded.
    pub channels: Vec<ChannelLayout>,
}

/// Complete state of the tray Volume and Volume Mixer flyout.
#[derive(Debug, Clone, PartialEq)]
pub struct VolumeFlyoutState {
    /// Active Windows visual era.
    pub era: VolumeEra,
    /// Master output volume in `0..=100`.
    pub master_volume: u8,
    /// Master mute state.
    pub muted: bool,
    /// Whether the multi-channel Volume Mixer is expanded.
    pub mixer_expanded: bool,
    /// Active audio output endpoint name.
    pub output_device: String,
    /// Audio mixer channels (system sounds and active applications).
    pub channels: Vec<AudioChannel>,
    /// Live master peak audio level in `0.0..=1.0` (used by Win 7 Aero meter).
    pub master_peak: f32,
    /// Dark theme preference for Win 10 Fluent and Win 11 Mica surfaces.
    pub dark_mode: bool,
    /// Active slider being dragged by the user, if any.
    pub active_drag: Option<SliderTarget>,
}

impl VolumeFlyoutState {
    /// Creates a new volume flyout state for the given era with realistic defaults.
    pub fn new(era: VolumeEra) -> Self {
        let dark_mode = matches!(era, VolumeEra::Win10Fluent);
        let default_device = match era {
            VolumeEra::Classic2kXp => "Volume Control",
            VolumeEra::Win7Aero => "Speakers",
            VolumeEra::Win10Fluent | VolumeEra::Win11Mica => "Speakers (High Definition Audio)",
        };
        let channels = vec![
            AudioChannel::system_sounds(75),
            AudioChannel::application("app.browser", "Microsoft Edge", 82, 0.54),
            AudioChannel::application("app.media", "Windows Media Player", 64, 0.36),
        ];
        Self {
            era,
            master_volume: 75,
            muted: false,
            mixer_expanded: false,
            output_device: String::from(default_device),
            channels,
            master_peak: 0.62,
            dark_mode,
            active_drag: None,
        }
    }

    /// Returns the preferred `(width, height)` in pixels for the current era and expansion state.
    pub fn preferred_size(&self) -> (u32, u32) {
        match self.era {
            VolumeEra::Classic2kXp => (88, 188),
            VolumeEra::Win7Aero => {
                if self.mixer_expanded {
                    let count = self.non_device_channel_count().max(1) as u32;
                    let w = (116 + 18 + count * 92).min(640);
                    (w, 286)
                } else {
                    (104, 260)
                }
            }
            VolumeEra::Win10Fluent => (360, 100),
            VolumeEra::Win11Mica => {
                if self.mixer_expanded {
                    let count = self.non_device_channel_count() as u32;
                    let extra = if count == 0 { 0 } else { 32 + count * 52 };
                    (360, 108 + extra)
                } else {
                    (360, 108)
                }
            }
        }
    }

    /// Sets master volume, clamping to `0..=100`, and keeps any `Device` channel in sync.
    pub fn set_master_volume(&mut self, volume: u8) {
        let clamped = volume.min(100);
        self.master_volume = clamped;
        for ch in &mut self.channels {
            if ch.kind == AudioChannelKind::Device {
                ch.volume = clamped;
            }
        }
    }

    /// Sets volume for a channel at `index`, clamping to `0..=100`.
    pub fn set_channel_volume(&mut self, index: usize, volume: u8) -> Option<u8> {
        let clamped = volume.min(100);
        let ch = self.channels.get_mut(index)?;
        ch.volume = clamped;
        let is_device = ch.kind == AudioChannelKind::Device;
        if is_device {
            self.master_volume = clamped;
        }
        Some(clamped)
    }

    /// Toggles master mute and keeps any `Device` channel in sync.
    pub fn toggle_mute(&mut self) -> bool {
        self.muted = !self.muted;
        for ch in &mut self.channels {
            if ch.kind == AudioChannelKind::Device {
                ch.muted = self.muted;
            }
        }
        self.muted
    }

    /// Toggles mute for a channel at `index`.
    pub fn toggle_channel_mute(&mut self, index: usize) -> Option<bool> {
        let ch = self.channels.get_mut(index)?;
        ch.muted = !ch.muted;
        let new_muted = ch.muted;
        if ch.kind == AudioChannelKind::Device {
            self.muted = new_muted;
        }
        Some(new_muted)
    }

    /// Toggles the Volume Mixer expansion state where supported.
    pub fn toggle_mixer(&mut self) -> bool {
        if matches!(self.era, VolumeEra::Win7Aero | VolumeEra::Win11Mica) {
            self.mixer_expanded = !self.mixer_expanded;
        }
        self.mixer_expanded
    }

    /// Ends any active pointer drag.
    pub fn end_drag(&mut self) {
        self.active_drag = None;
    }

    /// Computes exact shared layout rectangles for rendering and pointer hit-testing.
    pub fn compute_layout(&self, width: u32, height: u32) -> FlyoutLayout {
        let w = width as i32;
        let h = height as i32;
        match self.era {
            VolumeEra::Classic2kXp => self.layout_classic(w, h),
            VolumeEra::Win7Aero => self.layout_win7_aero(w, h),
            VolumeEra::Win10Fluent => self.layout_win10_fluent(w, h),
            VolumeEra::Win11Mica => self.layout_win11_mica(w, h),
        }
    }

    /// Handles a pointer click at `(x, y)` within a `(width, height)` surface.
    pub fn handle_click(&mut self, x: i32, y: i32, width: u32, height: u32) -> FlyoutAction {
        if width == 0 || height == 0 {
            return FlyoutAction::None;
        }
        let layout = self.compute_layout(width, height);

        if rect_contains(layout.master_mute, x, y) {
            self.active_drag = None;
            let muted = self.toggle_mute();
            return FlyoutAction::MasterMuteToggled(muted);
        }

        if !layout.mixer_toggle.is_empty() && rect_contains(layout.mixer_toggle, x, y) {
            self.active_drag = None;
            let expanded = self.toggle_mixer();
            return FlyoutAction::MixerToggled(expanded);
        }

        if rect_contains(layout.master_slider_hit, x, y) {
            self.active_drag = Some(SliderTarget::Master);
            let vol = slider_value_from_point(layout.master_slider, layout.master_vertical, x, y);
            self.set_master_volume(vol);
            return FlyoutAction::MasterVolumeChanged(self.master_volume);
        }

        for ch_layout in &layout.channels {
            if rect_contains(ch_layout.mute_button, x, y) {
                self.active_drag = None;
                if let Some(muted) = self.toggle_channel_mute(ch_layout.channel_index) {
                    return FlyoutAction::ChannelMuteToggled {
                        index: ch_layout.channel_index,
                        muted,
                    };
                }
            }
            if rect_contains(ch_layout.slider_hit, x, y) {
                self.active_drag = Some(SliderTarget::Channel(ch_layout.channel_index));
                let vol = slider_value_from_point(
                    ch_layout.slider_track,
                    ch_layout.vertical,
                    x,
                    y,
                );
                if let Some(clamped) = self.set_channel_volume(ch_layout.channel_index, vol) {
                    return FlyoutAction::ChannelVolumeChanged {
                        index: ch_layout.channel_index,
                        volume: clamped,
                    };
                }
            }
        }

        self.active_drag = None;
        FlyoutAction::None
    }

    /// Handles a pointer drag move at `(x, y)` within a `(width, height)` surface.
    pub fn handle_drag(&mut self, x: i32, y: i32, width: u32, height: u32) -> FlyoutAction {
        if width == 0 || height == 0 {
            return FlyoutAction::None;
        }
        let layout = self.compute_layout(width, height);

        let target = match self.active_drag {
            Some(t) => t,
            None => {
                if rect_contains(layout.master_slider_hit, x, y) {
                    self.active_drag = Some(SliderTarget::Master);
                    SliderTarget::Master
                } else if let Some(ch) = layout
                    .channels
                    .iter()
                    .find(|c| rect_contains(c.slider_hit, x, y))
                {
                    let t = SliderTarget::Channel(ch.channel_index);
                    self.active_drag = Some(t);
                    t
                } else {
                    return FlyoutAction::None;
                }
            }
        };

        match target {
            SliderTarget::Master => {
                let vol =
                    slider_value_from_point(layout.master_slider, layout.master_vertical, x, y);
                self.set_master_volume(vol);
                FlyoutAction::MasterVolumeChanged(self.master_volume)
            }
            SliderTarget::Channel(idx) => {
                let Some(ch_layout) = layout.channels.iter().find(|c| c.channel_index == idx) else {
                    return FlyoutAction::None;
                };
                let vol = slider_value_from_point(
                    ch_layout.slider_track,
                    ch_layout.vertical,
                    x,
                    y,
                );
                if let Some(clamped) = self.set_channel_volume(idx, vol) {
                    FlyoutAction::ChannelVolumeChanged {
                        index: idx,
                        volume: clamped,
                    }
                } else {
                    FlyoutAction::None
                }
            }
        }
    }

    fn non_device_channel_count(&self) -> usize {
        self.channels
            .iter()
            .filter(|c| c.kind != AudioChannelKind::Device)
            .count()
    }

    fn layout_classic(&self, w: i32, h: i32) -> FlyoutLayout {
        let card = Rect::new(0, 0, w, h);
        let track_x = w / 2 - 2;
        let track_y = 30;
        let track_h = (h - 74).max(32);
        let master_slider = Rect::new(track_x, track_y, 4, track_h);
        let master_slider_hit = Rect::new(track_x - 16, track_y - 6, 36, track_h + 12);
        let mute_y = (h - 30).max(track_y + track_h + 10);
        let master_mute = Rect::new(12, mute_y, (w - 24).max(48), 18);

        FlyoutLayout {
            card,
            master_slider,
            master_slider_hit,
            master_mute,
            mixer_toggle: Rect::new(0, 0, 0, 0),
            master_vertical: true,
            channels: Vec::new(),
        }
    }

    fn layout_win7_aero(&self, w: i32, h: i32) -> FlyoutLayout {
        let margin = 8;
        let card = Rect::new(
            margin,
            margin,
            (w - margin * 2).max(40),
            (h - margin * 2).max(80),
        );

        let slider_top = if self.mixer_expanded {
            card.y + 72
        } else {
            card.y + 44
        };
        let footer_h = 68;
        let track_h = (card.bottom() - footer_h - slider_top).max(44);

        let master_col_w = if self.mixer_expanded {
            92
        } else {
            card.w
        };
        let master_cx = card.x + master_col_w / 2;
        let master_slider = Rect::new(master_cx - 4, slider_top, 8, track_h);
        let master_slider_hit = Rect::new(master_cx - 18, slider_top - 6, 36, track_h + 12);
        let master_mute = Rect::new(master_cx - 16, slider_top + track_h + 12, 32, 24);

        let mixer_toggle = if self.mixer_expanded {
            Rect::new(card.right() - 56, card.y + 8, 48, 18)
        } else {
            Rect::new(card.x + (card.w - 48) / 2, card.bottom() - 24, 48, 18)
        };

        let mut channels = Vec::new();
        if self.mixer_expanded {
            let start_x = card.x + master_col_w + 14;
            let avail_w = (card.right() - 8 - start_x).max(0);
            let non_dev: Vec<usize> = self
                .channels
                .iter()
                .enumerate()
                .filter(|(_, c)| c.kind != AudioChannelKind::Device)
                .map(|(i, _)| i)
                .collect();
            if !non_dev.is_empty() && avail_w >= 48 {
                let col_w = (avail_w / non_dev.len() as i32).clamp(56, 92);
                for (slot, &ch_idx) in non_dev.iter().enumerate() {
                    let bx = start_x + slot as i32 * col_w;
                    let cx = bx + col_w / 2;
                    let track = Rect::new(cx - 4, slider_top, 8, track_h);
                    let hit = Rect::new(cx - 18, slider_top - 6, 36, track_h + 12);
                    let mute = Rect::new(cx - 16, slider_top + track_h + 12, 32, 24);
                    channels.push(ChannelLayout {
                        channel_index: ch_idx,
                        bounds: Rect::new(bx, card.y + 34, col_w, card.h - 42),
                        slider_track: track,
                        slider_hit: hit,
                        mute_button: mute,
                        vertical: true,
                    });
                }
            }
        }

        FlyoutLayout {
            card,
            master_slider,
            master_slider_hit,
            master_mute,
            mixer_toggle,
            master_vertical: true,
            channels,
        }
    }

    fn layout_win10_fluent(&self, w: i32, h: i32) -> FlyoutLayout {
        let margin = 4;
        let card = Rect::new(
            margin,
            margin,
            (w - margin * 2).max(120),
            (h - margin * 2).max(64),
        );
        let row_y = card.y + 44;
        let master_mute = Rect::new(card.x + 12, row_y, 34, 34);
        let readout_w = 48;
        let track_x = master_mute.right() + 12;
        let track_w = (card.right() - readout_w - 14 - track_x).max(40);
        let master_slider = Rect::new(track_x, row_y + 16, track_w, 2);
        let master_slider_hit = Rect::new(track_x - 6, row_y + 2, track_w + 12, 30);

        FlyoutLayout {
            card,
            master_slider,
            master_slider_hit,
            master_mute,
            mixer_toggle: Rect::new(0, 0, 0, 0),
            master_vertical: false,
            channels: Vec::new(),
        }
    }

    fn layout_win11_mica(&self, w: i32, h: i32) -> FlyoutLayout {
        let margin = 8;
        let card = Rect::new(
            margin,
            margin,
            (w - margin * 2).max(160),
            (h - margin * 2).max(72),
        );

        let mixer_toggle = Rect::new(card.right() - 38, card.y + 12, 26, 26);

        let row_y = card.y + 48;
        let master_mute = Rect::new(card.x + 14, row_y, 32, 32);
        let readout_w = 34;
        let track_x = master_mute.right() + 12;
        let track_w = (card.right() - readout_w - 16 - track_x).max(40);
        let master_slider = Rect::new(track_x, row_y + 14, track_w, 4);
        let master_slider_hit = Rect::new(track_x - 8, row_y + 2, track_w + 16, 28);

        let mut channels = Vec::new();
        if self.mixer_expanded {
            let mut cy = card.y + 118;
            for (idx, ch) in self.channels.iter().enumerate() {
                if ch.kind == AudioChannelKind::Device {
                    continue;
                }
                if cy + 44 > card.bottom() - 4 {
                    break;
                }
                let mute = Rect::new(card.x + 14, cy + 16, 28, 28);
                let c_track_x = mute.right() + 12;
                let c_track_w = (card.right() - readout_w - 16 - c_track_x).max(40);
                let track = Rect::new(c_track_x, cy + 27, c_track_w, 4);
                let hit = Rect::new(c_track_x - 8, cy + 15, c_track_w + 16, 26);
                channels.push(ChannelLayout {
                    channel_index: idx,
                    bounds: Rect::new(card.x + 10, cy, card.w - 20, 46),
                    slider_track: track,
                    slider_hit: hit,
                    mute_button: mute,
                    vertical: false,
                });
                cy += 52;
            }
        }

        FlyoutLayout {
            card,
            master_slider,
            master_slider_hit,
            master_mute,
            mixer_toggle,
            master_vertical: false,
            channels,
        }
    }
}

/// Renders the volume flyout for `state` onto a straight-alpha RGBA32 pixel buffer.
pub fn render_volume_flyout_rgba32(
    state: &VolumeFlyoutState,
    pixels: &mut [u8],
    width: u32,
    height: u32,
) {
    if width == 0 || height == 0 {
        return;
    }
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if pixels.len() < expected {
        return;
    }

    let _smoothing_guard = install_font_smoothing_mode(era_font_smoothing_mode(state.era));
    let layout = state.compute_layout(width, height);
    match state.era {
        VolumeEra::Classic2kXp => render_classic(state, &layout, pixels, width, height),
        VolumeEra::Win7Aero => render_win7_aero(state, &layout, pixels, width, height),
        VolumeEra::Win10Fluent => render_win10_fluent(state, &layout, pixels, width, height),
        VolumeEra::Win11Mica => render_win11_mica(state, &layout, pixels, width, height),
    }
}

// ============================================================================
// Era 1: Windows 2000 / XP Classic vertical volume popup
// ============================================================================

fn render_classic(
    state: &VolumeFlyoutState,
    layout: &FlyoutLayout,
    pixels: &mut [u8],
    w: u32,
    h: u32,
) {
    let face = Rgba::from_hex(0xD4D0C8);
    let hi_outer = Rgba::from_hex(0xFFFFFF);
    let hi_inner = Rgba::from_hex(0xDFDFDF);
    let sh_inner = Rgba::from_hex(0x808080);
    let sh_outer = Rgba::from_hex(0x404040);
    let text_col = [0, 0, 0, 255];

    fill_rect(pixels, w, h, layout.card, face);
    draw_3d_bevel(pixels, w, h, layout.card, true, hi_outer, hi_inner, sh_inner, sh_outer);

    // Header: "Volume"
    let style = TextStyle::regular(11.0);
    let title = "Volume";
    let tw = measure_text_px(title, style);
    let tx = layout.card.x + (layout.card.w - tw) / 2;
    draw_text_rgba32(
        pixels,
        w as usize,
        tx,
        layout.card.y + 10,
        title,
        text_col,
        style,
        layout.card.right() - 4,
    );

    let track = layout.master_slider;

    // Classic sndvol32 engraved volume wedge triangle on the left of the trackbar.
    let wedge_right = track.x - 10;
    let wedge_top = track.y + 4;
    let wedge_bot = track.bottom() - 4;
    let wedge_h = (wedge_bot - wedge_top).max(1);
    let wedge_max_w = 14;
    for dy in 0..wedge_h {
        let row_w = ((wedge_h - dy) * wedge_max_w + wedge_h / 2) / wedge_h;
        if row_w <= 0 {
            continue;
        }
        let lx = wedge_right - row_w;
        let py = wedge_top + dy;
        put_pixel(pixels, w, h, lx, py, sh_inner);
        put_pixel(pixels, w, h, wedge_right, py, hi_outer);
    }
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(wedge_right - wedge_max_w, wedge_top, wedge_max_w + 1, 1),
        sh_inner,
    );

    // 11 authentic trackbar tick marks on the right (major ticks at 0%, 50%, 100%).
    for step in 0..=10 {
        let ty = track.y + (track.h - 1) * step / 10;
        let tick_w = if step == 0 || step == 5 || step == 10 {
            6
        } else {
            4
        };
        fill_rect(pixels, w, h, Rect::new(track.right() + 5, ty, tick_w, 1), sh_inner);
    }

    // Sunken vertical groove.
    fill_rect(pixels, w, h, track, Rgba::from_hex(0xF0EFEA));
    draw_3d_bevel(pixels, w, h, track, false, hi_outer, hi_inner, sh_inner, sh_outer);

    // 3D beveled trackbar thumb with active drag feedback and center ridge.
    let vol = state.master_volume.min(100);
    let thumb_h = 10;
    let thumb_w = 22;
    let travel = (track.h - thumb_h).max(1);
    let thumb_y = track.y + ((100 - vol as i32) * travel + 50) / 100;
    let thumb = Rect::new(track.x + track.w / 2 - thumb_w / 2, thumb_y, thumb_w, thumb_h);
    let thumb_face = if state.active_drag == Some(SliderTarget::Master) {
        Rgba::from_hex(0xE0DDD5)
    } else {
        face
    };
    fill_rect(pixels, w, h, thumb, thumb_face);
    draw_3d_bevel(pixels, w, h, thumb, true, hi_outer, hi_inner, sh_inner, sh_outer);
    // Subtle center groove across the thumb face.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(thumb.x + 5, thumb.y + thumb.h / 2 - 1, thumb.w - 10, 1),
        sh_inner,
    );
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(thumb.x + 5, thumb.y + thumb.h / 2, thumb.w - 10, 1),
        hi_outer,
    );

    // Etched horizontal divider above the Mute checkbox.
    let div_y = layout.master_mute.y - 6;
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(layout.card.x + 8, div_y, layout.card.w - 16, 1),
        sh_inner,
    );
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(layout.card.x + 8, div_y + 1, layout.card.w - 16, 1),
        hi_outer,
    );

    // Classic Mute checkbox.
    let cb = Rect::new(layout.master_mute.x, layout.master_mute.y + 2, 13, 13);
    fill_rect(pixels, w, h, cb, Rgba::from_hex(0xFFFFFF));
    draw_3d_bevel(pixels, w, h, cb, false, hi_outer, hi_inner, sh_inner, sh_outer);
    if state.muted {
        draw_checkmark(pixels, w, h, cb.x + 3, cb.y + 3, Rgba::rgb(0, 0, 0));
    }
    draw_text_rgba32(
        pixels,
        w as usize,
        cb.right() + 6,
        layout.master_mute.y + 3,
        "Mute",
        text_col,
        style,
        layout.card.right() - 4,
    );
}

// ============================================================================
// Era 2: Windows 7 Aero glossy glass slider + live green peak meter + Mixer
// ============================================================================

fn render_win7_aero(
    state: &VolumeFlyoutState,
    layout: &FlyoutLayout,
    pixels: &mut [u8],
    w: u32,
    h: u32,
) {
    let radii = CornerRadii::uniform(6.0);
    draw_elevation_shadow_rgba32(pixels, w, h, layout.card, radii, ElevationPreset::Win7AeroWindow);

    // Outer Aero glass frame with authentic vertical sky-blue glass gradient.
    fill_rounded_vertical_gradient_sdf(
        pixels,
        w,
        h,
        layout.card,
        radii,
        Rgba::new(204, 224, 244, 244),
        Rgba::new(150, 184, 218, 242),
    );
    // Diagonal Aero glass reflection streaks clipped to the rounded frame.
    draw_aero_glass_streaks(pixels, w, h, layout.card, radii);
    // Top glossy glass specular strip.
    let sheen = Rect::new(layout.card.x + 2, layout.card.y + 2, layout.card.w - 4, 24);
    fill_rounded_vertical_gradient_sdf(
        pixels,
        w,
        h,
        sheen,
        CornerRadii::top_only(5.0),
        Rgba::new(255, 255, 255, 145),
        Rgba::new(255, 255, 255, 35),
    );
    // Crisp 1px inner specular white rim + 1px outer Aero frame stroke.
    let inner_rim = Rect::new(
        layout.card.x + 1,
        layout.card.y + 1,
        (layout.card.w - 2).max(2),
        (layout.card.h - 2).max(2),
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        inner_rim,
        CornerRadii::uniform(5.0),
        1.0,
        Rgba::new(255, 255, 255, 160),
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        layout.card,
        radii,
        1.0,
        Rgba::new(52, 86, 124, 225),
    );

    // Inner white client panel with subtle top-to-bottom frost gradient.
    let inner_top = if state.mixer_expanded { 28 } else { 8 };
    let client = Rect::new(
        layout.card.x + 5,
        layout.card.y + inner_top,
        (layout.card.w - 10).max(16),
        (layout.card.h - inner_top - 5).max(32),
    );
    fill_rounded_vertical_gradient_sdf(
        pixels,
        w,
        h,
        client,
        CornerRadii::uniform(3.0),
        Rgba::from_hex(0xFFFFFF),
        Rgba::from_hex(0xF1F5FA),
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        client,
        CornerRadii::uniform(3.0),
        1.0,
        Rgba::new(141, 166, 192, 230),
    );

    if state.mixer_expanded {
        let title = format!("Volume Mixer - {}", short_device_label(&state.output_device));
        // Subtle DWM Aero white halo behind titlebar text for legibility over glass.
        draw_text_rgba32(
            pixels,
            w as usize,
            layout.card.x + 11,
            layout.card.y + 9,
            &title,
            [255, 255, 255, 165],
            TextStyle::bold(11.0),
            layout.mixer_toggle.x - 6,
        );
        draw_text_rgba32(
            pixels,
            w as usize,
            layout.card.x + 10,
            layout.card.y + 8,
            &title,
            [16, 32, 52, 255],
            TextStyle::bold(11.0),
            layout.mixer_toggle.x - 6,
        );
        // Glossy Aero collapse button in top-right.
        fill_rounded_vertical_gradient_sdf(
            pixels,
            w,
            h,
            layout.mixer_toggle,
            CornerRadii::uniform(3.0),
            Rgba::new(248, 252, 255, 215),
            Rgba::new(212, 228, 244, 215),
        );
        stroke_rounded_rect_sdf_rgba32(
            pixels,
            w,
            h,
            layout.mixer_toggle,
            CornerRadii::uniform(3.0),
            1.0,
            Rgba::new(92, 124, 158, 210),
        );
        let close_style = TextStyle::regular(10.0);
        let cw = measure_text_px("Close", close_style);
        draw_text_rgba32(
            pixels,
            w as usize,
            layout.mixer_toggle.x + (layout.mixer_toggle.w - cw) / 2,
            layout.mixer_toggle.y + 4,
            "Close",
            [18, 56, 108, 255],
            close_style,
            layout.mixer_toggle.right() - 2,
        );

        // Section headers: "Device" and "Applications" with etched Aero underlines.
        draw_text_rgba32(
            pixels,
            w as usize,
            client.x + 10,
            client.y + 5,
            "Device",
            [56, 82, 112, 255],
            TextStyle::regular(10.0),
            client.x + 88,
        );
        draw_text_rgba32(
            pixels,
            w as usize,
            client.x + 106,
            client.y + 5,
            "Applications",
            [56, 82, 112, 255],
            TextStyle::regular(10.0),
            client.right() - 8,
        );
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(client.x + 8, client.y + 17, 80, 1),
            Rgba::from_hex(0xD5E0EB),
        );
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(client.x + 104, client.y + 17, (client.w - 112).max(1), 1),
            Rgba::from_hex(0xD5E0EB),
        );
        // Etched vertical separator between Device and Applications.
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(client.x + 94, client.y + 10, 1, client.h - 20),
            Rgba::from_hex(0xC8D5E2),
        );
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(client.x + 95, client.y + 10, 1, client.h - 20),
            Rgba::from_hex(0xFFFFFF),
        );
    }

    // Master speaker column.
    let master_label = short_device_label(&state.output_device);
    draw_win7_aero_channel_column(
        pixels,
        w,
        h,
        layout.master_slider,
        layout.master_mute,
        AudioChannelKind::Device,
        master_label,
        state.master_volume,
        state.muted,
        state.master_peak,
        state.active_drag == Some(SliderTarget::Master),
    );

    if !state.mixer_expanded {
        // Subtle etched separator above the "Mixer" link.
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(client.x + 10, layout.mixer_toggle.y - 4, client.w - 20, 1),
            Rgba::from_hex(0xDCE4EC),
        );
        // Blue underlined "Mixer" link at the bottom.
        let style = TextStyle::regular(11.0);
        let label = "Mixer";
        let lw = measure_text_px(label, style);
        let lx = layout.mixer_toggle.x + (layout.mixer_toggle.w - lw) / 2;
        let ly = layout.mixer_toggle.y + 2;
        draw_text_rgba32(
            pixels,
            w as usize,
            lx,
            ly,
            label,
            [0, 102, 204, 255],
            style,
            layout.card.right() - 4,
        );
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(lx, ly + 11, lw.max(1), 1),
            Rgba::from_hex(0x0066CC),
        );
    } else {
        for ch_layout in &layout.channels {
            if let Some(ch) = state.channels.get(ch_layout.channel_index) {
                draw_win7_aero_channel_column(
                    pixels,
                    w,
                    h,
                    ch_layout.slider_track,
                    ch_layout.mute_button,
                    ch.kind,
                    &ch.name,
                    ch.volume,
                    ch.muted || state.muted,
                    ch.peak_level,
                    state.active_drag == Some(SliderTarget::Channel(ch_layout.channel_index)),
                );
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_win7_aero_channel_column(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    track: Rect,
    mute_btn: Rect,
    kind: AudioChannelKind,
    label: &str,
    volume: u8,
    muted: bool,
    peak_level: f32,
    is_dragging: bool,
) {
    let vol = volume.min(100);
    let cx = track.x + track.w / 2;

    // Miniature Win 7 channel badge icon + title above slider.
    draw_channel_badge_icon(
        pixels,
        w,
        h,
        cx - 6,
        track.y - 31,
        kind,
        Rgba::from_hex(0x2B4C72),
        Rgba::from_hex(0x3C8CE7),
    );
    let style = TextStyle::regular(10.0);
    let shown = truncate_label(label, 12);
    let tw = measure_text_px(&shown, style);
    draw_text_rgba32(
        pixels,
        w as usize,
        cx - tw / 2,
        track.y - 16,
        &shown,
        [24, 34, 46, 255],
        style,
        cx + 42,
    );

    // Sunken glossy vertical track with subtle horizontal trough shading.
    fill_rounded_vertical_gradient_sdf(
        pixels,
        w,
        h,
        track,
        CornerRadii::uniform(3.0),
        Rgba::from_hex(0xDCE3EB),
        Rgba::from_hex(0xEDF1F6),
    );
    // Inner left shadow for recessed track feel.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(track.x + 1, track.y + 2, 1, (track.h - 4).max(1)),
        Rgba::new(140, 155, 172, 130),
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        track,
        CornerRadii::uniform(3.0),
        1.0,
        Rgba::from_hex(0x9BAAC0),
    );

    // Live segmented glossy green audio level meter inside the track.
    draw_win7_aero_level_meter(pixels, w, h, track, vol, muted, peak_level);

    // Subtle 11-step tick marks on both sides of the track (major at 0%, 50%, 100%).
    for step in 0..=10 {
        let ty = track.y + (track.h - 1) * step / 10;
        let tick_w = if step == 0 || step == 5 || step == 10 {
            4
        } else {
            2
        };
        let tick_col = Rgba::from_hex(0x98A7B8);
        fill_rect(pixels, w, h, Rect::new(track.x - 3 - tick_w, ty, tick_w, 1), tick_col);
        fill_rect(pixels, w, h, Rect::new(track.right() + 3, ty, tick_w, 1), tick_col);
    }

    // Two-tone glossy Aero horizontal pill thumb.
    let thumb_w = 22;
    let thumb_h = 10;
    let travel = (track.h - thumb_h).max(1);
    let thumb_y = track.y + ((100 - vol as i32) * travel + 50) / 100;
    let thumb = Rect::new(cx - thumb_w / 2, thumb_y, thumb_w, thumb_h);
    let (thumb_top, thumb_bot, thumb_border) = if is_dragging {
        (
            Rgba::from_hex(0xDCEFFA),
            Rgba::from_hex(0x9CCBF0),
            Rgba::from_hex(0x245C8A),
        )
    } else {
        (
            Rgba::from_hex(0xF6FAFE),
            Rgba::from_hex(0xC8DFF4),
            Rgba::from_hex(0x3C7FB1),
        )
    };
    fill_rounded_vertical_gradient_sdf(
        pixels,
        w,
        h,
        thumb,
        CornerRadii::uniform(3.0),
        thumb_top,
        thumb_bot,
    );
    // Upper glossy Aero glass split highlight.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(thumb.x + 2, thumb.y + 1, thumb.w - 4, thumb.h / 2 - 1),
        Rgba::new(255, 255, 255, 190),
    );
    // Subtle center grip line on thumb.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(cx - 4, thumb.y + thumb.h / 2, 8, 1),
        Rgba::new(72, 120, 162, 150),
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        thumb,
        CornerRadii::uniform(3.0),
        1.0,
        thumb_border,
    );

    // Two-tone glossy Aero mute button.
    let (btn_top, btn_bot, btn_border) = if muted {
        (
            Rgba::from_hex(0xFBF2F2),
            Rgba::from_hex(0xECD8D8),
            Rgba::from_hex(0xC28A8A),
        )
    } else {
        (
            Rgba::from_hex(0xFAFDFE),
            Rgba::from_hex(0xDFEAF5),
            Rgba::from_hex(0x8FA7C0),
        )
    };
    fill_rounded_vertical_gradient_sdf(
        pixels,
        w,
        h,
        mute_btn,
        CornerRadii::uniform(3.0),
        btn_top,
        btn_bot,
    );
    // Inner top specular rim inside mute button.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(mute_btn.x + 2, mute_btn.y + 1, mute_btn.w - 4, 1),
        Rgba::new(255, 255, 255, 200),
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        mute_btn,
        CornerRadii::uniform(3.0),
        1.0,
        btn_border,
    );
    draw_speaker_glyph(
        pixels,
        w,
        h,
        mute_btn.x + 7,
        mute_btn.y + 5,
        vol,
        muted,
        Rgba::from_hex(0x1E395B),
        Rgba::from_hex(0xD62828),
        true,
    );
}

// ============================================================================
// Era 3: Windows 10 Fluent Acrylic horizontal bar
// ============================================================================

fn render_win10_fluent(
    state: &VolumeFlyoutState,
    layout: &FlyoutLayout,
    pixels: &mut [u8],
    w: u32,
    h: u32,
) {
    draw_elevation_shadow_rgba32(
        pixels,
        w,
        h,
        layout.card,
        CornerRadii::ZERO,
        ElevationPreset::Win10FluentMenu,
    );

    let (bg_top, bg_bot, border, top_rim, fg, muted_fg, track_bg, accent, accent_active) =
        if state.dark_mode {
            (
                Rgba::new(34, 34, 34, 240),
                Rgba::new(28, 28, 28, 242),
                Rgba::new(255, 255, 255, 38),
                Rgba::new(255, 255, 255, 22),
                Rgba::from_hex(0xFFFFFF),
                Rgba::from_hex(0x9E9E9E),
                Rgba::new(255, 255, 255, 96),
                Rgba::from_hex(0x0078D7),
                Rgba::from_hex(0x4CC2FF),
            )
        } else {
            (
                Rgba::new(245, 245, 245, 242),
                Rgba::new(236, 236, 236, 244),
                Rgba::new(0, 0, 0, 38),
                Rgba::new(255, 255, 255, 160),
                Rgba::from_hex(0x111111),
                Rgba::from_hex(0x666666),
                Rgba::new(0, 0, 0, 76),
                Rgba::from_hex(0x0078D7),
                Rgba::from_hex(0x005A9E),
            )
        };

    // Sharp 0px Fluent Acrylic panel with subtle vertical depth + frosted micro-grain.
    fill_vertical_gradient(pixels, w, h, layout.card, bg_top, bg_bot);
    draw_acrylic_micro_grain(pixels, w, h, layout.card, state.dark_mode);
    // Crisp 1px outer border and top Acrylic luminance edge.
    stroke_rounded_rect_sdf_rgba32(pixels, w, h, layout.card, CornerRadii::ZERO, 1.0, border);
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(layout.card.x + 1, layout.card.y + 1, (layout.card.w - 2).max(1), 1),
        top_rim,
    );

    // Header: output device name + crisp vector up-chevron on the right.
    let chev_cx = layout.card.right() - 22;
    let chev_cy = layout.card.y + 19;
    draw_text_rgba32(
        pixels,
        w as usize,
        layout.card.x + 16,
        layout.card.y + 14,
        &state.output_device,
        [fg.r, fg.g, fg.b, fg.a],
        TextStyle::regular(13.0),
        chev_cx - 12,
    );
    draw_chevron(pixels, w, h, chev_cx, chev_cy, 4, ChevronDir::Up, fg);

    // Speaker mute button with subtle reveal border when muted.
    let vol = state.master_volume.min(100);
    if state.muted {
        let reveal_bg = if state.dark_mode {
            Rgba::new(255, 255, 255, 16)
        } else {
            Rgba::new(0, 0, 0, 12)
        };
        fill_rect(pixels, w, h, layout.master_mute, reveal_bg);
        stroke_rounded_rect_sdf_rgba32(
            pixels,
            w,
            h,
            layout.master_mute,
            CornerRadii::ZERO,
            1.0,
            border,
        );
    }
    draw_speaker_glyph(
        pixels,
        w,
        h,
        layout.master_mute.x + 8,
        layout.master_mute.y + 10,
        vol,
        state.muted,
        fg,
        muted_fg,
        false,
    );

    // Horizontal accent slider + live peak meter hairline directly underneath.
    let track = layout.master_slider;
    let is_dragging = state.active_drag == Some(SliderTarget::Master);
    let span = (track.w - 1).max(1);
    let thumb_cx = track.x + (span * vol as i32 + 50) / 100;
    let fill_w = (thumb_cx - track.x).clamp(0, track.w);

    fill_rect(pixels, w, h, track, track_bg);
    if fill_w > 0 && !state.muted {
        let fill_col = if is_dragging { accent_active } else { accent };
        fill_rect(pixels, w, h, Rect::new(track.x, track.y, fill_w, track.h), fill_col);
    }
    draw_win10_level_meter(pixels, w, h, track, vol, state.muted, state.master_peak, state.dark_mode);

    // Tall Fluent pill thumb (8 x 24, rounded 4px) with active drag feedback.
    let thumb_w = 8;
    let thumb_h = 24;
    let thumb = Rect::new(
        thumb_cx - thumb_w / 2,
        track.y + track.h / 2 - thumb_h / 2,
        thumb_w,
        thumb_h,
    );
    let thumb_col = if state.muted {
        muted_fg
    } else if is_dragging {
        if state.dark_mode {
            Rgba::from_hex(0xFFFFFF)
        } else {
            accent_active
        }
    } else {
        accent
    };
    fill_rounded_rect_sdf_rgba32(pixels, w, h, thumb, CornerRadii::uniform(4.0), thumb_col);
    // Subtle top specular highlight on pill thumb.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(thumb.x + 2, thumb.y + 2, thumb.w - 4, 2),
        Rgba::new(255, 255, 255, 70),
    );

    // Large numeric volume readout (e.g. "75").
    let num = format!("{}", if state.muted { 0 } else { vol });
    let num_style = TextStyle::bold(20.0);
    let nw = measure_text_px(&num, num_style);
    let nx = layout.card.right() - 16 - nw;
    draw_text_rgba32(
        pixels,
        w as usize,
        nx,
        layout.master_mute.y + 6,
        &num,
        [fg.r, fg.g, fg.b, fg.a],
        num_style,
        layout.card.right() - 8,
    );
}

// ============================================================================
// Era 4: Windows 11 WinUI 3 8px SDF rounded Mica card + expandable per-app mixer
// ============================================================================

fn render_win11_mica(
    state: &VolumeFlyoutState,
    layout: &FlyoutLayout,
    pixels: &mut [u8],
    w: u32,
    h: u32,
) {
    let card_radii = CornerRadii::uniform(8.0);
    draw_elevation_shadow_rgba32(
        pixels,
        w,
        h,
        layout.card,
        card_radii,
        ElevationPreset::Win11MenuFlyout,
    );

    let (
        bg_top,
        bg_bot,
        border,
        top_rim,
        divider,
        fg,
        sub_fg,
        track_bg,
        accent,
        thumb_ring,
        thumb_border,
        btn_bg,
        btn_border,
        row_card_bg,
        row_card_border,
    ) = if state.dark_mode {
        (
            Rgba::new(48, 50, 54, 244),
            Rgba::new(38, 39, 42, 244),
            Rgba::new(255, 255, 255, 28),
            Rgba::new(255, 255, 255, 20),
            Rgba::new(255, 255, 255, 20),
            Rgba::from_hex(0xFFFFFF),
            Rgba::from_hex(0xC5C5C5),
            Rgba::new(255, 255, 255, 76),
            Rgba::from_hex(0x60CDFF),
            Rgba::from_hex(0x454545),
            Rgba::new(255, 255, 255, 36),
            Rgba::new(255, 255, 255, 16),
            Rgba::new(255, 255, 255, 22),
            Rgba::new(255, 255, 255, 10),
            Rgba::new(255, 255, 255, 16),
        )
    } else {
        (
            Rgba::new(247, 249, 252, 246),
            Rgba::new(239, 240, 244, 246),
            Rgba::new(0, 0, 0, 24),
            Rgba::new(255, 255, 255, 175),
            Rgba::new(0, 0, 0, 18),
            Rgba::from_hex(0x1A1A1A),
            Rgba::from_hex(0x5D5D5D),
            Rgba::new(0, 0, 0, 70),
            Rgba::from_hex(0x0067C0),
            Rgba::from_hex(0xFFFFFF),
            Rgba::new(0, 0, 0, 42),
            Rgba::new(0, 0, 0, 10),
            Rgba::new(0, 0, 0, 18),
            Rgba::new(255, 255, 255, 130),
            Rgba::new(0, 0, 0, 14),
        )
    };

    // 8px SDF rounded Mica card with subtle vertical tint + inner top specular rim + 1px border.
    fill_rounded_vertical_gradient_sdf(pixels, w, h, layout.card, card_radii, bg_top, bg_bot);
    let inner_rim = Rect::new(
        layout.card.x + 1,
        layout.card.y + 1,
        (layout.card.w - 2).max(2),
        (layout.card.h - 2).max(2),
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        inner_rim,
        CornerRadii::uniform(7.0),
        1.0,
        top_rim,
    );
    stroke_rounded_rect_sdf_rgba32(pixels, w, h, layout.card, card_radii, 1.0, border);

    // Output device header with miniature speaker badge + expandable mixer chevron button.
    draw_channel_badge_icon(
        pixels,
        w,
        h,
        layout.card.x + 16,
        layout.card.y + 15,
        AudioChannelKind::Device,
        fg,
        accent,
    );
    draw_text_rgba32(
        pixels,
        w as usize,
        layout.card.x + 32,
        layout.card.y + 16,
        &state.output_device,
        [fg.r, fg.g, fg.b, fg.a],
        TextStyle::bold(12.0),
        layout.mixer_toggle.x - 8,
    );

    fill_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        layout.mixer_toggle,
        CornerRadii::uniform(4.0),
        btn_bg,
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        layout.mixer_toggle,
        CornerRadii::uniform(4.0),
        1.0,
        btn_border,
    );
    let chev_dir = if state.mixer_expanded {
        ChevronDir::Down
    } else {
        ChevronDir::Right
    };
    draw_chevron(
        pixels,
        w,
        h,
        layout.mixer_toggle.x + layout.mixer_toggle.w / 2,
        layout.mixer_toggle.y + layout.mixer_toggle.h / 2,
        4,
        chev_dir,
        fg,
    );

    // Master row: speaker mute toggle + rounded accent slider + live level meter + circular thumb.
    draw_win11_slider_row(
        pixels,
        w,
        h,
        layout.master_mute,
        layout.master_slider,
        layout.card.right() - 14,
        state.master_volume,
        state.muted,
        state.master_peak,
        state.active_drag == Some(SliderTarget::Master),
        state.dark_mode,
        fg,
        sub_fg,
        track_bg,
        accent,
        thumb_ring,
        thumb_border,
        btn_bg,
        btn_border,
    );

    // Expandable per-app Volume Mixer section.
    if state.mixer_expanded && !layout.channels.is_empty() {
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(layout.card.x + 14, layout.card.y + 92, layout.card.w - 28, 1),
            divider,
        );
        draw_text_rgba32(
            pixels,
            w as usize,
            layout.card.x + 16,
            layout.card.y + 100,
            "Volume mixer",
            [sub_fg.r, sub_fg.g, sub_fg.b, sub_fg.a],
            TextStyle::bold(11.0),
            layout.card.right() - 16,
        );

        for ch_layout in &layout.channels {
            let Some(ch) = state.channels.get(ch_layout.channel_index) else {
                continue;
            };
            // Subtle WinUI 3 elevated card well behind each app channel row.
            fill_rounded_rect_sdf_rgba32(
                pixels,
                w,
                h,
                ch_layout.bounds,
                CornerRadii::uniform(4.0),
                row_card_bg,
            );
            stroke_rounded_rect_sdf_rgba32(
                pixels,
                w,
                h,
                ch_layout.bounds,
                CornerRadii::uniform(4.0),
                1.0,
                row_card_border,
            );
            draw_channel_badge_icon(
                pixels,
                w,
                h,
                ch_layout.bounds.x + 6,
                ch_layout.bounds.y + 2,
                ch.kind,
                sub_fg,
                accent,
            );
            draw_text_rgba32(
                pixels,
                w as usize,
                ch_layout.bounds.x + 21,
                ch_layout.bounds.y + 3,
                &ch.name,
                [fg.r, fg.g, fg.b, fg.a],
                TextStyle::regular(11.0),
                layout.card.right() - 18,
            );
            draw_win11_slider_row(
                pixels,
                w,
                h,
                ch_layout.mute_button,
                ch_layout.slider_track,
                layout.card.right() - 14,
                ch.volume,
                ch.muted || state.muted,
                ch.peak_level,
                state.active_drag == Some(SliderTarget::Channel(ch_layout.channel_index)),
                state.dark_mode,
                fg,
                sub_fg,
                track_bg,
                accent,
                thumb_ring,
                thumb_border,
                btn_bg,
                btn_border,
            );
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_win11_slider_row(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    mute_btn: Rect,
    track: Rect,
    readout_right_x: i32,
    volume: u8,
    muted: bool,
    peak_level: f32,
    is_dragging: bool,
    dark_mode: bool,
    fg: Rgba,
    sub_fg: Rgba,
    track_bg: Rgba,
    accent: Rgba,
    thumb_ring: Rgba,
    thumb_border: Rgba,
    btn_bg: Rgba,
    btn_border: Rgba,
) {
    let vol = volume.min(100);

    // Speaker mute toggle button with crisp 1px WinUI 3 border.
    let mute_fill = if muted {
        if dark_mode {
            Rgba::new(220, 72, 72, 34)
        } else {
            Rgba::new(196, 43, 28, 22)
        }
    } else {
        btn_bg
    };
    fill_rounded_rect_sdf_rgba32(pixels, w, h, mute_btn, CornerRadii::uniform(4.0), mute_fill);
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        mute_btn,
        CornerRadii::uniform(4.0),
        1.0,
        btn_border,
    );
    draw_speaker_glyph(
        pixels,
        w,
        h,
        mute_btn.x + (mute_btn.w - 18) / 2,
        mute_btn.y + (mute_btn.h - 14) / 2,
        vol,
        muted,
        fg,
        if muted {
            Rgba::from_hex(0xD13438)
        } else {
            sub_fg
        },
        false,
    );

    // Rounded horizontal track.
    let track_radii = CornerRadii::uniform(2.0);
    fill_rounded_rect_sdf_rgba32(pixels, w, h, track, track_radii, track_bg);

    let span = (track.w - 1).max(1);
    let cx = track.x + (span * vol as i32 + 50) / 100;
    let fill_w = (cx - track.x).clamp(0, track.w);
    if fill_w > 0 && !muted {
        let fill_rect_box = Rect::new(track.x, track.y, fill_w.max(4), track.h);
        fill_rounded_rect_sdf_rgba32(pixels, w, h, fill_rect_box, track_radii, accent);
    }

    // Sleek live per-app / master audio level meter directly below the slider track.
    draw_win11_level_meter(pixels, w, h, track, vol, muted, peak_level, dark_mode);

    // Circular WinUI 3 thumb with subtle elevation ring, outer ring, and accent dot
    // (dot contracts slightly during active drag, matching WinUI 3 Slider animation).
    let thumb_d = 20;
    let cy = track.y + track.h / 2;
    let shadow_rect = Rect::new(cx - thumb_d / 2, cy - thumb_d / 2 + 1, thumb_d, thumb_d);
    fill_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        shadow_rect,
        CornerRadii::uniform(10.0),
        Rgba::new(0, 0, 0, 26),
    );
    let outer = Rect::new(cx - thumb_d / 2, cy - thumb_d / 2, thumb_d, thumb_d);
    fill_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        outer,
        CornerRadii::uniform(10.0),
        thumb_ring,
    );
    stroke_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        outer,
        CornerRadii::uniform(10.0),
        1.0,
        thumb_border,
    );
    let inner_d = if is_dragging { 8 } else { 10 };
    let inner = Rect::new(cx - inner_d / 2, cy - inner_d / 2, inner_d, inner_d);
    let inner_col = if muted { sub_fg } else { accent };
    fill_rounded_rect_sdf_rgba32(
        pixels,
        w,
        h,
        inner,
        CornerRadii::uniform((inner_d as f32) * 0.5),
        inner_col,
    );

    // Numeric volume readout.
    let num = format!("{}", if muted { 0 } else { vol });
    let style = TextStyle::regular(12.0);
    let nw = measure_text_px(&num, style);
    draw_text_rgba32(
        pixels,
        w as usize,
        readout_right_x - nw,
        cy - 6,
        &num,
        [sub_fg.r, sub_fg.g, sub_fg.b, sub_fg.a],
        style,
        readout_right_x + 4,
    );
}

// ============================================================================
// Geometry, hit-testing, and low-level drawing primitives
// ============================================================================

#[inline]
fn rect_contains(r: Rect, x: i32, y: i32) -> bool {
    !r.is_empty() && x >= r.x && x < r.right() && y >= r.y && y < r.bottom()
}

fn slider_value_from_point(track: Rect, vertical: bool, x: i32, y: i32) -> u8 {
    if vertical {
        if track.h <= 1 {
            return 0;
        }
        let clamped_y = y.clamp(track.y, track.bottom() - 1);
        let from_bottom = (track.bottom() - 1) - clamped_y;
        let pct = (from_bottom * 100 + (track.h - 1) / 2) / (track.h - 1);
        pct.clamp(0, 100) as u8
    } else {
        if track.w <= 1 {
            return 0;
        }
        let clamped_x = x.clamp(track.x, track.right() - 1);
        let from_left = clamped_x - track.x;
        let pct = (from_left * 100 + (track.w - 1) / 2) / (track.w - 1);
        pct.clamp(0, 100) as u8
    }
}

fn short_device_label(name: &str) -> &str {
    match name.find(" (") {
        Some(idx) if idx > 0 => &name[..idx],
        _ => name,
    }
}

fn truncate_label(label: &str, max_chars: usize) -> String {
    if label.chars().count() <= max_chars {
        return String::from(label);
    }
    let mut out: String = label.chars().take(max_chars.saturating_sub(2)).collect();
    out.push_str("..");
    out
}

#[inline]
fn blend_px(dst: &mut [u8], src: Rgba) {
    if src.a == 0 {
        return;
    }
    if src.a == 255 {
        dst[0] = src.r;
        dst[1] = src.g;
        dst[2] = src.b;
        dst[3] = 255;
        return;
    }
    let sa = src.a as u32;
    let inv = 255 - sa;
    let da = dst[3] as u32;
    let out_a = sa + (da * inv) / 255;
    if out_a == 0 {
        return;
    }
    dst[0] = ((src.r as u32 * sa + dst[0] as u32 * da * inv / 255) / out_a).min(255) as u8;
    dst[1] = ((src.g as u32 * sa + dst[1] as u32 * da * inv / 255) / out_a).min(255) as u8;
    dst[2] = ((src.b as u32 * sa + dst[2] as u32 * da * inv / 255) / out_a).min(255) as u8;
    dst[3] = out_a.min(255) as u8;
}

fn put_pixel(pixels: &mut [u8], w: u32, h: u32, x: i32, y: i32, color: Rgba) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = ((y as usize) * (w as usize) + (x as usize)) * 4;
    if idx + 4 <= pixels.len() {
        blend_px(&mut pixels[idx..idx + 4], color);
    }
}

fn fill_rect(pixels: &mut [u8], w: u32, h: u32, rect: Rect, color: Rgba) {
    if rect.is_empty() || color.a == 0 {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w as i32);
    let y1 = rect.bottom().min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    for y in y0..y1 {
        let row = (y as usize) * (w as usize);
        for x in x0..x1 {
            let idx = (row + x as usize) * 4;
            blend_px(&mut pixels[idx..idx + 4], color);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_3d_bevel(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    r: Rect,
    raised: bool,
    hi_outer: Rgba,
    hi_inner: Rgba,
    sh_inner: Rgba,
    sh_outer: Rgba,
) {
    if r.w < 4 || r.h < 4 {
        return;
    }
    let (tl_out, tl_in, br_in, br_out) = if raised {
        (hi_outer, hi_inner, sh_inner, sh_outer)
    } else {
        (sh_inner, sh_outer, hi_inner, hi_outer)
    };
    // Outer top & left
    fill_rect(pixels, w, h, Rect::new(r.x, r.y, r.w, 1), tl_out);
    fill_rect(pixels, w, h, Rect::new(r.x, r.y, 1, r.h), tl_out);
    // Outer bottom & right
    fill_rect(pixels, w, h, Rect::new(r.x, r.bottom() - 1, r.w, 1), br_out);
    fill_rect(pixels, w, h, Rect::new(r.right() - 1, r.y, 1, r.h), br_out);
    // Inner top & left
    fill_rect(pixels, w, h, Rect::new(r.x + 1, r.y + 1, r.w - 2, 1), tl_in);
    fill_rect(pixels, w, h, Rect::new(r.x + 1, r.y + 1, 1, r.h - 2), tl_in);
    // Inner bottom & right
    fill_rect(pixels, w, h, Rect::new(r.x + 1, r.bottom() - 2, r.w - 2, 1), br_in);
    fill_rect(pixels, w, h, Rect::new(r.right() - 2, r.y + 1, 1, r.h - 2), br_in);
}

fn draw_checkmark(pixels: &mut [u8], w: u32, h: u32, x: i32, y: i32, color: Rgba) {
    let pts = [
        (0, 3),
        (0, 4),
        (1, 4),
        (1, 5),
        (2, 5),
        (2, 6),
        (3, 4),
        (3, 5),
        (4, 3),
        (4, 4),
        (5, 2),
        (5, 3),
        (6, 1),
        (6, 2),
    ];
    for (dx, dy) in pts {
        put_pixel(pixels, w, h, x + dx, y + dy, color);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChevronDir {
    Up,
    Down,
    Right,
}

#[inline]
fn lerp_u8(a: u8, b: u8, num: i32, den: i32) -> u8 {
    if den <= 0 {
        return a;
    }
    let t = num.clamp(0, den);
    (a as i32 + ((b as i32 - a as i32) * t + den / 2) / den).clamp(0, 255) as u8
}

#[inline]
fn lerp_rgba(a: Rgba, b: Rgba, num: i32, den: i32) -> Rgba {
    Rgba::new(
        lerp_u8(a.r, b.r, num, den),
        lerp_u8(a.g, b.g, num, den),
        lerp_u8(a.b, b.b, num, den),
        lerp_u8(a.a, b.a, num, den),
    )
}

#[inline]
fn rounded_rect_sdf(px: f32, py: f32, rect: Rect, radii: CornerRadii) -> f32 {
    let cx = rect.x as f32 + rect.w as f32 * 0.5;
    let cy = rect.y as f32 + rect.h as f32 * 0.5;
    let hx = rect.w as f32 * 0.5;
    let hy = rect.h as f32 * 0.5;
    let dx = px - cx;
    let dy = py - cy;
    let r = if dy < 0.0 {
        if dx < 0.0 {
            radii.tl
        } else {
            radii.tr
        }
    } else if dx < 0.0 {
        radii.bl
    } else {
        radii.br
    }
    .min(hx)
    .min(hy)
    .max(0.0);

    let qx = dx.abs() - (hx - r);
    let qy = dy.abs() - (hy - r);
    let ox = qx.max(0.0);
    let oy = qy.max(0.0);
    (ox * ox + oy * oy).sqrt() + qx.max(qy).min(0.0) - r
}

fn fill_vertical_gradient(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    rect: Rect,
    top: Rgba,
    bottom: Rgba,
) {
    if rect.is_empty() || (top.a == 0 && bottom.a == 0) {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w as i32);
    let y1 = rect.bottom().min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let den = (rect.h - 1).max(1);
    for y in y0..y1 {
        let col = lerp_rgba(top, bottom, y - rect.y, den);
        if col.a == 0 {
            continue;
        }
        let row = (y as usize) * (w as usize);
        for x in x0..x1 {
            let idx = (row + x as usize) * 4;
            blend_px(&mut pixels[idx..idx + 4], col);
        }
    }
}

fn fill_rounded_vertical_gradient_sdf(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    rect: Rect,
    radii: CornerRadii,
    top: Rgba,
    bottom: Rgba,
) {
    if rect.is_empty() || (top.a == 0 && bottom.a == 0) {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w as i32);
    let y1 = rect.bottom().min(h as i32);
    if x0 >= x1 || y0 >= y1 {
        return;
    }
    let den = (rect.h - 1).max(1);
    for y in y0..y1 {
        let base_col = lerp_rgba(top, bottom, y - rect.y, den);
        if base_col.a == 0 {
            continue;
        }
        let row = (y as usize) * (w as usize);
        let py = y as f32 + 0.5;
        for x in x0..x1 {
            let d = rounded_rect_sdf(x as f32 + 0.5, py, rect, radii);
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }
            let a = ((base_col.a as f32) * cov + 0.5) as u8;
            if a == 0 {
                continue;
            }
            let idx = (row + x as usize) * 4;
            blend_px(
                &mut pixels[idx..idx + 4],
                Rgba::new(base_col.r, base_col.g, base_col.b, a),
            );
        }
    }
}

fn draw_aero_glass_streaks(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    rect: Rect,
    radii: CornerRadii,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w as i32);
    let y1 = rect.bottom().min(h as i32);
    for y in y0..y1 {
        let py = y as f32 + 0.5;
        let ly = y - rect.y;
        let row = (y as usize) * (w as usize);
        for x in x0..x1 {
            let lx = x - rect.x;
            // Two subtle diagonal Aero glass bands across the frame.
            let diag = lx + ly;
            let in_band1 = (18..46).contains(&diag);
            let in_band2 = (74..92).contains(&diag);
            if !in_band1 && !in_band2 {
                continue;
            }
            let d = rounded_rect_sdf(x as f32 + 0.5, py, rect, radii);
            let cov = (0.5 - d).clamp(0.0, 1.0);
            if cov <= 0.0 {
                continue;
            }
            let base_a = if in_band1 { 26.0 } else { 18.0 };
            let a = (base_a * cov + 0.5) as u8;
            if a > 0 {
                let idx = (row + x as usize) * 4;
                blend_px(&mut pixels[idx..idx + 4], Rgba::new(255, 255, 255, a));
            }
        }
    }
}

fn draw_acrylic_micro_grain(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    rect: Rect,
    dark_mode: bool,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = (rect.x + 1).max(0);
    let y0 = (rect.y + 1).max(0);
    let x1 = (rect.right() - 1).min(w as i32);
    let y1 = (rect.bottom() - 1).min(h as i32);
    for y in y0..y1 {
        let row = (y as usize) * (w as usize);
        for x in x0..x1 {
            // Deterministic lightweight hash for subtle frosted Acrylic grain.
            let mut hash = (x as u32).wrapping_mul(374761393)
                ^ (y as u32).wrapping_mul(668265263);
            hash = (hash ^ (hash >> 13)).wrapping_mul(1274126177);
            if (hash & 3) != 0 {
                continue;
            }
            let bright = ((hash >> 2) & 1) == 0;
            let col = if dark_mode {
                if bright {
                    Rgba::new(255, 255, 255, 6)
                } else {
                    Rgba::new(0, 0, 0, 8)
                }
            } else if bright {
                Rgba::new(255, 255, 255, 10)
            } else {
                Rgba::new(0, 0, 0, 5)
            };
            let idx = (row + x as usize) * 4;
            blend_px(&mut pixels[idx..idx + 4], col);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_win7_aero_level_meter(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    track: Rect,
    volume: u8,
    muted: bool,
    peak_level: f32,
) {
    let eff_peak = if muted || volume == 0 {
        0.0
    } else {
        peak_level.clamp(0.0, 1.0) * (volume as f32 / 100.0)
    };
    if eff_peak <= 0.01 {
        return;
    }
    let inner_h = (track.h - 2).max(1);
    let fill_h = ((inner_h as f32) * eff_peak).round() as i32;
    if fill_h <= 0 {
        return;
    }
    let meter = Rect::new(
        track.x + 1,
        track.bottom() - 1 - fill_h,
        (track.w - 2).max(1),
        fill_h,
    );
    fill_rounded_vertical_gradient_sdf(
        pixels,
        w,
        h,
        meter,
        CornerRadii::uniform(1.5),
        Rgba::from_hex(0x39DC52),
        Rgba::from_hex(0x1FB83C),
    );
    // Glossy vertical specular highlight along left half of meter bar.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(meter.x, meter.y, (meter.w / 2).max(1), meter.h),
        Rgba::new(155, 248, 168, 120),
    );
    // Subtle 2px Vista/Win7 segmented horizontal striations.
    let mut sy = meter.bottom() - 3;
    while sy > meter.y + 1 {
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(meter.x, sy, meter.w, 1),
            Rgba::new(14, 96, 28, 52),
        );
        sy -= 3;
    }
    // Bright peak-hold cap line at top of the active meter bar.
    fill_rect(
        pixels,
        w,
        h,
        Rect::new(meter.x, meter.y, meter.w, 1),
        Rgba::from_hex(0x76F786),
    );
}

#[allow(clippy::too_many_arguments)]
fn draw_win10_level_meter(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    track: Rect,
    volume: u8,
    muted: bool,
    peak_level: f32,
    dark_mode: bool,
) {
    let eff_peak = if muted || volume == 0 {
        0.0
    } else {
        peak_level.clamp(0.0, 1.0) * (volume as f32 / 100.0)
    };
    if eff_peak <= 0.01 {
        return;
    }
    let fill_w = ((track.w as f32) * eff_peak).round() as i32;
    if fill_w <= 0 {
        return;
    }
    let meter_y = track.bottom() + 2;
    let meter_col = if dark_mode {
        Rgba::new(76, 224, 104, 215)
    } else {
        Rgba::new(22, 168, 66, 215)
    };
    fill_rect(pixels, w, h, Rect::new(track.x, meter_y, fill_w, 1), meter_col);
}

#[allow(clippy::too_many_arguments)]
fn draw_win11_level_meter(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    track: Rect,
    volume: u8,
    muted: bool,
    peak_level: f32,
    dark_mode: bool,
) {
    let meter_y = track.bottom() + 2;
    let trough = Rect::new(track.x, meter_y, track.w, 2);
    let trough_col = if dark_mode {
        Rgba::new(255, 255, 255, 24)
    } else {
        Rgba::new(0, 0, 0, 22)
    };
    fill_rounded_rect_sdf_rgba32(pixels, w, h, trough, CornerRadii::uniform(1.0), trough_col);

    let eff_peak = if muted || volume == 0 {
        0.0
    } else {
        peak_level.clamp(0.0, 1.0) * (volume as f32 / 100.0)
    };
    if eff_peak <= 0.01 {
        return;
    }
    let fill_w = ((track.w as f32) * eff_peak).round() as i32;
    if fill_w <= 0 {
        return;
    }
    let bar = Rect::new(track.x, meter_y, fill_w.min(track.w), 2);
    let bar_col = if dark_mode {
        Rgba::from_hex(0x4CE068)
    } else {
        Rgba::from_hex(0x16B846)
    };
    fill_rounded_rect_sdf_rgba32(pixels, w, h, bar, CornerRadii::uniform(1.0), bar_col);
    // Bright peak tip pixel at the right edge of the active meter bar.
    if bar.w >= 3 {
        let tip_col = if dark_mode {
            Rgba::from_hex(0x88FF9E)
        } else {
            Rgba::from_hex(0x39E268)
        };
        fill_rect(pixels, w, h, Rect::new(bar.right() - 2, bar.y, 2, 2), tip_col);
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_chevron(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    cx: i32,
    cy: i32,
    size: i32,
    dir: ChevronDir,
    color: Rgba,
) {
    let s = size.max(2);
    match dir {
        ChevronDir::Up => {
            for i in 0..=s {
                put_pixel(pixels, w, h, cx - i, cy - s / 2 + i, color);
                put_pixel(pixels, w, h, cx + i, cy - s / 2 + i, color);
            }
        }
        ChevronDir::Down => {
            for i in 0..=s {
                put_pixel(pixels, w, h, cx - s + i, cy - s / 2 + i, color);
                put_pixel(pixels, w, h, cx + s - i, cy - s / 2 + i, color);
            }
        }
        ChevronDir::Right => {
            for i in 0..=s {
                put_pixel(pixels, w, h, cx - s / 2 + i, cy - s + i, color);
                put_pixel(pixels, w, h, cx - s / 2 + i, cy + s - i, color);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_channel_badge_icon(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    x: i32,
    y: i32,
    kind: AudioChannelKind,
    fg: Rgba,
    accent: Rgba,
) {
    match kind {
        AudioChannelKind::Device => {
            // Compact 12x12 speaker glyph.
            fill_rect(pixels, w, h, Rect::new(x + 1, y + 4, 2, 4), fg);
            for col in 0..4 {
                let top = 4 - col;
                let height = 4 + col * 2;
                fill_rect(pixels, w, h, Rect::new(x + 3 + col, y + top, 1, height), fg);
            }
            put_pixel(pixels, w, h, x + 8, y + 4, accent);
            put_pixel(pixels, w, h, x + 9, y + 5, accent);
            put_pixel(pixels, w, h, x + 9, y + 6, accent);
            put_pixel(pixels, w, h, x + 8, y + 7, accent);
        }
        AudioChannelKind::SystemSounds => {
            // Compact 12x12 Windows bell / chime glyph.
            fill_rect(pixels, w, h, Rect::new(x + 5, y + 1, 2, 1), fg);
            fill_rect(pixels, w, h, Rect::new(x + 4, y + 2, 4, 2), fg);
            fill_rect(pixels, w, h, Rect::new(x + 3, y + 4, 6, 4), fg);
            fill_rect(pixels, w, h, Rect::new(x + 2, y + 8, 8, 1), fg);
            fill_rect(pixels, w, h, Rect::new(x + 5, y + 10, 2, 1), accent);
        }
        AudioChannelKind::Application => {
            // Compact 12x12 application window frame with accent titlebar.
            fill_rect(pixels, w, h, Rect::new(x + 1, y + 2, 10, 2), accent);
            fill_rect(pixels, w, h, Rect::new(x + 1, y + 4, 1, 6), fg);
            fill_rect(pixels, w, h, Rect::new(x + 10, y + 4, 1, 6), fg);
            fill_rect(pixels, w, h, Rect::new(x + 1, y + 10, 10, 1), fg);
            fill_rect(pixels, w, h, Rect::new(x + 3, y + 6, 5, 1), fg);
            fill_rect(pixels, w, h, Rect::new(x + 3, y + 8, 3, 1), fg);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_speaker_glyph(
    pixels: &mut [u8],
    w: u32,
    h: u32,
    x: i32,
    y: i32,
    volume: u8,
    muted: bool,
    fg: Rgba,
    mute_col: Rgba,
    prohibit_badge: bool,
) {
    // Speaker body box (3x6) + flared cone (5px wide).
    fill_rect(pixels, w, h, Rect::new(x, y + 4, 3, 6), fg);
    for col in 0..5 {
        let top = (4 - col).max(0);
        let bot = 10 + col;
        fill_rect(
            pixels,
            w,
            h,
            Rect::new(x + 3 + col, y + top, 1, (bot - top).min(14)),
            fg,
        );
    }

    if muted || volume == 0 {
        if prohibit_badge {
            // Win 7 Aero style red circular prohibit badge with white slash.
            let bx = x + 10;
            let by = y + 6;
            let badge = Rect::new(bx, by, 7, 7);
            fill_rounded_rect_sdf_rgba32(
                pixels,
                w,
                h,
                badge,
                CornerRadii::uniform(3.5),
                mute_col,
            );
            for i in 1..6 {
                put_pixel(pixels, w, h, bx + i, by + i, Rgba::from_hex(0xFFFFFF));
            }
        } else {
            // Crisp 'x' mute indicator to the right of the cone.
            for i in 0..5 {
                put_pixel(pixels, w, h, x + 11 + i, y + 4 + i, mute_col);
                put_pixel(pixels, w, h, x + 15 - i, y + 4 + i, mute_col);
            }
        }
    } else {
        // 1 to 3 curved sound wave arcs scaled by volume level.
        if volume >= 1 {
            put_pixel(pixels, w, h, x + 10, y + 5, fg);
            put_pixel(pixels, w, h, x + 11, y + 6, fg);
            put_pixel(pixels, w, h, x + 11, y + 7, fg);
            put_pixel(pixels, w, h, x + 10, y + 8, fg);
        }
        if volume >= 34 {
            put_pixel(pixels, w, h, x + 12, y + 3, fg);
            put_pixel(pixels, w, h, x + 13, y + 4, fg);
            put_pixel(pixels, w, h, x + 14, y + 5, fg);
            put_pixel(pixels, w, h, x + 14, y + 6, fg);
            put_pixel(pixels, w, h, x + 14, y + 7, fg);
            put_pixel(pixels, w, h, x + 14, y + 8, fg);
            put_pixel(pixels, w, h, x + 13, y + 9, fg);
            put_pixel(pixels, w, h, x + 12, y + 10, fg);
        }
        if volume >= 67 {
            put_pixel(pixels, w, h, x + 14, y + 1, fg);
            put_pixel(pixels, w, h, x + 15, y + 2, fg);
            put_pixel(pixels, w, h, x + 16, y + 3, fg);
            put_pixel(pixels, w, h, x + 17, y + 4, fg);
            put_pixel(pixels, w, h, x + 17, y + 5, fg);
            put_pixel(pixels, w, h, x + 17, y + 6, fg);
            put_pixel(pixels, w, h, x + 17, y + 7, fg);
            put_pixel(pixels, w, h, x + 17, y + 8, fg);
            put_pixel(pixels, w, h, x + 17, y + 9, fg);
            put_pixel(pixels, w, h, x + 16, y + 10, fg);
            put_pixel(pixels, w, h, x + 15, y + 11, fg);
            put_pixel(pixels, w, h, x + 14, y + 12, fg);
        }
    }
}

// ============================================================================
// Unit tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn count_non_zero_alpha(buf: &[u8]) -> usize {
        buf.chunks_exact(4).filter(|px| px[3] > 0).count()
    }

    fn has_green_meter_pixels(buf: &[u8]) -> bool {
        buf.chunks_exact(4)
            .any(|px| px[3] > 200 && px[1] > 180 && px[1] > px[0].saturating_add(60))
    }

    #[test]
    fn all_four_eras_render_non_empty_frames() {
        let eras = [
            VolumeEra::Classic2kXp,
            VolumeEra::Win7Aero,
            VolumeEra::Win10Fluent,
            VolumeEra::Win11Mica,
        ];
        for era in eras {
            let state = VolumeFlyoutState::new(era);
            let (w, h) = state.preferred_size();
            let mut buf = vec![0u8; (w * h * 4) as usize];
            render_volume_flyout_rgba32(&state, &mut buf, w, h);
            let painted = count_non_zero_alpha(&buf);
            assert!(
                painted > (w * h / 2) as usize,
                "era {:?} rendered too few pixels: {}",
                era,
                painted
            );
        }
    }

    #[test]
    fn win7_aero_draws_live_green_meter_and_clears_when_muted() {
        let mut state = VolumeFlyoutState::new(VolumeEra::Win7Aero);
        state.master_volume = 80;
        state.master_peak = 0.85;
        state.muted = false;

        let (w, h) = state.preferred_size();
        let mut active = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&state, &mut active, w, h);
        assert!(
            has_green_meter_pixels(&active),
            "expected green audio level meter pixels in Win7 Aero"
        );

        state.toggle_mute();
        let mut muted_buf = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&state, &mut muted_buf, w, h);
        assert!(
            !has_green_meter_pixels(&muted_buf),
            "green meter bar must be empty when muted"
        );
    }

    #[test]
    fn win7_aero_and_win11_mixer_expand_and_collapse_via_click() {
        for era in [VolumeEra::Win7Aero, VolumeEra::Win11Mica] {
            let mut state = VolumeFlyoutState::new(era);
            assert!(!state.mixer_expanded);
            let (w, h) = state.preferred_size();
            let layout = state.compute_layout(w, h);
            assert!(!layout.mixer_toggle.is_empty());

            let cx = layout.mixer_toggle.x + layout.mixer_toggle.w / 2;
            let cy = layout.mixer_toggle.y + layout.mixer_toggle.h / 2;
            assert_eq!(state.handle_click(cx, cy, w, h), FlyoutAction::MixerToggled(true));
            assert!(state.mixer_expanded);

            let (ew, eh) = state.preferred_size();
            let expanded_layout = state.compute_layout(ew, eh);
            assert_eq!(expanded_layout.channels.len(), state.channels.len());

            let mut buf = vec![0u8; (ew * eh * 4) as usize];
            render_volume_flyout_rgba32(&state, &mut buf, ew, eh);
            assert!(count_non_zero_alpha(&buf) > (ew * eh / 2) as usize);

            // Click again to collapse.
            let cx2 = expanded_layout.mixer_toggle.x + expanded_layout.mixer_toggle.w / 2;
            let cy2 = expanded_layout.mixer_toggle.y + expanded_layout.mixer_toggle.h / 2;
            assert_eq!(
                state.handle_click(cx2, cy2, ew, eh),
                FlyoutAction::MixerToggled(false)
            );
            assert!(!state.mixer_expanded);
        }
    }

    #[test]
    fn win11_mica_card_has_sdf_rounded_transparent_corners() {
        let state = VolumeFlyoutState::new(VolumeEra::Win11Mica);
        let (w, h) = state.preferred_size();
        let layout = state.compute_layout(w, h);
        let mut buf = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&state, &mut buf, w, h);

        // Card interior center must be heavily opaque.
        let cx = (layout.card.x + layout.card.w / 2) as usize;
        let cy = (layout.card.y + layout.card.h / 2) as usize;
        let center_a = buf[(cy * w as usize + cx) * 4 + 3];
        assert!(center_a >= 230, "expected opaque Mica card interior, got alpha {center_a}");

        // Exact top-left corner of the 8px rounded card box is outside the arc,
        // so its alpha should only be the faint ambient shadow, far below card fill.
        let tl_x = layout.card.x as usize;
        let tl_y = layout.card.y as usize;
        let corner_a = buf[(tl_y * w as usize + tl_x) * 4 + 3];
        assert!(
            corner_a < 80,
            "expected rounded transparent corner outside r=8 arc, got alpha {corner_a}"
        );
    }

    #[test]
    fn interactive_click_and_drag_clamping_across_all_eras() {
        for era in [
            VolumeEra::Classic2kXp,
            VolumeEra::Win7Aero,
            VolumeEra::Win10Fluent,
            VolumeEra::Win11Mica,
        ] {
            let mut state = VolumeFlyoutState::new(era);
            let (w, h) = state.preferred_size();
            let layout = state.compute_layout(w, h);

            // Click center of master slider -> ~50%.
            let sx = layout.master_slider.x + layout.master_slider.w / 2;
            let sy = layout.master_slider.y + layout.master_slider.h / 2;
            let click_act = state.handle_click(sx, sy, w, h);
            assert!(matches!(click_act, FlyoutAction::MasterVolumeChanged(v) if (48..=52).contains(&v)));

            // Drag far past maximum end -> must clamp to 100.
            let (max_x, max_y) = if layout.master_vertical {
                (sx, -500)
            } else {
                (5000, sy)
            };
            assert_eq!(
                state.handle_drag(max_x, max_y, w, h),
                FlyoutAction::MasterVolumeChanged(100)
            );
            assert_eq!(state.master_volume, 100);

            // Drag far past minimum end -> must clamp to 0.
            let (min_x, min_y) = if layout.master_vertical {
                (sx, 5000)
            } else {
                (-500, sy)
            };
            assert_eq!(
                state.handle_drag(min_x, min_y, w, h),
                FlyoutAction::MasterVolumeChanged(0)
            );
            assert_eq!(state.master_volume, 0);

            state.end_drag();

            // Click mute button toggles mute twice.
            let mx = layout.master_mute.x + layout.master_mute.w / 2;
            let my = layout.master_mute.y + layout.master_mute.h / 2;
            assert_eq!(
                state.handle_click(mx, my, w, h),
                FlyoutAction::MasterMuteToggled(true)
            );
            assert!(state.muted);
            assert_eq!(
                state.handle_click(mx, my, w, h),
                FlyoutAction::MasterMuteToggled(false)
            );
            assert!(!state.muted);
        }
    }

    #[test]
    fn per_channel_mixer_click_drag_and_mute_work() {
        let mut state = VolumeFlyoutState::new(VolumeEra::Win11Mica);
        state.mixer_expanded = true;
        let (w, h) = state.preferred_size();
        let layout = state.compute_layout(w, h);
        assert!(layout.channels.len() >= 2);

        let ch0 = layout.channels[0];
        let sx = ch0.slider_track.x + ch0.slider_track.w / 2;
        let sy = ch0.slider_track.y + ch0.slider_track.h / 2;
        let act = state.handle_click(sx, sy, w, h);
        assert!(matches!(
            act,
            FlyoutAction::ChannelVolumeChanged { index: 0, volume } if (48..=52).contains(&volume)
        ));

        // Drag channel 0 far right -> clamps to 100.
        assert_eq!(
            state.handle_drag(9999, sy, w, h),
            FlyoutAction::ChannelVolumeChanged {
                index: 0,
                volume: 100,
            }
        );
        assert_eq!(state.channels[0].volume, 100);

        // Drag channel 0 far left -> clamps to 0.
        assert_eq!(
            state.handle_drag(-9999, sy, w, h),
            FlyoutAction::ChannelVolumeChanged {
                index: 0,
                volume: 0,
            }
        );
        assert_eq!(state.channels[0].volume, 0);

        // Toggle channel 0 mute.
        let mx = ch0.mute_button.x + ch0.mute_button.w / 2;
        let my = ch0.mute_button.y + ch0.mute_button.h / 2;
        assert_eq!(
            state.handle_click(mx, my, w, h),
            FlyoutAction::ChannelMuteToggled {
                index: 0,
                muted: true,
            }
        );
        assert!(state.channels[0].muted);
        assert_eq!(state.channels[0].effective_volume(), 0);
    }

    #[test]
    fn setters_and_channel_constructors_clamp_bounds() {
        let mut state = VolumeFlyoutState::new(VolumeEra::Win10Fluent);
        state.set_master_volume(255);
        assert_eq!(state.master_volume, 100);

        let ch = AudioChannel::new("app.loud", "Loud App", AudioChannelKind::Application, 180, false, 2.5);
        assert_eq!(ch.volume, 100);
        assert_eq!(ch.peak_level, 1.0);

        let quiet = AudioChannel::new("app.quiet", "Quiet App", AudioChannelKind::Application, 0, true, -0.5);
        assert_eq!(quiet.volume, 0);
        assert_eq!(quiet.peak_level, 0.0);
        assert_eq!(quiet.effective_volume(), 0);
    }

    #[test]
    fn device_channel_stays_in_sync_with_master() {
        let mut state = VolumeFlyoutState::new(VolumeEra::Win7Aero);
        state.channels.insert(0, AudioChannel::device("Speakers", 75));
        state.set_master_volume(42);
        assert_eq!(state.channels[0].volume, 42);

        state.set_channel_volume(0, 88);
        assert_eq!(state.master_volume, 88);

        state.toggle_mute();
        assert!(state.channels[0].muted);
        state.toggle_channel_mute(0);
        assert!(!state.muted);
    }

    fn has_green_meter_pixels_in_rect(buf: &[u8], w: u32, h: u32, rect: Rect) -> bool {
        let x0 = rect.x.max(0);
        let y0 = rect.y.max(0);
        let x1 = rect.right().min(w as i32);
        let y1 = rect.bottom().min(h as i32);
        for y in y0..y1 {
            let row = (y as usize) * (w as usize);
            for x in x0..x1 {
                let idx = (row + x as usize) * 4;
                let px = &buf[idx..idx + 4];
                if px[3] > 180 && px[1] > 140 && px[1] > px[0].saturating_add(45) {
                    return true;
                }
            }
        }
        false
    }

    #[test]
    fn smooth_drag_slider_emits_every_exact_volume_0_to_100_across_all_eras() {
        for era in [
            VolumeEra::Classic2kXp,
            VolumeEra::Win7Aero,
            VolumeEra::Win10Fluent,
            VolumeEra::Win11Mica,
        ] {
            let mut state = VolumeFlyoutState::new(era);
            let (w, h) = state.preferred_size();
            let layout = state.compute_layout(w, h);
            let track = layout.master_slider;

            // Start drag on the slider track.
            let start_x = track.x + track.w / 2;
            let start_y = track.y + track.h / 2;
            let _ = state.handle_click(start_x, start_y, w, h);
            assert_eq!(state.active_drag, Some(SliderTarget::Master));

            let mut seen = [false; 101];
            let mut prev = 0u8;

            if layout.master_vertical {
                // Sweep from bottom (0%) to top (100%).
                for py in (track.y..track.bottom()).rev() {
                    let act = state.handle_drag(start_x, py, w, h);
                    match act {
                        FlyoutAction::MasterVolumeChanged(v) => {
                            assert!(v >= prev, "era {:?} volume regressed: {} < {}", era, v, prev);
                            assert_eq!(state.master_volume, v);
                            seen[v as usize] = true;
                            prev = v;
                        }
                        other => panic!("era {:?} unexpected drag action: {:?}", era, other),
                    }
                }
            } else {
                // Sweep from left (0%) to right (100%).
                for px in track.x..track.right() {
                    let act = state.handle_drag(px, start_y, w, h);
                    match act {
                        FlyoutAction::MasterVolumeChanged(v) => {
                            assert!(v >= prev, "era {:?} volume regressed: {} < {}", era, v, prev);
                            assert_eq!(state.master_volume, v);
                            seen[v as usize] = true;
                            prev = v;
                        }
                        other => panic!("era {:?} unexpected drag action: {:?}", era, other),
                    }
                }
            }

            assert_eq!(prev, 100, "era {:?} sweep must reach exact 100", era);
            for (vol, &was_seen) in seen.iter().enumerate() {
                assert!(
                    was_seen,
                    "era {:?} smooth drag skipped exact volume {}",
                    era, vol
                );
            }
            state.end_drag();
            assert_eq!(state.active_drag, None);
        }
    }

    #[test]
    fn smooth_drag_per_app_channel_slider_emits_exact_0_to_100_in_win7_and_win11() {
        for era in [VolumeEra::Win7Aero, VolumeEra::Win11Mica] {
            let mut state = VolumeFlyoutState::new(era);
            state.mixer_expanded = true;
            let (w, h) = state.preferred_size();
            let layout = state.compute_layout(w, h);
            assert!(layout.channels.len() >= 2);

            let ch_layout = layout.channels[1];
            let track = ch_layout.slider_track;
            let cx = track.x + track.w / 2;
            let cy = track.y + track.h / 2;

            let _ = state.handle_click(cx, cy, w, h);
            assert_eq!(state.active_drag, Some(SliderTarget::Channel(ch_layout.channel_index)));

            let mut seen = [false; 101];
            let mut prev = 0u8;

            if ch_layout.vertical {
                for py in (track.y..track.bottom()).rev() {
                    match state.handle_drag(cx, py, w, h) {
                        FlyoutAction::ChannelVolumeChanged { index, volume } => {
                            assert_eq!(index, ch_layout.channel_index);
                            assert!(volume >= prev);
                            assert_eq!(state.channels[index].volume, volume);
                            seen[volume as usize] = true;
                            prev = volume;
                        }
                        other => panic!("unexpected channel drag action: {:?}", other),
                    }
                }
            } else {
                for px in track.x..track.right() {
                    match state.handle_drag(px, cy, w, h) {
                        FlyoutAction::ChannelVolumeChanged { index, volume } => {
                            assert_eq!(index, ch_layout.channel_index);
                            assert!(volume >= prev);
                            assert_eq!(state.channels[index].volume, volume);
                            seen[volume as usize] = true;
                            prev = volume;
                        }
                        other => panic!("unexpected channel drag action: {:?}", other),
                    }
                }
            }

            assert_eq!(prev, 100);
            for (vol, &was_seen) in seen.iter().enumerate() {
                assert!(
                    was_seen,
                    "era {:?} channel smooth drag skipped exact volume {}",
                    era, vol
                );
            }
        }
    }

    #[test]
    fn per_app_level_meters_render_and_clear_on_mute_in_win7_and_win11() {
        for (era, dark_mode) in [
            (VolumeEra::Win7Aero, false),
            (VolumeEra::Win11Mica, false),
            (VolumeEra::Win11Mica, true),
        ] {
            let mut state = VolumeFlyoutState::new(era);
            state.dark_mode = dark_mode;
            state.mixer_expanded = true;
            state.channels[0].volume = 80;
            state.channels[0].peak_level = 0.85;
            state.channels[1].volume = 90;
            state.channels[1].peak_level = 0.90;

            let (w, h) = state.preferred_size();
            let layout = state.compute_layout(w, h);
            assert!(layout.channels.len() >= 2);

            let meter_rect_for = |ch: ChannelLayout| {
                if ch.vertical {
                    ch.slider_track
                } else {
                    Rect::new(ch.slider_track.x, ch.slider_track.bottom() + 2, ch.slider_track.w, 2)
                }
            };
            let m0 = meter_rect_for(layout.channels[0]);
            let m1 = meter_rect_for(layout.channels[1]);

            let mut active = vec![0u8; (w * h * 4) as usize];
            render_volume_flyout_rgba32(&state, &mut active, w, h);
            assert!(
                has_green_meter_pixels_in_rect(&active, w, h, m0),
                "era {:?} dark={} expected green level meter for channel 0",
                era,
                dark_mode
            );
            assert!(
                has_green_meter_pixels_in_rect(&active, w, h, m1),
                "era {:?} dark={} expected green level meter for channel 1",
                era,
                dark_mode
            );

            // Mute only channel 1: channel 1 meter clears while channel 0 stays active.
            state.toggle_channel_mute(1);
            let mut ch1_muted = vec![0u8; (w * h * 4) as usize];
            render_volume_flyout_rgba32(&state, &mut ch1_muted, w, h);
            assert!(
                has_green_meter_pixels_in_rect(&ch1_muted, w, h, m0),
                "unmuted channel 0 meter should stay visible"
            );
            assert!(
                !has_green_meter_pixels_in_rect(&ch1_muted, w, h, m1),
                "muted channel 1 meter must clear"
            );

            // Mute master: all per-app level meters clear.
            state.toggle_mute();
            let mut master_muted = vec![0u8; (w * h * 4) as usize];
            render_volume_flyout_rgba32(&state, &mut master_muted, w, h);
            assert!(
                !has_green_meter_pixels_in_rect(&master_muted, w, h, m0),
                "channel 0 meter must clear when master is muted"
            );
            assert!(
                !has_green_meter_pixels_in_rect(&master_muted, w, h, m1),
                "channel 1 meter must clear when master is muted"
            );
        }
    }

    #[test]
    fn win10_fluent_light_and_dark_themes_and_peak_meter() {
        let mut dark = VolumeFlyoutState::new(VolumeEra::Win10Fluent);
        dark.dark_mode = true;
        dark.master_volume = 80;
        dark.master_peak = 0.85;
        let (w, h) = dark.preferred_size();
        let layout = dark.compute_layout(w, h);
        let mut dark_buf = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&dark, &mut dark_buf, w, h);

        let mut light = dark.clone();
        light.dark_mode = false;
        let mut light_buf = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&light, &mut light_buf, w, h);

        // Background sample near top-left interior should be dark vs light.
        let sx = (layout.card.x + 4) as usize;
        let sy = (layout.card.y + 4) as usize;
        let idx = (sy * w as usize + sx) * 4;
        assert!(dark_buf[idx] < 60, "expected dark Fluent surface");
        assert!(light_buf[idx] > 200, "expected light Fluent surface");

        // Live peak meter line directly beneath track clears when muted.
        let meter_rect = Rect::new(
            layout.master_slider.x,
            layout.master_slider.bottom() + 2,
            layout.master_slider.w,
            1,
        );
        assert!(has_green_meter_pixels_in_rect(&dark_buf, w, h, meter_rect));

        dark.toggle_mute();
        let mut muted_buf = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&dark, &mut muted_buf, w, h);
        assert!(!has_green_meter_pixels_in_rect(&muted_buf, w, h, meter_rect));
    }

    #[test]
    fn win11_mica_dark_mode_and_active_drag_thumb_feedback() {
        let mut state = VolumeFlyoutState::new(VolumeEra::Win11Mica);
        state.dark_mode = true;
        state.mixer_expanded = true;
        state.master_volume = 50;
        let (w, h) = state.preferred_size();
        let layout = state.compute_layout(w, h);

        let mut idle_buf = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&state, &mut idle_buf, w, h);

        // Rounded corner transparency preserved in dark mode.
        let tl_idx = (layout.card.y as usize * w as usize + layout.card.x as usize) * 4;
        assert!(idle_buf[tl_idx + 3] < 80);

        state.active_drag = Some(SliderTarget::Master);
        let mut drag_buf = vec![0u8; (w * h * 4) as usize];
        render_volume_flyout_rgba32(&state, &mut drag_buf, w, h);

        assert_ne!(
            idle_buf, drag_buf,
            "active drag state should visibly update WinUI 3 thumb rendering"
        );
    }

    #[test]
    fn zero_sized_and_undersized_buffers_do_not_panic() {
        let mut state = VolumeFlyoutState::new(VolumeEra::Win11Mica);
        let mut empty = Vec::new();
        render_volume_flyout_rgba32(&state, &mut empty, 0, 0);
        render_volume_flyout_rgba32(&state, &mut empty, 100, 100);
        assert_eq!(state.handle_click(10, 10, 0, 0), FlyoutAction::None);
        assert_eq!(state.handle_drag(10, 10, 0, 0), FlyoutAction::None);
    }

    #[test]
    fn distinct_rgba32_frames_across_all_eras_and_font_smoothing_raii() {
        use crate::ported::text_render::current_font_smoothing_mode;

        let eras = [
            VolumeEra::Classic2kXp,
            VolumeEra::Win7Aero,
            VolumeEra::Win10Fluent,
            VolumeEra::Win11Mica,
        ];
        let (w, h) = (360u32, 260u32);
        let before_mode = current_font_smoothing_mode();
        let mut frames = Vec::new();
        for era in eras {
            let state = VolumeFlyoutState::new(era);
            let mut buf = vec![0u8; (w * h * 4) as usize];
            render_volume_flyout_rgba32(&state, &mut buf, w, h);
            assert_eq!(
                current_font_smoothing_mode(),
                before_mode,
                "font smoothing mode must be restored after rendering {era:?}"
            );
            frames.push((era, buf));
        }

        for i in 0..frames.len() {
            for j in (i + 1)..frames.len() {
                let diff_px = frames[i]
                    .1
                    .chunks_exact(4)
                    .zip(frames[j].1.chunks_exact(4))
                    .filter(|(a, b)| a != b)
                    .count();
                assert!(
                    diff_px > 500,
                    "expected distinct RGBA32 frames between {:?} and {:?}, diff_px={diff_px}",
                    frames[i].0,
                    frames[j].0
                );
            }
        }
    }
}
