//! Exact `uxtheme.dll` Win32 API surface, buffered paint engine, Aero glow
//! text renderer, and Windows 10/11 dark mode (`SetPreferredAppMode`, ordinal
//! 135) implementation.

use std::collections::{BTreeMap, HashMap};

use super::msstyles::{
    BP_CHECKBOX, BP_PUSHBUTTON, BP_RADIOBUTTON, EraPalette, Rect, Rgba32, SBP_ARROWBTN,
    SBP_THUMBBTNVERT, SizingMargins, Surface32, ThemeClass, ThemeEra, WP_CAPTION, WP_CLOSEBUTTON,
    WP_MAXBUTTON, WP_MINBUTTON, render_nine_slice, synthesize_part_sprite,
};

// ============================================================================
// Win32 Types & Constants
// ============================================================================

pub type HRESULT = i32;
pub type HWND = u64;
pub type HTHEME = u64;
pub type HPAINTBUFFER = u64;
pub type COLORREF = u32;

pub const S_OK: HRESULT = 0;
pub const S_FALSE: HRESULT = 1;
pub const E_HANDLE: HRESULT = -2147024890;
pub const E_INVALIDARG: HRESULT = -2147024809;
pub const E_PROP_ID_UNSUPPORTED: HRESULT = -2147023728;
pub const E_FAIL: HRESULT = -2147467259;

/// Win32 `MARGINS` structure (`uxtheme.h`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct MARGINS {
    pub cx_left_width: i32,
    pub cx_right_width: i32,
    pub cy_top_height: i32,
    pub cy_bottom_height: i32,
}

impl MARGINS {
    pub const fn new(left: i32, right: i32, top: i32, bottom: i32) -> Self {
        Self {
            cx_left_width: left,
            cx_right_width: right,
            cy_top_height: top,
            cy_bottom_height: bottom,
        }
    }

    pub const fn from_sizing(m: SizingMargins) -> Self {
        Self {
            cx_left_width: m.left,
            cx_right_width: m.right,
            cy_top_height: m.top,
            cy_bottom_height: m.bottom,
        }
    }
}

/// Win32 `SIZE` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SIZE {
    pub cx: i32,
    pub cy: i32,
}

/// Win32 `POINT` structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct POINT {
    pub x: i32,
    pub y: i32,
}

/// Win32 `THEMESIZE` enumeration for `GetThemePartSize`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
#[allow(non_camel_case_types)]
pub enum THEMESIZE {
    TS_MIN = 0,
    TS_TRUE = 1,
    TS_DRAW = 2,
}

// --- OpenThemeDataEx flags ---
pub const OTD_FORCE_RECT_SIZING: u32 = 0x0000_0001;
pub const OTD_NONCLIENT: u32 = 0x0000_0002;

// --- DrawThemeBackgroundEx options ---
pub const DTBG_CLIPRECT: u32 = 0x0000_0001;
pub const DTBG_DRAWSOLID: u32 = 0x0000_0002;
pub const DTBG_OMITBORDER: u32 = 0x0000_0004;
pub const DTBG_OMITCONTENT: u32 = 0x0000_0008;
pub const DTBG_COMPUTINGREGION: u32 = 0x0000_0010;
pub const DTBG_MIRRORDC: u32 = 0x0000_0020;
pub const DTBG_NOMIRROR: u32 = 0x0000_0040;

/// Win32 `DTBGOPTS` structure for `DrawThemeBackgroundEx`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DTBGOPTS {
    pub dw_size: u32,
    pub dw_flags: u32,
    pub rc_clip: Rect,
}

impl Default for DTBGOPTS {
    fn default() -> Self {
        Self {
            dw_size: 24,
            dw_flags: 0,
            rc_clip: Rect::default(),
        }
    }
}

// --- DrawThemeText / DrawThemeTextEx flags ---
pub const DT_TOP: u32 = 0x0000_0000;
pub const DT_LEFT: u32 = 0x0000_0000;
pub const DT_CENTER: u32 = 0x0000_0001;
pub const DT_RIGHT: u32 = 0x0000_0002;
pub const DT_VCENTER: u32 = 0x0000_0004;
pub const DT_BOTTOM: u32 = 0x0000_0008;
pub const DT_SINGLELINE: u32 = 0x0000_0020;
pub const DT_CALCRECT: u32 = 0x0000_0400;

pub const DTT_TEXTCOLOR: u32 = 1 << 0;
pub const DTT_BORDERCOLOR: u32 = 1 << 1;
pub const DTT_SHADOWCOLOR: u32 = 1 << 2;
pub const DTT_SHADOWTYPE: u32 = 1 << 3;
pub const DTT_SHADOWOFFSET: u32 = 1 << 4;
pub const DTT_BORDERSIZE: u32 = 1 << 5;
pub const DTT_CALCRECT: u32 = 1 << 9;
pub const DTT_APPLYOVERLAY: u32 = 1 << 10;
pub const DTT_GLOWSIZE: u32 = 1 << 11;
pub const DTT_COMPOSITED: u32 = 1 << 13;

/// Win32 `DTTOPTS` structure for `DrawThemeTextEx`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DTTOPTS {
    pub dw_size: u32,
    pub dw_flags: u32,
    pub cr_text: COLORREF,
    pub cr_border: COLORREF,
    pub cr_shadow: COLORREF,
    pub i_text_shadow_type: i32,
    pub pt_shadow_offset: POINT,
    pub i_border_size: i32,
    pub i_font_prop_id: i32,
    pub i_color_prop_id: i32,
    pub i_state_id: i32,
    pub f_apply_overlay: bool,
    pub i_glow_size: i32,
    pub f_composited: bool,
}

impl Default for DTTOPTS {
    fn default() -> Self {
        Self {
            dw_size: 72,
            dw_flags: 0,
            cr_text: 0,
            cr_border: 0,
            cr_shadow: 0,
            i_text_shadow_type: 0,
            pt_shadow_offset: POINT::default(),
            i_border_size: 0,
            i_font_prop_id: 0,
            i_color_prop_id: 0,
            i_state_id: 0,
            f_apply_overlay: false,
            i_glow_size: 0,
            f_composited: false,
        }
    }
}

// --- App properties & dialog texture flags ---
pub const STAP_ALLOW_NONCLIENT: u32 = 1 << 0;
pub const STAP_ALLOW_CONTROLS: u32 = 1 << 1;
pub const STAP_ALLOW_WEBCONTENT: u32 = 1 << 2;

pub const ETDT_DISABLE: u32 = 0x0000_0001;
pub const ETDT_ENABLE: u32 = 0x0000_0002;
pub const ETDT_USETABTEXTURE: u32 = 0x0000_0004;
pub const ETDT_ENABLETAB: u32 = ETDT_ENABLE | ETDT_USETABTEXTURE;
pub const ETDT_USEAEROWIZARDTABTEXTURE: u32 = 0x0000_0008;
pub const ETDT_ENABLEAEROWIZARDTAB: u32 = ETDT_ENABLE | ETDT_USEAEROWIZARDTABTEXTURE;

/// Windows 10 1903+ / Windows 11 `uxtheme.dll` ordinal 135 `PreferredAppMode`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(i32)]
pub enum PreferredAppMode {
    #[default]
    Default = 0,
    AllowDark = 1,
    ForceDark = 2,
    ForceLight = 3,
    Max = 4,
}

// --- Buffered paint types ---
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
#[repr(i32)]
#[allow(non_camel_case_types)]
pub enum BP_BUFFERFORMAT {
    BPBF_COMPATIBLEBITMAP = 0,
    BPBF_DIB = 1,
    #[default]
    BPBF_TOPDOWNDIB = 2,
    BPBF_TOPDOWNMONODIB = 3,
}

pub const BPPF_ERASE: u32 = 0x0000_0001;
pub const BPPF_NOCLIP: u32 = 0x0000_0002;
pub const BPPF_NONCLIENT: u32 = 0x0000_0004;

/// Win32 `BP_PAINTPARAMS` structure for `BeginBufferedPaint`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[allow(non_camel_case_types)]
pub struct BP_PAINTPARAMS {
    pub cb_size: u32,
    pub dw_flags: u32,
    pub prc_exclude: Option<Rect>,
    pub source_constant_alpha: u8,
}

impl Default for BP_PAINTPARAMS {
    fn default() -> Self {
        Self {
            cb_size: 24,
            dw_flags: 0,
            prc_exclude: None,
            source_constant_alpha: 255,
        }
    }
}

// --- Theme property IDs (TMT_*) ---
pub const TMT_WIDTH: i32 = 2416;
pub const TMT_HEIGHT: i32 = 2417;
pub const TMT_BORDERSIZE: i32 = 2403;
pub const TMT_ROUNDCORNERWIDTH: i32 = 2404;
pub const TMT_ROUNDCORNERHEIGHT: i32 = 2405;
pub const TMT_ALPHALEVEL: i32 = 2402;
pub const TMT_GLOWINTENSITY: i32 = 2429;
pub const TMT_TRANSPARENT: i32 = 2201;
pub const TMT_BORDERONLY: i32 = 2203;
pub const TMT_SIZINGMARGINS: i32 = 3601;
pub const TMT_CONTENTMARGINS: i32 = 3602;
pub const TMT_CAPTIONMARGINS: i32 = 3603;
pub const TMT_BORDERCOLOR: i32 = 3801;
pub const TMT_FILLCOLOR: i32 = 3802;
pub const TMT_TEXTCOLOR: i32 = 3803;
pub const TMT_EDGELIGHTCOLOR: i32 = 3804;
pub const TMT_EDGEHIGHLIGHTCOLOR: i32 = 3805;
pub const TMT_EDGESHADOWCOLOR: i32 = 3806;
pub const TMT_EDGEDKSHADOWCOLOR: i32 = 3807;
pub const TMT_GLOWCOLOR: i32 = 3816;
pub const TMT_SCROLLBARWIDTH: i32 = 1202;
pub const TMT_SCROLLBARHEIGHT: i32 = 1203;
pub const TMT_CAPTIONBARHEIGHT: i32 = 1205;
pub const TMT_SMCAPTIONBARHEIGHT: i32 = 1207;
pub const TMT_MENUBARHEIGHT: i32 = 1209;
pub const TMT_PADDEDBORDERWIDTH: i32 = 1210;

// --- System color indices (COLOR_*) ---
pub const COLOR_SCROLLBAR: i32 = 0;
pub const COLOR_BACKGROUND: i32 = 1;
pub const COLOR_ACTIVECAPTION: i32 = 2;
pub const COLOR_INACTIVECAPTION: i32 = 3;
pub const COLOR_MENU: i32 = 4;
pub const COLOR_WINDOW: i32 = 5;
pub const COLOR_WINDOWFRAME: i32 = 6;
pub const COLOR_MENUTEXT: i32 = 7;
pub const COLOR_WINDOWTEXT: i32 = 8;
pub const COLOR_CAPTIONTEXT: i32 = 9;
pub const COLOR_HIGHLIGHT: i32 = 13;
pub const COLOR_HIGHLIGHTTEXT: i32 = 14;
pub const COLOR_BTNFACE: i32 = 15;
pub const COLOR_BTNSHADOW: i32 = 16;
pub const COLOR_GRAYTEXT: i32 = 17;
pub const COLOR_BTNTEXT: i32 = 18;
pub const COLOR_INACTIVECAPTIONTEXT: i32 = 19;
pub const COLOR_BTNHIGHLIGHT: i32 = 20;

// --- System size indices (SM_*) ---
pub const SM_CXVSCROLL: i32 = 2;
pub const SM_CYHSCROLL: i32 = 3;
pub const SM_CYCAPTION: i32 = 4;
pub const SM_CXBORDER: i32 = 5;
pub const SM_CYBORDER: i32 = 6;
pub const SM_CYMENU: i32 = 15;
pub const SM_CXSIZE: i32 = 30;
pub const SM_CYSIZE: i32 = 31;
pub const SM_CXSIZEFRAME: i32 = 32;
pub const SM_CYSIZEFRAME: i32 = 33;
pub const SM_CYSMCAPTION: i32 = 51;
pub const SM_CXPADDEDBORDER: i32 = 92;

// ============================================================================
// Runtime State
// ============================================================================

#[derive(Debug, Clone)]
pub struct WindowThemeOverride {
    pub sub_app_name: Option<String>,
    pub sub_id_list: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ThemeHandle {
    pub handle: HTHEME,
    pub hwnd: HWND,
    pub class: ThemeClass,
    pub era: ThemeEra,
    pub dpi: u32,
    pub flags: u32,
}

#[derive(Debug, Clone)]
pub struct BufferedPaintContext {
    pub handle: HPAINTBUFFER,
    pub target_rect: Rect,
    pub format: BP_BUFFERFORMAT,
    pub params: BP_PAINTPARAMS,
    pub buffer: Surface32,
}

/// Complete `uxtheme.dll` per-process runtime state.
#[derive(Debug, Clone)]
pub struct UxThemeState {
    pub era: ThemeEra,
    pub theming_enabled: bool,
    pub theme_active: bool,
    pub app_properties: u32,
    pub preferred_app_mode: PreferredAppMode,
    pub system_dark_mode: bool,
    next_theme_handle: HTHEME,
    next_paint_buffer: HPAINTBUFFER,
    pub handles: BTreeMap<HTHEME, ThemeHandle>,
    pub window_overrides: HashMap<HWND, WindowThemeOverride>,
    pub dialog_textures: HashMap<HWND, u32>,
    pub buffered_paint_init_count: u32,
    pub paint_buffers: BTreeMap<HPAINTBUFFER, BufferedPaintContext>,
}

impl UxThemeState {
    pub fn new(era: ThemeEra) -> Self {
        Self {
            era,
            theming_enabled: true,
            theme_active: true,
            app_properties: STAP_ALLOW_NONCLIENT | STAP_ALLOW_CONTROLS | STAP_ALLOW_WEBCONTENT,
            preferred_app_mode: PreferredAppMode::Default,
            system_dark_mode: era.is_dark(),
            next_theme_handle: 1,
            next_paint_buffer: 1,
            handles: BTreeMap::new(),
            window_overrides: HashMap::new(),
            dialog_textures: HashMap::new(),
            buffered_paint_init_count: 0,
            paint_buffers: BTreeMap::new(),
        }
    }

    /// Computes the effective `ThemeEra` after applying `SetPreferredAppMode`,
    /// system dark mode, and optional subclass dark-mode prefix.
    pub fn effective_era(&self, class_dark_hint: bool) -> ThemeEra {
        let want_dark = match self.preferred_app_mode {
            PreferredAppMode::ForceDark => true,
            PreferredAppMode::ForceLight => false,
            PreferredAppMode::AllowDark => self.system_dark_mode || class_dark_hint,
            PreferredAppMode::Default | PreferredAppMode::Max => {
                self.era.is_dark() || class_dark_hint
            }
        };
        if want_dark {
            match self.era {
                ThemeEra::Win10Fluent | ThemeEra::Win11MicaLight | ThemeEra::Win11MicaDark => {
                    ThemeEra::Win11MicaDark
                }
                other => other,
            }
        } else {
            match self.era {
                ThemeEra::Win11MicaDark => ThemeEra::Win11MicaLight,
                other => other,
            }
        }
    }

    /// Returns a mutable reference to an active buffered paint offscreen surface.
    pub fn buffered_paint_surface_mut(&mut self, hpb: HPAINTBUFFER) -> Option<&mut Surface32> {
        self.paint_buffers.get_mut(&hpb).map(|ctx| &mut ctx.buffer)
    }

    /// Returns an immutable reference to an active buffered paint offscreen surface.
    pub fn buffered_paint_surface(&self, hpb: HPAINTBUFFER) -> Option<&Surface32> {
        self.paint_buffers.get(&hpb).map(|ctx| &ctx.buffer)
    }

    fn scale_for_dpi(val: i32, dpi: u32) -> i32 {
        ((val as i64 * dpi as i64 + 48) / 96) as i32
    }
}

// ============================================================================
// Open / Close Theme Data
// ============================================================================

#[allow(non_snake_case)]
pub fn OpenThemeData(state: &mut UxThemeState, hwnd: HWND, psz_class_list: &str) -> HTHEME {
    OpenThemeDataEx(state, hwnd, psz_class_list, 0)
}

#[allow(non_snake_case)]
pub fn OpenThemeDataEx(
    state: &mut UxThemeState,
    hwnd: HWND,
    psz_class_list: &str,
    dw_flags: u32,
) -> HTHEME {
    open_theme_internal(state, hwnd, psz_class_list, dw_flags, 96)
}

#[allow(non_snake_case)]
pub fn OpenThemeDataForDpi(
    state: &mut UxThemeState,
    hwnd: HWND,
    psz_class_list: &str,
    dpi: u32,
) -> HTHEME {
    let clamped_dpi = if dpi == 0 { 96 } else { dpi };
    open_theme_internal(state, hwnd, psz_class_list, 0, clamped_dpi)
}

fn open_theme_internal(
    state: &mut UxThemeState,
    hwnd: HWND,
    psz_class_list: &str,
    dw_flags: u32,
    dpi: u32,
) -> HTHEME {
    if !IsAppThemed(state) {
        return 0;
    }

    let mut sub_app_dark = false;
    if let Some(ov) = state.window_overrides.get(&hwnd) {
        // SetWindowTheme(hwnd, "", "") explicitly disables visual styles on hwnd.
        if ov.sub_app_name.as_deref() == Some("") && ov.sub_id_list.as_deref() == Some("") {
            return 0;
        }
        if let Some(ref app) = ov.sub_app_name
            && app.to_ascii_lowercase().contains("darkmode")
        {
            sub_app_dark = true;
        }
    }

    let Some((class, class_dark)) = ThemeClass::parse_class_list(psz_class_list) else {
        return 0;
    };

    let era = state.effective_era(class_dark || sub_app_dark);
    let handle = state.next_theme_handle;
    state.next_theme_handle = state.next_theme_handle.saturating_add(1);
    state.handles.insert(
        handle,
        ThemeHandle {
            handle,
            hwnd,
            class,
            era,
            dpi,
            flags: dw_flags,
        },
    );
    handle
}

#[allow(non_snake_case)]
pub fn CloseThemeData(state: &mut UxThemeState, htheme: HTHEME) -> HRESULT {
    if htheme == 0 {
        return E_HANDLE;
    }
    if state.handles.remove(&htheme).is_some() {
        S_OK
    } else {
        E_HANDLE
    }
}

// ============================================================================
// Drawing APIs (Background & Text with Aero Glow)
// ============================================================================

#[allow(non_snake_case)]
pub fn DrawThemeBackground(
    state: &UxThemeState,
    htheme: HTHEME,
    dst: &mut Surface32,
    i_part_id: i32,
    i_state_id: i32,
    p_rect: Rect,
    p_clip_rect: Option<Rect>,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    if p_rect.is_empty() {
        return S_OK;
    }
    let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
    render_nine_slice(dst, &sprite, p_rect, p_clip_rect);
    S_OK
}

#[allow(non_snake_case)]
pub fn DrawThemeBackgroundEx(
    state: &UxThemeState,
    htheme: HTHEME,
    dst: &mut Surface32,
    i_part_id: i32,
    i_state_id: i32,
    p_rect: Rect,
    p_options: Option<&DTBGOPTS>,
) -> HRESULT {
    let clip = p_options.and_then(|opts| {
        if (opts.dw_flags & DTBG_CLIPRECT) != 0 {
            Some(opts.rc_clip)
        } else {
            None
        }
    });
    DrawThemeBackground(state, htheme, dst, i_part_id, i_state_id, p_rect, clip)
}

#[allow(non_snake_case)]
pub fn DrawThemeText(
    state: &UxThemeState,
    htheme: HTHEME,
    dst: &mut Surface32,
    i_part_id: i32,
    i_state_id: i32,
    psz_text: &str,
    dw_text_flags: u32,
    _dw_text_flags2: u32,
    mut p_rect: Rect,
) -> HRESULT {
    DrawThemeTextEx(
        state,
        htheme,
        dst,
        i_part_id,
        i_state_id,
        psz_text,
        dw_text_flags,
        &mut p_rect,
        None,
    )
}

#[allow(non_snake_case)]
pub fn DrawThemeTextEx(
    state: &UxThemeState,
    htheme: HTHEME,
    dst: &mut Surface32,
    i_part_id: i32,
    i_state_id: i32,
    psz_text: &str,
    dw_text_flags: u32,
    p_rect: &mut Rect,
    p_options: Option<&DTTOPTS>,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let pal = EraPalette::for_era(th.era);

    let style = crate::ported::text_render::TextStyle::regular(11.0);
    let (text_w, text_h) = if crate::ported::text_render::has_host_text_renderer() {
        (
            crate::ported::text_render::measure_text_px(psz_text, style).max(0),
            12,
        )
    } else {
        let char_count = psz_text.chars().count() as i32;
        let w = if char_count > 0 {
            char_count * 6 - 1
        } else {
            0
        };
        (w, 7)
    };

    let calc_only = (dw_text_flags & DT_CALCRECT) != 0
        || p_options
            .map(|o| (o.dw_flags & DTT_CALCRECT) != 0)
            .unwrap_or(false);
    if calc_only {
        p_rect.right = p_rect.left + text_w;
        p_rect.bottom = p_rect.top + text_h;
        return S_OK;
    }

    let text_color = if let Some(opts) = p_options
        && (opts.dw_flags & DTT_TEXTCOLOR) != 0
    {
        Rgba32::from_colorref(opts.cr_text)
    } else if th.class == ThemeClass::Window && i_part_id == WP_CAPTION {
        if i_state_id == 2 {
            pal.caption_text_inactive
        } else {
            pal.caption_text_active
        }
    } else {
        pal.text_normal
    };

    let glow_size = if let Some(opts) = p_options
        && (opts.dw_flags & DTT_GLOWSIZE) != 0
    {
        opts.i_glow_size.clamp(0, 24)
    } else if th.era.is_aero_glass() && th.class == ThemeClass::Window && i_part_id == WP_CAPTION {
        pal.glow_size
    } else {
        0
    };

    let start_x = if (dw_text_flags & DT_CENTER) != 0 {
        p_rect.left + (p_rect.width() - text_w) / 2
    } else if (dw_text_flags & DT_RIGHT) != 0 {
        p_rect.right - text_w
    } else {
        p_rect.left
    };

    let start_y = if (dw_text_flags & DT_VCENTER) != 0 {
        p_rect.top + (p_rect.height() - text_h) / 2
    } else if (dw_text_flags & DT_BOTTOM) != 0 {
        p_rect.bottom - text_h
    } else {
        p_rect.top
    };

    // Pass 1: Aero titlebar white halo glow (DTT_GLOWSIZE).
    if glow_size > 0 && text_w > 0 {
        let clip = p_rect.inflate(SizingMargins::uniform(glow_size)).intersect(dst.bounds());
        let mask_w = (text_w + glow_size * 2).max(1) as usize;
        let mask_h = (text_h + glow_size * 2).max(1) as usize;
        let mut mask = vec![0u8; mask_w * mask_h];

        let mut mask_rgba = vec![0u8; mask_w * mask_h * 4];
        crate::ported::text_render::draw_text_rgba32(
            &mut mask_rgba,
            mask_w,
            glow_size,
            glow_size,
            psz_text,
            [255, 255, 255, 255],
            style,
            mask_w as i32,
        );
        for (dst_slot, px) in mask.iter_mut().zip(mask_rgba.chunks_exact(4)) {
            *dst_slot = px[3];
        }

        let r = glow_size;
        let r_f = (r as f32).max(1.0);
        for my in 0..mask_h as i32 {
            let dy_screen = start_y - r + my;
            if dy_screen < clip.top || dy_screen >= clip.bottom {
                continue;
            }
            for mx in 0..mask_w as i32 {
                let dx_screen = start_x - r + mx;
                if dx_screen < clip.left || dx_screen >= clip.right {
                    continue;
                }
                let mut best_dist_sq = i32::MAX;
                let y0 = (my - r).max(0);
                let y1 = (my + r).min(mask_h as i32 - 1);
                let x0 = (mx - r).max(0);
                let x1 = (mx + r).min(mask_w as i32 - 1);
                for sy in y0..=y1 {
                    let row_off = sy as usize * mask_w;
                    let ddy = sy - my;
                    let ddy2 = ddy * ddy;
                    for sx in x0..=x1 {
                        if mask[row_off + sx as usize] != 0 {
                            let ddx = sx - mx;
                            let d2 = ddx * ddx + ddy2;
                            if d2 < best_dist_sq {
                                best_dist_sq = d2;
                            }
                        }
                    }
                }
                if best_dist_sq <= r * r {
                    let dist = (best_dist_sq as f32).sqrt();
                    let falloff = (1.0 - dist / (r_f + 0.5)).clamp(0.0, 1.0);
                    let alpha = (falloff * falloff * 235.0) as u8;
                    if alpha > 0 {
                        dst.blend_pixel(dx_screen, dy_screen, Rgba32::rgba(255, 255, 255, alpha));
                    }
                }
            }
        }
    }

    // Pass 2: Foreground glyphs via host TrueType renderer (or shared fallback).
    let clip = p_rect.intersect(dst.bounds());
    if !psz_text.is_empty() && !clip.is_empty() && text_color.a > 0 {
        let band_x0 = (start_x - 2).clamp(clip.left, clip.right);
        let band_x1 = (start_x + text_w + 4).clamp(band_x0, clip.right);
        let band_y0 = (start_y - 3).clamp(clip.top, clip.bottom);
        let band_y1 = (start_y + text_h + 8).clamp(band_y0, clip.bottom);
        let local_w = (band_x1 - band_x0) as usize;
        let local_h = (band_y1 - band_y0) as usize;
        if local_w > 0 && local_h > 0 {
            let stride = dst.width as usize;
            let mut rgba_band = vec![0u8; local_w * local_h * 4];
            for ly in 0..local_h {
                let fy = (band_y0 as usize) + ly;
                let row_src = fy * stride;
                let row_dst = ly * local_w * 4;
                for lx in 0..local_w {
                    let fx = (band_x0 as usize) + lx;
                    let px = dst
                        .pixels
                        .get(row_src + fx)
                        .copied()
                        .unwrap_or(Rgba32::TRANSPARENT);
                    let off = row_dst + lx * 4;
                    rgba_band[off] = px.r;
                    rgba_band[off + 1] = px.g;
                    rgba_band[off + 2] = px.b;
                    rgba_band[off + 3] = px.a;
                }
            }

            crate::ported::text_render::draw_text_rgba32(
                &mut rgba_band,
                local_w,
                start_x - band_x0,
                start_y - band_y0,
                psz_text,
                [text_color.r, text_color.g, text_color.b, text_color.a],
                style,
                (clip.right - band_x0).max(0),
            );

            for ly in 0..local_h {
                let fy = (band_y0 as usize) + ly;
                let row_dst = fy * stride;
                let row_src = ly * local_w * 4;
                for lx in 0..local_w {
                    let fx = (band_x0 as usize) + lx;
                    if let Some(slot) = dst.pixels.get_mut(row_dst + fx) {
                        let off = row_src + lx * 4;
                        *slot = Rgba32::rgba(
                            rgba_band[off],
                            rgba_band[off + 1],
                            rgba_band[off + 2],
                            rgba_band[off + 3],
                        );
                    }
                }
            }
        }
    }

    S_OK
}

// ============================================================================
// Theme Query APIs
// ============================================================================

#[allow(non_snake_case)]
pub fn GetThemePartSize(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
    prc: Option<Rect>,
    e_size: THEMESIZE,
    psz: &mut SIZE,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let pal = EraPalette::for_era(th.era);
    let (base_w, base_h) = match (th.class, i_part_id) {
        (ThemeClass::Button, BP_CHECKBOX | BP_RADIOBUTTON) => (13, 13),
        (ThemeClass::Button, BP_PUSHBUTTON) => (75, 23),
        (ThemeClass::Window, WP_CAPTION) => (120, pal.caption_height),
        (ThemeClass::Window, WP_MINBUTTON | WP_MAXBUTTON | WP_CLOSEBUTTON) => (26, 21),
        (ThemeClass::ScrollBar, SBP_ARROWBTN) => (pal.scrollbar_width, pal.scrollbar_width),
        (ThemeClass::ScrollBar, SBP_THUMBBTNVERT) => (pal.scrollbar_width, 24),
        _ => {
            let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
            (sprite.surface.width as i32, sprite.surface.height as i32)
        }
    };

    let scaled_w = UxThemeState::scale_for_dpi(base_w, th.dpi);
    let scaled_h = UxThemeState::scale_for_dpi(base_h, th.dpi);

    *psz = match e_size {
        THEMESIZE::TS_MIN => SIZE {
            cx: (scaled_w / 2).max(4),
            cy: (scaled_h / 2).max(4),
        },
        THEMESIZE::TS_TRUE => SIZE {
            cx: scaled_w,
            cy: scaled_h,
        },
        THEMESIZE::TS_DRAW => match prc {
            Some(r) if !r.is_empty() => SIZE {
                cx: r.width(),
                cy: r.height(),
            },
            _ => SIZE {
                cx: scaled_w,
                cy: scaled_h,
            },
        },
    };
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeBackgroundContentRect(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
    p_bounding_rect: Rect,
    p_content_rect: &mut Rect,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
    *p_content_rect = p_bounding_rect.deflate(sprite.content_margins);
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeBackgroundExtent(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
    p_content_rect: Rect,
    p_extent_rect: &mut Rect,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
    *p_extent_rect = p_content_rect.inflate(sprite.content_margins);
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeColor(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
    i_prop_id: i32,
    p_color: &mut COLORREF,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let pal = EraPalette::for_era(th.era);
    let color = match i_prop_id {
        TMT_BORDERCOLOR => pal.border_normal,
        TMT_FILLCOLOR => {
            if th.class == ThemeClass::Window && i_part_id == WP_CAPTION {
                if i_state_id == 2 {
                    pal.caption_inactive_top
                } else {
                    pal.caption_active_top
                }
            } else {
                pal.control_bg_top
            }
        }
        TMT_TEXTCOLOR => {
            if th.class == ThemeClass::Window && i_part_id == WP_CAPTION {
                if i_state_id == 2 {
                    pal.caption_text_inactive
                } else {
                    pal.caption_text_active
                }
            } else {
                pal.text_normal
            }
        }
        TMT_EDGELIGHTCOLOR | TMT_EDGEHIGHLIGHTCOLOR => pal.bevel_light,
        TMT_EDGESHADOWCOLOR | TMT_EDGEDKSHADOWCOLOR => pal.bevel_shadow,
        TMT_GLOWCOLOR => pal.glow_hot,
        _ => return E_PROP_ID_UNSUPPORTED,
    };
    *p_color = color.to_colorref();
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeMargins(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
    i_prop_id: i32,
    _prc: Option<Rect>,
    p_margins: &mut MARGINS,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
    *p_margins = match i_prop_id {
        TMT_SIZINGMARGINS => MARGINS::from_sizing(sprite.margins),
        TMT_CONTENTMARGINS => MARGINS::from_sizing(sprite.content_margins),
        TMT_CAPTIONMARGINS => MARGINS::new(6, 6, 4, 2),
        _ => return E_PROP_ID_UNSUPPORTED,
    };
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeMetric(
    state: &UxThemeState,
    htheme: HTHEME,
    _i_part_id: i32,
    _i_state_id: i32,
    i_prop_id: i32,
    pi_val: &mut i32,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let pal = EraPalette::for_era(th.era);
    let raw = match i_prop_id {
        TMT_CAPTIONBARHEIGHT => pal.caption_height,
        TMT_SMCAPTIONBARHEIGHT => pal.caption_height - 6,
        TMT_SCROLLBARWIDTH | TMT_SCROLLBARHEIGHT => pal.scrollbar_width,
        TMT_MENUBARHEIGHT => 20,
        TMT_PADDEDBORDERWIDTH => pal.padded_border,
        TMT_BORDERSIZE => 1,
        _ => return E_PROP_ID_UNSUPPORTED,
    };
    *pi_val = UxThemeState::scale_for_dpi(raw, th.dpi);
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeInt(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
    i_prop_id: i32,
    pi_val: &mut i32,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let pal = EraPalette::for_era(th.era);
    *pi_val = match i_prop_id {
        TMT_BORDERSIZE => 1,
        TMT_ROUNDCORNERWIDTH | TMT_ROUNDCORNERHEIGHT => {
            if th.class == ThemeClass::Window && i_part_id == WP_CAPTION {
                th.era.window_corner_radius()
            } else {
                th.era.control_corner_radius()
            }
        }
        TMT_ALPHALEVEL => {
            if th.era.is_aero_glass() && th.class == ThemeClass::Window {
                190
            } else {
                255
            }
        }
        TMT_GLOWINTENSITY => pal.glow_size,
        TMT_WIDTH => {
            let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
            sprite.surface.width as i32
        }
        TMT_HEIGHT => {
            let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
            sprite.surface.height as i32
        }
        _ => return E_PROP_ID_UNSUPPORTED,
    };
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeBool(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
    i_prop_id: i32,
    pf_val: &mut bool,
) -> HRESULT {
    let Some(th) = state.handles.get(&htheme) else {
        return E_HANDLE;
    };
    let sprite = synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id);
    *pf_val = match i_prop_id {
        TMT_TRANSPARENT => sprite.partially_transparent,
        TMT_BORDERONLY => th.class == ThemeClass::Button && i_part_id == 4,
        _ => return E_PROP_ID_UNSUPPORTED,
    };
    S_OK
}

#[allow(non_snake_case)]
pub fn GetThemeSysColor(state: &UxThemeState, htheme: HTHEME, i_color_id: i32) -> COLORREF {
    let era = state
        .handles
        .get(&htheme)
        .map(|h| h.era)
        .unwrap_or_else(|| state.effective_era(false));
    let pal = EraPalette::for_era(era);
    let col = match i_color_id {
        COLOR_SCROLLBAR => pal.scrollbar_track,
        COLOR_BACKGROUND => pal.window_bg,
        COLOR_ACTIVECAPTION => pal.caption_active_top,
        COLOR_INACTIVECAPTION => pal.caption_inactive_top,
        COLOR_MENU => pal.window_bg,
        COLOR_WINDOW => pal.edit_bg,
        COLOR_WINDOWFRAME => pal.border_normal,
        COLOR_MENUTEXT | COLOR_WINDOWTEXT | COLOR_BTNTEXT => pal.text_normal,
        COLOR_CAPTIONTEXT => pal.caption_text_active,
        COLOR_INACTIVECAPTIONTEXT => pal.caption_text_inactive,
        COLOR_HIGHLIGHT => pal.accent,
        COLOR_HIGHLIGHTTEXT => Rgba32::WHITE,
        COLOR_BTNFACE => pal.control_bg_top,
        COLOR_BTNSHADOW => pal.border_normal,
        COLOR_GRAYTEXT => pal.text_disabled,
        COLOR_BTNHIGHLIGHT => pal.bevel_light,
        _ => pal.window_bg,
    };
    col.to_colorref()
}

#[allow(non_snake_case)]
pub fn GetThemeSysSize(state: &UxThemeState, htheme: HTHEME, i_size_id: i32) -> i32 {
    let (era, dpi) = state
        .handles
        .get(&htheme)
        .map(|h| (h.era, h.dpi))
        .unwrap_or((state.effective_era(false), 96));
    let pal = EraPalette::for_era(era);
    let raw = match i_size_id {
        SM_CXVSCROLL | SM_CYHSCROLL => pal.scrollbar_width,
        SM_CYCAPTION => pal.caption_height,
        SM_CYSMCAPTION => pal.caption_height - 6,
        SM_CXBORDER | SM_CYBORDER => 1,
        SM_CYMENU => 20,
        SM_CXSIZE => 26,
        SM_CYSIZE => 21,
        SM_CXSIZEFRAME | SM_CYSIZEFRAME => 4 + pal.padded_border,
        SM_CXPADDEDBORDER => pal.padded_border,
        _ => 0,
    };
    UxThemeState::scale_for_dpi(raw, dpi)
}

#[allow(non_snake_case)]
pub fn IsThemePartDefined(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
) -> bool {
    let Some(th) = state.handles.get(&htheme) else {
        return false;
    };
    th.class.is_part_defined(i_part_id, i_state_id)
}

#[allow(non_snake_case)]
pub fn IsThemeBackgroundPartiallyTransparent(
    state: &UxThemeState,
    htheme: HTHEME,
    i_part_id: i32,
    i_state_id: i32,
) -> bool {
    let Some(th) = state.handles.get(&htheme) else {
        return false;
    };
    synthesize_part_sprite(th.era, th.class, i_part_id, i_state_id).partially_transparent
}

// ============================================================================
// Application & Window Theming Control + Dark Mode Ordinal 135
// ============================================================================

#[allow(non_snake_case)]
pub fn IsAppThemed(state: &UxThemeState) -> bool {
    state.theming_enabled
        && state.theme_active
        && (state.app_properties & (STAP_ALLOW_NONCLIENT | STAP_ALLOW_CONTROLS)) != 0
}

#[allow(non_snake_case)]
pub fn IsThemeActive(state: &UxThemeState) -> bool {
    state.theming_enabled && state.theme_active
}

#[allow(non_snake_case)]
pub fn EnableTheming(state: &mut UxThemeState, f_enable: bool) -> HRESULT {
    state.theming_enabled = f_enable;
    S_OK
}

#[allow(non_snake_case)]
pub fn SetWindowTheme(
    state: &mut UxThemeState,
    hwnd: HWND,
    psz_sub_app_name: Option<&str>,
    psz_sub_id_list: Option<&str>,
) -> HRESULT {
    if psz_sub_app_name.is_none() && psz_sub_id_list.is_none() {
        state.window_overrides.remove(&hwnd);
    } else {
        state.window_overrides.insert(
            hwnd,
            WindowThemeOverride {
                sub_app_name: psz_sub_app_name.map(str::to_owned),
                sub_id_list: psz_sub_id_list.map(str::to_owned),
            },
        );
    }
    S_OK
}

#[allow(non_snake_case)]
pub fn SetThemeAppProperties(state: &mut UxThemeState, dw_flags: u32) {
    state.app_properties = dw_flags;
}

#[allow(non_snake_case)]
pub fn GetThemeAppProperties(state: &UxThemeState) -> u32 {
    state.app_properties
}

#[allow(non_snake_case)]
pub fn EnableThemeDialogTexture(state: &mut UxThemeState, hwnd: HWND, dw_flags: u32) -> HRESULT {
    if dw_flags == 0 {
        return E_INVALIDARG;
    }
    state.dialog_textures.insert(hwnd, dw_flags);
    S_OK
}

/// `uxtheme.dll` ordinal 135 (Windows 10 1903+ and Windows 11): sets the
/// process dark-mode preference and returns the previous `PreferredAppMode`.
#[allow(non_snake_case)]
pub fn SetPreferredAppMode(
    state: &mut UxThemeState,
    app_mode: PreferredAppMode,
) -> PreferredAppMode {
    let prev = state.preferred_app_mode;
    state.preferred_app_mode = app_mode;
    prev
}

// ============================================================================
// Buffered Paint API (used 36x by Win10/11 explorer.exe)
// ============================================================================

#[allow(non_snake_case)]
pub fn BufferedPaintInit(state: &mut UxThemeState) -> HRESULT {
    state.buffered_paint_init_count = state.buffered_paint_init_count.saturating_add(1);
    S_OK
}

#[allow(non_snake_case)]
pub fn BufferedPaintUnInit(state: &mut UxThemeState) -> HRESULT {
    if state.buffered_paint_init_count == 0 {
        return E_FAIL;
    }
    state.buffered_paint_init_count -= 1;
    S_OK
}

#[allow(non_snake_case)]
pub fn BeginBufferedPaint(
    state: &mut UxThemeState,
    target_surface: &Surface32,
    prc_target: Rect,
    dw_format: BP_BUFFERFORMAT,
    p_paint_params: Option<&BP_PAINTPARAMS>,
) -> Option<HPAINTBUFFER> {
    if prc_target.is_empty() {
        return None;
    }
    let w = prc_target.width() as u32;
    let h = prc_target.height() as u32;
    let params = p_paint_params.copied().unwrap_or_default();

    let mut buffer = Surface32::new(w, h, Rgba32::TRANSPARENT);
    if (params.dw_flags & BPPF_ERASE) == 0 {
        // Copy existing pixels from target_surface into the offscreen buffer.
        for y in 0..h as i32 {
            for x in 0..w as i32 {
                if let Some(px) = target_surface.get_pixel(prc_target.left + x, prc_target.top + y) {
                    buffer.set_pixel(x, y, px);
                }
            }
        }
    }

    let handle = state.next_paint_buffer;
    state.next_paint_buffer = state.next_paint_buffer.saturating_add(1);
    state.paint_buffers.insert(
        handle,
        BufferedPaintContext {
            handle,
            target_rect: prc_target,
            format: dw_format,
            params,
            buffer,
        },
    );
    Some(handle)
}

#[allow(non_snake_case)]
pub fn EndBufferedPaint(
    state: &mut UxThemeState,
    h_buffered_paint: HPAINTBUFFER,
    target_surface: &mut Surface32,
    f_update_target: bool,
) -> HRESULT {
    let Some(ctx) = state.paint_buffers.remove(&h_buffered_paint) else {
        return E_HANDLE;
    };
    if !f_update_target {
        return S_OK;
    }

    let sca = ctx.params.source_constant_alpha as u32;
    let exclude = ctx.params.prc_exclude;
    for y in 0..ctx.buffer.height as i32 {
        let ty = ctx.target_rect.top + y;
        for x in 0..ctx.buffer.width as i32 {
            let tx = ctx.target_rect.left + x;
            if let Some(ex) = exclude
                && ex.contains(tx, ty)
            {
                continue;
            }
            if let Some(mut px) = ctx.buffer.get_pixel(x, y) {
                if sca < 255 {
                    px.a = ((px.a as u32 * sca + 127) / 255) as u8;
                }
                if ctx.format == BP_BUFFERFORMAT::BPBF_TOPDOWNDIB
                    || ctx.format == BP_BUFFERFORMAT::BPBF_DIB
                {
                    target_surface.blend_pixel(tx, ty, px);
                } else {
                    target_surface.set_pixel(tx, ty, px);
                }
            }
        }
    }
    S_OK
}

#[allow(non_snake_case)]
pub fn BufferedPaintSetAlpha(
    state: &mut UxThemeState,
    h_buffered_paint: HPAINTBUFFER,
    prc: Option<Rect>,
    alpha: u8,
) -> HRESULT {
    let Some(ctx) = state.paint_buffers.get_mut(&h_buffered_paint) else {
        return E_HANDLE;
    };
    let region = match prc {
        Some(r) => Rect::new(
            r.left - ctx.target_rect.left,
            r.top - ctx.target_rect.top,
            r.right - ctx.target_rect.left,
            r.bottom - ctx.target_rect.top,
        )
        .intersect(ctx.buffer.bounds()),
        None => ctx.buffer.bounds(),
    };
    for y in region.top..region.bottom {
        for x in region.left..region.right {
            if let Some(mut px) = ctx.buffer.get_pixel(x, y) {
                px.a = alpha;
                ctx.buffer.set_pixel(x, y, px);
            }
        }
    }
    S_OK
}

#[allow(non_snake_case)]
pub fn BufferedPaintClear(
    state: &mut UxThemeState,
    h_buffered_paint: HPAINTBUFFER,
    prc: Option<Rect>,
) -> HRESULT {
    let Some(ctx) = state.paint_buffers.get_mut(&h_buffered_paint) else {
        return E_HANDLE;
    };
    let region = match prc {
        Some(r) => Rect::new(
            r.left - ctx.target_rect.left,
            r.top - ctx.target_rect.top,
            r.right - ctx.target_rect.left,
            r.bottom - ctx.target_rect.top,
        )
        .intersect(ctx.buffer.bounds()),
        None => ctx.buffer.bounds(),
    };
    for y in region.top..region.bottom {
        for x in region.left..region.right {
            ctx.buffer.set_pixel(x, y, Rgba32::TRANSPARENT);
        }
    }
    S_OK
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static MOCK_DRAW_CALLS: AtomicUsize = AtomicUsize::new(0);
    static MOCK_MEASURE_CALLS: AtomicUsize = AtomicUsize::new(0);

    fn mock_draw(
        buf: &mut [u8],
        stride_px: usize,
        x: i32,
        y: i32,
        text: &str,
        rgba: [u8; 4],
        _style: crate::ported::text_render::TextStyle,
        max_x: i32,
    ) {
        MOCK_DRAW_CALLS.fetch_add(1, Ordering::SeqCst);
        let h = (buf.len() / (stride_px * 4)) as i32;
        let span = (text.chars().count() as i32 * 8).min((max_x - x).max(0));
        for dx in 0..span {
            let px = x + dx;
            let py = y + 3;
            if px >= 0 && px < stride_px as i32 && py >= 0 && py < h {
                let off = ((py as usize) * stride_px + (px as usize)) * 4;
                buf[off..off + 4].copy_from_slice(&rgba);
            }
        }
    }

    fn mock_measure(text: &str, _style: crate::ported::text_render::TextStyle) -> i32 {
        MOCK_MEASURE_CALLS.fetch_add(1, Ordering::SeqCst);
        (text.chars().count() as i32) * 8
    }

    #[test]
    fn draw_theme_text_ex_invokes_host_truetype_renderer_for_glow_and_foreground() {
        MOCK_DRAW_CALLS.store(0, Ordering::SeqCst);
        MOCK_MEASURE_CALLS.store(0, Ordering::SeqCst);

        let _guard =
            crate::ported::text_render::install_host_text_renderer(mock_draw, mock_measure);

        let mut state = UxThemeState::new(ThemeEra::Win7Aero);
        let h_win = OpenThemeData(&mut state, 0x500, "WINDOW");
        assert_ne!(h_win, 0);

        let mut calc_rect = Rect::from_xywh(10, 8, 0, 0);
        assert_eq!(
            DrawThemeTextEx(
                &state,
                h_win,
                &mut Surface32::new(160, 40, Rgba32::BLACK),
                WP_CAPTION,
                1,
                "AERO",
                DT_SINGLELINE | DT_CALCRECT,
                &mut calc_rect,
                None,
            ),
            S_OK
        );
        assert_eq!(calc_rect.width(), 32);

        let mut surface = Surface32::new(160, 40, Rgba32::rgb(20, 40, 70));
        let mut draw_rect = Rect::from_xywh(10, 8, 120, 20);
        let opts = DTTOPTS {
            dw_flags: DTT_TEXTCOLOR | DTT_GLOWSIZE | DTT_COMPOSITED,
            cr_text: Rgba32::rgb(12, 14, 16).to_colorref(),
            i_glow_size: 4,
            f_composited: true,
            ..Default::default()
        };
        assert_eq!(
            DrawThemeTextEx(
                &state,
                h_win,
                &mut surface,
                WP_CAPTION,
                1,
                "AERO",
                DT_SINGLELINE | DT_VCENTER,
                &mut draw_rect,
                Some(&opts),
            ),
            S_OK
        );

        assert!(
            MOCK_MEASURE_CALLS.load(Ordering::SeqCst) >= 2,
            "expected host measure callback for DT_CALCRECT and render"
        );
        assert_eq!(
            MOCK_DRAW_CALLS.load(Ordering::SeqCst),
            2,
            "expected host draw callback for both glow mask and foreground text"
        );
        assert_eq!(surface.get_pixel(12, 15), Some(Rgba32::rgb(12, 14, 16)));
    }
}
