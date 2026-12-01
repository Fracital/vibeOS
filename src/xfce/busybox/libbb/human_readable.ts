// BusyBox 1.37.0, libbb/human_readable.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>
// Ported: make_human_readable_str, smart_ulltoa5, smart_ulltoa4. Values
// are unsigned long long (bigint inside, a number or bigint accepted).
import { xasprintf } from './xfuncs_printf.ts';

const unit_chars = ['\0', 'K', 'M', 'G', 'T', 'P', 'E', 'Z', 'Y'];

export function make_human_readable_str(v: number | bigint, block_size: number, display_unit: number): string {
	let val = BigInt.asUintN(64, BigInt(v));
	if (val === 0n) return '0';
	let fmt = '%llu';
	if (block_size > 1) val = BigInt.asUintN(64, val * BigInt(block_size));
	let frac = 0;
	let u = 0;
	if (display_unit) {
		val += BigInt(Math.floor(display_unit / 2));
		val = BigInt.asUintN(64, val) / BigInt(display_unit);
	} else {
		while (val >= 1024n) {
			fmt = '%llu.%u%c';
			u++;
			frac = Math.floor(((Number(val & 0xffffffffn) % 1024) * 10 + 1024 / 2) / 1024);
			val /= 1024n;
		}
		if (frac >= 10) {
			++val;
			frac = 0;
		}
		if (block_size === 0) {
			if (frac >= 5) ++val;
			fmt = '%llu%*c';
			frac = 1;
		}
	}
	// a NUL unit character ends the C string there
	const s = xasprintf(fmt, val, frac, unit_chars[u].charCodeAt(0));
	const nul = s.indexOf('\0');
	return nul < 0 ? s : s.slice(0, nul);
}

export function smart_ulltoa5(v: number | bigint, scale: string): string {
	let ul = BigInt.asUintN(64, BigInt(v));
	let idx = 0;
	let fmt = ' 123456789';
	const buf: string[] = [];
	if (ul > 99999n) {
		ul *= 10n;
		do {
			ul /= 1024n;
			idx++;
		} while (ul >= 100000n);
	}
	let vv = Number(BigInt.asUintN(32, ul));
	let u = Math.floor(vv / 10);
	vv = vv % 10;
	if (!idx) {
		let c = (buf[0] = ' 123456789'[Math.floor(u / 1000) % 10]);
		if (c !== ' ') fmt = '0123456789';
		c = buf[1] = fmt[Math.floor(u / 100) % 10];
		if (c !== ' ') fmt = '0123456789';
		c = buf[2] = fmt[Math.floor(u / 10) % 10];
		if (c !== ' ') fmt = '0123456789';
		buf[3] = fmt[u % 10];
		buf[4] = '0123456789'[vv];
	} else {
		if (u >= 100) {
			let c = (buf[0] = ' 123456789'[Math.floor(u / 1000) % 10]);
			if (c !== ' ') fmt = '0123456789';
			c = buf[1] = fmt[Math.floor(u / 100) % 10];
			if (c !== ' ') fmt = '0123456789';
			vv = u % 10;
			u = Math.floor(u / 10);
			buf[2] = fmt[u % 10];
		} else {
			const c = (buf[0] = ' 123456789'[Math.floor(u / 10)]);
			if (c !== ' ') fmt = '0123456789';
			buf[1] = fmt[u % 10];
			buf[2] = '.';
		}
		buf[3] = '0123456789'[vv];
		buf[4] = scale[idx];
	}
	return buf.join('');
}

export function smart_ulltoa4(v: number | bigint, scale: string): string {
	let ul = BigInt.asUintN(64, BigInt(v));
	let idx = 0;
	let fmt = ' 123456789';
	const buf: string[] = [];
	if (ul > 9999n) {
		ul *= 10n;
		do {
			ul /= 1024n;
			idx++;
		} while (ul >= 10000n);
	}
	let vv = Number(BigInt.asUintN(32, ul));
	let u = Math.floor(vv / 10);
	vv = vv % 10;
	if (!idx) {
		let c = (buf[0] = ' 123456789'[Math.floor(u / 100) % 10]);
		if (c !== ' ') fmt = '0123456789';
		c = buf[1] = fmt[Math.floor(u / 10) % 10];
		if (c !== ' ') fmt = '0123456789';
		buf[2] = fmt[u % 10];
		buf[3] = '0123456789'[vv];
	} else {
		if (u >= 10) {
			const c = (buf[0] = ' 123456789'[Math.floor(u / 100) % 10]);
			if (c !== ' ') fmt = '0123456789';
			vv = u % 10;
			u = Math.floor(u / 10);
			buf[1] = fmt[u % 10];
		} else {
			buf[0] = '0123456789'[u];
			buf[1] = '.';
		}
		buf[2] = '0123456789'[vv];
		buf[3] = scale[idx];
	}
	return buf.join('');
}
