// GNU coreutils 9.7, src/nproc.c (GPL-3.0-or-later).
// Copyright (C) 2009-2025 Free Software Foundation, Inc.
// Written by Giuseppe Scrivano.
import { NPROC_ALL, NPROC_CURRENT_OVERRIDABLE, ULONG_MAX, num_processors, type ProcessorCounts } from './nproc-lib';
import { ancillary, quote, version, type CommandResult } from './common';

function usage(status: number, message = ''): CommandResult {
	if (status) return { stdout: '', stderr: message + "Try 'nproc --help' for more information.\n", status };
	return { stderr: '', status, stdout: `Usage: nproc [OPTION]...
Print the number of processing units available to the current process,
which may be less than the number of online processors

      --all      print the number of installed processors
      --ignore=N  if possible, exclude N processing units
` + ancillary('nproc') };
}

export async function main(argv: readonly string[], counts: ProcessorCounts, env: Record<string, string> = {}): Promise<CommandResult> {
	let ignore = 0n;
	let mode = NPROC_CURRENT_OVERRIDABLE;
	const operands: string[] = [];
	const bad = (message: string) => usage(1, 'nproc: ' + message + '\n');
	const quoted = (value: string) => {
		const text = quote(value);
		return text === value ? "'" + value + "'" : text;
	};
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') { operands.push(...argv.slice(i + 1)); break; }
		if (!arg.startsWith('-') || arg === '-') {
			operands.push(arg);
			if (env.POSIXLY_CORRECT !== undefined) { operands.push(...argv.slice(i + 1)); break; }
			continue;
		}
		if (!arg.startsWith('--')) return bad(`invalid option -- '${arg[1]}'`);
		const equal = arg.indexOf('=');
		const name = arg.slice(2, equal < 0 ? undefined : equal);
		const option = ['all', 'ignore', 'help', 'version'].find(key => key.startsWith(name));
		if (!option) return bad(`unrecognized option '${arg}'`);
		if (option !== 'ignore' && equal >= 0) return bad(`option '--${option}' doesn't allow an argument`);
		switch (option) {
			case 'help': return usage(0);
			case 'version': return { stdout: version('nproc', 'Giuseppe Scrivano'), stderr: '', status: 0 };
			case 'all': mode = NPROC_ALL; break;
			case 'ignore': {
				const optarg = equal >= 0 ? arg.slice(equal + 1) : argv[++i];
				if (optarg === undefined) return bad("option '--ignore' requires an argument");
				if (!/^[\t\n\v\f\r ]*\+?\d+$/.test(optarg)) return { stdout: '', stderr: `nproc: invalid number: ${quoted(optarg)}\n`, status: 1 };
				const value = BigInt(optarg);
				ignore = value > ULONG_MAX ? ULONG_MAX : value;
				break;
			}
		}
	}
	if (operands.length) return bad(`extra operand ${quoted(operands[0])}`);
	let nproc = await num_processors(mode, counts, env);
	if (ignore < nproc) nproc -= ignore;
	else nproc = 1n;
	return { stdout: `${nproc}\n`, stderr: '', status: 0 };
}
