// Page-side WM authority for native vgtk views. Structural contracts match
// src/vgtk/platform/types.ts and src/vgtk/display.ts without a runtime import.
import type {DesktopWindow} from './types';
import {tryGrabKeyboard,tryGrabLogoutKeyboard} from './xfwmKeyboardGrab';
import type {WorkspaceManager} from './workspaces';
import type {PanelInsets} from './xfceLayout';

export interface WindowInfo {
	id: string; title: string; appId?: string; desktopId?: string; program?: string; icon?: string; pid?: number; workspace: number;
	minimized: boolean; maximized: boolean; fullscreen: boolean; active: boolean; urgent: boolean; skipTaskbar: boolean;
	sticky: boolean; x: number; y: number; width: number; height: number;
}
export interface WorkspaceInfo {id: number; name: string; number?: number}
export type WindowEvent = {type: 'added' | 'changed'; window: WindowInfo} | {type: 'removed'; id: string} |
	{type: 'workspace-changed'; workspace: number} | {type: 'workspaces-changed'; workspaces: WorkspaceInfo[]} |
	{type: 'showing-desktop-changed'; showing: boolean};
export interface WindowSnapshot {
	windows: WindowInfo[]; workspaces: WorkspaceInfo[]; workspace: number; showingDesktop: boolean;
}
interface Allocation {x: number; y: number; width: number; height: number}
export interface MonitorInfo extends Allocation {
	id: string; workarea: Allocation; scale: number; primary: boolean;
}
export interface DockStrut {
	monitorId: string; edge: keyof PanelInsets; size: number; start: number; end: number;
}
interface Options {
	root: HTMLElement;
	windowsLayer: HTMLElement;
	listWindows(): DesktopWindow[];
	workspaces: WorkspaceManager;
	workarea(): PanelInsets;
	setDockInsets(insets: PanelInsets): void;
	getShowingDesktop(): boolean;
	setShowingDesktop(show: boolean): void;
	unminimize(win: DesktopWindow): void;
	fullscreen(win: DesktopWindow): void;
	unfullscreen(win: DesktopWindow): void;
	moveWindow?(win: DesktopWindow, workspace: number, x?: number, y?: number): void;
}
const zero = (): PanelInsets => ({top: 0, right: 0, bottom: 0, left: 0});
const monitorId = 'viewport';
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const notify = <T>(listeners: Set<(value: T) => void>, value: T): void => {
	for(const listener of [...listeners]){
		try {listener(value);} catch(error){console.error('WM host listener failed', error);}
	}
};

export const createWmHost = (options: Options) => {
	const {root, windowsLayer, workspaces} = options;
	const listeners = new Set<(event: WindowEvent) => void>();
	const displayListeners = new Set<(monitors: MonitorInfo[]) => void>();
	const observed = new Map<HTMLElement, MutationObserver>();
	const cssPx = (value: string): number => {
		const parsed = parseFloat(value);
		return Number.isFinite(parsed) ? parsed : 0;
	};
	const list = (): WindowInfo[] => options.listWindows().map(win => {
		const node = win.element;
		const pid = Number(node.dataset.processPid || node.dataset.gtkPid);
		const hiddenLayout = node.hidden || node.classList.contains('vo-workspace-hidden') || node.offsetWidth === 0;
		return {
			id: node.dataset.windowId!, title: node.getAttribute('aria-label') ?? '',
			appId: node.dataset.desktopId || node.dataset.appId || undefined,
			desktopId: node.dataset.desktopId,
			program: node.dataset.windowProgram,
			icon: node.querySelector<HTMLImageElement>('.vo-title-icon')?.src || undefined,
			pid: Number.isInteger(pid) && pid > 0 ? pid : undefined,
			workspace: workspaces.workspaceOf(node),
			minimized: node.hidden, maximized: win.isMaximized(), fullscreen: node.classList.contains('vo-xfwm-fullscreen'),
			active: !node.hidden && !node.classList.contains('vo-workspace-hidden') && node.classList.contains('vo-active'),
			urgent: node.dataset.gtkUrgent === 'true', skipTaskbar: node.dataset.gtkSkipTaskbar === 'true',
			sticky: node.classList.contains('vo-sticky'),
			x: hiddenLayout ? cssPx(node.style.left) : node.offsetLeft,
			y: hiddenLayout ? cssPx(node.style.top) : node.offsetTop,
			width: hiddenLayout ? cssPx(node.style.width) : node.offsetWidth,
			height: hiddenLayout ? cssPx(node.style.height) : node.offsetHeight,
		};
	});
	const listWorkspaces = (): WorkspaceInfo[] => Array.from({length: workspaces.count()}, (_, id) => ({id, name: workspaces.name(id), number: id}));
	const snapshot = (): WindowSnapshot => ({
		windows: list(), workspaces: listWorkspaces(), workspace: workspaces.active(), showingDesktop: options.getShowingDesktop(),
	});
	const monitors = (): MonitorInfo[] => {
		const width = root.clientWidth, height = root.clientHeight;
		const a = options.workarea();
		return [{id: monitorId, x: 0, y: 0, width, height, scale: window.devicePixelRatio, primary: true,
			workarea: {x: a.left, y: a.top, width: Math.max(0, width-a.left-a.right), height: Math.max(0, height-a.top-a.bottom)}}];
	};
	let previous = snapshot();
	let previousMonitors = monitors();
	let queued = false, disposed = false, frame = 0;
	const flush = (): void => {
		queued = false;
		if(disposed)return;
		const next = snapshot();
		const old = new Map(previous.windows.map(win => [win.id, win]));
		const current = new Map(next.windows.map(win => [win.id, win]));
		const events: WindowEvent[] = [];
		for(const id of old.keys())if(!current.has(id))events.push({type:'removed', id});
		if(!same(previous.workspaces,next.workspaces))events.push({type:'workspaces-changed',workspaces:next.workspaces});
		if(previous.workspace !== next.workspace)events.push({type:'workspace-changed',workspace:next.workspace});
		for(const win of next.windows){
			if(!old.has(win.id))events.push({type:'added',window:win});
			else if(!same(old.get(win.id),win))events.push({type:'changed',window:win});
		}
		if(previous.showingDesktop !== next.showingDesktop)events.push({type:'showing-desktop-changed',showing:next.showingDesktop});
		previous = next;
		const nextMonitors = monitors();
		const monitorChanged = !same(previousMonitors,nextMonitors);
		previousMonitors = nextMonitors;
		for(const event of events)notify(listeners,event);
		if(monitorChanged)notify(displayListeners,nextMonitors);
	};
	const changed = (): void => {
		if(queued || disposed)return;
		queued = true;
		frame = requestAnimationFrame(flush);
	};
	const refreshObservers = (): void => {
		const nodes = new Set(options.listWindows().map(win => win.element));
		for(const [node, observer] of observed)if(!nodes.has(node)){observer.disconnect();observed.delete(node);}
		for(const node of nodes)if(!observed.has(node)){
			const observer = new MutationObserver(changed);
			observer.observe(node,{attributes:true,attributeFilter:['class','style','hidden','aria-label','data-app-id','data-desktop-id','data-window-program','data-workspace','data-process-pid','data-gtk-pid','data-gtk-urgent','data-gtk-skip-taskbar']});
			const icon = node.querySelector('.vo-title-icon');
			if(icon)observer.observe(icon,{attributes:true,attributeFilter:['src']});
			observed.set(node,observer);
		}
		changed();
	};
	const layerObserver = new MutationObserver(refreshObservers);
	layerObserver.observe(windowsLayer,{childList:true});
	refreshObservers();
	const unsubscribeWorkspace = workspaces.subscribe(changed);
	let resizeFrame = 0;
	const scheduleResize = (): void => {
		if (resizeFrame) return;
		resizeFrame = requestAnimationFrame(() => {
			resizeFrame = 0;
			applyStruts();
			changed();
		});
	};
	const resizeObserver = new ResizeObserver(scheduleResize);
	resizeObserver.observe(root);
	window.addEventListener('resize', scheduleResize);
	const find = (id: string): DesktopWindow => {
		const win = options.listWindows().find(win => win.element.dataset.windowId === id);
		if(!win)throw Error('Unknown WM window: '+id);
		return win;
	};
	const validateWorkspace = (id: number): void => {
		if(!Number.isInteger(id) || id < 0 || id >= workspaces.count())throw Error('Unknown workspace: '+id);
	};
	const action = (fn: (win: DesktopWindow) => void) => async (id: string): Promise<void> => {fn(find(id));changed();};
	// GTK iconification is asynchronous. Resolve only once the registry has
	// acknowledged the request, so an immediately following restore cannot
	// be overwritten by an earlier hide notification.
	const waitMinimized = async (win: DesktopWindow, minimized: boolean): Promise<void> => {
		const node = win.element;
		if(!node.hasAttribute('data-gtk-surface'))return;
		const deadline = performance.now()+5000;
		while(node.isConnected && performance.now()<deadline){
			if(node.hidden === minimized && node.dataset.gtkMinimized === String(minimized)){
				await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
				if(node.hidden === minimized && node.dataset.gtkMinimized === String(minimized))return;
			}
			await new Promise(resolve => setTimeout(resolve,20));
		}
		throw Error('GTK window did not acknowledge minimized state');
	};
	const windows = {
		list, subscribe(callback: (event: WindowEvent) => void) {
			listeners.add(callback);return () => {listeners.delete(callback);};
		},
		activate: action(win => win.focus()),
		async minimize(id: string){const win = find(id);win.minimize();changed();await waitMinimized(win,true);},
		async unminimize(id: string){const win = find(id);options.unminimize(win);changed();await waitMinimized(win,false);},
		maximize: action(win => {if(!win.isMaximized())win.toggleMaximize();}),
		unmaximize: action(win => {if(win.isMaximized())win.toggleMaximize();}),
		fullscreen: action(options.fullscreen),
		unfullscreen: action(options.unfullscreen),
		close: action(win => win.close()),
		async moveToWorkspace(id: string, workspace: number, x?: number, y?: number){
			validateWorkspace(workspace);
			const win = find(id);
			if(options.moveWindow)options.moveWindow(win,workspace,x,y);
			else workspaces.moveTo(win.element,workspace);
			changed();
		},
		async activateWorkspace(workspace: number){validateWorkspace(workspace);workspaces.activate(workspace);changed();},
		getWorkspace: workspaces.active, listWorkspaces,
		getShowingDesktop: options.getShowingDesktop,
		async showDesktop(show: boolean){options.setShowingDesktop(show);changed();},
	};
	const mounts = new Map<string,{kind: 'desktop'|'dock'|'popup'; remove(): void}>();
	const struts = new Map<string,DockStrut>();
	function applyStruts(): void {
		const insets = zero();
		for(const strut of struts.values()){
			const horizontal = strut.edge === 'top' || strut.edge === 'bottom';
			const span = horizontal ? root.clientWidth : root.clientHeight;
			const depth = horizontal ? root.clientHeight : root.clientWidth;
			if(Math.max(0,strut.start) >= Math.min(span,strut.end))continue;
			insets[strut.edge] = Math.max(insets[strut.edge],Math.min(depth,strut.size));
		}
		options.setDockInsets(insets);
		changed();
	}
	const clearStrut = (id: string): void => {if(struts.delete(id))applyStruts();};
	const requireMonitor = (id: string): void => {if(id !== monitorId)throw Error('Unknown monitor: '+id);};
	const mount = (kind: 'desktop'|'dock'|'popup', id: string, element: HTMLElement, monitor: string) => {
		requireMonitor(monitor);
		if(!id || mounts.has(id))throw Error('Duplicate WM mount: '+id);
		const holder = document.createElement('div');
		holder.dataset.wmMount = id;
		holder.dataset.wmKind = kind;
		Object.assign(holder.style,{position:'absolute',inset:'0',pointerEvents:'none',zIndex:String(kind === 'desktop' ? 2 : kind === 'dock' ? 2001 : 3201)});
		const pointer = element.style.pointerEvents;
		if(!pointer)element.style.pointerEvents = 'auto';
		holder.append(element);root.append(holder);
		const remove = (): void => {
			if(mounts.get(id)?.remove !== remove)return;
			mounts.delete(id);clearStrut(id);holder.remove();
			if(!pointer)element.style.pointerEvents = '';
		};
		mounts.set(id,{kind,remove});
		return remove;
	};
	const display = {
		monitors, activeMonitor: () => monitorId,
		subscribe(callback: (monitors: MonitorInfo[]) => void){displayListeners.add(callback);return () => {displayListeners.delete(callback);};},
		mountDesktop: (id: string, element: HTMLElement, monitor: string) => mount('desktop',id,element,monitor),
		mountDock: (id: string, element: HTMLElement, monitor: string) => mount('dock',id,element,monitor),
		mountPopup: (id: string, element: HTMLElement, monitor: string) => mount('popup',id,element,monitor),
		setStrut(id: string,strut: DockStrut){
			requireMonitor(strut.monitorId);
			if(mounts.get(id)?.kind !== 'dock')throw Error('Unknown dock: '+id);
			if(!Object.hasOwn(zero(),strut.edge) || ![strut.size,strut.start,strut.end].every(Number.isFinite) ||
				strut.size < 0 || strut.start < 0 || strut.end <= strut.start)throw Error('Invalid dock strut');
			struts.set(id,{...strut});applyStruts();
		},
		clearStrut,
	};
	let releaseLogout: (() => void) | undefined;
	return {windows,display,snapshot,changed,
		tryGrabLogoutKeyboard(target: HTMLElement){
			if(disposed || releaseLogout)return;
			const release = tryGrabLogoutKeyboard(target);
			if(!release)return;
			const off = () => {
				if(releaseLogout !== off)return;
				releaseLogout = undefined;
				window.removeEventListener('pagehide',off);
				release();
			};
			releaseLogout = off;
			window.addEventListener('pagehide',off);
			return off;
		},
		grabKeyboard(){
			const release = tryGrabKeyboard('shortcut');
			if(!release)throw Error('Keyboard grab already active');
			return release;
		},
		dispose(){
		releaseLogout?.();
		disposed = true;cancelAnimationFrame(frame);layerObserver.disconnect();resizeObserver.disconnect();
		window.removeEventListener('resize',changed);unsubscribeWorkspace();
		for(const observer of observed.values())observer.disconnect();
		for(const entry of [...mounts.values()])entry.remove();
		listeners.clear();displayListeners.clear();
	}};
};
export type WmHost = ReturnType<typeof createWmHost>;
let current: WmHost | undefined;
export const getWmHost = (): WmHost | undefined => current;
export const installWmHost = (options: Options): WmHost => {
	current?.dispose();
	current = createWmHost(options);
	return current;
};
