//! Layout, hit-testing, draw-call emission, and software RGBA32 renderer
//! for per-edition Windows Help and Support (`hh.exe`, `HelpCtr.exe`, `HelpPane.exe`).
//!
//! PORT-REF: helpctr.exe:shell/core/shared.css:.sys-header-bgcolor
//! PORT-REF: helpctr.exe:content/systempages/panels/navbar.xml:TOOLBAR
//! PORT-REF: helpctr.exe:content/systempages/panels/navbar.htm:idSrcButton
//! PORT-REF: hh.exe:hhctrl/frame.cpp:CHHWinType::OnPaint
//! PORT-REF: helppane.exe:pane/layout.cpp:CHelpPaneView::Paint

use super::topics::{
    filter_index_entries, find_category, find_topic, topics_in_category, HELP_CATEGORIES,
    XP_ASSISTANCE_TASKS, XP_PICK_A_TASK_ITEMS,
};
use super::{
    ClassicNavTab, HelpChromeStyle, HelpEdition, HelpSupportState, ModernViewMode, Rect, Rgba,
    XpViewMode,
};

/// Horizontal text alignment for draw calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// Platform-independent 2D draw call emitted by Help and Support.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DrawCall {
    FillRect {
        rect: Rect,
        color: Rgba,
    },
    VerticalGradient {
        rect: Rect,
        top: Rgba,
        bottom: Rgba,
    },
    HorizontalGradient {
        rect: Rect,
        left: Rgba,
        right: Rgba,
    },
    StrokeRect {
        rect: Rect,
        color: Rgba,
        thickness: i32,
    },
    Line {
        x0: i32,
        y0: i32,
        x1: i32,
        y1: i32,
        color: Rgba,
    },
    Text {
        rect: Rect,
        text: String,
        color: Rgba,
        font_size: u16,
        bold: bool,
        underline: bool,
        align: TextAlign,
    },
}

/// Interactive hit target inside the Help and Support client area.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HitTarget {
    ToolbarBack,
    ToolbarForward,
    ToolbarHome,
    ToolbarHideShow,
    ToolbarOptions,
    ToolbarBrowse,
    XpNavIndex,
    XpNavFavorites,
    XpNavHistory,
    XpNavSupport,
    ClassicTab(ClassicNavTab),
    SearchInput,
    SearchSubmit,
    CategoryToggle(&'static str),
    CategoryOpen(&'static str),
    TopicLink(&'static str),
    FavoriteToggle(&'static str),
    HistoryEntry(usize),
    OptionFontStep(i8),
}

/// A clickable region paired with its semantic target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HitRegion {
    pub rect: Rect,
    pub target: HitTarget,
}

/// Computed layout containing draw calls and hit regions for a single frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HelpLayout {
    pub width: i32,
    pub height: i32,
    pub draw_calls: Vec<DrawCall>,
    pub hit_regions: Vec<HitRegion>,
}

impl HelpLayout {
    /// Return the topmost hit target containing `(x, y)`.
    pub fn hit_test(&self, x: i32, y: i32) -> Option<HitTarget> {
        self.hit_regions
            .iter()
            .rev()
            .find(|region| region.rect.contains_point(x, y))
            .map(|region| region.target.clone())
    }
}

/// Shared colors.
pub const COLOR_WHITE: Rgba = Rgba::from_hex(0xFFFFFF);
pub const COLOR_BLACK: Rgba = Rgba::from_hex(0x000000);
pub const COLOR_LINK_BLUE: Rgba = Rgba::from_hex(0x0000EE);
pub const COLOR_MUTED_TEXT: Rgba = Rgba::from_hex(0x555555);

/// Classic HTML Help (`hh.exe`) 3D gray chrome palette.
pub const COLOR_CLASSIC_FACE: Rgba = Rgba::from_hex(0xD4D0C8);
pub const COLOR_CLASSIC_LIGHT: Rgba = Rgba::from_hex(0xFFFFFF);
pub const COLOR_CLASSIC_SHADOW: Rgba = Rgba::from_hex(0x808080);
pub const COLOR_CLASSIC_DARK_SHADOW: Rgba = Rgba::from_hex(0x404040);
pub const COLOR_CLASSIC_SELECTION: Rgba = Rgba::from_hex(0x0A246A);
pub const COLOR_CLASSIC_HEADING: Rgba = Rgba::from_hex(0x003366);
pub const COLOR_CLASSIC_DISABLED: Rgba = Rgba::from_hex(0x808080);

/// Windows XP Help and Support Center (`HelpCtr.exe`) authentic Luna palette from `shared.css`.
pub const COLOR_XP_HEADER_BG: Rgba = Rgba::from_hex(0x003399);
pub const COLOR_XP_TOOLBAR_TOP: Rgba = Rgba::from_hex(0x2B5FD6);
pub const COLOR_XP_TOOLBAR_BOTTOM: Rgba = Rgba::from_hex(0x003399);
pub const COLOR_XP_HEADER_GRAD_LEFT: Rgba = Rgba::from_hex(0x2E52AF);
pub const COLOR_XP_HEADER_GRAD_RIGHT: Rgba = Rgba::from_hex(0xD8EAF3);
pub const COLOR_XP_HEADER_TEXT: Rgba = Rgba::from_hex(0xD6DFF5);
pub const COLOR_XP_HOMEPAGE_BG: Rgba = Rgba::from_hex(0x6487DC);
pub const COLOR_XP_LHP_TOP: Rgba = Rgba::from_hex(0x8CAAE6);
pub const COLOR_XP_LHP_BOTTOM: Rgba = Rgba::from_hex(0x6487DC);
pub const COLOR_XP_TOPPANE_LEFT: Rgba = Rgba::from_hex(0x0148B2);
pub const COLOR_XP_TOPPANE_RIGHT: Rgba = Rgba::from_hex(0x285BC5);
pub const COLOR_XP_TOPPANE_BG: Rgba = Rgba::from_hex(0xEDF2FC);
pub const COLOR_XP_TOPPANE_BORDER: Rgba = Rgba::from_hex(0x5582D2);
pub const COLOR_XP_LINK_BLUE: Rgba = Rgba::from_hex(0x215DC6);
pub const COLOR_XP_GREEN_BTN_TOP: Rgba = Rgba::from_hex(0x55C542);
pub const COLOR_XP_GREEN_BTN_BOTTOM: Rgba = Rgba::from_hex(0x2F8E24);
pub const COLOR_XP_GREEN_BORDER: Rgba = Rgba::from_hex(0x1E6316);

/// Windows 7 Aero and Windows 8.1/10/11 Fluent `HelpPane.exe` palettes.
pub const COLOR_AERO_BAR_TOP: Rgba = Rgba::from_hex(0xE8F2FC);
pub const COLOR_AERO_BAR_BOTTOM: Rgba = Rgba::from_hex(0xC7DDF6);
pub const COLOR_AERO_BORDER: Rgba = Rgba::from_hex(0x9AB6D6);
pub const COLOR_AERO_HEADING: Rgba = Rgba::from_hex(0x003399);
pub const COLOR_FLUENT_BAR_BG: Rgba = Rgba::from_hex(0xF3F3F3);
pub const COLOR_FLUENT_SURFACE: Rgba = Rgba::from_hex(0xFAFAFA);
pub const COLOR_FLUENT_BORDER: Rgba = Rgba::from_hex(0xD6D6D6);
pub const COLOR_FLUENT_ACCENT: Rgba = Rgba::from_hex(0x0067C0);
pub const COLOR_MODERN_CARD_BG: Rgba = Rgba::from_hex(0xF7FAFE);

/// Compute layout, draw calls, and clickable hit regions for the current state and viewport.
pub fn compute_layout(state: &HelpSupportState, width: i32, height: i32) -> HelpLayout {
    let w = width.max(320);
    let h = height.max(240);
    let mut calls = Vec::new();
    let mut hits = Vec::new();

    match state.edition.chrome_style() {
        HelpChromeStyle::ClassicHtmlHelp => {
            build_classic_layout(state, w, h, &mut calls, &mut hits);
        }
        HelpChromeStyle::XpHelpCenter => {
            build_xp_layout(state, w, h, &mut calls, &mut hits);
        }
        HelpChromeStyle::ModernHelpPane => {
            build_modern_layout(state, w, h, &mut calls, &mut hits);
        }
    }

    HelpLayout {
        width: w,
        height: h,
        draw_calls: calls,
        hit_regions: hits,
    }
}

/// Emit draw calls only.
pub fn emit_draw_calls(state: &HelpSupportState, width: i32, height: i32) -> Vec<DrawCall> {
    compute_layout(state, width, height).draw_calls
}

fn push_bevel_raised(calls: &mut Vec<DrawCall>, rect: Rect) {
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.y,
        x1: rect.right() - 1,
        y1: rect.y,
        color: COLOR_CLASSIC_LIGHT,
    });
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.y,
        x1: rect.x,
        y1: rect.bottom() - 1,
        color: COLOR_CLASSIC_LIGHT,
    });
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.bottom() - 1,
        x1: rect.right() - 1,
        y1: rect.bottom() - 1,
        color: COLOR_CLASSIC_DARK_SHADOW,
    });
    calls.push(DrawCall::Line {
        x0: rect.right() - 1,
        y0: rect.y,
        x1: rect.right() - 1,
        y1: rect.bottom() - 1,
        color: COLOR_CLASSIC_DARK_SHADOW,
    });
}

fn push_bevel_sunken(calls: &mut Vec<DrawCall>, rect: Rect) {
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.y,
        x1: rect.right() - 1,
        y1: rect.y,
        color: COLOR_CLASSIC_SHADOW,
    });
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.y,
        x1: rect.x,
        y1: rect.bottom() - 1,
        color: COLOR_CLASSIC_SHADOW,
    });
    calls.push(DrawCall::Line {
        x0: rect.x,
        y0: rect.bottom() - 1,
        x1: rect.right() - 1,
        y1: rect.bottom() - 1,
        color: COLOR_CLASSIC_LIGHT,
    });
    calls.push(DrawCall::Line {
        x0: rect.right() - 1,
        y0: rect.y,
        x1: rect.right() - 1,
        y1: rect.bottom() - 1,
        color: COLOR_CLASSIC_LIGHT,
    });
}

fn text_style_for(font_size: u16, bold: bool) -> crate::ported::text_render::TextStyle {
    crate::ported::text_render::TextStyle::new((font_size.max(8)) as f32, bold, false, false)
}

fn effective_text_height(style: crate::ported::text_render::TextStyle) -> i32 {
    if crate::ported::text_render::has_host_text_renderer() {
        style.size_px.round().max(8.0) as i32
    } else {
        let scale = if style.size_px <= 14.0 {
            1
        } else if style.size_px <= 22.0 {
            2
        } else {
            ((style.size_px / 9.0).round() as i32).max(1)
        };
        7 * scale
    }
}

fn wrap_lines_px(text: &str, max_w: i32, font_size: u16, bold: bool) -> Vec<String> {
    let style = text_style_for(font_size, bold);
    let limit = max_w.max(48);
    let mut lines = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        if current.is_empty() {
            current.push_str(word);
        } else {
            let mut candidate = String::with_capacity(current.len() + 1 + word.len());
            candidate.push_str(&current);
            candidate.push(' ');
            candidate.push_str(word);
            if crate::ported::text_render::measure_text_px(&candidate, style) <= limit {
                current = candidate;
            } else {
                lines.push(current);
                current = word.to_string();
            }
        }
    }
    if !current.is_empty() {
        lines.push(current);
    }
    if lines.is_empty() {
        lines.push(String::new());
    }
    lines
}

fn fit_trailing_input_text(text: &str, max_w: i32, font_size: u16) -> String {
    let style = text_style_for(font_size, false);
    if text.is_empty() || crate::ported::text_render::measure_text_px(text, style) <= max_w {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let mut start = chars.len();
    let mut out = String::new();
    while start > 0 {
        start -= 1;
        let candidate: String = chars[start..].iter().collect();
        if crate::ported::text_render::measure_text_px(&candidate, style) > max_w {
            break;
        }
        out = candidate;
    }
    out
}

fn push_input_text_with_caret(
    calls: &mut Vec<DrawCall>,
    rect: Rect,
    text: &str,
    placeholder: &str,
    focused: bool,
    font_size: u16,
) {
    let inner_w = (rect.w - 4).max(8);
    let is_empty = text.is_empty();
    let visible = if is_empty {
        placeholder.to_string()
    } else {
        fit_trailing_input_text(text, inner_w, font_size)
    };
    if !visible.is_empty() {
        calls.push(DrawCall::Text {
            rect,
            text: visible.clone(),
            color: if is_empty {
                COLOR_MUTED_TEXT
            } else {
                COLOR_BLACK
            },
            font_size,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
    }
    if focused {
        let style = text_style_for(font_size, false);
        let text_w = if is_empty {
            0
        } else {
            crate::ported::text_render::measure_text_px(&visible, style)
        };
        let cx = (rect.x + text_w + 1).min(rect.right() - 2).max(rect.x);
        let line_h = effective_text_height(style);
        let top = (rect.y + ((rect.h - line_h) / 2).max(0)).max(rect.y + 1);
        let bot = (top + line_h).min(rect.bottom() - 2).max(top);
        calls.push(DrawCall::Line {
            x0: cx,
            y0: top,
            x1: cx,
            y1: bot,
            color: COLOR_BLACK,
        });
    }
}

fn render_article_pane(
    state: &HelpSupportState,
    rect: Rect,
    heading_color: Rgba,
    link_color: Rgba,
    show_fav_button: bool,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    calls.push(DrawCall::FillRect {
        rect,
        color: COLOR_WHITE,
    });

    let Some(topic) = find_topic(state.current_topic) else {
        calls.push(DrawCall::Text {
            rect: Rect::new(rect.x + 14, rect.y + 16, rect.w - 28, 18),
            text: "Topic not found.".to_string(),
            color: COLOR_BLACK,
            font_size: 12,
            bold: true,
            underline: false,
            align: TextAlign::Left,
        });
        return;
    };

    let scale_delta = state.font_scale_step.clamp(-1, 1) as i32 * 2;
    let cat_px = (10 + scale_delta).clamp(8, 12) as u16;
    let heading_px = (14 + scale_delta).clamp(12, 16) as u16;
    let body_px = (11 + scale_delta).clamp(9, 14) as u16;

    let cat_row_h = cat_px as i32 + 6;
    let heading_row_h = heading_px as i32 + 6;
    let body_row_h = body_px as i32 + 5;
    let link_row_h = body_px as i32 + 7;

    let pad = 14;
    let content_w = (rect.w - pad * 2).max(80);
    let mut y = rect.y + 12 - state.scroll_y;

    let cat_title = find_category(topic.category_id)
        .map(|c| c.title)
        .unwrap_or("Windows Help");

    if y >= rect.y && y + cat_row_h <= rect.bottom() {
        let cat_w = if show_fav_button && content_w > 160 {
            content_w - 112
        } else {
            content_w
        };
        calls.push(DrawCall::Text {
            rect: Rect::new(rect.x + pad, y, cat_w, cat_row_h),
            text: cat_title.to_string(),
            color: COLOR_MUTED_TEXT,
            font_size: cat_px,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        if show_fav_button && content_w > 160 {
            let is_fav = state.favorites.contains(&topic.id);
            let fav_rect = Rect::new(rect.right() - pad - 104, y - 1, 104, 18);
            if fav_rect.y >= rect.y && fav_rect.bottom() <= rect.bottom() {
                calls.push(DrawCall::FillRect {
                    rect: fav_rect,
                    color: COLOR_XP_TOPPANE_BG,
                });
                calls.push(DrawCall::StrokeRect {
                    rect: fav_rect,
                    color: COLOR_XP_TOPPANE_BORDER,
                    thickness: 1,
                });
                calls.push(DrawCall::Text {
                    rect: fav_rect,
                    text: if is_fav {
                        "In Favorites".to_string()
                    } else {
                        "+ Add Favorite".to_string()
                    },
                    color: COLOR_XP_LINK_BLUE,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Center,
                });
                hits.push(HitRegion {
                    rect: fav_rect,
                    target: HitTarget::FavoriteToggle(topic.id),
                });
            }
        }
    }
    y += cat_row_h + 4;

    for title_line in wrap_lines_px(topic.title, content_w, heading_px, true) {
        if y >= rect.y && y + heading_row_h <= rect.bottom() {
            calls.push(DrawCall::Text {
                rect: Rect::new(rect.x + pad, y, content_w, heading_row_h),
                text: title_line,
                color: heading_color,
                font_size: heading_px,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
        }
        y += heading_row_h + 2;
    }
    y += 2;

    if y >= rect.y && y < rect.bottom() {
        calls.push(DrawCall::Line {
            x0: rect.x + pad,
            y0: y,
            x1: rect.right() - pad,
            y1: y,
            color: COLOR_CLASSIC_FACE,
        });
    }
    y += 10;

    for line in wrap_lines_px(topic.summary, content_w, body_px, false) {
        if y >= rect.y && y + body_row_h <= rect.bottom() - 4 {
            calls.push(DrawCall::Text {
                rect: Rect::new(rect.x + pad, y, content_w, body_row_h),
                text: line,
                color: COLOR_MUTED_TEXT,
                font_size: body_px,
                bold: false,
                underline: false,
                align: TextAlign::Left,
            });
        }
        y += body_row_h;
    }
    y += 6;

    for para in topic.paragraphs {
        for line in wrap_lines_px(para, content_w, body_px, false) {
            if y >= rect.y && y + body_row_h <= rect.bottom() - 4 {
                calls.push(DrawCall::Text {
                    rect: Rect::new(rect.x + pad, y, content_w, body_row_h),
                    text: line,
                    color: COLOR_BLACK,
                    font_size: body_px,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            y += body_row_h;
        }
        y += 8;
    }

    if !topic.see_also.is_empty() {
        y += 4;
        if y >= rect.y && y + body_row_h <= rect.bottom() - 4 {
            calls.push(DrawCall::Text {
                rect: Rect::new(rect.x + pad, y, content_w, body_row_h),
                text: "Related Topics".to_string(),
                color: heading_color,
                font_size: body_px,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
        }
        y += body_row_h + 4;

        for &target_id in topic.see_also {
            if let Some(linked) = find_topic(target_id) {
                let link_rect = Rect::new(rect.x + pad + 8, y, content_w - 8, link_row_h);
                if link_rect.y >= rect.y && link_rect.bottom() <= rect.bottom() - 4 {
                    calls.push(DrawCall::Text {
                        rect: link_rect,
                        text: format!("> {}", linked.title),
                        color: link_color,
                        font_size: body_px,
                        bold: false,
                        underline: true,
                        align: TextAlign::Left,
                    });
                    hits.push(HitRegion {
                        rect: link_rect,
                        target: HitTarget::TopicLink(linked.id),
                    });
                }
                y += link_row_h + 2;
            }
        }
    }
}

fn build_classic_layout(
    state: &HelpSupportState,
    w: i32,
    h: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let toolbar_h = 34;
    let status_h = 20;

    calls.push(DrawCall::FillRect {
        rect: Rect::new(0, 0, w, h),
        color: COLOR_CLASSIC_FACE,
    });

    // Classic hh.exe toolbar: Hide | Back | Forward | Options
    let tb_rect = Rect::new(0, 0, w, toolbar_h);
    calls.push(DrawCall::FillRect {
        rect: tb_rect,
        color: COLOR_CLASSIC_FACE,
    });
    calls.push(DrawCall::Line {
        x0: 0,
        y0: toolbar_h - 1,
        x1: w - 1,
        y1: toolbar_h - 1,
        color: COLOR_CLASSIC_SHADOW,
    });

    let buttons: [(&str, i32, bool, HitTarget); 4] = [
        (
            if state.nav_pane_visible {
                "Hide"
            } else {
                "Show"
            },
            56,
            true,
            HitTarget::ToolbarHideShow,
        ),
        ("Back", 56, state.can_go_back(), HitTarget::ToolbarBack),
        (
            "Forward",
            66,
            state.can_go_forward(),
            HitTarget::ToolbarForward,
        ),
        ("Options", 66, true, HitTarget::ToolbarOptions),
    ];

    let mut bx = 6;
    let mut options_btn_x = 6;
    for (label, bw, enabled, target) in buttons {
        let btn_rect = Rect::new(bx, 4, bw, 24);
        if target == HitTarget::ToolbarOptions {
            options_btn_x = bx;
        }
        calls.push(DrawCall::FillRect {
            rect: btn_rect,
            color: COLOR_CLASSIC_FACE,
        });
        if target == HitTarget::ToolbarOptions && state.options_open {
            push_bevel_sunken(calls, btn_rect);
        } else {
            push_bevel_raised(calls, btn_rect);
        }
        calls.push(DrawCall::Text {
            rect: btn_rect,
            text: label.to_string(),
            color: if enabled {
                COLOR_BLACK
            } else {
                COLOR_CLASSIC_DISABLED
            },
            font_size: 11,
            bold: false,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect: btn_rect,
            target,
        });
        bx += bw + 4;
    }

    let body_y = toolbar_h + 2;
    let body_h = (h - body_y - status_h).max(80);
    let nav_w = if state.nav_pane_visible {
        (w / 3).clamp(185, 240)
    } else {
        0
    };

    if state.nav_pane_visible {
        let nav_rect = Rect::new(4, body_y, nav_w - 6, body_h - 2);
        let tab_h = 22;
        let tabs: [(ClassicNavTab, &str); 3] = [
            (ClassicNavTab::Contents, "Contents"),
            (ClassicNavTab::Index, "Index"),
            (ClassicNavTab::Search, "Search"),
        ];
        let tab_w = nav_rect.w / 3;
        for (idx, (tab, label)) in tabs.iter().enumerate() {
            let active = state.classic_tab == *tab;
            let tr = Rect::new(
                nav_rect.x + idx as i32 * tab_w,
                nav_rect.y + if active { 0 } else { 2 },
                tab_w - 2,
                if active { tab_h + 1 } else { tab_h - 1 },
            );
            calls.push(DrawCall::FillRect {
                rect: tr,
                color: if active {
                    COLOR_CLASSIC_LIGHT
                } else {
                    COLOR_CLASSIC_FACE
                },
            });
            push_bevel_raised(calls, tr);
            calls.push(DrawCall::Text {
                rect: tr,
                text: (*label).to_string(),
                color: COLOR_BLACK,
                font_size: 10,
                bold: active,
                underline: false,
                align: TextAlign::Center,
            });
            hits.push(HitRegion {
                rect: tr,
                target: HitTarget::ClassicTab(*tab),
            });
        }

        let pane_box = Rect::new(
            nav_rect.x,
            nav_rect.y + tab_h,
            nav_rect.w,
            (nav_rect.h - tab_h).max(40),
        );
        calls.push(DrawCall::FillRect {
            rect: pane_box,
            color: COLOR_CLASSIC_FACE,
        });
        push_bevel_raised(calls, pane_box);

        let inner = Rect::new(
            pane_box.x + 5,
            pane_box.y + 6,
            (pane_box.w - 10).max(40),
            (pane_box.h - 12).max(30),
        );

        match state.classic_tab {
            ClassicNavTab::Contents => {
                calls.push(DrawCall::FillRect {
                    rect: inner,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, inner);

                let mut ry = inner.y + 6;
                for cat in HELP_CATEGORIES {
                    if ry + 16 > inner.bottom() {
                        break;
                    }
                    let expanded = state.is_category_expanded(cat.id);
                    let row_rect = Rect::new(inner.x + 4, ry, inner.w - 8, 16);
                    let marker = if expanded { "[-]" } else { "[+]" };
                    calls.push(DrawCall::Text {
                        rect: row_rect,
                        text: format!("{} {}", marker, cat.title),
                        color: COLOR_BLACK,
                        font_size: 10,
                        bold: true,
                        underline: false,
                        align: TextAlign::Left,
                    });
                    hits.push(HitRegion {
                        rect: row_rect,
                        target: HitTarget::CategoryToggle(cat.id),
                    });
                    ry += 17;

                    if expanded {
                        for topic in topics_in_category(cat.id) {
                            if ry + 16 > inner.bottom() {
                                break;
                            }
                            let trow = Rect::new(inner.x + 14, ry, inner.w - 18, 16);
                            let selected = state.current_topic == topic.id;
                            if selected {
                                calls.push(DrawCall::FillRect {
                                    rect: trow,
                                    color: COLOR_CLASSIC_SELECTION,
                                });
                            }
                            calls.push(DrawCall::Text {
                                rect: Rect::new(trow.x + 3, trow.y, trow.w - 4, trow.h),
                                text: format!("? {}", topic.title),
                                color: if selected { COLOR_WHITE } else { COLOR_BLACK },
                                font_size: 10,
                                bold: false,
                                underline: false,
                                align: TextAlign::Left,
                            });
                            hits.push(HitRegion {
                                rect: trow,
                                target: HitTarget::TopicLink(topic.id),
                            });
                            ry += 17;
                        }
                    }
                }
            }
            ClassicNavTab::Index => {
                calls.push(DrawCall::Text {
                    rect: Rect::new(inner.x, inner.y, inner.w, 14),
                    text: "Type in the keyword to find:".to_string(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                let input_rect = Rect::new(inner.x, inner.y + 16, inner.w, 20);
                calls.push(DrawCall::FillRect {
                    rect: input_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, input_rect);
                push_input_text_with_caret(
                    calls,
                    Rect::new(input_rect.x + 4, input_rect.y + 2, input_rect.w - 8, 16),
                    &state.index_filter,
                    "",
                    state.search_focused,
                    10,
                );
                hits.push(HitRegion {
                    rect: input_rect,
                    target: HitTarget::SearchInput,
                });

                let list_rect = Rect::new(
                    inner.x,
                    inner.y + 42,
                    inner.w,
                    (inner.h - 42).max(30),
                );
                calls.push(DrawCall::FillRect {
                    rect: list_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, list_rect);

                let entries = filter_index_entries(&state.index_filter);
                let mut ry = list_rect.y + 4;
                if entries.is_empty() {
                    calls.push(DrawCall::Text {
                        rect: Rect::new(list_rect.x + 4, ry, list_rect.w - 8, 16),
                        text: "No matching keywords.".to_string(),
                        color: COLOR_MUTED_TEXT,
                        font_size: 10,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                } else {
                    for entry in entries {
                        if ry + 16 > list_rect.bottom() {
                            break;
                        }
                        let row = Rect::new(list_rect.x + 4, ry, list_rect.w - 8, 16);
                        let selected = state.current_topic == entry.topic_id;
                        if selected {
                            calls.push(DrawCall::FillRect {
                                rect: row,
                                color: COLOR_CLASSIC_SELECTION,
                            });
                        }
                        calls.push(DrawCall::Text {
                            rect: Rect::new(row.x + 2, row.y, row.w - 4, row.h),
                            text: entry.keyword.to_string(),
                            color: if selected { COLOR_WHITE } else { COLOR_BLACK },
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                        hits.push(HitRegion {
                            rect: row,
                            target: HitTarget::TopicLink(entry.topic_id),
                        });
                        ry += 17;
                    }
                }
            }
            ClassicNavTab::Search => {
                calls.push(DrawCall::Text {
                    rect: Rect::new(inner.x, inner.y, inner.w, 14),
                    text: "Type in the keyword to find:".to_string(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                let input_rect = Rect::new(inner.x, inner.y + 16, inner.w, 20);
                calls.push(DrawCall::FillRect {
                    rect: input_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, input_rect);
                push_input_text_with_caret(
                    calls,
                    Rect::new(input_rect.x + 4, input_rect.y + 2, input_rect.w - 8, 16),
                    &state.search_query,
                    "",
                    state.search_focused,
                    10,
                );
                hits.push(HitRegion {
                    rect: input_rect,
                    target: HitTarget::SearchInput,
                });

                let go_rect = Rect::new(inner.x, inner.y + 40, 86, 20);
                calls.push(DrawCall::FillRect {
                    rect: go_rect,
                    color: COLOR_CLASSIC_FACE,
                });
                push_bevel_raised(calls, go_rect);
                calls.push(DrawCall::Text {
                    rect: go_rect,
                    text: "List Topics".to_string(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Center,
                });
                hits.push(HitRegion {
                    rect: go_rect,
                    target: HitTarget::SearchSubmit,
                });

                let list_rect = Rect::new(
                    inner.x,
                    inner.y + 66,
                    inner.w,
                    (inner.h - 66).max(30),
                );
                calls.push(DrawCall::FillRect {
                    rect: list_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, list_rect);

                let mut ry = list_rect.y + 4;
                if state.search_results.is_empty() {
                    calls.push(DrawCall::Text {
                        rect: Rect::new(list_rect.x + 4, ry, list_rect.w - 8, 16),
                        text: if state.search_query.trim().is_empty() {
                            "Enter keywords above.".to_string()
                        } else {
                            "No topics found.".to_string()
                        },
                        color: COLOR_MUTED_TEXT,
                        font_size: 10,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                } else {
                    for hit in &state.search_results {
                        if ry + 16 > list_rect.bottom() {
                            break;
                        }
                        let row = Rect::new(list_rect.x + 4, ry, list_rect.w - 8, 16);
                        let selected = state.current_topic == hit.topic_id;
                        if selected {
                            calls.push(DrawCall::FillRect {
                                rect: row,
                                color: COLOR_CLASSIC_SELECTION,
                            });
                        }
                        calls.push(DrawCall::Text {
                            rect: Rect::new(row.x + 2, row.y, row.w - 4, row.h),
                            text: hit.title.to_string(),
                            color: if selected { COLOR_WHITE } else { COLOR_BLACK },
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                        hits.push(HitRegion {
                            rect: row,
                            target: HitTarget::TopicLink(hit.topic_id),
                        });
                        ry += 17;
                    }
                }
            }
        }
    }

    // Right #FFFFFF article viewer
    let article_x = if state.nav_pane_visible { nav_w + 2 } else { 4 };
    let article_rect = Rect::new(
        article_x,
        body_y,
        (w - article_x - 4).max(120),
        body_h - 2,
    );
    render_article_pane(
        state,
        article_rect,
        COLOR_CLASSIC_HEADING,
        COLOR_LINK_BLUE,
        false,
        calls,
        hits,
    );
    push_bevel_sunken(calls, article_rect);

    // Classic status bar
    let sb = Rect::new(0, h - status_h, w, status_h);
    calls.push(DrawCall::FillRect {
        rect: sb,
        color: COLOR_CLASSIC_FACE,
    });
    let sb_inner = Rect::new(2, h - status_h + 2, w - 4, status_h - 4);
    push_bevel_sunken(calls, sb_inner);
    calls.push(DrawCall::Text {
        rect: Rect::new(sb_inner.x + 6, sb_inner.y, sb_inner.w - 12, sb_inner.h),
        text: state.status_message.clone(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    // Classic Options dropdown popup (drawn last so it sits above panes and intercepts clicks)
    if state.options_open {
        let menu_w = 136;
        let menu_x = options_btn_x.min((w - menu_w - 4).max(4));
        let menu_y = toolbar_h - 4;
        let menu_h = 114;
        let menu_rect = Rect::new(menu_x, menu_y, menu_w, menu_h);
        calls.push(DrawCall::FillRect {
            rect: menu_rect,
            color: COLOR_CLASSIC_FACE,
        });
        push_bevel_raised(calls, menu_rect);

        let items: [(String, HitTarget, bool); 5] = [
            (
                if state.nav_pane_visible {
                    "Hide Tabs".to_string()
                } else {
                    "Show Tabs".to_string()
                },
                HitTarget::ToolbarHideShow,
                false,
            ),
            ("Home".to_string(), HitTarget::ToolbarHome, false),
            (
                format!(
                    "{} Font: Small",
                    if state.font_scale_step == -1 { "*" } else { " " }
                ),
                HitTarget::OptionFontStep(-1),
                state.font_scale_step == -1,
            ),
            (
                format!(
                    "{} Font: Medium",
                    if state.font_scale_step == 0 { "*" } else { " " }
                ),
                HitTarget::OptionFontStep(0),
                state.font_scale_step == 0,
            ),
            (
                format!(
                    "{} Font: Large",
                    if state.font_scale_step == 1 { "*" } else { " " }
                ),
                HitTarget::OptionFontStep(1),
                state.font_scale_step == 1,
            ),
        ];

        let mut my = menu_rect.y + 4;
        for (idx, (label, target, bold)) in items.into_iter().enumerate() {
            if idx == 2 {
                calls.push(DrawCall::Line {
                    x0: menu_rect.x + 4,
                    y0: my + 2,
                    x1: menu_rect.right() - 5,
                    y1: my + 2,
                    color: COLOR_CLASSIC_SHADOW,
                });
                calls.push(DrawCall::Line {
                    x0: menu_rect.x + 4,
                    y0: my + 3,
                    x1: menu_rect.right() - 5,
                    y1: my + 3,
                    color: COLOR_CLASSIC_LIGHT,
                });
                my += 6;
            }
            let row = Rect::new(menu_rect.x + 4, my, menu_rect.w - 8, 20);
            calls.push(DrawCall::Text {
                rect: Rect::new(row.x + 6, row.y, row.w - 10, row.h),
                text: label,
                color: COLOR_BLACK,
                font_size: 10,
                bold,
                underline: false,
                align: TextAlign::Left,
            });
            hits.push(HitRegion { rect: row, target });
            my += 20;
        }
    }
}

fn build_xp_layout(
    state: &HelpSupportState,
    w: i32,
    h: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let nav_bar_h = 30;
    let search_bar_h = 36;
    let header_h = nav_bar_h + search_bar_h;

    // XP Luna top navigation bar (navbar.xml: Back | Forward | Home | Index | Favorites | History | Support | Options)
    calls.push(DrawCall::VerticalGradient {
        rect: Rect::new(0, 0, w, nav_bar_h),
        top: COLOR_XP_TOOLBAR_TOP,
        bottom: COLOR_XP_TOOLBAR_BOTTOM,
    });

    let xp_buttons: [(&str, i32, bool, HitTarget); 8] = [
        ("Back", 46, state.can_go_back(), HitTarget::ToolbarBack),
        ("Forward", 56, state.can_go_forward(), HitTarget::ToolbarForward),
        ("Home", 44, true, HitTarget::ToolbarHome),
        ("Index", 46, true, HitTarget::XpNavIndex),
        ("Favorites", 64, true, HitTarget::XpNavFavorites),
        ("History", 52, true, HitTarget::XpNavHistory),
        ("Support", 54, true, HitTarget::XpNavSupport),
        ("Options", 54, true, HitTarget::ToolbarOptions),
    ];

    let mut bx = 6;
    for (idx, (label, bw, enabled, target)) in xp_buttons.iter().enumerate() {
        if bx + *bw > w - 4 {
            break;
        }
        let rect = Rect::new(bx, 4, *bw, 22);
        let active = match target {
            HitTarget::ToolbarHome => state.xp_view == XpViewMode::Home,
            HitTarget::XpNavIndex => state.xp_view == XpViewMode::Index,
            HitTarget::XpNavFavorites => state.xp_view == XpViewMode::Favorites,
            HitTarget::XpNavHistory => state.xp_view == XpViewMode::History,
            HitTarget::XpNavSupport => state.xp_view == XpViewMode::Support,
            HitTarget::ToolbarOptions => state.xp_view == XpViewMode::Options,
            _ => false,
        };
        if active {
            calls.push(DrawCall::FillRect {
                rect,
                color: COLOR_XP_HOMEPAGE_BG,
            });
            calls.push(DrawCall::StrokeRect {
                rect,
                color: COLOR_XP_HEADER_TEXT,
                thickness: 1,
            });
        }
        calls.push(DrawCall::Text {
            rect,
            text: (*label).to_string(),
            color: if *enabled {
                COLOR_WHITE
            } else {
                COLOR_XP_LHP_TOP
            },
            font_size: 10,
            bold: active,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion {
            rect,
            target: target.clone(),
        });
        bx += *bw + 4;
        if idx == 2 || idx == 5 {
            calls.push(DrawCall::Line {
                x0: bx,
                y0: 6,
                x1: bx,
                y1: nav_bar_h - 6,
                color: COLOR_XP_LHP_TOP,
            });
            bx += 6;
        }
    }

    // XP Search bar (.sys-header-bgcolor #003399 + green arrow search button)
    calls.push(DrawCall::FillRect {
        rect: Rect::new(0, nav_bar_h, w, search_bar_h),
        color: COLOR_XP_HEADER_BG,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(10, nav_bar_h, 50, search_bar_h),
        text: "Search".to_string(),
        color: COLOR_XP_HEADER_TEXT,
        font_size: 12,
        bold: true,
        underline: false,
        align: TextAlign::Left,
    });

    let input_w = (w / 3).clamp(130, 240);
    let input_rect = Rect::new(62, nav_bar_h + 7, input_w, 22);
    calls.push(DrawCall::FillRect {
        rect: input_rect,
        color: COLOR_WHITE,
    });
    calls.push(DrawCall::StrokeRect {
        rect: input_rect,
        color: if state.search_focused {
            COLOR_XP_GREEN_BTN_TOP
        } else {
            COLOR_BLACK
        },
        thickness: 1,
    });
    push_input_text_with_caret(
        calls,
        Rect::new(input_rect.x + 6, input_rect.y + 1, input_rect.w - 12, input_rect.h - 2),
        &state.search_query,
        "",
        state.search_focused,
        10,
    );
    hits.push(HitRegion {
        rect: input_rect,
        target: HitTarget::SearchInput,
    });

    // Iconic XP green arrow button (arrow_green_normal.bmp)
    let go_rect = Rect::new(input_rect.right() + 4, nav_bar_h + 6, 26, 24);
    calls.push(DrawCall::VerticalGradient {
        rect: go_rect,
        top: COLOR_XP_GREEN_BTN_TOP,
        bottom: COLOR_XP_GREEN_BTN_BOTTOM,
    });
    calls.push(DrawCall::StrokeRect {
        rect: go_rect,
        color: COLOR_XP_GREEN_BORDER,
        thickness: 1,
    });
    calls.push(DrawCall::Text {
        rect: go_rect,
        text: "->".to_string(),
        color: COLOR_WHITE,
        font_size: 11,
        bold: true,
        underline: false,
        align: TextAlign::Center,
    });
    hits.push(HitRegion {
        rect: go_rect,
        target: HitTarget::SearchSubmit,
    });

    if w > 440 {
        calls.push(DrawCall::Text {
            rect: Rect::new(go_rect.right() + 12, nav_bar_h, w - go_rect.right() - 22, search_bar_h),
            text: "Windows XP Help and Support Center".to_string(),
            color: COLOR_WHITE,
            font_size: 12,
            bold: true,
            underline: false,
            align: TextAlign::Right,
        });
    }

    // Horizontal Luna divider (.sys-header-gradient-H)
    calls.push(DrawCall::HorizontalGradient {
        rect: Rect::new(0, header_h, w, 4),
        left: COLOR_XP_HEADER_GRAD_LEFT,
        right: COLOR_XP_HEADER_GRAD_RIGHT,
    });

    let body_y = header_h + 4;
    let body_h = (h - body_y).max(100);

    match state.xp_view {
        XpViewMode::Home => {
            // Iconic XP Help and Support Center 2-column Home body
            calls.push(DrawCall::FillRect {
                rect: Rect::new(0, body_y, w, body_h),
                color: COLOR_WHITE,
            });
            let left_w = (w * 54) / 100;
            let right_x = left_w;
            let right_w = w - right_x;

            // Left column: Pick a Help topic
            calls.push(DrawCall::FillRect {
                rect: Rect::new(0, body_y, left_w, body_h),
                color: COLOR_WHITE,
            });
            calls.push(DrawCall::Text {
                rect: Rect::new(16, body_y + 12, left_w - 28, 18),
                text: "Pick a Help topic".to_string(),
                color: COLOR_XP_HEADER_BG,
                font_size: 13,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });

            let mut ly = body_y + 38;
            for cat in HELP_CATEGORIES {
                if ly + 28 > h - 8 {
                    break;
                }
                let first_topic = topics_in_category(cat.id)
                    .first()
                    .map(|t| t.id)
                    .unwrap_or("welcome_windows");
                let row = Rect::new(16, ly, left_w - 28, 16);
                calls.push(DrawCall::Text {
                    rect: row,
                    text: format!("> {}", cat.title),
                    color: COLOR_XP_LINK_BLUE,
                    font_size: 11,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
                hits.push(HitRegion {
                    rect: row,
                    target: HitTarget::TopicLink(first_topic),
                });
                calls.push(DrawCall::Text {
                    rect: Rect::new(28, ly + 15, left_w - 40, 12),
                    text: cat.short_desc.to_string(),
                    color: COLOR_MUTED_TEXT,
                    font_size: 9,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                ly += 32;
            }

            // Right column: Luna tinted "Ask for assistance" + "Pick a task"
            calls.push(DrawCall::FillRect {
                rect: Rect::new(right_x, body_y, right_w, body_h),
                color: COLOR_XP_TOPPANE_BG,
            });
            calls.push(DrawCall::Line {
                x0: right_x,
                y0: body_y,
                x1: right_x,
                y1: h - 1,
                color: COLOR_XP_TOPPANE_BORDER,
            });

            let mut ry = body_y + 12;
            calls.push(DrawCall::HorizontalGradient {
                rect: Rect::new(right_x + 10, ry, right_w - 20, 20),
                left: COLOR_XP_TOPPANE_LEFT,
                right: COLOR_XP_TOPPANE_RIGHT,
            });
            calls.push(DrawCall::Text {
                rect: Rect::new(right_x + 16, ry, right_w - 32, 20),
                text: "Ask for assistance".to_string(),
                color: COLOR_WHITE,
                font_size: 11,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            ry += 26;

            for item in XP_ASSISTANCE_TASKS {
                let text = format!("> {}", item.label);
                let wrapped = wrap_lines_px(&text, (right_w - 24).max(80), 10, false);
                let line_count = wrapped.len().min(2) as i32;
                let block_h = line_count * 14 + 2;
                if ry + block_h > h - 8 {
                    break;
                }
                let hit_rect = Rect::new(right_x + 14, ry, right_w - 24, block_h);
                for (li, line) in wrapped.into_iter().take(2).enumerate() {
                    let row = Rect::new(right_x + 14, ry + li as i32 * 14, right_w - 24, 14);
                    calls.push(DrawCall::Text {
                        rect: row,
                        text: line,
                        color: COLOR_XP_LINK_BLUE,
                        font_size: 10,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                }
                hits.push(HitRegion {
                    rect: hit_rect,
                    target: HitTarget::TopicLink(item.topic_id),
                });
                ry += block_h + 4;
            }

            ry += 8;
            if ry + 24 < h {
                calls.push(DrawCall::HorizontalGradient {
                    rect: Rect::new(right_x + 10, ry, right_w - 20, 20),
                    left: COLOR_XP_TOPPANE_LEFT,
                    right: COLOR_XP_TOPPANE_RIGHT,
                });
                calls.push(DrawCall::Text {
                    rect: Rect::new(right_x + 16, ry, right_w - 32, 20),
                    text: "Pick a task".to_string(),
                    color: COLOR_WHITE,
                    font_size: 11,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
                ry += 26;

                for item in XP_PICK_A_TASK_ITEMS {
                    let text = format!("> {}", item.label);
                    let wrapped = wrap_lines_px(&text, (right_w - 24).max(80), 10, false);
                    let line_count = wrapped.len().min(2) as i32;
                    let block_h = line_count * 14 + 2;
                    if ry + block_h > h - 8 {
                        break;
                    }
                    let hit_rect = Rect::new(right_x + 14, ry, right_w - 24, block_h);
                    for (li, line) in wrapped.into_iter().take(2).enumerate() {
                        let row = Rect::new(right_x + 14, ry + li as i32 * 14, right_w - 24, 14);
                        calls.push(DrawCall::Text {
                            rect: row,
                            text: line,
                            color: COLOR_XP_LINK_BLUE,
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                    }
                    hits.push(HitRegion {
                        rect: hit_rect,
                        target: HitTarget::TopicLink(item.topic_id),
                    });
                    ry += block_h + 4;
                }
            }
        }
        _ => {
            // Left Luna pane (.sys-lhp-bgcolor) + Right white article/content pane (.sys-rhp-bgcolor)
            let lhp_w = (w / 3).clamp(180, 235);
            let lhp_rect = Rect::new(0, body_y, lhp_w, body_h);
            calls.push(DrawCall::VerticalGradient {
                rect: lhp_rect,
                top: COLOR_XP_LHP_TOP,
                bottom: COLOR_XP_LHP_BOTTOM,
            });

            let card = Rect::new(8, body_y + 8, lhp_w - 16, (body_h - 16).max(60));
            calls.push(DrawCall::FillRect {
                rect: card,
                color: COLOR_XP_TOPPANE_BG,
            });
            calls.push(DrawCall::StrokeRect {
                rect: card,
                color: COLOR_XP_TOPPANE_BORDER,
                thickness: 1,
            });
            calls.push(DrawCall::HorizontalGradient {
                rect: Rect::new(card.x, card.y, card.w, 22),
                left: COLOR_XP_TOPPANE_LEFT,
                right: COLOR_XP_TOPPANE_RIGHT,
            });

            let pane_title = match state.xp_view {
                XpViewMode::Index => "Index",
                XpViewMode::Favorites => "Favorites",
                XpViewMode::History => "History",
                XpViewMode::Support => "Support",
                XpViewMode::Options => "Options",
                XpViewMode::SearchResults => "Search Results",
                _ => "Help Topics",
            };
            calls.push(DrawCall::Text {
                rect: Rect::new(card.x + 8, card.y, card.w - 16, 22),
                text: pane_title.to_string(),
                color: COLOR_WHITE,
                font_size: 11,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });

            let mut cy = card.y + 28;
            match state.xp_view {
                XpViewMode::Index => {
                    for entry in filter_index_entries(&state.index_filter) {
                        if cy + 16 > card.bottom() - 4 {
                            break;
                        }
                        let row = Rect::new(card.x + 6, cy, card.w - 12, 15);
                        calls.push(DrawCall::Text {
                            rect: row,
                            text: entry.keyword.to_string(),
                            color: COLOR_XP_LINK_BLUE,
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                        hits.push(HitRegion {
                            rect: row,
                            target: HitTarget::TopicLink(entry.topic_id),
                        });
                        cy += 17;
                    }
                }
                XpViewMode::Favorites => {
                    if state.favorites.is_empty() {
                        calls.push(DrawCall::Text {
                            rect: Rect::new(card.x + 8, cy, card.w - 16, 14),
                            text: "No saved favorites yet.".to_string(),
                            color: COLOR_MUTED_TEXT,
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                    } else {
                        for &fav_id in &state.favorites {
                            if cy + 16 > card.bottom() - 4 {
                                break;
                            }
                            if let Some(topic) = find_topic(fav_id) {
                                let row = Rect::new(card.x + 6, cy, card.w - 12, 15);
                                calls.push(DrawCall::Text {
                                    rect: row,
                                    text: format!("* {}", topic.title),
                                    color: COLOR_XP_LINK_BLUE,
                                    font_size: 10,
                                    bold: false,
                                    underline: false,
                                    align: TextAlign::Left,
                                });
                                hits.push(HitRegion {
                                    rect: row,
                                    target: HitTarget::TopicLink(topic.id),
                                });
                                cy += 17;
                            }
                        }
                    }
                }
                XpViewMode::History => {
                    for (idx, entry) in state.history.iter().enumerate() {
                        if cy + 16 > card.bottom() - 4 {
                            break;
                        }
                        let label = match entry.xp_view {
                            XpViewMode::Home => "Home",
                            XpViewMode::SearchResults => "Search Results",
                            XpViewMode::Index => "Index",
                            XpViewMode::Favorites => "Favorites",
                            XpViewMode::History => "History",
                            XpViewMode::Support => "Support",
                            XpViewMode::Options => "Options",
                            XpViewMode::Topic(id) => {
                                find_topic(id).map(|t| t.title).unwrap_or("Help Topic")
                            }
                        };
                        let row = Rect::new(card.x + 6, cy, card.w - 12, 16);
                        calls.push(DrawCall::Text {
                            rect: row,
                            text: format!("{}. {}", idx + 1, label),
                            color: if idx == state.history_index {
                                COLOR_BLACK
                            } else {
                                COLOR_XP_LINK_BLUE
                            },
                            font_size: 10,
                            bold: idx == state.history_index,
                            underline: false,
                            align: TextAlign::Left,
                        });
                        hits.push(HitRegion {
                            rect: row,
                            target: HitTarget::HistoryEntry(idx),
                        });
                        cy += 17;
                    }
                }
                XpViewMode::SearchResults => {
                    if state.search_results.is_empty() {
                        calls.push(DrawCall::Text {
                            rect: Rect::new(card.x + 8, cy, card.w - 16, 16),
                            text: "No matching topics.".to_string(),
                            color: COLOR_MUTED_TEXT,
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                    } else {
                        for hit in &state.search_results {
                            if cy + 16 > card.bottom() - 4 {
                                break;
                            }
                            let selected = state.current_topic == hit.topic_id;
                            let row = Rect::new(card.x + 6, cy, card.w - 12, 16);
                            calls.push(DrawCall::Text {
                                rect: row,
                                text: format!("> {}", hit.title),
                                color: if selected {
                                    COLOR_BLACK
                                } else {
                                    COLOR_XP_LINK_BLUE
                                },
                                font_size: 10,
                                bold: selected,
                                underline: false,
                                align: TextAlign::Left,
                            });
                            hits.push(HitRegion {
                                rect: row,
                                target: HitTarget::TopicLink(hit.topic_id),
                            });
                            cy += 17;
                        }
                    }
                }
                XpViewMode::Support => {
                    for item in XP_ASSISTANCE_TASKS {
                        let text = format!("> {}", item.label);
                        let wrapped = wrap_lines_px(&text, (card.w - 12).max(60), 10, false);
                        let line_count = wrapped.len().min(3) as i32;
                        let block_h = line_count * 14 + 2;
                        if cy + block_h > card.bottom() - 4 {
                            break;
                        }
                        let hit_rect = Rect::new(card.x + 6, cy, card.w - 12, block_h);
                        for (li, line) in wrapped.into_iter().take(3).enumerate() {
                            let row = Rect::new(card.x + 6, cy + li as i32 * 14, card.w - 12, 14);
                            calls.push(DrawCall::Text {
                                rect: row,
                                text: line,
                                color: COLOR_XP_LINK_BLUE,
                                font_size: 10,
                                bold: false,
                                underline: false,
                                align: TextAlign::Left,
                            });
                        }
                        hits.push(HitRegion {
                            rect: hit_rect,
                            target: HitTarget::TopicLink(item.topic_id),
                        });
                        cy += block_h + 4;
                    }
                }
                XpViewMode::Options => {
                    calls.push(DrawCall::Text {
                        rect: Rect::new(card.x + 8, cy, card.w - 16, 14),
                        text: "Font Size:".to_string(),
                        color: COLOR_BLACK,
                        font_size: 10,
                        bold: true,
                        underline: false,
                        align: TextAlign::Left,
                    });
                    cy += 20;
                    for (label, step) in [("Small", -1i8), ("Medium", 0i8), ("Large", 1i8)] {
                        let row = Rect::new(card.x + 10, cy, card.w - 20, 16);
                        calls.push(DrawCall::Text {
                            rect: row,
                            text: format!(
                                "{} {}",
                                if state.font_scale_step == step {
                                    "(*)"
                                } else {
                                    "( )"
                                },
                                label
                            ),
                            color: COLOR_XP_LINK_BLUE,
                            font_size: 10,
                            bold: state.font_scale_step == step,
                            underline: false,
                            align: TextAlign::Left,
                        });
                        hits.push(HitRegion {
                            rect: row,
                            target: HitTarget::OptionFontStep(step),
                        });
                        cy += 18;
                    }
                }
                _ => {
                    for cat in HELP_CATEGORIES {
                        if cy + 16 > card.bottom() - 4 {
                            break;
                        }
                        let expanded = state.is_category_expanded(cat.id);
                        let row = Rect::new(card.x + 6, cy, card.w - 12, 15);
                        calls.push(DrawCall::Text {
                            rect: row,
                            text: format!(
                                "{} {}",
                                if expanded { "[-]" } else { "[+]" },
                                cat.title
                            ),
                            color: COLOR_XP_HEADER_BG,
                            font_size: 10,
                            bold: true,
                            underline: false,
                            align: TextAlign::Left,
                        });
                        hits.push(HitRegion {
                            rect: row,
                            target: HitTarget::CategoryToggle(cat.id),
                        });
                        cy += 17;
                        if expanded {
                            for topic in topics_in_category(cat.id) {
                                if cy + 15 > card.bottom() - 4 {
                                    break;
                                }
                                let trow = Rect::new(card.x + 14, cy, card.w - 20, 15);
                                calls.push(DrawCall::Text {
                                    rect: trow,
                                    text: topic.title.to_string(),
                                    color: if state.current_topic == topic.id {
                                        COLOR_BLACK
                                    } else {
                                        COLOR_XP_LINK_BLUE
                                    },
                                    font_size: 10,
                                    bold: state.current_topic == topic.id,
                                    underline: false,
                                    align: TextAlign::Left,
                                });
                                hits.push(HitRegion {
                                    rect: trow,
                                    target: HitTarget::TopicLink(topic.id),
                                });
                                cy += 16;
                            }
                        }
                    }
                }
            }

            let rhp_rect = Rect::new(lhp_w, body_y, w - lhp_w, body_h);
            render_article_pane(
                state,
                rhp_rect,
                COLOR_XP_HEADER_BG,
                COLOR_XP_LINK_BLUE,
                true,
                calls,
                hits,
            );
        }
    }
}

fn build_modern_layout(
    state: &HelpSupportState,
    w: i32,
    h: i32,
    calls: &mut Vec<DrawCall>,
    hits: &mut Vec<HitRegion>,
) {
    let is_aero = state.edition == HelpEdition::Win7;
    let toolbar_h = 38;
    let search_h = 40;
    let header_h = toolbar_h + search_h;
    let accent = if is_aero {
        COLOR_AERO_HEADING
    } else {
        COLOR_FLUENT_ACCENT
    };
    let border = if is_aero {
        COLOR_AERO_BORDER
    } else {
        COLOR_FLUENT_BORDER
    };

    calls.push(DrawCall::FillRect {
        rect: Rect::new(0, 0, w, h),
        color: COLOR_WHITE,
    });

    // Toolbar: Back | Forward | Home | Browse Help
    if is_aero {
        calls.push(DrawCall::VerticalGradient {
            rect: Rect::new(0, 0, w, toolbar_h),
            top: COLOR_AERO_BAR_TOP,
            bottom: COLOR_AERO_BAR_BOTTOM,
        });
    } else {
        calls.push(DrawCall::FillRect {
            rect: Rect::new(0, 0, w, toolbar_h),
            color: COLOR_FLUENT_BAR_BG,
        });
    }
    calls.push(DrawCall::Line {
        x0: 0,
        y0: toolbar_h - 1,
        x1: w - 1,
        y1: toolbar_h - 1,
        color: border,
    });

    let buttons: [(&str, i32, bool, HitTarget); 4] = [
        ("Back", 54, state.can_go_back(), HitTarget::ToolbarBack),
        (
            "Forward",
            66,
            state.can_go_forward(),
            HitTarget::ToolbarForward,
        ),
        ("Home", 54, true, HitTarget::ToolbarHome),
        ("Browse Help", 92, true, HitTarget::ToolbarBrowse),
    ];

    let mut bx = 10;
    for (label, bw, enabled, target) in buttons {
        let rect = Rect::new(bx, 7, bw, 24);
        let active = match target {
            HitTarget::ToolbarHome => state.modern_view == ModernViewMode::Home,
            HitTarget::ToolbarBrowse => state.modern_view == ModernViewMode::BrowseCategories,
            _ => false,
        };
        calls.push(DrawCall::FillRect {
            rect,
            color: if active {
                COLOR_MODERN_CARD_BG
            } else {
                COLOR_WHITE
            },
        });
        calls.push(DrawCall::StrokeRect {
            rect,
            color: if active { accent } else { border },
            thickness: 1,
        });
        calls.push(DrawCall::Text {
            rect,
            text: label.to_string(),
            color: if !enabled {
                COLOR_CLASSIC_DISABLED
            } else if active {
                accent
            } else {
                COLOR_BLACK
            },
            font_size: 10,
            bold: active,
            underline: false,
            align: TextAlign::Center,
        });
        hits.push(HitRegion { rect, target });
        bx += bw + 6;
    }

    // Search Help pill bar
    let search_band = Rect::new(0, toolbar_h, w, search_h);
    calls.push(DrawCall::FillRect {
        rect: search_band,
        color: if is_aero {
            COLOR_MODERN_CARD_BG
        } else {
            COLOR_FLUENT_SURFACE
        },
    });
    calls.push(DrawCall::Line {
        x0: 0,
        y0: header_h - 1,
        x1: w - 1,
        y1: header_h - 1,
        color: border,
    });

    let pill_w = (w - 92).clamp(160, 420);
    let pill_rect = Rect::new(12, toolbar_h + 8, pill_w, 24);
    calls.push(DrawCall::FillRect {
        rect: pill_rect,
        color: COLOR_WHITE,
    });
    calls.push(DrawCall::StrokeRect {
        rect: pill_rect,
        color: if state.search_focused { accent } else { border },
        thickness: 1,
    });
    push_input_text_with_caret(
        calls,
        Rect::new(pill_rect.x + 8, pill_rect.y + 1, pill_rect.w - 16, pill_rect.h - 2),
        &state.search_query,
        "Search Help",
        state.search_focused,
        10,
    );
    hits.push(HitRegion {
        rect: pill_rect,
        target: HitTarget::SearchInput,
    });

    let search_btn = Rect::new(pill_rect.right() + 6, toolbar_h + 8, 62, 24);
    calls.push(DrawCall::FillRect {
        rect: search_btn,
        color: accent,
    });
    calls.push(DrawCall::Text {
        rect: search_btn,
        text: "Search".to_string(),
        color: COLOR_WHITE,
        font_size: 10,
        bold: true,
        underline: false,
        align: TextAlign::Center,
    });
    hits.push(HitRegion {
        rect: search_btn,
        target: HitTarget::SearchSubmit,
    });

    let body_rect = Rect::new(0, header_h, w, (h - header_h).max(100));

    match state.modern_view {
        ModernViewMode::Home | ModernViewMode::BrowseCategories => {
            let heading = if state.modern_view == ModernViewMode::BrowseCategories {
                "Browse Help Topics"
            } else {
                state.edition.window_title()
            };
            let heading_y = body_rect.y + 12 - state.scroll_y;
            if heading_y >= body_rect.y && heading_y + 20 <= h {
                calls.push(DrawCall::Text {
                    rect: Rect::new(16, heading_y, w - 32, 20),
                    text: heading.to_string(),
                    color: accent,
                    font_size: 14,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
            }

            let cols = if w >= 520 { 2 } else { 1 };
            let gap = 12;
            let card_w = (w - 32 - gap * (cols - 1)) / cols;
            let card_h = 68;
            let start_y = body_rect.y + 40 - state.scroll_y;

            for (idx, cat) in HELP_CATEGORIES.iter().enumerate() {
                let col = (idx as i32) % cols;
                let row = (idx as i32) / cols;
                let cx = 16 + col * (card_w + gap);
                let cy = start_y + row * (card_h + gap);
                if cy < body_rect.y || cy + card_h > h - 6 {
                    continue;
                }
                let card = Rect::new(cx, cy, card_w, card_h);
                calls.push(DrawCall::FillRect {
                    rect: card,
                    color: COLOR_MODERN_CARD_BG,
                });
                calls.push(DrawCall::StrokeRect {
                    rect: card,
                    color: border,
                    thickness: 1,
                });
                calls.push(DrawCall::Text {
                    rect: Rect::new(card.x + 10, card.y + 8, card.w - 20, 18),
                    text: cat.modern_title.to_string(),
                    color: accent,
                    font_size: 11,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
                let desc_lines = wrap_lines_px(cat.short_desc, (card.w - 20).max(60), 9, false);
                for (li, line) in desc_lines.into_iter().take(2).enumerate() {
                    calls.push(DrawCall::Text {
                        rect: Rect::new(card.x + 10, card.y + 30 + li as i32 * 14, card.w - 20, 14),
                        text: line,
                        color: COLOR_MUTED_TEXT,
                        font_size: 9,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                }
                hits.push(HitRegion {
                    rect: card,
                    target: HitTarget::CategoryOpen(cat.id),
                });
            }
        }
        ModernViewMode::Category(cat_id) => {
            let cat_title = find_category(cat_id)
                .map(|c| c.modern_title)
                .unwrap_or("Help Topics");
            let mut y = body_rect.y + 12 - state.scroll_y;
            if y >= body_rect.y && y + 20 <= h {
                calls.push(DrawCall::Text {
                    rect: Rect::new(16, y, w - 32, 20),
                    text: cat_title.to_string(),
                    color: accent,
                    font_size: 14,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            y += 28;
            for topic in topics_in_category(cat_id) {
                let summary_lines = wrap_lines_px(topic.summary, (w - 44).max(80), 10, false);
                let line_count = summary_lines.len().min(2) as i32;
                let block_h = 18 + line_count * 15;
                if y >= body_rect.y && y + block_h <= h - 6 {
                    let title_row = Rect::new(16, y, w - 32, 18);
                    calls.push(DrawCall::Text {
                        rect: title_row,
                        text: format!("> {}", topic.title),
                        color: accent,
                        font_size: 11,
                        bold: true,
                        underline: true,
                        align: TextAlign::Left,
                    });
                    for (li, line) in summary_lines.into_iter().take(2).enumerate() {
                        calls.push(DrawCall::Text {
                            rect: Rect::new(28, y + 19 + li as i32 * 15, w - 44, 15),
                            text: line,
                            color: COLOR_MUTED_TEXT,
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                    }
                    hits.push(HitRegion {
                        rect: Rect::new(16, y, w - 32, block_h),
                        target: HitTarget::TopicLink(topic.id),
                    });
                }
                y += block_h + 10;
            }
        }
        ModernViewMode::SearchResults => {
            let mut y = body_rect.y + 12 - state.scroll_y;
            if y >= body_rect.y && y + 20 <= h {
                calls.push(DrawCall::Text {
                    rect: Rect::new(16, y, w - 32, 20),
                    text: format!(
                        "Search results for \"{}\" ({})",
                        state.search_query.trim(),
                        state.search_results.len()
                    ),
                    color: accent,
                    font_size: 13,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            y += 28;
            if state.search_results.is_empty() {
                if y >= body_rect.y && y + 18 <= h {
                    calls.push(DrawCall::Text {
                        rect: Rect::new(16, y, w - 32, 18),
                        text: "No help articles matched your search query.".to_string(),
                        color: COLOR_MUTED_TEXT,
                        font_size: 11,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                }
            } else {
                for hit in &state.search_results {
                    let snippet_lines = wrap_lines_px(hit.snippet, (w - 44).max(80), 10, false);
                    let line_count = snippet_lines.len().min(2) as i32;
                    let block_h = 18 + line_count * 15;
                    if y >= body_rect.y && y + block_h <= h - 6 {
                        let title_row = Rect::new(16, y, w - 32, 18);
                        calls.push(DrawCall::Text {
                            rect: title_row,
                            text: format!("> {} [{}]", hit.title, hit.category_title),
                            color: accent,
                            font_size: 11,
                            bold: true,
                            underline: true,
                            align: TextAlign::Left,
                        });
                        for (li, line) in snippet_lines.into_iter().take(2).enumerate() {
                            calls.push(DrawCall::Text {
                                rect: Rect::new(28, y + 19 + li as i32 * 15, w - 44, 15),
                                text: line,
                                color: COLOR_MUTED_TEXT,
                                font_size: 10,
                                bold: false,
                                underline: false,
                                align: TextAlign::Left,
                            });
                        }
                        hits.push(HitRegion {
                            rect: Rect::new(16, y, w - 32, block_h),
                            target: HitTarget::TopicLink(hit.topic_id),
                        });
                    }
                    y += block_h + 10;
                }
            }
        }
        ModernViewMode::Topic(_) => {
            render_article_pane(state, body_rect, accent, accent, false, calls, hits);
        }
    }
}

/// Software RGBA32 renderer producing `width * height * 4` straight-alpha sRGB bytes.
pub fn render_help_support_rgba32(state: &HelpSupportState, width: u32, height: u32) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut buf = vec![0u8; w.saturating_mul(h).saturating_mul(4)];
    if w == 0 || h == 0 {
        return buf;
    }

    let layout = compute_layout(state, width as i32, height as i32);
    for call in &layout.draw_calls {
        match call {
            DrawCall::FillRect { rect, color } => fill_rect(&mut buf, w, h, *rect, *color),
            DrawCall::VerticalGradient { rect, top, bottom } => {
                fill_vertical_gradient(&mut buf, w, h, *rect, *top, *bottom);
            }
            DrawCall::HorizontalGradient { rect, left, right } => {
                fill_horizontal_gradient(&mut buf, w, h, *rect, *left, *right);
            }
            DrawCall::StrokeRect {
                rect,
                color,
                thickness,
            } => stroke_rect(&mut buf, w, h, *rect, *color, *thickness),
            DrawCall::Line {
                x0,
                y0,
                x1,
                y1,
                color,
            } => draw_line(&mut buf, w, h, *x0, *y0, *x1, *y1, *color),
            DrawCall::Text {
                rect,
                text,
                color,
                font_size,
                bold,
                underline,
                align,
            } => draw_text_aligned(
                &mut buf,
                w,
                h,
                *rect,
                text,
                *color,
                *font_size,
                *bold,
                *underline,
                *align,
            ),
        }
    }

    buf
}

fn put_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, color: Rgba) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    if color.a == 255 {
        buf[idx] = color.r;
        buf[idx + 1] = color.g;
        buf[idx + 2] = color.b;
        buf[idx + 3] = 255;
    } else if color.a > 0 {
        let a = color.a as u32;
        let inv = 255 - a;
        buf[idx] = ((color.r as u32 * a + buf[idx] as u32 * inv) / 255) as u8;
        buf[idx + 1] = ((color.g as u32 * a + buf[idx + 1] as u32 * inv) / 255) as u8;
        buf[idx + 2] = ((color.b as u32 * a + buf[idx + 2] as u32 * inv) / 255) as u8;
        buf[idx + 3] = 255;
    }
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, rect: Rect, color: Rgba) {
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w as i32);
    let y1 = rect.bottom().min(h as i32);
    for y in y0..y1 {
        for x in x0..x1 {
            put_pixel(buf, w, h, x, y, color);
        }
    }
}

fn fill_vertical_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    top: Rgba,
    bottom: Rgba,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w as i32);
    let y1 = rect.bottom().min(h as i32);
    let span = (rect.h - 1).max(1);
    for y in y0..y1 {
        let t = (((y - rect.y) * 255) / span).clamp(0, 255) as u8;
        let color = top.lerp(bottom, t);
        for x in x0..x1 {
            put_pixel(buf, w, h, x, y, color);
        }
    }
}

fn fill_horizontal_gradient(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    left: Rgba,
    right: Rgba,
) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0);
    let y0 = rect.y.max(0);
    let x1 = rect.right().min(w as i32);
    let y1 = rect.bottom().min(h as i32);
    let span = (rect.w - 1).max(1);
    for x in x0..x1 {
        let t = (((x - rect.x) * 255) / span).clamp(0, 255) as u8;
        let color = left.lerp(right, t);
        for y in y0..y1 {
            put_pixel(buf, w, h, x, y, color);
        }
    }
}

fn stroke_rect(buf: &mut [u8], w: usize, h: usize, rect: Rect, color: Rgba, thickness: i32) {
    let t = thickness.max(1);
    fill_rect(buf, w, h, Rect::new(rect.x, rect.y, rect.w, t), color);
    fill_rect(
        buf,
        w,
        h,
        Rect::new(rect.x, rect.bottom() - t, rect.w, t),
        color,
    );
    fill_rect(buf, w, h, Rect::new(rect.x, rect.y, t, rect.h), color);
    fill_rect(
        buf,
        w,
        h,
        Rect::new(rect.right() - t, rect.y, t, rect.h),
        color,
    );
}

fn draw_line(
    buf: &mut [u8],
    w: usize,
    h: usize,
    mut x0: i32,
    mut y0: i32,
    x1: i32,
    y1: i32,
    color: Rgba,
) {
    let dx = (x1 - x0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let dy = -(y1 - y0).abs();
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        put_pixel(buf, w, h, x0, y0, color);
        if x0 == x1 && y0 == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x0 += sx;
        }
        if e2 <= dx {
            err += dx;
            y0 += sy;
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn draw_text_aligned(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    text: &str,
    color: Rgba,
    font_size: u16,
    bold: bool,
    underline: bool,
    align: TextAlign,
) {
    if rect.is_empty() || text.is_empty() {
        return;
    }
    let style = text_style_for(font_size, bold);
    let total_w = crate::ported::text_render::measure_text_px(text, style);
    let start_x = match align {
        TextAlign::Left => rect.x,
        TextAlign::Center => rect.x + ((rect.w - total_w) / 2).max(0),
        TextAlign::Right => (rect.right() - total_w).max(rect.x),
    };
    let line_h = effective_text_height(style);
    let cy = rect.y + ((rect.h - line_h) / 2).max(0);
    crate::ported::text_render::draw_text_rgba32(
        buf,
        w,
        start_x,
        cy,
        text,
        [color.r, color.g, color.b, color.a],
        style,
        rect.right(),
    );
    if underline && total_w > 0 {
        let end_x = (start_x + total_w).min(rect.right() - 1);
        let uy = if crate::ported::text_render::has_host_text_renderer() {
            (cy + line_h).min(rect.bottom() - 1)
        } else {
            (cy + line_h + 1).min(rect.bottom() - 1)
        };
        if end_x > start_x && uy >= rect.y && uy < h as i32 {
            draw_line(buf, w, h, start_x, uy, end_x, uy, color);
        }
    }
}
