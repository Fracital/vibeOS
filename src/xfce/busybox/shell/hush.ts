// BusyBox 1.37.0, shell/hush.c (GPL-2.0-or-later).
// Copyright (C) 2000,2001 Larry Doolittle <larry@doolittle.boa.org>
// Copyright (C) 2008,2009 Denys Vlasenko <vda.linux@googlemail.com>
// Parts adapted from lash, Copyright (C) 1999-2004 Erik Andersen.
// o_addchr derived from w_addchar in glibc-2.2.
// Ported: in_str (590), fgetc_interactive non-editing path, i_getch,
// i_peek, i_peek2, i_getch_and_eat_bkslash_nl, i_peek_and_eat_bkslash_nl,
// setup_file_in_str, setup_string_in_str, o_string append primitives,
// o_addqchr and add_till_{single_quote,single_quote_dquoted,double_quote,backquote}.
// Remaining functions, including get_user_input, interactive fgetc,
// the full grammar, expansion, execution, and jobs, are not yet ported.
// File input is asynchronous for the session kernel; editing is deferred.

export const EOF = -1;
const NUL = 0;
const BACKSLASH = 92;
const NEWLINE = 10;

export interface HFile {
	// hfgetc: return an unsigned byte, or EOF.
	getc(): Promise<number>;
}

export interface InStr {
	p: Uint8Array | null;
	offset: number;
	peekBuf: [number, number];
	lastChar: number;
	file: HFile | null;
}

async function fgetcInteractive(i: InStr): Promise<number> {
	let ch;
	do {
		ch = await i.file!.getc();
	} while (ch === NUL);
	return ch;
}

export async function iGetch(i: InStr): Promise<number> {
	let ch;
	if (!i.file) {
		ch = i.p![i.offset] ?? NUL;
		if (ch !== NUL) {
			i.offset++;
			i.lastChar = ch;
			return ch;
		}
		return EOF;
	}
	if (i.p && (i.p[i.offset] ?? NUL) !== NUL) {
		ch = i.p[i.offset++];
	} else {
		ch = i.peekBuf[0];
		if (ch !== NUL) {
			const ch2 = i.peekBuf[1];
			i.peekBuf[0] = ch2;
			if (ch2 !== NUL) i.peekBuf[1] = NUL;
		} else {
			ch = await fgetcInteractive(i);
		}
	}
	i.lastChar = ch;
	return ch;
}

export async function iPeek(i: InStr): Promise<number> {
	if (!i.file) {
		// Unlike i_getch, a string peek returns NUL, not EOF.
		return i.p![i.offset] ?? NUL;
	}
	if (i.p && (i.p[i.offset] ?? NUL) !== NUL) return i.p[i.offset];
	let ch = i.peekBuf[0];
	if (ch !== NUL) return ch;
	ch = await fgetcInteractive(i);
	i.peekBuf[0] = ch;
	return ch;
}

export async function iPeek2(i: InStr): Promise<number> {
	if (i.p) return i.p[i.offset + 1] ?? NUL;
	let ch = i.peekBuf[1];
	if (ch === NUL) {
		do {
			ch = await i.file!.getc();
		} while (ch === NUL);
		i.peekBuf[1] = ch;
	}
	return ch;
}

export async function iGetchAndEatBkslashNl(input: InStr): Promise<number> {
	for (;;) {
		const ch = await iGetch(input);
		if (ch !== BACKSLASH) return ch;
		const ch2 = await iPeek(input);
		if (ch2 !== NEWLINE) return ch;
		await iGetch(input);
	}
}

export async function iPeekAndEatBkslashNl(input: InStr): Promise<number> {
	for (;;) {
		const ch = await iPeek(input);
		if (ch !== BACKSLASH) return ch;
		const ch2 = await iPeek2(input);
		if (ch2 !== NEWLINE) return ch;
		await iGetch(input);
		await iGetch(input);
	}
}

export function setupFileInStr(fp: HFile): InStr {
	return { p: null, offset: 0, peekBuf: [0, 0], lastChar: 0, file: fp };
}

export function setupStringInStr(s: Uint8Array): InStr {
	return { p: s, offset: 0, peekBuf: [0, 0], lastChar: 0, file: null };
}

// wasm32 sizeof(char*) is 4.
const B_CHUNK = 32 * 4;
export interface OString {
	data: Uint8Array | null;
	length: number;
	maxlen: number;
	hasQuotedPart: boolean;
}

export function oResetToEmptyUnquoted(o: OString): void {
	o.length = 0;
	o.hasQuotedPart = false;
	if (o.data) o.data[0] = NUL;
}

export function oFreeAndSetNull(o: OString): void {
	o.data = null;
	o.length = 0;
	o.maxlen = 0;
	o.hasQuotedPart = false;
}

// o_free is omitted: JS garbage collection owns the allocation.

export function oGrowBy(o: OString, len: number): void {
	if (o.length + len > o.maxlen) {
		o.maxlen += (2 * len) | (B_CHUNK - 1);
		const data = new Uint8Array(1 + o.maxlen);
		if (o.data) data.set(o.data);
		o.data = data;
	}
}

export function oAddchr(o: OString, ch: number): void {
	if (o.length >= o.maxlen) oGrowBy(o, 1);
	o.data![o.length] = ch;
	o.length++;
	o.data![o.length] = NUL;
}

export function oAddblock(o: OString, str: Uint8Array, len: number): void {
	if (len === 0 && !o.data) return;
	oGrowBy(o, len);
	o.data!.set(str.subarray(0, len), o.length);
	o.data![o.length + len] = NUL;
	o.length += len;
}

function strlen(str: Uint8Array): number {
	const end = str.indexOf(NUL);
	return end < 0 ? str.length : end;
}

export function oAddstr(o: OString, str: Uint8Array): void {
	oAddblock(o, str, strlen(str));
}

export function oAddstrWithNul(o: OString, str: Uint8Array): void {
	const len = strlen(str);
	const withNul = new Uint8Array(len + 1);
	withNul.set(str.subarray(0, len));
	oAddblock(o, withNul, len + 1);
}

export function nommuAddchr(o: OString | null, ch: number): void {
	if (o) oAddchr(o, ch);
}

// CONFIG_HUSH_BRACE_EXPANSION includes braces in MAYBE_BRACES.
export function oAddqchr(o: OString, ch: number): void {
	let sz = 1;
	const found = ch === NUL || '*?[-\\{}'.includes(String.fromCharCode(ch));
	if (found) sz++;
	oGrowBy(o, sz);
	if (found) {
		o.data![o.length] = BACKSLASH;
		o.length++;
	}
	o.data![o.length] = ch;
	o.length++;
	o.data![o.length] = NUL;
}

export type SyntaxErrorUntermCh = (ch: number) => void;

export async function addTillSingleQuote(dest: OString, input: InStr, syntaxErrorUntermCh: SyntaxErrorUntermCh): Promise<boolean> {
	while (true) {
		const ch = await iGetch(input);
		if (ch === EOF) {
			syntaxErrorUntermCh(39);
			return false;
		}
		if (ch === 39) return true;
		oAddchr(dest, ch);
	}
}

export async function addTillSingleQuoteDquoted(dest: OString, input: InStr, syntaxErrorUntermCh: SyntaxErrorUntermCh): Promise<boolean> {
	while (true) {
		const ch = await iGetch(input);
		if (ch === EOF) {
			syntaxErrorUntermCh(39);
			return false;
		}
		if (ch === 39) return true;
		oAddqchr(dest, ch);
	}
}

export async function addTillDoubleQuote(dest: OString, input: InStr, syntaxErrorUntermCh: SyntaxErrorUntermCh): Promise<boolean> {
	while (true) {
		let ch = await iGetch(input);
		if (ch === EOF) {
			syntaxErrorUntermCh(34);
			return false;
		}
		if (ch === 34) return true;
		if (ch === BACKSLASH) {
			oAddchr(dest, ch);
			ch = await iGetch(input);
		}
		oAddchr(dest, ch);
		if (ch === 96) {
			if (!await addTillBackquote(dest, input, true, syntaxErrorUntermCh)) return false;
			oAddchr(dest, ch);
			continue;
		}
	}
}

export async function addTillBackquote(dest: OString, input: InStr, inDquote: boolean, syntaxErrorUntermCh: SyntaxErrorUntermCh): Promise<boolean> {
	while (true) {
		let ch = await iGetch(input);
		if (ch === 96) return true;
		if (ch === BACKSLASH) {
			ch = await iGetch(input);
			if (ch !== 96 && ch !== 36 && ch !== BACKSLASH && (!inDquote || ch !== 34)) {
				oAddchr(dest, BACKSLASH);
			}
		}
		if (ch === EOF) {
			syntaxErrorUntermCh(96);
			return false;
		}
		oAddchr(dest, ch);
	}
}
