#!/usr/bin/env node
// Extracts structured 1:1 porting ledgers into tooling/port-ledgers/<binary>.json
// from either NT 5.1 C/C++/.rc source trees or PE binaries (.exe/.dll / .vab bundles)
// with optional IDA Pro function exports.
//
// Usage:
//   node tooling/port-pipeline/extract-ledger.mjs --nt51-core
//   node tooling/port-pipeline/extract-ledger.mjs --nt51=notepad.exe:/path/to/notepad
//   node tooling/port-pipeline/extract-ledger.mjs --pe=/path/to/app.exe [--binary=app.exe] [--ida-funcs=funcs.json]
//   node tooling/port-pipeline/extract-ledger.mjs --vab=<bundle-id> [--binary=app.exe] [--ida-funcs=funcs.json]

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliDecompressSync } from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULT_NT51_ROOT = '/home/dev/src/NT5.1/Source/XPSP1/NT';
const DEFAULT_OUT_DIR = resolve(ROOT, 'tooling/port-ledgers');
const DEFAULT_BUNDLES_DIR = resolve(ROOT, 'public/app-bundles');

const NT51_CORE_COMPONENTS = [
	{ binary: 'explorer.exe', relPath: 'shell/explorer' },
	{ binary: 'taskmgr.exe', relPath: 'shell/applets/taskmgr' },
	{ binary: 'notepad.exe', relPath: 'shell/osshell/accesory/notepad' },
	{ binary: 'calc.exe', relPath: 'shell/osshell/accesory/calc' },
	{ binary: 'mspaint.exe', relPath: 'shell/osshell/accesory/mspaint' },
	{ binary: 'cmd.exe', relPath: 'base/cmd' },
];

const CONTROL_KEYWORDS = new Set([
	'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'return',
	'goto', 'break', 'continue', 'try', 'catch', 'throw', 'sizeof', 'typeof',
	'__try', '__except', '__finally', '__leave', '__asm', 'asm',
	'struct', 'union', 'enum', 'class', 'namespace', 'typedef', 'template',
	'extern', 'using', 'friend', 'public', 'private', 'protected',
	'BEGIN_MESSAGE_MAP', 'END_MESSAGE_MAP', 'BEGIN_MSG_MAP', 'END_MSG_MAP',
	'BEGIN_COM_MAP', 'END_COM_MAP', 'BEGIN_INTERFACE_MAP', 'END_INTERFACE_MAP',
	'IMPLEMENT_DYNAMIC', 'IMPLEMENT_DYNCREATE', 'IMPLEMENT_SERIAL', 'IMPLEMENT_OLECREATE',
	'DEFINE_GUID', 'DECLARE_MESSAGE_MAP', 'C_ASSERT', 'COMPILETIME_ASSERT',
]);

// --- Comment / string stripping that preserves exact byte length and line numbers ---

function stripCCommentsAndStrings(src) {
	const out = new Array(src.length);
	let i = 0;
	const n = src.length;
	while (i < n) {
		const ch = src[i];
		const next = i + 1 < n ? src[i + 1] : '';
		if (ch === '/' && next === '*') {
			out[i] = ' ';
			out[i + 1] = ' ';
			i += 2;
			while (i < n) {
				if (src[i] === '*' && i + 1 < n && src[i + 1] === '/') {
					out[i] = ' ';
					out[i + 1] = ' ';
					i += 2;
					break;
				}
				out[i] = src[i] === '\n' ? '\n' : ' ';
				i++;
			}
			continue;
		}
		if (ch === '/' && next === '/') {
			while (i < n && src[i] !== '\n') {
				out[i] = ' ';
				i++;
			}
			continue;
		}
		if (ch === '"' || ch === "'") {
			const quote = ch;
			out[i] = quote;
			i++;
			while (i < n) {
				const c = src[i];
				if (c === '\\' && i + 1 < n) {
					out[i] = ' ';
					out[i + 1] = src[i + 1] === '\n' ? '\n' : ' ';
					i += 2;
					continue;
				}
				if (c === quote) {
					out[i] = quote;
					i++;
					break;
				}
				out[i] = c === '\n' ? '\n' : ' ';
				i++;
			}
			continue;
		}
		out[i] = ch;
		i++;
	}
	return out.join('');
}

function stripPreprocessorLines(cleanSrc) {
	const lines = cleanSrc.split('\n');
	let inContinuation = false;
	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];
		if (inContinuation || /^\s*#/.test(line)) {
			inContinuation = /\\\s*$/.test(line);
			lines[i] = ' '.repeat(line.length);
		}
	}
	return lines.join('\n');
}

function buildLineStarts(src) {
	const starts = [0];
	for (let i = 0; i < src.length; i++) {
		if (src[i] === '\n') starts.push(i + 1);
	}
	return starts;
}

function offsetToLine(lineStarts, offset) {
	let lo = 0;
	let hi = lineStarts.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >> 1;
		if (lineStarts[mid] <= offset) lo = mid + 1;
		else hi = mid - 1;
	}
	return hi + 1;
}

function walkFiles(dir, exts) {
	const results = [];
	if (!existsSync(dir)) return results;
	const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
	for (const ent of entries) {
		const full = join(dir, ent.name);
		if (ent.isDirectory()) {
			results.push(...walkFiles(full, exts));
		} else if (ent.isFile()) {
			const ext = extname(ent.name).toLowerCase();
			if (exts.has(ext)) results.push(full);
		}
	}
	return results;
}

// --- #define table extractor for numeric command IDs and RC constants ---

function parseDefines(files) {
	const defines = new Map();
	const rawExprs = new Map();
	for (const file of files) {
		const raw = readFileSync(file, 'latin1');
		const lines = raw.split(/\r?\n/);
		for (const line of lines) {
			const m = line.match(/^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)\s+([^\r\n/]+)/);
			if (!m) continue;
			const name = m[1];
			let val = m[2].replace(/\/\*.*?\*\//g, '').trim();
			if (!val) continue;
			if (/^\(?-?(?:0x[0-9a-fA-F]+|\d+)[uUlL]*\)?$/.test(val)) {
				const cleaned = val.replace(/[()uUlL]/g, '');
				const num = Number(cleaned);
				if (Number.isFinite(num)) defines.set(name, num);
			} else {
				rawExprs.set(name, val);
			}
		}
	}
	// Resolve simple single-hop expressions like (IDM_BASE + 4)
	for (let pass = 0; pass < 3; pass++) {
		for (const [name, expr] of rawExprs) {
			if (defines.has(name)) continue;
			const m = expr.match(/^\(?\s*([A-Za-z_][A-Za-z0-9_]*)\s*([+-])\s*(0x[0-9a-fA-F]+|\d+)\s*\)?$/);
			if (m && defines.has(m[1])) {
				const base = defines.get(m[1]);
				const delta = Number(m[3]);
				defines.set(name, m[2] === '+' ? base + delta : base - delta);
			} else if (defines.has(expr)) {
				defines.set(name, defines.get(expr));
			}
		}
	}
	return defines;
}

// --- C / C++ Function, WM_* message, and Command ID extractor ---

function isLikelyWndProc(name, signature) {
	if (/(?:WndProc|DlgProc|DialogProc|WindowProc|DefProc|HookProc|SubclassProc|MsgProc)$/i.test(name)) {
		return true;
	}
	if (/WndProc|DlgProc|DialogProc|WindowProc/i.test(name)) {
		return true;
	}
	// Standard 4-parameter Win32 window/dialog procedure signature
	if (/\bHWND\b/.test(signature) && /\bUINT\b/.test(signature) && /\bWPARAM\b/.test(signature) && /\bLPARAM\b/.test(signature)) {
		return true;
	}
	return false;
}

function extractFunctionsFromSource(raw, relFile) {
	const noComments = stripCCommentsAndStrings(raw);
	const code = stripPreprocessorLines(noComments);
	const lineStarts = buildLineStarts(raw);
	const functions = [];

	let depth = 0;
	let parenDepth = 0;
	let lastBoundary = 0;
	const blockStack = [];

	for (let i = 0; i < code.length; i++) {
		const ch = code[i];
		if (ch === '(') {
			parenDepth++;
		} else if (ch === ')') {
			if (parenDepth > 0) parenDepth--;
		} else if (ch === ';' && depth === 0 && parenDepth === 0) {
			lastBoundary = i + 1;
		} else if (ch === '{') {
			const headerSlice = code.slice(lastBoundary, i);
			const isExternOrNs = /\bextern\s+"C"\s*$/.test(headerSlice.trim()) || /^\s*namespace\b/.test(headerSlice.trim());
			const isTypeDef = /\b(struct|union|enum|class)\b/.test(headerSlice) && !/\)\s*(?:const\s*)?(?::[^{]*)?$/.test(headerSlice.trim());

			let funcEntry = null;
			if ((depth === 0 || (depth === 1 && blockStack[0]?.transparent)) && !isExternOrNs && !isTypeDef) {
				funcEntry = parseFunctionHeader(headerSlice, raw, lastBoundary, i, lineStarts, relFile);
				if (funcEntry) {
					functions.push(funcEntry);
				}
			}

			blockStack.push({
				transparent: isExternOrNs,
				funcEntry,
				startOffset: i,
			});
			depth++;
			if (depth === 1 && isExternOrNs) {
				lastBoundary = i + 1;
			}
		} else if (ch === '}') {
			if (depth > 0) depth--;
			const popped = blockStack.pop();
			if (popped?.funcEntry) {
				popped.funcEntry.endLine = offsetToLine(lineStarts, i);
			}
			if (depth === 0 || (depth === 1 && blockStack[0]?.transparent)) {
				lastBoundary = i + 1;
			}
		}
	}

	return { functions, noComments, code, lineStarts };
}

function parseFunctionHeader(headerCode, raw, startOffset, braceOffset, lineStarts, relFile) {
	const trimmed = headerCode.trim();
	if (!trimmed) return null;
	// Ignore array/struct initializers: `foo = {`
	if (/=\s*$/.test(trimmed)) return null;
	// Ignore struct/class/enum/union definitions that have no parameter list before `{`
	if (/^\s*(?:typedef\s+)?(?:struct|union|enum|class)\b/.test(trimmed) && !trimmed.includes('(')) return null;

	// Locate the parameter list `(...)`.
	// For C++ constructors, skip member initializer lists (`: Base(x), m_a(y)`).
	let scanEnd = headerCode.length;
	// Check for K&R style parameter declarations between `)` and `{`:
	// e.g. `int foo(a, b)\n int a;\n int b;\n {`
	let closeParen = -1;
	let openParen = -1;

	// Scan forward to find the function name's parameter list `(` ... `)`
	// We find the first `(` that is not inside `extern` / `__declspec(...)` / `__attribute__(...)` / `CALLBACK`
	let idx = 0;
	const candidates = [];
	while (idx < scanEnd) {
		if (headerCode[idx] === '(') {
			let pDepth = 1;
			let j = idx + 1;
			while (j < scanEnd && pDepth > 0) {
				if (headerCode[j] === '(') pDepth++;
				else if (headerCode[j] === ')') pDepth--;
				j++;
			}
			if (pDepth === 0) {
				const before = headerCode.slice(0, idx).trimEnd();
				const nameMatch = before.match(/((?:[A-Za-z_][A-Za-z0-9_]*::)?~?[A-Za-z_][A-Za-z0-9_]*|operator\s*[^\s(]+)\s*$/);
				if (nameMatch) {
					const ident = nameMatch[1].replace(/\s+/g, '');
					const bare = ident.includes('::') ? ident.split('::').pop() : ident;
					if (
						!CONTROL_KEYWORDS.has(bare) &&
						!/^(__declspec|__attribute__|__pragma|STDMETHODIMP_|STDMETHOD|DECLARE_|DEFINE_|TEXT|_T)$/.test(bare)
					) {
						candidates.push({ ident, open: idx, close: j - 1, nameOffset: before.length - nameMatch[0].length });
					}
				}
				idx = j;
				continue;
			}
		}
		idx++;
	}

	if (candidates.length === 0) return null;

	// Pick the primary function candidate:
	// For C++ constructors with member initializers `Foo::Foo(int a) : Bar(a), m_x(1)`,
	// the first candidate before a top-level `:` is the constructor itself.
	let chosen = candidates[0];
	for (const cand of candidates) {
		const between = headerCode.slice(chosen.close + 1, cand.open);
		if (between.includes(':')) {
			break;
		}
		// If the next candidate is part of a return type macro like `STDMETHODIMP_(ULONG) Foo::Release()`
		// or `STDAPI_(BOOL) Bar()`, prefer the later candidate.
		if (!between.includes(';')) {
			chosen = cand;
		}
	}

	openParen = chosen.open;
	closeParen = chosen.close;

	// Reject macro invocations with trailing garbage that isn't const/throw/initializer/K&R
	const afterParen = headerCode.slice(closeParen + 1).trim();
	if (afterParen) {
		const looksValidAfter =
			/^(?:const|volatile|noexcept|override|final|throw\s*\([^)]*\)|:[\s\S]*|\w[\s\S]*;)\s*$/.test(afterParen) ||
			/^__[a-zA-Z0-9_]+/.test(afterParen);
		if (!looksValidAfter) return null;
	}

	// Compute the raw signature text and accurate start line
	const leadingWs = headerCode.length - headerCode.trimStart().length;
	const sigStart = startOffset + leadingWs;
	const sigEnd = startOffset + closeParen + 1;
	const rawSig = raw.slice(sigStart, sigEnd).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').replace(/\s+/g, ' ').trim();
	if (!rawSig || rawSig.length > 500) return null;

	const nameAbsOffset = startOffset + chosen.nameOffset;
	const line = offsetToLine(lineStarts, nameAbsOffset);
	const name = chosen.ident;

	return {
		name,
		file: relFile,
		line,
		endLine: offsetToLine(lineStarts, braceOffset),
		signature: rawSig,
		isWndProc: isLikelyWndProc(name, rawSig),
	};
}

function findEnclosingFunction(functions, line) {
	for (let i = functions.length - 1; i >= 0; i--) {
		const fn = functions[i];
		if (line >= fn.line && line <= fn.endLine) return fn.name;
	}
	return null;
}

function extractMessagesAndCommands(noComments, lineStarts, relFile, functions, wmMap, cmdMap, defines) {
	const addWm = (msg, offset, kind) => {
		const line = offsetToLine(lineStarts, offset);
		const handler = findEnclosingFunction(functions, line);
		if (!wmMap.has(msg)) wmMap.set(msg, []);
		const list = wmMap.get(msg);
		if (!list.some((s) => s.file === relFile && s.line === line && s.kind === kind)) {
			list.push({ file: relFile, line, handler, kind });
		}
	};

	const addCmd = (id, offset, kind) => {
		const line = offsetToLine(lineStarts, offset);
		const handler = findEnclosingFunction(functions, line);
		if (!cmdMap.has(id)) {
			cmdMap.set(id, {
				id,
				numericValue: defines.has(id) ? defines.get(id) : null,
				sites: [],
			});
		}
		const entry = cmdMap.get(id);
		if (!entry.sites.some((s) => s.file === relFile && s.line === line && s.kind === kind)) {
			entry.sites.push({ file: relFile, line, handler, kind });
		}
	};

	// 1. `case WM_*:` and `case PWM_*:`
	for (const m of noComments.matchAll(/\bcase\s+((?:WM|PWM|DM|TB|TVM|LVM|EM|BM|CB|LB|SB|STM|TCM|HDM|PBM|UDM|TTM|RB|ABM|NIN)_[A-Z0-9_]+)\s*:/g)) {
		if (m[1].startsWith('WM_') || m[1].startsWith('PWM_')) {
			addWm(m[1], m.index, 'case');
		}
	}

	// 2. `<windowsx.h>` HANDLE_MSG(hwnd, WM_*, fn)
	for (const m of noComments.matchAll(/\bHANDLE_MSG\s*\([^,]+,\s*(WM_[A-Z0-9_]+)\s*,/g)) {
		addWm(m[1], m.index, 'HANDLE_MSG');
	}

	// 3. MFC ON_WM_*() and ON_MESSAGE(WM_*, fn)
	for (const m of noComments.matchAll(/\bON_(WM_[A-Z0-9_]+)\s*\(\s*\)/g)) {
		addWm(m[1], m.index, 'ON_WM');
	}
	for (const m of noComments.matchAll(/\bON_MESSAGE\s*\(\s*(WM_[A-Z0-9_]+)\s*,/g)) {
		addWm(m[1], m.index, 'ON_MESSAGE');
	}

	// 4. ATL MESSAGE_HANDLER(WM_*, fn)
	for (const m of noComments.matchAll(/\bMESSAGE_HANDLER\s*\(\s*(WM_[A-Z0-9_]+)\s*,/g)) {
		addWm(m[1], m.index, 'MESSAGE_HANDLER');
	}

	// 5. Direct message comparison inside a WndProc/DlgProc: `msg == WM_*` or `uMsg == WM_*`
	for (const m of noComments.matchAll(/\b(?:u?Msg|msg|message|uMessage)\s*==\s*(WM_[A-Z0-9_]+)\b/g)) {
		addWm(m[1], m.index, 'if-eq');
	}

	// 6. Command IDs in switch `case` statements: IDM_*, IDC_*, ID_*, IDOK, IDCANCEL, M_* (notepad), FCIDM_*, SC_*
	for (const m of noComments.matchAll(/\bcase\s+((?:IDM|IDC|ID|FCIDM|M)_[A-Z0-9_]+|IDOK|IDCANCEL|IDYES|IDNO|IDABORT|IDRETRY|IDIGNORE|IDHELP)\s*:/g)) {
		addCmd(m[1], m.index, 'case');
	}

	// 7. MFC ON_COMMAND / ON_COMMAND_EX / ON_COMMAND_RANGE / ATL COMMAND_ID_HANDLER
	for (const m of noComments.matchAll(/\b(?:ON_COMMAND(?:_EX)?|ON_UPDATE_COMMAND_UI|COMMAND_ID_HANDLER)\s*\(\s*((?:IDM|IDC|ID|FCIDM|M)_[A-Z0-9_]+|IDOK|IDCANCEL)\s*,/g)) {
		addCmd(m[1], m.index, 'message-map');
	}
	for (const m of noComments.matchAll(/\bON_COMMAND_RANGE\s*\(\s*((?:IDM|IDC|ID)_[A-Z0-9_]+)\s*,\s*((?:IDM|IDC|ID)_[A-Z0-9_]+)\s*,/g)) {
		addCmd(m[1], m.index, 'command-range');
		addCmd(m[2], m.index, 'command-range');
	}
}

// --- RC / DLG Resource Extractor (DIALOG, DIALOGEX, MENU, MENUEX, POPUP, MENUITEM, STRINGTABLE) ---

function stripRcComments(raw) {
	// Keep strings intact so captions and menu labels are preserved
	let out = '';
	let i = 0;
	const n = raw.length;
	while (i < n) {
		const ch = raw[i];
		const next = i + 1 < n ? raw[i + 1] : '';
		if (ch === '/' && next === '*') {
			out += '  ';
			i += 2;
			while (i < n) {
				if (raw[i] === '*' && i + 1 < n && raw[i + 1] === '/') {
					out += '  ';
					i += 2;
					break;
				}
				out += raw[i] === '\n' ? '\n' : ' ';
				i++;
			}
			continue;
		}
		if (ch === '/' && next === '/') {
			while (i < n && raw[i] !== '\n') {
				out += ' ';
				i++;
			}
			continue;
		}
		if (ch === '"') {
			out += '"';
			i++;
			while (i < n) {
				if (raw[i] === '"' && raw[i + 1] === '"') {
					out += '""';
					i += 2;
					continue;
				}
				if (raw[i] === '\\' && i + 1 < n) {
					out += raw[i] + raw[i + 1];
					i += 2;
					continue;
				}
				out += raw[i];
				if (raw[i] === '"') {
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

function resolveDim(token, defines) {
	const t = token.trim();
	if (/^-?\d+$/.test(t)) return Number(t);
	if (defines.has(t)) return defines.get(t);
	return t;
}

function parseRcFile(raw, relFile, defines) {
	const clean = stripRcComments(raw);
	const lines = clean.split(/\r?\n/);
	const dialogs = [];
	const menus = [];
	const strings = [];

	let i = 0;
	while (i < lines.length) {
		const line = lines[i].trim();

		// DIALOG / DIALOGEX header
		const dlgMatch = line.match(
			/^([A-Za-z0-9_]+)\s+(DIALOGEX|DIALOG)\b(?:\s+(?:DISCARDABLE|PRELOAD|LOADONCALL|MOVEABLE|FIXED|IMPURE|PURE))*\s+([A-Za-z0-9_-]+)\s*,\s*([A-Za-z0-9_-]+)\s*,\s*([A-Za-z0-9_-]+)\s*,\s*([A-Za-z0-9_-]+)/i,
		);
		if (dlgMatch) {
			const dlg = {
				id: dlgMatch[1],
				kind: dlgMatch[2].toUpperCase(),
				file: relFile,
				line: i + 1,
				caption: '',
				x: resolveDim(dlgMatch[3], defines),
				y: resolveDim(dlgMatch[4], defines),
				width: resolveDim(dlgMatch[5], defines),
				height: resolveDim(dlgMatch[6], defines),
				style: '',
				font: '',
				controls: [],
			};
			i++;
			// Read dialog attributes until BEGIN or {
			while (i < lines.length) {
				const l = lines[i].trim();
				if (/^(?:BEGIN|\{)\b/i.test(l)) {
					i++;
					break;
				}
				const capM = l.match(/^CAPTION\s+"((?:""|[^"])*)"/i);
				if (capM) dlg.caption = capM[1].replace(/""/g, '"');
				const styM = l.match(/^STYLE\s+(.+)$/i);
				if (styM) dlg.style = styM[1].trim();
				const fontM = l.match(/^FONT\s+(.+)$/i);
				if (fontM) dlg.font = fontM[1].trim();
				i++;
			}
			// Read dialog controls until END or }
			let pending = '';
			while (i < lines.length) {
				const l = lines[i].trim();
				if (/^(?:END|\})\b/i.test(l)) {
					if (pending) {
						const ctrl = parseDialogControl(pending, defines);
						if (ctrl) dlg.controls.push(ctrl);
					}
					i++;
					break;
				}
				if (!l || l.startsWith('#')) {
					i++;
					continue;
				}
				if (/^(?:CONTROL|LTEXT|RTEXT|CTEXT|PUSHBUTTON|DEFPUSHBUTTON|CHECKBOX|AUTOCHECKBOX|RADIOBUTTON|AUTORADIOBUTTON|GROUPBOX|EDITTEXT|COMBOBOX|LISTBOX|SCROLLBAR|ICON|STATE3|AUTO3STATE)\b/i.test(l)) {
					if (pending) {
						const ctrl = parseDialogControl(pending, defines);
						if (ctrl) dlg.controls.push(ctrl);
					}
					pending = l;
				} else if (pending) {
					pending += ' ' + l;
				}
				i++;
			}
			dialogs.push(dlg);
			continue;
		}

		// MENU / MENUEX header
		const menuMatch = line.match(
			/^([A-Za-z0-9_]+)\s+(MENUEX|MENU)\b/i,
		);
		if (menuMatch && !/^(?:MENU|MENUEX)\s+"/.test(line)) {
			const menu = {
				id: menuMatch[1],
				kind: menuMatch[2].toUpperCase(),
				file: relFile,
				line: i + 1,
				items: [],
			};
			i++;
			// Advance to BEGIN / {
			while (i < lines.length && !/^(?:BEGIN|\{)\b/i.test(lines[i].trim())) {
				i++;
			}
			if (i < lines.length) {
				i++; // consume BEGIN
				const parsed = parseMenuBlock(lines, i);
				menu.items = parsed.items;
				i = parsed.nextIndex;
			}
			menus.push(menu);
			continue;
		}

		// STRINGTABLE
		if (/^STRINGTABLE\b/i.test(line)) {
			i++;
			while (i < lines.length && !/^(?:BEGIN|\{)\b/i.test(lines[i].trim())) {
				i++;
			}
			if (i < lines.length) i++;
			while (i < lines.length) {
				const l = lines[i].trim();
				if (/^(?:END|\})\b/i.test(l)) {
					i++;
					break;
				}
				const sm = l.match(/^([A-Za-z0-9_]+)\s*,?\s*"((?:""|[^"])*)"/);
				if (sm) {
					strings.push({
						id: sm[1],
						numericId: defines.has(sm[1]) ? defines.get(sm[1]) : (/^\d+$/.test(sm[1]) ? Number(sm[1]) : null),
						text: sm[2].replace(/""/g, '"'),
					});
				}
				i++;
			}
			continue;
		}

		i++;
	}

	return { dialogs, menus, strings };
}

function parseDialogControl(stmt, defines) {
	const typeM = stmt.match(/^([A-Za-z0-9_]+)\s+([\s\S]+)$/);
	if (!typeM) return null;
	const type = typeM[1].toUpperCase();
	const rest = typeM[2];

	// Extract optional leading quoted text
	let text = '';
	let afterText = rest;
	const qm = rest.match(/^"((?:""|[^"])*)"\s*,?\s*([\s\S]*)$/);
	if (qm) {
		text = qm[1].replace(/""/g, '"');
		afterText = qm[2];
	}

	const parts = splitRcArgs(afterText);
	if (type === 'CONTROL') {
		// CONTROL text, id, class, style, x, y, width, height [, exstyle]
		return {
			type,
			text,
			id: parts[0] || '',
			className: (parts[1] || '').replace(/^"|"$/g, ''),
			style: parts[2] || '',
			x: parts[3] ? resolveDim(parts[3], defines) : null,
			y: parts[4] ? resolveDim(parts[4], defines) : null,
			width: parts[5] ? resolveDim(parts[5], defines) : null,
			height: parts[6] ? resolveDim(parts[6], defines) : null,
		};
	}
	// Standard control: TYPE [text,] id, x, y, width, height [, style]
	return {
		type,
		text,
		id: parts[0] || '',
		x: parts[1] ? resolveDim(parts[1], defines) : null,
		y: parts[2] ? resolveDim(parts[2], defines) : null,
		width: parts[3] ? resolveDim(parts[3], defines) : null,
		height: parts[4] ? resolveDim(parts[4], defines) : null,
		style: parts[5] || '',
	};
}

function splitRcArgs(str) {
	const out = [];
	let cur = '';
	let inQuotes = false;
	for (let i = 0; i < str.length; i++) {
		const ch = str[i];
		if (ch === '"') {
			inQuotes = !inQuotes;
			cur += ch;
		} else if (ch === ',' && !inQuotes) {
			out.push(cur.trim());
			cur = '';
		} else {
			cur += ch;
		}
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

function parseMenuBlock(lines, startIdx) {
	const items = [];
	let i = startIdx;
	while (i < lines.length) {
		const l = lines[i].trim();
		if (/^(?:END|\})\b/i.test(l)) {
			return { items, nextIndex: i + 1 };
		}
		const popM = l.match(/^POPUP\s+"((?:""|[^"])*)"/i);
		if (popM) {
			const text = popM[1].replace(/""/g, '"');
			i++;
			while (i < lines.length && !/^(?:BEGIN|\{)\b/i.test(lines[i].trim())) {
				i++;
			}
			let subItems = [];
			if (i < lines.length) {
				i++;
				const sub = parseMenuBlock(lines, i);
				subItems = sub.items;
				i = sub.nextIndex;
			}
			items.push({ kind: 'POPUP', text, items: subItems });
			continue;
		}
		if (/^MENUITEM\s+SEPARATOR\b/i.test(l)) {
			items.push({ kind: 'SEPARATOR' });
			i++;
			continue;
		}
		const itemM = l.match(/^MENUITEM\s+"((?:""|[^"])*)"\s*,?\s*([A-Za-z0-9_]+)(.*)$/i);
		if (itemM) {
			const flags = itemM[3]
				.split(',')
				.map((s) => s.trim())
				.filter(Boolean);
			items.push({
				kind: 'MENUITEM',
				text: itemM[1].replace(/""/g, '"'),
				id: itemM[2],
				flags,
			});
			i++;
			continue;
		}
		i++;
	}
	return { items, nextIndex: i };
}

function countMenuItems(menus) {
	let count = 0;
	const walk = (list) => {
		for (const item of list) {
			if (item.kind === 'MENUITEM') count++;
			else if (item.kind === 'POPUP' && item.items) walk(item.items);
		}
	};
	for (const m of menus) walk(m.items || []);
	return count;
}

// --- NT 5.1 Source Ledger Builder ---

function extractNt51Ledger(binary, srcDir) {
	if (!existsSync(srcDir)) {
		throw new Error(`NT 5.1 source directory not found for ${binary}: ${srcDir}`);
	}

	const headerFiles = walkFiles(srcDir, new Set(['.h', '.hpp', '.rc', '.dlg']));
	const sourceFiles = walkFiles(srcDir, new Set(['.c', '.cpp', '.cxx', '.h', '.hpp']));
	const rcFiles = walkFiles(srcDir, new Set(['.rc', '.dlg']));

	const defines = parseDefines(headerFiles);
	const allFunctions = [];
	const wmMap = new Map();
	const cmdMap = new Map();

	for (const file of sourceFiles) {
		const relFile = relative(srcDir, file);
		const raw = readFileSync(file, 'latin1');
		const { functions, noComments, lineStarts } = extractFunctionsFromSource(raw, relFile);
		allFunctions.push(...functions);
		extractMessagesAndCommands(noComments, lineStarts, relFile, functions, wmMap, cmdMap, defines);
	}

	const dialogs = [];
	const menus = [];
	const strings = [];

	for (const file of rcFiles) {
		const relFile = relative(srcDir, file);
		const raw = readFileSync(file, 'latin1');
		const parsed = parseRcFile(raw, relFile, defines);
		dialogs.push(...parsed.dialogs);
		menus.push(...parsed.menus);
		strings.push(...parsed.strings);
	}

	// Ensure menu item command IDs from .rc are also tracked if referenced in code,
	// while keeping commandIds strictly focused on handled switch/message-map IDs.
	const wmMessages = [...wmMap.entries()]
		.sort((a, b) => a[0].localeCompare(b[0]))
		.map(([message, sites]) => ({ message, sites }));

	const commandIds = [...cmdMap.values()].sort((a, b) => a.id.localeCompare(b.id));

	const cleanFunctions = allFunctions.map(({ name, file, line, signature, isWndProc }) => ({
		name,
		file,
		line,
		signature,
		isWndProc,
	}));

	return {
		schemaVersion: 1,
		binary,
		sourceKind: 'nt51-source',
		sourcePath: srcDir,
		generatedAt: new Date().toISOString(),
		summary: {
			sourceFiles: sourceFiles.length,
			rcFiles: rcFiles.length,
			functions: cleanFunctions.length,
			wndProcs: cleanFunctions.filter((f) => f.isWndProc).length,
			wmMessages: wmMessages.length,
			commandIds: commandIds.length,
			dialogs: dialogs.length,
			menus: menus.length,
			menuItems: countMenuItems(menus),
			strings: strings.length,
			imports: 0,
		},
		functions: cleanFunctions,
		wmMessages,
		commandIds,
		resources: {
			dialogs,
			menus,
			strings,
		},
		imports: [],
	};
}

// --- PE .rsrc + Import Table + IDA Pro Extractor ---

function readUtf16Z(buf, offset, maxEnd = buf.length) {
	const chars = [];
	let pos = offset;
	while (pos + 1 < maxEnd) {
		const code = buf.readUInt16LE(pos);
		pos += 2;
		if (code === 0) break;
		chars.push(code);
	}
	return { text: String.fromCharCode(...chars), nextOffset: pos };
}

function readAsciiZ(buf, offset) {
	if (offset < 0 || offset >= buf.length) return '';
	let end = offset;
	while (end < buf.length && buf[end] !== 0) end++;
	return buf.subarray(offset, end).toString('latin1');
}

function parsePeBinary(buf) {
	if (buf.length < 0x40 || buf.readUInt16LE(0) !== 0x5a4d) {
		throw new Error('Not a valid MZ/PE executable');
	}
	const peOff = buf.readUInt32LE(0x3c);
	if (peOff + 24 > buf.length || buf.readUInt32LE(peOff) !== 0x00004550) {
		throw new Error('Missing PE\\0\\0 signature');
	}

	const sha256 = createHash('sha256').update(buf).digest('hex');
	const machine = buf.readUInt16LE(peOff + 4);
	const machineHex = `0x${machine.toString(16)}`;
	const numSections = buf.readUInt16LE(peOff + 6);
	const timeDateStamp = buf.readUInt32LE(peOff + 8);
	const optHeaderSize = buf.readUInt16LE(peOff + 20);
	const optOff = peOff + 24;
	const magic = optOff + 2 <= buf.length ? buf.readUInt16LE(optOff) : 0;
	const isPe64 = magic === 0x20b;
	const format = isPe64 ? 'PE32+' : (magic === 0x10b ? 'PE32' : `unknown(0x${magic.toString(16)})`);
	const imageBase = isPe64
		? (optOff + 32 <= buf.length ? `0x${buf.readBigUInt64LE(optOff + 24).toString(16)}` : null)
		: (optOff + 32 <= buf.length ? `0x${buf.readUInt32LE(optOff + 28).toString(16)}` : null);
	const sizeOfImage = optOff + 60 <= buf.length ? buf.readUInt32LE(optOff + 56) : null;
	const ddBase = optOff + (isPe64 ? 112 : 96);
	const numDd = optOff + (isPe64 ? 112 : 96) <= buf.length
		? buf.readUInt32LE(optOff + (isPe64 ? 108 : 92))
		: 0;

	const readDd = (idx) => {
		if (idx >= numDd || ddBase + (idx + 1) * 8 > buf.length) return { rva: 0, size: 0 };
		return {
			rva: buf.readUInt32LE(ddBase + idx * 8),
			size: buf.readUInt32LE(ddBase + idx * 8 + 4),
		};
	};

	const secBase = optOff + optHeaderSize;
	const sections = [];
	for (let s = 0; s < numSections; s++) {
		const off = secBase + s * 40;
		if (off + 40 > buf.length) break;
		sections.push({
			name: buf.subarray(off, off + 8).toString('latin1').replace(/\0+$/, ''),
			virtualSize: buf.readUInt32LE(off + 8),
			virtualAddress: buf.readUInt32LE(off + 12),
			rawSize: buf.readUInt32LE(off + 16),
			rawPtr: buf.readUInt32LE(off + 20),
		});
	}

	const rvaToOff = (rva) => {
		for (const sec of sections) {
			const rel = rva - sec.virtualAddress;
			if (rel >= 0 && rel < sec.rawSize) {
				const off = sec.rawPtr + rel;
				if (off >= 0 && off < buf.length) return off;
			}
		}
		return -1;
	};

	// 1. Parse Imports (DataDirectory[1])
	const imports = [];
	const impDd = readDd(1);
	if (impDd.rva) {
		let descOff = rvaToOff(impDd.rva);
		while (descOff >= 0 && descOff + 20 <= buf.length) {
			const origFirstThunk = buf.readUInt32LE(descOff);
			const nameRva = buf.readUInt32LE(descOff + 12);
			const firstThunk = buf.readUInt32LE(descOff + 16);
			if (!origFirstThunk && !nameRva && !firstThunk) break;
			const dllName = readAsciiZ(buf, rvaToOff(nameRva));
			const thunkRva = origFirstThunk || firstThunk;
			let thunkOff = rvaToOff(thunkRva);
			const functions = [];
			const stride = isPe64 ? 8 : 4;
			while (thunkOff >= 0 && thunkOff + stride <= buf.length) {
				if (isPe64) {
					const val = buf.readBigUInt64LE(thunkOff);
					if (val === 0n) break;
					if ((val & (1n << 63n)) !== 0n) {
						functions.push(`#${Number(val & 0xffffn)}`);
					} else {
						const nameOff = rvaToOff(Number(val & 0xffffffffn));
						if (nameOff >= 0 && nameOff + 2 < buf.length) {
							functions.push(readAsciiZ(buf, nameOff + 2));
						}
					}
				} else {
					const val = buf.readUInt32LE(thunkOff);
					if (val === 0) break;
					if ((val & 0x80000000) !== 0) {
						functions.push(`#${val & 0xffff}`);
					} else {
						const nameOff = rvaToOff(val);
						if (nameOff >= 0 && nameOff + 2 < buf.length) {
							functions.push(readAsciiZ(buf, nameOff + 2));
						}
					}
				}
				thunkOff += stride;
			}
			imports.push({ dll: dllName, functions });
			descOff += 20;
		}
	}

	// 2. Parse Exports (DataDirectory[0]) as fallback functions when IDA is not attached
	const exportedFunctions = [];
	const expDd = readDd(0);
	if (expDd.rva) {
		const expOff = rvaToOff(expDd.rva);
		if (expOff >= 0 && expOff + 40 <= buf.length) {
			const numNames = buf.readUInt32LE(expOff + 24);
			const namesRva = buf.readUInt32LE(expOff + 32);
			const namesOff = rvaToOff(namesRva);
			if (namesOff >= 0) {
				for (let k = 0; k < numNames && namesOff + (k + 1) * 4 <= buf.length; k++) {
					const fnNameRva = buf.readUInt32LE(namesOff + k * 4);
					const name = readAsciiZ(buf, rvaToOff(fnNameRva));
					if (name) {
						exportedFunctions.push({
							name,
							file: '<pe-export>',
							line: 0,
							signature: `export ${name}()`,
							isWndProc: isLikelyWndProc(name, ''),
						});
					}
				}
			}
		}
	}

	// 3. Parse Resources (DataDirectory[2]): RT_MENU (4), RT_DIALOG (5), RT_STRING (6)
	const dialogs = [];
	const menus = [];
	const strings = [];
	const rsrcDd = readDd(2);
	const rsrcBase = rsrcDd.rva ? rvaToOff(rsrcDd.rva) : -1;

	if (rsrcBase >= 0) {
		const readResName = (relOff) => {
			const abs = rsrcBase + (relOff & 0x7fffffff);
			if (abs < 0 || abs + 2 > buf.length) return '';
			const len = buf.readUInt16LE(abs);
			if (abs + 2 + len * 2 > buf.length) return '';
			return buf.subarray(abs + 2, abs + 2 + len * 2).toString('utf16le');
		};

		const walkDir = (dirOff, level, ctx) => {
			if (dirOff < 0 || dirOff + 16 > buf.length) return;
			const numNamed = buf.readUInt16LE(dirOff + 12);
			const numId = buf.readUInt16LE(dirOff + 14);
			const total = numNamed + numId;
			for (let e = 0; e < total; e++) {
				const entOff = dirOff + 16 + e * 8;
				if (entOff + 8 > buf.length) break;
				const nameOrId = buf.readUInt32LE(entOff);
				const dataOrSub = buf.readUInt32LE(entOff + 4);
				const key = (nameOrId & 0x80000000) !== 0 ? readResName(nameOrId) : nameOrId;
				const isSub = (dataOrSub & 0x80000000) !== 0;
				const target = rsrcBase + (dataOrSub & 0x7fffffff);

				if (level === 0) {
					if (isSub && (key === 4 || key === 5 || key === 6)) {
						walkDir(target, 1, { type: key });
					}
				} else if (level === 1) {
					if (isSub) {
						walkDir(target, 2, { ...ctx, id: key });
					}
				} else if (level === 2 && !isSub) {
					if (target + 16 > buf.length) continue;
					const dataRva = buf.readUInt32LE(target);
					const dataSize = buf.readUInt32LE(target + 4);
					const dataOff = rvaToOff(dataRva);
					if (dataOff < 0 || dataOff + dataSize > buf.length) continue;
					const slice = buf.subarray(dataOff, dataOff + dataSize);
					if (ctx.type === 4) {
						const parsed = parsePeMenuResource(slice, String(ctx.id));
						if (parsed) menus.push(parsed);
					} else if (ctx.type === 5) {
						const parsed = parsePeDialogResource(slice, String(ctx.id));
						if (parsed) dialogs.push(parsed);
					} else if (ctx.type === 6 && typeof ctx.id === 'number') {
						strings.push(...parsePeStringBlock(slice, ctx.id));
					}
				}
			}
		};

		walkDir(rsrcBase, 0, {});
	}

	const meta = {
		sha256,
		machine: machineHex,
		machineId: machine,
		format,
		timeDateStamp,
		sizeOfImage,
		imageBase,
	};

	return { meta, imports, exportedFunctions, dialogs, menus, strings };
}

function parsePeStringBlock(slice, blockId) {
	const out = [];
	let pos = 0;
	for (let i = 0; i < 16 && pos + 2 <= slice.length; i++) {
		const len = slice.readUInt16LE(pos);
		pos += 2;
		if (pos + len * 2 > slice.length) break;
		if (len > 0) {
			const text = slice.subarray(pos, pos + len * 2).toString('utf16le');
			const numericId = (blockId - 1) * 16 + i;
			out.push({ id: String(numericId), numericId, text });
		}
		pos += len * 2;
	}
	return out;
}

function parsePeMenuResource(slice, id) {
	if (slice.length < 4) return null;
	const version = slice.readUInt16LE(0);
	const offset = slice.readUInt16LE(2);
	if (version === 1 && offset >= 4) {
		// MENUEX_TEMPLATE_HEADER
		const posRef = { pos: 4 + offset };
		const items = parsePeMenuExItems(slice, posRef);
		return { id, kind: 'MENUEX', file: '<pe-rsrc>', line: 0, items };
	}
	// Standard MENUITEMTEMPLATEHEADER
	const posRef = { pos: 4 + offset };
	const items = parsePeMenuItems(slice, posRef);
	return { id, kind: 'MENU', file: '<pe-rsrc>', line: 0, items };
}

function parsePeMenuItems(slice, posRef) {
	const items = [];
	while (posRef.pos + 2 <= slice.length) {
		const flags = slice.readUInt16LE(posRef.pos);
		posRef.pos += 2;
		const isPopup = (flags & 0x0010) !== 0;
		const isEnd = (flags & 0x0080) !== 0;
		let cmdId = 0;
		if (!isPopup) {
			if (posRef.pos + 2 > slice.length) break;
			cmdId = slice.readUInt16LE(posRef.pos);
			posRef.pos += 2;
		}
		const { text, nextOffset } = readUtf16Z(slice, posRef.pos);
		posRef.pos = nextOffset;
		if (isPopup) {
			const subItems = parsePeMenuItems(slice, posRef);
			items.push({ kind: 'POPUP', text, items: subItems });
		} else if (!text && cmdId === 0) {
			items.push({ kind: 'SEPARATOR' });
		} else {
			items.push({ kind: 'MENUITEM', text, id: String(cmdId), flags: [] });
		}
		if (isEnd) break;
	}
	return items;
}

function parsePeMenuExItems(slice, posRef) {
	const items = [];
	while (posRef.pos + 14 <= slice.length) {
		posRef.pos = (posRef.pos + 3) & ~3;
		if (posRef.pos + 14 > slice.length) break;
		const dwType = slice.readUInt32LE(posRef.pos);
		const dwId = slice.readUInt32LE(posRef.pos + 8);
		const bResInfo = slice.readUInt16LE(posRef.pos + 12);
		posRef.pos += 14;
		const { text, nextOffset } = readUtf16Z(slice, posRef.pos);
		posRef.pos = nextOffset;
		const isPopup = (bResInfo & 0x0001) !== 0;
		const isEnd = (bResInfo & 0x0080) !== 0;
		if (isPopup) {
			posRef.pos = ((posRef.pos + 3) & ~3) + 4; // dwHelpId
			const subItems = parsePeMenuExItems(slice, posRef);
			items.push({ kind: 'POPUP', text, items: subItems });
		} else if ((dwType & 0x0800) !== 0 || (!text && dwId === 0)) {
			items.push({ kind: 'SEPARATOR' });
		} else {
			items.push({ kind: 'MENUITEM', text, id: String(dwId), flags: [] });
		}
		if (isEnd) break;
	}
	return items;
}

function skipSzOrOrd(slice, pos) {
	if (pos + 2 > slice.length) return slice.length;
	const first = slice.readUInt16LE(pos);
	if (first === 0x0000) return pos + 2;
	if (first === 0xffff) return Math.min(slice.length, pos + 4);
	return readUtf16Z(slice, pos).nextOffset;
}

function readSzOrOrd(slice, pos) {
	if (pos + 2 > slice.length) return { value: '', nextOffset: slice.length };
	const first = slice.readUInt16LE(pos);
	if (first === 0x0000) return { value: '', nextOffset: pos + 2 };
	if (first === 0xffff) {
		const ord = pos + 4 <= slice.length ? slice.readUInt16LE(pos + 2) : 0;
		return { value: `#${ord}`, nextOffset: Math.min(slice.length, pos + 4) };
	}
	const { text, nextOffset } = readUtf16Z(slice, pos);
	return { value: text, nextOffset };
}

const DIALOG_CLASS_ORDINALS = {
	'#128': 'BUTTON',
	'#129': 'EDIT',
	'#130': 'STATIC',
	'#131': 'LISTBOX',
	'#132': 'SCROLLBAR',
	'#133': 'COMBOBOX',
};

function parsePeDialogResource(slice, id) {
	if (slice.length < 18) return null;
	const dlgVer = slice.readUInt16LE(0);
	const sig = slice.readUInt16LE(2);
	const isEx = dlgVer === 1 && sig === 0xffff;

	let style, count, x, y, width, height, pos;
	if (isEx) {
		if (slice.length < 26) return null;
		style = slice.readUInt32LE(12);
		count = slice.readUInt16LE(16);
		x = slice.readInt16LE(18);
		y = slice.readInt16LE(20);
		width = slice.readInt16LE(22);
		height = slice.readInt16LE(24);
		pos = 26;
	} else {
		style = slice.readUInt32LE(0);
		count = slice.readUInt16LE(8);
		x = slice.readInt16LE(10);
		y = slice.readInt16LE(12);
		width = slice.readInt16LE(14);
		height = slice.readInt16LE(16);
		pos = 18;
	}

	pos = skipSzOrOrd(slice, pos); // menu
	pos = skipSzOrOrd(slice, pos); // windowClass
	const cap = readUtf16Z(slice, pos);
	pos = cap.nextOffset;

	let font = '';
	if ((style & 0x40) !== 0 && pos + 2 <= slice.length) {
		const pt = slice.readUInt16LE(pos);
		pos += 2;
		if (isEx) pos += 4; // weight, italic, charset
		const fn = readUtf16Z(slice, pos);
		pos = fn.nextOffset;
		font = `${pt}, ${fn.text}`;
	}

	const controls = [];
	for (let c = 0; c < count; c++) {
		pos = (pos + 3) & ~3;
		if (isEx) {
			if (pos + 24 > slice.length) break;
			const cStyle = slice.readUInt32LE(pos + 8);
			const cx = slice.readInt16LE(pos + 12);
			const cy = slice.readInt16LE(pos + 14);
			const cw = slice.readInt16LE(pos + 16);
			const ch = slice.readInt16LE(pos + 18);
			const cid = slice.readUInt32LE(pos + 20);
			pos += 24;
			const cls = readSzOrOrd(slice, pos);
			pos = cls.nextOffset;
			const txt = readSzOrOrd(slice, pos);
			pos = txt.nextOffset;
			if (pos + 2 <= slice.length) {
				const extra = slice.readUInt16LE(pos);
				pos += 2 + extra;
			}
			controls.push({
				type: DIALOG_CLASS_ORDINALS[cls.value] || cls.value || 'CONTROL',
				text: txt.value,
				id: String(cid),
				x: cx,
				y: cy,
				width: cw,
				height: ch,
				style: `0x${cStyle.toString(16)}`,
			});
		} else {
			if (pos + 18 > slice.length) break;
			const cStyle = slice.readUInt32LE(pos);
			const cx = slice.readInt16LE(pos + 8);
			const cy = slice.readInt16LE(pos + 10);
			const cw = slice.readInt16LE(pos + 12);
			const ch = slice.readInt16LE(pos + 14);
			const cid = slice.readUInt16LE(pos + 16);
			pos += 18;
			const cls = readSzOrOrd(slice, pos);
			pos = cls.nextOffset;
			const txt = readSzOrOrd(slice, pos);
			pos = txt.nextOffset;
			if (pos + 2 <= slice.length) {
				const extra = slice.readUInt16LE(pos);
				pos += 2 + extra;
			}
			controls.push({
				type: DIALOG_CLASS_ORDINALS[cls.value] || cls.value || 'CONTROL',
				text: txt.value,
				id: String(cid),
				x: cx,
				y: cy,
				width: cw,
				height: ch,
				style: `0x${cStyle.toString(16)}`,
			});
		}
	}

	return {
		id,
		kind: isEx ? 'DIALOGEX' : 'DIALOG',
		file: '<pe-rsrc>',
		line: 0,
		caption: cap.text,
		x,
		y,
		width,
		height,
		style: `0x${style.toString(16)}`,
		font,
		controls,
	};
}

function normalizeHexVa(raw) {
	if (raw === undefined || raw === null || raw === '') return null;
	if (typeof raw === 'bigint') return `0x${raw.toString(16)}`;
	if (typeof raw === 'number' && Number.isFinite(raw)) return `0x${Math.trunc(raw).toString(16)}`;
	const s = String(raw).trim();
	if (!s) return null;
	return s.startsWith('0x') || s.startsWith('0X') ? `0x${s.slice(2).toLowerCase()}` : s;
}

function normalizeJumpTables(raw) {
	if (!Array.isArray(raw)) return null;
	return raw
		.filter((jt) => jt && typeof jt === 'object')
		.map((jt) => {
			const entry = {};
			const va = normalizeHexVa(jt.branch_va ?? jt.src_va ?? jt.va ?? jt.addr ?? jt.ea);
			if (va !== null) entry.va = va;
			if (Array.isArray(jt.targets)) {
				entry.targets = jt.targets.map((t) => normalizeHexVa(t)).filter((t) => t !== null);
			}
			if (typeof jt.size === 'number' && Number.isFinite(jt.size)) entry.size = jt.size;
			if (typeof jt.default === 'string' || typeof jt.default === 'number' || typeof jt.default === 'bigint') {
				const defVa = normalizeHexVa(jt.default);
				if (defVa !== null) entry.default = defVa;
			}
			return entry;
		});
}

function normalizeIatSyms(raw) {
	if (!Array.isArray(raw)) return null;
	return [...new Set(raw.map((s) => String(s || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

function computeDeltaDedupKey(machine, relocStrippedCfgHash, iatSyms) {
	if (!machine || !relocStrippedCfgHash) return null;
	const normMachine = String(machine).trim().toLowerCase();
	const normHash = String(relocStrippedCfgHash).trim().toLowerCase();
	if (!normMachine || !normHash) return null;
	const normSyms = normalizeIatSyms(iatSyms) || [];
	const canonical = JSON.stringify({
		machine: normMachine,
		reloc_stripped_cfg_hash: normHash,
		iat_syms: normSyms,
	});
	return {
		machine: normMachine,
		reloc_stripped_cfg_hash: normHash,
		iat_syms: normSyms,
		key: createHash('sha256').update(canonical).digest('hex'),
	};
}

function loadIdaFunctions(idaPath) {
	if (!idaPath) return [];
	const parsed = JSON.parse(readFileSync(idaPath, 'utf8'));
	const list = Array.isArray(parsed) ? parsed : (parsed.funcs || parsed.functions || []);
	return list
		.map((f) => {
			if (!f || typeof f !== 'object') return null;
			const va = normalizeHexVa(f.va ?? f.addr ?? f.ea);
			const rawName = String(f.name || f.symbol || '').trim();
			const name = rawName || (va ? `sub_${va.slice(2)}` : '');
			if (!name) return null;
			const sig = String(f.signature || f.prototype || `${name}()`).trim();
			const entry = {
				name,
				file: f.file || (va ? `ida:${va}` : '<ida-pro>'),
				line: Number(f.line || 0),
				signature: sig,
				isWndProc: Boolean(f.isWndProc) || isLikelyWndProc(name, sig),
			};
			if (va !== null) entry.va = va;
			if (typeof f.size === 'number' && Number.isFinite(f.size)) entry.size = f.size;
			if (typeof f.cfg_hash === 'string' && f.cfg_hash.trim()) entry.cfg_hash = f.cfg_hash.trim().toLowerCase();
			if (typeof f.reloc_stripped_cfg_hash === 'string' && f.reloc_stripped_cfg_hash.trim()) {
				entry.reloc_stripped_cfg_hash = f.reloc_stripped_cfg_hash.trim().toLowerCase();
			}
			const jumpTables = normalizeJumpTables(f.jump_tables);
			if (jumpTables !== null) entry.jump_tables = jumpTables;
			const iatSyms = normalizeIatSyms(f.iat_syms);
			if (iatSyms !== null) entry.iat_syms = iatSyms;
			return entry;
		})
		.filter(Boolean);
}

function extractPeLedger(buf, binary, sourceKind, sourcePath, idaFuncsPath) {
	const pe = parsePeBinary(buf);
	const idaFuncs = loadIdaFunctions(idaFuncsPath);
	const rawFunctions = idaFuncs.length > 0 ? idaFuncs : pe.exportedFunctions;
	const functions = rawFunctions.map((fn) => {
		const hashSource = fn.reloc_stripped_cfg_hash || null;
		const dedup = hashSource
			? computeDeltaDedupKey(pe.meta.machine, hashSource, fn.iat_syms || [])
			: null;
		if (!dedup) return fn;
		return { ...fn, deltaDedup: dedup };
	});

	// Collect numeric menu command IDs from RT_MENU into commandIds
	const cmdSet = new Map();
	const walkMenu = (items) => {
		for (const item of items) {
			if (item.kind === 'MENUITEM' && item.id) {
				const num = /^\d+$/.test(item.id) ? Number(item.id) : null;
				if (!cmdSet.has(item.id)) {
					cmdSet.set(item.id, {
						id: item.id,
						numericValue: num,
						sites: [{ file: '<pe-rsrc>', line: 0, handler: null, kind: 'RT_MENU' }],
					});
				}
			} else if (item.kind === 'POPUP' && item.items) {
				walkMenu(item.items);
			}
		}
	};
	for (const m of pe.menus) walkMenu(m.items || []);

	const commandIds = [...cmdSet.values()].sort((a, b) => a.id.localeCompare(b.id));
	const totalImports = pe.imports.reduce((sum, imp) => sum + imp.functions.length, 0);
	const hashedFunctions = functions.filter((f) => Boolean(f.deltaDedup?.key)).length;
	const uniqueDedupKeys = new Set(functions.map((f) => f.deltaDedup?.key).filter(Boolean)).size;
	const idaCfgFunctions = functions.filter((f) => Boolean(f.cfg_hash || f.reloc_stripped_cfg_hash)).length;

	return {
		schemaVersion: 2,
		binary,
		sourceKind,
		sourcePath,
		idaAttached: idaFuncs.length > 0,
		generatedAt: new Date().toISOString(),
		pe: pe.meta,
		deltaDedup: {
			schema: ['machine', 'reloc_stripped_cfg_hash', 'iat_syms'],
			algorithm: 'sha256',
			hashedFunctions,
			uniqueKeys: uniqueDedupKeys,
			totalFunctions: functions.length,
		},
		summary: {
			sourceFiles: 0,
			rcFiles: 0,
			functions: functions.length,
			idaCfgFunctions,
			hashedFunctions,
			wndProcs: functions.filter((f) => f.isWndProc).length,
			wmMessages: 0,
			commandIds: commandIds.length,
			dialogs: pe.dialogs.length,
			menus: pe.menus.length,
			menuItems: countMenuItems(pe.menus),
			strings: pe.strings.length,
			imports: totalImports,
		},
		functions,
		wmMessages: [],
		commandIds,
		resources: {
			dialogs: pe.dialogs,
			menus: pe.menus,
			strings: pe.strings,
		},
		imports: pe.imports,
	};
}

function readVabBinaries(vabArg, bundlesDir) {
	let vabPath = vabArg;
	if (!existsSync(vabPath)) {
		const candidate = join(bundlesDir, vabArg.endsWith('.vab') ? vabArg : `${vabArg}.vab`);
		if (existsSync(candidate)) {
			vabPath = candidate;
		} else {
			const idxPath = join(bundlesDir, 'index.json');
			if (existsSync(idxPath)) {
				const idx = JSON.parse(readFileSync(idxPath, 'utf8'));
				const entry = idx.bundles?.[vabArg];
				if (entry?.url) {
					vabPath = join(ROOT, 'public', entry.url.replace(/^\//, ''));
				}
			}
		}
	}
	if (!existsSync(vabPath)) {
		throw new Error(`VAB bundle not found: ${vabArg}`);
	}

	const raw = readFileSync(vabPath);
	if (raw.length < 8 || raw.subarray(0, 4).toString('ascii') !== 'VAB1') {
		throw new Error(`Invalid VAB1 magic in ${vabPath}`);
	}
	const headerLen = raw.readUInt32LE(4);
	const header = JSON.parse(raw.subarray(8, 8 + headerLen).toString('utf8'));
	const payloadStart = 8 + headerLen;
	const bins = [];

	for (const entry of header.entries || []) {
		if (entry.kind !== 'bin') continue;
		const slice = raw.subarray(payloadStart + entry.offset, payloadStart + entry.offset + entry.size);
		const bytes = entry.encoding === 'br' ? brotliDecompressSync(slice) : slice;
		bins.push({ entry, bytes, vabPath });
	}
	return bins;
}

// --- CLI Driver ---

function parseArgs(argv) {
	const opts = {
		help: false,
		nt51Core: false,
		nt51Specs: [],
		pePath: null,
		vabId: null,
		binary: null,
		idaFuncs: null,
		outDir: DEFAULT_OUT_DIR,
		nt51Root: DEFAULT_NT51_ROOT,
		bundlesDir: DEFAULT_BUNDLES_DIR,
	};
	for (const arg of argv) {
		if (arg === '--help' || arg === '-h') opts.help = true;
		else if (arg === '--nt51-core') opts.nt51Core = true;
		else if (arg.startsWith('--nt51=')) opts.nt51Specs.push(arg.slice('--nt51='.length));
		else if (arg.startsWith('--pe=')) opts.pePath = arg.slice('--pe='.length);
		else if (arg.startsWith('--vab=')) opts.vabId = arg.slice('--vab='.length);
		else if (arg.startsWith('--binary=')) opts.binary = arg.slice('--binary='.length);
		else if (arg.startsWith('--ida-funcs=')) opts.idaFuncs = arg.slice('--ida-funcs='.length);
		else if (arg.startsWith('--out-dir=')) opts.outDir = resolve(arg.slice('--out-dir='.length));
		else if (arg.startsWith('--nt51-root=')) opts.nt51Root = resolve(arg.slice('--nt51-root='.length));
		else if (arg.startsWith('--bundles-dir=')) opts.bundlesDir = resolve(arg.slice('--bundles-dir='.length));
	}
	return opts;
}

function printUsage(stream = process.stdout) {
	stream.write(
		[
			'Usage: node tooling/port-pipeline/extract-ledger.mjs <mode> [options]',
			'',
			'Modes:',
			'  --nt51-core                 Extract ledgers for core NT 5.1 components',
			'  --nt51=<binary>:<path>      Extract ledger from an NT 5.1 source directory',
			'  --pe=<path>                 Extract PE ledger (sha256, machine, timeDateStamp, sizeOfImage, imageBase)',
			'  --vab=<bundle-id|path>      Extract PE ledger(s) from a VAB1 app bundle',
			'',
			'Options:',
			'  --binary=<name>             Override output binary name',
			'  --ida-funcs=<path>          Optional IDA JSON ({ va, size, cfg_hash, reloc_stripped_cfg_hash, jump_tables, iat_syms })',
			'  --out-dir=<dir>             Output directory (default: tooling/port-ledgers)',
			'  --nt51-root=<dir>           NT 5.1 source root',
			'  --bundles-dir=<dir>         VAB1 bundles directory',
			'  --help, -h                  Show this help and exit',
			'',
			'Delta-dedup cache key schema (per PE function with reloc_stripped_cfg_hash):',
			'  sha256(canonical_json({ machine, reloc_stripped_cfg_hash, iat_syms }))',
			'',
		].join('\n'),
	);
}

function writeLedger(outDir, ledger) {
	mkdirSync(outDir, { recursive: true });
	const outPath = join(outDir, `${ledger.binary.toLowerCase()}.json`);
	writeFileSync(outPath, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
	return outPath;
}

function printLedgerSummary(ledger, outPath) {
	const s = ledger.summary;
	console.log(
		`[ledger] ${ledger.binary.padEnd(14)} funcs=${String(s.functions).padStart(4)} ` +
		`wndprocs=${String(s.wndProcs).padStart(2)} wm=${String(s.wmMessages).padStart(3)} ` +
		`cmds=${String(s.commandIds).padStart(3)} dlgs=${String(s.dialogs).padStart(2)} ` +
		`menus=${String(s.menus).padStart(2)}(${s.menuItems} items) -> ${relative(ROOT, outPath)}`,
	);
}

function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		printUsage(process.stdout);
		return;
	}
	const tasks = [];

	if (opts.nt51Core) {
		for (const comp of NT51_CORE_COMPONENTS) {
			tasks.push({
				kind: 'nt51',
				binary: comp.binary,
				srcDir: join(opts.nt51Root, comp.relPath),
			});
		}
	}

	for (const spec of opts.nt51Specs) {
		const sep = spec.indexOf(':');
		if (sep === -1) {
			throw new Error(`Invalid --nt51 spec "${spec}". Expected --nt51=<binary>:<path>`);
		}
		const binary = spec.slice(0, sep);
		const rawPath = spec.slice(sep + 1);
		const srcDir = rawPath.startsWith('/') ? rawPath : join(opts.nt51Root, rawPath);
		tasks.push({ kind: 'nt51', binary, srcDir });
	}

	if (opts.pePath) {
		const peAbs = resolve(opts.pePath);
		const binary = opts.binary || basename(peAbs).toLowerCase();
		const buf = readFileSync(peAbs);
		const ledger = extractPeLedger(buf, binary, 'pe-rsrc', peAbs, opts.idaFuncs);
		const outPath = writeLedger(opts.outDir, ledger);
		printLedgerSummary(ledger, outPath);
	}

	if (opts.vabId) {
		const bins = readVabBinaries(opts.vabId, opts.bundlesDir);
		const target = opts.binary
			? bins.filter((b) => b.entry.name.toLowerCase() === opts.binary.toLowerCase())
			: bins.filter((b) => /\.exe$/i.test(b.entry.name));
		const selected = target.length > 0 ? target : bins;
		for (const bin of selected) {
			const binary = (opts.binary || bin.entry.name).toLowerCase();
			const ledger = extractPeLedger(bin.bytes, binary, 'vab-pe', `${bin.vabPath}#${bin.entry.name}`, opts.idaFuncs);
			const outPath = writeLedger(opts.outDir, ledger);
			printLedgerSummary(ledger, outPath);
		}
	}

	for (const task of tasks) {
		const ledger = extractNt51Ledger(task.binary, task.srcDir);
		const outPath = writeLedger(opts.outDir, ledger);
		printLedgerSummary(ledger, outPath);
	}

	if (!opts.nt51Core && opts.nt51Specs.length === 0 && !opts.pePath && !opts.vabId) {
		console.error('Usage: node tooling/port-pipeline/extract-ledger.mjs --nt51-core | --nt51=<bin>:<dir> | --pe=<path> | --vab=<id>');
		process.exit(1);
	}
}

main();
