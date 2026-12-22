#!/usr/bin/env node
/**
 * Verify structural equivalence between C11 decompiled skeletons under
 * recomp-c/ and their paired Rust ports under rust/crates/vibe-win/src/recomp/.
 *
 * Outputs:
 *   - /tmp/vibeos-tree-audit/ida-skeleton-equivalence.json
 *   - Clean ASCII scorecard table on stdout
 */

import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const REPO_ROOT = process.cwd();
const RECOMP_C_DIR = path.join(REPO_ROOT, "recomp-c");
const RUST_RECOMP_DIR = path.join(REPO_ROOT, "rust/crates/vibe-win/src/recomp");
const OUT_DIR = "/tmp/vibeos-tree-audit";
const OUT_JSON = path.join(OUT_DIR, "ida-skeleton-equivalence.json");

const EXPLICIT_STEM_FALLBACKS = new Map([
  ["terminal/ms_terminal_vt_buffer.c", "modern/ms_terminal_core.rs"],
  ["shell/explorer_dwm_draw.c", "dwm/ida_draw_routines.rs"],
  ["shell/uxtheme_core.c", "uxtheme_ida.rs"],
  ["thirdparty/audacity_c.c", "thirdparty/audacity.rs"],
]);

const C_CONTROL_KEYWORDS = new Set([
  "if",
  "for",
  "while",
  "switch",
  "else",
  "do",
  "sizeof",
  "return",
  "typedef",
  "struct",
  "enum",
  "union",
]);

function walkFiles(dir, ext) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full, ext));
    } else if (entry.isFile() && entry.name.endsWith(ext)) {
      results.push(full);
    }
  }
  return results.sort();
}

function toRel(absPath, base = REPO_ROOT) {
  return path.relative(base, absPath).split(path.sep).join("/");
}

function stripCommentsPreserveLines(src) {
  let out = "";
  let i = 0;
  const n = src.length;
  let inStr = false;
  let strCh = "";
  while (i < n) {
    const ch = src[i];
    const next = i + 1 < n ? src[i + 1] : "";
    if (inStr) {
      out += ch;
      if (ch === "\\" && i + 1 < n) {
        out += src[i + 1];
        i += 2;
        continue;
      }
      if (ch === strCh) inStr = false;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = true;
      strCh = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < n && !(src[i] === "*" && src[i + 1] === "/")) {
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

/**
 * Evaluate simple integer constant expressions in C or Rust to a BigInt.
 * Supports hex, decimal, octal/binary, numeric suffixes, underscores,
 * C/Rust casts, unary -/+/~, parentheses, and binary << >> | & ^ + - *.
 */
function evalIntExpr(rawExpr, envMap = null) {
  if (!rawExpr) return null;
  let expr = rawExpr
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ")
    .trim();

  if (!expr) return null;
  // Reject string or char literals or floats with decimals
  if (expr.includes('"') || expr.includes("'") || /\d\.\d/.test(expr)) {
    return null;
  }
  // Strip Rust `as <type>` casts
  expr = expr.replace(/\bas\s+(?:u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize)\b/g, "");
  // Desugar Rust wrapping_sub / wrapping_add method calls on constants
  expr = expr.replace(/([A-Za-z0-9_]+)\s*\.\s*wrapping_sub\s*\(([^()]+)\)/g, "($1 - ($2))");
  expr = expr.replace(/([A-Za-z0-9_]+)\s*\.\s*wrapping_add\s*\(([^()]+)\)/g, "($1 + ($2))");
  // Strip C type casts like ((ux_hresult_t)0x80004003u) or (uint32_t)123
  expr = expr.replace(/\(\s*(?:unsigned\s+|signed\s+)?(?:const\s+)?[A-Za-z_][A-Za-z0-9_]*\s*\*?\s*\)(?=\s*[\(\-\+\~0-9A-Za-z_])/g, "");

  // Tokenize
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // Hex / Binary / Decimal number
    if (/[0-9]/.test(ch)) {
      let j = i;
      if (ch === "0" && (expr[i + 1] === "x" || expr[i + 1] === "X")) {
        j += 2;
        while (j < expr.length && /[0-9a-fA-F_]/.test(expr[j])) j++;
      } else if (ch === "0" && (expr[i + 1] === "b" || expr[i + 1] === "B")) {
        j += 2;
        while (j < expr.length && /[01_]/.test(expr[j])) j++;
      } else {
        while (j < expr.length && /[0-9_]/.test(expr[j])) j++;
      }
      const numStr = expr.slice(i, j).replace(/_/g, "");
      // Consume optional C/Rust integer suffixes: u, ul, ull, l, ll, _u32, u32, i32, usize, etc.
      let k = j;
      if (k < expr.length && /[a-zA-Z_]/.test(expr[k])) {
        while (k < expr.length && /[a-zA-Z0-9_]/.test(expr[k])) k++;
        const suffix = expr.slice(j, k).replace(/^_/, "").toLowerCase();
        if (!/^(u|ul|ull|l|ll|lu|llu|u8|u16|u32|u64|u128|usize|i8|i16|i32|i64|i128|isize)$/.test(suffix)) {
          return null;
        }
      }
      try {
        const val = BigInt(numStr);
        tokens.push({ type: "num", value: val });
      } catch {
        return null;
      }
      i = k;
      continue;
    }
    // Identifier lookup in envMap
    if (/[A-Za-z_]/.test(ch)) {
      let j = i;
      while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j])) j++;
      const ident = expr.slice(i, j);
      if (envMap && envMap.has(ident)) {
        tokens.push({ type: "num", value: envMap.get(ident) });
        i = j;
        continue;
      }
      return null;
    }
    const two = expr.slice(i, i + 2);
    if (two === "<<" || two === ">>") {
      tokens.push({ type: "op", value: two });
      i += 2;
      continue;
    }
    if ("()+-*|&^~".includes(ch)) {
      tokens.push({ type: ch === "(" || ch === ")" ? ch : "op", value: ch });
      i++;
      continue;
    }
    return null;
  }

  if (tokens.length === 0) return null;

  let pos = 0;
  function peek() {
    return tokens[pos] || null;
  }
  function next() {
    return tokens[pos++] || null;
  }

  function parseOr() {
    let left = parseXor();
    if (left === null) return null;
    while (peek()?.type === "op" && peek().value === "|") {
      next();
      const right = parseXor();
      if (right === null) return null;
      left = left | right;
    }
    return left;
  }
  function parseXor() {
    let left = parseAnd();
    if (left === null) return null;
    while (peek()?.type === "op" && peek().value === "^") {
      next();
      const right = parseAnd();
      if (right === null) return null;
      left = left ^ right;
    }
    return left;
  }
  function parseAnd() {
    let left = parseShift();
    if (left === null) return null;
    while (peek()?.type === "op" && peek().value === "&") {
      next();
      const right = parseShift();
      if (right === null) return null;
      left = left & right;
    }
    return left;
  }
  function parseShift() {
    let left = parseAdd();
    if (left === null) return null;
    while (peek()?.type === "op" && (peek().value === "<<" || peek().value === ">>")) {
      const op = next().value;
      const right = parseAdd();
      if (right === null || right < 0n || right > 64n) return null;
      left = op === "<<" ? left << right : left >> right;
    }
    return left;
  }
  function parseAdd() {
    let left = parseMul();
    if (left === null) return null;
    while (peek()?.type === "op" && (peek().value === "+" || peek().value === "-")) {
      const op = next().value;
      const right = parseMul();
      if (right === null) return null;
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }
  function parseMul() {
    let left = parseUnary();
    if (left === null) return null;
    while (peek()?.type === "op" && peek().value === "*") {
      next();
      const right = parseUnary();
      if (right === null) return null;
      left = left * right;
    }
    return left;
  }
  function parseUnary() {
    const t = peek();
    if (!t) return null;
    if (t.type === "op" && (t.value === "-" || t.value === "+" || t.value === "~")) {
      next();
      const v = parseUnary();
      if (v === null) return null;
      if (t.value === "-") return -v;
      if (t.value === "+") return v;
      return ~v;
    }
    return parsePrimary();
  }
  function parsePrimary() {
    const t = peek();
    if (!t) return null;
    if (t.type === "num") {
      next();
      return t.value;
    }
    if (t.type === "(") {
      next();
      const v = parseOr();
      if (v === null || peek()?.type !== ")") return null;
      next();
      return v;
    }
    return null;
  }

  const val = parseOr();
  if (val === null || pos !== tokens.length) return null;
  return val;
}

function valuesEqual(cVal, rVal) {
  if (cVal === rVal) return true;
  // Compare as 32-bit two's complement (handles HRESULT 0x80004003u vs i32 negative)
  const mask32 = 0xffffffffn;
  if ((cVal & mask32) === (rVal & mask32)) return true;
  return false;
}

function formatVal(v) {
  if (v < 0n) return v.toString(10);
  if (v >= 0x10000n) return "0x" + v.toString(16).toUpperCase();
  return v.toString(10);
}

function normalizeIdent(name) {
  return name.replace(/_t$/i, "").replace(/_/g, "").toLowerCase();
}

function extractPortRefs(src) {
  const refs = [];
  const seen = new Set();
  for (const line of src.split("\n")) {
    const idx = line.indexOf("PORT-REF:");
    if (idx === -1) continue;
    const tag = line
      .slice(idx + "PORT-REF:".length)
      .replace(/\*\/\s*$/, "")
      .trim();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      refs.push(tag);
    }
  }
  return refs;
}

function extractCArtifacts(src) {
  const portRefs = extractPortRefs(src);

  // 1. Numeric #define constants
  const constants = [];
  const env = new Map();
  const seenConst = new Set();
  for (const line of src.split("\n")) {
    const m = line.match(/^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)(?![\(])\s+(.+?)\s*$/);
    if (!m) continue;
    const name = m[1];
    const rhs = m[2];
    const val = evalIntExpr(rhs, env);
    if (val === null) continue;
    env.set(name, val);
    if (!seenConst.has(name)) {
      seenConst.add(name);
      constants.push({ name, value: val, raw: rhs.trim() });
    }
  }

  const clean = stripCommentsPreserveLines(src);
  const noPreproc = clean.replace(/^\s*#.*$/gm, "");

  // 2. typedef struct ... <StructName>;
  const structs = [];
  const seenStruct = new Set();
  const tdStructRe = /\btypedef\s+struct\b(?:\s+[A-Za-z_][A-Za-z0-9_]*)?\s*\{/g;
  let m;
  while ((m = tdStructRe.exec(noPreproc)) !== null) {
    let idx = m.index + m[0].length - 1;
    let depth = 0;
    for (; idx < noPreproc.length; idx++) {
      if (noPreproc[idx] === "{") depth++;
      else if (noPreproc[idx] === "}") {
        depth--;
        if (depth === 0) {
          idx++;
          break;
        }
      }
    }
    const tail = noPreproc.slice(idx, idx + 120);
    const nameMatch = tail.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*;/);
    if (nameMatch && !seenStruct.has(nameMatch[1])) {
      seenStruct.add(nameMatch[1]);
      structs.push(nameMatch[1]);
    }
  }

  // 3. Top-level C function definitions (brace depth 0)
  const funcs = [];
  const seenFunc = new Set();
  let depth = 0;
  let stmtStart = 0;
  for (let i = 0; i < noPreproc.length; i++) {
    const ch = noPreproc[i];
    if (ch === "{") {
      if (depth === 0) {
        const header = noPreproc.slice(stmtStart, i).trim();
        // Exclude typedefs, struct/enum/union definitions, and array initializers (= {)
        if (
          header.length > 0 &&
          !header.includes("=") &&
          !/\b(typedef|struct|enum|union)\b/.test(header.replace(/\([^)]*\)/g, ""))
        ) {
          // Match function name right before the last (...)
          const fnMatch = header.match(/([A-Za-z_][A-Za-z0-9_]*)\s*\([^()]*\)\s*$/);
          if (fnMatch && !C_CONTROL_KEYWORDS.has(fnMatch[1])) {
            const fnName = fnMatch[1];
            if (!seenFunc.has(fnName)) {
              seenFunc.add(fnName);
              funcs.push(fnName);
            }
          }
        }
      }
      depth++;
    } else if (ch === "}") {
      depth = Math.max(0, depth - 1);
      if (depth === 0) stmtStart = i + 1;
    } else if (ch === ";" && depth === 0) {
      stmtStart = i + 1;
    }
  }

  return { constants, structs, funcs, portRefs };
}

function extractRustArtifacts(src) {
  const portRefs = extractPortRefs(src);
  const clean = stripCommentsPreserveLines(src);

  // 1. Numeric const declarations
  const constsByName = new Map();
  const env = new Map();
  const constRe = /^\s*(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*:\s*([^=]+?)\s*=\s*([^;]+);/gm;
  let m;
  while ((m = constRe.exec(clean)) !== null) {
    const name = m[1];
    const rhs = m[3].trim();
    const val = evalIntExpr(rhs, env);
    if (val !== null) {
      env.set(name, val);
      constsByName.set(name, { name, value: val, raw: rhs });
    }
  }

  // 2. Struct names
  const structs = [];
  const structRe = /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_][A-Za-z0-9_]*)/gm;
  while ((m = structRe.exec(clean)) !== null) {
    structs.push(m[1]);
  }

  // 3. Functions and impl Type::method pairs
  const freeAndMethodFns = new Set();
  const qualifiedMethods = new Set();

  // Track current impl type by brace depth
  let depth = 0;
  let currentImpl = null;
  let implStartDepth = -1;
  const lines = clean.split("\n");
  for (const line of lines) {
    const implMatch = line.match(/^\s*impl(?:<[^>]*>)?\s+(?:[A-Za-z0-9_:<>]+\s+for\s+)?([A-Za-z_][A-Za-z0-9_]*)/);
    if (implMatch && depth === 0) {
      currentImpl = implMatch[1];
      implStartDepth = depth;
    }
    const fnMatch = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const\s+)?(?:unsafe\s+)?(?:extern\s+"[^"]+"\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\b/);
    if (fnMatch) {
      const fnName = fnMatch[1];
      freeAndMethodFns.add(fnName);
      if (currentImpl) {
        qualifiedMethods.add(`${currentImpl}_${fnName}`);
      }
    }
    for (const ch of line) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth = Math.max(0, depth - 1);
        if (currentImpl && depth <= implStartDepth) {
          currentImpl = null;
          implStartDepth = -1;
        }
      }
    }
  }

  return {
    constsByName,
    structs,
    fns: Array.from(freeAndMethodFns),
    qualifiedMethods: Array.from(qualifiedMethods),
    portRefs,
  };
}

function buildRustIndex(rustFiles) {
  const index = [];
  for (const absPath of rustFiles) {
    const relFromRecomp = toRel(absPath, RUST_RECOMP_DIR);
    const relFromRepo = toRel(absPath, REPO_ROOT);
    const src = fs.readFileSync(absPath, "utf8");
    index.push({ absPath, relFromRecomp, relFromRepo, src });
  }
  return index;
}

function findPairedRust(cAbsPath, rustIndex) {
  const cRelFromRepo = toRel(cAbsPath, REPO_ROOT);
  const cRelFromRecompC = toRel(cAbsPath, RECOMP_C_DIR);
  const stem = path.basename(cAbsPath, ".c");

  // 1. Explicit mention of `recomp-c/...` in Rust file comments
  const explicitMatches = rustIndex.filter((r) => r.src.includes(cRelFromRepo));
  if (explicitMatches.length === 1) {
    return { entry: explicitMatches[0], matchRule: "explicit-doc-ref" };
  }
  if (explicitMatches.length > 1) {
    const exactStem = explicitMatches.find((r) => path.basename(r.absPath, ".rs") === stem);
    return { entry: exactStem || explicitMatches[0], matchRule: "explicit-doc-ref" };
  }

  // 2. Explicit known mapping
  const mapped = EXPLICIT_STEM_FALLBACKS.get(cRelFromRecompC);
  if (mapped) {
    const found = rustIndex.find((r) => r.relFromRecomp === mapped);
    if (found) return { entry: found, matchRule: "known-mapping" };
  }

  // 3. Directory convention mappings
  if (cRelFromRecompC.startsWith("core/")) {
    const expected = `core_c_ports/${stem}.rs`;
    const found = rustIndex.find((r) => r.relFromRecomp === expected);
    if (found) return { entry: found, matchRule: "core-c-ports" };
  }
  if (cRelFromRecompC.startsWith("uwp/")) {
    const expected = `modern/${stem}.rs`;
    const found = rustIndex.find((r) => r.relFromRecomp === expected);
    if (found) return { entry: found, matchRule: "modern-uwp" };
  }

  // 4. Exact basename stem match anywhere under rust/crates/vibe-win/src/recomp/
  const stemMatch = rustIndex.find((r) => path.basename(r.absPath, ".rs") === stem);
  if (stemMatch) return { entry: stemMatch, matchRule: "stem-match" };

  return { entry: null, matchRule: "unpaired" };
}

function compareConstant(cConst, rustConstsByName, rustConstsBySuffix) {
  // Exact name match
  if (rustConstsByName.has(cConst.name)) {
    const r = rustConstsByName.get(cConst.name);
    if (valuesEqual(cConst.value, r.value)) {
      return { status: "matched", rustName: r.name };
    }
    return {
      status: "mismatch",
      rustName: r.name,
      cValue: formatVal(cConst.value),
      rustValue: formatVal(r.value),
    };
  }

  // Try stripping 1 or 2 leading namespace segments (e.g. UX_S_OK -> S_OK, MS_TERM_ATTR_BOLD -> ATTR_BOLD)
  const parts = cConst.name.split("_");
  for (let strip = 1; strip <= Math.min(2, parts.length - 1); strip++) {
    const stripped = parts.slice(strip).join("_");
    if (stripped.length < 3) continue;
    if (rustConstsByName.has(stripped)) {
      const r = rustConstsByName.get(stripped);
      if (valuesEqual(cConst.value, r.value)) {
        return { status: "matched", rustName: r.name };
      }
      return {
        status: "mismatch",
        rustName: r.name,
        cValue: formatVal(cConst.value),
        rustValue: formatVal(r.value),
      };
    }
  }

  // Reverse: Rust constant has an added prefix (rare)
  if (rustConstsBySuffix.has(cConst.name)) {
    const candidates = rustConstsBySuffix.get(cConst.name);
    const exactVal = candidates.find((r) => valuesEqual(cConst.value, r.value));
    if (exactVal) return { status: "matched", rustName: exactVal.name };
  }

  return { status: "missing" };
}

function compareStructs(cStructs, rustStructs) {
  const rustNormMap = new Map();
  for (const rs of rustStructs) {
    rustNormMap.set(normalizeIdent(rs), rs);
  }

  const matched = [];
  const missing = [];
  const prefixes = ["uwp", "ux", "msterm", "calc", "cmd", "np", "paint", "reg", "tm", "cc", "cd", "draw"];

  for (const cs of cStructs) {
    const cNorm = normalizeIdent(cs);
    if (rustNormMap.has(cNorm)) {
      matched.push({ c: cs, rust: rustNormMap.get(cNorm) });
      continue;
    }

    let found = null;
    for (const p of prefixes) {
      if (cNorm.startsWith(p) && cNorm.length > p.length + 2) {
        const tail = cNorm.slice(p.length);
        if (rustNormMap.has(tail)) {
          found = rustNormMap.get(tail);
          break;
        }
      }
    }

    if (!found) {
      // Check if rust struct name is a clean suffix of cNorm (e.g. UwpClockFocusState -> FocusState)
      for (const [rNorm, rOrig] of rustNormMap.entries()) {
        if (rNorm.length >= 4 && cNorm.endsWith(rNorm)) {
          found = rOrig;
          break;
        }
      }
    }

    if (found) matched.push({ c: cs, rust: found });
    else missing.push(cs);
  }

  return { matched, missing };
}

function compareFuncs(cFuncs, rustFns, rustQualifiedMethods) {
  const rustNormSet = new Map();
  for (const rf of rustFns) {
    rustNormSet.set(normalizeIdent(rf), rf);
  }
  const qualNormSet = new Map();
  for (const qf of rustQualifiedMethods) {
    qualNormSet.set(normalizeIdent(qf), qf);
  }

  const matched = [];
  const missing = [];

  for (const cf of cFuncs) {
    const cNorm = normalizeIdent(cf);
    if (rustNormSet.has(cNorm)) {
      matched.push({ c: cf, rust: rustNormSet.get(cNorm) });
      continue;
    }
    if (qualNormSet.has(cNorm)) {
      matched.push({ c: cf, rust: qualNormSet.get(cNorm) });
      continue;
    }

    // Try stripping 1..3 '_'-delimited prefix segments (e.g. uwp_clock_add_timer -> add_timer)
    const parts = cf.split("_");
    let found = null;
    for (let strip = 1; strip <= Math.min(3, parts.length - 1); strip++) {
      const sub = parts.slice(strip).join("_");
      const subNorm = normalizeIdent(sub);
      if (subNorm.length < 3) continue;
      if (rustNormSet.has(subNorm)) {
        found = rustNormSet.get(subNorm);
        break;
      }
      if (qualNormSet.has(subNorm)) {
        found = qualNormSet.get(subNorm);
        break;
      }
      // Common boolean prefix normalization: surface_valid -> is_valid
      if (rustNormSet.has("is" + subNorm)) {
        found = rustNormSet.get("is" + subNorm);
        break;
      }
    }

    if (found) matched.push({ c: cf, rust: found });
    else missing.push(cf);
  }

  return { matched, missing };
}

async function checkC11Syntax(cAbsPath) {
  try {
    await execFileAsync(
      "cc",
      ["-std=c11", "-Wall", "-Wextra", "-Werror", "-fsyntax-only", cAbsPath],
      { maxBuffer: 2 * 1024 * 1024 }
    );
    return { pass: true, diagnostics: "" };
  } catch (err) {
    const diag = [err.stdout, err.stderr].filter(Boolean).join("\n").trim();
    return { pass: false, diagnostics: diag || String(err.message) };
  }
}

function pct(matched, total) {
  if (total === 0) return null;
  return Math.round((matched / total) * 1000) / 10;
}

function fmtPct(val, matched, total) {
  if (total === 0) return "n/a (0/0)";
  return `${val.toFixed(1)}% (${matched}/${total})`;
}

function padRight(str, width) {
  if (str.length >= width) return str;
  return str + " ".repeat(width - str.length);
}

async function main() {
  const t0 = Date.now();
  const cFiles = walkFiles(RECOMP_C_DIR, ".c");
  const rustFiles = walkFiles(RUST_RECOMP_DIR, ".rs");
  const rustIndex = buildRustIndex(rustFiles);

  // Run all cc syntax checks concurrently
  const ccResults = await Promise.all(cFiles.map((f) => checkC11Syntax(f)));

  const entries = [];
  let sumConstMatched = 0;
  let sumConstTotal = 0;
  let sumStructMatched = 0;
  let sumStructTotal = 0;
  let sumFuncMatched = 0;
  let sumFuncTotal = 0;
  let totalValueMismatches = 0;
  let ccPassCount = 0;
  let pairedCount = 0;

  for (let i = 0; i < cFiles.length; i++) {
    const cAbsPath = cFiles[i];
    const cRelPath = toRel(cAbsPath, REPO_ROOT);
    const cSrc = fs.readFileSync(cAbsPath, "utf8");
    const cArt = extractCArtifacts(cSrc);
    const cc = ccResults[i];
    if (cc.pass) ccPassCount++;

    const { entry: rustEntry, matchRule } = findPairedRust(cAbsPath, rustIndex);

    let constantsMatched = 0;
    let structsMatched = 0;
    let funcsMatched = 0;
    let portRefsMatched = 0;
    const valueMismatches = [];
    let missingConstants = [];
    let missingStructs = [];
    let missingFuncs = [];

    if (rustEntry) {
      pairedCount++;
      const rArt = extractRustArtifacts(rustEntry.src);

      const rustConstsBySuffix = new Map();
      for (const r of rArt.constsByName.values()) {
        const parts = r.name.split("_");
        for (let strip = 1; strip <= Math.min(2, parts.length - 1); strip++) {
          const suffix = parts.slice(strip).join("_");
          if (!rustConstsBySuffix.has(suffix)) rustConstsBySuffix.set(suffix, []);
          rustConstsBySuffix.get(suffix).push(r);
        }
      }

      for (const cConst of cArt.constants) {
        const res = compareConstant(cConst, rArt.constsByName, rustConstsBySuffix);
        if (res.status === "matched") {
          constantsMatched++;
        } else if (res.status === "mismatch") {
          valueMismatches.push({
            cName: cConst.name,
            rustName: res.rustName,
            cValue: res.cValue,
            rustValue: res.rustValue,
          });
        } else {
          missingConstants.push(cConst.name);
        }
      }

      const structCmp = compareStructs(cArt.structs, rArt.structs);
      structsMatched = structCmp.matched.length;
      missingStructs = structCmp.missing;

      const funcCmp = compareFuncs(cArt.funcs, rArt.fns, rArt.qualifiedMethods);
      funcsMatched = funcCmp.matched.length;
      missingFuncs = funcCmp.missing;

      const rPortSet = new Set(rArt.portRefs);
      for (const tag of cArt.portRefs) {
        if (rPortSet.has(tag) || rustEntry.src.includes(tag)) {
          portRefsMatched++;
        }
      }
    } else {
      missingConstants = cArt.constants.map((c) => c.name);
      missingStructs = [...cArt.structs];
      missingFuncs = [...cArt.funcs];
    }

    const constantsTotal = cArt.constants.length;
    const structsTotal = cArt.structs.length;
    const funcsTotal = cArt.funcs.length;
    const totalItems = constantsTotal + structsTotal + funcsTotal;
    const matchedItems = constantsMatched + structsMatched + funcsMatched;

    sumConstMatched += constantsMatched;
    sumConstTotal += constantsTotal;
    sumStructMatched += structsMatched;
    sumStructTotal += structsTotal;
    sumFuncMatched += funcsMatched;
    sumFuncTotal += funcsTotal;
    totalValueMismatches += valueMismatches.length;

    entries.push({
      cFile: cRelPath,
      rustFile: rustEntry ? rustEntry.relFromRepo : null,
      rustShort: rustEntry ? rustEntry.relFromRecomp : "(MISSING)",
      matchRule,
      c11Compile: cc,
      constants: {
        matched: constantsMatched,
        total: constantsTotal,
        pct: pct(constantsMatched, constantsTotal),
        valueMismatches,
        missingSample: missingConstants.slice(0, 15),
      },
      structs: {
        matched: structsMatched,
        total: structsTotal,
        pct: pct(structsMatched, structsTotal),
        missing: missingStructs,
      },
      functions: {
        matched: funcsMatched,
        total: funcsTotal,
        pct: pct(funcsMatched, funcsTotal),
        missingSample: missingFuncs.slice(0, 15),
      },
      portRefs: {
        matched: portRefsMatched,
        total: cArt.portRefs.length,
        tags: cArt.portRefs,
      },
      overallEquivalencePct: pct(matchedItems, totalItems),
    });
  }

  const totalMatchedAll = sumConstMatched + sumStructMatched + sumFuncMatched;
  const totalItemsAll = sumConstTotal + sumStructTotal + sumFuncTotal;
  const elapsedMs = Date.now() - t0;

  const report = {
    generatedAt: new Date().toISOString(),
    elapsedMs,
    summary: {
      cSkeletonCount: cFiles.length,
      pairedRustCount: pairedCount,
      unpairedCount: cFiles.length - pairedCount,
      c11CompilePassCount: ccPassCount,
      c11CompileFailCount: cFiles.length - ccPassCount,
      constants: {
        matched: sumConstMatched,
        total: sumConstTotal,
        pct: pct(sumConstMatched, sumConstTotal),
      },
      structs: {
        matched: sumStructMatched,
        total: sumStructTotal,
        pct: pct(sumStructMatched, sumStructTotal),
      },
      functions: {
        matched: sumFuncMatched,
        total: sumFuncTotal,
        pct: pct(sumFuncMatched, sumFuncTotal),
      },
      valueMismatchCount: totalValueMismatches,
      overallEquivalencePct: pct(totalMatchedAll, totalItemsAll),
    },
    entries,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_JSON, JSON.stringify(report, null, 2) + "\n", "utf8");

  // Print clean ASCII scorecard table
  const headers = [
    "C Skeleton",
    "Rust Port",
    "C11",
    "Constants",
    "Structs",
    "Functions",
    "ValErr",
    "Overall",
  ];
  const rows = entries.map((e) => [
    e.cFile.replace(/^recomp-c\//, ""),
    e.rustShort,
    e.c11Compile.pass ? "PASS" : "FAIL",
    fmtPct(e.constants.pct, e.constants.matched, e.constants.total),
    fmtPct(e.structs.pct, e.structs.matched, e.structs.total),
    fmtPct(e.functions.pct, e.functions.matched, e.functions.total),
    String(e.constants.valueMismatches.length),
    e.overallEquivalencePct === null ? "n/a" : `${e.overallEquivalencePct.toFixed(1)}%`,
  ]);

  const widths = headers.map((h, idx) =>
    Math.max(h.length, ...rows.map((r) => r[idx].length))
  );

  const sep = widths.map((w) => "-".repeat(w)).join("-+-");
  const fmtRow = (r) => r.map((cell, idx) => padRight(cell, widths[idx])).join(" | ");

  console.log("IDA C11 Skeleton <-> Rust Port Structural Equivalence Scorecard");
  console.log("=".repeat(sep.length));
  console.log(fmtRow(headers));
  console.log(sep);
  for (const r of rows) {
    console.log(fmtRow(r));
  }
  console.log(sep);
  console.log(
    `Totals: ${cFiles.length} C skeletons | ${pairedCount}/${cFiles.length} paired | ` +
      `C11: ${ccPassCount}/${cFiles.length} PASS | ` +
      `Consts: ${fmtPct(report.summary.constants.pct, sumConstMatched, sumConstTotal)} | ` +
      `Structs: ${fmtPct(report.summary.structs.pct, sumStructMatched, sumStructTotal)} | ` +
      `Funcs: ${fmtPct(report.summary.functions.pct, sumFuncMatched, sumFuncTotal)} | ` +
      `ValErr: ${totalValueMismatches} | ` +
      `Overall: ${report.summary.overallEquivalencePct.toFixed(1)}% (${elapsedMs} ms)`
  );
  console.log(`JSON report written to: ${OUT_JSON}`);

  if (totalValueMismatches > 0) {
    console.log("\nExact constant value mismatches:");
    for (const e of entries) {
      for (const mm of e.constants.valueMismatches) {
        console.log(
          `  ${e.cFile} -> ${e.rustShort}: ${mm.cName} (C=${mm.cValue}) != ${mm.rustName} (Rust=${mm.rustValue})`
        );
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
