// xfce4-panel e801d6e2, plugins/clock/clock-binary.c.
// Copyright (C) 2007-2010 Nick Schermer <nick@xfce.org>.
// GPL-2.0-or-later. Worker bit table; pending property/lifecycle binding,
// sizing and drawing as DOM/CSS (no canvas for binary mode).

export enum BinaryMode {
	Decimal, Sexagesimal, BinaryTime
}

export interface ClockFields {
	hour: number;
	minute: number;
	second: number;
}

export function algoValue(time: ClockFields, seconds: boolean): number {
	let n = time.hour * 100 + time.minute;
	if (seconds) n = n * 100 + time.second;
	return n;
}

export function drawTrueBinary(time: ClockFields, seconds: boolean, rows: number, cols: number): number {
	let table = 0;
	const n = algoValue(time, seconds);
	for (let row = 0, p = 1; row < rows; row++, p *= 100) {
		const ticks = Math.trunc(n / p) % 100;
		table |= ticks << (row * cols);
	}
	return table;
}

export function drawBinary(time: ClockFields, seconds: boolean, rows: number, cols: number): number {
	let table = 0;
	const n = algoValue(time, seconds);
	for (let col = 0, p = 1; col < cols; col++, p *= 10) {
		const ticks = Math.trunc(n / p) % 10;
		for (let row = 0; row < rows; row++) {
			if (ticks & (1 << row)) table |= 1 << (row * cols + col);
		}
	}
	return table;
}

export function drawBinaryTime(time: ClockFields, seconds: boolean): number {
	const n = time.hour * 60 * 60 + time.minute * 60 + time.second;
	let table = Math.trunc(n * 512 / 675);
	if (!seconds) table >>= 8;
	return table;
}

export function getCols(mode: BinaryMode, seconds: boolean): number {
	let cols = 1;
	switch (mode) {
		case BinaryMode.Decimal: cols = seconds ? 6 : 4; break;
		case BinaryMode.Sexagesimal: cols = 6; break;
		case BinaryMode.BinaryTime: cols = 4; break;
	}
	return cols;
}

export function getRows(mode: BinaryMode, seconds: boolean): number {
	let rows = 1;
	switch (mode) {
		case BinaryMode.Decimal: rows = 4; break;
		case BinaryMode.Sexagesimal: rows = seconds ? 3 : 2; break;
		case BinaryMode.BinaryTime: rows = seconds ? 4 : 2; break;
	}
	return rows;
}
