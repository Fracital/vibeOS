// BusyBox 1.37.0, coreutils/whoami.c (GPL-2.0-or-later).
// Copyright (C) 2000 Edward Betts.
import { geteuid, getpwuid } from '../runtime/libc.ts';
import { puts, fflush } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg_and_die } from '../libbb/verror_msg.ts';

export function whoami_main(argc: number, _argv: string[]): number {
	if (argc > 1) bb_show_usage();
	const uid = geteuid();
	const user = getpwuid(uid);
	if (!user) bb_error_msg_and_die('unknown uid %u', uid);
	puts(user.pw_name);
	return fflush(null);
}
