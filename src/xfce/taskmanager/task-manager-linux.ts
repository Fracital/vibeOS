// xfce4-taskmanager 1.6.0, src/task-manager-linux.c and task-manager.h.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// Copyright (c) 2008-2010 Mike Massonnet, 2006 Johannes Zellner.
// GPL-2.0-or-later; see COPYING.
// get_pagesize uses the vibeOS /proc ABI (65536 bytes, as in Emscripten).

import { floatPercent } from './float-format.ts';

export interface ProcFs {
	readFile(path: string): Promise<Uint8Array>;
	readDir(path: string): Promise<string[]>;
}

export type ProcessRuntime = 'js' | 'wasm';
export interface Task {
	uid: number;
	pid: number;
	ppid: number;
	name: string;
	runtime: ProcessRuntime | null;
	cmdline: string;
	cmdlineBytes?: number[];
	state: string;
	cpuUser: number;
	cpuSystem: number;
	vsz: number;
	rss: number;
	prio: number;
	groupCpuUser: number;
	groupCpuSystem: number;
	groupVsz: number;
	groupRss: number;
}

export interface MemoryUsage {
	memoryTotal: number;
	memoryAvailable: number;
	memoryFree: number;
	memoryCache: number;
	memoryBuffers: number;
	swapTotal: number;
	swapFree: number;
}

export interface CpuUsage {
	cpuCount: number;
	cpuUser: number;
	cpuSystem: number;
}

const decoder = new TextDecoder('utf-8',{ignoreBOM:true});
// The guest sysconf(_SC_PAGESIZE) ABI is 64 KiB, not host page size.
export const guestPageSize=65536;

// Confirmed /proc status ABI (native-ports.md, Process runtime ABI); unknown or older
// kernels have no suffix, rather than guessing from a process name.
export function readProcessRuntime(status: string): ProcessRuntime | null {
	let runtime: ProcessRuntime | null = null;
	for (const line of status.split('\n')) {
		if (!line.startsWith('VibeosRuntime:')) continue;
		const value = line.slice('VibeosRuntime:'.length).trim();
		runtime = value === 'js' || value === 'wasm' ? value : null;
	}
	return runtime;
}

export class TaskManagerLinux {
	private cpuCount = 0;
	private jiffiesTotalDelta = 0;
	private jiffiesUser = 0;
	private jiffiesSystem = 0;
	private jiffiesTotal = 0;
	private hashCpuUser = new Map<number, number>();
	private hashCpuSystem = new Map<number, number>();

	private readonly fs: ProcFs;

	constructor(fs: ProcFs) {
		this.fs = fs;
	}

	async getMemoryUsage(): Promise<MemoryUsage | undefined> {
		let text: string;
		try {
			text = decoder.decode(await this.fs.readFile('/proc/meminfo'));
		} catch {
			return undefined;
		}
		const values = new Map<string, number>();
		for (const line of text.split('\n')) {
			const match = /^(MemTotal|MemFree|MemAvailable|Cached|Buffers|SwapTotal|SwapFree):\s+(\d+)\s+kB/.exec(line);
			if (match && !values.get(match[1])) values.set(match[1], Number(match[2]) * 1024);
		}
		const memoryTotal = values.get('MemTotal') ?? 0;
		const memoryFree = values.get('MemFree') ?? 0;
		const memoryCache = values.get('Cached') ?? 0;
		const memoryBuffers = values.get('Buffers') ?? 0;
		const memoryAvailable = values.get('MemAvailable') || memoryFree + memoryCache + memoryBuffers;
		return {
			memoryTotal, memoryAvailable, memoryFree, memoryCache, memoryBuffers,
			swapTotal: values.get('SwapTotal') ?? 0,
			swapFree: values.get('SwapFree') ?? 0,
		};
	}

	async getCpuUsage(): Promise<CpuUsage | undefined> {
		let lines: string[];
		try {
			lines = decoder.decode(await this.fs.readFile('/proc/stat')).split('\n');
		} catch {
			return undefined;
		}
		const match = /^cpu\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)/.exec(lines[0]);
		if (!match) return undefined;
		const [, user, userNice, system, idle] = match.map(Number);
		if (this.cpuCount === 0) {
			for (const line of lines.slice(1)) {
				if (!/^cpu\d+\s/.test(line)) break;
				this.cpuCount++;
			}
			if (this.cpuCount === 0) this.cpuCount = 1;
		}
		const jiffiesUserOld = this.jiffiesUser;
		const jiffiesSystemOld = this.jiffiesSystem;
		const jiffiesTotalOld = this.jiffiesTotal;
		this.jiffiesUser = user + userNice;
		this.jiffiesSystem = system;
		this.jiffiesTotal = this.jiffiesUser + this.jiffiesSystem + idle;
		let cpuUser = 0;
		let cpuSystem = 0;
		if (this.jiffiesTotal > jiffiesTotalOld) {
			this.jiffiesTotalDelta = this.jiffiesTotal - jiffiesTotalOld;
			cpuUser = floatPercent(this.jiffiesUser - jiffiesUserOld, this.jiffiesTotalDelta);
			cpuSystem = floatPercent(this.jiffiesSystem - jiffiesSystemOld, this.jiffiesTotalDelta);
		}
		return { cpuCount: this.cpuCount, cpuUser, cpuSystem };
	}

	dispose():void{this.hashCpuUser.clear();this.hashCpuSystem.clear();}

	private applyTaskCmdline(task: Task, rawBytes: Uint8Array): void {
		const bytes = rawBytes.subarray(0, 1023);
		const raw = Uint8Array.from(bytes, b => b === 0 ? 32 : b);
		const length = raw.at(-1) === 32 ? raw.length - 1 : raw.length;
		const cmd = raw.subarray(0, length);
		task.cmdline = decoder.decode(cmd);
		// Only retain a byte copy for invalid UTF-8 (including an
		// incomplete final sequence). Valid commands use the string.
		try { new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(cmd); }
		catch { task.cmdlineBytes = Array.from(cmd); }
		if (bytes.length === 0) task.cmdline = `[${task.name}]`;
	}

	private getCpuPercent(pid: number, jiffiesUser: number, jiffiesSystem: number): [number, number] {
		const jiffiesUserOld = this.hashCpuUser.get(pid) ?? 0;
		const jiffiesSystemOld = this.hashCpuSystem.get(pid) ?? 0;
		this.hashCpuUser.set(pid, jiffiesUser);
		this.hashCpuSystem.set(pid, jiffiesSystem);
		if (jiffiesUser < jiffiesUserOld || jiffiesSystem < jiffiesSystemOld) return [0, 0];
		if (this.cpuCount > 0 && this.jiffiesTotalDelta > 0) {
			return [
				floatPercent(jiffiesUser - jiffiesUserOld, this.jiffiesTotalDelta),
				floatPercent(jiffiesSystem - jiffiesSystemOld, this.jiffiesTotalDelta),
			];
		}
		return [0, 0];
	}

	private async getTaskDetails(pid: number): Promise<Task | undefined> {
		try {
			const [statBytes, statusBytes, cmdlineBytes] = await Promise.all([
				this.fs.readFile(`/proc/${pid}/stat`),
				this.fs.readFile(`/proc/${pid}/status`),
				this.fs.readFile(`/proc/${pid}/cmdline`),
			]);
			const buffer = decoder.decode(statBytes);
			const p1 = buffer.indexOf('(');
			const p2 = buffer.lastIndexOf(')');
			if (p1 < 0 || p2 <= p1 || Number(buffer.slice(0, p1).trim()) !== pid) return undefined;
			const fields = buffer.slice(p2 + 1).trim().split(/\s+/);
			if (fields.length < 22) return undefined;
			// fields[0] is stat field 3 (state), since comm may contain spaces and parentheses.
			const [ppid, jiffiesUser, jiffiesSystem, prio, vsz, pages] = [1, 11, 12, 16, 20, 21].map(i => Number(fields[i]));
			if (![ppid, jiffiesUser, jiffiesSystem, prio, vsz, pages].every(Number.isFinite)) return undefined;
			const [cpuUser, cpuSystem] = this.getCpuPercent(pid, jiffiesUser, jiffiesSystem);
			const task: Task = {
				pid, ppid, name: buffer.slice(p1 + 1, p2), runtime: null, cmdline: '', state: fields[0],
				uid: 0, cpuUser, cpuSystem, vsz, rss: pages * guestPageSize, prio,
				groupCpuUser: 0, groupCpuSystem: 0, groupVsz: 0, groupRss: 0,
			};
			const status = decoder.decode(statusBytes);
			const uids = /^Uid:\s+(\d+)\s+(\d+)/m.exec(status);
			if (uids) task.uid = Number(uids[2]);
			task.runtime = readProcessRuntime(status);
			this.applyTaskCmdline(task, cmdlineBytes);
			return task;
		} catch {
			// proc entries can disappear between readdir and the individual reads.
			return undefined;
		}
	}

	async getTaskList(): Promise<Task[] | undefined> {
		let names: string[];
		try {
			names = await this.fs.readDir('/proc');
		} catch {
			return undefined;
		}
		const pids: number[] = [];
		for (const name of names) {
			if (!/^\d+$/.test(name)) continue;
			const pid = Number(name);
			if (pid > 0) pids.push(pid);
		}
		const resolved = await Promise.all(pids.map(pid => this.getTaskDetails(pid)));
		const tasks = resolved.filter((task): task is Task => task !== undefined);
		tasks.sort((a, b) => a.pid - b.pid);
		return tasks;
	}

	async pidIsSleeping(pid: number): Promise<boolean> {
		try {
			const status = decoder.decode(await this.fs.readFile(`/proc/${pid}/status`));
			return /^State:\s+T/m.test(status);
		} catch {
			return false;
		}
	}
}
