// BusyBox 1.37.0, libbb/safe_write.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 Erik Andersen <andersen@codepoet.org>.
// All functions ported. Kernel negative errno replaces libc's errno and -1.

export type Write = (fd: number, bytes: Uint8Array) => Promise<number>;

// WASI errno used by the session kernel.
const EINTR = 27;

export async function safeWrite(write: Write, fd: number, bytes: Uint8Array): Promise<number> {
	let n;
	for (;;) {
		n = await write(fd, bytes);
		if (n >= 0 || n !== -EINTR) break;
	}
	return n;
}
