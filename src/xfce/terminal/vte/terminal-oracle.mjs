// Differential harness: runs one op script against the JS VTE model and the
// real VteTerminal (terminal-oracle.cc, built by build-terminal-oracle.sh)
// and returns both output line lists. Ops are one per line; byte strings are
// hex so the oracle reads them with sscanf.
import { resolve } from 'node:path';
import { writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

// node --experimental-transform-types runs the TS sources directly; plain
// node uses the tsc output build-terminal-oracle.sh writes.
const ts = process.execArgv.includes('--experimental-transform-types');
const src = ts ? new URL('./', import.meta.url).href : new URL('../../../../.parity/terminal-oracle/js/', import.meta.url).href;
const ext = ts ? '.ts' : '.js';
const { Terminal } = await import(src + 'vte' + ext);
const { vteRegexNewForSearch, vteRegexNewForMatch, pcre2Compile, pcre2Match } = await import(src + 'regex' + ext);
const { appendToString } = await import(src + 'vteunistr' + ext);
export { Terminal };

const enc = new TextEncoder();
export const hex = s => s === '' ? '-' : Buffer.from(typeof s === 'string' ? enc.encode(s) : s).toString('hex');
const unhex = h => h === '-' ? new Uint8Array() : Uint8Array.from(Buffer.from(h, 'hex'));

// combining sequences print as their code points, as in the oracle
const cString = c => c < 0x80000000 ? String(c) : Array.from(appendToString(c), ch => ch.codePointAt(0)).join('+');
function cellString(c) {
	return [cString(c.c), c.attr.attr >>> 0, c.attr.colors(), c.attr.hyperlinkIdx].join(',');
}
function rowString(r) {
	return [`${r.len}:${Number(r.attr.softWrapped)}:${r.attr.bidiFlags}`,
		...r.cells.slice(0, r.len).map(cellString)].join(';');
}
function screenDump(t, s) {
	const ring = s.rowData, rows = [];
	for (let i = ring.delta(); i < ring.next(); i++) rows.push(rowString(ring.index(i)));
	const v = s.saved;
	return {
		cur: [s.cursor.row, s.cursor.col, Number(s.advanced)], ins: s.insertDelta, sd: s.scrollDelta,
		ring: [ring.delta(), ring.length(), ring.next()],
		saved: [v.row, v.col, Number(v.advanced), Number(v.reverse), Number(v.origin), cellString(v.defaults),
			cellString(v.colorDefaults), Number(v.replacements[0]), Number(v.replacements[1]), v.replacement],
		rows,
	};
}
function dump(t, out) {
	const tabs = [];
	for (let i = 0; i < t.columns; i++) if (t.tabstops.get(i)) tabs.push(i);
	const palette = [];
	for (let i = 0; i < 263; i++) {
		const c = t.palette.getSourceColor(i, 0);
		if (c) palette.push(i + ':' + [c.red, c.green, c.blue].map(x => x.toString(16).padStart(4, '0')).join(''));
	}
	const r = t.region;
	return {
		size: [t.columns, t.rows], alt: Number(t.screen === t.alternate),
		normal: screenDump(t, t.normal), alternate: screenDump(t, t.alternate),
		modes: [t.modesEcma.getModes(), t.modesPrivate.getModes()], region: [r.top, r.bottom, r.left, r.right], tabs,
		defaults: cellString(t.defaults), colorDefaults: cellString(t.colorDefaults),
		charsets: [Number(t.replacements[0]), Number(t.replacements[1]), t.replacement], cursorStyle: t.cursorStyle,
		lastGraphic: t.lastGraphic, title: t.windowTitle, titleStack: [...t.titleStack],
		cwd: t.currentDirectoryUri, cwf: t.currentFileUri, palette,
		replies: out.replies, events: out.events.join(','),
	};
}
function selection(t) {
	const s = t.selection.resolved;
	return {
		has: Number(t.getHasSelection()),
		span: s ? [s.start.row, s.start.col, s.end.row, s.end.col] : [-1, -1, -1, -1],
		text: t.getTextSelected('text') ?? '', html: t.getTextSelected('html') ?? '',
	};
}

export function runJs(ops) {
	const lines = [];
	let t, out;
	const dec = new TextDecoder();
	for (const line of ops) {
		const op = line[0], args = line.slice(1).trim().split(/\s+/).filter(Boolean), num = args.map(Number);
		switch (op) {
			case 'n':
				out = { replies: '', events: [] };
				t = new Terminal(num[0], num[1], num[2], {
					send: b => { out.replies += dec.decode(b); },
					bell: () => out.events.push('bell'),
					windowTitleChanged: () => out.events.push('title'),
					currentDirectoryUriChanged: () => out.events.push('cwd'),
					currentFileUriChanged: () => out.events.push('cwf'),
					contentsChanged: () => out.events.push('contents'),
					cursorMoved: () => out.events.push('cursor'),
					selectionChanged: () => out.events.push('selection'),
					resizeWindow: (c, r) => out.events.push(`resize ${c} ${r}`),
					hyperlinkHoverUriChanged: uri => out.events.push('hover ' + (uri ?? '-')),
				});
				break;
			case 'f': t.feed(unhex(args[0])); break;
			case 'K': t.feedChild(unhex(args[0])); break;
			case 'z': t.setSize(num[0], num[1]); break;
			case 'k': t.setScrollbackLines(num[0]); break;
			case 'w': t.setRewrapOnResize(Boolean(num[0])); break;
			case 'h': t.setAllowHyperlink(Boolean(num[0])); break;
			case 'c': t.cellWidth = t.cellWidthUnscaled = num[0]; t.cellHeight = t.cellHeightUnscaled = num[1]; break;
			case 'a': t.setAllocation(num[0], num[1]); break;
			case 'F': t.setHasFocus(Boolean(num[0])); break;
			case 'v': t.setScrollValue(num[0]); break;
			case 'd': lines.push(JSON.stringify(dump(t, out))); out.replies = ''; out.events = []; break;
			case 'T': lines.push(JSON.stringify({
				text: t.getTextRangeFormat('text', num[0], num[1], num[2], num[3]) ?? '',
				html: t.getTextRangeFormat('html', num[0], num[1], num[2], num[3]) ?? '',
			})); break;
			case 'g': {
				const pattern = dec.decode(unhex(args[0]));
				let regex;
				try { regex = pattern === '' ? undefined : vteRegexNewForSearch(pattern, num[1]); }
				catch (e) { lines.push(JSON.stringify({ error: e.message })); break; }
				t.searchSetRegex(regex, 0);
				lines.push(JSON.stringify({ ok: 1 }));
				break;
			}
			case 'W': t.searchSetWrapAround(Boolean(num[0])); break;
			case 'N': lines.push(JSON.stringify({ found: Number(t.searchFindNext()) })); lines.push(JSON.stringify(selection(t))); break;
			case 'P': lines.push(JSON.stringify({ found: Number(t.searchFindPrevious()) })); lines.push(JSON.stringify(selection(t))); break;
			case 'A': t.selectAll(); lines.push(JSON.stringify(selection(t))); break;
			case 'U': t.unselectAll(); lines.push(JSON.stringify(selection(t))); break;
			case 'S': lines.push(JSON.stringify(selection(t))); break;
			case 'R': t.resetFromApi(Boolean(num[0]), Boolean(num[1])); break;
			case 'r': {
				const pattern = dec.decode(unhex(args[0]));
				let regex;
				try { regex = vteRegexNewForMatch(pattern, num[1]); }
				catch (e) { lines.push(JSON.stringify({ error: e.message })); break; }
				lines.push(JSON.stringify({ tag: t.matchAddRegex(regex, 0) }));
				break;
			}
			case 'X': t.matchRemove(num[0]); break;
			case 'm': {
				const m = t.matchCheck(num[0], num[1]);
				lines.push(JSON.stringify({ match: m?.match ?? '', tag: m ? m.tag : -1 }));
				break;
			}
			case 'x': t.setWordCharExceptionsString(dec.decode(unhex(args[0]))); break;
			case 'e': {
				const r = t.setEncoding(dec.decode(unhex(args[0])));
				lines.push(JSON.stringify({ ok: Number(r.ok), encoding: t.getEncoding(), error: r.error ?? '' }));
				break;
			}
			case 'B': t.setBoldIsBright(Boolean(num[0])); break;
			case 'Y': t.setCjkAmbiguousWidth(num[0]); break;
			case 'o': t.setScrollOnOutput(Boolean(num[0])); break;
			case 'q': t.setAudibleBell(Boolean(num[0])); break;
			case 'I': t.setInputEnabled(Boolean(num[0])); break;
			case 'p': {
				const pattern = dec.decode(unhex(args[0])), subject = Array.from(dec.decode(unhex(args[2])), c => c.codePointAt(0));
				let code;
				try { code = pcre2Compile(pattern, num[1] | 0x80000 | (num[1] & 0x80000 ? 0x40000000 : 0) | 0x100000 | 0x800000); }
				catch (e) { lines.push(JSON.stringify({ rc: 'compile', offset: new TextEncoder().encode(String.fromCodePoint(...Array.from(pattern, c => c.codePointAt(0)).slice(0, e.offset))).length })); break; }
				const r = pcre2Match(code, subject, subject.length, num[3], num[4], { matchLimit: 65536, depthLimit: 64 });
				const rc = r.rc > 0 ? r.ovector.reduce((n, v, i) => (i % 2 === 0 && v >= 0 ? i / 2 + 1 : n), 0) : r.rc;
				lines.push(JSON.stringify({ rc, ovector: r.rc > 0 ? r.ovector.slice(0, rc * 2) : [] }));
				break;
			}
			case 'Z': {
				const v = num[1];
				switch (args[0]) {
					case 'font_scale': t.setFontScale(v); break;
					case 'cell_width_scale': t.setCellWidthScale(v); break;
					case 'cell_height_scale': t.setCellHeightScale(v); break;
					case 'cursor_shape': t.setCursorShape(v); break;
					case 'cursor_blink_mode': t.setCursorBlinkMode(v); break;
					case 'text_blink_mode': t.setTextBlinkMode(v); break;
					case 'backspace_binding': t.setBackspaceBinding(v); break;
					case 'delete_binding': t.setDeleteBinding(v); break;
					case 'allow_bold': t.setAllowBold(Boolean(v)); break;
					case 'mouse_autohide': t.setMouseAutohide(Boolean(v)); break;
					case 'scroll_on_keystroke': t.setScrollOnKeystroke(Boolean(v)); break;
					case 'enable_sixel': t.setEnableSixel(Boolean(v)); break;
					case 'word_char_exceptions_null': t.setWordCharExceptionsString(null); break;
					default: throw Error('unknown setting ' + args[0]);
				}
				break;
			}
			case 'H': {
				const col = Math.trunc(num[0] / t.cellWidth), row = t.pixelToRow(num[1]);
				const visible = num[0] >= 0 && num[1] >= 0 && num[0] < t.viewUsableWidth && num[1] < t.viewUsableHeight;
				t.hyperlinkHiliteUpdate(visible ? { row, col } : undefined);
				lines.push(JSON.stringify({ hoverIdx: t.hyperlinkHoverIdx }));
				break;
			}
			case 'L': lines.push(JSON.stringify({ uri: t.hyperlinkCheck(num[0], num[1]) ?? null })); break;
			case 'G': lines.push(JSON.stringify({
				word: t.getWordCharExceptions() ?? null, fontScale: t.fontScale, cellWidthScale: t.cellWidthScale, cellHeightScale: t.cellHeightScale,
				cursorShape: t.cursorShape, cursorBlinkMode: t.cursorBlinkMode, textBlinkMode: t.textBlinkMode, backspace: t.backspaceBinding, delete: t.deleteBinding,
				allowBold: Number(t.allowBold), boldIsBright: Number(t.boldIsBright), audibleBell: Number(t.audibleBell), mouseAutohide: Number(t.mouseAutohide),
				scrollOnKeystroke: Number(t.scrollOnKeystroke), scrollOnOutput: Number(t.scrollOnOutput), rewrap: Number(t.rewrapOnResize), inputEnabled: Number(t.inputEnabled),
				sixel: Number(t.getEnableSixel()), cjk: t.ambiguousWidth, scrollback: t.scrollbackLines, decscusrShape: t.decscusrCursorShape(), decscusrBlink: t.decscusrCursorBlink(),
				cursorBlinks: Number(t.cursorBlinks), hasSelection: Number(t.getHasSelection()), columns: t.columns, rows: t.rows,
			})); break;
			case '#': break;
			default: throw Error('unknown op ' + op);
		}
	}
	return lines;
}

export function runOracle(ops) {
	const dir = resolve('.parity/terminal-oracle');
	mkdirSync(dir, { recursive: true });
	const text = ops.join('\n') + '\n';
	const input = resolve(dir, 'input-' + createHash('sha1').update(text).digest('hex').slice(0, 12) + '.txt');
	writeFileSync(input, text);
	const r = spawnSync(process.execPath, [resolve(dir, 'oracle.cjs'), input], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
	if (r.status !== 0) throw Error('oracle failed: ' + r.stderr);
	unlinkSync(input);
	return r.stdout.trimEnd().split('\n');
}

// Builds an op list; feed() takes JS strings (UTF-8 encoded) or byte arrays.
export class Script {
	constructor(columns = 80, rows = 24, scrollback = 100) { this.ops = [`n ${columns} ${rows} ${scrollback}`]; }
	op(s) { this.ops.push(s); return this; }
	feed(s) { return this.op('f ' + hex(s)); }
	dump() { return this.op('d'); }
	feedDump(s) { return this.feed(s).dump(); }
}

// Compares field by field so a failure names the first differing key.
export function compare(assert, ops) {
	const actual = runJs(ops), expected = runOracle(ops);
	assert.equal(actual.length, expected.length, 'output line count');
	for (let i = 0; i < expected.length; i++) {
		const a = JSON.parse(actual[i]), e = JSON.parse(expected[i]);
		for (const key of new Set([...Object.keys(e), ...Object.keys(a)]))
			assert.deepEqual(a[key], e[key], `output ${i} field ${key}`);
	}
}

// Seeded random streams over the fragments of the corpus tests. BEL is left
// out: its 100 ms rate limit makes the bell signal depend on timing.
export function fuzz(seed, columns, rows, steps) {
	let x = seed >>> 0;
	const rand = (n) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x % n; };
	const num = () => [0, 1, 2, 3, 5, 8, 13, 40, 300][rand(9)];
	const p = () => rand(4) === 0 ? '' : String(num());
	const pick = (a) => a[rand(a.length)];
	const text = ['a', 'xyz', 'hello world', '中', '́', '\u{1f600}', '\t', 'é', 'ab中cd', '\x1b(0lqk\x1b(B'];
	const csi = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'P', 'S', 'T', 'X', 'Z', '@', '`', 'a', 'b', 'd', 'e', 'f', 'g', 'r', 's', 'u', ' @', ' A', "'}", "'~"];
	const modes = ['?6', '?7', '?25', '?69', '?1049', '?47', '?1047', '?1048', '4', '?5', '?2004', '?1000', '?1006', '?3', '?40'];
	const s = new Script(columns, rows, 20);
	for (let i = 0; i < steps; i++) {
		let f;
		switch (rand(12)) {
			case 0: case 1: case 2: f = pick(text).repeat(1 + rand(4)); break;
			case 3: f = '\r\n'; break;
			case 4: f = pick(['\r', '\n', '\b', '\x1bD', '\x1bM', '\x1bE', '\x1b7', '\x1b8', '\x1bH', '\x1b6', '\x1b9', '\x1b#8', '\x0e', '\x0f', '\x1bc']); break;
			case 5: case 6: f = '\x1b[' + p() + (rand(2) ? ';' + p() : '') + pick(csi); break;
			case 7: f = '\x1b[' + pick(modes) + pick(['h', 'l', 's', 'r', '$p']); break;
			case 8: f = '\x1b[' + [p(), p(), p()].join(';') + 'm'; break;
			case 9: f = '\x1b[' + '38;5;' + num() + ';48;2;' + num() + ';' + num() + ';' + num() + 'm'; break;
			case 10: f = pick(['\x1b]2;t' + rand(9) + '\x07', '\x1b[22t', '\x1b[23t', '\x1b[6n', '\x1b[?6n', '\x1b]7;file:///d' + rand(9) + '\x1b\\', '\x1b[18t', '\x1bP$qr' + '\x1b\\', '\x1b[3J']); break;
			default: f = '\x1b[' + p() + ';' + p() + pick(['r', 's', 'H']); break;
		}
		s.feed(f);
		if (rand(6) === 0) s.dump();
		if (rand(40) === 0) s.op(`z ${2 + rand(columns + 4)} ${1 + rand(rows + 3)}`);
	}
	return s.dump();
}
