// Browser workspaces for the xfce4-panel Workspace Switcher and Window Buttons.
// The count follows xfwm4 /general/workspace_count, like xfwm4 itself. Each
// window shell carries data-workspace; windows on other workspaces are hidden
// without being minimized, and activating such a window switches to its
// workspace, as xfwm4 does for _NET_ACTIVE_WINDOW requests.
import { xfconf } from './xfconf';
import type { DesktopWindow } from './types';

export interface WorkspaceManager {
	count(): number;
	active(): number;
	activate(index: number): void;
	name(index: number): string;
	workspaceOf(element: HTMLElement): number;
	moveTo(element: HTMLElement, index: number): void;
	windows(): HTMLElement[];
	handle(element: HTMLElement): DesktopWindow | undefined;
	subscribe(listener: () => void): () => void;
	destroy(): void;
}

let current: WorkspaceManager | null = null;
export const getWorkspaces = (): WorkspaceManager | null => current;

export const createWorkspaces = (windowsLayer: HTMLElement, listWindows: () => DesktopWindow[]): WorkspaceManager => {
	const listeners = new Set<() => void>();
	const observed = new WeakSet<HTMLElement>();
	let active = 0;
	let queued = false;
	let switching = false;
	const count = (): number => xfconf.getProperty('xfwm4', '/general/workspace_count');
	const windows = (): HTMLElement[] => [...windowsLayer.querySelectorAll<HTMLElement>(':scope > .vo-window')];
	const workspaceOf = (element: HTMLElement): number => {
		const value = Number(element.dataset.workspace);
		return Number.isInteger(value) && value >= 0 ? Math.min(value, count() - 1) : active;
	};
	const notify = (): void => {
		if (queued) return;
		queued = true;
		requestAnimationFrame(() => {
			queued = false;
			for (const listener of [...listeners]) listener();
		});
	};
	const handle = (element: HTMLElement): DesktopWindow | undefined =>
		listWindows().find((win) => win.element === element);
	const sync = (): void => {
		for (const element of windows()) {
			if (!element.dataset.workspace) element.dataset.workspace = String(active);
			// Sticky windows ("Always on visible workspace") show on every workspace.
			element.classList.toggle(
				'vo-workspace-hidden',
				!element.classList.contains('vo-sticky') && workspaceOf(element) !== active
			);
		}
	};
	const activate = (index: number): void => {
		const next = Math.max(0, Math.min(Math.round(index), count() - 1));
		if (next === active) return;
		active = next;
		switching = true;
		try {
			sync();
			// Give focus to the topmost window of the new workspace.
			const visible = windows()
				.filter((element) => !element.hidden && !element.classList.contains('vo-workspace-hidden'))
				.sort((a, b) => Number(a.style.zIndex) - Number(b.style.zIndex));
			const top = visible.at(-1);
			if (top) handle(top)?.focus();
			else for (const element of windows()) element.classList.remove('vo-active');
		} finally {
			switching = false;
		}
		notify();
	};
	const watch = (element: HTMLElement): void => {
		if (observed.has(element)) return;
		observed.add(element);
		const observer = new MutationObserver(() => {
			if (!element.isConnected) {
				observer.disconnect();
				return;
			}
			// A window on another workspace was activated, for example from the
			// Docklike taskbar, so follow it like xfwm4 does.
			if (
				!switching &&
				!element.hidden &&
				element.classList.contains('vo-active') &&
				!element.classList.contains('vo-sticky') &&
				workspaceOf(element) !== active
			)
				activate(workspaceOf(element));
			else if (!switching) sync();
			notify();
		});
		observer.observe(element, {
			attributes: true,
			attributeFilter: ['hidden', 'class', 'aria-label', 'data-workspace'],
		});
		const icon = element.querySelector('.vo-title-icon');
		if (icon) observer.observe(icon, { attributes: true, attributeFilter: ['src'] });
	};
	const layerObserver = new MutationObserver(() => {
		for (const element of windows()) watch(element);
		sync();
		notify();
	});
	layerObserver.observe(windowsLayer, { childList: true });
	for (const element of windows()) watch(element);
	const unsubscribe = xfconf.subscribe(
		() => {
			// Windows on removed workspaces move to the last one that remains.
			const last = count() - 1;
			for (const element of windows())
				if (Number(element.dataset.workspace) > last) element.dataset.workspace = String(last);
			if (active > last) active = last;
			sync();
			notify();
		},
		{ channel: 'xfwm4', path: '/general/workspace_count' }
	);
	const manager: WorkspaceManager = {
		count,
		active: () => active,
		activate,
		name: (index) => 'Workspace ' + (index + 1),
		workspaceOf,
		moveTo(element, index) {
			element.dataset.workspace = String(Math.max(0, Math.min(index, count() - 1)));
			sync();
			notify();
		},
		windows,
		handle,
		subscribe(listener) {
			listeners.add(listener);
			return () => {
				listeners.delete(listener);
			};
		},
		destroy() {
			layerObserver.disconnect();
			unsubscribe();
			listeners.clear();
			if (current === manager) current = null;
		},
	};
	current = manager;
	sync();
	return manager;
};
