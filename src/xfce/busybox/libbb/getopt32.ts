// BusyBox 1.37.0, libbb/getopt32.c (GPL-2.0-or-later).
// Copyright (C) 2003-2005 Vladimir Oleynik <dzo@simtreas.ru>
// LONG_OPTS is on. The C varargs are reference cells: { v: string | null }
// for an optarg, { v: number } for "o:+" and counters, { v: string[] } for
// "o:*" lists. APPLET_OPTS and LONGOPTS keep the C layout, NULs included
// ("^opts\0complementary", "name\0" has_arg val).
import { getopt_long, go, no_argument } from '../runtime/getopt.ts';
import type { Option } from '../runtime/getopt.ts';
import { bb_show_usage } from './appletlib.ts';
import { bb_error_msg_and_die } from './verror_msg.ts';
import { xatoi_positive } from './xatonum.ts';

export const bb_argv_dash = ['-'];

const PARAM_STRING = 0, PARAM_LIST = 1, PARAM_INT = 2;

export interface OptRef {
	v: unknown;
}

interface Complementary {
	opt_char: number;
	param_type: number;
	switch_on: number;
	switch_off: number;
	incongruously: number;
	requires: number;
	optarg: OptRef | null;
	counter: { v: number } | null;
}

export const g32 = { option_mask32: 0 };

// No_argument, Required_argument, Optional_argument of the long option strings
export const No_argument = '\0', Required_argument = '\x01', Optional_argument = '\x02';

const cstr = (s: string, at: number): string => {
	const nul = s.indexOf('\0', at);
	return nul < 0 ? s.slice(at) : s.slice(at, nul);
};
const at = (s: string, i: number): number => (i < s.length ? s.charCodeAt(i) & 0xff : 0);

function vgetopt32(argv: string[], applet_opts: string, applet_long_options: string | null, p: OptRef[]): number {
	let pi = 0;
	const next = (): OptRef => p[pi++];
	let flags = 0;
	let requires = 0;
	const complementary: Complementary[] = [];
	const blank = (): Complementary => ({ opt_char: 0, param_type: PARAM_STRING, switch_on: 0, switch_off: 0, incongruously: 0, requires: 0, optarg: null, counter: null });
	for (let i = 0; i < 33; i++) complementary.push(blank());
	let min_arg = 0;
	let max_arg = -1;

	let opt_complementary: string | null = null;
	let opts = cstr(applet_opts, 0);
	if (opts[0] === '^') {
		opts = opts.slice(1);
		opt_complementary = cstr(applet_opts, opts.length + 2);
	}
	const dont_die_flag = opts[0];
	if (dont_die_flag === '!') opts = opts.slice(1);
	// "o:+" and "o:*" lose their marker before getopt sees the string
	let s = 0;
	if (opts[0] === '+' || opts[0] === '-') s++;
	let c = 0;
	let k = 0;
	while (s < opts.length) {
		if (c >= 32) break;
		const on_off = complementary[k];
		on_off.opt_char = at(opts, s);
		on_off.switch_on = (1 << c) >>> 0;
		if (opts[++s] === ':') {
			on_off.optarg = next();
			if (opts[s + 1] === '+' || opts[s + 1] === '*') {
				on_off.param_type = opts[s + 1] === '+' ? PARAM_INT : PARAM_LIST;
				opts = opts.slice(0, s + 1) + opts.slice(s + 2);
			}
			while (opts[++s] === ':') continue;
		}
		k++;
		c++;
	}

	let long_options: Option[] = [];
	if (applet_long_options) {
		let optstr = 0;
		while (at(applet_long_options, optstr)) {
			const name = cstr(applet_long_options, optstr);
			optstr += name.length + 1;
			const has_arg = at(applet_long_options, optstr++);
			const val = at(applet_long_options, optstr++);
			long_options.push({ name, has_arg, val });
		}
		for (const l_o of long_options) {
			let j = 0;
			let found = false;
			for (; complementary[j].opt_char; j++) {
				if (complementary[j].opt_char === l_o.val) {
					found = true;
					break;
				}
			}
			if (found) continue;
			if (c >= 32) break;
			const on_off = complementary[j];
			on_off.opt_char = l_o.val;
			on_off.switch_on = (1 << c) >>> 0;
			if (l_o.has_arg !== no_argument) on_off.optarg = next();
			c++;
		}
	}

	const find = (ch: number): Complementary | null => {
		for (let j = 0; complementary[j].opt_char; j++) if (complementary[j].opt_char === ch) return complementary[j];
		return null;
	};

	if (opt_complementary != null) {
		const t = opt_complementary;
		for (let i = 0; i < t.length; i++) {
			if (t[i] === ':') continue;
			const cc = at(t, i + 1);
			if (t[i] === '?') {
				if (cc < 48 || cc > 57) {
					// SHOW_USAGE_IF_ERROR: not used by the code below
				} else {
					max_arg = cc - 48;
					i++;
				}
				continue;
			}
			if (t[i] === '-') {
				if (cc >= 48 && cc <= 57) {
					min_arg = cc - 48;
					i++;
				}
				continue;
			}
			if (t[i] === '=') {
				min_arg = max_arg = cc - 48;
				i++;
				continue;
			}
			const on_off = find(at(t, i));
			if (!on_off) bb_error_msg_and_die('NO OPT %c!', at(t, i));
			if (cc === 58 && at(t, i + 2) === 58) {
				on_off.param_type = PARAM_LIST;
				continue;
			}
			if (cc === 43 && (at(t, i + 2) === 58 || at(t, i + 2) === 0)) {
				on_off.param_type = PARAM_INT;
				i++;
				continue;
			}
			if (cc === 58 || cc === 0) {
				requires |= on_off.switch_on;
				continue;
			}
			if (cc === 45 && (at(t, i + 2) === 58 || at(t, i + 2) === 0)) {
				flags |= on_off.switch_on;
				on_off.incongruously |= on_off.switch_on;
				i++;
				continue;
			}
			if (cc === at(t, i)) {
				on_off.counter = next() as { v: number };
				i++;
			}
			const pair = on_off;
			let which: 'switch_on' | 'requires' | 'switch_off' | 'incongruously' = 'switch_on';
			for (i++; i < t.length && t[i] !== ':'; i++) {
				if (t[i] === '?') {
					which = 'requires';
				} else if (t[i] === '-') {
					which = which === 'switch_off' ? 'incongruously' : 'switch_off';
				} else {
					const o = find(at(t, i));
					if (o) pair[which] = (pair[which] | o.switch_on) >>> 0;
				}
			}
			i--;
		}
	}

	go.optind = 0;
	const argc = argv.length;
	let error = false;
	for (;;) {
		let ch = getopt_long(argc, argv, opts, long_options, null);
		if (ch === -1) break;
		ch &= 0xff;
		const on_off = find(ch);
		if (!on_off) {
			error = true;
			break;
		}
		if (flags & on_off.incongruously) {
			error = true;
			break;
		}
		const trigger = on_off.switch_on & on_off.switch_off;
		flags &= ~(on_off.switch_off ^ trigger);
		flags |= on_off.switch_on ^ trigger;
		flags ^= trigger;
		if (on_off.counter) on_off.counter.v++;
		if (go.optarg != null) {
			if (on_off.param_type === PARAM_LIST) {
				(on_off.optarg!.v as string[]).push(go.optarg);
			} else if (on_off.param_type === PARAM_INT) {
				on_off.optarg!.v = xatoi_positive(go.optarg);
			} else if (on_off.optarg) {
				on_off.optarg.v = go.optarg;
			}
		}
	}
	if (!error) {
		for (let j = 0; complementary[j].opt_char; j++) {
			const on_off = complementary[j];
			if (on_off.requires && (flags & on_off.switch_on) && (flags & on_off.requires) === 0) {
				error = true;
				break;
			}
		}
	}
	if (!error && requires && (flags & requires) === 0) error = true;
	if (!error) {
		const left = argc - go.optind;
		if (left < min_arg || (max_arg >= 0 && left > max_arg)) error = true;
	}
	if (!error) {
		g32.option_mask32 = flags >>> 0;
		return flags >>> 0;
	}
	if (dont_die_flag !== '!') bb_show_usage();
	return 0xffffffff;
}

export function getopt32(argv: string[], applet_opts: string, ...p: OptRef[]): number {
	return vgetopt32(argv, applet_opts, null, p);
}

export function getopt32long(argv: string[], applet_opts: string, longopts: string, ...p: OptRef[]): number {
	return vgetopt32(argv, applet_opts, longopts, p);
}
