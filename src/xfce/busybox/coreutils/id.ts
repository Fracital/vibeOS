// BusyBox 1.37.0, coreutils/id.c (GPL-2.0-or-later).
// Copyright (C) 2000 Randolph Chung; (C) 2008 Tito Ragusa.
// GROUPS, SELINUX and DESKTOP are off.
import { getuid, geteuid, getgid, getegid, getgroups, getgrouplist, getpwnam, getpwuid, getgrgid } from '../runtime/libc.ts';
import { getopt_long, go } from '../runtime/getopt.ts';
import { stdout, fputs, putchar, fflush } from '../runtime/stdio.ts';
import { bb_show_usage } from '../libbb/appletlib.ts';
import { bb_error_msg_and_die } from '../libbb/verror_msg.ts';
import { bb_simple_perror_msg_and_die } from '../libbb/perror_msg.ts';

const PRINT_REAL = 1, NAME_NOT_NUMBER = 2, JUST_USER = 4, JUST_GROUP = 8, JUST_ALL_GROUPS = 16;

export function id_main(argc: number, argv: string[]): number {
	let opt = 0;
	go.optind = 0;
	for (;;) {
		const c = getopt_long(argc, argv, 'rnugG', null);
		if (c === -1) break;
		const bit = 'rnugG'.indexOf(String.fromCharCode(c));
		if (bit < 0) bb_show_usage();
		opt |= 1 << bit;
	}
	const which = opt & (JUST_USER | JUST_GROUP | JUST_ALL_GROUPS);
	if (argc - go.optind > 1 || (which & (which - 1)) || (!which && opt)) bb_show_usage();
	const username = argv[go.optind];
	let ruid: number, euid: number, rgid: number, egid: number;
	if (username !== undefined) {
		const p = getpwnam(username);
		if (!p) bb_error_msg_and_die('unknown user %s', username);
		euid = ruid = p.pw_uid;
		egid = rgid = p.pw_gid;
	} else {
		euid = geteuid(); ruid = getuid();
		egid = getegid(); rgid = getgid();
	}
	let status = 0;
	const print_common = (id: number, name: string | undefined, prefix: string | null): void => {
		if (prefix) fputs(prefix, stdout);
		if (!(opt & NAME_NOT_NUMBER) || name === undefined) fputs(String(id >>> 0), stdout);
		if (!opt || (opt & NAME_NOT_NUMBER)) {
			if (name !== undefined) fputs(opt ? name : '(' + name + ')', stdout);
			else if (opt) status |= 1;
		}
	};
	const print_user = (id: number, prefix: string | null) => print_common(id, getpwuid(id)?.pw_name, prefix);
	const print_group = (id: number, prefix: string | null) => print_common(id, getgrgid(id)?.gr_name, prefix);
	if (!opt || (opt & JUST_ALL_GROUPS)) {
		if (!opt) {
			print_user(ruid, 'uid=');
			print_group(rgid, ' gid=');
			if (euid !== ruid) print_user(euid, ' euid=');
			if (egid !== rgid) print_group(egid, ' egid=');
		} else {
			print_group(rgid, null);
			if (egid !== rgid) print_group(egid, ' ');
		}
		const groups: number[] = [];
		let n: number;
		if (username !== undefined) {
			const count = { value: 64 };
			if (getgrouplist(username, rgid, groups, count) < 0) getgrouplist(username, rgid, groups, count);
			n = count.value;
		} else {
			n = getgroups(64, groups);
			if (n < 0) n = getgroups(getgroups(0, groups), groups);
		}
		if (n > 0) {
			let prefix = ' groups=';
			for (let i = 0; i < n; i++) {
				if (opt && (groups[i] === rgid || groups[i] === egid)) continue;
				print_group(groups[i], opt ? ' ' : prefix);
				prefix = ',';
			}
		} else if (n < 0) return 1;
	} else if (opt & PRINT_REAL) {
		euid = ruid;
		egid = rgid;
	}
	if (opt & JUST_USER) print_user(euid, null);
	else if (opt & JUST_GROUP) print_group(egid, null);
	putchar(10);
	if (fflush(stdout)) bb_simple_perror_msg_and_die('standard output');
	return status;
}
