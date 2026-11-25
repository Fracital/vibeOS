// xfce4-taskmanager 1.6.0, src/task-manager.c and task-manager.h.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// Copyright (c) 2010 Mike Massonnet, 2018 Rozhuk Ivan.
// GPL-2.0-or-later; see COPYING.
// Omitted: GObject registration/finalization and HAVE_WNCK/X11 branches.
// GTK list-store operations map to worker-owned rows; the view receives snapshots.

import { TaskManagerLinux, type Task, type MemoryUsage } from './task-manager-linux.ts';

const timestampDelta = 4;
export const legendColorNone = '#000000';
export const legendColorStarting = '#aed581';
export const legendColorChanging = '#fff176';
export const legendColorTerminating = '#e57373';

export interface TaskRow extends Task {
	id: number;
	command: string;
	uidName: string;
	cpu: number;
	cpuStr: string;
	groupCpu: number;
	groupCpuStr: string;
	vszStr: string;
	groupVszStr: string;
	rssStr: string;
	groupRssStr: string;
	background: string | null;
	foreground: string | null;
	timestamp: number;
}

export interface SystemInfo {
	numProcesses: number;
	cpu: number;
	memoryUsed: number;
	memoryTotal: number;
	swapUsed: number;
	swapTotal: number;
}

export function prettyCmdline(cmdline: string, comm: string, fullCmdline: boolean): string {
	// GLib drops control, mark, titlecase, wide and zero-width characters.
	// Unicode width tables are approximated by these ranges until a GLib table is available.
	let text = cmdline.trim().replace(/\uFFFD/g, ' ').replace(/[\p{C}\p{M}\p{Lt}\p{Z}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/gu, c => c === ' ' || c === '\t' ? c : '');
	if (!fullCmdline && text.length > 3 && (/^\//.test(text) || /^[A-Z]:\\/.test(text))) {
		const p = text.indexOf(comm);
		if (p !== -1) text = text.slice(p);
	}
	return text;
}

export function formatSize(bytes: number): string {
	const units = ['bytes', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return unit === 0 ? `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}` : `${value.toFixed(1)} ${units[unit]}`;
}

function taskListFindForPid(tasks: Task[], pid: number): number {
	let lo = 0;
	let hi = tasks.length - 1;
	while (lo <= hi) {
		const mid = (lo + hi) >>> 1;
		const compare = tasks[mid].pid - pid;
		if (compare === 0) return mid;
		if (compare < 0) lo = mid + 1;
		else hi = mid - 1;
	}
	return -1;
}

export class XtmTaskManager {
	private backend: TaskManagerLinux;
	private uidName: (uid: number) => string;
	private nextRowId = 0;
	private tasks: Task[] = [];
	private rows: TaskRow[] = [];
	private modelUpdateForced = false;
	private morePrecision = false;
	private fullCmdline = false;
	private memory: MemoryUsage = {
		memoryTotal: 0, memoryAvailable: 0, memoryFree: 0, memoryCache: 0,
		memoryBuffers: 0, swapTotal: 0, swapFree: 0,
	};
	private cpu = 0;

	constructor(backend: TaskManagerLinux, uidName: (uid: number) => string) {
		this.backend = backend;
		this.uidName = uidName;
	}

	settingChanged(morePrecision: boolean, fullCmdline: boolean): void {
		if (this.morePrecision === morePrecision && this.fullCmdline === fullCmdline) return;
		this.morePrecision = morePrecision;
		this.fullCmdline = fullCmdline;
		this.modelUpdateForced = true;
	}

	private modelAddTask(task: Task, timestamp: number): void {
		const row: TaskRow = {
			...task, id: ++this.nextRowId, command: '', uidName: this.uidName(task.uid),
			cpu: 0, cpuStr: '', groupCpu: 0, groupCpuStr: '',
			vszStr: '', groupVszStr: '', rssStr: '', groupRssStr: '',
			background: null, foreground: null, timestamp,
		};
		this.rows.push(row);
		this.modelUpdateTreeIter(row, timestamp, true, task);
	}

	private modelMarkTreeIterAsRemoved(row: TaskRow, timestamp: number): void {
		row.cpu = 0;
		row.cpuStr = '-';
		row.background = legendColorTerminating;
		row.foreground = legendColorNone;
		row.timestamp = timestamp;
	}

	private modelRemoveTreeIter(row: TaskRow): void {
		this.rows.splice(this.rows.indexOf(row), 1);
	}

	private modelUpdateTreeIter(row: TaskRow, timestamp: number, updateCmdLine: boolean, task: Task): void {
		const vszStr = formatSize(task.vsz);
		const rssStr = formatSize(task.rss);
		const groupVszStr = formatSize(task.groupVsz);
		const groupRssStr = formatSize(task.groupRss);
		const cpu = task.cpuUser + task.cpuSystem;
		const groupCpu = task.groupCpuUser + task.groupCpuSystem;
		const cpuStr = cpu.toFixed(this.morePrecision ? 2 : 0) + '%';
		const groupCpuStr = groupCpu.toFixed(this.morePrecision ? 2 : 0) + '%';
		let oldTimestamp = row.timestamp;
		let background = row.background;
		let foreground = row.foreground;

		if (updateCmdLine) row.command = prettyCmdline(task.cmdline, task.name, this.fullCmdline);
		if (task.state !== row.state && background === null) {
			background = legendColorChanging;
			foreground = legendColorNone;
			oldTimestamp = timestamp - timestampDelta + 3;
		}
		if (timestamp !== 0 && timestamp - oldTimestamp <= timestampDelta) {
			background ??= legendColorStarting;
			foreground ??= legendColorNone;
		} else {
			background = null;
			foreground = null;
		}
		Object.assign(row, task, {
			vszStr, rssStr, groupVszStr, groupRssStr, cpu, groupCpu, cpuStr,
			groupCpuStr, background, foreground, timestamp: oldTimestamp,
		});
	}

	async getSystemInfo(): Promise<SystemInfo> {
		const numProcesses = this.tasks.length;
		const memory = await this.backend.getMemoryUsage();
		if (memory) this.memory = memory;
		const cpu = await this.backend.getCpuUsage();
		if (cpu) this.cpu = cpu.cpuUser + cpu.cpuSystem;
		return {
			numProcesses, cpu: this.cpu,
			memoryUsed: this.memory.memoryTotal - this.memory.memoryAvailable,
			memoryTotal: this.memory.memoryTotal,
			swapUsed: this.memory.swapTotal - this.memory.swapFree,
			swapTotal: this.memory.swapTotal,
		};
	}

	getSwapUsage(): { swapFree: number; swapTotal: number } {
		return { swapFree: this.memory.swapFree, swapTotal: this.memory.swapTotal };
	}

	async getTaskList(): Promise<readonly Task[]> {
		await this.updateModel();
		return this.tasks;
	}

	private taskAggregateChildren(task: Task, taskList: Task[]): void {
		if (task.groupCpuSystem !== -1) return;
		task.groupCpuSystem = task.cpuSystem;
		task.groupCpuUser = task.cpuUser;
		task.groupVsz = task.vsz;
		task.groupRss = task.rss;
		for (const childTask of taskList) {
			if (childTask.ppid !== task.pid) continue;
			this.taskAggregateChildren(childTask, taskList);
			task.groupCpuSystem += childTask.groupCpuSystem;
			task.groupCpuUser += childTask.groupCpuUser;
			task.groupVsz += childTask.groupVsz;
			task.groupRss += childTask.groupRss;
		}
	}

	private aggregateChildren(taskList: Task[]): void {
		for (const task of taskList) {
			task.groupCpuSystem = -1;
			task.groupCpuUser = -1;
			task.groupVsz = -1;
			task.groupRss = -1;
		}
		for (const task of taskList) this.taskAggregateChildren(task, taskList);
	}

	async updateModel(now = Math.floor(Date.now() / 1000)): Promise<void> {
		const timestamp = this.tasks.length === 0 ? 0 : now;
		const array = await this.backend.getTaskList();
		// A failed readdir is not a process exit.
		if (!array) return;
		this.aggregateChildren(array);
		for (const row of [...this.rows]) {
			const pid = row.pid;
			const oldTimestamp = row.timestamp;
			if (row.cpuStr === '-') {
				if (timestamp - oldTimestamp > timestampDelta) this.modelRemoveTreeIter(row);
				continue;
			}
			const i = taskListFindForPid(this.tasks, pid);
			if (i === -1) continue;
			const task = this.tasks[i];
			const j = taskListFindForPid(array, pid);
			if (j === -1) {
				this.modelMarkTreeIterAsRemoved(row, timestamp);
				this.tasks.splice(i, 1);
				continue;
			}
			const taskNew = array[j];
			let needUpdate = false;
			let updateCmdLine = false;
			if (this.modelUpdateForced || JSON.stringify(task) !== JSON.stringify(taskNew)) {
				needUpdate = true;
				updateCmdLine = this.modelUpdateForced || task.cmdline !== taskNew.cmdline;
				Object.assign(task, taskNew);
			} else if (row.background !== null && timestamp - oldTimestamp > timestampDelta) {
				needUpdate = true;
			}
			if (needUpdate) this.modelUpdateTreeIter(row, timestamp, updateCmdLine, task);
		}
		for (const task of array) {
			if (taskListFindForPid(this.tasks, task.pid) !== -1) continue;
			this.modelAddTask(task, timestamp);
			this.tasks.push(task);
			this.tasks.sort(taskPidCompareFn);
		}
		this.modelUpdateForced = false;
	}

	getRows(): TaskRow[] {
		return this.rows.map(row => ({ ...row }));
	}
}

export function getUidName(uid: number, passwd: string): string {
	for (const line of passwd.split('\n')) {
		const fields = line.split(':');
		if (fields.length >= 7 && Number(fields[2]) === uid) return fields[0];
	}
	return 'nobody';
}

export const taskSignals = { terminate: 15, stop: 19, continue: 18, kill: 9 } as const;
export type TaskSignal = keyof typeof taskSignals;

export function taskPidCompareFn(a: Task, b: Task): number {
	return a.pid - b.pid;
}
