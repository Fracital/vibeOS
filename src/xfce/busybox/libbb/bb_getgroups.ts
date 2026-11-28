// BusyBox 1.37.0, libbb/bb_getgroups.c (GPL-2.0-or-later).
// Copyright (C) 2016 Denys Vlasenko.
// All of it ported: the group list (vibeos-user.c's getgroups ()).

import { getgroups, errno } from '../runtime/libc.ts';
import { EINVAL } from '../runtime/errno.ts';
import { bb_simple_perror_msg_and_die } from './perror_msg.ts';

export function bb_getgroups(): number[] {
	let n = 32;
	for (;;) {
		const list: number[] = [];
		n = getgroups(n, list);
		if (n >= 0) return list.slice(0, n);
		if (errno() === EINVAL) {
			n = getgroups(0, list);
			continue;
		}
		bb_simple_perror_msg_and_die('getgroups');
	}
}
