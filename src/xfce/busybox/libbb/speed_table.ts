// BusyBox 1.37.0, libbb/speed_table.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III <mjn3@codepoet.org>.
// All of it ported, with the musl Bxxx values of the Linux speeds.

import * as T from '../runtime/termios.ts';

const speeds: [number, number][] = [
	[T.B0, 0], [T.B50, 50], [T.B75, 75], [T.B110, 110], [T.B134, 134], [T.B150, 150], [T.B200, 200], [T.B300, 300],
	[T.B600, 600], [T.B1200, 1200], [T.B1800, 1800], [T.B2400, 2400], [T.B4800, 4800], [T.B9600, 9600],
	[T.B19200, 19200], [T.B38400, 38400 / 200 + 0x8000], [T.B57600, 57600 / 200 + 0x8000],
	[T.B115200, 115200 / 200 + 0x8000], [T.B230400, 230400 / 200 + 0x8000], [T.B460800, 460800 / 200 + 0x8000],
	[T.B576000, 576000 / 200 + 0x8000], [T.B921600, 921600 / 200 + 0x8000], [T.B1152000, 1152000 / 200 + 0x8000],
	[T.B500000, 500000 / 200 + 0x8000], [T.B1000000, 1000000 / 200 + 0x8000], [T.B1500000, 1500000 / 200 + 0x8000],
	[T.B2000000, 2000000 / 200 + 0x8000], [T.B2500000, 2500000 / 200 + 0x8000], [T.B3000000, 3000000 / 200 + 0x8000],
	[T.B3500000, 3500000 / 200 + 0x8000], [T.B4000000, 4000000 / 200 + 0x8000],
];

export function tty_baud_to_value(speed: number): number {
	for (const [s, v] of speeds) {
		if (speed === s) {
			if (v & 0x8000) return (v & 0x7fff) * 200;
			return v;
		}
	}
	return 0;
}

// (speed_t) -1 is 0xffffffff
export function tty_value_to_baud(value: number): number {
	for (const [s] of speeds) if (value >>> 0 === tty_baud_to_value(s)) return s;
	return 0xffffffff;
}
