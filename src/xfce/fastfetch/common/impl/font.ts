// fastfetch 2.71.0 src/common/font.h and src/common/impl/font.c. The C
// parsers walk `const char*` cursors past word ends (ffStrStartsWithIgnCase
// on the rest of the string); here a cursor is an index into the byte string,
// and the string ends at its first NUL as the C string does.
import { FFstrbuf, ffStrbufAppend, ffStrbufAppendC, ffStrbufAppendNS, ffStrbufAppendS, ffStrbufAppendSUntilC, ffStrbufClear, ffStrbufEndsWithS, ffStrbufSubstrBefore, ffStrbufTrim } from '../FFstrbuf';
import { ffCharIsDigit, ffStrStartsWithIgnCase } from '../strutil';
import { cstr, isalpha, sprintf, strtod } from '../libc';

export interface FFfont { pretty: FFstrbuf; name: FFstrbuf; size: FFstrbuf; styles: FFstrbuf[] }

export function ffFontInit(): FFfont {
	return { pretty: new FFstrbuf(), name: new FFstrbuf(), size: new FFstrbuf(), styles: [] };
}
// the caller's FFfont keeps its identity: the C functions initialize in place
function reset(font: FFfont): void {
	const f = ffFontInit();
	font.pretty = f.pretty; font.name = f.name; font.size = f.size; font.styles = f.styles;
}

function strbufAppendNSExcludingC(strbuf: FFstrbuf, length: number, value: string | null, exclude: string): void {
	if (value === null || length === 0) return;
	for (let i = 0; i < length; i++) if (value[i] !== exclude) strbuf.chars += value[i];
}

function fontInitPretty(font: FFfont): void {
	ffStrbufAppend(font.pretty, font.name);
	if (font.size.length === 0 && font.styles.length === 0) return;
	else if (font.pretty.length === 0) ffStrbufAppendS(font.pretty, 'default');
	ffStrbufAppendS(font.pretty, ' (');
	if (font.size.length > 0) {
		ffStrbufAppend(font.pretty, font.size);
		if (!ffStrbufEndsWithS(font.size, 'pt') && !ffStrbufEndsWithS(font.size, 'px')) ffStrbufAppendS(font.pretty, 'pt');
		if (font.styles.length > 0) ffStrbufAppendS(font.pretty, ', ');
	}
	for (let i = 0; i < font.styles.length; i++) {
		ffStrbufAppend(font.pretty, font.styles[i]);
		if (i < font.styles.length - 1) ffStrbufAppendS(font.pretty, ', ');
	}
	ffStrbufAppendC(font.pretty, ')');
}

export function ffFontInitQt(font: FFfont, data: string): void {
	reset(font);
	let s = cstr(data);
	// Family
	let i = ffStrbufAppendSUntilC(font.name, s, ',');
	ffStrbufTrim(font.name, ' ');
	if (i >= 0) {
		s = s.slice(i + 1);
		// Size
		i = ffStrbufAppendSUntilC(font.size, s, ',');
		ffStrbufTrim(font.size, ' ');
		if (i >= 0) {
			s = s.slice(i + 1);
			// Style
			const comma = s.lastIndexOf(',');
			if (comma >= 0) {
				s = s.slice(comma + 1);
				if (isalpha(s[0])) {
					for (;;) {
						const style = new FFstrbuf();
						font.styles.push(style);
						const sp = ffStrbufAppendSUntilC(style, s, ' ');
						if (sp < 0) break;
						s = s.slice(sp + 1);
					}
				}
			}
		}
	}
	fontInitPretty(font);
}

// sscanf (size, "%lf", &dummy) == 1
const scansDouble = (s: string): boolean => strtod(s)[1] !== 0;

function fontPangoParseWord(data: string, pos: number, font: FFfont, alternativeBuffer: FFstrbuf | null): number {
	const at = (i: number) => data[i] ?? '\0';
	while (at(pos) === ' ' || at(pos) === '\t' || at(pos) === ',') ++pos;
	const wordStart = pos;
	while (at(pos) !== ' ' && at(pos) !== '\t' && at(pos) !== ',' && at(pos) !== '\0' && at(pos) !== '`' && at(pos) !== '\\') ++pos;
	const wordLength = pos - wordStart;
	if (wordLength === 0) return pos;
	const word = data.slice(wordStart);
	if (at(pos) === '\0' || at(pos) === '`' || at(pos) === '\\') {
		ffStrbufAppendNS(font.size, wordLength, word);
		if (ffStrbufEndsWithS(font.size, 'px')) ffStrbufSubstrBefore(font.size, font.size.length - 2);
		if (scansDouble(font.size.chars)) return pos;
		ffStrbufClear(font.size);
	}
	if (['Ultra', 'Extra', 'Semi', 'Demi', 'Normal', 'Roman', 'Oblique', 'Italic', 'Thin', 'Light', 'Bold', 'Black', 'Condensed', 'Expanded'].some(p => ffStrStartsWithIgnCase(word, p))) {
		if (alternativeBuffer === null) {
			alternativeBuffer = new FFstrbuf();
			font.styles.push(alternativeBuffer);
		}
		strbufAppendNSExcludingC(alternativeBuffer, wordLength, word, '-');
		if (['Ultra ', 'Extra ', 'Semi ', 'Demi '].some(p => ffStrStartsWithIgnCase(word, p))) pos = fontPangoParseWord(data, pos, font, alternativeBuffer);
		return pos;
	}
	if (alternativeBuffer !== null) {
		strbufAppendNSExcludingC(alternativeBuffer, wordLength, word, '-');
		return pos;
	}
	if (font.name.length > 0) ffStrbufAppendC(font.name, ' ');
	ffStrbufAppendNS(font.name, wordLength, word);
	return pos;
}

export function ffFontInitPango(font: FFfont, data: string): void {
	reset(font);
	data = cstr(data);
	let pos = 0;
	const at = (i: number) => data[i] ?? '\0';
	while (at(pos) !== '\0' && at(pos) !== '`' && at(pos) !== '\\') pos = fontPangoParseWord(data, pos, font, null);
	fontInitPretty(font);
}

export function ffFontInitValues(font: FFfont, name: string | null, size: string | null): void {
	reset(font);
	ffStrbufAppendS(font.name, name);
	ffStrbufTrim(font.name, '"');
	ffStrbufAppendS(font.size, size);
	fontInitPretty(font);
}
export const ffFontInitCopy = (font: FFfont, name: string): void => ffFontInitValues(font, name, null);

// a run of decimal digits as a positive long, null when another char is in it
function parseDigits(s: string): number | null {
	let n = 0;
	for (const c of s) {
		if (c < '0' || c > '9') return null;
		n = n * 10 + (c.charCodeAt(0) - 48);
	}
	return n;
}

export function ffFontInitXlfd(font: FFfont, xlfd: string): void {
	reset(font);
	xlfd = cstr(xlfd);
	if (xlfd[0] === '-') xlfd = xlfd.slice(1);
	let pstart = 0;
	for (let field = 0; field < 14; field++) {
		const pend = xlfd.indexOf('-', pstart);
		const length = pend >= 0 ? pend - pstart : xlfd.length - pstart;
		const part = xlfd.slice(pstart, pstart + length);
		if (length > 0) {
			if (field === 1) ffStrbufAppendNS(font.name, length, part);
			else if (field === 7) {
				const deciPt = parseDigits(part);
				if (deciPt !== null && deciPt > 0) {
					ffStrbufClear(font.size);
					ffStrbufAppendS(font.size, deciPt % 10 === 0 ? sprintf('%ldpt', Math.trunc(deciPt / 10)) : sprintf('%ld.%ldpt', Math.trunc(deciPt / 10), deciPt % 10));
				}
			} else if (field === 6) {
				if (font.size.length === 0) {
					const px = parseDigits(part);
					if (px !== null && px > 0) {
						ffStrbufAppendNS(font.size, length, part);
						ffStrbufAppendS(font.size, 'px');
					}
				}
			} else if (field >= 2 && field <= 5) {
				if (!(length === 6 && ffStrStartsWithIgnCase(xlfd.slice(pstart), 'normal'))) font.styles.push(new FFstrbuf(part));
			}
		}
		if (pend < 0) break;
		pstart = pend + 1;
	}
	fontInitPretty(font);
}

export function ffFontInitXft(font: FFfont, xft: string): void {
	reset(font);
	const s = cstr(xft);
	const at = (i: number) => s[i] ?? '\0';
	let p = 0;
	while (at(p) === ' ' || at(p) === '\t') ++p;
	const headStart = p;
	while (at(p) !== '\0' && at(p) !== ':') ++p;
	let headEnd = p;
	while (headEnd > headStart && (s[headEnd - 1] === ' ' || s[headEnd - 1] === '\t')) --headEnd;
	for (let q = headStart; q < headEnd; ++q) {
		if (s[q] === ',') {
			headEnd = q;
			while (headEnd > headStart && (s[headEnd - 1] === ' ' || s[headEnd - 1] === '\t')) --headEnd;
			break;
		}
	}
	let dashPos = -1, sizeStart = -1;
	for (let q = headEnd; q > headStart;) {
		--q;
		if (s[q] === '-' && q + 1 < headEnd && ffCharIsDigit(s[q + 1])) { dashPos = q; sizeStart = q + 1; break; }
	}
	if (dashPos >= 0) {
		let ok = true, seenDigit = false;
		for (let q = sizeStart; q < headEnd; ++q) {
			if (ffCharIsDigit(s[q])) seenDigit = true;
			else if (s[q] === '.') continue;
			else { ok = false; break; }
		}
		if (ok && seenDigit) {
			let nameEnd = dashPos;
			while (nameEnd > headStart && (s[nameEnd - 1] === ' ' || s[nameEnd - 1] === '\t')) --nameEnd;
			if (nameEnd > headStart) ffStrbufAppendNS(font.name, nameEnd - headStart, s.slice(headStart));
			if (headEnd > sizeStart) ffStrbufAppendNS(font.size, headEnd - sizeStart, s.slice(sizeStart));
		} else if (headEnd > headStart) ffStrbufAppendNS(font.name, headEnd - headStart, s.slice(headStart));
	} else if (headEnd > headStart) ffStrbufAppendNS(font.name, headEnd - headStart, s.slice(headStart));
	ffStrbufTrim(font.name, ' ');
	ffStrbufTrim(font.name, '"');

	while (at(p) === ':') {
		++p;
		const keyStart = p;
		while (at(p) !== '\0' && at(p) !== '=' && at(p) !== ':') ++p;
		const keyEnd = p;
		if (at(p) !== '=') continue;
		++p;
		const value = new FFstrbuf();
		while (at(p) !== '\0' && at(p) !== ':') {
			if (at(p) === '\\' && at(p + 1) !== '\0') { ++p; ffStrbufAppendC(value, s[p]); ++p; continue; }
			ffStrbufAppendC(value, s[p]);
			++p;
		}
		ffStrbufTrim(value, ' ');
		ffStrbufTrim(value, '"');
		const keyLen = keyEnd - keyStart;
		const key = s.slice(keyStart);
		const sizeEmpty = font.size.length === 0;
		if (value.length > 0) {
			if ((keyLen === 4 && ffStrStartsWithIgnCase(key, 'size')) || (keyLen === 9 && (ffStrStartsWithIgnCase(key, 'pixelsize') || ffStrStartsWithIgnCase(key, 'pointsize')))) {
				if (sizeEmpty && ffCharIsDigit(value.chars[0])) {
					ffStrbufAppend(font.size, value);
					ffStrbufAppendS(font.size, keyLen === 9 && ffStrStartsWithIgnCase(key, 'pixelsize') ? 'px' : 'pt');
				}
			} else if (keyLen === 5 && ffStrStartsWithIgnCase(key, 'style')) {
				const v = value.chars;
				let i = 0;
				while (i < v.length) {
					while (v[i] === ' ' || v[i] === '\t' || v[i] === ',') ++i;
					const w = i;
					while (i < v.length && v[i] !== ' ' && v[i] !== '\t' && v[i] !== ',') ++i;
					if (i > w) font.styles.push(new FFstrbuf(v.slice(w, i)));
				}
			} else if ((keyLen === 6 && ffStrStartsWithIgnCase(key, 'weight')) || (keyLen === 5 && ffStrStartsWithIgnCase(key, 'slant')) || (keyLen === 5 && ffStrStartsWithIgnCase(key, 'width'))) {
				const style = new FFstrbuf();
				font.styles.push(style);
				strbufAppendNSExcludingC(style, value.length, value.chars, '-');
				ffStrbufTrim(style, ' ');
				if (style.length === 0) font.styles.pop();
			}
		}
	}
	fontInitPretty(font);
}

export function ffFontInitMoveValues(font: FFfont, name: FFstrbuf | null, size: FFstrbuf | null, style: FFstrbuf | null): void {
	reset(font);
	if (name) { font.name.chars = name.chars; name.chars = ''; }
	if (size) { font.size.chars = size.chars; size.chars = ''; }
	if (style) { font.styles.push(new FFstrbuf(style.chars)); style.chars = ''; }
	fontInitPretty(font);
}

export function ffFontInitWithSpace(font: FFfont, rawName: string): void {
	rawName = cstr(rawName);
	const pspace = rawName.lastIndexOf(' ');
	if (pspace < 0) { ffFontInitCopy(font, rawName); return; }
	reset(font);
	ffStrbufAppendNS(font.name, pspace, rawName);
	ffStrbufAppendS(font.size, rawName.slice(pspace + 1));
	fontInitPretty(font);
}

export const ffFontDestroy = (_font: FFfont): void => {};
