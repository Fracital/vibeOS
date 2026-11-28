// BusyBox 1.37.0, coreutils/stty.c (GPL-2.0-or-later).
// Copyright (C) 1990-1999 Free Software Foundation, Inc. (David MacKenzie);
// Special for busybox ported by Vladimir Oleynik <dzo@simtreas.ru> 2001.
// The #if tables are resolved with musl's termios constants (busybox.wasm's
// libc): IXANY, TABDLY, XCASE/IUCLC/OLCUC, CMSPAR, CRTSCTS, the delay
// masks, IEXTEN, ECHOPRT, ECHOCTL, ECHOKE and EXTPROC exist; OXTABS does
// not; of the control characters VEOL2, VSWTCH (= VSWTC), VREPRINT,
// VWERASE, VLNEXT and VFLUSHO (= VDISCARD) exist, VDSUSP and VSTATUS do
// not. Emscripten does not define __linux__, so the line discipline
// (c_line, "line N") is not handled. VSWTCH != VSUSP and VEOF != VMIN, so those special cases are out.
// Ported in order: get_ptr_to_tcflag, the mode and control tables,
// set_speed_or_die, perror_on_device_and_die, perror_on_device, wrapf,
// newline, set_window_size, display_window_size, find_mode, find_control,
// find_param, recover_mode, display_recoverable, display_speed,
// do_display, sane_mode, set_mode, set_control_char_or_die, stty_main.

import { Termios } from '../runtime/termios.ts';
import * as T from '../runtime/termios.ts';
import * as L from '../runtime/libc.ts';
import * as S from '../runtime/syscalls.ts';
import { vsnprintf, printf, type Arg } from '../runtime/printf.ts';
import { sscanf } from '../runtime/scanf.ts';
import { index_in_strings, nth_string } from '../libbb/compare_string_array.ts';
import { bb_perror_msg_and_die, bb_perror_msg } from '../libbb/perror_msg.ts';
import { bb_error_msg_and_die, bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { xatou, xatoul_range_sfx, xatoul_sfx, type SuffixMult } from '../libbb/xatonum.ts';
import { tty_value_to_baud, tty_baud_to_value } from '../libbb/speed_table.ts';
import { visible } from '../libbb/printable.ts';
import { get_terminal_width_height, get_terminal_width, ndelay_off } from '../libbb/xfuncs.ts';
import { xmove_fd, xopen_nonblocking, bb_putchar, fputs_stdout } from '../libbb/xfuncs_printf.ts';
import { bb_msg_standard_input, bb_msg_requires_arg } from '../libbb/messages.ts';

const _POSIX_VDISABLE = 0;
const Control = (c: string): number => c.charCodeAt(0) & 0x1f;
const CINTR = Control('c'), CQUIT = 28, CERASE = 127, CKILL = Control('u'), CEOF = Control('d'), CEOL = _POSIX_VDISABLE,
	CSTART = Control('q'), CSTOP = Control('s'), CSUSP = Control('z'), CEOL2 = _POSIX_VDISABLE, CSWTCH = _POSIX_VDISABLE,
	CRPRNT = Control('r'), CWERASE = Control('w'), CLNEXT = Control('v'), CFLUSHO = Control('o');
const VSWTCH = T.VSWTC, VFLUSHO = T.VDISCARD;

const input_speed = 0, output_speed = 1, both_speeds = 2;
const control = 0, input = 1, output = 2, local = 3, combination = 4;

// the flag word of TYPE: an accessor pair, or null for combinations
function get_ptr_to_tcflag(type: number, mode: Termios): { get: () => number; set: (v: number) => void } | null {
	switch (type) {
		case control: return { get: () => mode.c_cflag, set: (v) => { mode.c_cflag = v; } };
		case input: return { get: () => mode.c_iflag, set: (v) => { mode.c_iflag = v; } };
		case output: return { get: () => mode.c_oflag, set: (v) => { mode.c_oflag = v; } };
		case local: return { get: () => mode.c_lflag, set: (v) => { mode.c_lflag = v; } };
		default: return null;
	}
}

const SANE_SET = 1, SANE_UNSET = 2, REV = 4, OMIT = 8;

interface ModeInfo {
	type: number;
	flags: number;
	mask: number;
	bits: number;
}

const MI: [string, number, number, number, number][] = [
	['evenp', combination, REV | OMIT, 0, 0],
	['parity', combination, REV | OMIT, 0, 0],
	['oddp', combination, REV | OMIT, 0, 0],
	['nl', combination, REV | OMIT, 0, 0],
	['ek', combination, OMIT, 0, 0],
	['sane', combination, OMIT, 0, 0],
	['cooked', combination, REV | OMIT, 0, 0],
	['raw', combination, REV | OMIT, 0, 0],
	['pass8', combination, REV | OMIT, 0, 0],
	['litout', combination, REV | OMIT, 0, 0],
	['cbreak', combination, REV | OMIT, 0, 0],
	['crt', combination, OMIT, 0, 0],
	['dec', combination, OMIT, 0, 0],
	['decctlq', combination, REV | OMIT, 0, 0],
	['tabs', combination, REV | OMIT, 0, 0],
	['lcase', combination, REV | OMIT, 0, 0],
	['LCASE', combination, REV | OMIT, 0, 0],
	['parenb', control, REV, T.PARENB, 0],
	['parodd', control, REV, T.PARODD, 0],
	['cmspar', control, REV, T.CMSPAR, 0],
	['cs5', control, 0, T.CS5, T.CSIZE],
	['cs6', control, 0, T.CS6, T.CSIZE],
	['cs7', control, 0, T.CS7, T.CSIZE],
	['cs8', control, 0, T.CS8, T.CSIZE],
	['hupcl', control, REV, T.HUPCL, 0],
	['hup', control, REV | OMIT, T.HUPCL, 0],
	['cstopb', control, REV, T.CSTOPB, 0],
	['cread', control, SANE_SET | REV, T.CREAD, 0],
	['clocal', control, REV, T.CLOCAL, 0],
	['crtscts', control, REV, T.CRTSCTS, 0],
	['ignbrk', input, SANE_UNSET | REV, T.IGNBRK, 0],
	['brkint', input, SANE_SET | REV, T.BRKINT, 0],
	['ignpar', input, REV, T.IGNPAR, 0],
	['parmrk', input, REV, T.PARMRK, 0],
	['inpck', input, REV, T.INPCK, 0],
	['istrip', input, REV, T.ISTRIP, 0],
	['inlcr', input, SANE_UNSET | REV, T.INLCR, 0],
	['igncr', input, SANE_UNSET | REV, T.IGNCR, 0],
	['icrnl', input, SANE_SET | REV, T.ICRNL, 0],
	['ixon', input, REV, T.IXON, 0],
	['ixoff', input, SANE_UNSET | REV, T.IXOFF, 0],
	['tandem', input, OMIT | REV, T.IXOFF, 0],
	['iuclc', input, SANE_UNSET | REV, T.IUCLC, 0],
	['ixany', input, SANE_UNSET | REV, T.IXANY, 0],
	['imaxbel', input, SANE_SET | REV, T.IMAXBEL, 0],
	['iutf8', input, SANE_UNSET | REV, T.IUTF8, 0],
	['opost', output, SANE_SET | REV, T.OPOST, 0],
	['olcuc', output, SANE_UNSET | REV, T.OLCUC, 0],
	['ocrnl', output, SANE_UNSET | REV, T.OCRNL, 0],
	['onlcr', output, SANE_SET | REV, T.ONLCR, 0],
	['onocr', output, SANE_UNSET | REV, T.ONOCR, 0],
	['onlret', output, SANE_UNSET | REV, T.ONLRET, 0],
	['ofill', output, SANE_UNSET | REV, T.OFILL, 0],
	['ofdel', output, SANE_UNSET | REV, T.OFDEL, 0],
	['nl1', output, SANE_UNSET, T.NL1, T.NLDLY],
	['nl0', output, SANE_SET, T.NL0, T.NLDLY],
	['cr3', output, SANE_UNSET, T.CR3, T.CRDLY],
	['cr2', output, SANE_UNSET, T.CR2, T.CRDLY],
	['cr1', output, SANE_UNSET, T.CR1, T.CRDLY],
	['cr0', output, SANE_SET, T.CR0, T.CRDLY],
	['tab3', output, SANE_UNSET, T.TAB3, T.TABDLY],
	['tab2', output, SANE_UNSET, T.TAB2, T.TABDLY],
	['tab1', output, SANE_UNSET, T.TAB1, T.TABDLY],
	['tab0', output, SANE_SET, T.TAB0, T.TABDLY],
	['bs1', output, SANE_UNSET, T.BS1, T.BSDLY],
	['bs0', output, SANE_SET, T.BS0, T.BSDLY],
	['vt1', output, SANE_UNSET, T.VT1, T.VTDLY],
	['vt0', output, SANE_SET, T.VT0, T.VTDLY],
	['ff1', output, SANE_UNSET, T.FF1, T.FFDLY],
	['ff0', output, SANE_SET, T.FF0, T.FFDLY],
	['isig', local, SANE_SET | REV, T.ISIG, 0],
	['icanon', local, SANE_SET | REV, T.ICANON, 0],
	['iexten', local, SANE_SET | REV, T.IEXTEN, 0],
	['echo', local, SANE_SET | REV, T.ECHO, 0],
	['echoe', local, SANE_SET | REV, T.ECHOE, 0],
	['crterase', local, OMIT | REV, T.ECHOE, 0],
	['echok', local, SANE_SET | REV, T.ECHOK, 0],
	['echonl', local, SANE_UNSET | REV, T.ECHONL, 0],
	['noflsh', local, SANE_UNSET | REV, T.NOFLSH, 0],
	['xcase', local, SANE_UNSET | REV, T.XCASE, 0],
	['tostop', local, SANE_UNSET | REV, T.TOSTOP, 0],
	['echoprt', local, SANE_UNSET | REV, T.ECHOPRT, 0],
	['prterase', local, OMIT | REV, T.ECHOPRT, 0],
	['echoctl', local, SANE_SET | REV, T.ECHOCTL, 0],
	['ctlecho', local, OMIT | REV, T.ECHOCTL, 0],
	['echoke', local, SANE_SET | REV, T.ECHOKE, 0],
	['crtkill', local, OMIT | REV, T.ECHOKE, 0],
	['flusho', local, SANE_UNSET | REV, T.FLUSHO, 0],
	['extproc', local, SANE_UNSET | REV, T.EXTPROC, 0],
];

const IDX_evenp = 0, IDX_parity = 1, IDX_oddp = 2, IDX_nl = 3, IDX_ek = 4, IDX_sane = 5, IDX_cooked = 6, IDX_raw = 7,
	IDX_pass8 = 8, IDX_litout = 9, IDX_cbreak = 10, IDX_crt = 11, IDX_dec = 12, IDX_decctlq = 13, IDX_tabs = 14,
	IDX_lcase = 15, IDX_LCASE = 16;

const mode_name = MI.map((m) => m[0] + '\0').join('') + '\0';
// the C struct keeps mask in an uint16_t: every mask fits
const mode_info: ModeInfo[] = MI.map(([, type, flags, bits, mask]) => ({ type, flags, mask, bits }));
const NUM_mode_info = mode_info.length;

interface ControlInfo {
	saneval: number;
	offset: number;
}

const CI: [string, number, number][] = [
	['intr', CINTR, T.VINTR], ['quit', CQUIT, T.VQUIT], ['erase', CERASE, T.VERASE], ['kill', CKILL, T.VKILL],
	['eof', CEOF, T.VEOF], ['eol', CEOL, T.VEOL], ['eol2', CEOL2, T.VEOL2], ['swtch', CSWTCH, VSWTCH],
	['start', CSTART, T.VSTART], ['stop', CSTOP, T.VSTOP], ['susp', CSUSP, T.VSUSP], ['rprnt', CRPRNT, T.VREPRINT],
	['werase', CWERASE, T.VWERASE], ['lnext', CLNEXT, T.VLNEXT], ['flush', CFLUSHO, VFLUSHO],
	['min', 1, T.VMIN], ['time', 0, T.VTIME],
];
const CIDX_min = 15, CIDX_time = 16;
const control_name = CI.map((c) => c[0] + '\0').join('') + '\0';
const control_info: ControlInfo[] = CI.map(([, saneval, offset]) => ({ saneval, offset }));
const NUM_control_info = control_info.length;

const G = { device_name: bb_msg_standard_input, max_col: 80, current_col: 0 };

function set_speed_or_die(type: number, arg: string, mode: Termios): void {
	const baud = tty_value_to_baud(xatou(arg));
	if (type !== output_speed) T.cfsetispeed(mode, baud);
	if (type !== input_speed) T.cfsetospeed(mode, baud);
}

function perror_on_device_and_die(fmt: string): never {
	return bb_perror_msg_and_die(fmt, G.device_name);
}

function perror_on_device(fmt: string): void {
	bb_perror_msg(fmt, G.device_name);
}

function wrapf(message: string, ...args: Arg[]): void {
	const r = vsnprintf(128, message, args);
	const buflen = r.len >>> 0;
	const buf = r.s;
	if (!buflen || buflen >= 128) return;
	if (G.current_col > 0) {
		G.current_col++;
		if (buf[0] !== '\n') {
			if (G.current_col + buflen >= G.max_col) {
				G.current_col = 0;
				bb_putchar(10);
			} else {
				bb_putchar(32);
			}
		}
	}
	fputs_stdout(buf);
	G.current_col += buflen;
	if (buf[buflen - 1] === '\n') G.current_col = 0;
}

function newline(): void {
	if (G.current_col !== 0) wrapf('\n');
}

function set_window_size(rows: number, cols: number): void {
	const win = new Uint8Array(8);
	const dv = new DataView(win.buffer);
	bail: {
		if (L.ioctl(0, S.TIOCGWINSZ, win)) {
			if (L.errno() !== 28) break bail;
			win.fill(0);
		}
		if (rows >= 0) dv.setUint16(0, rows, true);
		if (cols >= 0) dv.setUint16(2, cols, true);
		if (L.ioctl(0, S.TIOCSWINSZ, win)) break bail;
		return;
	}
	perror_on_device('%s');
}

function display_window_size(fancy: number): void {
	let fmt_str = '%s\0%s: no size information for this device';
	const size = { width: 0, height: 0 };
	if (get_terminal_width_height(0, size)) {
		if (L.errno() !== 28 || ((fmt_str = fmt_str.slice(2)), !fancy)) perror_on_device(fmt_str);
	} else {
		wrapf(fancy ? 'rows %u; columns %u;' : '%u %u\n', size.height, size.width);
	}
}

const stty_suffixes: SuffixMult[] = [{ suffix: 'b', mult: 512 }, { suffix: 'k', mult: 1024 }, { suffix: 'B', mult: 1024 }];

function find_mode(name: string): number {
	return index_in_strings(mode_name, name);
}

function find_control(name: string): number {
	return index_in_strings(control_name, name);
}

const param_need_arg = 0x80, param_line = 1 | 0x80, param_rows = 2 | 0x80, param_cols = 3 | 0x80,
	param_columns = 4 | 0x80, param_size = 5, param_speed = 6, param_ispeed = 7 | 0x80, param_ospeed = 8 | 0x80;

function find_param(name: string): number {
	const params = 'line\0rows\0cols\0columns\0size\0speed\0ispeed\0ospeed\0\0';
	let i = index_in_strings(params, name) + 1;
	if (i === 0) return 0;
	if (i !== 5 && i !== 6) i |= 0x80;
	return i;
}

function recover_mode(arg: string, mode: Termios): number {
	let r = sscanf(arg, '%lx:%lx:%lx:%lx%n');
	if (r.matches !== 4) return 0;
	mode.c_iflag = r.out[0] as number;
	mode.c_oflag = r.out[1] as number;
	mode.c_cflag = r.out[2] as number;
	mode.c_lflag = r.out[3] as number;
	arg = arg.slice(r.out[4] as number);
	for (let i = 0; i < T.NCCS; ++i) {
		r = sscanf(arg, ':%x%n');
		if (r.matches !== 1) return 0;
		mode.setCc(i, (r.out[0] as number) & 0xff);
		arg = arg.slice(r.out[1] as number);
	}
	if (arg.length && arg[0] !== '\0') return 0;
	return 1;
}

function display_recoverable(mode: Termios, dummy: number): void {
	void dummy;
	printf('%lx:%lx:%lx:%lx', mode.c_iflag, mode.c_oflag, mode.c_cflag, mode.c_lflag);
	for (let i = 0; i < T.NCCS; ++i) printf(':%x', mode.cc(i));
	bb_putchar(10);
}

function display_speed(mode: Termios, fancy: number): void {
	let fmt_str = '%lu %lu\n\0ispeed %lu baud; ospeed %lu baud;';
	let ispeed = T.cfgetispeed(mode);
	const ospeed = T.cfgetospeed(mode);
	if (ispeed === 0 || ispeed === ospeed) {
		ispeed = ospeed;
		fmt_str = '%lu\n\0\0\0\0\0speed %lu baud;';
	}
	if (fancy) fmt_str = fmt_str.slice(9);
	wrapf(fmt_str, tty_baud_to_value(ispeed), tty_baud_to_value(ospeed));
}

function do_display(mode: Termios, all: number): void {
	let prev_type = control;
	display_speed(mode, 1);
	if (all) display_window_size(1);
	// Emscripten does not define __linux__: no 'line = N;'
	newline();
	for (let i = 0; i !== CIDX_min; ++i) {
		const ch = mode.cc(control_info[i].offset);
		const buf10 = ch === _POSIX_VDISABLE ? '<undef>' : visible(ch, 0);
		wrapf('%s = %s;', nth_string(control_name, i), buf10);
	}
	wrapf('min = %u; time = %u;', mode.cc(T.VMIN), mode.cc(T.VTIME));
	newline();
	for (let i = 0; i < NUM_mode_info; ++i) {
		if (mode_info[i].flags & OMIT) continue;
		if (mode_info[i].type !== prev_type) {
			newline();
			prev_type = mode_info[i].type;
		}
		const bitsp = get_ptr_to_tcflag(mode_info[i].type, mode)!;
		const mask = mode_info[i].mask ? mode_info[i].mask : mode_info[i].bits;
		if (((bitsp.get() & mask) >>> 0) === mode_info[i].bits >>> 0) {
			if (all || (mode_info[i].flags & SANE_UNSET)) wrapf('%s', nth_string(mode_name, i));
		} else {
			if ((all && mode_info[i].flags & REV) || (!all && (mode_info[i].flags & (SANE_SET | REV)) === (SANE_SET | REV)))
				wrapf('-%s', nth_string(mode_name, i));
		}
	}
	newline();
}

function sane_mode(mode: Termios): void {
	for (let i = 0; i < NUM_control_info; ++i) mode.setCc(control_info[i].offset, control_info[i].saneval);
	for (let i = 0; i < NUM_mode_info; ++i) {
		const bitsp = get_ptr_to_tcflag(mode_info[i].type, mode);
		if (!bitsp) continue;
		const val = bitsp.get() & ~mode_info[i].mask;
		if (mode_info[i].flags & SANE_SET) bitsp.set(val | mode_info[i].bits);
		else if (mode_info[i].flags & SANE_UNSET) bitsp.set(val & ~mode_info[i].bits);
	}
}

function set_mode(idx: number, reversed: number, mode: Termios): void {
	const info = mode_info[idx];
	const bitsp = get_ptr_to_tcflag(info.type, mode);
	if (bitsp) {
		const val = bitsp.get() & ~info.mask;
		if (reversed) bitsp.set(val & ~info.bits);
		else bitsp.set(val | info.bits);
		return;
	}
	if (idx === IDX_evenp || idx === IDX_parity) {
		if (reversed) mode.c_cflag = (mode.c_cflag & ~T.PARENB & ~T.CSIZE) | T.CS8;
		else mode.c_cflag = (mode.c_cflag & ~T.PARODD & ~T.CSIZE) | T.PARENB | T.CS7;
	} else if (idx === IDX_oddp) {
		if (reversed) mode.c_cflag = (mode.c_cflag & ~T.PARENB & ~T.CSIZE) | T.CS8;
		else mode.c_cflag = (mode.c_cflag & ~T.CSIZE) | T.CS7 | T.PARODD | T.PARENB;
	} else if (idx === IDX_nl) {
		if (reversed) {
			mode.c_iflag = (mode.c_iflag | T.ICRNL) & ~T.INLCR & ~T.IGNCR;
			mode.c_oflag = (mode.c_oflag | T.ONLCR) & ~T.OCRNL & ~T.ONLRET;
		} else {
			mode.c_iflag = mode.c_iflag & ~T.ICRNL;
			mode.c_oflag = mode.c_oflag & ~T.ONLCR;
		}
	} else if (idx === IDX_ek) {
		mode.setCc(T.VERASE, CERASE);
		mode.setCc(T.VKILL, CKILL);
	} else if (idx === IDX_sane) {
		sane_mode(mode);
	} else if (idx === IDX_cbreak) {
		if (reversed) mode.c_lflag |= T.ICANON;
		else mode.c_lflag &= ~T.ICANON;
	} else if (idx === IDX_pass8) {
		if (reversed) {
			mode.c_cflag = (mode.c_cflag & ~T.CSIZE) | T.CS7 | T.PARENB;
			mode.c_iflag |= T.ISTRIP;
		} else {
			mode.c_cflag = (mode.c_cflag & ~T.PARENB & ~T.CSIZE) | T.CS8;
			mode.c_iflag &= ~T.ISTRIP;
		}
	} else if (idx === IDX_litout) {
		if (reversed) {
			mode.c_cflag = (mode.c_cflag & ~T.CSIZE) | T.CS7 | T.PARENB;
			mode.c_iflag |= T.ISTRIP;
			mode.c_oflag |= T.OPOST;
		} else {
			mode.c_cflag = (mode.c_cflag & ~T.PARENB & ~T.CSIZE) | T.CS8;
			mode.c_iflag &= ~T.ISTRIP;
			mode.c_oflag &= ~T.OPOST;
		}
	} else if (idx === IDX_raw || idx === IDX_cooked) {
		if ((idx === IDX_raw && reversed) || (idx === IDX_cooked && !reversed)) {
			mode.c_iflag |= T.BRKINT | T.IGNPAR | T.ISTRIP | T.ICRNL | T.IXON;
			mode.c_oflag |= T.OPOST;
			mode.c_lflag |= T.ISIG | T.ICANON;
		} else {
			mode.c_iflag = 0;
			mode.c_oflag &= ~T.OPOST;
			mode.c_lflag &= ~(T.ISIG | T.ICANON | T.XCASE);
			mode.setCc(T.VMIN, 1);
			mode.setCc(T.VTIME, 0);
		}
	} else if (idx === IDX_decctlq) {
		if (reversed) mode.c_iflag |= T.IXANY;
		else mode.c_iflag &= ~T.IXANY;
	} else if (idx === IDX_tabs) {
		if (reversed) mode.c_oflag = (mode.c_oflag & ~T.TABDLY) | T.TAB3;
		else mode.c_oflag = (mode.c_oflag & ~T.TABDLY) | T.TAB0;
	} else if (idx === IDX_lcase || idx === IDX_LCASE) {
		if (reversed) {
			mode.c_lflag &= ~T.XCASE;
			mode.c_iflag &= ~T.IUCLC;
			mode.c_oflag &= ~T.OLCUC;
		} else {
			mode.c_lflag |= T.XCASE;
			mode.c_iflag |= T.IUCLC;
			mode.c_oflag |= T.OLCUC;
		}
	} else if (idx === IDX_crt) {
		mode.c_lflag |= T.ECHOE | T.ECHOCTL | T.ECHOKE;
	} else if (idx === IDX_dec) {
		mode.setCc(T.VINTR, 3);
		mode.setCc(T.VERASE, 127);
		mode.setCc(T.VKILL, 21);
		mode.c_lflag |= T.ECHOE | T.ECHOCTL | T.ECHOKE;
		mode.c_iflag &= ~T.IXANY;
	}
}

function set_control_char_or_die(idx: number, arg: string, mode: Termios): void {
	let value;
	const a0 = arg.length ? arg.charCodeAt(0) & 0xff : 0;
	const a1 = arg.length > 1 ? arg.charCodeAt(1) & 0xff : 0;
	if (idx === CIDX_min || idx === CIDX_time) value = xatoul_range_sfx(arg, 0, 0xff, stty_suffixes);
	else if (a0 === 0 || a1 === 0) value = a0;
	else if (arg === '^-' || arg === 'undef') value = _POSIX_VDISABLE;
	else if (a0 === 94) {
		value = a1 & 0x1f;
		if (a1 === 63) value = 127;
	} else value = xatoul_range_sfx(arg, 0, 0xff, stty_suffixes);
	mode.setCc(control_info[idx].offset, value & 0xff);
}

const STTY_require_set_attr = 1 << 0, STTY_speed_was_set = 1 << 1, STTY_verbose_output = 1 << 2,
	STTY_recoverable_output = 1 << 3, STTY_noargs = 1 << 4;

export function stty_main(argc: number, argv0: string[]): number {
	const argv: (string | null)[] = [...argv0, null];
	let mode = new Termios();
	let output_func: (m: Termios, all: number) => void = do_display;
	let file_name: string | null = null;
	let display_all = 0;
	let stty_state;
	let k;
	G.device_name = bb_msg_standard_input;
	G.max_col = 80;
	G.current_col = 0;
	stty_state = STTY_noargs;
	output_func = do_display;
	k = 0;
	while (argv[++k] != null) {
		const arg = argv[k]!;
		const argnext = argv[k + 1];
		if (arg[0] === '-') {
			const mp = find_mode(arg.slice(1));
			if (mp >= 0) {
				if (!(mode_info[mp].flags & REV)) bb_error_msg_and_die("invalid argument '%s'", arg);
				stty_state &= ~STTY_noargs;
				continue;
			}
			let i = 0;
			opts: while (i + 1 < arg.length && arg[++i] !== '\0') {
				switch (arg[i]) {
					case 'a':
						stty_state |= STTY_verbose_output;
						output_func = do_display;
						display_all = 1;
						break;
					case 'g':
						stty_state |= STTY_recoverable_output;
						output_func = display_recoverable;
						break;
					case 'F': {
						if (file_name != null) bb_simple_error_msg_and_die('only one device may be specified');
						file_name = arg.slice(i + 1);
						if (!file_name.length || file_name[0] === '\0') {
							let p = k + 1;
							file_name = argnext;
							if (file_name == null) bb_error_msg_and_die(bb_msg_requires_arg, '-F');
							while (argv[p] != null) {
								argv[p] = argv[p + 1];
								++p;
							}
						}
						break opts;
					}
					default:
						bb_error_msg_and_die("invalid argument '%s'", arg);
				}
			}
			continue;
		}
		const mp = find_mode(arg);
		if (mp >= 0) {
			stty_state &= ~STTY_noargs;
			continue;
		}
		const cp = find_control(arg);
		if (cp >= 0) {
			if (argnext == null) bb_error_msg_and_die(bb_msg_requires_arg, arg);
			set_control_char_or_die(cp, argnext, mode);
			stty_state &= ~STTY_noargs;
			++k;
			continue;
		}
		const param = find_param(arg);
		if (param & param_need_arg) {
			if (argnext == null) bb_error_msg_and_die(bb_msg_requires_arg, arg);
			++k;
		}
		switch (param) {
			// no __linux__: "line" has no case and fails as a number
			case param_rows:
			case param_cols:
			case param_columns:
				xatoul_range_sfx(argnext!, 1, 0x7fffffff, stty_suffixes);
				break;
			case param_size:
			case param_speed:
				break;
			case param_ispeed:
				set_speed_or_die(input_speed, argnext!, mode);
				break;
			case param_ospeed:
				set_speed_or_die(output_speed, argnext!, mode);
				break;
			default:
				if (recover_mode(arg, mode) === 1) break;
				if (tty_value_to_baud(xatou(arg)) !== 0xffffffff) break;
				bb_error_msg_and_die("invalid argument '%s'", arg);
		}
		stty_state &= ~STTY_noargs;
	}
	if ((stty_state & (STTY_verbose_output | STTY_recoverable_output)) === (STTY_verbose_output | STTY_recoverable_output))
		bb_simple_error_msg_and_die('-a and -g are mutually exclusive');
	if ((stty_state & (STTY_verbose_output | STTY_recoverable_output)) && !(stty_state & STTY_noargs))
		bb_simple_error_msg_and_die('modes may not be set when -a or -g is used');
	if (file_name != null) {
		G.device_name = file_name;
		xmove_fd(xopen_nonblocking(G.device_name), 0);
		ndelay_off(0);
	}
	mode = new Termios();
	if (L.tcgetattr(0, mode.b)) perror_on_device_and_die('%s');
	if (stty_state & (STTY_verbose_output | STTY_recoverable_output | STTY_noargs)) {
		G.max_col = get_terminal_width(1);
		output_func(mode, display_all);
		return 0;
	}
	k = 0;
	while (argv[++k] != null) {
		const arg = argv[k]!;
		const argnext = argv[k + 1];
		if (arg[0] === '-') {
			const mp = find_mode(arg.slice(1));
			if (mp >= 0) {
				set_mode(mp, 1, mode);
				stty_state |= STTY_require_set_attr;
			}
			continue;
		}
		const mp = find_mode(arg);
		if (mp >= 0) {
			set_mode(mp, 0, mode);
			stty_state |= STTY_require_set_attr;
			continue;
		}
		const cp = find_control(arg);
		if (cp >= 0) {
			++k;
			set_control_char_or_die(cp, argnext!, mode);
			stty_state |= STTY_require_set_attr;
			continue;
		}
		const param = find_param(arg);
		if (param & param_need_arg) ++k;
		switch (param) {
			case param_cols:
			case param_columns:
				set_window_size(-1, xatoul_sfx(argnext!, stty_suffixes));
				break;
			case param_size:
				display_window_size(0);
				break;
			case param_rows:
				set_window_size(xatoul_sfx(argnext!, stty_suffixes), -1);
				break;
			case param_speed:
				display_speed(mode, 0);
				break;
			case param_ispeed:
				set_speed_or_die(input_speed, argnext!, mode);
				stty_state |= STTY_require_set_attr | STTY_speed_was_set;
				break;
			case param_ospeed:
				set_speed_or_die(output_speed, argnext!, mode);
				stty_state |= STTY_require_set_attr | STTY_speed_was_set;
				break;
			default:
				if (recover_mode(arg, mode) === 1) stty_state |= STTY_require_set_attr;
				else {
					set_speed_or_die(both_speeds, arg, mode);
					stty_state |= STTY_require_set_attr | STTY_speed_was_set;
				}
		}
	}
	if (stty_state & STTY_require_set_attr) {
		if (L.tcsetattr(0, T.TCSADRAIN, mode.b)) perror_on_device_and_die('%s');
		const new_mode = new Termios();
		if (L.tcgetattr(0, new_mode.b)) perror_on_device_and_die('%s');
		for (let i = 0; i < 60; i++) {
			if (mode.b[i] !== new_mode.b[i]) perror_on_device_and_die('%s: cannot perform all requested operations');
		}
	}
	return 0;
}
