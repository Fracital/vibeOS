//! Draw-call emission and software RGBA32 renderer for Windows Control Panel.
//!
//! PORT-REF: control.exe:shell32/cpview.cpp:CCplView::_CreateCategoryElement
//! PORT-REF: control.exe:shell32/cpuiele.cpp:CCplLinkElement::Paint
//! PORT-REF: control.exe:shell32/ctrlfldr.cpp:CControlPanelViewCallback::MessageSFVCB

use super::applets::icon_asset_path;
use super::layout::{
    compute_layout, ControlPanelBodyLayout, ModernHeaderLayout, XpCommonTasksPane,
};
use super::{ControlPanelEdition, ControlPanelState, Rect, Rgba};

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

fn emit_xp_tasks_pane(calls: &mut Vec<DrawCall>, pane: &XpCommonTasksPane) {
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
            calls.push(DrawCall::Text {
                rect: link.rect,
                text: link.label.to_string(),
                color: COLOR_XP_LINK,
                font_size: 11,
                bold: false,
                underline: false,
                align: TextAlign::Left,
            });
        }
    }
}

fn emit_modern_header(
    calls: &mut Vec<DrawCall>,
    edition: ControlPanelEdition,
    header: &ModernHeaderLayout,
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
        calls.push(DrawCall::Text {
            rect: back_rect,
            text: "Control Panel Home".to_string(),
            color: COLOR_MODERN_TASK_BLUE,
            font_size: 11,
            bold: false,
            underline: false,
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

    calls.push(DrawCall::FillRect {
        rect: header.view_by_button_rect,
        color: Rgba::from_hex(0xF5F5F5),
    });
    calls.push(DrawCall::StrokeRect {
        rect: header.view_by_button_rect,
        color: COLOR_MODERN_BORDER,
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
            calls.push(DrawCall::Text {
                rect: Rect::new(opt.rect.x + 8, opt.rect.y + 4, opt.rect.w - 12, 16),
                text: opt.label.to_string(),
                color: COLOR_BLACK,
                font_size: 11,
                bold: false,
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
                emit_xp_tasks_pane(&mut calls, pane);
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
                emit_xp_tasks_pane(&mut calls, pane);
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
            emit_xp_tasks_pane(&mut calls, tasks_pane);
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
                calls.push(DrawCall::Icon {
                    rect: cat.icon_rect,
                    path: icon_asset_path(edition, cat.icon_stem, 32),
                    stem: cat.icon_stem,
                    size: 48,
                });
                calls.push(DrawCall::Text {
                    rect: cat.label_rect,
                    text: cat.title.to_string(),
                    color: COLOR_XP_LINK,
                    font_size: 12,
                    bold: true,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
        }

        ControlPanelBodyLayout::XpCategoryDetail {
            tasks_pane,
            content_rect,
            detail,
        } => {
            emit_xp_tasks_pane(&mut calls, tasks_pane);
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
                stem: detail.banner_icon_stem,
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
                calls.push(DrawCall::Text {
                    rect: task.rect,
                    text: task.title.to_string(),
                    color: COLOR_XP_LINK,
                    font_size: 11,
                    bold: false,
                    underline: false,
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
                    underline: false,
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
                calls.push(DrawCall::Icon {
                    rect: cat.icon_rect,
                    path: icon_asset_path(edition, cat.icon_stem, 32),
                    stem: cat.icon_stem,
                    size: 48,
                });
                calls.push(DrawCall::Text {
                    rect: cat.title_rect,
                    text: cat.title.to_string(),
                    color: COLOR_MODERN_CATEGORY_GREEN,
                    font_size: 14,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
                for task in &cat.tasks {
                    calls.push(DrawCall::Text {
                        rect: task.rect,
                        text: task.title.to_string(),
                        color: COLOR_MODERN_TASK_BLUE,
                        font_size: 11,
                        bold: false,
                        underline: false,
                        align: TextAlign::Left,
                    });
                }
            }
            emit_modern_header(&mut calls, edition, header);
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
                stem: detail.icon_stem,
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
                calls.push(DrawCall::Text {
                    rect: task.rect,
                    text: task.title.to_string(),
                    color: COLOR_MODERN_TASK_BLUE,
                    font_size: 11,
                    bold: false,
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            for app in &detail.applets {
                let selected = state.selected_applet.as_deref() == Some(app.applet_id);
                if selected {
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
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            emit_modern_header(&mut calls, edition, header);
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
                if selected {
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
                    underline: false,
                    align: TextAlign::Left,
                });
            }
            emit_modern_header(&mut calls, edition, header);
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
                draw_icon_badge(&mut buf, w, h, *rect, stem);
            }
            DrawCall::Text {
                rect,
                text,
                color,
                align,
                ..
            } => {
                draw_text_5x7(&mut buf, w, h, *rect, text, *color, *align);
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

fn draw_icon_badge(buf: &mut [u8], w: usize, h: usize, rect: Rect, stem: &str) {
    let mut hash: u32 = 2166136261;
    for b in stem.bytes() {
        hash ^= b as u32;
        hash = hash.wrapping_mul(16777619);
    }
    let accent = Rgba::rgb(
        64 + ((hash & 0x7F) as u8),
        80 + (((hash >> 8) & 0x7F) as u8),
        112 + (((hash >> 16) & 0x7F) as u8),
    );
    let inner = Rect::new(rect.x + 2, rect.y + 2, (rect.w - 4).max(1), (rect.h - 4).max(1));
    fill_rect(buf, w, h, inner, accent);
    let highlight = accent.lerp(COLOR_WHITE, 128);
    fill_rect(
        buf,
        w,
        h,
        Rect::new(inner.x + 2, inner.y + 2, (inner.w - 4).max(1), (inner.h / 3).max(1)),
        highlight,
    );
}

fn draw_text_5x7(
    buf: &mut [u8],
    w: usize,
    h: usize,
    rect: Rect,
    text: &str,
    color: Rgba,
    align: TextAlign,
) {
    if rect.is_empty() || text.is_empty() {
        return;
    }
    let char_w = 6;
    let total_w = (text.chars().count() as i32) * char_w;
    let mut cx = match align {
        TextAlign::Left => rect.x,
        TextAlign::Center => rect.x + ((rect.w - total_w) / 2).max(0),
        TextAlign::Right => (rect.right() - total_w).max(rect.x),
    };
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
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '>' => [0x10, 0x08, 0x04, 0x02, 0x04, 0x08, 0x10],
        '\'' => [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
        ' ' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00],
        _ => [0x00, 0x0E, 0x11, 0x02, 0x04, 0x00, 0x04],
    }
}
