// BusyBox 1.37.0, libbb/printable.c (GPL-2.0-or-later).
// Copyright (C) 2007 Denys Vlasenko.
// All of it ported (no UNICODE_SUPPORT: PRINTABLE_META is 0x100).

import { fputs, fputc, type FILE } from '../runtime/stdio.ts';

export const PRINTABLE_META = 0x100;
export const VISIBLE_ENDLINE = 1 << 0, VISIBLE_SHOW_TABS = 1 << 1;

export function fputc_printable(ch: number, file: FILE): void {
	if ((ch & (0x80 + PRINTABLE_META)) === 0x80 + PRINTABLE_META) {
		fputs('M-', file);
		ch &= 0x7f;
	}
	ch &= 0xff;
	let caret = false;
	if (ch === 0x9b) {
		ch = 123;
		caret = true;
	} else if (ch < 32) {
		ch += 64;
		caret = true;
	} else if (ch === 0x7f) {
		ch = 63;
		caret = true;
	}
	if (caret) fputc(94, file);
	fputc(ch, file);
}

// the C string visible () writes into BUF
export function visible(ch: number, flags: number): string {
	let buf = '';
	if (!(ch === 9 && !(flags & VISIBLE_SHOW_TABS))) {
		if (ch === 10) {
			if (flags & VISIBLE_ENDLINE) buf += '$';
		} else {
			if (ch >= 128) {
				ch -= 128;
				buf += 'M-';
			}
			if (ch < 32 || ch === 127) {
				buf += '^';
				ch ^= 0x40;
			}
		}
	}
	return buf + String.fromCharCode(ch & 0xff);
}
