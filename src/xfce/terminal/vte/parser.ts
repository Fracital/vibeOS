/*
 * Copyright (C) 2015 David Herrmann <dh.herrmann@gmail.com>
 * Copyright (C) 2017, 2018 Christian Persch
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */
// VTE 0.76.6 src/parser.cc: host command and charset resolution.
// No skipped functions. The pointer out-parameters become return tuples.
import { Charset } from './parser-charset.ts';
import * as tables from './parser-charset-tables.ts';
import { Command, c01, esc, csi, dcs, sci } from './parser-seq.ts';

const first = (i: number) => i & 31;
const remaining = (i: number) => i >>> 5;
const emptyOrNone = (raw: number) => raw === 0x7e ? Charset.EMPTY : Charset.NONE;
const lookup = (raw: number, base: number, table: Uint8Array) => table[raw-base];
const makeCharset = (charset: number, slot: number) => charset | (slot << 16);

export function parseCharset94(raw: number, i: number): number {
	const rest = remaining(i);
	switch (first(i)) {
		case 0:
			if (rest === 0 && raw < 0x30 + tables.charset_graphic_94.length)
				return lookup(raw, 0x30, tables.charset_graphic_94);
			break;
		case 1: return Charset.DRCS;
		case 2:
			if (rest === 0 && raw >= 0x40 && raw < 0x40 + tables.charset_graphic_94_with_2_1.length)
				return lookup(raw, 0x40, tables.charset_graphic_94_with_2_1);
			break;
		case 3:
			if (rest === 0 && raw < 0x30 + tables.charset_graphic_94_with_2_2.length)
				return lookup(raw, 0x30, tables.charset_graphic_94_with_2_2);
			break;
		case 4: case 5: break;
		case 6:
			if (rest === 0 && raw < 0x30 + tables.charset_graphic_94_with_2_5.length)
				return lookup(raw, 0x30, tables.charset_graphic_94_with_2_5);
			break;
		case 7:
			if (rest === 0 && raw < 0x30 + tables.charset_graphic_94_with_2_6.length)
				return lookup(raw, 0x30, tables.charset_graphic_94_with_2_6);
			break;
	}
	return emptyOrNone(raw);
}

export function parseCharset94N(raw: number, i: number): number {
	const rest = remaining(i);
	switch (first(i)) {
		case 0:
			if (rest === 0 && raw < 0x30 + tables.charset_graphic_94_n.length)
				return lookup(raw, 0x30, tables.charset_graphic_94_n);
			break;
		case 1: return Charset.DRCS;
		case 2:
			if (rest === 0 && raw < 0x30 + tables.charset_graphic_94_n_with_2_1.length)
				return lookup(raw, 0x30, tables.charset_graphic_94_n_with_2_1);
			break;
	}
	return emptyOrNone(raw);
}

export function parseCharset96(raw: number, i: number): number {
	const rest = remaining(i);
	switch (first(i)) {
		case 0:
			if (rest === 0 && raw < 0x30 + tables.charset_graphic_96.length)
				return lookup(raw, 0x30, tables.charset_graphic_96);
			break;
		case 1: return Charset.DRCS;
	}
	return emptyOrNone(raw);
}

export function parseCharset96N(raw: number, i: number): number {
	if (first(i) === 1)
		return Charset.DRCS;
	return emptyOrNone(raw);
}

export function parseCharsetOcs(raw: number, i: number): number {
	const rest = remaining(i);
	switch (first(i)) {
		case 0:
			if (rest === 0 && raw >= 0x30 && raw < 0x30 + tables.charset_ocs.length)
				return lookup(raw, 0x30, tables.charset_ocs);
			break;
		case 1:
			if (rest === 0 && raw >= 0x30 && raw < 0x30 + tables.charset_ocs_with_2_0.length)
				return lookup(raw, 0x30, tables.charset_ocs_with_2_0);
			break;
		case 16:
			if (rest === 0 && raw >= 0x40 && raw < 0x40 + tables.charset_ocs_with_2_15.length)
				return lookup(raw, 0x40, tables.charset_ocs_with_2_15);
			break;
	}
	return Charset.NONE;
}

export function parseCharsetControl(raw: number, i: number): number {
	const rest = remaining(i);
	switch (first(i)) {
		case 2:
			if (rest === 0 && raw >= 0x40 && raw < 0x40 + tables.charset_control_c0.length)
				return lookup(raw, 0x40, tables.charset_control_c0);
			break;
		case 3:
			if (rest === 0 && raw >= 0x40 && raw < 0x40 + tables.charset_control_c1.length)
				return lookup(raw, 0x40, tables.charset_control_c1);
			break;
	}
	return emptyOrNone(raw);
}

export function parseHostEscape(raw: number, i: number): readonly [Command, number] {
	const i0 = first(i);
	switch (i0) {
		case 0: case 4:
			return [esc.get((raw-0x30) | ((i >>> 1) << 7))?.[0] ?? Command.NONE, Charset.NONE];
		case 1:
			if (remaining(i) === 0)
				return [Command.ACS, Charset.NONE];
			break;
		case 2: case 3:
			return [Command.CnD, makeCharset(parseCharsetControl(raw, i), i0-2)];
		case 5: {
			let rest = remaining(i);
			const i1 = first(rest);
			rest = remaining(rest);
			switch (i1) {
				case 0:
					if (raw === 0x40 || raw === 0x41 || raw === 0x42)
						return [Command.GnDMm, makeCharset(parseCharset94N(raw, rest), 0)];
					break;
				case 9: case 10: case 11: case 12:
					return [Command.GnDMm, makeCharset(parseCharset94N(raw, rest), i1-9)];
				case 13: break;
				case 14: case 15: case 16:
					return [Command.GnDMm, makeCharset(parseCharset96N(raw, rest), i1-13)];
			}
			break;
		}
		case 6: return [Command.DOCS, parseCharsetOcs(raw, remaining(i))];
		case 7:
			if (remaining(i) === 0)
				return [Command.IRR, Charset.NONE];
			break;
		case 8: break;
		case 9: case 10: case 11: case 12:
			return [Command.GnDm, makeCharset(parseCharset94(raw, remaining(i)), i0-9)];
		case 13: break;
		case 14: case 15: case 16:
			return [Command.GnDm, makeCharset(parseCharset96(raw, remaining(i)), i0-13)];
	}
	return [Command.NONE, Charset.NONE];
}

export function parseHostCsi(raw: number, i: number): Command {
	return csi.get((raw-0x40) | (i << 6))?.[0] ?? Command.NONE;
}

export function parseHostControl(raw: number): Command {
	return c01.get(raw)?.[0] ?? Command.NONE;
}

export function parseHostDcs(raw: number, i: number): readonly [Command, number] {
	return dcs.get((raw-0x40) | (i << 6)) ?? [Command.NONE, 0];
}

export function parseHostSci(raw: number): Command {
	return sci.get(raw-0x40)?.[0] ?? Command.NONE;
}
