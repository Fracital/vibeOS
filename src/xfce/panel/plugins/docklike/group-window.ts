// xfce4-docklike-plugin 0.5.1, src/GroupWindow.cpp. GPL-3.0-or-later.
import type { DocklikeContext } from './docklike.ts';
import type { Group } from './group.ts';
import { GroupMenuItem } from './group-menu-item.ts';
import { XfwWindowState, type XfwWindow } from './xfw.ts';

export class GroupWindow {
	mGroup: Group;
	readonly mGroupMenuItem: GroupMenuItem;
	readonly mXfwWindow: XfwWindow;
	mState = 0;
	mGroupAssociated = false;

	constructor(private readonly ctx: DocklikeContext, xfwWindow: XfwWindow) {
		this.mXfwWindow = xfwWindow;
		this.mGroupMenuItem = new GroupMenuItem(ctx, this);
		this.mGroupAssociated = false;

		const groupName = ctx.xfw.getGroupName(this);

		const appInfo = ctx.appInfos.search(groupName);
		this.mGroup = ctx.dock.prepareGroup(appInfo);

		//--------------------------------------------------

		xfwWindow.connect('name-changed', () => {
			this.mGroupMenuItem.updateLabel();
		}, this);

		xfwWindow.connect('icon-changed', () => {
			this.mGroupMenuItem.updateIcon();
		}, this);

		xfwWindow.connect('state-changed', () => {
			this.updateState();
		}, this);

		xfwWindow.connect('workspace-changed', () => {
			this.updateState();
		}, this);

		xfwWindow.connect('notify::monitors', () => {
			this.updateState();
			ctx.xfw.setActiveWindow();
		}, this);

		xfwWindow.connect('class-changed', () => {
			const groupName = ctx.xfw.getGroupName(this);
			const group = ctx.dock.prepareGroup(ctx.appInfos.search(groupName));
			if (group !== this.mGroup) {
				this.leaveGroup();
				this.mGroup = group;
				this.getInGroup();
				ctx.xfw.setActiveWindow();
			}
		}, this);

		this.updateState();
		this.mGroupMenuItem.updateIcon();
		this.mGroupMenuItem.updateLabel();
	}

	getState(flagMask: number): boolean {
		return (this.mState & flagMask) !== 0;
	}

	activate(timestamp: number): void {
		this.ctx.xfw.activate(this, timestamp);
	}

	minimize(): void {
		this.ctx.xfw.setMinimized(this.mXfwWindow, true);
	}

	// ~GroupWindow
	destroy(): void {
		this.leaveGroup();
		this.mXfwWindow.disconnectByData(this);
		this.mGroupMenuItem.destroy();
	}

	getInGroup(): void {
		if (this.mGroupAssociated)
			return;
		this.mGroup.add(this);
		this.mGroupAssociated = true;
	}

	leaveGroup(): void {
		if (!this.mGroupAssociated)
			return;
		this.mGroup.remove(this);
		this.mGroupAssociated = false;
	}

	onActivate(): void {
		this.mGroupMenuItem.updateLabel();

		if (this.mGroupAssociated)
			this.mGroup.onWindowActivate(this);
	}

	onUnactivate(): void {
		this.mGroupMenuItem.updateLabel();

		if (this.mGroupAssociated)
			this.mGroup.onWindowUnactivate();
	}

	updateState(): void {
		let onScreen = true;
		let onWorkspace = true;
		// read before mState is refreshed: a skip-tasklist change takes
		// effect at the next update, and a new window always joins its group
		const onTasklist = !(this.mState & XfwWindowState.SkipTasklist);
		this.mState = this.mXfwWindow.getState();

		if (this.ctx.settings.onlyDisplayVisible.get()) {
			const windowWorkspace = this.mXfwWindow.getWorkspace();

			if (windowWorkspace !== null) {
				const activeWorkspace = this.ctx.xfw.getActiveWorkspace();

				if (windowWorkspace !== activeWorkspace)
					onWorkspace = false;
			}
		}

		if (this.ctx.settings.onlyDisplayScreen.get() && this.ctx.monitorCount() > 1) {
			const monitors = this.mXfwWindow.monitors;
			const pluginMonitor = this.ctx.pluginMonitor();

			if (pluginMonitor === null || !monitors.includes(pluginMonitor))
				onScreen = false;
		}

		if (onWorkspace && onTasklist && onScreen)
			this.getInGroup();
		else
			this.leaveGroup();

		this.ctx.changed();
	}
}
