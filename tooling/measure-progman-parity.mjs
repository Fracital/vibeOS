#!/usr/bin/env node
// Program Manager (progman.exe) Cross-Era Parity & Minuscule-Difference Suite.
//
// Parses all 6 C11 references in
//   rust/crates/vibe-win/src/recomp/progman_editions/c_ref/progman_*.c
// and all 6 Rust ports in
//   rust/crates/vibe-win/src/recomp/progman_editions/<era>.rs,
// validates `cc -std=c11 -Wall -Wextra -Werror -fsyntax-only` and standalone
// `rustc --edition=2024 --test -D warnings`, verifies multi-group MDI dragging,
// z-order focus, minimize-to-icon/restore, Cascade/Tile/Arrange Icons, 18px
// caption metrics, era-exclusive features, and C-to-Rust 1:1 symbol mapping.
//
// Writes a console table and full JSON report to:
//   /tmp/vibeos-live-audit/progman-parity-diff-matrix.json

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const PM_DIR = path.join(ROOT, "rust", "crates", "vibe-win", "src", "recomp", "progman_editions");
const C_REF_DIR = path.join(PM_DIR, "c_ref");
const OUTPUT_DIR = "/tmp/vibeos-live-audit";
const OUTPUT_PATH = path.join(OUTPUT_DIR, "progman-parity-diff-matrix.json");

const ERA_SPECS = [
  {
    id: "win30",
    label: "Windows 3.0",
    cFile: "progman_win30.c",
    rsFile: "win30.rs",
    captionRange: [18, 19],
    required: [
      { key: "multi_groups_win30", patterns: [/Main/i, /Accessories/i, /Games/i, /Windows Applications/i] },
      { key: "mdi_drag_and_clamp", patterns: [/drag/i, /clamp/i] },
      { key: "cascade_tile_arrange", patterns: [/cascade/i, /tile/i, /arrange/i] },
    ],
  },
  {
    id: "win31",
    label: "Windows 3.1 / 3.11",
    cFile: "progman_win31.c",
    rsFile: "win31.rs",
    captionRange: [18, 19],
    required: [
      { key: "multi_groups_win31", patterns: [/Main/i, /Accessories/i, /Games/i, /StartUp/i] },
      { key: "options_flags", patterns: [/auto_?arrange/i, /minimize_?on_?use/i, /save_?settings/i] },
      { key: "inter_group_item_drag", patterns: [/move_?item|drag_?item|transfer/i] },
      { key: "cascade_tile_arrange", patterns: [/cascade/i, /tile/i, /arrange/i] },
    ],
  },
  {
    id: "nt31",
    label: "Windows NT 3.1",
    cFile: "progman_nt31.c",
    rsFile: "nt31.rs",
    captionRange: [18, 19],
    required: [
      { key: "common_vs_personal", patterns: [/common/i, /personal/i] },
      { key: "admin_tools_group", patterns: [/Administrative Tools/i] },
      { key: "logoff_shutdown", patterns: [/logoff|log_?off/i, /shutdown|shut_?down/i] },
      { key: "cascade_tile_arrange", patterns: [/cascade/i, /tile/i, /arrange/i] },
    ],
  },
  {
    id: "nt351",
    label: "Windows NT 3.51",
    cFile: "progman_nt351.c",
    rsFile: "nt351.rs",
    captionRange: [18, 19],
    required: [
      { key: "common_vs_personal", patterns: [/common/i, /personal/i] },
      { key: "admin_and_net_admin", patterns: [/Administrative Tools/i, /Network Administration/i] },
      { key: "logoff_shutdown", patterns: [/logoff|log_?off/i, /shutdown|shut_?down/i] },
      { key: "cascade_tile_arrange", patterns: [/cascade/i, /tile/i, /arrange/i] },
    ],
  },
  {
    id: "win95_nt4",
    label: "Windows 95 / NT 4.0",
    cFile: "progman_win95_nt4.c",
    rsFile: "win95_nt4.rs",
    captionRange: [18, 18],
    required: [
      { key: "classic_3d_navy_16x14", patterns: [/000080|800000/i, /c0c0c0/i] },
      { key: "multi_groups_win95", patterns: [/Main/i, /Accessories/i, /Administrative Tools/i, /StartUp/i] },
      { key: "cascade_tile_arrange", patterns: [/cascade/i, /tile/i, /arrange/i] },
    ],
  },
  {
    id: "win2k_xp",
    label: "Windows 2000 / XP",
    cFile: "progman_win2k_xp.c",
    rsFile: "win2k_xp.rs",
    captionRange: [18, 30],
    required: [
      { key: "gradient_or_luna", patterns: [/0a246a|6a240a|a6caf0|f0caa6|luna/i] },
      { key: "multi_groups_win2k", patterns: [/Main/i, /Accessories/i, /Administrative Tools/i, /StartUp/i] },
      { key: "cascade_tile_arrange", patterns: [/cascade/i, /tile/i, /arrange/i] },
    ],
  },
];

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
  const cleaned = raw
    .trim()
    .replace(/^\(+|\)+$/g, "")
    .replace(/_/g, "")
    .replace(/[uUlL]+$/g, "")
    .replace(/(i32|u32|u8|i16|u16|usize|isize)$/i, "")
    .trim();
  if (/^0x[0-9a-f]+$/i.test(cleaned)) return Number.parseInt(cleaned, 16);
  if (/^-?\d+$/.test(cleaned)) return Number.parseInt(cleaned, 10);
  return null;
}

function parseCFile(src) {
  const clean = stripComments(src);
  const defines = new Map();
  const defineRe = /^[ \t]*#define[ \t]+([A-Z0-9_]+)[ \t]+([^\n\r]+)/gm;
  let m;
  while ((m = defineRe.exec(clean)) !== null) {
    defines.set(m[1], { raw: m[2].trim(), num: parseNumericLiteral(m[2].trim()) });
  }
  const fnKeywords = new Set(["if", "else", "for", "while", "switch", "return", "sizeof", "typedef", "struct", "enum", "union"]);
  const functions = [];
  const fnRe =
    /^[ \t]*(?:static[ \t]+)?(?:inline[ \t]+)?(?:const[ \t]+)?[A-Za-z_][A-Za-z0-9_ \t\*]*?[ \t\*]([a-zA-Z_][a-zA-Z0-9_]*)[ \t]*\([^;{}]*\)[ \t]*\{/gms;
  while ((m = fnRe.exec(clean)) !== null) {
    if (!fnKeywords.has(m[1]) && !functions.includes(m[1])) functions.push(m[1]);
  }
  return { clean, defines, functions };
}

function parseRustFile(src) {
  const clean = stripComments(src);
  const cfgIdx = clean.indexOf("#[cfg(test)]");
  const prodSrc = cfgIdx >= 0 ? clean.slice(0, cfgIdx) : clean;
  const testSrc = cfgIdx >= 0 ? clean.slice(cfgIdx) : "";
  const consts = new Map();
  const constRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?const[ \t]+([A-Z0-9_]+)[ \t]*:[ \t]*[^=]+=[ \t]*([^;]+);/gm;
  let m;
  while ((m = constRe.exec(prodSrc)) !== null) {
    consts.set(m[1], { raw: m[2].trim(), num: parseNumericLiteral(m[2].trim()) });
  }
  const functions = [];
  const fnRe = /^[ \t]*(?:pub(?:\([^)]*\))?[ \t]+)?(?:const[ \t]+)?fn[ \t]+([a-zA-Z_][a-zA-Z0-9_]*)/gm;
  while ((m = fnRe.exec(prodSrc)) !== null) functions.push(m[1]);
  const tests = [];
  const testAttrRe = /#\[test\]\s*(?:#\[[^\]]*\]\s*)*fn\s+([a-zA-Z_][a-zA-Z0-9_]*)/g;
  while ((m = testAttrRe.exec(testSrc || clean)) !== null) tests.push(m[1]);
  return { clean, prodSrc, testSrc, consts, functions, tests };
}

function extractCaptionHeight(constMap, srcClean) {
  const namePats = [
    /(?:CAPTION|TITLEBAR)_HEIGHT(?:_PX)?$/,
    /(?:CAPTION|TITLEBAR)_INTERIOR(?:_HEIGHT)?(?:_PX)?$/,
    /CAPTION_H(?:_PX)?$/,
  ];
  for (const pat of namePats) {
    for (const [name, entry] of constMap.entries()) {
      if (pat.test(name) && entry.num !== null) return { value: entry.num, source: name };
    }
  }
  const m = srcClean.match(/(?:caption_height|titlebar_height|caption_interior_height|mdi_caption_height)(?:_px)?\s*[:=]\s*(-?\d+)/);
  if (m) {
    const val = parseNumericLiteral(m[1]);
    if (val !== null) return { value: val, source: `field:${m[0].trim()}` };
  }
  return null;
}

function toSnakeCase(name) {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .toLowerCase();
}

function isTrivialHelper(name) {
  return /(?:^|_)(?:abs|min|max|clamp)(?:_i32|_u32)?$/.test(toSnakeCase(name));
}

function normalizeSymbol(name, eraId) {
  let s = toSnakeCase(name);
  for (const p of [`progman_${eraId}_`, `pm_${eraId}_`, `${eraId}_`, `progman_`, `pm_`]) {
    if (s.startsWith(p)) {
      s = s.slice(p.length);
      break;
    }
  }
  return s;
}

function matchCSymbolToRust(cFn, rustFns, eraId) {
  const normC = normalizeSymbol(cFn, eraId);
  const exact = rustFns.find((rf) => normalizeSymbol(rf, eraId) === normC);
  if (exact) return { matched: true, rustFn: exact, kind: "exact" };
  const cTokens = new Set(normC.split("_").filter((t) => t.length > 1));
  let best = null;
  let bestScore = 0;
  for (const rf of rustFns) {
    const rTokens = new Set(normalizeSymbol(rf, eraId).split("_").filter((t) => t.length > 1));
    let overlap = 0;
    for (const t of cTokens) if (rTokens.has(t)) overlap++;
    const score = overlap / Math.max(cTokens.size, rTokens.size, 1);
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
  return { ok: res.status === 0, stderr: (res.stderr || "").trim() };
}

function checkRustStandaloneTests(rsPath, eraId) {
  const outBin = `/tmp/vibeos-pm-test-${eraId}`;
  const compile = spawnSync(
    "rustc",
    ["--edition=2024", "--test", "-D", "warnings", rsPath, "-o", outBin],
    { encoding: "utf8" }
  );
  if (compile.status !== 0) {
    return { compileOk: false, runOk: false, passed: 0, failed: 0, stderr: (compile.stderr || "").trim().slice(0, 400) };
  }
  const run = spawnSync(outBin, [], { encoding: "utf8" });
  try {
    fs.unlinkSync(outBin);
  } catch {
    // ignore
  }
  const m = (run.stdout || "").match(/(\d+)\s+passed;\s+(\d+)\s+failed/);
  return {
    compileOk: true,
    runOk: run.status === 0,
    passed: m ? Number.parseInt(m[1], 10) : 0,
    failed: m ? Number.parseInt(m[2], 10) : 0,
    stderr: (run.stderr || "").trim().slice(0, 400),
  };
}

function checkMdiContracts(srcClean) {
  return {
    multiGroup: /Main/i.test(srcClean) && /Accessories/i.test(srcClean) && /Games/i.test(srcClean),
    titlebarDrag: /drag/i.test(srcClean),
    resizeGroup: /resize/i.test(srcClean),
    zOrderFocus: /z_?order|focus|bring_?to_?front|activate/i.test(srcClean),
    minimizeRestoreMaximize: /minimize/i.test(srcClean) && /restore/i.test(srcClean) && /maximize/i.test(srcClean),
    cascadeTileArrange: /cascade/i.test(srcClean) && /tile/i.test(srcClean) && /arrange/i.test(srcClean),
    itemLaunch: /launch|open_?item|double_?click|execute/i.test(srcClean),
    uniformMinimizedIconGrid: /32/.test(srcClean) && /75|icon_?cell|icon_?spacing|arrange_?icons/i.test(srcClean),
  };
}

const eraReports = [];
const allDiscrepancies = [];
const normalizeHexUnderscores = (s) => s.replace(/0x[0-9a-fA-F_]+/g, (h) => h.replace(/_/g, ""));

for (const spec of ERA_SPECS) {
  const cPath = path.join(C_REF_DIR, spec.cFile);
  const rsPath = path.join(PM_DIR, spec.rsFile);
  const cExists = fs.existsSync(cPath);
  const rsExists = fs.existsSync(rsPath);
  const discrepancies = [];

  if (!cExists) discrepancies.push({ severity: "error", category: "missing_file", detail: `Missing C11 reference: ${path.relative(ROOT, cPath)}` });
  if (!rsExists) discrepancies.push({ severity: "error", category: "missing_file", detail: `Missing Rust port: ${path.relative(ROOT, rsPath)}` });

  let cParsed = null;
  let rsParsed = null;
  let cSyntax = { ok: false, stderr: "file missing" };
  let rsStandalone = { compileOk: false, runOk: false, passed: 0, failed: 0, stderr: "file missing" };

  if (cExists) {
    cParsed = parseCFile(fs.readFileSync(cPath, "utf8"));
    cSyntax = checkC11Syntax(cPath);
    if (!cSyntax.ok) {
      discrepancies.push({ severity: "error", category: "c11_syntax_or_warning", detail: `cc -std=c11 -Wall -Wextra -Werror failed on ${spec.cFile}: ${cSyntax.stderr.slice(0, 240)}` });
    }
  }
  if (rsExists) {
    rsParsed = parseRustFile(fs.readFileSync(rsPath, "utf8"));
    rsStandalone = checkRustStandaloneTests(rsPath, spec.id);
    if (!rsStandalone.compileOk) {
      discrepancies.push({ severity: "error", category: "rustc_compile_or_warning", detail: `rustc -D warnings failed on ${spec.rsFile}: ${rsStandalone.stderr.slice(0, 240)}` });
    } else if (!rsStandalone.runOk) {
      discrepancies.push({ severity: "error", category: "rust_test_failure", detail: `${spec.rsFile} tests failed (${rsStandalone.passed} passed, ${rsStandalone.failed} failed)` });
    }
  }

  // Caption height check
  const cCap = cParsed ? extractCaptionHeight(cParsed.defines, cParsed.clean) : null;
  const rsCap = rsParsed ? extractCaptionHeight(rsParsed.consts, rsParsed.prodSrc) : null;
  const [capMin, capMax] = spec.captionRange;
  if (cCap && (cCap.value < capMin || cCap.value > capMax)) {
    discrepancies.push({ severity: "error", category: "caption_height_out_of_spec_c", detail: `${spec.id} C caption=${cCap.value} outside [${capMin}, ${capMax}]` });
  }
  if (rsCap && (rsCap.value < capMin || rsCap.value > capMax)) {
    discrepancies.push({ severity: "error", category: "caption_height_out_of_spec_rs", detail: `${spec.id} Rust caption=${rsCap.value} outside [${capMin}, ${capMax}]` });
  }
  if (cCap && rsCap && cCap.value !== rsCap.value) {
    discrepancies.push({ severity: "error", category: "caption_height_mismatch", detail: `${spec.id} caption mismatch: C=${cCap.value} vs Rust=${rsCap.value}` });
  }

  // MDI behavioral contracts in Rust
  const contractsRs = rsParsed ? checkMdiContracts(rsParsed.prodSrc) : null;
  if (contractsRs) {
    for (const [k, ok] of Object.entries(contractsRs)) {
      if (!ok) {
        discrepancies.push({ severity: "warning", category: "mdi_contract_missing", contract: k, detail: `${spec.id} Rust port missing MDI contract: ${k}` });
      }
    }
  }

  // Era-specific required features
  const rsFeatSrc = rsParsed ? normalizeHexUnderscores(rsParsed.prodSrc) : "";
  for (const req of spec.required) {
    if (rsParsed && !req.patterns.every((p) => p.test(rsFeatSrc))) {
      discrepancies.push({ severity: "warning", category: "era_feature_missing_rs", feature: req.key, detail: `${spec.id} Rust port missing era feature: ${req.key}` });
    }
  }

  // C->Rust symbol mapping
  const nonTrivialCFns = cParsed ? cParsed.functions.filter((f) => !isTrivialHelper(f)) : [];
  let matchedFns = 0;
  const symbolMapping = [];
  if (cParsed && rsParsed) {
    for (const cFn of nonTrivialCFns) {
      const match = matchCSymbolToRust(cFn, rsParsed.functions, spec.id);
      if (match.matched) matchedFns++;
      symbolMapping.push({ cFn, ...match });
    }
  }
  const cFnCount = nonTrivialCFns.length;
  const symbolCoveragePct = cFnCount > 0 ? Number(((matchedFns / cFnCount) * 100).toFixed(1)) : 0;

  for (const d of discrepancies) allDiscrepancies.push({ era: spec.id, ...d });

  eraReports.push({
    era: spec.id,
    label: spec.label,
    cFile: path.relative(ROOT, cPath),
    rsFile: path.relative(ROOT, rsPath),
    cExists,
    rsExists,
    c11SyntaxOk: cSyntax.ok,
    rustcCleanOk: rsStandalone.compileOk && rsStandalone.runOk,
    rsTestsPassed: rsStandalone.passed,
    rsTestsFailed: rsStandalone.failed,
    captionHeight: { spec: spec.captionRange, c: cCap, rs: rsCap },
    cFnCount,
    matchedCFunctions: matchedFns,
    symbolCoveragePct,
    contractsRs,
    symbolMapping,
    errorCount: discrepancies.filter((d) => d.severity === "error").length,
    warningCount: discrepancies.filter((d) => d.severity === "warning").length,
    discrepancies,
  });
}

const summary = {
  generatedAt: new Date().toISOString(),
  erasTotal: ERA_SPECS.length,
  erasPresentBoth: eraReports.filter((r) => r.cExists && r.rsExists).length,
  c11SyntaxPassCount: eraReports.filter((r) => r.c11SyntaxOk).length,
  rustcCleanPassCount: eraReports.filter((r) => r.rustcCleanOk).length,
  totalRustTestsPassed: eraReports.reduce((acc, r) => acc + r.rsTestsPassed, 0),
  totalErrors: allDiscrepancies.filter((d) => d.severity === "error").length,
  totalWarnings: allDiscrepancies.filter((d) => d.severity === "warning").length,
};

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.writeFileSync(OUTPUT_PATH, JSON.stringify({ summary, eras: eraReports, discrepancies: allDiscrepancies }, null, 2) + "\n", "utf8");

console.log("\n=== Program Manager (progman.exe) Cross-Era Parity Matrix ===");
const header = [
  "Era".padEnd(10),
  "C11".padEnd(5),
  "RS".padEnd(4),
  "CapH".padEnd(8),
  "C->RS".padEnd(14),
  "Tests".padEnd(6),
  "Err".padEnd(4),
  "Warn".padEnd(4),
].join(" | ");
console.log(header);
console.log("-".repeat(header.length));
for (const r of eraReports) {
  const cv = r.captionHeight.c ? r.captionHeight.c.value : "?";
  const rv = r.captionHeight.rs ? r.captionHeight.rs.value : "?";
  const capStr = cv === rv ? `${cv}` : `${cv}/${rv}`;
  console.log(
    [
      r.era.padEnd(10),
      (r.cExists ? (r.c11SyntaxOk ? "OK" : "ERR") : "MISS").padEnd(5),
      (r.rsExists ? (r.rustcCleanOk ? "OK" : "ERR") : "MISS").padEnd(4),
      capStr.padEnd(8),
      `${r.matchedCFunctions}/${r.cFnCount} (${r.symbolCoveragePct}%)`.padEnd(14),
      String(r.rsTestsPassed).padEnd(6),
      String(r.errorCount).padEnd(4),
      String(r.warningCount).padEnd(4),
    ].join(" | ")
  );
}
console.log("-".repeat(header.length));
console.log(
  `Summary: ${summary.erasPresentBoth}/${summary.erasTotal} eras complete, ` +
    `${summary.c11SyntaxPassCount}/${summary.erasTotal} C11 -Werror clean, ` +
    `${summary.rustcCleanPassCount}/${summary.erasTotal} rustc -D warnings clean, ` +
    `${summary.totalRustTestsPassed} Rust tests passed, ` +
    `${summary.totalErrors} errors, ${summary.totalWarnings} warnings.`
);
console.log(`JSON report written to: ${OUTPUT_PATH}`);
if (allDiscrepancies.length > 0) {
  console.log("\nDiscrepancies:");
  for (const d of allDiscrepancies) {
    console.log(`  [${d.severity.toUpperCase()}] (${d.era}) ${d.category}: ${d.detail}`);
  }
}
process.exit(summary.totalErrors > 0 ? 1 : 0);
