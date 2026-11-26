// xfce4-taskmanager 1.6.0, src/process-window.c and process-window.ui,
// with callbacks from process-tree-view.c and process-statusbar.c.
// Release SHA-256: 29bdc7840ab8b9025f6c0e456a83a31090d1c9fd9e26b359baa4a4010cfb0b90.
// GPL-2.0-or-later; see COPYING.
// The view owns widget state, selection, menus, confirmation and graph drawing.
// The window picker uses the process-owned kernel service; no X11 dependency.
// The host manages toplevel lifecycle, geometry and transient frames.

import { getGuestPageText } from '../../vgtk/theme/guestText';
import type { ViewContext, ViewProgram, ProgramMessage } from '../../vgtk/shell';
import { GtkBox, GtkToolbar, GtkToolItem, GtkToolButton, GtkAlignment, GtkButton, GtkSearchEntry, GtkPaned, GtkFrame, GtkDrawingArea,
	GtkLabel, GtkScrolledWindow, GtkTreeView, GtkTreeStore, GtkTreeViewColumn, GtkMenu,
	GtkMenuItem, GtkDialog, GtkImage, type TreeIter } from '../../vgtk/index';
import { XtmSettingsDialog } from './settings-dialog.ts';
import { defaults, type Settings, type SettingKey } from './settings.ts';
import { type SystemInfo, type TaskRow, type TaskSignal, legendColorStarting, legendColorChanging, legendColorTerminating } from './task-manager.ts';
import { columns, readColumnsPositions, saveColumnsPositions, processKeyAction, runtimeSuffix } from './process-tree-view.ts';
import { XtmProcessMonitor, widgetIsDarkMode } from './process-monitor.ts';
import { statusbarColors, statusbarLabels } from './process-statusbar.ts';
import { toolbarIconUrl, type ToolbarIconUrls } from './toolbar-icons.ts';

type WireNode = { id: number; children: WireNode[] };
interface Snapshot {
	settings: Settings;
	ownerUid: number;
	info: SystemInfo | null;
	sampleSequence: number;
	settingsIconUrls?: ToolbarIconUrls;
	identifyEnabled?: boolean;
	identifyIconUrls?: ToolbarIconUrls;
	filterClearIcons?: ({ url: string; symbolic: boolean } | undefined)[];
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
	const toolbar = new GtkToolbar({ orientation: 'horizontal', 'toolbar-style': 'both-horiz', 'icon-size': 'small-toolbar' });
	const settingsButton = new GtkToolButton({ 'tooltip-text': 'Settings' });
	const settingsIcon = new GtkImage({ 'icon-name': 'preferences-system-symbolic', 'pixel-size': 16 });
	settingsButton.setIconWidget(settingsIcon);
	toolbar.insert(settingsButton, 0);
	const identifyButton = new GtkToolButton({ 'tooltip-text': 'Identify an open window by clicking on it.' });
	const identifyIcon = new GtkImage({ 'icon-name': 'xc_crosshair-symbolic', 'pixel-size': 16 });
	identifyButton.setIconWidget(identifyIcon);
	toolbar.insert(identifyButton, 1);
	identifyButton.connect('clicked', () => {
		identifyButton.setSensitive(false);
		context.send('identify-window');
	});
	const filter = new GtkSearchEntry({ 'tooltip-text': 'Filter on process name' });
	// process-window.ui: GtkToolItem border_width=2, GtkAlignment xalign=1, xscale=.4.
	const filterSlot = new GtkAlignment({ xalign: 1, xscale: 0.4 });
	filterSlot.add(filter);
	const filterItem = new GtkToolItem({ expand: true, 'border-width': 2 });
	filterItem.add(filterSlot);
	toolbar.insert(filterItem, 2);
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
			const context = cr as CanvasRenderingContext2D;
			const text = getGuestPageText();
			// The standalone widget smoke has no guest runtime; never use
			// browser path rasterization as a substitute for Cairo.
			if (!text) return;
			const scale = context.canvas.width / Number(width);
			const rgba = monitor.draw((w, h, dpr) => text.createCairoSurface(w, h, dpr), Number(width), Number(height), scale);
			if (rgba) {
				context.putImageData(new ImageData(rgba, context.canvas.width, context.canvas.height), 0, 0);
				context.canvas.dataset.xtmRasterizer = 'cairo';
			}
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
	const tree = new GtkTreeView({ model: store, 'selection-mode': 'single', 'headers-visible': true, 'show-expanders': false, vexpand: true, hexpand: true });
	const viewColumns: GtkTreeViewColumn[] = columns.map((column, i) => {
		const widget = new GtkTreeViewColumn({
			id: String(i), title: column.title, textColumn: i, sortable: true, sortColumn: i,
			expand: i === 0, reorderable: true, visible: !column.property || settings[column.property],
			xalign: [0, 3, 8].includes(i) ? 0 : 1, headerAlignment: 0,
			foregroundColumn, backgroundColumn,
			'single-line-mode': true,
			...(i === 0 ? { suffixColumn, suffixXpad: 0, ellipsize: 'end' } : {}),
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
	// Broadway does not expose the X11 Identify button. Only the worker's explicit opt-in may show it.
	identifyButton.hide();
	rootWarning.hide();
	swapLabel.hide();
	context.root.append(content.element);
	// Map GTK's allocated size to the DOM containing block. Without a definite
	// height, the paned second child receives zero space (flex-basis: 0).
	Object.assign(content.element.style, { width: '100%', height: '100%', boxSizing: 'border-box', minHeight: '0', minWidth: '0' });
	Object.assign(paned.element.style, { flex: '1 1 0px', minHeight: '0', minWidth: '0' });
	Object.assign(graphRow.element.style, { flex: '1 1 0px', minHeight: '0', minWidth: '0' });
	for (const frame of [cpuFrame, memFrame]) {
		// GtkFrame with GTK_SHADOW_NONE has no fieldset border or UA padding.
		Object.assign(frame.element.style, { display: 'flex', padding: '0', margin: '0', border: '0', minWidth: '0', minHeight: '0' });
	}
	for (const graph of [cpuGraph, memGraph]) {
		Object.assign(graph.element.style, { flex: '1 1 0px', minWidth: '0', minHeight: '0' });
	}
	Object.assign(main.element.style, { minHeight: '0', minWidth: '0' });
	Object.assign(scroll.element.style, { flex: '1 1 0px', minHeight: '0', minWidth: '0' });
	for (const box of [status, cpuStatus, memStatus]) box.element.style.minWidth = '0';
	legend.element.style.alignSelf = 'flex-end';

	paned.connect('notify::position', () => {
		sendSetting('handle-position', paned.getProperty<number>('position'));
	});
	// GtkSearchEntry changed handler replaces the initial Glade edit-clear
	// icon with edit-clear-symbolic while typing, and removes it on clear.
	let initialFilterIcon = true;
	filter.connect('changed', () => {
		initialFilterIcon = false;
		const hasText = Boolean(filter.getText());
		filter.setIconFromIconName('secondary', hasText ? 'edit-clear-symbolic' : '');
		filter.setIconSensitive('secondary', hasText);
		filter.setIconActivatable('secondary', hasText);
		context.send('filter', filter.getText());
	});
	settingsButton.connect('clicked', () => {
		if (settingsDialog) { settingsDialog.dialog.present(); return; }
		settingsDialog = new XtmSettingsDialog(context.root, settings, sendSetting,
			() => context.send('help'), () => {
				const dialog = settingsDialog;
				settingsDialog = undefined;
				dialog?.dispose();
			}, context.mountTransient);
	});
	filter.setIconFromIconName('primary', 'edit-find-symbolic');
	filter.setIconActivatable('primary', false);
	filter.setIconSensitive('primary', false);
	filter.setIconFromIconName('secondary', 'edit-clear');
	filter.connect('icon-press', (_entry, position) => { if (position === 'secondary' && filter.getText()) { filter.setText(''); filter.grabFocus(); } });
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
		if (context.mountTransient) context.mountTransient(dialog);
		else context.root.append(dialog.element);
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
		const id = tree.element.contains(document.activeElement) ? selectedId() : undefined;
		const row = id === undefined ? undefined : rows.get(id);
		const action = processKeyAction(event, filter.element.contains(document.activeElement),
			settings['show-filter'], Boolean(row && row.cpuStr !== '-'));
		if (!action) return;
		event.preventDefault();
		switch (action) {
			case 'focus-filter':
				filter.grabFocus();
				sendSetting('show-filter', true);
				break;
			case 'clear-filter': filter.setText(''); break;
			case 'close': context.requestClose(); break;
			case 'copy': if (id !== undefined) copyCommandLine(id); break;
			case 'menu': {
				const bounds = tree.element.getBoundingClientRect();
				if (row) openContextMenu(row, { clientX: bounds.left + 5, clientY: bounds.top + 5 });
				break;
			}
			case 'terminate': case 'kill': if (row) sendSignal(row, action); break;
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
		tree.setProperty('show-expanders', snapshot.tree !== null);
		const nodes = snapshot.tree ?? snapshot.rows.map(row => ({ id: row.id, children: [] }));
		const structure = JSON.stringify([snapshot.tree !== null, nodes]);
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

	// Upstream xtm_process_tree_view_highlight_pid traverses the active
	// filtered model, selects the PID, sets cursor, then scrolls to it.
	function highlightPid(pid: number): void {
		for (const [id, cached] of iters) {
			const row = rows.get(id);
			if (row?.pid !== pid || row.cpuStr === '-') continue;
			tree.selectPath(cached.path);
			const cursorTree = tree as GtkTreeView & {
				setCursor?(path: number[], column?: GtkTreeViewColumn, startEditing?: boolean): void;
				scrollToCell?(path: number[], column?: GtkTreeViewColumn, useAlign?: boolean, rowAlign?: number, colAlign?: number): void;
			};
			cursorTree.setCursor?.(cached.path, undefined, false);
			cursorTree.scrollToCell?.(cached.path, undefined, true, 0.5, 0);
			break;
		}
	}

	return {
		receive(message: ProgramMessage): void {
			if (message.type === 'pick-result' || message.type === 'pick-error') {
				identifyButton.setSensitive(true);
				if (message.type === 'pick-error') {
					messageDialog('Window identification failed', String(message.payload));
				} else if (typeof message.payload === 'number') {
					const pid = message.payload;
					if (pid > 0) highlightPid(pid);
					else if (pid < 0 && pid !== -27) {
						const errors: Record<number, string> = {
							10: 'Device or resource busy', 52: 'Function not implemented', 71: 'No such process',
						};
						messageDialog('Window identification failed', errors[-pid] ?? 'Kernel error ' + (-pid));
					}
				}
				return;
			}
			if (message.type === 'operation-error') {
				const failure = message.payload as { kind: 'signal' | 'priority'; pid: number; error: string };
				console.warn('Task Manager:', failure.error);
				const action = failure.kind === 'signal' ? 'sending a signal' : 'setting a priority';
				messageDialog(failure.kind === 'signal' ? 'Error sending signal' : 'Error setting priority',
					`An error was encountered by ${action} to the PID ${failure.pid}. It is likely you don't have the required privileges.`);
				return;
			}
			if (message.type === 'error') {
				messageDialog('Task Manager error', String(message.payload));
				return;
			}
			if (message.type !== 'snapshot') return;
			const snapshot = message.payload as unknown as Snapshot;
			updating = true;
			try {
				settings = snapshot.settings;
				const settingsUrl = toolbarIconUrl(snapshot.settingsIconUrls, devicePixelRatio);
				if (settingsUrl) settingsIcon.setFromFile(settingsUrl);
				identifyButton.setProperty('visible', snapshot.identifyEnabled === true);
				const identifyUrl = toolbarIconUrl(snapshot.identifyIconUrls, devicePixelRatio);
				if (identifyUrl) identifyIcon.setFromFile(identifyUrl);
				if (initialFilterIcon && snapshot.filterClearIcons) {
					const clear = snapshot.filterClearIcons[devicePixelRatio >= 2 ? 1 : 0] ?? snapshot.filterClearIcons[0];
					if (clear) filter.setIconFromUrl('secondary', clear.url, clear.symbolic);
				}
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
