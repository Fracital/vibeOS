// BusyBox 1.37.0, libbb/single_argv.c (GPL-2.0-or-later).
// Copyright (C) 2009 Denys Vlasenko.
// All of it ported: the returned array is argv advanced past argv[0]
// and one "--".
import { bb_show_usage } from './appletlib.ts';

export function skip_dash_dash(argv: string[]): string[] {
	argv = argv.slice(1);
	if (argv[0] !== undefined && argv[0][0] === '-' && argv[0][1] === '-' && (argv[0].length === 2 || argv[0][2] === '\0')) argv = argv.slice(1);
	return argv;
}

export function single_argv(argv: string[]): string {
	argv = skip_dash_dash(argv);
	if (argv[0] === undefined || argv[1] !== undefined) bb_show_usage();
	return argv[0];
}
