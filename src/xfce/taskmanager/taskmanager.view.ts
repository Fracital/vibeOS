// xfce4-taskmanager 1.6.0, src/process-window.c and process-window.ui,
// with callbacks from process-tree-view.c and process-statusbar.c.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// The view owns widget state, selection, menus, confirmation and graph drawing.
// X11 window picker and status icon are omitted as in the wasm build.
// Native toplevel lifecycle and geometry are pending the shared host split.

import type { ViewContext, ViewProgram, ProgramMessage } from '../../vgtk/shell';
import { GtkBox, GtkToolbar, GtkButton, GtkSearchEntry, GtkPaned, GtkFrame, GtkDrawingArea,
	GtkLabel, GtkScrolledWindow, GtkTreeView, GtkTreeStore, GtkTreeViewColumn, GtkMenu,
	GtkMenuItem, GtkDialog, GtkImage, type TreeIter } from '../../vgtk/index';
import { XtmSettingsDialog } from './settings-dialog.ts';
import { defaults, type Settings, type SettingKey } from './settings.ts';
import { type SystemInfo, type TaskRow, type TaskSignal, legendColorStarting, legendColorChanging, legendColorTerminating } from './task-manager.ts';
import { columns, readColumnsPositions, saveColumnsPositions, runtimeSuffix } from './process-tree-view.ts';
import { XtmProcessMonitor, widgetIsDarkMode } from './process-monitor.ts';
import { statusbarColors, statusbarLabels } from './process-statusbar.ts';

type WireNode = { id: number; children: WireNode[] };
interface Snapshot {
	settings: Settings;
	ownerUid: number;
	info: SystemInfo | null;
	sampleSequence: number;
	settingsIconUrl?: string;
	rows: TaskRow[];
	tree: WireNode[] | null;
}

function darkMode(element: HTMLElement): boolean {
	for (let node: HTMLElement | null = element; node; node = node.parentElement) {
		const color = getComputedStyle(node).backgroundColor;
		const match = /^rgba?\((\d+(?:\.\d+)?)[, ]+(\d+(?:\.\d+)?)[, ]+(\d+(?:\.\d+)?)(?:[, /]+(\d+(?:\.\d+)?))?\)$/.exec(color);
		if (match && (match[4] === undefined || Number(match[4]) > 0)) {
			return widgetIsDarkMode(Number(match[1]) / 255, Number(match[2]) / 255, Number(match[3]) / 255);
		}
	}
	return false;
}

const backgroundColumn = columns.length;
const foregroundColumn = columns.length + 1;
const suffixColumn = columns.length + 2;

function rowValues(row: TaskRow): unknown[] {
	return [...columns.map(column => String(row[column.text])), row.background, row.foreground, runtimeSuffix(row.runtime)];
}

export function createView(context: ViewContext): ViewProgram {
	let settings: Settings = { ...defaults };
	let rows = new Map<number, TaskRow>();
	let lastSequence = -1;
	let updating = false;
	let settingsDialog: XtmSettingsDialog | undefined;
	let popup: GtkMenu | undefined;
	const dialogs = new Set<GtkDialog>();
	const paths = new Map<string, number>();
	const iters = new Map<number, { iter: TreeIter; values: unknown[]; path: number[] }>();
	let lastStructure = '';
	let disposed = false;

	const sendSetting = (key: SettingKey, value: Settings[SettingKey]): void => {
		if (!updating && !disposed) context.send('setting', { key, value });
	};
	const content = new GtkBox({ orientation: 'vertical', vexpand: true, hexpand: true });
	content.addCssClass('xtm-process-window');
	const toolbar = new GtkToolbar({ orientation: 'horizontal', 'toolbar-style': 'icons' });
	const settingsButton = new GtkButton({ 'tooltip-text': 'Settings', relief: 'none' });
	const settingsIcon = new GtkImage({ 'icon-name': 'preferences-system-symbolic', 'pixel-size': 16 });
	settingsButton.add(settingsIcon);
	toolbar.insert(settingsButton, 0);
	const filter = new GtkSearchEntry({ 'tooltip-text': 'Filter on process name', halign: 'end', hexpand: true });
	toolbar.insert(filter, 1);
	content.packStart(toolbar, false, true, 0);

	const rootWarning = new GtkLabel({ label: 'You are using the root account, you may harm your system.', wrap: true, visible: false });
	content.packStart(rootWarning, false, true, 0);
	const paned = new GtkPaned({ orientation: 'vertical', position: 100, vexpand: true });
	const graphBox = new GtkBox({ orientation: 'vertical', vexpand: true });
	const graphRow = new GtkBox({ orientation: 'horizontal', spacing: 6, homogeneous: true, vexpand: true });
	const cpuMonitor = new XtmProcessMonitor();
	const memMonitor = new XtmProcessMonitor();
	memMonitor.setType(1);
	const cpuGraph = new GtkDrawingArea({ hexpand: true, vexpand: true });
	const memGraph = new GtkDrawingArea({ hexpand: true, vexpand: true });
	const cpuFrame = new GtkFrame({ 'shadow-type': 'none', hexpand: true, vexpand: true });
	const memFrame = new GtkFrame({ 'shadow-type': 'none', hexpand: true, vexpand: true });
	cpuFrame.add(cpuGraph);
	memFrame.add(memGraph);
	graphRow.packStart(cpuFrame, true, true, 0);
	graphRow.packStart(memFrame, true, true, 0);
	graphBox.packStart(graphRow, true, true, 0);

	for (const [graph, monitor] of [[cpuGraph, cpuMonitor], [memGraph, memMonitor]] as const) {
		graph.connect('draw', (_widget, cr, width, height) => {
			monitor.onNotifyThemeName(darkMode(content.element));
			monitor.draw(cr as CanvasRenderingContext2D, Number(width), Number(height));
		});
	}

	const status = new GtkBox({ orientation: 'horizontal', spacing: 16, homogeneous: true });
	const cpuStatus = new GtkBox({ orientation: 'horizontal', spacing: 16 });
	const memStatus = new GtkBox({ orientation: 'horizontal', spacing: 16 });
	const cpuLabel = new GtkLabel({ label: 'CPU: 0%' });
	const processesLabel = new GtkLabel({ label: 'Processes: 0' });
	const memoryLabel = new GtkLabel({ label: 'Memory: 0%', ellipsize: 'end' });
	const swapLabel = new GtkLabel({ label: 'Swap: 0%', ellipsize: 'end', visible: false });
	cpuStatus.packStart(cpuLabel, true, false, 0);
	cpuStatus.packStart(processesLabel, true, false, 0);
	memStatus.packStart(memoryLabel, true, false, 0);
	memStatus.packStart(swapLabel, true, false, 0);
	status.packStart(cpuStatus, true, true, 0);
	status.packStart(memStatus, true, true, 0);
	graphBox.packStart(status, false, false, 0);
	paned.pack1(graphBox, false, false);

	const main = new GtkBox({ orientation: 'vertical', spacing: 6, vexpand: true });
	const scroll = new GtkScrolledWindow({ vexpand: true, hexpand: true });
	const store = new GtkTreeStore(Array(columns.length + 3).fill('string'));
	const tree = new GtkTreeView({ model: store, 'selection-mode': 'single', 'headers-visible': true, vexpand: true, hexpand: true });
	const viewColumns: GtkTreeViewColumn[] = columns.map((column, i) => {
		const widget = new GtkTreeViewColumn({
			id: String(i), title: column.title, textColumn: i, sortable: true, sortColumn: i,
			expand: i === 0, reorderable: true, visible: !column.property || settings[column.property],
			xalign: [0, 3, 8].includes(i) ? 0 : 1,
			foregroundColumn, backgroundColumn,
			'single-line-mode': true,
			...(i === 0 ? { suffixColumn, ellipsize: 'end' } : {}),
		});
		widget.connect('clicked', () => { if (!updating) context.send('sort', i); });
		tree.appendColumn(widget);
		return widget;
	});
	tree.connect('columns-changed', () => {
		if (updating) return;
		const order = tree.getColumns();
		if (order.length !== columns.length) return;
		const positions = viewColumns.map(column => order.indexOf(column));
		if (positions.every(position => position >= 0)) sendSetting('columns-positions', saveColumnsPositions(positions));
	});
	scroll.add(tree);
	main.packStart(scroll, true, true, 0);

	const legend = new GtkBox({ orientation: 'horizontal', spacing: 18, halign: 'end', 'margin-end': 6, 'margin-bottom': 6 });
	for (const [label, color] of [
		['Starting task', legendColorStarting], ['Changing task', legendColorChanging], ['Terminating task', legendColorTerminating],
	]) {
		const item = new GtkBox({ orientation: 'horizontal', spacing: 4 });
		const dot = new GtkLabel({ label: '' });
		dot.setSizeRequest(16, 16);
		dot.element.style.borderRadius = '50%';
		dot.element.style.backgroundColor = color;
		item.packStart(dot, false, false, 0);
		item.packStart(new GtkLabel({ label, xalign: 0 }), false, false, 0);
		legend.packStart(item, false, false, 0);
	}
	main.packStart(legend, false, true, 0);
	paned.pack2(main, true, true);
	content.packStart(paned, true, true, 0);
	content.showAll();
	rootWarning.hide();
	swapLabel.hide();
	context.root.append(content.element);

	paned.connect('notify::position', () => {
		sendSetting('handle-position', paned.getProperty<number>('position'));
	});
	filter.connect('changed', () => context.send('filter', filter.getText()));
	settingsButton.connect('clicked', () => {
		if (settingsDialog) { settingsDialog.dialog.present(); return; }
		settingsDialog = new XtmSettingsDialog(context.root, settings, sendSetting,
			() => context.send('help'), () => {
				const dialog = settingsDialog;
				settingsDialog = undefined;
				dialog?.dispose();
			});
	});
	filter.setIconFromIconName('primary', 'edit-find-symbolic');
	filter.setIconFromIconName('secondary', 'edit-clear');
	filter.connect('icon-press', (_entry, position) => { if (position === 'secondary') filter.setText(''); });
	filter.grabFocus();

	const selectedId = (): number | undefined => {
		const path = tree.getSelectedPaths()[0];
		return path ? paths.get(path.join('.')) : undefined;
	};
	const messageDialog = (title: string, text: string, confirm?: () => void): void => {
		const dialog = new GtkDialog({ title: 'Task Manager', modal: true });
		dialogs.add(dialog);
		const box = dialog.getContentArea();
		box.packStart(new GtkLabel({ label: title, wrap: true }), false, true, 6);
		box.packStart(new GtkLabel({ label: text, wrap: true }), false, true, 6);
		dialog.addButton(confirm ? 'No' : 'Close', 0);
		if (confirm) dialog.addButton('Yes', 1);
		dialog.connect('response', (_widget, response) => {
			dialogs.delete(dialog);
			dialog.destroy();
			if (response === 1) confirm?.();
		});
		context.root.append(dialog.element);
		dialog.present();
	};
	const sendSignal = (row: TaskRow, signal: TaskSignal): void => {
		const needsPrompt = signal === 'kill' || (signal === 'terminate' && settings['prompt-terminate-task']);
		if (needsPrompt) {
			messageDialog(signal === 'kill' ? 'Kill task' : 'Terminate task',
				`Are you sure you want to send the ${signal} signal to the PID ${row.pid}?`,
				() => context.send('signal', { id: row.id, signal, confirmed: true }));
		} else context.send('signal', { id: row.id, signal });
	};
	const copyCommandLine = (id: number): void => {
		const row = rows.get(id);
		if (row && row.cpuStr !== '-') {
			void navigator.clipboard.writeText(row.cmdline).catch(error =>
				messageDialog('Error copying command line', String(error)));
		}
	};
	const openContextMenu = (row: TaskRow, event: { clientX: number; clientY: number }): void => {
		popup?.destroy();
		const menu = new GtkMenu();
		popup = menu;
		const appendItem = (target: GtkMenu, label: string, cb: () => void) => {
			const item = new GtkMenuItem({ label, visible: true });
			item.connect('activate', cb);
			target.append(item);
			return item;
		};
		const stopped = row.state === 'T';
		appendItem(menu, stopped ? 'Continue' : 'Stop', () => sendSignal(row, stopped ? 'continue' : 'stop'));
		appendItem(menu, 'Terminate', () => sendSignal(row, 'terminate'));
		appendItem(menu, 'Kill', () => sendSignal(row, 'kill'));
		const priority = new GtkMenu();
		['Very low', 'Low', 'Normal', 'High', 'Very high'].forEach((label, i) => {
			appendItem(priority, label, () => context.send('priority', { id: row.id, priority: i }));
		});
		const item = new GtkMenuItem({ label: 'Priority', visible: true });
		item.setSubmenu(priority);
		menu.append(item);
		appendItem(menu, 'Copy command line', () => copyCommandLine(row.id));
		menu.popupAtPointer(event);
	};

	const onContextMenu = (event: MouseEvent): void => {
		const bounds = tree.element.getBoundingClientRect();
		const path = tree.getPathAtPos(event.clientX - bounds.left, event.clientY - bounds.top);
		const id = path ? paths.get(path.join('.')) : undefined;
		const row = id === undefined ? undefined : rows.get(id);
		if (!path || !row || row.cpuStr === '-') return;
		event.preventDefault();
		tree.selectPath(path);
		openContextMenu(row, event);
	};
	tree.element.addEventListener('contextmenu', onContextMenu);
	const onKey = (event: KeyboardEvent): void => {
		const key = event.key.toLowerCase();
		if (event.ctrlKey && key === 'f') {
			event.preventDefault();
			filter.grabFocus();
			sendSetting('show-filter', true);
		} else if (event.ctrlKey && key === 'c' && tree.element.contains(document.activeElement)) {
			const id = selectedId();
			if (id !== undefined) { event.preventDefault(); copyCommandLine(id); }
		} else if (event.key === 'Escape' && filter.element.contains(document.activeElement) && filter.getText()) {
			filter.setText('');
		} else if (event.key === 'Escape' || (event.ctrlKey && key === 'q')) {
			event.preventDefault(); context.requestClose();
		}
	};
	content.element.addEventListener('keydown', onKey);

	function updateColumns(): void {
		const positions = readColumnsPositions(settings['columns-positions']) ?? columns.map((_, i) => i);
		const ordered = [...viewColumns].sort((a, b) => positions[viewColumns.indexOf(a)] - positions[viewColumns.indexOf(b)]);
		for (let i = 0; i < ordered.length; i++) {
			if (tree.getColumns()[i] !== ordered[i]) tree.moveColumnAfter(ordered[i], ordered[i - 1]);
		}
		for (let i = 0; i < columns.length; i++) {
			const property = columns[i].property;
			viewColumns[i].setProperty('visible', !property || settings[property] === true);
			viewColumns[i].setProperty('sortOrder', i === settings['sort-column-id'] ?
				(settings['sort-type'] === 0 ? 'ascending' : 'descending') : undefined);
		}
	}

	function updateRows(snapshot: Snapshot): void {
		const previousSelection = selectedId();
		rows = new Map(snapshot.rows.map(row => [row.id, row]));
		const nodes = snapshot.tree ?? snapshot.rows.map(row => ({ id: row.id, children: [] }));
		const structure = JSON.stringify(nodes);
		if (structure !== lastStructure) {
			lastStructure = structure;
			store.clear();
			paths.clear();
			iters.clear();
			const append = (node: WireNode, path: number[], parent?: TreeIter): void => {
				const row = rows.get(node.id);
				if (!row) return;
				const values = rowValues(row);
				const iter = store.append(values, parent);
				paths.set(path.join('.'), row.id);
				iters.set(row.id, { iter, values, path });
				node.children.forEach((child, index) => append(child, [...path, index], iter));
			};
			nodes.forEach((node, index) => append(node, [index]));
			if (snapshot.tree) tree.expandAll();
			const selection = previousSelection === undefined ? undefined : iters.get(previousSelection);
			if (selection) tree.selectPath(selection.path);
		} else {
			for (const [id, cached] of iters) {
				const row = rows.get(id);
				if (!row) continue;
				const values = rowValues(row);
				values.forEach((value, index) => {
					if (value !== cached.values[index]) store.set(cached.iter, index, value);
				});
				cached.values = values;
			}
		}
	}

	return {
		receive(message: ProgramMessage): void {
			if (message.type === 'error') {
				messageDialog('Task Manager error', String(message.payload));
				return;
			}
			if (message.type !== 'snapshot') return;
			const snapshot = message.payload as unknown as Snapshot;
			updating = true;
			try {
				settings = snapshot.settings;
				if (snapshot.settingsIconUrl) settingsIcon.setFromFile(snapshot.settingsIconUrl);
				updateColumns();
				updateRows(snapshot);
				legend.setVisible(settings['show-legend']);
				rootWarning.setVisible(snapshot.ownerUid === 0);
				paned.setProperty('position', settings['handle-position']);
				settingsDialog?.update(settings);
				cpuMonitor.setStepSize(settings['refresh-rate'] / 1000);
				memMonitor.setStepSize(settings['refresh-rate'] / 1000);
				if (snapshot.info) {
					const labels = statusbarLabels(snapshot.info, settings['more-precision']);
					cpuLabel.setText(labels.cpu);
					processesLabel.setText(labels.processes);
					memoryLabel.setText(labels.memory);
					swapLabel.setText(labels.swap);
					swapLabel.setVisible(labels.showSwap);
					cpuGraph.setProperty('tooltip-text', labels.cpu);
					memGraph.setProperty('tooltip-text', labels.memory);
					memoryLabel.setProperty('tooltip-text', labels.memory);
					swapLabel.setProperty('tooltip-text', labels.swap);
					const colors = statusbarColors[darkMode(content.element) ? 'dark' : 'light'];
					cpuLabel.element.style.color = colors.cpu;
					memoryLabel.element.style.color = colors.memory;
					swapLabel.element.style.color = colors.swap;
					if (snapshot.sampleSequence !== lastSequence) {
						lastSequence = snapshot.sampleSequence;
						cpuMonitor.addPeak(snapshot.info.cpu / 100);
						memMonitor.addPeak(labels.memoryPercent / 100, labels.swapPercent / 100);
					}
					cpuGraph.queueDraw();
					memGraph.queueDraw();
				}
			} finally {
				updating = false;
			}
		},
		dispose(): void {
			disposed = true;
			tree.element.removeEventListener('contextmenu', onContextMenu);
			content.element.removeEventListener('keydown', onKey);
			popup?.destroy();
			settingsDialog?.dispose();
			for (const dialog of dialogs) dialog.destroy();
			dialogs.clear();
			content.destroy();
		},
	};
}
