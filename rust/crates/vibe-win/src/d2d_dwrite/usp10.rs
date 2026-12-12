//! `usp10.dll` Uniscribe Complex Script Engine.
//!
//! Provides script itemization with simplified UAX #9 BiDi embedding levels,
//! glyph shaping with ligatures (`fi`, `fl`, `ff`, `ffi`, `ffl`) and logical
//! cluster mapping (`log_clust`), glyph placement with proportional advances,
//! kerning pairs, and GPOS diacritic offsets, line/word/grapheme break
//! attributes, and logical-to-visual caret hit testing (`script_cp_to_x` /
//! `script_x_to_cp`).

/// Unicode script classification produced by [`script_itemize`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ScriptId {
    Undefined,
    Latin,
    Cyrillic,
    Greek,
    Arabic,
    Hebrew,
    Cjk,
    Digits,
    Punctuation,
    Whitespace,
}

/// BiDi and shaping state attached to a script run (`SCRIPT_STATE`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScriptState {
    /// UAX #9 BiDi embedding level (even = LTR, odd = RTL).
    pub bidi_level: u8,
    pub override_direction: bool,
    pub inhibit_sym_swap: bool,
    pub arabic_num_context: bool,
}

/// Per-run analysis metadata (`SCRIPT_ANALYSIS`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScriptAnalysis {
    pub script: ScriptId,
    pub rtl: bool,
    pub layout_rtl: bool,
    pub link_before: bool,
    pub link_after: bool,
    pub logical_order: bool,
    pub no_glyph_index: bool,
    pub state: ScriptState,
}

impl ScriptAnalysis {
    pub fn new(script: ScriptId, bidi_level: u8, base_rtl: bool) -> Self {
        Self {
            script,
            rtl: (bidi_level & 1) == 1,
            layout_rtl: base_rtl,
            link_before: false,
            link_after: false,
            logical_order: false,
            no_glyph_index: false,
            state: ScriptState {
                bidi_level,
                override_direction: false,
                inhibit_sym_swap: false,
                arabic_num_context: script == ScriptId::Arabic,
            },
        }
    }
}

/// A single directional and script-homogeneous run (`SCRIPT_ITEM`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScriptItem {
    /// Start index in Unicode scalar values (`char` index).
    pub char_pos: usize,
    /// Number of Unicode scalar values in this run.
    pub char_len: usize,
    pub analysis: ScriptAnalysis,
}

/// Visual glyph attributes (`SCRIPT_VISATTR`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScriptVisAttr {
    pub justification: u8,
    pub cluster_start: bool,
    pub diacritic: bool,
    pub zero_width: bool,
    pub reserved: bool,
    pub shape_reserved: u8,
}

/// GPOS glyph positioning offset (`GOFFSET`), in logical pixels.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct GlyphOffset {
    /// Horizontal offset along the baseline (positive = advance direction).
    pub du: i32,
    /// Vertical offset perpendicular to the baseline (positive = upward).
    pub dv: i32,
}

/// Run-level ABC width summary (`ABC`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AbcWidth {
    pub abc_a: i32,
    pub abc_b: u32,
    pub abc_c: i32,
}

impl AbcWidth {
    pub fn total_advance(&self) -> i32 {
        self.abc_a + self.abc_b as i32 + self.abc_c
    }
}

/// Logical character break attributes (`SCRIPT_LOGATTR`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct ScriptLogAttr {
    /// Valid line-break opportunity before this character.
    pub soft_break: bool,
    /// Character is whitespace.
    pub white_space: bool,
    /// Valid caret/grapheme stop before this character (false for combining marks).
    pub char_stop: bool,
    /// Valid Ctrl+Arrow word stop before this character.
    pub word_stop: bool,
    /// Invalid character combination.
    pub invalid: bool,
}

/// Output of [`script_shape`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShapeResult {
    /// Visual-order glyph indices.
    pub glyphs: Vec<u16>,
    /// Logical character index -> visual glyph index mapping (`pwLogClust`).
    pub log_clust: Vec<u16>,
    /// Per-glyph visual attributes in visual order (`psva`).
    pub vis_attrs: Vec<ScriptVisAttr>,
}

/// Output of [`script_place`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlaceResult {
    /// Advance widths per visual glyph in logical pixels (`piAdvance`).
    pub advances: Vec<i32>,
    /// GPOS offsets per visual glyph (`pGoffset`).
    pub offsets: Vec<GlyphOffset>,
    /// Aggregate ABC width of the run (`pABC`).
    pub abc: AbcWidth,
}

/// Caret hit-test output of [`script_x_to_cp`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CaretHitTest {
    /// Logical character index within the run.
    pub cp: usize,
    /// True if the hit fell on the trailing half of the character.
    pub trailing: bool,
}

// Well-known presentation-form glyph IDs used for Latin ligatures.
pub const GLYPH_LIGATURE_FF: u16 = 0xFB00;
pub const GLYPH_LIGATURE_FI: u16 = 0xFB01;
pub const GLYPH_LIGATURE_FL: u16 = 0xFB02;
pub const GLYPH_LIGATURE_FFI: u16 = 0xFB03;
pub const GLYPH_LIGATURE_FFL: u16 = 0xFB04;

/// Returns true if `ch` is a Unicode combining diacritical mark.
pub fn is_combining_mark(ch: char) -> bool {
    let cp = ch as u32;
    matches!(
        cp,
        0x0300..=0x036F
            | 0x0483..=0x0489
            | 0x0591..=0x05BD
            | 0x05BF
            | 0x05C1..=0x05C2
            | 0x05C4..=0x05C5
            | 0x05C7
            | 0x0610..=0x061A
            | 0x064B..=0x065F
            | 0x0670
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x20D0..=0x20FF
            | 0xFE20..=0xFE2F
    )
}

/// Classifies a Unicode scalar value into a Uniscribe [`ScriptId`].
pub fn classify_script(ch: char) -> ScriptId {
    let cp = ch as u32;
    if ch.is_whitespace() {
        return ScriptId::Whitespace;
    }
    if ch.is_ascii_digit() || matches!(cp, 0x0660..=0x0669 | 0x06F0..=0x06F9) {
        return ScriptId::Digits;
    }
    if matches!(
        cp,
        0x0041..=0x005A
            | 0x0061..=0x007A
            | 0x00C0..=0x00D6
            | 0x00D8..=0x00F6
            | 0x00F8..=0x024F
            | 0x1E00..=0x1EFF
    ) {
        return ScriptId::Latin;
    }
    if matches!(cp, 0x0370..=0x03FF | 0x1F00..=0x1FFF) {
        return ScriptId::Greek;
    }
    if matches!(cp, 0x0400..=0x052F | 0x2DE0..=0x2DFF | 0xA640..=0xA69F) {
        return ScriptId::Cyrillic;
    }
    if matches!(cp, 0x0590..=0x05FF | 0xFB1D..=0xFB4F) {
        return ScriptId::Hebrew;
    }
    if matches!(
        cp,
        0x0600..=0x06FF | 0x0750..=0x077F | 0x08A0..=0x08FF | 0xFB50..=0xFDFF | 0xFE70..=0xFEFF
    ) {
        return ScriptId::Arabic;
    }
    if matches!(
        cp,
        0x3000..=0x303F
            | 0x3040..=0x309F
            | 0x30A0..=0x30FF
            | 0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xAC00..=0xD7AF
            | 0xF900..=0xFAFF
            | 0xFF00..=0xFFEF
    ) {
        return ScriptId::Cjk;
    }
    if ch.is_ascii_punctuation()
        || matches!(cp, 0x2000..=0x206F | 0x2190..=0x23FF | 0x2500..=0x27BF)
    {
        return ScriptId::Punctuation;
    }
    ScriptId::Undefined
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BidiClass {
    L,
    R,
    En,
    Neutral,
}

fn bidi_class(ch: char, script: ScriptId) -> BidiClass {
    match script {
        ScriptId::Latin | ScriptId::Cyrillic | ScriptId::Greek | ScriptId::Cjk => BidiClass::L,
        ScriptId::Arabic | ScriptId::Hebrew => BidiClass::R,
        ScriptId::Digits => BidiClass::En,
        ScriptId::Whitespace | ScriptId::Punctuation | ScriptId::Undefined => {
            if is_combining_mark(ch) {
                BidiClass::Neutral
            } else {
                BidiClass::Neutral
            }
        }
    }
}

/// Splits Unicode text into script- and direction-homogeneous [`ScriptItem`] runs
/// (`ScriptItemize`).
pub fn script_itemize(text: &str, base_rtl: bool) -> Vec<ScriptItem> {
    let chars: Vec<char> = text.chars().collect();
    if chars.is_empty() {
        return Vec::new();
    }

    let base_level: u8 = if base_rtl { 1 } else { 0 };
    let mut scripts: Vec<ScriptId> = chars.iter().map(|&c| classify_script(c)).collect();

    // Combining marks inherit the script of the preceding base character.
    for i in 1..chars.len() {
        if is_combining_mark(chars[i]) {
            scripts[i] = scripts[i - 1];
        }
    }

    // Resolve simplified UAX #9 embedding levels.
    let classes: Vec<BidiClass> = chars
        .iter()
        .zip(scripts.iter())
        .map(|(&c, &s)| bidi_class(c, s))
        .collect();

    let mut levels = vec![base_level; chars.len()];
    let mut last_strong = if base_rtl { BidiClass::R } else { BidiClass::L };

    for i in 0..chars.len() {
        match classes[i] {
            BidiClass::L => {
                levels[i] = if base_rtl { 2 } else { 0 };
                last_strong = BidiClass::L;
            }
            BidiClass::R => {
                levels[i] = 1;
                last_strong = BidiClass::R;
            }
            BidiClass::En => {
                // European/Arabic digits run LTR inside both LTR (level 0) and RTL (level 2).
                levels[i] = if last_strong == BidiClass::R || base_rtl {
                    2
                } else {
                    0
                };
            }
            BidiClass::Neutral => {
                // Look ahead for the next strong character to resolve neutral runs.
                let next_strong = classes[i + 1..]
                    .iter()
                    .copied()
                    .find(|&c| c == BidiClass::L || c == BidiClass::R)
                    .unwrap_or(if base_rtl { BidiClass::R } else { BidiClass::L });
                if last_strong == next_strong {
                    levels[i] = if last_strong == BidiClass::R {
                        1
                    } else if base_rtl {
                        2
                    } else {
                        0
                    };
                } else {
                    levels[i] = base_level;
                }
            }
        }
    }

    let mut items = Vec::new();
    let mut run_start = 0usize;
    let mut run_script = scripts[0];
    let mut run_level = levels[0];

    for i in 1..chars.len() {
        if scripts[i] != run_script || levels[i] != run_level {
            items.push(ScriptItem {
                char_pos: run_start,
                char_len: i - run_start,
                analysis: ScriptAnalysis::new(run_script, run_level, base_rtl),
            });
            run_start = i;
            run_script = scripts[i];
            run_level = levels[i];
        }
    }

    items.push(ScriptItem {
        char_pos: run_start,
        char_len: chars.len() - run_start,
        analysis: ScriptAnalysis::new(run_script, run_level, base_rtl),
    });

    items
}

/// Deterministic glyph index mapping for a single scalar value.
pub fn char_to_glyph(ch: char) -> u16 {
    let cp = ch as u32;
    if cp <= 0xFFFF {
        cp as u16
    } else {
        // Fold supplementary plane codepoints into Private Use Area range 0xE000..=0xF7FF.
        0xE000u16.wrapping_add(((cp - 0x10000) % 0x1800) as u16)
    }
}

/// Shapes a single script run into visual-order glyphs, logical cluster indices,
/// and visual attributes (`ScriptShape`).
pub fn script_shape(
    chars: &[char],
    analysis: &ScriptAnalysis,
    enable_ligatures: bool,
) -> ShapeResult {
    if chars.is_empty() {
        return ShapeResult {
            glyphs: Vec::new(),
            log_clust: Vec::new(),
            vis_attrs: Vec::new(),
        };
    }

    let mut glyphs = Vec::with_capacity(chars.len());
    let mut log_clust = vec![0u16; chars.len()];
    let mut vis_attrs = Vec::with_capacity(chars.len());

    let mut i = 0usize;
    while i < chars.len() {
        // Latin standard ligature substitution (f-ligatures).
        if enable_ligatures && analysis.script == ScriptId::Latin && chars[i] == 'f' {
            if i + 2 < chars.len() && chars[i + 1] == 'f' && chars[i + 2] == 'i' {
                let gidx = glyphs.len() as u16;
                glyphs.push(GLYPH_LIGATURE_FFI);
                vis_attrs.push(ScriptVisAttr {
                    cluster_start: true,
                    ..ScriptVisAttr::default()
                });
                log_clust[i] = gidx;
                log_clust[i + 1] = gidx;
                log_clust[i + 2] = gidx;
                i += 3;
                continue;
            }
            if i + 2 < chars.len() && chars[i + 1] == 'f' && chars[i + 2] == 'l' {
                let gidx = glyphs.len() as u16;
                glyphs.push(GLYPH_LIGATURE_FFL);
                vis_attrs.push(ScriptVisAttr {
                    cluster_start: true,
                    ..ScriptVisAttr::default()
                });
                log_clust[i] = gidx;
                log_clust[i + 1] = gidx;
                log_clust[i + 2] = gidx;
                i += 3;
                continue;
            }
            if i + 1 < chars.len() && chars[i + 1] == 'i' {
                let gidx = glyphs.len() as u16;
                glyphs.push(GLYPH_LIGATURE_FI);
                vis_attrs.push(ScriptVisAttr {
                    cluster_start: true,
                    ..ScriptVisAttr::default()
                });
                log_clust[i] = gidx;
                log_clust[i + 1] = gidx;
                i += 2;
                continue;
            }
            if i + 1 < chars.len() && chars[i + 1] == 'l' {
                let gidx = glyphs.len() as u16;
                glyphs.push(GLYPH_LIGATURE_FL);
                vis_attrs.push(ScriptVisAttr {
                    cluster_start: true,
                    ..ScriptVisAttr::default()
                });
                log_clust[i] = gidx;
                log_clust[i + 1] = gidx;
                i += 2;
                continue;
            }
            if i + 1 < chars.len() && chars[i + 1] == 'f' {
                let gidx = glyphs.len() as u16;
                glyphs.push(GLYPH_LIGATURE_FF);
                vis_attrs.push(ScriptVisAttr {
                    cluster_start: true,
                    ..ScriptVisAttr::default()
                });
                log_clust[i] = gidx;
                log_clust[i + 1] = gidx;
                i += 2;
                continue;
            }
        }

        let ch = chars[i];
        let diacritic = is_combining_mark(ch);
        let gidx = glyphs.len() as u16;
        glyphs.push(char_to_glyph(ch));
        vis_attrs.push(ScriptVisAttr {
            justification: if ch.is_whitespace() { 2 } else { 0 },
            cluster_start: !diacritic,
            diacritic,
            zero_width: diacritic || matches!(ch as u32, 0x200B..=0x200F | 0xFEFF),
            reserved: false,
            shape_reserved: 0,
        });

        // Combining marks belong to the preceding base character's cluster.
        if diacritic && i > 0 {
            log_clust[i] = log_clust[i - 1];
        } else {
            log_clust[i] = gidx;
        }
        i += 1;
    }

    // Visual order for RTL runs: reverse glyph stream and remap log_clust.
    if analysis.rtl && !analysis.logical_order && !glyphs.is_empty() {
        let gcount = glyphs.len();
        glyphs.reverse();
        vis_attrs.reverse();
        for clust in &mut log_clust {
            *clust = (gcount - 1 - (*clust as usize)) as u16;
        }
    }

    ShapeResult {
        glyphs,
        log_clust,
        vis_attrs,
    }
}

/// Returns the proportional advance width in logical pixels for a glyph at `font_size_px`.
pub fn glyph_base_advance(glyph: u16, font_size_px: i32) -> i32 {
    let em = font_size_px.max(1);
    match glyph {
        // Zero-width format controls
        0x200B..=0x200F | 0xFEFF => 0,
        // Space
        0x0020 => (em * 32 + 50) / 100,
        // Narrow Latin & punctuation
        0x0021 | 0x0027 | 0x002C | 0x002E | 0x003A | 0x003B | 0x0069 | 0x006C | 0x007C => {
            (em * 28 + 50) / 100
        }
        // Semi-narrow
        0x0049 | 0x0066 | 0x006A | 0x0072 | 0x0074 | 0x0028 | 0x0029 | 0x005B | 0x005D => {
            (em * 36 + 50) / 100
        }
        // Wide Latin
        0x004D | 0x0057 | 0x006D | 0x0077 => (em * 82 + 50) / 100,
        // Standard uppercase Latin
        0x0041..=0x005A => (em * 66 + 50) / 100,
        // Standard lowercase Latin & digits
        0x0030..=0x0039 | 0x0061..=0x007A => (em * 54 + 50) / 100,
        // Ligatures
        GLYPH_LIGATURE_FI | GLYPH_LIGATURE_FL => (em * 58 + 50) / 100,
        GLYPH_LIGATURE_FF => (em * 64 + 50) / 100,
        GLYPH_LIGATURE_FFI | GLYPH_LIGATURE_FFL => (em * 86 + 50) / 100,
        // Full-width CJK
        0x3000..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF => em,
        // Arabic / Hebrew
        0x0590..=0x06FF => (em * 52 + 50) / 100,
        // Default proportional width
        _ => (em * 56 + 50) / 100,
    }
    .max(1)
}

/// Pair kerning adjustment (in logical pixels, negative tightens spacing).
pub fn kerning_pair_adjust(left: u16, right: u16, font_size_px: i32) -> i32 {
    let em = font_size_px.max(1);
    let pct: i32 = match (left, right) {
        (0x0041, 0x0056) | (0x0056, 0x0041) => -10, // AV, VA
        (0x0041, 0x0057) | (0x0057, 0x0041) => -8,  // AW, WA
        (0x0041, 0x0059) | (0x0059, 0x0041) => -10, // AY, YA
        (0x0054, 0x006F) | (0x0054, 0x0061) | (0x0054, 0x0065) => -8, // To, Ta, Te
        (0x004C, 0x0054) | (0x004C, 0x0059) | (0x004C, 0x0056) => -9, // LT, LY, LV
        (0x0059, 0x006F) | (0x0056, 0x006F) | (0x0057, 0x006F) => -7, // Yo, Vo, Wo
        (0x0046, 0x002E) | (0x0050, 0x002E) | (0x0054, 0x002E) => -10, // F., P., T.
        _ => 0,
    };
    if pct == 0 {
        0
    } else {
        (em * pct) / 100
    }
}

/// Computes glyph advance widths, kerning adjustments, GPOS offsets, and run ABC
/// width (`ScriptPlace`).
pub fn script_place(
    glyphs: &[u16],
    vis_attrs: &[ScriptVisAttr],
    _analysis: &ScriptAnalysis,
    font_size_px: i32,
) -> PlaceResult {
    let n = glyphs.len();
    let mut advances = vec![0i32; n];
    let mut offsets = vec![GlyphOffset::default(); n];

    for i in 0..n {
        let va = vis_attrs.get(i).copied().unwrap_or_default();
        if va.zero_width || va.diacritic {
            advances[i] = 0;
            if va.diacritic {
                // Position combining mark centered over preceding base glyph.
                let prev_adv = if i > 0 { advances[i - 1] } else { font_size_px / 2 };
                offsets[i] = GlyphOffset {
                    du: -(prev_adv / 2),
                    dv: (font_size_px * 18) / 100,
                };
            }
        } else {
            advances[i] = glyph_base_advance(glyphs[i], font_size_px);
        }
    }

    // Apply kerning pairs between consecutive non-zero-width glyphs.
    for i in 0..n.saturating_sub(1) {
        if advances[i] > 0 && advances[i + 1] > 0 {
            let kern = kerning_pair_adjust(glyphs[i], glyphs[i + 1], font_size_px);
            advances[i] = (advances[i] + kern).max(1);
        }
    }

    let total: i32 = advances.iter().sum();
    let abc = AbcWidth {
        abc_a: 0,
        abc_b: total.max(0) as u32,
        abc_c: 0,
    };

    PlaceResult {
        advances,
        offsets,
        abc,
    }
}

/// Computes logical character break attributes (`ScriptBreak`).
pub fn script_break(chars: &[char], _analysis: &ScriptAnalysis) -> Vec<ScriptLogAttr> {
    let mut attrs = Vec::with_capacity(chars.len());
    for (i, &ch) in chars.iter().enumerate() {
        let ws = ch.is_whitespace();
        let mark = is_combining_mark(ch);
        let prev = if i > 0 { Some(chars[i - 1]) } else { None };
        let prev_ws = prev.map(|c| c.is_whitespace()).unwrap_or(false);
        let prev_hyphen = prev == Some('-');
        let is_cjk = classify_script(ch) == ScriptId::Cjk;
        let prev_cjk = prev.map(|c| classify_script(c) == ScriptId::Cjk).unwrap_or(false);

        let soft_break = i > 0 && !mark && (prev_ws || prev_hyphen || is_cjk || prev_cjk);
        let word_stop = i == 0
            || (!mark
                && (prev_ws && !ws
                    || (prev.map(|c| c.is_alphanumeric()).unwrap_or(false)
                        != ch.is_alphanumeric()
                        && !ws)));

        attrs.push(ScriptLogAttr {
            soft_break,
            white_space: ws,
            char_stop: !mark,
            word_stop,
            invalid: false,
        });
    }
    attrs
}

/// Converts a logical character position (`cp`, leading or trailing edge) into an
/// X pixel offset relative to the left edge of the run (`ScriptCPtoX`).
pub fn script_cp_to_x(
    cp: usize,
    trailing: bool,
    chars_len: usize,
    log_clust: &[u16],
    _vis_attrs: &[ScriptVisAttr],
    advances: &[i32],
    analysis: &ScriptAnalysis,
) -> i32 {
    let total_width: i32 = advances.iter().sum();
    if chars_len == 0 || advances.is_empty() || log_clust.is_empty() {
        return 0;
    }

    let clamped_cp = cp.min(chars_len.saturating_sub(1));
    let target_glyph = (log_clust[clamped_cp] as usize).min(advances.len() - 1);

    // Find all logical characters sharing this glyph cluster (e.g., ligature).
    let mut cluster_start = clamped_cp;
    while cluster_start > 0 && log_clust[cluster_start - 1] as usize == target_glyph {
        cluster_start -= 1;
    }
    let mut cluster_end = clamped_cp + 1;
    while cluster_end < chars_len && log_clust[cluster_end] as usize == target_glyph {
        cluster_end += 1;
    }
    let cluster_chars = (cluster_end - cluster_start).max(1);
    let offset_in_cluster = (clamped_cp - cluster_start) + usize::from(trailing);

    let glyph_left: i32 = advances[..target_glyph].iter().sum();
    let glyph_w = advances[target_glyph];
    let sub_x = (glyph_w * offset_in_cluster as i32) / cluster_chars as i32;

    if analysis.rtl {
        // In RTL, logical leading edge is the right edge of the glyph.
        (glyph_left + glyph_w - sub_x).clamp(0, total_width)
    } else {
        (glyph_left + sub_x).clamp(0, total_width)
    }
}

/// Converts an X pixel coordinate relative to the left edge of the run into a
/// logical character position and trailing flag (`ScriptXtoCP`).
pub fn script_x_to_cp(
    x: i32,
    chars_len: usize,
    log_clust: &[u16],
    _vis_attrs: &[ScriptVisAttr],
    advances: &[i32],
    analysis: &ScriptAnalysis,
) -> CaretHitTest {
    if chars_len == 0 || advances.is_empty() || log_clust.is_empty() {
        return CaretHitTest {
            cp: 0,
            trailing: false,
        };
    }

    let total_width: i32 = advances.iter().sum();
    if x < 0 {
        return if analysis.rtl {
            CaretHitTest {
                cp: chars_len - 1,
                trailing: true,
            }
        } else {
            CaretHitTest {
                cp: 0,
                trailing: false,
            }
        };
    }
    if x >= total_width {
        return if analysis.rtl {
            CaretHitTest {
                cp: 0,
                trailing: false,
            }
        } else {
            CaretHitTest {
                cp: chars_len - 1,
                trailing: true,
            }
        };
    }

    // Find visual glyph covering x.
    let mut cursor = 0i32;
    let mut hit_glyph = advances.len() - 1;
    let mut local_x = 0i32;
    for (gi, &adv) in advances.iter().enumerate() {
        if x < cursor + adv {
            hit_glyph = gi;
            local_x = x - cursor;
            break;
        }
        cursor += adv;
    }

    let glyph_w = advances[hit_glyph].max(1);

    // Collect logical characters mapped to this glyph.
    let mut cluster_start = None;
    let mut cluster_end = 0usize;
    for (ci, &g) in log_clust.iter().enumerate().take(chars_len) {
        if g as usize == hit_glyph {
            if cluster_start.is_none() {
                cluster_start = Some(ci);
            }
            cluster_end = ci + 1;
        }
    }

    let start = cluster_start.unwrap_or(0);
    let count = (cluster_end.saturating_sub(start)).max(1);

    // Distance from logical leading edge of the cluster.
    let logical_dx = if analysis.rtl {
        glyph_w - local_x
    } else {
        local_x
    };

    let scaled = (logical_dx.clamp(0, glyph_w) as usize) * count;
    let sub_index = (scaled / glyph_w as usize).min(count - 1);
    let sub_rem = scaled % glyph_w as usize;
    let trailing = sub_rem * 2 >= glyph_w as usize;

    CaretHitTest {
        cp: (start + sub_index).min(chars_len - 1),
        trailing,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn itemize_splits_mixed_scripts_and_bidi_levels() {
        let text = "Hello \u{0645}\u{0631}\u{062D}\u{0628}\u{0627} 123 \u{4E2D}\u{6587}!";
        let items = script_itemize(text, false);
        assert!(items.len() >= 5);

        let latin = items.iter().find(|it| it.analysis.script == ScriptId::Latin).unwrap();
        assert!(!latin.analysis.rtl);
        assert_eq!(latin.analysis.state.bidi_level, 0);

        let arabic = items.iter().find(|it| it.analysis.script == ScriptId::Arabic).unwrap();
        assert!(arabic.analysis.rtl);
        assert_eq!(arabic.analysis.state.bidi_level, 1);

        let digits = items.iter().find(|it| it.analysis.script == ScriptId::Digits).unwrap();
        assert!(!digits.analysis.rtl);
        assert_eq!(digits.analysis.state.bidi_level, 2);

        let cjk = items.iter().find(|it| it.analysis.script == ScriptId::Cjk).unwrap();
        assert!(!cjk.analysis.rtl);
    }

    #[test]
    fn shape_ligatures_and_log_clust() {
        let chars: Vec<char> = "office fly".chars().collect();
        let analysis = ScriptAnalysis::new(ScriptId::Latin, 0, false);
        let shaped = script_shape(&chars, &analysis, true);

        // "o", "ffi" (ligature), "c", "e", " ", "fl" (ligature), "y" -> 7 glyphs for 10 chars.
        assert_eq!(shaped.glyphs.len(), 7);
        assert_eq!(shaped.glyphs[1], GLYPH_LIGATURE_FFI);
        assert_eq!(shaped.glyphs[5], GLYPH_LIGATURE_FL);

        // Logical indices 1, 2, 3 ('f', 'f', 'i') all map to glyph 1.
        assert_eq!(shaped.log_clust[1], 1);
        assert_eq!(shaped.log_clust[2], 1);
        assert_eq!(shaped.log_clust[3], 1);
    }

    #[test]
    fn place_applies_kerning_and_diacritic_gpos() {
        let chars: Vec<char> = "AVe\u{0301}".chars().collect();
        let analysis = ScriptAnalysis::new(ScriptId::Latin, 0, false);
        let shaped = script_shape(&chars, &analysis, false);
        let placed = script_place(&shaped.glyphs, &shaped.vis_attrs, &analysis, 20);

        let unkerned_a = glyph_base_advance('A' as u16, 20);
        assert!(placed.advances[0] < unkerned_a, "AV kerning should tighten A advance");
        assert_eq!(placed.advances[3], 0, "combining acute must be zero-width");
        assert!(placed.offsets[3].dv > 0, "combining acute should lift upward");
        assert_eq!(placed.abc.total_advance(), placed.advances.iter().sum::<i32>());
    }

    #[test]
    fn break_marks_word_and_cjk_soft_breaks() {
        let chars: Vec<char> = "hello-world \u{65E5}\u{672C}".chars().collect();
        let analysis = ScriptAnalysis::new(ScriptId::Latin, 0, false);
        let brk = script_break(&chars, &analysis);
        assert_eq!(brk.len(), chars.len());
        assert!(brk[6].soft_break, "break allowed after hyphen");
        assert!(brk[11].white_space);
        assert!(brk[12].soft_break, "break allowed after space");
        assert!(brk[13].soft_break, "break allowed between CJK ideographs");
    }

    #[test]
    fn cp_to_x_and_x_to_cp_roundtrip_ltr_and_rtl() {
        // LTR with ligature
        let ltr_chars: Vec<char> = "find".chars().collect();
        let ltr_an = ScriptAnalysis::new(ScriptId::Latin, 0, false);
        let ltr_sh = script_shape(&ltr_chars, &ltr_an, true);
        let ltr_pl = script_place(&ltr_sh.glyphs, &ltr_sh.vis_attrs, &ltr_an, 16);

        let x_f = script_cp_to_x(0, false, ltr_chars.len(), &ltr_sh.log_clust, &ltr_sh.vis_attrs, &ltr_pl.advances, &ltr_an);
        let x_i = script_cp_to_x(1, false, ltr_chars.len(), &ltr_sh.log_clust, &ltr_sh.vis_attrs, &ltr_pl.advances, &ltr_an);
        let x_n = script_cp_to_x(2, false, ltr_chars.len(), &ltr_sh.log_clust, &ltr_sh.vis_attrs, &ltr_pl.advances, &ltr_an);
        assert!(x_f < x_i && x_i < x_n);

        let hit_n = script_x_to_cp(x_n + 1, ltr_chars.len(), &ltr_sh.log_clust, &ltr_sh.vis_attrs, &ltr_pl.advances, &ltr_an);
        assert_eq!(hit_n.cp, 2);

        // RTL run
        let rtl_chars: Vec<char> = "\u{05E9}\u{05DC}\u{05D5}\u{05DD}".chars().collect();
        let rtl_an = ScriptAnalysis::new(ScriptId::Hebrew, 1, true);
        let rtl_sh = script_shape(&rtl_chars, &rtl_an, false);
        let rtl_pl = script_place(&rtl_sh.glyphs, &rtl_sh.vis_attrs, &rtl_an, 16);

        let x0 = script_cp_to_x(0, false, rtl_chars.len(), &rtl_sh.log_clust, &rtl_sh.vis_attrs, &rtl_pl.advances, &rtl_an);
        let x3 = script_cp_to_x(3, false, rtl_chars.len(), &rtl_sh.log_clust, &rtl_sh.vis_attrs, &rtl_pl.advances, &rtl_an);
        assert!(x0 > x3, "RTL cp 0 must be to the right of cp 3");
    }
}
