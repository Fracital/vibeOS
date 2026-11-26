// VTE 0.76.6 src/color-triple.hh.
// Copyright (C) 2018 Christian Persch
// SPDX-License-Identifier: LGPL-3.0-or-later
// BigInt retains all 64 packed bits; JS number cannot represent this value.
export const DEFAULT_FG = 256;
export const DEFAULT_BG = 257;
const FORE_SHIFT = 0n;
const BACK_SHIFT = 25n;
const DECO_SHIFT = 50n;
const RGB_MASK = (r: number, g: number, b: number) => (1n << BigInt(r+g+b+1))-1n;
const FORE_MASK = RGB_MASK(8,8,8) << FORE_SHIFT;
const BACK_MASK = RGB_MASK(8,8,8) << BACK_SHIFT;
const DECO_MASK = RGB_MASK(4,5,4) << DECO_SHIFT;
export function init(fg = DEFAULT_FG, bg = DEFAULT_BG, dc = DEFAULT_FG): bigint {
	return (BigInt(fg) << FORE_SHIFT) | (BigInt(bg) << BACK_SHIFT) | (BigInt(dc) << DECO_SHIFT);
}
export function copy(ct: bigint): bigint { return ct; }
export function setFore(ct: bigint, fore: number): bigint { return BigInt.asUintN(64, (ct & ~FORE_MASK) | BigInt(fore) << FORE_SHIFT); }
export function setBack(ct: bigint, back: number): bigint { return BigInt.asUintN(64, (ct & ~BACK_MASK) | BigInt(back) << BACK_SHIFT); }
export function setDeco(ct: bigint, deco: number): bigint { return BigInt.asUintN(64, (ct & ~DECO_MASK) | BigInt(deco) << DECO_SHIFT); }
export function getFore(ct: bigint): number { return Number((ct >> FORE_SHIFT) & RGB_MASK(8,8,8)); }
export function getBack(ct: bigint): number { return Number((ct >> BACK_SHIFT) & RGB_MASK(8,8,8)); }
export function getDeco(ct: bigint): number { return Number((ct >> DECO_SHIFT) & RGB_MASK(4,5,4)); }
export function get(ct: bigint): [number, number, number] { return [getFore(ct), getBack(ct), getDeco(ct)]; }
