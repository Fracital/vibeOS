// xfce4-taskmanager 1.6.0, src/main.c (collect_data, init_timeout, refresh_rate_changed).
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// GApplication/GTK main loop and X11 status icon are replaced by shell lifecycle.
// The task manager's timer, proc I/O and xfconf remain entirely in the shell worker.

import type { ToolbarIconUrls } from './toolbar-icons.ts';
import type { WindowList } from '../../vgtk/platform/types';
import type { WorkerContext, WorkerProgram, ProgramMessage } from '../../vgtk/shell';
import { TaskManagerLinux } from './task-manager-linux.ts';
import { XtmTaskManager, getUidName, taskSignals, type TaskSignal, type SystemInfo, type TaskRow } from './task-manager.ts';
import { XtmSettings, channelName, type SettingKey, defaults, type Settings } from './settings.ts';
import { columnClicked, sortRows, visibleFunc, readColumnsPositions } from './process-tree-view.ts';
import { ProcessTreeModel, type ProcessNode } from './process-tree-model.ts';

import { helpUri } from './settings-ui.ts';
import { priorityItems, signalIntentAllowed } from './process-actions.ts';
const decoder = new TextDecoder();

export async function createWorker(context: WorkerContext & { pid?: number; search?: string }): Promise<WorkerProgram> {
	const { fs, xfconf, processes, icons } = context.services;
	// process-window.c:318-324: Broadway hides X11 Identify. Native picking is an explicit extension.
	const identifyEnabled = new URLSearchParams(context.search ?? "").get("taskmanager-identify") === "1";
	const backend = new TaskManagerLinux(fs);
	// Do not claim a functioning native task manager against an adapter that
	// exposes only the disk-backed guest filesystem. /proc is a kernel mount.
	const ownStatus = context.pid === undefined ? '/proc/self/status' : `/proc/${context.pid}/status`;
	const [procStatBytes, , passwdBytes, ownStatusResult] = await Promise.all([
		fs.readFile('/proc/stat'),
		fs.readDir('/proc'),
		fs.readFile('/etc/passwd').catch(() => undefined),
		fs.readFile(ownStatus).then(
			bytes => ({ ok: true as const, bytes }),
			error => ({ ok: false as const, error }),
		),
	]);
	const procStat = decoder.decode(procStatBytes);
	if (!/^cpu\s+\d+\s+\d+\s+\d+\s+\d+/m.test(procStat)) {
		throw new Error('Task Manager requires the session kernel /proc/stat');
	}
	// getpwuid_r fallback in upstream is "nobody".
	const passwd = passwdBytes ? decoder.decode(passwdBytes) : '';
	// The registered controller PID is authoritative, not the shell worker's
	// process identity. Only older adapters without a PID use /proc/self.
	let ownerUid = 1000;
	if (ownStatusResult.ok) {
		const status = decoder.decode(ownStatusResult.bytes);
		const match = /^Uid:\s+(\d+)/m.exec(status);
		if (match) ownerUid = Number(match[1]);
	} else if (context.pid !== undefined) {
		throw ownStatusResult.error;
	}
	const manager = new XtmTaskManager(backend, uid => getUidName(uid, passwd));
	let timer: ReturnType<typeof setTimeout> | undefined;
	let disposed = false;
	let collecting = false;
	let filter = '';
	let systemInfo: SystemInfo | undefined;
	let sampleSequence = 0;
	let ready = false;
	let currentRows: TaskRow[] = [];
	const processTree = new ProcessTreeModel();
	let settingsIconUrls: ToolbarIconUrls = [undefined, undefined];
	let identifyIconUrls: ToolbarIconUrls = [undefined, undefined];
	let filterClearIcons: ({ url: string; symbolic: boolean } | undefined)[] = [];
	let iconGeneration = 0;
	let pendingPick: AbortController | undefined;
	// The agreed service is process-scoped by the shared native adapter.
	// Older adapters cannot pick; do not guess a PID from window names.
	const windows = context.services.windows as (WindowList & { pickWindow?(signal?: AbortSignal): Promise<number> }) | undefined;
	let iconUnsubscribe: (() => void) | undefined;
	const loadIcon = async () => {
		try {
			const generation = ++iconGeneration;
			const [icon1, icon2, identify1, identify2, clear1, clear2] = await Promise.all([
				icons.lookup('preferences-system-symbolic', 16, 1, { symbolic: true }),
				icons.lookup('preferences-system-symbolic', 16, 2, { symbolic: true }),
				identifyEnabled ? icons.lookup('xc_crosshair-symbolic', 16, 1, { symbolic: true }) : undefined,
				identifyEnabled ? icons.lookup('xc_crosshair-symbolic', 16, 2, { symbolic: true }) : undefined,
				icons.lookup('edit-clear-symbolic', 16, 1, { symbolic: true }),
				icons.lookup('edit-clear-symbolic', 16, 2, { symbolic: true }),
			]);
			if (!disposed && generation === iconGeneration) {
				settingsIconUrls = [icon1?.url, icon2?.url];
				identifyIconUrls = [identify1?.url, identify2?.url];
				filterClearIcons = [clear1, clear2].map(clear => clear && ({ url: clear.url, symbolic: clear.symbolic }));
				if (ready) publish();
			}
		} catch (error) {
			reportError(error);
		}
	};

	const reportError = (error: unknown): void => {
		if (!disposed) context.send('error', String(error));
	};

	const publish = (): void => {
		if (disposed) return;
		const snapshot = settings.snapshot();
		currentRows = sortRows(manager.getRows().filter(row =>
			visibleFunc(row, filter, snapshot['show-all-processes'], ownerUid)), snapshot);
		processTree.sync(currentRows);
		context.send('snapshot', {
			settings: { ...snapshot },
			ownerUid,
			info: systemInfo ? { ...systemInfo } : null,
			sampleSequence, settingsIconUrls, identifyEnabled, identifyIconUrls, filterClearIcons,
			rows: currentRows.map(row => ({ ...row })),
			// Stable IDs describe hierarchy without duplicating entire process rows.
			tree: snapshot['process-tree'] ? processTree.roots.map(serializeNode) : null,
		});
	};

	const schedule = (): void => {
		if (timer !== undefined) clearTimeout(timer);
		timer = undefined;
		if (!disposed && !collecting) {
			timer = setTimeout(() => { void collectData(); }, Math.max(1, settings.getProperty('refresh-rate')));
		}
	};

	const collectData = async (): Promise<void> => {
		if (disposed || collecting) return;
		collecting = true;
		try {
			// upstream collects totals before the new task list.
			systemInfo = await manager.getSystemInfo();
			await manager.updateModel();
			sampleSequence++;
			publish();
		} catch (error) {
			reportError(error);
		} finally {
			collecting = false;
			schedule();
		}
	};

	const settings = new XtmSettings(xfconf.channel(channelName), key => {
		manager.settingChanged(settings.getProperty('more-precision'), settings.getProperty('full-command-line'));
		if (!ready || disposed) return;
		if (key === 'refresh-rate') schedule();
		if(key==='more-precision'||key==='full-command-line')void collectData();
		else publish();
	});
	await Promise.all([settings.bindXfconf(), loadIcon()]);
	if (readColumnsPositions(settings.getProperty('columns-positions')) === null) {
		await settings.setProperty('columns-positions', null);
	}
	ready = true;
	iconUnsubscribe = icons.subscribe(() => { void loadIcon(); });
	manager.settingChanged(settings.getProperty('more-precision'), settings.getProperty('full-command-line'));
	await collectData();

	// Keep the worker message queue responsive while the WM awaits a click.
	async function identifyWindow(): Promise<void> {
		if (disposed || pendingPick) return;
		const controller = new AbortController();
		pendingPick = controller;
		try {
			const pid = windows?.pickWindow ? await windows.pickWindow(controller.signal) : -52;
			if (disposed || controller.signal.aborted) return;
			context.send('pick-result', pid);
		} catch (error) {
			if (!disposed && !controller.signal.aborted) {
				context.send('pick-error', String(error));
			}
		} finally {
			if (pendingPick === controller) pendingPick = undefined;
		}
	}

	return {
		async receive(message: ProgramMessage): Promise<void> {
			if (disposed) return;
			const payload = message.payload;
			try {
				if (message.type === 'filter' && typeof payload === 'string') {
					filter = payload;
					publish();
				} else if (message.type === 'sort' && typeof payload === 'number' &&
					Number.isInteger(payload) && payload >= 0 && payload < 12) {
					const { columnId, sortType } = columnClicked(payload, settings.snapshot());
					await settings.setProperty('sort-column-id', columnId);
					await settings.setProperty('sort-type', sortType);
				} else if (message.type === 'setting' && isRecord(payload) && typeof payload.key === 'string' &&
					Object.hasOwn(defaults, payload.key)) {
					const key = payload.key as SettingKey;
					await settings.setProperty(key, payload.value as Settings[typeof key]);
				} else if ((message.type === 'signal' || message.type === 'priority') && isRecord(payload)) {
					const row = currentRows.find(r => r.id === payload.id && r.cpuStr !== '-');
					if (!row) return;
					if (message.type === 'signal' && typeof payload.signal === 'string' && Object.hasOwn(taskSignals, payload.signal)) {
						const signal = payload.signal as TaskSignal;
						if (!signalIntentAllowed(signal,settings.getProperty('prompt-terminate-task'),payload.confirmed)) return;
						try {
							await processes.signal(row.pid, taskSignals[signal]);
							if (!disposed) {
								context.send('signal-result', { id: row.id, signal, fromMenu: payload.fromMenu === true });
								void collectData();
							}
						}
						catch (error) {
							if (!disposed) context.send('operation-error', { kind: 'signal', pid: row.pid, error: String(error), id: row.id, signal, fromMenu: payload.fromMenu === true });
						}
					} else if (message.type === 'priority' && typeof payload.priority === 'number') {
						const nice = Number.isInteger(payload.priority) ? priorityItems[payload.priority]?.nice : undefined;
						if (nice !== undefined) {
							try {
								await processes.setPriority(row.pid, nice);
								if (!disposed) void collectData();
							}
							catch (error) {
								if (!disposed) context.send('operation-error', { kind: 'priority', pid: row.pid, error: String(error) });
							}
						}
					}
				} else if (message.type === 'menu-state' && isRecord(payload) && typeof payload.request === 'number') {
					const row=currentRows.find(r=>r.id===payload.id && r.cpuStr!=='-');
					if(row){const stopped=await backend.pidIsSleeping(row.pid);if(!disposed&&currentRows.some(r=>r.id===row.id&&r.cpuStr!=='-'))context.send('menu-state',{id:row.id,request:payload.request,stopped});}
				} else if (message.type === 'identify-window') {
					if (identifyEnabled) void identifyWindow();
				} else if (message.type === 'help') {
					await context.services.launcher.openUri(helpUri);
				} else if (message.type === 'refresh') {
					await collectData();
				}
			} catch (error) {
				reportError(error);
			}
		},
		dispose(): void {
			disposed = true;
			pendingPick?.abort();
			if (timer !== undefined) clearTimeout(timer);
			settings.dispose();
			processTree.dispose();
			manager.dispose();
			iconUnsubscribe?.();
		},
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

type WireNode = { id: number; children: WireNode[] };
function serializeNode(node: ProcessNode): WireNode {
	return { id: node.row.id, children: node.children.map(serializeNode) };
}
