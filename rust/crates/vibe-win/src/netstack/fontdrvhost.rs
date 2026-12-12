//! `fontdrvhost.exe` (Windows 10/11 User-Mode Font Driver Host).
//!
//! Pre-warms the core Windows system font registry (`Segoe UI`, `Tahoma`,
//! `Microsoft Sans Serif`, `MS Sans Serif`, `Consolas`, `Courier New`, `Arial`,
//! `Times New Roman`, `Marlett`, `Segoe MDL2 Assets`) with instant metric tables,
//! DPI scaling (96/120/144 and arbitrary DPI), and a glyph cache keyed by
//! `(font_id, size_px, codepoint)` so boot never stalls scanning `C:\Windows\Fonts\`.

use std::collections::BTreeMap;

/// Unique identifier for a registered font face inside `FontDrvHost`.
pub type FontId = u32;

pub const DPI_96: u16 = 96;
pub const DPI_120: u16 = 120;
pub const DPI_144: u16 = 144;

/// Well-known pre-warmed system font IDs.
pub const FONT_SEGOE_UI: FontId = 1;
pub const FONT_TAHOMA: FontId = 2;
pub const FONT_MICROSOFT_SANS_SERIF: FontId = 3;
pub const FONT_MS_SANS_SERIF: FontId = 4;
pub const FONT_CONSOLAS: FontId = 5;
pub const FONT_COURIER_NEW: FontId = 6;
pub const FONT_ARIAL: FontId = 7;
pub const FONT_TIMES_NEW_ROMAN: FontId = 8;
pub const FONT_MARLETT: FontId = 9;
pub const FONT_SEGOE_MDL2_ASSETS: FontId = 10;

/// Unscaled design-unit font metrics (TrueType `head` / `hhea` / `OS/2`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FontMetrics {
    pub units_per_em: u16,
    pub ascent: i16,
    pub descent: i16,
    pub line_gap: i16,
    pub avg_char_width: u16,
    pub max_char_width: u16,
    pub cap_height: i16,
    pub x_height: i16,
    pub is_monospace: bool,
    pub is_symbol: bool,
}

/// Pixel-scaled metrics for a specific pixel height and DPI.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScaledFontMetrics {
    pub font_id: FontId,
    pub size_px: u16,
    pub dpi: u16,
    pub ascent_px: i32,
    pub descent_px: i32,
    pub line_gap_px: i32,
    pub line_height_px: i32,
    pub avg_char_width_px: i32,
    pub max_char_width_px: i32,
}

/// Measured bounding box of a text string in pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextExtent {
    pub width_px: i32,
    pub height_px: i32,
    pub ascent_px: i32,
    pub descent_px: i32,
}

/// Registered font face descriptor in the pre-warmed registry.
#[derive(Debug, Clone)]
pub struct SystemFontEntry {
    pub id: FontId,
    pub family: String,
    pub file_name: String,
    pub metrics: FontMetrics,
    /// Relative width scale in permille (1000 = 1.0x) applied to proportional ASCII table.
    pub width_scale_permille: u16,
}

/// Cache key for rasterized glyphs: `(font_id, size_px, codepoint)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct GlyphKey {
    pub font_id: FontId,
    pub size_px: u16,
    pub codepoint: u32,
}

impl GlyphKey {
    pub const fn new(font_id: FontId, size_px: u16, codepoint: u32) -> Self {
        Self {
            font_id,
            size_px,
            codepoint,
        }
    }
}

/// Rasterized 8-bit alpha coverage glyph stored in the `fontdrvhost` cache.
#[derive(Debug, Clone)]
pub struct CachedGlyph {
    pub key: GlyphKey,
    pub advance_x: i32,
    pub bearing_x: i32,
    pub bearing_y: i32,
    pub width: u16,
    pub height: u16,
    pub alpha_bitmap: Vec<u8>,
}

/// Runtime telemetry for `fontdrvhost.exe`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FontDrvStats {
    pub loaded_fonts: usize,
    pub cached_glyphs: usize,
    pub cache_hits: u64,
    pub cache_misses: u64,
    pub disk_scans: u64,
}

/// Convert a point size (in tenths of a point, e.g. 90 = 9.0pt) to pixel height at `dpi`.
/// Standard Windows formula: `px = round(pt * dpi / 72)`.
pub fn pt_tenths_to_px(pt_tenths: u32, dpi: u16) -> u16 {
    let d = dpi.max(72) as u32;
    let px = (pt_tenths * d + 360) / 720;
    px.clamp(6, 512) as u16
}

/// Convert an integer point size (e.g. 9pt, 10pt, 12pt) to pixel height at `dpi`.
pub fn pt_to_px(pt: u16, dpi: u16) -> u16 {
    pt_tenths_to_px((pt as u32) * 10, dpi)
}

/// Proportional advance widths (in 1/2048 em units) for printable ASCII `0x20..=0x7E`,
/// modeled closely on Segoe UI / Tahoma / Arial proportions.
const ASCII_PROPORTIONAL_ADVANCE_2048: [u16; 95] = [
    560,  // ' '
    570,  // '!'
    800,  // '"'
    1150, // '#'
    1100, // '$'
    1660, // '%'
    1440, // '&'
    450,  // '\''
    620,  // '('
    620,  // ')'
    860,  // '*'
    1380, // '+'
    480,  // ','
    810,  // '-'
    480,  // '.'
    780,  // '/'
    1100, // '0'
    1100, // '1'
    1100, // '2'
    1100, // '3'
    1100, // '4'
    1100, // '5'
    1100, // '6'
    1100, // '7'
    1100, // '8'
    1100, // '9'
    480,  // ':'
    480,  // ';'
    1380, // '<'
    1380, // '='
    1380, // '>'
    920,  // '?'
    1820, // '@'
    1320, // 'A'
    1200, // 'B'
    1280, // 'C'
    1420, // 'D'
    1080, // 'E'
    1020, // 'F'
    1400, // 'G'
    1460, // 'H'
    540,  // 'I'
    760,  // 'J'
    1200, // 'K'
    980,  // 'L'
    1820, // 'M'
    1520, // 'N'
    1520, // 'O'
    1160, // 'P'
    1520, // 'Q'
    1240, // 'R'
    1080, // 'S'
    1120, // 'T'
    1420, // 'U'
    1280, // 'V'
    1900, // 'W'
    1220, // 'X'
    1140, // 'Y'
    1140, // 'Z'
    620,  // '['
    780,  // '\\'
    620,  // ']'
    1380, // '^'
    860,  // '_'
    560,  // '`'
    1040, // 'a'
    1200, // 'b'
    960,  // 'c'
    1200, // 'd'
    1080, // 'e'
    660,  // 'f'
    1200, // 'g'
    1160, // 'h'
    490,  // 'i'
    500,  // 'j'
    1000, // 'k'
    490,  // 'l'
    1760, // 'm'
    1160, // 'n'
    1200, // 'o'
    1200, // 'p'
    1200, // 'q'
    720,  // 'r'
    880,  // 's'
    680,  // 't'
    1160, // 'u'
    1000, // 'v'
    1500, // 'w'
    980,  // 'x'
    1000, // 'y'
    940,  // 'z'
    640,  // '{'
    540,  // '|'
    640,  // '}'
    1380, // '~'
];

/// User-mode Font Driver Host (`fontdrvhost.exe`) with instant pre-warmed registry
/// and `(font_id, size_px, codepoint)` glyph cache.
#[derive(Debug)]
pub struct FontDrvHost {
    fonts: BTreeMap<FontId, SystemFontEntry>,
    name_index: BTreeMap<String, FontId>,
    glyph_cache: BTreeMap<GlyphKey, CachedGlyph>,
    max_cached_glyphs: usize,
    cache_hits: u64,
    cache_misses: u64,
}

impl Default for FontDrvHost {
    fn default() -> Self {
        Self::new()
    }
}

impl FontDrvHost {
    /// Construct `fontdrvhost.exe` with all 10 core Windows system fonts pre-warmed
    /// in memory (zero filesystem scans of `C:\Windows\Fonts\`).
    pub fn new() -> Self {
        let mut host = Self {
            fonts: BTreeMap::new(),
            name_index: BTreeMap::new(),
            glyph_cache: BTreeMap::new(),
            max_cached_glyphs: 8192,
            cache_hits: 0,
            cache_misses: 0,
        };

        let entries = [
            SystemFontEntry {
                id: FONT_SEGOE_UI,
                family: String::from("Segoe UI"),
                file_name: String::from("segoeui.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 2210,
                    descent: 514,
                    line_gap: 0,
                    avg_char_width: 904,
                    max_char_width: 2458,
                    cap_height: 1434,
                    x_height: 1024,
                    is_monospace: false,
                    is_symbol: false,
                },
                width_scale_permille: 1000,
            },
            SystemFontEntry {
                id: FONT_TAHOMA,
                family: String::from("Tahoma"),
                file_name: String::from("tahoma.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 2049,
                    descent: 423,
                    line_gap: 0,
                    avg_char_width: 909,
                    max_char_width: 2304,
                    cap_height: 1489,
                    x_height: 1118,
                    is_monospace: false,
                    is_symbol: false,
                },
                width_scale_permille: 1020,
            },
            SystemFontEntry {
                id: FONT_MICROSOFT_SANS_SERIF,
                family: String::from("Microsoft Sans Serif"),
                file_name: String::from("micross.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 1888,
                    descent: 430,
                    line_gap: 0,
                    avg_char_width: 920,
                    max_char_width: 2350,
                    cap_height: 1466,
                    x_height: 1068,
                    is_monospace: false,
                    is_symbol: false,
                },
                width_scale_permille: 1010,
            },
            SystemFontEntry {
                id: FONT_MS_SANS_SERIF,
                family: String::from("MS Sans Serif"),
                file_name: String::from("sserife.fon"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 1840,
                    descent: 420,
                    line_gap: 0,
                    avg_char_width: 910,
                    max_char_width: 2240,
                    cap_height: 1430,
                    x_height: 1040,
                    is_monospace: false,
                    is_symbol: false,
                },
                width_scale_permille: 990,
            },
            SystemFontEntry {
                id: FONT_CONSOLAS,
                family: String::from("Consolas"),
                file_name: String::from("consola.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 1521,
                    descent: 479,
                    line_gap: 400,
                    avg_char_width: 1126,
                    max_char_width: 1126,
                    cap_height: 1308,
                    x_height: 983,
                    is_monospace: true,
                    is_symbol: false,
                },
                width_scale_permille: 1000,
            },
            SystemFontEntry {
                id: FONT_COURIER_NEW,
                family: String::from("Courier New"),
                file_name: String::from("cour.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 1705,
                    descent: 615,
                    line_gap: 0,
                    avg_char_width: 1229,
                    max_char_width: 1229,
                    cap_height: 1170,
                    x_height: 866,
                    is_monospace: true,
                    is_symbol: false,
                },
                width_scale_permille: 1000,
            },
            SystemFontEntry {
                id: FONT_ARIAL,
                family: String::from("Arial"),
                file_name: String::from("arial.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 1854,
                    descent: 434,
                    line_gap: 67,
                    avg_char_width: 904,
                    max_char_width: 2458,
                    cap_height: 1467,
                    x_height: 1062,
                    is_monospace: false,
                    is_symbol: false,
                },
                width_scale_permille: 1015,
            },
            SystemFontEntry {
                id: FONT_TIMES_NEW_ROMAN,
                family: String::from("Times New Roman"),
                file_name: String::from("times.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 1825,
                    descent: 443,
                    line_gap: 87,
                    avg_char_width: 821,
                    max_char_width: 2400,
                    cap_height: 1356,
                    x_height: 916,
                    is_monospace: false,
                    is_symbol: false,
                },
                width_scale_permille: 940,
            },
            SystemFontEntry {
                id: FONT_MARLETT,
                family: String::from("Marlett"),
                file_name: String::from("marlett.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 2048,
                    descent: 0,
                    line_gap: 0,
                    avg_char_width: 2048,
                    max_char_width: 2048,
                    cap_height: 2048,
                    x_height: 2048,
                    is_monospace: true,
                    is_symbol: true,
                },
                width_scale_permille: 1000,
            },
            SystemFontEntry {
                id: FONT_SEGOE_MDL2_ASSETS,
                family: String::from("Segoe MDL2 Assets"),
                file_name: String::from("segmdl2.ttf"),
                metrics: FontMetrics {
                    units_per_em: 2048,
                    ascent: 2048,
                    descent: 0,
                    line_gap: 0,
                    avg_char_width: 2048,
                    max_char_width: 2048,
                    cap_height: 2048,
                    x_height: 2048,
                    is_monospace: true,
                    is_symbol: true,
                },
                width_scale_permille: 1000,
            },
        ];

        for entry in entries {
            let key = entry.family.to_ascii_lowercase();
            let id = entry.id;
            host.fonts.insert(id, entry);
            host.name_index.insert(key, id);
        }

        // Standard Windows font substitution aliases (`FontSubstitutes`).
        host.name_index
            .insert(String::from("ms shell dlg"), FONT_MICROSOFT_SANS_SERIF);
        host.name_index
            .insert(String::from("ms shell dlg 2"), FONT_TAHOMA);
        host.name_index
            .insert(String::from("segoe ui variable"), FONT_SEGOE_UI);
        host.name_index
            .insert(String::from("segoe fluent icons"), FONT_SEGOE_MDL2_ASSETS);
        host.name_index
            .insert(String::from("helvetica"), FONT_ARIAL);
        host.name_index
            .insert(String::from("courier"), FONT_COURIER_NEW);
        host.name_index
            .insert(String::from("times"), FONT_TIMES_NEW_ROMAN);

        host
    }

    /// Resolve a font family name (case-insensitive, including Windows FontSubstitutes)
    /// to its `FontId`.
    pub fn resolve_family(&self, family: &str) -> Option<FontId> {
        let normalized = family.trim().to_ascii_lowercase();
        self.name_index.get(&normalized).copied()
    }

    /// Resolve a font family name, falling back to `Segoe UI` if unknown.
    pub fn resolve_family_or_default(&self, family: &str) -> FontId {
        self.resolve_family(family).unwrap_or(FONT_SEGOE_UI)
    }

    /// Look up a pre-warmed font entry by ID.
    pub fn font(&self, font_id: FontId) -> Option<&SystemFontEntry> {
        self.fonts.get(&font_id)
    }

    /// Enumerate all pre-warmed system fonts without touching any disk path.
    pub fn enumerate_fonts(&self) -> Vec<&SystemFontEntry> {
        self.fonts.values().collect()
    }

    /// Compute scaled pixel metrics for `(font_id, point_size, dpi)` (supports 96/120/144+ DPI).
    pub fn scaled_metrics_for_pt(&self, font_id: FontId, pt: u16, dpi: u16) -> Option<ScaledFontMetrics> {
        let size_px = pt_to_px(pt, dpi);
        self.scaled_metrics(font_id, size_px, dpi)
    }

    /// Compute scaled pixel metrics for `(font_id, size_px, dpi)`.
    pub fn scaled_metrics(&self, font_id: FontId, size_px: u16, dpi: u16) -> Option<ScaledFontMetrics> {
        let entry = self.fonts.get(&font_id)?;
        let m = entry.metrics;
        let upm = (m.units_per_em as i32).max(1);
        let px = size_px as i32;

        let scale = |v: i32| -> i32 { (v * px + upm / 2) / upm };
        let ascent_px = scale(m.ascent as i32).max(1);
        let descent_px = scale(m.descent as i32).max(0);
        let line_gap_px = scale(m.line_gap as i32).max(0);
        let line_height_px = (ascent_px + descent_px + line_gap_px).max(px);
        let avg_char_width_px = scale(m.avg_char_width as i32).max(1);
        let max_char_width_px = scale(m.max_char_width as i32).max(avg_char_width_px);

        Some(ScaledFontMetrics {
            font_id,
            size_px,
            dpi,
            ascent_px,
            descent_px,
            line_gap_px,
            line_height_px,
            avg_char_width_px,
            max_char_width_px,
        })
    }

    /// Compute the advance width in pixels for a single Unicode codepoint.
    pub fn char_advance_px(&self, font_id: FontId, size_px: u16, codepoint: u32) -> i32 {
        let Some(entry) = self.fonts.get(&font_id) else {
            return (size_px as i32 / 2).max(1);
        };
        let m = entry.metrics;
        let upm = (m.units_per_em as i32).max(1);
        let px = size_px as i32;

        if m.is_symbol {
            return px.max(1);
        }
        if m.is_monospace {
            return ((m.avg_char_width as i32) * px + upm / 2) / upm;
        }

        let adv_2048: i32 = if (0x20..=0x7E).contains(&codepoint) {
            ASCII_PROPORTIONAL_ADVANCE_2048[(codepoint - 0x20) as usize] as i32
        } else if codepoint == 0x09 {
            // Tab = 4 spaces.
            (ASCII_PROPORTIONAL_ADVANCE_2048[0] as i32) * 4
        } else if (0x3000..=0x9FFF).contains(&codepoint) || (0xAC00..=0xD7AF).contains(&codepoint) {
            // Full-width CJK / Hangul.
            2048
        } else if (0xE000..=0xF8FF).contains(&codepoint) {
            // Private Use Area icons.
            2048
        } else {
            m.avg_char_width as i32
        };

        let scaled_units = (adv_2048 * (entry.width_scale_permille as i32) + 500) / 1000;
        ((scaled_units * px + upm / 2) / upm).max(1)
    }

    /// Measure a UTF-8 string in pixels using instant metric tables.
    pub fn measure_text(&self, font_id: FontId, size_px: u16, text: &str) -> TextExtent {
        let metrics = self
            .scaled_metrics(font_id, size_px, DPI_96)
            .unwrap_or(ScaledFontMetrics {
                font_id,
                size_px,
                dpi: DPI_96,
                ascent_px: size_px as i32,
                descent_px: 0,
                line_gap_px: 0,
                line_height_px: size_px as i32,
                avg_char_width_px: (size_px as i32 / 2).max(1),
                max_char_width_px: size_px as i32,
            });

        let mut width_px = 0i32;
        for ch in text.chars() {
            if ch == '\r' || ch == '\n' {
                continue;
            }
            width_px += self.char_advance_px(font_id, size_px, ch as u32);
        }

        TextExtent {
            width_px,
            height_px: metrics.line_height_px,
            ascent_px: metrics.ascent_px,
            descent_px: metrics.descent_px,
        }
    }

    /// Look up or rasterize a glyph in the `(font_id, size_px, codepoint)` cache.
    pub fn get_or_rasterize_glyph(
        &mut self,
        font_id: FontId,
        size_px: u16,
        codepoint: u32,
    ) -> &CachedGlyph {
        let key = GlyphKey::new(font_id, size_px, codepoint);
        if self.glyph_cache.contains_key(&key) {
            self.cache_hits += 1;
            return self.glyph_cache.get(&key).unwrap();
        }

        self.cache_misses += 1;
        if self.glyph_cache.len() >= self.max_cached_glyphs {
            if let Some(&first_key) = self.glyph_cache.keys().next() {
                self.glyph_cache.remove(&first_key);
            }
        }

        let glyph = self.rasterize_glyph(key);
        self.glyph_cache.insert(key, glyph);
        self.glyph_cache.get(&key).unwrap()
    }

    /// Pre-warm printable ASCII glyphs (`0x20..=0x7E`) for a font/size pair.
    pub fn prewarm_ascii(&mut self, font_id: FontId, size_px: u16) -> usize {
        let mut count = 0;
        for cp in 0x20u32..=0x7Eu32 {
            let _ = self.get_or_rasterize_glyph(font_id, size_px, cp);
            count += 1;
        }
        count
    }

    /// Clear cached rasterized glyphs while keeping the pre-warmed font registry intact.
    pub fn clear_glyph_cache(&mut self) {
        self.glyph_cache.clear();
    }

    /// Return font host statistics (`disk_scans` is always 0).
    pub fn stats(&self) -> FontDrvStats {
        FontDrvStats {
            loaded_fonts: self.fonts.len(),
            cached_glyphs: self.glyph_cache.len(),
            cache_hits: self.cache_hits,
            cache_misses: self.cache_misses,
            disk_scans: 0,
        }
    }

    fn rasterize_glyph(&self, key: GlyphKey) -> CachedGlyph {
        let advance_x = self.char_advance_px(key.font_id, key.size_px, key.codepoint);
        let ascent = self
            .scaled_metrics(key.font_id, key.size_px, DPI_96)
            .map(|m| m.ascent_px)
            .unwrap_or(key.size_px as i32);

        // Whitespace and control characters have empty bitmaps.
        if key.codepoint <= 0x20 {
            return CachedGlyph {
                key,
                advance_x,
                bearing_x: 0,
                bearing_y: 0,
                width: 0,
                height: 0,
                alpha_bitmap: Vec::new(),
            };
        }

        let w = (advance_x.max(2) as u16).min(key.size_px.max(2));
        let h = ((key.size_px as u32 * 3) / 4).clamp(4, key.size_px.max(4) as u32) as u16;
        let mut alpha = vec![0u8; (w as usize) * (h as usize)];

        // Deterministic anti-aliased stroke coverage for headless/fallback glyph rasterization.
        let seed = key
            .codepoint
            .wrapping_mul(0x9E37_79B1)
            .wrapping_add(key.font_id.wrapping_mul(0x85EB_CA77));
        let stroke = (key.size_px / 10).max(1) as usize;
        let wu = w as usize;
        let hu = h as usize;

        for y in 0..hu {
            for x in 0..wu {
                let on_border = x < stroke || x + stroke >= wu || y < stroke || y + stroke >= hu;
                let on_mid = (y == hu / 2 && (seed & 1) == 0) || (x == wu / 2 && (seed & 2) != 0);
                let on_diag = ((x + y) % 5 == (seed as usize % 5)) && (seed & 4) != 0;
                if on_border || on_mid {
                    alpha[y * wu + x] = 0xFF;
                } else if on_diag {
                    alpha[y * wu + x] = 0x90;
                }
            }
        }

        CachedGlyph {
            key,
            advance_x,
            bearing_x: 1,
            bearing_y: ascent.min(key.size_px as i32),
            width: w,
            height: h,
            alpha_bitmap: alpha,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_ten_system_fonts_are_prewarmed_with_zero_disk_scans() {
        let host = FontDrvHost::new();
        assert_eq!(host.enumerate_fonts().len(), 10);
        assert_eq!(host.stats().disk_scans, 0);

        let required = [
            "Segoe UI",
            "Tahoma",
            "Microsoft Sans Serif",
            "MS Sans Serif",
            "Consolas",
            "Courier New",
            "Arial",
            "Times New Roman",
            "Marlett",
            "Segoe MDL2 Assets",
        ];
        for name in required {
            assert!(
                host.resolve_family(name).is_some(),
                "missing pre-warmed font: {name}"
            );
        }

        // Case-insensitive + FontSubstitutes aliases.
        assert_eq!(host.resolve_family("ms shell dlg"), Some(FONT_MICROSOFT_SANS_SERIF));
        assert_eq!(host.resolve_family("MS Shell Dlg 2"), Some(FONT_TAHOMA));
    }

    #[test]
    fn dpi_scaling_and_proportional_vs_monospace_metrics() {
        let host = FontDrvHost::new();

        // 9pt at 96 / 120 / 144 DPI -> 12px / 15px / 18px.
        assert_eq!(pt_to_px(9, DPI_96), 12);
        assert_eq!(pt_to_px(9, DPI_120), 15);
        assert_eq!(pt_to_px(9, DPI_144), 18);

        let m96 = host.scaled_metrics_for_pt(FONT_SEGOE_UI, 9, DPI_96).unwrap();
        let m144 = host.scaled_metrics_for_pt(FONT_SEGOE_UI, 9, DPI_144).unwrap();
        assert!(m144.line_height_px > m96.line_height_px);
        assert!(m96.ascent_px > 0 && m96.descent_px > 0);

        // Proportional font: 'W' is wider than 'i'.
        let w_adv = host.char_advance_px(FONT_SEGOE_UI, 16, 'W' as u32);
        let i_adv = host.char_advance_px(FONT_SEGOE_UI, 16, 'i' as u32);
        assert!(w_adv > i_adv);

        // Monospace font: 'W' and 'i' have identical advance width.
        let cw = host.char_advance_px(FONT_CONSOLAS, 16, 'W' as u32);
        let ci = host.char_advance_px(FONT_CONSOLAS, 16, 'i' as u32);
        assert_eq!(cw, ci);

        let ext = host.measure_text(FONT_SEGOE_UI, 12, "Hello, Windows!");
        assert!(ext.width_px > 0 && ext.height_px >= 12);
    }

    #[test]
    fn glyph_cache_tracks_hits_and_misses() {
        let mut host = FontDrvHost::new();
        let g1 = host.get_or_rasterize_glyph(FONT_SEGOE_UI, 14, 'A' as u32).clone();
        assert!(!g1.alpha_bitmap.is_empty());
        assert_eq!(host.stats().cache_misses, 1);
        assert_eq!(host.stats().cache_hits, 0);

        let g2 = host.get_or_rasterize_glyph(FONT_SEGOE_UI, 14, 'A' as u32).clone();
        assert_eq!(g1.width, g2.width);
        assert_eq!(host.stats().cache_misses, 1);
        assert_eq!(host.stats().cache_hits, 1);

        // Space has empty bitmap but positive advance.
        let sp = host.get_or_rasterize_glyph(FONT_SEGOE_UI, 14, ' ' as u32).clone();
        assert!(sp.alpha_bitmap.is_empty());
        assert!(sp.advance_x > 0);
    }
}
