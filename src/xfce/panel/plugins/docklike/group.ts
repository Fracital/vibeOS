// xfce4-docklike-plugin 0.5.1, src/Group.cpp. GPL-3.0-or-later.
// The worker half of Group: windows, pinning, activation, scrolling, the
// style updates and the context menu contents. The GtkButton, its hover
// timers and drag source are DockGroupView in docklike.view.ts; onDraw is
// groupIndicator below, painted by the view on the button.
import type { DocklikeContext } from './docklike.ts';
import type { AppInfo } from './app-infos.ts';
import type { GroupWindow } from './group-window.ts';
import { GroupMenu } from './group-menu.ts';
import { LogicalState } from './state.ts';
import { StoreList } from './store.ts';
import { XfwWindowState } from './xfw.ts';
import type { GdkRGBA } from './rgba.ts';
import { screenPositionIsBottom, screenPositionIsLeft, screenPositionIsRight, screenPositionIsTop } from './group-menu.ts';

export enum MiddleButtonBehavior {
	CloseAll,
	LaunchNew,
	DoNothing,
}

export enum IndicatorOrientation {
	Automatic,
	Bottom,
	Right,
	Top,
	Left,
}

export enum IndicatorStyle {
	Bars,
	Dots,
	Rects,
	Ciliora,
	Circles,
	None,
}

// GDK_BUTTON_PRIMARY, GDK_BUTTON_MIDDLE, GDK_BUTTON_SECONDARY
export const GDK_BUTTON_PRIMARY = 1, GDK_BUTTON_MIDDLE = 2, GDK_BUTTON_SECONDARY = 3;

export type ScrollDirection = 'up' | 'down' | 'smooth';

// buildContextMenu's items; "action" names the worker event the view sends
export type ContextMenuEntry =
	| { kind: 'check'; label: string; active: boolean; action: 'pin-toggle' }
	| { kind: 'item'; label: string; action: 'edit' | 'launch-action' | 'close-all' | 'remove' | 'select-launcher' | 'create-launcher'; value?: string }
	| { kind: 'separator' };

let groupSerial = 0;

export class Group {
	readonly key = ++groupSerial;
	mPinned: boolean;
	mActive = false;
	mTopWindowIndex = 0;
	readonly mWindows = new StoreList<GroupWindow>();
	readonly mWindowsCount = new LogicalState<number>();
	readonly mAppInfo: AppInfo;
	readonly mGroupMenu = new GroupMenu();
	// the button's visibility, tooltip, window_count label markup and the
	// open_group/active_group classes
	visible = false;
	tooltip: string | null = null;
	countMarkup = '';
	openGroup = false;
	// mIconPixbuf for an absolute Icon path, else the icon name
	readonly iconSource: string;
	destroyed = false;

	constructor(private readonly ctx: DocklikeContext, appInfo: AppInfo, pinned: boolean) {
		this.mAppInfo = appInfo;
		this.mPinned = pinned;
		this.mTopWindowIndex = 0;
		this.mActive = false;

		//--------------------------------------------------

		this.mWindowsCount.setup(0, () => {
			let count = 0;
			this.mWindows.findIf(e => {
				if (!e.getState(XfwWindowState.SkipTasklist))
					++count;
				return false;
			});
			return count;
		}, () => this.updateStyle());

		//--------------------------------------------------

		if (this.mPinned)
			this.visible = true;

		// an absolute Icon that is a regular file loads as a pixbuf, anything
		// else as a themed name; the icon service resolves both
		if (this.mAppInfo.mIcon !== '')
			this.iconSource = this.mAppInfo.mIcon;
		else
			this.iconSource = 'application-x-executable';

		this.resize();
		this.updateStyle();
	}

	// ~Group: the button leaves the dock box
	destroy(): void {
		this.destroyed = true;
		this.ctx.dock.removeButton(this);
	}

	add(window: GroupWindow): void {
		this.mWindows.push(window);
		this.mWindowsCount.updateState();
		this.mGroupMenu.add(window.mGroupMenuItem);
		this.openGroup = true;

		if (this.mWindowsCount.get() === 1 && !this.mPinned)
			this.ctx.dock.reorderButton(this, -1);

		if (!this.mActive && window.mXfwWindow.isActive())
			this.onWindowActivate(window);

		this.ctx.changed();
	}

	remove(window: GroupWindow): void {
		this.mWindows.pop(window);
		this.mWindowsCount.updateState();
		this.mGroupMenu.remove(window.mGroupMenuItem);

		if (this.mTopWindowIndex >= this.mWindowsCount.get())
			this.mTopWindowIndex = 0;

		if (!this.mWindowsCount.get())
			this.openGroup = false;

		this.ctx.changed();
	}

	activate(timestamp: number): void {
		if (!this.mWindowsCount.get())
			return;

		const groupWindow = this.mWindows.get(this.mTopWindowIndex);

		this.mWindows.forEach(w => {
			if (w !== groupWindow)
				w.activate(timestamp);
		});

		groupWindow.activate(timestamp);
	}

	scrollWindows(timestamp: number, direction: ScrollDirection): void {
		if (this.mPinned && !this.mWindowsCount.get())
			return;

		if (!this.mActive)
			this.mWindows.get(this.mTopWindowIndex)?.activate(timestamp);
		else {
			if (direction === 'up')
				this.mTopWindowIndex = (this.mTopWindowIndex + 1) % this.mWindows.size();
			else if (direction === 'down') {
				const size = this.mWindows.size();
				this.mTopWindowIndex = (this.mTopWindowIndex - 1 + size) % size;
			}
			this.mWindows.get(this.mTopWindowIndex)?.activate(timestamp);
		}
	}

	closeAll(): void {
		this.mWindows.forEach(w => {
			if (!w.getState(XfwWindowState.SkipTasklist))
				this.ctx.xfw.close(w, 0);
		});
	}

	// the image's pixel size follows Dock::mIconSize; the view reads it
	resize(): void {
		// may not yet be initialized
		if (this.ctx.dock.mIconSize === 0)
			return;

		this.ctx.changed();
	}

	updateStyle(): void {
		const count = this.mWindowsCount.get();
		this.visible = this.mPinned || count > 0;

		if (count > 0) {
			if (count === 1 && this.ctx.settings.noWindowsListIfSingle.get())
				this.tooltip = this.mAppInfo.mName;
			else
				this.tooltip = null;

			if (count > 2 && this.ctx.settings.showWindowCount.get())
				this.countMarkup = '<b>' + count + '</b>';
			else
				this.countMarkup = '';
		} else {
			this.tooltip = this.mAppInfo.mName;
		}
		this.ctx.changed();
	}

	electNewTopWindow(): void {
		if (this.mWindows.size() > 0) {
			let newTopWindow: GroupWindow | null;

			if (this.mWindows.size() === 1)
				newTopWindow = this.mWindows.get(0);
			else
				newTopWindow = this.ctx.xfw.mGroupWindows.findIf(e => e[1].mGroup === this);

			if (newTopWindow) this.setTopWindow(newTopWindow);
		}
	}

	onWindowActivate(groupWindow: GroupWindow): void {
		this.mActive = true;
		this.setTopWindow(groupWindow);
		this.ctx.changed();
	}

	onWindowUnactivate(): void {
		this.mActive = false;
		this.ctx.changed();
	}

	setTopWindow(groupWindow: GroupWindow): void {
		this.mTopWindowIndex = this.mWindows.getIndex(groupWindow);
	}

	buildContextMenu(): ContextMenuEntry[] {
		const menu: ContextMenuEntry[] = [];

		if (this.mAppInfo.mGAppInfo !== null) {
			menu.push({ kind: 'check', label: this.mPinned ? 'Pinned to Dock' : 'Pin to Dock', active: this.mPinned, action: 'pin-toggle' });

			menu.push({ kind: 'item', label: 'Edit Launcher...', action: 'edit' });

			const actions = this.mAppInfo.getActions() ?? [];
			if (actions.length) {
				menu.push({ kind: 'separator' });
				for (const action of actions)
					menu.push({ kind: 'item', label: this.mAppInfo.mGAppInfo.actionNames.get(action) ?? 'Unnamed', action: 'launch-action', value: action });
			}

			menu.push({ kind: 'separator' });
			menu.push({ kind: 'item', label: 'Close All', action: 'close-all' });
		} else {
			if (this.mPinned) {
				// when a pinned app loses its icon (typically the app is uninstalled) the user may want to remove it from the dock
				menu.push({ kind: 'item', label: 'Remove', action: 'remove' });
			} else {
				// we weren't able to find a launcher for this app, let the user set it manually
				menu.push({ kind: 'item', label: 'Select Launcher...', action: 'select-launcher' });
				menu.push({ kind: 'item', label: 'Create Launcher...', action: 'create-launcher' });
			}
		}

		return menu;
	}

	// the "toggled" handler of the Pin to Dock check item
	pinToggled(): Promise<void> {
		this.mPinned = !this.mPinned;
		if (!this.mPinned)
			this.updateStyle();
		return this.ctx.dock.savePinned();
	}

	// the "activate" handler of Remove
	async removePinned(): Promise<void> {
		this.mPinned = false;
		await this.ctx.dock.savePinned();
		this.ctx.dock.drawGroups();
	}

	// onButtonPress opens the context menu only for a group with windows or
	// a pinned one
	hasContextMenu(): boolean {
		return this.mWindowsCount.get() > 0 || this.mPinned;
	}

	onButtonRelease(button: number, shift: boolean, time: number): void {
		if (button === GDK_BUTTON_MIDDLE) {
			switch (this.ctx.settings.middleButtonBehavior.get()) {
				case MiddleButtonBehavior.CloseAll:
					this.closeAll();
					break;
				case MiddleButtonBehavior.LaunchNew:
					this.mAppInfo.launch();
					break;
				case MiddleButtonBehavior.DoNothing:
					break;
			}
		} else if (shift || (this.mPinned && !this.mWindowsCount.get()))
			this.mAppInfo.launch();
		else if (this.mActive) {
			this.mWindows.forEach(w => {
				if (!w.getState(XfwWindowState.Minimized))
					w.minimize();
			});
		} else
			this.activate(time);
	}

	// onDragMotion for a drag that is not a docklike group (a file from a
	// file manager): the top window is activated; true when the view should
	// open the window list (onMouseEnter) if it is not shown
	onForeignDragMotion(time: number): boolean {
		if (this.mWindowsCount.get()) {
			const groupWindow = this.mWindows.get(this.mTopWindowIndex);
			groupWindow.activate(time);
			return true;
		}
		return false;
	}

	// onDragDataReceived: the selection data carries the moving Group*
	onDragDataReceived(moving: Group): Promise<void> {
		return this.ctx.dock.moveButton(moving, this);
	}
}

// the cairo operations of onDraw
export type IndicatorPaint =
	| { kind: 'rect'; x: number; y: number; width: number; height: number; fill: IndicatorFill }
	| { kind: 'arc'; x: number; y: number; radius: number; fill: IndicatorFill };
export type IndicatorFill =
	| { type: 'solid'; rgba: GdkRGBA }
	| { type: 'linear'; x0: number; y0: number; x1: number; y1: number; stops: [number, GdkRGBA][] }
	| { type: 'radial'; x: number; y: number; r0: number; r1: number; stops: [number, GdkRGBA][] };

export interface IndicatorInput {
	width: number;
	height: number;
	active: boolean;
	windowsCount: number;
	indicatorStyle: number;
	inactiveIndicatorStyle: number;
	indicatorOrientation: number;
	// Settings::indicatorColorFromTheme: the GtkMenu's normal "color"
	colorFromTheme: GdkRGBA | null;
	indicatorColor: GdkRGBA;
	inactiveColor: GdkRGBA;
	// xfce_panel_plugin_get_mode and get_screen_position
	mode: number;
	screenPosition: number;
}

// Group::onDraw. Each cairo_rectangle and cairo_arc path is filled on its
// own; the C fills two rectangles of one path together, the same pixels.
export function groupIndicator(input: IndicatorInput): IndicatorPaint[] {
	const w = input.width;
	const h = input.height;
	const ops: IndicatorPaint[] = [];
	const count = input.windowsCount;

	const rgba = input.colorFromTheme ?? (input.active ? input.indicatorColor : input.inactiveColor);
	const solid: IndicatorFill = { type: 'solid', rgba };
	const rect = (x: number, y: number, width: number, height: number, fill: IndicatorFill = solid) => ops.push({ kind: 'rect', x, y, width, height, fill });
	const round = Math.round;

	const BAR_WEIGHT = Math.fround(0.935);
	// BAR_WEIGHT is a float: h * BAR_WEIGHT and h * (1 - BAR_WEIGHT) are
	// float products before round () widens them
	const fw = (n: number) => Math.fround(Math.fround(n) * BAR_WEIGHT);
	const fiw = (n: number) => Math.fround(Math.fround(n) * Math.fround(1 - BAR_WEIGHT));
	const DOT_RADIUS = h * 0.065;
	const CIRCLE_WEIGHT = 0.0375;

	let orientation = input.indicatorOrientation;
	// Orientation based on panel mode and position
	// Mimics Windows 10 style, indicator stays on outside
	if (orientation === IndicatorOrientation.Automatic) {
		if (input.mode === 1 || input.mode === 2) {
			if (screenPositionIsLeft(input.screenPosition))
				orientation = IndicatorOrientation.Left;
			else if (screenPositionIsRight(input.screenPosition))
				orientation = IndicatorOrientation.Right;
		} else {
			if (screenPositionIsTop(input.screenPosition))
				orientation = IndicatorOrientation.Top;
			else if (screenPositionIsBottom(input.screenPosition))
				orientation = IndicatorOrientation.Bottom;
		}
	}

	let indicatorStyle = input.inactiveIndicatorStyle;
	if (input.active)
		indicatorStyle = input.indicatorStyle;

	const B = IndicatorOrientation.Bottom, R = IndicatorOrientation.Right, T = IndicatorOrientation.Top, L = IndicatorOrientation.Left;

	switch (indicatorStyle) {
		case IndicatorStyle.None:
			break;

		case IndicatorStyle.Bars: {
			if (count > 0) {
				if (orientation === B)
					rect(0, round(fw(h)), w, h - round(fw(h)));
				else if (orientation === R)
					rect(round(fw(w)), 0, w - round(fw(w)), h);
				else if (orientation === T)
					rect(0, 0, w, round(fiw(h)));
				else if (orientation === L)
					rect(0, 0, round(fiw(w)), h);
			}

			if (count > 1) {
				let pat0: number;
				let pat: IndicatorFill;
				const black = (alpha: number): GdkRGBA => ({ red: 0, green: 0, blue: 0, alpha });
				const stops: [number, GdkRGBA][] = [[0.0, black(0.45)], [0.1, black(0.35)], [0.3, black(0.15)]];

				if (orientation === B || orientation === T) {
					pat0 = Math.trunc(w * 0.88);
					pat = { type: 'linear', x0: pat0, y0: 0, x1: w, y1: 0, stops };
				} else {
					pat0 = Math.trunc(h * 0.90);
					pat = { type: 'linear', x0: 0, y0: pat0, x1: 0, y1: h, stops };
				}

				if (orientation === B)
					rect(pat0, round(fw(h)), w - pat0, round(fiw(h)), pat);
				else if (orientation === R)
					rect(round(fw(w)), pat0, round(fiw(w)), h - pat0, pat);
				else if (orientation === T)
					rect(pat0, 0, w - pat0, round(fiw(h)), pat);
				else if (orientation === L)
					rect(0, pat0, round(fiw(w)), h - pat0, pat);
			}
			break;
		}

		case IndicatorStyle.Ciliora: {
			if (count > 0) {
				let offset = 0;

				if (count > 1) {
					if (orientation === B || orientation === T)
						offset = 2 * (round(fiw(h)));
					else
						offset = (2 * (round(fiw(w))));
				}

				if (orientation === B)
					rect(0, round(fw(h)), w - offset, round(fiw(h)));
				else if (orientation === R)
					rect(round(fw(w)), 0, round(fiw(w)), h - offset);
				else if (orientation === T)
					rect(0, 0, w - offset, round(fiw(h)));
				else if (orientation === L)
					rect(0, 0, round(fiw(w)), h - offset);
			}

			if (count > 1) {
				let size: number;

				if (orientation === B || orientation === T)
					size = round(fiw(h));
				else
					size = round(fiw(w));

				if (orientation === B)
					rect(w - size, round(fw(h)), size, size);
				else if (orientation === R)
					rect(round(fw(w)), h - size, size, size);
				else if (orientation === T)
					rect(w - size, 0, size, size);
				else if (orientation === L)
					rect(0, h - size, size, size);
			}
			break;
		}

		case IndicatorStyle.Circles: {
			if (count > 0) {
				if (count > 1) {
					let x0 = 0, y0 = 0, x1 = 0, y1 = 0, radius = 0;

					if (orientation === B) {
						radius = h * CIRCLE_WEIGHT;
						x0 = (w / 2) - radius * 1.5;
						x1 = (w / 2) + radius * 1.5;
						y0 = y1 = h - radius;
					} else if (orientation === R) {
						radius = w * CIRCLE_WEIGHT;
						y0 = (h / 2) - radius * 1.5;
						y1 = (h / 2) + radius * 1.5;
						x0 = x1 = w - radius;
					} else if (orientation === T) {
						radius = h * CIRCLE_WEIGHT;
						x0 = (w / 2) - radius * 1.5;
						x1 = (w / 2) + radius * 1.5;
						y0 = y1 = radius;
					} else if (orientation === L) {
						radius = w * CIRCLE_WEIGHT;
						y0 = (h / 2) - radius * 1.5;
						y1 = (h / 2) + radius * 1.5;
						x0 = x1 = radius;
					}

					ops.push({ kind: 'arc', x: x0, y: y0, radius, fill: solid });
					ops.push({ kind: 'arc', x: x1, y: y1, radius, fill: solid });
				} else {
					let x = 0, y = 0, radius = 0;

					if (orientation === B) {
						radius = h * CIRCLE_WEIGHT;
						x = (w / 2);
						y = h - radius;
					} else if (orientation === R) {
						radius = w * CIRCLE_WEIGHT;
						x = w - radius;
						y = (h / 2);
					} else if (orientation === T) {
						radius = h * CIRCLE_WEIGHT;
						x = (w / 2);
						y = radius;
					} else if (orientation === L) {
						radius = w * CIRCLE_WEIGHT;
						x = radius;
						y = (h / 2);
					}

					ops.push({ kind: 'arc', x, y, radius, fill: solid });
				}
			}
			break;
		}

		case IndicatorStyle.Dots: {
			if (count > 0) {
				const dot = (x: number, y: number) => ops.push({ kind: 'arc', x, y, radius: DOT_RADIUS, fill: { type: 'radial', x, y, r0: 0, r1: DOT_RADIUS, stops: [[0.4, rgba], [1, rgba]] } });
				if (count > 1) {
					let x0 = 0, y0 = 0, x1 = 0, y1 = 0;

					if (orientation === B) {
						x0 = (w / 2) - DOT_RADIUS * 1.3;
						x1 = (w / 2) + DOT_RADIUS * 1.3;
						y0 = y1 = h * 0.99;
					} else if (orientation === R) {
						y0 = (h / 2) - DOT_RADIUS * 1.3;
						y1 = (h / 2) + DOT_RADIUS * 1.3;
						x0 = x1 = w * 0.99;
					} else if (orientation === T) {
						x0 = (w / 2) - DOT_RADIUS * 1.3;
						x1 = (w / 2) + DOT_RADIUS * 1.3;
						y0 = y1 = h * 0.01;
					} else if (orientation === L) {
						y0 = (h / 2) - DOT_RADIUS * 1.3;
						y1 = (h / 2) + DOT_RADIUS * 1.3;
						x0 = x1 = w * 0.01;
					}

					dot(x0, y0);
					dot(x1, y1);
				} else {
					let x = 0, y = 0;

					if (orientation === B) {
						x = (w / 2);
						y = h * 0.99;
					} else if (orientation === R) {
						x = w * 0.99;
						y = (h / 2);
					} else if (orientation === T) {
						x = (w / 2);
						y = h * 0.01;
					} else if (orientation === L) {
						x = w * 0.01;
						y = (h / 2);
					}

					dot(x, y);
				}
			}
			break;
		}

		case IndicatorStyle.Rects: {
			if (count > 0) {
				let vw: number;

				if (orientation === B || orientation === T)
					vw = w;
				else
					vw = h;

				if (count > 1) {
					const space = Math.floor(vw / 4.5);
					let sep = Math.trunc(vw / 11);
					sep = Math.max(sep - (sep % 2) + (vw % 2), 2);

					if (orientation === B) {
						rect(w / 2 - sep / 2 - space, round(fw(h)), space, round(fiw(h)));
						rect(w / 2 + sep / 2, round(fw(h)), space, round(fiw(h)));
					} else if (orientation === R) {
						rect(round(fw(w)), h / 2 - sep / 2 - space, round(fiw(w)), space);
						rect(round(fw(w)), h / 2 + sep / 2, round(fiw(w)), space);
					} else if (orientation === T) {
						rect(w / 2 - sep / 2 - space, 0, space, round(fiw(h)));
						rect(w / 2 + sep / 2, 0, space, round(fiw(h)));
					} else if (orientation === L) {
						rect(0, h / 2 - sep / 2 - space, round(fiw(w)), space);
						rect(0, h / 2 + sep / 2, round(fiw(w)), space);
					}
				} else {
					let space = Math.floor(vw / 4.5);
					space = space + (space % 2) + (vw % 2);
					const start = Math.trunc((vw - space) / 2);

					if (orientation === B)
						rect(start, round(fw(h)), space, round(fiw(h)));
					else if (orientation === R)
						rect(round(fw(w)), start, round(fiw(w)), space);
					else if (orientation === T)
						rect(start, 0, space, round(fiw(h)));
					else if (orientation === L)
						rect(0, start, round(fiw(w)), space);
				}
			}
			break;
		}
	}
	return ops;
}
