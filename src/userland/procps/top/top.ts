// procps-ng 4.0.4, src/top/top.c.
// Copyright (C) 2002-2023 Jim Warner <james.warner@comcast.net>
// LGPL-2.0-or-later; see COPYING.LIB.
// See PORT_STATUS.md for source-order coverage and outstanding functions.

import { Head_nlstab, Norm_nlstab, initialize_nls } from './top_nls.ts';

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

// Small I/O support, upstream lines 1458-1478. LC_NUMERIC=C, including the
// comma fallback and float32 conversion of the integer and decimal results.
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
}

const field_index = (f: FieldId) => Fieldstab.findIndex(entry => entry.field === f);
const N_col = (f: number) => Head_nlstab[Fieldstab[f].field];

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
			ck('EU_PPD'); ck('EU_TGD'); ck('EU_TM3'); ck('eu_TREE_HID'); ck('eu_TREE_LVL'); ck('eu_TREE_ADD');
		}
		if(w.usrseltyp) {
			ck('EU_UED'); ck('EU_URD'); ck('EU_USD'); ck('eu_ID_FUID');
		}
		const f = w.rc.sortindx;
		if(f === field_index('EU_CMD')) ckCMDS();
		else ckITEM(f);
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
	// Retain the optional tail until config_osel and config_insp are ported.
	tail: string;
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

// configs_file, upstream lines 3981-4124. Current k-format only.
// cfg_xform, config_osel and config_insp are not implemented here.
export function configs_file(text: string, name: string): RCF | string {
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
	if(!m || m[1] !== 'k') return p;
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
		const fieldscur = take(/^(?:\s*[+-]?\d+)+\s*/);
		if(!fieldscur) return p;
		w.fieldscur = fieldscur[0].trim().split(/\s+/).map(Number);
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
	if(Rc.tail && Rc.tail !== '\n') out += Rc.tail;
	return out;
}

// libproc2 result stack boundary. A missing item is never substituted with a
// plausible counter. The kernel/provider must return a value or unavailable.
export type PidsValue = number | bigint | string;
export type PidsStack = Readonly<Record<string, PidsValue | undefined>>;
export interface TaskFormatting extends FormattingState {
	hertz: bigint;
	Cpu_pmax: number;
	Frame_etscale: number;
	mem_TOT: bigint;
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
		if(value === undefined) throw new Error('Unavailable procps item: ' + item);
		return value;
	};
	const Js = Boolean(flags & 0x40000), Jn = Boolean(flags & 0x20000);
	const AUTOX_NO = EU_MAXPFLGS;
	if((flags & 2) && rSv('eu_TREE_HID') === 'z') return '';
	let rbuf = altscr ? ' ' : '';
	for(const i of q.procflgs) {
		if(i >= EU_MAXPFLGS) {
			if(caps && !(flags & 0x10000) && !(rSv('PIDS_STATE') === 'R' && flags & 0x100))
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
				if(rc.Restrict_some) { cp = justify_pad('?', W, Jn); break; }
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
				cp = rc.Restrict_some ? justify_pad('?', W, Jn) : scale_pcnt(Math.fround(Math.fround(Math.fround(num()) * 100) / Math.fround(Number(rc.mem_TOT))), W, Jn, false, rc);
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
		if(!osel_matched(i, cp)) return '';
		rbuf += cp;
	}
	return rbuf;
}
