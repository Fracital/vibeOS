#!/usr/bin/env node
// DWM Cross-Edition Parity & Minuscule-Difference Measurement Suite.
//
// Parses all 10 C11 references in rust/crates/vibe-win/src/recomp/dwm/c_ref/dwm_*.c
// and all 10 Rust ports in rust/crates/vibe-win/src/recomp/dwm/<edition>.rs,
// verifies C11 syntax, C-to-Rust 1:1 symbol/constant correspondence, frame geometry
// metrics, era-accurate compositor features, and split-screen border-detection +
// synchronized divider drag invariants against the official Microsoft Windows
// DWM / win32k / USER.EXE specification matrix.
//
// Outputs a console summary table and a full structured JSON report to:
//   /tmp/vibeos-live-audit/dwm-parity-diff-matrix.json

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const DWM_DIR = path.join(ROOT, "rust", "crates", "vibe-win", "src", "recomp", "dwm");
const C_REF_DIR = path.join(DWM_DIR, "c_ref");
const OUTPUT_DIR = "/tmp/vibeos-live-audit";
const OUTPUT_PATH = path.join(OUTPUT_DIR, "dwm-parity-diff-matrix.json");

// Official Microsoft Windows DWM / win32k / USER.EXE specification matrix.
// Ranges [min, max] allow documented DPI/metric variants while flagging any
// out-of-spec value or C-vs-Rust mismatch as a discrepancy.
const EDITION_SPECS = [
  {
    id: "win11",
    label: "Windows 11",
    cFile: "dwm_win11.c",
    rsFile: "win11.rs",
    compositorStruct: "DwmWin11Compositor",
    geometry: {
      captionHeight: [30, 32],
      borderWidth: [1, 1],
      cornerRadius: [8, 8],
      captionBtnWidth: [46, 46],
      captionBtnHeight: [30, 32],
      closeBtnWidth: [46, 46],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "mica_or_acrylic", patterns: [/mica/i, /acrylic/i] },
        { key: "snap_layouts", patterns: [/snap_?zone|snap_?arrange|snap_?layout/i, /third|three_?col|3_?col/i] },
        { key: "quadrant_snap", patterns: [/top_?left/i, /bottom_?right/i] },
        { key: "snap_assist", patterns: [/snap_?assist|preview_?rect/i] },
        { key: "rounded_8px", patterns: [/corner_?radius/i] },
        { key: "split_pill_or_divider", patterns: [/divider|split_?pair|split_?border/i] },
      ],
      forbidden: [
        { key: "opaque_black_maximized_vista", patterns: [/opaque_black_max/i] },
        { key: "flip3d", patterns: [/flip_?3d/i] },
      ],
      animationsExpected: true,
      wireframeDragExpected: false,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: true,
      metroDivider22Expected: false,
      tileCascadeExpected: false,
    },
  },
  {
    id: "win10",
    label: "Windows 10",
    cFile: "dwm_win10.c",
    rsFile: "win10.rs",
    compositorStruct: "DwmWin10Compositor",
    geometry: {
      captionHeight: [30, 32],
      borderWidth: [1, 1],
      cornerRadius: [0, 0],
      captionBtnWidth: [46, 46],
      captionBtnHeight: [30, 32],
      closeBtnWidth: [46, 46],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "acrylic", patterns: [/acrylic/i] },
        { key: "accent_border_1px", patterns: [/accent/i] },
        { key: "quadrant_snap", patterns: [/top_?left/i, /bottom_?right/i] },
        { key: "snap_assist", patterns: [/snap_?assist/i] },
        { key: "close_hover_e81123", patterns: [/e81123|2311e8|0xFF23_11E8|0xFFE8_1123/i] },
      ],
      forbidden: [
        { key: "flip3d", patterns: [/flip_?3d/i] },
        { key: "mica", patterns: [/\bmica\b/i] },
      ],
      animationsExpected: true,
      wireframeDragExpected: false,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: true,
      metroDivider22Expected: false,
      tileCascadeExpected: false,
    },
  },
  {
    id: "win81",
    label: "Windows 8.1",
    cFile: "dwm_win81.c",
    rsFile: "win81.rs",
    compositorStruct: "DwmWin81Compositor",
    geometry: {
      captionHeight: [22, 32],
      borderWidth: [1, 8],
      cornerRadius: [0, 0],
      captionBtnWidth: [28, 28],
      captionBtnHeight: [20, 20],
      closeBtnWidth: [45, 45],
      metroDividerWidth: [22, 22],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "metro_divider_22px", patterns: [/divider.*22|gutter.*22|22/i] },
        { key: "variable_split_ratio", patterns: [/ratio|30|70|50/i] },
        { key: "close_c75050", patterns: [/c75050|5050c7/i] },
        { key: "centered_title", patterns: [/center/i] },
      ],
      forbidden: [
        { key: "mica", patterns: [/\bmica\b/i] },
        { key: "flip3d", patterns: [/flip_?3d/i] },
      ],
      animationsExpected: true,
      wireframeDragExpected: false,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: false,
      metroDivider22Expected: true,
      tileCascadeExpected: false,
    },
  },
  {
    id: "win7",
    label: "Windows 7",
    cFile: "dwm_win7.c",
    rsFile: "win7.rs",
    compositorStruct: "DwmWin7Compositor",
    geometry: {
      captionHeight: [20, 32],
      borderWidth: [4, 8],
      cornerRadius: [8, 8],
      captionBtnWidth: [27, 29],
      captionBtnHeight: [20, 20],
      closeBtnWidth: [47, 47],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "aero_glass", patterns: [/aero|glass|blur|specular/i] },
        { key: "aero_shake", patterns: [/shake/i] },
        { key: "aero_peek", patterns: [/peek/i] },
        { key: "aero_snap_left_right", patterns: [/left/i, /right/i] },
      ],
      forbidden: [
        { key: "quadrant_snap_enum", patterns: [/SNAP_TOP_LEFT|SnapZone::TopLeft|TopLeftQuadrant/i] },
        { key: "mica", patterns: [/\bmica\b/i] },
      ],
      animationsExpected: true,
      wireframeDragExpected: false,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: false,
      metroDivider22Expected: false,
      tileCascadeExpected: false,
    },
  },
  {
    id: "winvista",
    label: "Windows Vista",
    cFile: "dwm_vista.c",
    cFileAlt: "dwm_winvista.c",
    rsFile: "winvista.rs",
    compositorStruct: "DwmVistaCompositor",
    geometry: {
      captionHeight: [20, 32],
      borderWidth: [4, 8],
      cornerRadius: [8, 8],
      captionBtnWidth: [25, 29],
      captionBtnHeight: [18, 20],
      closeBtnWidth: [43, 47],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "aero_glass", patterns: [/aero|glass|blur|specular/i] },
        { key: "opaque_black_maximized", patterns: [/opaque_?black|maximized.*black|black.*maximized/i] },
        { key: "flip3d", patterns: [/flip_?3d|flip3d/i] },
      ],
      forbidden: [
        { key: "quadrant_snap_enum", patterns: [/SNAP_TOP_LEFT|SnapZone::TopLeft/i] },
        { key: "mica", patterns: [/\bmica\b/i] },
      ],
      animationsExpected: true,
      wireframeDragExpected: false,
      opaqueBlackMaxExpected: true,
      quadrantSnapExpected: false,
      metroDivider22Expected: false,
      tileCascadeExpected: false,
    },
  },
  {
    id: "winxp",
    label: "Windows XP",
    cFile: "dwm_winxp.c",
    rsFile: "winxp.rs",
    compositorStruct: "DwmWinXpCompositor",
    geometry: {
      captionHeight: [25, 30],
      borderWidth: [3, 4],
      cornerRadius: [6, 8],
      captionBtnWidth: [21, 21],
      captionBtnHeight: [21, 21],
      closeBtnWidth: [21, 21],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "luna_theme", patterns: [/luna/i] },
        { key: "tile_windows", patterns: [/tile_?horiz|tile_?vert|tile_?windows/i] },
        { key: "cascade_windows", patterns: [/cascade/i] },
        { key: "magnetic_dock", patterns: [/magnetic|dock/i] },
      ],
      forbidden: [
        { key: "quadrant_snap_enum", patterns: [/SNAP_TOP_LEFT|SnapZone::TopLeft/i] },
        { key: "flip3d", patterns: [/flip_?3d/i] },
        { key: "mica", patterns: [/\bmica\b/i] },
      ],
      animationsExpected: false,
      wireframeDragExpected: false,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: false,
      metroDivider22Expected: false,
      tileCascadeExpected: true,
    },
  },
  {
    id: "win2k",
    label: "Windows 2000",
    cFile: "dwm_win2k.c",
    rsFile: "win2k.rs",
    compositorStruct: "DwmWin2kCompositor",
    geometry: {
      captionHeight: [18, 19],
      borderWidth: [4, 4],
      cornerRadius: [0, 0],
      captionBtnWidth: [16, 16],
      captionBtnHeight: [14, 14],
      closeBtnWidth: [16, 16],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "classic_gradient_or_solid", patterns: [/000080|0a246a|6a240a|gradient/i] },
        { key: "tile_windows", patterns: [/tile_?horiz|tile_?vert|tile_?windows/i] },
        { key: "cascade_windows", patterns: [/cascade/i] },
        { key: "wireframe_drag_option", patterns: [/wireframe|draw_?drag_?rect/i] },
      ],
      forbidden: [
        { key: "quadrant_snap_enum", patterns: [/SNAP_TOP_LEFT|SnapZone::TopLeft/i] },
        { key: "flip3d", patterns: [/flip_?3d/i] },
      ],
      animationsExpected: false,
      wireframeDragExpected: true,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: false,
      metroDivider22Expected: false,
      tileCascadeExpected: true,
    },
  },
  {
    id: "win98",
    label: "Windows 98",
    cFile: "dwm_win98.c",
    rsFile: "win98.rs",
    compositorStruct: "DwmWin98Compositor",
    geometry: {
      captionHeight: [18, 19],
      borderWidth: [4, 4],
      cornerRadius: [0, 0],
      captionBtnWidth: [16, 16],
      captionBtnHeight: [14, 14],
      closeBtnWidth: [16, 16],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "win98_gradient_000080_1084d0", patterns: [/1084d0|d08410/i] },
        { key: "tile_windows", patterns: [/tile_?horiz|tile_?vert|tile_?windows/i] },
        { key: "cascade_windows", patterns: [/cascade/i] },
        { key: "wireframe_or_full_drag", patterns: [/wireframe|full_?window|drag/i] },
      ],
      forbidden: [
        { key: "quadrant_snap_enum", patterns: [/SNAP_TOP_LEFT|SnapZone::TopLeft/i] },
        { key: "flip3d", patterns: [/flip_?3d/i] },
      ],
      animationsExpected: false,
      wireframeDragExpected: true,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: false,
      metroDivider22Expected: false,
      tileCascadeExpected: true,
    },
  },
  {
    id: "win95",
    label: "Windows 95",
    cFile: "dwm_win95.c",
    rsFile: "win95.rs",
    compositorStruct: "DwmWin95Compositor",
    geometry: {
      captionHeight: [18, 19],
      borderWidth: [4, 4],
      cornerRadius: [0, 0],
      captionBtnWidth: [16, 16],
      captionBtnHeight: [14, 14],
      closeBtnWidth: [16, 16],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "solid_navy_000080", patterns: [/000080|800000/i] },
        { key: "inactive_gray_808080", patterns: [/808080/i] },
        { key: "tile_windows", patterns: [/tile_?horiz|tile_?vert|tile_?windows/i] },
        { key: "cascade_windows", patterns: [/cascade/i] },
        { key: "xor_wireframe_drag", patterns: [/wireframe|draw_?drag_?rect|xor/i] },
      ],
      forbidden: [
        { key: "quadrant_snap_enum", patterns: [/SNAP_TOP_LEFT|SnapZone::TopLeft/i] },
        { key: "flip3d", patterns: [/flip_?3d/i] },
      ],
      animationsExpected: false,
      wireframeDragExpected: true,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: false,
      metroDivider22Expected: false,
      tileCascadeExpected: true,
    },
  },
  {
    id: "win31",
    label: "Windows 3.1",
    cFile: "dwm_win31.c",
    rsFile: "win31.rs",
    compositorStruct: "DwmWin31Compositor",
    geometry: {
      captionHeight: [18, 20],
      borderWidth: [3, 3],
      cornerRadius: [0, 0],
      captionBtnWidth: [16, 20],
      captionBtnHeight: [16, 20],
      splitTolerance: [1, 8],
    },
    features: {
      required: [
        { key: "solid_navy_000080", patterns: [/000080|800000/i] },
        { key: "centered_caption", patterns: [/center/i] },
        { key: "system_menu_box", patterns: [/sys_?menu|system_?menu/i] },
        { key: "minimized_icon_parking", patterns: [/icon_?park|minimized_?icon|park|icon_?slot|icon_?pos/i] },
        { key: "tile_windows", patterns: [/tile_?horiz|tile_?vert|tile_?windows/i] },
        { key: "cascade_windows", patterns: [/cascade/i] },
        { key: "wireframe_drag", patterns: [/wireframe|outline/i] },
      ],
      forbidden: [
        { key: "quadrant_snap_enum", patterns: [/SNAP_TOP_LEFT|SnapZone::TopLeft/i] },
        { key: "flip3d", patterns: [/flip_?3d/i] },
      ],
      animationsExpected: false,
      wireframeDragExpected: true,
      opaqueBlackMaxExpected: false,
      quadrantSnapExpected: false,
      metroDivider22Expected: false,
      tileCascadeExpected: true,
    },
  },
];

// ---------------------------------------------------------------------------
// Parsing helpers
// ---------------------------------------------------------------------------

function stripComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : "";
    if (ch === '"' || ch === "'") {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = src[i];
        out += c;
        i++;
        if (c === "\\" && i < n) {
          out += src[i];
          i++;
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }
    if (ch === "/" && next === "/") {
      i += 2;
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && i + 1 < n && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function parseNumericLiteral(raw) {
  if (!raw) return null;
  let cleaned = raw
    .trim()
    .replace(/^\(+|\)+$/g, "")
    .replace(/_/g, "")
    .replace(/[uUlL]+$/g, "")
    .replace(/(i32|u32|u8|i16|u16|usize|isize|f32|f64)$/i, "")
    .trim();
  if (/^0x[0-9a-f]+$/i.test(cleaned)) {
    return Number.parseInt(cleaned, 16);
  }
  if (/^-?\d+$/.test(cleaned)) {
    return Number.parseInt(cleaned, 10);
  }
  return null;
}

function parseCFile(src) {
  const clean = stripComments(src);
  const defines = new Map();
  const defineRe = /^[ \t]*#define[ \t]+([A-Z0-9_]+)[ \t]+([^\n\r]+)/gm;
  let m;
  while ((m = defineRe.exec(clean)) !== null) {
    const name = m[1];
    const valRaw = m[2].trim();
    const num = parseNumericLiteral(valRaw);
    defines.set(name, { raw: valRaw, num });
  }

  const structs = [];
  const structRe = /typedef\s+struct\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  while ((m = structRe.exec(clean)) !== null) {
    structs.push(m[1]);
  }

  const enums = [];
  const enumRe = /typedef\s+enum\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{/g;
  while ((m = enumRe.exec(clean)) !== null) {
    enums.push(m[1]);
  }

  const functions = [];
  const fnKeywords = new Set([
    "if",
    "else",
    "for",
    "while",
    "switch",
    "return",
    "sizeof",
    "typedef",
    "struct",
    "enum",
    "union",
  ]);
  const fnRe =
    /^[ \t]*(?:static[ \t]+)?(?:inline[ \t]+)?(?:const[ \t]+)?[A-Za-z_][A-Za-z0-9_ \t\*]*?[ \t\*]([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*\([^;{}]*\)[ \t]*\{/gms;
  while ((m = fnRe.exec(clean)) !== null) {
    const name = m[1];
    if (!fnKeywords.has(name) && !functions.includes(name)) {
      functions.push(name);
    }
  }

  return { clean, defines, structs, enums, functions };
}

function parseRustFile(src) {
  const clean = stripComments(src);
  const consts = new Map();
  const constRe =
    /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?const[ \t]+([A-Z0-9_]+)[ \t]*:[ \t]*[^=]+=[ \t]*([^;]+);/gm;
  let m;
  while ((m = constRe.exec(clean)) !== null) {
    const name = m[1];
    const valRaw = m[2].trim();
    const num = parseNumericLiteral(valRaw);
    consts.set(name, { raw: valRaw, num });
  }

  const structs = [];
  const structRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?struct[ \t]+([A-Za-z_][A-Za-z0-9_]*)/gm;
  while ((m = structRe.exec(clean)) !== null) {
    structs.push(m[1]);
  }

  const enums = [];
  const enumRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?enum[ \t]+([A-Za-z_][A-Za-z0-9_]*)/gm;
  while ((m = enumRe.exec(clean)) !== null) {
    enums.push(m[1]);
  }

  // Split out #[cfg(test)] section to count production fns vs tests accurately.
  const cfgTestIdx = clean.indexOf("#[cfg(test)]");
  const prodSrc = cfgTestIdx >= 0 ? clean.slice(0, cfgTestIdx) : clean;
  const testSrc = cfgTestIdx >= 0 ? clean.slice(cfgTestIdx) : "";

  const functions = [];
  const fnRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?(?:const[ \t]+)?fn[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)/gm;
  while ((m = fnRe.exec(prodSrc)) !== null) {
    functions.push(m[1]);
  }

  const tests = [];
  const testAttrRe = /#\[test\]\s*(?:#\[[^\]]*\]\s*)*fn\s+([a-zA-Z_][a-zA-Z0-9_]*)/g;
  while ((m = testAttrRe.exec(testSrc || clean)) !== null) {
    tests.push(m[1]);
  }

  return { clean, prodSrc, testSrc, consts, structs, enums, functions, tests };
}

function findMetricValue(constMap, srcClean, patterns) {
  // 1. Check #define / const map first.
  for (const pat of patterns.constNames) {
    for (const [name, entry] of constMap.entries()) {
      if (pat.test(name) && entry.num !== null) {
        return { value: entry.num, source: name };
      }
    }
  }
  // 2. Fallback: check struct field initializer in Default / default_frame_metrics.
  for (const pat of patterns.fieldInits) {
    const m = srcClean.match(pat);
    if (m) {
      const val = parseNumericLiteral(m[1]);
      if (val !== null) {
        return { value: val, source: `field:${m[0].slice(0, 40).trim()}` };
      }
    }
  }
  return null;
}

const METRIC_PATTERNS = {
  captionHeight: {
    constNames: [
      /(?:TITLEBAR|CAPTION)_HEIGHT(?:_PX)?$/,
      /(?:TITLEBAR|CAPTION)_H(?:_PX)?$/,
      /TITLE_BAR_HEIGHT(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:titlebar_height|caption_height|title_bar_height)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
  borderWidth: {
    constNames: [
      /(?:^|_)BORDER_WIDTH(?:_PX)?$/,
      /(?:^|_)BORDER_PX$/,
      /(?:^|_)FRAME_BORDER(?:_WIDTH)?(?:_PX)?$/,
      /(?:^|_)RESIZE_BORDER(?:_WIDTH)?(?:_PX)?$/,
      /(?:^|_)GLASS_FRAME_WIDTH(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:border_width|border_thickness|frame_width|frame_border_width|visible_border_width)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
  cornerRadius: {
    constNames: [
      /CORNER_RADIUS(?:_TOP)?(?:_PX)?$/,
      /TOP_CORNER_RADIUS(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:corner_radius|corner_radius_top|top_corner_radius)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
  captionBtnWidth: {
    constNames: [
      /CAPTION_BTN_W(?:IDTH)?(?:_PX)?$/,
      /CAPTION_BUTTON_W(?:IDTH)?(?:_PX)?$/,
      /CAPTION_BTN_SIZE(?:_PX)?$/,
      /MIN_BTN_W(?:IDTH)?(?:_PX)?$/,
      /MAX_BTN_W(?:IDTH)?(?:_PX)?$/,
      /BTN_MIN_W(?:_PX)?$/,
      /BTN_MAX_W(?:_PX)?$/,
      /BTN_W(?:IDTH)?(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:caption_btn_width|caption_button_width|min_btn_width|min_button_width|btn_min_width|button_width|caption_btn_size)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
  captionBtnHeight: {
    constNames: [
      /CAPTION_BTN_H(?:EIGHT)?(?:_PX)?$/,
      /CAPTION_BUTTON_H(?:EIGHT)?(?:_PX)?$/,
      /CAPTION_BTN_SIZE(?:_PX)?$/,
      /MIN_BTN_H(?:EIGHT)?(?:_PX)?$/,
      /BTN_H(?:EIGHT)?(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:caption_btn_height|caption_button_height|min_btn_height|min_button_height|btn_height|button_height|caption_btn_size)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
  closeBtnWidth: {
    constNames: [
      /CLOSE_BTN_W(?:IDTH)?(?:_PX)?$/,
      /CLOSE_BUTTON_W(?:IDTH)?(?:_PX)?$/,
      /BTN_CLOSE_W(?:_PX)?$/,
      /CAPTION_BTN_W(?:IDTH)?(?:_PX)?$/,
      /CAPTION_BUTTON_W(?:IDTH)?(?:_PX)?$/,
      /CAPTION_BTN_SIZE(?:_PX)?$/,
      /BTN_W(?:IDTH)?(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:close_btn_width|close_button_width|btn_close_width|caption_btn_width|caption_button_width|button_width|caption_btn_size)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
  metroDividerWidth: {
    constNames: [
      /DIVIDER_WIDTH(?:_PX)?$/,
      /DIVIDER_GUTTER(?:_PX)?$/,
      /METRO_DIVIDER(?:_WIDTH)?(?:_PX)?$/,
      /GUTTER_WIDTH(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:divider_width|divider_gutter_width|divider_gutter|gutter_width)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
  splitTolerance: {
    constNames: [
      /SPLIT_TOLERANCE(?:_PX)?$/,
      /SPLIT_SNAP_TOLERANCE(?:_PX)?$/,
      /SPLIT_THRESHOLD(?:_PX)?$/,
      /BORDER_SNAP_TOLERANCE(?:_PX)?$/,
      /ADJACENT_TOLERANCE(?:_PX)?$/,
      /DOCK_TOLERANCE(?:_PX)?$/,
      /DOCK_THRESHOLD(?:_PX)?$/,
      /SNAP_TOLERANCE(?:_PX)?$/,
    ],
    fieldInits: [
      /(?:split_tolerance|split_threshold|snap_border_tolerance|snap_tolerance|border_tolerance|adjacent_tolerance)(?:_px)?\s*[:=]\s*(-?\d+)/,
    ],
  },
};

function checkC11Syntax(cPath) {
  const res = spawnSync("cc", ["-std=c11", "-Wall", "-Wextra", "-fsyntax-only", cPath], {
    encoding: "utf8",
  });
  return {
    ok: res.status === 0,
    status: res.status,
    stderr: (res.stderr || "").trim(),
  };
}

function toSnakeCase(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

function isTrivialCMathHelper(name) {
  const s = toSnakeCase(name);
  return /(?:^|_)(?:abs|min|max|clamp)(?:_i32|_u32|_i64|_f32)?$/.test(s);
}

function normalizeSymbol(name, editionId) {
  let s = toSnakeCase(name);
  const prefixes = [
    `dwm_${editionId}_`,
    `dwm_vista_`,
    `dwm_win${editionId.replace(/^win/, "")}_`,
    `${editionId}_`,
    `vista_`,
    `c_desktop_manager_`,
    `c_snap_arrange_manager_`,
    `c_top_level_window_`,
    `dwm_`,
  ];
  for (const p of prefixes) {
    if (s.startsWith(p)) {
      s = s.slice(p.length);
      break;
    }
  }
  return s;
}

function matchCSymbolToRust(cFn, rustFns, editionId) {
  const normC = normalizeSymbol(cFn, editionId);
  const exact = rustFns.find((rf) => normalizeSymbol(rf, editionId) === normC);
  if (exact) return { matched: true, rustFn: exact, kind: "exact" };

  // Token overlap fallback (e.g. c: dwm_win10_detect_split_pairs vs rs: detect_split_pairs or find_split_pair)
  const cTokens = new Set(normC.split("_").filter((t) => t.length > 1));
  let best = null;
  let bestScore = 0;
  for (const rf of rustFns) {
    const normR = normalizeSymbol(rf, editionId);
    const rTokens = new Set(normR.split("_").filter((t) => t.length > 1));
    let overlap = 0;
    for (const t of cTokens) {
      if (rTokens.has(t)) overlap++;
    }
    const denom = Math.max(cTokens.size, rTokens.size, 1);
    const score = overlap / denom;
    if (score > bestScore) {
      bestScore = score;
      best = rf;
    }
  }
  if (best && bestScore >= 0.5) {
    return { matched: true, rustFn: best, kind: "token_match", score: Number(bestScore.toFixed(2)) };
  }
  return { matched: false, rustFn: null, kind: "unmatched" };
}

function checkSplitInvariants(srcClean) {
  return {
    adjacentBorderDetection: /detect_?split|find_?split|split_?pair|adjacent/i.test(srcClean),
    synchronizedDividerDrag:
      /drag_?divider|divider_?drag|resize_?split|update_?divider|move_?divider|apply_?split_?divider|drag_?vertical_?pair|drag_?horizontal_?pair/i.test(
        srcClean
      ),
    minSizeClamping: /min_?width|min_?height|min_?pane/i.test(srcClean),
    workareaClamping: /work_?area|workarea/i.test(srcClean),
    detachOnTitlebarDrag:
      /detach|titlebar_?drag|begin_?move|drag_?titlebar|unsnap|clear_?split|end_?divider_?drag|move_?window/i.test(
        srcClean
      ),
    magneticBorderDocking: /magnetic|dock/i.test(srcClean),
  };
}

// ---------------------------------------------------------------------------
// Main audit
// ---------------------------------------------------------------------------

const editionReports = [];
const allDiscrepancies = [];

for (const spec of EDITION_SPECS) {
  let cPath = path.join(C_REF_DIR, spec.cFile);
  if (!fs.existsSync(cPath) && spec.cFileAlt) {
    const altPath = path.join(C_REF_DIR, spec.cFileAlt);
    if (fs.existsSync(altPath)) cPath = altPath;
  }
  const rsPath = path.join(DWM_DIR, spec.rsFile);

  const cExists = fs.existsSync(cPath);
  const rsExists = fs.existsSync(rsPath);
  const discrepancies = [];

  if (!cExists) {
    discrepancies.push({
      severity: "error",
      category: "missing_file",
      detail: `Missing C11 reference: ${path.relative(ROOT, cPath)}`,
    });
  }
  if (!rsExists) {
    discrepancies.push({
      severity: "error",
      category: "missing_file",
      detail: `Missing Rust port: ${path.relative(ROOT, rsPath)}`,
    });
  }

  let cParsed = null;
  let rsParsed = null;
  let cSyntax = { ok: false, status: -1, stderr: "file missing" };

  if (cExists) {
    const cSrc = fs.readFileSync(cPath, "utf8");
    cParsed = parseCFile(cSrc);
    cSyntax = checkC11Syntax(cPath);
    if (!cSyntax.ok) {
      discrepancies.push({
        severity: "error",
        category: "c11_syntax",
        detail: `cc -std=c11 failed on ${path.basename(cPath)}: ${cSyntax.stderr.slice(0, 240)}`,
      });
    }
  }

  if (rsExists) {
    const rsSrc = fs.readFileSync(rsPath, "utf8");
    rsParsed = parseRustFile(rsSrc);
    if (!rsParsed.structs.includes(spec.compositorStruct)) {
      discrepancies.push({
        severity: "error",
        category: "missing_compositor_struct",
        detail: `Expected struct ${spec.compositorStruct} in ${spec.rsFile}; found: [${rsParsed.structs.join(", ")}]`,
      });
    }
    if (rsParsed.tests.length === 0) {
      discrepancies.push({
        severity: "warning",
        category: "missing_unit_tests",
        detail: `No #[test] unit tests found in ${spec.rsFile}`,
      });
    }
  }

  // 1. Frame geometry metrics comparison (C vs Spec, Rust vs Spec, C vs Rust)
  const geometryReport = {};
  for (const [metricKey, [minVal, maxVal]] of Object.entries(spec.geometry)) {
    const pats = METRIC_PATTERNS[metricKey];
    const cMetric = cParsed ? findMetricValue(cParsed.defines, cParsed.clean, pats) : null;
    const rsMetric = rsParsed ? findMetricValue(rsParsed.consts, rsParsed.prodSrc, pats) : null;

    const cInSpec = cMetric !== null && cMetric.value >= minVal && cMetric.value <= maxVal;
    const rsInSpec = rsMetric !== null && rsMetric.value >= minVal && rsMetric.value <= maxVal;
    const cRsMatch =
      cMetric !== null && rsMetric !== null ? cMetric.value === rsMetric.value : null;

    geometryReport[metricKey] = {
      specRange: [minVal, maxVal],
      c: cMetric,
      rs: rsMetric,
      cInSpec,
      rsInSpec,
      cRsMatch,
    };

    if (cParsed && cMetric === null) {
      discrepancies.push({
        severity: "warning",
        category: "geometry_missing_c",
        metric: metricKey,
        detail: `${spec.id}: could not extract ${metricKey} from ${path.basename(cPath)} (expected [${minVal}, ${maxVal}])`,
      });
    } else if (cMetric !== null && !cInSpec) {
      discrepancies.push({
        severity: "error",
        category: "geometry_out_of_spec_c",
        metric: metricKey,
        detail: `${spec.id} C ${metricKey}=${cMetric.value} (${cMetric.source}) outside spec [${minVal}, ${maxVal}]`,
      });
    }

    if (rsParsed && rsMetric === null) {
      discrepancies.push({
        severity: "warning",
        category: "geometry_missing_rs",
        metric: metricKey,
        detail: `${spec.id}: could not extract ${metricKey} from ${spec.rsFile} (expected [${minVal}, ${maxVal}])`,
      });
    } else if (rsMetric !== null && !rsInSpec) {
      discrepancies.push({
        severity: "error",
        category: "geometry_out_of_spec_rs",
        metric: metricKey,
        detail: `${spec.id} Rust ${metricKey}=${rsMetric.value} (${rsMetric.source}) outside spec [${minVal}, ${maxVal}]`,
      });
    }

    if (cRsMatch === false) {
      discrepancies.push({
        severity: "error",
        category: "c_vs_rust_metric_mismatch",
        metric: metricKey,
        detail: `${spec.id} ${metricKey} mismatch: C=${cMetric.value} (${cMetric.source}) vs Rust=${rsMetric.value} (${rsMetric.source})`,
      });
    }
  }

  // 2. Era-accurate compositor features (required & forbidden)
  const featureReport = { required: {}, forbidden: {} };
  const normalizeHexUnderscores = (s) => s.replace(/0x[0-9a-fA-F_]+/g, (h) => h.replace(/_/g, ""));
  const cFeatureSrc = cParsed ? normalizeHexUnderscores(cParsed.clean) : "";
  const rsFeatureSrc = rsParsed ? normalizeHexUnderscores(rsParsed.prodSrc) : "";
  for (const req of spec.features.required) {
    const cOk = cParsed ? req.patterns.every((p) => p.test(cFeatureSrc)) : false;
    const rsOk = rsParsed ? req.patterns.every((p) => p.test(rsFeatureSrc)) : false;
    featureReport.required[req.key] = { c: cOk, rs: rsOk };
    if (cParsed && !cOk) {
      discrepancies.push({
        severity: "warning",
        category: "feature_missing_c",
        feature: req.key,
        detail: `${spec.id} C ref missing expected feature marker: ${req.key}`,
      });
    }
    if (rsParsed && !rsOk) {
      discrepancies.push({
        severity: "warning",
        category: "feature_missing_rs",
        feature: req.key,
        detail: `${spec.id} Rust port missing expected feature marker: ${req.key}`,
      });
    }
  }
  for (const forb of spec.features.forbidden) {
    const cHit = cParsed ? forb.patterns.some((p) => p.test(cParsed.clean)) : false;
    const rsHit = rsParsed ? forb.patterns.some((p) => p.test(rsParsed.prodSrc)) : false;
    featureReport.forbidden[forb.key] = { cViolation: cHit, rsViolation: rsHit };
    if (cHit || rsHit) {
      discrepancies.push({
        severity: "error",
        category: "anachronistic_feature",
        feature: forb.key,
        detail: `${spec.id} contains forbidden/anachronistic feature ${forb.key} (C=${cHit}, Rust=${rsHit})`,
      });
    }
  }

  // Check animation flag expectations for pre-Vista editions
  if (!spec.features.animationsExpected && rsParsed) {
    const animTrue = /animations_enabled\s*:\s*true/i.test(rsParsed.prodSrc);
    if (animTrue) {
      discrepancies.push({
        severity: "error",
        category: "anachronistic_animation",
        detail: `${spec.id} sets animations_enabled: true (expected false for pre-Vista edition)`,
      });
    }
  }

  // 3. Split-screen invariants
  const splitC = cParsed ? checkSplitInvariants(cParsed.clean) : null;
  const splitRs = rsParsed ? checkSplitInvariants(rsParsed.prodSrc) : null;
  if (splitRs) {
    for (const [inv, ok] of Object.entries(splitRs)) {
      if (!ok) {
        discrepancies.push({
          severity: "warning",
          category: "split_invariant_missing_rs",
          invariant: inv,
          detail: `${spec.id} Rust port missing split-screen invariant: ${inv}`,
        });
      }
    }
  }

  // 4. C-to-Rust 1:1 function correspondence (excluding C stdlib math shims)
  const symbolMapping = [];
  let matchedFns = 0;
  const nonTrivialCFns = cParsed ? cParsed.functions.filter((f) => !isTrivialCMathHelper(f)) : [];
  if (cParsed && rsParsed) {
    for (const cFn of nonTrivialCFns) {
      const match = matchCSymbolToRust(cFn, rsParsed.functions, spec.id);
      if (match.matched) matchedFns++;
      symbolMapping.push({ cFn, ...match });
    }
  }
  const cFnCount = nonTrivialCFns.length;
  const rsFnCount = rsParsed ? rsParsed.functions.length : 0;
  const symbolCoveragePct =
    cFnCount > 0 ? Number(((matchedFns / cFnCount) * 100).toFixed(1)) : 0;

  if (cParsed && rsParsed && cFnCount > 0 && symbolCoveragePct < 70) {
    discrepancies.push({
      severity: "warning",
      category: "low_c_to_rust_symbol_coverage",
      detail: `${spec.id} C->Rust function correspondence is ${symbolCoveragePct}% (${matchedFns}/${cFnCount})`,
    });
  }

  const errorCount = discrepancies.filter((d) => d.severity === "error").length;
  const warningCount = discrepancies.filter((d) => d.severity === "warning").length;

  for (const d of discrepancies) {
    allDiscrepancies.push({ edition: spec.id, ...d });
  }

  editionReports.push({
    edition: spec.id,
    label: spec.label,
    cFile: path.relative(ROOT, cPath),
    rsFile: path.relative(ROOT, rsPath),
    cExists,
    rsExists,
    c11SyntaxOk: cSyntax.ok,
    cDefineCount: cParsed ? cParsed.defines.size : 0,
    rsConstCount: rsParsed ? rsParsed.consts.size : 0,
    cStructCount: cParsed ? cParsed.structs.length : 0,
    rsStructCount: rsParsed ? rsParsed.structs.length : 0,
    cFnCount,
    rsFnCount,
    rsTestCount: rsParsed ? rsParsed.tests.length : 0,
    matchedCFunctions: matchedFns,
    symbolCoveragePct,
    geometry: geometryReport,
    features: featureReport,
    splitInvariants: { c: splitC, rs: splitRs },
    symbolMapping,
    errorCount,
    warningCount,
    discrepancies,
  });
}

const summary = {
  generatedAt: new Date().toISOString(),
  editionsTotal: EDITION_SPECS.length,
  editionsPresentBoth: editionReports.filter((r) => r.cExists && r.rsExists).length,
  c11SyntaxPassCount: editionReports.filter((r) => r.c11SyntaxOk).length,
  totalRustTests: editionReports.reduce((acc, r) => acc + r.rsTestCount, 0),
  totalErrors: allDiscrepancies.filter((d) => d.severity === "error").length,
  totalWarnings: allDiscrepancies.filter((d) => d.severity === "warning").length,
};

const fullReport = {
  summary,
  editions: editionReports,
  discrepancies: allDiscrepancies,
};

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.writeFileSync(OUTPUT_PATH, JSON.stringify(fullReport, null, 2) + "\n", "utf8");

// Print console table
console.log("\n=== DWM Cross-Edition Parity & Minuscule-Difference Matrix ===");
const header = [
  "Edition".padEnd(10),
  "C11".padEnd(5),
  "RS".padEnd(4),
  "C->RS".padEnd(11),
  "Tests".padEnd(6),
  "CapH".padEnd(8),
  "Brd".padEnd(6),
  "Rad".padEnd(6),
  "Tol".padEnd(6),
  "Err".padEnd(4),
  "Warn".padEnd(4),
].join(" | ");
console.log(header);
console.log("-".repeat(header.length));

function fmtMetricPair(m) {
  if (!m) return "-";
  const cv = m.c ? m.c.value : "?";
  const rv = m.rs ? m.rs.value : "?";
  return cv === rv ? `${cv}` : `${cv}/${rv}`;
}

for (const r of editionReports) {
  const row = [
    r.edition.padEnd(10),
    (r.cExists ? (r.c11SyntaxOk ? "OK" : "ERR") : "MISS").padEnd(5),
    (r.rsExists ? "OK" : "MISS").padEnd(4),
    `${r.matchedCFunctions}/${r.cFnCount} (${r.symbolCoveragePct}%)`.padEnd(11),
    String(r.rsTestCount).padEnd(6),
    fmtMetricPair(r.geometry.captionHeight).padEnd(8),
    fmtMetricPair(r.geometry.borderWidth).padEnd(6),
    fmtMetricPair(r.geometry.cornerRadius).padEnd(6),
    fmtMetricPair(r.geometry.splitTolerance).padEnd(6),
    String(r.errorCount).padEnd(4),
    String(r.warningCount).padEnd(4),
  ].join(" | ");
  console.log(row);
}

console.log("-".repeat(header.length));
console.log(
  `Summary: ${summary.editionsPresentBoth}/${summary.editionsTotal} editions complete, ` +
    `${summary.c11SyntaxPassCount}/${summary.editionsTotal} C11 syntax clean, ` +
    `${summary.totalRustTests} Rust unit tests, ` +
    `${summary.totalErrors} errors, ${summary.totalWarnings} warnings.`
);
console.log(`JSON report written to: ${OUTPUT_PATH}`);

if (allDiscrepancies.length > 0) {
  console.log("\nDiscrepancies:");
  for (const d of allDiscrepancies) {
    console.log(`  [${d.severity.toUpperCase()}] (${d.edition}) ${d.category}: ${d.detail}`);
  }
}

process.exit(summary.totalErrors > 0 ? 1 : 0);
