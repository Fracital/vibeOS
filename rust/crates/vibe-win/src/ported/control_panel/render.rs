//! Draw-call emission and software RGBA32 renderer for Windows Control Panel.
//!
//! PORT-REF: control.exe:shell32/cpview.cpp:CCplView::_CreateCategoryElement
//! PORT-REF: control.exe:shell32/cpuiele.cpp:CCplLinkElement::Paint
//! PORT-REF: control.exe:shell32/ctrlfldr.cpp:CControlPanelViewCallback::MessageSFVCB

use super::applets::icon_asset_path;
use super::icons::draw_control_panel_icon;
use super::layout::{
    compute_layout, ControlPanelBodyLayout, HitTarget, ModernHeaderLayout, XpCommonTasksPane,
};
use super::{ControlPanelEdition, ControlPanelState, ControlPanelViewMode, Rect, Rgba};

/// Semantic vector icon stem for each of the 10 Windows XP Control Panel categories.
fn xp_category_vector_stem(category_index: usize, fallback: &'static str) -> &'static str {
    match category_index {
        0 => "category-appearance",
        1 => "category-network-internet",
        2 => "category-programs",
        3 => "category-sounds",
        4 => "category-performance",
        5 => "category-printers-hardware",
        6 => "category-user-accounts",
        7 => "category-clock-region",
        8 => "category-accessibility",
        9 => "category-security-center",
        _ => fallback,
    }
}

/// Semantic vector icon stem for each of the 8 Modern (Win7/8.1/10/11) Control Panel categories.
fn modern_category_vector_stem(category_index: usize, fallback: &'static str) -> &'static str {
    match category_index {
        0 => "category-system-security",
        1 => "category-network-internet",
        2 => "category-hardware-sound",
        3 => "category-programs",
        4 => "category-user-accounts",
        5 => "category-appearance",
        6 => "category-clock-region",
        7 => "category-accessibility",
        _ => fallback,
    }
}

/// Horizontal text alignment for draw calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextAlign {
    Left,
    Center,
    Right,
}

/// Platform-independent 2D draw call emitted by Control Panel.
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
    Icon {
        rect: Rect,
        path: String,
        stem: &'static str,
        size: u16,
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

/// Authentic Windows Control Panel color constants.
pub const COLOR_WHITE: Rgba = Rgba::from_hex(0xFFFFFF);
pub const COLOR_BLACK: Rgba = Rgba::from_hex(0x000000);
pub const COLOR_CLASSIC_SELECTION: Rgba = Rgba::from_hex(0x0A246A);
pub const COLOR_CLASSIC_HEADER_FACE: Rgba = Rgba::from_hex(0xD4D0C8);
pub const COLOR_CLASSIC_HEADER_HILIGHT: Rgba = Rgba::from_hex(0xFFFFFF);
pub const COLOR_CLASSIC_HEADER_SHADOW: Rgba = Rgba::from_hex(0x808080);

/// Windows XP Luna Common Tasks pane and category palette.
pub const COLOR_XP_PANE_TOP: Rgba = Rgba::from_hex(0x7BA2E7);
pub const COLOR_XP_PANE_BOTTOM: Rgba = Rgba::from_hex(0x6375D6);
pub const COLOR_XP_CARD_HEADER_LEFT: Rgba = Rgba::from_hex(0xFFFFFF);
pub const COLOR_XP_CARD_HEADER_RIGHT: Rgba = Rgba::from_hex(0xC6D3F7);
pub const COLOR_XP_CARD_BODY: Rgba = Rgba::from_hex(0xD6DFF7);
pub const COLOR_XP_LINK: Rgba = Rgba::from_hex(0x215DC6);
pub const COLOR_XP_HEADING: Rgba = Rgba::from_hex(0x003399);
pub const COLOR_XP_BANNER_LEFT: Rgba = Rgba::from_hex(0x6375D6);
pub const COLOR_XP_BANNER_RIGHT: Rgba = Rgba::from_hex(0x7BA2E7);

/// Windows 7 / 8.1 / 10 / 11 Modern Control Panel palette.
pub const COLOR_MODERN_HEADER_WIN7: Rgba = Rgba::from_hex(0x003399);
pub const COLOR_MODERN_HEADER_WIN10: Rgba = Rgba::from_hex(0x0066CC);
pub const COLOR_MODERN_CATEGORY_GREEN: Rgba = Rgba::from_hex(0x006E12);
pub const COLOR_MODERN_TASK_BLUE: Rgba = Rgba::from_hex(0x0066CC);
pub const COLOR_MODERN_MUTED: Rgba = Rgba::from_hex(0x444444);
pub const COLOR_MODERN_BORDER: Rgba = Rgba::from_hex(0xABADB3);
pub const COLOR_MODERN_SELECTION: Rgba = Rgba::from_hex(0xCCE8FF);
pub const COLOR_MODERN_SELECTION_BORDER: Rgba = Rgba::from_hex(0x99D1FF);

fn is_task_hovered(hovered: Option<&HitTarget>, cpl_file: &str, applet_id: &str, title: &str) -> bool {
    matches!(
        hovered,
        Some(HitTarget::CategoryTask {
            cpl_file: h_cpl,
            applet_id: h_id,
            title: h_title,
            ..
        }) if *h_cpl == cpl_file && *h_id == applet_id && *h_title == title
    )
}

fn is_applet_hovered(hovered: Option<&HitTarget>, applet_id: &str) -> bool {
    matches!(
        hovered,
        Some(HitTarget::Applet { applet_id: h_id, .. }) if *h_id == applet_id
    )
}

fn emit_xp_tasks_pane(
    calls: &mut Vec<DrawCall>,
    pane: &XpCommonTasksPane,
    hovered: Option<&HitTarget>,
) {
    calls.push(DrawCall::VerticalGradient {
        rect: pane.pane_rect,
        top: COLOR_XP_PANE_TOP,
        bottom: COLOR_XP_PANE_BOTTOM,
    });
    calls.push(DrawCall::Line {
        x0: pane.pane_rect.right() - 1,
        y0: pane.pane_rect.y,
        x1: pane.pane_rect.right() - 1,
        y1: pane.pane_rect.bottom(),
        color: Rgba::from_hex(0x4E64C4),
    });

    for card in &pane.cards {
        calls.push(DrawCall::HorizontalGradient {
            rect: card.header_rect,
            left: COLOR_XP_CARD_HEADER_LEFT,
            right: COLOR_XP_CARD_HEADER_RIGHT,
        });
        calls.push(DrawCall::Text {
            rect: Rect::new(
                card.header_rect.x + 10,
                card.header_rect.y + 5,
                card.header_rect.w - 16,
                16,
            ),
            text: card.title.to_string(),
            color: COLOR_XP_LINK,
            font_size: 11,
            bold: true,
            underline: false,
            align: TextAlign::Left,
        });
        calls.push(DrawCall::FillRect {
            rect: card.body_rect,
            color: COLOR_XP_CARD_BODY,
        });
        calls.push(DrawCall::StrokeRect {
            rect: card.body_rect,
            color: COLOR_WHITE,
            thickness: 1,
        });
        for link in &card.links {
            let link_hovered = hovered == Some(&link.target);
            calls.push(DrawCall::Text {
                rect: link.rect,
                text: link.label.to_string(),
                color: COLOR_XP_LINK,
                font_size: 11,
                bold: false,
                underline: link_hovered,
                align: TextAlign::Left,
            });
        }
    }
}

fn emit_modern_header(
    calls: &mut Vec<DrawCall>,
    edition: ControlPanelEdition,
    current_view_mode: ControlPanelViewMode,
    header: &ModernHeaderLayout,
    hovered: Option<&HitTarget>,
) {
    calls.push(DrawCall::FillRect {
        rect: header.header_rect,
        color: COLOR_WHITE,
    });

    let heading_color = if edition == ControlPanelEdition::Win7 {
        COLOR_MODERN_HEADER_WIN7
    } else {
        COLOR_MODERN_HEADER_WIN10
    };

    if let Some(back_rect) = header.back_link_rect {
        let back_hovered = matches!(hovered, Some(HitTarget::BackToHome));
        calls.push(DrawCall::Text {
            rect: back_rect,
            text: "Control Panel Home".to_string(),
            color: COLOR_MODERN_TASK_BLUE,
            font_size: 11,
            bold: false,
            underline: back_hovered,
            align: TextAlign::Left,
        });
    }

    calls.push(DrawCall::Text {
        rect: header.title_rect,
        text: header.title_text.clone(),
        color: heading_color,
        font_size: 16,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    calls.push(DrawCall::Text {
        rect: header.view_by_label_rect,
        text: "View by:".to_string(),
        color: COLOR_MODERN_MUTED,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Right,
    });

    let btn_hovered = matches!(hovered, Some(HitTarget::ToggleViewDropdown));
    calls.push(DrawCall::FillRect {
        rect: header.view_by_button_rect,
        color: if btn_hovered || header.view_menu_rect.is_some() {
            COLOR_MODERN_SELECTION
        } else {
            Rgba::from_hex(0xF5F5F5)
        },
    });
    calls.push(DrawCall::StrokeRect {
        rect: header.view_by_button_rect,
        color: if btn_hovered || header.view_menu_rect.is_some() {
            COLOR_MODERN_SELECTION_BORDER
        } else {
            COLOR_MODERN_BORDER
        },
        thickness: 1,
    });
    calls.push(DrawCall::Text {
        rect: Rect::new(
            header.view_by_button_rect.x + 8,
            header.view_by_button_rect.y + 4,
            header.view_by_button_rect.w - 16,
            16,
        ),
        text: format!("{} v", header.view_by_current_label),
        color: COLOR_BLACK,
        font_size: 11,
        bold: false,
        underline: false,
        align: TextAlign::Left,
    });

    if let Some(menu_rect) = header.view_menu_rect {
        calls.push(DrawCall::FillRect {
            rect: menu_rect,
            color: COLOR_WHITE,
        });
        calls.push(DrawCall::StrokeRect {
            rect: menu_rect,
            color: COLOR_MODERN_BORDER,
            thickness: 1,
        });
        for opt in &header.view_menu_options {
            let opt_hovered = matches!(hovered, Some(HitTarget::SwitchView(m)) if *m == opt.mode);
            let opt_active = opt.mode == current_view_mode;
            if opt_hovered {
                calls.push(DrawCall::FillRect {
                    rect: Rect::new(opt.rect.x + 1, opt.rect.y, opt.rect.w - 2, opt.rect.h),
                    color: COLOR_MODERN_SELECTION,
                });
            }
            calls.push(DrawCall::Text {
                rect: Rect::new(opt.rect.x + 8, opt.rect.y + 4, opt.rect.w - 12, 16),
                text: opt.label.to_string(),
                color: COLOR_BLACK,
                font_size: 11,
                bold: opt_active,
                underline: false,
                align: TextAlign::Left,
            });
        }
    }
}

/// Emit the full sequence of platform-independent 2D draw calls for Control Panel.
///
/// PORT-REF: control.exe:shell32/cpview.cpp:CCplView::_CreateCategoryElement
pub fn emit_draw_calls(state: &ControlPanelState, viewport: Rect) -> Vec<DrawCall> {
    let layout = compute_layout(state, viewport);
    let mut calls = Vec::new();
    let edition = state.edition;
    let hovered = state.hovered_hit.as_ref();

    calls.push(DrawCall::FillRect {
        rect: viewport,
        color: COLOR_WHITE,
    });

    match &layout.body {
        ControlPanelBodyLayout::ClassicIcons {
            tasks_pane,
            list_rect,
            cells,
        } => {
            if let Some(pane) = tasks_pane {
                emit_xp_tasks_pane(&mut calls, pane, hovered);
            }
            calls.push(DrawCall::FillRect {
                rect: *list_rect,
                color: COLOR_WHITE,
            });
            for cell in cells {
                let selected = state.selected_applet.as_deref() == Some(cell.applet_id);
                if selected {
                    calls.push(DrawCall::FillRect {
                        rect: cell.label_rect,
                        color: COLOR_CLASSIC_SELECTION,
                    });
                }
                calls.push(DrawCall::Icon {
                    rect: cell.icon_rect,
                    path: icon_asset_path(edition, cell.icon_stem, 32),
                    stem: cell.icon_stem,
                    size: 32,
                });
                calls.push(DrawCall::Text {
                    rect: cell.label_rect,
                    text: cell.label.to_string(),
                    color: if selected { COLOR_WHITE } else { COLOR_BLACK },
                    font_size: 11,
                    bold: false,
                    underline: false,
                    align: TextAlign::Center,
                });
            }
        }

        ControlPanelBodyLayout::ClassicDetails {
            tasks_pane,
            list_rect,
            columns,
            rows,
        } => {
            if let Some(pane) = tasks_pane {
                emit_xp_tasks_pane(&mut calls, pane, hovered);
            }
            calls.push(DrawCall::FillRect {
                rect: *list_rect,
                color: COLOR_WHITE,
            });
            for col in columns {
                calls.push(DrawCall::FillRect {
                    rect: col.rect,
                    color: COLOR_CLASSIC_HEADER_FACE,
                });
                calls.push(DrawCall::Line {
                    x0: col.rect.x,
                    y0: col.rect.y,
                    x1: col.rect.right(),
                    y1: col.rect.y,
                    color: COLOR_CLASSIC_HEADER_HILIGHT,
                });
                calls.push(DrawCall::Line {
                    x0: col.rect.x,
                    y0: col.rect.bottom() - 1,
                    x1: col.rect.right(),
                    y1: col.rect.bottom() - 1,
                    color: COLOR_CLASSIC_HEADER_SHADOW,
                });
                calls.push(DrawCall::Line {
                    x0: col.rect.right() - 1,
                    y0: col.rect.y,
                    x1: col.rect.right() - 1,
                    y1: col.rect.bottom(),
                    color: COLOR_CLASSIC_HEADER_SHADOW,
                });
                calls.push(DrawCall::Text {
                    rect: Rect::new(col.rect.x + 6, col.rect.y + 4, col.rect.w - 10, 14),
                    text: col.title.to_string(),
                    color: COLOR_BLACK,
                    font_size: 11,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            for row in rows {
                let selected = state.selected_applet.as_deref() == Some(row.applet_id);
                if selected {
                    calls.push(DrawCall::FillRect {
                        rect: row.row_rect,
                        color: COLOR_CLASSIC_SELECTION,
                    });
                }
                let text_color = if selected { COLOR_WHITE } else { COLOR_BLACK };
                calls.push(DrawCall::Icon {
                    rect: row.icon_rect,
                    path: icon_asset_path(edition, row.icon_stem, 16),
                    stem: row.icon_stem,
                    size: 16,
                });
                calls.push(DrawCall::Text {
                    rect: row.name_rect,
                    text: row.name.to_string(),
                    color: text_color,
                    font_size: 11,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                calls.push(DrawCall::Text {
                    rect: row.comment_rect,
                    text: row.comment.to_string(),
                    color: text_color,
                    font_size: 11,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
        }

        ControlPanelBodyLayout::XpCategoryHome {
            tasks_pane,
            content_rect,
            directive_rect,
            directive_text,
            categories,
        } => {
            emit_xp_tasks_pane(&mut calls, tasks_pane, hovered);
            calls.push(DrawCall::FillRect {
                rect: *content_rect,
                color: COLOR_WHITE,
            });
            calls.push(DrawCall::Text {
                rect: *directive_rect,
                text: (*directive_text).to_string(),
                color: COLOR_XP_HEADING,
                font_size: 18,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            for cat in categories {
                let cat_hovered = matches!(hovered, Some(HitTarget::Category(idx)) if *idx == cat.category_index);
                calls.push(DrawCall::Icon {
                    rect: cat.icon_rect,
                    path: icon_asset_path(edition, cat.icon_stem, 32),
                    stem: xp_category_vector_stem(cat.category_index, cat.icon_stem),
                    size: 48,
                });
                calls.push(DrawCall::Text {
                    rect: cat.label_rect,
                    text: cat.title.to_string(),
                    color: COLOR_XP_LINK,
                    font_size: 12,
                    bold: true,
                    underline: cat_hovered,
                    align: TextAlign::Left,
                });
            }
        }

        ControlPanelBodyLayout::XpCategoryDetail {
            tasks_pane,
            content_rect,
            detail,
        } => {
            emit_xp_tasks_pane(&mut calls, tasks_pane, hovered);
            calls.push(DrawCall::FillRect {
                rect: *content_rect,
                color: COLOR_WHITE,
            });
            calls.push(DrawCall::HorizontalGradient {
                rect: detail.banner_rect,
                left: COLOR_XP_BANNER_LEFT,
                right: COLOR_XP_BANNER_RIGHT,
            });
            calls.push(DrawCall::Icon {
                rect: detail.banner_icon_rect,
                path: icon_asset_path(edition, detail.banner_icon_stem, 32),
                stem: xp_category_vector_stem(detail.category_index, detail.banner_icon_stem),
                size: 32,
            });
            calls.push(DrawCall::Text {
                rect: Rect::new(
                    detail.banner_icon_rect.right() + 10,
                    detail.banner_rect.y + 8,
                    detail.banner_rect.w - 60,
                    20,
                ),
                text: detail.banner_title.to_string(),
                color: COLOR_WHITE,
                font_size: 14,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });

            calls.push(DrawCall::Text {
                rect: detail.tasks_header_rect,
                text: detail.tasks_header_text.to_string(),
                color: COLOR_XP_HEADING,
                font_size: 12,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            for task in &detail.tasks {
                let task_hovered = is_task_hovered(hovered, task.cpl_file, task.applet_id, task.title);
                calls.push(DrawCall::Text {
                    rect: task.rect,
                    text: task.title.to_string(),
                    color: COLOR_XP_LINK,
                    font_size: 11,
                    bold: false,
                    underline: task_hovered,
                    align: TextAlign::Left,
                });
            }

            calls.push(DrawCall::Text {
                rect: detail.applets_header_rect,
                text: detail.applets_header_text.to_string(),
                color: COLOR_XP_HEADING,
                font_size: 12,
                bold: true,
                underline: false,
                align: TextAlign::Left,
            });
            for app in &detail.applets {
                let selected = state.selected_applet.as_deref() == Some(app.applet_id);
                let app_hovered = is_applet_hovered(hovered, app.applet_id);
                if selected {
                    calls.push(DrawCall::FillRect {
                        rect: app.cell_rect,
                        color: COLOR_MODERN_SELECTION,
                    });
                }
                calls.push(DrawCall::Icon {
                    rect: app.icon_rect,
                    path: icon_asset_path(edition, app.icon_stem, 32),
                    stem: app.icon_stem,
                    size: 32,
                });
                calls.push(DrawCall::Text {
                    rect: app.label_rect,
                    text: app.label.to_string(),
                    color: COLOR_XP_LINK,
                    font_size: 11,
                    bold: false,
                    underline: app_hovered,
                    align: TextAlign::Left,
                });
            }
        }

        ControlPanelBodyLayout::ModernCategoryHome {
            header,
            content_rect,
            categories,
        } => {
            calls.push(DrawCall::FillRect {
                rect: *content_rect,
                color: COLOR_WHITE,
            });
            for cat in categories {
                let cat_hovered = matches!(hovered, Some(HitTarget::Category(idx)) if *idx == cat.category_index);
                calls.push(DrawCall::Icon {
                    rect: cat.icon_rect,
                    path: icon_asset_path(edition, cat.icon_stem, 32),
                    stem: modern_category_vector_stem(cat.category_index, cat.icon_stem),
                    size: 48,
                });
                calls.push(DrawCall::Text {
                    rect: cat.title_rect,
                    text: cat.title.to_string(),
                    color: COLOR_MODERN_CATEGORY_GREEN,
                    font_size: 14,
                    bold: false,
                    underline: cat_hovered,
                    align: TextAlign::Left,
                });
                for task in &cat.tasks {
                    let task_hovered = is_task_hovered(hovered, task.cpl_file, task.applet_id, task.title);
                    calls.push(DrawCall::Text {
                        rect: task.rect,
                        text: task.title.to_string(),
                        color: COLOR_MODERN_TASK_BLUE,
                        font_size: 11,
                        bold: false,
                        underline: task_hovered,
                        align: TextAlign::Left,
                    });
                }
            }
            emit_modern_header(&mut calls, edition, state.view_mode, header, hovered);
        }

        ControlPanelBodyLayout::ModernCategoryDetail {
            header,
            content_rect,
            detail,
        } => {
            calls.push(DrawCall::FillRect {
                rect: *content_rect,
                color: COLOR_WHITE,
            });
            calls.push(DrawCall::Icon {
                rect: detail.icon_rect,
                path: icon_asset_path(edition, detail.icon_stem, 32),
                stem: modern_category_vector_stem(detail.category_index, detail.icon_stem),
                size: 48,
            });
            calls.push(DrawCall::Text {
                rect: detail.title_rect,
                text: detail.title.to_string(),
                color: COLOR_MODERN_CATEGORY_GREEN,
                font_size: 15,
                bold: false,
                underline: false,
                align: TextAlign::Left,
            });
            for task in &detail.tasks {
                let task_hovered = is_task_hovered(hovered, task.cpl_file, task.applet_id, task.title);
                calls.push(DrawCall::Text {
                    rect: task.rect,
                    text: task.title.to_string(),
                    color: COLOR_MODERN_TASK_BLUE,
                    font_size: 11,
                    bold: false,
                    underline: task_hovered,
                    align: TextAlign::Left,
                });
            }
            for app in &detail.applets {
                let selected = state.selected_applet.as_deref() == Some(app.applet_id);
                let app_hovered = is_applet_hovered(hovered, app.applet_id);
                if selected || app_hovered {
                    calls.push(DrawCall::FillRect {
                        rect: app.cell_rect,
                        color: COLOR_MODERN_SELECTION,
                    });
                    calls.push(DrawCall::StrokeRect {
                        rect: app.cell_rect,
                        color: COLOR_MODERN_SELECTION_BORDER,
                        thickness: 1,
                    });
                }
                calls.push(DrawCall::Icon {
                    rect: app.icon_rect,
                    path: icon_asset_path(edition, app.icon_stem, 32),
                    stem: app.icon_stem,
                    size: 32,
                });
                calls.push(DrawCall::Text {
                    rect: app.label_rect,
                    text: app.label.to_string(),
                    color: COLOR_MODERN_CATEGORY_GREEN,
                    font_size: 12,
                    bold: false,
                    underline: app_hovered,
                    align: TextAlign::Left,
                });
            }
            emit_modern_header(&mut calls, edition, state.view_mode, header, hovered);
        }

        ControlPanelBodyLayout::ModernIconGrid {
            header,
            content_rect,
            cells,
            ..
        } => {
            calls.push(DrawCall::FillRect {
                rect: *content_rect,
                color: COLOR_WHITE,
            });
            for cell in cells {
                let selected = state.selected_applet.as_deref() == Some(cell.applet_id);
                let cell_hovered = is_applet_hovered(hovered, cell.applet_id);
                if selected || cell_hovered {
                    calls.push(DrawCall::FillRect {
                        rect: cell.cell_rect,
                        color: COLOR_MODERN_SELECTION,
                    });
                    calls.push(DrawCall::StrokeRect {
                        rect: cell.cell_rect,
                        color: COLOR_MODERN_SELECTION_BORDER,
                        thickness: 1,
                    });
                }
                calls.push(DrawCall::Icon {
                    rect: cell.icon_rect,
                    path: icon_asset_path(edition, cell.icon_stem, cell.icon_size),
                    stem: cell.icon_stem,
                    size: cell.icon_size,
                });
                calls.push(DrawCall::Text {
                    rect: cell.label_rect,
                    text: cell.label.to_string(),
                    color: COLOR_BLACK,
                    font_size: 11,
                    bold: false,
                    underline: cell_hovered,
                    align: TextAlign::Left,
                });
            }
            emit_modern_header(&mut calls, edition, state.view_mode, header, hovered);
        }
    }

    calls
}

/// Software rasterizer producing a straight-alpha RGBA8 framebuffer (`width * height * 4` bytes).
pub fn render_control_panel_rgba32(
    state: &ControlPanelState,
    width: u32,
    height: u32,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut buf = vec![0xFFu8; w * h * 4];
    if w == 0 || h == 0 {
        return buf;
    }

    let viewport = Rect::new(0, 0, width as i32, height as i32);
    let calls = emit_draw_calls(state, viewport);

    for call in &calls {
        match call {
            DrawCall::FillRect { rect, color } => {
                fill_rect(&mut buf, w, h, *rect, *color);
            }
            DrawCall::VerticalGradient { rect, top, bottom } => {
                fill_vgrad(&mut buf, w, h, *rect, *top, *bottom);
            }
            DrawCall::HorizontalGradient { rect, left, right } => {
                fill_hgrad(&mut buf, w, h, *rect, *left, *right);
            }
            DrawCall::StrokeRect {
                rect,
                color,
                thickness,
            } => {
                let t = (*thickness).max(1);
                fill_rect(&mut buf, w, h, Rect::new(rect.x, rect.y, rect.w, t), *color);
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    Rect::new(rect.x, rect.bottom() - t, rect.w, t),
                    *color,
                );
                fill_rect(&mut buf, w, h, Rect::new(rect.x, rect.y, t, rect.h), *color);
                fill_rect(
                    &mut buf,
                    w,
                    h,
                    Rect::new(rect.right() - t, rect.y, t, rect.h),
                    *color,
                );
            }
            DrawCall::Line {
                x0,
                y0,
                x1,
                y1,
                color,
            } => {
                draw_line(&mut buf, w, h, *x0, *y0, *x1, *y1, *color);
            }
            DrawCall::Icon { rect, stem, .. } => {
                draw_control_panel_icon(&mut buf, w, h, *rect, stem);
            }
            DrawCall::Text {
                rect,
                text,
                color,
                font_size,
                bold,
                underline,
                align,
            } => {
                draw_text_in_rect(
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
                );
            }
        }
    }

    buf
}

fn put_pixel(buf: &mut [u8], w: usize, h: usize, x: i32, y: i32, c: Rgba) {
    if x < 0 || y < 0 || x >= w as i32 || y >= h as i32 {
        return;
    }
    let idx = ((y as usize) * w + (x as usize)) * 4;
    buf[idx] = c.r;
    buf[idx + 1] = c.g;
    buf[idx + 2] = c.b;
    buf[idx + 3] = c.a;
}

fn fill_rect(buf: &mut [u8], w: usize, h: usize, rect: Rect, c: Rgba) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);
    for y in y0..y1 {
        let row_off = (y as usize) * w * 4;
        for x in x0..x1 {
            let idx = row_off + (x as usize) * 4;
            buf[idx] = c.r;
            buf[idx + 1] = c.g;
            buf[idx + 2] = c.b;
            buf[idx + 3] = c.a;
        }
    }
}

fn fill_vgrad(buf: &mut [u8], w: usize, h: usize, rect: Rect, top: Rgba, bottom: Rgba) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);
    let span = (rect.h - 1).max(1) as u32;
    for y in y0..y1 {
        let t = (((y - rect.y).max(0) as u32 * 255) / span).min(255) as u8;
        let c = top.lerp(bottom, t);
        let row_off = (y as usize) * w * 4;
        for x in x0..x1 {
            let idx = row_off + (x as usize) * 4;
            buf[idx] = c.r;
            buf[idx + 1] = c.g;
            buf[idx + 2] = c.b;
            buf[idx + 3] = c.a;
        }
    }
}

fn fill_hgrad(buf: &mut [u8], w: usize, h: usize, rect: Rect, left: Rgba, right: Rgba) {
    if rect.is_empty() {
        return;
    }
    let x0 = rect.x.max(0).min(w as i32);
    let y0 = rect.y.max(0).min(h as i32);
    let x1 = rect.right().max(0).min(w as i32);
    let y1 = rect.bottom().max(0).min(h as i32);
    let span = (rect.w - 1).max(1) as u32;
    for x in x0..x1 {
        let t = (((x - rect.x).max(0) as u32 * 255) / span).min(255) as u8;
        let c = left.lerp(right, t);
        for y in y0..y1 {
            put_pixel(buf, w, h, x, y, c);
        }
    }
}

fn draw_line(buf: &mut [u8], w: usize, h: usize, x0: i32, y0: i32, x1: i32, y1: i32, c: Rgba) {
    let mut x = x0;
    let mut y = y0;
    let dx = (x1 - x0).abs();
    let dy = -(y1 - y0).abs();
    let sx = if x0 < x1 { 1 } else { -1 };
    let sy = if y0 < y1 { 1 } else { -1 };
    let mut err = dx + dy;
    loop {
        put_pixel(buf, w, h, x, y, c);
        if x == x1 && y == y1 {
            break;
        }
        let e2 = 2 * err;
        if e2 >= dy {
            err += dy;
            x += sx;
        }
        if e2 <= dx {
            err += dx;
            y += sy;
        }
    }
}

fn wrap_text_lines(
    text: &str,
    max_width: i32,
    style: crate::ported::text_render::TextStyle,
) -> Vec<String> {
    if max_width <= 0 {
        return vec![text.to_string()];
    }
    if crate::ported::text_render::measure_text_px(text, style) <= max_width {
        return vec![text.to_string()];
    }
    let mut lines: Vec<String> = Vec::new();
    let mut current = String::new();
    for word in text.split_whitespace() {
        if current.is_empty() {
            current.push_str(word);
        } else {
            let candidate = format!("{current} {word}");
            if crate::ported::text_render::measure_text_px(&candidate, style) <= max_width {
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
        lines.push(text.to_string());
    }
    lines
}

#[allow(clippy::too_many_arguments)]
fn draw_text_in_rect(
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
    let size_px = (font_size.clamp(10, 18)) as f32;
    let style = crate::ported::text_render::TextStyle {
        size_px,
        bold,
        italic: false,
        mono: false,
    };
    let line_h = (font_size.clamp(10, 18) as i32) + 3;
    let total_w = crate::ported::text_render::measure_text_px(text, style);
    let can_wrap = total_w > rect.w && rect.h >= line_h * 2 - 2;

    if !can_wrap {
        let cx = match align {
            TextAlign::Left => rect.x,
            TextAlign::Center => rect.x + ((rect.w - total_w) / 2).max(0),
            TextAlign::Right => (rect.right() - total_w).max(rect.x),
        };
        let cy = rect.y + ((rect.h - font_size as i32) / 2).max(0);
        crate::ported::text_render::draw_text_rgba32(
            buf,
            w,
            cx,
            cy,
            text,
            [color.r, color.g, color.b, color.a],
            style,
            rect.right(),
        );
        if underline {
            let ux1 = (cx + total_w).min(rect.right()) - 1;
            let uy = (cy + font_size as i32).min(rect.bottom() - 1);
            if ux1 >= cx {
                draw_line(buf, w, h, cx, uy, ux1, uy, color);
            }
        }
        return;
    }

    let lines = wrap_text_lines(text, rect.w, style);
    let max_lines = (rect.h / line_h).max(1) as usize;
    let visible = lines.len().min(max_lines);
    let block_h = (visible as i32) * line_h;
    let start_y = rect.y + ((rect.h - block_h) / 2).max(0);
    for (idx, line) in lines.iter().take(visible).enumerate() {
        let lw = crate::ported::text_render::measure_text_px(line, style);
        let cx = match align {
            TextAlign::Left => rect.x,
            TextAlign::Center => rect.x + ((rect.w - lw) / 2).max(0),
            TextAlign::Right => (rect.right() - lw).max(rect.x),
        };
        let cy = start_y + (idx as i32) * line_h;
        crate::ported::text_render::draw_text_rgba32(
            buf,
            w,
            cx,
            cy,
            line,
            [color.r, color.g, color.b, color.a],
            style,
            rect.right(),
        );
        if underline {
            let ux1 = (cx + lw).min(rect.right()) - 1;
            let uy = (cy + font_size as i32).min(rect.bottom() - 1);
            if ux1 >= cx {
                draw_line(buf, w, h, cx, uy, ux1, uy, color);
            }
        }
    }
}
