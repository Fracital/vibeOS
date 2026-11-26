/*
 * Copyright (C) 2015 David Herrmann <dh.herrmann@gmail.com>
 * Copyright (C) 2018 Christian Persch
 *
 * This library is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This library is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with this library.  If not, see <https://www.gnu.org/licenses/>.
 */

// VTE 0.76.6 src/parser-arg.hh. All functions translated.
// Pointer mutations return the updated packed value.
export const FLAG_VALUE = 1 << 16;
export const FLAG_NONFINAL = 1 << 17;
export const FLAG_MASK = FLAG_VALUE | FLAG_NONFINAL;
export const VALUE_MASK = 0xffff;
export const INIT_DEFAULT = 0;

export function init(value: number): number {
	return value === -1 ? INIT_DEFAULT : (value & VALUE_MASK) | FLAG_VALUE;
}

export function push(arg: number, c: number): number {
	let value = (arg & VALUE_MASK) * 10 + (c - 0x30);
	if (value > 0xffff)
		value = 0xffff;
	return value | FLAG_VALUE;
}

export function finish(arg: number, nonfinal = false): number {
	return nonfinal ? arg | FLAG_NONFINAL : arg;
}

export function refinish(arg: number, nonfinal = false): number {
	return nonfinal ? arg | FLAG_NONFINAL : arg & ~FLAG_NONFINAL;
}

export function started(arg: number): boolean { return Boolean(arg & FLAG_VALUE); }
export function isDefault(arg: number): boolean { return !(arg & FLAG_VALUE); }
export function nonfinal(arg: number): number { return arg & FLAG_NONFINAL; }
export function value(arg: number, defaultValue = -1): number {
	return arg & FLAG_VALUE ? arg & VALUE_MASK : defaultValue;
}
export function valueFinal(arg: number, defaultValue = -1): number {
	return (arg & FLAG_MASK) === FLAG_VALUE ? arg & VALUE_MASK : defaultValue;
}
