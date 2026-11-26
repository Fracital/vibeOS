// VTE 0.76.6 src/attr.hh.
// Copyright (C) 2018, 2019 Christian Persch
// SPDX-License-Identifier: LGPL-3.0-or-later
export const ShellIntegrationMode = { NORMAL: 0, PROMPT: 1, COMMAND: 2 } as const;
export const COLUMNS = 15;
export const FRAGMENT = 1 << 4;
export const BOLD = 1 << 5;
export const ITALIC = 1 << 6;
export const UNDERLINE = 7 << 7;
export const STRIKETHROUGH = 1 << 10;
export const OVERLINE = 1 << 11;
export const REVERSE = 1 << 12;
export const BLINK = 1 << 13;
export const DIM = 1 << 14;
export const INVISIBLE = 1 << 15;
export const SHELLINTEGRATION = 3 << 16;
export const BOXED = (1 << 31) >>> 0;
export const ALL_MASK = BOLD | ITALIC | UNDERLINE | STRIKETHROUGH | OVERLINE | REVERSE | BLINK | INVISIBLE;
export const DEFAULT = 1;

export function setBool(attr: number, mask: number, value: boolean): number {
	return (value ? attr | mask : attr & ~mask) >>> 0;
}
export function setValue(attr: number, mask: number, shift: number, value: number): number {
	return ((attr & ~mask) | ((value << shift) & mask)) >>> 0;
}
export function getBool(attr: number, shift: number): boolean {
	return Boolean((attr >>> shift) & 1);
}
export function getValue(attr: number, valueMask: number, shift: number): number {
	return (attr >>> shift) & valueMask;
}
