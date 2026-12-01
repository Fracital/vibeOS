// BusyBox 1.37.0, libbb/dump.c and include/dump.h (GPL-2.0-or-later).
// Copyright (C) 1989 The Regents of the University of California.
// OD is on and XXD is off, so dumper_t has od_eofstring and no xxd fields.
// Format strings are C strings (binary strings, NUL ends them); the char
// pointers of the C (PR cchar and nospace, the parse cursors) are indices
// into them, and the in-place writes of the C rebuild the string. off_t
// values (skip, addresses) are BigInt.
import { fstat } from '../runtime/libc.ts';
import { S_IFMT, S_IFREG, SEEK_SET } from '../runtime/syscalls.ts';
import { stdin, fread, ferror, freopen, fseeko, puts } from '../runtime/stdio.ts';
import { printf, sprintf } from '../runtime/printf.ts';
import type { Arg } from '../runtime/printf.ts';
import { atoi } from '../runtime/strtol.ts';
import { skip_whitespace } from './skip_whitespace.ts';
import { strcpy_and_process_escape_sequences } from './process_escape_sequence.ts';
import { bb_error_msg_and_die, bb_simple_error_msg_and_die } from './verror_msg.ts';
import { bb_simple_perror_msg, bb_simple_perror_msg_and_die } from './perror_msg.ts';
import { fputs_stdout } from './xfuncs_printf.ts';

// enum dump_vflag_t
export const ALL = 0, DUP = 1, FIRST = 2, WAIT = 3;

interface PR {
	nextpr: PR | null;
	flags: number;
	bcnt: number;
	cchar: number;	// index of the conversion character in fmt
	fmt: string;
	nospace: number;	// index in fmt, or -1 (NULL)
}

interface FU {
	nextfu: FU | null;
	nextpr: PR | null;
	flags: number;
	reps: number;
	bcnt: number;
	fmt: string;
}

export interface FS {
	nextfs: FS | null;
	nextfu: FU | null;
	bcnt: number;
}

export interface dumper_t {
	dump_skip: bigint;
	dump_length: number;
	dump_vflag: number;
	fshead: FS | null;
	od_eofstring: string | null;
	address: bigint;
}

interface priv_dumper_t extends dumper_t {
	argv: string[];	// the argv the C pointer walks, ARGI its position
	argi: number;
	endfu: FU | null;
	savaddress: bigint;
	eaddress: bigint;
	blocksize: number;
	exitval: number;
	next__done: number;
	get__ateof: number;
	get__curp: Uint8Array | null;
	get__savp: Uint8Array | null;
}

const F_IGNORE = 0x01, F_SETREP = 0x02;
const F_ADDRESS = 0x001, F_BPAD = 0x002, F_C = 0x004, F_CHAR = 0x008, F_DBL = 0x010, F_INT = 0x020, F_P = 0x040,
	F_STR = 0x080, F_U = 0x100, F_UINT = 0x200, F_TEXT = 0x400;

const dot_flags_width_chars = '.#-+ 0123456789';
const size_conv_str = '\x01\x04\x04\x04\x04\x04\x04\x08\x08\x08\x08\x08' + 'cdiouxXeEfgG';
const SCS_OFS = 12;
const float_convs = size_conv_str.slice(SCS_OFS + 7);
const int_convs = 'diouxX';

// the byte at I of a C string; past its end the C reads on through memory
// this port does not have, so it sees a byte that matches nothing (0xff)
const ch = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : i === s.length ? 0 : 0xff);
// strchr (S, C) != NULL: the terminating NUL is part of S (no set here
// holds 0xff)
const inStr = (s: string, c: number): boolean => c === 0 || s.includes(String.fromCharCode(c));
const isdigit = (c: number): boolean => c - 48 >>> 0 < 10;
const isspace = (c: number): boolean => c === 32 || c - 9 >>> 0 < 5;
const isprint_asciionly = (c: number): boolean => c - 0x20 >>> 0 <= 0x7e - 0x20;
const cstr = (s: string, from = 0): string => {
	const n = s.indexOf('\0', from);
	return n < 0 ? s.slice(from) : s.slice(from, n);
};
const setc = (s: string, i: number, c: string): string => s.slice(0, i) + c + s.slice(i + 1);

export function alloc_dumper(): dumper_t {
	const dumper: priv_dumper_t = {
		dump_skip: 0n, dump_length: -1, dump_vflag: FIRST, fshead: null, od_eofstring: null, address: 0n,
		argv: [], argi: 0, endfu: null, savaddress: 0n, eaddress: 0n, blocksize: 0, exitval: 0,
		next__done: 0, get__ateof: 1, get__curp: null, get__savp: null,
	};
	return dumper;
}

function bb_dump_size(fs: FS): number {
	let cur_size = 0;
	for (let fu = fs.nextfu; fu; fu = fu.nextfu) {
		if (fu.bcnt) {
			cur_size += fu.bcnt * fu.reps;
			continue;
		}
		const fmt = fu.fmt;
		let bcnt = 0, prec = 0;
		for (let f = 0; f < fmt.length; ++f) {
			if (ch(fmt, f) !== 37) continue;
			// skip any special chars -- save precision in case it's a %s format
			while (inStr(dot_flags_width_chars.slice(1), ch(fmt, ++f))) continue;
			if (ch(fmt, f) === 46 && isdigit(ch(fmt, ++f))) {
				prec = atoi(fmt.slice(f));
				while (isdigit(ch(fmt, ++f))) continue;
			}
			const c = ch(fmt, f);
			// strchr () of a NUL finds the terminator, so a '%' at the end
			// counts size_conv_str[12] ('c', 99) bytes
			const p = c === 0 ? size_conv_str.length : size_conv_str.indexOf(String.fromCharCode(c), SCS_OFS);
			if (p < 0) {
				if (c === 115) bcnt += prec;
				if (c === 95) {
					const c2 = ch(fmt, ++f);
					if (c2 === 99 || c2 === 112 || c2 === 117) bcnt += 1;
				}
			} else {
				bcnt += size_conv_str.charCodeAt(p - SCS_OFS);
			}
		}
		cur_size += bcnt * fu.reps;
	}
	return cur_size;
}

function rewrite(dumper: priv_dumper_t, fs: FS): void {
	for (let fu = fs.nextfu; fu; fu = fu.nextfu) {
		let nconv = 0;
		// break each format unit into print units; each conversion character gets its own
		for (let fmtp = 0; fmtp < fu.fmt.length;) {
			// The C links only the first print unit of a format unit
			// (fu->nextpr), later ones are allocated and parsed but never
			// reached from the list; kept so the output matches.
			const pr: PR = { nextpr: null, flags: 0, bcnt: 0, cchar: 0, fmt: '', nospace: -1 };
			if (!fu.nextpr) fu.nextpr = pr;

			// skip preceding text and up to the next % sign
			let p1 = fu.fmt.indexOf('%', fmtp);
			if (p1 < 0) { // only text in the string
				pr.fmt = fu.fmt.slice(fmtp);
				pr.flags = F_TEXT;
				break;
			}

			// get precision for %s -- if have a byte count, don't need it
			let prec = -1;
			if (fu.bcnt) {
				// skip to conversion character
				while (inStr(dot_flags_width_chars, ch(fu.fmt, ++p1))) continue;
			} else {
				// skip any special chars, field width
				while (inStr(dot_flags_width_chars.slice(1), ch(fu.fmt, ++p1))) continue;
				if (ch(fu.fmt, p1) === 46 && isdigit(ch(fu.fmt, ++p1))) {
					prec = p1;
					while (isdigit(ch(fu.fmt, ++p1))) continue;
				}
			}

			let p2 = p1 + 1; // set end pointer
			let byte_count_str = '';
			let bad = false;
			let doByteCount = false;
			let doIntConv = false;
			const c1 = ch(fu.fmt, p1);
			// figure out the byte count for each conversion; rewrite the
			// format as necessary, set up blank-padding for end of data
			if (c1 === 99) { // c
				pr.flags = F_CHAR;
				byte_count_str = '\x01';
				doByteCount = true;
			} else if (c1 === 108) { // %ld etc
				++p2;
				++p1;
				if (ch(fu.fmt, p1) === 108) { // %lld etc
					++p2;
					++p1;
				}
				doIntConv = true;
			} else if (inStr(int_convs, c1)) { // %d etc
				doIntConv = true;
			} else if (inStr(float_convs, c1)) { // floating point
				pr.flags = F_DBL;
				byte_count_str = '\x08\x04';
				doByteCount = true;
			} else if (c1 === 115) { // s
				pr.flags = F_STR;
				pr.bcnt = fu.bcnt;
				if (fu.bcnt === 0) {
					if (prec < 0) bb_simple_error_msg_and_die('%s needs precision or byte count');
					pr.bcnt = atoi(fu.fmt.slice(prec));
				}
			} else if (c1 === 95) { // _
				p2++; // move past a in "%_a"
				switch (ch(fu.fmt, p1 + 1)) {
					case 65: // %_A[dox]: print address and the end
						dumper.endfu = fu;
						fu.flags |= F_IGNORE;
					// FALLTHROUGH
					case 97: { // %_a[dox]: current address
						pr.flags = F_ADDRESS;
						p2++; // move past x in "%_ax"
						const c3 = ch(fu.fmt, p1 + 2);
						if (c3 !== 100 && c3 !== 111 && c3 !== 120) {
							bad = true;
							break;
						}
						fu.fmt = setc(fu.fmt, p1++, 'l');
						fu.fmt = setc(fu.fmt, p1++, 'l');
						break;
					}
					case 99: // %_c: chars, \ooo, \n \r \t etc
						pr.flags = F_C;
						byte_count_str = '\x01';
						doByteCount = true;
						break;
					case 112: // %_p: chars, dots for nonprintable
						pr.flags = F_P;
						fu.fmt = setc(fu.fmt, p1, 'c');
						byte_count_str = '\x01';
						doByteCount = true;
						break;
					case 117: // %_u: chars, 'nul', 'esc' etc for nonprintable
						pr.flags = F_U;
						byte_count_str = '\x01';
						doByteCount = true;
						break;
					default:
						bad = true;
				}
			} else {
				bad = true;
			}
			if (doIntConv) {
				const e = int_convs.indexOf(String.fromCharCode(ch(fu.fmt, p1)));
				if (ch(fu.fmt, p1) === 0 || e < 0) {
					// strchr () finds the NUL: "%l" at the end reads as an
					// int conversion of the NUL
					if (ch(fu.fmt, p1) !== 0) bad = true;
				}
				if (!bad) {
					pr.flags = F_INT;
					if (e < 0 || e > 1) pr.flags = F_UINT; // not d or i?
					byte_count_str = '\x08\x04\x02\x01';
					doByteCount = true;
				}
			}
			if (bad) bb_error_msg_and_die('bad conversion character %%%s', cstr(fu.fmt, p1));
			if (doByteCount) {
				let b = 0;
				if (fu.bcnt) {
					for (;;) {
						if (fu.bcnt === byte_count_str.charCodeAt(b)) break;
						if (++b >= byte_count_str.length) {
							bb_error_msg_and_die('bad byte count for conversion character %s', cstr(fu.fmt, p1));
						}
					}
				}
				// Unlike the original, output the remainder of the format string.
				pr.bcnt = byte_count_str.charCodeAt(b);
			}

			// copy to PR format string, set conversion character pointer, update original
			const len = p1 - fmtp + 1;
			pr.fmt = cstr(fu.fmt.slice(fmtp, fmtp + len));
			// Skip subsequent text and up to the next % sign and tack the
			// additional text onto fmt: eg. if fmt is "%x is a HEX number",
			// we lose the " is a HEX number" part of fmt.
			let p3 = p2;
			while (p3 < fu.fmt.length && ch(fu.fmt, p3) !== 37) p3++;
			if (p2 > p3) p2 = p3;
			if (p3 - p2 !== 0) {
				pr.fmt = pr.fmt.padEnd(len, '\0') + fu.fmt.slice(p2, p3);
				p2 = p3;
			}
			pr.cchar = len - 1;
			fmtp = p2;

			// only one conversion character if byte count
			if (!(pr.flags & F_ADDRESS) && fu.bcnt && nconv++) {
				bb_simple_error_msg_and_die('byte count with multiple conversion characters');
			}
		}
		// if format unit byte count not specified, figure it out so can adjust rep count later
		if (fu.bcnt === 0) for (let pr = fu.nextpr; pr; pr = pr.nextpr) fu.bcnt += pr.bcnt;
	}
	// if the format string interprets any data at all, and it's not the
	// same as the blocksize, and its last format unit interprets any data
	// at all, and has no iteration count, repeat it as necessary.
	// if rep count is greater than 1, no trailing whitespace gets output
	// from the last iteration of the format unit: 2/1 "%02x " prints
	// "XX XX", not "XX XX "
	for (let fu = fs.nextfu; fu; fu = fu.nextfu) {
		if (!fu.nextfu && fs.bcnt < dumper.blocksize && !(fu.flags & F_SETREP) && fu.bcnt) {
			fu.reps += Math.trunc((dumper.blocksize - fs.bcnt) / fu.bcnt);
		}
		if (fu.reps > 1 && fu.nextpr) {
			let pr = fu.nextpr;
			while (pr.nextpr) pr = pr.nextpr;
			let p2 = -1;
			for (let p1 = 0; p1 < pr.fmt.length && ch(pr.fmt, p1); ++p1) p2 = isspace(ch(pr.fmt, p1)) ? p1 : -1;
			pr.nospace = p2;
		}
	}
}

function do_skip(dumper: priv_dumper_t, fname: string): void {
	const sbuf = fstat(0);
	if (!sbuf) bb_simple_perror_msg_and_die(fname);
	if ((sbuf.mode & S_IFMT) === S_IFREG && dumper.dump_skip >= BigInt(sbuf.size)) {
		// If st_size is valid and pub.dump_skip >= st_size
		dumper.dump_skip -= BigInt(sbuf.size);
		dumper.address += BigInt(sbuf.size);
		return;
	}
	if (fseeko(stdin, Number(dumper.dump_skip), SEEK_SET)) bb_simple_perror_msg_and_die(fname);
	dumper.address += dumper.dump_skip;
	dumper.savaddress = dumper.address;
	dumper.dump_skip = 0n;
}

function next(dumper: priv_dumper_t): number {
	for (;;) {
		const fname = dumper.argi < dumper.argv.length ? dumper.argv[dumper.argi] : null;
		if (fname != null) {
			dumper.argi++;
			if (fname !== '-') {
				if (!freopen(fname, 'r', stdin)) {
					bb_simple_perror_msg(fname);
					dumper.exitval = 1;
					dumper.next__done = 1;
					continue;
				}
			}
		} else {
			if (dumper.next__done) return 0; // no next file
		}
		dumper.next__done = 1;
		if (dumper.dump_skip) do_skip(dumper, fname != null ? fname : 'stdin');
		if (dumper.dump_skip === 0n) return 1;
	}
}

const same = (a: Uint8Array, b: Uint8Array, n: number): boolean => {
	for (let i = 0; i < n; i++) if (a[i] !== b[i]) return false;
	return true;
};

function get(dumper: priv_dumper_t): Uint8Array | null {
	const blocksize = dumper.blocksize;
	if (!dumper.get__curp) {
		dumper.address = 0n;
		dumper.get__curp = new Uint8Array(blocksize);
		dumper.get__savp = new Uint8Array(blocksize);
	} else {
		const tmp = dumper.get__curp;
		dumper.get__curp = dumper.get__savp;
		dumper.get__savp = tmp;
		dumper.savaddress += BigInt(blocksize);
		dumper.address = dumper.savaddress;
	}
	const curp = dumper.get__curp!, savp = dumper.get__savp!;
	let need = blocksize;
	let nread = 0;
	for (;;) {
		// if read the right number of bytes, or at EOF for one file, and
		// no other files are available, zero-pad the rest of the block and
		// set the end flag.
		if (!dumper.dump_length || (dumper.get__ateof && !next(dumper))) {
			if (need === blocksize) return null;
			if (dumper.dump_vflag !== ALL && dumper.dump_vflag !== FIRST && same(curp, savp, nread)) {
				if (dumper.dump_vflag !== DUP) puts('*');
			}
			curp.fill(0, nread, nread + need);
			dumper.eaddress = dumper.address + BigInt(nread);
			return curp;
		}
		const n = fread(curp.subarray(nread), 1, dumper.dump_length === -1 ? need : Math.min(dumper.dump_length, need), stdin);
		if (n === 0) {
			if (ferror(stdin)) bb_simple_perror_msg(dumper.argv[dumper.argi - 1]);
			dumper.get__ateof = 1;
			continue;
		}
		dumper.get__ateof = 0;
		if (dumper.dump_length !== -1) dumper.dump_length -= n;
		need -= n;
		if (need === 0) {
			if (dumper.dump_vflag === ALL || dumper.dump_vflag === FIRST || !same(curp, savp, blocksize)) {
				if (dumper.dump_vflag === DUP || dumper.dump_vflag === FIRST) dumper.dump_vflag = WAIT;
				return curp;
			}
			if (dumper.dump_vflag === WAIT) puts('*');
			dumper.dump_vflag = DUP;
			dumper.savaddress += BigInt(blocksize);
			dumper.address = dumper.savaddress;
			need = blocksize;
			nread = 0;
		} else {
			nread += n;
		}
	}
}

function bpad(pr: PR): void {
	// remove all conversion flags; '-' is the only one valid with %s, and it's not useful here
	pr.flags = F_BPAD;
	pr.fmt = setc(pr.fmt, pr.cchar, 's');
	let p1 = 0;
	while (ch(pr.fmt, p1) !== 37) ++p1;
	const p2 = ++p1;
	for (; ch(pr.fmt, p1) && ' -0+#'.includes(String.fromCharCode(ch(pr.fmt, p1))); ++p1) {
		if (pr.nospace >= 0) pr.nospace--;
	}
	// the C copies the tail down over the flags, NUL included, so the old
	// last bytes stay past the new NUL
	pr.fmt = pr.fmt.slice(0, p2) + cstr(pr.fmt, p1) + '\0' + pr.fmt.slice(p2 + cstr(pr.fmt, p1).length + 1);
}

const conv_str = '\0\\0\0' + '\x07\\a\0' + '\b\\b\0' + '\f\\f\0' + '\n\\n\0' + '\r\\r\0' + '\t\\t\0' + '\v\\v\0';

// printf of the format up to its NUL (a nospace or bpad NUL ends it)
const pf = (fmt: string, ...a: Arg[]): number => printf(cstr(fmt), ...a);

// printf (FMT, V) of a floating point PR. musl prints a NaN with its sign
// bit set as "-nan", but a JS number does not carry that bit to
// printf.ts (its signbit () is y < 0), so such a NaN is printed as -inf
// with the same width and flags (musl pads both alike) and the letters
// swapped. The text around the conversion has no '%' (rewrite () ends a
// print unit at the next one), so it is written as is.
function pfDbl(pr: PR, fmt: string, v: number, neg: boolean): void {
	if (v === v || !neg) {
		pf(fmt, v);
		return;
	}
	fmt = cstr(fmt);
	const pct = fmt.lastIndexOf('%', pr.cchar);
	const conv = sprintf(fmt.slice(pct, pr.cchar + 1), -Infinity).replace('inf', 'nan').replace('INF', 'NAN');
	fputs_stdout(fmt.slice(0, pct) + conv + fmt.slice(pr.cchar + 1));
}

function conv_c(pr: PR, c: number): void {
	let str = 0;
	do {
		if (c === conv_str.charCodeAt(str)) {
			++str;
			// map e.g. '\n' to "\\n"
			pr.fmt = setc(pr.fmt, pr.cchar, 's');
			pf(pr.fmt, cstr(conv_str, str));
			return;
		}
		str += 4;
	} while (conv_str.charCodeAt(str));

	if (isprint_asciionly(c)) {
		pr.fmt = setc(pr.fmt, pr.cchar, 'c');
		pf(pr.fmt, c);
	} else {
		const buf = c.toString(8).padStart(3, '0');
		pr.fmt = setc(pr.fmt, pr.cchar, 's');
		pf(pr.fmt, buf);
	}
}

const conv_u_list = 'nul\0soh\0stx\0etx\0eot\0enq\0ack\0bel\0' + 'bs\0_ht\0_lf\0_vt\0_ff\0_cr\0_so\0_si\0_' +
	'dle\0dc1\0dc2\0dc3\0dc4\0nak\0syn\0etb\0' + 'can\0em\0_sub\0esc\0fs\0_gs\0_rs\0_us';

function conv_u(pr: PR, c: number): void {
	// NB: bug: od uses %_u to implement -a, but it should use "nl", not "lf", for char #10.
	if (c <= 0x1f) {
		pr.fmt = setc(pr.fmt, pr.cchar, 's');
		pf(pr.fmt, cstr(conv_u_list, 4 * c));
	} else if (c === 0x7f) {
		pr.fmt = setc(pr.fmt, pr.cchar, 's');
		pf(pr.fmt, 'del');
	} else if (c < 0x7f) { // isprint()
		pr.fmt = setc(pr.fmt, pr.cchar, 'c');
		pf(pr.fmt, c);
	} else {
		pr.fmt = setc(pr.fmt, pr.cchar, 'x');
		pf(pr.fmt, c);
	}
}

function display(dumper: priv_dumper_t): void {
	let blk: Uint8Array | null;
	endfu: {
		while ((blk = get(dumper)) != null) {
			const bp = blk;
			let at = 0;
			const saveaddress = dumper.address;
			for (let fs = dumper.fshead; fs; fs = fs.nextfs, at = 0, dumper.address = saveaddress) {
				for (let fu = fs.nextfu; fu; fu = fu.nextfu) {
					if (fu.flags & F_IGNORE) break;
					for (let cnt = fu.reps; cnt; --cnt) {
						for (let pr = fu.nextpr; pr; dumper.address += BigInt(pr.bcnt), at += pr.bcnt, pr = pr.nextpr) {
							if (dumper.eaddress && dumper.address >= dumper.eaddress) {
								if (dumper.od_eofstring != null) {
									// od support: requested to not pad incomplete blocks
									// ... but do print final offset
									fputs_stdout(dumper.od_eofstring);
									break endfu;
								}
								if (!(pr.flags & (F_TEXT | F_BPAD))) bpad(pr);
							}
							// the last repetition drops the trailing blank (nospace)
							let fmt = pr.fmt;
							if (cnt === 1 && pr.nospace >= 0) fmt = fmt.slice(0, pr.nospace);
							const byte = (i: number): number => (at + i < bp.length ? bp[at + i] : 0);
							switch (pr.flags) {
								case F_ADDRESS:
									pf(fmt, dumper.address);
									break;
								case F_BPAD:
									pf(fmt, '');
									break;
								case F_C:
									conv_c(pr, byte(0));
									break;
								case F_CHAR:
									pf(fmt, byte(0));
									break;
								case F_DBL: {
									const dv = new DataView(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7].map(byte)).buffer);
									switch (pr.bcnt) {
										case 4:
											pfDbl(pr, fmt, dv.getFloat32(0, true), (byte(3) & 0x80) !== 0);
											break;
										case 8:
											pfDbl(pr, fmt, dv.getFloat64(0, true), (byte(7) & 0x80) !== 0);
											break;
									}
									break;
								}
								case F_INT: {
									const dv = new DataView(new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7].map(byte)).buffer);
									let value = dv.getInt8(0);
									switch (pr.bcnt) {
										case 1:
											break;
										case 2:
											value = dv.getInt16(0, true);
											break;
										case 4:
											value = dv.getInt32(0, true);
											break;
										case 8:
											// A hack. Users _must_ use %llX formats to not truncate high bits
											pf(fmt, dv.getBigInt64(0, true));
											continue;
									}
									pf(fmt, value);
									break;
								}
								case F_P:
									pf(fmt, isprint_asciionly(byte(0)) ? byte(0) : 46);
									break;
								case F_STR: {
									let s = '';
									for (let i = at; i < bp.length && bp[i]; i++) s += String.fromCharCode(bp[i]);
									pf(fmt, s);
									break;
								}
								case F_TEXT:
									fputs_stdout(cstr(fmt));
									break;
								case F_U:
									conv_u(pr, byte(0));
									break;
								case F_UINT: {
									const dv = new DataView(new Uint8Array([0, 1, 2, 3].map(byte)).buffer);
									let value = byte(0);
									switch (pr.bcnt) {
										case 1:
											break;
										case 2:
											value = dv.getUint16(0, true);
											break;
										case 4:
											value = dv.getUint32(0, true);
											break;
										// case 8: no users yet
									}
									pf(fmt, value);
									break;
								}
							}
						}
					}
				}
			}
		}
	}
	if (dumper.endfu) {
		// if eaddress not set, error or file size was multiple of
		// blocksize, and no partial block ever found.
		if (!dumper.eaddress) {
			if (!dumper.address) return;
			dumper.eaddress = dumper.address;
		}
		for (let pr = dumper.endfu.nextpr; pr; pr = pr.nextpr) {
			switch (pr.flags) {
				case F_ADDRESS:
					pf(pr.fmt, dumper.eaddress);
					break;
				case F_TEXT:
					fputs_stdout(cstr(pr.fmt));
					break;
			}
		}
	}
}

export function bb_dump_dump(pub_dumper: dumper_t, argv: string[], argi: number): number {
	const dumper = pub_dumper as priv_dumper_t;
	// figure out the data block size
	let blocksize = 0;
	for (let tfs = dumper.fshead; tfs; tfs = tfs.nextfs) {
		tfs.bcnt = bb_dump_size(tfs);
		if (blocksize < tfs.bcnt) blocksize = tfs.bcnt;
	}
	dumper.blocksize = blocksize;

	// rewrite the rules, do syntax checking
	for (let tfs = dumper.fshead; tfs; tfs = tfs.nextfs) rewrite(dumper, tfs);

	dumper.argv = argv;
	dumper.argi = argi;
	display(dumper);

	return dumper.exitval;
}

export function bb_dump_add(dumper: dumper_t, fmt: string): void {
	// start new linked list of format units
	const tfs: FS = { nextfs: null, nextfu: null, bcnt: 0 };
	if (!dumper.fshead) {
		dumper.fshead = tfs;
	} else {
		let fslast = dumper.fshead;
		while (fslast.nextfs) fslast = fslast.nextfs;
		fslast.nextfs = tfs;
	}
	let last: FU | null = null;

	// take the format string and break it up into format units
	let p = 0;
	for (;;) {
		p = skip_whitespace(fmt, p);
		if (!ch(fmt, p)) break;

		// allocate a new format unit and link it in
		const tfu: FU = { nextfu: null, nextpr: null, flags: 0, reps: 1, bcnt: 0, fmt: '' };
		if (last) last.nextfu = tfu;
		else tfs.nextfu = tfu;
		last = tfu;

		// if leading digit, repetition count
		if (isdigit(ch(fmt, p))) {
			const savep = p;
			while (isdigit(ch(fmt, p))) ++p;
			if (!isspace(ch(fmt, p)) && ch(fmt, p) !== 47) bb_error_msg_and_die('bad format {%s}', fmt);
			// may overwrite either white space or slash
			tfu.reps = atoi(fmt.slice(savep));
			tfu.flags = F_SETREP;
			// skip trailing white space
			p = skip_whitespace(fmt, ++p);
		}

		// skip slash and trailing white space
		if (ch(fmt, p) === 47) p = skip_whitespace(fmt, p + 1);

		// byte count
		if (isdigit(ch(fmt, p))) {
			const savep = p;
			while (isdigit(ch(fmt, ++p))) continue;
			if (!isspace(ch(fmt, p))) bb_error_msg_and_die('bad format {%s}', fmt);
			tfu.bcnt = atoi(fmt.slice(savep));
			// skip trailing white space
			p = skip_whitespace(fmt, p + 1);
		}

		// format
		if (ch(fmt, p) !== 34) bb_error_msg_and_die('bad format {%s}', fmt);
		const savep = ++p;
		while (ch(fmt, p) !== 34) {
			if (ch(fmt, p++) === 0) bb_error_msg_and_die('bad format {%s}', fmt);
		}
		// alphabetic escape sequences have to be done in place; unknown
		// mappings are not changed: "\z" -> '\\' 'z'; trailing backslash,
		// if any, is preserved
		tfu.fmt = cstr(strcpy_and_process_escape_sequences(fmt.slice(savep, p)));
		p++;
	}
}
