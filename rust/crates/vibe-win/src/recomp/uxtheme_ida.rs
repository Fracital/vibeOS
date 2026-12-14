//! Windows 7 `uxtheme.dll` (6.1.7600, ImageBase `0x6ce70000`, `UxTheme.pdb`, ts `0x4a5bdb38`)
//! 1:1 `#![forbid(unsafe_code)]` Rust port of `recomp-c/shell/uxtheme_core.c`.
//!
//! PORT-REF: uxtheme.dll:OpenThemeData (ord 134, VA 0x6ce773d2)
//! PORT-REF: uxtheme.dll:OpenThemeDataEx (ord 61, VA 0x6ce93d43)
//! PORT-REF: uxtheme.dll:CloseThemeData (ord 53, VA 0x6ce76a18)
//! PORT-REF: uxtheme.dll:CRenderObj::GetDrawObj (VA 0x6ce735ff)
//! PORT-REF: uxtheme.dll:CRenderObj::GetTextObj (VA 0x6ce72cb1)
//! PORT-REF: uxtheme.dll:DrawThemeBackground (ord 54, VA 0x6ce73982)
//! PORT-REF: uxtheme.dll:DrawThemeBackgroundEx (ord 47, VA 0x6ce8d9da)
//! PORT-REF: uxtheme.dll:CImageFile::DrawBackground (VA 0x6ce73adf)
//! PORT-REF: uxtheme.dll:CImageFile::DrawImageInfo (VA 0x6ce73adf callee)
//! PORT-REF: uxtheme.dll:CBorderFill::DrawBackground (VA 0x6ce8dade target)
//! PORT-REF: uxtheme.dll:DrawThemeText (ord 59, VA 0x6ce74ea1)
//! PORT-REF: uxtheme.dll:DrawThemeTextEx (ord 70, VA 0x6ce763e6)
//! PORT-REF: uxtheme.dll:GetThemeBackgroundContentRect (ord 96, VA 0x6ce7cd2e)
//! PORT-REF: uxtheme.dll:CImageFile::GetBackgroundContentRect (VA 0x6ce7ccdf)
//! PORT-REF: uxtheme.dll:CBorderFill::GetBackgroundContentRect (VA 0x6ce98cb2)
//! PORT-REF: uxtheme.dll:GetThemeBackgroundExtent (ord 97, VA 0x6ce7f8bf)
//! PORT-REF: uxtheme.dll:GetThemePartSize (ord 110, VA 0x6ce7cdb1)
//! PORT-REF: uxtheme.dll:GetThemeColor (ord 101, VA 0x6ce7616c)
//! PORT-REF: uxtheme.dll:GetThemeMetric (ord 109, VA 0x6ce806e2)
//! PORT-REF: uxtheme.dll:IsThemePartDefined (ord 133, VA 0x6ce785b4)

#![forbid(unsafe_code)]

use crate::ported::text_render::{draw_text_rgba32, measure_text_px, TextStyle};

// ---------------------------------------------------------------------------
// Win32 HRESULT and theme constants
// ---------------------------------------------------------------------------

pub type UxHresult = i32;

pub const S_OK: UxHresult = 0x0000_0000;
pub const E_POINTER: UxHresult = 0x8000_4003_u32 as i32;
pub const E_FAIL: UxHresult = 0x8000_4005_u32 as i32;
pub const E_INVALIDARG: UxHresult = 0x8007_0057_u32 as i32;
pub const E_HANDLE: UxHresult = 0x8007_0006_u32 as i32;
pub const E_PROP_NOT_FOUND: UxHresult = 0x8007_0490_u32 as i32;

// DTBGOPTS flags
pub const DTBG_CLIPRECT: u32 = 0x0000_0001;
pub const DTBG_DRAWSOLID: u32 = 0x0000_0002;
pub const DTBG_OMITBORDER: u32 = 0x0000_0004;
pub const DTBG_OMITCONTENT: u32 = 0x0000_0008;
pub const DTBG_COMPUTINGREGION: u32 = 0x0000_0010;
pub const DTBG_MIRRORDC: u32 = 0x0000_0020;
pub const DTBG_NOMIRROR: u32 = 0x0000_0040;

// DTTOPTS flags
pub const DTT_TEXTCOLOR: u32 = 0x0000_0001;
pub const DTT_BORDERCOLOR: u32 = 0x0000_0002;
pub const DTT_SHADOWCOLOR: u32 = 0x0000_0004;
pub const DTT_SHADOWTYPE: u32 = 0x0000_0008;
pub const DTT_SHADOWOFFSET: u32 = 0x0000_0010;
pub const DTT_BORDERSIZE: u32 = 0x0000_0020;
pub const DTT_CALCRECT: u32 = 0x0000_0200;
pub const DTT_GLOWSIZE: u32 = 0x0000_0800;
pub const DTT_COMPOSITED: u32 = 0x0000_2000;

// DrawText alignment flags
pub const DT_TOP: u32 = 0x0000_0000;
pub const DT_LEFT: u32 = 0x0000_0000;
pub const DT_CENTER: u32 = 0x0000_0001;
pub const DT_RIGHT: u32 = 0x0000_0002;
pub const DT_VCENTER: u32 = 0x0000_0004;
pub const DT_BOTTOM: u32 = 0x0000_0008;
pub const DT_SINGLELINE: u32 = 0x0000_0020;
pub const DT_CALCRECT: u32 = 0x0000_0400;

// Common TMT_* property IDs (vssym32.h / tmschema.h)
pub const TMT_BORDERSIZE: i32 = 2403;
pub const TMT_ROUNDCORNERWIDTH: i32 = 2404;
pub const TMT_ROUNDCORNERHEIGHT: i32 = 2405;
pub const TMT_GRADIENTRATIO1: i32 = 2406;
pub const TMT_GRADIENTRATIO2: i32 = 2407;
pub const TMT_GRADIENTRATIO3: i32 = 2408;
pub const TMT_GRADIENTRATIO4: i32 = 2409;
pub const TMT_GRADIENTRATIO5: i32 = 2410;
pub const TMT_WIDTH: i32 = 2416;
pub const TMT_HEIGHT: i32 = 2417;
pub const TMT_TEXTGLOWSIZE: i32 = 2425;
pub const TMT_SCROLLBARWIDTH: i32 = 1202;
pub const TMT_SCROLLBARHEIGHT: i32 = 1203;
pub const TMT_CAPTIONBARHEIGHT: i32 = 1205;

pub const TMT_BORDERCOLOR: i32 = 3801;
pub const TMT_FILLCOLOR: i32 = 3802;
pub const TMT_TEXTCOLOR: i32 = 3803;
pub const TMT_GRADIENTCOLOR1: i32 = 3810;
pub const TMT_GRADIENTCOLOR2: i32 = 3811;
pub const TMT_GRADIENTCOLOR3: i32 = 3812;
pub const TMT_GRADIENTCOLOR4: i32 = 3813;
pub const TMT_GRADIENTCOLOR5: i32 = 3814;
pub const TMT_GLOWCOLOR: i32 = 3816;
pub const TMT_TEXTSHADOWCOLOR: i32 = 3818;

// Canonical Win32 control state IDs
pub const STATE_DEFAULT: i32 = 0;
pub const STATE_NORMAL: i32 = 1;
pub const STATE_HOT: i32 = 2;
pub const STATE_PRESSED: i32 = 3;
pub const STATE_DISABLED: i32 = 4;
pub const STATE_CHECKEDNORMAL: i32 = 5;
pub const STATE_CHECKEDHOT: i32 = 6;
pub const STATE_CHECKEDPRESSED: i32 = 7;
pub const STATE_CHECKEDDISABLED: i32 = 8;
pub const STATE_MIXEDNORMAL: i32 = 9;
pub const STATE_MIXEDHOT: i32 = 10;
pub const STATE_MIXEDPRESSED: i32 = 11;
pub const STATE_MIXEDDISABLED: i32 = 12;

/// Default chroma-key magenta (`#FF00FF`, R=255, G=0, B=255).
pub const CHROMA_MAGENTA_RGB: u32 = 0x00FF_00FF;

// ---------------------------------------------------------------------------
// Enums matching Win32 uxtheme schema
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ThemeClassId {
    Unknown = 0,
    Button = 1,
    Edit = 2,
    ComboBox = 3,
    ListView = 4,
    TreeView = 5,
    Header = 6,
    ScrollBar = 7,
    Tab = 8,
    Progress = 9,
    TrackBar = 10,
    Menu = 11,
    Tooltip = 12,
    TaskBar = 13,
    TaskBand = 14,
    StartPanel = 15,
    Window = 16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum BgType {
    #[default]
    ImageFile = 0,
    BorderFill = 1,
    None = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum SizingType {
    TrueSize = 0,
    #[default]
    Stretch = 1,
    Tile = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum HAlign {
    #[default]
    Left = 0,
    Center = 1,
    Right = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum VAlign {
    #[default]
    Top = 0,
    Center = 1,
    Bottom = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum BorderType {
    #[default]
    Rect = 0,
    RoundRect = 1,
    Ellipse = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum FillType {
    #[default]
    Solid = 0,
    VertGradient = 1,
    HorzGradient = 2,
    RadialGradient = 3,
    TileImage = 4,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub enum TextShadowType {
    #[default]
    None = 0,
    Single = 1,
    Continuous = 2,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ThemeSize {
    Min = 0,
    True = 1,
    Draw = 2,
}

// ---------------------------------------------------------------------------
// Geometry, options, and render object structs
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct UxRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl UxRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> Self {
        Self {
            left,
            top,
            right,
            bottom,
        }
    }

    pub const fn width(self) -> i32 {
        self.right - self.left
    }

    pub const fn height(self) -> i32 {
        self.bottom - self.top
    }

    pub const fn is_empty(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }

    pub fn intersect(self, other: Self) -> Self {
        Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct UxPoint {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct UxSize {
    pub cx: i32,
    pub cy: i32,
}

/// Exact Win32 `MARGINS` layout (`cxLeftWidth`, `cxRightWidth`, `cyTopHeight`, `cyBottomHeight`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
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

    pub const fn uniform(v: i32) -> Self {
        Self {
            left: v,
            right: v,
            top: v,
            bottom: v,
        }
    }
}

pub struct RgbaSurfaceMut<'a> {
    pub pixels: &'a mut [u8],
    pub width: u32,
    pub height: u32,
    pub stride_px: u32,
}

#[derive(Clone, Debug)]
pub struct RgbaImage {
    pub pixels: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub stride_px: u32,
}

impl Default for RgbaImage {
    fn default() -> Self {
        Self {
            pixels: Vec::new(),
            width: 0,
            height: 0,
            stride_px: 0,
        }
    }
}

/// Win32 `DTBGOPTS` (`dwSize == 24` on x86).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DtbgOpts {
    pub dw_size: u32,
    pub dw_flags: u32,
    pub rc_clip: UxRect,
}

impl Default for DtbgOpts {
    fn default() -> Self {
        Self {
            dw_size: 24,
            dw_flags: 0,
            rc_clip: UxRect::default(),
        }
    }
}

/// Win32 `DTTOPTS` (`dwSize` 0x38..=0x40 on Vista/Win7).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DttOpts {
    pub dw_size: u32,
    pub dw_flags: u32,
    /// Win32 `COLORREF` (`0x00BBGGRR`).
    pub cr_text: u32,
    pub cr_border: u32,
    pub cr_shadow: u32,
    pub i_text_shadow_type: TextShadowType,
    pub pt_shadow_offset: UxPoint,
    pub i_border_size: i32,
    pub i_glow_size: i32,
}

impl Default for DttOpts {
    fn default() -> Self {
        Self {
            dw_size: 0x40,
            dw_flags: 0,
            cr_text: 0,
            cr_border: 0,
            cr_shadow: 0,
            i_text_shadow_type: TextShadowType::None,
            pt_shadow_offset: UxPoint { x: 1, y: 1 },
            i_border_size: 0,
            i_glow_size: 0,
        }
    }
}

#[derive(Clone, Debug)]
pub struct ImageInfo {
    pub image: RgbaImage,
    pub sizing_margins: SizingMargins,
    pub content_margins: SizingMargins,
    pub sizing_type: SizingType,
    pub halign: HAlign,
    pub valign: VAlign,
    pub transparent: bool,
    pub transparent_rgb: u32,
    pub premultiplied_alpha: bool,
    pub border_only: bool,
}

impl Default for ImageInfo {
    fn default() -> Self {
        Self {
            image: RgbaImage::default(),
            sizing_margins: SizingMargins::default(),
            content_margins: SizingMargins::default(),
            sizing_type: SizingType::Stretch,
            halign: HAlign::Center,
            valign: VAlign::Center,
            transparent: false,
            transparent_rgb: CHROMA_MAGENTA_RGB,
            premultiplied_alpha: false,
            border_only: false,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BorderFill {
    pub border_type: BorderType,
    pub fill_type: FillType,
    pub border_size: i32,
    pub round_corner_width: i32,
    pub round_corner_height: i32,
    pub border_rgba: [u8; 4],
    pub fill_rgba: [u8; 4],
    pub gradient_colors: [[u8; 4]; 5],
    pub gradient_ratios: [u8; 5],
    pub gradient_stop_count: usize,
    pub content_margins: SizingMargins,
}

impl Default for BorderFill {
    fn default() -> Self {
        Self {
            border_type: BorderType::Rect,
            fill_type: FillType::Solid,
            border_size: 1,
            round_corner_width: 0,
            round_corner_height: 0,
            border_rgba: [0, 0, 0, 255],
            fill_rgba: [240, 240, 240, 255],
            gradient_colors: [[0, 0, 0, 255]; 5],
            gradient_ratios: [0; 5],
            gradient_stop_count: 0,
            content_margins: SizingMargins::default(),
        }
    }
}

#[derive(Clone, Debug, Default)]
pub struct PartStateEntry {
    pub part_id: i32,
    pub state_id: i32,
    pub bg_type: BgType,
    pub image_info: ImageInfo,
    pub border_fill: BorderFill,
    pub true_size: UxSize,
    pub colors: Vec<(i32, [u8; 4])>,
    pub metrics: Vec<(i32, i32)>,
}

/// Active theme render object (mirrors `CRenderObj` in `uxtheme.dll`).
#[derive(Clone, Debug)]
pub struct CRenderObj {
    pub class_id: ThemeClassId,
    pub open_flags: u32,
    pub entries: Vec<PartStateEntry>,
}

// ---------------------------------------------------------------------------
// Pixel blending and color helpers
// ---------------------------------------------------------------------------

#[inline]
pub const fn colorref_to_rgba(colorref: u32) -> [u8; 4] {
    [
        (colorref & 0xFF) as u8,
        ((colorref >> 8) & 0xFF) as u8,
        ((colorref >> 16) & 0xFF) as u8,
        0xFF,
    ]
}

#[inline]
pub const fn rgb_to_colorref(r: u8, g: u8, b: u8) -> u32 {
    (r as u32) | ((g as u32) << 8) | ((b as u32) << 16)
}

#[inline]
fn blend_straight_px(dst: &mut [u8], src: [u8; 4]) {
    let sa = src[3];
    if sa == 0 {
        return;
    }
    if sa == 255 {
        dst[0] = src[0];
        dst[1] = src[1];
        dst[2] = src[2];
        dst[3] = 255;
        return;
    }
    let a = sa as u32;
    let inv = 255 - a;
    dst[0] = ((src[0] as u32 * a + dst[0] as u32 * inv + 127) / 255) as u8;
    dst[1] = ((src[1] as u32 * a + dst[1] as u32 * inv + 127) / 255) as u8;
    dst[2] = ((src[2] as u32 * a + dst[2] as u32 * inv + 127) / 255) as u8;
    dst[3] = (a + ((dst[3] as u32 * inv + 127) / 255)).min(255) as u8;
}

#[inline]
fn blend_premul_px(dst: &mut [u8], src: [u8; 4]) {
    let sa = src[3];
    if sa == 0 && src[0] == 0 && src[1] == 0 && src[2] == 0 {
        return;
    }
    if sa == 255 {
        dst[0] = src[0];
        dst[1] = src[1];
        dst[2] = src[2];
        dst[3] = 255;
        return;
    }
    let inv = 255 - sa as u32;
    dst[0] = (src[0] as u32 + ((dst[0] as u32 * inv + 127) / 255)).min(255) as u8;
    dst[1] = (src[1] as u32 + ((dst[1] as u32 * inv + 127) / 255)).min(255) as u8;
    dst[2] = (src[2] as u32 + ((dst[2] as u32 * inv + 127) / 255)).min(255) as u8;
    dst[3] = (sa as u32 + ((dst[3] as u32 * inv + 127) / 255)).min(255) as u8;
}

// ---------------------------------------------------------------------------
// 1. OpenThemeData / CRenderObj::GetPartState
// ---------------------------------------------------------------------------

fn match_single_class(raw: &str) -> ThemeClassId {
    let stripped = match raw.find("::") {
        Some(idx) => &raw[idx + 2..],
        None => raw,
    };
    let tok = stripped.trim();
    if tok.eq_ignore_ascii_case("BUTTON") {
        ThemeClassId::Button
    } else if tok.eq_ignore_ascii_case("EDIT") {
        ThemeClassId::Edit
    } else if tok.eq_ignore_ascii_case("COMBOBOX") {
        ThemeClassId::ComboBox
    } else if tok.eq_ignore_ascii_case("LISTVIEW") {
        ThemeClassId::ListView
    } else if tok.eq_ignore_ascii_case("TREEVIEW") {
        ThemeClassId::TreeView
    } else if tok.eq_ignore_ascii_case("HEADER") {
        ThemeClassId::Header
    } else if tok.eq_ignore_ascii_case("SCROLLBAR") {
        ThemeClassId::ScrollBar
    } else if tok.eq_ignore_ascii_case("TAB") {
        ThemeClassId::Tab
    } else if tok.eq_ignore_ascii_case("PROGRESS") {
        ThemeClassId::Progress
    } else if tok.eq_ignore_ascii_case("TRACKBAR") {
        ThemeClassId::TrackBar
    } else if tok.eq_ignore_ascii_case("MENU") {
        ThemeClassId::Menu
    } else if tok.eq_ignore_ascii_case("TOOLTIP") {
        ThemeClassId::Tooltip
    } else if tok.eq_ignore_ascii_case("TASKBAR") {
        ThemeClassId::TaskBar
    } else if tok.eq_ignore_ascii_case("TASKBAND") {
        ThemeClassId::TaskBand
    } else if tok.eq_ignore_ascii_case("STARTPANEL") {
        ThemeClassId::StartPanel
    } else if tok.eq_ignore_ascii_case("WINDOW") {
        ThemeClassId::Window
    } else {
        ThemeClassId::Unknown
    }
}

/// PORT-REF: uxtheme.dll:OpenThemeData (ord 134, VA 0x6ce773d2)
///
/// Parses a semicolon-delimited Win32 class list (for example
/// `"Explorer::ListView;ListView"` or `"BUTTON"`), stripping optional
/// `"App::"` prefixes and returning the first known theme class.
pub fn parse_class_list(class_list: &str) -> ThemeClassId {
    for part in class_list.split(';') {
        let cid = match_single_class(part);
        if cid != ThemeClassId::Unknown {
            return cid;
        }
    }
    ThemeClassId::Unknown
}

/// PORT-REF: uxtheme.dll:OpenThemeDataEx (ord 61, VA 0x6ce93d43)
pub fn open_theme_data_ex(
    class_list: &str,
    dw_flags: u32,
    entries: Vec<PartStateEntry>,
) -> Result<CRenderObj, UxHresult> {
    let class_id = parse_class_list(class_list);
    if class_id == ThemeClassId::Unknown {
        return Err(E_FAIL);
    }
    Ok(CRenderObj {
        class_id,
        open_flags: dw_flags,
        entries,
    })
}

/// PORT-REF: uxtheme.dll:OpenThemeData (ord 134, VA 0x6ce773d2)
pub fn open_theme_data(
    class_list: &str,
    entries: Vec<PartStateEntry>,
) -> Result<CRenderObj, UxHresult> {
    open_theme_data_ex(class_list, 0, entries)
}

#[inline]
const fn fallback_state(state_id: i32) -> i32 {
    match state_id {
        STATE_HOT | STATE_PRESSED | STATE_DISABLED | STATE_CHECKEDNORMAL | STATE_MIXEDNORMAL => {
            STATE_NORMAL
        }
        STATE_CHECKEDHOT | STATE_CHECKEDPRESSED | STATE_CHECKEDDISABLED => STATE_CHECKEDNORMAL,
        STATE_MIXEDHOT | STATE_MIXEDPRESSED | STATE_MIXEDDISABLED => STATE_MIXEDNORMAL,
        STATE_NORMAL => STATE_DEFAULT,
        STATE_DEFAULT => -1,
        _ => {
            if state_id > STATE_NORMAL {
                STATE_NORMAL
            } else {
                STATE_DEFAULT
            }
        }
    }
}

impl CRenderObj {
    fn find_exact(&self, part_id: i32, state_id: i32) -> Option<&PartStateEntry> {
        self.entries
            .iter()
            .find(|e| e.part_id == part_id && e.state_id == state_id)
    }

    /// PORT-REF: uxtheme.dll:CRenderObj::GetDrawObj (VA 0x6ce735ff)
    /// PORT-REF: uxtheme.dll:CRenderObj::GetTextObj (VA 0x6ce72cb1)
    pub fn get_part_state(&self, part_id: i32, state_id: i32) -> Option<&PartStateEntry> {
        let part = part_id.max(0);
        let mut cur = state_id.max(0);
        for _ in 0..8 {
            if cur < 0 {
                break;
            }
            if let Some(entry) = self.find_exact(part, cur) {
                return Some(entry);
            }
            cur = fallback_state(cur);
        }
        if part != 0 {
            if let Some(entry) = self.find_exact(0, STATE_NORMAL) {
                return Some(entry);
            }
            if let Some(entry) = self.find_exact(0, STATE_DEFAULT) {
                return Some(entry);
            }
        }
        None
    }

    /// PORT-REF: uxtheme.dll:IsThemePartDefined (ord 133, VA 0x6ce785b4)
    pub fn is_theme_part_defined(&self, part_id: i32, state_id: i32) -> bool {
        if state_id == 0 {
            self.entries.iter().any(|e| e.part_id == part_id)
        } else {
            self.find_exact(part_id, state_id).is_some()
        }
    }
}

// ---------------------------------------------------------------------------
// 2. CImageFile::DrawImageInfo (Exact 9-Slice + SIZINGTYPE + DTBGOPTS)
// ---------------------------------------------------------------------------

fn blit_region_stretch_or_tile(
    dst: &mut RgbaSurfaceMut<'_>,
    info: &ImageInfo,
    src_rc: UxRect,
    dst_rc: UxRect,
    clip_rc: UxRect,
    tile_x: bool,
    tile_y: bool,
) {
    let vis = dst_rc.intersect(clip_rc);
    if vis.is_empty() {
        return;
    }
    let sw = src_rc.width();
    let sh = src_rc.height();
    let dw = dst_rc.width();
    let dh = dst_rc.height();
    if sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0 {
        return;
    }

    let key_r = ((info.transparent_rgb >> 16) & 0xFF) as u8;
    let key_g = ((info.transparent_rgb >> 8) & 0xFF) as u8;
    let key_b = (info.transparent_rgb & 0xFF) as u8;

    let img_w = info.image.width as i32;
    let img_h = info.image.height as i32;
    let src_stride = info.image.stride_px as usize;
    let dst_stride = dst.stride_px as usize;

    for y in vis.top..vis.bottom {
        let rel_y = y - dst_rc.top;
        let sy = if tile_y {
            src_rc.top + (rel_y % sh)
        } else {
            src_rc.top + ((rel_y as i64 * sh as i64) / dh as i64) as i32
        }
        .clamp(0, img_h - 1) as usize;

        let src_row_off = sy * src_stride * 4;
        let dst_row_off = (y as usize) * dst_stride * 4;

        for x in vis.left..vis.right {
            let rel_x = x - dst_rc.left;
            let sx = if tile_x {
                src_rc.left + (rel_x % sw)
            } else {
                src_rc.left + ((rel_x as i64 * sw as i64) / dw as i64) as i32
            }
            .clamp(0, img_w - 1) as usize;

            let sp = src_row_off + sx * 4;
            let dp = dst_row_off + (x as usize) * 4;
            if sp + 4 > info.image.pixels.len() || dp + 4 > dst.pixels.len() {
                continue;
            }
            let sr = info.image.pixels[sp];
            let sg = info.image.pixels[sp + 1];
            let sb = info.image.pixels[sp + 2];
            let sa = info.image.pixels[sp + 3];

            if info.transparent && sr == key_r && sg == key_g && sb == key_b {
                continue;
            }
            if info.premultiplied_alpha {
                blend_premul_px(&mut dst.pixels[dp..dp + 4], [sr, sg, sb, sa]);
            } else {
                blend_straight_px(&mut dst.pixels[dp..dp + 4], [sr, sg, sb, sa]);
            }
        }
    }
}

/// PORT-REF: uxtheme.dll:CImageFile::DrawBackground (VA 0x6ce73adf)
/// PORT-REF: uxtheme.dll:CImageFile::DrawImageInfo
pub fn draw_image_info(
    dst: &mut RgbaSurfaceMut<'_>,
    info: &ImageInfo,
    rc: UxRect,
    opts: Option<&DtbgOpts>,
) -> UxHresult {
    if let Some(o) = opts {
        if o.dw_size != 0 && o.dw_size != 24 {
            return E_INVALIDARG;
        }
    }
    if info.image.width == 0 || info.image.height == 0 || rc.is_empty() {
        return S_OK;
    }

    let fb_rc = UxRect::new(0, 0, dst.width as i32, dst.height as i32);
    let flags = opts.map_or(0, |o| o.dw_flags);
    let clip_rc = if let Some(o) = opts {
        if (flags & DTBG_CLIPRECT) != 0 {
            fb_rc.intersect(o.rc_clip)
        } else {
            fb_rc
        }
    } else {
        fb_rc
    };
    if clip_rc.is_empty() {
        return S_OK;
    }

    let img_w = info.image.width as i32;
    let img_h = info.image.height as i32;

    if info.sizing_type == SizingType::TrueSize {
        if (flags & DTBG_OMITCONTENT) != 0 {
            return S_OK;
        }
        let dx = match info.halign {
            HAlign::Left => rc.left,
            HAlign::Center => rc.left + (rc.width() - img_w) / 2,
            HAlign::Right => rc.right - img_w,
        };
        let dy = match info.valign {
            VAlign::Top => rc.top,
            VAlign::Center => rc.top + (rc.height() - img_h) / 2,
            VAlign::Bottom => rc.bottom - img_h,
        };
        let src_all = UxRect::new(0, 0, img_w, img_h);
        let dst_true = UxRect::new(dx, dy, dx + img_w, dy + img_h);
        let dst_clip = clip_rc.intersect(rc);
        blit_region_stretch_or_tile(dst, info, src_all, dst_true, dst_clip, false, false);
        return S_OK;
    }

    let ml = info.sizing_margins.left.clamp(0, img_w);
    let mr = info.sizing_margins.right.clamp(0, img_w - ml);
    let mt = info.sizing_margins.top.clamp(0, img_h);
    let mb = info.sizing_margins.bottom.clamp(0, img_h - mt);

    let dw = rc.width();
    let dh = rc.height();

    let (dl, dr) = if ml + mr > dw && (ml + mr) > 0 {
        let l = ((ml as i64 * dw as i64) / (ml + mr) as i64) as i32;
        (l, dw - l)
    } else {
        (ml, mr)
    };
    let (dt, db) = if mt + mb > dh && (mt + mb) > 0 {
        let t = ((mt as i64 * dh as i64) / (mt + mb) as i64) as i32;
        (t, dh - t)
    } else {
        (mt, mb)
    };

    let sx = [0, ml, img_w - mr, img_w];
    let sy = [0, mt, img_h - mb, img_h];
    let dx = [rc.left, rc.left + dl, rc.right - dr, rc.right];
    let dy = [rc.top, rc.top + dt, rc.bottom - db, rc.bottom];

    let omit_border = (flags & DTBG_OMITBORDER) != 0;
    let omit_content = (flags & DTBG_OMITCONTENT) != 0 || info.border_only;
    let is_tile = info.sizing_type == SizingType::Tile;

    for row in 0..3 {
        for col in 0..3 {
            let is_center = row == 1 && col == 1;
            if is_center && omit_content {
                continue;
            }
            if !is_center && omit_border {
                continue;
            }
            let src_cell = UxRect::new(sx[col], sy[row], sx[col + 1], sy[row + 1]);
            let dst_cell = UxRect::new(dx[col], dy[row], dx[col + 1], dy[row + 1]);
            if src_cell.is_empty() || dst_cell.is_empty() {
                continue;
            }
            let tile_x = is_tile && col == 1;
            let tile_y = is_tile && row == 1;
            blit_region_stretch_or_tile(dst, info, src_cell, dst_cell, clip_rc, tile_x, tile_y);
        }
    }
    S_OK
}

// ---------------------------------------------------------------------------
// 3. CBorderFill::DrawBackground
// ---------------------------------------------------------------------------

fn point_in_shape(x: i32, y: i32, rc: UxRect, border_type: BorderType, rx: i32, ry: i32) -> bool {
    if x < rc.left || x >= rc.right || y < rc.top || y >= rc.bottom {
        return false;
    }
    let w = rc.width();
    let h = rc.height();
    if w <= 0 || h <= 0 {
        return false;
    }
    match border_type {
        BorderType::Rect => true,
        BorderType::Ellipse => {
            let cx = rc.left as f64 + w as f64 * 0.5;
            let cy = rc.top as f64 + h as f64 * 0.5;
            let a = w as f64 * 0.5;
            let b = h as f64 * 0.5;
            let nx = (x as f64 + 0.5 - cx) / a;
            let ny = (y as f64 + 0.5 - cy) / b;
            (nx * nx + ny * ny) <= 1.0
        }
        BorderType::RoundRect => {
            let crx = rx.clamp(0, w / 2);
            let cry = ry.clamp(0, h / 2);
            if crx <= 0 || cry <= 0 {
                return true;
            }
            let lx = x - rc.left;
            let ly = y - rc.top;
            let dx = if lx < crx {
                crx - lx - 1
            } else if lx >= w - crx {
                lx - (w - crx)
            } else {
                0
            };
            let dy = if ly < cry {
                cry - ly - 1
            } else if ly >= h - cry {
                ly - (h - cry)
            } else {
                0
            };
            if dx == 0 || dy == 0 {
                return true;
            }
            let nx = (dx as f64 + 0.5) / crx as f64;
            let ny = (dy as f64 + 0.5) / cry as f64;
            (nx * nx + ny * ny) <= 1.0
        }
    }
}

fn eval_gradient(bf: &BorderFill, t_raw: f64) -> [u8; 4] {
    let t = t_raw.clamp(0.0, 1.0);
    let n = bf.gradient_stop_count.min(5);
    if n < 2 {
        return bf.fill_rgba;
    }

    let total: f64 = bf.gradient_ratios[..n].iter().map(|&r| r as f64).sum();
    let mut pos = [0.0f64; 5];
    if total <= 0.0 {
        for (i, slot) in pos.iter_mut().take(n).enumerate() {
            *slot = i as f64 / (n - 1) as f64;
        }
    } else {
        let mut acc = 0.0;
        pos[0] = 0.0;
        for i in 1..n {
            acc += bf.gradient_ratios[i - 1] as f64;
            pos[i] = acc / total;
        }
        pos[n - 1] = 1.0;
    }

    let mut seg = n - 2;
    for i in 0..(n - 1) {
        if t <= pos[i + 1] || i + 2 == n {
            seg = i;
            break;
        }
    }
    let span = pos[seg + 1] - pos[seg];
    let f = if span > 1e-9 {
        ((t - pos[seg]) / span).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let mut out = [0u8; 4];
    for c in 0..4 {
        let v0 = bf.gradient_colors[seg][c] as f64;
        let v1 = bf.gradient_colors[seg + 1][c] as f64;
        out[c] = (v0 + (v1 - v0) * f + 0.5).clamp(0.0, 255.0) as u8;
    }
    out
}

/// PORT-REF: uxtheme.dll:DrawThemeBackgroundEx (VA 0x6ce8d9da -> 0x6ce8dade)
/// PORT-REF: uxtheme.dll:CBorderFill::DrawBackground
pub fn draw_border_fill_background(
    dst: &mut RgbaSurfaceMut<'_>,
    bf: &BorderFill,
    rc: UxRect,
    opts: Option<&DtbgOpts>,
) -> UxHresult {
    if let Some(o) = opts {
        if o.dw_size != 0 && o.dw_size != 24 {
            return E_INVALIDARG;
        }
    }
    if rc.is_empty() {
        return S_OK;
    }

    let fb_rc = UxRect::new(0, 0, dst.width as i32, dst.height as i32);
    let flags = opts.map_or(0, |o| o.dw_flags);
    let clip_rc = if let Some(o) = opts {
        if (flags & DTBG_CLIPRECT) != 0 {
            fb_rc.intersect(o.rc_clip)
        } else {
            fb_rc
        }
    } else {
        fb_rc
    };
    let vis = rc.intersect(clip_rc);
    if vis.is_empty() {
        return S_OK;
    }

    let omit_border = (flags & DTBG_OMITBORDER) != 0;
    let omit_content = (flags & DTBG_OMITCONTENT) != 0;
    let bsz = bf.border_size.max(0);
    let inner_rc = UxRect::new(rc.left + bsz, rc.top + bsz, rc.right - bsz, rc.bottom - bsz);
    let inner_rx = (bf.round_corner_width - bsz).max(0);
    let inner_ry = (bf.round_corner_height - bsz).max(0);

    let w = rc.width();
    let h = rc.height();
    let cx = rc.left as f64 + w as f64 * 0.5;
    let cy = rc.top as f64 + h as f64 * 0.5;
    let rad_x = w as f64 * 0.5;
    let rad_y = h as f64 * 0.5;
    let dst_stride = dst.stride_px as usize;

    for y in vis.top..vis.bottom {
        let row_off = (y as usize) * dst_stride * 4;
        for x in vis.left..vis.right {
            if !point_in_shape(
                x,
                y,
                rc,
                bf.border_type,
                bf.round_corner_width,
                bf.round_corner_height,
            ) {
                continue;
            }
            let in_inner = if bsz == 0 {
                true
            } else {
                !inner_rc.is_empty()
                    && point_in_shape(x, y, inner_rc, bf.border_type, inner_rx, inner_ry)
            };

            let dp = row_off + (x as usize) * 4;
            if dp + 4 > dst.pixels.len() {
                continue;
            }

            if !in_inner {
                if !omit_border {
                    blend_straight_px(&mut dst.pixels[dp..dp + 4], bf.border_rgba);
                }
            } else if !omit_content {
                let fill = match bf.fill_type {
                    FillType::VertGradient => {
                        let t = if h > 1 {
                            (y - rc.top) as f64 / (h - 1) as f64
                        } else {
                            0.0
                        };
                        eval_gradient(bf, t)
                    }
                    FillType::HorzGradient => {
                        let t = if w > 1 {
                            (x - rc.left) as f64 / (w - 1) as f64
                        } else {
                            0.0
                        };
                        eval_gradient(bf, t)
                    }
                    FillType::RadialGradient => {
                        let nx = if rad_x > 0.0 {
                            (x as f64 + 0.5 - cx) / rad_x
                        } else {
                            0.0
                        };
                        let ny = if rad_y > 0.0 {
                            (y as f64 + 0.5 - cy) / rad_y
                        } else {
                            0.0
                        };
                        let dist = (nx * nx + ny * ny).sqrt();
                        eval_gradient(bf, dist)
                    }
                    FillType::Solid | FillType::TileImage => bf.fill_rgba,
                };
                blend_straight_px(&mut dst.pixels[dp..dp + 4], fill);
            }
        }
    }
    S_OK
}

/// PORT-REF: uxtheme.dll:DrawThemeBackgroundEx (ord 47, VA 0x6ce8d9da)
pub fn draw_theme_background_ex(
    obj: &CRenderObj,
    dst: &mut RgbaSurfaceMut<'_>,
    part_id: i32,
    state_id: i32,
    rc: UxRect,
    opts: Option<&DtbgOpts>,
) -> UxHresult {
    let Some(entry) = obj.get_part_state(part_id, state_id) else {
        return E_FAIL;
    };
    match entry.bg_type {
        BgType::BorderFill => draw_border_fill_background(dst, &entry.border_fill, rc, opts),
        BgType::ImageFile => draw_image_info(dst, &entry.image_info, rc, opts),
        BgType::None => S_OK,
    }
}

/// PORT-REF: uxtheme.dll:DrawThemeBackground (ord 54, VA 0x6ce73982)
pub fn draw_theme_background(
    obj: &CRenderObj,
    dst: &mut RgbaSurfaceMut<'_>,
    part_id: i32,
    state_id: i32,
    rc: UxRect,
    clip_rect: Option<UxRect>,
) -> UxHresult {
    let opts = clip_rect.map(|rc_clip| DtbgOpts {
        dw_size: 24,
        dw_flags: DTBG_CLIPRECT,
        rc_clip,
    });
    draw_theme_background_ex(obj, dst, part_id, state_id, rc, opts.as_ref())
}

// ---------------------------------------------------------------------------
// 4. DrawThemeTextEx (DTTOPTS + Aero glow + shadows via text_render)
// ---------------------------------------------------------------------------

/// PORT-REF: uxtheme.dll:DrawThemeText (ord 59, VA 0x6ce74ea1)
/// PORT-REF: uxtheme.dll:DrawThemeTextEx (ord 70, VA 0x6ce763e6)
///
/// Renders themed text through [`crate::ported::text_render::draw_text_rgba32`],
/// supporting `DTT_TEXTCOLOR`, `DTT_GLOWSIZE` (Aero glass white glow halo),
/// `DTT_SHADOWTYPE` (`TST_SINGLE`, `TST_CONTINUOUS`), `DTT_SHADOWOFFSET`,
/// `DTT_SHADOWCOLOR`, and `DTT_CALCRECT`.
#[allow(clippy::too_many_arguments)]
pub fn draw_theme_text_ex(
    obj: &CRenderObj,
    dst: &mut RgbaSurfaceMut<'_>,
    part_id: i32,
    state_id: i32,
    text: &str,
    dw_text_flags: u32,
    p_rect: &mut UxRect,
    p_options: Option<&DttOpts>,
    style: TextStyle,
) -> UxHresult {
    if let Some(opt) = p_options {
        if opt.dw_size != 0 && !(0x38..=0x40).contains(&opt.dw_size) {
            return E_INVALIDARG;
        }
    }

    let text_w = measure_text_px(text, style);
    let text_h = (style.size_px.round() as i32 + 2).max(1);
    let dtt_flags = p_options.map_or(0, |o| o.dw_flags);

    if (dw_text_flags & DT_CALCRECT) != 0 || (dtt_flags & DTT_CALCRECT) != 0 {
        p_rect.right = p_rect.left + text_w;
        p_rect.bottom = p_rect.top + text_h;
        return S_OK;
    }

    let rc = *p_rect;
    let x = if (dw_text_flags & DT_CENTER) != 0 {
        rc.left + (rc.width() - text_w) / 2
    } else if (dw_text_flags & DT_RIGHT) != 0 {
        rc.right - text_w
    } else {
        rc.left
    };
    let y = if (dw_text_flags & DT_VCENTER) != 0 {
        rc.top + (rc.height() - text_h) / 2
    } else if (dw_text_flags & DT_BOTTOM) != 0 {
        rc.bottom - text_h
    } else {
        rc.top
    };

    // Resolve foreground text color
    let mut fg = [0u8, 0u8, 0u8, 255u8];
    if let Some(opt) = p_options {
        if (dtt_flags & DTT_TEXTCOLOR) != 0 {
            fg = colorref_to_rgba(opt.cr_text);
        } else if let Ok(c) = get_theme_color(obj, part_id, state_id, TMT_TEXTCOLOR) {
            fg = c;
        }
    } else if let Ok(c) = get_theme_color(obj, part_id, state_id, TMT_TEXTCOLOR) {
        fg = c;
    }

    // Aero glass caption white glow halo (DTT_GLOWSIZE)
    let glow_size = p_options
        .filter(|_| (dtt_flags & DTT_GLOWSIZE) != 0)
        .map_or(0, |o| o.i_glow_size);
    if glow_size > 0 && !text.is_empty() {
        let rad = glow_size.clamp(1, 20);
        let scratch_w = (text_w + rad * 2 + 4).clamp(1, 2048) as usize;
        let scratch_h = (text_h + rad * 2 + 4).clamp(1, 256) as usize;
        let mut mask = vec![0u8; scratch_w * scratch_h * 4];
        draw_text_rgba32(
            &mut mask,
            scratch_w,
            rad + 2,
            rad + 2,
            text,
            [255, 255, 255, 255],
            style,
            scratch_w as i32,
        );

        let k = (rad / 2 + 1) as usize;
        let mut tmp = vec![0u8; scratch_w * scratch_h];
        for py in 0..scratch_h {
            for px in 0..scratch_w {
                let x0 = px.saturating_sub(k);
                let x1 = (px + k).min(scratch_w - 1);
                let mut sum = 0u32;
                for sx in x0..=x1 {
                    sum += mask[(py * scratch_w + sx) * 4 + 3] as u32;
                }
                let cnt = (x1 - x0 + 1) as u32;
                tmp[py * scratch_w + px] = (sum / cnt) as u8;
            }
        }

        let origin_x = x - (rad + 2);
        let origin_y = y - (rad + 2);
        let dst_stride = dst.stride_px as usize;
        for py in 0..scratch_h {
            let dy = origin_y + py as i32;
            if dy < 0 || dy >= dst.height as i32 {
                continue;
            }
            let y0 = py.saturating_sub(k);
            let y1 = (py + k).min(scratch_h - 1);
            let cnt = (y1 - y0 + 1) as u32;
            for px in 0..scratch_w {
                let dx = origin_x + px as i32;
                if dx < 0 || dx >= dst.width as i32 {
                    continue;
                }
                let mut sum = 0u32;
                for sy in y0..=y1 {
                    sum += tmp[sy * scratch_w + px] as u32;
                }
                let avg = sum / cnt;
                let ga = ((avg * 220) / 100).min(235) as u8;
                if ga == 0 {
                    continue;
                }
                let dp = (dy as usize * dst_stride + dx as usize) * 4;
                if dp + 4 <= dst.pixels.len() {
                    blend_straight_px(&mut dst.pixels[dp..dp + 4], [255, 255, 255, ga]);
                }
            }
        }
    }

    // Text shadow (TST_SINGLE / TST_CONTINUOUS)
    let shadow_type = p_options
        .filter(|_| (dtt_flags & DTT_SHADOWTYPE) != 0)
        .map_or(TextShadowType::None, |o| o.i_text_shadow_type);
    if shadow_type != TextShadowType::None {
        let opt = p_options.expect("shadow_type requires p_options");
        let mut sh = if (dtt_flags & DTT_SHADOWCOLOR) != 0 {
            colorref_to_rgba(opt.cr_shadow)
        } else {
            [0, 0, 0, 180]
        };
        sh[3] = match shadow_type {
            TextShadowType::Continuous => 96,
            TextShadowType::Single => 180,
            TextShadowType::None => 0,
        };
        let (ox, oy) = if (dtt_flags & DTT_SHADOWOFFSET) != 0 {
            (opt.pt_shadow_offset.x, opt.pt_shadow_offset.y)
        } else {
            (1, 1)
        };
        let max_x = rc.right.min(dst.width as i32);
        match shadow_type {
            TextShadowType::Single => {
                draw_text_rgba32(
                    dst.pixels,
                    dst.stride_px as usize,
                    x + ox,
                    y + oy,
                    text,
                    sh,
                    style,
                    max_x,
                );
            }
            TextShadowType::Continuous => {
                for (dx, dy) in [(-1, 0), (1, 0), (0, -1), (0, 1)] {
                    draw_text_rgba32(
                        dst.pixels,
                        dst.stride_px as usize,
                        x + ox + dx,
                        y + oy + dy,
                        text,
                        sh,
                        style,
                        max_x,
                    );
                }
                sh[3] = 160;
                draw_text_rgba32(
                    dst.pixels,
                    dst.stride_px as usize,
                    x + ox,
                    y + oy,
                    text,
                    sh,
                    style,
                    max_x,
                );
            }
            TextShadowType::None => {}
        }
    }

    // Foreground text pass via crate::ported::text_render::draw_text_rgba32
    let max_x = rc.right.min(dst.width as i32);
    draw_text_rgba32(
        dst.pixels,
        dst.stride_px as usize,
        x,
        y,
        text,
        fg,
        style,
        max_x,
    );
    S_OK
}

// ---------------------------------------------------------------------------
// 5. GetThemeBackgroundContentRect / Extent / PartSize / Color / Metric
// ---------------------------------------------------------------------------

fn effective_content_margins(entry: &PartStateEntry) -> SizingMargins {
    if entry.bg_type == BgType::BorderFill {
        let m = entry.border_fill.content_margins;
        if m.left == 0
            && m.right == 0
            && m.top == 0
            && m.bottom == 0
            && entry.border_fill.border_size > 0
        {
            return SizingMargins::uniform(entry.border_fill.border_size);
        }
        m
    } else {
        entry.image_info.content_margins
    }
}

/// PORT-REF: uxtheme.dll:GetThemeBackgroundContentRect (ord 96, VA 0x6ce7cd2e)
/// PORT-REF: uxtheme.dll:CImageFile::GetBackgroundContentRect (VA 0x6ce7ccdf)
/// PORT-REF: uxtheme.dll:CBorderFill::GetBackgroundContentRect (VA 0x6ce98cb2)
pub fn get_theme_background_content_rect(
    obj: &CRenderObj,
    part_id: i32,
    state_id: i32,
    bounding_rect: UxRect,
) -> Result<UxRect, UxHresult> {
    let entry = obj.get_part_state(part_id, state_id).ok_or(E_FAIL)?;
    let m = effective_content_margins(entry);
    Ok(UxRect {
        left: bounding_rect.left + m.left,
        top: bounding_rect.top + m.top,
        right: bounding_rect.right - m.right,
        bottom: bounding_rect.bottom - m.bottom,
    })
}

/// PORT-REF: uxtheme.dll:GetThemeBackgroundExtent (ord 97, VA 0x6ce7f8bf)
pub fn get_theme_background_extent(
    obj: &CRenderObj,
    part_id: i32,
    state_id: i32,
    content_rect: UxRect,
) -> Result<UxRect, UxHresult> {
    let entry = obj.get_part_state(part_id, state_id).ok_or(E_FAIL)?;
    let m = effective_content_margins(entry);
    Ok(UxRect {
        left: content_rect.left - m.left,
        top: content_rect.top - m.top,
        right: content_rect.right + m.right,
        bottom: content_rect.bottom + m.bottom,
    })
}

/// PORT-REF: uxtheme.dll:GetThemePartSize (ord 110, VA 0x6ce7cdb1)
pub fn get_theme_part_size(
    obj: &CRenderObj,
    part_id: i32,
    state_id: i32,
    prc: Option<UxRect>,
    e_size: ThemeSize,
) -> Result<UxSize, UxHresult> {
    let entry = obj.get_part_state(part_id, state_id).ok_or(E_FAIL)?;
    let true_w = if entry.true_size.cx > 0 {
        entry.true_size.cx
    } else {
        entry.image_info.image.width as i32
    };
    let true_h = if entry.true_size.cy > 0 {
        entry.true_size.cy
    } else {
        entry.image_info.image.height as i32
    };

    match e_size {
        ThemeSize::Min => {
            if entry.bg_type == BgType::BorderFill {
                let b2 = (entry.border_fill.border_size * 2).max(1);
                Ok(UxSize { cx: b2, cy: b2 })
            } else {
                let m = entry.image_info.sizing_margins;
                Ok(UxSize {
                    cx: (m.left + m.right).max(1),
                    cy: (m.top + m.bottom).max(1),
                })
            }
        }
        ThemeSize::True => Ok(UxSize {
            cx: true_w,
            cy: true_h,
        }),
        ThemeSize::Draw => {
            if let Some(rc) = prc {
                Ok(UxSize {
                    cx: rc.width().max(0),
                    cy: rc.height().max(0),
                })
            } else {
                Ok(UxSize {
                    cx: true_w,
                    cy: true_h,
                })
            }
        }
    }
}

/// PORT-REF: uxtheme.dll:GetThemeColor (ord 101, VA 0x6ce7616c)
pub fn get_theme_color(
    obj: &CRenderObj,
    part_id: i32,
    state_id: i32,
    prop_id: i32,
) -> Result<[u8; 4], UxHresult> {
    let part = part_id.max(0);
    let mut cur = state_id.max(0);
    for _ in 0..8 {
        if cur < 0 {
            break;
        }
        if let Some(entry) = obj.find_exact(part, cur) {
            if let Some(&(_, rgba)) = entry.colors.iter().find(|&&(id, _)| id == prop_id) {
                return Ok(rgba);
            }
        }
        cur = fallback_state(cur);
    }
    if part != 0 {
        if let Some(entry) = obj.find_exact(0, 0) {
            if let Some(&(_, rgba)) = entry.colors.iter().find(|&&(id, _)| id == prop_id) {
                return Ok(rgba);
            }
        }
    }
    Err(E_PROP_NOT_FOUND)
}

/// PORT-REF: uxtheme.dll:GetThemeMetric (ord 109, VA 0x6ce806e2)
pub fn get_theme_metric(
    obj: &CRenderObj,
    part_id: i32,
    state_id: i32,
    prop_id: i32,
) -> Result<i32, UxHresult> {
    let part = part_id.max(0);
    let mut cur = state_id.max(0);
    for _ in 0..8 {
        if cur < 0 {
            break;
        }
        if let Some(entry) = obj.find_exact(part, cur) {
            if let Some(&(_, val)) = entry.metrics.iter().find(|&&(id, _)| id == prop_id) {
                return Ok(val);
            }
        }
        cur = fallback_state(cur);
    }
    if part != 0 {
        if let Some(entry) = obj.find_exact(0, 0) {
            if let Some(&(_, val)) = entry.metrics.iter().find(|&&(id, _)| id == prop_id) {
                return Ok(val);
            }
        }
    }
    Err(E_PROP_NOT_FOUND)
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    fn make_9slice_test_image() -> RgbaImage {
        // 6x6 image with 2px margins:
        // Corners: TL=red, TR=green, BL=blue, BR=yellow
        // Edges: top=cyan, bottom=orange, left=purple, right=teal
        // Center (2x2): checkerboard white / gray so ST_TILE vs ST_STRETCH is observable
        let w = 6u32;
        let h = 6u32;
        let mut pixels = vec![0u8; (w * h * 4) as usize];
        for y in 0..h {
            for x in 0..w {
                let rgba: [u8; 4] = match (x < 2, x >= 4, y < 2, y >= 4) {
                    (true, _, true, _) => [255, 0, 0, 255],       // TL red
                    (_, true, true, _) => [0, 255, 0, 255],       // TR green
                    (true, _, _, true) => [0, 0, 255, 255],       // BL blue
                    (_, true, _, true) => [255, 255, 0, 255],     // BR yellow
                    (false, false, true, _) => [0, 255, 255, 255], // top cyan
                    (false, false, _, true) => [255, 128, 0, 255], // bottom orange
                    (true, _, false, false) => [128, 0, 128, 255], // left purple
                    (_, true, false, false) => [0, 128, 128, 255], // right teal
                    _ => {
                        if (x + y) % 2 == 0 {
                            [220, 220, 220, 255]
                        } else {
                            [80, 80, 80, 255]
                        }
                    }
                };
                let idx = ((y * w + x) * 4) as usize;
                pixels[idx..idx + 4].copy_from_slice(&rgba);
            }
        }
        RgbaImage {
            pixels,
            width: w,
            height: h,
            stride_px: w,
        }
    }

    fn px_at(buf: &[u8], stride: u32, x: u32, y: u32) -> [u8; 4] {
        let idx = ((y * stride + x) * 4) as usize;
        [buf[idx], buf[idx + 1], buf[idx + 2], buf[idx + 3]]
    }

    #[test]
    fn open_theme_data_parses_all_16_classes_and_subclasses() {
        let cases = [
            ("BUTTON", ThemeClassId::Button),
            ("edit", ThemeClassId::Edit),
            ("COMBOBOX", ThemeClassId::ComboBox),
            ("Explorer::ListView;ListView", ThemeClassId::ListView),
            ("Explorer::TreeView", ThemeClassId::TreeView),
            ("HEADER", ThemeClassId::Header),
            ("SCROLLBAR", ThemeClassId::ScrollBar),
            ("TAB", ThemeClassId::Tab),
            ("PROGRESS", ThemeClassId::Progress),
            ("TRACKBAR", ThemeClassId::TrackBar),
            ("MENU", ThemeClassId::Menu),
            ("TOOLTIP", ThemeClassId::Tooltip),
            ("TASKBAR", ThemeClassId::TaskBar),
            ("TASKBAND", ThemeClassId::TaskBand),
            ("STARTPANEL", ThemeClassId::StartPanel),
            ("UnknownClass;WINDOW", ThemeClassId::Window),
        ];
        for (input, expected) in cases {
            assert_eq!(parse_class_list(input), expected, "input={input}");
            let obj = open_theme_data(input, Vec::new()).expect("valid class");
            assert_eq!(obj.class_id, expected);
        }
        assert_eq!(parse_class_list("NONEXISTENT"), ThemeClassId::Unknown);
        assert_eq!(open_theme_data("NONEXISTENT", Vec::new()).unwrap_err(), E_FAIL);
    }

    #[test]
    fn render_obj_state_fallback_chain() {
        let mut normal = PartStateEntry::default();
        normal.part_id = 1;
        normal.state_id = STATE_NORMAL;
        normal.colors.push((TMT_TEXTCOLOR, [10, 20, 30, 255]));
        normal.metrics.push((TMT_BORDERSIZE, 2));

        let mut checked_normal = PartStateEntry::default();
        checked_normal.part_id = 1;
        checked_normal.state_id = STATE_CHECKEDNORMAL;
        checked_normal.colors.push((TMT_TEXTCOLOR, [40, 50, 60, 255]));

        let obj = open_theme_data("BUTTON", vec![normal, checked_normal]).unwrap();
        assert_eq!(obj.get_part_state(1, STATE_HOT).unwrap().state_id, STATE_NORMAL);
        assert_eq!(obj.get_part_state(1, STATE_PRESSED).unwrap().state_id, STATE_NORMAL);
        assert_eq!(obj.get_part_state(1, STATE_DISABLED).unwrap().state_id, STATE_NORMAL);
        assert_eq!(
            obj.get_part_state(1, STATE_CHECKEDHOT).unwrap().state_id,
            STATE_CHECKEDNORMAL
        );
        assert!(obj.is_theme_part_defined(1, STATE_NORMAL));
        assert!(!obj.is_theme_part_defined(1, STATE_HOT));
        assert!(obj.is_theme_part_defined(1, 0));

        assert_eq!(
            get_theme_color(&obj, 1, STATE_HOT, TMT_TEXTCOLOR),
            Ok([10, 20, 30, 255])
        );
        assert_eq!(
            get_theme_color(&obj, 1, STATE_CHECKEDPRESSED, TMT_TEXTCOLOR),
            Ok([40, 50, 60, 255])
        );
        assert_eq!(get_theme_metric(&obj, 1, STATE_PRESSED, TMT_BORDERSIZE), Ok(2));
        assert_eq!(
            get_theme_metric(&obj, 1, STATE_NORMAL, TMT_CAPTIONBARHEIGHT),
            Err(E_PROP_NOT_FOUND)
        );
    }

    #[test]
    fn nine_slice_stretch_and_tile_preserve_corners() {
        let img = make_9slice_test_image();

        // ST_STRETCH into 12x12
        let info_stretch = ImageInfo {
            image: img.clone(),
            sizing_margins: SizingMargins::uniform(2),
            sizing_type: SizingType::Stretch,
            ..ImageInfo::default()
        };
        let mut buf_s = vec![0u8; 12 * 12 * 4];
        let mut surf_s = RgbaSurfaceMut {
            pixels: &mut buf_s,
            width: 12,
            height: 12,
            stride_px: 12,
        };
        assert_eq!(
            draw_image_info(&mut surf_s, &info_stretch, UxRect::new(0, 0, 12, 12), None),
            S_OK
        );
        // Unscaled 2x2 corners
        assert_eq!(px_at(&buf_s, 12, 0, 0), [255, 0, 0, 255]);
        assert_eq!(px_at(&buf_s, 12, 11, 0), [0, 255, 0, 255]);
        assert_eq!(px_at(&buf_s, 12, 0, 11), [0, 0, 255, 255]);
        assert_eq!(px_at(&buf_s, 12, 11, 11), [255, 255, 0, 255]);
        // Stretched edges
        assert_eq!(px_at(&buf_s, 12, 6, 0), [0, 255, 255, 255]);
        assert_eq!(px_at(&buf_s, 12, 6, 11), [255, 128, 0, 255]);
        assert_eq!(px_at(&buf_s, 12, 0, 6), [128, 0, 128, 255]);
        assert_eq!(px_at(&buf_s, 12, 11, 6), [0, 128, 128, 255]);
        // In stretch mode, 2px center stretched to 8px gives 4px blocks: (2,2) and (3,2) match
        assert_eq!(px_at(&buf_s, 12, 2, 2), px_at(&buf_s, 12, 3, 2));

        // ST_TILE into 12x12
        let info_tile = ImageInfo {
            image: img,
            sizing_margins: SizingMargins::uniform(2),
            sizing_type: SizingType::Tile,
            ..ImageInfo::default()
        };
        let mut buf_t = vec![0u8; 12 * 12 * 4];
        let mut surf_t = RgbaSurfaceMut {
            pixels: &mut buf_t,
            width: 12,
            height: 12,
            stride_px: 12,
        };
        assert_eq!(
            draw_image_info(&mut surf_t, &info_tile, UxRect::new(0, 0, 12, 12), None),
            S_OK
        );
        // In tile mode, 2px checkerboard repeats every 1px across the 8x8 center
        assert_ne!(px_at(&buf_t, 12, 2, 2), px_at(&buf_t, 12, 3, 2));
        assert_eq!(px_at(&buf_t, 12, 2, 2), px_at(&buf_t, 12, 4, 2));
    }

    #[test]
    fn truesize_centering_chroma_key_and_premul_alpha() {
        // 2x2 glyph: (0,0)=magenta chroma key, (1,0)=premul 50% red [128,0,0,128],
        // (0,1)=opaque blue, (1,1)=magenta chroma key
        let img = RgbaImage {
            pixels: vec![
                255, 0, 255, 255, 128, 0, 0, 128,
                0, 0, 255, 255, 255, 0, 255, 255,
            ],
            width: 2,
            height: 2,
            stride_px: 2,
        };
        let info = ImageInfo {
            image: img,
            sizing_type: SizingType::TrueSize,
            halign: HAlign::Center,
            valign: VAlign::Center,
            transparent: true,
            transparent_rgb: CHROMA_MAGENTA_RGB,
            premultiplied_alpha: true,
            ..ImageInfo::default()
        };

        // Background filled with opaque green [0, 200, 0, 255]
        let mut buf = vec![0u8; 10 * 10 * 4];
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&[0, 200, 0, 255]);
        }
        let mut surf = RgbaSurfaceMut {
            pixels: &mut buf,
            width: 10,
            height: 10,
            stride_px: 10,
        };
        assert_eq!(
            draw_image_info(&mut surf, &info, UxRect::new(0, 0, 10, 10), None),
            S_OK
        );
        // Centered 2x2 inside 10x10 lands at (4,4)..(6,6)
        // (4,4) was magenta -> untouched green background
        assert_eq!(px_at(&buf, 10, 4, 4), [0, 200, 0, 255]);
        // (5,4) was premul [128,0,0,128] over [0,200,0,255] -> R=128, G=100
        let blended = px_at(&buf, 10, 5, 4);
        assert_eq!(blended[0], 128);
        assert!((blended[1] as i32 - 100).abs() <= 1);
        // (4,5) opaque blue
        assert_eq!(px_at(&buf, 10, 4, 5), [0, 0, 255, 255]);
    }

    #[test]
    fn dtbgopts_cliprect_omitborder_and_omitcontent() {
        let info = ImageInfo {
            image: make_9slice_test_image(),
            sizing_margins: SizingMargins::uniform(2),
            sizing_type: SizingType::Stretch,
            ..ImageInfo::default()
        };

        // OMITBORDER: corners remain empty, center is drawn
        let mut buf1 = vec![0u8; 10 * 10 * 4];
        let mut surf1 = RgbaSurfaceMut {
            pixels: &mut buf1,
            width: 10,
            height: 10,
            stride_px: 10,
        };
        let opts_ob = DtbgOpts {
            dw_size: 24,
            dw_flags: DTBG_OMITBORDER,
            rc_clip: UxRect::default(),
        };
        assert_eq!(
            draw_image_info(&mut surf1, &info, UxRect::new(0, 0, 10, 10), Some(&opts_ob)),
            S_OK
        );
        assert_eq!(px_at(&buf1, 10, 0, 0), [0, 0, 0, 0]);
        assert_ne!(px_at(&buf1, 10, 5, 5), [0, 0, 0, 0]);

        // OMITCONTENT + CLIPRECT: only top-left clipped border drawn, center empty
        let mut buf2 = vec![0u8; 10 * 10 * 4];
        let mut surf2 = RgbaSurfaceMut {
            pixels: &mut buf2,
            width: 10,
            height: 10,
            stride_px: 10,
        };
        let opts_oc = DtbgOpts {
            dw_size: 24,
            dw_flags: DTBG_OMITCONTENT | DTBG_CLIPRECT,
            rc_clip: UxRect::new(0, 0, 5, 5),
        };
        assert_eq!(
            draw_image_info(&mut surf2, &info, UxRect::new(0, 0, 10, 10), Some(&opts_oc)),
            S_OK
        );
        assert_eq!(px_at(&buf2, 10, 0, 0), [255, 0, 0, 255]);
        assert_eq!(px_at(&buf2, 10, 4, 4), [0, 0, 0, 0]);
        assert_eq!(px_at(&buf2, 10, 9, 9), [0, 0, 0, 0]);
    }

    #[test]
    fn border_fill_roundrect_ellipse_and_multistop_gradient() {
        let bf = BorderFill {
            border_type: BorderType::RoundRect,
            fill_type: FillType::VertGradient,
            border_size: 1,
            round_corner_width: 4,
            round_corner_height: 4,
            border_rgba: [20, 40, 80, 255],
            fill_rgba: [0, 0, 0, 255],
            gradient_colors: [
                [255, 0, 0, 255],
                [0, 255, 0, 255],
                [0, 0, 255, 255],
                [0, 0, 0, 255],
                [0, 0, 0, 255],
            ],
            gradient_ratios: [128, 127, 0, 0, 0],
            gradient_stop_count: 3,
            content_margins: SizingMargins::default(),
        };
        let mut buf = vec![0u8; 20 * 20 * 4];
        let mut surf = RgbaSurfaceMut {
            pixels: &mut buf,
            width: 20,
            height: 20,
            stride_px: 20,
        };
        assert_eq!(
            draw_border_fill_background(&mut surf, &bf, UxRect::new(0, 0, 20, 20), None),
            S_OK
        );
        // RoundRect clips the extreme outer corner (0,0)
        assert_eq!(px_at(&buf, 20, 0, 0), [0, 0, 0, 0]);
        // Top-middle pixel is border
        assert_eq!(px_at(&buf, 20, 10, 0), [20, 40, 80, 255]);
        // Vertical 3-stop gradient transitions Red -> Green -> Blue
        let top_fill = px_at(&buf, 20, 10, 1);
        let mid_fill = px_at(&buf, 20, 10, 10);
        let bot_fill = px_at(&buf, 20, 10, 18);
        assert!(top_fill[0] > 200 && top_fill[2] < 20);
        assert!(mid_fill[1] > 200);
        assert!(bot_fill[2] > 200 && bot_fill[0] < 20);

        // Ellipse with radial gradient
        let bf_rad = BorderFill {
            border_type: BorderType::Ellipse,
            fill_type: FillType::RadialGradient,
            border_size: 1,
            border_rgba: [255, 255, 255, 255],
            gradient_colors: [
                [255, 255, 255, 255],
                [0, 0, 0, 255],
                [0, 0, 0, 255],
                [0, 0, 0, 255],
                [0, 0, 0, 255],
            ],
            gradient_ratios: [255, 0, 0, 0, 0],
            gradient_stop_count: 2,
            ..BorderFill::default()
        };
        let mut buf_e = vec![0u8; 20 * 20 * 4];
        let mut surf_e = RgbaSurfaceMut {
            pixels: &mut buf_e,
            width: 20,
            height: 20,
            stride_px: 20,
        };
        assert_eq!(
            draw_border_fill_background(&mut surf_e, &bf_rad, UxRect::new(0, 0, 20, 20), None),
            S_OK
        );
        assert_eq!(px_at(&buf_e, 20, 0, 0), [0, 0, 0, 0]);
        assert!(px_at(&buf_e, 20, 10, 10)[0] > px_at(&buf_e, 20, 10, 2)[0]);
    }

    #[test]
    fn draw_theme_text_ex_aero_glow_and_shadow() {
        let obj = open_theme_data("WINDOW", Vec::new()).unwrap();
        let mut buf = vec![0u8; 120 * 40 * 4];
        // Fill dark Aero glass backdrop
        for px in buf.chunks_exact_mut(4) {
            px.copy_from_slice(&[20, 40, 70, 255]);
        }
        let mut surf = RgbaSurfaceMut {
            pixels: &mut buf,
            width: 120,
            height: 40,
            stride_px: 120,
        };
        let mut rc = UxRect::new(10, 10, 110, 32);
        let opts = DttOpts {
            dw_size: 0x40,
            dw_flags: DTT_TEXTCOLOR | DTT_GLOWSIZE | DTT_SHADOWTYPE | DTT_SHADOWOFFSET | DTT_SHADOWCOLOR,
            cr_text: rgb_to_colorref(0, 0, 0),
            cr_shadow: rgb_to_colorref(10, 10, 10),
            i_text_shadow_type: TextShadowType::Single,
            pt_shadow_offset: UxPoint { x: 1, y: 1 },
            i_glow_size: 8,
            ..DttOpts::default()
        };
        assert_eq!(
            draw_theme_text_ex(
                &obj,
                &mut surf,
                1,
                STATE_NORMAL,
                "Aero",
                DT_LEFT | DT_VCENTER | DT_SINGLELINE,
                &mut rc,
                Some(&opts),
                TextStyle::new(12.0, false, false, false),
            ),
            S_OK
        );

        // Verify white Aero glow halo brightened backdrop pixels around the text
        let mut glow_pixels = 0usize;
        let mut dark_glyph_pixels = 0usize;
        for px in surf.pixels.chunks_exact(4) {
            if px[0] > 60 && px[1] > 80 && px[2] > 110 {
                glow_pixels += 1;
            }
            if px[0] < 10 && px[1] < 10 && px[2] < 10 {
                dark_glyph_pixels += 1;
            }
        }
        assert!(glow_pixels > 20, "expected white Aero glow halo, got {glow_pixels}");
        assert!(dark_glyph_pixels > 10, "expected black caption glyphs, got {dark_glyph_pixels}");

        // Verify DTT_CALCRECT computes positive bounds
        let mut calc_rc = UxRect::new(5, 5, 5, 5);
        let calc_opts = DttOpts {
            dw_size: 0x40,
            dw_flags: DTT_CALCRECT,
            ..DttOpts::default()
        };
        assert_eq!(
            draw_theme_text_ex(
                &obj,
                &mut surf,
                1,
                STATE_NORMAL,
                "Aero",
                DT_SINGLELINE,
                &mut calc_rc,
                Some(&calc_opts),
                TextStyle::new(12.0, false, false, false),
            ),
            S_OK
        );
        assert!(calc_rc.width() > 0 && calc_rc.height() > 0);
    }

    #[test]
    fn content_rect_extent_and_part_size_roundtrip() {
        let mut entry = PartStateEntry::default();
        entry.part_id = 1;
        entry.state_id = STATE_NORMAL;
        entry.bg_type = BgType::ImageFile;
        entry.image_info.sizing_margins = SizingMargins::new(4, 4, 3, 5);
        entry.image_info.content_margins = SizingMargins::new(6, 7, 4, 5);
        entry.true_size = UxSize { cx: 75, cy: 23 };

        let mut bf_entry = PartStateEntry::default();
        bf_entry.part_id = 2;
        bf_entry.state_id = STATE_NORMAL;
        bf_entry.bg_type = BgType::BorderFill;
        bf_entry.border_fill.border_size = 3;

        let obj = open_theme_data("BUTTON", vec![entry, bf_entry]).unwrap();
        let bg = UxRect::new(10, 20, 110, 60);
        let content = get_theme_background_content_rect(&obj, 1, STATE_NORMAL, bg).unwrap();
        assert_eq!(content, UxRect::new(16, 24, 103, 55));
        let extent = get_theme_background_extent(&obj, 1, STATE_NORMAL, content).unwrap();
        assert_eq!(extent, bg);

        // BorderFill with zero content_margins falls back to border_size (3px all sides)
        let bf_content = get_theme_background_content_rect(&obj, 2, STATE_NORMAL, bg).unwrap();
        assert_eq!(bf_content, UxRect::new(13, 23, 107, 57));

        assert_eq!(
            get_theme_part_size(&obj, 1, STATE_NORMAL, None, ThemeSize::Min),
            Ok(UxSize { cx: 8, cy: 8 })
        );
        assert_eq!(
            get_theme_part_size(&obj, 1, STATE_NORMAL, None, ThemeSize::True),
            Ok(UxSize { cx: 75, cy: 23 })
        );
        assert_eq!(
            get_theme_part_size(&obj, 1, STATE_NORMAL, Some(bg), ThemeSize::Draw),
            Ok(UxSize { cx: 100, cy: 40 })
        );
    }
}
