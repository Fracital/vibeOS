// Browser windows act as draggable tab groups inside the vibeOS desktop.
import type {DesktopWindow} from './types';

export interface DockTab {
	url: string | null;
	title: string;
	favicon: string;
}

export interface BrowserDockGroup {
	window: DesktopWindow;
	strip: HTMLElement;
	listTabs(): DockTab[];
	addTabs(items: DockTab[], clientX: number): void;
}

interface DockDrag {
	group: BrowserDockGroup;
	pointerId: number;
	startX: number;
	startY: number;
	offsetX: number;
	offsetY: number;
	floating: boolean;
	moved: boolean;
	target: BrowserDockGroup | null;
	shield: HTMLElement | null;
}

const groups = new Set<BrowserDockGroup>();
const dragDistance = 8;
const dockInset = 20;
let drag: DockDrag | null = null;

const showTarget = (target: BrowserDockGroup | null): void => {
	if(drag?.target === target)return;
	drag?.target?.window.element.classList.remove('vibe-browser-dock-target');
	if(drag){
		drag.target = target;
		drag.group.window.element.classList.toggle('vibe-browser-is-docking', !!target);
	}
	target?.window.element.classList.add('vibe-browser-dock-target');
};

const pickTarget = (moving: BrowserDockGroup, x: number, y: number): BrowserDockGroup | null => {
	let best: BrowserDockGroup | null = null;
	let highest = -Infinity;
	for(const group of groups){
		if(group === moving || !group.window.element.isConnected || group.window.element.hidden)continue;
		const bounds = group.strip.getBoundingClientRect();
		if(bounds.width <= 0 || bounds.height <= 0)continue;
		if(x < bounds.left - dockInset || x > bounds.right + dockInset)continue;
		if(y < bounds.top - dockInset || y > bounds.bottom + dockInset)continue;
		const order = Number(group.window.element.style.zIndex) || 0;
		if(!best || order >= highest){
			best = group;
			highest = order;
		}
	}
	return best;
};

const moveFloating = (group: BrowserDockGroup, x: number, y: number, offsetX: number, offsetY: number): void => {
	const element = group.window.element;
	const width = element.offsetWidth;
	const height = element.offsetHeight;
	// Keep the whole window visible when possible, with the taskbar above it.
	const left = Math.max(0, Math.min(window.innerWidth - Math.min(width, window.innerWidth), x - offsetX));
	const top = Math.max(26, Math.min(window.innerHeight - Math.min(height, window.innerHeight - 26), y - offsetY));
	element.style.left = left + 'px';
	element.style.top = top + 'px';
};

const stopDrag = (merge: boolean, x = 0): void => {
	const session = drag;
	if(!session)return;
	drag = null;
	window.removeEventListener('pointermove', onMove, true);
	window.removeEventListener('pointerup', onUp, true);
	window.removeEventListener('pointercancel', onCancel, true);
	window.removeEventListener('keydown', onKeyDown, true);
	window.removeEventListener('blur', onBlur);
	session.shield?.remove();
	const source = session.group.window.element;
	source.classList.remove('vibe-browser-is-floating', 'vibe-browser-is-docking');
	source.style.removeProperty('pointer-events');
	session.target?.window.element.classList.remove('vibe-browser-dock-target');
	if(!merge || !session.moved || !session.target || !source.isConnected)return;
	const destination = session.target;
	if(!destination.window.element.isConnected)return;
	const tabs = session.group.listTabs();
	if(!tabs.length)return;
	try {
		// Add first and close second, so a failed merge cannot lose tabs.
		destination.addTabs(tabs, x);
		session.group.window.close();
		destination.window.focus();
	}catch(error){
		console.error('Could not merge browser window:', error);
	}
};

const onMove = (event: PointerEvent): void => {
	const session = drag;
	if(!session || event.pointerId !== session.pointerId)return;
	if(!session.group.window.element.isConnected){
		stopDrag(false);
		return;
	}
	if(session.floating && event.buttons === 0){
		stopDrag(true, event.clientX);
		return;
	}
	if(!session.moved && Math.hypot(event.clientX - session.startX, event.clientY - session.startY) >= dragDistance){
		session.moved = true;
	}
	if(session.floating){
		moveFloating(session.group, event.clientX, event.clientY, session.offsetX, session.offsetY);
		event.preventDefault();
	}
	if(session.moved)showTarget(pickTarget(session.group, event.clientX, event.clientY));
};

const onUp = (event: PointerEvent): void => {
	if(!drag || event.pointerId !== drag.pointerId)return;
	const point = event.clientX;
	const completed = drag;
	// Let the desktop window's pointerup handler finish its own drag first.
	queueMicrotask(() => {
		if(drag === completed)stopDrag(true, point);
	});
};

const onCancel = (event: PointerEvent): void => {
	if(drag?.pointerId === event.pointerId)stopDrag(false);
};

const onKeyDown = (event: KeyboardEvent): void => {
	if(event.key !== 'Escape' || !drag)return;
	event.preventDefault();
	stopDrag(false);
};

const onBlur = (): void => {
	if(drag && !drag.floating)stopDrag(false);
};

const beginDrag = (session: DockDrag): void => {
	stopDrag(false);
	drag = session;
	session.group.window.focus();
	window.addEventListener('pointermove', onMove, true);
	window.addEventListener('pointerup', onUp, true);
	window.addEventListener('pointercancel', onCancel, true);
	window.addEventListener('keydown', onKeyDown, true);
	window.addEventListener('blur', onBlur);
	if(session.floating){
		const shield = document.createElement('div');
		shield.className = 'vibe-browser-drag-shield';
		document.body.append(shield);
		session.shield = shield;
		try {shield.setPointerCapture(session.pointerId);} catch { /* pointer may have been cancelled */ }
		session.group.window.element.classList.add('vibe-browser-is-floating');
		session.group.window.element.style.pointerEvents = 'none';
		moveFloating(session.group, session.startX, session.startY, session.offsetX, session.offsetY);
		showTarget(pickTarget(session.group, session.startX, session.startY));
	}
};

export const floatBrowserWindow = (group: BrowserDockGroup, pointerId: number, x: number, y: number, tabOffset: number): void => {
	const width = group.window.element.offsetWidth;
	const offsetX = Math.max(35, Math.min(width - 36, tabOffset + 15));
	beginDrag({
		group, pointerId, startX: x, startY: y, offsetX, offsetY: 17,
		floating: true, moved: true, target: null, shield: null,
	});
};

export const registerBrowserGroup = (group: BrowserDockGroup): (() => void) => {
	groups.add(group);
	const onDown = (event: PointerEvent): void => {
		if(event.button !== 0 || !event.isPrimary || group.window.isMaximized())return;
		if(!(event.target instanceof Element))return;
		if(event.target.closest('.chrome-tab, .vibe-browser-new-tab, .vo-window-controls, button, input, a'))return;
		beginDrag({
			group, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
			offsetX: 0, offsetY: 0, floating: false, moved: false, target: null, shield: null,
		});
	};
	group.strip.addEventListener('pointerdown', onDown, true);
	return () => {
		group.strip.removeEventListener('pointerdown', onDown, true);
		if(drag?.group === group || drag?.target === group)stopDrag(false);
		groups.delete(group);
	};
};
