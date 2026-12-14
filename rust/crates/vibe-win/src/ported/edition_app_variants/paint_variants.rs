// PORT-REF: mspaint.exe:toolbox.cpp:rgidm
// PORT-REF: mspaint.exe:colorsrc.cpp:colorColorsDef
// PORT-REF: mspaint.exe:mspaint.rc:ID_MAINFRAME

//! Exact per-edition Windows Paint chrome, toolbox, ribbon, and palette variants:
//! Classic 2x8 left toolbox + 28-color bottom swatch bar (Win 3.1, Win 9x/2000, Win XP),
//! Aero/Metro/Win10 Ribbon (`File | Home | View`), and Win 11 Mica rounded-pill Ribbon.

use super::{Canvas, Rect, Rgba};

/// All 7 Windows Paint editions.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum PaintEdition {
    Win31,
    Win9x2k,
    WinXpLuna,
    Win7Aero,
    Win81Metro,
    Win10,
    Win11Fluent,
}

impl PaintEdition {
    pub const ALL: [PaintEdition; 7] = [
        PaintEdition::Win31,
        PaintEdition::Win9x2k,
        PaintEdition::WinXpLuna,
        PaintEdition::Win7Aero,
        PaintEdition::Win81Metro,
        PaintEdition::Win10,
        PaintEdition::Win11Fluent,
    ];
}

/// Top-level Paint chrome architecture.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PaintChromeKind {
    ClassicToolboxAndPalette,
    AeroRibbon,
    MetroFlatRibbon,
    Win11MicaPillRibbon,
}

/// A single Ribbon group box (e.g. Clipboard, Image, Tools, Shapes, Size, Colors).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaintRibbonGroup {
    pub name: &'static str,
    pub rect: Rect,
    pub item_count: u8,
}

/// A single tool slot in the classic 2x8 left toolbox.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaintToolSlot {
    pub tool_id: u16,
    pub label: &'static str,
    pub rect: Rect,
}

/// A single color swatch in the classic 28-color bar or Ribbon color grid.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaintColorSwatch {
    pub index: u8,
    pub color: Rgba,
    pub rect: Rect,
}

/// Complete computed Paint chrome layout for a given edition and client rectangle.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PaintChromeLayout {
    pub edition: PaintEdition,
    pub kind: PaintChromeKind,
    pub client_rect: Rect,
    pub chrome_bg: Rgba,
    pub workspace_bg: Rgba,
    pub menu_or_tab_rect: Rect,
    pub menu_or_tab_items: &'static [&'static str],
    pub ribbon_rect: Option<Rect>,
    pub ribbon_groups: Vec<PaintRibbonGroup>,
    pub toolbox_rect: Option<Rect>,
    pub tool_slots: Vec<PaintToolSlot>,
    pub palette_rect: Option<Rect>,
    pub color_swatches: Vec<PaintColorSwatch>,
    pub canvas_viewport_rect: Rect,
    pub status_bar_rect: Rect,
    pub pill_corner_radius: u8,
}

/// Authentic NT 5.1 `mspaint.exe` 16-tool 2x8 toolbox ordering (`toolbox.cpp:rgidm`).
pub const CLASSIC_PAINT_TOOLS: [(u16, &str); 16] = [
    (621, "FS"), // Free-Form Select
    (620, "SL"), // Select
    (637, "ER"), // Eraser
    (623, "FL"), // Fill With Color
    (639, "PK"), // Pick Color
    (638, "ZM"), // Magnifier
    (636, "PN"), // Pencil
    (640, "BR"), // Brush
    (627, "AB"), // Airbrush
    (622, "TX"), // Text
    (624, "LN"), // Line
    (628, "CV"), // Curve
    (641, "RC"), // Rectangle
    (632, "PG"), // Polygon
    (643, "EL"), // Ellipse
    (634, "RR"), // Rounded Rectangle
];

/// Authentic NT 5.1 `mspaint.exe` 28-color default palette (`colorsrc.cpp:colorColorsDef`).
pub const CLASSIC_PAINT_PALETTE_28: [u32; 28] = [
    // Row 0 (14 colors)
    0x000000, 0x808080, 0x800000, 0x808000, 0x008000, 0x008080, 0x000080, 0x800080, 0x808040,
    0x004040, 0x0080FF, 0x004080, 0x4000FF, 0x804000,
    // Row 1 (14 colors)
    0xFFFFFF, 0xC0C0C0, 0xFF0000, 0xFFFF00, 0x00FF00, 0x00FFFF, 0x0000FF, 0xFF00FF, 0xFFFF80,
    0x00FF80, 0x80FFFF, 0x8080FF, 0xFF0080, 0xFF8040,
];

/// Modern Win 7 / 8.1 / 10 / 11 20-color Ribbon default palette.
pub const RIBBON_PAINT_PALETTE_20: [u32; 20] = [
    0x000000, 0x7F7F7F, 0x880015, 0xED1C24, 0xFF7F27, 0xFFF200, 0x22B14C, 0x00A2E8, 0x3F48CC,
    0xA349A4, 0xFFFFFF, 0xC3C3C3, 0xB97A57, 0xFFAEC9, 0xFFC90E, 0xEFE4B0, 0xB5E61D, 0x99D9EA,
    0x7092BE, 0xC8BFE7,
];

/// Computes the exact Paint chrome layout for the requested edition within `client_rect`.
pub fn compute_paint_layout(edition: PaintEdition, client_rect: Rect) -> PaintChromeLayout {
    match edition {
        PaintEdition::Win31 | PaintEdition::Win9x2k | PaintEdition::WinXpLuna => {
            compute_classic_paint(edition, client_rect)
        }
        PaintEdition::Win7Aero | PaintEdition::Win81Metro | PaintEdition::Win10 => {
            compute_ribbon_paint(edition, client_rect)
        }
        PaintEdition::Win11Fluent => compute_win11_paint(client_rect),
    }
}

fn compute_classic_paint(edition: PaintEdition, client_rect: Rect) -> PaintChromeLayout {
    let menu_h = 20.min(client_rect.h / 8).max(14);
    let status_h = 20.min(client_rect.h / 8).max(14);
    let palette_h = 46.min(client_rect.h / 5).max(32);
    let toolbox_w = 56.min(client_rect.w / 5).max(40);

    let menu_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, menu_h);
    let status_rect = Rect::new(
        client_rect.x,
        client_rect.bottom() - status_h,
        client_rect.w,
        status_h,
    );
    let palette_rect = Rect::new(
        client_rect.x,
        status_rect.y - palette_h,
        client_rect.w,
        palette_h,
    );
    let mid_y = menu_rect.bottom();
    let mid_h = (palette_rect.y - mid_y).max(16);
    let toolbox_rect = Rect::new(client_rect.x, mid_y, toolbox_w, mid_h);
    let canvas_rect = Rect::new(
        toolbox_rect.right(),
        mid_y,
        (client_rect.w - toolbox_w).max(1),
        mid_h,
    );

    // 2x8 tool slots inside toolbox_rect.
    let mut tool_slots = Vec::with_capacity(16);
    let slot_w = ((toolbox_w - 6) / 2).max(12);
    let slot_h = ((mid_h - 8) / 8).clamp(12, 24);
    for (idx, (tool_id, label)) in CLASSIC_PAINT_TOOLS.into_iter().enumerate() {
        let col = (idx % 2) as i32;
        let row = (idx / 2) as i32;
        let sx = toolbox_rect.x + 3 + col * slot_w;
        let sy = toolbox_rect.y + 4 + row * slot_h;
        if sy + slot_h <= toolbox_rect.bottom() {
            tool_slots.push(PaintToolSlot {
                tool_id,
                label,
                rect: Rect::new(sx, sy, slot_w - 1, slot_h - 1),
            });
        }
    }

    // 2x14 = 28 color swatches inside palette_rect (leaving 34px on left for FG/BG indicator well).
    let well_w = 34.min(palette_rect.w / 6).max(20);
    let sw_origin_x = palette_rect.x + well_w + 4;
    let sw_avail_w = (palette_rect.right() - sw_origin_x - 4).max(14);
    let sw_w = (sw_avail_w / 14).clamp(10, 18);
    let sw_h = ((palette_rect.h - 10) / 2).clamp(10, 16);
    let mut color_swatches = Vec::with_capacity(28);
    for (idx, hex) in CLASSIC_PAINT_PALETTE_28.into_iter().enumerate() {
        let row = (idx / 14) as i32;
        let col = (idx % 14) as i32;
        let x = sw_origin_x + col * sw_w;
        let y = palette_rect.y + 4 + row * (sw_h + 2);
        color_swatches.push(PaintColorSwatch {
            index: idx as u8,
            color: Rgba::from_hex(hex),
            rect: Rect::new(x, y, (sw_w - 1).max(1), sw_h),
        });
    }

    let (chrome_bg, workspace_bg, menu_items) = match edition {
        PaintEdition::Win31 => (
            Rgba::from_hex(0xC0C0C0),
            Rgba::from_hex(0x808080),
            &["File", "Edit", "View", "Text", "Pick", "Options", "Help"][..],
        ),
        PaintEdition::Win9x2k => (
            Rgba::from_hex(0xD4D0C8),
            Rgba::from_hex(0x808080),
            &["File", "Edit", "View", "Image", "Colors", "Help"][..],
        ),
        PaintEdition::WinXpLuna => (
            Rgba::from_hex(0xECE9D8),
            Rgba::from_hex(0xACA899),
            &["File", "Edit", "View", "Image", "Colors", "Help"][..],
        ),
        _ => unreachable!(),
    };

    PaintChromeLayout {
        edition,
        kind: PaintChromeKind::ClassicToolboxAndPalette,
        client_rect,
        chrome_bg,
        workspace_bg,
        menu_or_tab_rect: menu_rect,
        menu_or_tab_items: menu_items,
        ribbon_rect: None,
        ribbon_groups: Vec::new(),
        toolbox_rect: Some(toolbox_rect),
        tool_slots,
        palette_rect: Some(palette_rect),
        color_swatches,
        canvas_viewport_rect: canvas_rect,
        status_bar_rect: status_rect,
        pill_corner_radius: 0,
    }
}

fn compute_ribbon_paint(edition: PaintEdition, client_rect: Rect) -> PaintChromeLayout {
    let tab_h = 24.min(client_rect.h / 10).max(16);
    let ribbon_h = 92.min(client_rect.h / 4).max(52);
    let status_h = 22.min(client_rect.h / 10).max(16);

    let tab_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, tab_h);
    let ribbon_rect = Rect::new(client_rect.x, tab_rect.bottom(), client_rect.w, ribbon_h);
    let status_rect = Rect::new(
        client_rect.x,
        client_rect.bottom() - status_h,
        client_rect.w,
        status_h,
    );
    let canvas_rect = Rect::new(
        client_rect.x,
        ribbon_rect.bottom(),
        client_rect.w,
        (status_rect.y - ribbon_rect.bottom()).max(1),
    );

    // 6 Ribbon groups: Clipboard, Image, Tools, Shapes, Size, Colors.
    let group_specs: [(&str, i32, u8); 6] = [
        ("Clipboard", 13, 3),
        ("Image", 14, 4),
        ("Tools", 14, 6),
        ("Shapes", 21, 10),
        ("Size", 8, 4),
        ("Colors", 30, 20),
    ];
    let mut ribbon_groups = Vec::with_capacity(6);
    let mut gx = ribbon_rect.x + 4;
    let total_w = (ribbon_rect.w - 8).max(6);
    let mut colors_group_rect = ribbon_rect;
    for (idx, (name, pct, item_count)) in group_specs.into_iter().enumerate() {
        let gw = if idx == 5 {
            (ribbon_rect.right() - 4 - gx).max(1)
        } else {
            ((total_w * pct) / 100).max(1)
        };
        let rect = Rect::new(gx, ribbon_rect.y + 3, (gw - 2).max(1), ribbon_h - 6);
        if idx == 5 {
            colors_group_rect = rect;
        }
        ribbon_groups.push(PaintRibbonGroup {
            name,
            rect,
            item_count,
        });
        gx += gw;
    }

    // 2x10 = 20 color swatches inside the Colors ribbon group.
    let mut color_swatches = Vec::with_capacity(20);
    let sw_pad = 4;
    let sw_w = ((colors_group_rect.w - sw_pad * 2) / 10).max(4);
    let sw_h = ((colors_group_rect.h - 18) / 2).clamp(6, 16);
    for (idx, hex) in RIBBON_PAINT_PALETTE_20.into_iter().enumerate() {
        let row = (idx / 10) as i32;
        let col = (idx % 10) as i32;
        let x = colors_group_rect.x + sw_pad + col * sw_w;
        let y = colors_group_rect.y + 4 + row * (sw_h + 2);
        color_swatches.push(PaintColorSwatch {
            index: idx as u8,
            color: Rgba::from_hex(hex),
            rect: Rect::new(x, y, (sw_w - 1).max(1), sw_h),
        });
    }

    let (kind, chrome_bg, workspace_bg) = match edition {
        PaintEdition::Win7Aero => (
            PaintChromeKind::AeroRibbon,
            Rgba::from_hex(0xDFE9F5),
            Rgba::from_hex(0xCFDCEF),
        ),
        PaintEdition::Win81Metro => (
            PaintChromeKind::MetroFlatRibbon,
            Rgba::from_hex(0xF5F6F7),
            Rgba::from_hex(0xD8E2EF),
        ),
        PaintEdition::Win10 => (
            PaintChromeKind::MetroFlatRibbon,
            Rgba::from_hex(0xF5F6F7),
            Rgba::from_hex(0xDDE4EE),
        ),
        _ => unreachable!(),
    };

    PaintChromeLayout {
        edition,
        kind,
        client_rect,
        chrome_bg,
        workspace_bg,
        menu_or_tab_rect: tab_rect,
        menu_or_tab_items: &["File", "Home", "View"],
        ribbon_rect: Some(ribbon_rect),
        ribbon_groups,
        toolbox_rect: None,
        tool_slots: Vec::new(),
        palette_rect: Some(colors_group_rect),
        color_swatches,
        canvas_viewport_rect: canvas_rect,
        status_bar_rect: status_rect,
        pill_corner_radius: if edition == PaintEdition::Win7Aero { 3 } else { 0 },
    }
}

fn compute_win11_paint(client_rect: Rect) -> PaintChromeLayout {
    let menu_h = 28.min(client_rect.h / 10).max(18);
    let ribbon_h = 84.min(client_rect.h / 4).max(48);
    let status_h = 26.min(client_rect.h / 10).max(18);

    let menu_rect = Rect::new(client_rect.x, client_rect.y, client_rect.w, menu_h);
    let ribbon_rect = Rect::new(client_rect.x, menu_rect.bottom(), client_rect.w, ribbon_h);
    let status_rect = Rect::new(
        client_rect.x,
        client_rect.bottom() - status_h,
        client_rect.w,
        status_h,
    );
    let canvas_rect = Rect::new(
        client_rect.x,
        ribbon_rect.bottom(),
        client_rect.w,
        (status_rect.y - ribbon_rect.bottom()).max(1),
    );

    // Win 11 Mica rounded-pill groups: Clipboard, Image, Tools, Brushes, Shapes, Size, Colors, Layers.
    let group_specs: [(&str, i32, u8); 8] = [
        ("Clipboard", 10, 3),
        ("Image", 11, 4),
        ("Tools", 12, 6),
        ("Brushes", 10, 9),
        ("Shapes", 17, 10),
        ("Size", 7, 4),
        ("Colors", 23, 20),
        ("Layers", 10, 2),
    ];
    let mut ribbon_groups = Vec::with_capacity(8);
    let mut gx = ribbon_rect.x + 8;
    let total_w = (ribbon_rect.w - 16).max(8);
    let mut colors_rect = ribbon_rect;
    for (idx, (name, pct, item_count)) in group_specs.into_iter().enumerate() {
        let gw = if idx == 7 {
            (ribbon_rect.right() - 8 - gx).max(1)
        } else {
            ((total_w * pct) / 100).max(1)
        };
        let rect = Rect::new(gx, ribbon_rect.y + 6, (gw - 4).max(1), ribbon_h - 12);
        if idx == 6 {
            colors_rect = rect;
        }
        ribbon_groups.push(PaintRibbonGroup {
            name,
            rect,
            item_count,
        });
        gx += gw;
    }

    let mut color_swatches = Vec::with_capacity(20);
    let sw_pad = 4;
    let sw_w = ((colors_rect.w - sw_pad * 2) / 10).max(4);
    let sw_h = ((colors_rect.h - 18) / 2).clamp(6, 15);
    for (idx, hex) in RIBBON_PAINT_PALETTE_20.into_iter().enumerate() {
        let row = (idx / 10) as i32;
        let col = (idx % 10) as i32;
        let x = colors_rect.x + sw_pad + col * sw_w;
        let y = colors_rect.y + 4 + row * (sw_h + 2);
        color_swatches.push(PaintColorSwatch {
            index: idx as u8,
            color: Rgba::from_hex(hex),
            rect: Rect::new(x, y, (sw_w - 1).max(1), sw_h),
        });
    }

    PaintChromeLayout {
        edition: PaintEdition::Win11Fluent,
        kind: PaintChromeKind::Win11MicaPillRibbon,
        client_rect,
        chrome_bg: Rgba::from_hex(0xF3F3F3),
        workspace_bg: Rgba::from_hex(0xE8E8E8),
        menu_or_tab_rect: menu_rect,
        menu_or_tab_items: &["File", "Edit", "View"],
        ribbon_rect: Some(ribbon_rect),
        ribbon_groups,
        toolbox_rect: None,
        tool_slots: Vec::new(),
        palette_rect: Some(colors_rect),
        color_swatches,
        canvas_viewport_rect: canvas_rect,
        status_bar_rect: status_rect,
        pill_corner_radius: 6,
    }
}

/// Renders a Paint edition chrome frame into an RGBA32 framebuffer (`width * height * 4`).
pub fn render_paint_variant_rgba32(
    layout: &PaintChromeLayout,
    active_tool_id: u16,
    fg_color: Rgba,
    bg_color: Rgba,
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

    // Top menu bar or Ribbon tab strip.
    let tab_bg = match layout.edition {
        PaintEdition::Win7Aero => Rgba::from_hex(0xD3E2F4),
        PaintEdition::Win81Metro | PaintEdition::Win10 => Rgba::from_hex(0xFFFFFF),
        PaintEdition::Win11Fluent => Rgba::from_hex(0xF3F3F3),
        _ => layout.chrome_bg,
    };
    canvas.fill_rect(layout.menu_or_tab_rect, tab_bg);
    let mut cx = layout.menu_or_tab_rect.x + 8;
    let ty = layout.menu_or_tab_rect.y + (layout.menu_or_tab_rect.h - 7).max(0) / 2;
    for (idx, item) in layout.menu_or_tab_items.iter().enumerate() {
        let item_w = (item.chars().count() as i32) * 6 + 12;
        if idx == 0 && matches!(layout.edition, PaintEdition::Win81Metro | PaintEdition::Win10) {
            let file_r = Rect::new(
                cx - 4,
                layout.menu_or_tab_rect.y + 1,
                item_w,
                layout.menu_or_tab_rect.h - 2,
            );
            canvas.fill_rect(file_r, Rgba::from_hex(0x1979CA));
            canvas.draw_text(cx + 2, ty, item, Rgba::from_hex(0xFFFFFF), 1);
        } else {
            canvas.draw_text(cx, ty, item, Rgba::from_hex(0x1A1A1A), 1);
        }
        cx += item_w + 6;
    }

    // Ribbon band (Win7 / Win8.1 / Win10 / Win11).
    if let Some(rib_r) = layout.ribbon_rect {
        if layout.edition == PaintEdition::Win7Aero {
            canvas.fill_vertical_gradient(
                rib_r,
                Rgba::from_hex(0xF4F8FD),
                Rgba::from_hex(0xDCE6F4),
            );
        } else {
            canvas.fill_rect(rib_r, layout.chrome_bg);
        }
        canvas.draw_hline(
            rib_r.x,
            rib_r.right() - 1,
            rib_r.bottom() - 1,
            Rgba::from_hex(0xC5CCD4),
        );

        for grp in &layout.ribbon_groups {
            if layout.kind == PaintChromeKind::Win11MicaPillRibbon {
                canvas.fill_rounded_rect(
                    grp.rect,
                    layout.pill_corner_radius,
                    Rgba::from_hex(0xFFFFFF),
                );
                canvas.stroke_rounded_rect(
                    grp.rect,
                    layout.pill_corner_radius,
                    Rgba::from_hex(0xE0E0E0),
                );
            } else {
                canvas.draw_vline(
                    grp.rect.right(),
                    grp.rect.y + 2,
                    grp.rect.bottom() - 2,
                    Rgba::from_hex(0xC8D1DC),
                );
            }
            let lbl_w = (grp.name.chars().count() as i32) * 6;
            let lx = grp.rect.x + (grp.rect.w - lbl_w).max(0) / 2;
            let ly = grp.rect.bottom() - 10;
            canvas.draw_text(lx, ly, grp.name, Rgba::from_hex(0x4A4A4A), 1);

            // Render crisp 16x16 pixel-art tool icons inside Ribbon/Fluent tool groups.
            let inner = Rect::new(
                grp.rect.x + 3,
                grp.rect.y + 3,
                (grp.rect.w - 6).max(0),
                (grp.rect.h - 16).max(0),
            );
            if inner.w >= 18 && inner.h >= 18 {
                let ribbon_tools: &[u16] = match grp.name {
                    "Tools" => &[636, 623, 622, 637, 639, 638],
                    "Shapes" => &[624, 628, 643, 641, 634, 632],
                    "Brushes" => &[640, 627],
                    "Image" => &[620, 621],
                    _ => &[],
                };
                if !ribbon_tools.is_empty() {
                    let cols: i32 = if ribbon_tools.len() > 2 { 3 } else { 2 };
                    let rows: i32 = if ribbon_tools.len() > 3 { 2 } else { 1 };
                    let cell_w = (inner.w / cols).min(26);
                    let cell_h = (inner.h / rows).min(24);
                    let grid_w = cell_w * cols;
                    let grid_h = cell_h * rows;
                    let gx0 = inner.x + (inner.w - grid_w).max(0) / 2;
                    let gy0 = inner.y + (inner.h - grid_h).max(0) / 2;
                    for (idx, &tid) in ribbon_tools.iter().enumerate() {
                        let col = (idx as i32) % cols;
                        let row = (idx as i32) / cols;
                        let cell = Rect::new(gx0 + col * cell_w, gy0 + row * cell_h, cell_w - 1, cell_h - 1);
                        if cell.w >= 16 && cell.h >= 16 {
                            if tid == active_tool_id {
                                let hi_fill = if layout.kind == PaintChromeKind::Win11MicaPillRibbon {
                                    Rgba::from_hex(0xE0EEF9)
                                } else {
                                    Rgba::from_hex(0xCDE4F7)
                                };
                                let hi_border = Rgba::from_hex(0x62A2E4);
                                canvas.fill_rounded_rect(cell, 3, hi_fill);
                                canvas.stroke_rounded_rect(cell, 3, hi_border);
                            }
                            let ix = cell.x + (cell.w - 16) / 2;
                            let iy = cell.y + (cell.h - 16) / 2;
                            draw_paint_tool_icon(&mut canvas, tid, ix, iy, cell);
                        }
                    }
                }
            }
        }
    }

    // Classic left 2x8 toolbox.
    if let Some(tb_r) = layout.toolbox_rect {
        canvas.fill_rect(tb_r, layout.chrome_bg);
        for slot in &layout.tool_slots {
            let selected = slot.tool_id == active_tool_id;
            canvas.fill_rect(
                slot.rect,
                if selected {
                    Rgba::from_hex(0xFFFFFF)
                } else {
                    layout.chrome_bg
                },
            );
            if selected {
                canvas.draw_bevel_sunken(slot.rect);
            } else {
                canvas.draw_bevel_raised(slot.rect);
            }
            let clip = slot.rect.inset(2, 2);
            let ix = slot.rect.x + (slot.rect.w - 16) / 2;
            let iy = slot.rect.y + (slot.rect.h - 16) / 2;
            draw_paint_tool_icon(&mut canvas, slot.tool_id, ix, iy, clip);
        }
    }

    // Color palette swatches (classic bottom bar or Ribbon Colors group).
    if let Some(pal_r) = layout.palette_rect {
        if layout.kind == PaintChromeKind::ClassicToolboxAndPalette {
            canvas.fill_rect(pal_r, layout.chrome_bg);
            // FG/BG active color well on left of classic palette bar.
            let well = Rect::new(pal_r.x + 4, pal_r.y + 6, 28, (pal_r.h - 12).max(14));
            canvas.draw_bevel_sunken(well);
            canvas.fill_rect(Rect::new(well.x + 11, well.y + 11, 13, 13), bg_color);
            canvas.stroke_rect(
                Rect::new(well.x + 11, well.y + 11, 13, 13),
                Rgba::from_hex(0x808080),
            );
            canvas.fill_rect(Rect::new(well.x + 4, well.y + 4, 13, 13), fg_color);
            canvas.stroke_rect(
                Rect::new(well.x + 4, well.y + 4, 13, 13),
                Rgba::from_hex(0xFFFFFF),
            );
        }
    }
    for sw in &layout.color_swatches {
        canvas.fill_rect(sw.rect, sw.color);
        canvas.stroke_rect(sw.rect, Rgba::from_hex(0x808080));
    }

    // Workspace backdrop and inner white document canvas.
    canvas.fill_rect(layout.canvas_viewport_rect, layout.workspace_bg);
    let doc_r = layout.canvas_viewport_rect.inset(10, 10);
    if !doc_r.is_empty() {
        canvas.fill_rect(doc_r, Rgba::from_hex(0xFFFFFF));
        canvas.stroke_rect(doc_r, Rgba::from_hex(0xA0A0A0));
    }

    // Bottom status bar.
    canvas.fill_rect(layout.status_bar_rect, layout.chrome_bg);
    canvas.draw_hline(
        layout.status_bar_rect.x,
        layout.status_bar_rect.right() - 1,
        layout.status_bar_rect.y,
        Rgba::from_hex(0xC0C0C0),
    );
    let status_text = if layout.edition == PaintEdition::Win11Fluent {
        "800 x 600px | 100%"
    } else {
        "For Help, click Help Topics on the Help Menu."
    };
    let sty = layout.status_bar_rect.y + (layout.status_bar_rect.h - 7).max(0) / 2;
    canvas.draw_text(
        layout.status_bar_rect.x + 6,
        sty,
        status_text,
        Rgba::from_hex(0x202020),
        1,
    );
}

/// Maps an NT 5.1 `mspaint.exe` tool command ID (or 0..16 index) to its 16x16 icon index.
pub fn paint_tool_icon_index(tool_id: u16) -> Option<usize> {
    match tool_id {
        0 | 621 => Some(0),   // Free-Form Select
        1 | 620 => Some(1),   // Select
        2 | 637 => Some(2),   // Eraser / Color Eraser
        3 | 623 => Some(3),   // Fill With Color
        4 | 639 => Some(4),   // Pick Color / Eyedropper
        5 | 638 => Some(5),   // Magnifier
        6 | 636 => Some(6),   // Pencil
        7 | 640 => Some(7),   // Brush
        8 | 627 => Some(8),   // Airbrush
        9 | 622 => Some(9),   // Text
        10 | 624 => Some(10), // Line
        11 | 628 => Some(11), // Curve
        12 | 641 => Some(12), // Rectangle
        13 | 632 => Some(13), // Polygon
        14 | 643 => Some(14), // Ellipse
        15 | 634 => Some(15), // Rounded Rectangle
        _ => None,
    }
}

/// 16x16 pixel-art tool icons for all 16 classic Paint tools.
const PAINT_TOOL_ICONS_16X16: [[&str; 16]; 16] = [
    // 0: Free-Form Select (dashed 5-point star)
    [
        ".......k........",
        "......k.k.......",
        "................",
        ".....k...k......",
        ".k.k.......k.k..",
        "k.............k.",
        "..k.........k...",
        "...k.......k....",
        "................",
        "...k.......k....",
        "..k...k.k...k...",
        "..k..k...k..k...",
        "....k.....k.....",
        ".k.k.......k.k..",
        "................",
        "................",
    ],
    // 1: Select (dashed rectangle)
    [
        "................",
        "................",
        ".kk.kk.kk.kk.kk.",
        ".k............k.",
        "................",
        ".k............k.",
        ".k............k.",
        "................",
        ".k............k.",
        ".k............k.",
        "................",
        ".k............k.",
        ".k............k.",
        ".kk.kk.kk.kk.kk.",
        "................",
        "................",
    ],
    // 2: Eraser / Color Eraser (angled pink and white rectangular eraser)
    [
        "................",
        "................",
        ".......kkkkkk...",
        "......kppppppk..",
        ".....kpppppppk..",
        "....kppppppkPk..",
        "...kwwwwwkPPPk..",
        "..kwwwwwwkPPk...",
        ".kwwwwwwkPPk....",
        ".ksssssskPk.....",
        ".ksssssskk......",
        "..kkkkkkk.......",
        "................",
        "................",
        "................",
        "................",
    ],
    // 3: Fill With Color (tilted paint bucket pouring a blue/teal paint drip)
    [
        "................",
        ".......kk.......",
        "......k..k......",
        ".....k.kk.k.....",
        "....k.ksskk.....",
        "...k.ksssssk....",
        "..bkksssssssk...",
        ".bbbkssssssk....",
        ".bbC.kssssk.....",
        ".bbC..kssk......",
        ".bb....kk.......",
        ".bC.............",
        ".bC.............",
        "..b.............",
        "................",
        "................",
    ],
    // 4: Pick Color / Eyedropper (diagonal glass dropper with black bulb)
    [
        "................",
        "...........kkk..",
        "..........kkkkk.",
        ".........kkkkkk.",
        "........kkkkkk..",
        ".......kk.kkk...",
        "........kckk....",
        ".......kcwk.....",
        "......kcwk......",
        ".....kcwk.......",
        "....kcwk........",
        "...kcck.........",
        "..kck...........",
        ".kk.............",
        ".k..............",
        "................",
    ],
    // 5: Magnifier (round glass lens with handle)
    [
        "................",
        "....kkkkk.......",
        "..kkwwccckk.....",
        ".kwcwcccccck....",
        ".kwcccccccck....",
        ".kccccccccck....",
        ".kccccccccck....",
        "..kkccccckk.....",
        "....kkkkkkk.....",
        ".........kkk....",
        "..........kdk...",
        "...........kdk..",
        "............kdk.",
        ".............kk.",
        "................",
        "................",
    ],
    // 6: Pencil (diagonal yellow pencil with pink eraser and graphite tip)
    [
        "................",
        "...........kk...",
        "..........kppk..",
        ".........kpppk..",
        "........ksskk...",
        ".......kYyk.....",
        "......kYyk......",
        ".....kYyk.......",
        "....kYyk........",
        "...kYyk.........",
        "..ktYk..........",
        "..kttk..........",
        ".kttk...........",
        ".kkk............",
        ".k..............",
        "................",
    ],
    // 7: Brush (diagonal dark paintbrush with tapered bristle tip)
    [
        "................",
        ".............kk.",
        "............knnk",
        "...........knnk.",
        "..........knnk..",
        ".........knnk...",
        "........kssk....",
        ".......kssk.....",
        "......kddk......",
        ".....kdddk......",
        "....kddddk......",
        "...kddddk.......",
        "..kddkk.........",
        ".kk.............",
        "................",
        "................",
    ],
    // 8: Airbrush (tilted spray can with fine dot mist)
    [
        "................",
        ".k..k...........",
        "...k..k.........",
        ".k...k.kkk......",
        "..k...ksssk.....",
        "....k..kskk.....",
        ".......ksssk....",
        "......ksswssk...",
        "......ksswssk...",
        "......kbbwbbk...",
        "......kbbwbbk...",
        "......ksswssk...",
        "......ksssssk...",
        "......ksssssk...",
        ".......kkkkk....",
        "................",
    ],
    // 9: Text (crisp serif A)
    [
        "................",
        "................",
        ".......kk.......",
        "......kkkk......",
        "......k..k......",
        ".....kk..kk.....",
        ".....k....k.....",
        "....kk....kk....",
        "....kkkkkkkk....",
        "...kk......kk...",
        "...k........k...",
        "..kk........kk..",
        ".kkkk......kkkk.",
        "................",
        "................",
        "................",
    ],
    // 10: Line (crisp diagonal line)
    [
        "................",
        "................",
        "..kk............",
        "...kk...........",
        "....kk..........",
        ".....kk.........",
        "......kk........",
        ".......kk.......",
        "........kk......",
        ".........kk.....",
        "..........kk....",
        "...........kk...",
        "............kk..",
        ".............k..",
        "................",
        "................",
    ],
    // 11: Curve (smooth S-curve)
    [
        "................",
        "................",
        "................",
        "...kkkk.........",
        "..kk..kk........",
        "..k....kk.......",
        "........k.......",
        "........kk......",
        ".........k......",
        ".........kk...k.",
        "..........kk.kk.",
        "...........kkk..",
        "................",
        "................",
        "................",
        "................",
    ],
    // 12: Rectangle (outlined rectangle)
    [
        "................",
        "................",
        "................",
        ".kkkkkkkkkkkkkk.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".kkkkkkkkkkkkkk.",
        "................",
        "................",
        "................",
    ],
    // 13: Polygon (closed L-shaped polygon)
    [
        "................",
        "................",
        "................",
        "..kkkkk.........",
        "..k...k.........",
        "..k...k.........",
        "..k...k.........",
        "..k...kkkkkkkk..",
        "..k..........k..",
        "..k.........k...",
        "..k........k....",
        "..k.......k.....",
        "..kkkkkkkk......",
        "................",
        "................",
        "................",
    ],
    // 14: Ellipse (outlined oval)
    [
        "................",
        "................",
        "................",
        "....kkkkkkkk....",
        "..kk........kk..",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        "..kk........kk..",
        "....kkkkkkkk....",
        "................",
        "................",
        "................",
    ],
    // 15: Rounded Rectangle (outlined rounded rectangle)
    [
        "................",
        "................",
        "................",
        "...kkkkkkkkkk...",
        "..k..........k..",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        ".k............k.",
        "..k..........k..",
        "...kkkkkkkkkk...",
        "................",
        "................",
        "................",
    ],
];

#[inline]
fn icon_palette_color(ch: u8) -> Option<Rgba> {
    match ch {
        b'k' => Some(Rgba::from_hex(0x000000)),
        b'd' => Some(Rgba::from_hex(0x383838)),
        b's' => Some(Rgba::from_hex(0xC8CCD0)),
        b'w' => Some(Rgba::from_hex(0xFFFFFF)),
        b'p' => Some(Rgba::from_hex(0xFF90A8)),
        b'P' => Some(Rgba::from_hex(0xD85070)),
        b'y' => Some(Rgba::from_hex(0xFFD020)),
        b'Y' => Some(Rgba::from_hex(0xC89810)),
        b't' => Some(Rgba::from_hex(0xE8C090)),
        b'b' => Some(Rgba::from_hex(0x0080D0)),
        b'c' => Some(Rgba::from_hex(0x90E0FF)),
        b'C' => Some(Rgba::from_hex(0x005A9E)),
        b'n' => Some(Rgba::from_hex(0x7A4A20)),
        _ => None,
    }
}

fn draw_paint_tool_icon(canvas: &mut Canvas<'_>, tool_id: u16, ox: i32, oy: i32, clip: Rect) {
    let Some(idx) = paint_tool_icon_index(tool_id) else {
        return;
    };
    let sprite = &PAINT_TOOL_ICONS_16X16[idx];
    for (row_idx, row) in sprite.iter().enumerate() {
        let py = oy + row_idx as i32;
        if py < clip.y || py >= clip.bottom() {
            continue;
        }
        for (col_idx, &ch) in row.as_bytes().iter().enumerate() {
            let px = ox + col_idx as i32;
            if px < clip.x || px >= clip.right() {
                continue;
            }
            if let Some(color) = icon_palette_color(ch) {
                canvas.put_pixel(px, py, color);
            }
        }
    }
}

/// Renders a single 16x16 pixel-art Paint tool icon directly into an RGBA32 buffer.
pub fn draw_paint_tool_icon_rgba32(
    pixels: &mut [u8],
    width: u32,
    height: u32,
    tool_id: u16,
    ox: i32,
    oy: i32,
    clip_rect: Rect,
) {
    let expected = (width as usize)
        .saturating_mul(height as usize)
        .saturating_mul(4);
    if width == 0 || height == 0 || pixels.len() < expected {
        return;
    }
    let mut canvas = Canvas::new(pixels, width as i32, height as i32);
    draw_paint_tool_icon(&mut canvas, tool_id, ox, oy, clip_rect);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn all_16_paint_tool_icons_are_16x16_distinct_and_fit_24x24_and_25x25_slots() {
        let mut rendered_hashes: HashSet<Vec<u8>> = HashSet::new();

        for (idx, &(tool_id, _label)) in CLASSIC_PAINT_TOOLS.iter().enumerate() {
            assert_eq!(paint_tool_icon_index(tool_id), Some(idx));
            assert_eq!(paint_tool_icon_index(idx as u16), Some(idx));

            let sprite = &PAINT_TOOL_ICONS_16X16[idx];
            for (r, row) in sprite.iter().enumerate() {
                assert_eq!(
                    row.len(),
                    16,
                    "icon {idx} row {r} must be exactly 16 pixels wide"
                );
            }

            // Verify rendering inside both 24x24 and 25x25 slots leaves zero pixels outside slot.
            for slot_dim in [24i32, 25i32] {
                let w = 32u32;
                let h = 32u32;
                let mut fb = vec![0u8; (w * h * 4) as usize];
                let slot = Rect::new(4, 4, slot_dim, slot_dim);
                let clip = slot.inset(2, 2);
                let ox = slot.x + (slot.w - 16) / 2;
                let oy = slot.y + (slot.h - 16) / 2;
                draw_paint_tool_icon_rgba32(&mut fb, w, h, tool_id, ox, oy, clip);

                let mut ink_count = 0usize;
                for y in 0..h as i32 {
                    for x in 0..w as i32 {
                        let p = ((y as usize) * (w as usize) + (x as usize)) * 4;
                        let alpha = fb[p + 3];
                        if alpha > 0 {
                            assert!(
                                clip.contains_point(x, y),
                                "icon {idx} wrote pixel ({x},{y}) outside {slot_dim}x{slot_dim} slot clip {clip:?}"
                            );
                            ink_count += 1;
                        }
                    }
                }
                assert!(
                    ink_count >= 16,
                    "icon {idx} should have at least 16 visible ink pixels, got {ink_count}"
                );
                if slot_dim == 24 {
                    assert!(
                        rendered_hashes.insert(fb),
                        "icon {idx} (tool_id {tool_id}) duplicated another icon's pixels"
                    );
                }
            }
        }
        assert_eq!(rendered_hashes.len(), 16);
    }

    #[test]
    fn paint_classic_and_ribbon_editions_render_tool_icons() {
        let client = Rect::new(0, 0, 800, 600);
        for ed in [
            PaintEdition::Win9x2k,
            PaintEdition::WinXpLuna,
            PaintEdition::Win7Aero,
            PaintEdition::Win11Fluent,
        ] {
            let layout = compute_paint_layout(ed, client);
            let mut fb = vec![0u8; 800 * 600 * 4];
            render_paint_variant_rgba32(
                &layout,
                636, // Pencil
                Rgba::from_hex(0x000000),
                Rgba::from_hex(0xFFFFFF),
                &mut fb,
                800,
                600,
            );

            if !layout.tool_slots.is_empty() {
                // Every classic tool slot must contain non-background icon pixels inside its inset interior.
                for slot in &layout.tool_slots {
                    let bg = if slot.tool_id == 636 {
                        Rgba::from_hex(0xFFFFFF)
                    } else {
                        layout.chrome_bg
                    };
                    let inner = slot.rect.inset(2, 2);
                    let mut diff = 0usize;
                    for y in inner.y..inner.bottom() {
                        for x in inner.x..inner.right() {
                            let p = ((y as usize) * 800 + (x as usize)) * 4;
                            if fb[p] != bg.r || fb[p + 1] != bg.g || fb[p + 2] != bg.b {
                                diff += 1;
                            }
                        }
                    }
                    assert!(
                        diff >= 16,
                        "edition {ed:?} tool {} interior had too few icon pixels ({diff})",
                        slot.tool_id
                    );
                }
            } else if let Some(tools_grp) = layout.ribbon_groups.iter().find(|g| g.name == "Tools") {
                // Ribbon Tools group must have colored tool icon pixels (e.g. yellow pencil / blue fill).
                let inner = tools_grp.rect.inset(3, 3);
                let mut colored_pixels = 0usize;
                for y in inner.y..(inner.bottom() - 12) {
                    for x in inner.x..inner.right() {
                        let p = ((y as usize) * 800 + (x as usize)) * 4;
                        let r = fb[p];
                        let b = fb[p + 2];
                        if (r as i32 - b as i32).abs() > 40 {
                            colored_pixels += 1;
                        }
                    }
                }
                assert!(
                    colored_pixels >= 10,
                    "edition {ed:?} Ribbon Tools group expected colored icon pixels, got {colored_pixels}"
                );
            }
        }
    }
}
