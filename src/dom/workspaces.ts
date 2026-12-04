// Browser workspaces for the xfce4-panel Workspace Switcher and Window Buttons.
// The count follows xfwm4 /general/workspace_count and the names
// /general/workspace_names, like xfwm4 itself. Each window shell carries
// data-workspace; windows on other workspaces are hidden without being
// minimized. Activating such a window (a _NET_ACTIVE_WINDOW request on X11)
// does what /general/activate_action says: bring it to the current
// workspace, switch to its workspace, or nothing.
import { xfconf } from './xfconf';
import type { DesktopWindow } from './types';

export interface WorkspaceManager {
	count(): number;
	active(): number;
	activate(index: number): void;
	// the workspace before the last switch (toggle_workspaces)
	previous(): number;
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
	let previous = 0;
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
		previous = active;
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
			// Docklike taskbar: clientActivate () in xfwm4 (activate_action)
			if (
				!switching &&
				!element.hidden &&
				element.classList.contains('vo-active') &&
				!element.classList.contains('vo-sticky') &&
				workspaceOf(element) !== active
			) {
				const action = xfconf.getProperty('xfwm4', '/general/activate_action');
				if (action === 'switch') activate(workspaceOf(element));
				else if (action === 'bring') {
					element.dataset.workspace = String(active);
					sync();
				} else {
					// "none": the request is ignored and the window stays where it is
					element.classList.remove('vo-active');
					sync();
				}
			} else if (!switching) sync();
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
	// xfsettingsd's workspaces helper (xfce4-settings xfsettingsd/workspaces.c
	// set_names_real) extends /general/workspace_names with "Workspace N" up to
	// the count and saves the array. vibeOS runs no xfsettingsd, and without
	// the array xfwm4-workspace-settings lists no workspace at all.
	const padNames = (): void => {
		const names = xfconf.getProperty('xfwm4', '/general/workspace_names');
		const total = count();
		if (names.length >= total) return;
		const padded = [...names];
		for (let i = names.length; i < total; i++) padded.push('Workspace ' + (i + 1));
		xfconf.setProperty('xfwm4', '/general/workspace_names', padded);
	};
	padNames();
	const unsubscribe = xfconf.subscribe(
		() => {
			padNames();
			// Windows on removed workspaces move to the last one that remains.
			const last = count() - 1;
			for (const element of windows())
				if (Number(element.dataset.workspace) > last) element.dataset.workspace = String(last);
			if (active > last) active = last;
			if (previous > last) previous = last;
			sync();
			notify();
		},
		{ channel: 'xfwm4', path: '/general/workspace_count' }
	);
	const unsubscribeNames = xfconf.subscribe(notify, { channel: 'xfwm4', path: '/general/workspace_names' });
	const manager: WorkspaceManager = {
		count,
		active: () => active,
		activate,
		previous: () => previous,
		// xfwm4-workspace-settings and xfsettingsd name a workspace without a
		// name "Workspace N"
		name: (index) => xfconf.getProperty('xfwm4', '/general/workspace_names')[index]?.trim() || 'Workspace ' + (index + 1),
		workspaceOf,
		moveTo(element, index) {
			const target = Math.max(0, Math.min(Math.round(index), count() - 1));
			switching = true;
			try {
				if (target !== active && !element.classList.contains('vo-sticky')) {
					element.classList.remove('vo-active');
				}
				element.dataset.workspace = String(target);
				sync();
			} finally {
				switching = false;
			}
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
			unsubscribeNames();
			listeners.clear();
			if (current === manager) current = null;
		},
	};
	current = manager;
	sync();
	return manager;
};

// workspaceSwitch () (workspaces.c): asking for the current workspace goes
// back to the previous one with toggle_workspaces; past the first or the last
// one wraps around with wrap_cycle, and does nothing without it. CARRY, a
// window being moved, goes along. Returns whether the workspace changed.
export const switchWorkspace = (spaces: WorkspaceManager, index: number, carry: HTMLElement | null = null): boolean => {
	const count = spaces.count();
	let next = index;
	if (next === spaces.active() && xfconf.getProperty('xfwm4', '/general/toggle_workspaces')) next = spaces.previous();
	if (next === spaces.active()) return false;
	if (xfconf.getProperty('xfwm4', '/general/wrap_cycle')) {
		if (next > count - 1) next = 0;
		if (next < 0) next = count - 1;
	} else if (next > count - 1 || next < 0) return false;
	if (carry) spaces.moveTo(carry, next);
	spaces.activate(next);
	return true;
};

// workspaceMove (): left and right in the workspace layout, which is one row
// (the HTML pager publishes no other _NET_DESKTOP_LAYOUT), wrapping at its
// ends with wrap_layout; up and down stay in that one row
export const moveInLayout = (spaces: WorkspaceManager, rowmod: number, colmod: number, carry: HTMLElement | null = null): boolean => {
	if (rowmod !== 0 || colmod === 0) return false;
	const count = spaces.count();
	let col = spaces.active() + colmod;
	if (col >= count) col = xfconf.getProperty('xfwm4', '/general/wrap_layout') ? col % count : count - 1;
	else if (col < 0) col = xfconf.getProperty('xfwm4', '/general/wrap_layout') ? (col + count) % count : 0;
	if (col === spaces.active()) return false;
	if (carry) spaces.moveTo(carry, col);
	spaces.activate(col);
	return true;
};

// workspaceInsert () and workspaceDelete (): the windows after POSITION move
// with their workspace, and the names follow them
export const insertWorkspace = (spaces: WorkspaceManager, position: number): void => {
	const count = spaces.count();
	if (count >= 100) return;
	const names = [...xfconf.getProperty('xfwm4', '/general/workspace_names')];
	for (const element of spaces.windows()) {
		const ws = spaces.workspaceOf(element);
		if (ws >= position) element.dataset.workspace = String(ws + 1);
	}
	xfconf.setProperty('xfwm4', '/general/workspace_count', count + 1);
	if (names.length > position) {
		names.splice(position, 0, 'Workspace ' + (position + 1));
		xfconf.setProperty('xfwm4', '/general/workspace_names', names);
	}
};
export const deleteWorkspace = (spaces: WorkspaceManager, position: number): void => {
	const count = spaces.count();
	if (count <= 1 || position > count - 1) return;
	const names = [...xfconf.getProperty('xfwm4', '/general/workspace_names')];
	for (const element of spaces.windows()) {
		const ws = spaces.workspaceOf(element);
		if (ws > position) element.dataset.workspace = String(ws - 1);
	}
	if (names.length > position) {
		names.splice(position, 1);
		xfconf.setProperty('xfwm4', '/general/workspace_names', names);
	}
	xfconf.setProperty('xfwm4', '/general/workspace_count', count - 1);
};
