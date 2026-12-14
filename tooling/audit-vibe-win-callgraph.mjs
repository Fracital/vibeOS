#!/usr/bin/env node
// Walks rust/crates/vibe-win/src/ to map module wiring, RecompAppId -> source_pe ->
// RecompDialogSpec -> RecompControlSpec -> WndProc/DlgProc callgraph edges, orphan
// .rs files, and competing or half-baked app implementations.
// Outputs JSON to /tmp/vibeos-tree-audit/callgraph-rust.json.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const t0 = performance.now();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');
const VIBE_WIN_SRC = path.join(REPO_ROOT, 'rust', 'crates', 'vibe-win', 'src');
const OUT_DIR = '/tmp/vibeos-tree-audit';
const OUT_FILE = path.join(OUT_DIR, 'callgraph-rust.json');

function toRel(absPath) {
  return path.relative(VIBE_WIN_SRC, absPath).split(path.sep).join('/');
}

function walkRsFiles(dir, out = []) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkRsFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith('.rs')) {
      out.push(full);
    }
  }
  return out;
}

// Strip comments and string literals (preserving newlines) so regexes do not match
// commented-out mod declarations or strings.
function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }

    // Block comment (supports Rust nesting)
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (src[i] === '/' && src[i + 1] === '*') {
          depth++;
          i += 2;
        } else if (src[i] === '*' && src[i + 1] === '/') {
          depth--;
          i += 2;
        } else {
          if (src[i] === '\n') out += '\n';
          i++;
        }
      }
      out += ' ';
      continue;
    }

    // Raw string literal r#"..."# or br#"..."#
    if ((ch === 'r' || (ch === 'b' && next === 'r')) && (src[i + 1] === '"' || src[i + 1] === '#' || (ch === 'b' && (src[i + 2] === '"' || src[i + 2] === '#')))) {
      let j = ch === 'b' ? i + 2 : i + 1;
      let hashes = 0;
      while (j < n && src[j] === '#') {
        hashes++;
        j++;
      }
      if (j < n && src[j] === '"') {
        j++;
        out += '""';
        while (j < n) {
          if (src[j] === '"') {
            let k = j + 1;
            let h = 0;
            while (k < n && src[k] === '#' && h < hashes) {
              h++;
              k++;
            }
            if (h === hashes) {
              j = k;
              break;
            }
          }
          if (src[j] === '\n') out += '\n';
          j++;
        }
        i = j;
        continue;
      }
    }

    // Regular string literal
    if (ch === '"') {
      out += '""';
      i++;
      while (i < n) {
        if (src[i] === '\\') {
          i += 2;
          continue;
        }
        if (src[i] === '\n') out += '\n';
        if (src[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

// Parse external `mod foo;` declarations (with optional #[path = "..."] attribute).
function parseExternalModDecls(rawSrc) {
  const results = [];
  // Keep string contents only for #[path = "..."] by scanning line-by-line on
  // comment-stripped source or matching #[path] before mod.
  const stripped = stripCommentsAndStrings(rawSrc);
  // Also extract #[path = "..."] lines from raw source by line number.
  const rawLines = rawSrc.split('\n');
  const pathAttrByLine = new Map();
  for (let idx = 0; idx < rawLines.length; idx++) {
    const m = rawLines[idx].match(/#\[\s*path\s*=\s*"([^"]+)"\s*\]/);
    if (m) pathAttrByLine.set(idx + 1, m[1]);
  }

  const lines = stripped.split('\n');
  let braceDepth = 0;
  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const lineNo = idx + 1;

    // Only match top-level or inline-mod external declarations (`mod name;`).
    const m = line.match(/^\s*(pub(?:\s*\([^)]*\))?\s+)?mod\s+([A-Za-z_][A-Za-z0-9_]*)\s*;/);
    if (m) {
      const visibility = m[1] ? m[1].trim() : 'private';
      const name = m[2];
      // Check preceding 1-3 lines for #[path = "..."]
      let customPath = null;
      for (let back = 0; back <= 3; back++) {
        if (pathAttrByLine.has(lineNo - back)) {
          customPath = pathAttrByLine.get(lineNo - back);
          break;
        }
      }
      results.push({ name, visibility, line: lineNo, customPath, braceDepth });
    }

    for (let c = 0; c < line.length; c++) {
      if (line[c] === '{') braceDepth++;
      else if (line[c] === '}') braceDepth = Math.max(0, braceDepth - 1);
    }
  }
  return results;
}

function resolveModFile(parentFile, modName, customPath) {
  const parentDir = path.dirname(parentFile);
  const parentBase = path.basename(parentFile);
  const isModRoot = parentBase === 'lib.rs' || parentBase === 'mod.rs' || parentBase === 'main.rs';

  if (customPath) {
    const candidate = path.resolve(parentDir, customPath);
    if (fs.existsSync(candidate)) return candidate;
    return null;
  }

  const searchBase = isModRoot
    ? parentDir
    : path.join(parentDir, parentBase.replace(/\.rs$/, ''));

  const directRs = path.join(searchBase, `${modName}.rs`);
  if (fs.existsSync(directRs)) return directRs;

  const dirModRs = path.join(searchBase, modName, 'mod.rs');
  if (fs.existsSync(dirModRs)) return dirModRs;

  return null;
}

// Extract balanced brace block starting at the first '{' at or after startIdx.
function extractBraceBlock(src, startIdx) {
  const openIdx = src.indexOf('{', startIdx);
  if (openIdx === -1) return null;
  let depth = 0;
  let inStr = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i++;
      }
      continue;
    }
    if (inStr) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i++;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { start: openIdx, end: i, body: src.slice(openIdx + 1, i) };
      }
    }
  }
  return null;
}

// Parse Rust `use crate::recomp::...;` statements into symbol -> module path map.
function parseRecompUseMap(src) {
  const map = new Map();
  const useRe = /use\s+crate::recomp::([^;]+);/gs;
  let m;
  while ((m = useRe.exec(src)) !== null) {
    const expr = m[1].replace(/\s+/g, ' ').trim();
    expandUseTree('recomp', expr, map);
  }
  return map;
}

function expandUseTree(prefix, expr, map) {
  const trimmed = expr.trim().replace(/,$/, '').trim();
  if (!trimmed) return;
  const braceIdx = trimmed.indexOf('{');
  if (braceIdx === -1) {
    const asParts = trimmed.split(/\s+as\s+/);
    const fullPath = `${prefix}::${asParts[0].trim()}`;
    const localName = (asParts[1] || asParts[0].split('::').pop()).trim();
    if (localName !== 'self' && localName !== '*') {
      map.set(localName, fullPath);
    }
    return;
  }
  const head = trimmed.slice(0, braceIdx).replace(/::\s*$/, '').trim();
  const nextPrefix = head ? `${prefix}::${head}` : prefix;
  const closeIdx = trimmed.lastIndexOf('}');
  const inner = trimmed.slice(braceIdx + 1, closeIdx);
  // Split top-level commas respecting nested braces.
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur);
  for (const part of parts) {
    expandUseTree(nextPrefix, part, map);
  }
}

function resolveRustSymbolToFile(fullRustPath) {
  // e.g. recomp::calc::win2k_xp::Win2kXpCalcRecomp -> recomp/calc/win2k_xp.rs
  const segs = fullRustPath.split('::');
  // Drop the final symbol name and walk up if needed.
  for (let len = segs.length - 1; len >= 1; len--) {
    const relDir = segs.slice(0, len).join(path.sep);
    const asFile = path.join(VIBE_WIN_SRC, `${relDir}.rs`);
    if (fs.existsSync(asFile)) return toRel(asFile);
    const asMod = path.join(VIBE_WIN_SRC, relDir, 'mod.rs');
    if (fs.existsSync(asMod)) return toRel(asMod);
  }
  return null;
}

function parseAppLauncher(launcherPath) {
  const src = fs.readFileSync(launcherPath, 'utf8');
  const useMap = parseRecompUseMap(src);

  // 1. RecompAppId enum variants
  const appIdIdx = src.indexOf('pub enum RecompAppId');
  const appIdBlock = appIdIdx !== -1 ? extractBraceBlock(src, appIdIdx) : null;
  const appIds = [];
  if (appIdBlock) {
    const clean = stripCommentsAndStrings(appIdBlock.body);
    for (const line of clean.split('\n')) {
      const m = line.match(/^\s*([A-Z][A-Za-z0-9_]*)\s*,?\s*$/);
      if (m) appIds.push(m[1]);
    }
  }

  // 2. ALL_RECOMP_APP_IDS coverage
  const allIdsMatch = src.match(/pub const ALL_RECOMP_APP_IDS[^=]*=\s*&\[([\s\S]*?)\];/);
  const listedInAll = new Set();
  if (allIdsMatch) {
    const re = /RecompAppId::([A-Z][A-Za-z0-9_]*)/g;
    let m;
    while ((m = re.exec(allIdsMatch[1])) !== null) {
      listedInAll.add(m[1]);
    }
  }

  // 3. RecompAppInner enum variants -> wrapped Rust type -> file
  const innerIdx = src.indexOf('enum RecompAppInner');
  const innerBlock = innerIdx !== -1 ? extractBraceBlock(src, innerIdx) : null;
  const innerVariants = new Map();
  if (innerBlock) {
    const clean = stripCommentsAndStrings(innerBlock.body);
    const varRe = /([A-Z][A-Za-z0-9_]*)\s*\(\s*Box<\s*([^>]+(?:<[^>]+>)?)\s*>\s*\)/g;
    let m;
    while ((m = varRe.exec(clean)) !== null) {
      const variant = m[1];
      const rawType = m[2].trim();
      const consoleMatch = rawType.match(/^ConsoleShellState<\s*([A-Za-z0-9_:]+)\s*>$/);
      const typeName = consoleMatch ? consoleMatch[1] : rawType;
      const rustPath = useMap.get(typeName) || null;
      const backingFile = rustPath ? resolveRustSymbolToFile(rustPath) : null;
      innerVariants.set(variant, {
        variant,
        type_name: typeName,
        wrapped_in_console_shell: Boolean(consoleMatch),
        rust_path: rustPath,
        backing_file: backingFile,
      });
    }
  }

  // 4. source_pe(&self) mapping: RecompAppInner variant -> PE filename
  const sourcePeMap = new Map();
  const sourcePeIdx = src.indexOf('pub fn source_pe(');
  const sourcePeBlock = sourcePeIdx !== -1 ? extractBraceBlock(src, sourcePeIdx) : null;
  if (sourcePeBlock) {
    const body = sourcePeBlock.body;
    // Match arms like: RecompAppInner::A(_) | RecompAppInner::B(_) => "foo.exe",
    const armRe = /((?:RecompAppInner::[A-Za-z0-9_]+\([^)]*\)\s*\|?\s*)+)=>\s*\{?\s*"([^"]+)"/g;
    let m;
    while ((m = armRe.exec(body)) !== null) {
      const lhs = m[1];
      const pe = m[2];
      const vRe = /RecompAppInner::([A-Za-z0-9_]+)/g;
      let vm;
      while ((vm = vRe.exec(lhs)) !== null) {
        sourcePeMap.set(vm[1], pe);
      }
    }
  }

  // 5. open(app, edition_id) mapping: RecompAppId -> RecompAppInner variants
  const appToInner = new Map();
  const openIdx = src.indexOf('pub fn open(');
  const openBlock = openIdx !== -1 ? extractBraceBlock(src, openIdx) : null;
  if (openBlock) {
    const body = openBlock.body;
    const matchIdx = body.indexOf('match app');
    const matchBlock = matchIdx !== -1 ? extractBraceBlock(body, matchIdx) : null;
    if (matchBlock) {
      const mBody = matchBlock.body;
      const idMatches = [...mBody.matchAll(/RecompAppId::([A-Z][A-Za-z0-9_]*)\s*=>/g)];
      for (let i = 0; i < idMatches.length; i++) {
        const appId = idMatches[i][1];
        const start = idMatches[i].index + idMatches[i][0].length;
        const end = i + 1 < idMatches.length ? idMatches[i + 1].index : mBody.length;
        const armText = mBody.slice(start, end);
        const variants = [];
        const seen = new Set();
        const vRe = /RecompAppInner::([A-Z][A-Za-z0-9_]*)\s*\(/g;
        let vm;
        while ((vm = vRe.exec(armText)) !== null) {
          if (!seen.has(vm[1])) {
            seen.add(vm[1]);
            variants.push(vm[1]);
          }
        }
        appToInner.set(appId, variants);
      }
    }
  }

  return { appIds, listedInAll, innerVariants, sourcePeMap, appToInner };
}

// Parse a single Rust file for RecompDialogSpec, RecompControlSpec, RecompMenuItem,
// RecompAccel, WndProc/DlgProc handlers, and stub signals.
function analyzeRustFile(absPath) {
  const raw = fs.readFileSync(absPath, 'utf8');
  const rel = toRel(absPath);
  const lines = raw.split('\n');
  const loc = lines.length;
  const stripped = stripCommentsAndStrings(raw);

  // Control slices: const FOO_CONTROLS: &[RecompControlSpec] = &[ ... ];
  const controlSlices = new Map();
  const sliceRe = /(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Z0-9_]+)\s*:\s*&\[RecompControlSpec\]\s*=\s*&\[/g;
  let m;
  while ((m = sliceRe.exec(raw)) !== null) {
    const sliceName = m[1];
    const startIdx = m.index + m[0].length;
    const endIdx = raw.indexOf('];', startIdx);
    const body = endIdx !== -1 ? raw.slice(startIdx, endIdx) : '';
    const classes = new Set();
    let count = 0;
    const ctrlRe = /RecompControlSpec\s*\{([\s\S]*?)\}/g;
    let cm;
    while ((cm = ctrlRe.exec(body)) !== null) {
      count++;
      const clsMatch = cm[1].match(/class_name\s*:\s*"([^"]*)"/);
      if (clsMatch) classes.add(clsMatch[1]);
    }
    controlSlices.set(sliceName, { count, classes: [...classes].sort() });
  }

  // RecompDialogSpec declarations
  const dialogSpecs = [];
  const dlgRe = /(?:pub(?:\([^)]*\))?\s+)?const\s+([A-Z0-9_]+)\s*:\s*RecompDialogSpec\s*=\s*RecompDialogSpec\s*\{/g;
  while ((m = dlgRe.exec(raw)) !== null) {
    const name = m[1];
    const block = extractBraceBlock(raw, m.index + m[0].length - 1);
    if (!block) continue;
    const body = block.body;
    const resIdMatch = body.match(/res_id\s*:\s*([^,\n]+)/);
    const titleMatch = body.match(/title\s*:\s*"([^"]*)"/);
    const fontMatch = body.match(/font_name\s*:\s*"([^"]*)"/);
    const controlsRefMatch = body.match(/controls\s*:\s*&?([A-Z0-9_]+)\s*,?/);
    let controlCount = 0;
    let controlClasses = [];
    let controlsRef = null;
    if (controlsRefMatch && controlSlices.has(controlsRefMatch[1])) {
      controlsRef = controlsRefMatch[1];
      const info = controlSlices.get(controlsRef);
      controlCount = info.count;
      controlClasses = info.classes;
    } else if (body.includes('RecompControlSpec')) {
      controlsRef = '<inline>';
      const classes = new Set();
      const inlineCtrlRe = /RecompControlSpec\s*\{([\s\S]*?)\}/g;
      let cm;
      while ((cm = inlineCtrlRe.exec(body)) !== null) {
        controlCount++;
        const clsMatch = cm[1].match(/class_name\s*:\s*"([^"]*)"/);
        if (clsMatch) classes.add(clsMatch[1]);
      }
      controlClasses = [...classes].sort();
    }
    dialogSpecs.push({
      const_name: name,
      res_id: resIdMatch ? resIdMatch[1].trim() : null,
      title: titleMatch ? titleMatch[1] : null,
      font_name: fontMatch ? fontMatch[1] : null,
      controls_ref: controlsRef,
      control_count: controlCount,
      control_classes: controlClasses,
    });
  }

  // Total RecompControlSpec literals in file (catches ones not in named const slices)
  const totalControlSpecLiterals = (raw.match(/RecompControlSpec\s*\{/g) || []).length;
  const totalMenuItems = (raw.match(/RecompMenuItem\s*\{/g) || []).length;
  const totalAccels = (raw.match(/RecompAccel\s*\{/g) || []).length;

  // WndProc / DlgProc / message dispatcher functions
  const handlers = [];
  const fnRe = /(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([a-zA-Z_][a-zA-Z0-9_]*)\s*\(/g;
  const handlerNameRe = /(wnd_?proc|dlg_?proc|dialog_?proc|window_?proc|dispatch_message|dispatch_command|dispatch_accel|dispatch_.*dlg|handle_message|handle_command|handle_key|handle_click|on_command|win_?main|process_message)/i;
  while ((m = fnRe.exec(stripped)) !== null) {
    const fnName = m[1];
    if (handlerNameRe.test(fnName)) {
      const lineNo = stripped.slice(0, m.index).split('\n').length;
      handlers.push({ name: fnName, line: lineNo });
    }
  }

  // Public *Recomp structs (for detecting unwired recomp implementations)
  const recompStructs = [];
  const structRe = /pub\s+struct\s+([A-Z][A-Za-z0-9_]*Recomp)\b/g;
  while ((m = structRe.exec(stripped)) !== null) {
    recompStructs.push(m[1]);
  }

  // Stub / half-baked indicators
  const todoMacros = (stripped.match(/\b(?:todo|unimplemented)!\s*\(/g) || []).length;
  const todoComments = (raw.match(/\/\/\s*(?:TODO|FIXME|STUB|HACK)\b/gi) || []).length;

  return {
    file: rel,
    loc,
    dialog_specs: dialogSpecs,
    total_control_spec_literals: totalControlSpecLiterals,
    total_menu_items: totalMenuItems,
    total_accels: totalAccels,
    handlers,
    recomp_structs: recompStructs,
    todo_macros: todoMacros,
    todo_comments: todoComments,
  };
}

// Canonical app/component domain classification to spot competing implementations
// across recomp/, ported/, and legacy/parallel top-level modules.
const DOMAIN_PATTERNS = [
  { domain: 'calc', re: /(?:^|\/|_)(?:calc|calculator)(?:$|\/|_|\.)/i },
  { domain: 'notepad', re: /(?:^|\/|_)notepad(?!pp|_plus)(?:$|\/|_|\.)/i },
  { domain: 'taskmgr', re: /(?:^|\/|_)taskmgr(?:$|\/|_|\.)/i },
  { domain: 'mspaint', re: /(?:^|\/|_)(?:mspaint|paint)(?:$|\/|_|\.)/i },
  { domain: 'cmd_conhost', re: /(?:^|\/|_)(?:cmd|conhost)(?:$|\/|_|\.)/i },
  { domain: 'powershell', re: /(?:^|\/|_)powershell(?:$|\/|_|\.)/i },
  { domain: 'explorer', re: /(?:^|\/|_)explorer(?:$|\/|_|\.)/i },
  { domain: 'regedit', re: /(?:^|\/|_)regedit(?:$|\/|_|\.)/i },
  { domain: 'wordpad', re: /(?:^|\/|_)wordpad(?:$|\/|_|\.)/i },
  { domain: 'iexplore_edge', re: /(?:^|\/|_)(?:iexplore|edge|ie_ida)(?:$|\/|_|\.)/i },
  { domain: 'control_panel', re: /(?:^|\/|_)(?:control_panel|cpl)(?:$|\/|_|\.)/i },
  { domain: 'progman_winfile', re: /(?:^|\/|_)(?:progman|winfile)(?:$|\/|_|\.)/i },
  { domain: 'dwm', re: /(?:^|\/|_)dwm(?:$|\/|_|\.)/i },
  { domain: 'uxtheme', re: /(?:^|\/|_)uxtheme(?:$|\/|_|\.)/i },
  { domain: 'start_menu', re: /(?:^|\/|_)start_menu(?:$|\/|_|\.)/i },
  { domain: 'taskbar_tray', re: /(?:^|\/|_)(?:taskbar|tray_flyouts|audio_mixer_tray)(?:$|\/|_|\.)/i },
  { domain: 'shell_dialogs', re: /(?:^|\/|_)shell_dialogs(?:$|\/|_|\.)/i },
  { domain: 'classic_games', re: /(?:^|\/|_)(?:winmine|freecell|spider|mshearts|pinball|classic_games|win2k_games)(?:$|\/|_|\.)/i },
];

function classifyLayer(relFile) {
  if (relFile.startsWith('recomp/')) return 'recomp';
  if (relFile.startsWith('ported/')) return 'ported';
  return 'legacy_or_parallel';
}

function main() {
  if (!fs.existsSync(VIBE_WIN_SRC)) {
    console.error(`Missing source directory: ${VIBE_WIN_SRC}`);
    process.exit(1);
  }

  // 1. Discover all .rs files on disk
  const allAbsFiles = walkRsFiles(VIBE_WIN_SRC).sort();
  const allRelFiles = allAbsFiles.map(toRel);

  // 2. Walk module tree from lib.rs
  const libRs = path.join(VIBE_WIN_SRC, 'lib.rs');
  const visited = new Set();
  const modEdges = [];
  const missingModTargets = [];
  const topLevelPubMods = [];

  function walkModule(absFile, modPath) {
    const relFile = toRel(absFile);
    if (visited.has(relFile)) return;
    visited.add(relFile);

    const raw = fs.readFileSync(absFile, 'utf8');
    const decls = parseExternalModDecls(raw);
    for (const d of decls) {
      const childModPath = modPath ? `${modPath}::${d.name}` : d.name;
      const targetAbs = resolveModFile(absFile, d.name, d.customPath);
      const targetRel = targetAbs ? toRel(targetAbs) : null;
      const edge = {
        parent_module: modPath || 'crate',
        child_module: childModPath,
        name: d.name,
        visibility: d.visibility,
        declared_in: relFile,
        line: d.line,
        resolved_file: targetRel,
        missing: targetRel === null,
      };
      modEdges.push(edge);

      if (relFile === 'lib.rs' && d.visibility.startsWith('pub')) {
        topLevelPubMods.push({
          name: d.name,
          visibility: d.visibility,
          resolved_file: targetRel,
          line: d.line,
        });
      }

      if (targetAbs) {
        walkModule(targetAbs, childModPath);
      } else {
        missingModTargets.push(edge);
      }
    }
  }

  walkModule(libRs, '');

  const orphanFiles = allRelFiles.filter((f) => !visited.has(f));

  // Compute per-top-level-pub-mod file & LOC counts
  const fileInfoMap = new Map();
  for (const absPath of allAbsFiles) {
    const info = analyzeRustFile(absPath);
    fileInfoMap.set(info.file, info);
  }

  for (const mod of topLevelPubMods) {
    const prefix = `${mod.name}/`;
    const exact = `${mod.name}.rs`;
    const matching = allRelFiles.filter((f) => f === exact || f.startsWith(prefix));
    mod.file_count = matching.length;
    mod.total_loc = matching.reduce((acc, f) => acc + (fileInfoMap.get(f)?.loc || 0), 0);
  }

  // 3. Parse recomp/app_launcher.rs and link RecompAppId -> source_pe -> DialogSpec -> ControlSpec -> WndProc/DlgProc
  const launcherPath = path.join(VIBE_WIN_SRC, 'recomp', 'app_launcher.rs');
  const launcher = parseAppLauncher(launcherPath);

  const wiredRecompFiles = new Set(['recomp/mod.rs', 'recomp/app_launcher.rs']);
  const recompApps = [];
  const uniqueSourcePes = new Set();

  for (const appId of launcher.appIds) {
    const innerList = launcher.appToInner.get(appId) || [];
    const implementations = [];
    for (const innerVar of innerList) {
      const innerMeta = launcher.innerVariants.get(innerVar) || {
        variant: innerVar,
        type_name: null,
        wrapped_in_console_shell: false,
        rust_path: null,
        backing_file: null,
      };
      const sourcePe = launcher.sourcePeMap.get(innerVar) || null;
      if (sourcePe) uniqueSourcePes.add(sourcePe);

      const fileAnalysis = innerMeta.backing_file ? fileInfoMap.get(innerMeta.backing_file) : null;
      if (innerMeta.backing_file) wiredRecompFiles.add(innerMeta.backing_file);

      const dialogSpecs = fileAnalysis ? fileAnalysis.dialog_specs : [];
      const controlCountFromDialogs = dialogSpecs.reduce((s, d) => s + d.control_count, 0);
      const totalControlCount = Math.max(
        controlCountFromDialogs,
        fileAnalysis ? fileAnalysis.total_control_spec_literals : 0
      );

      implementations.push({
        inner_variant: innerVar,
        type_name: innerMeta.type_name,
        source_pe: sourcePe,
        wrapped_in_console_shell: innerMeta.wrapped_in_console_shell,
        backing_file: innerMeta.backing_file,
        loc: fileAnalysis ? fileAnalysis.loc : 0,
        dialog_spec_count: dialogSpecs.length,
        dialog_specs: dialogSpecs,
        control_spec_count: totalControlCount,
        menu_item_count: fileAnalysis ? fileAnalysis.total_menu_items : 0,
        accel_count: fileAnalysis ? fileAnalysis.total_accels : 0,
        wndproc_dlgproc_handlers: fileAnalysis ? fileAnalysis.handlers : [],
      });
    }

    recompApps.push({
      app_id: appId,
      in_all_recomp_app_ids: launcher.listedInAll.has(appId),
      implementations,
    });
  }

  // Detect recomp/ files that define *Recomp structs or DialogSpecs but are not wired into app_launcher.rs
  const allRecompFiles = allRelFiles.filter((f) => f.startsWith('recomp/'));
  const nativeWinHostSrc = fs.existsSync(path.join(VIBE_WIN_SRC, 'native_win_host', 'mod.rs'))
    ? fs.readFileSync(path.join(VIBE_WIN_SRC, 'native_win_host', 'mod.rs'), 'utf8')
    : '';
  const recompModSrc = fs.readFileSync(path.join(VIBE_WIN_SRC, 'recomp', 'mod.rs'), 'utf8');

  const unwiredRecompModules = [];
  for (const relFile of allRecompFiles) {
    if (wiredRecompFiles.has(relFile) || relFile.endsWith('/mod.rs')) continue;
    const info = fileInfoMap.get(relFile);
    if (!info) continue;
    const stem = path.basename(relFile, '.rs');
    const referencedInNativeHost =
      nativeWinHostSrc.includes(stem) ||
      info.recomp_structs.some((s) => nativeWinHostSrc.includes(s));
    const referencedInRecompMod = info.recomp_structs.some((s) => recompModSrc.includes(s));
    unwiredRecompModules.push({
      file: relFile,
      loc: info.loc,
      recomp_structs: info.recomp_structs,
      dialog_spec_count: info.dialog_specs.length,
      control_spec_count: info.total_control_spec_literals,
      handler_count: info.handlers.length,
      referenced_in_native_win_host: referencedInNativeHost,
      referenced_in_recomp_mod: referencedInRecompMod,
    });
  }

  // 4. Detect competing implementations across recomp/, ported/, and legacy/parallel modules
  const competingImplementations = [];
  for (const { domain, re } of DOMAIN_PATTERNS) {
    const byLayer = { recomp: [], ported: [], legacy_or_parallel: [] };
    for (const relFile of allRelFiles) {
      if (relFile === 'lib.rs' || relFile === 'recomp/app_launcher.rs') continue;
      if (re.test(relFile)) {
        const layer = classifyLayer(relFile);
        const info = fileInfoMap.get(relFile);
        byLayer[layer].push({
          file: relFile,
          loc: info ? info.loc : 0,
          dialog_spec_count: info ? info.dialog_specs.length : 0,
          handler_count: info ? info.handlers.length : 0,
          todo_macros: info ? info.todo_macros : 0,
        });
      }
    }
    const populatedLayers = Object.entries(byLayer)
      .filter(([, arr]) => arr.length > 0)
      .map(([k]) => k);
    if (populatedLayers.length >= 2) {
      competingImplementations.push({
        domain,
        layers_present: populatedLayers,
        counts: {
          recomp: byLayer.recomp.length,
          ported: byLayer.ported.length,
          legacy_or_parallel: byLayer.legacy_or_parallel.length,
        },
        files: byLayer,
      });
    }
  }

  // 5. Stub / half-baked signals across all files
  const stubSignals = [];
  for (const info of fileInfoMap.values()) {
    if (info.todo_macros > 0) {
      stubSignals.push({
        file: info.file,
        loc: info.loc,
        reason: 'todo_or_unimplemented_macro',
        todo_macros: info.todo_macros,
        todo_comments: info.todo_comments,
      });
    }
  }

  // 6. Aggregate actionable findings
  const findings = [];

  for (const orphan of orphanFiles) {
    findings.push({
      severity: 'error',
      category: 'orphan_rs_file',
      target: orphan,
      detail: 'File exists under rust/crates/vibe-win/src/ but is not reachable from lib.rs via mod declarations.',
    });
  }

  for (const miss of missingModTargets) {
    findings.push({
      severity: 'error',
      category: 'missing_mod_target',
      target: `${miss.declared_in}:${miss.line}`,
      detail: `Declared mod ${miss.name} (${miss.child_module}) has no matching .rs or mod.rs file.`,
    });
  }

  for (const app of recompApps) {
    if (!app.in_all_recomp_app_ids) {
      findings.push({
        severity: 'warning',
        category: 'missing_from_all_recomp_app_ids',
        target: app.app_id,
        detail: `RecompAppId::${app.app_id} is not listed in ALL_RECOMP_APP_IDS.`,
      });
    }
    if (app.implementations.length === 0) {
      findings.push({
        severity: 'error',
        category: 'unmapped_recomp_app_id',
        target: app.app_id,
        detail: `RecompAppId::${app.app_id} has no RecompAppInner arm in RecompAppInstance::open().`,
      });
    }
    for (const impl of app.implementations) {
      if (!impl.source_pe) {
        findings.push({
          severity: 'warning',
          category: 'missing_source_pe',
          target: `${app.app_id}::${impl.inner_variant}`,
          detail: `RecompAppInner::${impl.inner_variant} has no source_pe() mapping.`,
        });
      }
      if (!impl.backing_file) {
        findings.push({
          severity: 'warning',
          category: 'unresolved_backing_file',
          target: `${app.app_id}::${impl.inner_variant}`,
          detail: `Could not resolve backing file for type ${impl.type_name}.`,
        });
      } else if (!impl.wrapped_in_console_shell && impl.wndproc_dlgproc_handlers.length === 0) {
        findings.push({
          severity: 'info',
          category: 'no_named_wndproc_dlgproc',
          target: impl.backing_file,
          detail: `${app.app_id} (${impl.inner_variant}, ${impl.source_pe}) has no function matching WndProc/DlgProc/dispatch_message naming.`,
        });
      }
    }
  }

  for (const u of unwiredRecompModules) {
    if (!u.referenced_in_native_win_host && !u.referenced_in_recomp_mod && u.recomp_structs.length > 0) {
      findings.push({
        severity: 'warning',
        category: 'unwired_recomp_app_struct',
        target: u.file,
        detail: `Defines ${u.recomp_structs.join(', ')} (${u.dialog_spec_count} dialogs, ${u.control_spec_count} controls) but is not wired in app_launcher.rs or native_win_host/mod.rs.`,
      });
    }
  }

  for (const comp of competingImplementations) {
    if (comp.layers_present.length >= 3) {
      findings.push({
        severity: 'warning',
        category: 'competing_app_implementations',
        target: comp.domain,
        detail: `Domain '${comp.domain}' has parallel implementations across all 3 layers (recomp=${comp.counts.recomp}, ported=${comp.counts.ported}, legacy_or_parallel=${comp.counts.legacy_or_parallel}).`,
      });
    }
  }

  for (const s of stubSignals) {
    findings.push({
      severity: 'warning',
      category: 'stub_macro',
      target: s.file,
      detail: `Contains ${s.todo_macros} todo!/unimplemented! macro(s).`,
    });
  }

  // Totals across all files
  let totalDialogSpecs = 0;
  let totalControlSpecs = 0;
  let totalHandlers = 0;
  for (const info of fileInfoMap.values()) {
    totalDialogSpecs += info.dialog_specs.length;
    totalControlSpecs += info.total_control_spec_literals;
    totalHandlers += info.handlers.length;
  }

  const elapsedMs = Math.round(performance.now() - t0);

  const report = {
    generated_at: new Date().toISOString(),
    root_dir: VIBE_WIN_SRC,
    elapsed_ms: elapsedMs,
    stats: {
      total_rs_files: allRelFiles.length,
      reachable_rs_files: visited.size,
      orphan_rs_files: orphanFiles.length,
      missing_mod_targets: missingModTargets.length,
      top_level_pub_mods: topLevelPubMods.length,
      total_mod_edges: modEdges.length,
      recomp_app_ids: launcher.appIds.length,
      recomp_inner_variants: launcher.innerVariants.size,
      unique_source_pes: uniqueSourcePes.size,
      total_dialog_specs: totalDialogSpecs,
      total_control_specs: totalControlSpecs,
      total_wndproc_dlgproc_handlers: totalHandlers,
      unwired_recomp_modules: unwiredRecompModules.length,
      competing_domains: competingImplementations.length,
      stub_macro_files: stubSignals.length,
      total_findings: findings.length,
    },
    module_tree: {
      top_level_pub_mods: topLevelPubMods,
      orphan_files: orphanFiles,
      missing_mod_targets: missingModTargets,
      mod_edges: modEdges,
    },
    recomp_callgraph: {
      apps: recompApps,
      unwired_recomp_modules: unwiredRecompModules,
    },
    competing_implementations: competingImplementations,
    stub_signals: stubSignals,
    findings,
  };

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, JSON.stringify(report, null, 2) + '\n', 'utf8');

  // Concise stdout summary
  const bySev = { error: 0, warning: 0, info: 0 };
  for (const f of findings) bySev[f.severity] = (bySev[f.severity] || 0) + 1;

  console.log(`vibe-win Rust Callgraph Audit (${elapsedMs} ms)`);
  console.log(`Report: ${OUT_FILE}`);
  console.log(
    `Files: ${allRelFiles.length} total, ${visited.size} reachable from lib.rs, ${orphanFiles.length} orphan(s), ${missingModTargets.length} missing mod target(s)`
  );
  console.log(
    `Modules: ${topLevelPubMods.length} top-level pub mods, ${modEdges.length} total mod edges`
  );
  console.log(
    `Recomp: ${launcher.appIds.length} RecompAppId variants -> ${launcher.innerVariants.size} RecompAppInner variants -> ${uniqueSourcePes.size} unique source_pe binaries`
  );
  console.log(
    `UI/Dispatch: ${totalDialogSpecs} RecompDialogSpec, ${totalControlSpecs} RecompControlSpec, ${totalHandlers} WndProc/DlgProc/dispatch handlers`
  );
  console.log(
    `Overlap/Unwired: ${competingImplementations.length} competing app domains across layers, ${unwiredRecompModules.length} non-launcher recomp files, ${stubSignals.length} files with todo!/unimplemented!`
  );
  console.log(
    `Findings: ${findings.length} total (error=${bySev.error}, warning=${bySev.warning}, info=${bySev.info})`
  );

  if (orphanFiles.length > 0) {
    console.log(`Orphan .rs files (${orphanFiles.length}):`);
    for (const o of orphanFiles.slice(0, 15)) console.log(`  - ${o}`);
    if (orphanFiles.length > 15) console.log(`  ... and ${orphanFiles.length - 15} more`);
  }

  const unwiredStructFindings = findings.filter((f) => f.category === 'unwired_recomp_app_struct');
  if (unwiredStructFindings.length > 0) {
    console.log(`Unwired *Recomp structs (${unwiredStructFindings.length}):`);
    for (const f of unwiredStructFindings.slice(0, 15)) {
      console.log(`  - ${f.target}: ${f.detail}`);
    }
  }

  const triLayer = competingImplementations.filter((c) => c.layers_present.length >= 3);
  if (triLayer.length > 0) {
    console.log(`Tri-layer competing domains (${triLayer.length}): ${triLayer.map((c) => c.domain).join(', ')}`);
  }
}

main();
