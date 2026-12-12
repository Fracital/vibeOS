// imm32.dll and usp10.dll exports that no other handler takes.
//
// imm32: a US English machine with no IME installed. The keyboard layout is not
// an IME layout, so the IME calls (configure, escape, composition strings,
// properties) answer as imm32 does when it finds no IME for the layout, while
// the input context still keeps its COMPOSITIONFORM and the system keeps the IME
// hot key table, persisted under HKCU\Control Panel\Input Method\Hot Keys.
//
// usp10: Uniscribe for the simple scripts. ScriptItemize splits text into runs by
// script and bidi embedding level, ScriptShape maps characters one to one onto
// the selected font's glyphs (reversed for right-to-left runs), ScriptPlace takes
// advances from the font's ABC widths, and ScriptBreak marks the SCRIPT_LOGATTR
// stops. A SCRIPT_CACHE handle keeps the glyphs and widths already read per font.

import { CoverageCall, def } from './apiCoverageCore';
import { RegValueType } from '../types';

const IMM = 'imm32.dll';
const USP = 'usp10.dll';
const G32 = 'gdi32.dll';

// ---------------------------------------------------------------------------
// imm32

const VK_PROCESSKEY = 0xe5;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_HOTKEY_ALREADY_REGISTERED = 1409;
const ERROR_HOTKEY_NOT_REGISTERED = 1419;

// an IME keyboard layout has 0xE000 to 0xEFFF in its high word; none is installed
const isImeLayout = (hkl: number): boolean => (hkl >>> 28) === 0xe;

// COMPOSITIONFORM { DWORD dwStyle; POINT ptCurrentPos; RECT rcArea; } per input context
const compForms = new Map<number, Uint8Array>();

def(IMM, 'ImmSetCompositionWindow', 2, (c) => {
	const [himc, p] = [c.arg(0), c.arg(1)];
	if (himc === 0 || p === 0) return c.ret(0);
	compForms.set(himc, new Uint8Array(c.mem.readBytes(p, 28)));
	c.ret(1);
});

def(IMM, 'ImmGetCompositionWindow', 2, (c) => {
	const [himc, p] = [c.arg(0), c.arg(1)];
	const form = compForms.get(himc);
	if (himc === 0 || !form || p === 0) return c.ret(0);
	c.mem.writeBytes(p, form);
	c.ret(1);
});

// no IME has a composition string to replace
def(IMM, 'ImmSetCompositionStringW', 6, (c) => c.ret(0));

// the IME converted no key, so the saved virtual key is VK_PROCESSKEY
def(IMM, 'ImmGetVirtualKey', 1, (c) => c.ret(VK_PROCESSKEY));

// IGP_* queries need the IME's IMEINFO; a layout without an IME has none
def(IMM, 'ImmGetProperty', 2, (c) => c.ret(0));

// ImmEscape(hKL, hIMC, uSubFunc, lpData): no IME takes the escape
def(IMM, ['ImmEscapeA', 'ImmEscapeW'], 4, (c) => c.ret(0));

// ImmConfigureIME(hKL, hWnd, dwMode, lpData): an invalid window fails first; a
// valid one finds no IME configuration dialog to show for the layout
def(IMM, ['ImmConfigureIMEW', 'ImmConfigureIMEA'], 4, (c) => c.ret(0));

interface ImeHotKey {
	modifiers: number;
	vkey: number;
	hkl: number;
}

const HOTKEY_REG = 'HKCU\\Control Panel\\Input Method\\Hot Keys';
const MOD_VALID = 0x0f | 0xc000 | 0x0800 | 0x0400; // ALT CONTROL SHIFT WIN, LEFT/RIGHT, ON_KEYUP, IGNORE_ALL
let hotKeys: Map<number, ImeHotKey> | null = null;

const registry = (c: CoverageCall) => c.host.kernel.registry;

const regDword = (v: { data: unknown } | null): number | null => {
	if (!v) return null;
	const d = v.data;
	if (d instanceof Uint8Array && d.length >= 4) return (d[0] | (d[1] << 8) | (d[2] << 16) | (d[3] << 24)) >>> 0;
	if (typeof d === 'number') return d >>> 0;
	return null;
};

// the table starts from what the user's registry saved (a US English system
// preloads no Far East layout, so no default hot key is added)
function hotKeyTable(c: CoverageCall): Map<number, ImeHotKey> {
	if (hotKeys) return hotKeys;
	hotKeys = new Map();
	const reg = registry(c);
	for (const sub of reg.enumSubKeys(HOTKEY_REG) ?? []) {
		const id = parseInt(sub, 16);
		if (!Number.isFinite(id)) continue;
		const key = `${HOTKEY_REG}\\${sub}`;
		const vk = regDword(reg.queryValue(key, 'Virtual Key'));
		const mod = regDword(reg.queryValue(key, 'Key Modifiers'));
		const hkl = regDword(reg.queryValue(key, 'Target IME')) ?? 0;
		if (vk === null || mod === null || (vk & 0xff) === 0) continue;
		hotKeys.set(id >>> 0, { modifiers: mod, vkey: vk, hkl });
	}
	return hotKeys;
}

const dwordBytes = (v: number): Uint8Array => new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, v >>> 24]);

// language a hot key id belongs to (IME_CHOTKEY 0x10, JHOTKEY 0x30, KHOTKEY 0x50, THOTKEY 0x70)
const hotKeyLang = (id: number): number => (id >= 0x10 && id <= 0x7f ? id & 0xf0 : 0);

def(IMM, 'ImmGetHotKey', 4, (c) => {
	const [id, pMod, pVk, pHkl] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	if (pMod === 0 || pVk === 0) return c.ret(0);
	const hk = hotKeyTable(c).get(id);
	if (!hk) return c.fail(ERROR_HOTKEY_NOT_REGISTERED);
	if (pHkl !== 0) c.mem.writeU32(pHkl, hk.hkl);
	else if (hk.hkl !== 0) return c.fail(ERROR_INVALID_PARAMETER);
	c.mem.writeU32(pMod, hk.modifiers);
	c.mem.writeU32(pVk, hk.vkey);
	c.ret(1);
});

// ImmSetHotKey(dwID, uModifiers, uVKey, hKL): a zero uVKey removes the hot key
def(IMM, 'ImmSetHotKey', 4, (c) => {
	const [id, mod, vk, hkl] = [c.arg(0), c.arg(1), c.arg(2), c.arg(3)];
	const table = hotKeyTable(c);
	const reg = registry(c);
	const key = `${HOTKEY_REG}\\${id.toString(16).padStart(8, '0')}`;
	if (vk === 0) {
		if (!table.has(id)) return c.fail(ERROR_INVALID_PARAMETER);
		table.delete(id);
		reg.deleteKey(key);
		return c.ret(1);
	}
	if (mod & ~MOD_VALID) return c.fail(ERROR_INVALID_PARAMETER);
	// the IME switch range takes an IME layout, the others none
	const direct = id >= 0x100 && id <= 0x11f;
	if (direct ? !isImeLayout(hkl) : hkl !== 0) return c.fail(ERROR_INVALID_PARAMETER);
	// Korean IME hot keys are never registered, and VK_PACKET is not a hot key
	if ((id >= 0x50 && id <= 0x52) || (vk & 0xffff) === 0xe7) return c.ret(0);
	for (const [other, hk] of table) {
		if (
			other !== id &&
			hk.vkey === vk &&
			(hk.modifiers & 0x0f) === (mod & 0x0f) &&
			(hk.modifiers & 0xc000) === (mod & 0xc000) &&
			hotKeyLang(other) === hotKeyLang(id)
		)
			return c.fail(ERROR_HOTKEY_ALREADY_REGISTERED);
	}
	table.set(id, { modifiers: mod, vkey: vk, hkl });
	reg.setValue(key, 'Virtual Key', { type: RegValueType.REG_BINARY, data: dwordBytes(vk) });
	reg.setValue(key, 'Key Modifiers', { type: RegValueType.REG_BINARY, data: dwordBytes(mod) });
	reg.setValue(key, 'Target IME', { type: RegValueType.REG_BINARY, data: dwordBytes(hkl) });
	c.ret(1);
});

// ---------------------------------------------------------------------------
// usp10 scripts: the ids ScriptItemize puts in SCRIPT_ANALYSIS.eScript, with the
// SCRIPT_PROPERTIES ScriptGetProperties reports for each

const S_OK = 0;
const S_FALSE = 1;
const E_INVALIDARG = 0x8007_0057;
const E_OUTOFMEMORY = 0x8007_000e;
const E_PENDING = 0x8000_000a;

const SC = {
	UNDEFINED: 0,
	LATIN: 1,
	CONTROL: 2,
	NUMERIC: 3,
	NEUTRAL: 4,
	ARABIC: 5,
	ARABIC_NUMERIC: 6,
	HEBREW: 7,
	GREEK: 8,
	CYRILLIC: 9,
	THAI: 10,
	DEVANAGARI: 11,
	HAN: 12,
	HANGUL: 13,
	KANA: 14,
	ARMENIAN: 15,
	GEORGIAN: 16,
	SYRIAC: 17,
	THAANA: 18,
} as const;

// [langid, flags1 bits above langid, charset, flags2]: fNumeric 1, fComplex 2,
// fNeedsWordBreaking 4, fNeedsCaretInfo 8 (bits 16-19 of the first DWORD), then
// the charset byte, then fControl 1 (bit 28); flags2 bit 2 fAmbiguousCharSet
const SCRIPT_PROPS: ReadonlyArray<[number, number, number, number]> = [
	[0x00, 0, 1, 0], // undefined
	[0x09, 0, 0, 0], // Latin
	[0x00, 0, 0, 0], // control (fControl set below)
	[0x09, 1, 0, 0], // numeric
	[0x00, 0, 0, 0], // neutral
	[0x01, 2 | 8, 178, 0], // Arabic
	[0x01, 1 | 2, 178, 0], // Arabic numeric
	[0x0d, 2 | 8, 177, 0], // Hebrew
	[0x08, 0, 161, 0], // Greek
	[0x19, 0, 204, 0], // Cyrillic
	[0x1e, 2 | 4 | 8, 222, 0], // Thai
	[0x39, 2 | 8, 1, 0], // Devanagari
	[0x04, 0, 134, 4], // Han
	[0x12, 0, 129, 0], // Hangul
	[0x11, 0, 128, 0], // Kana
	[0x2b, 0, 1, 0], // Armenian
	[0x37, 0, 1, 0], // Georgian
	[0x5a, 2 | 8, 1, 0], // Syriac
	[0x65, 2 | 8, 1, 0], // Thaana
];

const COMPLEX = new Set<number>([SC.ARABIC, SC.ARABIC_NUMERIC, SC.HEBREW, SC.THAI, SC.DEVANAGARI, SC.SYRIAC, SC.THAANA]);

function scriptOf(cp: number): number {
	if (cp < 0x20 || cp === 0x7f || (cp >= 0x80 && cp < 0xa0) || cp === 0x200b || (cp >= 0x200c && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e))
		return SC.CONTROL;
	if (cp >= 0x30 && cp <= 0x39) return SC.NUMERIC;
	if ((cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a)) return SC.LATIN;
	if (cp < 0x80) return SC.NEUTRAL;
	if (cp >= 0xc0 && cp <= 0x24f && cp !== 0xd7 && cp !== 0xf7) return SC.LATIN;
	if (cp < 0x2b0) return SC.NEUTRAL;
	if (cp >= 0x1e00 && cp <= 0x1eff) return SC.LATIN;
	if (cp >= 0x370 && cp <= 0x3ff) return SC.GREEK;
	if (cp >= 0x1f00 && cp <= 0x1fff) return SC.GREEK;
	if (cp >= 0x400 && cp <= 0x52f) return SC.CYRILLIC;
	if (cp >= 0x530 && cp <= 0x58f) return SC.ARMENIAN;
	if ((cp >= 0x590 && cp <= 0x5ff) || (cp >= 0xfb1d && cp <= 0xfb4f)) return SC.HEBREW;
	if ((cp >= 0x660 && cp <= 0x669) || (cp >= 0x6f0 && cp <= 0x6f9)) return SC.ARABIC_NUMERIC;
	if ((cp >= 0x600 && cp <= 0x6ff) || (cp >= 0x750 && cp <= 0x77f) || (cp >= 0xfb50 && cp <= 0xfdff) || (cp >= 0xfe70 && cp <= 0xfefe))
		return SC.ARABIC;
	if (cp >= 0x700 && cp <= 0x74f) return SC.SYRIAC;
	if (cp >= 0x780 && cp <= 0x7bf) return SC.THAANA;
	if (cp >= 0x900 && cp <= 0x97f) return SC.DEVANAGARI;
	if (cp >= 0xe00 && cp <= 0xe7f) return SC.THAI;
	if (cp >= 0x10a0 && cp <= 0x10ff) return SC.GEORGIAN;
	if ((cp >= 0x1100 && cp <= 0x11ff) || (cp >= 0x3130 && cp <= 0x318f) || (cp >= 0xac00 && cp <= 0xd7af)) return SC.HANGUL;
	if (cp >= 0x3040 && cp <= 0x30ff) return SC.KANA;
	if ((cp >= 0x4e00 && cp <= 0x9fff) || (cp >= 0x3400 && cp <= 0x4dbf) || (cp >= 0xf900 && cp <= 0xfaff)) return SC.HAN;
	if (cp >= 0xff21 && cp <= 0xff5a) return SC.LATIN;
	return SC.NEUTRAL;
}

// Unicode bidi classes the itemizer needs: L, R, AL, EN, AN, and the neutrals
type Bidi = 'L' | 'R' | 'AL' | 'EN' | 'AN' | 'N';
function bidiOf(cp: number, script: number): Bidi {
	if (script === SC.HEBREW) return cp >= 0x591 && cp <= 0x5c7 && cp !== 0x5be && cp !== 0x5c0 && cp !== 0x5c3 && cp !== 0x5c6 ? 'N' : 'R';
	if (script === SC.ARABIC || script === SC.SYRIAC || script === SC.THAANA) return cp >= 0x64b && cp <= 0x65f ? 'N' : 'AL';
	if (script === SC.ARABIC_NUMERIC) return cp >= 0x6f0 ? 'EN' : 'AN';
	if (script === SC.NUMERIC) return 'EN';
	if (script === SC.NEUTRAL || script === SC.CONTROL) return 'N';
	return 'L';
}

// embedding levels by the implicit rules: strong letters take the run's
// direction, European numbers after right-to-left text sit two levels up (one
// in a right-to-left paragraph), neutrals between two runs of one direction
// take it and otherwise the paragraph's level
function bidiLevels(text: string, scripts: number[], base: number): number[] {
	const n = text.length;
	const cls: Bidi[] = [];
	for (let i = 0; i < n; i++) cls.push(bidiOf(text.charCodeAt(i), scripts[i]));
	// W2: EN after AL is AN; W3: AL is R
	let lastStrong: Bidi = base & 1 ? 'R' : 'L';
	for (let i = 0; i < n; i++) {
		const k = cls[i];
		if (k === 'L' || k === 'R' || k === 'AL') lastStrong = k;
		if (k === 'EN' && lastStrong === 'AL') cls[i] = 'AN';
	}
	for (let i = 0; i < n; i++) if (cls[i] === 'AL') cls[i] = 'R';
	// W7: EN after L (or at an L start) is L
	lastStrong = base & 1 ? 'R' : 'L';
	for (let i = 0; i < n; i++) {
		const k = cls[i];
		if (k === 'L' || k === 'R') lastStrong = k;
		if (k === 'EN' && lastStrong === 'L') cls[i] = 'L';
	}
	// N1/N2: neutrals
	const strongDir = (k: Bidi): 'L' | 'R' | null => (k === 'L' ? 'L' : k === 'R' || k === 'EN' || k === 'AN' ? 'R' : null);
	const e: 'L' | 'R' = base & 1 ? 'R' : 'L';
	for (let i = 0; i < n; ) {
		if (cls[i] !== 'N') {
			i++;
			continue;
		}
		let j = i;
		while (j < n && cls[j] === 'N') j++;
		const before = i > 0 ? strongDir(cls[i - 1]) : e;
		const after = j < n ? strongDir(cls[j]) : e;
		const dir = before === after && before !== null ? before : e;
		for (let k = i; k < j; k++) cls[k] = dir;
		i = j;
	}
	// I1/I2
	const levels: number[] = [];
	for (let i = 0; i < n; i++) {
		const k = cls[i];
		if (base & 1) levels.push(k === 'L' || k === 'EN' || k === 'AN' ? base + 1 : base);
		else levels.push(k === 'R' ? base + 1 : k === 'EN' || k === 'AN' ? base + 2 : base);
	}
	return levels;
}

// ScriptItemize(pwcInChars, cInChars, cMaxItems, psControl, psState, pItems, pcItems)
def(USP, 'ScriptItemize', 7, (c) => {
	const [pText, n, cMax, , psState, pItems, pcItems] = [0, 1, 2, 3, 4, 5, 6].map((i) => c.arg(i));
	if (pText === 0 || (n | 0) <= 0 || pItems === 0 || (cMax | 0) < 2) return c.ret(E_INVALIDARG);
	let text = '';
	for (let i = 0; i < n; i++) text += String.fromCharCode(c.mem.readU16(pText + i * 2));
	const state = psState !== 0 ? c.mem.readU16(psState) : 0;
	const base = state & 0x1f;
	const scripts: number[] = [];
	for (let i = 0; i < n; i++) scripts.push(scriptOf(text.charCodeAt(i)));
	// neutrals join the run around them: the one before, or the one after at the start
	const runScript = scripts.slice();
	let prev = -1;
	for (let i = 0; i < n; i++) {
		if (runScript[i] === SC.NEUTRAL) {
			if (prev >= 0) runScript[i] = prev;
		} else if (runScript[i] !== SC.CONTROL) prev = runScript[i];
	}
	let next = -1;
	for (let i = n - 1; i >= 0; i--) {
		if (runScript[i] === SC.NEUTRAL) runScript[i] = next >= 0 ? next : SC.LATIN;
		else if (runScript[i] !== SC.CONTROL) next = runScript[i];
	}
	const levels = bidiLevels(text, scripts, base);
	const items: Array<[number, number, number]> = [];
	for (let i = 0; i < n; i++) {
		const last = items[items.length - 1];
		if (last && last[1] === runScript[i] && last[2] === levels[i] && runScript[i] !== SC.CONTROL) continue;
		if (last && runScript[i] === SC.CONTROL && last[1] === SC.CONTROL && last[2] === levels[i]) continue;
		items.push([i, runScript[i], levels[i]]);
	}
	if (items.length > cMax - 1) {
		if (pcItems !== 0) c.mem.writeU32(pcItems, 0);
		return c.ret(E_OUTOFMEMORY);
	}
	items.forEach(([pos, script, level], k) => {
		const p = pItems + k * 8;
		const rtl = level & 1;
		c.mem.writeU32(p, pos);
		// SCRIPT_ANALYSIS: eScript:10 fRTL fLayoutRTL fLinkBefore fLinkAfter fLogicalOrder fNoGlyphIndex
		c.mem.writeU16(p + 4, (script & 0x3ff) | (rtl << 10) | (rtl << 11));
		// SCRIPT_STATE: uBidiLevel:5, then the caller's flags above it
		c.mem.writeU16(p + 6, (level & 0x1f) | (state & ~0x1f & 0xffff));
	});
	const end = pItems + items.length * 8;
	c.mem.writeU32(end, n);
	c.mem.writeU16(end + 4, 0);
	c.mem.writeU16(end + 6, 0);
	if (pcItems !== 0) c.mem.writeU32(pcItems, items.length);
	c.ret(S_OK);
});

// ScriptIsComplex(pwcInChars, cInChars, dwFlags): SIC_COMPLEX 1, SIC_ASCIIDIGIT 2, SIC_NEUTRAL 4
def(USP, 'ScriptIsComplex', 3, (c) => {
	const [p, n, flags] = [c.arg(0), c.argI(1), c.arg(2)];
	if (p === 0 || n <= 0) return c.ret(E_INVALIDARG);
	for (let i = 0; i < n; i++) {
		const cp = c.mem.readU16(p + i * 2);
		const s = scriptOf(cp);
		if (flags & 1 && COMPLEX.has(s)) return c.ret(S_OK);
		if (flags & 2 && s === SC.NUMERIC) return c.ret(S_OK);
		if (flags & 4 && s === SC.NEUTRAL) return c.ret(S_OK);
	}
	c.ret(S_FALSE);
});

// ScriptGetProperties(ppSp, piNumScripts): the table stays allocated for the process
let propsTable = 0;
def(USP, 'ScriptGetProperties', 2, (c) => {
	const [ppSp, pNum] = [c.arg(0), c.arg(1)];
	if (ppSp === 0 && pNum === 0) return c.ret(E_INVALIDARG);
	if (propsTable === 0) {
		const n = SCRIPT_PROPS.length;
		propsTable = c.mem.heapAlloc(n * 4 + n * 8, true);
		SCRIPT_PROPS.forEach(([lang, f1, charset, f2], i) => {
			const p = propsTable + n * 4 + i * 8;
			let d1 = lang | (f1 << 16) | (charset << 20);
			if (i === SC.CONTROL) d1 |= 1 << 28;
			c.mem.writeU32(p, d1 >>> 0);
			c.mem.writeU32(p + 4, f2);
			c.mem.writeU32(propsTable + i * 4, p);
		});
	}
	if (ppSp !== 0) c.mem.writeU32(ppSp, propsTable);
	if (pNum !== 0) c.mem.writeU32(pNum, SCRIPT_PROPS.length);
	c.ret(S_OK);
});

// SCRIPT_LOGATTR: fSoftBreak 1, fWhiteSpace 2, fCharStop 4, fWordStop 8, fInvalid 16
function logAttrs(text: string): number[] {
	const out: number[] = [];
	const space = (ch: number): boolean => ch === 0x20 || ch === 0x09 || ch === 0x3000 || (ch >= 0x2000 && ch <= 0x200a);
	const breakAfter = (ch: number): boolean => space(ch) || ch === 0x2d || ch === 0x2010 || ch === 0x2013 || ch === 0x2014;
	const ideo = (ch: number): boolean => {
		const s = scriptOf(ch);
		return s === SC.HAN || s === SC.KANA || (ch >= 0x3000 && ch <= 0x303f);
	};
	const mark = (ch: number): boolean =>
		(ch >= 0x300 && ch <= 0x36f) || (ch >= 0x591 && ch <= 0x5c7) || (ch >= 0x64b && ch <= 0x65f) || (ch >= 0xdc00 && ch <= 0xdfff);
	const wordChar = (ch: number): boolean => {
		const s = scriptOf(ch);
		return s !== SC.NEUTRAL && s !== SC.CONTROL;
	};
	for (let i = 0; i < text.length; i++) {
		const ch = text.charCodeAt(i);
		const pv = i > 0 ? text.charCodeAt(i - 1) : -1;
		let a = 0;
		if (!mark(ch)) a |= 4;
		if (space(ch)) a |= 2;
		if (i > 0 && !space(ch) && !mark(ch) && (breakAfter(pv) || ideo(ch) || ideo(pv))) a |= 1;
		if (i === 0 ? !space(ch) : !space(ch) && !mark(ch) && (space(pv) || wordChar(ch) !== wordChar(pv) || ideo(ch)))
			a |= 8;
		out.push(a);
	}
	return out;
}

// ScriptBreak(pwcChars, cChars, psa, psla)
def(USP, 'ScriptBreak', 4, (c) => {
	const [p, n, psa, psla] = [c.arg(0), c.argI(1), c.arg(2), c.arg(3)];
	if (p === 0 || n <= 0 || psa === 0 || psla === 0) return c.ret(E_INVALIDARG);
	let text = '';
	for (let i = 0; i < n; i++) text += String.fromCharCode(c.mem.readU16(p + i * 2));
	logAttrs(text).forEach((a, i) => c.mem.writeU8(psla + i, a));
	c.ret(S_OK);
});

// ---------------------------------------------------------------------------
// SCRIPT_CACHE: the font a cache was made for, and what was read from it

interface FontCache {
	font: number;
	glyphs: Map<number, number>;
	advance: Map<number, [number, number, number]>;
	props?: [number, number, number, number, number];
}
const caches = new Map<number, FontCache>();
let nextCache = 0x0057_0004;

const dcFont = (c: CoverageCall, hdc: number): number | null => {
	const dc = c.host.gdi.getDc(hdc) as ({ selectedFont?: number } | undefined);
	return dc ? (dc.selectedFont ?? 0) : null;
};

// the cache for this call: from *psc, checked against the DC's font, or new
function cacheFor(c: CoverageCall, hdc: number, psc: number): FontCache | null {
	if (psc === 0) return null;
	const font = hdc !== 0 ? dcFont(c, hdc) : null;
	let h = c.mem.readU32(psc);
	let cache = caches.get(h);
	if (cache && font !== null && cache.font !== font) cache = undefined;
	if (!cache) {
		if (font === null) return null;
		cache = { font, glyphs: new Map(), advance: new Map() };
		h = nextCache;
		nextCache += 4;
		caches.set(h, cache);
		c.mem.writeU32(psc, h);
	}
	return cache;
}

// glyph indices for code points, reading the missing ones from the DC's font
async function glyphsFor(c: CoverageCall, hdc: number, cache: FontCache, cps: number[]): Promise<number[] | null> {
	const missing = [...new Set(cps.filter((cp) => !cache.glyphs.has(cp)))];
	if (missing.length > 0) {
		if (hdc === 0) return null;
		const s = c.scratch(missing.length * 2);
		const g = c.scratch(missing.length * 2);
		missing.forEach((cp, i) => c.mem.writeU16(s + i * 2, cp));
		await c.callHle(G32, 'GetGlyphIndicesW', [hdc, s, missing.length, g, 1]); // GGI_MARK_NONEXISTING_GLYPHS
		missing.forEach((cp, i) => cache.glyphs.set(cp, c.mem.readU16(g + i * 2)));
		c.mem.heapFree(s);
		c.mem.heapFree(g);
	}
	return cps.map((cp) => cache.glyphs.get(cp) ?? 0xffff);
}

// ABC widths for glyph indices (or code points with fNoGlyphIndex)
async function abcFor(
	c: CoverageCall,
	hdc: number,
	cache: FontCache,
	ids: number[],
	byChar: boolean
): Promise<Array<[number, number, number]> | null> {
	const key = (id: number): number => (byChar ? 0x1_0000 + id : id);
	const missing = [...new Set(ids.filter((id) => !cache.advance.has(key(id))))];
	if (missing.length > 0) {
		if (hdc === 0) return null;
		const abc = c.scratch(12);
		const one = c.scratch(2);
		for (const id of missing) {
			if (byChar) await c.callHle(G32, 'GetCharABCWidthsW', [hdc, id, id, abc]);
			else {
				c.mem.writeU16(one, id);
				await c.callHle(G32, 'GetCharABCWidthsI', [hdc, 0, 1, one, abc]);
			}
			cache.advance.set(key(id), [c.mem.readI32(abc), c.mem.readU32(abc + 4), c.mem.readI32(abc + 8)]);
		}
		c.mem.heapFree(abc);
		c.mem.heapFree(one);
	}
	return ids.map((id) => cache.advance.get(key(id)) ?? [0, 0, 0]);
}

const zeroWidth = (cp: number): boolean =>
	cp < 0x20 || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0x202a && cp <= 0x202e) || cp === 0xfeff || (cp >= 0x300 && cp <= 0x36f);

// ScriptShape(hdc, psc, pwcChars, cChars, cMaxGlyphs, psa, pwOutGlyphs, pwLogClust, psva, pcGlyphs)
def(USP, 'ScriptShape', 10, async (c) => {
	const [hdc, psc, pChars, n, cMax, psa, pGlyphs, pClust, psva, pcGlyphs] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) =>
		c.arg(i)
	);
	if (psc === 0 || pChars === 0 || (n | 0) <= 0 || psa === 0 || pGlyphs === 0 || pClust === 0 || psva === 0 || pcGlyphs === 0)
		return c.ret(E_INVALIDARG);
	if (cMax < n) return c.ret(E_OUTOFMEMORY);
	const cache = cacheFor(c, hdc, psc);
	if (!cache) return c.ret(E_PENDING);
	const sa = c.mem.readU16(psa);
	const rtl = (sa >> 10) & 1;
	const noGlyphIndex = (sa >> 15) & 1;
	const cps: number[] = [];
	for (let i = 0; i < n; i++) cps.push(c.mem.readU16(pChars + i * 2));
	let glyphs: number[];
	if (noGlyphIndex) glyphs = cps.slice();
	else {
		const g = await glyphsFor(c, hdc, cache, cps);
		if (!g) return c.ret(E_PENDING);
		// a character the font lacks shows the default glyph
		glyphs = g.map((x) => (x === 0xffff ? 0 : x));
	}
	for (let i = 0; i < n; i++) {
		const out = rtl ? n - 1 - i : i;
		c.mem.writeU16(pGlyphs + out * 2, glyphs[i]);
		c.mem.writeU16(pClust + i * 2, out);
		const cp = cps[i];
		const blank = cp === 0x20 || cp === 0xa0 || cp === 0x3000;
		// SCRIPT_VISATTR: uJustification:4 (SCRIPT_JUSTIFY_BLANK 4, CHARACTER 2), fClusterStart, fDiacritic, fZeroWidth
		let va = (blank ? 4 : 2) | 0x10;
		if (cp >= 0x300 && cp <= 0x36f) va |= 0x20;
		if (zeroWidth(cp)) va |= 0x40;
		c.mem.writeU16(psva + out * 2, va);
	}
	c.mem.writeU32(pcGlyphs, n);
	c.ret(S_OK);
});

// ScriptPlace(hdc, psc, pwGlyphs, cGlyphs, psva, psa, piAdvance, pGoffset, pABC)
def(USP, 'ScriptPlace', 9, async (c) => {
	const [hdc, psc, pGlyphs, n, psva, psa, pAdv, pOff, pAbc] = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => c.arg(i));
	if (psc === 0 || pGlyphs === 0 || (n | 0) <= 0 || psva === 0 || psa === 0 || pAdv === 0) return c.ret(E_INVALIDARG);
	const cache = cacheFor(c, hdc, psc);
	if (!cache) return c.ret(E_PENDING);
	const noGlyphIndex = (c.mem.readU16(psa) >> 15) & 1;
	const ids: number[] = [];
	for (let i = 0; i < n; i++) ids.push(c.mem.readU16(pGlyphs + i * 2));
	const abcs = await abcFor(c, hdc, cache, ids, noGlyphIndex === 1);
	if (!abcs) return c.ret(E_PENDING);
	let [sa, sb, sc] = [0, 0, 0];
	for (let i = 0; i < n; i++) {
		const zero = (c.mem.readU16(psva + i * 2) & 0x40) !== 0;
		const [a, b, cc] = zero ? [0, 0, 0] : abcs[i];
		c.mem.writeU32(pAdv + i * 4, (a + b + cc) >>> 0);
		if (pOff !== 0) {
			c.mem.writeU32(pOff + i * 8, 0);
			c.mem.writeU32(pOff + i * 8 + 4, 0);
		}
		sa += a;
		sb += b;
		sc += cc;
	}
	if (pAbc !== 0) {
		c.mem.writeU32(pAbc, sa >>> 0);
		c.mem.writeU32(pAbc + 4, sb >>> 0);
		c.mem.writeU32(pAbc + 8, sc >>> 0);
	}
	c.ret(S_OK);
});

// mirrored pairs ScriptGetCMap swaps for SGCM_RTL
const MIRROR = new Map<number, number>([
	[0x28, 0x29],
	[0x29, 0x28],
	[0x3c, 0x3e],
	[0x3e, 0x3c],
	[0x5b, 0x5d],
	[0x5d, 0x5b],
	[0x7b, 0x7d],
	[0x7d, 0x7b],
	[0xab, 0xbb],
	[0xbb, 0xab],
	[0x2039, 0x203a],
	[0x203a, 0x2039],
]);

// ScriptGetCMap(hdc, psc, pwcInChars, cChars, dwFlags, pwOutGlyphs): S_FALSE
// when some character has no glyph (those get glyph 0)
def(USP, 'ScriptGetCMap', 6, async (c) => {
	const [hdc, psc, pChars, n, flags, pOut] = [0, 1, 2, 3, 4, 5].map((i) => c.arg(i));
	if (psc === 0 || pChars === 0 || pOut === 0 || (n | 0) < 0) return c.ret(E_INVALIDARG);
	const cache = cacheFor(c, hdc, psc);
	if (!cache) return c.ret(E_PENDING);
	const cps: number[] = [];
	for (let i = 0; i < n; i++) {
		const cp = c.mem.readU16(pChars + i * 2);
		cps.push(flags & 1 ? (MIRROR.get(cp) ?? cp) : cp);
	}
	const g = await glyphsFor(c, hdc, cache, cps);
	if (!g) return c.ret(E_PENDING);
	let all = true;
	g.forEach((x, i) => {
		if (x === 0xffff) all = false;
		c.mem.writeU16(pOut + i * 2, x === 0xffff ? 0 : x);
	});
	c.ret(all ? S_OK : S_FALSE);
});

// ScriptGetFontProperties(hdc, psc, sfp): SCRIPT_FONTPROPERTIES { cBytes,
// wgBlank, wgDefault, wgInvalid, wgKashida, iKashidaWidth }
def(USP, 'ScriptGetFontProperties', 3, async (c) => {
	const [hdc, psc, sfp] = [c.arg(0), c.arg(1), c.arg(2)];
	if (psc === 0 || sfp === 0) return c.ret(E_INVALIDARG);
	if (c.mem.readU32(sfp) !== 16) return c.ret(E_INVALIDARG);
	const cache = cacheFor(c, hdc, psc);
	if (!cache) return c.ret(E_PENDING);
	if (!cache.props) {
		if (hdc === 0) return c.ret(E_PENDING);
		const g = await glyphsFor(c, hdc, cache, [0x20, 0x640]);
		if (!g) return c.ret(E_PENDING);
		const blank = g[0] === 0xffff ? 0 : g[0];
		const kashida = g[1] === 0xffff ? 0xffff : g[1];
		let kWidth = 0;
		if (kashida !== 0xffff) {
			const abc = await abcFor(c, hdc, cache, [kashida], false);
			if (abc) kWidth = abc[0][0] + abc[0][1] + abc[0][2];
		}
		// a TrueType face's default glyph is glyph 0, the .notdef box
		cache.props = [blank, 0, blank, kashida, kWidth];
	}
	const [blank, dflt, invalid, kashida, kWidth] = cache.props;
	c.mem.writeU16(sfp + 4, blank);
	c.mem.writeU16(sfp + 6, dflt);
	c.mem.writeU16(sfp + 8, invalid);
	c.mem.writeU16(sfp + 10, kashida);
	c.mem.writeU32(sfp + 12, kWidth >>> 0);
	c.ret(S_OK);
});

// ScriptFreeCache(psc)
def(USP, 'ScriptFreeCache', 1, (c) => {
	const psc = c.arg(0);
	if (psc === 0) return c.ret(E_INVALIDARG);
	caches.delete(c.mem.readU32(psc));
	c.mem.writeU32(psc, 0);
	c.ret(S_OK);
});

