import {inspection_utility,type InspectPage} from './inspection.ts';
// procps-ng 4.0.4, src/top/top.c.
// Copyright (C) 2002-2023 Jim Warner <james.warner@comcast.net>
// LGPL-2.0-or-later; see COPYING.LIB.
// See PORT_STATUS.md for source-order coverage and outstanding functions.

import { Head_nlstab, Desc_nlstab, Norm_nlstab, Uniq_nlstab, initialize_nls } from './top_nls.ts';

const BIGBUFSIZ = 2048;
const SMLBUFSIZ = 128;
const SCREENMAX = 512;
const COLPADSTR = ' ';
const COLPLUSCH = '+';
const INT_MAX = 2147483647;
const MONPIDMAX = 20;
const W_MIN_COL = 3;
const Scaled_sfxtab = 'kmgtpe';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// snprintf's fixed-point rounding is round-to-nearest, ties-to-even, on the
// actual binary float. Convert the exact significand, not its decimal spelling.
function fixed(value: number, precision: number): string {
	if(!Number.isFinite(value)) return Number.isNaN(value) ? 'nan' : value < 0 ? '-inf' : 'inf';
	const view = new DataView(new ArrayBuffer(8));
	view.setFloat64(0, Math.abs(value));
	const bits = view.getBigUint64(0);
	const exponent = Number((bits >> 52n) & 0x7ffn);
	const mantissa = (bits & 0xfffffffffffffn) | (exponent ? 1n << 52n : 0n);
	const exp = (exponent || 1) - 1023 - 52;
	let rounded = mantissa * 10n ** BigInt(precision);
	if(exp >= 0) rounded <<= BigInt(exp);
	else {
		const divisor = 1n << BigInt(-exp);
		const remainder = rounded % divisor;
		rounded /= divisor;
		if(remainder * 2n > divisor || (remainder * 2n === divisor && (rounded & 1n))) rounded++;
	}
	const digits = rounded.toString().padStart(precision + 1, '0');
	const sign = value < 0 || Object.is(value, -0) ? '-' : '';
	return sign + (precision ? digits.slice(0, -precision) + '.' + digits.slice(-precision) : digits);
}

type FmtArg = string | number | bigint;

// The printf conversions used by top.c. Byte widths and the order of the
// variadic * arguments follow snprintf, rather than JavaScript string length.
function snprintf(size: number, fmts: string, ...args: FmtArg[]): string {
	let i = 0;
	const result = fmts.replace(/%([-+ #0]*)(\*|\d+)?(?:\.(\*|\d*))?(hh|ll|[hlzjt])?([%csdiuxXof])/g,
		(_whole, flags: string, widthArg: string | undefined, precArg: string | undefined, length: string | undefined, conversion: string) => {
			if(conversion === '%') return '%';
			let width = widthArg === '*' ? Number(args[i++]) : Number(widthArg || 0);
			if(width < 0) {
				flags += '-';
				width = -width;
			}
			let precision = precArg === '*' ? Number(args[i++]) : precArg == null ? -1 : Number(precArg);
			if(precision < 0) precision = -1;
			const arg = args[i++];
			let value: string;
			let prefix = '';
			if(conversion === 's') {
				value = String(arg);
				if(precision >= 0) value = decoder.decode(encoder.encode(value).subarray(0, precision));
			} else if(conversion === 'c') {
				value = typeof arg === 'string' ? arg[0] ?? '\0' : String.fromCharCode(Number(arg));
			} else if(conversion === 'f') {
				value = fixed(Number(arg), precision < 0 ? 6 : precision);
				if(flags.includes('#') && precision === 0 && Number.isFinite(Number(arg))) value += '.';
			} else {
				let n = typeof arg === 'bigint' ? arg : BigInt(Math.trunc(Number(arg)));
				if('uxXo'.includes(conversion)) n = BigInt.asUintN(length === 'l' || length === 'll' || length === 'z' ? 64 : 32, n);
				const negative = n < 0n;
				if(negative) n = -n;
				value = precision === 0 && n === 0n ? '' : n.toString(conversion === 'o' ? 8 : /[xX]/.test(conversion) ? 16 : 10);
				if(conversion === 'X') value = value.toUpperCase();
				value = value.padStart(Math.max(0, precision), '0');
				if(negative) prefix = '-';
				else if(flags.includes('#') && n !== 0n && /[xX]/.test(conversion)) prefix = conversion === 'x' ? '0x' : '0X';
				else if(flags.includes('#') && conversion === 'o' && !value.startsWith('0')) prefix = '0';
			}
			if(/[dif]/.test(conversion)) {
				if(value.startsWith('-')) {
					prefix = '-';
					value = value.slice(1);
				} else if(!prefix) prefix = flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
			}
			const pad = Math.max(0, width - encoder.encode(prefix + value).length);
			if(flags.includes('-')) return prefix + value + ' '.repeat(pad);
			if(flags.includes('0') && !'sc'.includes(conversion) && (precision < 0 || conversion === 'f')) return prefix + '0'.repeat(pad) + value;
			return ' '.repeat(pad) + prefix + value;
		});
	return decoder.decode(encoder.encode(result).subarray(0, size - 1));
}

// Tiny useful routine(s), upstream lines 360-410.
export function fmtmk(fmts: string, ...args: FmtArg[]): string {
	return snprintf(BIGBUFSIZ, fmts, ...args);
}

export function mlen(mem: readonly number[]): number {
	let i = 0;
	for(; i < mem.length && mem[i]; i++);
	return i;
}

// A C pointer into mem is represented by an index into the same array.
export function msch(mem: readonly number[], obj: number, max: number): number | null {
	for(let i = 0; i < max; i++) {
		if(mem[i] === obj) return i;
	}
	return null;
}

// C strings in a mutable buffer, with the return pointer as a byte offset.
export function scat(dst: Uint8Array, offset: number, src: Uint8Array): number {
	while(dst[offset]) offset++;
	let i = 0;
	while(i < src.length && src[i]) dst[offset++] = src[i++];
	dst[offset] = 0;
	return offset;
}

export function tg2(x: number, y: number, cursorAddress: ((x: number, y: number) => string) | null): string {
	return cursorAddress ? cursorAddress(x, y) : '';
}

// Exit/Interrupt routines, upstream lines 416-672. Terminal lifecycle, async
// signal handling and libproc2 cleanup require the native command adapter.
export interface TopExit {
	stdout: string;
	stderr: string;
	status: 0 | 1;
}

export function bye_bye(str: string | null, batch: boolean, stdout = ''): TopExit {
	if(str !== null) return { stdout, stderr: str, status: 1 };
	return { stdout: stdout + (batch ? '\n' : ''), stderr: '', status: 0 };
}

export function error_exit(str: string, myname: string, batch: boolean): TopExit {
	return bye_bye(snprintf(256, '%s: %s\n', myname, str), batch);
}

// utf8_cols through utf8_proper_col, upstream 700-784. The width function
// is supplied by the locale host, matching wcwidth rather than JS length.
export type Wcwidth = (codepoint: number) => number;

function utf8_length(byte: number): number {
	if(byte < 0x80) return 1;
	if(byte >= 0xc2 && byte <= 0xdf) return 2;
	if(byte >= 0xe0 && byte <= 0xef) return 3;
	if(byte >= 0xf0 && byte <= 0xf4) return 4;
	return -1;
}

export function utf8_cols(bytes: Uint8Array, p: number, n: number, wcwidth: Wcwidth): number {
	if(n > 1) {
		n = wcwidth(decoder.decode(bytes.subarray(p, p+n)).codePointAt(0)!);
		if(n < 0) n = 1;
	}
	return n;
}

export function utf8_delta(str: string, wcwidth: Wcwidth): number {
	const bytes = encoder.encode(str);
	let p = 0, cnum = 0;
	while(p < bytes.length && bytes[p]) {
		const clen = utf8_length(bytes[p]);
		if(clen < 0) return 0;
		cnum += utf8_cols(bytes, p, clen, wcwidth);
		p += clen;
	}
	return p - cnum;
}

export function utf8_embody(str: string, width: number, wcwidth: Wcwidth): number {
	const bytes = encoder.encode(str);
	let p = 0, cnum = 0;
	if(width > 0) while(p < bytes.length && bytes[p]) {
		const clen = utf8_length(bytes[p]);
		if(clen < 0) return width;
		cnum += utf8_cols(bytes, p, clen, wcwidth);
		if(width < cnum) break;
		p += clen;
	}
	return p;
}

export function utf8_justify(str: string, width: number, justr: boolean, wcwidth: Wcwidth): string {
	const tmp = snprintf(SCREENMAX, '%.*s', utf8_embody(str, width, wcwidth), str);
	width += utf8_delta(tmp, wcwidth);
	return justify_pad(tmp, width, justr);
}

export function utf8_proper_col(str: string, col: number, tophysical: boolean): number {
	const bytes = encoder.encode(str);
	let p = 0, tlen = 0, cnum = 0;
	while(p < bytes.length && bytes[p]) {
		const clen = utf8_length(bytes[p]);
		if(clen < 0) return col;
		if(cnum + 1 > col && tophysical) break;
		p += clen;
		tlen += clen;
		if(tlen > col && !tophysical) break;
		cnum++;
	}
	return tophysical ? tlen : cnum;
}

// capsmk, top.c. Terminal capabilities are provided by the host, not
// inferred from process counters or from the terminal renderer.
export interface TopTerminfo {
	norm:string; bold:string; reverse:string; origPair:string; clrEol:string;
	setaf:(color:number)=>string; colors:number;
}
export interface TopCaps {
	captab:string[]; off:string; endline:string; header:string; rownorm:string; rowhigh:string;
	message:string; prompt:string;
}
export function capsmk(q:RCW,t:TopTerminfo):TopCaps {
	const flags=q.winflags,bold=flags&8?t.norm:t.bold;
	const off=t.norm+t.origPair,endline=off+t.clrEol;
	const color=Boolean(flags&0x800)&&t.colors>0;
	const sum=color?t.setaf(q.summclr):'';
	const message=(color?t.setaf(q.msgsclr):'')+t.reverse;
	const prompt=(color?t.setaf(q.msgsclr):'')+bold;
	const header=(color?t.setaf(q.headclr):'')+t.reverse;
	const rownorm=color?off+t.setaf(q.taskclr):t.norm;
	const rowhigh=rownorm+(flags&0x400?bold:t.reverse);
	return {captab:[t.norm,t.norm,bold,sum,message,prompt,header,rowhigh,rownorm],
		off,endline,header,rownorm,rowhigh,message,prompt};
}

// Small I/O support, upstream lines 1458-1478. LC_NUMERIC=C, including the
// comma fallback and float32 conversion of the integer and decimal results.
// show_special, upstream 981-1060. Capabilities are supplied by terminfo.
export function show_special(glob: string, Screen_cols: number, wcwidth: Wcwidth,
	captab: readonly string[] = [], Caps_off = '', Caps_endline = ''): string {
	let out = '';
	let lin_end: number;
	while((lin_end = glob.indexOf('\n')) >= 0) {
		const lin = glob.slice(0, lin_end);
		let room = Screen_cols, sub_beg = 0, row = '';
		while(sub_beg < lin.length && room > 0) {
			const m = /~([0-8])/.exec(lin.slice(sub_beg));
			const sub_end = m ? sub_beg + m.index : lin.length;
			const sub = lin.slice(sub_beg, sub_end);
			const bytes = encoder.encode(sub);
			const chunk = decoder.decode(bytes.subarray(0, utf8_embody(sub, room, wcwidth)));
			row += (captab[m ? Number(m[1]) : 0] ?? '') + chunk + Caps_off;
			room -= bytes.length - utf8_delta(sub, wcwidth);
			sub_beg = sub_end + 2;
		}
		out += row + Caps_endline + '\n';
		glob = glob.slice(lin_end + 1);
	}
	if(glob) out += decoder.decode(encoder.encode(glob).subarray(0, utf8_embody(glob, Screen_cols - 1, wcwidth)));
	return out;
}

export function mkfloat(str: string, whole: boolean): number | null {
	let num: number;
	if(whole) {
		const match = /^\s*([+-]?)(0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*)$/.exec(str);
		if(!match) return null;
		const digits = match[2];
		const radix = /^0x/i.test(digits) ? 16 : digits.startsWith('0') ? 8 : 10;
		num = parseInt(digits, radix) * (match[1] === '-' ? -1 : 1);
	} else {
		let tmp = decoder.decode(encoder.encode(str).subarray(0, SMLBUFSIZ - 1));
		// strtof accepts hexadecimal floats in addition to decimal numbers.
		const parse = (text: string): number | null => {
			if(/^\s*[+-]?(?:infinity|inf)$/i.test(text)) return text.trimStart().startsWith('-') ? -Infinity : Infinity;
			const hex = /^\s*([+-]?)0x([0-9a-f]*)(?:\.([0-9a-f]*))?(?:p([+-]?\d+))?$/i.exec(text);
			if(hex && (hex[2] || hex[3])) {
				const frac = hex[3] ?? '';
				return parseInt(hex[2] + frac, 16) * 2 ** (Number(hex[4] ?? 0) - frac.length * 4) * (hex[1] === '-' ? -1 : 1);
			}
			if(!/^\s*[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
			return Number(text);
		};
		let result = parse(tmp);
		if(result === null) {
			tmp = tmp.replace(',', '.');
			result = parse(tmp);
		}
		if(result === null) return null;
		num = result;
	}
	num = Math.fround(num);
	return num < INT_MAX ? num : null;
}

// Small Utility routines, upstream lines 1553-1567.
export function hex_make(num: bigint | number, noz: boolean): string {
	const n = BigInt.asUintN(64, BigInt(num));
	const buf = n.toString(16).padStart(8, '0');
	return noz ? buf.replace(/0/g, '.') : buf;
}

export interface UserSelection {
	usrseltyp: '' | 'u' | 'U';
	usrselflg: boolean;
	usrseluid: number | null;
}

export function user_certify(q: UserSelection, str: string, typ: 'u' | 'U', monpids: number[], getpwnam: (name: string) => number | null): string | null {
	monpids.length = 0;
	q.usrseltyp = '';
	q.usrselflg = true;
	if(str) {
		if(str[0] === '!') {
			str = str.slice(1);
			q.usrselflg = false;
		}
		const numeric = /^\s*([+-]?)(0[xX][\da-fA-F]+|0[0-7]*|[1-9]\d*)$/.exec(str);
		let num: number | null = null;
		if(numeric) {
			const digits = numeric[2];
			const value = BigInt(/^0x/i.test(digits) ? digits : digits.startsWith('0') ? '0o' + digits : digits);
			num = Number(BigInt.asUintN(32, numeric[1] === '-' ? -value : value));
		} else if(!str) num = 0;
		else num = getpwnam(str);
		if(num === null) return Norm_nlstab.BAD_username_txt;
		q.usrseluid = num;
		q.usrseltyp = typ;
	}
	return null;
}

// Basic Formatting support, upstream lines 1606-1904.
export function justify_pad(str: string, width: number, justr: boolean): string {
	return snprintf(SCREENMAX, justr ? '%*.*s%s' : '%-*.*s%s', width, width, str, COLPADSTR);
}

export function make_chr(ch: string, width: number, justr: boolean): string {
	return justify_pad(snprintf(SMLBUFSIZ, '%c', ch), width, justr);
}

export interface FormattingState {
	zero_suppress: boolean;
	tics_scaled: number;
	autox: Set<number>;
}

export function make_num(num: number | bigint, width: number, justr: boolean, col: number, noz: boolean, rc: FormattingState): string {
	let buf = '';
	if(!(noz && rc.zero_suppress && (num === 0 || num === 0n))) {
		buf = snprintf(SMLBUFSIZ, '%ld', num);
		if(width < encoder.encode(buf).length) {
			if(width <= 0 || width >= SMLBUFSIZ) width = SMLBUFSIZ - 1;
			buf = buf.slice(0, width - 1) + COLPLUSCH;
			if(col >= 0 && col < 78) rc.autox.add(col);
		}
	}
	return justify_pad(buf, width, justr);
}

export function make_str(str: string, width: number, justr: boolean, col: number, rc: FormattingState): string {
	let buf = snprintf(SCREENMAX, '%s', str);
	if(width < encoder.encode(str).length) {
		if(width <= 0 || width >= SCREENMAX) width = SCREENMAX - 1;
		buf = decoder.decode(encoder.encode(buf).subarray(0, width - 1)) + COLPLUSCH;
		if(col >= 0 && col < 78) rc.autox.add(col);
	}
	return justify_pad(buf, width, justr);
}

export function make_str_utf8(str: string, width: number, justr: boolean, col: number, rc: FormattingState, wcwidth: Wcwidth): string {
	let delta = utf8_delta(str, wcwidth);
	let buf = snprintf(SCREENMAX, '%s', str);
	if(width + delta < encoder.encode(str).length) {
		buf = snprintf(SCREENMAX, '%.*s%c', utf8_embody(str, width-1, wcwidth), str, COLPLUSCH);
		delta = utf8_delta(buf, wcwidth);
		if(col >= 0 && col < EU_MAXPFLGS) rc.autox.add(col);
	}
	return justify_pad(buf, width + delta, justr);
}

export function scale_mem(target: number, num: number, width: number, justr: boolean, rc: FormattingState): string {
	num = Math.fround(num);
	if(rc.zero_suppress && num <= 0) return justify_pad('', width, justr);
	for(let i = 0; i < 5; i++) {
		if(i >= target) {
			const buf = i === 0 ? fixed(num, 0) : fixed(num, 1) + Scaled_sfxtab[i];
			if(width >= buf.length) return justify_pad(buf, width, justr);
		}
		num = Math.fround(num / 1024);
	}
	return justify_pad('?', width, justr);
}

export function scale_num(num: number, width: number, justr: boolean, rc: FormattingState): string {
	num = Math.fround(num);
	if(rc.zero_suppress && num <= 0) return justify_pad('', width, justr);
	let buf = fixed(num, 0);
	if(width >= buf.length) return justify_pad(buf, width, justr);
	for(const suffix of Scaled_sfxtab) {
		num = Math.fround(num / 1024);
		buf = fixed(num, 1) + suffix;
		if(width >= buf.length) return justify_pad(buf, width, justr);
		buf = fixed(num, 0) + suffix;
		if(width >= buf.length) return justify_pad(buf, width, justr);
	}
	return justify_pad('?', width, justr);
}

export function scale_pcnt(num: number, width: number, justr: boolean, xtra: boolean, rc: FormattingState): string {
	num = Math.fround(num);
	if(rc.zero_suppress && num <= 0) return justify_pad('', width, justr);
	for(let precision = xtra ? 3 : 1; precision >= 0; precision--) {
		const buf = fixed(num, precision);
		if(width >= buf.length) return justify_pad(buf, width, justr);
	}
	return justify_pad('?', width, justr);
}

export function scale_tics(tics: bigint, width: number, justr: boolean, target: number, hertz: bigint, rc: FormattingState): string {
	let nt = tics * 100n / hertz;
	if(rc.zero_suppress && nt <= 0n) return justify_pad('', width, justr);
	const cent = nt % 100n;
	const secs = nt /= 100n;
	const mins = nt /= 60n;
	const hour = nt /= 60n;
	const days = nt /= 24n;
	const week = nt / 7n;
	const two = (n: bigint) => n.toString().padStart(2, '0');
	if(rc.tics_scaled > target) target += rc.tics_scaled - target;
	const candidates: (string | null)[] = [
		mins <= 360n ? `${mins}:${two(secs % 60n)}.${two(cent)}` : null,
		mins <= 360n ? `${mins}:${two(secs % 60n)}` : null,
		hour <= 96n ? `${hour},${two(mins % 60n)}` : null,
		days <= 14n ? `${days}d+${hour % 24n}h` : null,
		days <= 14n ? `${days}d` : null,
		`${week}w+${days % 7n}d`,
		`${week}w`,
	];
	for(let i = target; i < candidates.length; i++) {
		const buf = candidates[i];
		if(buf !== null && width >= buf.length) return justify_pad(buf, width, justr);
	}
	return justify_pad('?', width, justr);
}

// Fieldstab, upstream lines 1910-2026. Indices are the pflag enum order.
export const Fieldstab = [
	{ field: 'EU_PID', width: 0, scale: -1, align: true, item: 'PIDS_ID_PID' },
	{ field: 'EU_PPD', width: 0, scale: -1, align: true, item: 'PIDS_ID_PPID' },
	{ field: 'EU_UED', width: 5, scale: -1, align: true, item: 'PIDS_ID_EUID' },
	{ field: 'EU_UEN', width: 8, scale: -1, align: false, item: 'PIDS_ID_EUSER' },
	{ field: 'EU_URD', width: 5, scale: -1, align: true, item: 'PIDS_ID_RUID' },
	{ field: 'EU_URN', width: 8, scale: -1, align: false, item: 'PIDS_ID_RUSER' },
	{ field: 'EU_USD', width: 5, scale: -1, align: true, item: 'PIDS_ID_SUID' },
	{ field: 'EU_USN', width: 8, scale: -1, align: false, item: 'PIDS_ID_SUSER' },
	{ field: 'EU_GID', width: 5, scale: -1, align: true, item: 'PIDS_ID_EGID' },
	{ field: 'EU_GRP', width: 8, scale: -1, align: false, item: 'PIDS_ID_EGROUP' },
	{ field: 'EU_PGD', width: 0, scale: -1, align: true, item: 'PIDS_ID_PGRP' },
	{ field: 'EU_TTY', width: 8, scale: -1, align: false, item: 'PIDS_TTY_NAME' },
	{ field: 'EU_TPG', width: 0, scale: -1, align: true, item: 'PIDS_ID_TPGID' },
	{ field: 'EU_SID', width: 0, scale: -1, align: true, item: 'PIDS_ID_SESSION' },
	{ field: 'EU_PRI', width: 3, scale: -1, align: true, item: 'PIDS_PRIORITY' },
	{ field: 'EU_NCE', width: 3, scale: -1, align: true, item: 'PIDS_NICE' },
	{ field: 'EU_THD', width: 3, scale: -1, align: true, item: 'PIDS_NLWP' },
	{ field: 'EU_CPN', width: 0, scale: -1, align: true, item: 'PIDS_PROCESSOR' },
	{ field: 'EU_CPU', width: 5, scale: -1, align: true, item: 'PIDS_TICS_ALL_DELTA' },
	{ field: 'EU_TME', width: 6, scale: -1, align: true, item: 'PIDS_TICS_ALL' },
	{ field: 'EU_TM2', width: 9, scale: -1, align: true, item: 'PIDS_TICS_ALL' },
	{ field: 'EU_MEM', width: 5, scale: -1, align: true, item: 'PIDS_MEM_RES' },
	{ field: 'EU_VRT', width: 7, scale: 0, align: true, item: 'PIDS_MEM_VIRT' },
	{ field: 'EU_SWP', width: 6, scale: 0, align: true, item: 'PIDS_VM_SWAP' },
	{ field: 'EU_RES', width: 6, scale: 0, align: true, item: 'PIDS_MEM_RES' },
	{ field: 'EU_COD', width: 6, scale: 0, align: true, item: 'PIDS_MEM_CODE' },
	{ field: 'EU_DAT', width: 7, scale: 0, align: true, item: 'PIDS_MEM_DATA' },
	{ field: 'EU_SHR', width: 6, scale: 0, align: true, item: 'PIDS_MEM_SHR' },
	{ field: 'EU_FL1', width: 4, scale: -1, align: true, item: 'PIDS_FLT_MAJ' },
	{ field: 'EU_FL2', width: 4, scale: -1, align: true, item: 'PIDS_FLT_MIN' },
	{ field: 'EU_DRT', width: 4, scale: -1, align: true, item: 'PIDS_noop' },
	{ field: 'EU_STA', width: 1, scale: -1, align: true, item: 'PIDS_STATE' },
	{ field: 'EU_CMD', width: -1, scale: -1, align: false, item: 'PIDS_CMD' },
	{ field: 'EU_WCH', width: 10, scale: -1, align: false, item: 'PIDS_WCHAN_NAME' },
	{ field: 'EU_FLG', width: 8, scale: -1, align: false, item: 'PIDS_FLAGS' },
	{ field: 'EU_CGR', width: -1, scale: -1, align: false, item: 'PIDS_CGROUP' },
	{ field: 'EU_SGD', width: -1, scale: -1, align: false, item: 'PIDS_SUPGIDS' },
	{ field: 'EU_SGN', width: -1, scale: -1, align: false, item: 'PIDS_SUPGROUPS' },
	{ field: 'EU_TGD', width: 0, scale: -1, align: true, item: 'PIDS_ID_TGID' },
	{ field: 'EU_OOA', width: 5, scale: -1, align: true, item: 'PIDS_OOM_ADJ' },
	{ field: 'EU_OOM', width: 4, scale: -1, align: true, item: 'PIDS_OOM_SCORE' },
	{ field: 'EU_ENV', width: -1, scale: -1, align: false, item: 'PIDS_ENVIRON' },
	{ field: 'EU_FV1', width: 3, scale: -1, align: true, item: 'PIDS_FLT_MAJ_DELTA' },
	{ field: 'EU_FV2', width: 3, scale: -1, align: true, item: 'PIDS_FLT_MIN_DELTA' },
	{ field: 'EU_USE', width: 6, scale: 0, align: true, item: 'PIDS_VM_USED' },
	{ field: 'EU_NS1', width: 10, scale: -1, align: true, item: 'PIDS_NS_IPC' },
	{ field: 'EU_NS2', width: 10, scale: -1, align: true, item: 'PIDS_NS_MNT' },
	{ field: 'EU_NS3', width: 10, scale: -1, align: true, item: 'PIDS_NS_NET' },
	{ field: 'EU_NS4', width: 10, scale: -1, align: true, item: 'PIDS_NS_PID' },
	{ field: 'EU_NS5', width: 10, scale: -1, align: true, item: 'PIDS_NS_USER' },
	{ field: 'EU_NS6', width: 10, scale: -1, align: true, item: 'PIDS_NS_UTS' },
	{ field: 'EU_LXC', width: 8, scale: -1, align: false, item: 'PIDS_LXCNAME' },
	{ field: 'EU_RZA', width: 6, scale: 0, align: true, item: 'PIDS_VM_RSS_ANON' },
	{ field: 'EU_RZF', width: 6, scale: 0, align: true, item: 'PIDS_VM_RSS_FILE' },
	{ field: 'EU_RZL', width: 6, scale: 0, align: true, item: 'PIDS_VM_RSS_LOCKED' },
	{ field: 'EU_RZS', width: 6, scale: 0, align: true, item: 'PIDS_VM_RSS_SHARED' },
	{ field: 'EU_CGN', width: -1, scale: -1, align: false, item: 'PIDS_CGNAME' },
	{ field: 'EU_NMA', width: 0, scale: -1, align: true, item: 'PIDS_PROCESSOR_NODE' },
	{ field: 'EU_LID', width: 5, scale: -1, align: true, item: 'PIDS_ID_LOGIN' },
	{ field: 'EU_EXE', width: -1, scale: -1, align: false, item: 'PIDS_EXE' },
	{ field: 'EU_RSS', width: 6, scale: 0, align: true, item: 'PIDS_SMAP_RSS' },
	{ field: 'EU_PSS', width: 6, scale: 0, align: true, item: 'PIDS_SMAP_PSS' },
	{ field: 'EU_PZA', width: 6, scale: 0, align: true, item: 'PIDS_SMAP_PSS_ANON' },
	{ field: 'EU_PZF', width: 6, scale: 0, align: true, item: 'PIDS_SMAP_PSS_FILE' },
	{ field: 'EU_PZS', width: 6, scale: 0, align: true, item: 'PIDS_SMAP_PSS_SHMEM' },
	{ field: 'EU_USS', width: 6, scale: 0, align: true, item: 'PIDS_SMAP_PRV_TOTAL' },
	{ field: 'EU_IRB', width: 6, scale: -1, align: true, item: 'PIDS_IO_READ_BYTES' },
	{ field: 'EU_IRO', width: 5, scale: -1, align: true, item: 'PIDS_IO_READ_OPS' },
	{ field: 'EU_IWB', width: 6, scale: -1, align: true, item: 'PIDS_IO_WRITE_BYTES' },
	{ field: 'EU_IWO', width: 5, scale: -1, align: true, item: 'PIDS_IO_WRITE_OPS' },
	{ field: 'EU_AGI', width: 5, scale: -1, align: true, item: 'PIDS_AUTOGRP_ID' },
	{ field: 'EU_AGN', width: 4, scale: -1, align: true, item: 'PIDS_AUTOGRP_NICE' },
	{ field: 'EU_TM3', width: 7, scale: -1, align: true, item: 'PIDS_TICS_BEGAN' },
	{ field: 'EU_TM4', width: 7, scale: -1, align: true, item: 'PIDS_TIME_ELAPSED' },
	{ field: 'EU_CUU', width: 6, scale: -1, align: true, item: 'PIDS_UTILIZATION' },
	{ field: 'EU_CUC', width: 7, scale: -1, align: true, item: 'PIDS_UTILIZATION_C' },
	{ field: 'EU_NS7', width: 10, scale: -1, align: true, item: 'PIDS_NS_CGROUP' },
	{ field: 'EU_NS8', width: 10, scale: -1, align: true, item: 'PIDS_NS_TIME' },
	{ field: 'eu_CMDLINE', width: -1, scale: -1, align: null, item: 'PIDS_CMDLINE' },
	{ field: 'eu_TICS_ALL_C', width: -1, scale: -1, align: null, item: 'PIDS_TICS_ALL_C' },
	{ field: 'eu_ID_FUID', width: -1, scale: -1, align: null, item: 'PIDS_ID_FUID' },
	{ field: 'eu_CMDLINE_V', width: -1, scale: -1, align: null, item: 'PIDS_CMDLINE_V' },
	{ field: 'eu_ENVIRON_V', width: -1, scale: -1, align: null, item: 'PIDS_ENVIRON_V' },
	{ field: 'eu_TREE_HID', width: -1, scale: -1, align: null, item: 'PIDS_extra' },
	{ field: 'eu_TREE_LVL', width: -1, scale: -1, align: null, item: 'PIDS_extra' },
	{ field: 'eu_TREE_ADD', width: -1, scale: -1, align: null, item: 'PIDS_extra' },
] as const;
export const EU_MAXPFLGS = 78;
export type FieldId = typeof Fieldstab[number]['field'];

// Per-invocation copy: zap_fieldstab and widths_resize mutate these widths.
export type FieldDesc = { field: FieldId; width: number; scale: number; align: boolean | null; item: string };
export interface FieldWindow {
	rc: RCW;
	winnum: number;
	begpflg: number;
	endpflg: number;
	pflgsall: number[];
	procflgs: number[];
	varcolsz: number;
	columnhdr: string;
	usrseltyp: string;
	selection?:UserSelection;
	begtask?:number;varcolbeg?:number;focus_pid?:number;winlines?:number;taskCount?:number;firstPid?:number|null;
	findstr?:string;found?:boolean;lastRows?:{index:number;text:string}[];
	idleSaved?:number;
}

const field_index = (f: FieldId) => Fieldstab.findIndex(entry => entry.field === f);
const N_col = (f: number) => Head_nlstab[Fieldstab[f].field];

// adj_geometry, upstream 2035-2160. Cache width override once per invocation.
export interface GeometryState {w_set:boolean; w_cols:number; w_rows:number}
export function adj_geometry(state: GeometryState, cols: number, rows: number, Batch: boolean,
	Width_mode: number, env: Readonly<Record<string,string|undefined>>, q: RCW, Cap_avoid_eol=false) {
	let Screen_cols=Math.max(3,Math.min(SCREENMAX,cols-(Cap_avoid_eol?1:0))), Screen_rows=rows;
	if(!state.w_set) {
		if(Width_mode>0) state.w_cols=Width_mode;
		else if(Width_mode<0) {
			const read=(s:string|undefined)=>{
				if(!s||!/^\s*\+?(?:0[xX][0-9a-fA-F]+|0[0-7]*|[1-9][0-9]*)$/.test(s)) return 0;
				const value=s.trim().replace(/^\+/,'');
				const n=/^0[xX]/.test(value)?Number.parseInt(value,16):value.startsWith('0')?Number.parseInt(value,8):Number(value);
				return n>0&&n<=INT_MAX?n:0;
			};
			state.w_cols=Math.max(3,read(env.COLUMNS)||SCREENMAX);
			state.w_rows=read(env.LINES);
			if(state.w_rows) state.w_rows=Math.max(3,state.w_rows);
		}
		state.w_cols=Math.min(SCREENMAX,state.w_cols);
		state.w_set=true;
	}
	if(Batch) {
		if(state.w_cols) Screen_cols=state.w_cols;
		Screen_rows=state.w_rows||INT_MAX;
	} else {
		if(state.w_cols&&state.w_cols<Screen_cols) Screen_cols=state.w_cols;
		if(state.w_rows&&state.w_rows<Screen_rows) Screen_rows=state.w_rows;
	}
	const clamp=(n:number)=>Math.max(10,Math.min(100,Math.trunc(n)));
	let cpuLen:number, memLen:number;
	if(q.double_up) {
		const num=q.double_up+1,pfx=q.double_up<2?25:12;
		cpuLen=clamp((Screen_cols-2*q.double_up-num*(pfx+2))/num);
		memLen=clamp((Screen_cols-2-2*(pfx+2))/2);
		if(num>2) {
			const cpuGRAPH=12+cpuLen+2,nxtGRAPH=cpuGRAPH+2;
			let len=cpuGRAPH;
			while(len+nxtGRAPH<=100) len+=nxtGRAPH;
			memLen=len-14;
		}
	} else memLen=cpuLen=clamp(Screen_cols-27);
	const graph=(length:number,style:number):GraphParms=>({length,style,adjust:Math.fround(length/100),total:0n,part1:0n,part2:0n});
	return {Screen_cols,Screen_rows,cpuGraph:graph(cpuLen,q.graph_cpus),memGraph:graph(memLen,q.graph_mems)};
}

// build_headers, upstream 2166-2275: C-locale text and item selection.
// Header/row terminfo capabilities are applied by the screen layer.
export function build_headers(table: FieldDesc[], windows: FieldWindow[], altscr: boolean, bot_items: number[] = []): string[] {
	const Pids_itms: string[] = table.map((_, i) => i < field_index('eu_TREE_HID') ? 'PIDS_noop' : 'PIDS_extra');
	const ckITEM = (f: number) => { Pids_itms[f] = table[f].item; };
	const ck = (f: FieldId) => ckITEM(field_index(f));
	ck('EU_PID'); ck('EU_STA'); ck('EU_CMD');
	for(const w of windows) {
		const flags = w.rc.winflags;
		if(altscr && !(flags & 0x10)) continue;
		const ckCMDS = () => { if(flags & 0x80) ck('eu_CMDLINE'); };
		w.columnhdr = altscr ? String(w.winnum) : '';
		for(const f of w.procflgs) {
			if(f >= EU_MAXPFLGS) continue;
			ckITEM(f);
			const entry = table[f];
			switch(entry.field) {
				case 'EU_CMD': ckCMDS(); break;
				case 'EU_CPU': ck('EU_THD'); break;
				case 'EU_TME':
				case 'EU_TM2':
					if(flags & 0x40) ck('eu_TICS_ALL_C');
					break;
			}
			w.columnhdr += justify_pad(N_col(f), entry.width === -1 ? w.varcolsz : entry.width,
				Boolean(flags & (entry.align ? 0x20000 : 0x40000)));
		}
		if(!(flags & 0x20)) ck('EU_CPU');
		if(flags & 0x2) {
			ck('EU_CPU'); ck('EU_PPD'); ck('EU_TGD'); ck('EU_TM3'); ck('eu_TREE_HID'); ck('eu_TREE_LVL'); ck('eu_TREE_ADD');
		}
		if(w.usrseltyp) {
			ck('EU_UED'); ck('EU_URD'); ck('EU_USD'); ck('eu_ID_FUID');
		}
		const f = w.rc.sortindx;
		if(f === field_index('EU_CMD')) ckCMDS();
		else {
			ckITEM(f);
			if(table[f].item === 'PIDS_TICS_ALL' && flags & 0x40) ck('eu_TICS_ALL_C');
		}
		for(const f of bot_items) ckITEM(f);
	}
	return Pids_itms;
}

// calibrate_fields, upstream 2280-2367. Screen geometry and procps_pids_reset
// are supplied by the caller. EU_XON/XOF are zero-width highlight markers.
export function calibrate_fields(table: FieldDesc[], windows: FieldWindow[], Screen_cols: number, altscr: boolean, bot_items: number[] = []): string[] {
	initialize_nls();
	const EU_XON = EU_MAXPFLGS, EU_XOF = EU_MAXPFLGS + 1;
	for(const w of windows) {
		if(altscr && !(w.rc.winflags & 0x10)) continue;
		w.pflgsall = [];
		for(let i = 0; i < EU_MAXPFLGS; i++) {
			if(w.rc.fieldscur[i] & 1) {
				const f = (w.rc.fieldscur[i] >> 1) - 37;
				if((w.rc.winflags & 0x200) && f === w.rc.sortindx) w.pflgsall.push(EU_XON, f, EU_XOF);
				else w.pflgsall.push(f);
			}
		}
		if(!w.pflgsall.length) w.pflgsall.push(field_index('EU_PID'));
		w.varcolsz = 0;
		let varcolcnt = 0;
		let used = altscr ? 1 : 0;
		w.procflgs = [];
		for(let i = w.begpflg; i < w.pflgsall.length; i++) {
			const f = w.pflgsall[i];
			if(f >= EU_MAXPFLGS) { w.procflgs.push(f); continue; }
			const h = N_col(f);
			const len = (table[f].width === -1 ? encoder.encode(h).length : table[f].width) + 1;
			if(Screen_cols < used + len) break;
			if(table[f].width === -1) { varcolcnt++; w.varcolsz += encoder.encode(h).length; }
			used += len;
			w.procflgs.push(f);
		}
		if(w.procflgs.at(-1) === EU_XON) w.procflgs.pop();
		w.varcolsz += Screen_cols - used;
		if(varcolcnt) w.varcolsz = Math.trunc(w.varcolsz / varcolcnt);
		used = altscr ? 1 : 0;
		w.endpflg = 0;
		for(let i = w.pflgsall.length - 1; i >= 0; i--) {
			const f = w.pflgsall[i];
			if(f >= EU_MAXPFLGS) { w.endpflg = i; continue; }
			const len = (table[f].width === -1 ? encoder.encode(N_col(f)).length : table[f].width) + 1;
			if(Screen_cols < used + len) break;
			used += len;
			w.endpflg = i;
		}
		if(w.pflgsall[w.endpflg] === EU_XOF) w.endpflg++;
	}
	return build_headers(table, windows, altscr, bot_items);
}

// widths_resize, upstream 2566-2581.
// display_fields and fields_utility, upstream 2408-2557. The terminfo
// cursor/attribute output is supplied by the interactive caller.
export interface FieldEditor {focus:number; moving:boolean}
export function display_fields(q: RCW, focus:number, extend:boolean, cols:number, rows:number) {
	const rmax=rows-4, mxCOL=Math.max(1,Math.trunc(cols/11));
	if(rmax<Math.ceil(EU_MAXPFLGS/mxCOL))return {error:Norm_nlstab.XTRA_winsize_txt,cells:[]};
	const ncols=Math.ceil(EU_MAXPFLGS/rmax), xadd=ncols>1?1:0;
	const cmax=Math.min(ncols>1?Math.trunc(cols/ncols):cols,32+xadd);
	const smax=cmax-10-xadd;
	if(smax<0)return {error:Norm_nlstab.XTRA_winsize_txt,cells:[]};
	const cells=[];
	for(let i=0;i<EU_MAXPFLGS;i++) {
		const f=(q.fieldscur[i]>>1)-37, active=Boolean(q.fieldscur[i]&1);
		const name=N_col(f), desc=Desc_nlstab[Fieldstab[f].field];
		const label=name.slice(0,8).padEnd(8),suffix=('= '+desc.slice(0,Math.max(0,smax-2))).slice(0,smax).padEnd(smax);
		cells.push({x:Math.trunc(i/rmax)*cmax,y:i%rmax+4,active,focused:i===focus,extended:i===focus&&extend,label,suffix,text:(active?'*':' ')+' '+label+' '+suffix});
	}
	return {error:null,cells};
}
export function fields_utility(rc: RCF, ed:FieldEditor, key:string):boolean {
	let w=rc.win[rc.win_index];
	const move=(next:number)=>{
		if(next<0||next>=EU_MAXPFLGS)return;
		if(ed.moving)[w.fieldscur[ed.focus],w.fieldscur[next]]=[w.fieldscur[next],w.fieldscur[ed.focus]];
		ed.focus=next;
	};
	switch(key) {
		case 'UP': move(ed.focus-1);break;
		case 'DOWN': move(ed.focus+1);break;
		case 'LEFT':case 'ENTER':ed.moving=false;break;
		case 'RIGHT':ed.moving=true;break;
		case 'HOME':case 'PGUP':if(!ed.moving)ed.focus=0;break;
		case 'END':case 'PGDN':if(!ed.moving)ed.focus=EU_MAXPFLGS-1;break;
		case ' ':case 'd':if(!ed.moving){w.fieldscur[ed.focus]^=1;w.winflags&=~0x200;}break;
		case 's':if(!ed.moving){w.sortindx=(w.fieldscur[ed.focus]>>1)-37;w.winflags&=~(0x200|2);}break;
		case 'a':case 'w':
			rc.win_index=(rc.win_index+(key==='a'?1:3))%4;
			w=rc.win[rc.win_index];ed.focus=Math.max(0,w.fieldscur.findIndex(x=>(x>>1)-37===w.sortindx));ed.moving=false;break;
		case 'q':case 'ESC':return false;
	}
	return true;
}

export function widths_resize(table: FieldDesc[], autox: Set<number>): boolean {
	let Autox_found = false;
	for(let i = 0; i < EU_MAXPFLGS; i++) {
		if(autox.delete(i)) {
			table[i].width++;
			Autox_found = true;
		}
	}
	return Autox_found;
}

// zap_fieldstab, upstream 2587-2716. WIDEN_COLUMN is off in this build.
export function zap_fieldstab(table: FieldDesc[], once: boolean, pid_length: number, Cpu_cnt: number, Numa_node_tot: number,
	Rc: RCF, Thread_mode: boolean): number {
	initialize_nls();
	const set_width = (fields: FieldId[], width: number) => {
		for(const f of fields) table[field_index(f)].width = width;
	};
	if(!once) {
		set_width(['EU_CPN'], 1);
		set_width(['EU_NMA'], 2);
		if(pid_length > 10) throw new Error(Norm_nlstab.FAIL_widepid_txt);
		set_width(['EU_PID','EU_PPD','EU_PGD','EU_SID','EU_TGD','EU_TPG'], Math.max(5, pid_length));
	}
	let Cpu_pmax = 99.9;
	if(Rc.mode_irixps && Cpu_cnt > 1 && !Thread_mode) {
		Cpu_pmax = Math.min(100 * Cpu_cnt, Cpu_cnt > 1000 ? 9999999 : Cpu_cnt > 100 ? 999999 : Cpu_cnt > 10 ? 99999 : 999.9);
	}
	const cpu_digits = String(Cpu_cnt).length, numa_digits = String(Numa_node_tot).length;
	if(cpu_digits > 5) throw new Error(Norm_nlstab.FAIL_widecpu_txt);
	if(cpu_digits > 1) set_width(['EU_CPN'], cpu_digits);
	if(numa_digits > 2) set_width(['EU_NMA'], numa_digits);
	if(Rc.fixed_widest >= 0) {
		set_width(['EU_UED','EU_URD','EU_USD','EU_GID'], 5 + Rc.fixed_widest);
		set_width(['EU_UEN','EU_URN','EU_USN','EU_GRP','EU_TTY','EU_LXC'], 8 + Rc.fixed_widest);
		set_width(['EU_WCH','EU_NS1','EU_NS2','EU_NS3','EU_NS4','EU_NS5','EU_NS6','EU_NS7','EU_NS8'], 10 + Rc.fixed_widest);
	}
	for(const f of ['EU_VRT','EU_SWP','EU_RES','EU_COD','EU_DAT','EU_SHR','EU_USE','EU_RZA','EU_RZF','EU_RZL','EU_RZS','EU_RSS','EU_PSS','EU_PZA','EU_PZF','EU_PZS','EU_USS'] as const)
		table[field_index(f)].scale = Rc.task_mscale;
	return Cpu_pmax;
}

const DEF_FIELDS = [
	75, 81, 103, 105, 119, 123, 129, 137, 111, 117, 115, 139, 76, 78, 82, 84, 86, 88, 90, 92,
	94, 96, 98, 100, 106, 108, 112, 120, 124, 126, 130, 132, 134, 140, 142, 144, 146, 148, 150, 152,
	154, 156, 158, 160, 162, 164, 166, 168, 170, 172, 174, 176, 178, 180, 182, 184, 186, 188, 190, 192,
	194, 196, 198, 200, 202, 204, 206, 208, 210, 212, 214, 216, 218, 220, 222, 224, 226, 228, 230, 232,
	234, 236, 238, 240, 242, 244, 246, 248, 250, 252, 254, 256, 258, 260, 262, 264, 266, 268, 270, 272,
];
const JOB_FIELDS = [
	75, 77, 115, 111, 117, 80, 103, 105, 137, 119, 123, 128, 120, 79, 139, 82, 84, 86, 88, 90,
	92, 94, 96, 98, 100, 106, 108, 112, 124, 126, 130, 132, 134, 140, 142, 144, 146, 148, 150, 152,
	154, 156, 158, 160, 162, 164, 166, 168, 170, 172, 174, 176, 178, 180, 182, 184, 186, 188, 190, 192,
	194, 196, 198, 200, 202, 204, 206, 208, 210, 212, 214, 216, 218, 220, 222, 224, 226, 228, 230, 232,
	234, 236, 238, 240, 242, 244, 246, 248, 250, 252, 254, 256, 258, 260, 262, 264, 266, 268, 270, 272,
];
const MEM_FIELDS = [
	75, 117, 119, 120, 123, 125, 127, 129, 131, 154, 132, 156, 135, 136, 102, 104, 111, 139, 76, 78,
	80, 82, 84, 86, 88, 90, 92, 94, 96, 98, 100, 106, 108, 112, 114, 140, 142, 144, 146, 148,
	150, 152, 158, 160, 162, 164, 166, 168, 170, 172, 174, 176, 178, 180, 182, 184, 186, 188, 190, 192,
	194, 196, 198, 200, 202, 204, 206, 208, 210, 212, 214, 216, 218, 220, 222, 224, 226, 228, 230, 232,
	234, 236, 238, 240, 242, 244, 246, 248, 250, 252, 254, 256, 258, 260, 262, 264, 266, 268, 270, 272,
];
const USR_FIELDS = [
	75, 77, 79, 81, 85, 97, 115, 111, 117, 137, 139, 82, 86, 88, 90, 92, 94, 98, 100, 102,
	104, 106, 108, 112, 118, 120, 122, 124, 126, 128, 130, 132, 134, 140, 142, 144, 146, 148, 150, 152,
	154, 156, 158, 160, 162, 164, 166, 168, 170, 172, 174, 176, 178, 180, 182, 184, 186, 188, 190, 192,
	194, 196, 198, 200, 202, 204, 206, 208, 210, 212, 214, 216, 218, 220, 222, 224, 226, 228, 230, 232,
	234, 236, 238, 240, 242, 244, 246, 248, 250, 252, 254, 256, 258, 260, 262, 264, 266, 268, 270, 272,
];

// Other Filtering, upstream 3518-3649. Comparisons operate on the formatted
// field, not the underlying numeric counter, as in procps-ng.
export interface Osel {typ:'o'|'O';raw:string;val:string;ops:string;inc:boolean;enu:number}
export function osel_add(filters:Osel[],ch:'o'|'O',glob:string,push:boolean,table:readonly FieldDesc[]):string|null {
	const raw=glob.slice(0,255);
	if(!raw)return null;
	if(filters.some(f=>f.raw===raw))return Norm_nlstab.OSEL_errdups_txt;
	const inc=glob[0]!=='!';
	if(!inc)glob=glob.slice(1);
	const i=glob.search(/[<=>]/);
	if(i<0)return fmtmk(Norm_nlstab.OSEL_errdelm_fmt,Norm_nlstab[inc?'WORD_include_txt':'WORD_exclude_txt']);
	const ops=glob[i], name=glob.slice(0,i), pval=glob.slice(i+1);
	const enu=table.findIndex((_,n)=>n<EU_MAXPFLGS&&N_col(n)===name);
	if(enu<0)return fmtmk(Norm_nlstab.XTRA_badflds_fmt,name);
	if(!pval)return fmtmk(Norm_nlstab.OSEL_errvalu_fmt,Norm_nlstab[inc?'WORD_include_txt':'WORD_exclude_txt']);
	const val=ops==='='?pval:justify_pad(pval,table[enu].width,Boolean(table[enu].align));
	const f={typ:ch,raw,val,ops,inc,enu};
	if(push)filters.unshift(f);else filters.push(f);
	return null;
}
export function osel_clear(filters:Osel[]) {filters.length=0;}
export function osel_matched(filters:readonly Osel[],enu:number,str:string):boolean {
	for(const f of filters) {
		if(f.enu!==enu)continue;
		const a=f.typ==='o'?str.toLowerCase():str,b=f.typ==='o'?f.val.toLowerCase():f.val;
		const match=f.ops==='<'?a<b:f.ops==='>'?a>b:a.includes(b);
		if(match!==f.inc)return false;
	}
	return true;
}

// RCW_t and RCF_t from top.h, using devbox's ORIG_TOPDEFS build option.
export interface RCW {
	winname: string;
	fieldscur: number[];
	winflags: number;
	sortindx: number;
	maxtasks: number;
	graph_cpus: number;
	graph_mems: number;
	double_up: number;
	combine_cpus: number;
	core_types: number;
	summclr: number;
	msgsclr: number;
	headclr: number;
	taskclr: number;
	filters?: Osel[];
}

export interface RCF {
	id: string;
	mode_altscr: number;
	mode_irixps: number;
	delay_time: number;
	win_index: number;
	win: RCW[];
	fixed_widest: number;
	summ_mscale: number;
	task_mscale: number;
	zero_suppress: number;
	tics_scaled: number;
	// Inspection entries stay data until a guest file/pipe inspection host is provided.
	tail: string;
	inspect?: {type:string;name:string;fmts:string;farg:boolean}[];
	questions?: boolean;
	compatibility?: boolean;
}

export function default_rc(): RCF {
	const colors = [[1,1,3,1], [6,6,7,6], [5,5,4,5], [3,3,2,3]];
	const DEF_WINFLGS = 0x4000 | 0x2000 | 0x8000 | 0x1000 | 0x400 | 0x100 | 0x20 | 0x10 | 0x20000 | 0x4;
	return {
		id: 'k', mode_altscr: 0, mode_irixps: 1, delay_time: 3, win_index: 0,
		win: [DEF_FIELDS, JOB_FIELDS, MEM_FIELDS, USR_FIELDS].map((fields, i) => ({
			winname: ['Def','Job','Mem','Usr'][i], fieldscur: [...fields],
			winflags: DEF_WINFLGS, sortindx: [18,0,21,3][i], maxtasks: 0,
			graph_cpus: 0, graph_mems: 0, double_up: 0, combine_cpus: 0, core_types: 0,
			summclr: colors[i][0], msgsclr: colors[i][1], headclr: colors[i][2], taskclr: colors[i][3],
		})),
		fixed_widest: 0, summ_mscale: 1, task_mscale: 0, zero_suppress: 0, tics_scaled: 0, tail: '',
	};
}

// config_osel, upstream 3942-3987. Preserve the following inspection data.
export function config_osel(tail:string,rc:RCF):string|null {
	const start='begin: saved other filter data -------------------\n',end='end  : saved other filter data -------------------\n';
	const body=tail.replace(/^\n+/,'');
	if(!body.startsWith(start))return null;
	const stop=body.indexOf(end,start.length);
	if(stop<0)return null;
	const lines=body.slice(start.length,stop).split('\n').filter(Boolean),tmp:Osel[][]=[[],[],[],[]];
	const table=Fieldstab.map(f=>({...f}));
	for(let i=0;i<lines.length;) {
		const header=/^window #(\d+), osel_tot=(\d+)$/.exec(lines[i++]);
		if(!header)return null;
		const w=Number(header[1]),n=Number(header[2]);
		if(w<0||w>=4||n>lines.length-i)return null;
		for(let j=0;j<n;j++) {
			const m=/^\ttype=(\d+),\tfilter=(.*)$/.exec(lines[i++]);
			if(!m||!['111','79'].includes(m[1])||osel_add(tmp[w],m[1]==='111'?'o':'O',m[2],false,table))return null;
		}
	}
	rc.win.forEach((w,i)=>{w.filters=tmp[i];});
	return body.slice(stop+end.length);
}

// cfg_xform, upstream lines 3770-3855. The former fields are bytes, not UTF-8.
const RCF_PLUS_H = "\\]^_`abcdefghij";
const RCF_PLUS_J = "klmnopqrstuvwxyz";
const CVT_FORMER = "%&*'(-0346789:;<=>?@ACDEFGML)+,./125BHIJKNOPQRSTUVWXYZ[" + RCF_PLUS_H + RCF_PLUS_J;
export function cfg_xform(q:RCW,flds:string,id:string):boolean {
	if(id==='a'){
		let x=q.winflags;
		q.winflags=0;
		for(const [old,next] of [[1,8],[8,16],[16,4],[512,512],[65536,0]]){
			if(x&old){x&=~old;q.winflags|=next;}
		}
		q.winflags|=x;
		if(flds.length>=28)return false;
		const p1=flds.indexOf('['),p2=flds.indexOf('\\');
		flds=flds.replace('[','{').replace('\\','|');
		const dst=Array.from(CVT_FORMER,c=>c.charCodeAt(0));
		for(let i=0;i<flds.length;i++){
			const c=flds[i],j=c.toLowerCase().charCodeAt(0)-97;
			if(j<0||j>=28)return false;
			dst[i]=CVT_FORMER.charCodeAt(j)|(/[A-Z]/.test(c)?128:0);
		}
		if(p1>=0)dst[p1]|=128;
		if(p2>=0)dst[p2]|=128;
		const oldSort='abcdefghijklmnopqrstuvwxyz'[q.sortindx];
		q.sortindx=0;
		if(oldSort){
			let j=flds.indexOf(oldSort);
			if(j<0)j=flds.indexOf(oldSort.toUpperCase());
			if(j>=0)q.sortindx=(dst[j]&127)-37;
		}
		flds=String.fromCharCode(...dst);
	}
	if(flds.length<CVT_FORMER.length)return false;
	for(let i=0;i<CVT_FORMER.length;i++){
		const c=flds.charCodeAt(i);
		q.fieldscur[i]=((c&127)<<1)|((c&128)?1:0);
	}
	return true;
}

// config_insp, upstream lines 3861-3929. Preserve raw config as upstream
// does, but never execute configured commands outside the guest.
export function config_insp(rc:RCF):void {
	rc.inspect=[];
	if(rc.tail&&!rc.tail.startsWith('\n'))rc.tail='\n'+rc.tail;
	for(const raw of rc.tail.split('\n')){
		if(!raw||raw.startsWith('#'))continue;
		const line=raw.replace(/[\x00-\x08\x0b-\x1f]/g,()=>{rc.questions=true;return '.';});
		const [type,name,fmts]=line.split(/\t+/).filter(Boolean);
		if(!type||!name||!fmts||!/[FP]/i.test(type[0])){rc.questions=true;continue;}
		rc.inspect.push({type,name,fmts,farg:fmts.includes('%d')});
	}
}

// configs_file, upstream lines 3981-4124. Read legacy byte-oriented fields
// as well as the current integer format.
export function configs_file(input: string|Uint8Array, name: string): RCF | string {
	const text=typeof input==='string'?input:Array.from(input,c=>String.fromCharCode(c)).join('');
	initialize_nls();
	const Rc = default_rc();
	let pos = text.indexOf('\n') + 1;
	const take = (regex: RegExp): RegExpMatchArray | null => {
		const m = text.slice(pos).match(regex);
		if(m) pos += m[0].length;
		return m;
	};
	const p = fmtmk(Norm_nlstab.RC_bad_files_fmt, name);
	const m = take(/^Id:(.), Mode_altscr=([+-]?\d+), Mode_irixps=([+-]?\d+), Delay_time=([+-]?\d+)\.([+-]?\d+), Curwin=([+-]?\d+)\s*/);
	if(!m || !'afghijk'.includes(m[1])) return p;
	Rc.id=m[1];Rc.compatibility=Rc.id!=='k';
	const [altscr, irixps, whole, fract, i] = m.slice(2).map(Number);
	if(altscr < 0 || altscr > 1 || irixps < 0 || irixps > 1 || whole < 0 || i < 0 || i >= 4) return p;
	Rc.mode_altscr = altscr;
	Rc.mode_irixps = irixps;
	Rc.delay_time = Math.fround(Math.fround(whole) + Math.fround(Math.fround(fract) / 1000));
	Rc.win_index = i;
	for(let i = 0; i < 4; i++) {
		const w = Rc.win[i];
		const p = fmtmk(Norm_nlstab.RC_bad_entry_fmt, i + 1, name);
		const title = take(/^([^\s]{1,3})\s+fieldscur=/);
		if(!title) return p;
		w.winname = title[1];
		const fieldscur = Rc.id==='k'?take(/^(?:[ \t\r\n]*[+-]?\d+)+[ \t\r\n]*/):take(/^[^ \t\r\n]+[ \t\r\n]*/);
		if(!fieldscur) return p;
		let former='';
		if(Rc.id==='k'){
			const fields=fieldscur[0].trim().split(/\s+/).map(Number);
			for(let j=0;j<fields.length;j++)w.fieldscur[j]=fields[j];
		}else former=fieldscur[0].replace(/[ \t\r\n]+$/,'');
		const flags = take(/^winflags=([+-]?\d+), sortindx=([+-]?\d+), maxtasks=([+-]?\d+)(?:, graph_cpus=([+-]?\d+), graph_mems=([+-]?\d+)(?:, double_up=([+-]?\d+)(?:, combine_cpus=([+-]?\d+)(?:, core_types=([+-]?\d+))?)?)?)?\s*/);
		if(!flags) return p;
		const keys = ['winflags','sortindx','maxtasks','graph_cpus','graph_mems','double_up','combine_cpus','core_types'] as const;
		keys.forEach((k, n) => { if(flags[n+1] !== undefined) w[k] = Number(flags[n+1]); });
		if(w.sortindx < 0 || w.sortindx >= EU_MAXPFLGS || w.maxtasks < 0 || w.graph_cpus < 0 || w.graph_cpus > 2 || w.graph_mems < 0 || w.graph_mems > 2 || w.double_up < 0 || w.double_up >= 8 || w.combine_cpus < 0 || w.core_types < 0 || w.core_types > 3) return p;
		const colors = take(/^summclr=([+-]?\d+), msgsclr=([+-]?\d+), headclr=([+-]?\d+), taskclr=([+-]?\d+)\s*/);
		if(!colors) return p;
		const [summclr, msgsclr, headclr, taskclr] = colors.slice(1).map(Number);
		if([summclr, msgsclr, headclr, taskclr].some(n => n < 0 || n > 255)) return p;
		Object.assign(w, {summclr, msgsclr, headclr, taskclr});
		switch(Rc.id){
			case 'a':case 'f':w.winflags|=0x20000;
			case 'g':if(Rc.id>'a')former+=RCF_PLUS_H;
			case 'h':w.graph_cpus=w.graph_mems=0;Rc.summ_mscale=Rc.task_mscale=0;
			case 'i':if(Rc.id>'a')former+=RCF_PLUS_J;w.double_up=w.combine_cpus=0;
			case 'j':if(!cfg_xform(w,former,Rc.id))return p;Rc.tics_scaled=0;
		}
		if(w.fieldscur.length < EU_MAXPFLGS) return p;
		for(let x = 0; x < EU_MAXPFLGS; x++) {
			const f = (w.fieldscur[x] >> 1) - 37;
			if(f < 0 || f >= EU_MAXPFLGS || w.fieldscur.indexOf(w.fieldscur[x]) !== x) return p;
		}
	}
	const globals = take(/^Fixed_widest=([+-]?\d+)(?:, Summ_mscale=([+-]?\d+)(?:, Task_mscale=([+-]?\d+)(?:, Zero_suppress=([+-]?\d+)(?:, Tics_scaled=([+-]?\d+))?)?)?)?[^\S\n]*\n?/);
	if(globals) {
		const keys = ['fixed_widest','summ_mscale','task_mscale','zero_suppress','tics_scaled'] as const;
		const min = [-1,0,0,0,0], max = [SCREENMAX,5,4,1,6];
		keys.forEach((key,i) => {
			if(globals[i+1] === undefined) return;
			const n = Number(globals[i+1]);
			Rc[key] = n < min[i] || n > max[i] ? 0 : n;
		});
	}
	Rc.tail = text.slice(pos);
	if(typeof input!=='string')Rc.tail=new TextDecoder().decode(input.subarray(pos));
	const parsed=config_osel(Rc.tail,Rc);
	if(parsed!==null)Rc.tail=parsed;
	else if(Rc.tail.includes('begin: saved other filter data'))Rc.questions=true;
	config_insp(Rc);
	return Rc;
}

// Command line support, upstream lines 4245-4408. State is the per-invocation
// counterpart of the C globals, not a replacement for configs_reads().
export interface TopOptions extends UserSelection {
	batch: boolean;
	loops: number;
	secure: boolean;
	width_mode: number;
	thread_mode: boolean;
	delay_time: number;
	summ_mscale: number;
	task_mscale: number;
	cpu_sum: boolean;
	cpu_node: boolean;
	states: boolean;
	cmdline: boolean;
	idle: boolean;
	maxtasks: number;
	sort_normal: boolean;
	sortindx: number;
	forest: boolean;
	ctimes: boolean;
	monpids: number[];
}

export function parse_args(argv: readonly string[], options: TopOptions, callerPid: number, getpwnam: (name: string) => number | null): TopExit | null {
	initialize_nls();
	const myname = argv[0].split('/').pop() || 'top';
	const sopts = 'bcd:E:e:Hhin:Oo:p:SsU:u:Vw::1';
	const lopts: Record<string, string> = {
		'batch-mode': 'b',
		'cmdline-toggle': 'c',
		delay: 'd',
		'scale-summary-mem': 'E',
		'scale-task-mem': 'e',
		'threads-show': 'H',
		help: 'h',
		'idle-toggle': 'i',
		iterations: 'n',
		'list-fields': 'O',
		'sort-override': 'o',
		pid: 'p',
		'accum-time-toggle': 'S',
		'secure-mode': 's',
		'filter-any-user': 'U',
		'filter-only-euser': 'u',
		version: 'V',
		width: 'w',
		'single-cpu-toggle': '1',
	};
	const heads = Object.values(Head_nlstab);
	let tmp_delay: number | null = null;
	let optind = 1;
	let short = '';
	const nonOptions: string[] = [];
	const err = (msg: string): TopExit => error_exit(msg, myname, options.batch);
	const getopt_error = (msg: string): TopExit => bye_bye(argv[0] + ': ' + msg + '\n', options.batch);
	while(optind < argv.length || short) {
		let ch: string;
		let cp: string | undefined;
		if(!short) {
			const arg = argv[optind++];
			if(arg === '--') {
				nonOptions.push(...argv.slice(optind));
				break;
			}
			if(arg === '-' || !arg.startsWith('-')) {
				nonOptions.push(arg);
				continue;
			}
			if(arg.startsWith('--')) {
				const eq = arg.indexOf('=');
				const key = arg.slice(2, eq < 0 ? undefined : eq);
				const names = Object.keys(lopts).filter(name => name.startsWith(key));
				if(Object.hasOwn(lopts, key)) ch = lopts[key];
				else if(names.length === 1) ch = lopts[names[0]];
				else if(names.length) return getopt_error(`option '${arg}' is ambiguous; possibilities:${names.map(name => " '--" + name + "'").join('')}`);
				else return getopt_error(`unrecognized option '${arg}'`);
				if(eq >= 0) cp = arg.slice(eq + 1);
				const spec = sopts.indexOf(ch);
				if(sopts[spec + 1] !== ':' && cp !== undefined) return getopt_error(`option '--${Object.keys(lopts).find(name => lopts[name] === ch)}' doesn't allow an argument`);
				if(sopts[spec + 1] === ':' && sopts[spec + 2] !== ':' && cp === undefined) {
					if(optind >= argv.length) return getopt_error(`option '--${Object.keys(lopts).find(name => lopts[name] === ch)}' requires an argument`);
					cp = argv[optind++];
				}
			} else {
				short = arg.slice(1);
				continue;
			}
		} else {
			ch = short[0];
			short = short.slice(1);
			const spec = sopts.indexOf(ch);
			if(spec < 0 || ch === ':') return getopt_error(`invalid option -- '${ch}'`);
			if(sopts[spec + 1] === ':') {
				if(short) {
					cp = short;
					short = '';
				} else if(sopts[spec + 2] !== ':') {
					if(optind >= argv.length) return getopt_error(`option requires an argument -- '${ch}'`);
					cp = argv[optind++];
				}
			}
		}
		// GETOPTFIX_NO is disabled in the upstream build.
		if(cp === undefined && !short && optind < argv.length && !argv[optind].startsWith('-')) cp = argv[optind++];
		if(cp !== undefined) {
			if(cp.startsWith('=')) cp = cp.slice(1);
			if(cp === '') cp = argv[optind++];
			if(cp === undefined) return err(fmtmk(Norm_nlstab.MISSING_args_fmt, ch));
		}

		switch(ch) {
			case '1':
				options.cpu_sum = options.cpu_node ? false : !options.cpu_sum;
				options.cpu_node = false;
				options.states = true;
				break;
			case 'b':
				options.batch = true;
				break;
			case 'c':
				options.cmdline = !options.cmdline;
				break;
			case 'd': {
				const tmp = mkfloat(cp!, false);
				if(tmp === null) return err(fmtmk(Norm_nlstab.BAD_delayint_fmt, cp!));
				if(tmp < 0) return err(Norm_nlstab.DELAY_badarg_txt);
				tmp_delay = tmp;
				continue;
			}
			case 'E':
			case 'e': {
				const get = ch === 'E' ? 'kmgtpe' : 'kmgtp';
				const got = get.indexOf(cp!.toLowerCase());
				if(got < 0 || cp!.length > 1) return err(fmtmk(Norm_nlstab.BAD_memscale_fmt, cp!));
				if(ch === 'E') options.summ_mscale = got;
				else options.task_mscale = got;
				continue;
			}
			case 'H':
				options.thread_mode = true;
				break;
			case 'h':
				return bye_bye(null, options.batch, fmtmk(Norm_nlstab.HELP_cmdline_fmt, myname) + '\n');
			case 'i':
				options.idle = !options.idle;
				options.maxtasks = 0;
				break;
			case 'n': {
				const tmp = mkfloat(cp!, true);
				if(tmp === null || tmp < 1) return err(fmtmk(Norm_nlstab.BAD_niterate_fmt, cp!));
				options.loops = Math.trunc(tmp);
				continue;
			}
			case 'O':
				return bye_bye(null, options.batch, heads.join('\n') + '\n');
			case 'o': {
				if(cp![0] === '+') {
					options.sort_normal = true;
					cp = cp!.slice(1);
				} else if(cp![0] === '-') {
					options.sort_normal = false;
					cp = cp!.slice(1);
				}
				const i = heads.indexOf(cp!);
				if(i === -1) return err(fmtmk(Norm_nlstab.XTRA_badflds_fmt, cp!));
				options.forest = false;
				options.sortindx = i;
				continue;
			}
			case 'p': {
				if(options.usrseltyp) return err(Norm_nlstab.SELECT_clash_txt);
				do {
					if(options.monpids.length >= MONPIDMAX) return err(fmtmk(Norm_nlstab.LIMIT_exceed_fmt, MONPIDMAX));
					const p = /^\s*\d+/.exec(cp!);
					if(!p || /[+.-]/.test(cp!)) return err(fmtmk(Norm_nlstab.BAD_mon_pids_fmt, cp!));
					let pid = Number(BigInt.asIntN(32, BigInt(p[0].trim())));
					if(!pid) pid = callerPid;
					if(!options.monpids.includes(pid)) options.monpids.push(pid);
					const comma = cp!.indexOf(',');
					if(comma < 0) break;
					cp = cp!.slice(comma + 1);
				} while(cp);
				continue;
			}
			case 'S':
				options.ctimes = !options.ctimes;
				break;
			case 's':
				options.secure = true;
				break;
			case 'U':
			case 'u': {
				if(options.monpids.length || options.usrseltyp) return err(Norm_nlstab.SELECT_clash_txt);
				const errmsg = user_certify(options, cp!, ch, options.monpids, getpwnam);
				if(errmsg) return err(errmsg);
				continue;
			}
			case 'V':
				return bye_bye(null, options.batch, fmtmk(Norm_nlstab.VERSION_opts_fmt, myname, 'procps-ng 4.0.4') + '\n');
			case 'w': {
				const tmp = cp === undefined ? -1 : mkfloat(cp, true);
				if(cp !== undefined && (tmp === null || tmp < W_MIN_COL || tmp > SCREENMAX)) return err(fmtmk(Norm_nlstab.BAD_widtharg_fmt, cp));
				options.width_mode = Math.trunc(tmp!);
				continue;
			}
		}
		if(cp !== undefined) return err(fmtmk(Norm_nlstab.UNKNOWN_opts_fmt, cp));
	}
	if(nonOptions.length) return err(fmtmk(Norm_nlstab.UNKNOWN_opts_fmt, nonOptions[0]));
	if(tmp_delay !== null) {
		if(options.secure) return err(Norm_nlstab.DELAY_secure_txt);
		options.delay_time = tmp_delay;
	}
	return null;
}

// write_rcfile, upstream lines 5472-5545. The file I/O and confirmation
// prompts remain to be connected to the command host.
// wins_usrselect, upstream 4840-4860.
export function wins_usrselect(p: PidsStack, q: UserSelection): boolean {
	if(!q.usrseltyp) return true;
	if(q.usrseluid === null) throw new Error('Missing selected UID');
	const uid = BigInt(q.usrseluid);
	const match = (item: string) => {
		const value = p[item];
		if(value === undefined) throw new Error('Unavailable procps item: ' + item);
		return BigInt(value) === uid;
	};
	const selected = (q.usrseltyp === 'U' && (match('PIDS_ID_RUID') || match('PIDS_ID_SUID') || match('PIDS_ID_FUID'))) || match('PIDS_ID_EUID');
	return selected ? q.usrselflg : !q.usrselflg;
}

// Forest View support, upstream 4867-5060. Derived tree metadata is local,
// not a pretend /proc observation. Unknown child ticks remain unknown.
type TreeStack = Record<string,PidsValue|undefined>;
function tree_value(p:PidsStack,key:string):bigint {
	const v=p[key];if(v===undefined)throw new UnknownField(key);return BigInt(v);
}
export function forest_adds(seed:TreeStack[],tree:TreeStack[],self:number,level:number,visited:Set<number>) {
	if(tree.length>=seed.length||visited.has(self))return;
	visited.add(self);
	const row=seed[self],pid=tree_value(row,'PIDS_ID_PID');
	row.eu_TREE_LVL=Math.min(101,level);
	tree.push(row);
	for(let i=self+1;i<seed.length;i++) {
		const child=seed[i],tgid=tree_value(child,'PIDS_ID_TGID'),ppid=tree_value(child,'PIDS_ID_PPID');
		if(pid===tgid||(pid===ppid&&tree_value(child,'PIDS_ID_PID')===tgid))forest_adds(seed,tree,i,level+1,visited);
	}
}
export function forest_begin(ppt:readonly PidsStack[],Hide_pid:number[]=[]):TreeStack[] {
	const seed=ppt.map(p=>({...p,eu_TREE_LVL:0,eu_TREE_HID:'',eu_TREE_ADD:0n}) as TreeStack);
	seed.sort((a,b)=>{const x=tree_value(a,'PIDS_TICS_BEGAN'),y=tree_value(b,'PIDS_TICS_BEGAN');return x<y?-1:x>y?1:0;});
	const tree:TreeStack[]=[],visited=new Set<number>();
	for(let i=0;i<seed.length;i++)if(!seed[i].eu_TREE_LVL)forest_adds(seed,tree,i,0,visited);
	for(let i=0;i<Hide_pid.length;i++) {
		if(Hide_pid[i]<=0)continue;
		const at=tree.findIndex(p=>tree_value(p,'PIDS_ID_PID')===BigInt(Hide_pid[i]));
		if(at<0){Hide_pid[i]=-Hide_pid[i];continue;}
		const parent=tree[at],level=Number(parent.eu_TREE_LVL);
		let children=0;
		for(let j=at+1;j<tree.length&&Number(tree[j].eu_TREE_LVL)>level;j++) {
			const child=tree[j];child.eu_TREE_HID='z';children++;
			parent.eu_TREE_ADD=parent.eu_TREE_ADD===undefined||child.PIDS_TICS_ALL_DELTA===undefined?undefined:BigInt(parent.eu_TREE_ADD)+BigInt(child.PIDS_TICS_ALL_DELTA);
		}
		if(children)parent.eu_TREE_HID='x';
	}
	return tree;
}
export function forest_config(ppt:readonly PidsStack[],focus_pid:number,begtask:number) {
	const i=ppt.findIndex(p=>tree_value(p,'PIDS_ID_PID')===BigInt(focus_pid));
	if(i<0)return {focus_pid:0,begtask:0,focus_beg:0,focus_end:ppt.length};
	let end=i+1;while(end<ppt.length&&Number(ppt[end].eu_TREE_LVL)>Number(ppt[i].eu_TREE_LVL))end++;
	return {focus_pid,begtask:Math.max(begtask,i),focus_beg:i,focus_end:end};
}
export function forest_display(p:PidsStack,flags:number,which:string,focus_pid=0):string {
	const level=Number(p.eu_TREE_LVL);
	if(!(flags&2)||!level)return which;
	if(p.eu_TREE_HID==='x')return fmtmk('+%*s%s',4*level-1,'`- ',which);
	if(level>100)return fmtmk('%400s%s',' +  ',which);
	return focus_pid?fmtmk('|%*s%s',4*level-1,'`- ',which):fmtmk('%*s%s',4*level,' `- ',which);
}

export function write_rcfile(Rc: RCF, Myname: string): string {
	let out = Myname + "'s Config File (Linux processes with windows)\n";
	const whole = Math.trunc(Rc.delay_time);
	out += fmtmk('Id:k, Mode_altscr=%d, Mode_irixps=%d, Delay_time=%d.%d, Curwin=%d\n',
		Rc.mode_altscr, Rc.mode_irixps, whole, Math.trunc(Math.fround(Math.fround(Rc.delay_time - whole) * 1000)), Rc.win_index);
	for(const w of Rc.win) {
		out += w.winname + '\tfieldscur=';
		for(let j = 0; j < w.fieldscur.length; j++) {
			if(j && j % 20 === 0) out += '\n\t\t  ';
			out += fmtmk('%4d ', w.fieldscur[j]);
		}
		out += '\n';
		out += fmtmk('\twinflags=%d, sortindx=%d, maxtasks=%d, graph_cpus=%d, graph_mems=%d, double_up=%d, combine_cpus=%d, core_types=%d\n',
			w.winflags, w.sortindx, w.maxtasks, w.graph_cpus, w.graph_mems, w.double_up, w.combine_cpus, w.core_types);
		out += fmtmk('\tsummclr=%d, msgsclr=%d, headclr=%d, taskclr=%d\n', w.summclr, w.msgsclr, w.headclr, w.taskclr);
	}
	out += fmtmk('Fixed_widest=%d, Summ_mscale=%d, Task_mscale=%d, Zero_suppress=%d, Tics_scaled=%d\n', Rc.fixed_widest, Rc.summ_mscale, Rc.task_mscale, Rc.zero_suppress, Rc.tics_scaled);
	if(Rc.win.some(w=>w.filters?.length)) {
		out+='\nbegin: saved other filter data -------------------\n';
		for(const [i,w] of Rc.win.entries()) if(w.filters?.length) {
			out+=fmtmk('window #%d, osel_tot=%d\n',i,w.filters.length);
			for(const f of w.filters)out+=fmtmk('\ttype=%d,\tfilter=%s\n',f.typ.charCodeAt(0),f.raw);
		}
		out+='end  : saved other filter data -------------------\n';
	}
	if(Rc.tail && Rc.tail !== '\n') out += Rc.tail;
	return out;
}

// libproc2 result stack boundary. A missing item is never substituted with a
// plausible counter. The kernel/provider must return a value or unavailable.
// Interactive key support. Low-level ioline/iokey and terminfo capability
// output belong to the authenticated foreground endpoint, not a page editor.
export interface TopInteractive {
	rc:RCF;
	options:TopOptions;
	table:FieldDesc[];
	topPid:number|null;
	message:string;
	quit:boolean;
	windows?:FieldWindow[];
	cpuCount?:number|null;
	hidePids?:number[];
	hidden?:boolean;
	bottom?:BottomState;messages?:string[];
	tasks?:PidsStack[];inspectIndex?:number;inspectSearch?:Map<number,string>;
}
export interface TopKeyHost {
	readKey():Promise<string|null>;
	prompt(text:string):Promise<string|null>;
	showText(text:string,mode?:"help"|"color-first"|"color-next"):Promise<void>;
	showFields(header:string,cells:ReturnType<typeof display_fields>):Promise<void>;
	size():Promise<{columns:number;rows:number}>;
	kill(pid:number,signal:number):Promise<void>;
	setpriority(pid:number,nice:number):Promise<void>;
	saveRc(text:string):Promise<string>;
	signalNumber(name:string):number|null;
	getpwnam?(name:string):number|null;
	promptKey?(text:string):Promise<string|null>;
	configureWindow?(q:RCW):void;
	inspectRead?(kind:'file'|'pipe',target:string):Promise<Uint8Array>;
	showInspection?(page:InspectPage):Promise<void>;
	colorCount?:number;
	inspectWcwidth?:Wcwidth;
}
const groupName=(rc:RCF)=>String(rc.win_index+1)+':'+rc.win[rc.win_index].winname;
const switchWord=(b:boolean)=>Norm_nlstab[b?'ON_word_only_txt':'OFF_one_word_txt'];
function win_warn(s:TopInteractive,alt:boolean) {
	s.message=alt?Norm_nlstab.DISABLED_cmd_txt:fmtmk(Norm_nlstab.DISABLED_win_fmt,groupName(s.rc));
	return false;
}
function viz(s:TopInteractive){return !s.rc.mode_altscr||Boolean(s.rc.win[s.rc.win_index].winflags&0x10)||win_warn(s,false);}
function alt(s:TopInteractive){return Boolean(s.rc.mode_altscr)||win_warn(s,true);}
function win_select(s:TopInteractive,ch:string) {
	if(ch==='a'||ch==='w')s.rc.win_index=(s.rc.win_index+(ch==='a'?1:3))%4;
	else if(/^[1-4]$/.test(ch))s.rc.win_index=Number(ch)-1;
}
function win_reset(s:TopInteractive,i:number) {
	const w=s.rc.win[i],q=s.windows?.[i];
	w.winflags|=0x30;w.maxtasks=w.combine_cpus=w.core_types=0;
	osel_clear(w.filters??(w.filters=[]));
	if(q){q.usrseltyp='';q.selection={usrseltyp:'',usrselflg:true,usrseluid:null};q.begpflg=q.begtask=q.varcolbeg=q.focus_pid=0;q.findstr='';}
	s.options.monpids.length=0;s.rc.tics_scaled=0;delete s.bottom;
}


// bot_item_toggle / bot_item_hlp / bot_focus_str(v), upstream 5083-5326.
export type BottomKind='cgroup'|'cmdline'|'messages'|'environ'|'namespaces'|'groups';
export interface BottomState {kind:BottomKind;pid:number;focus:number;count:number}
export interface BottomPanel {header:string;parts:string[];separator:string;focus:number;reserved:number}
const bottomNames=['cgroup','ipc','mnt','net','pid','time','user','uts'] as const;
const bottomMap:Record<string,BottomKind>={'\x07':'cgroup','\x0b':'cmdline','\x0c':'messages','\x0e':'environ','\x10':'namespaces','\x15':'groups'};
export function bottom_items(s:TopInteractive):number[]{
	const fields:FieldId[]=s.bottom?.kind==='cgroup'?['EU_CGR']:s.bottom?.kind==='cmdline'?['eu_CMDLINE_V']:
		s.bottom?.kind==='environ'?['eu_ENVIRON_V']:s.bottom?.kind==='groups'?['EU_SGN']:
		s.bottom?.kind==='namespaces'?['EU_NS7','EU_NS1','EU_NS2','EU_NS3','EU_NS4','EU_NS8','EU_NS5','EU_NS6']:[];
	return fields.map(field_index);
}
export function bot_item_toggle(s:TopInteractive,kind:BottomKind){
	if(s.bottom?.kind===kind){delete s.bottom;return;}
	if(s.topPid!==null)s.bottom={kind,pid:s.topPid,focus:-1,count:0};
}
export function bot_item_show(s:TopInteractive,cols:number,rows:number,wcwidth:Wcwidth):BottomPanel|null {
	const b=s.bottom;if(!b)return null;
	const p=s.tasks?.find(p=>Number(p.PIDS_ID_PID)===b.pid);if(!p)return null;
	let header='',parts:string[]=[],separator=' ';
	const command=String(p.PIDS_CMD??'?');
	const label=(fmt:string)=>fmtmk(fmt,b.pid,command);
	const single=(item:string,sep:string)=>{
		separator=sep;const v=p[item];parts=v===undefined?['?']:String(v).split(sep);
	};
	switch(b.kind){
		case 'messages':header=Norm_nlstab.X_BOT_msglog_txt;separator='; ';parts=[...(s.messages??[])].reverse();break;
		case 'cgroup':header=label(Norm_nlstab.X_BOT_ctlgrp_fmt);single('PIDS_CGROUP','/');break;
		case 'groups':header=label(Norm_nlstab.X_BOT_supgrp_fmt);single('PIDS_SUPGROUPS',',');break;
		case 'cmdline':case 'environ':{
			header=label(b.kind==='cmdline'?Norm_nlstab.X_BOT_cmdlin_fmt:Norm_nlstab.X_BOT_envirn_fmt);
			const v=p[b.kind==='cmdline'?'PIDS_CMDLINE_V':'PIDS_ENVIRON_V'];
			parts=v===undefined?['?']:String(v).split('\0');if(parts.at(-1)==='')parts.pop();break;
		}
		case 'namespaces':
			header=label(Norm_nlstab.X_BOT_namesp_fmt);separator=', ';
			parts=bottomNames.map(n=>n+': '+String(p['PIDS_NS_'+n.toUpperCase()]??'?').padEnd(10));break;
	}
	if(!parts.length||(parts.length===1&&['','-'].includes(parts[0])))parts=[Norm_nlstab.X_BOT_nodata_txt];
	// No escape/control bytes from untrusted guest process data.
	parts=parts.map(v=>v.replace(/[\x00-\x1f\x7f]/g,c=>'^'+String.fromCharCode(c.charCodeAt(0)^64)));
	b.count=parts.length;if(b.focus>=b.count)b.focus=-1;
	const text=parts.join(separator),n=encoder.encode(text).length-utf8_delta(text,wcwidth);
	return {header,parts,separator,focus:b.focus,reserved:Math.min(rows-1,2+Math.floor(n/Math.max(1,cols)))};
}

// wins_clrhlp and wins_colors, top.c 4593-4724.
export async function wins_colors(s:TopInteractive,host:TopKeyHost){
	const max=host.colorCount??0;
	if(max<=0){s.message=Norm_nlstab.COLORS_nomap_txt;return;}
	const props={S:'summclr',M:'msgsclr',H:'headclr',T:'taskclr'} as const;
	type Target=keyof typeof props;
	let w=s.rc.win[s.rc.win_index],saved={...w},target:Target='T';
	w.winflags|=0x800;
	let first=true;
	for(;;){
		host.configureWindow?.(w);
		await host.showText(fmtmk(Uniq_nlstab.COLOR_custom_fmt,groupName(s.rc),
			switchWord(Boolean(w.winflags&8)),switchWord(Boolean(w.winflags&0x800)),switchWord(Boolean(w.winflags&0x400)),
			target,max,w[props[target]],groupName(s.rc)),first?"color-first":"color-next");
		first=false;
		const k=await host.readKey();
		if(k===null||k==='q'||k==='ESC'){
			Object.assign(w,{winflags:saved.winflags,summclr:saved.summclr,msgsclr:saved.msgsclr,headclr:saved.headclr,taskclr:saved.taskclr});
			host.configureWindow?.(w);return;
		}
		if(k==='ENTER')return;
		if(k in props)target=k as Target;
		else if(/^[0-7]$/.test(k))w[props[target]]=Number(k);
		else if(k==='UP')w[props[target]]=(w[props[target]]+1)%max;
		else if(k==='DOWN')w[props[target]]=(w[props[target]]+max-1)%max;
		else if(k==='B')w.winflags^=8;
		else if(k==='b')w.winflags^=0x400;
		else if(k==='z')w.winflags^=0x800;
		else if(k==='a'||k==='w'){win_select(s,k);w=s.rc.win[s.rc.win_index];saved={...w};w.winflags|=0x800;target='T';}
	}
}

// help_view, upstream 5374-5425.
export async function help_view(s:TopInteractive,host:TopKeyHost) {
	for(;;) {
		const w=s.rc.win[s.rc.win_index];
		await host.showText(fmtmk(Uniq_nlstab.KEYS_helpbas_fmt,'procps-ng 4.0.4',groupName(s.rc),
			switchWord(Boolean(w.winflags&0x40)),s.rc.delay_time,switchWord(s.options.secure),s.options.secure?'':Uniq_nlstab.KEYS_helpext_fmt),'help');
		const key=await host.readKey();
		if(key===null||key==='q'||key==='ESC')return;
		if(!['h','H','?'].includes(key))continue;
		for(;;) {
			await host.showText(fmtmk(Uniq_nlstab.WINDOWS_help_fmt,groupName(s.rc),...s.rc.win.map(w=>w.winname)));
			const k=await host.readKey();
			if(k===null||['ENTER','ESC','q'].includes(k))return;
			win_select(s,k);host.configureWindow?.(s.rc.win[s.rc.win_index]);
		}
	}
}

// other_filters, upstream 5428-5466.
export async function other_filters(s:TopInteractive,host:TopKeyHost,ch:'o'|'O') {
	const w=s.rc.win[s.rc.win_index],filters=w.filters??(w.filters=[]);
	const glob=await host.prompt(fmtmk(Norm_nlstab.OSEL_prompts_fmt,filters.length+1,
		Norm_nlstab[ch==='o'?'OSEL_casenot_txt':'OSEL_caseyes_txt']));
	if(glob)s.message=osel_add(filters,ch,glob,true,s.table)??'';
}

// keys_global, upstream 5553-5750. Commands dependent on other upstream
// utilities not yet translated report unsupported, rather than mutating state.
export async function keys_global(s:TopInteractive,host:TopKeyHost,ch:string):Promise<boolean> {
	const rc=s.rc,w=rc.win[rc.win_index];
	if(bottomMap[ch]){bot_item_toggle(s,bottomMap[ch]);return true;}
	if(ch==='\t'||ch==='BTAB'){
		const b=s.bottom;if(b)b.focus=ch==='\t'?(b.focus+1>=b.count?-1:b.focus+1):(b.focus<0?b.count-1:b.focus-1);
		return true;
	}
	const pidPrompt=async(fmt:string)=>{
		if(s.topPid===null){s.message='No available PID';return null;}
		const raw=await host.prompt(fmtmk(fmt,s.topPid));
		if(raw===null)return null;
		if(!raw)return s.topPid;
		const n=mkfloat(raw,true);
		if(n===null||!Number.isInteger(n)){s.message=Norm_nlstab.BAD_integers_txt;return null;}
		return n;
	};
	switch(ch) {
		case '?':case 'h':await help_view(s,host);break;
		case 'B':w.winflags^=8;break;
		case 'g':{const ch=await (host.promptKey??host.prompt).call(host,Norm_nlstab.CHOOSE_group_txt);if(ch)win_select(s,ch);break;}
		case 'd':case 's': {
			if(s.options.secure){s.message=Norm_nlstab.NOT_onsecure_txt;break;}
			const raw=await host.prompt(fmtmk(Norm_nlstab.DELAY_change_fmt,rc.delay_time));
			if(raw!==null&&raw!==''){const n=mkfloat(raw,false);if(n!==null&&n>=0)rc.delay_time=n;else s.message=Norm_nlstab.BAD_numfloat_txt;}
			break;
		}
		case 'E':rc.summ_mscale=(rc.summ_mscale+1)%6;break;
		case 'e':rc.task_mscale=(rc.task_mscale+1)%5;break;
		case 'f': {
			const ed={focus:Math.max(0,w.fieldscur.findIndex(x=>(x>>1)-37===w.sortindx)),moving:false};
			for(;;) {
				const q=rc.win[rc.win_index],size=await host.size();
				await host.showFields(fmtmk(Uniq_nlstab.FIELD_header_fmt,groupName(rc),q.winflags&2?Norm_nlstab.FOREST_views_txt:N_col(q.sortindx)),display_fields(q,ed.focus,ed.moving,size.columns,size.rows));
				const key=await host.readKey();
				if(key===null)break;
				const before=q.fieldscur.join(',')+':'+q.sortindx;
				if(!fields_utility(rc,ed,key))break;
				if(before!==q.fieldscur.join(',')+':'+q.sortindx){const win=s.windows?.[rc.win.indexOf(q)];if(win)win.begpflg=win.varcolbeg=0;}
			}
			break;
		}
		case 'H':s.options.thread_mode=!s.options.thread_mode;
			for(const q of s.windows??[])q.begtask=q.focus_pid=0;
			if(!(w.winflags&0x2000))s.message=fmtmk(Norm_nlstab.THREADS_show_fmt,switchWord(s.options.thread_mode));break;
		case 'I':
			if(s.cpuCount===null||s.cpuCount===undefined)s.message='CPU count unavailable';
			else if(s.cpuCount>1){rc.mode_irixps=Number(!rc.mode_irixps);s.message=fmtmk(Norm_nlstab.IRIX_curmode_fmt,switchWord(Boolean(rc.mode_irixps)));}
			else s.message=Norm_nlstab.NOT_smp_cpus_txt;
			break;
		case 'k': {
			if(s.options.secure){s.message=Norm_nlstab.NOT_onsecure_txt;break;}
			const pid=await pidPrompt(Norm_nlstab.GET_pid2kill_fmt);
			if(pid===null)break;
			const str=await host.prompt(fmtmk(Norm_nlstab.GET_sigs_num_fmt,pid,15));
			if(str===null)break;
			const num=str?host.signalNumber(str):15;
			if(num===null||num<0){s.message=Norm_nlstab.BAD_signalid_txt;break;}
			if(num>0)try {await host.kill(pid,num);}catch(error){s.message=fmtmk(Norm_nlstab.FAIL_signals_fmt,pid,num,String((error as Error).message));}
			break;
		}
		case 'r': {
			if(s.options.secure){s.message=Norm_nlstab.NOT_onsecure_txt;break;}
			const pid=await pidPrompt(Norm_nlstab.GET_pid2nice_fmt);
			if(pid===null)break;
			const raw=await host.prompt(fmtmk(Norm_nlstab.GET_nice_num_fmt,pid));
			if(raw===null||raw==='')break;
			const n=mkfloat(raw,true);
			if(n===null||!Number.isInteger(n)){s.message=Norm_nlstab.BAD_integers_txt;break;}
			try {await host.setpriority(pid,n);}catch(error){s.message=fmtmk(Norm_nlstab.FAIL_re_nice_fmt,pid,n,String((error as Error).message));}
			break;
		}
		case 'X':{
			const raw=await host.prompt(fmtmk(Norm_nlstab.XTRA_fixwide_fmt,rc.fixed_widest));
			if(raw!==null&&raw!==''){const n=mkfloat(raw,true);if(n!==null)rc.fixed_widest=n>=0&&n<=SCREENMAX?n:-1;}
			break;
		}
		case 'Y':
			if(!rc.inspect?.length)await host.prompt(Norm_nlstab.YINSP_noent1_txt);
			else {const pid=await pidPrompt(Norm_nlstab.YINSP_pidsee_fmt);if(pid)await inspection_utility(s,host,pid);}
			break;
		case 'Z':await wins_colors(s,host);break;
		case '0':rc.zero_suppress^=1;break;
		case '\x05':rc.tics_scaled=(rc.tics_scaled+1)%7;break;
		case 'ENTER':case ' ':break;
		default:return false;
	}
	return true;
}

// keys_summary, upstream 5752-5865. Unknown CPU counters do not disable
// the UI state transitions; the summary renderer labels their absence.
export function keys_summary(s:TopInteractive,ch:string):boolean {
	const w=s.rc.win[s.rc.win_index];
	switch(ch) {
		case '!':
			if(w.winflags&(0x8000|0x400000))s.message=Norm_nlstab.XTRA_modebad_txt;
			else if(s.cpuCount===null||s.cpuCount===undefined)s.message='CPU count unavailable';
			else {w.combine_cpus=w.combine_cpus?w.combine_cpus*2:2;if(w.combine_cpus>=s.cpuCount)w.combine_cpus=0;w.core_types=0;}
			break;
		case '1':
			if(w.winflags&0x400000)w.winflags&=~0x8000;else w.winflags^=0x8000;
			w.winflags=(w.winflags&~0x400000)|0x2000;w.double_up=0;w.core_types=0;break;
		case '2':case '3':s.message='NUMA topology unavailable';break;
		case '4':
			if(s.cpuCount===null||s.cpuCount===undefined){s.message='CPU count unavailable';break;}
			if(++w.double_up>=8||w.double_up>=s.cpuCount||(w.double_up>1&&!w.graph_cpus))w.double_up=0;
			w.winflags&=~(0x8000|0x400000);break;
		case '5':s.message='CPU core types unavailable';break;
		case 'C':if(viz(s))w.winflags^=0x80000;break;
		case 'l':w.winflags^=0x4000;break;
		case 'm':
			if(!(w.winflags&0x1000))w.winflags|=0x1000;
			else if(++w.graph_mems>2){w.graph_mems=0;w.winflags&=~0x1000;}
			break;
		case 't':
			if(!(w.winflags&0x2000))w.winflags|=0x2000;
			else if(++w.graph_cpus>2){w.graph_cpus=0;w.winflags&=~0x2000;}
			if(w.double_up>1&&!w.graph_cpus)w.double_up=0;
			break;
		default:return false;
	}
	return true;
}

// keys_task, upstream 5867-6060, selected commands.
export async function keys_task(s:TopInteractive,host:TopKeyHost,ch:string):Promise<boolean> {
	const w=s.rc.win[s.rc.win_index],q=s.windows?.[s.rc.win_index];
	const visible=()=>viz(s);
	switch(ch) {
		case '#':case 'n':if(visible()){
			const raw=await host.prompt(fmtmk(Norm_nlstab.GET_max_task_fmt,w.maxtasks));
			if(raw!==null&&raw!==''){const n=mkfloat(raw,true);if(n!==null&&n>=0)w.maxtasks=n;else s.message=Norm_nlstab.BAD_max_task_txt;}
		}break;
		case '<':case '>':if(visible()&&q){
			const fields=q.procflgs.filter(f=>f<EU_MAXPFLGS),i=fields.indexOf(w.sortindx),next=fields[i+(ch==='<'?-1:1)];
			if(i>=0&&next!==undefined){w.sortindx=next;w.winflags&=~2;}
		}break;
		case 'b':w.winflags^=0x400;break;
		case 'c':if(visible())w.winflags^=0x80;break;
		case 'F':if(visible()&&q&&(w.winflags&2)&&s.topPid!==null)q.focus_pid=q.focus_pid===s.topPid?0:s.topPid;break;
		case 'V':if(visible()){w.winflags^=2;
			if(!w.fieldscur.some(x=>(x&1)&&((x>>1)-37)===field_index('EU_CMD')))s.message=fmtmk(Norm_nlstab.FOREST_modes_fmt,switchWord(Boolean(w.winflags&2)));
			if(q&&!(w.winflags&2))q.focus_pid=0;}break;
		case 'v':if(visible()&&(w.winflags&2)&&s.topPid!==null){
			const hide=s.hidePids??(s.hidePids=[]),pid=s.topPid,i=hide.findIndex(n=>Math.abs(n)===pid);
			if(i<0)hide.push(pid);else hide[i]=-hide[i];if(!hide.some(n=>n>0))hide.length=0;
		}break;
		case 'o':case 'O':if(visible())await other_filters(s,host,ch);break;
		case '\x0f':if(visible()){
			const text=(w.filters??[]).slice().reverse().map(f=>"'"+f.raw+"'").join(' + ')||Norm_nlstab.WORD_noneone_txt;
			await host.prompt(fmtmk(Norm_nlstab.OSEL_statlin_fmt,text));
		}break;
		case 'i':if(visible()){
			if(q){if(w.winflags&0x20){q.idleSaved=q.begtask??0;q.begtask=0;}else{q.begtask=q.idleSaved??0;q.idleSaved=0;}}
			w.winflags^=0x20;
		}break;
		case 'J':if(visible())w.winflags^=0x20000;break;
		case 'j':if(visible())w.winflags^=0x40000;break;
		case 'R':if(visible())w.winflags=(w.winflags^4)&~2;break;
		case 'S':if(visible()){w.winflags^=0x40;s.message=fmtmk(Norm_nlstab.TIME_accumed_fmt,switchWord(Boolean(w.winflags&0x40)));}break;
		case 'U':case 'u':if(visible()){
			const str=await host.prompt(Norm_nlstab.GET_user_ids_txt);
			if(str!==null){
				const sel=q?(q.selection??(q.selection={usrseltyp:'',usrselflg:true,usrseluid:null})):s.options;
				s.message=user_certify(sel,str,ch,s.options.monpids,host.getpwnam??(()=>null))??'';
				if(q){q.usrseltyp=sel.usrseltyp;q.begtask=0;}
			}
		}break;
		case 'x':if(visible()&&w.fieldscur.some(x=>(x&1)&&((x>>1)-37)===w.sortindx)){
			w.winflags^=0x200;
			if(q){const index=q.pflgsall.indexOf(w.sortindx);if(index>=0&&index<q.begpflg)q.begpflg=Math.max(0,q.begpflg+(w.winflags&0x200?2:-2));}
		}break;
		case 'y':if(visible())w.winflags^=0x100;break;
		case 'z':if(visible())w.winflags^=0x800;break;
		default:return false;
	}
	return true;
}

// keys_window, upstream 6078-6220. Window state stays invocation-local.
export async function keys_window(s:TopInteractive,host:TopKeyHost,ch:string):Promise<boolean>{
	const w=s.rc.win[s.rc.win_index],q=s.windows?.[s.rc.win_index];
	const active=()=>viz(s);
	const scroll=(n:number)=>{if(q)q.begtask=Math.max(0,Math.min(Math.max(0,(q.taskCount??0)-1),(q.begtask??0)+n));};
	switch(ch){
		case '+':if(alt(s))s.rc.win.forEach((_,i)=>win_reset(s,i));if(s.hidePids)s.hidePids.length=0;break;
		case '-':if(alt(s))w.winflags^=0x10;break;
		case '=':win_reset(s,s.rc.win_index);if(s.hidePids)s.hidePids.length=0;break;
		case '_':if(alt(s))for(const r of s.rc.win)r.winflags^=0x10;break;
		case 'A':s.rc.mode_altscr=Number(!s.rc.mode_altscr);break;
		case 'a':case 'w':if(alt(s))win_select(s,ch);break;
		case 'G':if(alt(s)){
			const name=await host.prompt(fmtmk(Norm_nlstab.NAME_windows_fmt,w.winname));
			if(name)w.winname=decoder.decode(encoder.encode(name).subarray(0,3));
		}break;
		case 'L':case '&':if(active()&&q){
			if(ch==='L'){
				const find=await host.prompt(Norm_nlstab.GET_find_str_txt);if(find===null)break;
				q.findstr=find.slice(0,255);q.found=false;
			}else if(!q.findstr){s.message=Norm_nlstab.FIND_no_next_txt;break;}
			if(q.findstr){
				const rows=q.lastRows??[];let found=false;
				for(const row of rows){if(row.index<(q.begtask??0)||!row.text.includes(q.findstr))continue;
					q.found=true;if(row.index===(q.begtask??0))continue;q.begtask=row.index;found=true;break;}
				if(!found)s.message=fmtmk(Norm_nlstab.FIND_no_find_fmt,q.found?Norm_nlstab.WORD_another_txt:'',q.findstr);
			}
		}break;
		case 'UP':if(active()&&(w.winflags&0x20))scroll(-1);break;
		case 'DOWN':if(active()&&(w.winflags&0x20))scroll(1);break;
		case 'PGUP':if(active()&&(w.winflags&0x20))scroll(-Math.max(1,(q?.winlines??0)-(s.rc.mode_altscr?1:2)));break;
		case 'PGDN':if(active()&&(w.winflags&0x20))scroll(Math.max(1,(q?.winlines??0)-(s.rc.mode_altscr?1:2)));break;
		case 'HOME':if(active()&&q&&(w.winflags&0x20))q.begtask=q.begpflg=q.varcolbeg=0;break;
		case 'END':if(active()&&q&&(w.winflags&0x20)){scroll((q.taskCount??0)-(q.winlines??0)+1);q.begpflg=q.endpflg;q.varcolbeg=0;}break;
		case 'LEFT':case 'RIGHT':if(active()&&q){
			const fields=q.procflgs.filter(f=>f<EU_MAXPFLGS),varright=fields.length===1&&s.table[fields[0]].width===-1;
			if(ch==='LEFT'){
				if(varright&&(q.varcolbeg??0)>0)q.varcolbeg=Math.max(0,(q.varcolbeg??0)-8);
				else if(q.begpflg>0){q.begpflg--;if(q.pflgsall[q.begpflg]>EU_MAXPFLGS)q.begpflg=Math.max(0,q.begpflg-2);}
			}else if(varright)q.varcolbeg=(q.varcolbeg??0)+8;
			else if(q.begpflg+1<q.pflgsall.length){
				if(q.pflgsall[q.begpflg]>EU_MAXPFLGS){if(q.begpflg+3<q.pflgsall.length)q.begpflg+=3;}else q.begpflg++;
			}
		}break;
		default:return false;
	}
	return true;
}

export function keys_xtra(s:TopInteractive,ch:string):boolean {
	const id=({M:'EU_MEM',N:'EU_PID',P:'EU_CPU',T:'EU_TM2'} as Record<string,FieldId|undefined>)[ch];
	if(!id)return false;
	const w=s.rc.win[s.rc.win_index];w.sortindx=field_index(id);w.winflags&=~2;
	return true;
}

// sum_rx, upstream 6258-6302.
export interface GraphParms {
	total: bigint;
	part1: bigint;
	part2: bigint;
	length: number;
	adjust: number;
	style: number;
}

export function sum_rx(these: GraphParms) {
	const scale = these.total > 0n ? Math.fround(100 / Number(these.total)) : 0;
	const pcnt_one = Math.fround(scale * Math.fround(Number(these.part1)));
	let pcnt_two = Math.fround(scale * Math.fround(Number(these.part2)));
	if(Math.fround(pcnt_one + pcnt_two) > 100 || pcnt_two < 0) pcnt_two = 0;
	const pcnt_tot = Math.fround(pcnt_one + pcnt_two);
	let num1 = Math.trunc(Math.fround(pcnt_one * these.adjust) + .5);
	let num2 = Math.trunc(Math.fround(pcnt_two * these.adjust) + .5);
	if(num1 + num2 > these.length) {
		if(num1 > these.length) num1 = these.length;
		num2 = these.length - num1;
	}
	const style = these.style === 1 ? '|' : ' ';
	let width = these.length, buf1 = '', buf2 = '';
	if(num1 > 0) { buf1 = style.repeat(num1) + (these.style === 1 ? '~7' : '~4'); width += 2; }
	if(num2 > 0) { buf2 = style.repeat(num2) + (these.style === 1 ? '~8' : '~6'); width += 2; }
	return {pcnt_one, pcnt_two, pcnt_tot, graph: '[~1' + (buf1 + buf2).padEnd(width, ' ') + '] ~1'};
}

// sum_see, upstream 6309-6329. The static row/toggle are per frame.
export interface SumState {row: string; tog: number; double_up: number; Adjoin_sp: string; output: string[]}
export function sum_see(s: SumState, str: string, nobuf: boolean): number {
	s.row += str;
	if(str && s.double_up && !nobuf && ++s.tog <= s.double_up) {
		s.row += s.Adjoin_sp;
		return 0;
	}
	if(!s.row) return 0;
	s.output.push(s.row + '\n');
	s.row = '';
	s.tog = 0;
	return 1;
}

// sum_tics, upstream 6343-6394. Values are actual libproc2-style deltas,
// in /proc/stat order, following libproc2 stat_derive_unique.
export type CpuTicks = readonly [bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint,bigint];
export function sum_tics(tics: CpuTicks, pfx: string, nobuf: boolean, state: SumState,
	graph: GraphParms | null, coreType: number, coreFilter: number): number {
	if((coreFilter === 2 && coreType !== 2) || (coreFilter === 3 && coreType !== 1)) return 0;
	const [us, ni, sy, id, wa, hi, si, st, gu, gn] = tics;
	let idl_frme = id, tot_frme = tics.reduce((a,b)=>a+b,0n);
	if(tot_frme < 1n) idl_frme = tot_frme = 1n;
	const scale = Math.fround(100 / Math.fround(Number(tot_frme)));
	if(graph) {
		const rx = sum_rx({...graph,total:tot_frme,part1:us+ni,part2:sy+hi+si+gu+gn});
		return sum_see(state, state.double_up > 1
			? fmtmk('%s~3%3.0f%s',pfx,rx.pcnt_tot,rx.graph)
			: fmtmk('%s ~3%#5.1f~2/%-#5.1f~3 %3.0f%s',pfx,rx.pcnt_one,rx.pcnt_two,rx.pcnt_tot,rx.graph),nobuf);
	}
	const pct = (v: bigint) => Math.fround(Math.fround(Number(v))*scale);
	return sum_see(state,fmtmk(Uniq_nlstab.STATE_lin2x7_fmt,pfx,...[us,sy+gu+gn,ni,idl_frme,wa,hi,si,st].map(pct)),nobuf);
}

// sum_unify, upstream 6402-6429.
export interface CpuGroup {ix: number; beg: number; accum: CpuTicks}
export function sum_unify(g: CpuGroup, tics: CpuTicks, id: number, nobuf: boolean,
	combine_cpus: number, state: SumState, graph: GraphParms | null): number {
	g.accum = g.accum.map((x,i)=>x+tics[i]) as unknown as CpuTicks;
	if(!g.ix) g.beg=id;
	if(nobuf || g.ix >= combine_cpus - 1) {
		const n=sum_tics(g.accum,fmtmk('%-7.7s:',fmtmk('%d-%d',g.beg,id)),nobuf,state,graph,0,0);
		g.accum=[0n,0n,0n,0n,0n,0n,0n,0n,0n,0n];
		g.ix=0;
		return n;
	}
	g.ix++;
	return 0;
}

// do_cpus, upstream 6438-6550, summary, per-CPU and combined CPU paths.
// NUMA selection requires actual topology and is not wired here.
export interface CpuSample {id: number; coreType: number; tics: CpuTicks}
export function do_cpus(summary: CpuSample, cpus: readonly CpuSample[], q: RCW, state: SumState,
	graph: GraphParms | null, Msg_row: number, Screen_rows: number): number {
	const start=Msg_row;
	if(q.winflags & 0x8000) Msg_row+=sum_tics(summary.tics,Norm_nlstab.WORD_allcpus_txt,true,state,graph,summary.coreType,q.core_types);
	else {
		const g: CpuGroup={ix:0,beg:0,accum:[0n,0n,0n,0n,0n,0n,0n,0n,0n,0n]};
		for(const [i,cpu] of cpus.entries()) {
			const nobuf=i+1===cpus.length;
			if(q.combine_cpus) Msg_row+=sum_unify(g,cpu.tics,cpu.id,nobuf,q.combine_cpus,state,graph);
			else {
				const chr=q.core_types ? ['u','e','p'][cpu.coreType] : 'u';
				Msg_row+=sum_tics(cpu.tics,fmtmk(Norm_nlstab.WORD_eachcpu_fmt,chr,cpu.id),nobuf,state,graph,cpu.coreType,q.core_types);
			}
			if(Msg_row+1>=Screen_rows-1) break;
		}
	}
	Msg_row+=sum_see(state,'',true);
	return Msg_row-start;
}

// do_memory, upstream 6558-6657. Values are KiB from libproc2 meminfo.
export interface MemSample {total: bigint; free: bigint; available: bigint; cached: bigint; buffers: bigint; swapTotal: bigint; swapFree: bigint}
export function do_memory(m: MemSample, rc: RCF, q: RCW, state: SumState, graph: GraphParms | null): number {
	const label = Norm_nlstab[['AMT_kilobyte_txt','AMT_megabyte_txt','AMT_gigabyte_txt','AMT_terabyte_txt','AMT_petabyte_txt','AMT_exxabyte_txt'][rc.summ_mscale]];
	const mkM = (x: bigint) => Math.fround(Math.fround(Number(x)) / Math.pow(1024,rc.summ_mscale));
	const prT = (x: bigint) => {
		const str=fmtmk(rc.summ_mscale ? '%#.1f ' : '%.0f ',mkM(x));
		return str.length>9 ? str.slice(0,8)+'+' : str;
	};
	const my_qued=m.buffers+m.cached, swp_USE=m.swapTotal-m.swapFree;
	const mem=Norm_nlstab.WORD_abv_mem_txt, swp=Norm_nlstab.WORD_abv_swp_txt;
	let n=0;
	if(graph) {
		const my_used=m.total-m.free-my_qued;
		const my_misc=m.total-m.available-my_used;
		const rx=sum_rx({...graph,total:m.total,part1:my_used,part2:my_misc});
		const line=(name:string,pct:number,total:bigint,g:string) => q.double_up>1
			? fmtmk('%s %s~3%3.0f%s',label,name,pct,g)
			: fmtmk('%s %s:~3%#5.1f~2/%-9.9s~3%s',label,name,pct,prT(total),g);
		n+=sum_see(state,line(mem,rx.pcnt_tot,m.total,rx.graph),false);
		const sx=sum_rx({...graph,total:m.swapTotal,part1:0n,part2:swp_USE});
		n+=sum_see(state,line(swp,sx.pcnt_two,m.swapTotal,sx.graph),true);
	} else {
		n+=sum_see(state,fmtmk(Uniq_nlstab.MEMORY_line1_fmt,label,mem,prT(m.total),prT(m.free),prT(m.total-m.available),prT(my_qued)),false);
		n+=sum_see(state,fmtmk(Uniq_nlstab.MEMORY_line2_fmt,label,swp,prT(m.swapTotal),prT(m.swapFree),prT(swp_USE),prT(m.available),mem),true);
	}
	return n;
}

// libproc2 uptime.c procps_uptime_sprint adapter. Time and counters supplied
// by session, never substituted from the browser or Linux host.
export function procps_uptime_sprint(clock: readonly [number,number,number], uptime: number,
	users: number | null, load: readonly [number,number,number] | null): string {
	const secs=Math.trunc(uptime), days=Math.trunc(secs/86400), hours=Math.trunc(secs/3600)%24, mins=Math.trunc(secs/60)%60;
	let out=fmtmk(' %02d:%02d:%02d up ',...clock);
	if(days) out+=fmtmk('%d %s, ',days,days>1?'days':'day');
	out+=hours ? fmtmk('%2d:%02d, ',hours,mins) : fmtmk('%d min, ',mins);
	out+=users===null||users<0 ? ' ? ' : fmtmk('%2d ',users);
	const label=users!==null&&users>1?'users':'user';
	return out+(load ? fmtmk('%s,  load average: %.2f, %.2f, %.2f',label,...load) : label+',  load average: ?, ?, ?');
}

// do_key, upstream 6664-6749. Terminal output/rebuild scheduling is owned
// by the invocation; unsupported keys retain the original diagnostic.
export async function do_key(s:TopInteractive,host:TopKeyHost,ch:string) {
	s.message='';
	if(ch==='ESC'||!ch)return;
	if(ch==='q'){s.quit=true;return;}
	if(ch==='W'){
		if(s.rc.questions){
			if((await (host.promptKey??host.prompt).call(host,Norm_nlstab.XTRA_warncfg_txt))?.toLowerCase()!=='y')return;
			s.rc.questions=false;
		}
		if(s.rc.compatibility){
			if((await (host.promptKey??host.prompt).call(host,Norm_nlstab.XTRA_warnold_txt))?.toLowerCase()!=='y')return;
			s.rc.compatibility=false;
		}
		try {const path=await host.saveRc(write_rcfile(s.rc,'top'));s.message=fmtmk(Norm_nlstab.WRITE_rcfile_fmt,path);}
		catch(error){s.message=String((error as Error).message);}
		return;
	}
	if(await keys_global(s,host,ch)||keys_summary(s,ch)||await keys_task(s,host,ch)||await keys_window(s,host,ch)||keys_xtra(s,ch))return;
	s.message=Norm_nlstab.UNKNOWN_cmds_txt;
}

// summary_show, upstream 6764-6817. Graph geometry and topology are injected.
export interface SummarySample {
	clock: readonly [number,number,number];
	uptime: number; users: number|null; load: readonly [number,number,number]|null;
	tasks: {total:number; running:number|null; sleeping:number|null; other:number|null; stopped:number|null; zombied:number|null};
	cpu: CpuSample|null; cpus: readonly CpuSample[]; mem: MemSample|null;
}
export function summary_show(sample: SummarySample, rc: RCF, q: RCW, Myname: string, Thread_mode: boolean,
	Screen_cols: number, Screen_rows: number, wcwidth: Wcwidth, Restrict_some: boolean,
	cpuGraph: GraphParms | null = null, memGraph: GraphParms | null = null, caps:TopCaps|null=null): {text:string;rows:number} {
	initialize_nls();
	const state: SumState={row:'',tog:0,double_up:q.double_up,Adjoin_sp:'  ',output:[]};
	let Msg_row=0;
	const isROOM=(flag:number,n:number)=>Boolean(q.winflags&flag)&&Msg_row+n<Screen_rows-1;
	const taskLine=()=> {
		const t=sample.tasks;
		const sleeping=t.sleeping===null||t.other===null?null:t.sleeping+t.other;
		const label=Thread_mode?Norm_nlstab.WORD_threads_txt:Norm_nlstab.WORD_process_txt;
		const nums=[t.total,t.running,sleeping,t.stopped,t.zombied];
		if(nums.some(n=>n===null)) return fmtmk(Uniq_nlstab.STATE_line_1_fmt.replace(/%3u/g,'%3s'),label,...nums.map(n=>n===null?'?':String(n)));
		return fmtmk(Uniq_nlstab.STATE_line_1_fmt,label,...nums as number[]);
	};
	if(Restrict_some) {
		if(isROOM(0x2000,1)) {state.output.push(taskLine());Msg_row++;}
	} else {
		if(isROOM(0x4000,1)) {
			const name=rc.mode_altscr ? String(rc.win_index+1)+':'+q.winname : Myname;
			state.output.push(fmtmk(rc.mode_altscr&&(q.winflags&0x10)?'%s~6 -%s\n':'%s -%s\n',name,procps_uptime_sprint(sample.clock,sample.uptime,sample.users,sample.load)));
			Msg_row++;
		}
		if(isROOM(0x2000,2)) {
			state.output.push(taskLine());Msg_row++;
			if(q.winflags&0x400000) throw new Error('NUMA summary not yet wired');
			if(q.graph_cpus&&!cpuGraph) throw new Error('Missing CPU graph geometry');
			if(sample.cpu) Msg_row+=do_cpus(sample.cpu,sample.cpus,q,state,q.graph_cpus?cpuGraph:null,Msg_row,Screen_rows);
			else {
				const prefix=q.winflags&0x8000?Norm_nlstab.WORD_allcpus_txt:'%Cpu?:';
				const unknown=q.graph_cpus?' ? (unavailable)': '    ? us,    ? sy,    ? ni,    ? id,    ? wa,    ? hi,    ? si,    ? st';
				state.output.push(prefix+unknown+'\n'); Msg_row++;
			}
		}
		if(isROOM(0x1000,2)) {
			if(q.graph_mems&&!memGraph) throw new Error('Missing memory graph geometry');
			if(sample.mem) Msg_row+=do_memory(sample.mem,rc,q,state,q.graph_mems?memGraph:null);
			else {
				const label=Norm_nlstab[['AMT_kilobyte_txt','AMT_megabyte_txt','AMT_gigabyte_txt','AMT_terabyte_txt','AMT_petabyte_txt','AMT_exxabyte_txt'][rc.summ_mscale]];
				const unknown='        ?';
				if(q.graph_mems) state.output.push(label+' Mem : ? (unavailable)\n',label+' Swap: ? (unavailable)\n');
				else state.output.push(fmtmk(Uniq_nlstab.MEMORY_line1_fmt,label,Norm_nlstab.WORD_abv_mem_txt,unknown,unknown,unknown,unknown)+'\n',fmtmk(Uniq_nlstab.MEMORY_line2_fmt,label,Norm_nlstab.WORD_abv_swp_txt,unknown,unknown,unknown,unknown,Norm_nlstab.WORD_abv_mem_txt)+'\n');
				Msg_row+=2;
			}
		}
	}
	return {text:show_special(state.output.join(''),Screen_cols,wcwidth,caps?.captab,caps?.off,caps?.endline),rows:Msg_row};
}

export type PidsValue = number | bigint | string;
export type PidsStack = Readonly<Record<string, PidsValue | undefined>>;
class UnknownField extends Error {}
export interface TaskFormatting extends FormattingState {
	hertz: bigint;
	Cpu_pmax: number;
	Frame_etscale: number | null;
	mem_TOT: bigint | null;
	allowUnknown?: boolean;
	Restrict_some: boolean;
	wcwidth: Wcwidth;
}

// task_show, upstream 6821-7110: row text and all 78 switch cases.
// Foreground attributes, find highlighting and the actual output routing are
// separate from the text; forest_display and osel_matched are supplied below.
export function task_show(q: FieldWindow, table: FieldDesc[], p: PidsStack,
	rc: TaskFormatting, altscr: boolean, varcolbeg: number,
	forest_display: () => string, osel_matched: (i: number, cp: string) => boolean,
	caps: { rowhigh: string; rownorm: string } | null = null): string {
	const flags = q.rc.winflags;
	const rSv = (item: string): PidsValue => {
		const value = p[item];
		if(value === undefined) throw new UnknownField(item);
		return value;
	};
	const Js = Boolean(flags & 0x40000), Jn = Boolean(flags & 0x20000);
	const AUTOX_NO = EU_MAXPFLGS;
	if((flags & 2) && rSv('eu_TREE_HID') === 'z') return '';
	let rbuf = altscr ? ' ' : '';
	for(const i of q.procflgs) {
		if(i >= EU_MAXPFLGS) {
			if(caps && !(flags & 0x10000) && !(p.PIDS_STATE === 'R' && flags & 0x100))
				rbuf += i === EU_MAXPFLGS ? caps.rowhigh : caps.rownorm;
			continue;
		}
		const {field, width: W, scale: S, item} = table[i];
		const val = () => rSv(item);
		const num = () => Number(val());
		const str = () => String(val());
		const integer = () => {
			const value = val();
			if(typeof value === 'string') throw new Error('Expected integer: ' + item);
			return value;
		};
		const varUTF8 = (pv: string) => {
			const physical = varcolbeg ? utf8_embody(pv, varcolbeg, rc.wcwidth) : 0;
			return make_str_utf8(decoder.decode(encoder.encode(pv).subarray(physical)), q.varcolsz, Js, AUTOX_NO, rc, rc.wcwidth);
		};
		let cp: string;
		try {
		switch(field) {
			case 'EU_STA':
				cp = make_chr(str(), W, Js); break;
			case 'EU_LID':
				cp = make_num(integer(), W, Jn, i, false, rc); break;
			case 'EU_AGI': case 'EU_CPN': case 'EU_NMA': case 'EU_PGD': case 'EU_PID':
			case 'EU_PPD': case 'EU_SID': case 'EU_TGD': case 'EU_THD': case 'EU_TPG':
				cp = make_num(integer(), W, Jn, AUTOX_NO, false, rc); break;
			case 'EU_AGN': case 'EU_NCE': case 'EU_OOA': case 'EU_OOM':
				cp = make_num(integer(), W, Jn, AUTOX_NO, true, rc); break;
			case 'EU_FV1': case 'EU_FV2':
				cp = scale_num(num(), W, Jn, rc); break;
			case 'EU_PRI':
				cp = num() < -99 || num() > 999 ? make_str('rt', W, Jn, AUTOX_NO, rc) : make_num(integer(), W, Jn, AUTOX_NO, false, rc);
				break;
			case 'EU_CPU': {
				if(rc.Restrict_some || rc.Frame_etscale===null) { cp = justify_pad('?', W, Jn); break; }
				let u = Math.fround(num());
				const n = Number(rSv('PIDS_NLWP'));
				if(flags & 2) u = Math.fround(u + Number(rSv('eu_TREE_ADD')));
				u = Math.fround(u * rc.Frame_etscale);
				if(!(flags & 2 && rSv('eu_TREE_HID') === 'x') && u > 100 * n) u = 100 * n;
				if(u > rc.Cpu_pmax) u = rc.Cpu_pmax;
				cp = scale_pcnt(u, W, Jn, false, rc);
				break;
			}
			case 'EU_CUU': case 'EU_CUC':
				cp = rc.Restrict_some ? justify_pad('?', W, Jn) : scale_pcnt(num(), W, Jn, true, rc);
				break;
			case 'EU_GID': case 'EU_UED': case 'EU_URD': case 'EU_USD':
				cp = make_num(integer(), W, Jn, i, false, rc); break;
			case 'EU_NS1': case 'EU_NS2': case 'EU_NS3': case 'EU_NS4':
			case 'EU_NS5': case 'EU_NS6': case 'EU_NS7': case 'EU_NS8':
				cp = make_num(integer(), W, Jn, i, true, rc); break;
			case 'EU_COD': case 'EU_DAT': case 'EU_PZA': case 'EU_PZF': case 'EU_PZS':
			case 'EU_PSS': case 'EU_RES': case 'EU_RSS': case 'EU_RZA': case 'EU_RZF':
			case 'EU_RZL': case 'EU_RZS': case 'EU_SHR': case 'EU_SWP': case 'EU_USE':
			case 'EU_USS': case 'EU_VRT':
				cp = scale_mem(S, num(), W, Jn, rc); break;
			case 'EU_DRT': // Always zero since Linux 2.6, explicitly in upstream.
				cp = scale_mem(S, 0, W, Jn, rc); break;
			case 'EU_FL1': case 'EU_FL2': case 'EU_IRB': case 'EU_IRO': case 'EU_IWB': case 'EU_IWO':
				cp = scale_num(num(), W, Jn, rc); break;
			case 'EU_MEM':
				cp = rc.Restrict_some || rc.mem_TOT === null ? justify_pad('?', W, Jn) : scale_pcnt(Math.fround(Math.fround(Math.fround(num()) * 100) / Math.fround(Number(rc.mem_TOT))), W, Jn, false, rc);
				break;
			case 'EU_FLG':
				cp = make_str(hex_make(integer(), true), W, Js, AUTOX_NO, rc); break;
			case 'EU_TM2': case 'EU_TME':
				cp = scale_tics(BigInt(flags & 0x40 ? rSv('PIDS_TICS_ALL_C') : integer()), W, Jn, 0, rc.hertz, rc); break;
			case 'EU_TM3':
				cp = scale_tics(BigInt(integer()), W, Jn, 1, rc.hertz, rc); break;
			case 'EU_TM4':
				cp = scale_tics(BigInt(Math.trunc(num() * Number(rc.hertz))), W, Jn, 2, rc.hertz, rc); break;
			case 'EU_LXC': case 'EU_TTY': case 'EU_WCH':
				cp = make_str(str(), W, Js, i, rc); break;
			case 'EU_GRP': case 'EU_UEN': case 'EU_URN': case 'EU_USN':
				cp = make_str_utf8(str(), W, Js, i, rc, rc.wcwidth); break;
			case 'EU_CGN': case 'EU_CGR': case 'EU_ENV': case 'EU_EXE': case 'EU_SGN':
				cp = varUTF8(str()); break;
			case 'EU_SGD':
				cp = make_str(decoder.decode(encoder.encode(str()).subarray(varcolbeg)), q.varcolsz, Js, AUTOX_NO, rc); break;
			case 'EU_CMD':
				cp = varUTF8(forest_display()); break;
			default:
				continue;
		}
		} catch(error) {
			if(!rc.allowUnknown || !(error instanceof UnknownField)) throw error;
			if(q.rc.filters?.some(f=>f.enu===i))return '';
			cp = justify_pad('?', W === -1 ? q.varcolsz : W, Boolean(table[i].align ? Jn : Js));
		}
		if(!osel_matched(i, cp)) return '';
		rbuf += cp;
	}
	return rbuf;
}

// window_show, upstream 7169-7223: sort and render visible batch rows.
// The interactive scrolling, forest focus and highlight layers are separate.
export function window_show(q: FieldWindow, table: FieldDesc[], ppt: PidsStack[],
	format: TaskFormatting, altscr: boolean, wmax: number, winlines: number,
	selection: UserSelection, begtask = 0, varcolbeg = 0,
	matches: (i: number, cp: string) => boolean = (i,cp) => osel_matched(q.rc.filters??[],i,cp),caps:TopCaps|null=null,hidePids:number[]=[]): {text: string; rows: number} {
	const flags = q.rc.winflags;
	if(flags & 2) ppt=forest_begin(ppt,hidePids);
	let item = table[q.rc.sortindx].item;
	if(item === 'PIDS_CMD' && flags & 0x80) item = 'PIDS_CMDLINE';
	else if(item === 'PIDS_TICS_ALL' && flags & 0x40) item = 'PIDS_TICS_ALL_C';
	const cmp = (a: PidsValue, b: PidsValue) => {
		if(typeof a === 'string' && typeof b === 'string') {
			const x = encoder.encode(a), y = encoder.encode(b);
			for(let i=0;i<Math.min(x.length,y.length);i++) if(x[i]!==y[i]) return x[i]-y[i];
			return x.length-y.length;
		}
		if(typeof a === 'string' || typeof b === 'string') throw new Error('Mismatched sort item types');
		return a < b ? -1 : a > b ? 1 : 0;
	};
	if(!(flags&2)&&item !== 'PIDS_noop') ppt.sort((a,b) => {
		const x=a[item], y=b[item];
		if(x===undefined||y===undefined) {
			if(!format.allowUnknown) throw new UnknownField(item);
			return x===undefined ? (y===undefined?0:1) : -1;
		}
		return cmp(x,y)*(flags&4?-1:1);
	});
	q.taskCount=ppt.length;q.winlines=winlines;q.firstPid=null;
	let endtask=ppt.length;
	if((flags&2)&&q.focus_pid){const focused=forest_config(ppt,q.focus_pid,begtask);q.focus_pid=focused.focus_pid;begtask=focused.begtask;endtask=focused.focus_end;}
	begtask=Math.max(0,Math.min(begtask,Math.max(0,endtask-1)));q.begtask=begtask;
	q.lastRows=[];
	const PUFF = (s: string) => s.replace(/ +$/,'');
	let text='\n'+(caps?caps.header+q.columnhdr+caps.endline:PUFF(q.columnhdr)), lwin=1;
	wmax=Math.min(wmax,winlines+1);
	for(let i=0;i<endtask;i++) {
		const p=ppt[i];
		if(!(flags&0x20)) {
			const busy=p.PIDS_TICS_ALL_DELTA;
			if(busy===undefined && !format.allowUnknown) throw new UnknownField('PIDS_TICS_ALL_DELTA');
			if(busy!==undefined && Number(busy)<=0) continue;
		}
		if(!wins_usrselect(p,selection)) continue;
		const cmd=()=> {
			const item=flags&0x80?'PIDS_CMDLINE':'PIDS_CMD';
			const value=p[item];
			if(typeof value!=='string') throw new UnknownField(item);
			return forest_display(p,flags,value,q.focus_pid??0);
		};
		const row=task_show(q,table,p,format,altscr,varcolbeg,cmd,matches,caps);
		if(row) {
			q.lastRows.push({index:i,text:row});
			if(i<begtask||lwin>=wmax)continue;
			if(q.firstPid===null&&p.PIDS_ID_PID!==undefined)q.firstPid=Number(p.PIDS_ID_PID);
			text+='\n'+(caps?((flags&0x100)&&p.PIDS_STATE==='R'?caps.rowhigh:caps.rownorm)+row+caps.endline:PUFF(row));lwin++;
		}
	}
	return {text,rows:lwin};
}

// frame_hlp, upstream 7237-7255.
export function frame_hlp(windows: readonly FieldWindow[], wix: number, max: number): number {
	let wins=windows.slice(wix).filter(w=>w.rc.winflags&0x10).length;
	if(!wins) wins=1;
	return windows[wix].rc.maxtasks||Math.trunc((max-wins)/wins);
}

// frame_make, upstream 7266-7359. Batch composition only: the asynchronous
// refresh/pump and interactive terminal capabilities belong to the caller.
export function frame_make(sample: SummarySample, rc: RCF, windows: FieldWindow[],
	table: FieldDesc[], ppt: PidsStack[], format: TaskFormatting, Myname: string,
	Thread_mode: boolean, Screen_cols: number, Screen_rows: number, first: boolean,
	selection: UserSelection, cpuGraph: GraphParms | null=null, memGraph: GraphParms | null=null,term:TopTerminfo|null=null,onSummary?:(rows:number)=>void,hidePids:number[]=[]): string {
	const w=windows[rc.win_index];
	const summary=summary_show(sample,rc,w.rc,Myname,Thread_mode,Screen_cols,Screen_rows,format.wcwidth,format.Restrict_some,cpuGraph,memGraph,term?capsmk(w.rc,term):null);
	onSummary?.(summary.rows);
	const Max_lines=Screen_rows-summary.rows-1;
	let text=(first?'':'\n\n')+summary.text+(term?term.clrEol:'');
	if(!rc.mode_altscr) {
		const result=window_show(w,table,ppt,format,false,Max_lines,w.rc.maxtasks||Max_lines,w.selection??selection,w.begtask??0,w.varcolbeg??0,undefined,term?capsmk(w.rc,term):null,hidePids);
		text+=result.text;
	} else {
		let scrlins=0;
		for(const [i,q] of windows.entries()) {
			if(q.rc.winflags&0x10) {
				const result=window_show(q,table,ppt,format,true,Max_lines-scrlins,frame_hlp(windows,i,Max_lines-scrlins),q.selection??selection,q.begtask??0,q.varcolbeg??0,undefined,term?capsmk(q.rc,term):null,hidePids);
				text+=result.text;scrlins+=result.rows;
			}
			if(Max_lines<=scrlins) break;
		}
	}
	return text;
}
