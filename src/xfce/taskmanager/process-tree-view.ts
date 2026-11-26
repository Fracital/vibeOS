// xfce4-taskmanager 1.6.0, src/process-tree-view.c and process-tree-view.h.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// Copyright (c) 2010 Mike Massonnet.
// GPL-2.0-or-later; see COPYING.
// Non-UI column positions, column_clicked, visible_func and search logic.
// GTK tree view, context menus, tooltip, selection and dialog callbacks remain in the view port.
// HAVE_WNCK icon rendering is excluded as in the wasm build.

import type { Settings, SettingKey } from './settings.ts';
import type { ProcessRuntime } from './task-manager-linux.ts';
import type { TaskRow } from './task-manager.ts';

interface Column {
	title: string;
	property: SettingKey | null;
	value: keyof TaskRow;
	text: keyof TaskRow;
}
export const columns: readonly Column[] = [
	{ title: 'Task', property: null, value: 'command', text: 'command' },
	{ title: 'PID', property: 'column-pid', value: 'pid', text: 'pid' },
	{ title: 'PPID', property: 'column-ppid', value: 'ppid', text: 'ppid' },
	{ title: 'State', property: 'column-state', value: 'state', text: 'state' },
	{ title: 'VSZ', property: 'column-vsz', value: 'vsz', text: 'vszStr' },
	{ title: 'Group VSZ', property: 'column-group-vsz', value: 'groupVsz', text: 'groupVszStr' },
	{ title: 'RSS', property: 'column-rss', value: 'rss', text: 'rssStr' },
	{ title: 'Group RSS', property: 'column-group-rss', value: 'groupRss', text: 'groupRssStr' },
	{ title: 'UID', property: 'column-uid', value: 'uid', text: 'uidName' },
	{ title: 'CPU', property: 'column-cpu', value: 'cpu', text: 'cpuStr' },
	{ title: 'Group CPU', property: 'column-group-cpu', value: 'groupCpu', text: 'groupCpuStr' },
	{ title: 'Prio.', property: 'column-priority', value: 'prio', text: 'prio' },
];

export function readColumnsPositions(value: string | null): number[] | null {
	if (value === null) return columns.map((_, i) => i);
	const split = value.split(';');
	if (split.length !== columns.length + 1 || split.at(-1) !== '') return null;
	const positions = split.slice(0, -1).map(v => /^\d+$/.test(v) ? Number(v) : -1);
	if (positions.some(v => v < 0 || v >= columns.length) || new Set(positions).size !== columns.length) return null;
	return positions;
}

export function saveColumnsPositions(positions: readonly number[]): string {
	return positions.join(';') + ';';
}

export function columnClicked(columnId: number, settings: Settings): { columnId: number; sortType: number } {
	const sortType = columnId !== settings['sort-column-id'] ? 1 : (settings['sort-type'] === 0 ? 1 : 0);
	return { columnId, sortType };
}

const asciiDown = (value: string): string => value.replace(/[A-Z]/g, c => c.toLowerCase());

export function visibleFunc(row: TaskRow, cmdFilter: string, showAllProcesses: boolean, ownerUid: number): boolean {
	const matchFilter = asciiDown(row.command).includes(asciiDown(cmdFilter));
	const matchUid = showAllProcesses || row.uid === ownerUid;
	return matchFilter && matchUid;
}

export function sortRows(rows: readonly TaskRow[], settings: Settings): TaskRow[] {
	const column = columns[settings['sort-column-id']] ?? columns[0];
	const direction = settings['sort-type'] === 0 ? 1 : -1;
	return [...rows].sort((a, b) => {
		const av = a[column.value];
		const bv = b[column.value];
		return direction * (typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av).localeCompare(String(bv)));
	});
}

// treeview_key_pressed and xtm_process_window_key_pressed use the
// GTK default accelerator modifier mask (Shift, Ctrl, Alt, Super).
export type ProcessKeyAction = 'clear-filter' | 'focus-filter' | 'close' |
	'copy' | 'menu' | 'terminate' | 'kill';
export function processKeyAction(event: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>,
	filterFocused: boolean, showFilter: boolean, rowSelected: boolean): ProcessKeyAction | undefined {
	const key = event.key.toLowerCase();
	if (rowSelected) {
		if (key === 'contextmenu') return 'menu';
		if (key === 'delete') return event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey ? 'kill' : 'terminate';
		if (key === 'c' && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) return 'copy';
	}
	if (key === 'escape') return filterFocused && showFilter ? 'clear-filter' : 'close';
	if (event.ctrlKey && key === 'q') return 'close';
	if (event.ctrlKey && key === 'f') return 'focus-filter';
}

// The display renderer alone consumes this suffix. The plain command remains
// the model's filter/sort key; raw cmdline and PID remain action operands.
export function runtimeSuffix(runtime: ProcessRuntime | null | undefined): string {
	return runtime === 'js' ? ' (JS)' : runtime === 'wasm' ? ' (WASM)' : '';
}

export function displayCommand(row: Pick<TaskRow, 'command' | 'runtime'>): string {
	return row.command + runtimeSuffix(row.runtime);
}

// GTK search-equal callback: FALSE means match, ASCII case folding only.
export function searchEqual(row:Pick<TaskRow,'command'>,key:string):boolean{
    return !asciiDown(row.command).includes(asciiDown(key));
}
// GtkTreeModel foreach order, rather than insertion order of the cache.
export function findProcessPath(rows:ReadonlyMap<number,TaskRow>,paths:ReadonlyMap<string,number>,pid:number):number[]|undefined{
    if(pid<=0)return;
    const matches=[...paths].filter(([,id])=>{const row=rows.get(id);return row?.pid===pid&&row.cpuStr!=='-';});
    const parsed=matches.map(([path])=>path.split('.').map(Number));
    parsed.sort((a,b)=>{for(let i=0;i<Math.min(a.length,b.length);i++)if(a[i]!==b[i])return a[i]-b[i];return a.length-b.length;});
    return parsed[0];
}
