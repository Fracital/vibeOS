// xfce4-docklike-plugin 0.5.1, src/Dock.cpp. GPL-3.0-or-later.
// mBox is the ordered list of group buttons (the GtkBox children, hidden
// ones included); the view packs them in this order.
import type { DocklikeContext } from './docklike.ts';
import type { AppInfo } from './app-infos.ts';
import { Group } from './group.ts';
import { GroupWindow } from './group-window.ts';
import { KeyStore } from './store.ts';
import { toLowercase } from './helpers.ts';

export class Dock {
	readonly mBox: Group[] = [];
	readonly mGroups = new KeyStore<AppInfo, Group>();
	mPanelSize = 0;
	mIconSize = 0;
	// gtk_box_set_spacing, gtk_orientable_set_orientation and the
	// gtk_widget_set_size_request of the box
	spacing = 0;
	orientation: 'horizontal' | 'vertical' = 'horizontal';
	sizeRequest: [number, number] = [-1, -1];

	constructor(private readonly ctx: DocklikeContext) {}

	init(): void {
		this.orientation = 'horizontal';

		if (this.ctx.settings.dockSize.get())
			this.sizeRequest = [this.ctx.settings.dockSize.get(), -1];

		this.drawGroups();
	}

	// gtk_container_remove of a destroyed group's button
	removeButton(group: Group): void {
		const i = this.mBox.indexOf(group);
		if (i >= 0) this.mBox.splice(i, 1);
	}

	// gtk_box_reorder_child: out of the list, then in at position (or last)
	reorderButton(group: Group, position: number): void {
		const i = this.mBox.indexOf(group);
		if (i < 0) return;
		this.mBox.splice(i, 1);
		if (position < 0 || position > this.mBox.length) this.mBox.push(group);
		else this.mBox.splice(position, 0, group);
	}

	prepareGroup(appInfo: AppInfo): Group {
		let group = this.mGroups.get(appInfo);

		if (!group) {
			group = new Group(this.ctx, appInfo, false);
			this.mGroups.push(appInfo, group);
			this.mBox.push(group);
		}

		return group;
	}

	moveButton(moving: Group, dest: Group): Promise<void> {
		const startpos = this.mBox.indexOf(moving);
		const destpos = this.mBox.indexOf(dest);

		if (startpos === destpos)
			return Promise.resolve();

		this.reorderButton(moving, destpos);
		this.ctx.changed();

		return this.savePinned();
	}

	// g_file_test (mPath, G_FILE_TEST_IS_REGULAR) for every pinned group, in
	// box order
	async savePinned(): Promise<void> {
		const pinnedList: string[] = [];
		const children = [...this.mBox];

		for (const group of children) {
			if (group.mPinned && await this.ctx.isRegularFile(group.mAppInfo.mPath))
				pinnedList.push(group.mAppInfo.mId);
		}

		this.ctx.settings.pinnedAppList.set(pinnedList);
		this.ctx.changed();
	}

	drawGroups(): void {
		// Remove old groups
		for (const [, groupWindow] of this.ctx.xfw.mGroupWindows.clear()) groupWindow.destroy();
		for (const [, group] of this.mGroups.clear()) group.destroy();

		// Add pinned groups
		for (const pinned of this.ctx.settings.pinnedAppList.get()) {
			const appInfo = this.ctx.appInfos.search(toLowercase(pinned));
			const group = new Group(this.ctx, appInfo, true);

			this.mGroups.push(appInfo, group);
			this.mBox.push(group);
		}

		// Add open windows: mGroupWindows was just cleared, so every window
		// gets a new GroupWindow
		for (const xfwWindow of this.ctx.xfw.getWindows()) {
			let groupWindow = this.ctx.xfw.mGroupWindows.get(xfwWindow);

			if (!groupWindow)
				groupWindow = new GroupWindow(this.ctx, xfwWindow);
			else
				this.mBox.push(groupWindow.mGroup);

			this.ctx.xfw.mGroupWindows.push(xfwWindow, groupWindow);
			groupWindow.updateState();
		}

		this.ctx.changed();
	}

	// hoverSupered has no effect: under ENABLE_X11 it only counts visible
	// buttons, and the wasm build does not define ENABLE_X11
	hoverSupered(_on: boolean): void {}

	// called only by Hotkeys, which the wasm build does not compile
	activateGroup(nb: number, timestamp: number): void {
		let i = 0;

		for (const group of this.mBox) {
			if (group.visible) {
				if (i === nb) {
					if (group.mActive)
						group.scrollWindows(timestamp, 'down');
					else if (group.mWindowsCount.get() > 0)
						group.activate(timestamp);
					else
						group.mAppInfo.launch();

					return;
				} else
					++i;
			}
		}
	}

	onPanelResize(size = -1): void {
		if (size !== -1)
			this.mPanelSize = size;

		this.spacing = Math.trunc(this.mPanelSize / 10);

		if (this.ctx.settings.forceIconSize.get())
			this.mIconSize = this.ctx.settings.iconSize.get();
		else {
			if (this.mPanelSize <= 20)
				this.mIconSize = this.mPanelSize - 6;
			else if (this.mPanelSize <= 28)
				this.mIconSize = 16;
			else if (this.mPanelSize <= 38)
				this.mIconSize = 24;
			else if (this.mPanelSize <= 41)
				this.mIconSize = 32;
			else
				this.mIconSize = Math.trunc(this.mPanelSize * 0.8);
		}

		this.mGroups.forEach(g => g[1].resize());
		this.ctx.changed();
	}

	onPanelOrientationChange(orientation: 'horizontal' | 'vertical'): void {
		this.orientation = orientation;

		if (this.ctx.settings.dockSize.get()) {
			if (orientation === 'horizontal')
				this.sizeRequest = [this.ctx.settings.dockSize.get(), -1];
			else
				this.sizeRequest = [-1, this.ctx.settings.dockSize.get()];
		}
		this.ctx.changed();
	}
}
