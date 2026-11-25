// xfce4-panel e801d6e2, plugins/tasklist/tasklist-widget.c.
// GPL-2.0-or-later. Window filtering, sorting, grouping, activation and
// sizing. Multi-monitor filtering, wireframes, DND ordering and full
// action menus require further Xfw/platform integration.
import type { WindowInfo, WindowList } from '../../../../vgtk/platform/index.ts';
import type { PanelProperties } from '../../panel-application.ts';

export interface TaskButton {
	id: string;
	title: string;
	icon: string;
	active: boolean;
	urgent: boolean;
	minimized: boolean;
	windows: WindowInfo[];
	lastFocused: number;
}

export class TasklistWidget {
	private nextId = 0;
	private readonly uniqueIds = new Map<string, number>();
	private readonly focusTimes = new Map<string, number>();
	private readonly grouping: boolean;
	private readonly sortOrder: number;
	private readonly allWorkspaces: boolean;
	private readonly allBlinking: boolean;
	private readonly onlyMinimized: boolean;
	private readonly middleClick: number;
	private readonly switchWorkspace: boolean;
	constructor(private readonly wm: WindowList, readonly properties: PanelProperties) {
		this.grouping = properties.grouping === true || properties.grouping === 1;
		this.sortOrder = typeof properties['sort-order'] === 'number' ? properties['sort-order'] : 1;
		this.allWorkspaces = properties['include-all-workspaces'] !== false;
		this.allBlinking = properties['include-all-blinking'] !== false;
		this.onlyMinimized = properties['show-only-minimized'] === true;
		this.middleClick = typeof properties['middle-click'] === 'number' ? properties['middle-click'] : 0;
		this.switchWorkspace = properties['switch-workspace-on-unminimize'] === true;
	}

	buttonVisible(window: WindowInfo): boolean {
		return !window.skipTaskbar && (this.allWorkspaces || window.sticky || window.workspace === this.wm.getWorkspace() || this.allBlinking && window.urgent) && (!this.onlyMinimized || window.minimized);
	}

	snapshot(): TaskButton[] {
		const windows = this.wm.list();
		const live = new Set(windows.map(w => w.id));
		for (const id of this.uniqueIds.keys()) if (!live.has(id)) {
			this.uniqueIds.delete(id);
			this.focusTimes.delete(id);
		}
		for (const window of windows) {
			if (!this.uniqueIds.has(window.id)) this.uniqueIds.set(window.id, ++this.nextId);
			if (window.active) this.focusTimes.set(window.id, Date.now());
		}
		const groups = new Map<string, WindowInfo[]>();
		for (const window of windows.filter(w => this.buttonVisible(w))) {
			const key = this.grouping && window.appId ? 'app:' + window.appId : 'window:' + window.id;
			const group = groups.get(key) ?? [];
			group.push(window);
			groups.set(key, group);
		}
		const buttons = [...groups].map(([key, group]) => {
			const first = group[0];
			const grouped = group.length > 1;
			const title = grouped ? first.appId ?? first.title : first.title;
			const minimized = group.every(w => w.minimized);
			return {
				id: grouped ? key : 'window:' + first.id,
				title: !grouped && minimized && !this.onlyMinimized && this.properties['label-decorations'] === true ? '[' + title + ']' : title,
				icon: first.icon ?? '',
				active: group.some(w => w.active),
				urgent: group.some(w => w.urgent),
				minimized,
				windows: group,
				lastFocused: Math.max(...group.map(w => this.focusTimes.get(w.id) ?? 0)),
			};
		});
		const stamp = (b: TaskButton) => Math.max(...b.windows.map(w => this.uniqueIds.get(w.id)!));
		const workspace = (b: TaskButton) => b.windows.length > 1 || b.windows[0].sticky ? this.wm.getWorkspace() : b.windows[0].workspace;
		const compare = (a: string, b: string) => a.toLowerCase().localeCompare(b.toLowerCase(), 'en');
		return buttons.sort((a, b) => {
			if (this.sortOrder === 4) return stamp(a) - stamp(b);
			if (this.allWorkspaces && workspace(a) !== workspace(b)) return workspace(a) - workspace(b);
			if (this.sortOrder === 1 || this.sortOrder === 3) {
				const byApp = compare(a.windows[0].appId ?? a.title, b.windows[0].appId ?? b.title);
				if (byApp) return byApp;
			}
			return this.sortOrder === 0 || this.sortOrder === 1 ? stamp(a) - stamp(b) : compare(a.title, b.title);
		});
	}

	async buttonActivate(id: string): Promise<void> {
		const window = this.wm.list().find(w => w.id === id);
		if (!window || !this.buttonVisible(window)) return;
		if (window.active) {
			if (this.middleClick !== 2) await this.wm.minimize(id);
		} else {
			if (!window.sticky && window.workspace !== this.wm.getWorkspace() && (this.allWorkspaces || this.allBlinking && window.urgent) && (this.switchWorkspace || !window.minimized))
				await this.wm.activateWorkspace(window.workspace);
			await this.wm.activate(id);
		}
	}

	async buttonMiddleClick(id: string): Promise<void> {
		const window = this.wm.list().find(w => w.id === id);
		if (!window || !this.buttonVisible(window)) return;
		if (this.middleClick === 1) await this.wm.close(id);
		else if (this.middleClick === 2 && !window.minimized) await this.wm.minimize(id);
	}

	async action(action: string, id: string): Promise<void> {
		if (!this.wm.list().some(w => w.id === id)) return;
		switch (action) {
			case 'activate': return this.buttonActivate(id);
			case 'middle': return this.buttonMiddleClick(id);
			case 'minimize': return this.wm.minimize(id);
			case 'unminimize': return this.wm.unminimize(id);
			case 'maximize': return this.wm.maximize(id);
			case 'unmaximize': return this.wm.unmaximize(id);
			case 'close': return this.wm.close(id);
		}
	}
}
