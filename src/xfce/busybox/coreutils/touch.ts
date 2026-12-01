// BusyBox 1.37.0, coreutils/touch.c (GPL-2.0-or-later).
// Copyright (C) 1999-2004 by Erik Andersen <andersen@codepoet.org>.
// FEATURE_TOUCH_SUSV3 is off: no -r, -d or -t, -a and -m are ignored,
// and the times are always "now" (utimensat with a NULL times array).
import { utimensat, open, errno } from '../runtime/libc.ts';
import { AT_FDCWD, AT_SYMLINK_NOFOLLOW, O_RDWR, O_CREAT } from '../runtime/syscalls.ts';
import { ENOENT } from '../runtime/errno.ts';
import { getopt32long, No_argument } from '../libbb/getopt32.ts';
import { go } from '../runtime/getopt.ts';
import { bb_simple_perror_msg } from '../libbb/perror_msg.ts';
import { xclose } from '../libbb/xfuncs_printf.ts';

const OPT_c = 1 << 0, OPT_h = 1 << 1;
const touch_longopts =
	'no-create\0' + No_argument + 'c' +
	'no-dereference\0' + No_argument + 'h';

export function touch_main(_argc: number, argv: string[]): number {
	let status = 0;
	const opts = getopt32long(argv, '^chfam\0-1', touch_longopts);
	for (const name of argv.slice(go.optind)) {
		const result = utimensat(AT_FDCWD, name, null, opts & OPT_h ? AT_SYMLINK_NOFOLLOW : 0);
		if (result !== 0) {
			if (errno() === ENOENT) {
				if (opts & OPT_c) continue;
				const fd = open(name, O_RDWR | O_CREAT, 0o666);
				if (fd >= 0) {
					xclose(fd);
					continue;
				}
			}
			status = 1;
			bb_simple_perror_msg(name);
		}
	}
	return status;
}
