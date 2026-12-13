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
	GtkMenuItem, GtkDialog, GtkMessageDialog, GtkImage } from '../../vgtk/index';
import { XtmSettingsDialog } from './settings-dialog.ts';
import { defaults, type Settings, type SettingKey } from './settings.ts';
import { type SystemInfo, type TaskRow, type TaskSignal, legendColorStarting, legendColorChanging, legendColorTerminating } from './task-manager.ts';
import { columns, readColumnsPositions, saveColumnsPositions, processKeyAction, runtimeSuffix, findProcessPath } from './process-tree-view.ts';
import { XtmProcessMonitor, widgetIsDarkMode } from './process-monitor.ts';
import { statusbarColors, statusbarLabels } from './process-statusbar.ts';
import { toolbarIconUrl, applyInitialClearIcon, type InitialClearIcon, type ToolbarIconUrls } from './toolbar-icons.ts';

import { ScrollStick } from './scroll-stick.ts';
import { TreeProjection, type WireNode } from './tree-projection.ts';
import { contextMenuItems, signalConfirmation, yesResponse, clearsSelection, operationFailure, liveCommandLine } from './process-actions.ts';
interface Snapshot {
	settings: Settings;
	ownerUid: number;
	info: SystemInfo | null;
	sampleSequence: number;
	settingsIconUrls?: ToolbarIconUrls;
	identifyEnabled?: boolean;
	identifyIconUrls?: ToolbarIconUrls;
	filterClearIcons?: (InitialClearIcon | undefined)[];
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
	let lastStepSize = -1;
	let lastSettingsUrl: string | undefined;
	let lastIdentifyUrl: string | undefined;
	let updating = false;
	let settingsDialog: XtmSettingsDialog | undefined;
	let popup: GtkMenu | undefined;
	let menuRequest = 0;
	let pendingMenu: { id:number; request:number; point:{clientX:number;clientY:number} } | undefined;
	const dialogs = new Set<GtkDialog>();
	let treeMode = false;
	let disposed = false;

	const sendSetting = (key: SettingKey, value: Settings[SettingKey]): void => {
		if (!updating && !disposed) context.send('setting', { key, value });
	};
	const content = new GtkBox({ orientation: 'vertical', vexpand: true, hexpand: true });
	content.addCssClass('xtm-process-window');
	const style = document.createElement('style');
	style.textContent = '.xtm-process-window > .g-toolbar { padding: 4px 6px; }'
		+ ' .xtm-process-window > .g-toolbar .g-entry > button { padding: 0 4px; min-width: 18px; min-height: 18px; }'
		+ ' .xtm-process-window > .g-toolbar .g-entry > button img { width: 16px; height: 16px; max-width: 16px; max-height: 16px; object-fit: contain; }';
	content.element.append(style);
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
			const w = Number(width), h = Number(height);
			const text = getGuestPageText();
			if (!text) {
				monitor.drawCanvas2d(context, w, h);
				context.canvas.dataset.xtmRasterizer = 'canvas2d';
				return;
			}
			const scale = context.canvas.width / w;
			const rgba = monitor.draw((sw, sh, dpr) => text.createCairoSurface(sw, sh, dpr), w, h, scale);
			if (rgba) {
				const imgW = context.canvas.width, imgH = Math.floor(rgba.length / (imgW * 4));
				if (imgW > 0 && imgH > 0) context.putImageData(new ImageData(rgba, imgW, imgH), 0, 0);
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
	const projection = new TreeProjection(store);
	const {paths,iters}=projection;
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
    const stick=new ScrollStick();
    const adjustment=scroll.getVadjustment();
    const adjustmentId=adjustment.connect('value-changed',()=>{
        const value=adjustment.getValue();
        const target=stick.adjustmentChanged(value);
        if(target!==value)adjustment.setValue(target);
    });
    const unstickWheel=(event:WheelEvent)=>stick.input(event.deltaY);
    const unstickBar=()=>stick.input();
    scroll.element.addEventListener('wheel',unstickWheel,{capture:true});
    const bar=scroll.getVscrollbar();
    bar?.element.addEventListener('pointerdown',unstickBar,{capture:true});
    // getCursor and native scrollbar event forwarding are shared API gaps.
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
	Object.assign(graphRow.element.style, { flex: '1 1 0px', minHeight: '0', minWidth: '0', gridTemplateRows: 'minmax(0, 1fr)', overflow: 'hidden' });
	for (const frame of [cpuFrame, memFrame]) {
		// GtkFrame with GTK_SHADOW_NONE has no fieldset border or UA padding.
		Object.assign(frame.element.style, { position: 'relative', overflow: 'hidden', display: 'block', padding: '0', margin: '0', border: '0', minWidth: '0', minHeight: '0' });
	}
	for (const graph of [cpuGraph, memGraph]) {
		Object.assign(graph.element.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', minWidth: '0', minHeight: '0' });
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
	let appliedInitialClearIcon:InitialClearIcon|undefined;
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
	filter.setIconFromIconName('secondary', 'edit-clear-symbolic');
	filter.setIconActivatable('secondary', false);
	filter.setIconSensitive('secondary', false);
	filter.connect('icon-press', (_entry, position) => { if (position === 'secondary' && filter.getText()) { filter.setText(''); filter.grabFocus(); } });
	filter.grabFocus();

	const selectedId = (): number | undefined => {
		const path = tree.getSelectedPaths()[0];
		return path ? paths.get(path.join('.')) : undefined;
	};
	const messageDialog = (title: string, text: string, confirm?: () => void, onDismiss?:()=>void): void => {
		// Upstream gtk_message_dialog_new: question/yes-no or error/close.
		// Pointer-position and exact GtkMessageDialog requisitions are shared
		// toolkit/WM work, not application-specific pixel offsets.
		const dialog = new GtkMessageDialog({ title:'Task Manager', modal:true,
			'message-type':confirm?'question':'error', buttons:confirm?'yes-no':'close',
			text:title, 'secondary-text':text });
		dialogs.add(dialog);
		let closed=false;
		const response=(id:number)=>{
			if(closed)return;
			closed=true;dialogs.delete(dialog);dialog.destroy();
			if(id===yesResponse)confirm?.();
			onDismiss?.();
		};
		dialog.connect('response',(_widget,id)=>response(Number(id)));
		dialog.connect('delete-event',()=>{response(-4);return true;});
		if(context.mountTransient)context.mountTransient(dialog);
		else context.root.append(dialog.element);
		dialog.present();
	};
	const sendSignal = (row: TaskRow, signal: TaskSignal, fromMenu=false): void => {
		const prompt=signalConfirmation(row.pid,signal,settings['prompt-terminate-task']);
		const send=(confirmed=false)=>context.send('signal',{id:row.id,signal,fromMenu,confirmed});
		if(prompt)messageDialog(prompt.title,prompt.text,()=>send(true));
		else send();
	};
	const copyCommandLine = (id: number): void => {
		const text=liveCommandLine(rows,id);
		if(text===undefined)return;
		if(!context.clipboard){messageDialog('Error copying command line','Session clipboard is unavailable');return;}
		void context.clipboard.writeText('clipboard',text).catch(error=>
			messageDialog('Error copying command line',String(error)));
	};
	const openContextMenu = (row: TaskRow, event: { clientX: number; clientY: number }, stopped:boolean): void => {
		popup?.destroy();
		const menu = new GtkMenu();popup=menu;
		const appendItem = (target:GtkMenu,label:string,cb:()=>void,accelerator='')=>{
			const item=new GtkMenuItem({label,visible:true,accelerator});
			item.connect('activate',cb);target.append(item);return item;
		};
		for(const entry of contextMenuItems(stopped)){
			if(entry.kind==='signal')appendItem(menu,entry.label,()=>sendSignal(row,entry.signal,true));
			else if(entry.kind==='copy')appendItem(menu,entry.label,()=>copyCommandLine(row.id),entry.accelerator);
			else{
				const submenu=new GtkMenu();
				entry.children.forEach((item,i)=>appendItem(submenu,item.label,()=>context.send('priority',{id:row.id,priority:i})));
				const item=new GtkMenuItem({label:entry.label,visible:true});
				item.setSubmenu(submenu);menu.append(item);
			}
		}
		menu.popupAtPointer(event,tree);
	};
	const requestContextMenu=(row:TaskRow,point:{clientX:number;clientY:number})=>{
		popup?.destroy();popup=undefined;
		pendingMenu={id:row.id,point,request:++menuRequest};
		context.send('menu-state',{id:row.id,request:menuRequest});
	};
	const onContextMenu = (event: MouseEvent): void => {
		const bounds = tree.element.getBoundingClientRect();
		const path = tree.getPathAtPos(event.clientX - bounds.left, event.clientY - bounds.top);
		const id = path ? paths.get(path.join('.')) : undefined;
		const row = id === undefined ? undefined : rows.get(id);
		if (!path || !row || row.cpuStr === '-') return;
		event.preventDefault();
		tree.selectPath(path);
		requestContextMenu(row, {clientX:event.clientX,clientY:event.clientY});
	};
	tree.element.addEventListener('contextmenu', onContextMenu);
	const onKey = (event: KeyboardEvent): void => {
		if(settingsDialog||dialogs.size)return;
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
				const bounds = (tree.element.querySelector('tbody')??tree.element).getBoundingClientRect();
				if (row) requestContextMenu(row, { clientX: bounds.left + 5, clientY: bounds.top + 5 });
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
		const changed = projection.sync(nodes,id=>rowValues(rows.get(id)!));
		// Shared GtkTreeView exposes expandAll but not yet expandRow. Retain
		// collapse state on value changes and sorting; on a newly gained
		// child expand the tree until the shared row-specific API lands.
		if (snapshot.tree && (!treeMode || changed.parentsGainingChildren.length)) tree.expandAll();
		treeMode = snapshot.tree !== null;
		const selection = previousSelection === undefined ? undefined : iters.get(previousSelection);
		if (selection) tree.selectPath(selection.path);
	}

	// Upstream xtm_process_tree_view_highlight_pid traverses the active
	// filtered model, selects the PID, sets cursor, then scrolls to it.
	function highlightPid(pid: number): void {
        const path=findProcessPath(rows,paths,pid);
        if(path){
            stick.input();
            tree.selectPath(path);
            tree.setCursor(path,undefined,false);
            tree.scrollToCell(path,undefined,true,0.5,0);
        }
	}

	return {
		receive(message: ProgramMessage): void {
			if(message.type==='menu-state'){
				const result=message.payload as {id:number;request:number;stopped:boolean};
				if(pendingMenu?.request===result.request&&pendingMenu.id===result.id){const row=rows.get(result.id),point=pendingMenu.point;pendingMenu=undefined;if(row&&row.cpuStr!=='-')openContextMenu(row,point,result.stopped);}
				return;
			}
			if(message.type==='signal-result'){const result=message.payload as {signal:TaskSignal;fromMenu:boolean};if(clearsSelection(result.signal,result.fromMenu))tree.unselectAll();return;}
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
				const failure=message.payload as {kind:'signal'|'priority';pid:number;error:string;signal?:TaskSignal;fromMenu?:boolean};
				console.warn('Task Manager:',failure.error);
				const text=operationFailure(failure.kind,failure.pid);
				messageDialog(text.title,text.text,undefined,()=>{if(failure.signal&&clearsSelection(failure.signal,failure.fromMenu===true))tree.unselectAll();});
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
				if (settingsUrl && settingsUrl !== lastSettingsUrl) {
					lastSettingsUrl = settingsUrl;
					settingsIcon.setFromFile(settingsUrl);
				}
				identifyButton.setProperty('visible', snapshot.identifyEnabled === true);
				const identifyUrl = toolbarIconUrl(snapshot.identifyIconUrls, devicePixelRatio);
				if (identifyUrl && identifyUrl !== lastIdentifyUrl) {
					lastIdentifyUrl = identifyUrl;
					identifyIcon.setFromFile(identifyUrl);
				}
				if (initialFilterIcon) {
					appliedInitialClearIcon=applyInitialClearIcon(appliedInitialClearIcon,snapshot.filterClearIcons,devicePixelRatio,
						(url,symbolic)=>filter.setIconFromUrl('secondary',url,symbolic));
				}
				updateColumns();
				updateRows(snapshot);
				legend.setVisible(settings['show-legend']);
				rootWarning.setVisible(snapshot.ownerUid === 0);
				paned.setProperty('position', settings['handle-position']);
				settingsDialog?.update(settings);
				const stepSize = settings['refresh-rate'] / 1000;
				const stepChanged = stepSize !== lastStepSize;
				if (stepChanged) {
					lastStepSize = stepSize;
					cpuMonitor.setStepSize(stepSize);
					memMonitor.setStepSize(stepSize);
				}
				if (snapshot.info) {
					const labels = statusbarLabels(snapshot.info, settings['more-precision']);
					cpuLabel.setText(labels.cpu);
					processesLabel.setText(labels.processes);
					memoryLabel.setText(labels.memory);
					swapLabel.setText(labels.swap);
					swapLabel.setVisible(labels.showSwap);
					cpuGraph.setProperty('tooltip-text', labels.cpuTooltip);
					memGraph.setProperty('tooltip-text', labels.memory);
					memoryLabel.setProperty('tooltip-text', labels.memory);
					swapLabel.setProperty('tooltip-text', labels.swap);
					const colors = statusbarColors[darkMode(content.element) ? 'dark' : 'light'];
					cpuLabel.element.style.color = colors.cpu;
					memoryLabel.element.style.color = colors.memory;
					swapLabel.element.style.color = colors.swap;
					const newSample = snapshot.sampleSequence !== lastSequence;
					if (newSample) {
						lastSequence = snapshot.sampleSequence;
						cpuMonitor.addPeak(snapshot.info.cpu / 100);
						memMonitor.addPeak(labels.memoryPercent / 100, labels.swapPercent / 100);
					}
					if (newSample || stepChanged) {
						cpuGraph.queueDraw();
						memGraph.queueDraw();
					}
				}
			} finally {
				updating = false;
			}
		},
		dispose(): void {
			disposed = true;
			adjustment.disconnect(adjustmentId);
            scroll.element.removeEventListener('wheel',unstickWheel,{capture:true});
            bar?.element.removeEventListener('pointerdown',unstickBar,{capture:true});
            tree.element.removeEventListener('contextmenu', onContextMenu);
			content.element.removeEventListener('keydown', onKey);
			popup?.destroy();
			settingsDialog?.dispose();
			cpuMonitor.dispose();memMonitor.dispose();
			for (const dialog of dialogs) dialog.destroy();
			dialogs.clear();
			content.destroy();
		},
	};
}
