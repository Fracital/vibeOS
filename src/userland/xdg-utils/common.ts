// xdg-utils 1.2.1 scripts/xdg-utils-common.in, the functions every xdg-utils
// script includes, ported line by line, with the parts of /bin/sh (dash) the
// scripts' behavior depends on: echo's backslash escapes, field splitting,
// read without -r, command substitution as a subshell (an exit inside
// $(...) ends only the subshell), redirections, and the "not found" and
// "Illegal number" messages dash prints with the script's line number.
// Upstream: https://gitlab.freedesktop.org/xdg/xdg-utils (tag v1.2.1).
// Copyright 2006-2016 the xdg-utils authors, MIT license (COPYING).
import {ScriptExit, type RunOptions, type XdgSys} from './sys';

const decoder = new TextDecoder();
const text = (bytes: Uint8Array): string => decoder.decode(bytes);

// dash's echo: \a \b \c \f \n \r \t \v \\ and \0NNN; \c ends the output
// with no newline
export function dashEcho(value: string): string {
	let out = '';
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c !== '\\' || i + 1 >= value.length) { out += c; continue; }
		const n = value[++i];
		if (n === 'c') return out;
		const map: Record<string, string> = {a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\'};
		if (n in map) out += map[n];
		else if (n === '0') {
			let digits = '';
			while (digits.length < 3 && /[0-7]/.test(value[i + 1] ?? '')) digits += value[++i];
			out += String.fromCharCode(parseInt(digits || '0', 8));
		} else out += '\\' + n;
	}
	return out + '\n';
}

// POSIX field splitting of an unquoted expansion by IFS: IFS white space
// collapses and is trimmed, any other IFS character ends a field, so
// "a::b:" splits to a, (empty), b
export function ifsSplit(value: string, ifs = ' \t\n'): string[] {
	const fields: string[] = [];
	const isIfs = (c: string) => ifs.includes(c);
	const isWs = (c: string) => isIfs(c) && ' \t\n'.includes(c);
	const n = value.length;
	let i = 0;
	while (i < n && isWs(value[i])) i++;
	let start = i;
	while (i < n) {
		if (!isIfs(value[i])) { i++; continue; }
		fields.push(value.slice(start, i));
		if (isWs(value[i])) {
			while (i < n && isWs(value[i])) i++;
			if (i < n && isIfs(value[i])) { i++; while (i < n && isWs(value[i])) i++; }
		} else {
			i++;
			while (i < n && isWs(value[i])) i++;
		}
		start = i;
	}
	if (start < n) fields.push(value.slice(start));
	return fields;
}

// `read first rest` without -r and with the default IFS, reading the first
// line of INPUT: a backslash quotes the next character, backslash newline
// continues the line
export function readFirstRest(input: string): [string, string] {
	const chars: {c: string; quoted: boolean}[] = [];
	for (let i = 0; i < input.length; i++) {
		const c = input[i];
		if (c === '\\') {
			if (i + 1 >= input.length) break;
			const next = input[++i];
			if (next !== '\n') chars.push({c: next, quoted: true});
			continue;
		}
		if (c === '\n') break;
		chars.push({c, quoted: false});
	}
	const ws = (x: {c: string; quoted: boolean}) => !x.quoted && ' \t\n'.includes(x.c);
	let i = 0;
	while (i < chars.length && ws(chars[i])) i++;
	let first = '';
	while (i < chars.length && !ws(chars[i])) first += chars[i++].c;
	while (i < chars.length && ws(chars[i])) i++;
	let end = chars.length;
	while (end > i && ws(chars[end - 1])) end--;
	return [first, chars.slice(i, end).map(x => x.c).join('')];
}

// cut -d D -f N- or -f N over TEXT: a line without D is printed whole
export function cut(input: string, delimiter: string, field: number, toEnd: boolean): string {
	if (input === '') return '';
	const lines = input.endsWith('\n') ? input.slice(0, -1).split('\n') : input.split('\n');
	return lines.map(line => {
		if (!line.includes(delimiter)) return line + '\n';
		const parts = line.split(delimiter);
		return (toEnd ? parts.slice(field - 1).join(delimiter) : parts[field - 1] ?? '') + '\n';
	}).join('');
}

// the lines of a command's output as grep and sed read them
export const lines = (input: string): string[] =>
	input === '' ? [] : (input.endsWith('\n') ? input.slice(0, -1) : input).split('\n');

// a grep basic regular expression (the subset the scripts' patterns use)
// as a JavaScript one
export function bre(pattern: string, flags = ''): RegExp {
	let out = '';
	for (let i = 0; i < pattern.length; i++) {
		const c = pattern[i];
		if (c === '\\' && i + 1 < pattern.length) {
			const n = pattern[++i];
			out += n === '(' || n === ')' || n === '{' || n === '}' ? n : /[A-Za-z0-9]/.test(n) ? '\\' + n : '\\' + n;
		} else if (c === '[') {
			const end = pattern.indexOf(']', pattern[i + 1] === ']' ? i + 2 : pattern[i + 1] === '^' && pattern[i + 2] === ']' ? i + 3 : i + 1);
			if (end < 0) { out += '\\['; continue; }
			out += '[' + pattern.slice(i + 1, end).replace(/\\/g, '\\\\') + ']';
			i = end;
		} else if (c === '*') out += i === 0 ? '\\*' : '*';
		else if (c === '^') out += i === 0 ? '^' : '\\^';
		else if (c === '$') out += i === pattern.length - 1 ? '$' : '\\$';
		else if (c === '.') out += '.';
		else out += c.replace(/[+?(){}|/]/g, '\\$&');
	}
	return new RegExp(out, flags);
}

export function basename(path: string): string {
	if (path === '') return '';
	const trimmed = path.replace(/\/+$/, '');
	if (trimmed === '') return '/';
	return trimmed.slice(trimmed.lastIndexOf('/') + 1);
}
export function dirname(path: string): string {
	const trimmed = path.replace(/\/+$/, '');
	if (trimmed === '') return path.startsWith('/') ? '/' : '.';
	const at = trimmed.lastIndexOf('/');
	if (at < 0) return '.';
	return trimmed.slice(0, at).replace(/\/+$/, '') || '/';
}

// dash's builtins and keywords: command -v prints their name
const shellWords = new Set(('. : [ alias bg break cd chdir command continue echo eval exec exit export false fc fg getopts hash jobs ' +
	'kill local printf pwd read readonly return set shift test times trap true type ulimit umask unalias unset wait ' +
	'! case do done elif else esac fi for if in then until while { }').split(' '));

type Sink = {kind: 'real'; fd: 1 | 2} | {kind: 'null'} | {kind: 'capture'; parts: string[]};
type Mode = 'inherit' | 'null' | 'capture' | 'stderr' | 'stdout';

export interface ScriptText {
	name: string;
	usage: string;
	manual: string;
	// how many lines lower than in xdg-open the generated script has
	// xdg-utils-common (xdg-mime includes it 104 lines lower)
	commonOffset: number;
}

export class Shell {
	readonly sys: XdgSys;
	readonly name: string;
	readonly usageText: string;
	readonly manualText: string;
	readonly commonOffset: number;
	// DE as detectDE sets it; a DE in the environment stays when nothing matches
	DE: string;
	// the eval suffix of the scripts' quiet commands
	redirectOutput = '';
	umask = 0o022;
	private outs: Sink[] = [{kind: 'real', fd: 1}];
	private errs: Sink[] = [{kind: 'real', fd: 2}];
	private realpathBackend: string | undefined;

	constructor(sys: XdgSys, script: ScriptText) {
		this.sys = sys;
		this.name = script.name;
		this.usageText = script.usage;
		this.manualText = script.manual;
		this.commonOffset = script.commonOffset;
		this.DE = sys.env.DE ?? '';
		this.realpathBackend = sys.env.XDG_UTILS_REALPATH_BACKEND || undefined;
	}

	get env(): Record<string, string> { return this.sys.env; }
	// a variable as "$NAME" reads it: empty when unset
	v(name: string): string { return this.sys.env[name] ?? ''; }

	private async emit(sink: Sink, value: string): Promise<void> {
		if (!value) return;
		if (sink.kind === 'real') await (sink.fd === 1 ? this.sys.out(value) : this.sys.err(value));
		else if (sink.kind === 'capture') sink.parts.push(value);
	}
	private get out1(): Sink { return this.outs[this.outs.length - 1]; }
	private get out2(): Sink { return this.errs[this.errs.length - 1]; }
	async write(value: string): Promise<void> { await this.emit(this.out1, value); }
	async writeErr(value: string): Promise<void> { await this.emit(this.out2, value); }
	// echo "WORDS" and echo "WORDS" >&2
	async echo(...words: string[]): Promise<void> { await this.write(dashEcho(words.join(' '))); }
	async echoErr(...words: string[]): Promise<void> { await this.writeErr(dashEcho(words.join(' '))); }

	// FN under redirections applied left to right, as dash applies them:
	// ['2', 'null'] is 2>/dev/null, ['1', '2'] is 1>&2
	async redirect<T>(ops: Array<['1' | '2', 'null' | '1' | '2']>, fn: () => Promise<T>): Promise<T> {
		const o = this.outs.length, e = this.errs.length;
		for (const [fd, to] of ops) {
			const sink: Sink = to === 'null' ? {kind: 'null'} : to === '1' ? this.out1 : this.out2;
			(fd === '1' ? this.outs : this.errs).push(sink);
		}
		try { return await fn(); }
		finally { this.outs.length = o; this.errs.length = e; }
	}
	quiet<T>(fn: () => Promise<T>): Promise<T> { return this.redirect([['2', 'null'], ['1', '2']], fn); }

	// $(FN): a subshell with stdout captured; its exit ends only the
	// subshell; trailing newlines are removed
	async capture(fn: () => Promise<unknown>): Promise<{value: string; status: number}> {
		const sink: Sink = {kind: 'capture', parts: []};
		const o = this.outs.length;
		this.outs.push(sink);
		const saved = {DE: this.DE, env: {...this.sys.env}, backend: this.realpathBackend};
		let status = 0;
		try {
			const result = await fn();
			if (typeof result === 'number') status = result;
		} catch (error) {
			if (!(error instanceof ScriptExit)) throw error;
			status = error.status;
		} finally {
			this.outs.length = o;
			this.DE = saved.DE;
			for (const key of Object.keys(this.sys.env)) delete this.sys.env[key];
			Object.assign(this.sys.env, saved.env);
			this.realpathBackend = saved.backend;
		}
		return {value: sink.parts.join('').replace(/\n+$/, ''), status};
	}
	async $(fn: () => Promise<unknown>): Promise<string> { return (await this.capture(fn)).value; }

	// command -v NAME
	async commandV(name: string): Promise<string | null> {
		if (!name) return null;
		if (shellWords.has(name)) return name;
		return this.sys.which(name);
	}

	// a simple command at LINE of the script, its stdout and stderr where
	// the script's go unless OPTIONS redirect them; dash reports a command it
	// cannot find with the line, on the command's own stderr
	async exec(line: number, argv: string[], options: RunOptions = {}): Promise<number> {
		return (await this.execute(line, argv, options)).status;
	}
	// $(COMMAND): the command's stdout, its stderr where the script's goes
	async run$(line: number, argv: string[], options: RunOptions = {}): Promise<{value: string; status: number}> {
		const result = await this.execute(line, argv, {...options, stdout: 'capture'});
		return {value: result.stdout.replace(/\n+$/, ''), status: result.status};
	}
	private target(mode: Mode | undefined, fd: 1 | 2): Sink | 'capture' {
		if (mode === 'capture') return 'capture';
		if (mode === 'null') return {kind: 'null'};
		if (mode === 'stderr') return this.out2;
		if (mode === 'stdout') return this.out1;
		return fd === 1 ? this.out1 : this.out2;
	}
	private async execute(line: number, argv: string[], options: RunOptions): Promise<{status: number; stdout: string}> {
		const out = this.target(options.stdout, 1), err = this.target(options.stderr, 2);
		let captured = '';
		const put = async (sink: Sink | 'capture', value: string) => {
			if (sink === 'capture') captured += value;
			else await this.emit(sink, value);
		};
		const [name, ...args] = argv;
		if (name === undefined) return {status: 0, stdout: ''};
		if (name === 'true' || name === ':') return {status: 0, stdout: ''};
		if (name === 'false') return {status: 1, stdout: ''};
		if (name === 'echo') { await put(out, dashEcho(args.join(' '))); return {status: 0, stdout: captured}; }
		if (name === 'printf') {
			const result = dashPrintf(args[0] ?? '', args.slice(1));
			await put(out, result.out);
			if (result.error) await put(err, this.sys.argv0 + ': ' + line + ': printf: ' + result.error + '\n');
			return {status: result.status, stdout: captured};
		}
		if (!await this.sys.which(name)) {
			await put(err, this.sys.argv0 + ': ' + line + ': ' + name + ': not found\n');
			return {status: 127, stdout: captured};
		}
		const mode = (sink: Sink | 'capture', fd: 1 | 2): Mode => {
			if (sink === 'capture' || sink.kind === 'capture') return 'capture';
			if (sink.kind === 'null') return 'null';
			if (sink.fd === fd) return 'inherit';
			return fd === 1 ? 'stderr' : 'stdout';
		};
		const result = await this.sys.run(argv, {
			env: options.env,
			stdout: mode(out, 1) as RunOptions['stdout'],
			stderr: mode(err, 2) as RunOptions['stderr'],
		});
		if (out !== 'capture' && out.kind === 'capture') out.parts.push(text(result.stdout));
		if (err !== 'capture' && err.kind === 'capture') err.parts.push(text(result.stderr));
		if (out === 'capture') captured += text(result.stdout);
		return {status: result.status, stdout: captured};
	}

	// [ A -OP B ] (or test) with dash's number parsing: a word that is not a
	// number is an error, the test is then false
	async test(line: number, a: string, op: 'lt' | 'gt' | 'eq', b: string, label = '['): Promise<boolean> {
		const num = (s: string): number | null => /^\s*[+-]?\d+\s*$/.test(s) ? Number(s.trim()) : null;
		for (const value of [a, b]) {
			if (num(value) === null) {
				await this.writeErr(this.sys.argv0 + ': ' + line + ': ' + label + ': Illegal number: ' + value + '\n');
				return false;
			}
		}
		const x = num(a)!, y = num(b)!;
		return op === 'lt' ? x < y : op === 'gt' ? x > y : x === y;
	}

	// ---- xdg-utils-common.in ----

	async DEBUG(level: number, ...words: string[]): Promise<void> {
		const value = this.sys.env.XDG_UTILS_DEBUG_LEVEL;
		if (value === undefined || value === '') return;
		if (await this.test(159 + this.commonOffset, value, 'lt', String(level))) return;
		await this.echoErr(...words);
	}

	// binary_to_desktop_file is not used by xdg-open or xdg-mime

	// map a .desktop file to a binary: the realpath of its Exec's command
	async desktopFileToBinary(desktopFile: string): Promise<void> {
		const env = this.sys.env;
		const search = (env.XDG_DATA_HOME || this.v('HOME') + '/.local/share') + ':' + (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share');
		const desktop = basename(desktopFile);
		let filePath = '';
		for (const dir of ifsSplit(search, ':')) {
			if (!((dir && await this.isDir(dir + '/applications')) || await this.isDir(dir + '/applnk'))) continue;
			if (desktop.includes('-')) {
				const vendor = desktop.slice(0, desktop.lastIndexOf('-'));
				const app = desktop.slice(desktop.indexOf('-') + 1);
				if (await this.sys.access(dir + '/applications/' + vendor + '/' + app, 'r')) filePath = dir + '/applications/' + vendor + '/' + app;
				else if (await this.sys.access(dir + '/applnk/' + vendor + '/' + app, 'r')) filePath = dir + '/applnk/' + vendor + '/' + app;
			}
			if (!filePath) {
				const dirs = [dir + '/applications/', ...await this.globDirs(dir + '/applications/'), dir + '/applnk/', ...await this.globDirs(dir + '/applnk/')];
				for (const indir of dirs) {
					const file = indir + '/' + desktop;
					if (await this.sys.access(file, 'r')) { filePath = file; break; }
				}
			}
			if (filePath && await this.sys.access(filePath, 'r')) {
				const execs = lines(await this.readText(filePath)).filter(line => /^Exec(\[[^\]=]*\])?=/.test(line)).map(line => line + '\n').join('');
				let command = this.firstWord(cut(execs, '=', 2, true));
				command = (await this.commandV(command)) ?? '';
				await this.xdgRealpath(command);
				return;
			}
		}
	}

	// first_word and last_word: read first rest; echo "$first" or "$rest"
	firstWord(input: string): string { return dashEcho(readFirstRest(input)[0]).replace(/\n$/, ''); }
	lastWord(input: string): string { return dashEcho(readFirstRest(input)[1]).replace(/\n$/, ''); }

	async exitSuccess(...words: string[]): Promise<never> {
		if (words.length) {
			await this.echo(words.join(' '));
			await this.echo('');
		}
		throw new ScriptExit(0);
	}
	async usage(): Promise<void> { await this.write(this.usageText); }
	async exitFailureSyntax(message?: string): Promise<never> {
		if (message !== undefined) {
			await this.echoErr(this.name + ': ' + message);
			await this.echoErr('Try \'' + this.name + ' --help\' for more information.');
		} else {
			await this.usage();
			await this.echo('Use \'man ' + this.name + '\' or \'' + this.name + ' --manual\' for additional info.');
		}
		throw new ScriptExit(1);
	}
	private async fail(status: number, message?: string): Promise<never> {
		if (message !== undefined) await this.echoErr(this.name + ': ' + message);
		throw new ScriptExit(status);
	}
	exitFailureFileMissing(message?: string): Promise<never> { return this.fail(2, message); }
	exitFailureOperationImpossible(message?: string): Promise<never> { return this.fail(3, message); }
	exitFailureOperationFailed(message?: string): Promise<never> { return this.fail(4, message); }
	exitFailureFilePermissionRead(message?: string): Promise<never> { return this.fail(5, message); }
	exitFailureFilePermissionWrite(message?: string): Promise<never> { return this.fail(6, message); }

	async checkInputFile(path: string): Promise<void> {
		if (!await this.sys.stat(path)) await this.exitFailureFileMissing('file \'' + path + '\' does not exist');
		if (!await this.sys.access(path, 'r')) await this.exitFailureFilePermissionRead('no permission to read file \'' + path + '\'');
	}

	async checkVendorPrefix(path: string, label = ''): Promise<void> {
		const fileLabel = label || 'filename';
		const file = basename(path);
		if (/^[A-Za-z].*-/s.test(file)) return;
		await this.echoErr(this.name + ': ' + fileLabel + ' \'' + file + '\' does not have a proper vendor prefix');
		await this.echoErr('A vendor prefix consists of alpha characters ([a-zA-Z]) and is terminated');
		await this.echoErr('with a dash ("-"). An example ' + fileLabel + ' is \'example-' + file + '\'');
		await this.echoErr('Use --novendor to override or \'' + this.name + ' --manual\' for additional info.');
		throw new ScriptExit(1);
	}

	async checkOutputFile(path: string): Promise<void> {
		if (await this.sys.stat(path)) {
			if (!await this.sys.access(path, 'w')) await this.exitFailureFilePermissionWrite('no permission to write to file \'' + path + '\'');
		} else {
			const dir = dirname(path);
			if (!await this.sys.access(dir, 'w') || !await this.sys.access(dir, 'x')) await this.exitFailureFilePermissionWrite('no permission to create file \'' + path + '\'');
		}
	}

	// check_common_commands "$@", then the debug level and its redirection
	async start(args: string[]): Promise<void> {
		for (const parm of args) {
			if (parm === '--help') {
				await this.usage();
				await this.echo('Use \'man ' + this.name + '\' or \'' + this.name + ' --manual\' for additional info.');
				await this.exitSuccess();
			}
			if (parm === '--manual') { await this.write(this.manualText); await this.exitSuccess(); }
			if (parm === '--version') { await this.echo(this.name + ' 1.2.1'); await this.exitSuccess(); }
			if (parm === '--' && this.sys.env.XDG_UTILS_ENABLE_DOUBLE_HYPEN) break;
		}
		if (this.sys.env.XDG_UTILS_DEBUG_LEVEL === '') delete this.sys.env.XDG_UTILS_DEBUG_LEVEL;
		const quiet = await this.test(415 + this.commonOffset, this.sys.env.XDG_UTILS_DEBUG_LEVEL ?? '0', 'lt', '1');
		this.redirectOutput = quiet ? ' > /dev/null 2> /dev/null' : ' >&2';
	}
	// eval 'COMMAND'$xdg_redirect_output
	quietMode(): {stdout: RunOptions['stdout']; stderr: RunOptions['stderr']} {
		return this.redirectOutput === ' >&2' ? {stdout: 'stderr', stderr: 'inherit'} : {stdout: 'null', stderr: 'null'};
	}

	// set DE to the desktop environment's name, lowercase
	async detectDE(): Promise<void> {
		const env = this.sys.env;
		delete env.GREP_OPTIONS;
		const current = env.XDG_CURRENT_DESKTOP;
		if (current) {
			if (current === 'Cinnamon' || current === 'X-Cinnamon') this.DE = 'cinnamon';
			else if (current === 'ENLIGHTENMENT') this.DE = 'enlightenment';
			else if (current.startsWith('GNOME')) this.DE = 'gnome';
			else if (current === 'KDE') this.DE = 'kde';
			else if (current === 'DEEPIN' || current === 'Deepin' || current === 'deepin') this.DE = 'deepin';
			else if (current === 'LXDE') this.DE = 'lxde';
			else if (current === 'LXQt') this.DE = 'lxqt';
			else if (current === 'MATE') this.DE = 'mate';
			else if (current === 'XFCE') this.DE = 'xfce';
			else if (current === 'X-Generic') this.DE = 'generic';
		}
		if (!this.DE) {
			if (env.KDE_FULL_SESSION) this.DE = 'kde';
			else if (env.GNOME_DESKTOP_SESSION_ID) this.DE = 'gnome';
			else if (env.MATE_DESKTOP_SESSION_ID) this.DE = 'mate';
			else if (await this.exec(0, ['dbus-send', '--print-reply', '--dest=org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus.GetNameOwner', 'string:org.gnome.SessionManager'], {stdout: 'null', stderr: 'null'}) === 0) this.DE = 'gnome';
			else if (lines((await this.run$(0, ['xprop', '-root', '_DT_SAVE_MODE'], {stderr: 'null'})).value).some(l => / = "xfce4"$/.test(l))) this.DE = 'xfce';
			else if (lines((await this.run$(0, ['xprop', '-root'], {stderr: 'null'})).value).some(l => /^xfce_desktop_window/i.test(l))) this.DE = 'xfce';
			else if (lines(dashEcho(env.DESKTOP ?? '')).some(l => l.startsWith('Enlightenment'))) this.DE = 'enlightenment';
			else if (env.LXQT_SESSION_CONFIG) this.DE = 'lxqt';
		}
		if (!this.DE) {
			const session = env.DESKTOP_SESSION ?? '';
			if (session === 'gnome') this.DE = 'gnome';
			else if (session === 'LXDE' || session === 'Lubuntu') this.DE = 'lxde';
			else if (session === 'MATE') this.DE = 'mate';
			else if (session === 'xfce' || session === 'xfce4' || session === 'Xfce Session') this.DE = 'xfce';
		}
		if (!this.DE) {
			const uname = (await this.run$(0, ['uname'], {stderr: 'null'})).value;
			if (uname.startsWith('CYGWIN')) this.DE = 'cygwin';
			else if (uname === 'Darwin') this.DE = 'darwin';
			else if (uname === 'Linux') {
				let version = '';
				try { version = text(await this.sys.readFile('/proc/version')); } catch { /* grep -q fails */ }
				if (version.includes('microsoft') && await this.commandV('explorer.exe')) this.DE = 'wsl';
			}
		}
		if (this.DE === 'gnome' && !await this.commandV('gnome-default-applications-properties')) this.DE = 'gnome3';
		if ((await this.sys.stat(this.v('XDG_RUNTIME_DIR') + '/flatpak-info'))?.kind === 'file') this.DE = 'flatpak';
	}

	// kfmclient exec/openURL gives a bogus exit value in KDE <= 3.5.4
	async kfmclientFixExitCode(status: number): Promise<number> {
		const out = (await this.run$(536 + this.commonOffset, ['kde-config', '--version'], {stderr: 'null', env: {...this.sys.env, LC_ALL: 'C.UTF-8'}})).value;
		const version = lines(out).filter(l => l.startsWith('KDE')).join('\n');
		const sed = (re: RegExp) => lines(dashEcho(version)).map(l => l.replace(re, '$1')).join('\n');
		const major = sed(/KDE.*: ([0-9]).*/), minor = sed(/KDE.*: [0-9]*\.([0-9]).*/), release = sed(/KDE.*: [0-9]*\.[0-9]*\.([0-9]).*/);
		if (await this.test(540 + this.commonOffset, major, 'gt', '3', 'test')) return status;
		if (await this.test(541 + this.commonOffset, minor, 'gt', '5', 'test')) return status;
		if (await this.test(542 + this.commonOffset, release, 'gt', '4', 'test')) return status;
		return 0;
	}

	hasDisplay(): boolean { return !!(this.v('DISPLAY') || this.v('WAYLAND_DISPLAY')); }

	unoptionPath(path: string): string { return path.startsWith('-') ? './' + path : path; }

	// symlink and relative path resolving of one existing path, on stdout
	async xdgRealpath(path: string): Promise<number> {
		if (!this.realpathBackend) {
			if (await this.commandV('realpath')) {
				const probe = await this.run$(581 + this.commonOffset, ['realpath', '--', '/'], {stderr: 'stdout'});
				this.realpathBackend = probe.status === 0 && probe.value === '/' ? 'realpath' : 'busybox-realpath';
			} else if (await this.commandV('readlink')) this.realpathBackend = 'readlink';
			else await this.exitFailureOperationFailed('No usable realpath backend found. Have a realpath binary or a readlink -f that canonicalizes paths.');
		}
		if (!await this.sys.stat(path)) return 1;
		if (this.realpathBackend === 'realpath') return this.exec(599 + this.commonOffset, ['realpath', '--', path]);
		if (this.realpathBackend === 'busybox-realpath') return this.exec(603 + this.commonOffset, ['realpath', this.unoptionPath(path)]);
		if (this.realpathBackend === 'readlink') return this.exec(606 + this.commonOffset, ['readlink', '-f', this.unoptionPath(path)]);
		return this.exitFailureOperationImpossible('Realpath backend \'' + this.realpathBackend + '\' not recognized.');
	}

	// ---- file helpers for the scripts' test operators and globs ----

	async isDir(path: string): Promise<boolean> { return (await this.sys.stat(path))?.kind === 'directory'; }
	async isFile(path: string): Promise<boolean> { return (await this.sys.stat(path))?.kind === 'file'; }
	async readText(path: string): Promise<string> {
		try { return text(await this.sys.readFile(path)); } catch { return ''; }
	}
	// "$dir"*/ : the subdirectories of DIR (which ends in a slash), sorted as
	// dash's glob sorts, hidden ones left out
	async globDirs(dir: string): Promise<string[]> {
		const names = (await this.sys.readdir(dir)) ?? [];
		const out: string[] = [];
		for (const name of names.filter(n => !n.startsWith('.')).sort(byteOrder))
			if (await this.isDir(dir + name)) out.push(dir + name + '/');
		return out;
	}
	// "$dir"*SUFFIX : the entries of DIR ending in SUFFIX, sorted
	async glob(dir: string, suffix: string): Promise<string[]> {
		const names = (await this.sys.readdir(dir)) ?? [];
		return names.filter(n => !n.startsWith('.') && n.endsWith(suffix)).sort(byteOrder).map(n => dir + n);
	}
	// mkdir -p with the script's umask for the directories it creates
	async mkdirP(path: string): Promise<void> {
		const parts = path.split('/');
		const created: string[] = [];
		for (let i = 1; i <= parts.length; i++) {
			const sub = parts.slice(0, i).join('/');
			if (!sub) continue;
			if (!await this.sys.stat(sub)) created.push(sub);
		}
		await this.sys.mkdirp(path);
		for (const dir of created) await this.sys.chmod(dir, 0o777 & ~this.umask);
	}
}

export const byteOrder = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

// dash's builtin printf with the format's own escapes and no \x
export function dashPrintf(format: string, args: string[]): {out: string; status: number; error?: string} {
	let out = '', at = 0;
	const next = () => args[at++] ?? '';
	for (let i = 0; i < format.length; i++) {
		const c = format[i];
		if (c === '\\') {
			const n = format[++i];
			const map: Record<string, string> = {a: '\x07', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t', v: '\v', '\\': '\\', '"': '"', '\'': '\''};
			if (n === undefined) { out += '\\'; break; }
			if (n in map) out += map[n];
			else if (/[0-7]/.test(n)) {
				let digits = n;
				while (digits.length < 3 && /[0-7]/.test(format[i + 1] ?? '')) digits += format[++i];
				out += String.fromCharCode(parseInt(digits, 8) & 0xff);
			} else out += '\\' + n;
			continue;
		}
		if (c !== '%') { out += c; continue; }
		const m = /^%([-+ #0]*)(\d*)(?:\.(\d*))?([diouxXeEfgGcsb%])/.exec(format.slice(i));
		if (!m) {
			const bad = format.slice(i, i + 2);
			return {out, status: 2, error: bad + ': invalid directive'};
		}
		i += m[0].length - 1;
		const conv = m[4];
		if (conv === '%') { out += '%'; continue; }
		const value = next();
		if (conv === 's' || conv === 'b') out += value;
		else if (conv === 'c') out += value[0] ?? '\0';
		else out += String(Number(value) || 0);
	}
	return {out, status: 0};
}
