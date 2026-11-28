// BusyBox 1.37.0, libbb/appletlib.c (GPL-2.0-or-later).
// Copyright (C) tons of folks; based in part on code from sash,
// Copyright (c) 1999 by David I. Bell.
// Ported for the shipped configuration (multi-call binary, BUSYBOX on,
// SHOW_USAGE and FEATURE_VERBOSE_USAGE on, FEATURE_COMPRESS_USAGE off,
// NOMMU, LONG_OPTS): string_array_len, bb_show_usage, find_applet_by_name,
// lbb_prepare, applet_name, re_execed, busybox_main, show_usage_if_dash_dash_help,
// run_applet_no_and_exit, run_applet_and_exit, main.
// Excluded (config off): FEATURE_SUID, FEATURE_SUID_CONFIG and
// parse_config_file, FEATURE_INSTALLER and install_links, embedded
// scripts (NUM_SCRIPTS 0), FEATURE_INDIVIDUAL, LOCALE_SUPPORT,
// set_task_comm (prctl (PR_SET_NAME) is ENOSYS in busybox.wasm).

import { applet_names, applet_names_c, applet_nameofs, usage_messages, NUM_APPLETS, KNOWN_APPNAME_OFFSETS } from '../applets/applet_tables.ts';
import { applet_main } from '../applets/applets.ts';
import { G } from './default_error_retval.ts';
import { xfunc_die } from './xfunc_die.ts';
import { full_write2_str, get_terminal_width } from './xfuncs.ts';
import { bb_banner } from './messages.ts';
import { bb_basename, bb_get_last_path_component_nostrip } from './get_last_path_component.ts';
import { dup2, exit } from '../runtime/libc.ts';

export const app = { applet_name: '', re_execed: false };

export function string_array_len(argv: string[]): number {
	return argv.length;
}

export function bb_show_usage(): never {
	const ap = find_applet_by_name(app.applet_name);
	if (ap < 0) xfunc_die();
	const p = usage_messages[ap];
	full_write2_str(bb_banner);
	full_write2_str(' multi-call binary.\n');
	if (p[0] === '\b') {
		full_write2_str('\nNo help available\n');
	} else {
		full_write2_str('\nUsage: ');
		full_write2_str(app.applet_name);
		if (p.length) {
			if (p[0] !== '\n') full_write2_str(' ');
			full_write2_str(p);
		}
		full_write2_str('\n');
	}
	return xfunc_die();
}

// strcmp () of C strings (unsigned bytes)
function strcmp(a: string, b: string): number {
	const n = Math.min(a.length, b.length);
	for (let i = 0; i < n; i++) {
		const d = a.charCodeAt(i) - b.charCodeAt(i);
		if (d) return d;
	}
	return a.length - b.length;
}

export function find_applet_by_name(name: string): number {
	const nul = name.indexOf('\0');
	if (nul >= 0) name = name.slice(0, nul);
	let p = 0;
	let i = NUM_APPLETS * (KNOWN_APPNAME_OFFSETS - 1);
	for (let j = applet_nameofs.length - 1; j >= 0; j--) {
		const pp = applet_nameofs[j];
		const at = applet_names_c.indexOf('\0', pp);
		if (strcmp(name, applet_names_c.slice(pp, at)) >= 0) {
			p = pp;
			break;
		}
		i -= NUM_APPLETS;
	}
	i = Math.floor(i / KNOWN_APPNAME_OFFSETS);
	const names = applet_names_c;
	while (names[p] !== '\0') {
		let j;
		for (j = 0; names[p] === (name[j] ?? '\0'); ++j) {
			if (names[p++] === '\0') return i;
		}
		if (names.charCodeAt(p) > (j < name.length ? name.charCodeAt(j) : 0)) break;
		while (names[p++] !== '\0') continue;
		i++;
	}
	return -1;
}

export function lbb_prepare(applet: string): void {
	app.applet_name = applet;
}

function busybox_main(argv: string[]): number {
	if (argv.length < 2) {
		const output_width0 = get_terminal_width(2);
		dup2(1, 2);
		full_write2_str(bb_banner);
		full_write2_str(' multi-call binary.\n');
		full_write2_str(
			'BusyBox is copyrighted by many authors between 1998-2015.\n' +
			'Licensed under GPLv2. See source distribution for detailed\n' +
			'copyright notices.\n' +
			'\n' +
			'Usage: busybox [function [arguments]...]\n' +
			'   or: busybox --list\n' +
			'   or: function [arguments]...\n' +
			'\n' +
			'\tBusyBox is a multi-call binary that combines many common Unix\n' +
			'\tutilities into a single executable.  Most people will create a\n' +
			'\tlink to busybox for each function they wish to use and BusyBox\n' +
			'\twill act like whatever it was invoked as.\n' +
			'\n' +
			'Currently defined functions:\n',
		);
		let col = 0;
		const output_width = output_width0 - 1;
		for (const a of applet_names) {
			const len2 = a.length + 2;
			if (col >= output_width - len2) {
				full_write2_str(',\n');
				col = 0;
			}
			if (col === 0) {
				col = 6;
				full_write2_str('\t');
			} else {
				full_write2_str(', ');
			}
			full_write2_str(a);
			col += len2;
		}
		full_write2_str('\n');
		return 0;
	}
	if (argv[1].startsWith('--list')) {
		dup2(1, 2);
		for (const a of applet_names) {
			full_write2_str(a);
			full_write2_str('\n');
		}
		return 0;
	}
	if (argv[1] === '--help') {
		if (argv.length < 3) return busybox_main([argv[0]]);
		// convert to "<applet> --help"
		argv = [argv[2], argv[1]];
		app.applet_name = argv[0];
		if (find_applet_by_name(app.applet_name) >= 0) {
			G.xfunc_error_retval = 0;
			bb_show_usage();
		}
	} else {
		argv = argv.slice(1);
		app.applet_name = bb_get_last_path_component_nostrip(argv[0]);
	}
	return run_applet_and_exit(app.applet_name, argv);
}

const APPLET_NO = (n: string): number => applet_names.indexOf(n);

export function show_usage_if_dash_dash_help(applet_no: number, argv: string[]): void {
	if (applet_no !== APPLET_NO('test') && applet_no !== APPLET_NO('true') && applet_no !== APPLET_NO('false') &&
		applet_no !== APPLET_NO('echo') && argv[0][0] !== '[') {
		if (argv.length > 1 && argv[1] === '--help') {
			G.xfunc_error_retval = 0;
			bb_show_usage();
		}
	}
}

export function run_applet_no_and_exit(applet_no: number, name: string, argv: string[]): never {
	app.applet_name = name;
	show_usage_if_dash_dash_help(applet_no, argv);
	const main = applet_main[applet_no];
	if (main == null) {
		// not ported yet: the port says so instead of behaving differently
		full_write2_str(app.applet_name);
		full_write2_str(': applet not ported to the JS BusyBox yet\n');
		return exit(127);
	}
	G.xfunc_error_retval = main(argv.length, argv) & 0xff;
	return xfunc_die();
}

function run_applet_and_exit(name: string, argv: string[]): never {
	if (name.startsWith('busybox')) exit(busybox_main(argv));
	const applet = find_applet_by_name(name);
	if (applet >= 0) run_applet_no_and_exit(applet, name, argv);
	full_write2_str(app.applet_name);
	full_write2_str(': applet not found\n');
	return exit(127);
}

export function main(argv: string[]): number {
	// NOMMU re-exec trick sets high-order bit in first byte of name
	if (argv[0].charCodeAt(0) & 0x80) {
		app.re_execed = true;
		argv[0] = String.fromCharCode(argv[0].charCodeAt(0) & 0x7f) + argv[0].slice(1);
	}
	lbb_prepare('busybox');
	let applet_name = argv[0];
	if (applet_name[0] === '-') applet_name = applet_name.slice(1);
	app.applet_name = bb_basename(applet_name);
	run_applet_and_exit(app.applet_name, argv);
}
