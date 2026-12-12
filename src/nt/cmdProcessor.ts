// Pure TypeScript Windows cmd.exe command processor.
// Supports quoting, %VAR% expansion, chaining, pipes, redirection, batch scripts,
// and pluggable FS, process, SCM, and registry hooks for Node tests and browser NT runtime.

import { NtRegistry, formatRegValue, regTypeName } from './registry';
import {
	ScmAccess,
	ServiceAccess,
	ServiceControl,
	ServiceControlManager,
	ServiceErrorControl,
	ServiceStartType,
	ServiceState,
	ServiceType,
} from './services';
import type { NtFsLike, NtProcessRecord, RegValue } from './types';
import {
	getNetworkState,
	hasVlanController,
	ipToString,
	linkLocalFromMac,
	prefixMask,
	requestVlan,
	vlanIsUp,
	vlanMac,
} from '../dom/networkState';
import { RegValueType } from './types';

export interface CmdFsEntry {
	name: string;
	isDirectory: boolean;
	size: number;
	mtimeMs: number;
}

export interface CmdVirtualFs {
	exists(winPath: string): Promise<boolean> | boolean;
	isDirectory(winPath: string): Promise<boolean> | boolean;
	readText(winPath: string): Promise<string> | string;
	writeText(winPath: string, content: string, append?: boolean): Promise<void> | void;
	readdir(winPath: string): Promise<CmdFsEntry[]> | CmdFsEntry[];
	mkdir(winPath: string, recursive?: boolean): Promise<void> | void;
	rmdir(winPath: string, recursive?: boolean): Promise<void> | void;
	unlink(winPath: string): Promise<void> | void;
	copyFile(srcWinPath: string, dstWinPath: string): Promise<void> | void;
	rename(srcWinPath: string, dstWinPath: string): Promise<void> | void;
}

export interface CmdProcessProvider {
	listProcesses(): NtProcessRecord[];
	killByPid(pid: number, force?: boolean): boolean;
	killByImageName(imageName: string, force?: boolean): number;
	startProcess?(target: string, args: string[], cwd: string): NtProcessRecord | null;
}

export interface CmdHostConfig {
	computerName?: string;
	userName?: string;
	domainName?: string;
	osName?: string;
	osVersion?: string;
	osBuild?: string;
	architecture?: string;
	processorName?: string;
	processorCount?: number;
	totalMemoryMb?: number;
	availableMemoryMb?: number;
	ipAddress?: string;
	subnetMask?: string;
	gateway?: string;
	dnsServer?: string;
	macAddress?: string;
	now?: () => Date;
}

export interface CmdProcessorOptions {
	fs?: CmdVirtualFs;
	processes?: CmdProcessProvider;
	scm?: ServiceControlManager;
	registry?: NtRegistry;
	cwd?: string;
	env?: Record<string, string>;
	host?: CmdHostConfig;
	onLaunchApp?: (target: string, args: string[]) => Promise<boolean> | boolean;
	// the console renders VT colour (SGR) sequences; off for tests and plain-text hosts
	vt?: boolean;
}

const IPCONFIG_USAGE = [
	'',
	'USAGE:',
	'    ipconfig [/allcompartments] [/? | /all |',
	'                                 /renew [adapter] | /release [adapter] |',
	'                                 /renew6 [adapter] | /release6 [adapter] |',
	'                                 /flushdns | /displaydns | /registerdns ]',
	'',
	'where',
	'    adapter             Connection name',
	'                       (wildcard characters * and ? allowed, see examples)',
	'',
	'    Options:',
	'       /?               Display this help message',
	'       /all             Display full configuration information.',
	'       /release         Release the IPv4 address for the specified adapter.',
	'       /release6        Release the IPv6 address for the specified adapter.',
	'       /renew           Renew the IPv4 address for the specified adapter.',
	'       /renew6          Renew the IPv6 address for the specified adapter.',
	'       /flushdns        Purges the DNS Resolver cache.',
	'       /registerdns     Refreshes all DHCP leases and re-registers DNS names',
	'       /displaydns      Display the contents of the DNS Resolver Cache.',
	'',
	'The default is to display only the IP address, subnet mask and',
	'default gateway for each adapter bound to TCP/IP.',
	'',
	'Examples:',
	'    > ipconfig                       ... Show information',
	'    > ipconfig /all                  ... Show detailed information',
	'    > ipconfig /renew                ... renew all adapters',
	'    > ipconfig /renew vLAN           ... renew the vLAN adapter: a new ASSIGN from the relay',
	'    > ipconfig /release vLAN         ... leave the virtual LAN',
	'',
].join('\r\n');

export const CMD_PALETTE_16: readonly string[] = [
	'#000000', // 0: Black
	'#000080', // 1: Blue
	'#008000', // 2: Green
	'#008080', // 3: Aqua
	'#800000', // 4: Red
	'#800080', // 5: Purple
	'#808000', // 6: Yellow
	'#C0C0C0', // 7: White (Light Gray)
	'#808080', // 8: Gray
	'#0000FF', // 9: Light Blue
	'#00FF00', // A: Light Green
	'#00FFFF', // B: Light Aqua
	'#FF0000', // C: Light Red
	'#FF00FF', // D: Light Purple
	'#FFFF00', // E: Light Yellow
	'#FFFFFF', // F: Bright White
];

const SUPPORTED_CODE_PAGES = new Set<number>([
	437, 737, 775, 850, 852, 855, 857, 858, 860, 861, 862, 863, 865, 866, 869,
	874, 932, 936, 949, 950, 1250, 1251, 1252, 1253, 1254, 1255, 1256, 1257, 1258,
	20127, 28591, 65000, 65001,
]);

export interface CmdConsoleColor {
	attr: number;
	hex: string;
	bg: string;
	fg: string;
}

export interface CmdConsoleDimensions {
	cols: number;
	lines: number;
}

export interface CmdExecutionResult {
	stdout: string;
	stderr: string;
	exitCode: number;
	cwd: string;
	cleared: boolean;
	exited: boolean;
	durationMs: number;
	color?: CmdConsoleColor;
	title?: string;
	dimensions?: CmdConsoleDimensions;
	codePage?: number;
}

interface ParsedRedirection {
	mode: 'overwrite' | 'append';
	target: string;
}

interface ParsedSimpleCommand {
	raw: string;
	tokens: string[];
	redirection: ParsedRedirection | null;
}

interface ParsedPipeline {
	commands: ParsedSimpleCommand[];
}

type ChainOperator = 'always' | 'and' | 'or';

interface ParsedChainNode {
	operator: ChainOperator;
	pipeline: ParsedPipeline;
}

interface MemoryFsNode {
	isDirectory: boolean;
	content: string;
	mtimeMs: number;
}

export function normalizeWinPath(input: string, cwd = 'C:\\'): string {
	let raw = input.trim().replace(/\//g, '\\');
	if (!raw) return ensureDriveRoot(cwd);

	// Handle drive-only like "C:" -> "C:\"
	if (/^[a-zA-Z]:$/.test(raw)) {
		return raw.toUpperCase() + '\\';
	}

	let drive = 'C:';
	let rest = raw;
	if (/^[a-zA-Z]:/.test(raw)) {
		drive = raw.slice(0, 2).toUpperCase();
		rest = raw.slice(2);
		if (!rest.startsWith('\\')) {
			const baseCwd = ensureDriveRoot(cwd);
			const cwdDrive = baseCwd.slice(0, 2).toUpperCase();
			if (cwdDrive === drive) {
				rest = baseCwd.slice(2) + '\\' + rest;
			} else {
				rest = '\\' + rest;
			}
		}
	} else if (raw.startsWith('\\')) {
		drive = ensureDriveRoot(cwd).slice(0, 2).toUpperCase();
		rest = raw;
	} else {
		const baseCwd = ensureDriveRoot(cwd);
		drive = baseCwd.slice(0, 2).toUpperCase();
		rest = baseCwd.slice(2) + '\\' + raw;
	}

	const parts = rest.split('\\');
	const stack: string[] = [];
	for (const part of parts) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (stack.length > 0) stack.pop();
			continue;
		}
		stack.push(part);
	}
	return stack.length === 0 ? `${drive}\\` : `${drive}\\${stack.join('\\')}`;
}

function ensureDriveRoot(path: string): string {
	const cleaned = path.trim().replace(/\//g, '\\');
	if (/^[a-zA-Z]:\\/.test(cleaned)) {
		return cleaned.length > 3 ? cleaned.replace(/\\+$/, '') : cleaned.slice(0, 2).toUpperCase() + '\\';
	}
	if (/^[a-zA-Z]:$/.test(cleaned)) {
		return cleaned.toUpperCase() + '\\';
	}
	return 'C:\\';
}

function parentWinPath(winPath: string): string {
	const norm = normalizeWinPath(winPath);
	if (norm.length <= 3) return norm;
	const idx = norm.lastIndexOf('\\');
	return idx <= 2 ? norm.slice(0, 3) : norm.slice(0, idx);
}

function baseNameWinPath(winPath: string): string {
	const norm = normalizeWinPath(winPath);
	if (norm.length <= 3) return norm;
	const idx = norm.lastIndexOf('\\');
	return norm.slice(idx + 1);
}

function wildcardToRegExp(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&');
	const regex = escaped.replace(/\*/g, '.*').replace(/\?/g, '.');
	return new RegExp(`^${regex}$`, 'i');
}

export class MemoryCmdFs implements CmdVirtualFs {
	private readonly nodes = new Map<string, MemoryFsNode>();
	private readonly canonicalPaths = new Map<string, string>();

	constructor(initialFiles?: Record<string, string>) {
		this.seedDefaultTree();
		if (initialFiles) {
			for (const [path, content] of Object.entries(initialFiles)) {
				this.writeText(path, content, false);
			}
		}
	}

	private seedDefaultTree(): void {
		const dirs = [
			'C:\\',
			'C:\\Windows',
			'C:\\Windows\\System32',
			'C:\\Program Files',
			'C:\\Users',
			'C:\\Users\\user',
			'C:\\Users\\user\\Desktop',
			'C:\\Users\\user\\Documents',
			'C:\\Users\\user\\AppData',
			'C:\\Users\\user\\AppData\\Local',
			'C:\\Users\\user\\AppData\\Local\\Temp',
		];
		for (const dir of dirs) {
			this.mkdir(dir, true);
		}
	}

	private keyOf(winPath: string): string {
		return normalizeWinPath(winPath).toLowerCase();
	}

	exists(winPath: string): boolean {
		return this.nodes.has(this.keyOf(winPath));
	}

	isDirectory(winPath: string): boolean {
		return this.nodes.get(this.keyOf(winPath))?.isDirectory === true;
	}

	readText(winPath: string): string {
		const norm = normalizeWinPath(winPath);
		const node = this.nodes.get(norm.toLowerCase());
		if (!node) throw new Error(`The system cannot find the file specified: ${norm}`);
		if (node.isDirectory) throw new Error(`Access is denied: ${norm}`);
		return node.content;
	}

	writeText(winPath: string, content: string, append = false): void {
		const norm = normalizeWinPath(winPath);
		const parent = parentWinPath(norm);
		if (!this.isDirectory(parent)) {
			this.mkdir(parent, true);
		}
		const key = norm.toLowerCase();
		const existing = this.nodes.get(key);
		if (existing && existing.isDirectory) {
			throw new Error(`Access is denied: ${norm}`);
		}
		const nextContent = append && existing ? existing.content + content : content;
		this.nodes.set(key, {
			isDirectory: false,
			content: nextContent,
			mtimeMs: Date.now(),
		});
		this.canonicalPaths.set(key, norm);
	}

	readdir(winPath: string): CmdFsEntry[] {
		const norm = normalizeWinPath(winPath);
		if (!this.isDirectory(norm)) {
			throw new Error(`The system cannot find the path specified: ${norm}`);
		}
		const prefix = norm.endsWith('\\') ? norm.toLowerCase() : norm.toLowerCase() + '\\';
		const results: CmdFsEntry[] = [];
		for (const [key, node] of this.nodes.entries()) {
			if (key === norm.toLowerCase()) continue;
			if (!key.startsWith(prefix)) continue;
			const remainder = key.slice(prefix.length);
			if (!remainder || remainder.includes('\\')) continue;
			const canonical = this.canonicalPaths.get(key) ?? key;
			results.push({
				name: baseNameWinPath(canonical),
				isDirectory: node.isDirectory,
				size: node.isDirectory ? 0 : node.content.length,
				mtimeMs: node.mtimeMs,
			});
		}
		results.sort((a, b) => a.name.localeCompare(b.name));
		return results;
	}

	mkdir(winPath: string, recursive = true): void {
		const norm = normalizeWinPath(winPath);
		const key = norm.toLowerCase();
		const existing = this.nodes.get(key);
		if (existing) {
			if (!existing.isDirectory) {
				throw new Error(`A file with the same name already exists: ${norm}`);
			}
			return;
		}
		const parent = parentWinPath(norm);
		if (parent.toLowerCase() !== key) {
			if (!this.exists(parent)) {
				if (!recursive) {
					throw new Error(`The system cannot find the path specified: ${parent}`);
				}
				this.mkdir(parent, true);
			}
		}
		this.nodes.set(key, {
			isDirectory: true,
			content: '',
			mtimeMs: Date.now(),
		});
		this.canonicalPaths.set(key, norm);
	}

	rmdir(winPath: string, recursive = false): void {
		const norm = normalizeWinPath(winPath);
		const key = norm.toLowerCase();
		const node = this.nodes.get(key);
		if (!node || !node.isDirectory) {
			throw new Error(`The system cannot find the path specified: ${norm}`);
		}
		const prefix = norm.endsWith('\\') ? key : key + '\\';
		const children: string[] = [];
		for (const candidate of this.nodes.keys()) {
			if (candidate.startsWith(prefix)) children.push(candidate);
		}
		if (children.length > 0 && !recursive) {
			throw new Error(`The directory is not empty: ${norm}`);
		}
		for (const child of children) {
			this.nodes.delete(child);
			this.canonicalPaths.delete(child);
		}
		this.nodes.delete(key);
		this.canonicalPaths.delete(key);
	}

	unlink(winPath: string): void {
		const norm = normalizeWinPath(winPath);
		const key = norm.toLowerCase();
		const node = this.nodes.get(key);
		if (!node) throw new Error(`Could Not Find ${norm}`);
		if (node.isDirectory) throw new Error(`Access is denied: ${norm}`);
		this.nodes.delete(key);
		this.canonicalPaths.delete(key);
	}

	copyFile(srcWinPath: string, dstWinPath: string): void {
		const data = this.readText(srcWinPath);
		let target = normalizeWinPath(dstWinPath);
		if (this.isDirectory(target)) {
			target = normalizeWinPath(`${target}\\${baseNameWinPath(srcWinPath)}`);
		}
		this.writeText(target, data, false);
	}

	rename(srcWinPath: string, dstWinPath: string): void {
		const srcNorm = normalizeWinPath(srcWinPath);
		const dstNorm = normalizeWinPath(dstWinPath);
		const srcKey = srcNorm.toLowerCase();
		const node = this.nodes.get(srcKey);
		if (!node) throw new Error(`The system cannot find the file specified: ${srcNorm}`);

		if (!node.isDirectory) {
			this.nodes.set(dstNorm.toLowerCase(), { ...node, mtimeMs: Date.now() });
			this.canonicalPaths.set(dstNorm.toLowerCase(), dstNorm);
			this.nodes.delete(srcKey);
			this.canonicalPaths.delete(srcKey);
			return;
		}

		const srcPrefix = srcNorm.endsWith('\\') ? srcKey : srcKey + '\\';
		const entriesToMove: Array<[string, MemoryFsNode, string]> = [];
		for (const [k, v] of this.nodes.entries()) {
			if (k === srcKey || k.startsWith(srcPrefix)) {
				const orig = this.canonicalPaths.get(k) ?? k;
				const suffix = orig.slice(srcNorm.length);
				entriesToMove.push([k, v, dstNorm + suffix]);
			}
		}
		for (const [oldKey] of entriesToMove) {
			this.nodes.delete(oldKey);
			this.canonicalPaths.delete(oldKey);
		}
		for (const [, val, newCanon] of entriesToMove) {
			const newKey = newCanon.toLowerCase();
			this.nodes.set(newKey, val);
			this.canonicalPaths.set(newKey, newCanon);
		}
	}
}

export function createNtFsAdapter(ntFs: NtFsLike, driveCRoot = '/home/user/.wine/drive_c'): CmdVirtualFs {
	const rootPosix = driveCRoot.replace(/\/+$/, '');
	const toPosix = (winPath: string): string => {
		const norm = normalizeWinPath(winPath);
		const rest = norm.slice(2).replace(/\\/g, '/');
		return rest === '/' ? rootPosix : `${rootPosix}${rest}`;
	};

	return {
		async exists(winPath) {
			return ntFs.exists(toPosix(winPath));
		},
		async isDirectory(winPath) {
			const p = toPosix(winPath);
			if (!(await ntFs.exists(p))) return false;
			const st = await ntFs.stat(p);
			return st.isDirectory;
		},
		async readText(winPath) {
			return ntFs.readFile(toPosix(winPath));
		},
		async writeText(winPath, content, append = false) {
			const p = toPosix(winPath);
			if (append && (await ntFs.exists(p))) {
				const prev = await ntFs.readFile(p);
				await ntFs.writeFile(p, prev + content);
				return;
			}
			await ntFs.writeFile(p, content);
		},
		async readdir(winPath) {
			const dirPosix = toPosix(winPath);
			const names = await ntFs.readdir(dirPosix);
			const entries: CmdFsEntry[] = [];
			for (const name of names) {
				const full = `${dirPosix}/${name}`;
				try {
					const st = await ntFs.stat(full);
					entries.push({
						name,
						isDirectory: st.isDirectory,
						size: st.size,
						mtimeMs: st.mtimeMs,
					});
				} catch {
					entries.push({ name, isDirectory: false, size: 0, mtimeMs: Date.now() });
				}
			}
			return entries;
		},
		async mkdir(winPath, recursive = true) {
			await ntFs.mkdir(toPosix(winPath), { recursive });
		},
		async rmdir(winPath, recursive = false) {
			await ntFs.rm(toPosix(winPath), { recursive });
		},
		async unlink(winPath) {
			await ntFs.rm(toPosix(winPath), { recursive: false });
		},
		async copyFile(srcWinPath, dstWinPath) {
			const data = await ntFs.readFileBytes(toPosix(srcWinPath));
			let dst = dstWinPath;
			if (await this.isDirectory(dst)) {
				dst = normalizeWinPath(`${dst}\\${baseNameWinPath(srcWinPath)}`);
			}
			await ntFs.writeFileBytes(toPosix(dst), data);
		},
		async rename(srcWinPath, dstWinPath) {
			await ntFs.rename(toPosix(srcWinPath), toPosix(dstWinPath));
		},
	};
}

export class MemoryProcessTable implements CmdProcessProvider {
	private readonly processes = new Map<number, NtProcessRecord>();
	private nextPid = 2000;

	constructor(initial?: NtProcessRecord[]) {
		const defaults: NtProcessRecord[] = initial ?? [
			{
				pid: 4,
				parentPid: 0,
				imageName: 'System',
				commandLine: '',
				sessionName: 'Services',
				sessionId: 0,
				memUsageKb: 148,
				exitCode: null,
				startedAt: Date.now() - 60000,
			},
			{
				pid: 312,
				parentPid: 4,
				imageName: 'smss.exe',
				commandLine: '\\SystemRoot\\System32\\smss.exe',
				sessionName: 'Services',
				sessionId: 0,
				memUsageKb: 1024,
				exitCode: null,
				startedAt: Date.now() - 59000,
			},
			{
				pid: 468,
				parentPid: 312,
				imageName: 'csrss.exe',
				commandLine: 'C:\\Windows\\System32\\csrss.exe',
				sessionName: 'Console',
				sessionId: 1,
				memUsageKb: 4320,
				exitCode: null,
				startedAt: Date.now() - 58000,
			},
			{
				pid: 540,
				parentPid: 468,
				imageName: 'services.exe',
				commandLine: 'C:\\Windows\\System32\\services.exe',
				sessionName: 'Services',
				sessionId: 0,
				memUsageKb: 6840,
				exitCode: null,
				startedAt: Date.now() - 57000,
			},
			{
				pid: 564,
				parentPid: 468,
				imageName: 'lsass.exe',
				commandLine: 'C:\\Windows\\System32\\lsass.exe',
				sessionName: 'Services',
				sessionId: 0,
				memUsageKb: 11240,
				exitCode: null,
				startedAt: Date.now() - 56500,
			},
			{
				pid: 720,
				parentPid: 540,
				imageName: 'svchost.exe',
				commandLine: 'C:\\Windows\\System32\\svchost.exe -k netsvcs',
				sessionName: 'Services',
				sessionId: 0,
				memUsageKb: 18420,
				exitCode: null,
				startedAt: Date.now() - 55000,
			},
			{
				pid: 1240,
				parentPid: 468,
				imageName: 'explorer.exe',
				commandLine: 'C:\\Windows\\explorer.exe',
				sessionName: 'Console',
				sessionId: 1,
				memUsageKb: 42600,
				exitCode: null,
				startedAt: Date.now() - 50000,
			},
			{
				pid: 1680,
				parentPid: 1240,
				imageName: 'cmd.exe',
				commandLine: 'C:\\Windows\\System32\\cmd.exe',
				sessionName: 'Console',
				sessionId: 1,
				memUsageKb: 3840,
				exitCode: null,
				startedAt: Date.now() - 1000,
			},
		];
		for (const proc of defaults) {
			this.processes.set(proc.pid, { ...proc });
		}
	}

	listProcesses(): NtProcessRecord[] {
		return [...this.processes.values()].filter((p) => p.exitCode === null);
	}

	killByPid(pid: number): boolean {
		const proc = this.processes.get(pid);
		if (!proc || proc.exitCode !== null) return false;
		proc.exitCode = 1;
		return true;
	}

	killByImageName(imageName: string): number {
		const target = imageName.toLowerCase();
		let killed = 0;
		for (const proc of this.processes.values()) {
			if (proc.exitCode === null && proc.imageName.toLowerCase() === target) {
				proc.exitCode = 1;
				killed++;
			}
		}
		return killed;
	}

	startProcess(target: string, args: string[]): NtProcessRecord {
		const pid = this.nextPid;
		this.nextPid += 4;
		const image = baseNameWinPath(target.includes('\\') ? target : `C:\\Windows\\System32\\${target}`);
		const rec: NtProcessRecord = {
			pid,
			parentPid: 1680,
			imageName: image,
			commandLine: [target, ...args].join(' '),
			sessionName: 'Console',
			sessionId: 1,
			memUsageKb: 4096,
			exitCode: null,
			startedAt: Date.now(),
		};
		this.processes.set(pid, rec);
		return rec;
	}
}

export function tokenizeCmdLine(input: string): string[] {
	const tokens: string[] = [];
	let current = '';
	let inQuotes = false;
	let hasToken = false;

	for (let i = 0; i < input.length; i++) {
		const ch = input[i];
		if (ch === '^' && !inQuotes && i + 1 < input.length) {
			current += input[++i];
			hasToken = true;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			hasToken = true;
			continue;
		}
		if (!inQuotes && /\s/.test(ch)) {
			if (hasToken) {
				tokens.push(current);
				current = '';
				hasToken = false;
			}
			continue;
		}
		current += ch;
		hasToken = true;
	}
	if (hasToken) {
		tokens.push(current);
	}
	return tokens;
}

export function parseCmdChain(line: string): ParsedChainNode[] {
	const chain: ParsedChainNode[] = [];
	let currentOp: ChainOperator = 'always';
	let segmentStart = 0;
	let inQuotes = false;

	const pushSegment = (rawSegment: string, op: ChainOperator): void => {
		const trimmed = rawSegment.trim();
		if (!trimmed) return;
		chain.push({
			operator: op,
			pipeline: parsePipeline(trimmed),
		});
	};

	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '^' && !inQuotes) {
			i++;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (inQuotes) continue;

		if (ch === '&' && line[i + 1] === '&') {
			pushSegment(line.slice(segmentStart, i), currentOp);
			currentOp = 'and';
			i++;
			segmentStart = i + 1;
			continue;
		}
		if (ch === '|' && line[i + 1] === '|') {
			pushSegment(line.slice(segmentStart, i), currentOp);
			currentOp = 'or';
			i++;
			segmentStart = i + 1;
			continue;
		}
		if (ch === '&') {
			pushSegment(line.slice(segmentStart, i), currentOp);
			currentOp = 'always';
			segmentStart = i + 1;
		}
	}
	pushSegment(line.slice(segmentStart), currentOp);
	return chain;
}

function parsePipeline(segment: string): ParsedPipeline {
	const parts: string[] = [];
	let start = 0;
	let inQuotes = false;

	for (let i = 0; i < segment.length; i++) {
		const ch = segment[i];
		if (ch === '^' && !inQuotes) {
			i++;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (!inQuotes && ch === '|') {
			parts.push(segment.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(segment.slice(start));

	return {
		commands: parts.map((part) => parseSimpleCommand(part.trim())).filter((c) => c.raw.length > 0),
	};
}

function parseSimpleCommand(raw: string): ParsedSimpleCommand {
	let inQuotes = false;
	let redirection: ParsedRedirection | null = null;
	let commandPart = raw;

	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === '^' && !inQuotes) {
			i++;
			continue;
		}
		if (ch === '"') {
			inQuotes = !inQuotes;
			continue;
		}
		if (!inQuotes && ch === '>') {
			const isAppend = raw[i + 1] === '>';
			const left = raw.slice(0, i).trim();
			const right = raw.slice(i + (isAppend ? 2 : 1)).trim();
			const targetTokens = tokenizeCmdLine(right);
			if (targetTokens.length > 0) {
				redirection = {
					mode: isAppend ? 'append' : 'overwrite',
					target: targetTokens[0],
				};
				const trailing = targetTokens.slice(1).join(' ');
				commandPart = trailing ? `${left} ${trailing}` : left;
			}
			break;
		}
	}

	return {
		raw: commandPart.trim(),
		tokens: tokenizeCmdLine(commandPart),
		redirection,
	};
}

function evaluateArithmetic(expr: string, envLookup: (name: string) => number): number {
	const tokens: string[] = [];
	const re = /\s*(0x[0-9a-fA-F]+|\d+|[a-zA-Z_][a-zA-Z0-9_]*|[()+\-*/%])\s*/g;
	let pos = 0;
	while (pos < expr.length) {
		re.lastIndex = pos;
		const match = re.exec(expr);
		if (!match || match.index !== pos) {
			throw new Error(`Invalid arithmetic expression: ${expr}`);
		}
		tokens.push(match[1]);
		pos = re.lastIndex;
	}

	let idx = 0;
	const peek = (): string | undefined => tokens[idx];
	const consume = (): string => tokens[idx++];

	const parseExpr = (): number => {
		let val = parseTerm();
		while (peek() === '+' || peek() === '-') {
			const op = consume();
			const rhs = parseTerm();
			val = op === '+' ? (val + rhs) | 0 : (val - rhs) | 0;
		}
		return val;
	};

	const parseTerm = (): number => {
		let val = parseFactor();
		while (peek() === '*' || peek() === '/' || peek() === '%') {
			const op = consume();
			const rhs = parseFactor();
			if ((op === '/' || op === '%') && rhs === 0) {
				throw new Error('Divide by zero error.');
			}
			if (op === '*') val = Math.imul(val, rhs);
			else if (op === '/') val = (val / rhs) | 0;
			else val = (val % rhs) | 0;
		}
		return val;
	};

	const parseFactor = (): number => {
		const tok = peek();
		if (tok === '+') {
			consume();
			return parseFactor();
		}
		if (tok === '-') {
			consume();
			return -parseFactor() | 0;
		}
		if (tok === '(') {
			consume();
			const val = parseExpr();
			if (peek() === ')') consume();
			return val;
		}
		if (tok === undefined) return 0;
		consume();
		if (/^0x/i.test(tok)) return parseInt(tok, 16) | 0;
		if (/^\d+$/.test(tok)) return parseInt(tok, 10) | 0;
		return envLookup(tok) | 0;
	};

	return parseExpr();
}

const SERVICE_STATE_LABELS: Record<number, string> = {
	[ServiceState.SERVICE_STOPPED]: 'STOPPED',
	[ServiceState.SERVICE_START_PENDING]: 'START_PENDING',
	[ServiceState.SERVICE_STOP_PENDING]: 'STOP_PENDING',
	[ServiceState.SERVICE_RUNNING]: 'RUNNING',
	[ServiceState.SERVICE_CONTINUE_PENDING]: 'CONTINUE_PENDING',
	[ServiceState.SERVICE_PAUSE_PENDING]: 'PAUSE_PENDING',
	[ServiceState.SERVICE_PAUSED]: 'PAUSED',
};

const START_TYPE_LABELS: Record<number, string> = {
	[ServiceStartType.SERVICE_BOOT_START]: 'BOOT_START',
	[ServiceStartType.SERVICE_SYSTEM_START]: 'SYSTEM_START',
	[ServiceStartType.SERVICE_AUTO_START]: 'AUTO_START',
	[ServiceStartType.SERVICE_DEMAND_START]: 'DEMAND_START',
	[ServiceStartType.SERVICE_DISABLED]: 'DISABLED',
};

const BUILTIN_HELP: Record<string, string> = {
	CALL: 'Calls one batch program from another or a label subroutine.',
	CD: 'Displays the name of or changes the current directory.',
	CHDIR: 'Displays the name of or changes the current directory.',
	CLS: 'Clears the screen.',
	COPY: 'Copies one or more files to another location.',
	CHCP: 'Displays or sets the active code page number.',
	CHOICE: 'Prompts the user to select one item from a list of single-character choices.',
	COLOR: 'Sets the default console foreground and background colors.',
	DATE: 'Displays the date.',
	DEL: 'Deletes one or more files.',
	DIR: 'Displays a list of files and subdirectories in a directory.',
	ECHO: 'Displays messages, or turns command echoing on or off.',
	ERASE: 'Deletes one or more files.',
	EXIT: 'Quits the CMD.EXE program or the current batch script (/b).',
	FIND: 'Searches for a text string in stdin or a file.',
	FINDSTR: 'Searches for strings in stdin or files.',
	GOTO: 'Directs cmd.exe to a labeled line in a batch program.',
	HELP: 'Provides Help information for Windows commands.',
	HOSTNAME: 'Prints the name of the current host.',
	IF: 'Performs conditional processing in batch programs.',
	IPCONFIG: 'Displays Windows IP configuration.',
	MD: 'Creates a directory.',
	MKDIR: 'Creates a directory.',
	MODE: 'Configures a system device (such as CON cols/lines).',
	MORE: 'Displays output one screen at a time.',
	PATH: 'Displays or sets a search path for executable files.',
	PAUSE: 'Suspends processing of a batch file and displays a message.',
	PROMPT: 'Changes the Windows command prompt.',
	RD: 'Removes a directory.',
	REG: 'Console Registry Tool for Windows (query, add, delete).',
	REM: 'Records comments in batch files.',
	REN: 'Renames a file or files.',
	RENAME: 'Renames a file or files.',
	RMDIR: 'Removes a directory.',
	SC: 'Communicates with the Service Control Manager and services.',
	SET: 'Displays, sets, or removes cmd.exe environment variables.',
	START: 'Starts a separate window to run a specified program or command.',
	SYSTEMINFO: 'Displays machine specific properties and configuration.',
	TASKKILL: 'Terminates processes by process id or image name.',
	TASKLIST: 'Displays all currently running tasks including services.',
	TIME: 'Displays the system time.',
	TIMEOUT: 'Pauses the command processor for the specified number of seconds.',
	TITLE: 'Sets the window title for a CMD.EXE session.',
	TYPE: 'Displays the contents of a text file.',
	VER: 'Displays the Windows version.',
	WHOAMI: 'Displays user, group and privileges information.',
};

export class CmdProcessor {
	private readonly fs: CmdVirtualFs;
	private readonly processes: CmdProcessProvider;
	private readonly scm: ServiceControlManager;
	private readonly registry: NtRegistry;
	private readonly host: Required<Omit<CmdHostConfig, 'now'>> & { now: () => Date };
	private readonly onLaunchApp?: (target: string, args: string[]) => Promise<boolean> | boolean;
	private readonly vt: boolean;
	private readonly env = new Map<string, { name: string; value: string }>();

	private cwd: string;
	private errorLevel = 0;
	private echoEnabled = true;
	private consoleColorAttr = 0x07;
	private consoleTitle = 'Command Prompt';
	private consoleCols = 80;
	private consoleLines = 25;
	private codePage = 437;

	constructor(options: CmdProcessorOptions = {}) {
		this.fs = options.fs ?? new MemoryCmdFs();
		this.processes = options.processes ?? new MemoryProcessTable();
		this.scm = options.scm ?? new ServiceControlManager({ era: 'win10' });
		this.registry = options.registry ?? new NtRegistry();
		this.onLaunchApp = options.onLaunchApp;
		this.vt = options.vt ?? false;

		const h = options.host ?? {};
		this.host = {
			computerName: h.computerName ?? 'DESKTOP-VIBEOS',
			userName: h.userName ?? 'user',
			domainName: h.domainName ?? (h.computerName ?? 'DESKTOP-VIBEOS'),
			osName: h.osName ?? 'Microsoft Windows 10 Pro (vibeOS NT)',
			osVersion: h.osVersion ?? '10.0.19045',
			osBuild: h.osBuild ?? '19045',
			architecture: h.architecture ?? 'x64-based PC',
			processorName: h.processorName ?? 'vibeOS Virtual x64 Processor ~2400 MHz',
			processorCount: h.processorCount ?? 4,
			totalMemoryMb: h.totalMemoryMb ?? 4096,
			availableMemoryMb: h.availableMemoryMb ?? 3072,
			ipAddress: h.ipAddress ?? '10.0.2.15',
			subnetMask: h.subnetMask ?? '255.255.255.0',
			gateway: h.gateway ?? '10.0.2.2',
			dnsServer: h.dnsServer ?? '1.1.1.1',
			macAddress: h.macAddress ?? '52-54-00-12-34-56',
			now: h.now ?? (() => new Date()),
		};

		this.cwd = normalizeWinPath(options.cwd ?? 'C:\\Users\\user');

		const defaultEnv: Record<string, string> = {
			COMSPEC: 'C:\\Windows\\System32\\cmd.exe',
			COMPUTERNAME: this.host.computerName,
			HOMEDRIVE: 'C:',
			HOMEPATH: '\\Users\\user',
			OS: 'Windows_NT',
			PATH: 'C:\\Windows\\System32;C:\\Windows;C:\\Windows\\System32\\Wbem',
			PATHEXT: '.COM;.EXE;.BAT;.CMD',
			PROCESSOR_ARCHITECTURE: 'AMD64',
			PROMPT: '$P$G',
			SYSTEMDRIVE: 'C:',
			SYSTEMROOT: 'C:\\Windows',
			TEMP: 'C:\\Users\\user\\AppData\\Local\\Temp',
			TMP: 'C:\\Users\\user\\AppData\\Local\\Temp',
			USERDOMAIN: this.host.domainName,
			USERNAME: this.host.userName,
			USERPROFILE: 'C:\\Users\\user',
			WINDIR: 'C:\\Windows',
		};
		for (const [k, v] of Object.entries(defaultEnv)) {
			this.setEnv(k, v);
		}
		if (options.env) {
			for (const [k, v] of Object.entries(options.env)) {
				this.setEnv(k, v);
			}
		}
	}

	getCwd(): string {
		return this.cwd;
	}

	getErrorLevel(): number {
		return this.errorLevel;
	}

	getConsoleColor(): CmdConsoleColor {
		const bgIdx = (this.consoleColorAttr >> 4) & 0x0f;
		const fgIdx = this.consoleColorAttr & 0x0f;
		const hex = `${bgIdx.toString(16).toUpperCase()}${fgIdx.toString(16).toUpperCase()}`;
		return {
			attr: this.consoleColorAttr,
			hex,
			bg: CMD_PALETTE_16[bgIdx],
			fg: CMD_PALETTE_16[fgIdx],
		};
	}

	getTitle(): string {
		return this.consoleTitle;
	}

	getDimensions(): CmdConsoleDimensions {
		return { cols: this.consoleCols, lines: this.consoleLines };
	}

	getCodePage(): number {
		return this.codePage;
	}

	formatPrompt(): string {
		const spec = this.getEnv('PROMPT') ?? '$P$G';
		let out = '';
		for (let i = 0; i < spec.length; i++) {
			if (spec[i] !== '$' || i + 1 >= spec.length) {
				out += spec[i];
				continue;
			}
			const code = spec[++i];
			switch (code.toUpperCase()) {
				case 'A':
					out += '&';
					break;
				case 'B':
					out += '|';
					break;
				case 'C':
					out += '(';
					break;
				case 'D':
					out += this.formatDate();
					break;
				case 'E':
					out += '\x1b';
					break;
				case 'F':
					out += ')';
					break;
				case 'G':
					out += '>';
					break;
				case 'H':
					out = out.slice(0, -1);
					break;
				case 'L':
					out += '<';
					break;
				case 'N':
					out += (this.cwd[0] ?? 'C').toUpperCase();
					break;
				case 'P':
					out += this.cwd;
					break;
				case 'Q':
					out += '=';
					break;
				case 'S':
					out += ' ';
					break;
				case 'T':
					out += this.formatTime();
					break;
				case 'V':
					out += `${this.host.osName} [Version ${this.host.osVersion}]`;
					break;
				case '_':
					out += '\n';
					break;
				case '$':
					out += '$';
					break;
				default:
					out += `$${code}`;
					break;
			}
		}
		return out;
	}

	getEnv(name: string): string | undefined {
		const upper = name.toUpperCase();
		if (upper === 'ERRORLEVEL') return String(this.errorLevel);
		if (upper === 'CD') return this.cwd;
		if (upper === 'DATE') return this.formatDate();
		if (upper === 'TIME') return this.formatTime();
		if (upper === 'RANDOM') return String(Math.floor(Math.random() * 32768));
		return this.env.get(upper)?.value;
	}

	setEnv(name: string, value: string): void {
		const trimmed = name.trim();
		if (!trimmed) return;
		this.env.set(trimmed.toUpperCase(), { name: trimmed, value });
	}

	deleteEnv(name: string): void {
		this.env.delete(name.trim().toUpperCase());
	}

	listEnv(): Array<{ name: string; value: string }> {
		return [...this.env.values()].sort((a, b) => a.name.localeCompare(b.name));
	}

	expandVariables(input: string, batchArgs?: string[]): string {
		let out = '';
		for (let i = 0; i < input.length; i++) {
			if (input[i] !== '%') {
				out += input[i];
				continue;
			}
			const next = input[i + 1];
			if (next === '%') {
				out += '%';
				i++;
				continue;
			}
			if (batchArgs && next === '*') {
				out += batchArgs.slice(1).join(' ');
				i++;
				continue;
			}
			if (batchArgs && next && next >= '0' && next <= '9') {
				const argIdx = Number(next);
				out += batchArgs[argIdx] ?? '';
				i++;
				continue;
			}
			const end = input.indexOf('%', i + 1);
			if (end > i + 1) {
				const varName = input.slice(i + 1, end);
				const val = this.getEnv(varName);
				if (val !== undefined) {
					out += val;
				} else if (!batchArgs) {
					out += `%${varName}%`;
				}
				i = end;
				continue;
			}
			out += '%';
		}
		return out;
	}

	async execute(line: string, batchArgs?: string[]): Promise<CmdExecutionResult> {
		const t0 = performance.now();
		let stdout = '';
		let stderr = '';
		let cleared = false;
		let exited = false;
		const prevColorAttr = this.consoleColorAttr;
		const prevTitle = this.consoleTitle;
		const prevCols = this.consoleCols;
		const prevLines = this.consoleLines;
		const prevCodePage = this.codePage;

		const buildResult = (resOut: string, resErr: string, resCode: number, resCleared: boolean, resExited: boolean): CmdExecutionResult => {
			const res: CmdExecutionResult = {
				stdout: resOut,
				stderr: resErr,
				exitCode: resCode,
				cwd: this.cwd,
				cleared: resCleared,
				exited: resExited,
				durationMs: performance.now() - t0,
			};
			if (this.consoleColorAttr !== prevColorAttr) res.color = this.getConsoleColor();
			if (this.consoleTitle !== prevTitle) res.title = this.consoleTitle;
			if (this.consoleCols !== prevCols || this.consoleLines !== prevLines) res.dimensions = this.getDimensions();
			if (this.codePage !== prevCodePage) res.codePage = this.codePage;
			return res;
		};

		const trimmedLine = line.trim();
		if (!trimmedLine || trimmedLine.startsWith('::')) {
			return buildResult(stdout, stderr, this.errorLevel, cleared, exited);
		}

		// Strip leading '@' suppression character
		const cleanLine = trimmedLine.startsWith('@') ? trimmedLine.slice(1).trim() : trimmedLine;

		// Handle batch conditional "if ..." at line level so chained/nested commands work cleanly
		if (/^if\b/i.test(cleanLine)) {
			const expandedIf = this.expandVariables(cleanLine, batchArgs);
			const ifRes = await this.executeIfStatement(expandedIf, batchArgs);
			return buildResult(ifRes.stdout, ifRes.stderr, ifRes.exitCode, ifRes.cleared, ifRes.exited);
		}

		const chain = parseCmdChain(cleanLine);
		for (const node of chain) {
			if (node.operator === 'and' && this.errorLevel !== 0) continue;
			if (node.operator === 'or' && this.errorLevel === 0) continue;

			// Expand environment variables right before executing each chained pipeline
			// so "set X=1 && echo %X%" sees the updated variable value.
			const expandedPipeline: ParsedPipeline = {
				commands: node.pipeline.commands.map((c) => {
					const expandedRaw = this.expandVariables(c.raw, batchArgs);
					const expandedRedir = c.redirection
						? {
								mode: c.redirection.mode,
								target: this.expandVariables(c.redirection.target, batchArgs),
							}
						: null;
					return {
						raw: expandedRaw,
						tokens: tokenizeCmdLine(expandedRaw),
						redirection: expandedRedir,
					};
				}),
			};

			const pipeRes = await this.executePipeline(expandedPipeline, batchArgs);
			stdout += pipeRes.stdout;
			stderr += pipeRes.stderr;
			if (pipeRes.cleared) cleared = true;
			if (pipeRes.exited) {
				exited = true;
				break;
			}
		}

		return buildResult(stdout, stderr, this.errorLevel, cleared, exited);
	}

	async executeScript(
		scriptText: string,
		args: string[] = ['script.bat'],
		entryLabel?: string,
	): Promise<CmdExecutionResult> {
		const t0 = performance.now();
		const lines = scriptText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
		const labels = new Map<string, number>();
		for (let i = 0; i < lines.length; i++) {
			const trimmed = lines[i].trim();
			if (trimmed.startsWith(':') && !trimmed.startsWith('::')) {
				const labelName = trimmed.slice(1).trim().split(/\s+/)[0].toLowerCase();
				if (labelName && !labels.has(labelName)) {
					labels.set(labelName, i);
				}
			}
		}

		let pc = 0;
		if (entryLabel) {
			const target = labels.get(entryLabel.replace(/^:/, '').toLowerCase());
			if (target === undefined) {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: `The system cannot find the batch label specified - ${entryLabel}\r\n`,
					exitCode: 1,
					cwd: this.cwd,
					cleared: false,
					exited: false,
					durationMs: performance.now() - t0,
				};
			}
			pc = target + 1;
		}

		let stdout = '';
		let stderr = '';
		let cleared = false;
		let exited = false;
		let steps = 0;
		const maxSteps = 5000;

		while (pc < lines.length) {
			if (++steps > maxSteps) {
				stderr += 'Batch script exceeded maximum instruction limit.\r\n';
				this.errorLevel = 1;
				break;
			}
			const rawLine = lines[pc];
			const trimmed = rawLine.trim();
			pc++;

			if (!trimmed || trimmed.startsWith('::') || trimmed.startsWith(':')) {
				continue;
			}

			const suppressEcho = trimmed.startsWith('@');
			const body = suppressEcho ? trimmed.slice(1).trim() : trimmed;
			if (this.echoEnabled && !suppressEcho) {
				stdout += `${this.cwd}>${body}\r\n`;
			}

			const expanded = this.expandVariables(body, args);
			const flow = await this.tryBatchControlFlow(expanded, lines, labels, args);
			if (flow.handled) {
				stdout += flow.stdout;
				stderr += flow.stderr;
				if (flow.cleared) cleared = true;
				if (flow.jumpTo !== undefined) {
					if (flow.jumpTo === -1) break;
					pc = flow.jumpTo;
					continue;
				}
				if (flow.exitBatch) {
					if (flow.exitShell) exited = true;
					break;
				}
				continue;
			}

			const res = await this.execute(body, args);
			stdout += res.stdout;
			stderr += res.stderr;
			if (res.cleared) cleared = true;
			if (res.exited) {
				exited = true;
				break;
			}
		}

		return {
			stdout,
			stderr,
			exitCode: this.errorLevel,
			cwd: this.cwd,
			cleared,
			exited,
			durationMs: performance.now() - t0,
		};
	}

	private async tryBatchControlFlow(
		expanded: string,
		lines: string[],
		labels: Map<string, number>,
		batchArgs: string[],
	): Promise<{
		handled: boolean;
		stdout: string;
		stderr: string;
		cleared: boolean;
		jumpTo?: number;
		exitBatch?: boolean;
		exitShell?: boolean;
	}> {
		// Unwrap "if ..." when its branch is a goto / call / exit / normal command
		if (/^if\b/i.test(expanded)) {
			const parsed = await this.parseIfClause(expanded);
			if (!parsed) {
				this.errorLevel = 1;
				return {
					handled: true,
					stdout: '',
					stderr: 'The syntax of the command is incorrect.\r\n',
					cleared: false,
				};
			}
			if (!parsed.conditionMet) {
				return { handled: true, stdout: '', stderr: '', cleared: false };
			}
			const innerFlow = await this.tryBatchControlFlow(parsed.thenCommand, lines, labels, batchArgs);
			if (innerFlow.handled) return innerFlow;
			const res = await this.execute(parsed.thenCommand, batchArgs);
			return {
				handled: true,
				stdout: res.stdout,
				stderr: res.stderr,
				cleared: res.cleared,
				exitBatch: res.exited,
				exitShell: res.exited,
			};
		}

		const tokens = tokenizeCmdLine(expanded);
		const cmd = (tokens[0] ?? '').toLowerCase();

		if (cmd === 'goto') {
			const rawLabel = (tokens[1] ?? '').replace(/^:/, '').toLowerCase();
			if (rawLabel === 'eof') {
				return { handled: true, stdout: '', stderr: '', cleared: false, jumpTo: -1 };
			}
			const idx = labels.get(rawLabel);
			if (idx === undefined) {
				this.errorLevel = 1;
				return {
					handled: true,
					stdout: '',
					stderr: `The system cannot find the batch label specified - ${tokens[1] ?? ''}\r\n`,
					cleared: false,
					exitBatch: true,
				};
			}
			return { handled: true, stdout: '', stderr: '', cleared: false, jumpTo: idx + 1 };
		}

		if (cmd === 'call') {
			const target = tokens[1] ?? '';
			if (target.startsWith(':')) {
				const subArgs = [target, ...tokens.slice(2)];
				const subRes = await this.executeScript(lines.join('\n'), subArgs, target);
				return {
					handled: true,
					stdout: subRes.stdout,
					stderr: subRes.stderr,
					cleared: subRes.cleared,
				};
			}
			if (target) {
				const scriptPath = normalizeWinPath(target, this.cwd);
				if (await this.fs.exists(scriptPath)) {
					const content = await this.fs.readText(scriptPath);
					const subRes = await this.executeScript(content, [target, ...tokens.slice(2)]);
					return {
						handled: true,
						stdout: subRes.stdout,
						stderr: subRes.stderr,
						cleared: subRes.cleared,
					};
				}
				const fallbackRes = await this.execute(expanded.slice(4).trim(), batchArgs);
				return {
					handled: true,
					stdout: fallbackRes.stdout,
					stderr: fallbackRes.stderr,
					cleared: fallbackRes.cleared,
				};
			}
			return { handled: true, stdout: '', stderr: '', cleared: false };
		}

		if (cmd === 'exit') {
			let localOnly = false;
			let code = this.errorLevel;
			for (let i = 1; i < tokens.length; i++) {
				if (tokens[i].toLowerCase() === '/b') {
					localOnly = true;
				} else if (/^-?\d+$/.test(tokens[i])) {
					code = parseInt(tokens[i], 10);
				}
			}
			this.errorLevel = code;
			return {
				handled: true,
				stdout: '',
				stderr: '',
				cleared: false,
				exitBatch: true,
				exitShell: !localOnly,
			};
		}

		return { handled: false, stdout: '', stderr: '', cleared: false };
	}

	private async executeIfStatement(
		expanded: string,
		batchArgs?: string[],
	): Promise<{ stdout: string; stderr: string; exitCode: number; cleared: boolean; exited: boolean }> {
		const parsed = await this.parseIfClause(expanded);
		if (!parsed) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: 'The syntax of the command is incorrect.\r\n',
				exitCode: 1,
				cleared: false,
				exited: false,
			};
		}
		if (!parsed.conditionMet) {
			return { stdout: '', stderr: '', exitCode: this.errorLevel, cleared: false, exited: false };
		}
		const res = await this.execute(parsed.thenCommand, batchArgs);
		return {
			stdout: res.stdout,
			stderr: res.stderr,
			exitCode: res.exitCode,
			cleared: res.cleared,
			exited: res.exited,
		};
	}

	private async parseIfClause(
		expanded: string,
	): Promise<{ conditionMet: boolean; thenCommand: string } | null> {
		let rest = expanded.replace(/^if\s+/i, '');
		let caseInsensitive = false;
		let negated = false;

		if (/^\/i\s+/i.test(rest)) {
			caseInsensitive = true;
			rest = rest.replace(/^\/i\s+/i, '');
		}
		if (/^not\s+/i.test(rest)) {
			negated = true;
			rest = rest.replace(/^not\s+/i, '');
		}

		// if [not] exist <path> <command>
		const existMatch = rest.match(/^exist\s+("([^"]+)"|(\S+))\s+(.+)$/i);
		if (existMatch) {
			const rawPath = existMatch[2] ?? existMatch[3];
			const thenCommand = existMatch[4].trim();
			const exists = await this.fs.exists(normalizeWinPath(rawPath, this.cwd));
			return { conditionMet: negated ? !exists : exists, thenCommand };
		}

		// if [not] errorlevel <n> <command>
		const errMatch = rest.match(/^errorlevel\s+(-?\d+)\s+(.+)$/i);
		if (errMatch) {
			const threshold = parseInt(errMatch[1], 10);
			const met = this.errorLevel >= threshold;
			return { conditionMet: negated ? !met : met, thenCommand: errMatch[2].trim() };
		}

		// if [not] [/i] <a>==<b> <command>
		const eqMatch = rest.match(/^("[^"]*"|\S+)==("[^"]*"|\S+)\s+(.+)$/);
		if (eqMatch) {
			const left = eqMatch[1];
			const right = eqMatch[2];
			const equal = caseInsensitive ? left.toLowerCase() === right.toLowerCase() : left === right;
			return { conditionMet: negated ? !equal : equal, thenCommand: eqMatch[3].trim() };
		}

		// if [not] [/i] <a> (equ|neq|lss|leq|gtr|geq) <b> <command>
		const cmpMatch = rest.match(/^("[^"]*"|\S+)\s+(equ|neq|lss|leq|gtr|geq)\s+("[^"]*"|\S+)\s+(.+)$/i);
		if (cmpMatch) {
			const left = cmpMatch[1].replace(/^"|"$/g, '');
			const op = cmpMatch[2].toLowerCase();
			const right = cmpMatch[3].replace(/^"|"$/g, '');
			const bothNumeric = /^-?\d+$/.test(left) && /^-?\d+$/.test(right);
			let cmp = 0;
			if (bothNumeric) {
				cmp = parseInt(left, 10) - parseInt(right, 10);
			} else {
				const a = caseInsensitive ? left.toLowerCase() : left;
				const b = caseInsensitive ? right.toLowerCase() : right;
				cmp = a < b ? -1 : a > b ? 1 : 0;
			}
			let met = false;
			if (op === 'equ') met = cmp === 0;
			else if (op === 'neq') met = cmp !== 0;
			else if (op === 'lss') met = cmp < 0;
			else if (op === 'leq') met = cmp <= 0;
			else if (op === 'gtr') met = cmp > 0;
			else if (op === 'geq') met = cmp >= 0;
			return { conditionMet: negated ? !met : met, thenCommand: cmpMatch[4].trim() };
		}

		return null;
	}

	private async executePipeline(
		pipeline: ParsedPipeline,
		batchArgs?: string[],
	): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		let stdin = '';
		let stderr = '';
		let cleared = false;
		let exited = false;

		for (let i = 0; i < pipeline.commands.length; i++) {
			const cmd = pipeline.commands[i];
			const res = await this.executeSimpleCommand(cmd, stdin, batchArgs);
			// colour is for the console only: a pipe or a file gets the text alone
			if (this.vt && (cmd.redirection || i < pipeline.commands.length - 1)) res.stdout = res.stdout.replace(/\x1b\[[0-9;]*m/g, '');
			stderr += res.stderr;
			if (res.cleared) cleared = true;

			if (cmd.redirection) {
				const outPath = normalizeWinPath(cmd.redirection.target, this.cwd);
				try {
					await this.fs.writeText(outPath, res.stdout, cmd.redirection.mode === 'append');
					stdin = '';
				} catch (err) {
					stderr += `${err instanceof Error ? err.message : String(err)}\r\n`;
					this.errorLevel = 1;
					stdin = '';
				}
			} else {
				stdin = res.stdout;
			}

			if (res.exited) {
				exited = true;
				break;
			}
		}

		return { stdout: stdin, stderr, cleared, exited };
	}

	private async executeSimpleCommand(
		cmd: ParsedSimpleCommand,
		stdin: string,
		batchArgs?: string[],
	): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		if (cmd.tokens.length === 0) {
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}

		const verb = cmd.tokens[0].toLowerCase();
		const args = cmd.tokens.slice(1);

		// Drive switch like "C:" or "D:"
		if (/^[a-zA-Z]:$/.test(verb) && args.length === 0) {
			this.cwd = `${verb.toUpperCase()}\\`;
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}

		// Handle "echo." / "echo:" / "echo/" immediately
		if (verb === 'echo.' || verb === 'echo:' || verb === 'echo/') {
			this.errorLevel = 0;
			return { stdout: '\r\n', stderr: '', cleared: false, exited: false };
		}

		switch (verb) {
			case 'rem':
				return { stdout: '', stderr: '', cleared: false, exited: false };
			case 'ver':
				this.errorLevel = 0;
				return {
					stdout: `\r\n${this.host.osName} [Version ${this.host.osVersion}]\r\n`,
					stderr: '',
					cleared: false,
					exited: false,
				};
			case 'help':
				return this.cmdHelp(args);
			case 'cls':
				this.errorLevel = 0;
				return { stdout: '', stderr: '', cleared: true, exited: false };
			case 'color':
				return this.cmdColor(args);
			case 'title':
				return this.cmdTitle(cmd.raw);
			case 'mode':
				return this.cmdMode(args);
			case 'chcp':
				return this.cmdChcp(args);
			case 'prompt':
				return this.cmdPrompt(cmd.raw);
			case 'pause':
				this.errorLevel = 0;
				return {
					stdout: 'Press any key to continue . . . \r\n',
					stderr: '',
					cleared: false,
					exited: false,
				};
			case 'choice':
				return this.cmdChoice(args, stdin);
			case 'timeout':
				return this.cmdTimeout(args);
			case 'echo':
				return this.cmdEcho(cmd.raw);
			case 'set':
				return this.cmdSet(cmd.raw, args);
			case 'path':
				return this.cmdPath(cmd.raw, args);
			case 'whoami':
				this.errorLevel = 0;
				return {
					stdout: `${this.host.domainName.toLowerCase()}\\${this.host.userName}\r\n`,
					stderr: '',
					cleared: false,
					exited: false,
				};
			case 'hostname': {
				// hostname.exe takes no arguments: it answers these two lines, as on Windows
				if (args.length > 0) {
					this.errorLevel = 1;
					const msg = args[0].startsWith('-') ? `hostname ${args[0]} is not supported.` : 'sethostname: Use the Network Control Panel Applet to set hostname.';
					return { stdout: '', stderr: `${msg}\r\n`, cleared: false, exited: false };
				}
				this.errorLevel = 0;
				const name = this.registry.queryString(
					'HKLM\\System\\CurrentControlSet\\Control\\ComputerName\\ActiveComputerName',
					'ComputerName',
					this.registry.queryString('HKLM\\System\\CurrentControlSet\\Control\\ComputerName\\ComputerName', 'ComputerName', this.host.computerName),
				);
				return { stdout: `${name}\r\n`, stderr: '', cleared: false, exited: false };
			}
			case 'date':
				this.errorLevel = 0;
				return { stdout: `The current date is: ${this.formatDate()}\r\n`, stderr: '', cleared: false, exited: false };
			case 'time':
				this.errorLevel = 0;
				return { stdout: `The current time is: ${this.formatTime()}\r\n`, stderr: '', cleared: false, exited: false };
			case 'cd':
			case 'chdir':
				return this.cmdCd(args);
			case 'dir':
				return this.cmdDir(args);
			case 'md':
			case 'mkdir':
				return this.cmdMkdir(args);
			case 'rd':
			case 'rmdir':
				return this.cmdRmdir(args);
			case 'type':
				return this.cmdType(args, stdin);
			case 'copy':
				return this.cmdCopy(args);
			case 'del':
			case 'erase':
				return this.cmdDel(args);
			case 'ren':
			case 'rename':
				return this.cmdRename(args);
			case 'tasklist':
				return this.cmdTasklist(args);
			case 'taskkill':
				return this.cmdTaskkill(args);
			case 'sc':
				return this.cmdSc(args);
			case 'reg':
				return this.cmdReg(args);
			case 'ipconfig':
				return this.cmdIpconfig(args);
			case 'systeminfo':
				return this.cmdSysteminfo();
			case 'start':
				return this.cmdStart(args);
			case 'find':
			case 'findstr':
				return this.cmdFindStr(args, stdin);
			case 'more':
				this.errorLevel = 0;
				return { stdout: stdin, stderr: '', cleared: false, exited: false };
			case 'exit': {
				let code = this.errorLevel;
				let localOnly = false;
				for (const a of args) {
					if (a.toLowerCase() === '/b') localOnly = true;
					else if (/^-?\d+$/.test(a)) code = parseInt(a, 10);
				}
				this.errorLevel = code;
				return { stdout: '', stderr: '', cleared: false, exited: !localOnly };
			}
			default:
				return this.tryRunBatchFile(cmd.tokens[0], args, batchArgs);
		}
	}

	private async tryRunBatchFile(
		rawCommand: string,
		args: string[],
		_callerArgs?: string[],
	): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		const candidates: string[] = [];
		const base = normalizeWinPath(rawCommand, this.cwd);
		candidates.push(base);
		if (!/\.(bat|cmd)$/i.test(base)) {
			candidates.push(`${base}.bat`, `${base}.cmd`);
		}
		for (const candidate of candidates) {
			if ((await this.fs.exists(candidate)) && !(await this.fs.isDirectory(candidate))) {
				if (/\.(bat|cmd)$/i.test(candidate)) {
					const script = await this.fs.readText(candidate);
					const res = await this.executeScript(script, [rawCommand, ...args]);
					return {
						stdout: res.stdout,
						stderr: res.stderr,
						cleared: res.cleared,
						exited: res.exited,
					};
				}
			}
		}

		this.errorLevel = 9009;
		return {
			stdout: '',
			stderr: `'${rawCommand}' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n`,
			cleared: false,
			exited: false,
		};
	}

	private cmdColor(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const helpText = [
			'Sets the default console foreground and background colors.',
			'',
			'COLOR [attr]',
			'',
			'  attr        Specifies color attribute of console output',
			'',
			'Color attributes are specified by TWO hex digits -- the first',
			'corresponds to the background; the second the foreground.',
			'    0 = Black       8 = Gray',
			'    1 = Blue        9 = Light Blue',
			'    2 = Green       A = Light Green',
			'    3 = Aqua        B = Light Aqua',
			'    4 = Red         C = Light Red',
			'    5 = Purple      D = Light Purple',
			'    6 = Yellow      E = Light Yellow',
			'    7 = White       F = Bright White',
			'',
		].join('\r\n');

		if (args.length === 0) {
			this.consoleColorAttr = 0x07;
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}
		const arg = args[0].trim();
		if (arg === '/?') {
			this.errorLevel = 0;
			return { stdout: helpText, stderr: '', cleared: false, exited: false };
		}
		if (!/^[0-9a-fA-F]{1,2}$/.test(arg)) {
			this.errorLevel = 1;
			return { stdout: helpText, stderr: '', cleared: false, exited: false };
		}
		const normalized = arg.length === 1 ? `0${arg}` : arg;
		const bg = parseInt(normalized[0], 16);
		const fg = parseInt(normalized[1], 16);
		if (bg === fg) {
			this.errorLevel = 1;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}
		this.consoleColorAttr = (bg << 4) | fg;
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private cmdTitle(raw: string): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const after = raw.replace(/^title/i, '');
		const text = after.startsWith(' ') ? after.slice(1) : after.trim();
		this.consoleTitle = text;
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private cmdMode(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const statusText = (): string =>
			[
				'',
				'Status for device CON:',
				'----------------------',
				`    Lines:          ${this.consoleLines}`,
				`    Columns:        ${this.consoleCols}`,
				'    Keyboard rate:  31',
				'    Keyboard delay: 1',
				`    Code page:      ${this.codePage}`,
				'',
			].join('\r\n');

		if (args.length === 0) {
			this.errorLevel = 0;
			return { stdout: statusText(), stderr: '', cleared: false, exited: false };
		}
		let idx = 0;
		const first = args[0].toUpperCase().replace(/:$/, '');
		if (first === 'CON') {
			idx = 1;
			if (args.length === 1 || args[1].toUpperCase() === '/STATUS') {
				this.errorLevel = 0;
				return { stdout: statusText(), stderr: '', cleared: false, exited: false };
			}
		}

		// Handle "MODE cols,lines" shorthand
		if (idx === 0 && /^\d+,\d+$/.test(args[0])) {
			const [cStr, lStr] = args[0].split(',');
			const cols = parseInt(cStr, 10);
			const lines = parseInt(lStr, 10);
			if (cols < 15 || cols > 300 || lines < 5 || lines > 9999) {
				this.errorLevel = 1;
				return { stdout: '', stderr: 'Invalid parameter - console size out of range.\r\n', cleared: false, exited: false };
			}
			this.consoleCols = cols;
			this.consoleLines = lines;
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}

		let nextCols = this.consoleCols;
		let nextLines = this.consoleLines;
		let updated = false;
		for (let i = idx; i < args.length; i++) {
			const token = args[i];
			const eq = token.indexOf('=');
			if (eq === -1) {
				this.errorLevel = 1;
				return { stdout: '', stderr: `Invalid parameter - ${token}\r\n`, cleared: false, exited: false };
			}
			const key = token.slice(0, eq).toUpperCase();
			const valStr = token.slice(eq + 1);
			if (!/^\d+$/.test(valStr)) {
				this.errorLevel = 1;
				return { stdout: '', stderr: `Invalid parameter - ${token}\r\n`, cleared: false, exited: false };
			}
			const val = parseInt(valStr, 10);
			if (key === 'COLS') {
				if (val < 15 || val > 300) {
					this.errorLevel = 1;
					return { stdout: '', stderr: `Invalid parameter - ${token}\r\n`, cleared: false, exited: false };
				}
				nextCols = val;
				updated = true;
			} else if (key === 'LINES') {
				if (val < 5 || val > 9999) {
					this.errorLevel = 1;
					return { stdout: '', stderr: `Invalid parameter - ${token}\r\n`, cleared: false, exited: false };
				}
				nextLines = val;
				updated = true;
			} else {
				this.errorLevel = 1;
				return { stdout: '', stderr: `Invalid parameter - ${token}\r\n`, cleared: false, exited: false };
			}
		}

		if (!updated) {
			this.errorLevel = 0;
			return { stdout: statusText(), stderr: '', cleared: false, exited: false };
		}
		this.consoleCols = nextCols;
		this.consoleLines = nextLines;
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private cmdChcp(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		if (args.length === 0) {
			this.errorLevel = 0;
			return { stdout: `Active code page: ${this.codePage}\r\n`, stderr: '', cleared: false, exited: false };
		}
		const arg = args[0].trim();
		if (!/^\d+$/.test(arg)) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'Invalid code page\r\n', cleared: false, exited: false };
		}
		const cp = parseInt(arg, 10);
		if (!SUPPORTED_CODE_PAGES.has(cp)) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'Invalid code page\r\n', cleared: false, exited: false };
		}
		this.codePage = cp;
		this.errorLevel = 0;
		return { stdout: `Active code page: ${this.codePage}\r\n`, stderr: '', cleared: false, exited: false };
	}

	private cmdPrompt(raw: string): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const after = raw.replace(/^prompt/i, '');
		const text = after.startsWith(' ') ? after.slice(1) : after.trim();
		this.setEnv('PROMPT', text.length === 0 ? '$P$G' : text);
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private cmdChoice(args: string[], stdin: string): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		let choices = 'YN';
		let hideChoices = false;
		let caseSensitive = false;
		let defaultChoice = '';
		let message = '';

		for (let i = 0; i < args.length; i++) {
			const upper = args[i].toUpperCase();
			if (upper === '/C' && i + 1 < args.length) {
				choices = args[++i];
			} else if (upper.startsWith('/C:')) {
				choices = args[i].slice(3);
			} else if (upper === '/N') {
				hideChoices = true;
			} else if (upper === '/CS') {
				caseSensitive = true;
			} else if (upper === '/D' && i + 1 < args.length) {
				defaultChoice = args[++i];
			} else if (upper.startsWith('/D:')) {
				defaultChoice = args[i].slice(3);
			} else if (upper === '/T' && i + 1 < args.length) {
				const secs = args[++i];
				if (!/^\d+$/.test(secs)) {
					this.errorLevel = 255;
					return { stdout: '', stderr: 'ERROR: Invalid timeout value.\r\n', cleared: false, exited: false };
				}
			} else if (upper === '/M' && i + 1 < args.length) {
				message = args[++i];
			} else if (upper.startsWith('/M:')) {
				message = args[i].slice(3);
			}
		}

		if (choices.length === 0) {
			this.errorLevel = 255;
			return { stdout: '', stderr: 'ERROR: Choice list cannot be empty.\r\n', cleared: false, exited: false };
		}

		const pickFrom = (candidate: string): number => {
			if (!candidate) return -1;
			const ch = candidate[0];
			for (let i = 0; i < choices.length; i++) {
				if (caseSensitive ? choices[i] === ch : choices[i].toUpperCase() === ch.toUpperCase()) {
					return i + 1;
				}
			}
			return -1;
		};

		let selectedIdx = pickFrom(stdin.trim());
		if (selectedIdx === -1 && defaultChoice) {
			selectedIdx = pickFrom(defaultChoice);
		}
		if (selectedIdx === -1) {
			selectedIdx = 1;
		}
		const chosenChar = choices[selectedIdx - 1];
		this.errorLevel = selectedIdx;

		const promptSuffix = hideChoices ? '' : `[${choices.split('').join(',')}]?`;
		const prefix = message ? (promptSuffix ? `${message} ` : message) : '';
		return {
			stdout: `${prefix}${promptSuffix}${chosenChar}\r\n`,
			stderr: '',
			cleared: false,
			exited: false,
		};
	}

	private cmdTimeout(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		let timeoutVal: number | null = null;
		let noBreak = false;

		for (let i = 0; i < args.length; i++) {
			const upper = args[i].toUpperCase();
			if (upper === '/NOBREAK') {
				noBreak = true;
			} else if (upper === '/T' && i + 1 < args.length) {
				const v = args[++i];
				if (!/^-?\d+$/.test(v)) {
					this.errorLevel = 1;
					return { stdout: '', stderr: 'ERROR: Invalid value for timeout (/T) specified.\r\n', cleared: false, exited: false };
				}
				timeoutVal = parseInt(v, 10);
			} else if (/^-?\d+$/.test(args[i]) && timeoutVal === null) {
				timeoutVal = parseInt(args[i], 10);
			} else {
				this.errorLevel = 1;
				return { stdout: '', stderr: `ERROR: Invalid syntax. '${args[i]}' is not expected.\r\n`, cleared: false, exited: false };
			}
		}

		if (timeoutVal === null || timeoutVal < -1 || timeoutVal > 99999) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: 'ERROR: Invalid value for timeout (/T) specified. Valid range is -1 to 99999.\r\n',
				cleared: false,
				exited: false,
			};
		}

		this.errorLevel = 0;
		const msg = noBreak
			? `Waiting for ${timeoutVal} seconds, press CTRL+C to quit ...\r\n`
			: `Waiting for ${timeoutVal} seconds, press a key to continue ...\r\n`;
		return { stdout: msg, stderr: '', cleared: false, exited: false };
	}

	private cmdHelp(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		if (args.length > 0) {
			const key = args[0].toUpperCase();
			const desc = BUILTIN_HELP[key];
			if (!desc) {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: `This command is not supported by the help utility. Try "${args[0]} /?".\r\n`,
					cleared: false,
					exited: false,
				};
			}
			this.errorLevel = 0;
			return { stdout: `${key.padEnd(14)}${desc}\r\n`, stderr: '', cleared: false, exited: false };
		}
		const lines = Object.entries(BUILTIN_HELP)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([name, desc]) => `${name.padEnd(14)}${desc}`);
		this.errorLevel = 0;
		return { stdout: lines.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
	}

	private cmdEcho(raw: string): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const afterEcho = raw.replace(/^echo/i, '');
		if (!afterEcho.trim()) {
			this.errorLevel = 0;
			return {
				stdout: `ECHO is ${this.echoEnabled ? 'on' : 'off'}.\r\n`,
				stderr: '',
				cleared: false,
				exited: false,
			};
		}
		const trimmed = afterEcho.trim();
		if (trimmed.toLowerCase() === 'off') {
			this.echoEnabled = false;
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}
		if (trimmed.toLowerCase() === 'on') {
			this.echoEnabled = true;
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}
		const message = afterEcho.startsWith(' ') ? afterEcho.slice(1) : afterEcho;
		this.errorLevel = 0;
		return { stdout: `${message}\r\n`, stderr: '', cleared: false, exited: false };
	}

	private cmdSet(raw: string, args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		if (args.length === 0) {
			const lines = this.listEnv().map((e) => `${e.name}=${e.value}`);
			this.errorLevel = 0;
			return { stdout: lines.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
		}

		// Arithmetic: set /a expr
		if (args[0].toLowerCase() === '/a') {
			const exprRaw = raw.replace(/^set\s+\/a\s+/i, '').trim().replace(/^"|"$/g, '');
			const assignMatch = exprRaw.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\s*(\+=|-=|\*=|\/=|%=|=)\s*(.+)$/);
			try {
				const lookup = (name: string): number => {
					const v = this.getEnv(name);
					if (v === undefined) return 0;
					const parsed = parseInt(v, 10);
					return Number.isNaN(parsed) ? 0 : parsed;
				};
				if (assignMatch) {
					const varName = assignMatch[1];
					const op = assignMatch[2];
					const rhs = evaluateArithmetic(assignMatch[3], lookup);
					let result = rhs;
					const cur = lookup(varName);
					if (op === '+=') result = (cur + rhs) | 0;
					else if (op === '-=') result = (cur - rhs) | 0;
					else if (op === '*=') result = Math.imul(cur, rhs);
					else if (op === '/=') {
						if (rhs === 0) throw new Error('Divide by zero error.');
						result = (cur / rhs) | 0;
					} else if (op === '%=') {
						if (rhs === 0) throw new Error('Divide by zero error.');
						result = (cur % rhs) | 0;
					}
					this.setEnv(varName, String(result));
					this.errorLevel = 0;
					return { stdout: `${result}\r\n`, stderr: '', cleared: false, exited: false };
				}
				const value = evaluateArithmetic(exprRaw, lookup);
				this.errorLevel = 0;
				return { stdout: `${value}\r\n`, stderr: '', cleared: false, exited: false };
			} catch (err) {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
					cleared: false,
					exited: false,
				};
			}
		}

		const rest = raw.replace(/^set\s+/i, '');
		const unquoted = rest.startsWith('"') && rest.endsWith('"') ? rest.slice(1, -1) : rest;
		const eqIdx = unquoted.indexOf('=');
		if (eqIdx === -1) {
			const prefix = unquoted.toUpperCase();
			const matches = this.listEnv().filter((e) => e.name.toUpperCase().startsWith(prefix));
			if (matches.length === 0) {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: `Environment variable ${unquoted} not defined\r\n`,
					cleared: false,
					exited: false,
				};
			}
			this.errorLevel = 0;
			return {
				stdout: matches.map((e) => `${e.name}=${e.value}`).join('\r\n') + '\r\n',
				stderr: '',
				cleared: false,
				exited: false,
			};
		}

		const name = unquoted.slice(0, eqIdx).trim();
		const value = unquoted.slice(eqIdx + 1);
		if (value === '') {
			this.deleteEnv(name);
		} else {
			this.setEnv(name, value);
		}
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private cmdPath(raw: string, args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		if (args.length === 0) {
			this.errorLevel = 0;
			return { stdout: `PATH=${this.getEnv('PATH') ?? ''}\r\n`, stderr: '', cleared: false, exited: false };
		}
		const newPath = raw.replace(/^path\s*=?\s*/i, '').trim();
		if (newPath === ';') {
			this.setEnv('PATH', '');
		} else {
			this.setEnv('PATH', newPath);
		}
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private async cmdCd(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		const filtered = args.filter((a) => a.toLowerCase() !== '/d');
		if (filtered.length === 0) {
			this.errorLevel = 0;
			return { stdout: `${this.cwd}\r\n`, stderr: '', cleared: false, exited: false };
		}
		const target = normalizeWinPath(filtered.join(' '), this.cwd);
		if (!(await this.fs.exists(target)) || !(await this.fs.isDirectory(target))) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: 'The system cannot find the path specified.\r\n',
				cleared: false,
				exited: false,
			};
		}
		this.cwd = target;
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private async cmdDir(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		let bare = false;
		let targetArg = '';
		for (const arg of args) {
			const low = arg.toLowerCase();
			if (low === '/b') bare = true;
			else if (low.startsWith('/')) continue;
			else targetArg = arg;
		}

		let dirPath = this.cwd;
		let filterRegex: RegExp | null = null;
		if (targetArg) {
			const resolved = normalizeWinPath(targetArg, this.cwd);
			if (targetArg.includes('*') || targetArg.includes('?')) {
				dirPath = parentWinPath(resolved);
				filterRegex = wildcardToRegExp(baseNameWinPath(resolved));
			} else if (await this.fs.isDirectory(resolved)) {
				dirPath = resolved;
			} else if (await this.fs.exists(resolved)) {
				dirPath = parentWinPath(resolved);
				filterRegex = wildcardToRegExp(baseNameWinPath(resolved));
			} else {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: 'File Not Found\r\n',
					cleared: false,
					exited: false,
				};
			}
		}

		let entries: CmdFsEntry[];
		try {
			entries = await this.fs.readdir(dirPath);
		} catch (err) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
				cleared: false,
				exited: false,
			};
		}

		if (filterRegex) {
			entries = entries.filter((e) => filterRegex!.test(e.name));
		}

		if (bare) {
			this.errorLevel = 0;
			return {
				stdout: entries.map((e) => e.name).join('\r\n') + (entries.length ? '\r\n' : ''),
				stderr: '',
				cleared: false,
				exited: false,
			};
		}

		const lines: string[] = [
			` Volume in drive ${dirPath.slice(0, 1)} has no label.`,
			' Volume Serial Number is 1337-VIBE',
			'',
			` Directory of ${dirPath}`,
			'',
		];

		let fileCount = 0;
		let dirCount = 0;
		let totalBytes = 0;

		for (const entry of entries) {
			const d = new Date(entry.mtimeMs);
			const dateStr = `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
			const hh = String(d.getHours() % 12 || 12).padStart(2, '0');
			const mm = String(d.getMinutes()).padStart(2, '0');
			const ampm = d.getHours() >= 12 ? 'PM' : 'AM';
			const col = entry.isDirectory ? '<DIR>         ' : String(entry.size).padStart(14, ' ');
			lines.push(`${dateStr}  ${hh}:${mm} ${ampm}    ${col} ${entry.name}`);
			if (entry.isDirectory) dirCount++;
			else {
				fileCount++;
				totalBytes += entry.size;
			}
		}

		lines.push(`${String(fileCount).padStart(16, ' ')} File(s) ${String(totalBytes).padStart(14, ' ')} bytes`);
		lines.push(`${String(dirCount).padStart(16, ' ')} Dir(s)  21,474,836,480 bytes free`);

		this.errorLevel = 0;
		return { stdout: lines.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
	}

	private async cmdMkdir(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		if (args.length === 0) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'The syntax of the command is incorrect.\r\n', cleared: false, exited: false };
		}
		try {
			for (const arg of args) {
				await this.fs.mkdir(normalizeWinPath(arg, this.cwd), true);
			}
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		} catch (err) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
				cleared: false,
				exited: false,
			};
		}
	}

	private async cmdRmdir(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		let recursive = false;
		const targets: string[] = [];
		for (const arg of args) {
			const low = arg.toLowerCase();
			if (low === '/s') recursive = true;
			else if (low === '/q') continue;
			else targets.push(arg);
		}
		if (targets.length === 0) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'The syntax of the command is incorrect.\r\n', cleared: false, exited: false };
		}
		try {
			for (const t of targets) {
				await this.fs.rmdir(normalizeWinPath(t, this.cwd), recursive);
			}
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		} catch (err) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
				cleared: false,
				exited: false,
			};
		}
	}

	private async cmdType(
		args: string[],
		stdin: string,
	): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		if (args.length === 0) {
			if (stdin) {
				this.errorLevel = 0;
				return { stdout: stdin, stderr: '', cleared: false, exited: false };
			}
			this.errorLevel = 1;
			return { stdout: '', stderr: 'The syntax of the command is incorrect.\r\n', cleared: false, exited: false };
		}
		let out = '';
		try {
			for (const arg of args) {
				out += await this.fs.readText(normalizeWinPath(arg, this.cwd));
			}
			this.errorLevel = 0;
			return { stdout: out, stderr: '', cleared: false, exited: false };
		} catch (err) {
			this.errorLevel = 1;
			return {
				stdout: out,
				stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
				cleared: false,
				exited: false,
			};
		}
	}

	private async cmdCopy(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		const paths = args.filter((a) => !a.startsWith('/'));
		if (paths.length < 2) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'The syntax of the command is incorrect.\r\n', cleared: false, exited: false };
		}
		try {
			await this.fs.copyFile(normalizeWinPath(paths[0], this.cwd), normalizeWinPath(paths[1], this.cwd));
			this.errorLevel = 0;
			return { stdout: '        1 file(s) copied.\r\n', stderr: '', cleared: false, exited: false };
		} catch (err) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
				cleared: false,
				exited: false,
			};
		}
	}

	private async cmdDel(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		const targets = args.filter((a) => !a.startsWith('/'));
		if (targets.length === 0) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'The syntax of the command is incorrect.\r\n', cleared: false, exited: false };
		}
		try {
			for (const target of targets) {
				const resolved = normalizeWinPath(target, this.cwd);
				if (target.includes('*') || target.includes('?')) {
					const dir = parentWinPath(resolved);
					const rx = wildcardToRegExp(baseNameWinPath(resolved));
					const entries = await this.fs.readdir(dir);
					for (const e of entries) {
						if (!e.isDirectory && rx.test(e.name)) {
							await this.fs.unlink(normalizeWinPath(`${dir}\\${e.name}`));
						}
					}
				} else {
					await this.fs.unlink(resolved);
				}
			}
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		} catch (err) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
				cleared: false,
				exited: false,
			};
		}
	}

	private async cmdRename(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		if (args.length < 2) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'The syntax of the command is incorrect.\r\n', cleared: false, exited: false };
		}
		const src = normalizeWinPath(args[0], this.cwd);
		const dstRaw = args[1];
		const dst = dstRaw.includes('\\') || /^[a-zA-Z]:/.test(dstRaw)
			? normalizeWinPath(dstRaw, this.cwd)
			: normalizeWinPath(`${parentWinPath(src)}\\${dstRaw}`);
		try {
			await this.fs.rename(src, dst);
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		} catch (err) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
				cleared: false,
				exited: false,
			};
		}
	}

	private cmdTasklist(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const procs = this.processes.listProcesses();
		let csv = false;
		for (let i = 0; i < args.length; i++) {
			if (args[i].toLowerCase() === '/fo' && args[i + 1]?.toLowerCase() === 'csv') {
				csv = true;
			}
		}

		if (csv) {
			const rows = ['"Image Name","PID","Session Name","Session#","Mem Usage"'];
			for (const p of procs) {
				rows.push(
					`"${p.imageName}","${p.pid}","${p.sessionName}","${p.sessionId}","${p.memUsageKb.toLocaleString('en-US')} K"`,
				);
			}
			this.errorLevel = 0;
			return { stdout: rows.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
		}

		const lines = [
			'',
			'Image Name                     PID Session Name        Session#    Mem Usage',
			'========================= ======== ================ =========== ============',
		];
		for (const p of procs) {
			const img = p.imageName.slice(0, 25).padEnd(25, ' ');
			const pid = String(p.pid).padStart(8, ' ');
			const sess = p.sessionName.slice(0, 16).padEnd(16, ' ');
			const sid = String(p.sessionId).padStart(11, ' ');
			const mem = `${p.memUsageKb.toLocaleString('en-US')} K`.padStart(12, ' ');
			lines.push(`${img} ${pid} ${sess} ${sid} ${mem}`);
		}
		this.errorLevel = 0;
		return { stdout: lines.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
	}

	private cmdTaskkill(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		let force = false;
		let pid: number | null = null;
		let imageName: string | null = null;

		for (let i = 0; i < args.length; i++) {
			const low = args[i].toLowerCase();
			if (low === '/f') force = true;
			else if (low === '/pid' && args[i + 1]) pid = parseInt(args[++i], 10);
			else if (low === '/im' && args[i + 1]) imageName = args[++i];
		}

		if (pid !== null && !Number.isNaN(pid)) {
			const ok = this.processes.killByPid(pid, force);
			if (!ok) {
				this.errorLevel = 128;
				return {
					stdout: '',
					stderr: `ERROR: The process "${pid}" not found.\r\n`,
					cleared: false,
					exited: false,
				};
			}
			this.errorLevel = 0;
			return {
				stdout: `SUCCESS: The process with PID ${pid} has been terminated.\r\n`,
				stderr: '',
				cleared: false,
				exited: false,
			};
		}

		if (imageName) {
			const count = this.processes.killByImageName(imageName, force);
			if (count === 0) {
				this.errorLevel = 128;
				return {
					stdout: '',
					stderr: `ERROR: The process "${imageName}" not found.\r\n`,
					cleared: false,
					exited: false,
				};
			}
			this.errorLevel = 0;
			return {
				stdout: `SUCCESS: The process "${imageName}" (${count} instance(s)) has been terminated.\r\n`,
				stderr: '',
				cleared: false,
				exited: false,
			};
		}

		this.errorLevel = 1;
		return {
			stdout: '',
			stderr: 'ERROR: Invalid syntax. Usage: TASKKILL [/F] /PID <pid> | /IM <imagename>\r\n',
			cleared: false,
			exited: false,
		};
	}

	private cmdSc(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const sub = (args[0] ?? '').toLowerCase();
		if (!sub) {
			this.errorLevel = 0;
			return {
				stdout: 'DESCRIPTION:\r\n        SC is a command line program used for communicating with the\r\n        Service Control Manager and services.\r\nUSAGE:\r\n        sc <query|qc|start|stop|pause|continue|create|delete> [service name]\r\n',
				stderr: '',
				cleared: false,
				exited: false,
			};
		}

		const hScm = this.scm.openSCManager(null, null, ScmAccess.SC_MANAGER_ALL_ACCESS);
		if (!hScm.ok || hScm.value === undefined) {
			this.errorLevel = 5;
			return { stdout: '', stderr: '[SC] OpenSCManager FAILED 5: Access is denied.\r\n', cleared: false, exited: false };
		}
		const scmHandle = hScm.value;

		try {
			if (sub === 'query') {
				const target = args[1];
				if (target && !target.includes('=')) {
					const rec = this.scm.getServiceRecord(target);
					if (!rec) {
						this.errorLevel = 1060;
						return {
							stdout: '',
							stderr: '[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\r\nThe specified service does not exist as an installed service.\r\n',
							cleared: false,
							exited: false,
						};
					}
					this.errorLevel = 0;
					return { stdout: this.formatScRecord(rec), stderr: '', cleared: false, exited: false };
				}
				const stateAll = args.some((a) => a.toLowerCase() === 'state=all');
				const records = this.scm.listServiceRecords().filter((r) =>
					stateAll ? true : r.status.currentState === ServiceState.SERVICE_RUNNING,
				);
				this.errorLevel = 0;
				return {
					stdout: records.map((r) => this.formatScRecord(r)).join('\r\n'),
					stderr: '',
					cleared: false,
					exited: false,
				};
			}

			if (sub === 'qc') {
				const target = args[1];
				const rec = target ? this.scm.getServiceRecord(target) : null;
				if (!rec) {
					this.errorLevel = 1060;
					return {
						stdout: '',
						stderr: '[SC] OpenService FAILED 1060:\r\nThe specified service does not exist as an installed service.\r\n',
						cleared: false,
						exited: false,
					};
				}
				const startLabel = START_TYPE_LABELS[rec.config.startType] ?? String(rec.config.startType);
				const lines = [
					'[SC] QueryServiceConfig SUCCESS',
					'',
					`SERVICE_NAME: ${rec.config.serviceName}`,
					`        TYPE               : ${rec.config.serviceType}`,
					`        START_TYPE         : ${rec.config.startType}   ${startLabel}`,
					`        BINARY_PATH_NAME   : ${rec.config.binaryPathName}`,
					`        LOAD_ORDER_GROUP   : ${rec.config.loadOrderGroup ?? ''}`,
					`        DISPLAY_NAME       : ${rec.config.displayName}`,
					`        DEPENDENCIES       : ${(rec.config.dependencies ?? []).join(', ')}`,
					`        SERVICE_START_NAME : ${rec.config.serviceStartName ?? 'LocalSystem'}`,
				];
				this.errorLevel = 0;
				return { stdout: lines.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
			}

			if (sub === 'start' || sub === 'stop' || sub === 'pause' || sub === 'continue') {
				const target = args[1];
				if (!target) {
					this.errorLevel = 1;
					return { stdout: '', stderr: `USAGE: sc ${sub} <service name>\r\n`, cleared: false, exited: false };
				}
				const hSvc = this.scm.openService(scmHandle, target, ServiceAccess.SERVICE_ALL_ACCESS);
				if (!hSvc.ok || hSvc.value === undefined) {
					this.errorLevel = hSvc.error;
					return {
						stdout: '',
						stderr: `[SC] OpenService FAILED ${hSvc.error}\r\n`,
						cleared: false,
						exited: false,
					};
				}
				const svcHandle = hSvc.value;
				try {
					const res = sub === 'start'
						? this.scm.startService(svcHandle, args.slice(2))
						: this.scm.controlService(
								svcHandle,
								sub === 'stop'
									? ServiceControl.SERVICE_CONTROL_STOP
									: sub === 'pause'
										? ServiceControl.SERVICE_CONTROL_PAUSE
										: ServiceControl.SERVICE_CONTROL_CONTINUE,
							);
					if (!res.ok) {
						this.errorLevel = res.error;
						return {
							stdout: '',
							stderr: `[SC] ${sub} FAILED ${res.error}\r\n`,
							cleared: false,
							exited: false,
						};
					}
					const rec = this.scm.getServiceRecord(target);
					this.errorLevel = 0;
					return {
						stdout: rec ? this.formatScRecord(rec) : `SERVICE_NAME: ${target}\r\n`,
						stderr: '',
						cleared: false,
						exited: false,
					};
				} finally {
					this.scm.closeServiceHandle(svcHandle);
				}
			}

			if (sub === 'create') {
				const serviceName = args[1];
				if (!serviceName) {
					this.errorLevel = 1;
					return { stdout: '', stderr: 'USAGE: sc create <service name> binPath= <path>\r\n', cleared: false, exited: false };
				}
				let binPath = 'C:\\Windows\\System32\\svchost.exe';
				let displayName = serviceName;
				let startType: number = ServiceStartType.SERVICE_DEMAND_START;
				for (let i = 2; i < args.length; i++) {
					const pair = args[i];
					const eq = pair.indexOf('=');
					const key = (eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
					const val = eq >= 0 && eq < pair.length - 1 ? pair.slice(eq + 1) : (args[++i] ?? '');
					if (key === 'binpath') binPath = val;
					else if (key === 'displayname') displayName = val;
					else if (key === 'start') {
						if (val.toLowerCase() === 'auto') startType = ServiceStartType.SERVICE_AUTO_START;
						else if (val.toLowerCase() === 'disabled') startType = ServiceStartType.SERVICE_DISABLED;
						else startType = ServiceStartType.SERVICE_DEMAND_START;
					}
				}
				const created = this.scm.createService(scmHandle, {
					serviceName,
					displayName,
					binaryPathName: binPath,
					serviceType: ServiceType.SERVICE_WIN32_OWN_PROCESS,
					startType: startType as (typeof ServiceStartType)[keyof typeof ServiceStartType],
					errorControl: ServiceErrorControl.SERVICE_ERROR_NORMAL,
				});
				if (!created.ok || created.value === undefined) {
					this.errorLevel = created.error;
					return {
						stdout: '',
						stderr: `[SC] CreateService FAILED ${created.error}\r\n`,
						cleared: false,
						exited: false,
					};
				}
				this.scm.closeServiceHandle(created.value);
				this.errorLevel = 0;
				return { stdout: '[SC] CreateService SUCCESS\r\n', stderr: '', cleared: false, exited: false };
			}

			if (sub === 'delete') {
				const target = args[1];
				if (!target) {
					this.errorLevel = 1;
					return { stdout: '', stderr: 'USAGE: sc delete <service name>\r\n', cleared: false, exited: false };
				}
				const hSvc = this.scm.openService(scmHandle, target, ServiceAccess.SERVICE_ALL_ACCESS);
				if (!hSvc.ok || hSvc.value === undefined) {
					this.errorLevel = hSvc.error;
					return { stdout: '', stderr: `[SC] OpenService FAILED ${hSvc.error}\r\n`, cleared: false, exited: false };
				}
				const del = this.scm.deleteService(hSvc.value);
				this.scm.closeServiceHandle(hSvc.value);
				if (!del.ok) {
					this.errorLevel = del.error;
					return { stdout: '', stderr: `[SC] DeleteService FAILED ${del.error}\r\n`, cleared: false, exited: false };
				}
				this.errorLevel = 0;
				return { stdout: '[SC] DeleteService SUCCESS\r\n', stderr: '', cleared: false, exited: false };
			}

			this.errorLevel = 1;
			return { stdout: '', stderr: `Unrecognized SC command: ${sub}\r\n`, cleared: false, exited: false };
		} finally {
			this.scm.closeServiceHandle(scmHandle);
		}
	}

	private formatScRecord(rec: ReturnType<ServiceControlManager['listServiceRecords']>[number]): string {
		const stateLabel = SERVICE_STATE_LABELS[rec.status.currentState] ?? 'UNKNOWN';
		return [
			`SERVICE_NAME: ${rec.config.serviceName}`,
			`DISPLAY_NAME: ${rec.config.displayName}`,
			`        TYPE               : ${rec.config.serviceType.toString(16)}`,
			`        STATE              : ${rec.status.currentState}  ${stateLabel}`,
			`        WIN32_EXIT_CODE    : ${rec.status.win32ExitCode}  (0x${rec.status.win32ExitCode.toString(16)})`,
			`        PID                : ${rec.status.processId}`,
			'',
		].join('\r\n');
	}

	private cmdReg(args: string[]): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const op = (args[0] ?? '').toLowerCase();
		const keyPath = args[1];
		if (!op || !keyPath) {
			this.errorLevel = 1;
			return {
				stdout: '',
				stderr: 'ERROR: Invalid syntax. Usage: REG <QUERY|ADD|DELETE> <KeyName> [options]\r\n',
				cleared: false,
				exited: false,
			};
		}

		if (op === 'query') {
			let valueName: string | null = null;
			let defaultVal = false;
			let recursive = false;
			for (let i = 2; i < args.length; i++) {
				const low = args[i].toLowerCase();
				if (low === '/v' && args[i + 1]) valueName = args[++i];
				else if (low === '/ve') defaultVal = true;
				else if (low === '/s') recursive = true;
			}

			if (!this.registry.hasKey(keyPath)) {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n',
					cleared: false,
					exited: false,
				};
			}

			if (valueName !== null || defaultVal) {
				const targetName = defaultVal ? '' : valueName!;
				const val = this.registry.queryValue(keyPath, targetName);
				if (!val) {
					this.errorLevel = 1;
					return {
						stdout: '',
						stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n',
						cleared: false,
						exited: false,
					};
				}
				const label = targetName || '(Default)';
				const renderedVal = val.type === RegValueType.REG_DWORD
					? `0x${(val.data >>> 0).toString(16)}`
					: formatRegValue(val);
				this.errorLevel = 0;
				return {
					stdout: `\r\n${keyPath}\r\n    ${label}    ${regTypeName(val.type)}    ${renderedVal}\r\n`,
					stderr: '',
					cleared: false,
					exited: false,
				};
			}

			const out: string[] = [];
			const dumpKey = (path: string): void => {
				out.push('', path);
				const vals = this.registry.enumValues(path) ?? [];
				for (const item of vals) {
					const label = item.name || '(Default)';
					const renderedVal = item.value.type === RegValueType.REG_DWORD
						? `0x${(item.value.data >>> 0).toString(16)}`
						: formatRegValue(item.value);
					out.push(`    ${label}    ${regTypeName(item.value.type)}    ${renderedVal}`);
				}
				const subs = this.registry.enumSubKeys(path) ?? [];
				if (recursive) {
					for (const sub of subs) {
						dumpKey(`${path}\\${sub}`);
					}
				} else {
					for (const sub of subs) {
						out.push(`${path}\\${sub}`);
					}
				}
			};
			dumpKey(keyPath);
			this.errorLevel = 0;
			return { stdout: out.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
		}

		if (op === 'add') {
			let valueName: string | null = null;
			let typeStr = 'REG_SZ';
			let dataStr = '';
			for (let i = 2; i < args.length; i++) {
				const low = args[i].toLowerCase();
				if (low === '/v' && args[i + 1]) valueName = args[++i];
				else if (low === '/ve') valueName = '';
				else if (low === '/t' && args[i + 1]) typeStr = args[++i].toUpperCase();
				else if (low === '/d' && args[i + 1] !== undefined) dataStr = args[++i];
			}

			const created = this.registry.createKey(keyPath);
			if (!created) {
				this.errorLevel = 1;
				return { stdout: '', stderr: 'ERROR: Invalid key name.\r\n', cleared: false, exited: false };
			}
			if (valueName !== null) {
				let regVal: RegValue;
				if (typeStr === 'REG_DWORD') {
					const num = dataStr.startsWith('0x') || dataStr.startsWith('0X')
						? parseInt(dataStr, 16)
						: parseInt(dataStr, 10);
					regVal = { type: RegValueType.REG_DWORD, data: (Number.isNaN(num) ? 0 : num) >>> 0 };
				} else if (typeStr === 'REG_EXPAND_SZ') {
					regVal = { type: RegValueType.REG_EXPAND_SZ, data: dataStr };
				} else if (typeStr === 'REG_MULTI_SZ') {
					regVal = { type: RegValueType.REG_MULTI_SZ, data: dataStr ? dataStr.split('\\0') : [] };
				} else {
					regVal = { type: RegValueType.REG_SZ, data: dataStr };
				}
				this.registry.setValue(keyPath, valueName, regVal);
			}
			this.errorLevel = 0;
			return { stdout: 'The operation completed successfully.\r\n', stderr: '', cleared: false, exited: false };
		}

		if (op === 'delete') {
			let valueName: string | null = null;
			let defaultVal = false;
			for (let i = 2; i < args.length; i++) {
				const low = args[i].toLowerCase();
				if (low === '/v' && args[i + 1]) valueName = args[++i];
				else if (low === '/ve') defaultVal = true;
			}
			if (valueName !== null || defaultVal) {
				const ok = this.registry.deleteValue(keyPath, defaultVal ? '' : valueName!);
				if (!ok) {
					this.errorLevel = 1;
					return {
						stdout: '',
						stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n',
						cleared: false,
						exited: false,
					};
				}
				this.errorLevel = 0;
				return { stdout: 'The operation completed successfully.\r\n', stderr: '', cleared: false, exited: false };
			}
			const ok = this.registry.deleteKey(keyPath);
			if (!ok) {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: 'ERROR: The system was unable to find the specified registry key or value.\r\n',
					cleared: false,
					exited: false,
				};
			}
			this.errorLevel = 0;
			return { stdout: 'The operation completed successfully.\r\n', stderr: '', cleared: false, exited: false };
		}

		this.errorLevel = 1;
		return { stdout: '', stderr: `ERROR: Invalid REG operation "${op}".\r\n`, cleared: false, exited: false };
	}

	// ipconfig with the two adapters every vibeOS session has: Ethernet0 (the NIC behind the Wisp
	// relay) and vLAN (the address the relay's virtual LAN assigned this page). Layout follows the
	// Windows 10 resource strings: three spaces, the label, alternating " ." leaders with the dots
	// on odd columns, and the colon at column 37. With vt on, headers are bright white and values
	// bright, as a Windows Terminal theme shows them; pipes and redirects get plain text
	private async cmdIpconfig(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		const opts = args.map((a) => a.toLowerCase());
		const op = opts.find((a) => a.startsWith('/') || a.startsWith('-'))?.replace(/^-/, '/') ?? '';
		const target = args.find((a) => !a.startsWith('/') && !a.startsWith('-'))?.toLowerCase() ?? '';
		const wantsVlan = target === '' || target === '*' || 'vlan'.startsWith(target.replace(/\*/g, '')) || target.includes('vlan');
		const ok = (stdout: string): { stdout: string; stderr: string; cleared: boolean; exited: boolean } => {
			this.errorLevel = 0;
			return { stdout, stderr: '', cleared: false, exited: false };
		};
		if (op === '/?' || op === '/help') return ok(IPCONFIG_USAGE);
		if (op === '/flushdns') {
			return ok('\r\nWindows IP Configuration\r\n\r\nSuccessfully flushed the DNS Resolver Cache.\r\n');
		}
		if (op === '/registerdns') {
			return ok('\r\nWindows IP Configuration\r\n\r\nRegistration of the DNS resource records for all adapters of this computer has been initiated. Any errors will be reported in the Event Viewer in 15 minutes.\r\n');
		}
		if (op === '/displaydns') return ok('\r\nWindows IP Configuration\r\n\r\n');
		const known = ['', '/all', '/release', '/renew', '/release6', '/renew6', '/allcompartments'];
		if (!known.includes(op)) {
			this.errorLevel = 1;
			return { stdout: `\r\nError: unrecognized or incomplete command line.\r\n${IPCONFIG_USAGE}`, stderr: '', cleared: false, exited: false };
		}
		if (op === '/release6' || op === '/renew6') {
			// no IPv6 stack behind the relay: Windows says the same for an adapter without one
			this.errorLevel = 1;
			return { stdout: '\r\nWindows IP Configuration\r\n\r\nThe operation failed as no adapter is in the state permissible for\r\nthis operation.\r\n', stderr: '', cleared: false, exited: false };
		}
		if ((op === '/release' || op === '/renew') && target && !wantsVlan && !'ethernet0'.startsWith(target.replace(/\*/g, ''))) {
			this.errorLevel = 1;
			return { stdout: `\r\nWindows IP Configuration\r\n\r\nThe operation failed as no adapter is in the state permissible for\r\nthis operation.\r\n`, stderr: '', cleared: false, exited: false };
		}
		if (op === '/release' && wantsVlan) await requestVlan('release');
		else if (op === '/renew' && wantsVlan) await requestVlan('renew');
		else if (op !== '/release' && hasVlanController() && !getNetworkState().vlan) await requestVlan('ensure', 1500);

		const all = op === '/all';
		const s = getNetworkState();
		const vlan = s.vlan ?? s.vmVlan;
		const vt = this.vt;
		const hi = (t: string): string => (vt ? `\x1b[97m${t}\x1b[0m` : t);
		const val = (t: string): string => (vt && t ? `\x1b[96m${t}\x1b[0m` : t);
		const warn = (t: string): string => (vt ? `\x1b[93m${t}\x1b[0m` : t);
		const row = (label: string, value: string, plain = false): string => {
			let line = '   ' + label;
			for (let col = line.length; col < 36; col++) line += col % 2 === 1 ? '.' : ' ';
			return `${line} : ${plain ? value : val(value)}`;
		};
		const dashMac = (mac: string): string => mac.replace(/:/g, '-').toUpperCase();
		const now = this.host.now();
		const lease = (d: Date): string =>
			d.toLocaleString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' }).replace(' at ', ' ');
		const ethIp = s.eth.ip || this.host.ipAddress;
		const ethMask = s.eth.mask || this.host.subnetMask;
		const ethMac = s.eth.mac ? dashMac(s.eth.mac) : this.host.macAddress;
		const ethLink = linkLocalFromMac(s.eth.mac || this.host.macAddress.replace(/-/g, ':')).text;

		const lines: string[] = ['', hi('Windows IP Configuration'), ''];
		if (all) {
			lines.push(
				row('Host Name', this.host.computerName),
				row('Primary Dns Suffix  ', ''),
				row('Node Type', 'Hybrid'),
				row('IP Routing Enabled', 'No'),
				row('WINS Proxy Enabled', 'No'),
				'',
			);
		}

		lines.push(hi('Ethernet adapter Ethernet0:'), '');
		lines.push(row('Connection-specific DNS Suffix  ', 'local'));
		if (all) {
			lines.push(
				row('Description', 'NE2000 Compatible PCI Ethernet Adapter'),
				row('Physical Address', ethMac),
				row('DHCP Enabled', 'Yes'),
				row('Autoconfiguration Enabled ', 'Yes'),
			);
		}
		lines.push(row('Link-local IPv6 Address ', `${ethLink}%2${all ? '(Preferred) ' : ''}`));
		lines.push(row('IPv4 Address', `${ethIp}${all ? '(Preferred) ' : ''}`));
		lines.push(row('Subnet Mask', ethMask));
		if (all) {
			lines.push(row('Lease Obtained', lease(new Date(now.getTime() - 3600_000))), row('Lease Expires', lease(new Date(now.getTime() + 86400_000))));
		}
		lines.push(row('Default Gateway', s.eth.gateway || this.host.gateway));
		if (all) {
			lines.push(
				row('DHCP Server', s.eth.gateway || this.host.gateway),
				row('DHCPv6 IAID', '50331648'),
				row('DHCPv6 Client DUID', `00-01-00-01-2C-5A-10-00-${ethMac}`),
				row('DNS Servers', s.eth.dns || this.host.dnsServer),
				row('NetBIOS over Tcpip', 'Enabled'),
			);
		}

		lines.push('', hi('Ethernet adapter vLAN:'), '');
		const vlanError = vlan?.lastError ?? '';
		if (!vlanIsUp(vlan)) {
			lines.push(row('Media State', warn('Media disconnected'), true));
			lines.push(row('Connection-specific DNS Suffix  ', ''));
			if (all) {
				lines.push(
					row('Description', 'vibeOS Virtual LAN Adapter'),
					row('Physical Address', vlan ? dashMac(vlanMac(vlan)) : '02-76-00-00-00-00'),
					row('DHCP Enabled', 'Yes'),
					row('Autoconfiguration Enabled ', 'Yes'),
				);
				if (vlanError) lines.push(row('Status', warn(vlanError), true));
			}
		} else {
			const mask = ipToString(prefixMask(vlan.prefixLen));
			lines.push(row('Connection-specific DNS Suffix  ', 'vlan'));
			if (all) {
				lines.push(
					row('Description', 'vibeOS Virtual LAN Adapter'),
					row('Physical Address', dashMac(vlanMac(vlan))),
					row('DHCP Enabled', 'Yes'),
					row('Autoconfiguration Enabled ', 'Yes'),
				);
			}
			lines.push(row('Link-local IPv6 Address ', `${linkLocalFromMac(vlanMac(vlan)).text}%3${all ? '(Preferred) ' : ''}`));
			lines.push(row('IPv4 Address', `${ipToString(vlan.vip)}${all ? '(Preferred) ' : ''}`));
			lines.push(row('Subnet Mask', mask));
			// a virtual network: members reach each other directly, nothing routes beyond the prefix
			lines.push(row('Default Gateway', ''));
			if (all) {
				const owner = vlan.ownerMemberId !== 0 && vlan.ownerMemberId === vlan.memberId;
				lines.push(
					row('DHCP Server', vlan.relayUrl.replace(/^wss?:\/\//, '').replace(/\/$/, '') || 'Wisp relay'),
					row('Member Name', vlan.name),
					row('Room', vlan.room || '(lobby)'),
					row('Member ID', String(vlan.memberId)),
					row('Player ID', vlan.playerId || '0000000000000000'),
					row('Room Owner', owner ? 'Yes' : 'No'),
					row('Members', `${vlan.members.length + 1} of ${vlan.membersMax || '?'}`),
				);
				for (const m of vlan.members.slice(0, 16)) lines.push(row('Peer', `${ipToString(m.vip)} ${m.name}`));
				if (vlan.listeners.length > 0) lines.push(row('Listening', vlan.listeners.map((l) => `${l.proto.toUpperCase()} ${l.port}`).join(', ')));
				lines.push(row('NetBIOS over Tcpip', 'Disabled'));
			}
		}
		lines.push('');
		return ok(lines.join('\r\n'));
	}

	private cmdSysteminfo(): { stdout: string; stderr: string; cleared: boolean; exited: boolean } {
		const productName = this.registry.queryString(
			'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion',
			'ProductName',
			this.host.osName,
		);
		const build = this.registry.queryString(
			'HKLM\\Software\\Microsoft\\Windows NT\\CurrentVersion',
			'CurrentBuild',
			this.host.osBuild,
		);
		const lines = [
			`Host Name:                 ${this.host.computerName}`,
			`OS Name:                   ${productName}`,
			`OS Version:                ${this.host.osVersion} N/A Build ${build}`,
			'OS Manufacturer:           vibeOS / LiberNT',
			`Registered Owner:          ${this.host.userName}`,
			`System Type:               ${this.host.architecture}`,
			`Processor(s):              ${this.host.processorCount} Processor(s) Installed.`,
			`                           [01]: ${this.host.processorName}`,
			`Windows Directory:         ${this.getEnv('WINDIR') ?? 'C:\\Windows'}`,
			'System Directory:          C:\\Windows\\System32',
			`Total Physical Memory:     ${this.host.totalMemoryMb.toLocaleString('en-US')} MB`,
			`Available Physical Memory: ${this.host.availableMemoryMb.toLocaleString('en-US')} MB`,
			'Network Card(s):           2 NIC(s) Installed.',
			'                           [01]: NE2000 Compatible PCI Ethernet Adapter',
			'                                 Connection Name: Ethernet0',
			'                                 DHCP Enabled:    Yes',
			'                                 IP address(es)',
			`                                 [01]: ${getNetworkState().eth.ip || this.host.ipAddress}`,
			'                           [02]: vibeOS Virtual LAN Adapter',
			'                                 Connection Name: vLAN',
			...(vlanIsUp(getNetworkState().vlan)
				? ['                                 DHCP Enabled:    Yes', '                                 IP address(es)', `                                 [01]: ${ipToString(getNetworkState().vlan!.vip)}`]
				: ['                                 Status:          Media disconnected']),
		];
		this.errorLevel = 0;
		return { stdout: lines.join('\r\n') + '\r\n', stderr: '', cleared: false, exited: false };
	}

	private async cmdStart(args: string[]): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		const filtered = args.filter((a) => !a.startsWith('/'));
		if (filtered.length === 0) {
			this.errorLevel = 0;
			return { stdout: '', stderr: '', cleared: false, exited: false };
		}
		const target = filtered[0];
		const launchArgs = filtered.slice(1);
		if (this.onLaunchApp) {
			await this.onLaunchApp(target, launchArgs);
		}
		this.processes.startProcess?.(target, launchArgs, this.cwd);
		this.errorLevel = 0;
		return { stdout: '', stderr: '', cleared: false, exited: false };
	}

	private async cmdFindStr(
		args: string[],
		stdin: string,
	): Promise<{ stdout: string; stderr: string; cleared: boolean; exited: boolean }> {
		let ignoreCase = false;
		let invert = false;
		const positional: string[] = [];
		for (const arg of args) {
			const low = arg.toLowerCase();
			if (low === '/i') ignoreCase = true;
			else if (low === '/v') invert = true;
			else if (low.startsWith('/')) continue;
			else positional.push(arg);
		}
		if (positional.length === 0) {
			this.errorLevel = 1;
			return { stdout: '', stderr: 'FINDSTR: Bad command line\r\n', cleared: false, exited: false };
		}
		const needle = positional[0];
		let source = stdin;
		if (positional.length > 1) {
			try {
				source = await this.fs.readText(normalizeWinPath(positional[1], this.cwd));
			} catch (err) {
				this.errorLevel = 1;
				return {
					stdout: '',
					stderr: `${err instanceof Error ? err.message : String(err)}\r\n`,
					cleared: false,
					exited: false,
				};
			}
		}
		const lines = source.replace(/\r\n/g, '\n').split('\n');
		const matched = lines.filter((line) => {
			if (!line && lines.length === 1) return false;
			const hit = ignoreCase
				? line.toLowerCase().includes(needle.toLowerCase())
				: line.includes(needle);
			return invert ? !hit : hit;
		});
		this.errorLevel = matched.length > 0 ? 0 : 1;
		return {
			stdout: matched.length > 0 ? matched.join('\r\n') + '\r\n' : '',
			stderr: '',
			cleared: false,
			exited: false,
		};
	}

	private formatDate(): string {
		const d = this.host.now();
		const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
		const mm = String(d.getMonth() + 1).padStart(2, '0');
		const dd = String(d.getDate()).padStart(2, '0');
		return `${days[d.getDay()]} ${mm}/${dd}/${d.getFullYear()}`;
	}

	private formatTime(): string {
		const d = this.host.now();
		const hh = String(d.getHours()).padStart(2, '0');
		const mm = String(d.getMinutes()).padStart(2, '0');
		const ss = String(d.getSeconds()).padStart(2, '0');
		const cs = String(Math.floor(d.getMilliseconds() / 10)).padStart(2, '0');
		return `${hh}:${mm}:${ss}.${cs}`;
	}
}
