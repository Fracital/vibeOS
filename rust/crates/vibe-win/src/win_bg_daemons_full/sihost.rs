//! `sihost.exe` - Shell Infrastructure Host.
//!
//! Owns immersive shell visual synchronization, system theme and accent color
//! broadcasts, and desktop wallpaper change notifications.

use std::collections::BTreeMap;

/// System/App visual theme mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeMode {
    Light,
    Dark,
    HighContrast,
}

/// Desktop wallpaper scaling mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WallpaperFit {
    Fill,
    Fit,
    Stretch,
    Tile,
    Center,
    Span,
}

/// Accent palette synchronized across Start, Taskbar, and title bars.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AccentPalette {
    pub accent_argb: u32,
    pub show_on_taskbar: bool,
    pub show_on_titlebars: bool,
    pub transparency_enabled: bool,
}

impl Default for AccentPalette {
    fn default() -> Self {
        Self {
            accent_argb: 0xFF00_78D7,
            show_on_taskbar: true,
            show_on_titlebars: false,
            transparency_enabled: true,
        }
    }
}

/// Visual broadcast event emitted by `sihost.exe`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ShellVisualEvent {
    ThemeChanged {
        system_theme: ThemeMode,
        app_theme: ThemeMode,
        revision: u64,
    },
    AccentChanged {
        palette: AccentPalette,
        revision: u64,
    },
    WallpaperChanged {
        path: String,
        fit: WallpaperFit,
        revision: u64,
    },
    DpiScaleChanged {
        scale_percent: u16,
        revision: u64,
    },
}

/// Registered shell visual subscriber (e.g. `explorer.exe`, `StartMenuExperienceHost.exe`).
#[derive(Debug, Clone)]
pub struct VisualSubscriber {
    pub id: u32,
    pub client_name: String,
    pub pending_events: Vec<ShellVisualEvent>,
}

/// Shell Infrastructure Host (`sihost.exe`).
#[derive(Debug, Clone)]
pub struct SihostDaemon {
    pub system_theme: ThemeMode,
    pub app_theme: ThemeMode,
    pub accent: AccentPalette,
    pub wallpaper_path: String,
    pub wallpaper_fit: WallpaperFit,
    pub dpi_scale_percent: u16,
    pub sync_revision: u64,
    pub subscribers: BTreeMap<u32, VisualSubscriber>,
    next_sub_id: u32,
}

impl Default for SihostDaemon {
    fn default() -> Self {
        Self::new()
    }
}

impl SihostDaemon {
    pub fn new() -> Self {
        Self {
            system_theme: ThemeMode::Dark,
            app_theme: ThemeMode::Light,
            accent: AccentPalette::default(),
            wallpaper_path: "C:\\Windows\\Web\\Wallpaper\\Windows\\img0.jpg".to_string(),
            wallpaper_fit: WallpaperFit::Fill,
            dpi_scale_percent: 100,
            sync_revision: 1,
            subscribers: BTreeMap::new(),
            next_sub_id: 1,
        }
    }

    pub fn subscribe(&mut self, client_name: impl Into<String>) -> u32 {
        let id = self.next_sub_id;
        self.next_sub_id += 1;
        self.subscribers.insert(
            id,
            VisualSubscriber {
                id,
                client_name: client_name.into(),
                pending_events: Vec::new(),
            },
        );
        id
    }

    fn broadcast(&mut self, event: ShellVisualEvent) {
        for sub in self.subscribers.values_mut() {
            sub.pending_events.push(event.clone());
        }
    }

    pub fn set_theme(&mut self, system_theme: ThemeMode, app_theme: ThemeMode) {
        self.system_theme = system_theme;
        self.app_theme = app_theme;
        self.sync_revision += 1;
        self.broadcast(ShellVisualEvent::ThemeChanged {
            system_theme,
            app_theme,
            revision: self.sync_revision,
        });
    }

    pub fn set_accent(&mut self, palette: AccentPalette) {
        self.accent = palette;
        self.sync_revision += 1;
        self.broadcast(ShellVisualEvent::AccentChanged {
            palette,
            revision: self.sync_revision,
        });
    }

    pub fn set_wallpaper(&mut self, path: impl Into<String>, fit: WallpaperFit) {
        let path = path.into();
        self.wallpaper_path = path.clone();
        self.wallpaper_fit = fit;
        self.sync_revision += 1;
        self.broadcast(ShellVisualEvent::WallpaperChanged {
            path,
            fit,
            revision: self.sync_revision,
        });
    }

    pub fn set_dpi_scale(&mut self, scale_percent: u16) {
        self.dpi_scale_percent = scale_percent.clamp(100, 400);
        self.sync_revision += 1;
        self.broadcast(ShellVisualEvent::DpiScaleChanged {
            scale_percent: self.dpi_scale_percent,
            revision: self.sync_revision,
        });
    }

    pub fn drain_events(&mut self, subscriber_id: u32) -> Vec<ShellVisualEvent> {
        self.subscribers
            .get_mut(&subscriber_id)
            .map(|s| std::mem::take(&mut s.pending_events))
            .unwrap_or_default()
    }
}
