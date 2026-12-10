// Windows Command Prompt (cmd.exe) interpreter for LiberNT / vibeOS.

import type { NtKernel } from './ntoskrnl';
import { RegValueType, type NtIoStreams } from './types';
import { regTypeName } from './registry';

export type ExternalProgramRunner = (
	program: string,
	args: string[],
	io: NtIoStreams,
) => Promise<number | null>;

/**
 * Safe recursive-descent arithmetic evaluator for SET /A and calc.exe.
 * Supports +, -, *, /, %, parentheses, unary +/-, and decimal/hex numbers.
 */
export function evaluateArithmetic(expr: string): number {
	const tokens: string[] = [];
	let i = 0;
	while (i < expr.length) {
		const ch = expr[i];
		if (/\s/.test(ch)) {
			i++;
			continue;
		}
		if ('+-*/%()'.includes(ch)) {
			tokens.push(ch);
			i++;
			continue;
		}
		if (ch === '0' && (expr[i + 1] === 'x' || expr[i + 1] === 'X')) {
			let j = i + 2;
			while (j < expr.length && /[0-9a-fA-F]/.test(expr[j])) j++;
			tokens.push(expr.slice(i, j));
			i = j;
			continue;
		}
		if (/[0-9.]/.test(ch)) {
			let j = i;
			while (j < expr.length && /[0-9.]/.test(expr[j])) j++;
			tokens.push(expr.slice(i, j));
			i = j;
			continue;
		}
		throw new Error(`Unexpected character '${ch}' in expression`);
	}

	let pos = 0;
	const peek = () => tokens[pos];
	const consume = () => tokens[pos++];

	function parseExpr(): number {
		let left = parseTerm();
		while (peek() === '+' || peek() === '-') {
			const op = consume();
			const right = parseTerm();
			left = op === '+' ? left + right : left - right;
		}
		return left;
	}

	function parseTerm(): number {
		let left = parseUnary();
		while (peek() === '*' || peek() === '/' || peek() === '%') {
			const op = consume();
			const right = parseUnary();
			if ((op === '/' || op === '%') && right === 0) {
				throw new Error('Division by zero');
			}
			if (op === '*') left *= right;
			else if (op === '/') left /= right;
			else left %= right;
		}
		return left;
	}

	function parseUnary(): number {
		if (peek() === '+') {
			consume();
			return parseUnary();
		}
		if (peek() === '-') {
			consume();
			return -parseUnary();
		}
		return parsePrimary();
	}

	function parsePrimary(): number {
		const tok = peek();
		if (tok === undefined) throw new Error('Unexpected end of expression');
		if (tok === '(') {
			consume();
			const val = parseExpr();
			if (consume() !== ')') throw new Error('Missing closing parenthesis');
			return val;
		}
		consume();
		const num = tok.startsWith('0x') || tok.startsWith('0X') ? parseInt(tok, 16) : Number(tok);
		if (!Number.isFinite(num)) throw new Error(`Invalid number '${tok}'`);
		return num;
	}

	const result = parseExpr();
	if (pos < tokens.length) {
		throw new Error(`Unexpected token '${tokens[pos]}'`);
	}
	return result;
}

function splitCommandArgs(input: string): string[] {
	const args: string[] = [];
	let cur = '';
	let inQuote = false;
	let hasToken = false;
	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (ch === '"') {
			inQuote = !inQuote;
			hasToken = true;
			continue;
		}
		if (!inQuote && /\s/.test(ch)) {
			if (hasToken) {
				args.push(cur);
				cur = '';
				hasToken = false;
			}
			continue;
		}
		cur += ch;
		hasToken = true;
	}
	if (hasToken) args.push(cur);
	return args;
}

interface ChainedSegment {
	op: 'start' | '&&' | '||' | '&';
	command: string;
}

function splitChain(line: string): ChainedSegment[] {
	const segments: ChainedSegment[] = [];
	let cur = '';
	let inQuote = false;
	let op: ChainedSegment['op'] = 'start';

	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '"') {
			inQuote = !inQuote;
			cur += ch;
			continue;
		}
		if (!inQuote) {
			if (ch === '&' && line[i + 1] === '&') {
				segments.push({ op, command: cur.trim() });
				cur = '';
				op = '&&';
				i++;
				continue;
			}
			if (ch === '|' && line[i + 1] === '|') {
				segments.push({ op, command: cur.trim() });
				cur = '';
				op = '||';
				i++;
				continue;
			}
			if (ch === '&') {
				segments.push({ op, command: cur.trim() });
				cur = '';
				op = '&';
				continue;
			}
		}
		cur += ch;
	}
	if (cur.trim().length > 0) {
		segments.push({ op, command: cur.trim() });
	}
	return segments;
}

function splitPipe(segment: string): string[] {
	const parts: string[] = [];
	let cur = '';
	let inQuote = false;
	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (ch === '"') {
			inQuote = !inQuote;
			cur += ch;
			continue;
		}
		if (!inQuote && ch === '|') {
			parts.push(cur.trim());
			cur = '';
			continue;
		}
		cur += ch;
	}
	if (cur.trim().length > 0) parts.push(cur.trim());
	return parts;
}

function extractRedirection(cmd: string): { command: string; redirectPath: string | null; append: boolean } {
	let inQuote = false;
	for (let i = 0; i < cmd.length; i++) {
		const ch = cmd[i];
		if (ch === '"') {
			inQuote = !inQuote;
			continue;
		}
		if (!inQuote && ch === '>') {
			const append = cmd[i + 1] === '>';
			const left = cmd.slice(0, i).trim();
			const right = cmd.slice(i + (append ? 2 : 1)).trim().replace(/^"(.*)"$/, '$1');
			return { command: left, redirectPath: right || null, append };
		}
	}
	return { command: cmd, redirectPath: null, append: false };
}

function wildcardToRegex(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
	return new RegExp(`^${escaped}$`, 'i');
}

export class CmdInterpreter {
	private readonly kernel: NtKernel;
	private readonly io: NtIoStreams;
	private readonly runExternal?: ExternalProgramRunner;
	private readonly envMap = new Map<string, { name: string; value: string }>();
	private cwdPosix: string;
	private errorLevel = 0;
	private echoOn = true;
	private exited = false;
	private exitCode = 0;

	constructor(kernel: NtKernel, io: NtIoStreams, runExternal?: ExternalProgramRunner) {
		this.kernel = kernel;
		this.io = io;
		this.runExternal = runExternal;
		this.cwdPosix = io.cwdPosix || `${kernel.objectManager.prefix}/drive_c/Users/user`;
		this.initEnvironment();
	}

	private initEnvironment(): void {
		const regEnvKey = 'HKLM\\System\\CurrentControlSet\\Control\\Session Manager\\Environment';
		const regValues = this.kernel.registry.enumValues(regEnvKey) ?? [];
		for (const { name, value } of regValues) {
			if (value.type === RegValueType.REG_SZ || value.type === RegValueType.REG_EXPAND_SZ) {
				this.setEnv(name, value.data);
			}
		}
		const userValues = this.kernel.registry.enumValues('HKCU\\Environment') ?? [];
		for (const { name, value } of userValues) {
			if (value.type === RegValueType.REG_SZ || value.type === RegValueType.REG_EXPAND_SZ) {
				this.setEnv(name, value.data);
			}
		}
		this.setEnv('COMPUTERNAME', 'VIBEOS-NT');
		this.setEnv('USERNAME', this.io.env.USER || 'user');
		this.setEnv('HOMEDRIVE', 'C:');
		this.setEnv('HOMEPATH', '\\Users\\user');
		this.setEnv('PROMPT', '$P$G');
		for (const [k, v] of Object.entries(this.io.env)) {
			if (!this.envMap.has(k.toLowerCase())) {
				this.setEnv(k, v);
			}
		}
	}

	getEnv(name: string): string | undefined {
		const upper = name.toUpperCase();
		if (upper === 'CD') return this.kernel.objectManager.posixToWindows(this.cwdPosix);
		if (upper === 'ERRORLEVEL') return String(this.errorLevel);
		if (upper === 'RANDOM') return String(Math.floor(Math.random() * 32768));
		if (upper === 'DATE') return new Date().toISOString().slice(0, 10);
		if (upper === 'TIME') return new Date().toTimeString().slice(0, 8);
		return this.envMap.get(name.toLowerCase())?.value;
	}

	setEnv(name: string, value: string): void {
		this.envMap.set(name.toLowerCase(), { name, value });
	}

	deleteEnv(name: string): void {
		this.envMap.delete(name.toLowerCase());
	}

	snapshotEnv(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const { name, value } of this.envMap.values()) {
			out[name] = value;
		}
		return out;
	}

	expandVariables(input: string, batchArgs: string[] = []): string {
		// Expand %~1..%~9 and %0..%9 first when running batch scripts
		let text = input.replace(/%~([0-9])/g, (_, d: string) => {
			const val = batchArgs[Number(d)] ?? '';
			return val.replace(/^"(.*)"$/, '$1');
		});
		text = text.replace(/%([0-9])/g, (_, d: string) => batchArgs[Number(d)] ?? '');
		// Expand %VAR%
		text = text.replace(/%([^%\s]+)%/g, (full, name: string) => {
			const val = this.getEnv(name);
			return val !== undefined ? val : full;
		});
		return text;
	}

	async run(argv: string[]): Promise<number> {
		await this.kernel.init();

		if (argv.length > 0 && (argv[0] === '/?' || argv[0] === '--help' || argv[0] === '-h')) {
			await this.io.write(
				'LiberNT Command Prompt (cmd.exe)\n' +
				'Usage: cmd [/c command | /k command | script.bat]\n' +
				'  /c command   Run command and terminate\n' +
				'  /k command   Run command and remain interactive\n',
			);
			return 0;
		}

		let idx = 0;
		let mode: 'interactive' | 'c' | 'k' = 'interactive';
		while (idx < argv.length && argv[idx].startsWith('/')) {
			const flag = argv[idx].toLowerCase();
			if (flag === '/c') {
				mode = 'c';
				idx++;
				break;
			}
			if (flag === '/k') {
				mode = 'k';
				idx++;
				break;
			}
			if (flag === '/q') {
				this.echoOn = false;
				idx++;
				continue;
			}
			idx++;
		}

		if (mode === 'c' || mode === 'k') {
			const cmdText = argv.slice(idx).join(' ');
			if (cmdText.trim()) {
				await this.runLine(cmdText);
			}
			if (mode === 'c' || this.exited) {
				return this.exited ? this.exitCode : this.errorLevel;
			}
		} else if (idx < argv.length) {
			// Check if a .bat / .cmd script was passed directly
			const target = argv[idx];
			if (/\.(bat|cmd)$/i.test(target)) {
				const posix = this.kernel.objectManager.windowsToPosix(target, this.cwdPosix);
				return this.runBatchScript(posix, [target, ...argv.slice(idx + 1)]);
			}
		}

		// Interactive loop
		const sysInfo = this.kernel.NtQuerySystemInformation().info;
		await this.io.write(`${sysInfo.productName} [Version ${sysInfo.version}.${sysInfo.buildNumber}]\n`);
		await this.io.write('(c) LiberNT / vibeOS NT Executive. Type HELP or EXIT.\n\n');

		if (!this.io.readLine) {
			return 0;
		}
		while (!this.exited) {
			const prompt = `${this.kernel.objectManager.posixToWindows(this.cwdPosix)}>`;
			await this.io.write(prompt);
			const line = await this.io.readLine();
			if (line === null) break;
			await this.runLine(line);
		}
		return this.exited ? this.exitCode : this.errorLevel;
	}

	async runBatchScript(posixPath: string, batchArgs: string[] = []): Promise<number> {
		if (!(await this.kernel.fs.exists(posixPath))) {
			await this.io.error(`The system cannot find the path specified: ${posixPath}\n`);
			this.errorLevel = 1;
			return 1;
		}
		const content = await this.kernel.fs.readFile(posixPath);
		const lines = content.replace(/\r\n/g, '\n').split('\n');
		const prevEcho = this.echoOn;
		for (const rawLine of lines) {
			if (this.exited) break;
			const trimmed = rawLine.trim();
			if (!trimmed || trimmed.startsWith('::')) continue;
			const silent = trimmed.startsWith('@');
			const effective = silent ? trimmed.slice(1).trim() : trimmed;
			if (!effective) continue;
			if (this.echoOn && !silent) {
				await this.io.write(`${this.kernel.objectManager.posixToWindows(this.cwdPosix)}>${effective}\n`);
			}
			await this.runLine(effective, batchArgs);
		}
		this.echoOn = prevEcho;
		return this.exited ? this.exitCode : this.errorLevel;
	}

	async runLine(rawLine: string, batchArgs: string[] = []): Promise<number> {
		const trimmed = rawLine.trim();
		if (!trimmed || trimmed.startsWith('::')) return this.errorLevel;

		const segments = splitChain(trimmed);
		for (const seg of segments) {
			if (this.exited) break;
			if (seg.op === '&&' && this.errorLevel !== 0) continue;
			if (seg.op === '||' && this.errorLevel === 0) continue;
			await this.runPipeline(seg.command, batchArgs);
		}
		return this.exited ? this.exitCode : this.errorLevel;
	}

	private async runPipeline(segment: string, batchArgs: string[]): Promise<void> {
		const stages = splitPipe(segment);
		if (stages.length === 1) {
			await this.runSingleCommand(stages[0], batchArgs, this.io, '');
			return;
		}

		let pipeData = '';
		for (let i = 0; i < stages.length; i++) {
			const isLast = i === stages.length - 1;
			let stageOut = '';
			const stageIo: NtIoStreams = {
				...this.io,
				cwdPosix: this.cwdPosix,
				env: this.snapshotEnv(),
				write: async (text: string) => {
					if (isLast) await this.io.write(text);
					else stageOut += text;
				},
				error: async (text: string) => {
					await this.io.error(text);
				},
			};
			await this.runSingleCommand(stages[i], batchArgs, stageIo, pipeData);
			pipeData = stageOut;
		}
	}

	private async runSingleCommand(
		rawCmd: string,
		batchArgs: string[],
		io: NtIoStreams,
		stdinText: string,
	): Promise<void> {
		let cmdLine = rawCmd.trim();
		if (cmdLine.startsWith('@')) cmdLine = cmdLine.slice(1).trim();
		if (!cmdLine) return;

		// Handle IF before redirection/expansion splits subcommand
		const expanded = this.expandVariables(cmdLine, batchArgs);
		const { command, redirectPath, append } = extractRedirection(expanded);

		let captured = '';
		const activeIo: NtIoStreams = redirectPath
			? {
					...io,
					cwdPosix: this.cwdPosix,
					env: this.snapshotEnv(),
					write: async (text: string) => {
						captured += text;
					},
			  }
			: {
					...io,
					cwdPosix: this.cwdPosix,
					env: this.snapshotEnv(),
			  };

		await this.dispatchCommand(command, batchArgs, activeIo, stdinText);

		if (redirectPath) {
			const targetPosix = this.kernel.objectManager.windowsToPosix(redirectPath, this.cwdPosix);
			const parent = targetPosix.slice(0, targetPosix.lastIndexOf('/')) || '/';
			if (parent !== '/' && !(await this.kernel.fs.exists(parent))) {
				await this.kernel.fs.mkdir(parent, { recursive: true });
			}
			if (append && (await this.kernel.fs.exists(targetPosix))) {
				const prev = await this.kernel.fs.readFile(targetPosix);
				await this.kernel.fs.writeFile(targetPosix, prev + captured);
			} else {
				await this.kernel.fs.writeFile(targetPosix, captured);
			}
		}
	}

	private async dispatchCommand(
		commandLine: string,
		batchArgs: string[],
		io: NtIoStreams,
		stdinText: string,
	): Promise<void> {
		const trimmed = commandLine.trim();
		if (!trimmed) return;

		// Bare drive letter switch: e.g. "C:" or "Z:"
		if (/^[A-Za-z]:$/.test(trimmed)) {
			const letter = trimmed[0].toUpperCase();
			const root = this.kernel.objectManager.getDrive(letter);
			if (!root) {
				await io.error(`The system cannot find the drive specified.\n`);
				this.errorLevel = 1;
				return;
			}
			this.cwdPosix = root;
			this.errorLevel = 0;
			return;
		}

		// ECHO. (print blank line)
		if (/^echo\.$/i.test(trimmed)) {
			await io.write('\n');
			this.errorLevel = 0;
			return;
		}

		const firstSpace = trimmed.search(/\s/);
		const rawVerb = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
		const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1);
		const verb = rawVerb.toUpperCase();
		const args = splitCommandArgs(rest);

		switch (verb) {
			case 'REM':
				this.errorLevel = 0;
				return;

			case 'ECHO': {
				const argTrim = rest.trim();
				if (!argTrim) {
					await io.write(`ECHO is ${this.echoOn ? 'on' : 'off'}.\n`);
				} else if (argTrim.toUpperCase() === 'OFF') {
					this.echoOn = false;
				} else if (argTrim.toUpperCase() === 'ON') {
					this.echoOn = true;
				} else {
					await io.write(rest + '\n');
				}
				this.errorLevel = 0;
				return;
			}

			case 'VER': {
				const info = this.kernel.NtQuerySystemInformation().info;
				await io.write(`\n${info.productName} [Version ${info.version}.${info.buildNumber}]\n`);
				this.errorLevel = 0;
				return;
			}

			case 'CLS':
				await io.write('\x1b[2J\x1b[H');
				this.errorLevel = 0;
				return;

			case 'TITLE':
				this.errorLevel = 0;
				return;

			case 'PAUSE':
				await io.write('Press any key to continue . . .\n');
				this.errorLevel = 0;
				return;

			case 'EXIT': {
				let code = 0;
				const filtered = args.filter((a) => a.toLowerCase() !== '/b');
				if (filtered.length > 0) {
					const parsed = parseInt(filtered[0], 10);
					if (Number.isFinite(parsed)) code = parsed;
				}
				this.exitCode = code;
				this.errorLevel = code;
				this.exited = true;
				return;
			}

			case 'SET': {
				await this.cmdSet(rest, io);
				return;
			}

			case 'PATH': {
				if (!rest.trim()) {
					await io.write(`PATH=${this.getEnv('PATH') ?? ''}\n`);
				} else if (rest.trim() === ';') {
					this.deleteEnv('PATH');
				} else {
					this.setEnv('PATH', rest.trim().replace(/^=/, ''));
				}
				this.errorLevel = 0;
				return;
			}

			case 'CD':
			case 'CHDIR': {
				const filtered = args.filter((a) => a.toLowerCase() !== '/d');
				if (filtered.length === 0) {
					await io.write(this.kernel.objectManager.posixToWindows(this.cwdPosix) + '\n');
					this.errorLevel = 0;
					return;
				}
				const target = this.kernel.objectManager.windowsToPosix(filtered.join(' '), this.cwdPosix);
				if (!(await this.kernel.fs.exists(target))) {
					await io.error('The system cannot find the path specified.\n');
					this.errorLevel = 1;
					return;
				}
				const st = await this.kernel.fs.stat(target);
				if (!st.isDirectory) {
					await io.error('The directory name is invalid.\n');
					this.errorLevel = 1;
					return;
				}
				this.cwdPosix = target;
				this.errorLevel = 0;
				return;
			}

			case 'MD':
			case 'MKDIR': {
				if (args.length === 0) {
					await io.error('The syntax of the command is incorrect.\n');
					this.errorLevel = 1;
					return;
				}
				for (const target of args) {
					const posix = this.kernel.objectManager.windowsToPosix(target, this.cwdPosix);
					await this.kernel.fs.mkdir(posix, { recursive: true });
				}
				this.errorLevel = 0;
				return;
			}

			case 'RD':
			case 'RMDIR': {
				let recursive = false;
				const targets: string[] = [];
				for (const a of args) {
					const low = a.toLowerCase();
					if (low === '/s') recursive = true;
					else if (low === '/q') continue;
					else targets.push(a);
				}
				if (targets.length === 0) {
					await io.error('The syntax of the command is incorrect.\n');
					this.errorLevel = 1;
					return;
				}
				for (const target of targets) {
					const posix = this.kernel.objectManager.windowsToPosix(target, this.cwdPosix);
					if (!(await this.kernel.fs.exists(posix))) {
						await io.error('The system cannot find the file specified.\n');
						this.errorLevel = 1;
						return;
					}
					await this.kernel.fs.rm(posix, { recursive });
				}
				this.errorLevel = 0;
				return;
			}

			case 'DIR': {
				await this.cmdDir(args, io);
				return;
			}

			case 'TYPE': {
				if (args.length === 0) {
					await io.error('The syntax of the command is incorrect.\n');
					this.errorLevel = 1;
					return;
				}
				for (const target of args) {
					const posix = this.kernel.objectManager.windowsToPosix(target, this.cwdPosix);
					if (!(await this.kernel.fs.exists(posix))) {
						await io.error('The system cannot find the file specified.\n');
						this.errorLevel = 1;
						return;
					}
					const text = await this.kernel.fs.readFile(posix);
					await io.write(text.endsWith('\n') ? text : text + '\n');
				}
				this.errorLevel = 0;
				return;
			}

			case 'COPY': {
				const files = args.filter((a) => !a.startsWith('/'));
				if (files.length < 2) {
					await io.error('The syntax of the command is incorrect.\n');
					this.errorLevel = 1;
					return;
				}
				const srcPosix = this.kernel.objectManager.windowsToPosix(files[0], this.cwdPosix);
				let dstPosix = this.kernel.objectManager.windowsToPosix(files[1], this.cwdPosix);
				if (!(await this.kernel.fs.exists(srcPosix))) {
					await io.error('The system cannot find the file specified.\n');
					this.errorLevel = 1;
					return;
				}
				if ((await this.kernel.fs.exists(dstPosix)) && (await this.kernel.fs.stat(dstPosix)).isDirectory) {
					const base = srcPosix.split('/').pop() ?? 'file';
					dstPosix = `${dstPosix}/${base}`;
				}
				const bytes = await this.kernel.fs.readFileBytes(srcPosix);
				await this.kernel.fs.writeFileBytes(dstPosix, bytes);
				await io.write('        1 file(s) copied.\n');
				this.errorLevel = 0;
				return;
			}

			case 'DEL':
			case 'ERASE': {
				const targets = args.filter((a) => !a.startsWith('/'));
				if (targets.length === 0) {
					await io.error('The syntax of the command is incorrect.\n');
					this.errorLevel = 1;
					return;
				}
				for (const target of targets) {
					const posix = this.kernel.objectManager.windowsToPosix(target, this.cwdPosix);
					if (!(await this.kernel.fs.exists(posix))) {
						await io.error(`Could Not Find ${target}\n`);
						this.errorLevel = 1;
						return;
					}
					await this.kernel.fs.rm(posix, { recursive: false });
				}
				this.errorLevel = 0;
				return;
			}

			case 'REN':
			case 'RENAME': {
				if (args.length < 2) {
					await io.error('The syntax of the command is incorrect.\n');
					this.errorLevel = 1;
					return;
				}
				const srcPosix = this.kernel.objectManager.windowsToPosix(args[0], this.cwdPosix);
				const dstPosix = args[1].includes('\\') || args[1].includes('/') || args[1].includes(':')
					? this.kernel.objectManager.windowsToPosix(args[1], this.cwdPosix)
					: `${srcPosix.slice(0, srcPosix.lastIndexOf('/'))}/${args[1]}`;
				if (!(await this.kernel.fs.exists(srcPosix))) {
					await io.error('The system cannot find the file specified.\n');
					this.errorLevel = 1;
					return;
				}
				await this.kernel.fs.rename(srcPosix, dstPosix);
				this.errorLevel = 0;
				return;
			}

			case 'IF': {
				await this.cmdIf(rest, batchArgs, io, stdinText);
				return;
			}

			case 'CALL': {
				if (args.length === 0) {
					this.errorLevel = 0;
					return;
				}
				const posix = this.kernel.objectManager.windowsToPosix(args[0], this.cwdPosix);
				if (await this.kernel.fs.exists(posix)) {
					await this.runBatchScript(posix, args);
				} else {
					await this.runLine(rest, batchArgs);
				}
				return;
			}

			case 'START': {
				if (args.length === 0) {
					this.errorLevel = 0;
					return;
				}
				// Strip optional window title in quotes
				const startArgs = args[0] === '' ? args.slice(1) : args;
				if (startArgs.length === 0) return;
				const prog = startArgs[0];
				if (this.runExternal) {
					const code = await this.runExternal(prog, startArgs.slice(1), io);
					this.errorLevel = code ?? 0;
					return;
				}
				this.errorLevel = 0;
				return;
			}

			case 'REG': {
				await this.cmdReg(args, io);
				return;
			}

			case 'FINDSTR':
			case 'FIND': {
				const pattern = args.find((a) => !a.startsWith('/')) ?? '';
				const lines = stdinText.split('\n').filter((l) => l.toLowerCase().includes(pattern.toLowerCase()));
				if (lines.length > 0) {
					await io.write(lines.join('\n') + '\n');
					this.errorLevel = 0;
				} else {
					this.errorLevel = 1;
				}
				return;
			}

			case 'HELP': {
				await io.write(
					'LiberNT cmd.exe built-in commands:\n' +
					'  CALL, CD, CHDIR, CLS, COPY, DEL, DIR, ECHO, ERASE, EXIT, FIND,\n' +
					'  HOSTNAME, IF, IPCONFIG, MD, MKDIR, PATH, PAUSE, RD, REG, REM,\n' +
					'  REN, RMDIR, SET, START, SYSTEMINFO, TASKLIST, TYPE, VER, WHOAMI\n',
				);
				this.errorLevel = 0;
				return;
			}

			default: {
				// Check if it is a .bat / .cmd script in cwd or PATH
				const asPosix = this.kernel.objectManager.windowsToPosix(rawVerb, this.cwdPosix);
				if (/\.(bat|cmd)$/i.test(rawVerb) && (await this.kernel.fs.exists(asPosix))) {
					await this.runBatchScript(asPosix, [rawVerb, ...args]);
					return;
				}
				if (await this.kernel.fs.exists(asPosix + '.bat')) {
					await this.runBatchScript(asPosix + '.bat', [rawVerb, ...args]);
					return;
				}
				if (await this.kernel.fs.exists(asPosix + '.cmd')) {
					await this.runBatchScript(asPosix + '.cmd', [rawVerb, ...args]);
					return;
				}

				if (this.runExternal) {
					const code = await this.runExternal(rawVerb, args, io);
					if (code !== null) {
						this.errorLevel = code;
						return;
					}
				}

				await io.error(`'${rawVerb}' is not recognized as an internal or external command,\noperable program or batch file.\n`);
				this.errorLevel = 9009;
			}
		}
	}

	private async cmdSet(rest: string, io: NtIoStreams): Promise<void> {
		const trimmed = rest.trim();
		if (!trimmed) {
			const entries = [...this.envMap.values()].sort((a, b) => a.name.localeCompare(b.name));
			for (const { name, value } of entries) {
				await io.write(`${name}=${value}\n`);
			}
			this.errorLevel = 0;
			return;
		}
		if (/^\/a\s+/i.test(trimmed)) {
			const exprPart = trimmed.slice(2).trim();
			const eqIdx = exprPart.indexOf('=');
			if (eqIdx < 0) {
				try {
					const val = Math.trunc(evaluateArithmetic(exprPart));
					await io.write(`${val}\n`);
					this.errorLevel = 0;
				} catch (err) {
					await io.error(`${String((err as Error)?.message ?? err)}\n`);
					this.errorLevel = 1;
				}
				return;
			}
			const varName = exprPart.slice(0, eqIdx).trim();
			const rhs = exprPart.slice(eqIdx + 1).trim();
			// Substitute bare variable names in SET /A expressions
			const resolvedRhs = rhs.replace(/[A-Za-z_][A-Za-z0-9_]*/g, (ident) => {
				const v = this.getEnv(ident);
				return v !== undefined && /^-?\d+$/.test(v.trim()) ? v.trim() : '0';
			});
			try {
				const val = Math.trunc(evaluateArithmetic(resolvedRhs));
				this.setEnv(varName, String(val));
				this.errorLevel = 0;
			} catch (err) {
				await io.error(`${String((err as Error)?.message ?? err)}\n`);
				this.errorLevel = 1;
			}
			return;
		}
		const eqIdx = trimmed.indexOf('=');
		if (eqIdx < 0) {
			const prefix = trimmed.toLowerCase();
			const matches = [...this.envMap.values()]
				.filter((e) => e.name.toLowerCase().startsWith(prefix))
				.sort((a, b) => a.name.localeCompare(b.name));
			if (matches.length === 0) {
				await io.error(`Environment variable ${trimmed} not defined\n`);
				this.errorLevel = 1;
				return;
			}
			for (const { name, value } of matches) {
				await io.write(`${name}=${value}\n`);
			}
			this.errorLevel = 0;
			return;
		}
		const name = trimmed.slice(0, eqIdx).trim();
		const value = trimmed.slice(eqIdx + 1);
		if (value === '') this.deleteEnv(name);
		else this.setEnv(name, value);
		this.errorLevel = 0;
	}

	private async cmdDir(args: string[], io: NtIoStreams): Promise<void> {
		let bare = false;
		let targetArg = '';
		for (const a of args) {
			const low = a.toLowerCase();
			if (low === '/b') bare = true;
			else if (low.startsWith('/')) continue;
			else targetArg = a;
		}

		let dirPosix = this.cwdPosix;
		let filterRegex: RegExp | null = null;
		if (targetArg) {
			if (targetArg.includes('*') || targetArg.includes('?')) {
				const sep = Math.max(targetArg.lastIndexOf('\\'), targetArg.lastIndexOf('/'));
				const dirPart = sep >= 0 ? targetArg.slice(0, sep) : '';
				const patPart = sep >= 0 ? targetArg.slice(sep + 1) : targetArg;
				dirPosix = dirPart ? this.kernel.objectManager.windowsToPosix(dirPart, this.cwdPosix) : this.cwdPosix;
				filterRegex = wildcardToRegex(patPart);
			} else {
				dirPosix = this.kernel.objectManager.windowsToPosix(targetArg, this.cwdPosix);
			}
		}

		if (!(await this.kernel.fs.exists(dirPosix))) {
			await io.error('File Not Found\n');
			this.errorLevel = 1;
			return;
		}

		const st = await this.kernel.fs.stat(dirPosix);
		const winDir = this.kernel.objectManager.posixToWindows(dirPosix);
		if (!st.isDirectory) {
			if (bare) {
				await io.write((dirPosix.split('/').pop() ?? dirPosix) + '\n');
			} else {
				await io.write(` Directory of ${winDir.slice(0, winDir.lastIndexOf('\\'))}\n\n`);
				await io.write(`${String(st.size).padStart(14, ' ')} ${dirPosix.split('/').pop()}\n`);
			}
			this.errorLevel = 0;
			return;
		}

		const names = (await this.kernel.fs.readdir(dirPosix))
			.filter((n) => !filterRegex || filterRegex.test(n))
			.sort((a, b) => a.localeCompare(b));

		if (bare) {
			for (const name of names) {
				await io.write(name + '\n');
			}
			this.errorLevel = 0;
			return;
		}

		const drive = winDir[0] || 'C';
		await io.write(` Volume in drive ${drive} is LiberNT\n`);
		await io.write(` Volume Serial Number is 1337-CAFE\n\n`);
		await io.write(` Directory of ${winDir}\n\n`);

		let fileCount = 0;
		let dirCount = 0;
		let totalBytes = 0;

		for (const name of names) {
			const child = dirPosix === '/' ? `/${name}` : `${dirPosix}/${name}`;
			try {
				const cst = await this.kernel.fs.stat(child);
				const dt = new Date(cst.mtimeMs || Date.now());
				const dateStr = `${String(dt.getMonth() + 1).padStart(2, '0')}/${String(dt.getDate()).padStart(2, '0')}/${dt.getFullYear()}  ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}`;
				if (cst.isDirectory) {
					dirCount++;
					await io.write(`${dateStr}    <DIR>          ${name}\n`);
				} else {
					fileCount++;
					totalBytes += cst.size;
					await io.write(`${dateStr}    ${String(cst.size).padStart(14, ' ')} ${name}\n`);
				}
			} catch {
				// Skip inaccessible entries
			}
		}

		await io.write(`               ${fileCount} File(s)    ${totalBytes} bytes\n`);
		await io.write(`               ${dirCount} Dir(s)\n`);
		this.errorLevel = 0;
	}

	private async cmdIf(rest: string, batchArgs: string[], io: NtIoStreams, stdinText: string): Promise<void> {
		let s = rest.trim();
		let negate = false;
		if (/^not\s+/i.test(s)) {
			negate = true;
			s = s.slice(4).trim();
		}

		let cond = false;
		let body = '';

		const existMatch = /^exist\s+("[^"]+"|\S+)\s+([\s\S]+)$/i.exec(s);
		const errMatch = /^errorlevel\s+(\d+)\s+([\s\S]+)$/i.exec(s);
		const eqMatch = /^("[^"]*"|\S+)==("[^"]*"|\S+)\s+([\s\S]+)$/.exec(s);

		if (existMatch) {
			const p = existMatch[1].replace(/^"(.*)"$/, '$1');
			const posix = this.kernel.objectManager.windowsToPosix(p, this.cwdPosix);
			cond = await this.kernel.fs.exists(posix);
			body = existMatch[2];
		} else if (errMatch) {
			cond = this.errorLevel >= parseInt(errMatch[1], 10);
			body = errMatch[2];
		} else if (eqMatch) {
			cond = eqMatch[1] === eqMatch[2];
			body = eqMatch[3];
		} else {
			await io.error('The syntax of the command is incorrect.\n');
			this.errorLevel = 1;
			return;
		}

		if (negate) cond = !cond;
		if (cond && body.trim()) {
			await this.dispatchCommand(body, batchArgs, io, stdinText);
		}
	}

	private async cmdReg(args: string[], io: NtIoStreams): Promise<void> {
		const sub = (args[0] ?? '').toUpperCase();
		if (sub === 'QUERY' && args[1]) {
			const keyPath = args[1];
			let valueName: string | null = null;
			for (let i = 2; i < args.length; i++) {
				if (args[i].toLowerCase() === '/v' && args[i + 1]) {
					valueName = args[++i];
				}
			}
			if (!this.kernel.registry.hasKey(keyPath)) {
				await io.error('ERROR: The system was unable to find the specified registry key or value.\n');
				this.errorLevel = 1;
				return;
			}
			await io.write(`\n${keyPath}\n`);
			if (valueName !== null) {
				const val = this.kernel.registry.queryValue(keyPath, valueName);
				if (!val) {
					await io.error('ERROR: The system was unable to find the specified registry key or value.\n');
					this.errorLevel = 1;
					return;
				}
				await io.write(`    ${valueName}    ${regTypeName(val.type)}    ${String(val.data)}\n`);
			} else {
				const vals = this.kernel.registry.enumValues(keyPath) ?? [];
				for (const { name, value } of vals) {
					await io.write(`    ${name || '(Default)'}    ${regTypeName(value.type)}    ${String(value.data)}\n`);
				}
				const subs = this.kernel.registry.enumSubKeys(keyPath) ?? [];
				for (const s of subs) {
					await io.write(`\n${keyPath}\\${s}\n`);
				}
			}
			this.errorLevel = 0;
			return;
		}

		if (sub === 'ADD' && args[1]) {
			const keyPath = args[1];
			let valueName = '';
			let typeStr = 'REG_SZ';
			let dataStr = '';
			for (let i = 2; i < args.length; i++) {
				const flag = args[i].toLowerCase();
				if (flag === '/v' && args[i + 1] !== undefined) valueName = args[++i];
				else if (flag === '/t' && args[i + 1] !== undefined) typeStr = args[++i].toUpperCase();
				else if (flag === '/d' && args[i + 1] !== undefined) dataStr = args[++i];
			}
			if (typeStr === 'REG_DWORD') {
				this.kernel.registry.setValue(keyPath, valueName, {
					type: RegValueType.REG_DWORD,
					data: parseInt(dataStr, 0) >>> 0,
				});
			} else if (typeStr === 'REG_EXPAND_SZ') {
				this.kernel.registry.setValue(keyPath, valueName, {
					type: RegValueType.REG_EXPAND_SZ,
					data: dataStr,
				});
			} else {
				this.kernel.registry.setValue(keyPath, valueName, {
					type: RegValueType.REG_SZ,
					data: dataStr,
				});
			}
			await this.kernel.registry.save(this.kernel.fs);
			await io.write('The operation completed successfully.\n');
			this.errorLevel = 0;
			return;
		}

		if (sub === 'DELETE' && args[1]) {
			const keyPath = args[1];
			let valueName: string | null = null;
			for (let i = 2; i < args.length; i++) {
				if (args[i].toLowerCase() === '/v' && args[i + 1]) valueName = args[++i];
			}
			const ok = valueName !== null
				? this.kernel.registry.deleteValue(keyPath, valueName)
				: this.kernel.registry.deleteKey(keyPath);
			if (!ok) {
				await io.error('ERROR: The system was unable to find the specified registry key or value.\n');
				this.errorLevel = 1;
				return;
			}
			await this.kernel.registry.save(this.kernel.fs);
			await io.write('The operation completed successfully.\n');
			this.errorLevel = 0;
			return;
		}

		await io.write('Usage: REG [QUERY | ADD | DELETE] <KeyName> [/v ValueName] [/t Type] [/d Data]\n');
		this.errorLevel = 0;
	}
}
