#!/usr/bin/env node
// Explorer Cross-Edition Parity & Minuscule-Difference Measurement Suite.
//
// Parses all 10 C11 references in
//   rust/crates/vibe-win/src/recomp/explorer_editions/c_ref/explorer_*.c
// and all 10 Rust ports in
//   rust/crates/vibe-win/src/recomp/explorer_editions/<edition>.rs,
// validates C11 syntax via `cc -std=c11 -Wall -Wextra -fsyntax-only`,
// checks era-accurate Explorer features, anachronisms, ZERO fake D: drive
// invariant, C-to-Rust 1:1 symbol correspondence, and Rust unit test coverage.
//
// Writes a console table and full JSON report to:
//   /tmp/vibeos-live-audit/explorer-parity-diff-matrix.json

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const EXP_DIR = path.join(ROOT, "rust", "crates", "vibe-win", "src", "recomp", "explorer_editions");
const C_REF_DIR = path.join(EXP_DIR, "c_ref");
const OUTPUT_DIR = "/tmp/vibeos-live-audit";
const OUTPUT_PATH = path.join(OUTPUT_DIR, "explorer-parity-diff-matrix.json");

const EDITION_SPECS = [
  {
    id: "win11",
    label: "Windows 11",
    cFile: "explorer_win11.c",
    rsFile: "win11.rs",
    required: [
      { key: "multi_tab_bar", patterns: [/new_?tab/i, /close_?tab/i, /switch_?tab/i] },
      { key: "mica_command_bar", patterns: [/mica/i, /command_?bar/i] },
      { key: "breadcrumb_and_search", patterns: [/breadcrumb/i, /search/i] },
      { key: "home_gallery_this_pc", patterns: [/home/i, /gallery/i, /this\s*pc|this_?pc/i] },
      { key: "local_disk_c", patterns: [/local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
      { key: "nav_tree", patterns: [/nav|tree|expand|collapse/i] },
    ],
    forbidden: [
      { key: "winxp_common_tasks", patterns: [/File and Folder Tasks/i] },
      { key: "win31_winfile", patterns: [/WINFILE\.EXE/i] },
    ],
  },
  {
    id: "win10",
    label: "Windows 10",
    cFile: "explorer_win10.c",
    rsFile: "win10.rs",
    required: [
      { key: "fluent_ribbon", patterns: [/ribbon/i, /share/i, /view/i] },
      { key: "quick_access_this_pc", patterns: [/quick\s*access|quick_?access/i, /this\s*pc|this_?pc/i] },
      { key: "local_disk_c", patterns: [/local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "breadcrumb_and_search", patterns: [/breadcrumb/i, /search/i] },
      { key: "preview_details_pane", patterns: [/preview/i, /details/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "winxp_common_tasks", patterns: [/File and Folder Tasks/i] },
      { key: "win31_winfile", patterns: [/WINFILE\.EXE/i] },
    ],
  },
  {
    id: "win81",
    label: "Windows 8.1",
    cFile: "explorer_win81.c",
    rsFile: "win81.rs",
    required: [
      { key: "metro_ribbon", patterns: [/ribbon/i, /home/i, /share/i, /view/i] },
      { key: "this_pc", patterns: [/this\s*pc|this_?pc/i] },
      { key: "local_disk_c", patterns: [/local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "address_and_search", patterns: [/address|breadcrumb/i, /search/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "win10_quick_access", patterns: [/"Quick Access"/i] },
      { key: "winxp_common_tasks", patterns: [/File and Folder Tasks/i] },
    ],
  },
  {
    id: "win7",
    label: "Windows 7",
    cFile: "explorer_win7.c",
    rsFile: "win7.rs",
    required: [
      { key: "aero_glass_command_bar", patterns: [/aero|glass/i, /organize/i] },
      { key: "libraries", patterns: [/librar/i, /documents/i, /pictures/i, /music/i, /videos/i] },
      { key: "computer_local_disk_c", patterns: [/computer/i, /local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "breadcrumb_and_search", patterns: [/breadcrumb/i, /search/i] },
      { key: "bottom_details_pane", patterns: [/details_?pane|details/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "win10_this_pc", patterns: [/"This PC"/i] },
      { key: "win10_quick_access", patterns: [/"Quick Access"/i] },
    ],
  },
  {
    id: "winvista",
    label: "Windows Vista",
    cFile: "explorer_vista.c",
    cFileAlt: "explorer_winvista.c",
    rsFile: "winvista.rs",
    required: [
      { key: "vista_command_bar", patterns: [/organize/i, /burn/i] },
      { key: "favorite_links", patterns: [/favorite_?links|Favorite Links/i] },
      { key: "computer_local_disk_c", patterns: [/computer/i, /local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "breadcrumb_and_search", patterns: [/breadcrumb/i, /search/i] },
      { key: "bottom_details_pane", patterns: [/details_?pane|details/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "win10_this_pc", patterns: [/"This PC"/i] },
      { key: "win7_libraries_label", patterns: [/"Include in library"/i] },
    ],
  },
  {
    id: "winxp",
    label: "Windows XP",
    cFile: "explorer_winxp.c",
    rsFile: "winxp.rs",
    required: [
      { key: "luna_common_tasks", patterns: [/common_?tasks|File and Folder Tasks/i, /Other Places/i] },
      { key: "menu_and_standard_buttons", patterns: [/favorites/i, /folders/i] },
      { key: "my_computer_local_disk_c", patterns: [/My Computer|my_?computer/i, /local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "address_go", patterns: [/address/i, /go/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "win10_this_pc", patterns: [/"This PC"/i] },
      { key: "win8_ribbon", patterns: [/"Home".*"Share".*"View"/] },
    ],
  },
  {
    id: "win2k",
    label: "Windows 2000",
    cFile: "explorer_win2k.c",
    rsFile: "win2k.rs",
    required: [
      { key: "webview_panel", patterns: [/web_?view|webview/i] },
      { key: "standard_buttons_history", patterns: [/history/i, /folders/i] },
      { key: "my_computer_local_disk_c", patterns: [/My Computer|my_?computer/i, /local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "win10_this_pc", patterns: [/"This PC"/i] },
      { key: "winxp_common_tasks", patterns: [/File and Folder Tasks/i] },
    ],
  },
  {
    id: "win98",
    label: "Windows 98",
    cFile: "explorer_win98.c",
    rsFile: "win98.rs",
    required: [
      { key: "active_desktop_webview", patterns: [/web_?view|webview|active_?desktop/i] },
      { key: "links_bar", patterns: [/links/i] },
      { key: "my_computer_local_disk_c", patterns: [/My Computer|my_?computer/i, /local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "status_bar", patterns: [/status/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "win10_this_pc", patterns: [/"This PC"/i] },
      { key: "winxp_common_tasks", patterns: [/File and Folder Tasks/i] },
    ],
  },
  {
    id: "win95",
    label: "Windows 95",
    cFile: "explorer_win95.c",
    rsFile: "win95.rs",
    required: [
      { key: "drive_dropdown_toolbar", patterns: [/dropdown|combo|drive/i] },
      { key: "my_computer_local_disk_c", patterns: [/My Computer|my_?computer/i, /local\s*disk\s*\(c:\)|c:\\/i] },
      { key: "folders_tree_listview", patterns: [/tree|folder/i, /list|details|icon/i] },
      { key: "status_bar", patterns: [/status/i] },
      { key: "sort_and_resize", patterns: [/sort/i, /resize|col_?width|column_?width/i] },
    ],
    forbidden: [
      { key: "win10_this_pc", patterns: [/"This PC"/i] },
      { key: "winxp_common_tasks", patterns: [/File and Folder Tasks/i] },
    ],
  },
  {
    id: "win31",
    label: "Windows 3.1",
    cFile: "explorer_win31.c",
    rsFile: "win31.rs",
    required: [
      { key: "winfile_drive_bar_a_c", patterns: [/a:|'A'|"A:"/i, /c:|'C'|"C:"/i] },
      { key: "dos_8_3_files", patterns: [/COMMAND\.COM/i, /WIN\.INI/i, /SYSTEM\.INI/i] },
      { key: "mdi_split_tree", patterns: [/tree|dir/i, /sort/i] },
      { key: "status_bar_total_files", patterns: [/status|total/i] },
    ],
    forbidden: [
      { key: "win10_this_pc", patterns: [/"This PC"/i] },
      { key: "winxp_common_tasks", patterns: [/File and Folder Tasks/i] },
    ],
  },
];

// ---------------------------------------------------------------------------
// Helpers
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

function checkFakeDriveD(srcClean) {
  // Check string literals for any fake D: drive entry (D:\, Local Disk (D:), [D:], "D:").
  const stringLiterals = [];
  const strRe = /"([^"\\]*(?:\\.[^"\\]*)*)"/g;
  let m;
  while ((m = strRe.exec(srcClean)) !== null) {
    stringLiterals.push(m[1]);
  }
  const hits = [];
  for (const lit of stringLiterals) {
    if (/(?:^|\(|\[|\s)D:(?:\\|\)|\]|$)/i.test(lit) || /Local Disk \(D:\)/i.test(lit)) {
      // Ignore error/diagnostic messages that mention "no D:" or "fake D:"
      if (!/no\s+d:|zero.*d:|fake\s+d:|must not.*d:/i.test(lit)) {
        hits.push(lit);
      }
    }
  }
  return hits;
}

function parseCFile(src) {
  const clean = stripComments(src);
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
  const functions = [];
  const fnRe =
    /^[ \t]*(?:static[ \t]+)?(?:inline[ \t]+)?(?:const[ \t]+)?[A-Za-z_][A-Za-z0-9_ \t\*]*?[ \t\*]([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*\([^;{}]*\)[ \t]*\{/gms;
  let m;
  while ((m = fnRe.exec(clean)) !== null) {
    const name = m[1];
    if (!fnKeywords.has(name) && !functions.includes(name)) {
      functions.push(name);
    }
  }
  return { clean, functions };
}

function parseRustFile(src) {
  const clean = stripComments(src);
  const cfgTestIdx = clean.indexOf("#[cfg(test)]");
  const prodSrc = cfgTestIdx >= 0 ? clean.slice(0, cfgTestIdx) : clean;
  const testSrc = cfgTestIdx >= 0 ? clean.slice(cfgTestIdx) : "";

  const structs = [];
  const structRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?struct[ \t]+([A-Za-z_][A-Za-z0-9_]*)/gm;
  let m;
  while ((m = structRe.exec(prodSrc)) !== null) {
    structs.push(m[1]);
  }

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

  return { clean, prodSrc, testSrc, structs, functions, tests };
}

function toSnakeCase(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

function isTrivialHelper(name) {
  const s = toSnakeCase(name);
  return /(?:^|_)(?:abs|min|max|clamp|ascii_tolower|strcasecmp|copy_str|str_copy)(?:_i32|_u32)?$/.test(s);
}

function normalizeSymbol(name, editionId) {
  let s = toSnakeCase(name);
  const prefixes = [
    `explorer_${editionId}_`,
    `explorer_vista_`,
    `explorer_win${editionId.replace(/^win/, "")}_`,
    `winfile_`,
    `${editionId}_`,
    `vista_`,
    `exp_`,
    `explorer_`,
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

function checkC11Syntax(cPath) {
  const res = spawnSync("cc", ["-std=c11", "-Wall", "-Wextra", "-Werror", "-fsyntax-only", cPath], {
    encoding: "utf8",
  });
  return {
    ok: res.status === 0,
    status: res.status,
    stderr: (res.stderr || "").trim(),
  };
}

function checkRustStandaloneTests(rsPath, editionId) {
  const outBin = `/tmp/vibeos-exp-test-${editionId}`;
  const compile = spawnSync(
    "rustc",
    ["--edition=2024", "--test", "-D", "warnings", rsPath, "-o", outBin],
    { encoding: "utf8" }
  );
  if (compile.status !== 0) {
    return {
      compileOk: false,
      runOk: false,
      passed: 0,
      failed: 0,
      stderr: (compile.stderr || "").trim().slice(0, 400),
    };
  }
  const run = spawnSync(outBin, [], { encoding: "utf8" });
  try {
    fs.unlinkSync(outBin);
  } catch {
    // ignore cleanup error
  }
  const stdout = run.stdout || "";
  const m = stdout.match(/(\d+)\s+passed;\s+(\d+)\s+failed/);
  return {
    compileOk: true,
    runOk: run.status === 0,
    passed: m ? Number.parseInt(m[1], 10) : 0,
    failed: m ? Number.parseInt(m[2], 10) : 0,
    stderr: (run.stderr || "").trim().slice(0, 400),
  };
}

function checkBehavioralContracts(srcClean, editionId) {
  const isWin95Or31 = editionId === "win95" || editionId === "win31";
  return {
    navigate: /navigate|open_?dir|cd_|set_?path|enter_?dir/i.test(srcClean),
    backForwardHistory: isWin95Or31
      ? true // Win95 and Win3.1 historically have no browser Back/Forward history
      : /back/i.test(srcClean) && /forward/i.test(srcClean),
    upDirectory: /\bup\b|go_?up|navigate_?up|parent/i.test(srcClean),
    columnSort: /sort/i.test(srcClean) && /asc|desc|reverse|toggle/i.test(srcClean),
    columnResize: /resize_?col|col.*width|column.*width/i.test(srcClean),
    viewModes: /details|icons|list|tiles/i.test(srcClean),
    selectionOrOpen: /select|open_?item|activate/i.test(srcClean),
    navTreeCollapse: /expand|collapse|toggle_?node|tree/i.test(srcClean),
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
  const rsPath = path.join(EXP_DIR, spec.rsFile);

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
  let rsStandalone = { compileOk: false, runOk: false, passed: 0, failed: 0, stderr: "file missing" };

  if (cExists) {
    cParsed = parseCFile(fs.readFileSync(cPath, "utf8"));
    cSyntax = checkC11Syntax(cPath);
    if (!cSyntax.ok) {
      discrepancies.push({
        severity: "error",
        category: "c11_syntax_or_warning",
        detail: `cc -std=c11 -Wall -Wextra -Werror failed on ${path.basename(cPath)}: ${cSyntax.stderr.slice(0, 240)}`,
      });
    }
  }
  if (rsExists) {
    rsParsed = parseRustFile(fs.readFileSync(rsPath, "utf8"));
    rsStandalone = checkRustStandaloneTests(rsPath, spec.id);
    if (!rsStandalone.compileOk) {
      discrepancies.push({
        severity: "error",
        category: "rustc_compile_or_warning",
        detail: `rustc --edition=2024 --test -D warnings failed on ${spec.rsFile}: ${rsStandalone.stderr.slice(0, 240)}`,
      });
    } else if (!rsStandalone.runOk) {
      discrepancies.push({
        severity: "error",
        category: "rust_test_failure",
        detail: `${spec.rsFile} tests failed (${rsStandalone.passed} passed, ${rsStandalone.failed} failed)`,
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

  // 0. Behavioral contract coverage
  const contractsRs = rsParsed ? checkBehavioralContracts(rsParsed.prodSrc, spec.id) : null;
  if (contractsRs) {
    for (const [k, ok] of Object.entries(contractsRs)) {
      if (!ok) {
        discrepancies.push({
          severity: "warning",
          category: "behavioral_contract_missing",
          contract: k,
          detail: `${spec.id} Rust port missing behavioral contract: ${k}`,
        });
      }
    }
  }

  // 1. ZERO fake D: drive check
  const fakeDC = cParsed ? checkFakeDriveD(cParsed.clean) : [];
  const fakeDRs = rsParsed ? checkFakeDriveD(rsParsed.prodSrc) : [];
  if (fakeDC.length > 0) {
    discrepancies.push({
      severity: "error",
      category: "fake_drive_d_c",
      detail: `${spec.id} C ref contains fake D: drive literal(s): ${fakeDC.join(", ")}`,
    });
  }
  if (fakeDRs.length > 0) {
    discrepancies.push({
      severity: "error",
      category: "fake_drive_d_rs",
      detail: `${spec.id} Rust port contains fake D: drive literal(s): ${fakeDRs.join(", ")}`,
    });
  }

  // 2. Era-accurate features & forbidden anachronisms
  const featureReport = { required: {}, forbidden: {} };
  for (const req of spec.required) {
    const cOk = cParsed ? req.patterns.every((p) => p.test(cParsed.clean)) : false;
    const rsOk = rsParsed ? req.patterns.every((p) => p.test(rsParsed.prodSrc)) : false;
    featureReport.required[req.key] = { c: cOk, rs: rsOk };
    if (cParsed && !cOk) {
      discrepancies.push({
        severity: "warning",
        category: "feature_missing_c",
        feature: req.key,
        detail: `${spec.id} C ref missing expected feature: ${req.key}`,
      });
    }
    if (rsParsed && !rsOk) {
      discrepancies.push({
        severity: "warning",
        category: "feature_missing_rs",
        feature: req.key,
        detail: `${spec.id} Rust port missing expected feature: ${req.key}`,
      });
    }
  }
  for (const forb of spec.forbidden) {
    const cHit = cParsed ? forb.patterns.some((p) => p.test(cParsed.clean)) : false;
    const rsHit = rsParsed ? forb.patterns.some((p) => p.test(rsParsed.prodSrc)) : false;
    featureReport.forbidden[forb.key] = { cViolation: cHit, rsViolation: rsHit };
    if (cHit || rsHit) {
      discrepancies.push({
        severity: "error",
        category: "anachronistic_feature",
        feature: forb.key,
        detail: `${spec.id} contains anachronistic feature ${forb.key} (C=${cHit}, Rust=${rsHit})`,
      });
    }
  }

  // 3. C-to-Rust 1:1 symbol correspondence
  const nonTrivialCFns = cParsed ? cParsed.functions.filter((f) => !isTrivialHelper(f)) : [];
  const symbolMapping = [];
  let matchedFns = 0;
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
    rustcCleanOk: rsStandalone.compileOk && rsStandalone.runOk,
    rsTestsPassed: rsStandalone.passed,
    rsTestsFailed: rsStandalone.failed,
    noFakeDriveD: fakeDC.length === 0 && fakeDRs.length === 0,
    cFnCount,
    rsFnCount,
    rsTestCount: rsParsed ? rsParsed.tests.length : 0,
    matchedCFunctions: matchedFns,
    symbolCoveragePct,
    contractsRs,
    features: featureReport,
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
  zeroFakeDriveDCount: editionReports.filter((r) => r.noFakeDriveD).length,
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

console.log("\n=== Explorer Cross-Edition Parity & Minuscule-Difference Matrix ===");
const header = [
  "Edition".padEnd(10),
  "C11".padEnd(5),
  "RS".padEnd(4),
  "NoD:".padEnd(4),
  "C->RS".padEnd(14),
  "Tests".padEnd(6),
  "Err".padEnd(4),
  "Warn".padEnd(4),
].join(" | ");
console.log(header);
console.log("-".repeat(header.length));

for (const r of editionReports) {
  const row = [
    r.edition.padEnd(10),
    (r.cExists ? (r.c11SyntaxOk ? "OK" : "ERR") : "MISS").padEnd(5),
    (r.rsExists ? "OK" : "MISS").padEnd(4),
    (r.noFakeDriveD ? "OK" : "FAIL").padEnd(4),
    `${r.matchedCFunctions}/${r.cFnCount} (${r.symbolCoveragePct}%)`.padEnd(14),
    String(r.rsTestCount).padEnd(6),
    String(r.errorCount).padEnd(4),
    String(r.warningCount).padEnd(4),
  ].join(" | ");
  console.log(row);
}

console.log("-".repeat(header.length));
console.log(
  `Summary: ${summary.editionsPresentBoth}/${summary.editionsTotal} editions complete, ` +
    `${summary.c11SyntaxPassCount}/${summary.editionsTotal} C11 syntax clean, ` +
    `${summary.zeroFakeDriveDCount}/${summary.editionsTotal} ZERO fake D: drive, ` +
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
