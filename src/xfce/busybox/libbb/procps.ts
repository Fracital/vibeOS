// BusyBox 1.37.0, libbb/procps.c (GPL-2.0-or-later).
// Copyright 1998 by Albert Cahalan; all rights reserved.
// Copyright (C) 2002 by Vladimir Oleynik <dzo@simtreas.ru>
// Ported so far: the id-to-name cache (clear_username_cache,
// get_cached_username, get_cached_groupname). The process scanner is not
// used by the configured applets (ps and top are off).
import { uid2uname_utoa, gid2group_utoa } from './bb_pwd.ts';

// USERNAME_MAX_SIZE is 32 - sizeof (uid_t): safe_strncpy keeps 27 bytes
const USERNAME_MAX_SIZE = 28;

let cache_user_group: Map<number, string>[] | null = null;

export function clear_username_cache(): void {
	cache_user_group = null;
}

function get_cached(user_group: number, id: number, x2x_utoa: (id: number) => string): string {
	if (!cache_user_group) cache_user_group = [new Map(), new Map()];
	const cp = cache_user_group[user_group];
	id >>>= 0;
	const hit = cp.get(id);
	if (hit !== undefined) return hit;
	let name = x2x_utoa(id);
	const nul = name.indexOf('\0');
	if (nul >= 0) name = name.slice(0, nul);
	name = name.slice(0, USERNAME_MAX_SIZE - 1);
	cp.set(id, name);
	return name;
}

export const get_cached_username = (uid: number): string => get_cached(0, uid, uid2uname_utoa);
export const get_cached_groupname = (gid: number): string => get_cached(1, gid, gid2group_utoa);
