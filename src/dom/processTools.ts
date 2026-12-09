// User-space process inspection for Dusk workers. These are Dusk PIDs, not
// host OS PIDs, and no Linux /proc kernel is implied. In the full build the
// native session's processes are listed too (src/dom/nativeHost.ts): they
// share the pid space, and a native program started from dsh has one row,
// the pid of both kernels.
import type { ProcessManager } from '@nightnetwork/dusk';
import { getHostProcess, listHostProcesses, signalHostProcess } from './hostProcessRegistry';

type DuskRecord = NonNullable<ReturnType<ProcessManager['getProcessRecord']>>;
type ProcessRecord = Pick<DuskRecord, 'pid' | 'ppid' | 'pgid' | 'argv' | 'argv0' | 'execPath' | 'title' | 'cwd' | 'startTime'>;

// processes of another kernel in the same pid space
export interface ForeignProcess {
	pid: number;
	ppid: number;
	pgid: number;
	name: string;
	argv: string[];
}
export interface ForeignProcessSource {
	list(): ForeignProcess[];
	signal(pid: number, signal: string): boolean;
}
let foreign: ForeignProcessSource | null = null;
export const setForeignProcessSource = (source: ForeignProcessSource | null): void => {
	foreign = source;
};
const foreignRecords = (manager: ProcessManager): ProcessRecord[] => {
	let list: ForeignProcess[] = [];
	try {
		list = foreign?.list() ?? [];
	} catch {
		// the other kernel is starting or gone
	}
	return list
		.filter((entry) => !manager.getProcessRecord(entry.pid))
		.map((entry) => ({
			pid: entry.pid,
			ppid: entry.ppid,
			pgid: entry.pgid,
			argv: entry.argv.length ? [...entry.argv] : [entry.name],
			argv0: entry.argv[0] || entry.name,
			execPath: entry.name,
			title: entry.name,
			cwd: '?',
			startTime: Date.now(),
		}));
};

const hostRecords = (manager: ProcessManager): ProcessRecord[] =>
	listHostProcesses()
		.filter((entry) => !manager.getProcessRecord(entry.pid))
		.map((entry) => ({
			pid: entry.pid,
			ppid: entry.ppid,
			pgid: entry.pgid,
			argv: entry.cmdline.length ? [...entry.cmdline] : [entry.comm],
			argv0: entry.cmdline[0] || entry.comm,
			execPath: entry.execPath,
			title: entry.comm,
			cwd: entry.cwd,
			startTime: entry.startTime,
		}));

const activeRecords = (manager: ProcessManager): ProcessRecord[] => {
	const seen = new Set<number>();
	const merged: ProcessRecord[] = [];
	const push = (record: ProcessRecord): void => {
		if (seen.has(record.pid)) return;
		seen.add(record.pid);
		merged.push(record);
	};
	for (const pid of manager.activePids()) {
		const record = manager.getProcessRecord(pid);
		if (record) push(record);
	}
	for (const record of foreignRecords(manager)) push(record);
	for (const record of hostRecords(manager)) push(record);
	return merged.sort((a, b) => a.pid - b.pid);
};

const commandLine = (record: ProcessRecord): string =>
	[record.argv0 || record.execPath || record.title || 'process', ...record.argv.slice(1)].filter(Boolean).join(' ');

const signalNames = [
	'HUP',
	'INT',
	'QUIT',
	'KILL',
	'USR1',
	'USR2',
	'PIPE',
	'ALRM',
	'TERM',
	'CHLD',
	'CONT',
	'STOP',
	'TSTP',
	'TTIN',
	'TTOU',
	'WINCH',
] as const;
type SupportedSignal = (typeof signalNames)[number] | '0';
const signalNumbers: Readonly<Record<string, SupportedSignal>> = {
	'0': '0',
	'1': 'HUP',
	'2': 'INT',
	'3': 'QUIT',
	'9': 'KILL',
	'10': 'USR1',
	'12': 'USR2',
	'13': 'PIPE',
	'14': 'ALRM',
	'15': 'TERM',
	'17': 'CHLD',
	'18': 'CONT',
	'19': 'STOP',
	'20': 'TSTP',
	'21': 'TTIN',
	'22': 'TTOU',
	'28': 'WINCH',
};

// Job control (src/dom/jobControl.ts) reports stopped workers.
let processState: (pid: number) => string = () => 'S';
export const setProcessStateSource = (source: (pid: number) => string): void => {
	processState = source;
};

const parseSignal = (text: string): SupportedSignal | undefined => {
	const input = text.trim().toUpperCase().replace(/^SIG/, '');
	if (signalNames.includes(input as (typeof signalNames)[number])) return input as SupportedSignal;
	return signalNumbers[input];
};

const commandPath = (record: ProcessRecord): string => {
	const value = record.execPath || record.argv0 || record.title;
	return value.split('/').pop() || value;
};

const fixed = (value: string | number, width: number): string => String(value).padStart(width, ' ');
const pad = (value: string | number, width: number): string => String(value).padEnd(width, ' ');

interface PsColumns {
	headers: string[];
	cells: Array<(record: ProcessRecord) => string>;
}

const psColumns: Record<string, [string, (record: ProcessRecord) => string]> = {
	pid: ['PID', (record) => String(record.pid)],
	ppid: ['PPID', (record) => String(record.ppid)],
	pgid: ['PGID', (record) => String(record.pgid)],
	user: ['USER', () => 'user'],
	uid: ['UID', () => '1000'],
	tty: ['TTY', () => '?'],
	stat: ['STAT', (record) => getHostProcess(record.pid)?.state ?? processState(record.pid)],
	state: ['S', (record) => getHostProcess(record.pid)?.state ?? processState(record.pid)],
	time: [
		'TIME',
		(record) => {
			const host = getHostProcess(record.pid);
			if (!host) return '?';
			const secs = Math.floor((host.userMicros + host.systemMicros) / 1_000_000);
			return String(Math.floor(secs / 60)) + ':' + String(secs % 60).padStart(2, '0');
		},
	],
	cpu: ['%CPU', () => '?'],
	pcpu: ['%CPU', () => '?'],
	pmem: [
		'%MEM',
		(record) => {
			const host = getHostProcess(record.pid);
			if (!host) return '?';
			const totalGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
			const totalBytes = Math.max(1, totalGb * 1024 * 1024 * 1024);
			return ((host.rssBytes / totalBytes) * 100).toFixed(1);
		},
	],
	rss: [
		'RSS',
		(record) => {
			const host = getHostProcess(record.pid);
			return host ? String(Math.round(host.rssBytes / 1024)) : '?';
		},
	],
	vsz: [
		'VSZ',
		(record) => {
			const host = getHostProcess(record.pid);
			return host ? String(Math.round(host.vsizeBytes / 1024)) : '?';
		},
	],
	comm: ['COMMAND', commandPath],
	command: ['COMMAND', commandLine],
	args: ['COMMAND', commandLine],
	cwd: ['CWD', (record) => record.cwd],
	etime: [
		'ELAPSED',
		(record) => {
			const elapsed = Math.max(0, Math.floor((Date.now() - record.startTime) / 1000));
			const minutes = Math.floor(elapsed / 60);
			return String(minutes) + ':' + String(elapsed % 60).padStart(2, '0');
		},
	],
};

const psHelp =
	[
		'Usage: ps [-e] [-f] [-p PID[,PID...]] [-o FIELD[,FIELD...]] [--no-headers]',
		'       ps aux',
		'Inspect Dusk guest processes, not host operating system processes.',
		'Fields: ' + Object.keys(psColumns).join(', '),
		'STAT is S (sleeping) or T (stopped by job control). CPU use and TTY are unavailable in the browser runtime.',
	].join('\n') + '\n';

const ps = (manager: ProcessManager, args: string[]): { stdout?: string; stderr?: string; status: number } => {
	let columns = ['pid', 'ppid', 'pgid', 'args'];
	let selectPids: Set<number> | undefined;
	let headers = true;
	let full = false;
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === '--help') return { stdout: psHelp, status: 0 };
		if (arg === '--no-headers') {
			headers = false;
			continue;
		}
		if (arg === '-o' || arg.startsWith('-o')) {
			const text = arg === '-o' ? args[++index] : arg.slice(2);
			if (!text) return { stderr: 'ps: option requires an argument: -o\n', status: 2 };
			columns = text
				.split(',')
				.map((field) => field.trim().toLowerCase())
				.filter(Boolean);
			if (!columns.length || columns.some((field) => !Object.hasOwn(psColumns, field)))
				return { stderr: 'ps: unknown output field: ' + text + '\n', status: 2 };
			continue;
		}
		if (arg === '-p' || arg.startsWith('-p')) {
			const text = arg === '-p' ? args[++index] : arg.slice(2);
			if (!text) return { stderr: 'ps: option requires an argument: -p\n', status: 2 };
			const ids = text.split(',').map((value) => value.trim());
			if (ids.some((value) => !/^[1-9]\d*$/.test(value)))
				return { stderr: 'ps: invalid PID list: ' + text + '\n', status: 2 };
			selectPids ??= new Set();
			for (const id of ids) selectPids.add(Number(id));
			continue;
		}
		if (arg === 'aux' || arg === '-aux') {
			columns = ['user', 'pid', 'cpu', 'pmem', 'stat', 'etime', 'args'];
			continue;
		}
		if (/^-[aefx]+$/.test(arg)) {
			if (arg.includes('f')) full = true;
			continue;
		}
		return { stderr: 'ps: unsupported option: ' + arg + '\n' + psHelp, status: 2 };
	}
	if (full && columns.join(',') === 'pid,ppid,pgid,args') columns = ['user', 'pid', 'ppid', 'pgid', 'etime', 'args'];
	const records = activeRecords(manager).filter((record) => !selectPids || selectPids.has(record.pid));
	const fields: PsColumns = {
		headers: columns.map((field) => psColumns[field][0]),
		cells: columns.map((field) => psColumns[field][1]),
	};
	const widths = fields.headers.map((header, index) =>
		Math.max(header.length, ...records.map((record) => fields.cells[index](record).length))
	);
	const lines: string[] = [];
	if (headers)
		lines.push(
			fields.headers
				.map((header, i) => pad(header, widths[i]))
				.join('  ')
				.trimEnd()
		);
	for (const record of records) {
		lines.push(
			fields.cells
				.map((cell, i) => {
					const result = cell(record);
					return columns[i] === 'args' ||
						columns[i] === 'command' ||
						columns[i] === 'comm' ||
						columns[i] === 'cwd' ||
						columns[i] === 'user'
						? pad(result, widths[i])
						: fixed(result, widths[i]);
				})
				.join('  ')
				.trimEnd()
		);
	}
	return { stdout: lines.length ? lines.join('\n') + '\n' : '', status: 0 };
};

const killHelp =
	[
		'Usage: kill [-s SIGNAL | -SIGNAL] PID...',
		'       kill -0 PID            check if a guest process exists',
		'       kill -s SIGNAL -- -PGID  signal a guest process group',
		'       kill -l                list recognized guest signals',
		'Recognized: ' + signalNames.map((name) => 'SIG' + name).join(', '),
		'Only Dusk guest processes may be signaled.',
		'Unhandled fatal signals end the worker with status 128+n after a 1 s handler grace period.',
		'SIGSTOP/SIGTSTP hold the process kernel calls until SIGCONT; a busy worker keeps computing.',
	].join('\n') + '\n';

const kill = (manager: ProcessManager, args: string[]): { stdout?: string; stderr?: string; status: number } => {
	if (args.includes('--help') || args.length === 0) return { stdout: killHelp, status: args.length === 0 ? 2 : 0 };
	if (args.length === 1 && (args[0] === '-l' || args[0] === '-L'))
		return { stdout: signalNames.map((name) => 'SIG' + name).join(' ') + '\n', status: 0 };
	let index = 0;
	let signame: SupportedSignal = 'TERM';
	const first = args[0];
	if (first === '-s' || first === '--signal') {
		const name = args[1];
		const parsed = name && parseSignal(name);
		if (!parsed) return { stderr: 'kill: unsupported signal: ' + name + '\n', status: 2 };
		signame = parsed;
		index = 2;
	} else if (first?.startsWith('-') && first !== '--') {
		const parsed = parseSignal(first.slice(1));
		if (parsed) {
			signame = parsed;
			index = 1;
		}
	}
	if (args[index] === '--') index++;
	if (index >= args.length) return { stderr: 'kill: missing PID\n', status: 2 };
	const errors: string[] = [];
	let sent = 0;
	for (const raw of args.slice(index)) {
		if (!/^-?[1-9]\d*$/.test(raw)) {
			errors.push('kill: invalid guest PID: ' + raw);
			continue;
		}
		const pid = Number(raw);
		if (!Number.isSafeInteger(pid)) {
			errors.push('kill: invalid guest PID: ' + raw);
			continue;
		}
		const hosts = listHostProcesses().filter((entry) => (pid > 0 ? entry.pid === pid : entry.pgid === -pid));
		if (hosts.length) {
			if (signame !== '0') {
				for (const entry of hosts) signalHostProcess(entry.pid, 'SIG' + signame);
			}
			sent++;
			continue;
		}
		const others = foreignRecords(manager).filter((record) => (pid > 0 ? record.pid === pid : record.pgid === -pid));
		if (signame !== '0') for (const record of others) foreign?.signal(record.pid, 'SIG' + signame);
		const targets = (
			pid > 0
				? [pid]
				: manager.activePids().filter((candidate) => manager.getProcessRecord(candidate)?.pgid === -pid)
		)
			.map((candidate) => ({ pid: candidate, process: manager.getProcess(candidate) }))
			.filter(
				(candidate): candidate is { pid: number; process: NonNullable<typeof candidate.process> } =>
					candidate.process !== undefined
			);
		if (!targets.length && others.length) {
			sent++;
			continue;
		}
		if (!targets.length) {
			errors.push('kill: (' + raw + '): No such guest process' + (pid < 0 ? ' group' : ''));
			continue;
		}
		// The kernel's job control replaces Dusk's delivery with POSIX-like
		// default dispositions (see src/dom/jobControl.ts).
		if (signame !== '0') for (const target of targets) manager._deliverSignal(target.pid, 'SIG' + signame);
		sent++;
	}
	return { stderr: errors.length ? errors.join('\n') + '\n' : '', status: errors.length ? 1 : sent ? 0 : 1 };
};

const pgrepHelp = 'Usage: pgrep [-f] [-x] [-a] [-P PPID] PATTERN\nFind Dusk guest processes by name or arguments.\n';
const pgrep = (manager: ProcessManager, args: string[]): { stdout?: string; stderr?: string; status: number } => {
	let full = false;
	let exact = false;
	let showArgs = false;
	let parent: number | null = null;
	let index = 0;
	for (; index < args.length; index++) {
		const arg = args[index];
		if (arg === '--help') return { stdout: pgrepHelp, status: 0 };
		if (arg === '-P') {
			const target = args[++index];
			if (!target || !/^\d+$/.test(target)) return { stderr: 'pgrep: invalid parent PID\n', status: 2 };
			parent = Number(target);
		} else if (/^-[fxa]+$/.test(arg)) {
			full ||= arg.includes('f');
			exact ||= arg.includes('x');
			showArgs ||= arg.includes('a');
		} else break;
	}
	if (args.length - index !== 1) return { stderr: pgrepHelp, status: 2 };
	const pattern = args[index];
	if (pattern.length > 200) return { stderr: 'pgrep: pattern too long\n', status: 2 };
	let regex: RegExp;
	try {
		regex = new RegExp(exact ? '^(?:' + pattern + ')$' : pattern);
	} catch {
		return { stderr: 'pgrep: invalid regular expression\n', status: 2 };
	}
	const rows = activeRecords(manager).filter((record) => {
		if (parent !== null && record.ppid !== parent) return false;
		return regex.test(full ? commandLine(record) : commandPath(record));
	});
	return {
		stdout:
			rows.map((record) => record.pid + (showArgs ? ' ' + commandLine(record) : '')).join('\n') +
			(rows.length ? '\n' : ''),
		status: rows.length ? 0 : 1,
	};
};

const unameFields: Readonly<Record<string, string>> = {
	s: 'vibeOS',
	n: 'vibeos',
	r: '0.1.0',
	v: '#1 Browser Worker Userspace',
	m: 'browser-js',
	p: 'unknown',
	i: 'unknown',
	o: 'vibeOS',
};

const uname = (args: string[]): { stdout?: string; stderr?: string; status: number } => {
	const help = 'Usage: uname [-snrvmipoa]\nReports the vibeOS virtual runtime, not the host Linux kernel.\n';
	if (args.includes('--help')) return { stdout: help, status: 0 };
	const flags = args.length ? args.join('').replace(/-/g, '') : 's';
	if (!flags || /[^snrvmipoa]/.test(flags)) return { stderr: 'uname: unsupported option\n' + help, status: 2 };
	const selection = flags.includes('a') ? 'snrvmo' : [...new Set(flags)].join('');
	return { stdout: [...selection].map((flag) => unameFields[flag]).join(' ') + '\n', status: 0 };
};

const id = (args: string[]): { stdout?: string; stderr?: string; status: number } => {
	const help = 'Usage: id [-u|-g|-G] [-n] [USER]\nVirtual guest identity only, not host OS permissions.\n';
	if (args.includes('--help')) return { stdout: help, status: 0 };
	let operation = '';
	let names = false;
	let username: string | undefined;
	for (const arg of args) {
		if (arg.startsWith('-') && arg !== '-') {
			for (const flag of arg.slice(1)) {
				if (flag === 'n') names = true;
				else if ('ugG'.includes(flag)) {
					if (operation && operation !== flag)
						return { stderr: 'id: only one of -u, -g and -G is allowed\n', status: 2 };
					operation = flag;
				} else return { stderr: 'id: unsupported option: -' + flag + '\n' + help, status: 2 };
			}
		} else if (username === undefined) username = arg;
		else return { stderr: 'id: too many arguments\n' + help, status: 2 };
	}
	if (username && username !== 'user' && username !== '1000')
		return { stderr: 'id: no such guest user: ' + username + '\n', status: 1 };
	if (names && !operation) return { stderr: 'id: -n requires -u, -g or -G\n', status: 2 };
	if (operation) return { stdout: (names ? 'user' : '1000') + '\n', status: 0 };
	return { stdout: 'uid=1000(user) gid=1000(user) groups=1000(user)\n', status: 0 };
};

const hostname = (args: string[]): { stdout?: string; stderr?: string; status: number } => {
	if (args.length === 0 || (args.length === 1 && args[0] === '-s')) return { stdout: 'vibeos\n', status: 0 };
	if (args.length === 1 && args[0] === '--help')
		return { stdout: 'Usage: hostname [-s]\nPrint the virtual vibeOS guest hostname.\n', status: 0 };
	return { stderr: 'hostname: cannot change the browser guest hostname\n', status: 2 };
};

const groups = (args: string[]): { stdout?: string; stderr?: string; status: number } => {
	if (args.length === 1 && args[0] === '--help')
		return { stdout: 'Usage: groups [USER]\nPrint virtual guest group membership.\n', status: 0 };
	if (args.length > 1 || (args.length === 1 && !['user', '1000'].includes(args[0])))
		return { stderr: 'groups: unknown guest user\n', status: 1 };
	return { stdout: 'user\n', status: 0 };
};

// Direct host-side entry point for integrations that do not use Dusk shell PATH
// lookup. The identity describes the virtual guest, never the browser host.
export const runGuestIdentityTool = (
	command: 'uname' | 'id' | 'hostname' | 'groups',
	args: readonly string[] = []
): { stdout?: string; stderr?: string; status: number } => {
	if (!Array.isArray(args) || args.some((item) => typeof item !== 'string'))
		throw new TypeError('Guest identity arguments must be strings');
	const argv = [...args];
	switch (command) {
		case 'uname':
			return uname(argv);
		case 'id':
			return id(argv);
		case 'hostname':
			return hostname(argv);
		case 'groups':
			return groups(argv);
	}
};

export const registerProcessTools = (manager: ProcessManager): void => {
	const register = (
		name: string,
		handler: (args: string[]) => { stdout?: string; stderr?: string; status: number }
	): void => {
		manager.registerHostBinary(name, ({ args }) => handler(args));
		// Dusk invokes regular HostBinary through spawnSync inside its shell,
		// but external kernel.spawn/execFile require StreamingHostBinary.
		manager.registerStreamingHostBinary(name, ({ args, stdout, stderr }) => {
			let killed = false;
			const exit = (async () => {
				try {
					const result = handler(args);
					if (killed) return 137;
					const encoder = new TextEncoder();
					if (result.stdout) await stdout(encoder.encode(result.stdout));
					if (result.stderr) await stderr(encoder.encode(result.stderr));
					return result.status;
				} catch (error) {
					await stderr(new TextEncoder().encode(String(error) + '\n'));
					return 1;
				}
			})();
			return {
				exit,
				kill: () => {
					killed = true;
				},
			};
		});
		manager.registerAlias('/bin/' + name, name);
	};
	register('ps', (args) => ps(manager, args));
	register('kill', (args) => kill(manager, args));
	register('pgrep', (args) => pgrep(manager, args));
	register('uname', uname);
	register('id', id);
	register('hostname', hostname);
	register('groups', groups);
	// The interactive shell runs sleep as this child process, so the terminal's
	// ^Z stops it as a job (jobs, fg, bg). Its timer runs on while stopped, as
	// time a stopped nanosleep spends stopped still counts. No /bin alias:
	// /bin/sleep stays Dusk's own script.
	manager.registerStreamingHostBinary('sleep', ({ args, stderr }) => {
		let timer: ReturnType<typeof setTimeout> | undefined;
		let wake: (status: number) => void = () => {};
		const exit = new Promise<number>((resolve) => (wake = resolve));
		const fail = (text: string): void => {
			void stderr(new TextEncoder().encode('sleep: ' + text + '\n')).then(() => wake(1));
		};
		const units: Record<string, number> = { '': 1000, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
		let total = 0;
		for (const arg of args) {
			const match = /^(\d+\.?\d*|\.\d+)([smhd]?)$/.exec(arg);
			if (arg === 'inf' || arg === 'infinity') total = Infinity;
			else if (match) total += Number(match[1]) * units[match[2]];
			else {
				fail("invalid time interval '" + arg + "'");
				return { exit, kill: () => {} };
			}
		}
		if (!args.length) fail('missing operand');
		else if (total !== Infinity) {
			// setTimeout takes at most 2^31-1 ms; longer sleeps wait in steps
			const until = performance.now() + total;
			const step = (): void => {
				const left = until - performance.now();
				if (left <= 0) wake(0);
				else timer = setTimeout(step, Math.min(left, 2 ** 31 - 1));
			};
			step();
		}
		return { exit, kill: () => clearTimeout(timer) };
	});
};
