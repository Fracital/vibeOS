// GNU coreutils 9.7 src/install.c (GPL-3.0-or-later).
// Copyright (C) 1989-2025 Free Software Foundation, Inc.
// Written by David MacKenzie.
// Source-order comparison functions. The copy.c engine is not yet ported.
export interface InstallStat {
	mode: number;
	size: bigint;
	uid: number;
	gid: number;
}
export interface InstallComparisonIO {
	stat(path: string): Promise<InstallStat>;
	lstat(path: string): Promise<InstallStat>;
	open(path: string): Promise<number>;
	full_read(fd: number, length: number): Promise<Uint8Array>;
	close(fd: number): Promise<void>;
	getuid(): Promise<number>;
	getgid(): Promise<number>;
	getfilecon_raw?(path: string): Promise<string>;
}

export async function have_same_content(a_fd: number, b_fd: number, io: InstallComparisonIO): Promise<boolean> {
	const CMP_BLOCK_SIZE = 4096;
	try {
		for (;;) {
			const a_buff = await io.full_read(a_fd, CMP_BLOCK_SIZE);
			if (a_buff.length === 0) return true;
			const b_buff = await io.full_read(b_fd, CMP_BLOCK_SIZE);
			if (a_buff.length !== b_buff.length) return false;
			if (a_buff.some((value, index) => value !== b_buff[index])) return false;
		}
	} catch { return false; }
}

export function extra_mode(input: number): boolean {
	const mask = 0o777 | 0o170000;
	return !!(input & ~mask);
}

export async function need_copy(src_name: string, dest_name: string, mode: number, owner_id: number, group_id: number, preserve_security_context: boolean, io: InstallComparisonIO): Promise<boolean> {
	if (extra_mode(mode)) return true;
	try {
		const src_sb = await io.stat(src_name);
		const dest_sb = await io.lstat(dest_name);
		if ((src_sb.mode & 0o170000) !== 0o100000 || (dest_sb.mode & 0o170000) !== 0o100000 || extra_mode(src_sb.mode) || extra_mode(dest_sb.mode)) return true;
		if (src_sb.size !== dest_sb.size || (dest_sb.mode & 0o7777) !== mode) return true;
		if (dest_sb.uid !== (owner_id === -1 ? await io.getuid() : owner_id)) return true;
		if (dest_sb.gid !== (group_id === -1 ? await io.getgid() : group_id)) return true;
		if (preserve_security_context && io.getfilecon_raw && await io.getfilecon_raw(src_name) !== await io.getfilecon_raw(dest_name)) return true;
		const src_fd = await io.open(src_name);
		try {
			const dest_fd = await io.open(dest_name);
			try { return !await have_same_content(src_fd, dest_fd, io); }
			finally { await io.close(dest_fd).catch(() => {}); }
		} finally { await io.close(src_fd).catch(() => {}); }
	} catch { return true; }
}
