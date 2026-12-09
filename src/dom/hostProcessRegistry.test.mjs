import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
	registerHostProcess,
	unregisterHostProcess,
	listHostProcesses,
	getHostProcessRssBytes,
	getHostProcessCpuTotals,
	signalHostProcess,
	resetHostProcessRegistryForTests,
} from './hostProcessRegistry.ts';
import { ProcFs } from '../../wasm/xfce/session-wasm/www/kernel-proc.mjs';
import { TaskManagerLinux } from '../xfce/taskmanager/task-manager-linux.ts';

test('host VM processes appear in /proc and TaskManagerLinux with live RSS, CPU and kill signals', async () => {
	resetHostProcessRegistryForTests();
	const encoder = new TextEncoder();

	let v86Paused = false;
	let v86Killed = false;
	let v86UserUs = 500_000;
	let v86SysUs = 80_000;
	const v86FullBytes = (128 + 8 + 16) * 1024 * 1024;
	const v86PausedBytes = Math.round((128 * 0.85 + 8 + 8) * 1024 * 1024);

	const v86Pid = registerHostProcess({
		comm: 'v86',
		cmdline: ['v86', '--vm', 'Windows 98', '--ram', '128M', '--vram', '8M'],
		execPath: '/usr/bin/v86',
		runtime: 'wasm',
		getTelemetry: () => ({
			state: v86Paused ? 'T' : 'R',
			rssBytes: v86Paused ? v86PausedBytes : v86FullBytes,
			vsizeBytes: v86FullBytes,
			userMicros: v86UserUs,
			systemMicros: v86SysUs,
			threadCount: 1,
		}),
		onSignal: (sig) => {
			if (sig === 'SIGTERM' || sig === 'SIGKILL') {
				v86Killed = true;
				unregisterHostProcess(v86Pid);
				return true;
			}
			if (sig === 'SIGSTOP') {
				v86Paused = true;
				return true;
			}
			if (sig === 'SIGCONT') {
				v86Paused = false;
				return true;
			}
			return true;
		},
	});

	let dosUserUs = 300_000;
	let dosSysUs = 50_000;
	const dosBytes = (32 + 24) * 1024 * 1024;
	const dosPid = registerHostProcess({
		comm: 'doswasmx',
		cmdline: ['doswasmx', '--vm', 'Windows 3.1', '--ram', '32M'],
		execPath: '/usr/bin/doswasmx',
		runtime: 'wasm',
		getTelemetry: () => ({
			state: 'R',
			rssBytes: dosBytes,
			vsizeBytes: dosBytes,
			userMicros: dosUserUs,
			systemMicros: dosSysUs,
			threadCount: 1,
		}),
		onSignal: (sig) => {
			if (sig === 'SIGTERM' || sig === 'SIGKILL') {
				unregisterHostProcess(dosPid);
				return true;
			}
			return true;
		},
	});

	assert.equal(getHostProcessRssBytes(), v86FullBytes + dosBytes);

	const kernel = { procs: new Map(), nextPid: 102 };
	const procFs = new ProcFs(kernel, {
		bootTime: Date.now() - 10_000,
		uname: { sysname: 'vibeOS', nodename: 'vibeos', release: '1', version: '1', machine: 'wasm32' },
		pageProcesses: [{ pid: 1, name: 'desktop' }],
		hostProcesses: () =>
			listHostProcesses().map((p) => ({
				pid: p.pid,
				ppid: p.ppid,
				pgid: p.pgid,
				argv: [...p.cmdline],
				execPath: p.execPath,
				startTime: p.startTime,
				runtime: p.runtime,
				state: p.state,
				nice: p.nice,
				threadCount: p.threadCount,
				userMicros: p.userMicros,
				systemMicros: p.systemMicros,
				rssBytes: p.rssBytes,
				vsizeBytes: p.vsizeBytes,
			})),
	});

	const backend = new TaskManagerLinux({
		async readDir(path) {
			assert.equal(path, '/proc');
			return ['self', ...[...procFs.processes().keys()].map(String)];
		},
		async readFile(path) {
			if (path === '/proc/stat') return encoder.encode(procFs.statText());
			if (path === '/proc/meminfo') return encoder.encode(procFs.meminfoText());
			const [, pid, entry] = /^\/proc\/(\d+)\/(\w+)$/.exec(path);
			const info = procFs.processes().get(Number(pid));
			if (!info) throw Error('ENOENT');
			return encoder.encode(procFs.pidEntryText(info, entry, 0));
		},
	});

	// Initial sample
	const cpu1 = await backend.getCpuUsage();
	assert.ok(cpu1 && cpu1.cpuUser > 0);
	const tasks1 = await backend.getTaskList();
	const v86Task1 = tasks1.find((t) => t.pid === v86Pid);
	const dosTask1 = tasks1.find((t) => t.pid === dosPid);
	assert.ok(v86Task1);
	assert.ok(dosTask1);
	assert.equal(v86Task1.name, 'v86');
	assert.equal(v86Task1.cmdline, 'v86 --vm Windows 98 --ram 128M --vram 8M');
	assert.equal(v86Task1.runtime, 'wasm');
	assert.equal(v86Task1.state, 'R');
	assert.equal(v86Task1.rss, Math.floor(v86FullBytes / 65536) * 65536);
	assert.equal(v86Task1.vsz, v86FullBytes);
	assert.equal(dosTask1.name, 'doswasmx');
	assert.equal(dosTask1.cmdline, 'doswasmx --vm Windows 3.1 --ram 32M');
	assert.equal(dosTask1.rss, Math.floor(dosBytes / 65536) * 65536);

	// Advance CPU while running, pause v86 via SIGSTOP, verify 0 CPU delta when paused
	v86UserUs += 400_000;
	v86SysUs += 60_000;
	dosUserUs += 250_000;
	dosSysUs += 40_000;
	await new Promise((r) => setTimeout(r, 30));
	const cpu2 = await backend.getCpuUsage();
	assert.ok(cpu2 && cpu2.cpuUser > 0);
	const tasks2 = await backend.getTaskList();
	const v86Task2 = tasks2.find((t) => t.pid === v86Pid);
	assert.ok(v86Task2.cpuUser > 0);
	assert.ok(v86Task2.cpuSystem > 0);

	// Pause v86
	assert.equal(signalHostProcess(v86Pid, 'SIGSTOP'), true);
	await new Promise((r) => setTimeout(r, 30));
	await backend.getCpuUsage();
	const tasksPaused = await backend.getTaskList();
	const v86PausedTask = tasksPaused.find((t) => t.pid === v86Pid);
	assert.equal(v86PausedTask.state, 'T');
	assert.equal(v86PausedTask.cpuUser, 0);
	assert.equal(v86PausedTask.cpuSystem, 0);
	assert.ok(v86PausedTask.rss < v86Task1.rss);

	// Kill v86 via SIGTERM and verify disappearance + monotonic retired CPU
	const cpuBeforeKill = getHostProcessCpuTotals().userMicros;
	assert.equal(signalHostProcess(v86Pid, 'SIGTERM'), true);
	assert.equal(v86Killed, true);
	assert.equal(getHostProcessRssBytes(), dosBytes);
	assert.ok(getHostProcessCpuTotals().userMicros >= cpuBeforeKill);

	const tasksAfterKill = await backend.getTaskList();
	assert.equal(tasksAfterKill.find((t) => t.pid === v86Pid), undefined);
	assert.ok(tasksAfterKill.find((t) => t.pid === dosPid));

	// Kill DosWasmX via SIGKILL
	assert.equal(signalHostProcess(dosPid, 'SIGKILL'), true);
	assert.equal(getHostProcessRssBytes(), 0);
	const tasksEmpty = await backend.getTaskList();
	assert.equal(tasksEmpty.find((t) => t.pid === dosPid), undefined);

	resetHostProcessRegistryForTests();
});
