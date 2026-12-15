// PORT-REF: notepad.exe:notepad.rc:ID_MENUBAR
// PORT-REF: wordpad.exe:wordpad.rc:IDR_MAINFRAME

//! Exact per-edition Windows Notepad and WordPad visual, layout, and draw-call variants:
//! - Notepad: Classic 4/5-menu Win32 editions (Win 3.1 through Win 10) vs Win 11 Mica
//!   tabbed Notepad (`+` new tab button, `File | Edit | View` + gear Settings icon, and
//!   5-segment modern status bar `Ln X, Col Y | N characters | 100% | Windows (CRLF) | UTF-8`).
//! - WordPad: Classic Win 9x/2000/XP Standard + Formatting Toolbar + Ruler vs
//!   Win 7/8.1/10/11 Ribbon WordPad.

use super::{Canvas, Rect, Rgba};

/// Windows Notepad editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NotepadEdition {
    Win31,
    Win9x2k,
    WinXpLuna,
    Win7Aero,
    Win10,
    Win11Mica,
}

impl NotepadEdition {
    pub const ALL: [NotepadEdition; 6] = [
        NotepadEdition::Win31,
        NotepadEdition::Win9x2k,
        NotepadEdition::WinXpLuna,
        NotepadEdition::Win7Aero,
        NotepadEdition::Win10,
        NotepadEdition::Win11Mica,
    ];
}

/// Tab geometry in Win 11 Mica tabbed Notepad.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotepadTabSpec {
    pub index: usize,
    pub rect: Rect,
    pub close_rect: Rect,
    pub active: bool,
}

/// Complete computed Notepad chrome layout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NotepadLayout {
    pub edition: NotepadEdition,
    pub client_rect: Rect,
    pub chrome_bg: Rgba,
    pub editor_bg: Rgba,
    pub editor_fg: Rgba,
    pub tab_strip_rect: Option<Rect>,
    pub tabs: Vec<NotepadTabSpec>,
    pub new_tab_button_rect: Option<Rect>,
    pub menu_bar_rect: Rect,
    pub menu_items: &'static [&'static str],
    pub settings_gear_rect: Option<Rect>,
    pub editor_rect: Rect,
    pub status_bar_rect: Option<Rect>,
    pub status_segment_count: u8,
}

/// Computes the exact Notepad chrome layout for `edition` inside `client_rect`.
pub fn compute_notepad_layout(
    edition: NotepadEdition,
    client_rect: Rect,
    tab_count: usize,
) -> NotepadLayout {
    match edition {
        NotepadEdition::Win11Mica => compute_win11_notepad(client_rect, tab_count.max(1)),
        _ => compute_classic_notepad(edition, client_rect),
    }
}

fn compute_classic_notepad(edition: NotepadEdition, client_rect: Rect) -> NotepadLayout {
    let menu_h = 20.min(client_rect.h / 10).max(14);
    let has_status = !matches!(edition, NotepadEdition::Win31);
    let status_h = if has_status {
        20.min(client_rect.h / 10).max(14)
    } else {
        0
    };

    let menu_bar_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, menu_h);
    let status_bar_rect = if has_status {
        Some(Rect::new(
            client_rect.x,
            client_rect.bottom() - status_h,
            client_rect.w,
            status_h,
        ))
    } else {
        None
    };
    let editor_rect = Rect::new(
        client_rect.x,
        menu_bar_rect.bottom(),
        client_rect.w,
        (client_rect.h - menu_h - status_h).max(1),
    );

    let (chrome_bg, menu_items, status_segment_count) = match edition {
        NotepadEdition::Win31 => (
            Rgba::from_hex(0xFFFFFF),
            &["File", "Edit", "Search", "Help"][..],
            0,
        ),
        NotepadEdition::Win9x2k => (
            Rgba::from_hex(0xD4D0C8),
            &["File", "Edit", "Format", "View", "Help"][..],
            2,
        ),
        NotepadEdition::WinXpLuna => (
            Rgba::from_hex(0xECE9D8),
            &["File", "Edit", "Format", "View", "Help"][..],
            2,
        ),
        NotepadEdition::Win7Aero => (
            Rgba::from_hex(0xF5F6F7),
            &["File", "Edit", "Format", "View", "Help"][..],
            2,
        ),
        NotepadEdition::Win10 => (
            Rgba::from_hex(0xFFFFFF),
            &["File", "Edit", "Format", "View", "Help"][..],
            4,
        ),
        NotepadEdition::Win11Mica => unreachable!(),
    };

    NotepadLayout {
        edition,
        client_rect,
        chrome_bg,
        editor_bg: Rgba::from_hex(0xFFFFFF),
        editor_fg: Rgba::from_hex(0x000000),
        tab_strip_rect: None,
        tabs: Vec::new(),
        new_tab_button_rect: None,
        menu_bar_rect,
        menu_items,
        settings_gear_rect: None,
        editor_rect,
        status_bar_rect,
        status_segment_count,
    }
}

fn compute_win11_notepad(client_rect: Rect, tab_count: usize) -> NotepadLayout {
    let tab_h = 34.min(client_rect.h / 8).max(24);
    let menu_h = 28.min(client_rect.h / 10).max(20);
    let status_h = 26.min(client_rect.h / 10).max(18);

    let tab_strip_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, tab_h);
    let menu_bar_rect = Rect::new(client_rect.x, tab_strip_rect.bottom(), client_rect.w, menu_h);
    let status_bar_rect = Rect::new(
        client_rect.x,
        client_rect.bottom() - status_h,
        client_rect.w,
        status_h,
    );
    let editor_rect = Rect::new(
        client_rect.x,
        menu_bar_rect.bottom(),
        client_rect.w,
        (status_bar_rect.y - menu_bar_rect.bottom()).max(1),
    );

    let new_btn_w = 28.min(client_rect.w / 10).max(20);
    let avail_tabs_w = (client_rect.w - new_btn_w - 16).max(40);
    let tab_w = (avail_tabs_w / (tab_count as i32)).clamp(48, 180);
    let mut tabs = Vec::with_capacity(tab_count);
    let mut tx = tab_strip_rect.x + 8;
    for idx in 0..tab_count {
        if tx + tab_w > tab_strip_rect.right() - new_btn_w - 4 {
            break;
        }
        let rect = Rect::new(tx, tab_strip_rect.y + 4, tab_w - 4, tab_h - 4);
        let close_rect = Rect::new(rect.right() - 18, rect.y + (rect.h - 14).max(0) / 2, 14, 14);
        tabs.push(NotepadTabSpec {
            index: idx,
            rect,
            close_rect,
            active: idx == 0,
        });
        tx += tab_w;
    }

    let new_tab_button_rect = Rect::new(
        tx + 2,
        tab_strip_rect.y + (tab_h - 22).max(0) / 2,
        new_btn_w,
        22.min(tab_h - 4),
    );

    let gear_size = (menu_h - 6).clamp(16, 24);
    let settings_gear_rect = Rect::new(
        menu_bar_rect.right() - gear_size - 8,
        menu_bar_rect.y + (menu_h - gear_size) / 2,
        gear_size,
        gear_size,
    );

    NotepadLayout {
        edition: NotepadEdition::Win11Mica,
        client_rect,
        chrome_bg: Rgba::from_hex(0xF3F3F3),
        editor_bg: Rgba::from_hex(0xFFFFFF),
        editor_fg: Rgba::from_hex(0x1A1A1A),
        tab_strip_rect: Some(tab_strip_rect),
        tabs,
        new_tab_button_rect: Some(new_tab_button_rect),
        menu_bar_rect,
        menu_items: &["File", "Edit", "View"],
        settings_gear_rect: Some(settings_gear_rect),
        editor_rect,
        status_bar_rect: Some(status_bar_rect),
        status_segment_count: 5,
    }
}

/// Formats the authentic per-edition Notepad status bar text.
pub fn format_notepad_status_bar(
    edition: NotepadEdition,
    line: usize,
    col: usize,
    char_count: usize,
    zoom_pct: u16,
    eol: &str,
    encoding: &str,
) -> String {
    match edition {
        NotepadEdition::Win31 => String::new(),
        NotepadEdition::Win9x2k | NotepadEdition::WinXpLuna | NotepadEdition::Win7Aero => {
            format!("Ln {}, Col {}", line, col)
        }
        NotepadEdition::Win10 => {
            format!("Ln {}, Col {} | {}% | {} | {}", line, col, zoom_pct, eol, encoding)
        }
        NotepadEdition::Win11Mica => format!(
            "Ln {}, Col {} | {} characters | {}% | {} | {}",
            line, col, char_count, zoom_pct, eol, encoding
        ),
    }
}

/// Renders a Notepad edition variant into an RGBA32 framebuffer (`width * height * 4`).
pub fn render_notepad_variant_rgba32(
    layout: &NotepadLayout,
    tab_title: &str,
    status_text: &str,
    pixels: &mut [u8],
    width: u32,
    height: u32,
) {
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || pixels.len() < expected {
        return;
    }

    let mut canvas = Canvas::new(pixels, width as i32, height as i32);
    canvas.fill_rect(layout.client_rect, layout.chrome_bg);

    // Optional Win 11 Mica tab strip.
    if let Some(strip_r) = layout.tab_strip_rect {
        canvas.fill_rect(strip_r, Rgba::from_hex(0xECECEC));
        for tab in &layout.tabs {
            let bg = if tab.active {
                Rgba::from_hex(0xF9F9F9)
            } else {
                Rgba::from_hex(0xE6E6E6)
            };
            canvas.fill_rounded_rect(tab.rect, 6, bg);
            canvas.stroke_rounded_rect(tab.rect, 6, Rgba::from_hex(0xD5D5D5));
            let ty = tab.rect.y + (tab.rect.h - 7).max(0) / 2;
            canvas.draw_text(tab.rect.x + 8, ty, tab_title, Rgba::from_hex(0x1A1A1A), 1);
            let cx = tab.close_rect.x + 4;
            let cy = tab.close_rect.y + 3;
            canvas.draw_text(cx, cy, "x", Rgba::from_hex(0x555555), 1);
        }
        if let Some(plus_r) = layout.new_tab_button_rect {
            canvas.fill_rounded_rect(plus_r, 4, Rgba::from_hex(0xF3F3F3));
            let px = plus_r.x + (plus_r.w - 5).max(0) / 2;
            let py = plus_r.y + (plus_r.h - 7).max(0) / 2;
            canvas.draw_text(px, py, "+", Rgba::from_hex(0x1A1A1A), 1);
        }
    }

    // Menu bar (+ optional Win 11 gear Settings icon).
    canvas.fill_rect(layout.menu_bar_rect, layout.chrome_bg);
    canvas.draw_hline(
        layout.menu_bar_rect.x,
        layout.menu_bar_rect.right() - 1,
        layout.menu_bar_rect.bottom() - 1,
        Rgba::from_hex(0xD8D8D8),
    );
    let mut mx = layout.menu_bar_rect.x + 8;
    let my = layout.menu_bar_rect.y + (layout.menu_bar_rect.h - 7).max(0) / 2;
    for item in layout.menu_items {
        canvas.draw_text(mx, my, item, Rgba::from_hex(0x1A1A1A), 1);
        mx += (item.chars().count() as i32) * 6 + 14;
    }
    if let Some(gear_r) = layout.settings_gear_rect {
        canvas.stroke_rounded_rect(gear_r.inset(3, 3), 4, Rgba::from_hex(0x333333));
        let gx = gear_r.x + (gear_r.w - 5).max(0) / 2;
        let gy = gear_r.y + (gear_r.h - 7).max(0) / 2;
        canvas.draw_text(gx, gy, "*", Rgba::from_hex(0x333333), 1);
    }

    // Editor body.
    canvas.fill_rect(layout.editor_rect, layout.editor_bg);

    // Optional bottom status bar.
    if let Some(st_r) = layout.status_bar_rect {
        canvas.fill_rect(st_r, layout.chrome_bg);
        canvas.draw_hline(st_r.x, st_r.right() - 1, st_r.y, Rgba::from_hex(0xD0D0D0));
        let sy = st_r.y + (st_r.h - 7).max(0) / 2;
        canvas.draw_text(st_r.x + 8, sy, status_text, Rgba::from_hex(0x333333), 1);
    }
}

/// Windows WordPad editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WordPadEdition {
    Win9x2k,
    WinXpLuna,
    Win7Aero,
    Win81Metro,
    Win10,
    Win11,
}

impl WordPadEdition {
    pub const ALL: [WordPadEdition; 6] = [
        WordPadEdition::Win9x2k,
        WordPadEdition::WinXpLuna,
        WordPadEdition::Win7Aero,
        WordPadEdition::Win81Metro,
        WordPadEdition::Win10,
        WordPadEdition::Win11,
    ];
}

/// Top-level WordPad chrome architecture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WordPadChromeKind {
    ClassicToolbarsAndRuler,
    RibbonAndRuler,
}

/// Complete computed WordPad chrome layout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WordPadLayout {
    pub edition: WordPadEdition,
    pub kind: WordPadChromeKind,
    pub client_rect: Rect,
    pub chrome_bg: Rgba,
    pub workspace_bg: Rgba,
    pub menu_or_tab_rect: Rect,
    pub menu_or_tab_items: &'static [&'static str],
    pub standard_toolbar_rect: Option<Rect>,
    pub format_toolbar_rect: Option<Rect>,
    pub ribbon_rect: Option<Rect>,
    pub ribbon_groups: &'static [&'static str],
    pub ruler_rect: Rect,
    pub document_rect: Rect,
    pub status_bar_rect: Rect,
}

/// Computes the exact WordPad chrome layout for `edition` inside `client_rect`.
pub fn compute_wordpad_layout(edition: WordPadEdition, client_rect: Rect) -> WordPadLayout {
    match edition {
        WordPadEdition::Win9x2k | WordPadEdition::WinXpLuna => {
            let menu_h = 20.min(client_rect.h / 12).max(14);
            let tb_h = 26.min(client_rect.h / 10).max(18);
            let fmt_h = 26.min(client_rect.h / 10).max(18);
            let ruler_h = 20.min(client_rect.h / 12).max(14);
            let status_h = 20.min(client_rect.h / 12).max(14);

            let menu_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, menu_h);
            let std_tb = Rect::new(client_rect.x, menu_rect.bottom(), client_rect.w, tb_h);
            let fmt_tb = Rect::new(client_rect.x, std_tb.bottom(), client_rect.w, fmt_h);
            let ruler_rect = Rect::new(client_rect.x, fmt_tb.bottom(), client_rect.w, ruler_h);
            let status_rect = Rect::new(
                client_rect.x,
                client_rect.bottom() - status_h,
                client_rect.w,
                status_h,
            );
            let doc_rect = Rect::new(
                client_rect.x,
                ruler_rect.bottom(),
                client_rect.w,
                (status_rect.y - ruler_rect.bottom()).max(1),
            );

            let chrome_bg = if edition == WordPadEdition::WinXpLuna {
                Rgba::from_hex(0xECE9D8)
            } else {
                Rgba::from_hex(0xD4D0C8)
            };

            WordPadLayout {
                edition,
                kind: WordPadChromeKind::ClassicToolbarsAndRuler,
                client_rect,
                chrome_bg,
                workspace_bg: Rgba::from_hex(0xFFFFFF),
                menu_or_tab_rect: menu_rect,
                menu_or_tab_items: &["File", "Edit", "View", "Insert", "Format", "Help"],
                standard_toolbar_rect: Some(std_tb),
                format_toolbar_rect: Some(fmt_tb),
                ribbon_rect: None,
                ribbon_groups: &[],
                ruler_rect,
                document_rect: doc_rect,
                status_bar_rect: status_rect,
            }
        }
        WordPadEdition::Win7Aero
        | WordPadEdition::Win81Metro
        | WordPadEdition::Win10
        | WordPadEdition::Win11 => {
            let tab_h = 24.min(client_rect.h / 12).max(16);
            let ribbon_h = 90.min(client_rect.h / 4).max(52);
            let ruler_h = 20.min(client_rect.h / 12).max(14);
            let status_h = 22.min(client_rect.h / 12).max(16);

            let tab_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, tab_h);
            let ribbon_rect = Rect::new(client_rect.x, tab_rect.bottom(), client_rect.w, ribbon_h);
            let ruler_rect =
                Rect::new(client_rect.x, ribbon_rect.bottom(), client_rect.w, ruler_h);
            let status_rect = Rect::new(
                client_rect.x,
                client_rect.bottom() - status_h,
                client_rect.w,
                status_h,
            );
            let doc_rect = Rect::new(
                client_rect.x,
                ruler_rect.bottom(),
                client_rect.w,
                (status_rect.y - ruler_rect.bottom()).max(1),
            );

            let (chrome_bg, workspace_bg) = match edition {
                WordPadEdition::Win7Aero => (Rgba::from_hex(0xDFE9F5), Rgba::from_hex(0xC5D4E8)),
                WordPadEdition::Win81Metro => (Rgba::from_hex(0xF5F6F7), Rgba::from_hex(0xD8E2EF)),
                WordPadEdition::Win10 => (Rgba::from_hex(0xF5F6F7), Rgba::from_hex(0xE0E5EC)),
                WordPadEdition::Win11 => (Rgba::from_hex(0xF3F3F3), Rgba::from_hex(0xE8E8E8)),
                _ => unreachable!(),
            };

            WordPadLayout {
                edition,
                kind: WordPadChromeKind::RibbonAndRuler,
                client_rect,
                chrome_bg,
                workspace_bg,
                menu_or_tab_rect: tab_rect,
                menu_or_tab_items: &["File", "Home", "View"],
                standard_toolbar_rect: None,
                format_toolbar_rect: None,
                ribbon_rect: Some(ribbon_rect),
                ribbon_groups: &["Clipboard", "Font", "Paragraph", "Insert", "Editing"],
                ruler_rect,
                document_rect: doc_rect,
                status_bar_rect: status_rect,
            }
        }
    }
}

/// Renders a WordPad edition variant into an RGBA32 framebuffer (`width * height * 4`).
pub fn render_wordpad_variant_rgba32(
    layout: &WordPadLayout,
    pixels: &mut [u8],
    width: u32,
    height: u32,
) {
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || pixels.len() < expected {
        return;
    }

    let mut canvas = Canvas::new(pixels, width as i32, height as i32);
    canvas.fill_rect(layout.client_rect, layout.chrome_bg);

    // Menu bar / Ribbon tab bar.
    canvas.fill_rect(layout.menu_or_tab_rect, layout.chrome_bg);
    let mut cx = layout.menu_or_tab_rect.x + 8;
    let ty = layout.menu_or_tab_rect.y + (layout.menu_or_tab_rect.h - 7).max(0) / 2;
    for item in layout.menu_or_tab_items {
        canvas.draw_text(cx, ty, item, Rgba::from_hex(0x1A1A1A), 1);
        cx += (item.chars().count() as i32) * 6 + 14;
    }

    if let Some(std_tb) = layout.standard_toolbar_rect {
        canvas.fill_rect(std_tb, layout.chrome_bg);
        canvas.draw_hline(std_tb.x, std_tb.right() - 1, std_tb.bottom() - 1, Rgba::from_hex(0xA0A0A0));
        let mut bx = std_tb.x + 6;
        for kind in 0..7 {
            let br = Rect::new(bx, std_tb.y + 3, 22, (std_tb.h - 6).max(16));
            if br.right() > std_tb.right() - 4 {
                break;
            }
            canvas.fill_rect(br, Rgba::from_hex(0xF6F6F2));
            canvas.draw_bevel_raised(br);
            draw_wordpad_std_icon(&mut canvas, br, kind);
            bx += 25;
            if kind == 2 || kind == 3 {
                canvas.draw_vline(bx, std_tb.y + 4, std_tb.bottom() - 5, Rgba::from_hex(0xB4B4AC));
                bx += 5;
            }
        }
    }
    if let Some(fmt_tb) = layout.format_toolbar_rect {
        canvas.fill_rect(fmt_tb, layout.chrome_bg);
        canvas.draw_hline(fmt_tb.x, fmt_tb.right() - 1, fmt_tb.bottom() - 1, Rgba::from_hex(0xA0A0A0));
        let font_combo = Rect::new(fmt_tb.x + 6, fmt_tb.y + 3, 114.min(fmt_tb.w / 3), (fmt_tb.h - 6).max(16));
        canvas.fill_rect(font_combo, Rgba::from_hex(0xFFFFFF));
        canvas.draw_bevel_sunken(font_combo);
        canvas.draw_text(font_combo.x + 4, font_combo.y + 5, "Times New Roman", Rgba::from_hex(0x000000), 1);
        let size_combo = Rect::new(font_combo.right() + 4, fmt_tb.y + 3, 34, (fmt_tb.h - 6).max(16));
        canvas.fill_rect(size_combo, Rgba::from_hex(0xFFFFFF));
        canvas.draw_bevel_sunken(size_combo);
        canvas.draw_text(size_combo.x + 5, size_combo.y + 5, "10", Rgba::from_hex(0x000000), 1);

        let mut fx = size_combo.right() + 8;
        for fmt_btn in 0..8 {
            let br = Rect::new(fx, fmt_tb.y + 3, 21, (fmt_tb.h - 6).max(16));
            if br.right() > fmt_tb.right() - 4 {
                break;
            }
            canvas.fill_rect(br, Rgba::from_hex(0xF6F6F2));
            canvas.draw_bevel_raised(br);
            draw_wordpad_fmt_icon(&mut canvas, br, fmt_btn, Rgba::from_hex(0x18202C));
            fx += 23;
            if fmt_btn == 3 || fmt_btn == 6 {
                canvas.draw_vline(fx, fmt_tb.y + 4, fmt_tb.bottom() - 5, Rgba::from_hex(0xB4B4AC));
                fx += 5;
            }
        }
    }

    if let Some(rib_r) = layout.ribbon_rect {
        if layout.edition == WordPadEdition::Win7Aero {
            canvas.fill_vertical_gradient(rib_r, Rgba::from_hex(0xF4F8FD), Rgba::from_hex(0xDCE6F4));
        } else {
            canvas.fill_rect(rib_r, layout.chrome_bg);
        }
        canvas.draw_hline(rib_r.x, rib_r.right() - 1, rib_r.bottom() - 1, Rgba::from_hex(0xC5CCD4));
        let count = layout.ribbon_groups.len().max(1) as i32;
        let gw = (rib_r.w - 8) / count;
        for (i, name) in layout.ribbon_groups.iter().enumerate() {
            let gx = rib_r.x + 4 + (i as i32) * gw;
            canvas.draw_vline(gx + gw - 1, rib_r.y + 4, rib_r.bottom() - 4, Rgba::from_hex(0xC8D1DC));
            let lbl_w = (name.chars().count() as i32) * 6;
            let lx = gx + (gw - lbl_w).max(4) / 2;
            canvas.draw_text(lx, rib_r.bottom() - 11, name, Rgba::from_hex(0x4A5868), 1);
            let inner = Rect::new(gx + 4, rib_r.y + 4, (gw - 10).max(16), (rib_r.h - 18).max(16));
            draw_wordpad_ribbon_group_content(&mut canvas, inner, name);
        }
    }

    // Horizontal ruler with numbered inch marks, graduated ticks, and left/right indent triangles.
    canvas.fill_rect(layout.ruler_rect, Rgba::from_hex(0xEAEDF2));
    canvas.draw_hline(
        layout.ruler_rect.x,
        layout.ruler_rect.right() - 1,
        layout.ruler_rect.bottom() - 1,
        Rgba::from_hex(0xB0B8C4),
    );
    let track = Rect::new(
        layout.ruler_rect.x + 14,
        layout.ruler_rect.y + 3,
        (layout.ruler_rect.w - 28).max(40),
        (layout.ruler_rect.h - 6).max(12),
    );
    canvas.fill_rect(track, Rgba::from_hex(0xFFFFFF));
    canvas.stroke_rect(track, Rgba::from_hex(0xB4BCC8));
    let mut step = 1i32;
    let mut rx = track.x + 12;
    while rx < track.right() - 6 {
        if step % 8 == 0 {
            let inch = (step / 8).to_string();
            canvas.draw_text(rx - 2, track.y + 3, &inch, Rgba::from_hex(0x283240), 1);
            canvas.draw_vline(rx, track.bottom() - 3, track.bottom() - 1, Rgba::from_hex(0x404854));
        } else {
            let tick_h = if step % 4 == 0 { 6 } else if step % 2 == 0 { 4 } else { 2 };
            canvas.draw_vline(
                rx,
                track.bottom() - tick_h - 1,
                track.bottom() - 1,
                Rgba::from_hex(0x687280),
            );
        }
        rx += 12;
        step += 1;
    }
    // Left first-line indent (top downward triangle) & hanging indent (bottom upward triangle)
    let li_x = track.x + 2;
    for dy in 0..5 {
        let half = 4 - dy;
        canvas.draw_hline(li_x - half + 4, li_x + half + 4, track.y + dy, Rgba::from_hex(0xD8DCE4));
        canvas.put_pixel(li_x - half + 4, track.y + dy, Rgba::from_hex(0x485464));
        canvas.put_pixel(li_x + half + 4, track.y + dy, Rgba::from_hex(0x485464));
    }
    for dy in 0..5 {
        let half = dy;
        let py = track.bottom() - 5 + dy;
        canvas.draw_hline(li_x - half + 4, li_x + half + 4, py, Rgba::from_hex(0xD8DCE4));
        canvas.put_pixel(li_x - half + 4, py, Rgba::from_hex(0x485464));
        canvas.put_pixel(li_x + half + 4, py, Rgba::from_hex(0x485464));
    }
    // Right indent triangle (bottom upward triangle)
    let ri_x = track.right() - 6;
    for dy in 0..5 {
        let half = dy;
        let py = track.bottom() - 5 + dy;
        canvas.draw_hline(ri_x - half, ri_x + half, py, Rgba::from_hex(0xD8DCE4));
        canvas.put_pixel(ri_x - half, py, Rgba::from_hex(0x485464));
        canvas.put_pixel(ri_x + half, py, Rgba::from_hex(0x485464));
    }

    // Document viewport.
    canvas.fill_rect(layout.document_rect, layout.workspace_bg);
    let page_r = if layout.kind == WordPadChromeKind::RibbonAndRuler {
        layout.document_rect.inset(16, 8)
    } else {
        layout.document_rect
    };
    if !page_r.is_empty() {
        canvas.fill_rect(page_r, Rgba::from_hex(0xFFFFFF));
        canvas.stroke_rect(page_r, Rgba::from_hex(0xA8A8A8));
    }

    // Status bar.
    canvas.fill_rect(layout.status_bar_rect, layout.chrome_bg);
    canvas.draw_hline(
        layout.status_bar_rect.x,
        layout.status_bar_rect.right() - 1,
        layout.status_bar_rect.y,
        Rgba::from_hex(0xC0C0C0),
    );
}

fn draw_wordpad_std_icon(canvas: &mut Canvas<'_>, r: Rect, kind: usize) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    let ink = Rgba::from_hex(0x283444);
    match kind {
        0 => {
            // New blank page
            let p = Rect::new(cx - 5, cy - 6, 10, 12);
            canvas.fill_rect(p, Rgba::from_hex(0xFFFFFF));
            canvas.stroke_rect(p, ink);
        }
        1 => {
            // Open yellow folder
            canvas.fill_rect(Rect::new(cx - 5, cy - 5, 5, 2), Rgba::from_hex(0xF0C850));
            let f = Rect::new(cx - 6, cy - 3, 12, 8);
            canvas.fill_rect(f, Rgba::from_hex(0xF5D46A));
            canvas.stroke_rect(f, Rgba::from_hex(0x886820));
        }
        2 => {
            // Save floppy disk
            let d = Rect::new(cx - 5, cy - 5, 11, 11);
            canvas.fill_rect(d, Rgba::from_hex(0x3B6EB5));
            canvas.stroke_rect(d, Rgba::from_hex(0x1E3F6E));
            canvas.fill_rect(Rect::new(cx - 3, cy - 5, 7, 4), Rgba::from_hex(0xFFFFFF));
        }
        3 => {
            // Print
            let b = Rect::new(cx - 6, cy - 2, 12, 6);
            canvas.fill_rect(b, Rgba::from_hex(0xC8CED6));
            canvas.stroke_rect(b, ink);
            canvas.fill_rect(Rect::new(cx - 4, cy - 5, 8, 4), Rgba::from_hex(0xFFFFFF));
            canvas.stroke_rect(Rect::new(cx - 4, cy - 5, 8, 4), ink);
        }
        4 => {
            // Cut scissors
            for d in -4..=4 {
                canvas.put_pixel(cx + d, cy + d / 2, ink);
                canvas.put_pixel(cx + d, cy - d / 2, ink);
            }
            canvas.stroke_rect(Rect::new(cx - 6, cy - 4, 3, 3), Rgba::from_hex(0x1B6EC2));
            canvas.stroke_rect(Rect::new(cx - 6, cy + 1, 3, 3), Rgba::from_hex(0x1B6EC2));
        }
        5 => {
            // Copy dual sheets
            canvas.fill_rect(Rect::new(cx - 5, cy - 5, 7, 8), Rgba::from_hex(0xEEF4FC));
            canvas.stroke_rect(Rect::new(cx - 5, cy - 5, 7, 8), ink);
            canvas.fill_rect(Rect::new(cx - 2, cy - 3, 7, 8), Rgba::from_hex(0xFFFFFF));
            canvas.stroke_rect(Rect::new(cx - 2, cy - 3, 7, 8), ink);
        }
        _ => {
            // Paste clipboard
            canvas.fill_rect(Rect::new(cx - 5, cy - 5, 9, 11), Rgba::from_hex(0xD4A15A));
            canvas.stroke_rect(Rect::new(cx - 5, cy - 5, 9, 11), Rgba::from_hex(0x7A4A20));
            canvas.fill_rect(Rect::new(cx - 2, cy - 2, 7, 8), Rgba::from_hex(0xFFFFFF));
            canvas.stroke_rect(Rect::new(cx - 2, cy - 2, 7, 8), ink);
        }
    }
}

fn draw_wordpad_fmt_icon(canvas: &mut Canvas<'_>, r: Rect, kind: usize, ink: Rgba) {
    let cx = r.x + r.w / 2;
    let cy = r.y + r.h / 2;
    match kind {
        0 => {
            // Bold B (double-struck)
            canvas.draw_text(cx - 3, cy - 4, "B", ink, 1);
            canvas.draw_text(cx - 2, cy - 4, "B", ink, 1);
        }
        1 => {
            // Italic I (slanted diagonal + serifs)
            canvas.draw_hline(cx - 1, cx + 3, cy - 4, ink);
            canvas.draw_hline(cx - 3, cx + 1, cy + 4, ink);
            for dy in -4..=4 {
                let x = cx - dy / 3;
                canvas.put_pixel(x, cy + dy, ink);
            }
        }
        2 => {
            // Underline U
            canvas.draw_text(cx - 3, cy - 5, "U", ink, 1);
            canvas.draw_hline(cx - 4, cx + 4, cy + 4, ink);
        }
        3 => {
            // Strikethrough S/ab
            canvas.draw_text(cx - 3, cy - 4, "S", ink, 1);
            canvas.draw_hline(cx - 5, cx + 5, cy, ink);
        }
        4..=6 => {
            // Alignment lines: Left (4), Center (5), Right (6)
            for row in 0..4 {
                let lw = if row % 2 == 0 { 11 } else { 7 };
                let lx = match kind {
                    4 => cx - 5,
                    5 => cx - lw / 2,
                    _ => cx + 6 - lw,
                };
                canvas.draw_hline(lx, lx + lw - 1, cy - 4 + row * 3, ink);
            }
        }
        _ => {
            // Bullets
            for row in 0..3 {
                let py = cy - 4 + row * 4;
                canvas.fill_rect(Rect::new(cx - 5, py, 2, 2), ink);
                canvas.draw_hline(cx - 1, cx + 5, py + 1, ink);
            }
        }
    }
}

fn draw_wordpad_ribbon_group_content(canvas: &mut Canvas<'_>, inner: Rect, name: &str) {
    let ink = Rgba::from_hex(0x1E2A3A);
    let btn_bg = Rgba::from_hex(0xFAFCFF);
    let btn_bd = Rgba::from_hex(0xBDCADB);
    match name {
        "Clipboard" => {
            let paste_r = Rect::new(inner.x + 2, inner.y + 2, 24.min(inner.w / 2), (inner.h - 4).max(16));
            canvas.fill_rounded_rect(paste_r, 2, btn_bg);
            canvas.stroke_rounded_rect(paste_r, 2, btn_bd);
            draw_wordpad_std_icon(canvas, paste_r, 6);
            if inner.w >= 54 {
                let mx = paste_r.right() + 3;
                let mw = (inner.right() - mx - 2).min(24).max(14);
                let mh = ((inner.h - 6) / 2).max(12);
                let cut_r = Rect::new(mx, inner.y + 2, mw, mh);
                let copy_r = Rect::new(mx, inner.y + mh + 4, mw, mh);
                canvas.fill_rounded_rect(cut_r, 2, btn_bg);
                canvas.stroke_rounded_rect(cut_r, 2, btn_bd);
                draw_wordpad_std_icon(canvas, cut_r, 4);
                canvas.fill_rounded_rect(copy_r, 2, btn_bg);
                canvas.stroke_rounded_rect(copy_r, 2, btn_bd);
                draw_wordpad_std_icon(canvas, copy_r, 5);
            }
        }
        "Font" => {
            let combo_w = (inner.w - 4).min(88).max(24);
            let combo = Rect::new(inner.x + 2, inner.y + 2, combo_w, 16);
            canvas.fill_rect(combo, Rgba::from_hex(0xFFFFFF));
            canvas.stroke_rect(combo, btn_bd);
            canvas.draw_text(combo.x + 4, combo.y + 4, "Calibri", ink, 1);
            let mut bx = inner.x + 2;
            let by = inner.y + 22;
            if by + 16 <= inner.bottom() {
                for k in 0..4 {
                    let br = Rect::new(bx, by, 18, 16);
                    if br.right() > inner.right() {
                        break;
                    }
                    canvas.fill_rounded_rect(br, 2, btn_bg);
                    canvas.stroke_rounded_rect(br, 2, btn_bd);
                    draw_wordpad_fmt_icon(canvas, br, k, ink);
                    bx += 20;
                }
            }
        }
        "Paragraph" => {
            let mut bx = inner.x + 2;
            let by = inner.y + 10;
            for k in [7usize, 4, 5, 6] {
                let br = Rect::new(bx, by, 19, 18);
                if br.right() > inner.right() {
                    break;
                }
                canvas.fill_rounded_rect(br, 2, btn_bg);
                canvas.stroke_rounded_rect(br, 2, btn_bd);
                draw_wordpad_fmt_icon(canvas, br, k, ink);
                bx += 21;
            }
        }
        _ => {
            let icon_r = Rect::new(inner.x + (inner.w - 22).max(0) / 2, inner.y + 6, 22, 22);
            canvas.fill_rounded_rect(icon_r, 3, btn_bg);
            canvas.stroke_rounded_rect(icon_r, 3, btn_bd);
            draw_wordpad_std_icon(canvas, icon_r, if name == "Insert" { 0 } else { 1 });
        }
    }
}
