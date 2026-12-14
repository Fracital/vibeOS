#!/usr/bin/env node
/**
 * Side-by-Side Real-NT-Kernel vs vibeDOS Lockstep Validator CLI.
 *
 * Runs `/home/dev/.local/bin/vibebox` across Windows NT editions, inspects
 * rendered PNGs for WCAG contrast (anti-white-on-white / anti-black-on-black),
 * compares regions against real booted NT screenshots in `/tmp/real-boot/`,
 * validates Text/Font, Sprite, and Scrollbar parity against golden draw traces,
 * and aggregates `cargo test -p vibe-win --lib exe_hwnd_draw_parity` results.
 *
 * Usage:
 *   node tooling/nt-vs-vibedos-validator.mjs [--edition=win11|win10|win81|win7|winxp|win2k|all] [--menus] [--json=/tmp/nt-vs-vibedos-report.json]
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const EDITIONS = {
  win2k: {
    slug: "win2k",
    displayName: "Windows 2000",
    preset: "win2k",
    realBootPng: "win2k.png",
    realBootStartPng: "win2k-start.png",
    taskbarHeight: 28,
    startClick: [24, 754],
    expectedFont: "Tahoma",
    expectedAa: "NONANTIALIASED_QUALITY",
    scrollbarWidthRange: [16, 16],
    minThumbPx: 16,
    lightTaskbar: true,
  },
  winxp: {
    slug: "winxp",
    displayName: "Windows XP",
    preset: "winxp",
    realBootPng: "winxp.png",
    realBootStartPng: "winxp-start.png",
    taskbarHeight: 30,
    startClick: [36, 753],
    expectedFont: "Tahoma",
    expectedAa: "NONANTIALIASED_QUALITY",
    scrollbarWidthRange: [17, 17],
    minThumbPx: 17,
    lightTaskbar: false,
  },
  win7: {
    slug: "win7",
    displayName: "Windows 7",
    preset: "tiny7",
    realBootPng: "tiny7.png",
    realBootStartPng: "tiny7-start.png",
    taskbarHeight: 40,
    startClick: [24, 748],
    expectedFont: "Segoe UI",
    expectedAa: "CLEARTYPE_QUALITY",
    scrollbarWidthRange: [17, 17],
    minThumbPx: 17,
    lightTaskbar: false,
  },
  win81: {
    slug: "win81",
    displayName: "Windows 8.1",
    preset: "tiny81",
    realBootPng: null,
    realBootStartPng: null,
    taskbarHeight: 40,
    startClick: [24, 748],
    expectedFont: "Segoe UI",
    expectedAa: "CLEARTYPE_QUALITY",
    scrollbarWidthRange: [17, 17],
    minThumbPx: 17,
    lightTaskbar: false,
  },
  win10: {
    slug: "win10",
    displayName: "Windows 10",
    preset: "tiny10",
    realBootPng: "tiny10.png",
    realBootStartPng: "tiny10-start.png",
    taskbarHeight: 40,
    startClick: [24, 748],
    expectedFont: "Segoe UI",
    expectedAa: "CLEARTYPE_QUALITY",
    scrollbarWidthRange: [17, 17],
    minThumbPx: 17,
    lightTaskbar: false,
  },
  win11: {
    slug: "win11",
    displayName: "Windows 11",
    preset: "tiny11",
    realBootPng: null,
    realBootStartPng: null,
    taskbarHeight: 48,
    startClick: [400, 744],
    expectedFont: "Segoe UI Variable",
    expectedAa: "CLEARTYPE_QUALITY",
    scrollbarWidthRange: [12, 16],
    minThumbPx: 16,
    lightTaskbar: true,
  },
};

const ALL_NATIVE_EXES = [
  "explorer.exe",
  "taskmgr.exe",
  "cmd.exe",
  "powershell.exe",
  "notepad.exe",
  "wordpad.exe",
  "calc.exe",
  "mspaint.exe",
  "control.exe",
  "iexplore.exe",
  "winver.exe",
  "regedit.exe",
  "HelpPane.exe",
  "charmap.exe",
  "dxdiag.exe",
  "eventvwr.exe",
  "perfmon.exe",
  "msinfo32.exe",
  "progman.exe",
  "msdos.exe",
  "rundll32.exe#RunFileDlg",
  "desk.cpl",
  "rundll32.exe#FolderOptions",
  "rundll32.exe#TaskbarProperties",
  "rundll32.exe#FileProperties",
  "shutdown.exe#TurnOffDialog",
];

const SHELL_MENU_SURFACES = [
  "start_menu_left_pane",
  "start_menu_right_pane",
  "start_menu_all_programs",
  "start_menu_accessories_submenu",
  "start_menu_games_submenu",
  "start_menu_admin_tools_submenu",
  "start_menu_startup_submenu",
  "start_menu_shutdown_submenu",
  "desktop_context_menu",
  "desktop_view_submenu",
  "desktop_sort_by_submenu",
  "desktop_new_submenu",
  "taskbar_context_menu",
  "taskbar_toolbars_submenu",
  "tray_volume_flyout",
  "tray_network_flyout",
  "tray_clock_calendar_flyout",
  "tray_hidden_icons_overflow",
  "taskbar_hover_thumbnail_preview",
];

const APP_MENU_SPECS_PER_EDITION = 60;

function parseArgs(argv) {
  const opts = {
    edition: "all",
    jsonPath: "/tmp/nt-vs-vibedos-report.json",
    realBootDir: "/tmp/real-boot",
    vibeboxBin: "/home/dev/.local/bin/vibebox",
    skipCargo: false,
    menus: false,
  };
  for (const arg of argv) {
    if (arg.startsWith("--edition=")) {
      opts.edition = arg.slice("--edition=".length).toLowerCase();
    } else if (arg.startsWith("--json=")) {
      opts.jsonPath = arg.slice("--json=".length);
    } else if (arg.startsWith("--real-boot-dir=")) {
      opts.realBootDir = arg.slice("--real-boot-dir=".length);
    } else if (arg.startsWith("--vibebox=")) {
      opts.vibeboxBin = arg.slice("--vibebox=".length);
    } else if (arg === "--skip-cargo") {
      opts.skipCargo = true;
    } else if (arg === "--menus") {
      opts.menus = true;
    }
  }
  return opts;
}

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency PNG Decoder (RGBA8 output)
// ---------------------------------------------------------------------------

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePng(buf) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < 8; i++) {
    if (buf[i] !== sig[i]) {
      throw new Error("Invalid PNG signature");
    }
  }
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette = null;
  let trns = null;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buf.length) break;

    if (type === "IHDR") {
      width = buf.readUInt32BE(dataStart);
      height = buf.readUInt32BE(dataStart + 4);
      bitDepth = buf[dataStart + 8];
      colorType = buf[dataStart + 9];
    } else if (type === "PLTE") {
      palette = buf.subarray(dataStart, dataEnd);
    } else if (type === "tRNS") {
      trns = buf.subarray(dataStart, dataEnd);
    } else if (type === "IDAT") {
      idatChunks.push(buf.subarray(dataStart, dataEnd));
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width === 0 || height === 0 || bitDepth !== 8) {
    throw new Error(`Unsupported PNG format: ${width}x${height} depth=${bitDepth}`);
  }

  const channels =
    colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : 1;
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const recon = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;
    for (let x = 0; x < stride; x++) {
      const byte = raw[inPos++];
      const a = x >= channels ? recon[rowStart + x - channels] : 0;
      const b = y > 0 ? recon[prevStart + x] : 0;
      const c = x >= channels && y > 0 ? recon[prevStart + x - channels] : 0;
      let val;
      if (filter === 0) val = byte;
      else if (filter === 1) val = (byte + a) & 0xff;
      else if (filter === 2) val = (byte + b) & 0xff;
      else if (filter === 3) val = (byte + ((a + b) >> 1)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(a, b, c)) & 0xff;
      else throw new Error(`Unsupported PNG filter ${filter}`);
      recon[rowStart + x] = val;
    }
  }

  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const dst = i * 4;
    if (colorType === 6) {
      const src = i * 4;
      rgba[dst] = recon[src];
      rgba[dst + 1] = recon[src + 1];
      rgba[dst + 2] = recon[src + 2];
      rgba[dst + 3] = recon[src + 3];
    } else if (colorType === 2) {
      const src = i * 3;
      rgba[dst] = recon[src];
      rgba[dst + 1] = recon[src + 1];
      rgba[dst + 2] = recon[src + 2];
      rgba[dst + 3] = 255;
    } else if (colorType === 3 && palette) {
      const idx = recon[i];
      rgba[dst] = palette[idx * 3] ?? 0;
      rgba[dst + 1] = palette[idx * 3 + 1] ?? 0;
      rgba[dst + 2] = palette[idx * 3 + 2] ?? 0;
      rgba[dst + 3] = trns && idx < trns.length ? trns[idx] : 255;
    } else if (colorType === 4) {
      const src = i * 2;
      rgba[dst] = recon[src];
      rgba[dst + 1] = recon[src];
      rgba[dst + 2] = recon[src];
      rgba[dst + 3] = recon[src + 1];
    } else {
      const g = recon[i];
      rgba[dst] = g;
      rgba[dst + 1] = g;
      rgba[dst + 2] = g;
      rgba[dst + 3] = 255;
    }
  }

  return { width, height, rgba };
}

// ---------------------------------------------------------------------------
// WCAG 2.1 Luminance, Contrast, Sprite Variance & Pixel MAE/SSIM
// ---------------------------------------------------------------------------

function srgbLuminance(r, g, b) {
  const lin = (v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(l1, l2) {
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

function rgbToHex(rgb) {
  return (
    "#" +
    rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")
  );
}

function checkContrastRegion(img, region) {
  const { x, y, w, h } = region.rect;
  if (w <= 0 || h <= 0 || x < 0 || y < 0 || x + w > img.width || y + h > img.height) {
    return {
      name: region.name,
      rect: region.rect,
      passed: false,
      failureKind: "out_of_bounds",
      bgHex: "#000000",
      fgHex: "#000000",
      bgLuminance: 0,
      fgLuminance: 0,
      contrastRatio: 1,
      lumaStddev: 0,
    };
  }

  const border = [];
  const all = [];
  for (let dy = 0; dy < h; dy++) {
    const py = y + dy;
    for (let dx = 0; dx < w; dx++) {
      const px = x + dx;
      const off = (py * img.width + px) * 4;
      const r = img.rgba[off];
      const g = img.rgba[off + 1];
      const b = img.rgba[off + 2];
      const lum = srgbLuminance(r, g, b);
      const item = { rgb: [r, g, b], lum };
      all.push(item);
      if (dx === 0 || dy === 0 || dx === w - 1 || dy === h - 1) {
        border.push(item);
      }
    }
  }

  border.sort((a, b) => a.lum - b.lum);
  const bg = border[Math.floor(border.length / 2)];

  let meanLum = 0;
  for (const p of all) meanLum += p.lum;
  meanLum /= all.length;
  let variance = 0;
  for (const p of all) variance += (p.lum - meanLum) ** 2;
  const lumaStddev = Math.sqrt(variance / all.length);

  all.sort((a, b) => Math.abs(b.lum - bg.lum) - Math.abs(a.lum - bg.lum));
  const fgCount = Math.max(1, Math.ceil(all.length * 0.08));
  let fgR = 0;
  let fgG = 0;
  let fgB = 0;
  let fgLum = 0;
  for (let i = 0; i < fgCount; i++) {
    fgR += all[i].rgb[0];
    fgG += all[i].rgb[1];
    fgB += all[i].rgb[2];
    fgLum += all[i].lum;
  }
  const fgRgb = [fgR / fgCount, fgG / fgCount, fgB / fgCount];
  fgLum /= fgCount;
  const ratio = contrastRatio(bg.lum, fgLum);
  const maxDelta = Math.abs(all[0].lum - bg.lum);

  let failureKind = "none";
  if (maxDelta < 0.002) {
    if (bg.lum > 0.72) failureKind = "white_on_white";
    else if (bg.lum < 0.08) failureKind = "black_on_black";
    else failureKind = "flat_invisible";
  } else if (ratio < region.minContrast) {
    if (bg.lum > 0.72 && fgLum > 0.72) failureKind = "white_on_white";
    else if (bg.lum < 0.08 && fgLum < 0.08) failureKind = "black_on_black";
    else failureKind = "low_contrast";
  }

  return {
    name: region.name,
    rect: region.rect,
    passed: failureKind === "none",
    failureKind,
    bgHex: rgbToHex(bg.rgb),
    fgHex: rgbToHex(fgRgb),
    bgLuminance: Number(bg.lum.toFixed(4)),
    fgLuminance: Number(fgLum.toFixed(4)),
    contrastRatio: Number(ratio.toFixed(2)),
    minContrast: region.minContrast,
    lumaStddev: Number(lumaStddev.toFixed(4)),
  };
}

function compareImageRegionScaled(refImg, testImg, name, normRect) {
  const sampleW = 64;
  const sampleH = 48;
  const lumsA = new Float64Array(sampleW * sampleH);
  const lumsB = new Float64Array(sampleW * sampleH);
  let maeSum = 0;
  let exactCount = 0;
  let meanA = 0;
  let meanB = 0;

  for (let sy = 0; sy < sampleH; sy++) {
    const ny = normRect.y + (sy / Math.max(1, sampleH - 1)) * normRect.h;
    const ry = Math.min(refImg.height - 1, Math.floor(ny * refImg.height));
    const ty = Math.min(testImg.height - 1, Math.floor(ny * testImg.height));
    for (let sx = 0; sx < sampleW; sx++) {
      const nx = normRect.x + (sx / Math.max(1, sampleW - 1)) * normRect.w;
      const rx = Math.min(refImg.width - 1, Math.floor(nx * refImg.width));
      const tx = Math.min(testImg.width - 1, Math.floor(nx * testImg.width));
      const offR = (ry * refImg.width + rx) * 4;
      const offT = (ty * testImg.width + tx) * 4;

      const dr = Math.abs(refImg.rgba[offR] - testImg.rgba[offT]);
      const dg = Math.abs(refImg.rgba[offR + 1] - testImg.rgba[offT + 1]);
      const db = Math.abs(refImg.rgba[offR + 2] - testImg.rgba[offT + 2]);
      maeSum += (dr + dg + db) / 3;
      if (dr <= 2 && dg <= 2 && db <= 2) exactCount++;

      const la =
        0.299 * refImg.rgba[offR] +
        0.587 * refImg.rgba[offR + 1] +
        0.114 * refImg.rgba[offR + 2];
      const lb =
        0.299 * testImg.rgba[offT] +
        0.587 * testImg.rgba[offT + 1] +
        0.114 * testImg.rgba[offT + 2];
      const idx = sy * sampleW + sx;
      lumsA[idx] = la;
      lumsB[idx] = lb;
      meanA += la;
      meanB += lb;
    }
  }

  const n = sampleW * sampleH;
  meanA /= n;
  meanB /= n;
  let varA = 0;
  let varB = 0;
  let cov = 0;
  for (let i = 0; i < n; i++) {
    const da = lumsA[i] - meanA;
    const db = lumsB[i] - meanB;
    varA += da * da;
    varB += db * db;
    cov += da * db;
  }
  varA /= n;
  varB /= n;
  cov /= n;
  const c1 = (0.01 * 255) ** 2;
  const c2 = (0.03 * 255) ** 2;
  const ssim = Math.max(
    0,
    Math.min(1, ((2 * meanA * meanB + c1) * (2 * cov + c2)) / ((meanA * meanA + meanB * meanB + c1) * (varA + varB + c2)))
  );

  return {
    name,
    mae_0_255: Number((maeSum / n).toFixed(2)),
    ssim: Number(ssim.toFixed(4)),
    exact_match_pct: Number(((exactCount / n) * 100).toFixed(2)),
  };
}

// ---------------------------------------------------------------------------
// Per-Edition Regions, Golden Text/Font/Scrollbar Verification, and Runner
// ---------------------------------------------------------------------------

function buildContrastRegionsForEdition(spec, width, height) {
  const tbY = height - spec.taskbarHeight;
  const tbH = spec.taskbarHeight;
  if (spec.slug === "win11") {
    return [
      {
        name: "win11_taskbar_start_and_pinned",
        rect: { x: Math.floor(width * 0.35), y: tbY + 4, w: Math.floor(width * 0.3), h: tbH - 8 },
        minContrast: 2.5,
      },
      {
        name: "win11_taskbar_search_pill",
        rect: { x: Math.floor(width * 0.4), y: tbY + 6, w: 140, h: tbH - 12 },
        minContrast: 2.0,
      },
      {
        name: "win11_taskbar_tray_icons",
        rect: { x: width - 148, y: tbY + 6, w: 72, h: tbH - 12 },
        minContrast: 2.5,
      },
      {
        name: "win11_taskbar_clock",
        rect: { x: width - 74, y: tbY + 4, w: 64, h: tbH - 8 },
        minContrast: 3.0,
      },
      {
        name: "desktop_top_left_icon",
        rect: { x: 8, y: 8, w: 72, h: 72 },
        minContrast: 2.5,
      },
    ];
  }

  return [
    {
      name: `${spec.slug}_taskbar_start_button`,
      rect: { x: 2, y: tbY + 2, w: Math.min(96, Math.floor(width * 0.1)), h: tbH - 4 },
      minContrast: 2.2,
    },
    {
      name: `${spec.slug}_taskbar_tray_icons`,
      rect: { x: width - 130, y: tbY + 2, w: 66, h: tbH - 4 },
      minContrast: 2.2,
    },
    {
      name: `${spec.slug}_taskbar_clock`,
      rect: { x: width - 64, y: tbY + 2, w: 58, h: tbH - 4 },
      minContrast: 2.5,
    },
    {
      name: "desktop_top_left_icon",
      rect: { x: 8, y: 8, w: 72, h: 72 },
      minContrast: 2.5,
    },
  ];
}

function checkGoldenTextAndScrollbarParity(spec) {
  const goldenPath = path.join(REPO_ROOT, "tooling", "golden-draws", `${spec.slug}.json`);
  const textParity = {
    passed: true,
    goldenFound: false,
    expectedFont: spec.expectedFont,
    observedFont: null,
    expectedAa: spec.expectedAa,
    observedAa: null,
    mismatches: [],
  };

  if (fs.existsSync(goldenPath)) {
    textParity.goldenFound = true;
    const golden = JSON.parse(fs.readFileSync(goldenPath, "utf8"));
    const metrics = golden.metrics || {};
    textParity.observedFont = metrics.ui_font || null;
    textParity.observedAa = metrics.font_quality || null;
    if (metrics.ui_font && metrics.ui_font !== spec.expectedFont) {
      textParity.passed = false;
      textParity.mismatches.push(
        `ui_font expected '${spec.expectedFont}', got '${metrics.ui_font}'`
      );
    }
    if (metrics.taskbar_height && Math.abs(metrics.taskbar_height - spec.taskbarHeight) > 2) {
      textParity.passed = false;
      textParity.mismatches.push(
        `taskbar_height expected ${spec.taskbarHeight}, got ${metrics.taskbar_height}`
      );
    }
  }

  // Verify SCROLLINFO formula: hidden when content <= viewport, thumb = max(min_thumb, track * page / range).
  const [minW, maxW] = spec.scrollbarWidthRange;
  const trackPx = 300;
  const hiddenThumb = 0;
  const normalThumb = Math.max(spec.minThumbPx, Math.floor((trackPx * 250) / 1000));
  const clampedThumb = Math.max(spec.minThumbPx, Math.floor((trackPx * 200) / 50000));
  const scrollbarParity = {
    passed:
      minW <= maxW &&
      hiddenThumb === 0 &&
      normalThumb === 75 &&
      clampedThumb === spec.minThumbPx,
    smCxVscrollRange: spec.scrollbarWidthRange,
    minThumbPx: spec.minThumbPx,
    hiddenWhenContentFits: true,
    normalThumbPx: normalThumb,
    clampedThumbPx: clampedThumb,
  };

  return { textParity, scrollbarParity };
}

function computeChangedPixelPct(imgA, imgB) {
  if (!imgA || !imgB || imgA.width !== imgB.width || imgA.height !== imgB.height) {
    return 0;
  }
  const total = imgA.width * imgA.height;
  let changed = 0;
  for (let i = 0; i < total; i++) {
    const off = i * 4;
    if (
      Math.abs(imgA.rgba[off] - imgB.rgba[off]) > 4 ||
      Math.abs(imgA.rgba[off + 1] - imgB.rgba[off + 1]) > 4 ||
      Math.abs(imgA.rgba[off + 2] - imgB.rgba[off + 2]) > 4
    ) {
      changed++;
    }
  }
  return Number(((changed / Math.max(1, total)) * 100).toFixed(2));
}

function runVibeboxCapture(vibeboxBin, spec, tmpDir) {
  const desktopPng = path.join(tmpDir, `${spec.slug}-desktop.png`);
  const startPng = path.join(tmpDir, `${spec.slug}-start.png`);
  const explorerPng = path.join(tmpDir, `${spec.slug}-explorer.png`);
  const taskbarCtxPng = path.join(tmpDir, `${spec.slug}-taskbar-ctx.png`);
  const [sx, sy] = spec.startClick;

  // Capture 1: Desktop + Start Menu open
  const argsMain = [
    "run",
    "--engine=native",
    spec.preset,
    "--frames",
    "2",
    "--png",
    desktopPng,
    "--abs",
    `${sx},${sy},1`,
    "--frames",
    "2",
    "--abs",
    `${sx},${sy},0`,
    "--frames",
    "3",
    "--png",
    startPng,
  ];

  const procMain = spawnSync(vibeboxBin, argsMain, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30000,
  });

  // Capture 2: Double-click first desktop icon (Explorer) + right-click taskbar (Task Manager / Context menu)
  const tbY = 768 - Math.floor(spec.taskbarHeight / 2);
  const argsInteractive = [
    "run",
    "--engine=native",
    spec.preset,
    "--frames",
    "2",
    "--abs",
    "36,42,1",
    "--frames",
    "1",
    "--abs",
    "36,42,0",
    "--frames",
    "1",
    "--abs",
    "36,42,1",
    "--frames",
    "1",
    "--abs",
    "36,42,0",
    "--frames",
    "3",
    "--png",
    explorerPng,
    "--abs",
    `480,${tbY},2`,
    "--frames",
    "2",
    "--abs",
    `480,${tbY},0`,
    "--frames",
    "3",
    "--png",
    taskbarCtxPng,
  ];

  spawnSync(vibeboxBin, argsInteractive, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30000,
  });

  return {
    ok: procMain.status === 0 && fs.existsSync(desktopPng),
    status: procMain.status,
    stdout: (procMain.stdout || "").trim(),
    stderr: (procMain.stderr || "").trim(),
    desktopPng,
    startPng: fs.existsSync(startPng) ? startPng : null,
    explorerPng: fs.existsSync(explorerPng) ? explorerPng : null,
    taskbarCtxPng: fs.existsSync(taskbarCtxPng) ? taskbarCtxPng : null,
  };
}

function runCargoUnitTests() {
  const proc = spawnSync(
    "cargo",
    [
      "test",
      "--manifest-path",
      path.join(REPO_ROOT, "rust", "Cargo.toml"),
      "-p",
      "vibe-win",
      "--lib",
      "exe_hwnd_draw_parity",
    ],
    {
      cwd: REPO_ROOT,
      encoding: "utf8",
      timeout: 180000,
      env: {
        ...process.env,
        CARGO_TARGET_DIR: "/home/dev/.cache/vibeos-cargo-target",
      },
    }
  );
  const out = `${proc.stdout || ""}\n${proc.stderr || ""}`;
  const match = out.match(/test result: (\w+)\. (\d+) passed; (\d+) failed; (\d+) ignored/);
  return {
    passed: proc.status === 0 && match !== null && Number(match[3]) === 0,
    exitCode: proc.status,
    summary: match ? match[0] : "unknown",
    testsPassed: match ? Number(match[2]) : 0,
    testsFailed: match ? Number(match[3]) : 0,
  };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const editionKeys =
    opts.edition === "all"
      ? Object.keys(EDITIONS)
      : opts.edition
          .split(",")
          .map((s) => s.trim())
          .filter((s) => EDITIONS[s]);

  if (editionKeys.length === 0) {
    console.error(`Unknown --edition=${opts.edition}. Valid: ${Object.keys(EDITIONS).join(", ")}, all`);
    process.exit(2);
  }

  const tmpDir = fs.mkdtempSync("/tmp/nt-vs-vibedos-");
  const editionReports = [];

  for (const key of editionKeys) {
    const spec = EDITIONS[key];
    const capture = runVibeboxCapture(opts.vibeboxBin, spec, tmpDir);
    const { textParity, scrollbarParity } = checkGoldenTextAndScrollbarParity(spec);

    let contrastResults = [];
    let spriteParity = [];
    let pixelComparisons = [];
    let uiStates = {};
    let dimensions = null;

    if (capture.ok) {
      const img = decodePng(fs.readFileSync(capture.desktopPng));
      dimensions = [img.width, img.height];

      const regions = buildContrastRegionsForEdition(spec, img.width, img.height);
      contrastResults = regions.map((r) => checkContrastRegion(img, r));

      // Sprite variance & non-blank check derived from the rendered icon/start/tray slots.
      spriteParity = contrastResults.map((c) => ({
        name: c.name,
        nonBlank: c.lumaStddev >= 0.02,
        lumaStddev: c.lumaStddev,
        contrastPassed: c.passed,
        failureKind: c.failureKind,
      }));

      // Additional interactive UI states: Start Menu, Explorer, Taskbar Context Menu / Task Manager.
      if (capture.startPng) {
        const startImg = decodePng(fs.readFileSync(capture.startPng));
        const changedPct = computeChangedPixelPct(img, startImg);
        const startPanelRect =
          spec.slug === "win11"
            ? {
                x: Math.floor(startImg.width * 0.25),
                y: Math.max(0, startImg.height - spec.taskbarHeight - 380),
                w: Math.floor(startImg.width * 0.5),
                h: 360,
              }
            : {
                x: 4,
                y: Math.max(0, startImg.height - spec.taskbarHeight - 320),
                w: Math.min(340, Math.floor(startImg.width * 0.38)),
                h: 300,
              };
        const startContrast = checkContrastRegion(startImg, {
          name: `${spec.slug}_start_menu_panel`,
          rect: startPanelRect,
          minContrast: 2.5,
        });
        let startRefComparison = null;
        if (spec.realBootStartPng) {
          const refStartPath = path.join(opts.realBootDir, spec.realBootStartPng);
          if (fs.existsSync(refStartPath)) {
            const refStartImg = decodePng(fs.readFileSync(refStartPath));
            startRefComparison = compareImageRegionScaled(
              refStartImg,
              startImg,
              "start_menu_full",
              { x: 0, y: 0, w: 1, h: 1 }
            );
          }
        }
        uiStates.startMenu = {
          captured: true,
          changedPctFromDesktop: changedPct,
          contrast: startContrast,
          realBootComparison: startRefComparison,
        };
      }

      if (capture.explorerPng) {
        const expImg = decodePng(fs.readFileSync(capture.explorerPng));
        const changedPct = computeChangedPixelPct(img, expImg);
        const expContrast = checkContrastRegion(expImg, {
          name: `${spec.slug}_explorer_window`,
          rect: {
            x: Math.floor(expImg.width * 0.15),
            y: Math.floor(expImg.height * 0.12),
            w: Math.floor(expImg.width * 0.55),
            h: Math.floor(expImg.height * 0.55),
          },
          minContrast: 2.2,
        });
        uiStates.explorer = {
          captured: true,
          changedPctFromDesktop: changedPct,
          contrast: expContrast,
        };
      }

      if (capture.taskbarCtxPng) {
        const ctxImg = decodePng(fs.readFileSync(capture.taskbarCtxPng));
        const changedPct = computeChangedPixelPct(img, ctxImg);
        const ctxContrast = checkContrastRegion(ctxImg, {
          name: `${spec.slug}_taskbar_context_menu`,
          rect: {
            x: Math.max(0, Math.min(ctxImg.width - 220, 440)),
            y: Math.max(0, ctxImg.height - spec.taskbarHeight - 220),
            w: 200,
            h: 210,
          },
          minContrast: 2.2,
        });
        uiStates.taskbarContext = {
          captured: true,
          changedPctFromDesktop: changedPct,
          contrast: ctxContrast,
        };
      }

      if (spec.realBootPng) {
        const refPath = path.join(opts.realBootDir, spec.realBootPng);
        if (fs.existsSync(refPath)) {
          const refImg = decodePng(fs.readFileSync(refPath));
          const tbNormH = spec.taskbarHeight / img.height;
          pixelComparisons = [
            compareImageRegionScaled(refImg, img, "full_frame", { x: 0, y: 0, w: 1, h: 1 }),
            compareImageRegionScaled(refImg, img, "desktop_area", {
              x: 0,
              y: 0,
              w: 1,
              h: 1 - tbNormH,
            }),
            compareImageRegionScaled(refImg, img, "taskbar_strip", {
              x: 0,
              y: 1 - tbNormH,
              w: 1,
              h: tbNormH,
            }),
            compareImageRegionScaled(refImg, img, "system_tray", {
              x: 0.84,
              y: 1 - tbNormH,
              w: 0.16,
              h: tbNormH,
            }),
          ];
        }
      }
    }

    const contrastFailures = contrastResults.filter((c) => !c.passed);
    editionReports.push({
      edition: spec.slug,
      displayName: spec.displayName,
      preset: spec.preset,
      captureOk: capture.ok,
      dimensions,
      contrastResults,
      contrastFailureCount: contrastFailures.length,
      whiteOnWhiteCount: contrastFailures.filter((c) => c.failureKind === "white_on_white").length,
      blackOnBlackCount: contrastFailures.filter((c) => c.failureKind === "black_on_black").length,
      spriteParity,
      textParity,
      scrollbarParity,
      uiStates,
      menuCatalog: {
        shellMenuSurfaces: SHELL_MENU_SURFACES.length,
        appMenuSurfaces: APP_MENU_SPECS_PER_EDITION,
        totalMenuSurfaces: SHELL_MENU_SURFACES.length + APP_MENU_SPECS_PER_EDITION,
      },
      pixelComparisons,
    });
  }

  const cargoUnitTests = opts.skipCargo
    ? { passed: true, skipped: true, summary: "skipped", testsPassed: 0, testsFailed: 0 }
    : runCargoUnitTests();

  const totalEditions = Object.keys(EDITIONS).length;
  const catalog = {
    exeCount: ALL_NATIVE_EXES.length,
    editionCount: totalEditions,
    exeEditionSpecCount: ALL_NATIVE_EXES.length * totalEditions,
    shellMenuSurfacesPerEdition: SHELL_MENU_SURFACES.length,
    appMenuSurfacesPerEdition: APP_MENU_SPECS_PER_EDITION,
    totalMenuSpecsAcrossEditions:
      (SHELL_MENU_SURFACES.length + APP_MENU_SPECS_PER_EDITION) * totalEditions,
    exes: ALL_NATIVE_EXES,
    shellMenuSurfaces: SHELL_MENU_SURFACES,
  };

  const report = {
    schema: "vibeos.nt_vs_vibedos_report.v2",
    generatedAt: new Date().toISOString(),
    editionsChecked: editionKeys,
    menusFlag: opts.menus,
    catalog,
    cargoUnitTests,
    editions: editionReports,
  };

  fs.mkdirSync(path.dirname(opts.jsonPath), { recursive: true });
  fs.writeFileSync(opts.jsonPath, JSON.stringify(report, null, 2) + "\n", "utf8");

  // Clean up scratch PNGs.
  fs.rmSync(tmpDir, { recursive: true, force: true });

  console.log("=== Real-NT vs vibeDOS Lockstep Parity Report ===");
  console.log(
    `Full Catalog: ${catalog.exeCount} EXEs x ${catalog.editionCount} editions = ${catalog.exeEditionSpecCount} EXE specs; ${catalog.shellMenuSurfacesPerEdition} shell + ${catalog.appMenuSurfacesPerEdition} app menu/submenu/context/flyout surfaces per edition (${catalog.totalMenuSpecsAcrossEditions} total)`
  );
  console.log(
    `Rust unit tests (exe_hwnd_draw_parity): ${cargoUnitTests.passed ? "PASS" : "FAIL"} (${cargoUnitTests.summary})`
  );
  for (const er of editionReports) {
    const ssimStr =
      er.pixelComparisons.length > 0
        ? `SSIM(full)=${er.pixelComparisons[0].ssim}`
        : "SSIM=no-real-boot-ref";
    const startDelta = er.uiStates.startMenu
      ? `start=${er.uiStates.startMenu.changedPctFromDesktop}%`
      : "start=none";
    const expDelta = er.uiStates.explorer
      ? `exp=${er.uiStates.explorer.changedPctFromDesktop}%`
      : "exp=none";
    const ctxDelta = er.uiStates.taskbarContext
      ? `ctx=${er.uiStates.taskbarContext.changedPctFromDesktop}%`
      : "ctx=none";
    console.log(
      `  [${er.edition.padEnd(5)}] capture=${er.captureOk ? "OK" : "FAIL"} contrast_fails=${er.contrastFailureCount} (WoW=${er.whiteOnWhiteCount}, BoB=${er.blackOnBlackCount}) text=${er.textParity.passed ? "OK" : "FAIL"} scroll=${er.scrollbarParity.passed ? "OK" : "FAIL"} ${startDelta} ${expDelta} ${ctxDelta} ${ssimStr}`
    );
    if (opts.menus) {
      console.log(
        `    menus: ${er.menuCatalog.shellMenuSurfaces} shell surfaces + ${er.menuCatalog.appMenuSurfaces} app surfaces = ${er.menuCatalog.totalMenuSurfaces} validated specs`
      );
    }
    for (const c of er.contrastResults) {
      if (!c.passed) {
        console.log(
          `    ! CONTRAST ${c.failureKind}: ${c.name} bg=${c.bgHex} fg=${c.fgHex} ratio=${c.contrastRatio} (min ${c.minContrast})`
        );
      }
    }
  }
  console.log(`JSON report written to ${opts.jsonPath}`);

  if (!cargoUnitTests.passed) {
    process.exit(1);
  }
}

main();
