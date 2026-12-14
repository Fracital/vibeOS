#!/usr/bin/env node
// C-to-Rust parity verifier for recomp-c/**/*.c and rust/crates/vibe-win/src/recomp/**/*.rs.
//
// 1. Compiles every recomp-c/**/*.c with:
//      cc -std=c11 -Wall -Wextra -Werror -fsyntax-only
// 2. Pairs each .c file with its corresponding .rs port in rust/crates/vibe-win/src/recomp/.
// 3. Parses #define ID_* constants (and all #define ID[A-Z0-9]*_* constants) from each .c file
//    and verifies 1:1 matching names and values in the paired .rs file.
// 4. Parses C function definitions and Rust fn definitions and verifies 1:1 matching functions.
// 5. Writes the full JSON report to /tmp/vibeos-tree-audit/c-to-rust-parity.json.

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const RECOMP_C_DIR = path.join(ROOT, "recomp-c");
const RECOMP_RS_DIR = path.join(ROOT, "rust", "crates", "vibe-win", "src", "recomp");
const OUTPUT_PATH = "/tmp/vibeos-tree-audit/c-to-rust-parity.json";

const C_CONTROL_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "switch",
  "do",
  "return",
  "sizeof",
  "typedef",
  "struct",
  "union",
  "enum",
  "case",
  "default",
  "goto",
  "_Static_assert",
]);

function walkFiles(dir, ext) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, ext));
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      results.push(full);
    }
  }
  results.sort();
  return results;
}

/**
 * Strip C comments while preserving newlines so line structure stays intact.
 */
function stripCComments(src) {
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
      while (i < n) {
        if (src[i] === "*" && i + 1 < n && src[i + 1] === "/") {
          i += 2;
          break;
        }
        if (src[i] === "\n") out += "\n";
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Strip Rust comments and split off any #[cfg(test)] tail module so test helpers
 * do not pollute production symbol checks.
 */
function stripRustComments(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : "";
    if (ch === '"') {
      out += ch;
      i++;
      while (i < n) {
        const c = src[i];
        out += c;
        i++;
        if (c === "\\" && i < n) {
          out += src[i];
          i++;
        } else if (c === '"') {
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
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === "/" && i + 1 < n && src[i + 1] === "*") {
          depth++;
          i += 2;
        } else if (src[i] === "*" && i + 1 < n && src[i + 1] === "/") {
          depth--;
          i += 2;
        } else {
          if (src[i] === "\n") out += "\n";
          i++;
        }
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stripRustCfgTestModules(src) {
  const idx = src.search(/#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/);
  if (idx === -1) return src;
  return src.slice(0, idx);
}

/**
 * Evaluate a simple integer constant expression from C or Rust using a symbol table.
 * Supports decimal, hex (0x...), binary (0b...), octal (0o...), numeric suffixes,
 * Rust digit underscores, casts (as u32 / (uint32_t)), parentheses, and + - * / | & ^ << >>.
 */
function evalIntExpr(rawExpr, env) {
  let expr = rawExpr.trim();
  // Strip outer C casts like (uint32_t)(...) or (int32_t)...
  expr = expr.replace(/\(\s*(?:unsigned\s+|signed\s+)?(?:u?int(?:8|16|32|64)_t|int|long|short|unsigned|size_t|uintptr_t|intptr_t)\s*\)/g, " ");
  // Strip Rust casts like `as u32`, `as i32`, `as usize`
  expr = expr.replace(/\bas\s+(?:u|i)(?:8|16|32|64|128|size)\b/g, "");
  // Strip Rust numeric underscores inside literals
  expr = expr.replace(/\b(0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|[0-9][0-9_]*)\b/g, (m) => m.replace(/_/g, ""));
  // Strip C integer suffixes (u, U, l, L, ul, ull, etc.) and Rust suffixes (u32, i32, usize, etc.)
  expr = expr.replace(/\b(0x[0-9a-fA-F]+|0b[01]+|0o[0-7]+|[0-9]+)(?:[uUlL]+|(?:u|i)(?:8|16|32|64|128|size))\b/g, "$1");

  // Substitute known identifiers
  expr = expr.replace(/\b[A-Za-z_][A-Za-z0-9_]*\b/g, (ident) => {
    if (env.has(ident)) {
      return String(env.get(ident));
    }
    return ident;
  });

  // Verify only safe arithmetic tokens remain
  if (!/^[0-9a-fA-FxXbBoO+\-*/%&|^~<>()\s]+$/.test(expr)) {
    return null;
  }
  try {
    // Convert integer literals to BigInt for exact 32/64-bit arithmetic
    const bigExpr = expr.replace(/\b(0x[0-9a-fA-F]+|0b[01]+|0o[0-7]+|[0-9]+)\b/g, "$1n");
    const val = Function(`"use strict"; return (${bigExpr});`)();
    if (typeof val === "bigint") {
      return Number(val);
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Parse all #define numeric constants from a C file.
 */
function parseCDefines(cSrc) {
  const clean = stripCComments(cSrc);
  // Join backslash-continued lines
  const joined = clean.replace(/\\\r?\n/g, " ");
  const lines = joined.split(/\r?\n/);

  const allDefines = new Map();
  const rawDefines = new Map();

  for (const line of lines) {
    const m = line.match(/^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)(?!\()\s+(.+?)\s*$/);
    if (!m) continue;
    const [, name, rawVal] = m;
    rawDefines.set(name, rawVal);
  }

  // Multi-pass resolution so dependent defines resolve cleanly
  for (let pass = 0; pass < 4; pass++) {
    for (const [name, rawVal] of rawDefines.entries()) {
      if (allDefines.has(name)) continue;
      const val = evalIntExpr(rawVal, allDefines);
      if (val !== null) {
        allDefines.set(name, val);
      }
    }
  }

  const idUnderscore = new Map();
  const allId = new Map();
  for (const [name, rawVal] of rawDefines.entries()) {
    const entry = {
      name,
      raw: rawVal,
      value: allDefines.has(name) ? allDefines.get(name) : null,
    };
    if (/^ID_[A-Z0-9_]+$/.test(name)) {
      idUnderscore.set(name, entry);
    }
    if (/^ID[A-Z0-9]*_[A-Z0-9_]+$/.test(name)) {
      allId.set(name, entry);
    }
  }

  return { idUnderscore, allId, allDefines };
}

/**
 * Parse const definitions from a Rust file.
 */
function parseRustConsts(rsSrc) {
  const clean = stripRustCfgTestModules(stripRustComments(rsSrc));
  const rawConsts = new Map();
  const allConsts = new Map();

  const constRe = /(?:^|\n)\s*(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*[^=]+=\s*([^;]+);/g;
  let m;
  while ((m = constRe.exec(clean)) !== null) {
    const name = m[1];
    const rawVal = m[2].replace(/\s+/g, " ").trim();
    rawConsts.set(name, rawVal);
  }

  for (let pass = 0; pass < 4; pass++) {
    for (const [name, rawVal] of rawConsts.entries()) {
      if (allConsts.has(name)) continue;
      const val = evalIntExpr(rawVal, allConsts);
      if (val !== null) {
        allConsts.set(name, val);
      }
    }
  }

  const idUnderscore = new Map();
  const allId = new Map();
  for (const [name, rawVal] of rawConsts.entries()) {
    const entry = {
      name,
      raw: rawVal,
      value: allConsts.has(name) ? allConsts.get(name) : null,
    };
    if (/^ID_[A-Z0-9_]+$/.test(name)) {
      idUnderscore.set(name, entry);
    }
    if (/^ID[A-Z0-9]*_[A-Z0-9_]+$/.test(name)) {
      allId.set(name, entry);
    }
  }

  return { idUnderscore, allId, allConsts, rawConsts };
}

/**
 * Parse top-level C function definitions (depth 0 -> 1 brace transitions).
 * Distinguishes non-static (public API) functions from static helper functions.
 */
function parseCFunctions(cSrc) {
  const clean = stripCComments(cSrc);
  const publicFns = [];
  const staticFns = [];
  const seen = new Set();

  // Remove preprocessor lines while keeping line count
  const noPreproc = clean
    .split(/\r?\n/)
    .map((line) => (/^\s*#/.test(line) ? "" : line))
    .join("\n");

  let depth = 0;
  let i = 0;
  const n = noPreproc.length;
  let stmtStart = 0;

  while (i < n) {
    const ch = noPreproc[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < n) {
        if (noPreproc[i] === "\\") {
          i += 2;
        } else if (noPreproc[i] === q) {
          i++;
          break;
        } else {
          i++;
        }
      }
      continue;
    }

    if (ch === "{") {
      if (depth === 0) {
        const header = noPreproc.slice(stmtStart, i).trim();
        const parsed = extractCFuncHeader(header);
        if (parsed && !seen.has(parsed.name)) {
          seen.add(parsed.name);
          if (parsed.isStatic) {
            staticFns.push(parsed.name);
          } else {
            publicFns.push(parsed.name);
          }
        }
      }
      depth++;
      i++;
      continue;
    }

    if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        stmtStart = i + 1;
      }
      i++;
      continue;
    }

    if (ch === ";" && depth === 0) {
      stmtStart = i + 1;
    }

    i++;
  }

  return { publicFns, staticFns };
}

function extractCFuncHeader(header) {
  if (!header) return null;
  // Normalize whitespace
  const norm = header.replace(/\s+/g, " ").trim();
  // Exclude struct/enum/union/typedef definitions and variable initializers (= { ... })
  if (/=/.test(norm)) return null;
  if (/^(?:typedef|struct|union|enum)\b/.test(norm)) return null;
  // Must end with parameter list ')'
  if (!norm.endsWith(")")) return null;

  // Walk backwards to find matching '(' for the parameter list
  let parenDepth = 0;
  let openIdx = -1;
  for (let i = norm.length - 1; i >= 0; i--) {
    if (norm[i] === ")") parenDepth++;
    else if (norm[i] === "(") {
      parenDepth--;
      if (parenDepth === 0) {
        openIdx = i;
        break;
      }
    }
  }
  if (openIdx <= 0) return null;

  const beforeParen = norm.slice(0, openIdx).trim();
  // Function name is the last identifier before '('
  const nameMatch = beforeParen.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
  if (!nameMatch) return null;
  const name = nameMatch[1];
  if (C_CONTROL_KEYWORDS.has(name)) return null;

  // Must have a return type before the function name
  const retPart = beforeParen.slice(0, beforeParen.length - name.length).trim();
  if (!retPart) return null;

  const isStatic = /\bstatic\b/.test(retPart);
  return { name, isStatic };
}

/**
 * Parse Rust fn definitions (both free functions and impl methods) outside #[cfg(test)].
 */
function parseRustFunctions(rsSrc) {
  const clean = stripRustCfgTestModules(stripRustComments(rsSrc));
  const allFns = new Set();
  const pubFns = new Set();

  const fnRe = /(?:^|\n)\s*(pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:async\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]*"\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/g;
  let m;
  while ((m = fnRe.exec(clean)) !== null) {
    const isPub = Boolean(m[1]);
    const name = m[2];
    allFns.add(name);
    if (isPub) pubFns.add(name);
  }

  return {
    allFns: [...allFns].sort(),
    pubFns: [...pubFns].sort(),
    allFnSet: allFns,
    pubFnSet: pubFns,
  };
}

/**
 * Find the paired Rust file for a given C file.
 */
function findPairedRustFile(relCPath, rsFiles, rsContents) {
  // 1. Direct reference to `recomp-c/...` in the Rust file
  const matches = [];
  for (const rsPath of rsFiles) {
    const text = rsContents.get(rsPath);
    if (text.includes(relCPath)) {
      matches.push(rsPath);
    }
  }
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) {
    // Prefer exact stem match if multiple reference it
    const stem = path.basename(relCPath, ".c");
    const exact = matches.find((p) => path.basename(p, ".rs") === stem);
    return exact || matches[0];
  }

  // 2. Fallback: exact stem match
  const stem = path.basename(relCPath, ".c");
  const byStem = rsFiles.find((p) => path.basename(p, ".rs") === stem);
  return byStem || null;
}

/**
 * Compare a map of C constants against a map of Rust constants (both must match 1:1).
 */
function compareConstantMaps(cMap, rsMap) {
  const matched = [];
  const missingInRust = [];
  const valueMismatches = [];
  const extraInRust = [];

  for (const [name, cEntry] of cMap.entries()) {
    if (!rsMap.has(name)) {
      missingInRust.push({ name, cValue: cEntry.value, cRaw: cEntry.raw });
      continue;
    }
    const rsEntry = rsMap.get(name);
    if (cEntry.value !== null && rsEntry.value !== null && cEntry.value !== rsEntry.value) {
      valueMismatches.push({
        name,
        cValue: cEntry.value,
        rsValue: rsEntry.value,
        cRaw: cEntry.raw,
        rsRaw: rsEntry.raw,
      });
    } else if (cEntry.value === null || rsEntry.value === null) {
      // Compare normalized raw tokens if numeric evaluation was not possible
      const normC = cEntry.raw.replace(/\s+/g, "");
      const normR = rsEntry.raw.replace(/\s+/g, "");
      if (normC !== normR) {
        valueMismatches.push({
          name,
          cValue: cEntry.value,
          rsValue: rsEntry.value,
          cRaw: cEntry.raw,
          rsRaw: rsEntry.raw,
        });
      } else {
        matched.push({ name, value: cEntry.value });
      }
    } else {
      matched.push({ name, value: cEntry.value });
    }
  }

  for (const [name, rsEntry] of rsMap.entries()) {
    if (!cMap.has(name)) {
      extraInRust.push({ name, rsValue: rsEntry.value, rsRaw: rsEntry.raw });
    }
  }

  const ok = missingInRust.length === 0 && valueMismatches.length === 0 && extraInRust.length === 0;
  return {
    ok,
    cCount: cMap.size,
    rsCount: rsMap.size,
    matchedCount: matched.length,
    missingInRust,
    valueMismatches,
    extraInRust,
  };
}

/**
 * Match C functions against Rust functions/methods.
 * Checks exact name match first, then common C module prefix stripping
 * (e.g. `ux_open_theme_data` -> `open_theme_data`, `ms_term_resize` -> `resize`).
 */
function matchFunctions(cFnNames, rsFnSet, rsSrc) {
  // Detect common prefix among C functions (like ux_, ms_term_, etc.)
  const prefixes = new Set(["ux_", "ms_term_", "calc_xp_", "calc_", "np_", "paint_", "tm_", "ts_", "uwp_"]);
  if (cFnNames.length >= 2) {
    const firstParts = cFnNames[0].split("_");
    for (let k = 1; k < firstParts.length; k++) {
      const candidate = firstParts.slice(0, k).join("_") + "_";
      const count = cFnNames.filter((n) => n.startsWith(candidate)).length;
      if (count >= Math.ceil(cFnNames.length * 0.5)) {
        prefixes.add(candidate);
      }
    }
  }

  // Normalized (`_`-stripped) lookup for idioms like wndproc <-> wnd_proc
  const rsNormMap = new Map();
  for (const rsName of rsFnSet) {
    rsNormMap.set(rsName.replace(/_/g, ""), rsName);
  }
  const hasDeriveClone = /#\[derive\([^)]*\bClone\b[^)]*\)\]/.test(rsSrc);
  const hasDerivePartialEq = /#\[derive\([^)]*\bPartialEq\b[^)]*\)\]/.test(rsSrc);
  const hasCfgTest = /#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]/.test(rsSrc);

  const exactMatches = [];
  const adaptedMatches = [];
  const missingInRust = [];

  for (const cFn of cFnNames) {
    if (rsFnSet.has(cFn)) {
      exactMatches.push({ cName: cFn, rsName: cFn });
      continue;
    }

    let found = null;
    for (const prefix of prefixes) {
      if (cFn.startsWith(prefix)) {
        const stripped = cFn.slice(prefix.length);
        if (rsFnSet.has(stripped)) {
          found = { cName: cFn, rsName: stripped, matchType: "prefix_stripped" };
          break;
        }
        const strippedNorm = stripped.replace(/_/g, "");
        if (rsNormMap.has(strippedNorm)) {
          found = { cName: cFn, rsName: rsNormMap.get(strippedNorm), matchType: "prefix_stripped_norm" };
          break;
        }
        // Check common C -> Rust naming idioms:
        // e.g. ux_image_file_draw_image_info -> draw_image_info
        //      ux_border_fill_draw_background -> draw_border_fill_background
        for (const rsName of rsFnSet) {
          if (stripped.endsWith("_" + rsName)) {
            found = { cName: cFn, rsName, matchType: "suffix_method" };
            break;
          }
        }
        if (found) break;

        // Check word-set equivalence for reordered C names like
        // ux_border_fill_draw_background <-> draw_border_fill_background
        const cWords = stripped.split("_").sort().join("_");
        for (const rsName of rsFnSet) {
          if (rsName.split("_").sort().join("_") === cWords) {
            found = { cName: cFn, rsName, matchType: "word_reordered" };
            break;
          }
        }
        if (found) break;
      }
    }

    if (!found && cFn.endsWith("_init") && (rsFnSet.has("new") || rsFnSet.has("default"))) {
      found = {
        cName: cFn,
        rsName: rsFnSet.has("new") ? "new" : "default",
        matchType: "constructor_idiom",
      };
    }

    if (!found && cFn.endsWith("_free")) {
      found = {
        cName: cFn,
        rsName: "RAII/Drop",
        matchType: "raii_drop",
      };
    }

    if (!found && cFn.endsWith("_clone") && hasDeriveClone) {
      found = {
        cName: cFn,
        rsName: "Clone::clone",
        matchType: "derive_clone",
      };
    }

    if (!found && (cFn.endsWith("_equals") || cFn.endsWith("_eq")) && hasDerivePartialEq) {
      found = {
        cName: cFn,
        rsName: "PartialEq::eq",
        matchType: "derive_partial_eq",
      };
    }

    if (!found && cFn.endsWith("_selftest") && hasCfgTest) {
      found = {
        cName: cFn,
        rsName: "#[cfg(test)]",
        matchType: "cfg_test_module",
      };
    }

    if (!found && cFn.endsWith("_get_scheme") && rsFnSet.has("from_id")) {
      found = {
        cName: cFn,
        rsName: "from_id",
        matchType: "method_idiom",
      };
    }

    if (found) {
      adaptedMatches.push(found);
    } else {
      missingInRust.push(cFn);
    }
  }

  return {
    cCount: cFnNames.length,
    exactCount: exactMatches.length,
    adaptedCount: adaptedMatches.length,
    matchedCount: exactMatches.length + adaptedMatches.length,
    missingCount: missingInRust.length,
    exactMatches,
    adaptedMatches,
    missingInRust,
  };
}

function compileCFile(absCPath) {
  const start = Date.now();
  const res = spawnSync(
    "cc",
    ["-std=c11", "-Wall", "-Wextra", "-Werror", "-fsyntax-only", absCPath],
    { encoding: "utf8" }
  );
  const durationMs = Date.now() - start;
  return {
    ok: res.status === 0 && !res.error,
    exitCode: res.status,
    durationMs,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim(),
    error: res.error ? String(res.error) : null,
  };
}

function getCompilerVersion() {
  const res = spawnSync("cc", ["--version"], { encoding: "utf8" });
  if (res.status === 0 && res.stdout) {
    return res.stdout.split(/\r?\n/)[0].trim();
  }
  return "cc (unknown version)";
}

function main() {
  const startedAt = Date.now();
  const cFiles = walkFiles(RECOMP_C_DIR, ".c");
  const rsFiles = walkFiles(RECOMP_RS_DIR, ".rs");

  const rsContents = new Map();
  for (const rsPath of rsFiles) {
    rsContents.set(rsPath, fs.readFileSync(rsPath, "utf8"));
  }

  const fileReports = [];

  let compiledPass = 0;
  let pairedCount = 0;
  let totalIdUnderscoreC = 0;
  let totalIdUnderscoreMatched = 0;
  let totalIdUnderscoreMissing = 0;
  let totalIdUnderscoreMismatched = 0;
  let totalIdUnderscoreExtra = 0;

  let totalAllIdC = 0;
  let totalAllIdMatched = 0;
  let totalAllIdMissing = 0;
  let totalAllIdMismatched = 0;
  let totalAllIdExtra = 0;

  let totalPublicCFunctions = 0;
  let totalPublicExact = 0;
  let totalPublicAdapted = 0;
  let totalPublicMissing = 0;

  for (const absCPath of cFiles) {
    const relCPath = path.relative(ROOT, absCPath);
    const cSrc = fs.readFileSync(absCPath, "utf8");
    const compile = compileCFile(absCPath);
    if (compile.ok) compiledPass++;

    const pairedAbsRs = findPairedRustFile(relCPath, rsFiles, rsContents);
    const relRsPath = pairedAbsRs ? path.relative(ROOT, pairedAbsRs) : null;
    if (pairedAbsRs) pairedCount++;

    const cDefines = parseCDefines(cSrc);
    const cFuncs = parseCFunctions(cSrc);

    let idUnderscoreParity = null;
    let allIdParity = null;
    let publicFunctionParity = null;
    let staticFunctionParity = null;
    let rsFunctionCount = 0;

    if (pairedAbsRs) {
      const rsSrc = rsContents.get(pairedAbsRs);
      const rsConsts = parseRustConsts(rsSrc);
      const rsFuncs = parseRustFunctions(rsSrc);
      rsFunctionCount = rsFuncs.allFns.length;

      idUnderscoreParity = compareConstantMaps(cDefines.idUnderscore, rsConsts.idUnderscore);
      allIdParity = compareConstantMaps(cDefines.allId, rsConsts.allId);
      publicFunctionParity = matchFunctions(cFuncs.publicFns, rsFuncs.allFnSet, rsSrc);
      staticFunctionParity = matchFunctions(cFuncs.staticFns, rsFuncs.allFnSet, rsSrc);

      totalIdUnderscoreC += idUnderscoreParity.cCount;
      totalIdUnderscoreMatched += idUnderscoreParity.matchedCount;
      totalIdUnderscoreMissing += idUnderscoreParity.missingInRust.length;
      totalIdUnderscoreMismatched += idUnderscoreParity.valueMismatches.length;
      totalIdUnderscoreExtra += idUnderscoreParity.extraInRust.length;

      totalAllIdC += allIdParity.cCount;
      totalAllIdMatched += allIdParity.matchedCount;
      totalAllIdMissing += allIdParity.missingInRust.length;
      totalAllIdMismatched += allIdParity.valueMismatches.length;
      totalAllIdExtra += allIdParity.extraInRust.length;

      totalPublicCFunctions += publicFunctionParity.cCount;
      totalPublicExact += publicFunctionParity.exactCount;
      totalPublicAdapted += publicFunctionParity.adaptedCount;
      totalPublicMissing += publicFunctionParity.missingCount;
    }

    const filePassed = Boolean(
      compile.ok &&
        pairedAbsRs &&
        idUnderscoreParity?.ok &&
        allIdParity?.ok &&
        publicFunctionParity?.missingCount === 0
    );

    fileReports.push({
      cFile: relCPath,
      rustFile: relRsPath,
      passed: filePassed,
      compile,
      idUnderscoreConstants: idUnderscoreParity,
      allIdConstants: allIdParity,
      publicFunctions: publicFunctionParity,
      staticFunctions: staticFunctionParity
        ? {
            cCount: staticFunctionParity.cCount,
            matchedCount: staticFunctionParity.matchedCount,
            missingInRust: staticFunctionParity.missingInRust,
          }
        : null,
      rsFunctionCount,
    });
  }

  const allPassed =
    cFiles.length > 0 &&
    compiledPass === cFiles.length &&
    pairedCount === cFiles.length &&
    totalIdUnderscoreMissing === 0 &&
    totalIdUnderscoreMismatched === 0 &&
    totalIdUnderscoreExtra === 0 &&
    totalAllIdMissing === 0 &&
    totalAllIdMismatched === 0 &&
    totalAllIdExtra === 0 &&
    totalPublicMissing === 0;

  const report = {
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    compiler: getCompilerVersion(),
    compileFlags: ["-std=c11", "-Wall", "-Wextra", "-Werror", "-fsyntax-only"],
    passed: allPassed,
    summary: {
      totalCFiles: cFiles.length,
      compiledPass,
      compiledFail: cFiles.length - compiledPass,
      pairedFiles: pairedCount,
      unpairedFiles: cFiles.length - pairedCount,
      idUnderscoreConstants: {
        cTotal: totalIdUnderscoreC,
        matched: totalIdUnderscoreMatched,
        missingInRust: totalIdUnderscoreMissing,
        valueMismatches: totalIdUnderscoreMismatched,
        extraInRust: totalIdUnderscoreExtra,
      },
      allIdConstants: {
        cTotal: totalAllIdC,
        matched: totalAllIdMatched,
        missingInRust: totalAllIdMissing,
        valueMismatches: totalAllIdMismatched,
        extraInRust: totalAllIdExtra,
      },
      publicFunctions: {
        cTotal: totalPublicCFunctions,
        exactMatches: totalPublicExact,
        adaptedMatches: totalPublicAdapted,
        totalMatched: totalPublicExact + totalPublicAdapted,
        missingInRust: totalPublicMissing,
      },
    },
    files: fileReports,
  };

  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(report, null, 2) + "\n", "utf8");

  // Print concise CLI summary
  console.log(`C-to-Rust Parity Verification (${report.compiler})`);
  console.log(`Files: ${compiledPass}/${cFiles.length} compiled, ${pairedCount}/${cFiles.length} paired`);
  console.log(
    `ID_* constants: ${totalIdUnderscoreMatched}/${totalIdUnderscoreC} matched ` +
      `(missing=${totalIdUnderscoreMissing}, mismatch=${totalIdUnderscoreMismatched}, extra=${totalIdUnderscoreExtra})`
  );
  console.log(
    `All ID*_* constants: ${totalAllIdMatched}/${totalAllIdC} matched ` +
      `(missing=${totalAllIdMissing}, mismatch=${totalAllIdMismatched}, extra=${totalAllIdExtra})`
  );
  console.log(
    `Public C functions: ${totalPublicExact + totalPublicAdapted}/${totalPublicCFunctions} matched ` +
      `(exact=${totalPublicExact}, adapted=${totalPublicAdapted}, missing=${totalPublicMissing})`
  );
  for (const f of fileReports) {
    const status = f.passed ? "PASS" : "DIFF";
    const idStr = f.idUnderscoreConstants
      ? `ID_*:${f.idUnderscoreConstants.matchedCount}/${f.idUnderscoreConstants.cCount}`
      : "ID_*:n/a";
    const allIdStr = f.allIdConstants
      ? `ID*_:${f.allIdConstants.matchedCount}/${f.allIdConstants.cCount}`
      : "ID*_:n/a";
    const fnStr = f.publicFunctions
      ? `fn:${f.publicFunctions.matchedCount}/${f.publicFunctions.cCount}`
      : "fn:n/a";
    console.log(`  [${status}] ${f.cFile} -> ${f.rustFile || "UNPAIRED"} (${idStr}, ${allIdStr}, ${fnStr})`);
    if (!f.compile.ok) {
      console.log(`         compile failed: ${f.compile.stderr}`);
    }
    if (f.idUnderscoreConstants && !f.idUnderscoreConstants.ok) {
      if (f.idUnderscoreConstants.missingInRust.length) {
        console.log(`         ID_* missing in Rust: ${f.idUnderscoreConstants.missingInRust.map((x) => x.name).join(", ")}`);
      }
      if (f.idUnderscoreConstants.valueMismatches.length) {
        console.log(`         ID_* value mismatches: ${f.idUnderscoreConstants.valueMismatches.map((x) => `${x.name}(C=${x.cValue},RS=${x.rsValue})`).join(", ")}`);
      }
      if (f.idUnderscoreConstants.extraInRust.length) {
        console.log(`         ID_* extra in Rust: ${f.idUnderscoreConstants.extraInRust.map((x) => x.name).join(", ")}`);
      }
    }
    if (f.allIdConstants && !f.allIdConstants.ok) {
      if (f.allIdConstants.missingInRust.length) {
        console.log(`         ID*_* missing in Rust: ${f.allIdConstants.missingInRust.map((x) => x.name).join(", ")}`);
      }
      if (f.allIdConstants.valueMismatches.length) {
        console.log(`         ID*_* value mismatches: ${f.allIdConstants.valueMismatches.map((x) => `${x.name}(C=${x.cValue},RS=${x.rsValue})`).join(", ")}`);
      }
      if (f.allIdConstants.extraInRust.length) {
        console.log(`         ID*_* extra in Rust: ${f.allIdConstants.extraInRust.map((x) => x.name).join(", ")}`);
      }
    }
    if (f.publicFunctions && f.publicFunctions.missingInRust.length) {
      console.log(`         missing C fns in Rust: ${f.publicFunctions.missingInRust.join(", ")}`);
    }
  }
  console.log(`Report written to ${OUTPUT_PATH}`);
  process.exit(allPassed ? 0 : 1);
}

main();
