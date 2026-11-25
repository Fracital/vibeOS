// BusyBox 1.37.0, libbb/full_write.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen <andersen@codepoet.org>.
// All functions ported. Return the last errno separately from count.

import { safeWrite, type Write } from './safe_write.ts';

export async function fullWrite(write: Write, fd: number, buf: Uint8Array): Promise<{ count: number; errno: number }> {
	let total = 0;
	let len = buf.length;
	while (len) {
		const cc = await safeWrite(write, fd, buf.subarray(total));
		if (cc < 0) return { count: total || -1, errno: -cc };
		total += cc;
		len -= cc;
	}
	return { count: total, errno: 0 };
}
