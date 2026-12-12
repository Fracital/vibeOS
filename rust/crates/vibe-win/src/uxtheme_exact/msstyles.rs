//! Authentic `.msstyles` visual style catalog, per-era palettes, and 9-slice
//! RGBA32 sprite synthesizer across Windows XP Luna (Blue, Olive, Silver),
//! Windows Vista Aero, Windows 7 Aero, Windows 8.1, Windows 10 Fluent, and
//! Windows 11 Mica (Light and Dark).

/// Supported Windows visual style eras.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ThemeEra {
    XpLunaBlue,
    XpLunaOlive,
    XpLunaSilver,
    VistaAero,
    Win7Aero,
    Win81,
    Win10Fluent,
    Win11MicaLight,
    Win11MicaDark,
}

impl ThemeEra {
    /// Returns all 9 supported theme eras in chronological order.
    pub const fn all() -> [ThemeEra; 9] {
        [
            ThemeEra::XpLunaBlue,
            ThemeEra::XpLunaOlive,
            ThemeEra::XpLunaSilver,
            ThemeEra::VistaAero,
            ThemeEra::Win7Aero,
            ThemeEra::Win81,
            ThemeEra::Win10Fluent,
            ThemeEra::Win11MicaLight,
            ThemeEra::Win11MicaDark,
        ]
    }

    /// Canonical `.msstyles` file name for this era.
    pub const fn msstyles_filename(self) -> &'static str {
        match self {
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => {
                "luna.msstyles"
            }
            ThemeEra::VistaAero
            | ThemeEra::Win7Aero
            | ThemeEra::Win81
            | ThemeEra::Win10Fluent
            | ThemeEra::Win11MicaLight
            | ThemeEra::Win11MicaDark => "aero.msstyles",
        }
    }

    /// Sub-style color scheme name inside the `.msstyles` resource.
    pub const fn color_scheme(self) -> &'static str {
        match self {
            ThemeEra::XpLunaBlue => "NormalColor",
            ThemeEra::XpLunaOlive => "Homestead",
            ThemeEra::XpLunaSilver => "Metallic",
            ThemeEra::VistaAero => "NormalColor",
            ThemeEra::Win7Aero => "NormalColor",
            ThemeEra::Win81 => "NormalColor",
            ThemeEra::Win10Fluent => "NormalColor",
            ThemeEra::Win11MicaLight => "NormalColor",
            ThemeEra::Win11MicaDark => "DarkMode",
        }
    }

    /// True if this era uses a dark surface palette.
    pub const fn is_dark(self) -> bool {
        matches!(self, ThemeEra::Win11MicaDark)
    }

    /// True if this era uses Aero translucent glass frames and glow text.
    pub const fn is_aero_glass(self) -> bool {
        matches!(self, ThemeEra::VistaAero | ThemeEra::Win7Aero)
    }

    /// Default corner radius in pixels for standard controls in this era.
    pub const fn control_corner_radius(self) -> i32 {
        match self {
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => 3,
            ThemeEra::VistaAero | ThemeEra::Win7Aero => 3,
            ThemeEra::Win81 | ThemeEra::Win10Fluent => 0,
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => 4,
        }
    }

    /// Default corner radius in pixels for top-level window captions.
    pub const fn window_corner_radius(self) -> i32 {
        match self {
            ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver => 7,
            ThemeEra::VistaAero | ThemeEra::Win7Aero => 6,
            ThemeEra::Win81 | ThemeEra::Win10Fluent => 0,
            ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => 8,
        }
    }
}

/// Straight-alpha 8-bit RGBA color.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rgba32 {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub a: u8,
}

impl Rgba32 {
    pub const TRANSPARENT: Rgba32 = Rgba32 {
        r: 0,
        g: 0,
        b: 0,
        a: 0,
    };
    pub const BLACK: Rgba32 = Rgba32 {
        r: 0,
        g: 0,
        b: 0,
        a: 255,
    };
    pub const WHITE: Rgba32 = Rgba32 {
        r: 255,
        g: 255,
        b: 255,
        a: 255,
    };

    pub const fn rgb(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b, a: 255 }
    }

    pub const fn rgba(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self { r, g, b, a }
    }

    /// Converts a Win32 `COLORREF` (`0x00BBGGRR`) to an opaque `Rgba32`.
    pub const fn from_colorref(cr: u32) -> Self {
        Self {
            r: (cr & 0xFF) as u8,
            g: ((cr >> 8) & 0xFF) as u8,
            b: ((cr >> 16) & 0xFF) as u8,
            a: 255,
        }
    }

    /// Converts this color to a Win32 `COLORREF` (`0x00BBGGRR`).
    pub const fn to_colorref(self) -> u32 {
        (self.r as u32) | ((self.g as u32) << 8) | ((self.b as u32) << 16)
    }

    /// Linearly interpolates between `self` (`t = 0`) and `other` (`t = 255`).
    pub const fn lerp(self, other: Self, t: u8) -> Self {
        let inv = 255u32 - t as u32;
        let tu = t as u32;
        Self {
            r: ((self.r as u32 * inv + other.r as u32 * tu + 127) / 255) as u8,
            g: ((self.g as u32 * inv + other.g as u32 * tu + 127) / 255) as u8,
            b: ((self.b as u32 * inv + other.b as u32 * tu + 127) / 255) as u8,
            a: ((self.a as u32 * inv + other.a as u32 * tu + 127) / 255) as u8,
        }
    }

    /// Porter-Duff source-over composite of `src` over `self` (`dst`).
    pub const fn blend_over(self, src: Self) -> Self {
        if src.a == 255 {
            return src;
        }
        if src.a == 0 {
            return self;
        }
        let sa = src.a as u32;
        let inv_sa = 255 - sa;
        let da = self.a as u32;
        let out_a = sa + ((da * inv_sa + 127) / 255);
        if out_a == 0 {
            return Self::TRANSPARENT;
        }
        const fn blend_ch(sc: u8, dc: u8, sa: u32, da: u32, inv_sa: u32, out_a: u32) -> u8 {
            let num = (sc as u32 * sa * 255) + (dc as u32 * da * inv_sa);
            let denom = out_a * 255;
            ((num + denom / 2) / denom) as u8
        }
        Self {
            r: blend_ch(src.r, self.r, sa, da, inv_sa, out_a),
            g: blend_ch(src.g, self.g, sa, da, inv_sa, out_a),
            b: blend_ch(src.b, self.b, sa, da, inv_sa, out_a),
            a: out_a as u8,
        }
    }
}

/// Win32 `RECT` with exclusive `right` and `bottom` coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Rect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl Rect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn from_xywh(x: i32, y: i32, w: i32, h: i32) -> Self {
        Self {
            left: x,
            top: y,
            right: x + w,
            bottom: y + h,
        }
    }

    pub const fn width(self) -> i32 {
        if self.right > self.left {
            self.right - self.left
        } else {
            0
        }
    }

    pub const fn height(self) -> i32 {
        if self.bottom > self.top {
            self.bottom - self.top
        } else {
            0
        }
    }

    pub const fn is_empty(self) -> bool {
        self.right <= self.left || self.bottom <= self.top
    }

    pub const fn intersect(self, other: Self) -> Self {
        let left = if self.left > other.left {
            self.left
        } else {
            other.left
        };
        let top = if self.top > other.top {
            self.top
        } else {
            other.top
        };
        let right = if self.right < other.right {
            self.right
        } else {
            other.right
        };
        let bottom = if self.bottom < other.bottom {
            self.bottom
        } else {
            other.bottom
        };
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn contains(self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }

    pub const fn deflate(self, margins: SizingMargins) -> Self {
        Self {
            left: self.left + margins.left,
            top: self.top + margins.top,
            right: self.right - margins.right,
            bottom: self.bottom - margins.bottom,
        }
    }

    pub const fn inflate(self, margins: SizingMargins) -> Self {
        Self {
            left: self.left - margins.left,
            top: self.top - margins.top,
            right: self.right + margins.right,
            bottom: self.bottom + margins.bottom,
        }
    }
}

/// `.msstyles` `TMT_SIZINGMARGINS` defining the unstretched border thickness
/// for 9-slice rendering.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SizingMargins {
    pub left: i32,
    pub right: i32,
    pub top: i32,
    pub bottom: i32,
}

impl SizingMargins {
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            left,
            right,
            top,
            bottom,
        }
    }

    pub const fn uniform(m: i32) -> Self {
        Self {
            left: m,
            right: m,
            top: m,
            bottom: m,
        }
    }
}

/// RGBA32 software pixel buffer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Surface32 {
    pub width: u32,
    pub height: u32,
    pub pixels: Vec<Rgba32>,
}

impl Surface32 {
    pub fn new(width: u32, height: u32, fill: Rgba32) -> Self {
        let len = (width as usize).saturating_mul(height as usize);
        Self {
            width,
            height,
            pixels: vec![fill; len],
        }
    }

    pub const fn bounds(&self) -> Rect {
        Rect::new(0, 0, self.width as i32, self.height as i32)
    }

    pub fn clear(&mut self, color: Rgba32) {
        self.pixels.fill(color);
    }

    pub fn get_pixel(&self, x: i32, y: i32) -> Option<Rgba32> {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return None;
        }
        Some(self.pixels[y as usize * self.width as usize + x as usize])
    }

    pub fn set_pixel(&mut self, x: i32, y: i32, color: Rgba32) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        self.pixels[y as usize * self.width as usize + x as usize] = color;
    }

    pub fn blend_pixel(&mut self, x: i32, y: i32, src: Rgba32) {
        if x < 0 || y < 0 || x >= self.width as i32 || y >= self.height as i32 {
            return;
        }
        let idx = y as usize * self.width as usize + x as usize;
        self.pixels[idx] = self.pixels[idx].blend_over(src);
    }

    pub fn fill_rect(&mut self, rect: Rect, color: Rgba32) {
        let clipped = rect.intersect(self.bounds());
        if clipped.is_empty() {
            return;
        }
        for y in clipped.top..clipped.bottom {
            let row = y as usize * self.width as usize;
            for x in clipped.left..clipped.right {
                self.pixels[row + x as usize] = self.pixels[row + x as usize].blend_over(color);
            }
        }
    }
}

// ============================================================================
// Exact Windows Visual Style Class / Part / State Catalogs (vssym32.h)
// ============================================================================

/// Visual style class names supported by `.msstyles`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ThemeClass {
    Button,
    Window,
    Taskbar,
    Taskband,
    StartPanel,
    TrayNotify,
    ScrollBar,
    Menu,
    Tab,
    Progress,
    ListView,
    TreeView,
    Header,
    Edit,
    ComboBox,
    TrackBar,
    ToolBar,
}

impl ThemeClass {
    /// Parses a Win32 semicolon-delimited class list (such as
    /// `"DarkMode_Explorer::ScrollBar;ScrollBar"` or `"BUTTON"`), returning the
    /// resolved `ThemeClass` and whether a dark-mode subclass prefix was used.
    pub fn parse_class_list(class_list: &str) -> Option<(Self, bool)> {
        for raw_entry in class_list.split(';') {
            let entry = raw_entry.trim();
            if entry.is_empty() {
                continue;
            }
            let (prefix, base) = match entry.rsplit_once("::") {
                Some((p, b)) => (p.trim(), b.trim()),
                None => ("", entry),
            };
            let prefix_dark = prefix.to_ascii_lowercase().contains("darkmode");
            let class = match base.to_ascii_uppercase().as_str() {
                "BUTTON" => Some(ThemeClass::Button),
                "WINDOW" => Some(ThemeClass::Window),
                "TASKBAR" | "TASKBAR2" => Some(ThemeClass::Taskbar),
                "TASKBAND" | "TASKBAND2" => Some(ThemeClass::Taskband),
                "STARTPANEL" | "STARTPANELPRIV" => Some(ThemeClass::StartPanel),
                "TRAYNOTIFY" | "TRAYNOTIFYHORIZ" | "TRAYNOTIFYVERT" => Some(ThemeClass::TrayNotify),
                "SCROLLBAR" => Some(ThemeClass::ScrollBar),
                "MENU" => Some(ThemeClass::Menu),
                "TAB" => Some(ThemeClass::Tab),
                "PROGRESS" => Some(ThemeClass::Progress),
                "LISTVIEW" | "ITEMSVIEW" => Some(ThemeClass::ListView),
                "TREEVIEW" => Some(ThemeClass::TreeView),
                "HEADER" => Some(ThemeClass::Header),
                "EDIT" => Some(ThemeClass::Edit),
                "COMBOBOX" => Some(ThemeClass::ComboBox),
                "TRACKBAR" => Some(ThemeClass::TrackBar),
                "TOOLBAR" => Some(ThemeClass::ToolBar),
                _ => None,
            };
            if let Some(c) = class {
                return Some((c, prefix_dark));
            }
        }
        None
    }

    /// Canonical Win32 class name string.
    pub const fn as_str(self) -> &'static str {
        match self {
            ThemeClass::Button => "BUTTON",
            ThemeClass::Window => "WINDOW",
            ThemeClass::Taskbar => "TASKBAR",
            ThemeClass::Taskband => "TASKBAND",
            ThemeClass::StartPanel => "STARTPANEL",
            ThemeClass::TrayNotify => "TRAYNOTIFY",
            ThemeClass::ScrollBar => "SCROLLBAR",
            ThemeClass::Menu => "MENU",
            ThemeClass::Tab => "TAB",
            ThemeClass::Progress => "PROGRESS",
            ThemeClass::ListView => "LISTVIEW",
            ThemeClass::TreeView => "TREEVIEW",
            ThemeClass::Header => "HEADER",
            ThemeClass::Edit => "EDIT",
            ThemeClass::ComboBox => "COMBOBOX",
            ThemeClass::TrackBar => "TRACKBAR",
            ThemeClass::ToolBar => "TOOLBAR",
        }
    }

    /// Returns true if `(part_id, state_id)` is a defined part/state for this class.
    pub const fn is_part_defined(self, part_id: i32, state_id: i32) -> bool {
        if state_id < 0 {
            return false;
        }
        match self {
            ThemeClass::Button => matches!(part_id, 1..=7),
            ThemeClass::Window => matches!(part_id, 1..=23),
            ThemeClass::Taskbar => matches!(part_id, 1..=8),
            ThemeClass::Taskband => matches!(part_id, 1..=3),
            ThemeClass::StartPanel => matches!(part_id, 1..=19),
            ThemeClass::TrayNotify => matches!(part_id, 1..=2),
            ThemeClass::ScrollBar => matches!(part_id, 1..=10),
            ThemeClass::Menu => matches!(part_id, 1..=16),
            ThemeClass::Tab => matches!(part_id, 1..=11),
            ThemeClass::Progress => matches!(part_id, 1..=12),
            ThemeClass::ListView => matches!(part_id, 1..=10),
            ThemeClass::TreeView => matches!(part_id, 1..=4),
            ThemeClass::Header => matches!(part_id, 1..=7),
            ThemeClass::Edit => matches!(part_id, 1..=9),
            ThemeClass::ComboBox => matches!(part_id, 1..=8),
            ThemeClass::TrackBar => matches!(part_id, 1..=10),
            ThemeClass::ToolBar => matches!(part_id, 1..=7),
        }
    }
}

// --- BUTTON parts and states ---
pub const BP_PUSHBUTTON: i32 = 1;
pub const BP_RADIOBUTTON: i32 = 2;
pub const BP_CHECKBOX: i32 = 3;
pub const BP_GROUPBOX: i32 = 4;
pub const BP_USERBUTTON: i32 = 5;
pub const BP_COMMANDLINK: i32 = 6;
pub const BP_COMMANDLINKGLYPH: i32 = 7;

pub const PBS_NORMAL: i32 = 1;
pub const PBS_HOT: i32 = 2;
pub const PBS_PRESSED: i32 = 3;
pub const PBS_DISABLED: i32 = 4;
pub const PBS_DEFAULTED: i32 = 5;
pub const PBS_DEFAULTED_ANIMATING: i32 = 6;

pub const CBS_UNCHECKEDNORMAL: i32 = 1;
pub const CBS_UNCHECKEDHOT: i32 = 2;
pub const CBS_UNCHECKEDPRESSED: i32 = 3;
pub const CBS_UNCHECKEDDISABLED: i32 = 4;
pub const CBS_CHECKEDNORMAL: i32 = 5;
pub const CBS_CHECKEDHOT: i32 = 6;
pub const CBS_CHECKEDPRESSED: i32 = 7;
pub const CBS_CHECKEDDISABLED: i32 = 8;
pub const CBS_MIXEDNORMAL: i32 = 9;
pub const CBS_MIXEDHOT: i32 = 10;
pub const CBS_MIXEDPRESSED: i32 = 11;
pub const CBS_MIXEDDISABLED: i32 = 12;

pub const RBS_UNCHECKEDNORMAL: i32 = 1;
pub const RBS_UNCHECKEDHOT: i32 = 2;
pub const RBS_UNCHECKEDPRESSED: i32 = 3;
pub const RBS_UNCHECKEDDISABLED: i32 = 4;
pub const RBS_CHECKEDNORMAL: i32 = 5;
pub const RBS_CHECKEDHOT: i32 = 6;
pub const RBS_CHECKEDPRESSED: i32 = 7;
pub const RBS_CHECKEDDISABLED: i32 = 8;

pub const GBS_NORMAL: i32 = 1;
pub const GBS_DISABLED: i32 = 2;

// --- WINDOW parts and states ---
pub const WP_CAPTION: i32 = 1;
pub const WP_SMALLCAPTION: i32 = 2;
pub const WP_MINCAPTION: i32 = 3;
pub const WP_SMALLMINCAPTION: i32 = 4;
pub const WP_MAXCAPTION: i32 = 5;
pub const WP_SMALLMAXCAPTION: i32 = 6;
pub const WP_FRAMELEFT: i32 = 7;
pub const WP_FRAMERIGHT: i32 = 8;
pub const WP_FRAMEBOTTOM: i32 = 9;
pub const WP_SMALLFRAMELEFT: i32 = 10;
pub const WP_SMALLFRAMERIGHT: i32 = 11;
pub const WP_SMALLFRAMEBOTTOM: i32 = 12;
pub const WP_SYSBUTTON: i32 = 13;
pub const WP_MDISYSBUTTON: i32 = 14;
pub const WP_MINBUTTON: i32 = 15;
pub const WP_MDIMINBUTTON: i32 = 16;
pub const WP_MAXBUTTON: i32 = 17;
pub const WP_CLOSEBUTTON: i32 = 18;
pub const WP_SMALLCLOSEBUTTON: i32 = 19;
pub const WP_MDICLOSEBUTTON: i32 = 20;
pub const WP_RESTOREBUTTON: i32 = 21;
pub const WP_MDIRESTOREBUTTON: i32 = 22;
pub const WP_HELPBUTTON: i32 = 23;

pub const CS_ACTIVE: i32 = 1;
pub const CS_INACTIVE: i32 = 2;
pub const CS_DISABLED: i32 = 3;

pub const FS_ACTIVE: i32 = 1;
pub const FS_INACTIVE: i32 = 2;

pub const MINBS_NORMAL: i32 = 1;
pub const MINBS_HOT: i32 = 2;
pub const MINBS_PUSHED: i32 = 3;
pub const MINBS_DISABLED: i32 = 4;

pub const MAXBS_NORMAL: i32 = 1;
pub const MAXBS_HOT: i32 = 2;
pub const MAXBS_PUSHED: i32 = 3;
pub const MAXBS_DISABLED: i32 = 4;

pub const CLS_NORMAL: i32 = 1;
pub const CLS_HOT: i32 = 2;
pub const CLS_PUSHED: i32 = 3;
pub const CLS_DISABLED: i32 = 4;

// --- TASKBAR / TASKBAND / STARTPANEL / TRAYNOTIFY ---
pub const TBP_BACKGROUNDBOTTOM: i32 = 1;
pub const TBP_BACKGROUNDRIGHT: i32 = 2;
pub const TBP_BACKGROUNDTOP: i32 = 3;
pub const TBP_BACKGROUNDLEFT: i32 = 4;
pub const TBP_SIZINGBARBOTTOM: i32 = 5;
pub const TBP_SIZINGBARRIGHT: i32 = 6;
pub const TBP_SIZINGBARTOP: i32 = 7;
pub const TBP_SIZINGBARLEFT: i32 = 8;

pub const TDP_GROUPCOUNT: i32 = 1;
pub const TDP_FLASHBUTTON: i32 = 2;
pub const TDP_FLASHBUTTONGROUPMENU: i32 = 3;

pub const SPP_USERPANE: i32 = 1;
pub const SPP_MOREPROGRAMS: i32 = 2;
pub const SPP_MOREPROGRAMSARROW: i32 = 3;
pub const SPP_PROGLIST: i32 = 4;
pub const SPP_PROGLISTSEPARATOR: i32 = 5;
pub const SPP_PLACESLIST: i32 = 6;
pub const SPP_PLACESLISTSEPARATOR: i32 = 7;
pub const SPP_LOGOFF: i32 = 8;
pub const SPP_LOGOFFBUTTONS: i32 = 9;
pub const SPP_USERPICTURE: i32 = 10;
pub const SPP_PREVIEW: i32 = 11;

pub const TNP_BACKGROUND: i32 = 1;
pub const TNP_ANIMBACKGROUND: i32 = 2;

// --- SCROLLBAR ---
pub const SBP_ARROWBTN: i32 = 1;
pub const SBP_THUMBBTNHORZ: i32 = 2;
pub const SBP_THUMBBTNVERT: i32 = 3;
pub const SBP_LOWERTRACKHORZ: i32 = 4;
pub const SBP_UPPERTRACKHORZ: i32 = 5;
pub const SBP_LOWERTRACKVERT: i32 = 6;
pub const SBP_UPPERTRACKVERT: i32 = 7;
pub const SBP_GRIPPERHORZ: i32 = 8;
pub const SBP_GRIPPERVERT: i32 = 9;
pub const SBP_SIZEBOX: i32 = 10;

pub const ABS_UPNORMAL: i32 = 1;
pub const ABS_UPHOT: i32 = 2;
pub const ABS_UPPRESSED: i32 = 3;
pub const ABS_UPDISABLED: i32 = 4;
pub const ABS_DOWNNORMAL: i32 = 5;
pub const ABS_DOWNHOT: i32 = 6;
pub const ABS_DOWNPRESSED: i32 = 7;
pub const ABS_DOWNDISABLED: i32 = 8;
pub const ABS_LEFTNORMAL: i32 = 9;
pub const ABS_LEFTHOT: i32 = 10;
pub const ABS_LEFTPRESSED: i32 = 11;
pub const ABS_LEFTDISABLED: i32 = 12;
pub const ABS_RIGHTNORMAL: i32 = 13;
pub const ABS_RIGHTHOT: i32 = 14;
pub const ABS_RIGHTPRESSED: i32 = 15;
pub const ABS_RIGHTDISABLED: i32 = 16;

pub const SCRBS_NORMAL: i32 = 1;
pub const SCRBS_HOT: i32 = 2;
pub const SCRBS_PRESSED: i32 = 3;
pub const SCRBS_DISABLED: i32 = 4;
pub const SCRBS_HOVER: i32 = 5;

// --- MENU ---
pub const MENU_BARBACKGROUND: i32 = 7;
pub const MENU_BARITEM: i32 = 8;
pub const MENU_POPUPBACKGROUND: i32 = 9;
pub const MENU_POPUPBORDERS: i32 = 10;
pub const MENU_POPUPCHECK: i32 = 11;
pub const MENU_POPUPCHECKBACKGROUND: i32 = 12;
pub const MENU_POPUPGUTTER: i32 = 13;
pub const MENU_POPUPITEM: i32 = 14;
pub const MENU_POPUPSEPARATOR: i32 = 15;
pub const MENU_POPUPSUBMENU: i32 = 16;

pub const MPI_NORMAL: i32 = 1;
pub const MPI_HOT: i32 = 2;
pub const MPI_DISABLED: i32 = 3;
pub const MPI_DISABLEDHOT: i32 = 4;

// --- TAB ---
pub const TABP_TABITEM: i32 = 1;
pub const TABP_TABITEMLEFTEDGE: i32 = 2;
pub const TABP_TABITEMRIGHTEDGE: i32 = 3;
pub const TABP_TABITEMBOTHEDGE: i32 = 4;
pub const TABP_TOPTABITEM: i32 = 5;
pub const TABP_PANE: i32 = 9;
pub const TABP_BODY: i32 = 10;

pub const TIS_NORMAL: i32 = 1;
pub const TIS_HOT: i32 = 2;
pub const TIS_SELECTED: i32 = 3;
pub const TIS_DISABLED: i32 = 4;
pub const TIS_FOCUSED: i32 = 5;

// --- PROGRESS ---
pub const PP_BAR: i32 = 1;
pub const PP_BARVERT: i32 = 2;
pub const PP_CHUNK: i32 = 3;
pub const PP_CHUNKVERT: i32 = 4;
pub const PP_FILL: i32 = 5;
pub const PP_FILLVERT: i32 = 6;
pub const PP_TRANSPARENTBAR: i32 = 11;

pub const PBFS_NORMAL: i32 = 1;
pub const PBFS_ERROR: i32 = 2;
pub const PBFS_PAUSED: i32 = 3;
pub const PBFS_PARTIAL: i32 = 4;

// --- LISTVIEW ---
pub const LVP_LISTITEM: i32 = 1;
pub const LVP_LISTGROUP: i32 = 2;
pub const LVP_GROUPHEADER: i32 = 6;
pub const LVP_GROUPHEADERLINE: i32 = 7;

pub const LISS_NORMAL: i32 = 1;
pub const LISS_HOT: i32 = 2;
pub const LISS_SELECTED: i32 = 3;
pub const LISS_DISABLED: i32 = 4;
pub const LISS_SELECTEDNOTFOCUS: i32 = 5;
pub const LISS_HOTSELECTED: i32 = 6;

// --- TREEVIEW ---
pub const TVP_TREEITEM: i32 = 1;
pub const TVP_GLYPH: i32 = 2;
pub const TVP_BRANCH: i32 = 3;
pub const TVP_HOTGLYPH: i32 = 4;

pub const TREIS_NORMAL: i32 = 1;
pub const TREIS_HOT: i32 = 2;
pub const TREIS_SELECTED: i32 = 3;
pub const TREIS_DISABLED: i32 = 4;
pub const TREIS_SELECTEDNOTFOCUS: i32 = 5;
pub const TREIS_HOTSELECTED: i32 = 6;

pub const GLPS_CLOSED: i32 = 1;
pub const GLPS_OPENED: i32 = 2;

// --- HEADER ---
pub const HP_HEADERITEM: i32 = 1;
pub const HP_HEADERITEMLEFT: i32 = 2;
pub const HP_HEADERITEMRIGHT: i32 = 3;
pub const HP_HEADERSORTARROW: i32 = 4;

pub const HIS_NORMAL: i32 = 1;
pub const HIS_HOT: i32 = 2;
pub const HIS_PRESSED: i32 = 3;
pub const HIS_SORTEDNORMAL: i32 = 4;
pub const HIS_SORTEDHOT: i32 = 5;
pub const HIS_SORTEDPRESSED: i32 = 6;

// --- EDIT ---
pub const EP_EDITTEXT: i32 = 1;
pub const EP_BACKGROUND: i32 = 3;
pub const EP_BACKGROUNDWITHBORDER: i32 = 5;
pub const EP_EDITBORDER_NOSCROLL: i32 = 6;

pub const ETS_NORMAL: i32 = 1;
pub const ETS_HOT: i32 = 2;
pub const ETS_SELECTED: i32 = 3;
pub const ETS_DISABLED: i32 = 4;
pub const ETS_FOCUSED: i32 = 5;
pub const ETS_READONLY: i32 = 6;

// --- COMBOBOX ---
pub const CP_DROPDOWNBUTTON: i32 = 1;
pub const CP_BACKGROUND: i32 = 2;
pub const CP_BORDER: i32 = 4;
pub const CP_READONLY: i32 = 5;
pub const CP_DROPDOWNBUTTONRIGHT: i32 = 6;

pub const CBXS_NORMAL: i32 = 1;
pub const CBXS_HOT: i32 = 2;
pub const CBXS_PRESSED: i32 = 3;
pub const CBXS_DISABLED: i32 = 4;

// --- TRACKBAR ---
pub const TKP_TRACK: i32 = 1;
pub const TKP_TRACKVERT: i32 = 2;
pub const TKP_THUMB: i32 = 3;
pub const TKP_THUMBBOTTOM: i32 = 4;
pub const TKP_THUMBTOP: i32 = 5;
pub const TKP_THUMBVERT: i32 = 6;
pub const TKP_TICS: i32 = 9;

pub const TUS_NORMAL: i32 = 1;
pub const TUS_HOT: i32 = 2;
pub const TUS_PRESSED: i32 = 3;
pub const TUS_FOCUSED: i32 = 4;
pub const TUS_DISABLED: i32 = 5;

// --- TOOLBAR ---
pub const TP_BUTTON: i32 = 1;
pub const TP_DROPDOWNBUTTON: i32 = 2;
pub const TP_SPLITBUTTON: i32 = 3;
pub const TP_SPLITBUTTONDROPDOWN: i32 = 4;
pub const TP_SEPARATOR: i32 = 5;
pub const TP_SEPARATORVERT: i32 = 6;

pub const TS_NORMAL: i32 = 1;
pub const TS_HOT: i32 = 2;
pub const TS_PRESSED: i32 = 3;
pub const TS_DISABLED: i32 = 4;
pub const TS_CHECKED: i32 = 5;
pub const TS_HOTCHECKED: i32 = 6;

// ============================================================================
// Era Palette & Metrics
// ============================================================================

/// Authentic `.msstyles` color and metric tokens for a given `ThemeEra`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct EraPalette {
    pub window_bg: Rgba32,
    pub control_bg_top: Rgba32,
    pub control_bg_bottom: Rgba32,
    pub control_hot_top: Rgba32,
    pub control_hot_bottom: Rgba32,
    pub control_pressed_top: Rgba32,
    pub control_pressed_bottom: Rgba32,
    pub control_disabled_bg: Rgba32,
    pub border_normal: Rgba32,
    pub border_hot: Rgba32,
    pub border_pressed: Rgba32,
    pub border_disabled: Rgba32,
    pub border_defaulted: Rgba32,
    pub glow_hot: Rgba32,
    pub accent: Rgba32,
    pub accent_hot: Rgba32,
    pub text_normal: Rgba32,
    pub text_disabled: Rgba32,
    pub caption_active_top: Rgba32,
    pub caption_active_bottom: Rgba32,
    pub caption_inactive_top: Rgba32,
    pub caption_inactive_bottom: Rgba32,
    pub caption_text_active: Rgba32,
    pub caption_text_inactive: Rgba32,
    pub close_normal_top: Rgba32,
    pub close_normal_bottom: Rgba32,
    pub close_hot_top: Rgba32,
    pub close_hot_bottom: Rgba32,
    pub close_pressed_top: Rgba32,
    pub close_pressed_bottom: Rgba32,
    pub taskbar_top: Rgba32,
    pub taskbar_bottom: Rgba32,
    pub start_panel_bg: Rgba32,
    pub tray_bg: Rgba32,
    pub scrollbar_track: Rgba32,
    pub scrollbar_thumb_top: Rgba32,
    pub scrollbar_thumb_bottom: Rgba32,
    pub progress_track: Rgba32,
    pub progress_fill_top: Rgba32,
    pub progress_fill_bottom: Rgba32,
    pub selection_bg: Rgba32,
    pub selection_border: Rgba32,
    pub edit_bg: Rgba32,
    pub bevel_light: Rgba32,
    pub bevel_shadow: Rgba32,
    pub glossy_split: bool,
    pub caption_height: i32,
    pub scrollbar_width: i32,
    pub padded_border: i32,
    pub glow_size: i32,
}

impl EraPalette {
    /// Returns the authentic `.msstyles` palette and metrics for `era`.
    pub const fn for_era(era: ThemeEra) -> Self {
        match era {
            ThemeEra::XpLunaBlue => Self {
                window_bg: Rgba32::rgb(236, 233, 216),
                control_bg_top: Rgba32::rgb(255, 255, 255),
                control_bg_bottom: Rgba32::rgb(236, 235, 229),
                control_hot_top: Rgba32::rgb(255, 250, 238),
                control_hot_bottom: Rgba32::rgb(245, 235, 215),
                control_pressed_top: Rgba32::rgb(214, 208, 197),
                control_pressed_bottom: Rgba32::rgb(234, 230, 221),
                control_disabled_bg: Rgba32::rgb(245, 244, 234),
                border_normal: Rgba32::rgb(0, 60, 116),
                border_hot: Rgba32::rgb(0, 60, 116),
                border_pressed: Rgba32::rgb(0, 60, 116),
                border_disabled: Rgba32::rgb(201, 199, 186),
                border_defaulted: Rgba32::rgb(0, 60, 116),
                glow_hot: Rgba32::rgba(248, 179, 48, 220),
                accent: Rgba32::rgb(49, 106, 197),
                accent_hot: Rgba32::rgb(61, 149, 255),
                text_normal: Rgba32::rgb(0, 0, 0),
                text_disabled: Rgba32::rgb(161, 161, 146),
                caption_active_top: Rgba32::rgb(0, 88, 238),
                caption_active_bottom: Rgba32::rgb(0, 61, 214),
                caption_inactive_top: Rgba32::rgb(122, 150, 223),
                caption_inactive_bottom: Rgba32::rgb(117, 142, 211),
                caption_text_active: Rgba32::rgb(255, 255, 255),
                caption_text_inactive: Rgba32::rgb(216, 228, 248),
                close_normal_top: Rgba32::rgb(232, 114, 91),
                close_normal_bottom: Rgba32::rgb(198, 49, 26),
                close_hot_top: Rgba32::rgb(250, 134, 108),
                close_hot_bottom: Rgba32::rgb(224, 67, 45),
                close_pressed_top: Rgba32::rgb(168, 34, 15),
                close_pressed_bottom: Rgba32::rgb(196, 56, 34),
                taskbar_top: Rgba32::rgb(49, 104, 213),
                taskbar_bottom: Rgba32::rgb(25, 65, 165),
                start_panel_bg: Rgba32::rgb(211, 229, 250),
                tray_bg: Rgba32::rgb(16, 134, 224),
                scrollbar_track: Rgba32::rgb(241, 239, 226),
                scrollbar_thumb_top: Rgba32::rgb(203, 220, 252),
                scrollbar_thumb_bottom: Rgba32::rgb(165, 195, 248),
                progress_track: Rgba32::rgb(255, 255, 255),
                progress_fill_top: Rgba32::rgb(118, 232, 118),
                progress_fill_bottom: Rgba32::rgb(37, 189, 37),
                selection_bg: Rgba32::rgb(49, 106, 197),
                selection_border: Rgba32::rgb(49, 106, 197),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::rgba(255, 255, 255, 210),
                bevel_shadow: Rgba32::rgba(172, 168, 153, 210),
                glossy_split: false,
                caption_height: 30,
                scrollbar_width: 17,
                padded_border: 0,
                glow_size: 0,
            },
            ThemeEra::XpLunaOlive => Self {
                window_bg: Rgba32::rgb(236, 233, 216),
                control_bg_top: Rgba32::rgb(255, 255, 255),
                control_bg_bottom: Rgba32::rgb(239, 236, 224),
                control_hot_top: Rgba32::rgb(255, 249, 236),
                control_hot_bottom: Rgba32::rgb(245, 234, 210),
                control_pressed_top: Rgba32::rgb(218, 214, 198),
                control_pressed_bottom: Rgba32::rgb(237, 233, 220),
                control_disabled_bg: Rgba32::rgb(245, 244, 234),
                border_normal: Rgba32::rgb(55, 98, 6),
                border_hot: Rgba32::rgb(55, 98, 6),
                border_pressed: Rgba32::rgb(55, 98, 6),
                border_disabled: Rgba32::rgb(202, 196, 184),
                border_defaulted: Rgba32::rgb(55, 98, 6),
                glow_hot: Rgba32::rgba(242, 182, 61, 220),
                accent: Rgba32::rgb(147, 160, 112),
                accent_hot: Rgba32::rgb(169, 186, 131),
                text_normal: Rgba32::rgb(0, 0, 0),
                text_disabled: Rgba32::rgb(153, 153, 136),
                caption_active_top: Rgba32::rgb(169, 186, 131),
                caption_active_bottom: Rgba32::rgb(124, 143, 89),
                caption_inactive_top: Rgba32::rgb(198, 206, 179),
                caption_inactive_bottom: Rgba32::rgb(176, 185, 155),
                caption_text_active: Rgba32::rgb(255, 255, 255),
                caption_text_inactive: Rgba32::rgb(240, 244, 230),
                close_normal_top: Rgba32::rgb(225, 126, 86),
                close_normal_bottom: Rgba32::rgb(190, 74, 34),
                close_hot_top: Rgba32::rgb(242, 146, 102),
                close_hot_bottom: Rgba32::rgb(212, 88, 42),
                close_pressed_top: Rgba32::rgb(160, 58, 22),
                close_pressed_bottom: Rgba32::rgb(186, 76, 36),
                taskbar_top: Rgba32::rgb(162, 178, 124),
                taskbar_bottom: Rgba32::rgb(114, 131, 82),
                start_panel_bg: Rgba32::rgb(235, 240, 219),
                tray_bg: Rgba32::rgb(142, 159, 104),
                scrollbar_track: Rgba32::rgb(243, 241, 230),
                scrollbar_thumb_top: Rgba32::rgb(217, 224, 197),
                scrollbar_thumb_bottom: Rgba32::rgb(184, 196, 154),
                progress_track: Rgba32::rgb(255, 255, 255),
                progress_fill_top: Rgba32::rgb(240, 166, 82),
                progress_fill_bottom: Rgba32::rgb(214, 126, 36),
                selection_bg: Rgba32::rgb(147, 160, 112),
                selection_border: Rgba32::rgb(107, 122, 72),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::rgba(255, 255, 255, 210),
                bevel_shadow: Rgba32::rgba(170, 168, 148, 210),
                glossy_split: false,
                caption_height: 30,
                scrollbar_width: 17,
                padded_border: 0,
                glow_size: 0,
            },
            ThemeEra::XpLunaSilver => Self {
                window_bg: Rgba32::rgb(224, 223, 227),
                control_bg_top: Rgba32::rgb(255, 255, 255),
                control_bg_bottom: Rgba32::rgb(214, 215, 224),
                control_hot_top: Rgba32::rgb(255, 251, 242),
                control_hot_bottom: Rgba32::rgb(232, 228, 220),
                control_pressed_top: Rgba32::rgb(198, 200, 212),
                control_pressed_bottom: Rgba32::rgb(226, 227, 234),
                control_disabled_bg: Rgba32::rgb(238, 238, 242),
                border_normal: Rgba32::rgb(59, 63, 76),
                border_hot: Rgba32::rgb(59, 63, 76),
                border_pressed: Rgba32::rgb(59, 63, 76),
                border_disabled: Rgba32::rgb(186, 188, 198),
                border_defaulted: Rgba32::rgb(59, 63, 76),
                glow_hot: Rgba32::rgba(240, 180, 60, 220),
                accent: Rgba32::rgb(178, 180, 191),
                accent_hot: Rgba32::rgb(142, 146, 164),
                text_normal: Rgba32::rgb(0, 0, 0),
                text_disabled: Rgba32::rgb(144, 146, 158),
                caption_active_top: Rgba32::rgb(206, 208, 220),
                caption_active_bottom: Rgba32::rgb(152, 155, 174),
                caption_inactive_top: Rgba32::rgb(228, 229, 236),
                caption_inactive_bottom: Rgba32::rgb(198, 200, 212),
                caption_text_active: Rgba32::rgb(0, 0, 0),
                caption_text_inactive: Rgba32::rgb(112, 114, 128),
                close_normal_top: Rgba32::rgb(226, 118, 96),
                close_normal_bottom: Rgba32::rgb(190, 52, 32),
                close_hot_top: Rgba32::rgb(246, 138, 112),
                close_hot_bottom: Rgba32::rgb(218, 66, 44),
                close_pressed_top: Rgba32::rgb(162, 36, 18),
                close_pressed_bottom: Rgba32::rgb(188, 56, 36),
                taskbar_top: Rgba32::rgb(204, 206, 218),
                taskbar_bottom: Rgba32::rgb(144, 147, 166),
                start_panel_bg: Rgba32::rgb(232, 233, 240),
                tray_bg: Rgba32::rgb(174, 176, 192),
                scrollbar_track: Rgba32::rgb(236, 237, 242),
                scrollbar_thumb_top: Rgba32::rgb(224, 226, 236),
                scrollbar_thumb_bottom: Rgba32::rgb(186, 189, 206),
                progress_track: Rgba32::rgb(255, 255, 255),
                progress_fill_top: Rgba32::rgb(118, 232, 118),
                progress_fill_bottom: Rgba32::rgb(37, 189, 37),
                selection_bg: Rgba32::rgb(178, 180, 191),
                selection_border: Rgba32::rgb(120, 124, 140),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::rgba(255, 255, 255, 220),
                bevel_shadow: Rgba32::rgba(150, 152, 166, 210),
                glossy_split: false,
                caption_height: 30,
                scrollbar_width: 17,
                padded_border: 0,
                glow_size: 0,
            },
            ThemeEra::VistaAero => Self {
                window_bg: Rgba32::rgb(240, 240, 240),
                control_bg_top: Rgba32::rgb(242, 242, 242),
                control_bg_bottom: Rgba32::rgb(207, 207, 207),
                control_hot_top: Rgba32::rgb(234, 246, 253),
                control_hot_bottom: Rgba32::rgb(167, 217, 245),
                control_pressed_top: Rgba32::rgb(229, 244, 252),
                control_pressed_bottom: Rgba32::rgb(104, 179, 219),
                control_disabled_bg: Rgba32::rgb(244, 244, 244),
                border_normal: Rgba32::rgb(112, 112, 112),
                border_hot: Rgba32::rgb(60, 127, 177),
                border_pressed: Rgba32::rgb(44, 98, 139),
                border_disabled: Rgba32::rgb(173, 178, 181),
                border_defaulted: Rgba32::rgb(60, 127, 177),
                glow_hot: Rgba32::rgba(167, 217, 245, 200),
                accent: Rgba32::rgb(51, 153, 255),
                accent_hot: Rgba32::rgb(60, 127, 177),
                text_normal: Rgba32::rgb(0, 0, 0),
                text_disabled: Rgba32::rgb(131, 131, 131),
                caption_active_top: Rgba32::rgba(155, 195, 230, 190),
                caption_active_bottom: Rgba32::rgba(92, 138, 182, 205),
                caption_inactive_top: Rgba32::rgba(204, 216, 228, 165),
                caption_inactive_bottom: Rgba32::rgba(172, 188, 204, 175),
                caption_text_active: Rgba32::rgb(0, 0, 0),
                caption_text_inactive: Rgba32::rgb(64, 72, 82),
                close_normal_top: Rgba32::rgb(217, 96, 82),
                close_normal_bottom: Rgba32::rgb(166, 32, 20),
                close_hot_top: Rgba32::rgb(244, 122, 102),
                close_hot_bottom: Rgba32::rgb(210, 44, 26),
                close_pressed_top: Rgba32::rgb(150, 26, 16),
                close_pressed_bottom: Rgba32::rgb(184, 48, 34),
                taskbar_top: Rgba32::rgba(46, 54, 64, 230),
                taskbar_bottom: Rgba32::rgba(14, 18, 24, 240),
                start_panel_bg: Rgba32::rgba(28, 36, 46, 230),
                tray_bg: Rgba32::rgba(24, 30, 38, 230),
                scrollbar_track: Rgba32::rgb(240, 240, 240),
                scrollbar_thumb_top: Rgba32::rgb(240, 240, 240),
                scrollbar_thumb_bottom: Rgba32::rgb(205, 205, 205),
                progress_track: Rgba32::rgb(230, 230, 230),
                progress_fill_top: Rgba32::rgb(144, 240, 152),
                progress_fill_bottom: Rgba32::rgb(6, 176, 37),
                selection_bg: Rgba32::rgba(195, 225, 250, 210),
                selection_border: Rgba32::rgb(125, 162, 206),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::rgba(255, 255, 255, 230),
                bevel_shadow: Rgba32::rgba(130, 135, 144, 200),
                glossy_split: true,
                caption_height: 29,
                scrollbar_width: 17,
                padded_border: 4,
                glow_size: 10,
            },
            ThemeEra::Win7Aero => Self {
                window_bg: Rgba32::rgb(240, 240, 240),
                control_bg_top: Rgba32::rgb(242, 242, 242),
                control_bg_bottom: Rgba32::rgb(207, 207, 207),
                control_hot_top: Rgba32::rgb(234, 246, 253),
                control_hot_bottom: Rgba32::rgb(167, 217, 245),
                control_pressed_top: Rgba32::rgb(229, 244, 252),
                control_pressed_bottom: Rgba32::rgb(104, 179, 219),
                control_disabled_bg: Rgba32::rgb(244, 244, 244),
                border_normal: Rgba32::rgb(112, 112, 112),
                border_hot: Rgba32::rgb(60, 127, 177),
                border_pressed: Rgba32::rgb(44, 98, 139),
                border_disabled: Rgba32::rgb(173, 178, 181),
                border_defaulted: Rgba32::rgb(60, 127, 177),
                glow_hot: Rgba32::rgba(167, 217, 245, 215),
                accent: Rgba32::rgb(51, 153, 255),
                accent_hot: Rgba32::rgb(60, 127, 177),
                text_normal: Rgba32::rgb(0, 0, 0),
                text_disabled: Rgba32::rgb(131, 131, 131),
                caption_active_top: Rgba32::rgba(185, 209, 234, 180),
                caption_active_bottom: Rgba32::rgba(136, 176, 218, 195),
                caption_inactive_top: Rgba32::rgba(215, 228, 242, 160),
                caption_inactive_bottom: Rgba32::rgba(190, 208, 228, 170),
                caption_text_active: Rgba32::rgb(0, 0, 0),
                caption_text_inactive: Rgba32::rgb(68, 76, 86),
                close_normal_top: Rgba32::rgb(224, 102, 88),
                close_normal_bottom: Rgba32::rgb(178, 38, 24),
                close_hot_top: Rgba32::rgb(252, 128, 106),
                close_hot_bottom: Rgba32::rgb(220, 46, 26),
                close_pressed_top: Rgba32::rgb(156, 28, 16),
                close_pressed_bottom: Rgba32::rgb(192, 50, 34),
                taskbar_top: Rgba32::rgba(82, 128, 176, 185),
                taskbar_bottom: Rgba32::rgba(48, 88, 132, 205),
                start_panel_bg: Rgba32::rgba(218, 232, 246, 235),
                tray_bg: Rgba32::rgba(62, 104, 148, 195),
                scrollbar_track: Rgba32::rgb(240, 240, 240),
                scrollbar_thumb_top: Rgba32::rgb(240, 240, 240),
                scrollbar_thumb_bottom: Rgba32::rgb(205, 205, 205),
                progress_track: Rgba32::rgb(230, 230, 230),
                progress_fill_top: Rgba32::rgb(148, 244, 156),
                progress_fill_bottom: Rgba32::rgb(6, 176, 37),
                selection_bg: Rgba32::rgba(198, 226, 252, 215),
                selection_border: Rgba32::rgb(125, 162, 206),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::rgba(255, 255, 255, 235),
                bevel_shadow: Rgba32::rgba(130, 135, 144, 200),
                glossy_split: true,
                caption_height: 29,
                scrollbar_width: 17,
                padded_border: 4,
                glow_size: 12,
            },
            ThemeEra::Win81 => Self {
                window_bg: Rgba32::rgb(240, 240, 240),
                control_bg_top: Rgba32::rgb(225, 225, 225),
                control_bg_bottom: Rgba32::rgb(225, 225, 225),
                control_hot_top: Rgba32::rgb(229, 241, 251),
                control_hot_bottom: Rgba32::rgb(229, 241, 251),
                control_pressed_top: Rgba32::rgb(204, 228, 247),
                control_pressed_bottom: Rgba32::rgb(204, 228, 247),
                control_disabled_bg: Rgba32::rgb(204, 204, 204),
                border_normal: Rgba32::rgb(173, 173, 173),
                border_hot: Rgba32::rgb(0, 120, 215),
                border_pressed: Rgba32::rgb(0, 84, 153),
                border_disabled: Rgba32::rgb(191, 191, 191),
                border_defaulted: Rgba32::rgb(0, 120, 215),
                glow_hot: Rgba32::TRANSPARENT,
                accent: Rgba32::rgb(0, 120, 215),
                accent_hot: Rgba32::rgb(26, 138, 224),
                text_normal: Rgba32::rgb(0, 0, 0),
                text_disabled: Rgba32::rgb(131, 131, 131),
                caption_active_top: Rgba32::rgb(185, 209, 234),
                caption_active_bottom: Rgba32::rgb(185, 209, 234),
                caption_inactive_top: Rgba32::rgb(235, 235, 235),
                caption_inactive_bottom: Rgba32::rgb(235, 235, 235),
                caption_text_active: Rgba32::rgb(0, 0, 0),
                caption_text_inactive: Rgba32::rgb(102, 102, 102),
                close_normal_top: Rgba32::rgb(199, 80, 80),
                close_normal_bottom: Rgba32::rgb(199, 80, 80),
                close_hot_top: Rgba32::rgb(224, 67, 67),
                close_hot_bottom: Rgba32::rgb(224, 67, 67),
                close_pressed_top: Rgba32::rgb(153, 61, 61),
                close_pressed_bottom: Rgba32::rgb(153, 61, 61),
                taskbar_top: Rgba32::rgba(31, 36, 41, 225),
                taskbar_bottom: Rgba32::rgba(31, 36, 41, 225),
                start_panel_bg: Rgba32::rgb(24, 0, 82),
                tray_bg: Rgba32::rgba(31, 36, 41, 225),
                scrollbar_track: Rgba32::rgb(240, 240, 240),
                scrollbar_thumb_top: Rgba32::rgb(205, 205, 205),
                scrollbar_thumb_bottom: Rgba32::rgb(205, 205, 205),
                progress_track: Rgba32::rgb(230, 230, 230),
                progress_fill_top: Rgba32::rgb(6, 176, 37),
                progress_fill_bottom: Rgba32::rgb(6, 176, 37),
                selection_bg: Rgba32::rgb(205, 232, 255),
                selection_border: Rgba32::rgb(153, 209, 255),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::TRANSPARENT,
                bevel_shadow: Rgba32::TRANSPARENT,
                glossy_split: false,
                caption_height: 30,
                scrollbar_width: 17,
                padded_border: 4,
                glow_size: 0,
            },
            ThemeEra::Win10Fluent => Self {
                window_bg: Rgba32::rgb(243, 243, 243),
                control_bg_top: Rgba32::rgb(225, 225, 225),
                control_bg_bottom: Rgba32::rgb(225, 225, 225),
                control_hot_top: Rgba32::rgb(229, 241, 251),
                control_hot_bottom: Rgba32::rgb(229, 241, 251),
                control_pressed_top: Rgba32::rgb(204, 228, 247),
                control_pressed_bottom: Rgba32::rgb(204, 228, 247),
                control_disabled_bg: Rgba32::rgb(204, 204, 204),
                border_normal: Rgba32::rgb(173, 173, 173),
                border_hot: Rgba32::rgb(0, 120, 215),
                border_pressed: Rgba32::rgb(0, 84, 153),
                border_disabled: Rgba32::rgb(191, 191, 191),
                border_defaulted: Rgba32::rgb(0, 120, 215),
                glow_hot: Rgba32::TRANSPARENT,
                accent: Rgba32::rgb(0, 120, 215),
                accent_hot: Rgba32::rgb(0, 108, 195),
                text_normal: Rgba32::rgb(0, 0, 0),
                text_disabled: Rgba32::rgb(131, 131, 131),
                caption_active_top: Rgba32::rgb(255, 255, 255),
                caption_active_bottom: Rgba32::rgb(255, 255, 255),
                caption_inactive_top: Rgba32::rgb(255, 255, 255),
                caption_inactive_bottom: Rgba32::rgb(255, 255, 255),
                caption_text_active: Rgba32::rgb(0, 0, 0),
                caption_text_inactive: Rgba32::rgb(153, 153, 153),
                close_normal_top: Rgba32::rgb(255, 255, 255),
                close_normal_bottom: Rgba32::rgb(255, 255, 255),
                close_hot_top: Rgba32::rgb(232, 17, 35),
                close_hot_bottom: Rgba32::rgb(232, 17, 35),
                close_pressed_top: Rgba32::rgb(241, 112, 122),
                close_pressed_bottom: Rgba32::rgb(241, 112, 122),
                taskbar_top: Rgba32::rgba(16, 16, 16, 224),
                taskbar_bottom: Rgba32::rgba(16, 16, 16, 224),
                start_panel_bg: Rgba32::rgba(28, 28, 28, 235),
                tray_bg: Rgba32::rgba(16, 16, 16, 224),
                scrollbar_track: Rgba32::rgb(240, 240, 240),
                scrollbar_thumb_top: Rgba32::rgb(205, 205, 205),
                scrollbar_thumb_bottom: Rgba32::rgb(205, 205, 205),
                progress_track: Rgba32::rgb(230, 230, 230),
                progress_fill_top: Rgba32::rgb(6, 176, 37),
                progress_fill_bottom: Rgba32::rgb(6, 176, 37),
                selection_bg: Rgba32::rgb(204, 232, 255),
                selection_border: Rgba32::rgb(153, 209, 255),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::TRANSPARENT,
                bevel_shadow: Rgba32::TRANSPARENT,
                glossy_split: false,
                caption_height: 31,
                scrollbar_width: 17,
                padded_border: 4,
                glow_size: 0,
            },
            ThemeEra::Win11MicaLight => Self {
                window_bg: Rgba32::rgb(243, 243, 243),
                control_bg_top: Rgba32::rgb(251, 251, 251),
                control_bg_bottom: Rgba32::rgb(249, 249, 249),
                control_hot_top: Rgba32::rgb(246, 246, 246),
                control_hot_bottom: Rgba32::rgb(243, 243, 243),
                control_pressed_top: Rgba32::rgb(245, 245, 245),
                control_pressed_bottom: Rgba32::rgb(240, 240, 240),
                control_disabled_bg: Rgba32::rgb(245, 245, 245),
                border_normal: Rgba32::rgb(229, 229, 229),
                border_hot: Rgba32::rgb(204, 204, 204),
                border_pressed: Rgba32::rgb(229, 229, 229),
                border_disabled: Rgba32::rgb(232, 232, 232),
                border_defaulted: Rgba32::rgb(0, 103, 192),
                glow_hot: Rgba32::TRANSPARENT,
                accent: Rgba32::rgb(0, 103, 192),
                accent_hot: Rgba32::rgb(0, 95, 184),
                text_normal: Rgba32::rgb(26, 26, 26),
                text_disabled: Rgba32::rgb(157, 157, 157),
                caption_active_top: Rgba32::rgb(238, 243, 249),
                caption_active_bottom: Rgba32::rgb(238, 243, 249),
                caption_inactive_top: Rgba32::rgb(243, 243, 243),
                caption_inactive_bottom: Rgba32::rgb(243, 243, 243),
                caption_text_active: Rgba32::rgb(26, 26, 26),
                caption_text_inactive: Rgba32::rgb(122, 122, 122),
                close_normal_top: Rgba32::rgb(238, 243, 249),
                close_normal_bottom: Rgba32::rgb(238, 243, 249),
                close_hot_top: Rgba32::rgb(196, 43, 28),
                close_hot_bottom: Rgba32::rgb(196, 43, 28),
                close_pressed_top: Rgba32::rgb(178, 43, 30),
                close_pressed_bottom: Rgba32::rgb(178, 43, 30),
                taskbar_top: Rgba32::rgba(243, 243, 243, 230),
                taskbar_bottom: Rgba32::rgba(238, 241, 245, 235),
                start_panel_bg: Rgba32::rgba(242, 245, 249, 240),
                tray_bg: Rgba32::rgba(243, 243, 243, 230),
                scrollbar_track: Rgba32::rgb(243, 243, 243),
                scrollbar_thumb_top: Rgba32::rgb(140, 140, 140),
                scrollbar_thumb_bottom: Rgba32::rgb(140, 140, 140),
                progress_track: Rgba32::rgb(224, 224, 224),
                progress_fill_top: Rgba32::rgb(0, 103, 192),
                progress_fill_bottom: Rgba32::rgb(0, 103, 192),
                selection_bg: Rgba32::rgba(0, 103, 192, 32),
                selection_border: Rgba32::rgb(0, 103, 192),
                edit_bg: Rgba32::rgb(255, 255, 255),
                bevel_light: Rgba32::TRANSPARENT,
                bevel_shadow: Rgba32::rgba(0, 0, 0, 38),
                glossy_split: false,
                caption_height: 32,
                scrollbar_width: 17,
                padded_border: 4,
                glow_size: 0,
            },
            ThemeEra::Win11MicaDark => Self {
                window_bg: Rgba32::rgb(32, 32, 32),
                control_bg_top: Rgba32::rgb(45, 45, 45),
                control_bg_bottom: Rgba32::rgb(45, 45, 45),
                control_hot_top: Rgba32::rgb(54, 54, 54),
                control_hot_bottom: Rgba32::rgb(54, 54, 54),
                control_pressed_top: Rgba32::rgb(39, 39, 39),
                control_pressed_bottom: Rgba32::rgb(39, 39, 39),
                control_disabled_bg: Rgba32::rgb(42, 42, 42),
                border_normal: Rgba32::rgb(61, 61, 61),
                border_hot: Rgba32::rgb(78, 78, 78),
                border_pressed: Rgba32::rgb(56, 56, 56),
                border_disabled: Rgba32::rgb(52, 52, 52),
                border_defaulted: Rgba32::rgb(96, 205, 255),
                glow_hot: Rgba32::TRANSPARENT,
                accent: Rgba32::rgb(96, 205, 255),
                accent_hot: Rgba32::rgb(120, 214, 255),
                text_normal: Rgba32::rgb(255, 255, 255),
                text_disabled: Rgba32::rgb(120, 120, 120),
                caption_active_top: Rgba32::rgb(32, 36, 42),
                caption_active_bottom: Rgba32::rgb(32, 36, 42),
                caption_inactive_top: Rgba32::rgb(32, 32, 32),
                caption_inactive_bottom: Rgba32::rgb(32, 32, 32),
                caption_text_active: Rgba32::rgb(255, 255, 255),
                caption_text_inactive: Rgba32::rgb(138, 138, 138),
                close_normal_top: Rgba32::rgb(32, 36, 42),
                close_normal_bottom: Rgba32::rgb(32, 36, 42),
                close_hot_top: Rgba32::rgb(196, 43, 28),
                close_hot_bottom: Rgba32::rgb(196, 43, 28),
                close_pressed_top: Rgba32::rgb(178, 43, 30),
                close_pressed_bottom: Rgba32::rgb(178, 43, 30),
                taskbar_top: Rgba32::rgba(32, 32, 32, 238),
                taskbar_bottom: Rgba32::rgba(28, 28, 28, 242),
                start_panel_bg: Rgba32::rgba(36, 36, 36, 242),
                tray_bg: Rgba32::rgba(32, 32, 32, 238),
                scrollbar_track: Rgba32::rgb(38, 38, 38),
                scrollbar_thumb_top: Rgba32::rgb(112, 112, 112),
                scrollbar_thumb_bottom: Rgba32::rgb(112, 112, 112),
                progress_track: Rgba32::rgb(58, 58, 58),
                progress_fill_top: Rgba32::rgb(96, 205, 255),
                progress_fill_bottom: Rgba32::rgb(96, 205, 255),
                selection_bg: Rgba32::rgba(96, 205, 255, 48),
                selection_border: Rgba32::rgb(96, 205, 255),
                edit_bg: Rgba32::rgb(45, 45, 45),
                bevel_light: Rgba32::rgba(255, 255, 255, 22),
                bevel_shadow: Rgba32::TRANSPARENT,
                glossy_split: false,
                caption_height: 32,
                scrollbar_width: 17,
                padded_border: 4,
                glow_size: 0,
            },
        }
    }
}

// ============================================================================
// 9-Slice Sprite Synthesis & Renderer
// ============================================================================

/// Optional vector glyph drawn crisply over the destination rectangle after
/// 9-slice background expansion.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OverlayGlyph {
    None,
    CheckMark(Rgba32),
    MixedSquare(Rgba32),
    RadioDot(Rgba32),
    Minimize(Rgba32),
    Maximize(Rgba32),
    Close(Rgba32),
    Restore(Rgba32),
    ArrowUp(Rgba32),
    ArrowDown(Rgba32),
    ArrowLeft(Rgba32),
    ArrowRight(Rgba32),
    TreeCollapsed(Rgba32),
    TreeExpanded(Rgba32),
}

/// Synthesized `.msstyles` 9-slice bitmap asset.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NineSliceSprite {
    pub surface: Surface32,
    pub margins: SizingMargins,
    pub content_margins: SizingMargins,
    pub partially_transparent: bool,
    pub overlay: OverlayGlyph,
}

#[derive(Debug, Clone, Copy)]
struct BoxStyle {
    top_color: Rgba32,
    bottom_color: Rgba32,
    border_color: Rgba32,
    inner_glow: Rgba32,
    bevel_light: Rgba32,
    bevel_shadow: Rgba32,
    corner_radius: i32,
    round_bottom_corners: bool,
    glossy_split: bool,
    hollow_center: bool,
    circle: bool,
}

/// Returns true if `(x, y)` lies outside a rounded rectangle of size `(w, h)`
/// with corner radius `r`.
fn outside_rounded_rect(x: i32, y: i32, w: i32, h: i32, r: i32, round_bottom: bool) -> bool {
    if r <= 0 {
        return false;
    }
    let rx = if x < r {
        Some(r - 1 - x)
    } else if x >= w - r {
        Some(x - (w - r))
    } else {
        None
    };
    let ry = if y < r {
        Some(r - 1 - y)
    } else if round_bottom && y >= h - r {
        Some(y - (h - r))
    } else {
        None
    };
    if let (Some(dx), Some(dy)) = (rx, ry) {
        dx * dx + dy * dy > r * r
    } else {
        false
    }
}

/// Returns true if `(x, y)` is on the 1px outer perimeter of a rounded rectangle.
fn on_rounded_border(x: i32, y: i32, w: i32, h: i32, r: i32, round_bottom: bool) -> bool {
    if outside_rounded_rect(x, y, w, h, r, round_bottom) {
        return false;
    }
    if x == 0 || x == w - 1 || y == 0 || y == h - 1 {
        return true;
    }
    outside_rounded_rect(x - 1, y, w, h, r, round_bottom)
        || outside_rounded_rect(x + 1, y, w, h, r, round_bottom)
        || outside_rounded_rect(x, y - 1, w, h, r, round_bottom)
        || outside_rounded_rect(x, y + 1, w, h, r, round_bottom)
}

fn synthesize_box_surface(w: u32, h: u32, style: BoxStyle) -> Surface32 {
    let mut surface = Surface32::new(w, h, Rgba32::TRANSPARENT);
    let wi = w as i32;
    let hi = h as i32;
    let half_h = (hi / 2).max(1);

    if style.circle {
        let cx = (wi - 1) as f32 * 0.5;
        let cy = (hi - 1) as f32 * 0.5;
        let rad = (wi.min(hi) as f32 * 0.5) - 0.5;
        for y in 0..hi {
            for x in 0..wi {
                let dx = x as f32 - cx;
                let dy = y as f32 - cy;
                let dist = (dx * dx + dy * dy).sqrt();
                if dist > rad + 0.25 {
                    continue;
                }
                let color = if dist >= rad - 1.0 {
                    style.border_color
                } else {
                    let t = if hi > 1 {
                        ((y * 255) / (hi - 1)) as u8
                    } else {
                        0
                    };
                    style.top_color.lerp(style.bottom_color, t)
                };
                surface.set_pixel(x, y, color);
            }
        }
        return surface;
    }

    for y in 0..hi {
        for x in 0..wi {
            if outside_rounded_rect(x, y, wi, hi, style.corner_radius, style.round_bottom_corners) {
                continue;
            }
            let is_border =
                on_rounded_border(x, y, wi, hi, style.corner_radius, style.round_bottom_corners);
            if is_border {
                let mut col = style.border_color;
                // Win11 Mica light elevation bottom edge / dark top edge
                if y == hi - 1 && style.bevel_shadow.a > 0 {
                    col = col.blend_over(style.bevel_shadow);
                }
                surface.set_pixel(x, y, col);
                continue;
            }
            if style.hollow_center {
                continue;
            }

            let mut fill = if style.glossy_split {
                // Vista/Win7 two-band glossy split gradient
                if y < half_h {
                    let t = ((y * 255) / half_h) as u8;
                    let top_hi = style.top_color.lerp(Rgba32::WHITE, 48);
                    top_hi.lerp(style.top_color, t)
                } else {
                    let denom = (hi - half_h).max(1);
                    let t = (((y - half_h) * 255) / denom) as u8;
                    let mid = style.top_color.lerp(style.bottom_color, 150);
                    mid.lerp(style.bottom_color, t)
                }
            } else {
                let t = if hi > 1 {
                    ((y * 255) / (hi - 1)) as u8
                } else {
                    0
                };
                style.top_color.lerp(style.bottom_color, t)
            };

            // Inner 1px bevel / glow ring
            let near_edge = x == 1 || x == wi - 2 || y == 1 || y == hi - 2;
            if near_edge {
                if style.inner_glow.a > 0 {
                    fill = fill.blend_over(style.inner_glow);
                } else if y == 1 && style.bevel_light.a > 0 {
                    fill = fill.blend_over(style.bevel_light);
                } else if y == hi - 2 && style.bevel_shadow.a > 0 {
                    fill = fill.blend_over(style.bevel_shadow);
                }
            }
            surface.set_pixel(x, y, fill);
        }
    }
    surface
}

/// Synthesizes the canonical 9-slice `.msstyles` sprite for a given
/// `(era, class, part_id, state_id)`.
pub fn synthesize_part_sprite(
    era: ThemeEra,
    class: ThemeClass,
    part_id: i32,
    state_id: i32,
) -> NineSliceSprite {
    let p = EraPalette::for_era(era);
    let r = era.control_corner_radius();
    let wr = era.window_corner_radius();

    match class {
        ThemeClass::Button => match part_id {
            BP_CHECKBOX => {
                let (checked, mixed) = match state_id {
                    CBS_CHECKEDNORMAL..=CBS_CHECKEDDISABLED => (true, false),
                    CBS_MIXEDNORMAL..=CBS_MIXEDDISABLED => (false, true),
                    _ => (false, false),
                };
                let disabled = matches!(
                    state_id,
                    CBS_UNCHECKEDDISABLED | CBS_CHECKEDDISABLED | CBS_MIXEDDISABLED
                );
                let hot = matches!(state_id, CBS_UNCHECKEDHOT | CBS_CHECKEDHOT | CBS_MIXEDHOT);
                let pressed = matches!(
                    state_id,
                    CBS_UNCHECKEDPRESSED | CBS_CHECKEDPRESSED | CBS_MIXEDPRESSED
                );
                let (top, bot, border) = if disabled {
                    (p.control_disabled_bg, p.control_disabled_bg, p.border_disabled)
                } else if (checked || mixed)
                    && matches!(era, ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark)
                {
                    (p.accent, p.accent, p.accent)
                } else if pressed {
                    (p.control_pressed_top, p.control_pressed_bottom, p.border_pressed)
                } else if hot {
                    (p.control_hot_top, p.control_hot_bottom, p.border_hot)
                } else {
                    (p.edit_bg, p.control_bg_bottom, p.border_normal)
                };
                let glyph_col = if disabled {
                    p.text_disabled
                } else if matches!(era, ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark) {
                    if era.is_dark() {
                        Rgba32::BLACK
                    } else {
                        Rgba32::WHITE
                    }
                } else {
                    p.accent
                };
                let overlay = if checked {
                    OverlayGlyph::CheckMark(glyph_col)
                } else if mixed {
                    OverlayGlyph::MixedSquare(glyph_col)
                } else {
                    OverlayGlyph::None
                };
                let surface = synthesize_box_surface(
                    13,
                    13,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: border,
                        inner_glow: if hot { p.glow_hot } else { Rgba32::TRANSPARENT },
                        bevel_light: p.bevel_light,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: r.min(2),
                        round_bottom_corners: true,
                        glossy_split: false,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(3),
                    content_margins: SizingMargins::uniform(2),
                    partially_transparent: r > 0,
                    overlay,
                }
            }
            BP_RADIOBUTTON => {
                let checked = matches!(state_id, RBS_CHECKEDNORMAL..=RBS_CHECKEDDISABLED);
                let disabled = matches!(state_id, RBS_UNCHECKEDDISABLED | RBS_CHECKEDDISABLED);
                let hot = matches!(state_id, RBS_UNCHECKEDHOT | RBS_CHECKEDHOT);
                let border = if disabled {
                    p.border_disabled
                } else if hot {
                    p.border_hot
                } else {
                    p.border_normal
                };
                let fill = if disabled {
                    p.control_disabled_bg
                } else {
                    p.edit_bg
                };
                let surface = synthesize_box_surface(
                    13,
                    13,
                    BoxStyle {
                        top_color: fill,
                        bottom_color: p.control_bg_bottom,
                        border_color: border,
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: Rgba32::TRANSPARENT,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: 6,
                        round_bottom_corners: true,
                        glossy_split: false,
                        hollow_center: false,
                        circle: true,
                    },
                );
                let overlay = if checked {
                    OverlayGlyph::RadioDot(if disabled {
                        p.text_disabled
                    } else {
                        p.accent
                    })
                } else {
                    OverlayGlyph::None
                };
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(3),
                    content_margins: SizingMargins::uniform(2),
                    partially_transparent: true,
                    overlay,
                }
            }
            BP_GROUPBOX => {
                let border = if state_id == GBS_DISABLED {
                    p.border_disabled
                } else {
                    p.border_normal
                };
                let surface = synthesize_box_surface(
                    24,
                    24,
                    BoxStyle {
                        top_color: Rgba32::TRANSPARENT,
                        bottom_color: Rgba32::TRANSPARENT,
                        border_color: border,
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: Rgba32::TRANSPARENT,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: r,
                        round_bottom_corners: true,
                        glossy_split: false,
                        hollow_center: true,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(4),
                    content_margins: SizingMargins::new(4, 4, 8, 4),
                    partially_transparent: true,
                    overlay: OverlayGlyph::None,
                }
            }
            // BP_PUSHBUTTON and others
            _ => {
                let (top, bot, border, glow) = match state_id {
                    PBS_HOT => (p.control_hot_top, p.control_hot_bottom, p.border_hot, p.glow_hot),
                    PBS_PRESSED => (
                        p.control_pressed_top,
                        p.control_pressed_bottom,
                        p.border_pressed,
                        Rgba32::TRANSPARENT,
                    ),
                    PBS_DISABLED => (
                        p.control_disabled_bg,
                        p.control_disabled_bg,
                        p.border_disabled,
                        Rgba32::TRANSPARENT,
                    ),
                    PBS_DEFAULTED | PBS_DEFAULTED_ANIMATING => (
                        p.control_bg_top,
                        p.control_bg_bottom,
                        p.border_defaulted,
                        p.accent.lerp(Rgba32::WHITE, 110),
                    ),
                    _ => (
                        p.control_bg_top,
                        p.control_bg_bottom,
                        p.border_normal,
                        Rgba32::TRANSPARENT,
                    ),
                };
                let surface = synthesize_box_surface(
                    24,
                    24,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: border,
                        inner_glow: glow,
                        bevel_light: p.bevel_light,
                        bevel_shadow: p.bevel_shadow,
                        corner_radius: r,
                        round_bottom_corners: true,
                        glossy_split: p.glossy_split,
                        hollow_center: false,
                        circle: false,
                    },
                );
                let m = (r + 2).max(3);
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(m),
                    content_margins: SizingMargins::new(4, 4, 3, 3),
                    partially_transparent: r > 0,
                    overlay: OverlayGlyph::None,
                }
            }
        },
        ThemeClass::Window => match part_id {
            WP_CAPTION | WP_SMALLCAPTION | WP_MINCAPTION | WP_MAXCAPTION => {
                let active = state_id == CS_ACTIVE;
                let (top, bot) = if active {
                    (p.caption_active_top, p.caption_active_bottom)
                } else {
                    (p.caption_inactive_top, p.caption_inactive_bottom)
                };
                let surface = synthesize_box_surface(
                    32,
                    28,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: if active {
                            p.border_normal
                        } else {
                            p.border_disabled
                        },
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: p.bevel_light,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: wr,
                        round_bottom_corners: false,
                        glossy_split: p.glossy_split,
                        hollow_center: false,
                        circle: false,
                    },
                );
                let hm = (wr + 2).max(4);
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::new(hm, hm, hm, 2),
                    content_margins: SizingMargins::new(6, 6, 4, 2),
                    partially_transparent: wr > 0 || era.is_aero_glass(),
                    overlay: OverlayGlyph::None,
                }
            }
            WP_CLOSEBUTTON | WP_SMALLCLOSEBUTTON | WP_MDICLOSEBUTTON => {
                let (top, bot) = match state_id {
                    CLS_HOT => (p.close_hot_top, p.close_hot_bottom),
                    CLS_PUSHED => (p.close_pressed_top, p.close_pressed_bottom),
                    CLS_DISABLED => (p.control_disabled_bg, p.control_disabled_bg),
                    _ => (p.close_normal_top, p.close_normal_bottom),
                };
                let glyph_col = if matches!(
                    era,
                    ThemeEra::Win10Fluent | ThemeEra::Win11MicaLight
                ) && state_id == CLS_NORMAL
                {
                    p.text_normal
                } else {
                    Rgba32::WHITE
                };
                let surface = synthesize_box_surface(
                    24,
                    20,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: if era.is_aero_glass() || matches!(era, ThemeEra::XpLunaBlue | ThemeEra::XpLunaOlive | ThemeEra::XpLunaSilver) {
                            Rgba32::rgba(255, 255, 255, 180)
                        } else {
                            top
                        },
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: p.bevel_light,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: r.min(3),
                        round_bottom_corners: true,
                        glossy_split: p.glossy_split,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(3),
                    content_margins: SizingMargins::uniform(2),
                    partially_transparent: r > 0,
                    overlay: OverlayGlyph::Close(glyph_col),
                }
            }
            WP_MINBUTTON | WP_MAXBUTTON | WP_RESTOREBUTTON | WP_MDIMINBUTTON => {
                let (top, bot) = match state_id {
                    MINBS_HOT => (p.control_hot_top, p.control_hot_bottom),
                    MINBS_PUSHED => (p.control_pressed_top, p.control_pressed_bottom),
                    MINBS_DISABLED => (p.control_disabled_bg, p.control_disabled_bg),
                    _ => (p.caption_active_top, p.caption_active_bottom),
                };
                let glyph_col = p.caption_text_active;
                let overlay = match part_id {
                    WP_MINBUTTON | WP_MDIMINBUTTON => OverlayGlyph::Minimize(glyph_col),
                    WP_MAXBUTTON => OverlayGlyph::Maximize(glyph_col),
                    _ => OverlayGlyph::Restore(glyph_col),
                };
                let surface = synthesize_box_surface(
                    24,
                    20,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: if era.is_aero_glass() {
                            Rgba32::rgba(255, 255, 255, 170)
                        } else {
                            p.border_normal
                        },
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: p.bevel_light,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: r.min(3),
                        round_bottom_corners: true,
                        glossy_split: p.glossy_split,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(3),
                    content_margins: SizingMargins::uniform(2),
                    partially_transparent: r > 0 || era.is_aero_glass(),
                    overlay,
                }
            }
            // Frame borders
            _ => {
                let active = state_id != FS_INACTIVE;
                let col = if active {
                    p.caption_active_bottom
                } else {
                    p.caption_inactive_bottom
                };
                let surface = synthesize_box_surface(
                    12,
                    12,
                    BoxStyle {
                        top_color: col,
                        bottom_color: col,
                        border_color: p.border_normal,
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: p.bevel_light,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: 0,
                        round_bottom_corners: false,
                        glossy_split: false,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(2),
                    content_margins: SizingMargins::uniform(1),
                    partially_transparent: col.a < 255,
                    overlay: OverlayGlyph::None,
                }
            }
        },
        ThemeClass::Taskbar | ThemeClass::Taskband | ThemeClass::StartPanel | ThemeClass::TrayNotify => {
            let (top, bot) = match class {
                ThemeClass::Taskbar => (p.taskbar_top, p.taskbar_bottom),
                ThemeClass::Taskband => match state_id {
                    2 => (p.control_hot_top, p.control_hot_bottom),
                    3 => (p.control_pressed_top, p.control_pressed_bottom),
                    _ => (p.taskbar_top.lerp(Rgba32::WHITE, 28), p.taskbar_bottom),
                },
                ThemeClass::StartPanel => (p.start_panel_bg, p.start_panel_bg),
                _ => (p.tray_bg, p.tray_bg),
            };
            let surface = synthesize_box_surface(
                24,
                24,
                BoxStyle {
                    top_color: top,
                    bottom_color: bot,
                    border_color: p.bevel_light.lerp(top, 140),
                    inner_glow: Rgba32::TRANSPARENT,
                    bevel_light: p.bevel_light,
                    bevel_shadow: Rgba32::TRANSPARENT,
                    corner_radius: if matches!(class, ThemeClass::StartPanel) { wr } else { 0 },
                    round_bottom_corners: false,
                    glossy_split: p.glossy_split && matches!(class, ThemeClass::Taskbar),
                    hollow_center: false,
                    circle: false,
                },
            );
            NineSliceSprite {
                surface,
                margins: SizingMargins::uniform(4),
                content_margins: SizingMargins::uniform(2),
                partially_transparent: top.a < 255 || bot.a < 255,
                overlay: OverlayGlyph::None,
            }
        }
        ThemeClass::ScrollBar => match part_id {
            SBP_LOWERTRACKHORZ | SBP_UPPERTRACKHORZ | SBP_LOWERTRACKVERT | SBP_UPPERTRACKVERT => {
                let surface = Surface32::new(16, 16, p.scrollbar_track);
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(2),
                    content_margins: SizingMargins::uniform(0),
                    partially_transparent: false,
                    overlay: OverlayGlyph::None,
                }
            }
            SBP_ARROWBTN => {
                let (top, bot) = match (state_id - 1) % 4 {
                    1 => (p.control_hot_top, p.control_hot_bottom),
                    2 => (p.control_pressed_top, p.control_pressed_bottom),
                    3 => (p.control_disabled_bg, p.control_disabled_bg),
                    _ => (p.scrollbar_thumb_top, p.scrollbar_thumb_bottom),
                };
                let arrow_col = if (state_id - 1) % 4 == 3 {
                    p.text_disabled
                } else {
                    p.text_normal
                };
                let overlay = match state_id {
                    ABS_UPNORMAL..=ABS_UPDISABLED => OverlayGlyph::ArrowUp(arrow_col),
                    ABS_DOWNNORMAL..=ABS_DOWNDISABLED => OverlayGlyph::ArrowDown(arrow_col),
                    ABS_LEFTNORMAL..=ABS_LEFTDISABLED => OverlayGlyph::ArrowLeft(arrow_col),
                    _ => OverlayGlyph::ArrowRight(arrow_col),
                };
                let surface = synthesize_box_surface(
                    17,
                    17,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: p.border_normal,
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: p.bevel_light,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: r.min(2),
                        round_bottom_corners: true,
                        glossy_split: false,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(3),
                    content_margins: SizingMargins::uniform(2),
                    partially_transparent: false,
                    overlay,
                }
            }
            _ => {
                let (top, bot) = match state_id {
                    SCRBS_HOT => (p.control_hot_top, p.control_hot_bottom),
                    SCRBS_PRESSED => (p.control_pressed_top, p.control_pressed_bottom),
                    SCRBS_DISABLED => (p.control_disabled_bg, p.control_disabled_bg),
                    _ => (p.scrollbar_thumb_top, p.scrollbar_thumb_bottom),
                };
                let surface = synthesize_box_surface(
                    17,
                    24,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: p.border_normal,
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: p.bevel_light,
                        bevel_shadow: p.bevel_shadow,
                        corner_radius: r,
                        round_bottom_corners: true,
                        glossy_split: p.glossy_split,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(4),
                    content_margins: SizingMargins::uniform(2),
                    partially_transparent: r > 0,
                    overlay: OverlayGlyph::None,
                }
            }
        },
        ThemeClass::Progress => match part_id {
            PP_CHUNK | PP_CHUNKVERT | PP_FILL | PP_FILLVERT => {
                let (top, bot) = match state_id {
                    PBFS_ERROR => (Rgba32::rgb(235, 84, 72), Rgba32::rgb(196, 32, 24)),
                    PBFS_PAUSED => (Rgba32::rgb(248, 212, 64), Rgba32::rgb(218, 168, 16)),
                    _ => (p.progress_fill_top, p.progress_fill_bottom),
                };
                let surface = synthesize_box_surface(
                    20,
                    16,
                    BoxStyle {
                        top_color: top,
                        bottom_color: bot,
                        border_color: bot,
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: p.bevel_light,
                        bevel_shadow: Rgba32::TRANSPARENT,
                        corner_radius: r.min(2),
                        round_bottom_corners: true,
                        glossy_split: p.glossy_split,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(2),
                    content_margins: SizingMargins::uniform(0),
                    partially_transparent: false,
                    overlay: OverlayGlyph::None,
                }
            }
            _ => {
                let surface = synthesize_box_surface(
                    24,
                    18,
                    BoxStyle {
                        top_color: p.progress_track,
                        bottom_color: p.progress_track,
                        border_color: p.border_normal,
                        inner_glow: Rgba32::TRANSPARENT,
                        bevel_light: Rgba32::TRANSPARENT,
                        bevel_shadow: p.bevel_shadow,
                        corner_radius: r.min(2),
                        round_bottom_corners: true,
                        glossy_split: false,
                        hollow_center: false,
                        circle: false,
                    },
                );
                NineSliceSprite {
                    surface,
                    margins: SizingMargins::uniform(3),
                    content_margins: SizingMargins::uniform(2),
                    partially_transparent: r > 0,
                    overlay: OverlayGlyph::None,
                }
            }
        },
        ThemeClass::TreeView if part_id == TVP_GLYPH || part_id == TVP_HOTGLYPH => {
            let col = if part_id == TVP_HOTGLYPH {
                p.accent
            } else {
                p.text_normal
            };
            let overlay = if state_id == GLPS_OPENED {
                OverlayGlyph::TreeExpanded(col)
            } else {
                OverlayGlyph::TreeCollapsed(col)
            };
            NineSliceSprite {
                surface: Surface32::new(12, 12, Rgba32::TRANSPARENT),
                margins: SizingMargins::uniform(2),
                content_margins: SizingMargins::uniform(1),
                partially_transparent: true,
                overlay,
            }
        }
        ThemeClass::Menu
        | ThemeClass::Tab
        | ThemeClass::ListView
        | ThemeClass::TreeView
        | ThemeClass::Header
        | ThemeClass::Edit
        | ThemeClass::ComboBox
        | ThemeClass::TrackBar
        | ThemeClass::ToolBar => {
            let is_selected = matches!(
                (class, state_id),
                (ThemeClass::ListView, LISS_SELECTED | LISS_HOTSELECTED)
                    | (ThemeClass::TreeView, TREIS_SELECTED | TREIS_HOTSELECTED)
                    | (ThemeClass::Menu, MPI_HOT)
                    | (ThemeClass::Tab, TIS_SELECTED)
                    | (ThemeClass::ToolBar, TS_CHECKED | TS_HOTCHECKED)
            );
            let is_hot = matches!(
                (class, state_id),
                (ThemeClass::ListView, LISS_HOT)
                    | (ThemeClass::TreeView, TREIS_HOT)
                    | (ThemeClass::Header, HIS_HOT | HIS_SORTEDHOT)
                    | (ThemeClass::Tab, TIS_HOT)
                    | (ThemeClass::Edit, ETS_HOT | ETS_FOCUSED)
                    | (ThemeClass::ComboBox, CBXS_HOT)
                    | (ThemeClass::TrackBar, TUS_HOT)
                    | (ThemeClass::ToolBar, TS_HOT)
            );
            let is_pressed = matches!(
                (class, state_id),
                (ThemeClass::Header, HIS_PRESSED | HIS_SORTEDPRESSED)
                    | (ThemeClass::ComboBox, CBXS_PRESSED)
                    | (ThemeClass::TrackBar, TUS_PRESSED)
                    | (ThemeClass::ToolBar, TS_PRESSED)
            );

            let (top, bot, border) = if class == ThemeClass::Edit {
                let b = if state_id == ETS_FOCUSED {
                    p.accent
                } else if is_hot {
                    p.border_hot
                } else if state_id == ETS_DISABLED {
                    p.border_disabled
                } else {
                    p.border_normal
                };
                let bg = if state_id == ETS_DISABLED {
                    p.control_disabled_bg
                } else {
                    p.edit_bg
                };
                (bg, bg, b)
            } else if is_selected {
                (p.selection_bg, p.selection_bg, p.selection_border)
            } else if is_pressed {
                (p.control_pressed_top, p.control_pressed_bottom, p.border_pressed)
            } else if is_hot {
                (p.control_hot_top, p.control_hot_bottom, p.border_hot)
            } else if class == ThemeClass::Menu && part_id == MENU_POPUPBACKGROUND {
                (p.window_bg, p.window_bg, p.border_normal)
            } else {
                (p.control_bg_top, p.control_bg_bottom, p.border_normal)
            };

            let overlay = match (class, part_id) {
                (ThemeClass::ComboBox, CP_DROPDOWNBUTTON | CP_DROPDOWNBUTTONRIGHT) => {
                    OverlayGlyph::ArrowDown(p.text_normal)
                }
                (ThemeClass::Header, HP_HEADERSORTARROW) => {
                    if state_id == 1 {
                        OverlayGlyph::ArrowUp(p.text_normal)
                    } else {
                        OverlayGlyph::ArrowDown(p.text_normal)
                    }
                }
                _ => OverlayGlyph::None,
            };

            let round_bottom = !matches!(
                (class, part_id),
                (ThemeClass::Tab, TABP_TABITEM..=TABP_TOPTABITEM)
            );

            let surface = synthesize_box_surface(
                24,
                24,
                BoxStyle {
                    top_color: top,
                    bottom_color: bot,
                    border_color: border,
                    inner_glow: if is_hot { p.glow_hot } else { Rgba32::TRANSPARENT },
                    bevel_light: p.bevel_light,
                    bevel_shadow: p.bevel_shadow,
                    corner_radius: if matches!(class, ThemeClass::Header | ThemeClass::Menu) {
                        0
                    } else {
                        r
                    },
                    round_bottom_corners: round_bottom,
                    glossy_split: p.glossy_split && matches!(class, ThemeClass::Header | ThemeClass::Tab),
                    hollow_center: false,
                    circle: false,
                },
            );
            NineSliceSprite {
                surface,
                margins: SizingMargins::uniform(4),
                content_margins: SizingMargins::uniform(3),
                partially_transparent: top.a < 255 || r > 0,
                overlay,
            }
        }
    }
}

/// Maps a destination coordinate `d` in `[0, d_len)` into source coordinate in
/// `[0, s_len)` using 9-slice margins `(m_start, m_end)`.
fn map_9slice_axis(d: i32, d_len: i32, s_len: i32, m_start: i32, m_end: i32) -> i32 {
    if d_len <= 0 || s_len <= 1 {
        return 0;
    }
    let ms = m_start.max(0).min(s_len / 2);
    let me = m_end.max(0).min(s_len - ms);
    let d_ms = ms.min(d_len / 2);
    let d_me = me.min(d_len - d_ms);

    if d < d_ms {
        d
    } else if d >= d_len - d_me {
        let from_end = d_len - 1 - d;
        (s_len - 1 - from_end).clamp(0, s_len - 1)
    } else {
        let d_mid = (d_len - d_ms - d_me).max(1);
        let s_mid = (s_len - ms - me).max(1);
        let rel = d - d_ms;
        let mapped = ms + (rel * s_mid) / d_mid;
        mapped.clamp(0, s_len - 1)
    }
}

/// Renders a 9-slice sprite into `dst` at `dest_rect`, clipped to `clip_rect`
/// if provided, and then draws any centered vector overlay glyph.
pub fn render_nine_slice(
    dst: &mut Surface32,
    sprite: &NineSliceSprite,
    dest_rect: Rect,
    clip_rect: Option<Rect>,
) {
    let mut visible = dest_rect.intersect(dst.bounds());
    if let Some(clip) = clip_rect {
        visible = visible.intersect(clip);
    }
    if visible.is_empty() || dest_rect.is_empty() {
        return;
    }

    let dw = dest_rect.width();
    let dh = dest_rect.height();
    let sw = sprite.surface.width as i32;
    let sh = sprite.surface.height as i32;
    let m = sprite.margins;

    for y in visible.top..visible.bottom {
        let sy = map_9slice_axis(y - dest_rect.top, dh, sh, m.top, m.bottom);
        for x in visible.left..visible.right {
            let sx = map_9slice_axis(x - dest_rect.left, dw, sw, m.left, m.right);
            if let Some(px) = sprite.surface.get_pixel(sx, sy) {
                dst.blend_pixel(x, y, px);
            }
        }
    }

    draw_overlay_glyph(dst, sprite.overlay, dest_rect, visible);
}

fn draw_overlay_glyph(dst: &mut Surface32, glyph: OverlayGlyph, dest: Rect, clip: Rect) {
    let cx = dest.left + dest.width() / 2;
    let cy = dest.top + dest.height() / 2;
    let plot = |dst: &mut Surface32, x: i32, y: i32, c: Rgba32| {
        if clip.contains(x, y) {
            dst.blend_pixel(x, y, c);
        }
    };

    match glyph {
        OverlayGlyph::None => {}
        OverlayGlyph::CheckMark(c) => {
            for i in 0..=2 {
                plot(dst, cx - 3 + i, cy + i, c);
                plot(dst, cx - 3 + i, cy + i + 1, c);
            }
            for i in 0..=4 {
                plot(dst, cx - 1 + i, cy + 2 - i, c);
                plot(dst, cx - 1 + i, cy + 3 - i, c);
            }
        }
        OverlayGlyph::MixedSquare(c) => {
            for dy in -2..=2 {
                for dx in -2..=2 {
                    plot(dst, cx + dx, cy + dy, c);
                }
            }
        }
        OverlayGlyph::RadioDot(c) => {
            for dy in -2..=2 {
                for dx in -2..=2 {
                    if dx * dx + dy * dy <= 5 {
                        plot(dst, cx + dx, cy + dy, c);
                    }
                }
            }
        }
        OverlayGlyph::Minimize(c) => {
            for dx in -4..=4 {
                plot(dst, cx + dx, cy + 3, c);
                plot(dst, cx + dx, cy + 4, c);
            }
        }
        OverlayGlyph::Maximize(c) => {
            for dx in -4..=4 {
                plot(dst, cx + dx, cy - 3, c);
                plot(dst, cx + dx, cy - 2, c);
                plot(dst, cx + dx, cy + 4, c);
            }
            for dy in -3..=4 {
                plot(dst, cx - 4, cy + dy, c);
                plot(dst, cx + 4, cy + dy, c);
            }
        }
        OverlayGlyph::Restore(c) => {
            for dx in -4..=2 {
                plot(dst, cx + dx, cy - 1, c);
                plot(dst, cx + dx, cy + 4, c);
            }
            for dy in -1..=4 {
                plot(dst, cx - 4, cy + dy, c);
                plot(dst, cx + 2, cy + dy, c);
            }
            for dx in -1..=4 {
                plot(dst, cx + dx, cy - 4, c);
            }
            for dy in -4..=1 {
                plot(dst, cx + 4, cy + dy, c);
            }
        }
        OverlayGlyph::Close(c) => {
            for i in -3..=3 {
                plot(dst, cx + i, cy + i, c);
                plot(dst, cx + i + 1, cy + i, c);
                plot(dst, cx + i, cy - i, c);
                plot(dst, cx + i + 1, cy - i, c);
            }
        }
        OverlayGlyph::ArrowUp(c) => {
            for row in 0..=3 {
                for dx in -row..=row {
                    plot(dst, cx + dx, cy - 2 + row, c);
                }
            }
        }
        OverlayGlyph::ArrowDown(c) => {
            for row in 0..=3 {
                for dx in -row..=row {
                    plot(dst, cx + dx, cy + 2 - row, c);
                }
            }
        }
        OverlayGlyph::ArrowLeft(c) => {
            for col in 0..=3 {
                for dy in -col..=col {
                    plot(dst, cx - 2 + col, cy + dy, c);
                }
            }
        }
        OverlayGlyph::ArrowRight(c) => {
            for col in 0..=3 {
                for dy in -col..=col {
                    plot(dst, cx + 2 - col, cy + dy, c);
                }
            }
        }
        OverlayGlyph::TreeCollapsed(c) => {
            for dy in -3i32..=3 {
                let w = 3 - dy.abs();
                for dx in 0..=w {
                    plot(dst, cx - 1 + dx, cy + dy, c);
                }
            }
        }
        OverlayGlyph::TreeExpanded(c) => {
            for row in 0..=3 {
                for dx in -row..=row {
                    plot(dst, cx + dx, cy + 2 - row, c);
                }
            }
        }
    }
}
