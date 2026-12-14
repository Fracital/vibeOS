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
            let tx = slot.rect.x + (slot.rect.w - 11).max(0) / 2;
            let ty = slot.rect.y + (slot.rect.h - 7).max(0) / 2;
            canvas.draw_text(tx, ty, slot.label, Rgba::from_hex(0x000000), 1);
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
