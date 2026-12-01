// BusyBox 1.37.0, editors/vi.c (GPL-2.0-or-later).
// Copyright (C) 2000, 2001 Sterling Huxley <sterling@europa.com>.
// The configuration of busybox.wasm: FEATURE_VI_MAX_LEN 4096, COLON,
// YANKMARK, SEARCH, USE_SIGNALS, DOT_CMD, READONLY, SETOPTS, SET,
// WIN_RESIZE, ASK_TERMINAL and UNDO on; 8BIT, COLON_EXPAND, REGEX_SEARCH,
// UNDO_QUEUE, VERBOSE_STATUS, CRASHME, ALLOW_EXEC and LOCALE_SUPPORT off.
// Only those code paths are translated, in upstream order.
// text[] is the byte array T and every char * into it is an index (text
// is 0, so the bias of a reallocation is 0); NULL pointers are null, or -1
// for edit_file__cur_line. chars are unsigned (-funsigned-char). musl as
// Emscripten builds it has no %m, so STRERROR_FMT messages print nothing,
// as in busybox.wasm. int_handler's siglongjmp is an exception that
// edit_file catches where upstream calls sigsetjmp.

import * as L from '../runtime/libc.ts';
import * as SIG from '../runtime/signal.ts';
import { O_RDONLY, O_WRONLY, O_CREAT, S_IFMT, S_IFREG, W_OK, POLLIN } from '../runtime/syscalls.ts';
import { Termios, VERASE } from '../runtime/termios.ts';
import { stdout, fwrite, puts } from '../runtime/stdio.ts';
import { vsnprintf, snprintf, sprintf, type Arg } from '../runtime/printf.ts';
import { strncmp, strcmp } from '../runtime/string.ts';
import { strOf } from '../runtime/cstr.ts';
import { EAGAIN } from '../runtime/errno.ts';
import { go } from '../runtime/getopt.ts';
import { getopt32 } from '../libbb/getopt32.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_simple_error_msg_and_die } from '../libbb/verror_msg.ts';
import { KEYCODE, safe_read_key, KEYCODE_CURSOR_POS, KEYCODE_BUFFER_SIZE } from '../libbb/read_key.ts';
import { safe_poll } from '../libbb/safe_poll.ts';
import { full_read } from '../libbb/read.ts';
import { full_write } from '../libbb/full_write.ts';
import { get_terminal_width_height, set_termios_to_raw, tcsetattr_stdin_TCSANOW, TERMIOS_RAW_CRNL } from '../libbb/xfuncs.ts';
import { fflush_all, bb_putchar, fputs_stdout } from '../libbb/xfuncs_printf.ts';
import { index_in_strings } from '../libbb/compare_string_array.ts';
import { skip_whitespace, skip_non_whitespace } from '../libbb/skip_whitespace.ts';
import { bb_strtou } from '../libbb/bb_strtonum.ts';
import { concat_path_file } from '../libbb/executable.ts';

// musl's <ctype.h> in the C locale, on unsigned chars and int keycodes
const isdigit = (c: number): boolean => (c - 48) >>> 0 < 10;
const isspace = (c: number): boolean => c === 32 || (c - 9) >>> 0 < 5;
const isblank = (c: number): boolean => c === 32 || c === 9;
const isalpha = (c: number): boolean => (((c >>> 0) | 32) - 97) >>> 0 < 26;
const isalnum = (c: number): boolean => isalpha(c) || isdigit(c);
const islower = (c: number): boolean => (c - 97) >>> 0 < 26;
const isupper = (c: number): boolean => (c - 65) >>> 0 < 26;
const ispunct = (c: number): boolean => (c - 0x21) >>> 0 < 0x5e && !isalnum(c);
const toupper = (c: number): number => (islower(c) ? c & 0x5f : c);
const tolower = (c: number): number => (isupper(c) ? c | 32 : c);
// FEATURE_VI_8BIT is off
const Isprint = (c: number): boolean => (c & 0xff) >= 32 && (c & 0xff) < 0x7f;

// byte I of a C string (0 past its end)
const at = (s: string, i: number): number => (i >= 0 && i < s.length ? s.charCodeAt(i) & 0xff : 0);
// a C string ends at its first NUL
const cstr = (s: string): string => {
	const n = s.indexOf('\0');
	return n < 0 ? s : s.slice(0, n);
};
// strchr (S, C) != NULL: C converts to char, and NUL finds the terminator
const cstrchr = (s: string, c: number): boolean => (c & 0xff) === 0 || s.indexOf(String.fromCharCode(c & 0xff)) >= 0;

// musl strncasecmp () on C strings
function strncasecmp(l: string, r: string, n: number): number {
	if (!n--) return 0;
	let i = 0;
	for (; at(l, i) && at(r, i) && n && (at(l, i) === at(r, i) || tolower(at(l, i)) === tolower(at(r, i))); i++, n--);
	return tolower(at(l, i)) - tolower(at(r, i));
}

const isbackspace = (c: number): boolean => c === term_orig.cc(VERASE) || c === 8 || c === 127;

const MAX_TABSTOP = 32, MAX_INPUT_LEN = 128, MAX_SCR_COLS = 4096, MAX_SCR_ROWS = 4096;

const ESC = '\x1b';
const ESC_BOLD_TEXT = ESC + '[7m';
const ESC_NORM_TEXT = ESC + '[m';
const ESC_BELL = '\x07';
const ESC_CLEAR2EOL = ESC + '[K';
const ESC_CLEAR2EOS = ESC + '[J';
const ESC_SET_CURSOR_POS = ESC + '[%u;%uH';
const ESC_SET_CURSOR_TOPLEFT = ESC + '[H';
// HAVE_PRINTF_PERCENTM
const STRERROR_FMT = '%m';

// cmds modifying text[]
const modifying_cmds = 'aAcCdDiIJoOpPrRsxX<>~';

const YANKONLY = 0, YANKDEL = 1, FORWARD = 1, BACK = -1, LIMITED = 0, FULL = 1, PARTIAL = 0, WHOLE = 1, MULTI = 2,
	S_BEFORE_WS = 1, S_TO_WS = 2, S_OVER_WS = 3, S_END_PUNCT = 4, S_END_ALNUM = 5, C_END = -1;

const VI_AUTOINDENT = 1 << 0, VI_EXPANDTAB = 1 << 1, VI_ERR_METHOD = 1 << 2, VI_IGNORECASE = 1 << 3,
	VI_SHOWMATCH = 1 << 4, VI_TABSTOP = 1 << 5;
const OPTS_STR = 'ai\0autoindent\0et\0expandtab\0fl\0flash\0ic\0ignorecase\0sm\0showmatch\0ts\0tabstop\0\0';

const Ureg = 27;
const STATUS_BUFFER_LEN = 200;

const UNDO_INS = 0, UNDO_DEL = 1, UNDO_INS_CHAIN = 2, UNDO_DEL_CHAIN = 3;
const NO_UNDO = 0, ALLOW_UNDO = 1, ALLOW_UNDO_CHAIN = 2;
// FEATURE_VI_UNDO_QUEUE is off
const ALLOW_UNDO_QUEUED = ALLOW_UNDO;

interface UndoObject {
	prev: UndoObject | null;
	start: number;
	length: number;
	u_type: number;
	undo_text: Uint8Array;
}

// struct globals
let T = new Uint8Array(0);
let text = 0, end = 0, dot = 0, text_size = 0;
let vi_setops = 0, readonly_mode = 0, editing = 0, cmd_mode = 0, modified_count = 0, last_modified_count = 0;
let cmdline_filecnt = 0, cmdcnt = 0, rstart = 0, rows = 0, columns = 0, get_rowcol_error = 0, crow = 0, ccol = 0;
let offset = 0, have_status_msg = 0, last_status_cksum = 0;
let current_filename: string | null = null;
let screenbegin = 0, screen = new Uint8Array(0), screensize = 0, tabstop = 0;
let last_search_char = 0, last_search_cmd = 0;
let adding2q = 0, lmc_len = 0, ioq = 0, dotcnt = 0;
let ioq_start: string | null = null;
let last_search_pattern = '';
let char_insert__indentcol = 0, newindent = 0, cmd_error = 0;
let edit_file__cur_line = -1, refresh__old_offset = 0, format_edit_status__tot = 0;
let YDreg = 0;
let reg: (string | null)[] = [];
let regtype: number[] = [];
let mark: (number | null)[] = [];
// INIT_G () fills these: an imported value read at module load can be
// uninitialized while read_key.ts and vi.ts load in a cycle (through
// safe_poll.ts and the applet table)
let term_orig: Termios;
let cindex = 0, keep_index = 0;
let initial_cmds: { v: string[] } = { v: [] };
let readbuffer = new Uint8Array(0);
let status_buffer = '';
let last_modifying_cmd = new Uint8Array(MAX_INPUT_LEN);
let get_input_line__buf = '';
let scr_out_buf = new Uint8Array(MAX_SCR_COLS + MAX_TABSTOP * 2);
let undo_stack_tail: UndoObject | null = null;

const autoindent = (): number => vi_setops & VI_AUTOINDENT;
const expandtab = (): number => vi_setops & VI_EXPANDTAB;
const err_method = (): number => vi_setops & VI_ERR_METHOD;
const ignorecase = (): number => vi_setops & VI_IGNORECASE;
const showmatch = (): number => vi_setops & VI_SHOWMATCH;

// *p of text[]: below text is the malloc chunk header (0 for a small
// block), past the allocation nothing
const ch = (p: number): number => (p >= 0 && p < T.length ? T[p] : 0);

// int_handler ()'s siglongjmp (restart, sig)
class Restart {
	sig: number;
	constructor(sig: number) {
		this.sig = sig;
	}
}

function INIT_G(): void {
	T = new Uint8Array(0);
	text = end = dot = text_size = 0;
	vi_setops = readonly_mode = editing = cmd_mode = modified_count = 0;
	cmdline_filecnt = cmdcnt = rstart = rows = columns = get_rowcol_error = crow = ccol = 0;
	offset = have_status_msg = last_status_cksum = 0;
	current_filename = null;
	screenbegin = 0;
	screen = new Uint8Array(0);
	screensize = 0;
	last_search_char = last_search_cmd = 0;
	adding2q = lmc_len = ioq = dotcnt = 0;
	ioq_start = null;
	char_insert__indentcol = cmd_error = 0;
	edit_file__cur_line = -1;
	refresh__old_offset = format_edit_status__tot = 0;
	YDreg = 0;
	reg = new Array(28).fill(null);
	regtype = new Array(28).fill(0);
	mark = new Array(28).fill(null);
	term_orig = new Termios();
	cindex = keep_index = 0;
	initial_cmds = { v: [] };
	readbuffer = new Uint8Array(KEYCODE_BUFFER_SIZE);
	status_buffer = '';
	last_modifying_cmd = new Uint8Array(MAX_INPUT_LEN);
	get_input_line__buf = '';
	scr_out_buf = new Uint8Array(MAX_SCR_COLS + MAX_TABSTOP * 2);
	undo_stack_tail = null;
	last_modified_count = -1;
	// "" but has space for 2 chars
	last_search_pattern = '';
	tabstop = 8;
	newindent = -1;
}

const lsp = (i: number): number => at(last_search_pattern, i);

function show_help(): void {
	puts('These features are available:'
		+ '\n\tPattern searches with / and ?'
		+ '\n\tLast command repeat with .'
		+ "\n\tLine marking with 'x"
		+ '\n\tNamed buffers with "x'
		+ '\n\tSome colon mode commands with :'
		+ '\n\tSettable options with ":set"'
		+ '\n\tSignal catching- ^C'
		+ '\n\tJob suspend and resume with ^Z'
		+ '\n\tAdapt to window re-sizes');
}

function write1(out: string): void {
	fputs_stdout(cstr(out));
}

function query_screen_dimensions(): number {
	const size = { width: columns, height: rows };
	const err = get_terminal_width_height(0, size);
	columns = size.width >>> 0;
	rows = size.height >>> 0;
	if (rows > MAX_SCR_ROWS) rows = MAX_SCR_ROWS;
	if (columns > MAX_SCR_COLS) columns = MAX_SCR_COLS;
	return err;
}

// sleep for 'h' 1/100 seconds, return 1/0 if stdin is (ready for read)/(not ready)
function mysleep(hund: number): number {
	if (hund !== 0) fflush_all();
	return safe_poll([{ fd: 0, events: POLLIN, revents: 0 }], hund * 10) > 0 ? 1 : 0;
}

function rawmode(): void {
	// no TERMIOS_CLEAR_ISIG: leave ISIG on - allow signals
	set_termios_to_raw(0, term_orig, TERMIOS_RAW_CRNL);
}

function cookmode(): void {
	fflush_all();
	tcsetattr_stdin_TCSANOW(term_orig);
}

function place_cursor(row: number, col: number): void {
	if (row < 0) row = 0;
	if (row >>> 0 >= rows) row = rows - 1;
	if (col < 0) col = 0;
	if (col >>> 0 >= columns) col = columns - 1;
	write1(sprintf(ESC_SET_CURSOR_POS, row + 1, col + 1));
}

function clear_to_eol(): void {
	write1(ESC_CLEAR2EOL);
}

function go_bottom_and_clear_to_eol(): void {
	place_cursor(rows - 1, 0);
	clear_to_eol();
}

function standout_start(): void {
	write1(ESC_BOLD_TEXT);
}

function standout_end(): void {
	write1(ESC_NORM_TEXT);
}

// memrchr (text[S..E-1], C) and memchr: the index or null
function memrchr(s: number, c: number, n: number): number | null {
	for (let i = s + n - 1; i >= s; i--) if (ch(i) === c) return i;
	return null;
}

function memchr(s: number, c: number, n: number): number | null {
	for (let i = s; i < s + n; i++) if (ch(i) === c) return i;
	return null;
}

function begin_line(p: number): number {
	if (p > text) {
		const q = memrchr(text, 10, p - text);
		if (q === null) return text;
		return q + 1;
	}
	return p;
}

function end_line(p: number): number {
	if (p < end - 1) {
		const q = memchr(p, 10, end - p - 1);
		if (q === null) return end - 1;
		return q;
	}
	return p;
}

function dollar_line(p: number): number {
	p = end_line(p);
	// try to stay off of the newline
	if (ch(p) === 10 && p - begin_line(p) > 0) p--;
	return p;
}

function prev_line(p: number): number {
	p = begin_line(p);
	if (p > text && ch(p - 1) === 10) p--;
	p = begin_line(p);
	return p;
}

function next_line(p: number): number {
	p = end_line(p);
	if (p < end - 1 && ch(p) === 10) p++;
	return p;
}

function end_screen(): number {
	let q = screenbegin;
	for (let cnt = 0; cnt < rows - 2; cnt++) q = next_line(q);
	q = end_line(q);
	return q;
}

function count_lines(start: number, stop: number): number {
	if (stop < start) {
		const q = start;
		start = stop;
		stop = q;
	}
	let cnt = 0;
	stop = end_line(stop);
	while (start <= stop && start <= end - 1) {
		start = end_line(start);
		if (ch(start) === 10) cnt++;
		start++;
	}
	return cnt;
}

function find_line(li: number): number {
	let q;
	for (q = text; li > 1; li--) q = next_line(q);
	return q;
}

function next_tabstop(col: number): number {
	return col + ((tabstop - 1) - (col % tabstop));
}

function prev_tabstop(col: number): number {
	return col - ((col % tabstop) || tabstop);
}

function next_column(c: number, co: number): number {
	if (c === 9) co = next_tabstop(co);
	else if (c < 32 || c === 0x7f) co++; // display as ^X, use 2 columns
	return co + 1;
}

function get_column(p: number): number {
	let co = 0;
	for (let r = begin_line(p); r < p; r++) co = next_column(ch(r), co);
	return co;
}

function screen_erase(): void {
	screen.fill(32, 0, screensize);
}

function new_screen(ro: number, co: number): void {
	screensize = ro * co + 8;
	screen = new Uint8Array(screensize);
	let s = 0;
	// initialize the new screen. assume this will be a empty file.
	screen_erase();
	// non-existent text[] lines start with a tilde (~)
	ro -= 2;
	while (--ro >= 0) {
		s += co;
		screen[s] = 126;
	}
}

// the cursor row and column of "d"
function sync_cursor(d: number, out: { row: number; col: number }): void {
	let cnt, ro, co;
	const beg_cur = begin_line(d);
	sc: {
		if (beg_cur < screenbegin) {
			// "d" is before top line on screen
			cnt = count_lines(beg_cur, screenbegin);
		} else {
			let end_scr = end_screen();
			if (beg_cur > end_scr) {
				// "d" is after bottom line on screen
				cnt = count_lines(end_scr, beg_cur);
				if (cnt > ((rows - 1) >>> 1)) break sc;
				for (ro = 0; ro < cnt - 1; ro++) {
					screenbegin = next_line(screenbegin);
					end_scr = next_line(end_scr);
					end_scr = end_line(end_scr);
				}
			}
			cnt = -1;
		}
		if (cnt < 0) break sc;
	}
	if (cnt >= 0) {
		// sc1:
		screenbegin = beg_cur;
		if (cnt > ((rows - 1) >>> 1)) {
			// we moved too many lines. put "dot" in middle of screen
			for (cnt = 0; cnt < ((rows - 1) >>> 1); cnt++) screenbegin = prev_line(screenbegin);
		}
	}
	// "d" is on screen- find out which row
	let tp = screenbegin;
	for (ro = 0; ro < rows - 1; ro++) {
		if (tp === beg_cur) break;
		tp = next_line(tp);
	}
	// find out what col "d" is on
	co = 0;
	do {
		if (ch(tp) === 10) break;
		co = next_column(ch(tp), co) - 1;
		// inserting text before a tab, don't include its position
		if (cmd_mode && tp === d - 1 && ch(d) === 9) {
			co++;
			break;
		}
	} while (tp++ < d && ++co);
	if (co < 0 + offset) offset = co;
	if (co >= columns + offset) offset = co - columns + 1;
	// a tab first on the line with "dot" on it: offset 0
	if (d === beg_cur && ch(d) === 9) offset = 0;
	co -= offset;
	out.row = ro;
	out.col = co;
}

// format a text[] line into scr_out_buf: the index of its first column
function format_line(src: number): number {
	let c, co;
	let ofs = offset;
	let dest = 0;
	const B = scr_out_buf;
	c = 126; // char in col 0 in non-existent lines is '~'
	co = 0;
	while (co < columns + tabstop) {
		// have we gone past the end?
		if (src < end) {
			c = ch(src++);
			if (c === 10) break;
			if ((c & 0x80) && !Isprint(c)) c = 46;
			if (c < 32 || c === 0x7f) {
				if (c === 9) {
					c = 32;
					while ((co % tabstop) !== (tabstop - 1)) B[dest + co++] = c;
				} else {
					B[dest + co++] = 94;
					if (c === 0x7f) c = 63;
					else c = (c + 64) & 0xff; // Ctrl-X -> 'X'
				}
			}
		}
		B[dest + co++] = c;
		// discard scrolled-off-to-the-left portion, in tabstop-sized pieces
		if (ofs >= tabstop && co >= tabstop) {
			B.copyWithin(dest, dest + tabstop, dest + tabstop + co);
			co -= tabstop;
			ofs -= tabstop;
		}
		if (src >= end) break;
	}
	// "short line, gigantic offset"
	if (co < ofs) ofs = co;
	// discard last scrolled off part
	co -= ofs;
	dest += ofs;
	// fill the rest with spaces
	if (co < columns) B.fill(32, dest + co, dest + columns);
	return dest;
}

// redraws the screen lines that differ from screen[]
function refresh(full_screen: number): void {
	if (!get_rowcol_error) {
		const c = columns, r = rows;
		query_screen_dimensions();
		full_screen |= ((c - columns) | (r - rows));
		// A size change without SIGWINCH (the ref-aefc3ef kernel sends none)
		// leaves screen[] at the old size, and upstream writes past the end of
		// that malloc block. Memory there reads as zeros here.
		if (screen.length < rows * columns + 8) {
			const grown = new Uint8Array(rows * columns + 8);
			grown.set(screen);
			screen = grown;
		}
	}
	const cur = { row: crow, col: ccol };
	sync_cursor(dot, cur);
	crow = cur.row;
	ccol = cur.col;
	let tp = screenbegin;
	for (let li = 0; li < rows - 1; li++) {
		let cs, ce;
		const out_buf = format_line(tp);
		// skip to the end of the current text[] line
		if (tp < end) {
			let t = memchr(tp, 10, end - tp);
			if (t === null) t = end - 1;
			tp = t + 1;
		}
		let changed = false;
		cs = 0;
		ce = columns - 1;
		const sp = li * columns;
		re0: {
			if (full_screen) {
				changed = true;
				break re0;
			}
			for (; cs <= ce; cs++) {
				if (scr_out_buf[out_buf + cs] !== screen[sp + cs]) {
					changed = true;
					break;
				}
			}
			for (; ce >= cs; ce--) {
				if (scr_out_buf[out_buf + ce] !== screen[sp + ce]) {
					changed = true;
					break;
				}
			}
			// if horz offset has changed, force a redraw
			if (offset !== refresh__old_offset) changed = true;
		}
		if (cs < 0) cs = 0;
		if (ce > columns - 1) ce = columns - 1;
		if (cs > ce) {
			cs = 0;
			ce = columns - 1;
		}
		if (changed) {
			// copy changed part of buffer to virtual screen
			screen.set(scr_out_buf.subarray(out_buf + cs, out_buf + ce + 1), sp + cs);
			place_cursor(li, cs);
			fwrite(screen.subarray(sp + cs, sp + ce + 1), ce - cs + 1, 1, stdout);
		}
	}
	place_cursor(crow, ccol);
	if (!keep_index) cindex = ccol + offset;
	refresh__old_offset = offset;
}

function redraw(full_screen: number): void {
	// cursor to top,left; clear to the end of screen
	write1(ESC_SET_CURSOR_TOPLEFT + ESC_CLEAR2EOS);
	screen_erase();
	last_status_cksum = 0;
	refresh(full_screen);
	show_status_line();
}

function flash(h: number): void {
	standout_start();
	redraw(1);
	mysleep(h);
	standout_end();
	redraw(1);
}

function indicate_error(): void {
	cmd_error = 1;
	if (!err_method()) write1(ESC_BELL);
	else flash(10);
}

// read (maybe cursor) key from stdin
function readit(): number {
	fflush_all();
	for (;;) {
		// TIMEOUT = -1 makes read_key wait even on nonblocking stdin
		const c = Number(BigInt.asIntN(32, safe_read_key(0, readbuffer, -1)));
		if (c === -1) {
			if (L.errno() === EAGAIN) continue;
			go_bottom_and_clear_to_eol();
			cookmode();
			bb_simple_error_msg_and_die("can't read user input");
		}
		return c;
	}
}

function get_one_char(): number {
	let c;
	if (!adding2q) {
		// we may be reading from a saved q (ioq_start, not ioq, says so)
		if (ioq_start !== null) {
			c = at(ioq_start, ioq++);
			if (c !== 0) return c;
			ioq_start = null;
		}
		return readit();
	}
	// we are adding STDIN chars to q
	c = readit();
	if (lmc_len >= MAX_INPUT_LEN - 2) {
		// last_modifying_cmd[] is too small, can't remember the cmd
		adding2q = 0;
		lmc_len = 0;
	} else {
		last_modifying_cmd[lmc_len++] = c & 0xff;
	}
	return c;
}

// get type of thing to operate on and adjust count
function get_motion_char(): number {
	let c, cnt;
	c = get_one_char();
	if (isdigit(c)) {
		if (c !== 48) {
			// get any non-zero motion count
			for (cnt = 0; isdigit(c); c = get_one_char()) cnt = (cnt * 10 + (c - 48)) | 0;
			cmdcnt = Math.imul(cmdcnt || 1, cnt);
		} else {
			// ensure standalone '0' works
			cmdcnt = 0;
		}
	}
	return c;
}

// get input line (uses "status line" area)
function get_input_line(prompt: string): string {
	let buf = prompt;
	last_status_cksum = 0;
	go_bottom_and_clear_to_eol();
	write1(buf); // the :, /, or ? prompt
	let i = buf.length;
	while (i < MAX_INPUT_LEN - 1) {
		const c = get_one_char();
		if (c === 10 || c === 13 || c === 27) break;
		if (isbackspace(c)) {
			// user wants to erase prev char
			buf = buf.slice(0, --i);
			go_bottom_and_clear_to_eol();
			if (i <= 0) break; // user backs up before b-o-l, exit
			write1(buf);
		} else if (c > 0 && c < 256) {
			buf = buf.slice(0, i) + String.fromCharCode(c);
			++i;
			bb_putchar(c);
		}
	}
	get_input_line__buf = buf;
	refresh(0);
	return buf;
}

function Hit_Return(): void {
	let c;
	standout_start();
	write1('[Hit return to continue]');
	standout_end();
	while ((c = get_one_char()) !== 10 && c !== 13) continue;
	redraw(1);
}

// show file status on status line
function format_edit_status(): number {
	const cmd_mode_indicator = '-IR-';
	let cur, percent;
	cur = count_lines(text, dot);
	// count_lines () is expensive: only after a change
	if (modified_count !== last_modified_count) {
		format_edit_status__tot = cur + count_lines(dot, end - 1) - 1;
		last_modified_count = modified_count;
	}
	if (format_edit_status__tot > 0) {
		percent = Math.trunc((100 * cur) / format_edit_status__tot);
	} else {
		cur = format_edit_status__tot = 0;
		percent = 100;
	}
	const trunc_at = columns < STATUS_BUFFER_LEN - 1 ? columns : STATUS_BUFFER_LEN - 1;
	const r = snprintf(trunc_at + 1, '%c %s%s%s %d/%d %d%%',
		cmd_mode_indicator.charCodeAt(cmd_mode & 3),
		current_filename !== null ? current_filename : 'No file',
		readonly_mode ? ' [Readonly]' : '',
		modified_count ? ' [Modified]' : '',
		cur, format_edit_status__tot, percent);
	status_buffer = r.s;
	const ret = r.len;
	if (ret >= 0 && ret < trunc_at) return ret;
	return trunc_at;
}

function bufsum(buf: string, count: number): number {
	let sum = 0;
	for (let i = 0; i < count; i++) sum += at(buf, i);
	return sum;
}

function show_status_line(): void {
	let cnt = 0, cksum = 0;
	// either we already have an error or status message, or we create one
	if (!have_status_msg) {
		cnt = format_edit_status();
		cksum = bufsum(status_buffer, cnt);
	}
	if (have_status_msg || (cnt > 0 && last_status_cksum !== cksum)) {
		last_status_cksum = cksum;
		go_bottom_and_clear_to_eol();
		write1(status_buffer);
		if (have_status_msg) {
			if (((cstr(status_buffer).length - (have_status_msg - 1)) >>> 0) > ((columns - 1) >>> 0)) {
				have_status_msg = 0;
				Hit_Return();
			}
			have_status_msg = 0;
		}
		place_cursor(crow, ccol);
	}
	fflush_all();
}

// format the status buffer, the bottom line of screen
function status_line(format: string, ...args: Arg[]): void {
	status_buffer = vsnprintf(STATUS_BUFFER_LEN, format, args).s;
	have_status_msg = 1;
}

function status_line_bold(format: string, ...args: Arg[]): void {
	// sizeof (ESC_BOLD_TEXT) is 5, sizeof (ESC_NORM_TEXT) 4
	status_buffer = ESC_BOLD_TEXT + vsnprintf(STATUS_BUFFER_LEN - 5 - 4, format, args).s + ESC_NORM_TEXT;
	have_status_msg = 1 + 4 + 3;
}

function status_line_bold_errno(fn: string | null): void {
	status_line_bold("'%s' " + STRERROR_FMT, fn);
}

// copy s to buf, convert unprintable
function print_literal(s: string): string {
	let d = '';
	s = cstr(s);
	if (!s.length) s = '(NULL)';
	for (let i = 0; i < s.length; i++) {
		let c = at(s, i);
		if ((c & 0x80) && !Isprint(c)) c = 63;
		if (c < 32 || c === 0x7f) {
			d += '^';
			c |= 64;
			if (c === 0x7f) c = 63;
		}
		d += String.fromCharCode(c);
		if (d.length > MAX_INPUT_LEN - 10) break; // paranoia
	}
	return d;
}

function not_implemented(s: string): void {
	status_line_bold("'%s' is not implemented", print_literal(s));
}

// xstrndup () of text[P..]: up to N bytes, stopping at a NUL
function xstrndup_text(p: number, n: number): string {
	let s = '';
	for (let i = 0; i < n; i++) {
		const c = ch(p + i);
		if (!c) break;
		s += String.fromCharCode(c);
	}
	return s;
}

// copy text into a register
function text_yank(p: number, q: number, dest: number, buftype: number): number {
	let cnt = q - p;
	if (cnt < 0) {
		p = q;
		cnt = -cnt;
	}
	reg[dest] = xstrndup_text(p, cnt + 1);
	regtype[dest] = buftype;
	return p;
}

function what_reg(): number {
	let c = 68; // default to D-reg
	if (YDreg <= 25) c = (97 + YDreg) & 0xff;
	if (YDreg === 26) c = 68;
	if (YDreg === 27) c = 85;
	return c;
}

function check_context(cmd: number): void {
	// certain movement commands update the context
	if (cstrchr(":%{}'GHLMz/?Nn", cmd)) {
		mark[27] = mark[26];
		mark[26] = dot;
	}
}

function swap_context(p: number): number {
	// only swap context if other context is valid
	const m = mark[27];
	if (m !== null && text <= m && m <= end - 1) {
		mark[27] = p;
		mark[26] = p = m;
	}
	return p;
}

// open a 'size' byte hole in text[] at "p": the bias of a reallocation
function text_hole_make(p: number, size: number): number {
	const bias = 0;
	if (size <= 0) return bias;
	end += size;
	if (end >= text + text_size) {
		text_size += end - (text + text_size) + 10240;
		const n = new Uint8Array(text_size);
		n.set(T.subarray(0, Math.min(T.length, text_size)));
		T = n;
	}
	T.copyWithin(p + size, p, end - size);
	T.fill(32, p, p + size); // clear new hole
	return bias;
}

// close a hole in text[] - delete "p" through "q", inclusive
function text_hole_delete(p: number, q: number, undo: number): number {
	let src, dest;
	src = q + 1;
	dest = p;
	if (q < p) {
		src = p + 1;
		dest = q;
	}
	const hole_size = q - p + 1;
	const cnt = end - src;
	switch (undo) {
		case NO_UNDO:
			break;
		case ALLOW_UNDO:
			undo_push(p, hole_size, UNDO_DEL);
			break;
		case ALLOW_UNDO_CHAIN:
			undo_push(p, hole_size, UNDO_DEL_CHAIN);
			break;
	}
	modified_count--;
	thd0: {
		if (src < text || src > end) break thd0;
		if (dest < text || dest >= end) break thd0;
		modified_count++;
		// src >= end: just delete the end of the buffer
		if (src < end) T.copyWithin(dest, src, src + cnt);
		end = end - hole_size;
		if (dest >= end) dest = end - 1;
		if (end <= text) dest = end = text;
	}
	return dest;
}

function flush_undo_data(): void {
	undo_stack_tail = null;
}

// add to the undo stack
function undo_push(src: number, length: number, u_type: number): void {
	let undo_text = new Uint8Array(0);
	if (u_type === UNDO_DEL || u_type === UNDO_DEL_CHAIN) {
		// a deletion that empties text[] keeps no newline: one comes back
		// when the buffer becomes empty
		if (text + length === end) length--;
		undo_text = new Uint8Array(Math.max(length, 0));
		for (let i = 0; i < length; i++) undo_text[i] = ch(src + i);
	}
	undo_stack_tail = { prev: undo_stack_tail, start: src - text, length, u_type, undo_text };
	modified_count++;
}

function undo_push_insert(p: number, len: number, undo: number): void {
	switch (undo) {
		case ALLOW_UNDO:
			undo_push(p, len, UNDO_INS);
			break;
		case ALLOW_UNDO_CHAIN:
			undo_push(p, len, UNDO_INS_CHAIN);
			break;
	}
}

// undo the last operation
function undo_pop(): void {
	const undo_entry = undo_stack_tail;
	if (!undo_entry) {
		status_line('Already at oldest change');
		return;
	}
	switch (undo_entry.u_type) {
		case UNDO_DEL:
		case UNDO_DEL_CHAIN: {
			// make hole and put in text that was deleted
			const u_start = text + undo_entry.start;
			text_hole_make(u_start, undo_entry.length);
			T.set(undo_entry.undo_text.subarray(0, Math.max(undo_entry.length, 0)), u_start);
			break;
		}
		case UNDO_INS:
		case UNDO_INS_CHAIN: {
			// delete what was inserted
			const u_start = undo_entry.start + text;
			const u_end = u_start - 1 + undo_entry.length;
			text_hole_delete(u_start, u_end, NO_UNDO);
			break;
		}
	}
	let repeat = 0;
	switch (undo_entry.u_type) {
		// the end of a chain: refresh the display
		case UNDO_DEL:
		case UNDO_INS:
			dot = text + undo_entry.start;
			refresh(0);
			break;
		case UNDO_DEL_CHAIN:
		case UNDO_INS_CHAIN:
			repeat = 1;
			break;
	}
	undo_stack_tail = undo_entry.prev;
	modified_count--;
	// follow the undo chain if one exists
	if (repeat) undo_pop();
}

function dot_left(): void {
	if (dot > text && ch(dot - 1) !== 10) dot--;
}

function dot_right(): void {
	if (dot < end - 1 && ch(dot) !== 10) dot++;
}

function dot_begin(): void {
	dot = begin_line(dot);
}

function dot_end(): void {
	dot = end_line(dot);
}

function move_to_col(p: number, l: number): number {
	p = begin_line(p);
	let co = 0;
	do {
		if (ch(p) === 10) break;
		co = next_column(ch(p), co);
	} while (co <= l && p++ < end);
	return p;
}

function dot_next(): void {
	dot = next_line(dot);
}

function dot_prev(): void {
	dot = prev_line(dot);
}

function dot_skip_over_ws(): void {
	while (isspace(ch(dot)) && ch(dot) !== 10 && dot < end - 1) dot++;
}

function dot_to_char(cmd: number): void {
	let q = dot;
	const dir = islower(cmd) ? FORWARD : BACK;
	if (last_search_char === 0) return;
	do {
		do {
			q += dir;
			if ((dir === FORWARD ? q > end - 1 : q < text) || ch(q) === 10) {
				indicate_error();
				return;
			}
		} while (ch(q) !== last_search_char);
	} while (--cmdcnt > 0);
	dot = q;
	// place cursor before/after char as required
	if (cmd === 116) dot_left();
	else if (cmd === 84) dot_right();
}

function dot_scroll(cnt: number, dir: number): void {
	for (; cnt > 0; cnt--) {
		if (dir < 0) screenbegin = prev_line(screenbegin); // ctrl-Y scroll up one line
		else screenbegin = next_line(screenbegin); // ctrl-E scroll down one line
	}
	// make sure "dot" stays on the screen so we dont scroll off
	if (dot < screenbegin) dot = screenbegin;
	const q = end_screen();
	if (dot > q) dot = begin_line(q);
	dot_skip_over_ws();
}

// make sure text[0] <= P < "end"
function bound_dot(p: number): number {
	if (p >= end && end > text) {
		p = end - 1;
		indicate_error();
	}
	if (p < text) {
		p = text;
		indicate_error();
	}
	return p;
}

function start_new_cmd_q(c: number): void {
	dotcnt = cmdcnt || 1;
	last_modifying_cmd[0] = c & 0xff;
	lmc_len = 1;
	adding2q = 1;
}

function end_cmd_q(): void {
	YDreg = 26; // go back to default Yank/Delete reg
	adding2q = 0;
}

// copy text into register, then delete text
function yank_delete(start: number, stop: number, buftype: number, yf: number, undo: number): number {
	let p;
	if (start > stop) {
		p = start;
		start = stop;
		stop = p;
	}
	if (buftype === PARTIAL && ch(start) === 10) return start;
	p = start;
	text_yank(start, stop, YDreg, buftype);
	if (yf === YANKDEL) p = text_hole_delete(start, stop, undo);
	return p;
}

function file_insert(fn: string | null, p: number, initial: number): number {
	let cnt = -1;
	if (p < text) p = text;
	if (p > end) p = end;
	// open (NULL) fails with EFAULT
	const fd = fn === null ? -1 : L.open(fn, O_RDONLY);
	if (fd < 0) {
		if (!initial) status_line_bold_errno(fn);
		return cnt;
	}
	const statbuf = L.fstat(fd);
	fi: {
		if (!statbuf) {
			status_line_bold_errno(fn);
			break fi;
		}
		if ((statbuf.mode & S_IFMT) !== S_IFREG) {
			status_line_bold("'%s' is not a regular file", fn);
			break fi;
		}
		const size = statbuf.size < 0x7fffffff ? statbuf.size : 0x7fffffff;
		p += text_hole_make(p, size);
		cnt = full_read(fd, T.subarray(p, p + size), size);
		if (cnt < 0) {
			status_line_bold_errno(fn);
			p = text_hole_delete(p, p + size - 1, NO_UNDO); // un-do buffer insert
		} else if (cnt < size) {
			// a partial read: shrink unused space
			p = text_hole_delete(p + cnt, p + size - 1, NO_UNDO);
			status_line_bold("can't read '%s'", fn);
		} else {
			undo_push_insert(p, size, ALLOW_UNDO);
		}
	}
	L.close(fd);
	// root always has access (), so the mode bits count too
	if (initial && (L.access(fn!, W_OK) < 0 || !((statbuf ? statbuf.mode : 0) & 0o222))) readonly_mode |= 0x01;
	return cnt;
}

// find matching char of pair () [] {}
function find_pair(p: number, c: number): number | null {
	const braces = '()[]{}';
	let dir = braces.indexOf(String.fromCharCode(c));
	if (dir < 0) dir = 6;
	dir ^= 1;
	const match = at(braces, dir);
	dir = ((dir & 1) << 1) - 1; // 1 for ([{, -1 for )]}
	let level = 1;
	for (;;) {
		p += dir;
		if (p < text || p >= end) return null;
		if (ch(p) === c) level++;
		if (ch(p) === match) {
			level--;
			if (level === 0) return p;
		}
	}
}

// show the matching char of a pair, () [] {}
function showmatching(p: number): void {
	const q = find_pair(p, ch(p));
	if (q === null) {
		indicate_error();
	} else {
		const save_dot = dot;
		dot = q;
		refresh(0);
		mysleep(40);
		dot = save_dot;
		refresh(0);
	}
}

// stupidly insert the char c at 'p'
function stupid_insert(p: number, c: number): number {
	const bias = text_hole_make(p, 1);
	p += bias;
	T[p] = c & 0xff;
	return bias;
}

// number of characters in indent, p must be at beginning of line
function indent_len(p: number): number {
	let r = p;
	while (r < end - 1 && isblank(ch(r))) r++;
	return r - p;
}

// insert the char c at 'p'
function char_insert(p: number, c: number, undo: number): number {
	let len, col, ntab, nspc;
	c &= 0xff;
	let bol = begin_line(p);
	if (c === 22) { // ctrl-V
		p += stupid_insert(p, 94); // use ^ to indicate literal next
		refresh(0);
		c = get_one_char();
		T[p] = c & 0xff;
		undo_push_insert(p, 1, undo);
		p++;
	} else if (c === 27) {
		cmd_mode = 0;
		cmdcnt = 0;
		end_cmd_q();
		last_status_cksum = 0;
		if (dot > text && ch(p - 1) !== 10) p--;
		if (autoindent()) {
			len = indent_len(bol);
			col = get_column(bol + len);
			if (len && col === char_insert__indentcol && ch(bol + len) === 10) {
				// remove autoindent from otherwise empty line
				text_hole_delete(bol, bol + len - 1, undo);
				p = bol;
			}
		}
	} else if (c === 4) { // ctrl-D reduces indentation
		let r = bol + indent_len(bol);
		const prev = prev_tabstop(get_column(r));
		while (r > bol && get_column(r) > prev) {
			if (p > bol) p--;
			r--;
			r = text_hole_delete(r, r, ALLOW_UNDO_QUEUED);
		}
		if (autoindent() && char_insert__indentcol && r === end_line(p)) {
			// record changed size of autoindent
			char_insert__indentcol = get_column(p);
			return p;
		}
	} else if (c === 9 && expandtab()) {
		col = get_column(p);
		col = next_tabstop(col) - col + 1;
		while (col--) {
			undo_push_insert(p, 1, undo);
			p += 1 + stupid_insert(p, 32);
		}
	} else if (isbackspace(c)) {
		if (cmd_mode === 2) {
			// backspace in Replace mode
			if (p > rstart) {
				p--;
				undo_pop();
			}
		} else if (p > text) {
			p--;
			p = text_hole_delete(p, p, ALLOW_UNDO_QUEUED);
		}
	} else {
		if (c === 13) c = 10; // translate \r to \n
		undo_push_insert(p, 1, undo);
		p += 1 + stupid_insert(p, c);
		if (showmatch() && cstrchr(')]}', c)) showmatching(p - 1);
		if (autoindent() && c === 10) {
			if (newindent < 0) {
				// use indent of previous line
				bol = prev_line(p);
				len = indent_len(bol);
				col = get_column(bol + len);
				if (len && col === char_insert__indentcol) {
					// move the indent of an otherwise empty line here
					T.copyWithin(bol + 1, bol, bol + len);
					T[bol] = 10;
					return p;
				}
			} else {
				// 'O'/'cc' add indent before the new NL, except 'cc' at EOF
				if (p !== end - 1) p--;
				col = newindent;
			}
			if (col) {
				// recorded only in insert/replace mode or for o, O and cc,
				// which switch to insert mode early
				char_insert__indentcol = cmd_mode !== 0 ? col : 0;
				if (expandtab()) {
					ntab = 0;
					nspc = col;
				} else {
					ntab = Math.trunc(col / tabstop);
					nspc = col % tabstop;
				}
				p += text_hole_make(p, ntab + nspc);
				undo_push_insert(p, ntab + nspc, undo);
				T.fill(9, p, p + ntab);
				p += ntab;
				T.fill(32, p, p + nspc);
				return p + nspc;
			}
		}
	}
	char_insert__indentcol = 0;
	return p;
}

function update_filename(fn: string | null): void {
	if (fn !== current_filename) current_filename = fn;
}

// read text from file or create an empty buf; updates current_filename
function init_text_buffer(fn: string | null): number {
	text_size = 10240;
	T = new Uint8Array(text_size);
	screenbegin = dot = end = text = 0;
	update_filename(fn);
	const rc = file_insert(fn, text, 1);
	if (rc <= 0 || ch(end - 1) !== 10) {
		// file doesn't exist or doesn't end in a newline
		char_insert(end, 10, NO_UNDO);
	}
	flush_undo_data();
	modified_count = 0;
	last_modified_count = -1;
	mark.fill(null);
	return rc;
}

// insert the C string at 'p'
function string_insert(p: number, s: string, undo: number): number {
	s = cstr(s);
	const i = s.length;
	undo_push_insert(p, i, undo);
	const bias = text_hole_make(p, i);
	p += bias;
	for (let k = 0; k < i; k++) T[p + k] = s.charCodeAt(k) & 0xff;
	return bias;
}

function file_write(fn: string | null, first: number, last: number): number {
	if (fn === null) {
		status_line_bold('No current filename');
		return -2;
	}
	// no O_TRUNC: ftruncate () after a successful write loses less on a crash
	const fd = L.open(fn, O_WRONLY | O_CREAT, 0o666);
	if (fd < 0) return -1;
	const cnt = last - first + 1;
	let charcnt = full_write(fd, T.subarray(first, first + Math.max(cnt, 0)), cnt);
	L.ftruncate(fd, charcnt);
	if (charcnt !== cnt) charcnt = 0;
	L.close(fd);
	return charcnt;
}

// strncmp () of text[S..] with the C string PAT
function text_cstr(s: number, len: number): string {
	let r = '';
	for (let i = 0; i < len; i++) r += String.fromCharCode(ch(s + i));
	return r;
}

function mycmp(s1: number, s2: string, len: number): number {
	const a = text_cstr(s1, len);
	if (ignorecase()) return strncasecmp(a, s2, len);
	return strncmp(a, s2, len);
}

function char_search(p: number, pat: string, dir_and_range: number): number | null {
	let start, stop;
	const len = cstr(pat).length;
	const range = dir_and_range & 1;
	if (dir_and_range > 0) { // FORWARD
		stop = end - 1;
		if (range === LIMITED) stop = next_line(p);
		for (start = p; start < stop; start++) if (mycmp(start, pat, len) === 0) return start;
	} else { // BACK
		stop = text;
		if (range === LIMITED) stop = prev_line(p);
		for (start = p - len; start >= stop; start--) if (mycmp(start, pat, len) === 0) return start;
	}
	return null;
}

// Evaluate colon address expression at S[P]: the index of the next
// character, or -1 (NULL) on error. A valid address sets R.valid.
function get_one_address(s: string, p: number, r: { result: number; valid: boolean }): number {
	let num, sign, addr, got_addr, q: number | null, c, dir;
	got_addr = false;
	addr = count_lines(text, dot); // default to current line
	sign = 0;
	for (;;) {
		if (isblank(at(s, p))) {
			if (got_addr) {
				addr += sign;
				sign = 0;
			}
			p++;
		} else if (!got_addr && at(s, p) === 46) { // the current line
			p++;
			got_addr = true;
		} else if (!got_addr && at(s, p) === 36) { // the last line in file
			p++;
			addr = count_lines(text, end - 1);
			got_addr = true;
		} else if (!got_addr && at(s, p) === 39) { // a mark
			p++;
			c = tolower(at(s, p));
			p++;
			q = null;
			if (c >= 97 && c <= 122) q = mark[c - 97];
			if (q === null) {
				status_line_bold('Mark not set');
				return -1;
			}
			addr = count_lines(text, q);
			got_addr = true;
		} else if (!got_addr && (at(s, p) === 47 || at(s, p) === 63)) { // a search pattern
			c = at(s, p);
			let qi = p + 1;
			while (at(s, qi) && at(s, qi) !== c) qi++;
			if (p + 1 !== qi) {
				// save copy of new pattern
				last_search_pattern = s.slice(p, qi);
			}
			p = qi;
			if (at(s, p) === c) p++;
			if (c === 47) {
				q = next_line(dot);
				dir = (FORWARD << 1) | FULL;
			} else {
				q = begin_line(dot);
				dir = (BACK << 1) | FULL;
			}
			q = char_search(q, last_search_pattern.slice(1), dir);
			if (q === null) {
				// no match, continue from other end of file
				q = char_search(dir > 0 ? text : end - 1, last_search_pattern.slice(1), dir);
				if (q === null) {
					status_line_bold('Pattern not found');
					return -1;
				}
			}
			addr = count_lines(text, q);
			got_addr = true;
		} else if (isdigit(at(s, p))) {
			num = 0;
			while (isdigit(at(s, p))) num = (num * 10 + at(s, p++) - 48) | 0;
			if (!got_addr) { // specific line number
				addr = num;
				got_addr = true;
			} else { // offset from current addr
				addr += sign >= 0 ? num : -num;
			}
			sign = 0;
		} else if (at(s, p) === 45 || at(s, p) === 43) {
			if (!got_addr) got_addr = true; // default address is dot
			else addr += sign;
			sign = at(s, p++) === 45 ? -1 : 1;
		} else {
			addr += sign; // consume unused trailing sign
			break;
		}
	}
	r.result = addr;
	r.valid = got_addr;
	return p;
}

const GET_ADDRESS = 0, GET_SEPARATOR = 1;

// Read line addresses for a colon command. The user can enter as many as
// they like but only the last two will be used.
function get_address(s: string, p: number, a: { b: number; e: number; got: number }): number {
	let state = GET_ADDRESS;
	const save_dot = dot;
	for (;;) {
		if (isblank(at(s, p))) {
			p++;
		} else if (state === GET_ADDRESS && at(s, p) === 37) { // alias for 1,$
			p++;
			a.b = 1;
			a.e = count_lines(text, end - 1);
			a.got = 3;
			state = GET_SEPARATOR;
		} else if (state === GET_ADDRESS) {
			const r = { result: 0, valid: false };
			p = get_one_address(s, p, r);
			// quit on error, or on an invalid address not of the form ',$'
			// or '1,' (which default to dot)
			if (p < 0 || !(r.valid || at(s, p) === 44 || at(s, p) === 59 || a.got & 1)) break;
			a.b = a.e;
			a.e = r.result;
			a.got = ((a.got << 1) | 1) >>> 0;
			state = GET_SEPARATOR;
		} else if (state === GET_SEPARATOR && (at(s, p) === 44 || at(s, p) === 59)) {
			if (at(s, p) === 59) dot = find_line(a.e);
			p++;
			state = GET_ADDRESS;
		} else {
			break;
		}
	}
	dot = save_dot;
	return p;
}

function setops(args: string, flg_no: number): void {
	const eq = args.indexOf('=');
	let index = index_in_strings(OPTS_STR, args.slice(flg_no, eq < 0 ? args.length : eq));
	bad: {
		if (index < 0) break bad;
		index = 1 << (index >> 1); // convert to VI_bit
		if (index & VI_TABSTOP) {
			if (eq < 0 || flg_no) break bad; // no "=NNN" or it is "notabstop"
			const t = bb_strtou(args.slice(eq + 1), 10).value | 0;
			if (t <= 0 || t > MAX_TABSTOP) break bad;
			tabstop = t;
			return;
		}
		if (eq >= 0) break bad; // boolean option has "="
		if (flg_no) vi_setops &= ~index;
		else vi_setops |= index;
		return;
	}
	status_line_bold('bad option: %s', args);
}

const RET = 0, S_FAIL = 1;

// buf must be no longer than MAX_INPUT_LEN
function colon(buf: string): void {
	if (colon_body(cstr(buf)) === S_FAIL) {
		status_line(':s expression missing delimiters');
		return;
	}
	dot = bound_dot(dot); // make sure "dot" is valid
}

function colon_body(buf: string): number {
	let c, q, r, fn: string | null, exp: string | null = null, i, l, li, b, e, got, useforce;
	let bi = 0;
	while (at(buf, bi) === 58) bi++; // move past leading colons
	while (isblank(at(buf, bi))) bi++; // move past leading blanks
	if (!at(buf, bi) || at(buf, bi) === 34) return RET; // empty lines or those starting with '"'
	li = i = 0;
	b = e = -1;
	got = 0;
	li = count_lines(text, end - 1);
	fn = current_filename;
	// look for optional address(es) :. :1 :1,9 :'q,'a :%
	const A = { b, e, got };
	bi = get_address(buf, bi, A);
	b = A.b;
	e = A.e;
	got = A.got;
	if (bi < 0) return RET;
	const GOT_ADDRESS = got & 1, GOT_RANGE = (got & 3) === 3;
	// get the COMMAND into cmd[]
	const cmdbuf = buf.slice(bi);
	let k = 0;
	while (!isspace(at(cmdbuf, k)) && at(cmdbuf, k) !== 0) k++;
	const cmdend = k;
	// get any ARGuments
	while (isblank(at(cmdbuf, k))) k++;
	const args = k === cmdend ? '' : cmdbuf.slice(k);
	let cmd = cmdbuf.slice(0, cmdend);
	useforce = false;
	if (cmd.length > 0 && cmd[cmd.length - 1] === '!') {
		useforce = true;
		cmd = cmd.slice(0, -1); // get rid of !
	}
	// assume the command will want a range
	if (!GOT_ADDRESS) {
		q = text; // no addr, use 1,$ for the range
		r = end - 1;
	} else {
		if (e < 0 || e > li) {
			status_line_bold('Invalid range');
			return RET;
		}
		q = r = find_line(e);
		if (!GOT_RANGE) {
			// one addr: that line to its end
			r = end_line(q);
			li = 1;
		} else {
			if (b < 0 || b > li || b > e) {
				status_line_bold('Invalid range');
				return RET;
			}
			q = find_line(b);
			r = end_line(r);
			li = e - b + 1;
		}
	}
	const cmd0 = at(cmd, 0), cmd1 = at(cmd, 1);
	i = cmd.length;
	if (i === 0) { // :123CR goto line #123
		if (e >= 0) {
			dot = find_line(e);
			dot_skip_over_ws();
		}
	} else if (cmd0 === 61 && !cmd1) { // where is the address
		if (!GOT_ADDRESS) e = count_lines(text, dot);
		status_line('%d', e);
	} else if (strncmp(cmd, 'delete', i) === 0) { // delete lines
		if (!GOT_ADDRESS) {
			q = begin_line(dot);
			r = end_line(dot);
		}
		dot = yank_delete(q, r, WHOLE, YANKDEL, ALLOW_UNDO);
		dot_skip_over_ws();
	} else if (strncmp(cmd, 'edit', i) === 0) { // edit a file
		// don't edit, if the current file has been modified
		if (modified_count && !useforce) {
			status_line_bold('No write since last change (:%s! overrides)', cmd);
			return RET;
		}
		if (args.length) {
			fn = exp = args;
		} else if (current_filename === null) {
			status_line_bold('No current filename');
			return RET;
		}
		const size = init_text_buffer(fn);
		reg[Ureg] = null; // orig line reg- for 'U'
		reg[YDreg] = null; // default yank/delete register
		li = count_lines(text, end - 1);
		status_line("'%s'%s%s %uL, %uC", fn, size < 0 ? ' [New file]' : '', readonly_mode ? ' [Readonly]' : '', li, end - text);
	} else if (strncmp(cmd, 'file', i) === 0) { // what File is this
		if (e >= 0) {
			status_line_bold('No address allowed on this command');
			return RET;
		}
		if (args.length) {
			// user wants a new filename
			exp = args;
			update_filename(exp);
		} else {
			// user wants file status info
			last_status_cksum = 0;
		}
	} else if (strncmp(cmd, 'features', i) === 0) { // what features are available
		go_bottom_and_clear_to_eol();
		cookmode();
		show_help();
		rawmode();
		Hit_Return();
	} else if (strncmp(cmd, 'list', i) === 0) { // literal print line
		if (!GOT_ADDRESS) {
			q = begin_line(dot);
			r = end_line(dot);
		}
		go_bottom_and_clear_to_eol();
		puts('\r');
		for (; q <= r; q++) {
			c = ch(q);
			const c_is_no_print = (c & 0x80) && !Isprint(c);
			if (c_is_no_print) {
				c = 46;
				standout_start();
			}
			if (c === 10) {
				write1('$\r');
			} else if (c < 32 || c === 127) {
				bb_putchar(94);
				if (c === 127) c = 63;
				else c = (c + 64) & 0xff;
			}
			bb_putchar(c);
			if (c_is_no_print) standout_end();
		}
		Hit_Return();
	} else if (strncmp(cmd, 'quit', i) === 0 || strncmp(cmd, 'next', i) === 0 || strncmp(cmd, 'prev', i) === 0) {
		if (useforce) {
			// force end of argv list
			if (cmd0 === 113) go.optind = cmdline_filecnt;
			editing = 0;
			return RET;
		}
		// don't exit if the file been modified
		if (modified_count) {
			status_line_bold('No write since last change (:%s! overrides)', cmd);
			return RET;
		}
		// are there other file to edit
		const n = cmdline_filecnt - go.optind - 1;
		if (cmd0 === 113 && n > 0) {
			status_line_bold('%u more file(s) to edit', n);
			return RET;
		}
		if (cmd0 === 110 && n <= 0) {
			status_line_bold('No more files to edit');
			return RET;
		}
		if (cmd0 === 112) {
			if (go.optind < 1) {
				status_line_bold('No previous files to edit');
				return RET;
			}
			go.optind -= 2;
		}
		editing = 0;
	} else if (strncmp(cmd, 'read', i) === 0) { // read file into text[]
		if (args.length) {
			fn = exp = args;
		} else if (current_filename === null) {
			status_line_bold('No current filename');
			return RET;
		}
		if (e === 0) { // ":0r foo"
			q = text;
		} else { // after the given line or the current one
			q = next_line(GOT_ADDRESS ? find_line(e) : dot);
			// read after last line
			if (q === end - 1) ++q;
		}
		let num = count_lines(text, q);
		if (q === end) num++;
		const ofs = q - text;
		const size = file_insert(fn, q, 0);
		q = text + ofs;
		if (size < 0) return RET; // nothing was inserted
		li = count_lines(q, q + size - 1);
		status_line("'%s'%s %uL, %uC", fn, readonly_mode ? ' [Readonly]' : '', li, size);
		dot = find_line(num);
	} else if (strncmp(cmd, 'rewind', i) === 0) { // rewind cmd line args
		if (modified_count && !useforce) {
			status_line_bold('No write since last change (:%s! overrides)', cmd);
		} else {
			go.optind = -1; // start from 0th file
			editing = 0;
		}
	} else if (strncmp(cmd, 'set', i) === 0) { // set or clear features
		if (!args.length || strcmp(args, 'all') === 0) {
			// print out values of all options
			status_line_bold('%sautoindent %sexpandtab %sflash %signorecase %sshowmatch tabstop=%u',
				autoindent() ? '' : 'no', expandtab() ? '' : 'no', err_method() ? '' : 'no',
				ignorecase() ? '' : 'no', showmatch() ? '' : 'no', tabstop);
			return RET;
		}
		let argp = 0;
		while (at(args, argp)) {
			i = 0;
			if (at(args, argp) === 110 && at(args, argp + 1) === 111) i = 2; // "noXXX"
			const argn = skip_non_whitespace(args, argp);
			setops(args.slice(argp, argn), i);
			argp = skip_whitespace(args, argn);
		}
	} else if (cmd0 === 115) { // substitute a pattern with a replacement pattern
		let gflag = 0, subs = 0;
		// buf[bi] is 's', buf[bi + 1] the delimiter
		c = at(buf, bi + 1);
		const Fi = bi + 2;
		let Ri = Fi;
		while (at(buf, Ri) && at(buf, Ri) !== c) Ri++;
		if (!at(buf, Ri)) return S_FAIL;
		let F = buf.slice(Fi, Ri);
		let len_F = Ri - Fi;
		Ri++;
		let fl = Ri;
		while (at(buf, fl) && at(buf, fl) !== c) fl++;
		let R: string;
		if (at(buf, fl)) {
			R = buf.slice(Ri, fl);
			gflag = at(buf, fl + 1);
		} else {
			R = buf.slice(Ri);
		}
		if (len_F) { // save "find" as last search pattern
			last_search_pattern = '/' + F;
		} else if (lsp(1) === 0) {
			status_line_bold('No previous search');
			return RET;
		} else {
			F = cstr(last_search_pattern.slice(1));
			len_F = F.length;
		}
		if (!GOT_ADDRESS) { // no addr given
			q = begin_line(dot);
			r = end_line(dot);
			b = e = count_lines(text, q);
		} else if (!GOT_RANGE) { // one addr given
			b = e;
		}
		const len_R = R.length;
		for (i = b; i <= e; i++) { // so, :20,23 s \0 find \0 replace \0
			let ls = q; // orig line start
			for (;;) { // vc4
				let found = char_search(q, F, (FORWARD << 1) | LIMITED);
				if (found !== null) {
					// the first deletion is not chained
					text_hole_delete(found, found + len_F - 1, subs ? ALLOW_UNDO_CHAIN : ALLOW_UNDO);
					if (len_R !== 0) {
						const bias = string_insert(found, R, ALLOW_UNDO_CHAIN);
						found += bias;
						ls += bias;
					}
					dot = ls;
					subs++;
					// check for "global" :s/foo/bar/g
					if (gflag === 103) {
						if (found + len_R < end_line(ls)) {
							q = found + len_R;
							continue; // don't let q move past cur line
						}
					}
				}
				break;
			}
			q = next_line(ls);
		}
		if (subs === 0) status_line_bold('No match');
		else dot_skip_over_ws();
	} else if (strncmp(cmd, 'version', i) === 0) { // show software version
		status_line('1.37.0');
	} else if (strncmp(cmd, 'write', i) === 0 || strcmp(cmd, 'wq') === 0 || strcmp(cmd, 'wn') === 0
		|| (cmd0 === 120 && !cmd1)) {
		let size;
		// is there a file name to write to?
		if (args.length) {
			exp = args;
			if (!useforce && (fn === null || strcmp(fn, exp) !== 0) && L.stat(exp) !== null) {
				status_line_bold('File exists (:w! overrides)');
				return RET;
			}
			fn = exp;
		} else if (readonly_mode && !useforce && fn !== null) {
			status_line_bold("'%s' is read only", fn);
			return RET;
		}
		if (modified_count !== 0 || cmd0 !== 120) {
			size = r - q + 1;
			l = file_write(fn, q, r);
		} else {
			size = 0;
			l = 0;
		}
		if (l < 0) {
			if (l === -1) status_line_bold_errno(fn);
		} else {
			// how many lines written
			li = count_lines(q, q + l - 1);
			status_line("'%s' %uL, %uC", fn, li, l);
			if (l === size) {
				if (q === text && q + l === end) {
					modified_count = 0;
					last_modified_count = -1;
				}
				if (cmd1 === 110) {
					editing = 0;
				} else if (cmd0 === 120 || cmd1 === 113) {
					// are there other files to edit?
					const n = cmdline_filecnt - go.optind - 1;
					if (n > 0) {
						if (useforce) {
							// force end of argv list
							go.optind = cmdline_filecnt;
						} else {
							status_line_bold('%u more file(s) to edit', n);
							return RET;
						}
					}
					editing = 0;
				}
			}
		}
	} else if (strncmp(cmd, 'yank', i) === 0) { // yank lines
		if (!GOT_ADDRESS) {
			q = begin_line(dot);
			r = end_line(dot);
		}
		text_yank(q, r, YDreg, WHOLE);
		li = count_lines(q, r);
		status_line('Yank %d lines (%d chars) into [%c]', li, reg[YDreg]!.length, what_reg());
	} else {
		// cmd unknown
		not_implemented(cmd);
	}
	void exp;
	return RET;
}

// Chars that are part of a word: 0-9 _ A-Z a-z; stoppers: the other
// printables; whitespace: TAB NEWLINE VT FF RETURN SPACE, but NEWLINE
// never counts as whitespace here
function st_test(p: number, type: number, dir: number, tested: { c: number }): boolean {
	let c, test;
	const c0 = ch(p), ci = ch(p + dir);
	c = c0;
	test = false;
	if (type === S_BEFORE_WS) {
		c = ci;
		test = !isspace(c) || c === 10;
	}
	if (type === S_TO_WS) {
		c = c0;
		test = !isspace(c) || c === 10;
	}
	if (type === S_OVER_WS) {
		c = c0;
		test = isspace(c);
	}
	if (type === S_END_PUNCT) {
		c = ci;
		test = ispunct(c);
	}
	if (type === S_END_ALNUM) {
		c = ci;
		test = isalnum(c) || c === 95;
	}
	tested.c = c;
	return test;
}

function skip_thing(p: number, linecnt: number, dir: number, type: number): number {
	const t = { c: 0 };
	while (st_test(p, type, dir, t)) {
		// make sure we limit search to correct number of lines
		if (t.c === 10 && --linecnt < 1) break;
		if (dir >= 0 && p >= end - 1) break;
		if (dir < 0 && p <= text) break;
		p += dir;
	}
	return p;
}

function winch_handler(sig: number): void {
	void sig;
	const save_errno = L.errno();
	L.signal(SIG.SIGWINCH, winch_handler);
	query_screen_dimensions();
	new_screen(rows, columns); // get memory for virtual screen
	redraw(1);
	L.setErrno(save_errno);
}

function tstp_handler(sig: number): void {
	void sig;
	const save_errno = L.errno();
	// ioctl inside cookmode () was seen to generate SIGTTOU, stopping us
	// too early
	L.signal(SIG.SIGTTOU, SIG.SIG_IGN);
	go_bottom_and_clear_to_eol();
	cookmode();
	// SIGSTOP, not the TSTP dance with this handler
	L.raise(SIG.SIGSTOP);
	// we have been "continued" with SIGCONT, restore screen and termios
	rawmode();
	last_status_cksum = 0;
	redraw(1);
	L.setErrno(save_errno);
}

function int_handler(sig: number): void {
	L.signal(SIG.SIGINT, int_handler);
	throw new Restart(sig);
}

// does 's' point to end of file, even with no terminating newline?
function at_eof(s: number): boolean {
	return (s === end - 2 && ch(s + 1) === 10) || s === end - 1;
}

function find_range(out: { start: number; stop: number }, cmd: number): number {
	let p, q, t;
	let buftype = -1;
	let c;
	p = q = dot;
	if (cmd === 89) c = 121;
	else c = get_motion_char();
	if ((cmd === 89 || cmd === c) && cstrchr('cdy><', c)) {
		// these cmds operate on whole lines
		buftype = WHOLE;
		if (--cmdcnt > 0) {
			do_cmd(106);
			if (cmd_error) buftype = -1;
		}
	} else if (cstrchr('^%$0bBeEfFtThnN/?|{}\b\x7f', c)) {
		// mostly char positions within a line; searches are MULTI,
		// "{}" is handled below
		buftype = cstrchr('nN/?', c) ? MULTI : PARTIAL;
		do_cmd(c);
		if (p === dot) buftype = -1; // no movement is an error
	} else if (cstrchr('wW', c)) {
		buftype = MULTI;
		do_cmd(c);
		// step back one char, but not at end of file, or at EOF on the
		// start of a 'W' word after a 'w' search
		if (dot > p && (!at_eof(dot) || (c === 119 && ispunct(ch(dot))))) dot--;
		t = dot;
		// don't include trailing WS as part of word
		while (dot > p && isspace(ch(dot))) {
			if (ch(dot--) === 10) t = dot;
		}
		// for non-change operations WS after NL is not part of word
		if (cmd !== 99 && dot !== t && ch(dot) !== 10) dot = t;
	} else if (cstrchr("GHL+-gjk'\r\n", c)) {
		// these operate on whole lines
		buftype = WHOLE;
		do_cmd(c);
		if (cmd_error) buftype = -1;
	} else if (c === 32 || c === 108) {
		// forward motion by character
		const tmpcnt = cmdcnt || 1;
		buftype = PARTIAL;
		do_cmd(c);
		// exclude last char unless range isn't what we expected (EOL)
		if (tmpcnt === dot - p) dot--;
	}
	if (buftype === -1) {
		if (c !== 27) indicate_error();
		return buftype;
	}
	q = dot;
	if (q < p) {
		t = q;
		q = p;
		p = t;
	}
	// movements which don't include end of range
	if (q > p) {
		if (cstrchr('^0bBFThnN/?|\b\x7f', c)) {
			q--;
		} else if (cstrchr('{}', c)) {
			buftype = (p === begin_line(p) && (ch(q) === 10 || at_eof(q))) ? WHOLE : MULTI;
			if (!at_eof(q)) {
				q--;
				if (q > p && p !== begin_line(p)) q--;
			}
		}
	}
	out.start = p;
	out.stop = q;
	return buftype;
}

// execute a vi command
function do_cmd(c: number): void {
	let p = 0, q: number | null = 0, save_dot = 0;
	let buf = '';
	let dir = 0;
	let cnt, i, j, c1;
	let orig_dot = dot;
	let allow_undo = ALLOW_UNDO;
	let undo_del = UNDO_DEL;
	keep_index = 0;
	cmd_error = 0;
	show_status_line();
	const dc_i = (): void => {
		newindent = -1;
		cmd_mode = 1; // start inserting
	};
	const dc5 = (): void => {
		cmd_mode = 2;
		rstart = dot;
	};
	// search for the last pattern in DIR, COUNT times
	const dc4 = (): void => {
		if (lsp(1) === 0) {
			status_line_bold('No previous search');
			return;
		}
		do {
			q = char_search(dot + dir, last_search_pattern.slice(1), (dir << 1) | FULL);
			if (q !== null) {
				dot = q; // good search, update "dot"
			} else {
				// nothing between "dot" and top/bottom: continue from the other end
				let msg;
				q = char_search(dir === FORWARD ? text : end - 1, last_search_pattern.slice(1), (dir << 1) | FULL);
				if (q !== null) {
					dot = q;
					msg = 'search hit %s, continuing at %s';
				} else {
					cmdcnt = 0; // force exit from loop
					msg = 'Pattern not found';
				}
				if (dir === FORWARD) status_line_bold(msg, 'BOTTOM', 'TOP');
				else status_line_bold(msg, 'TOP', 'BOTTOM');
			}
		} while (--cmdcnt > 0);
	};
	body: {
		let jump = '';
		switch (c) {
			// a cursor key skips these checks
			case KEYCODE.up:
			case KEYCODE.down:
			case KEYCODE.left:
			case KEYCODE.right:
			case KEYCODE.home:
			case KEYCODE.end:
			case KEYCODE.pageup:
			case KEYCODE.pagedown:
			case KEYCODE.delete:
				jump = 'key_cmd_mode';
		}
		if (!jump && cmd_mode === 2) {
			// flip-flop Insert/Replace mode
			if (c === KEYCODE.insert) {
				jump = 'dc_i';
			} else if (ch(dot) === 10) {
				// don't Replace past E-o-l
				cmd_mode = 1; // convert to insert
			} else {
				// we are 'R'eplacing the current *dot with new char
				if (1 <= c || Isprint(c)) {
					if (c !== 27 && !isbackspace(c)) dot = yank_delete(dot, dot, PARTIAL, YANKDEL, ALLOW_UNDO);
					dot = char_insert(dot, c, ALLOW_UNDO_CHAIN);
				}
				break body;
			}
		}
		if (!jump && cmd_mode === 1) {
			// hitting "Insert" twice means "R" replace mode
			if (c === KEYCODE.insert) {
				jump = 'dc5';
			} else {
				// insert the char c at "dot"
				if (1 <= c || Isprint(c)) dot = char_insert(dot, c, ALLOW_UNDO_QUEUED);
				break body;
			}
		}
		if (jump === 'dc_i') {
			dc_i();
			break body;
		}
		if (jump === 'dc5') {
			dc5();
			break body;
		}
		// key_cmd_mode:
		sw: switch (c) {
			default: // unrecognized command
				buf = String.fromCharCode(c & 0xff);
				not_implemented(buf);
				end_cmd_q();
			// fallthrough
			case 0x00: // nul- ignore
				break;
			case 2: // ctrl-B scroll up full screen
			case KEYCODE.pageup:
				dot_scroll(rows - 2, -1);
				break;
			case 4: // ctrl-D scroll down half screen
				dot_scroll((rows - 2) >>> 1, 1);
				break;
			case 5: // ctrl-E scroll down one line
				dot_scroll(1, 1);
				break;
			case 6: // ctrl-F scroll down full screen
			case KEYCODE.pagedown:
				dot_scroll(rows - 2, 1);
				break;
			case 7: // ctrl-G show current status
				last_status_cksum = 0;
				break;
			case 104: // h
			case KEYCODE.left:
			case 8: // ctrl-H (this may be ERASE char)
			case 0x7f: // DEL (this may be ERASE char)
				do {
					dot_left();
				} while (--cmdcnt > 0);
				break;
			case 10: // newline ^J
			case 106: // j
			case KEYCODE.down:
			case 13: // carriage return ^M
			case 43: // + goto next line
				q = dot;
				do {
					p = next_line(q);
					if (p === end_line(q)) {
						indicate_error();
						break sw;
					}
					q = p;
				} while (--cmdcnt > 0);
				dot = q;
				if (c === 13 || c === 43) {
					dot_skip_over_ws();
				} else {
					// try to stay in saved column
					dot = cindex === C_END ? end_line(dot) : move_to_col(dot, cindex);
					keep_index = 1;
				}
				break;
			case 12: // ctrl-L force redraw whole screen
			case 18: // ctrl-R force redraw
				redraw(1);
				break;
			case 21: // ctrl-U scroll up half screen
				dot_scroll((rows - 2) >>> 1, -1);
				break;
			case 25: // ctrl-Y scroll up one line
				dot_scroll(1, -1);
				break;
			case 27: // esc
				if (cmd_mode === 0) indicate_error();
				cmd_mode = 0; // stop inserting
				end_cmd_q();
				last_status_cksum = 0;
				break;
			case 32: // move right
			case 108: // l
			case KEYCODE.right:
				do {
					dot_right();
				} while (--cmdcnt > 0);
				break;
			case 34: // " name a register to use for Delete/Yank
				c1 = (get_one_char() | 0x20) - 97; // | 0x20 is tolower ()
				if (c1 >>> 0 <= 25) YDreg = c1;
				else indicate_error();
				break;
			case 39: // ' goto a specific mark
				c1 = get_one_char() | 0x20;
				if ((c1 - 97) >>> 0 <= 25) {
					c1 = c1 - 97;
					// get the b-o-l
					q = mark[c1];
					if (q !== null && text <= q && q < end) {
						dot = q;
						dot_begin();
						dot_skip_over_ws();
					} else {
						indicate_error();
					}
				} else if (c1 === 39) { // goto previous context
					dot = swap_context(dot);
					dot_begin();
					dot_skip_over_ws();
					orig_dot = dot; // this doesn't update stored contexts
				} else {
					indicate_error();
				}
				break;
			case 109: // m mark a line
				c1 = (get_one_char() | 0x20) - 97;
				if (c1 >>> 0 <= 25) mark[c1] = dot;
				else indicate_error();
				break;
			case 80: // P put register before
			case 112: { // p put register after
				const pr = reg[YDreg];
				if (pr === null) {
					status_line_bold('Nothing in register %c', what_reg());
					break;
				}
				cnt = 0;
				i = cmdcnt || 1;
				// are we putting whole lines or strings
				if (regtype[YDreg] === WHOLE) {
					if (c === 80) {
						dot_begin(); // putting lines- Put above
					} else {
						// are we putting after very last line?
						if (end_line(dot) === end - 1) dot = end; // force dot to end of text[]
						else dot_next(); // next line, then put before
					}
				} else {
					if (c === 112) dot_right(); // move to right, can move to NL
					// how far to move cursor if register doesn't have a NL
					if (pr.indexOf('\n') < 0) cnt = Math.imul(i, pr.length) - 1;
				}
				do {
					// dot is adjusted if text[] is reallocated
					string_insert(dot, pr, allow_undo);
					allow_undo = ALLOW_UNDO_CHAIN;
				} while (--cmdcnt > 0);
				dot += cnt;
				dot_skip_over_ws();
				end_cmd_q();
				break;
			}
			case 85: // U replace current line with original version
				if (reg[Ureg] !== null) {
					p = begin_line(dot);
					q = end_line(dot);
					p = text_hole_delete(p, q, ALLOW_UNDO); // delete cur line
					p += string_insert(p, reg[Ureg]!, ALLOW_UNDO_CHAIN); // insert orig line
					dot = p;
					dot_skip_over_ws();
				}
				break;
			case 117: // u undo last operation
				undo_pop();
				break;
			case 36: // $ goto end of line
			case KEYCODE.end:
				for (;;) {
					dot = end_line(dot);
					if (--cmdcnt <= 0) break;
					dot_next();
				}
				cindex = C_END;
				keep_index = 1;
				break;
			case 37: // % find matching char of pair () [] {}
				for (q = dot; q < end && ch(q) !== 10; q++) {
					if (cstrchr('()[]{}', ch(q))) {
						// we found half of a pair
						const m = find_pair(q, ch(q));
						if (m === null) indicate_error();
						else dot = m;
						break;
					}
				}
				if (ch(q) === 10) indicate_error();
				break;
			case 102: // f forward to a user specified char
			case 70: // F backward to a user specified char
			case 116: // t move to char prior to next x
			case 84: // T move to char after previous x
				last_search_char = get_one_char();
				last_search_cmd = c;
			// fallthrough
			case 59: // ; look at rest of line for last search char
			case 44: // , repeat latest search in opposite direction
				dot_to_char(c !== 44 ? last_search_cmd : last_search_cmd ^ 0x20);
				break;
			case 46: // . repeat the last modifying command
				// stuff the last_modifying_cmd back into stdin
				if (lmc_len !== 0) {
					if (cmdcnt) dotcnt = cmdcnt; // update saved count if current count is non-zero
					last_modifying_cmd[lmc_len] = 0;
					const lmc = last_modifying_cmd.indexOf(0);
					ioq_start = sprintf('%u%s', dotcnt, strOf(last_modifying_cmd, 0, lmc));
					ioq = 0;
				}
				break;
			case 78: // N backward search for last pattern
				dir = lsp(0) === 47 ? BACK : FORWARD;
				dc4();
				break;
			case 63: // ? backward search for a pattern
			case 47: { // / forward search for a pattern
				buf = String.fromCharCode(c);
				const s = get_input_line(buf);
				if (!at(s, 0)) break; // user changed mind and erased the "/"
				if (!at(s, 1)) { // if no pat re-use old pat
					if (lsp(0)) last_search_pattern = String.fromCharCode(c) + last_search_pattern.slice(1);
				} else { // new pat- save it and find
					last_search_pattern = s;
				}
			}
			// fallthrough
			case 110: // n repeat search for last pattern
				// if search fails "dot" is unchanged
				dir = lsp(0) === 47 ? FORWARD : BACK;
				dc4();
				break;
			case 123: // { move backward paragraph
			case 125: // } move forward paragraph
				dir = c === 125 ? FORWARD : BACK;
				do {
					let skip = true; // initially skip consecutive empty lines
					let found = false;
					while (dir === FORWARD ? dot < end - 1 : dot > text) {
						if (ch(dot) === 10 && ch(dot + dir) === 10) {
							if (!skip) {
								if (dir === FORWARD) ++dot; // move to next blank line
								found = true;
								break;
							}
						} else {
							skip = false;
						}
						dot += dir;
					}
					if (!found) {
						end_cmd_q(); // dc6: end of file
						break sw;
					}
				} while (--cmdcnt > 0);
				break;
			case 48: // 0 goto beginning of line
			case 49:
			case 50:
			case 51:
			case 52:
			case 53:
			case 54:
			case 55:
			case 56:
			case 57:
				if (c === 48 && cmdcnt < 1) dot_begin(); // this was a standalone zero
				else cmdcnt = (cmdcnt * 10 + (c - 48)) | 0; // this 0 is part of a number
				break;
			case 58: { // : the colon mode commands
				const s = get_input_line(':');
				colon(s);
				break;
			}
			case 60: // < left shift something
			case 62: { // > right shift something
				cnt = count_lines(text, dot); // remember what line we are on
				const rg = { start: 0, stop: 0 };
				if (find_range(rg, c) === -1) {
					end_cmd_q(); // dc6
					break;
				}
				p = rg.start;
				q = rg.stop;
				i = count_lines(p, q); // # of lines we are shifting
				for (p = begin_line(p); i > 0; i--, p = next_line(p)) {
					if (c === 60) {
						// shift left- remove tab or tabstop spaces
						if (ch(p) === 9) {
							text_hole_delete(p, p, allow_undo);
						} else if (ch(p) === 32) {
							for (j = 0; ch(p) === 32 && j < tabstop; j++) {
								text_hole_delete(p, p, allow_undo);
								allow_undo = ALLOW_UNDO_CHAIN;
							}
						}
					} else if (p !== end_line(p)) {
						// shift right -- add tab on non-empty lines
						char_insert(p, 9, allow_undo);
					}
					allow_undo = ALLOW_UNDO_CHAIN;
				}
				dot = find_line(cnt); // what line were we on
				dot_skip_over_ws();
				end_cmd_q();
				break;
			}
			case 65: // A append at e-o-l
				dot_end();
			// fallthrough
			case 97: // a append after current char
				if (ch(dot) !== 10) dot++;
				dc_i();
				break;
			case 66: // B back a blank-delimited Word
			case 69: // E end of a blank-delimited word
			case 87: // W forward a blank-delimited word
				dir = FORWARD;
				if (c === 66) dir = BACK;
				do {
					if (c === 87 || isspace(ch(dot + dir))) {
						dot = skip_thing(dot, 1, dir, S_TO_WS);
						dot = skip_thing(dot, 2, dir, S_OVER_WS);
					}
					if (c !== 87) dot = skip_thing(dot, 1, dir, S_BEFORE_WS);
				} while (--cmdcnt > 0);
				break;
			case 67: // C change to e-o-l
			case 68: // D delete to e-o-l
				save_dot = dot;
				dot = dollar_line(dot); // move to before NL
				// copy text into a register and delete
				dot = yank_delete(save_dot, dot, PARTIAL, YANKDEL, ALLOW_UNDO);
				if (c === 67) {
					dc_i();
					break;
				}
				if (c === 68) end_cmd_q();
				break;
			case 103: // 'gg' goto a line number (vim) (default: very first line)
				c1 = get_one_char();
				if (c1 !== 103) {
					// c1 < 0 if the key was special
					buf = 'g' + String.fromCharCode(c1 >= 0 ? c1 & 0xff : 42);
					not_implemented(buf);
					cmd_error = 1;
					break;
				}
				if (cmdcnt === 0) cmdcnt = 1;
			// fallthrough
			case 71: // G goto to a line number (default= E-O-F)
				dot = end - 1; // assume E-O-F
				if (cmdcnt > 0) dot = find_line(cmdcnt);
				dot_begin();
				dot_skip_over_ws();
				break;
			case 72: // H goto top line on screen
				dot = screenbegin;
				if (cmdcnt > rows - 1) cmdcnt = rows - 1;
				while (--cmdcnt > 0) dot_next();
				dot_begin();
				dot_skip_over_ws();
				break;
			case 73: // I insert before first non-blank
				dot_begin();
				dot_skip_over_ws();
			// fallthrough
			case 105: // i insert before current char
			case KEYCODE.insert:
				dc_i();
				break;
			case 74: // J join current and next lines together
				do {
					dot_end(); // move to NL
					if (dot < end - 1) { // make sure not last char in text[]
						undo_push(dot, 1, UNDO_DEL);
						T[dot++] = 32; // replace NL with space
						undo_push(dot - 1, 1, UNDO_INS_CHAIN);
						while (isblank(ch(dot))) text_hole_delete(dot, dot, ALLOW_UNDO_CHAIN); // delete leading WS
					}
				} while (--cmdcnt > 0);
				end_cmd_q();
				break;
			case 76: // L goto bottom line on screen
				dot = end_screen();
				if (cmdcnt > rows - 1) cmdcnt = rows - 1;
				while (--cmdcnt > 0) dot_prev();
				dot_begin();
				dot_skip_over_ws();
				break;
			case 77: // M goto middle line on screen
				dot = screenbegin;
				for (cnt = 0; cnt < ((rows - 1) >>> 1); cnt++) dot = next_line(dot);
				dot_skip_over_ws();
				break;
			case 79: // O open an empty line above
			case 111: // o open an empty line below
				if (c === 79) {
					dot_begin();
					// special case: use indent of current line
					newindent = get_column(dot + indent_len(dot));
				} else {
					dot_end();
				}
				// dc3:
				cmd_mode = 1; // switch to insert mode early
				dot = char_insert(dot, 10, ALLOW_UNDO);
				// done in char_insert () for 'O'+autoindent
				if (c === 79 && !autoindent()) dot_prev();
				dc_i();
				break;
			case 82: // R continuous Replace char
				dc5();
				break;
			case KEYCODE.delete:
				if (dot < end - 1) dot = yank_delete(dot, dot, PARTIAL, YANKDEL, ALLOW_UNDO);
				break;
			case 88: // X delete char before dot
			case 120: // x delete the current char
			case 115: // s substitute the current char
				dir = 0;
				if (c === 88) dir = -1;
				do {
					if (ch(dot + dir) !== 10) {
						if (c === 88) dot--; // delete prev char
						dot = yank_delete(dot, dot, PARTIAL, YANKDEL, allow_undo);
						allow_undo = ALLOW_UNDO_CHAIN;
					}
				} while (--cmdcnt > 0);
				end_cmd_q();
				if (c === 115) dc_i();
				break;
			case 90: // Z if modified, {write}; exit
				c1 = get_one_char();
				// ZQ means to exit without saving
				if (c1 === 81) {
					editing = 0;
					go.optind = cmdline_filecnt;
					break;
				}
				// ZZ means to save file (if necessary), then exit
				if (c1 !== 90) {
					indicate_error();
					break;
				}
				if (modified_count) {
					if (readonly_mode && current_filename !== null) {
						status_line_bold("'%s' is read only", current_filename);
						break;
					}
					cnt = file_write(current_filename, text, end - 1);
					if (cnt < 0) {
						if (cnt === -1) status_line_bold('Write error: ' + STRERROR_FMT);
					} else if (cnt === end - 1 - text + 1) {
						editing = 0;
					}
				} else {
					editing = 0;
				}
				// are there other files to edit?
				j = cmdline_filecnt - go.optind - 1;
				if (editing === 0 && j > 0) {
					editing = 1;
					modified_count = 0;
					last_modified_count = -1;
					status_line_bold('%u more file(s) to edit', j);
				}
				break;
			case 94: // ^ move to first non-blank on line
				dot_begin();
				dot_skip_over_ws();
				break;
			case 98: // b back a word
			case 101: // e end of word
				dir = FORWARD;
				if (c === 98) dir = BACK;
				do {
					if (dot + dir < text || dot + dir > end - 1) break;
					dot += dir;
					if (isspace(ch(dot))) dot = skip_thing(dot, c === 101 ? 2 : 1, dir, S_OVER_WS);
					if (isalnum(ch(dot)) || ch(dot) === 95) dot = skip_thing(dot, 1, dir, S_END_ALNUM);
					else if (ispunct(ch(dot))) dot = skip_thing(dot, 1, dir, S_END_PUNCT);
				} while (--cmdcnt > 0);
				break;
			case 99: // c change something
			case 100: // d delete something
			case 121: // y yank something
			case 89: { // Y yank a line
				let yf = YANKDEL; // assume either "c" or "d"
				if (c === 121 || c === 89) yf = YANKONLY;
				// determine range, and whether it spans lines
				const rg = { start: 0, stop: 0 };
				const buftype = find_range(rg, c);
				if (buftype === -1) { // invalid range
					end_cmd_q(); // dc6
					break;
				}
				p = rg.start;
				q = rg.stop;
				if (buftype === WHOLE) {
					save_dot = p; // final cursor position is start of range
					p = begin_line(p);
					if (c === 99) newindent = get_column(p + indent_len(p)); // use indent of current line
					q = end_line(q);
				}
				dot = yank_delete(p, q, buftype, yf, ALLOW_UNDO); // delete word
				if (buftype === WHOLE) {
					if (c === 99) {
						cmd_mode = 1; // switch to insert mode early
						dot = char_insert(dot, 10, ALLOW_UNDO_CHAIN);
						// on the last line of file don't move to prev line,
						// handled in char_insert () if autoindent is enabled
						if (dot !== end - 1 && !autoindent()) dot_prev();
					} else if (c === 100) {
						dot_begin();
						dot_skip_over_ws();
					} else {
						dot = save_dot;
					}
				}
				// if CHANGING, not deleting, start inserting after the delete
				if (c === 99) {
					dc_i();
					break;
				}
				end_cmd_q(); // dc6
				break;
			}
			case 107: // k goto prev line, same col
			case KEYCODE.up:
			case 45: // - goto prev line
				q = dot;
				do {
					p = prev_line(q);
					if (p === begin_line(q)) {
						indicate_error();
						break sw;
					}
					q = p;
				} while (--cmdcnt > 0);
				dot = q;
				if (c === 45) {
					dot_skip_over_ws();
				} else {
					// try to stay in saved column
					dot = cindex === C_END ? end_line(dot) : move_to_col(dot, cindex);
					keep_index = 1;
				}
				break;
			case 114: // r replace the current char with user input
				c1 = get_one_char(); // get the replacement char
				if (c1 !== 27) {
					if (end_line(dot) - dot < (cmdcnt || 1)) {
						indicate_error();
						end_cmd_q(); // dc6
						break;
					}
					do {
						dot = text_hole_delete(dot, dot, allow_undo);
						allow_undo = ALLOW_UNDO_CHAIN;
						dot = char_insert(dot, c1, allow_undo);
					} while (--cmdcnt > 0);
					dot_left();
				}
				end_cmd_q();
				break;
			case 119: // w forward a word
				do {
					if (isalnum(ch(dot)) || ch(dot) === 95) { // we are on ALNUM
						dot = skip_thing(dot, 1, FORWARD, S_END_ALNUM);
					} else if (ispunct(ch(dot))) { // we are on PUNCT
						dot = skip_thing(dot, 1, FORWARD, S_END_PUNCT);
					}
					if (dot < end - 1) dot++; // move over word
					if (isspace(ch(dot))) dot = skip_thing(dot, 2, FORWARD, S_OVER_WS);
				} while (--cmdcnt > 0);
				break;
			case 122: // z-
				c1 = get_one_char();
				cnt = 0;
				if (c1 === 46) cnt = (rows - 2) >>> 1; // put dot at center
				if (c1 === 45) cnt = rows - 2; // put dot at bottom
				screenbegin = begin_line(dot); // start dot at top
				dot_scroll(cnt, -1);
				break;
			case 124: // | move to column "cmdcnt"
				dot = move_to_col(dot, cmdcnt - 1);
				break;
			case 126: // ~ flip the case of letters a-z -> A-Z
				do {
					if (isalpha(ch(dot))) {
						undo_push(dot, 1, undo_del);
						T[dot] = islower(ch(dot)) ? toupper(ch(dot)) : tolower(ch(dot));
						undo_push(dot, 1, UNDO_INS_CHAIN);
						undo_del = UNDO_DEL_CHAIN;
					}
					dot_right();
				} while (--cmdcnt > 0);
				end_cmd_q();
				break;
			case KEYCODE.home:
				dot_begin();
				break;
		}
	}
	// dc1:
	// if text[] just became empty, add back an empty line
	if (end === text) {
		char_insert(text, 10, NO_UNDO); // start empty buf with dummy line
		dot = text;
	}
	// it is OK for dot to exactly equal to end, otherwise check dot validity
	if (dot !== end) dot = bound_dot(dot);
	if (dot !== orig_dot) check_context(c);
	if (!isdigit(c)) cmdcnt = 0; // cmd was not a number, reset cmdcnt
	cnt = dot - begin_line(dot);
	// try to stay off of the newline
	if (ch(dot) === 10 && cnt > 0 && cmd_mode === 0) dot--;
}

function run_cmds(s: string): void {
	s = cstr(s);
	let p: number | null = 0;
	while (p !== null) {
		const q = p;
		let qend = s.indexOf('\n', q);
		if (qend < 0) {
			qend = s.length;
			p = null;
		} else {
			p = qend;
			while (at(s, p) === 10) p++;
		}
		if (qend - q < MAX_INPUT_LEN) colon(s.slice(q, qend));
	}
}

function edit_file(fn: string | null): void {
	let c;
	editing = 1; // 0 = exit, 1 = one file, 2 = multiple files
	rawmode();
	rows = 24;
	columns = 80;
	get_rowcol_error = query_screen_dimensions();
	if (get_rowcol_error) {
		write1(ESC + '[999;999H' + ESC + '[6n');
		fflush_all();
		const k = safe_read_key(0, readbuffer, 100);
		if (Number(BigInt.asIntN(32, k)) === KEYCODE_CURSOR_POS) {
			const rc = Number(BigInt.asUintN(32, k >> 32n));
			columns = rc & 0x7fff;
			if (columns > MAX_SCR_COLS) columns = MAX_SCR_COLS;
			rows = (rc >>> 16) & 0x7fff;
			if (rows > MAX_SCR_ROWS) rows = MAX_SCR_ROWS;
		}
	}
	new_screen(rows, columns); // get memory for virtual screen
	init_text_buffer(fn);
	YDreg = 26; // default Yank/Delete reg
	mark[26] = mark[27] = text; // init "previous context"
	crow = 0;
	ccol = 0;
	L.signal(SIG.SIGWINCH, winch_handler);
	L.signal(SIG.SIGTSTP, tstp_handler);
	let sig = 0;
	// sigsetjmp (restart, 1): int_handler () comes back here
	for (;;) {
		try {
			if (sig !== 0) screenbegin = dot = text;
			// installed after "restart" is set
			L.signal(SIG.SIGINT, int_handler);
			cmd_mode = 0; // 0=command 1=insert 2='R'eplace
			cmdcnt = 0;
			offset = 0; // no horizontal offset
			c = 0;
			ioq_start = null;
			adding2q = 0;
			while (initial_cmds.v.length) run_cmds(initial_cmds.v.shift()!);
			redraw(0); // dont force every col re-draw
			// the main vi cmd handling loop
			while (editing > 0) {
				c = get_one_char(); // get a cmd from user
				// save a copy of the current line- for the 'U" command
				if (begin_line(dot) !== edit_file__cur_line) {
					edit_file__cur_line = begin_line(dot);
					text_yank(begin_line(dot), end_line(dot), Ureg, PARTIAL);
				}
				// a command that changes text[] (re)starts the input
				// remembered for the "." command
				if (!adding2q && ioq_start === null && cmd_mode === 0 && c > 0 && c < 0x7f && cstrchr(modifying_cmds, c)) {
					start_new_cmd_q(c);
				}
				do_cmd(c); // execute the user command
				// input already waiting: skip the display update until we
				// catch up with input
				if (!readbuffer[0] && mysleep(0) === 0) {
					refresh(0);
					show_status_line();
				}
			}
			break;
		} catch (e) {
			if (!(e instanceof Restart)) throw e;
			sig = e.sig;
		}
	}
	go_bottom_and_clear_to_eol();
	cookmode();
}

// xmalloc_open_read_close (): the whole file, or null
function xmalloc_open_read_close(filename: string): string | null {
	const fd = L.open(filename, O_RDONLY);
	if (fd < 0) return null;
	const chunks: Uint8Array[] = [];
	for (;;) {
		const b = new Uint8Array(4096);
		const n = full_read(fd, b, b.length);
		if (n < 0) {
			L.close(fd);
			return null;
		}
		if (n === 0) break;
		chunks.push(b.subarray(0, n));
		if (n < b.length) break;
	}
	L.close(fd);
	return chunks.map((b) => strOf(b)).join('');
}

const OPT_c = 1 << 0, OPT_H = 1 << 1, OPT_h = 1 << 2, OPT_R = 1 << 3;

export function vi_main(argc: number, argv: string[]): number {
	INIT_G();
	// 0: all of our options are disabled by default in vim
	const opts = getopt32(argv, 'c:*HhR', initial_cmds);
	if (opts & OPT_R) readonly_mode |= 0x02;
	if (opts & OPT_H) show_help();
	if (opts & (OPT_H | OPT_h)) {
		bb_show_usage();
	}
	void OPT_c;
	const files = argv.slice(go.optind);
	cmdline_filecnt = argc - go.optind;
	// 1- process EXINIT variable from environment
	// 2- if EXINIT is unset process $HOME/.exrc file
	// 3- process command line args
	{
		const exinit = L.getenv('EXINIT');
		let cmds: string | null = null;
		if (exinit !== null) {
			cmds = exinit;
		} else {
			const home = L.getenv('HOME');
			if (home !== null && home.length) {
				const exrc = concat_path_file(home, '.exrc');
				const st = L.stat(exrc);
				// .exrc must belong to and only be writable by user
				if (st !== null) {
					if ((st.mode & 0o022) === 0 && st.uid === L.getuid()) cmds = xmalloc_open_read_close(exrc);
					else status_line_bold('.exrc: permission denied');
				}
			}
		}
		if (cmds !== null) {
			init_text_buffer(null);
			run_cmds(cmds);
		}
	}
	// "Save cursor, use alternate screen buffer, clear screen"
	write1(ESC + '[?1049h');
	// the main file handling loop
	go.optind = 0;
	for (;;) {
		edit_file(go.optind >= 0 && go.optind < files.length ? files[go.optind] : null);
		// ":next" and ":rewind" change optind
		go.optind++;
		if (go.optind >= cmdline_filecnt) break;
	}
	// "Use normal screen buffer, restore cursor"
	write1(ESC + '[?1049l');
	return 0;
}
