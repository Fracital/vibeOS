// GNU coreutils 9.7, src/realpath.c (GPL-3.0-or-later).
// Copyright (C) 2011-2025 Free Software Foundation, Inc.
// Written by Padraig Brady. POSIX guest FS adapter instead of libc.
import { CAN_ALL_BUT_LAST, CAN_EXISTING, CAN_MISSING, CAN_MODE_MASK, CAN_NOLINKS, canonicalize_filename_mode, errno, errorCode, type CanonicalFs } from './canonicalize';
import { relpath } from './relpath';
import { ancillary, quote, reasons, version, type CommandResult } from './common';

interface State { verbose: boolean; logical: boolean; use_nuls: boolean; can_relative_to?: string; can_relative_base?: string }
const longopts: Record<string, string> = {
	'canonicalize-existing': 'e', 'canonicalize-missing': 'm', 'relative-to': 'relative-to', 'relative-base': 'relative-base',
	quiet: 'q', strip: 's', 'no-symlinks': 's', zero: 'z', logical: 'L', physical: 'P', help: 'help', version: 'version',
};

function usage(status: number, message = ''): CommandResult {
	if (status) return { stdout: '', stderr: message + "Try 'realpath --help' for more information.\n", status };
	return { stderr: '', status, stdout: `Usage: realpath [OPTION]... FILE...
Print the resolved absolute file name;
all but the last component must exist

  -e, --canonicalize-existing  all components of the path must exist
  -m, --canonicalize-missing   no path components need exist or be a directory
  -L, --logical                resolve '..' components before symlinks
  -P, --physical               resolve symlinks as encountered (default)
  -q, --quiet                  suppress most error messages
      --relative-to=DIR        print the resolved path relative to DIR
      --relative-base=DIR      print absolute paths unless paths below DIR
  -s, --strip, --no-symlinks   don't expand symlinks
  -z, --zero                   end each output line with NUL, not newline
` + ancillary('realpath') };
}

async function realpath_canon(fs: CanonicalFs, state: State, fname: string, can_mode: number): Promise<string> {
	let can_fname = await canonicalize_filename_mode(fs, fname, can_mode);
	if (state.logical) {
		can_mode &= ~CAN_NOLINKS;
		can_fname = await canonicalize_filename_mode(fs, can_fname, can_mode);
	}
	return can_fname;
}

function path_prefix(prefix: string, path: string): boolean {
	if (prefix === '/') return !path.startsWith('//');
	if (prefix === '//') return path.startsWith('//');
	return path === prefix || path.startsWith(prefix + '/');
}

async function isdir(fs: CanonicalFs, path: string): Promise<boolean> {
	return (await fs.stat(path)).isDirectory;
}

function diagnostic(fname: string, error: unknown): string {
	const code = errorCode(error);
	return `realpath: ${quote(fname)}: ${reasons[code] ?? code}\n`;
}

async function process_path(fs: CanonicalFs, state: State, fname: string, can_mode: number, result: CommandResult): Promise<boolean> {
	let can_fname: string;
	try { can_fname = await realpath_canon(fs, state, fname, can_mode); }
	catch (error) {
		if (state.verbose) result.stderr += diagnostic(fname, error);
		return false;
	}
	if (state.can_relative_to && !(state.can_relative_base && !path_prefix(state.can_relative_base, can_fname)))
		can_fname = relpath(can_fname, state.can_relative_to) ?? can_fname;
	result.stdout += can_fname + (state.use_nuls ? '\0' : '\n');
	return true;
}

export async function main(argv: readonly string[], fs: CanonicalFs, env: Record<string, string> = {}): Promise<CommandResult> {
	let ok = true;
	let can_mode = CAN_ALL_BUT_LAST;
	let relative_to: string | undefined;
	let relative_base: string | undefined;
	const state: State = { verbose: true, logical: false, use_nuls: false };
	const operands: string[] = [];
	const bad = (message: string) => usage(1, 'realpath: ' + message + '\n');
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === '--') { operands.push(...argv.slice(i + 1)); break; }
		if (!arg.startsWith('-') || arg === '-') {
			operands.push(arg);
			if (env.POSIXLY_CORRECT !== undefined) { operands.push(...argv.slice(i + 1)); break; }
			continue;
		}
		let options: string[];
		let optarg: string | undefined;
		if (arg.startsWith('--')) {
			const equal = arg.indexOf('=');
			const name = arg.slice(2, equal < 0 ? undefined : equal);
			const candidates = Object.keys(longopts).filter(key => key.startsWith(name));
			const exact = Object.hasOwn(longopts, name) ? name : undefined;
			if (!exact && !candidates.length) return bad(`unrecognized option '${arg}'`);
			if (!exact && new Set(candidates.map(key => longopts[key])).size > 1)
				return bad(`option '${arg}' is ambiguous; possibilities: ${candidates.map(key => "'--" + key + "'").join(' ')}`);
			const key = exact ?? candidates[0];
			options = [longopts[key]];
			if (key === 'relative-to' || key === 'relative-base') {
				optarg = equal >= 0 ? arg.slice(equal + 1) : argv[++i];
				if (optarg === undefined) return bad(`option '--${key}' requires an argument`);
			} else if (equal >= 0) return bad(`option '--${key}' doesn't allow an argument`);
		} else options = [...arg.slice(1)];
		for (const c of options) switch (c) {
			case 'e': can_mode = (can_mode & ~CAN_MODE_MASK) | CAN_EXISTING; break;
			case 'm': can_mode = (can_mode & ~CAN_MODE_MASK) | CAN_MISSING; break;
			case 'L': can_mode |= CAN_NOLINKS; state.logical = true; break;
			case 's': can_mode |= CAN_NOLINKS; state.logical = false; break;
			case 'P': can_mode &= ~CAN_NOLINKS; state.logical = false; break;
			case 'q': state.verbose = false; break;
			case 'z': state.use_nuls = true; break;
			case 'relative-to': relative_to = optarg; break;
			case 'relative-base': relative_base = optarg; break;
			case 'help': return usage(0);
			case 'version': return { stdout: version('realpath', 'Padraig Brady'), stderr: '', status: 0 };
			default: return bad(`invalid option -- '${c}'`);
		}
	}
	if (!operands.length) return bad('missing operand');
	if (relative_base !== undefined && relative_to === undefined) relative_to = relative_base;
	const need_dir = (can_mode & CAN_MODE_MASK) === CAN_EXISTING;
	const result: CommandResult = { stdout: '', stderr: '', status: 0 };
	if (relative_to !== undefined) {
		try {
			state.can_relative_to = await realpath_canon(fs, state, relative_to, can_mode);
			if (need_dir && !await isdir(fs, state.can_relative_to)) throw errno('ENOTDIR');
		} catch (error) { return { ...result, stderr: diagnostic(relative_to, error), status: 1 }; }
	}
	if (relative_base === relative_to) state.can_relative_base = state.can_relative_to;
	else if (relative_base !== undefined) {
		let base: string;
		try {
			base = await realpath_canon(fs, state, relative_base, can_mode);
			if (need_dir && !await isdir(fs, base)) throw errno('ENOTDIR');
		} catch (error) { return { ...result, stderr: diagnostic(relative_base, error), status: 1 }; }
		if (state.can_relative_to && path_prefix(base, state.can_relative_to)) state.can_relative_base = base;
		else { state.can_relative_base = state.can_relative_to; state.can_relative_to = undefined; }
	}
	for (const operand of operands) ok = await process_path(fs, state, operand, can_mode, result) && ok;
	result.status = ok ? 0 : 1;
	return result;
}
