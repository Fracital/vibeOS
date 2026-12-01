// GNU findutils 4.10.0, find/fstype.c: the file system type of a file,
// for -fstype and -printf %F.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import type { Bytes, Stat } from './system';
import type { Find } from './defs';

// The type of the file system holding STATP, cached for the last device.
// An unknown type is not cached.
export async function filesystem_type(f: Find, statp: Stat, path: Bytes): Promise<Bytes> {
	if (f.fstype_cache && f.fstype_cache.dev === statp.dev) return f.fstype_cache.type;
	let type: Bytes | null;
	try { type = await f.sys.fstype(path, statp); } catch { type = null; }
	if (type === null || type === 'unknown') {
		f.fstype_cache = null;
		return 'unknown';
	}
	f.fstype_cache = { dev: statp.dev, type };
	return type;
}

// False when no mounted file system has type NAME, so -fstype NAME can
// never match (used at -O2 and above).
export async function is_used_fs_type(f: Find, name: Bytes): Promise<boolean> {
	if (name === 'afs') return true;
	let types: Bytes[];
	try { types = await f.sys.mountedTypes(); } catch { return true; }
	return types.includes(name);
}
