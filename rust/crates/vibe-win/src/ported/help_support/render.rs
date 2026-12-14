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

fn wrap_lines(text: &str, max_chars: usize) -> Vec<String> {
    let limit = max_chars.max(12);
    let mut lines = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        if current.is_empty() {
            current.push_str(word);
        } else if current.len() + 1 + word.len() <= limit {
            current.push(' ');
            current.push_str(word);
        } else {
            lines.push(current);
            current = word.to_string();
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
            rect: Rect::new(rect.x + 14, rect.y + 16, rect.w - 28, 16),
            text: "Topic not found.".to_string(),
            color: COLOR_BLACK,
            font_size: 12,
            bold: true,
            underline: false,
            align: TextAlign::Left,
        });
        return;
    };

    let pad = 14;
    let content_w = (rect.w - pad * 2).max(80);
    let max_chars = ((content_w / 6).max(20)) as usize;
    let mut y = rect.y + 12 - state.scroll_y;

    let cat_title = find_category(topic.category_id)
        .map(|c| c.title)
        .unwrap_or("Windows Help");

    if y + 14 >= rect.y && y < rect.bottom() {
        calls.push(DrawCall::Text {
            rect: Rect::new(rect.x + pad, y, content_w - 110, 12),
            text: cat_title.to_string(),
            color: COLOR_MUTED_TEXT,
            font_size: 10,
            bold: false,
            underline: false,
            align: TextAlign::Left,
        });
        if show_fav_button && content_w > 160 {
            let is_fav = state.favorites.contains(&topic.id);
            let fav_rect = Rect::new(rect.right() - pad - 104, y - 2, 104, 18);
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
    y += 18;

    if y + 18 >= rect.y && y < rect.bottom() {
        calls.push(DrawCall::Text {
            rect: Rect::new(rect.x + pad, y, content_w, 18),
            text: topic.title.to_string(),
            color: heading_color,
            font_size: 14,
            bold: true,
            underline: false,
            align: TextAlign::Left,
        });
    }
    y += 22;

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

    for line in wrap_lines(topic.summary, max_chars) {
        if y + 12 >= rect.y && y < rect.bottom() - 8 {
            calls.push(DrawCall::Text {
                rect: Rect::new(rect.x + pad, y, content_w, 12),
                text: line,
                color: COLOR_MUTED_TEXT,
                font_size: 11,
                bold: false,
                underline: false,
                align: TextAlign::Left,
            });
        }
        y += 14;
    }
    y += 6;

    for para in topic.paragraphs {
        for line in wrap_lines(para, max_chars) {
            if y + 12 >= rect.y && y < rect.bottom() - 8 {
                calls.push(DrawCall::Text {
                    rect: Rect::new(rect.x + pad, y, content_w, 12),
                    text: line,
                    color: COLOR_BLACK,
                    font_size: 11,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            y += 14;
        }
        y += 8;
    }

    if !topic.see_also.is_empty() {
        y += 4;
        if y + 14 >= rect.y && y < rect.bottom() - 8 {
            calls.push(DrawCall::Text {
                rect: Rect::new(rect.x + pad, y, content_w, 14),
                text: "Related Topics".to_string(),
                color: heading_color,
                font_size: 11,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
        }
        y += 18;

        for &target_id in topic.see_also {
            if let Some(linked) = find_topic(target_id) {
                let link_rect = Rect::new(rect.x + pad + 8, y, content_w - 8, 16);
                if link_rect.bottom() >= rect.y && link_rect.y < rect.bottom() - 6 {
                    calls.push(DrawCall::Text {
                        rect: link_rect,
                        text: format!("> {}", linked.title),
                        color: link_color,
                        font_size: 11,
                        bold: false,
                        underline: true,
                        align: TextAlign::Left,
                    });
                    hits.push(HitRegion {
                        rect: link_rect,
                        target: HitTarget::TopicLink(linked.id),
                    });
                }
                y += 18;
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
    for (label, bw, enabled, target) in buttons {
        let btn_rect = Rect::new(bx, 4, bw, 24);
        calls.push(DrawCall::FillRect {
            rect: btn_rect,
            color: COLOR_CLASSIC_FACE,
        });
        push_bevel_raised(calls, btn_rect);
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
                            if ry + 15 > inner.bottom() {
                                break;
                            }
                            let trow = Rect::new(inner.x + 14, ry, inner.w - 18, 15);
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
                            ry += 16;
                        }
                    }
                }
            }
            ClassicNavTab::Index => {
                calls.push(DrawCall::Text {
                    rect: Rect::new(inner.x, inner.y, inner.w, 12),
                    text: "Type in the keyword to find:".to_string(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                let input_rect = Rect::new(inner.x, inner.y + 15, inner.w, 20);
                calls.push(DrawCall::FillRect {
                    rect: input_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, input_rect);
                calls.push(DrawCall::Text {
                    rect: Rect::new(input_rect.x + 4, input_rect.y + 2, input_rect.w - 8, 16),
                    text: state.index_filter.clone(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                hits.push(HitRegion {
                    rect: input_rect,
                    target: HitTarget::SearchInput,
                });

                let list_rect = Rect::new(
                    inner.x,
                    inner.y + 40,
                    inner.w,
                    (inner.h - 40).max(30),
                );
                calls.push(DrawCall::FillRect {
                    rect: list_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, list_rect);

                let mut ry = list_rect.y + 4;
                for entry in filter_index_entries(&state.index_filter) {
                    if ry + 15 > list_rect.bottom() {
                        break;
                    }
                    let row = Rect::new(list_rect.x + 4, ry, list_rect.w - 8, 15);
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
                    ry += 16;
                }
            }
            ClassicNavTab::Search => {
                calls.push(DrawCall::Text {
                    rect: Rect::new(inner.x, inner.y, inner.w, 12),
                    text: "Type in the keyword to find:".to_string(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                let input_rect = Rect::new(inner.x, inner.y + 15, inner.w, 20);
                calls.push(DrawCall::FillRect {
                    rect: input_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, input_rect);
                calls.push(DrawCall::Text {
                    rect: Rect::new(input_rect.x + 4, input_rect.y + 2, input_rect.w - 8, 16),
                    text: state.search_query.clone(),
                    color: COLOR_BLACK,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                hits.push(HitRegion {
                    rect: input_rect,
                    target: HitTarget::SearchInput,
                });

                let go_rect = Rect::new(inner.x, inner.y + 39, 86, 20);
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
                    inner.y + 64,
                    inner.w,
                    (inner.h - 64).max(30),
                );
                calls.push(DrawCall::FillRect {
                    rect: list_rect,
                    color: COLOR_WHITE,
                });
                push_bevel_sunken(calls, list_rect);

                let mut ry = list_rect.y + 4;
                if state.search_results.is_empty() {
                    calls.push(DrawCall::Text {
                        rect: Rect::new(list_rect.x + 4, ry, list_rect.w - 8, 15),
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
                        if ry + 15 > list_rect.bottom() {
                            break;
                        }
                        let row = Rect::new(list_rect.x + 4, ry, list_rect.w - 8, 15);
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
                        ry += 16;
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
    push_bevel_sunken(calls, Rect::new(2, h - status_h + 2, w - 4, status_h - 4));
    calls.push(DrawCall::Text {
        rect: Rect::new(8, h - status_h + 4, w - 16, 12),
        text: state.status_message.clone(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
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
        rect: Rect::new(10, nav_bar_h + 10, 48, 16),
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
        color: COLOR_BLACK,
        thickness: 1,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(input_rect.x + 5, input_rect.y + 4, input_rect.w - 10, 14),
        text: state.search_query.clone(),
        color: COLOR_BLACK,
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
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
            rect: Rect::new(go_rect.right() + 12, nav_bar_h + 10, w - go_rect.right() - 22, 16),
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
                rect: Rect::new(right_x + 16, ry + 3, right_w - 32, 14),
                text: "Ask for assistance".to_string(),
                color: COLOR_WHITE,
                font_size: 11,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            ry += 26;

            for item in XP_ASSISTANCE_TASKS {
                if ry + 18 > h - 8 {
                    break;
                }
                let row = Rect::new(right_x + 14, ry, right_w - 24, 16);
                calls.push(DrawCall::Text {
                    rect: row,
                    text: format!("> {}", item.label),
                    color: COLOR_XP_LINK_BLUE,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                hits.push(HitRegion {
                    rect: row,
                    target: HitTarget::TopicLink(item.topic_id),
                });
                ry += 20;
            }

            ry += 10;
            if ry + 24 < h {
                calls.push(DrawCall::HorizontalGradient {
                    rect: Rect::new(right_x + 10, ry, right_w - 20, 20),
                    left: COLOR_XP_TOPPANE_LEFT,
                    right: COLOR_XP_TOPPANE_RIGHT,
                });
                calls.push(DrawCall::Text {
                    rect: Rect::new(right_x + 16, ry + 3, right_w - 32, 14),
                    text: "Pick a task".to_string(),
                    color: COLOR_WHITE,
                    font_size: 11,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
                ry += 26;

                for item in XP_PICK_A_TASK_ITEMS {
                    if ry + 18 > h - 8 {
                        break;
                    }
                    let row = Rect::new(right_x + 14, ry, right_w - 24, 16);
                    calls.push(DrawCall::Text {
                        rect: row,
                        text: format!("> {}", item.label),
                        color: COLOR_XP_LINK_BLUE,
                        font_size: 10,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                    hits.push(HitRegion {
                        rect: row,
                        target: HitTarget::TopicLink(item.topic_id),
                    });
                    ry += 20;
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
                rect: Rect::new(card.x + 8, card.y + 4, card.w - 16, 14),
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
                        let label = entry
                            .topic_id
                            .and_then(find_topic)
                            .map(|t| t.title)
                            .unwrap_or("Home");
                        let row = Rect::new(card.x + 6, cy, card.w - 12, 15);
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
                            rect: Rect::new(card.x + 8, cy, card.w - 16, 14),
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
                            let row = Rect::new(card.x + 6, cy, card.w - 12, 15);
                            calls.push(DrawCall::Text {
                                rect: row,
                                text: format!("> {}", hit.title),
                                color: COLOR_XP_LINK_BLUE,
                                font_size: 10,
                                bold: false,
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
                        if cy + 16 > card.bottom() - 4 {
                            break;
                        }
                        let row = Rect::new(card.x + 6, cy, card.w - 12, 15);
                        calls.push(DrawCall::Text {
                            rect: row,
                            text: format!("> {}", item.label),
                            color: COLOR_XP_LINK_BLUE,
                            font_size: 10,
                            bold: false,
                            underline: false,
                            align: TextAlign::Left,
                        });
                        hits.push(HitRegion {
                            rect: row,
                            target: HitTarget::TopicLink(item.topic_id),
                        });
                        cy += 18;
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
        calls.push(DrawCall::FillRect {
            rect,
            color: COLOR_WHITE,
        });
        calls.push(DrawCall::StrokeRect {
            rect,
            color: border,
            thickness: 1,
        });
        calls.push(DrawCall::Text {
            rect,
            text: label.to_string(),
            color: if enabled {
                COLOR_BLACK
            } else {
                COLOR_CLASSIC_DISABLED
            },
            font_size: 10,
            bold: false,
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
    let display_query = if state.search_query.is_empty() {
        "Search Help".to_string()
    } else {
        state.search_query.clone()
    };
    calls.push(DrawCall::Text {
        rect: Rect::new(pill_rect.x + 8, pill_rect.y + 4, pill_rect.w - 16, 16),
        text: display_query,
        color: if state.search_query.is_empty() {
            COLOR_MUTED_TEXT
        } else {
            COLOR_BLACK
        },
        font_size: 10,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });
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
            calls.push(DrawCall::Text {
                rect: Rect::new(16, body_rect.y + 12, w - 32, 18),
                text: heading.to_string(),
                color: accent,
                font_size: 14,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });

            let cols = if w >= 520 { 2 } else { 1 };
            let gap = 12;
            let card_w = (w - 32 - gap * (cols - 1)) / cols;
            let card_h = 64;
            let start_y = body_rect.y + 38;

            for (idx, cat) in HELP_CATEGORIES.iter().enumerate() {
                let col = (idx as i32) % cols;
                let row = (idx as i32) / cols;
                let cx = 16 + col * (card_w + gap);
                let cy = start_y + row * (card_h + gap);
                if cy + card_h > h - 6 {
                    break;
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
                    rect: Rect::new(card.x + 10, card.y + 8, card.w - 20, 16),
                    text: cat.modern_title.to_string(),
                    color: accent,
                    font_size: 11,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
                calls.push(DrawCall::Text {
                    rect: Rect::new(card.x + 10, card.y + 28, card.w - 20, 26),
                    text: cat.short_desc.to_string(),
                    color: COLOR_MUTED_TEXT,
                    font_size: 9,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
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
            calls.push(DrawCall::Text {
                rect: Rect::new(16, body_rect.y + 12, w - 32, 18),
                text: cat_title.to_string(),
                color: accent,
                font_size: 14,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            let mut y = body_rect.y + 40;
            for topic in topics_in_category(cat_id) {
                if y + 34 > h - 8 {
                    break;
                }
                let row = Rect::new(16, y, w - 32, 16);
                calls.push(DrawCall::Text {
                    rect: row,
                    text: format!("> {}", topic.title),
                    color: accent,
                    font_size: 11,
                    bold: true,
                    underline: true,
                    align: TextAlign::Left,
                });
                hits.push(HitRegion {
                    rect: row,
                    target: HitTarget::TopicLink(topic.id),
                });
                calls.push(DrawCall::Text {
                    rect: Rect::new(28, y + 17, w - 44, 14),
                    text: topic.summary.to_string(),
                    color: COLOR_MUTED_TEXT,
                    font_size: 10,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                y += 38;
            }
        }
        ModernViewMode::SearchResults => {
            calls.push(DrawCall::Text {
                rect: Rect::new(16, body_rect.y + 12, w - 32, 18),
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
            let mut y = body_rect.y + 40;
            if state.search_results.is_empty() {
                calls.push(DrawCall::Text {
                    rect: Rect::new(16, y, w - 32, 16),
                    text: "No help articles matched your search query.".to_string(),
                    color: COLOR_MUTED_TEXT,
                    font_size: 11,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
            } else {
                for hit in &state.search_results {
                    if y + 34 > h - 8 {
                        break;
                    }
                    let row = Rect::new(16, y, w - 32, 16);
                    calls.push(DrawCall::Text {
                        rect: row,
                        text: format!("> {} [{}]", hit.title, hit.category_title),
                        color: accent,
                        font_size: 11,
                        bold: true,
                        underline: true,
                        align: TextAlign::Left,
                    });
                    hits.push(HitRegion {
                        rect: row,
                        target: HitTarget::TopicLink(hit.topic_id),
                    });
                    calls.push(DrawCall::Text {
                        rect: Rect::new(28, y + 17, w - 44, 14),
                        text: hit.snippet.to_string(),
                        color: COLOR_MUTED_TEXT,
                        font_size: 10,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                    y += 38;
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
                underline,
                align,
                ..
            } => draw_text_5x7(&mut buf, w, h, *rect, text, *color, *underline, *align),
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
fn draw_text_5x7(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    text: &str,
    color: Rgba,
    underline: bool,
    align: TextAlign,
) {
    if rect.is_empty() || text.is_empty() {
        return;
    }
    let char_w = 6;
    let total_w = (text.chars().count() as i32) * char_w;
    let start_x = match align {
        TextAlign::Left => rect.x,
        TextAlign::Center => rect.x + ((rect.w - total_w) / 2).max(0),
        TextAlign::Right => (rect.right() - total_w).max(rect.x),
    };
    let mut cx = start_x;
    let cy = rect.y + ((rect.h - 7) / 2).max(0);
    for ch in text.chars() {
        if cx + 5 > rect.right() {
            break;
        }
        let glyph = glyph_5x7(ch);
        for (row_idx, bits) in glyph.iter().enumerate() {
            for col_idx in 0..5 {
                if (bits >> (4 - col_idx)) & 1 != 0 {
                    put_pixel(buf, w, h, cx + col_idx, cy + row_idx as i32, color);
                }
            }
        }
        cx += char_w;
    }
    if underline && cx > start_x {
        draw_line(buf, w, h, start_x, cy + 8, cx - 2, cy + 8, color);
    }
}

fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0E],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x06, 0x08, 0x10, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        ':' => [0x00, 0x04, 0x04, 0x00, 0x04, 0x04, 0x00],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        '/' => [0x01, 0x01, 0x02, 0x04, 0x08, 0x10, 0x10],
        '\\' => [0x10, 0x10, 0x08, 0x04, 0x02, 0x01, 0x01],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        '>' => [0x10, 0x08, 0x04, 0x02, 0x04, 0x08, 0x10],
        '<' => [0x02, 0x04, 0x08, 0x10, 0x08, 0x04, 0x02],
        '[' => [0x0E, 0x08, 0x08, 0x08, 0x08, 0x08, 0x0E],
        ']' => [0x0E, 0x02, 0x02, 0x02, 0x02, 0x02, 0x0E],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '?' => [0x0E, 0x11, 0x01, 0x06, 0x04, 0x00, 0x04],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '*' => [0x00, 0x04, 0x15, 0x0E, 0x15, 0x04, 0x00],
        '"' => [0x0A, 0x0A, 0x00, 0x00, 0x00, 0x00, 0x00],
        '\'' => [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        _ => [0x00, 0x0E, 0x11, 0x02, 0x04, 0x00, 0x04],
    }
}
