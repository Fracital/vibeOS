// xfce4-docklike-plugin 0.5.1: the GTK half of Dock.cpp (mBox), Group.cpp
// (the button, its input callbacks, hover timers, drag and onDraw),
// GroupMenu.cpp (the popup window), GroupMenuItem.cpp (the window rows),
// the libxfce4windowingui 4.20.7 xfw_window_action_menu_new menu and
// Plugin::aboutDialog. The worker half is DocklikePlugin. GPL-3.0-or-later.
//
// GtkOverlay is not in vgtk: the window_count label is placed over the
// image by absolute positioning, with pointer events passed through as
// gtk_overlay_set_overlay_pass_through does.
import { GtkBox, GtkButton, GtkCheckMenuItem, GtkCssProvider, GtkDialog, GtkFileChooserDialog, GtkGrid, GtkImage, GtkLabel, GtkMenu, GtkMenuItem, GtkSeparator, GtkWindow, GTK_STYLE_PROVIDER_PRIORITY_USER, gtkStyleContextAddProviderForScreen, gtkStyleContextRemoveProviderForScreen } from '../../../../vgtk/index.ts';
import type { MonitorInfo } from '../../../../vgtk/display.ts';
import type { GuestFileEntry } from '../../../../vgtk/platform/choosers.ts';
import type { DockGroupState, DockMenuItemState, DockSettingName, DockState } from './docklike.ts';
import { GDK_BUTTON_MIDDLE, GDK_BUTTON_PRIMARY, GDK_BUTTON_SECONDARY, groupIndicator, type IndicatorPaint } from './group.ts';
import { arrowType, menuOrientation, menuThreshold, pointerDistance, positionWidget, updatePosition, type Rect } from './group-menu.ts';
import { Idle, Timeout } from './helpers.ts';
import { rgbaParse, rgbaToCss } from './rgba.ts';
import { DocklikeSettingsDialog } from './settings-dialog.view.ts';
import { XfwWindowActionMenu } from '../../xfw/xfw-window-action-menu.view.ts';
import { gtkShowAboutDialog } from '../../vgtk-panel/xfce-panel-convenience.view.ts';

export interface DocklikeHost {
	send(event: string, args: unknown[]): void;
	// display.mountPopup on the panel's monitor
	mountPopup(id: string, element: HTMLElement): (() => void) | null;
	monitor(): MonitorInfo | undefined;
	// xfce_panel_plugin_register_menu: the panel stays shown while a menu is up
	menuShown(active: boolean): void;
	presentDialog(dialog: GtkDialog): void;
	// ViewContext.mountTransient, for the about dialog that hides between uses
	mountDialog?(dialog: GtkDialog): () => void;
	// the Select Launcher chooser's folder listing (plugin-file-list)
	requestFolder(path: string, generation: number): void;
}

// the wrapper-2.0 process of each Docklike plugin, by unique id, which
// owns its gtk_show_about_dialog
const wrapperProcesses = new Map<number, object>();

const escapeMarkup = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]!));

const docklikeCss = `
[name="docklike-plugin"] {
	height: 100%;
	max-height: 100%;
	align-items: stretch;
	box-sizing: border-box;
}
[name="docklike-plugin"] > button.group,
.vgtk-theme [name="docklike-plugin"] > button.group {
	height: 100% !important;
	max-height: 100% !important;
	min-height: 0 !important;
	min-width: 26px !important;
	padding: 0 4px !important;
	margin: 0 !important;
	box-sizing: border-box !important;
	display: inline-flex !important;
	align-items: center !important;
	justify-content: center !important;
	overflow: hidden;
}
[name="docklike-plugin"] > button.group img,
.vgtk-theme [name="docklike-plugin"] > button.group img {
	width: 18px !important;
	height: 18px !important;
	max-width: 18px !important;
	max-height: 18px !important;
	object-fit: contain;
	display: block;
}
.xfce-docklike-window,
.vgtk-theme .xfce-docklike-window {
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #eeeeec)) !important;
	line-height: 1.35;
	box-sizing: border-box;
}
.xfce-docklike-window .menu,
.vgtk-theme .xfce-docklike-window .menu {
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #eeeeec)) !important;
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #2f343f));
	border: 1px solid var(--vgtk-color-borders, rgba(255, 255, 255, 0.14));
	border-radius: 3px;
	padding: 3px;
	box-sizing: border-box;
}
.xfce-docklike-window .menu_item,
.vgtk-theme .xfce-docklike-window .menu_item {
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #eeeeec)) !important;
	border-radius: 2px;
	cursor: default;
}
.xfce-docklike-window .menu_item .g-grid,
.vgtk-theme .xfce-docklike-window .menu_item .g-grid {
	align-items: center;
}
.xfce-docklike-window .menu_item .title,
.vgtk-theme .xfce-docklike-window .menu_item .title {
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #eeeeec)) !important;
	font-weight: 400;
}
.xfce-docklike-window .menu_item .title b,
.vgtk-theme .xfce-docklike-window .menu_item .title b {
	font-weight: 600;
	color: inherit !important;
}
.xfce-docklike-window .menu_item .g-button,
.vgtk-theme .xfce-docklike-window .menu_item .g-button {
	color: inherit !important;
	display: inline-flex !important;
	align-items: center !important;
	justify-content: center !important;
	line-height: 0 !important;
	min-width: 22px !important;
	min-height: 22px !important;
	padding: 2px !important;
	box-sizing: border-box !important;
	opacity: 0.78;
}
.xfce-docklike-window .menu_item .g-button > *,
.vgtk-theme .xfce-docklike-window .menu_item .g-button > * {
	display: block;
	margin: 0;
}
.xfce-docklike-window .menu_item .g-button:hover,
.vgtk-theme .xfce-docklike-window .menu_item .g-button:hover {
	opacity: 1;
}
`;

function ensureDocklikeStyle(doc: Document | null): void {
	const head = doc?.head;
	if (!head || typeof head.querySelector !== 'function') return;
	if (head.querySelector('style[data-xfce-docklike-css]')) return;
	const style = doc.createElement('style');
	style.setAttribute('data-xfce-docklike-css', '');
	style.textContent = docklikeCss;
	head.append(style);
}

// GDK button numbers from DOM ones
const gdkButton = (button: number) => button === 0 ? GDK_BUTTON_PRIMARY : button === 1 ? GDK_BUTTON_MIDDLE : button === 2 ? GDK_BUTTON_SECONDARY : button + 1;

// cairo_fill of the onDraw paths
export function paintIndicator(ctx: CanvasRenderingContext2D, ops: readonly IndicatorPaint[]): void {
	for (const op of ops) {
		const fill = op.fill;
		if (fill.type === 'solid') ctx.fillStyle = rgbaToCss(fill.rgba);
		else {
			const gradient = fill.type === 'linear'
				? ctx.createLinearGradient(fill.x0, fill.y0, fill.x1, fill.y1)
				: ctx.createRadialGradient(fill.x, fill.y, fill.r0, fill.x, fill.y, fill.r1);
			for (const [offset, rgba] of fill.stops) gradient.addColorStop(offset, rgbaToCss(rgba));
			ctx.fillStyle = gradient;
		}
		ctx.beginPath();
		if (op.kind === 'rect') ctx.rect(op.x, op.y, op.width, op.height);
		else ctx.arc(op.x, op.y, op.radius, 0, 2 * Math.PI);
		ctx.fill();
	}
}

// GroupMenuItem's GtkEventBox: icon, title, close button and preview
class DockMenuItemView extends GtkBox {
	private readonly grid: GtkGrid;
	private readonly icon: GtkImage;
	private readonly label: GtkLabel;
	private readonly preview: GtkImage;
	state!: DockMenuItemState;

	constructor(private readonly group: DockGroupView, state: DockMenuItemState) {
		super({ visible: true, orientation: 'vertical' });
		this.addCssClass('menu_item');
		this.grid = new GtkGrid({ visible: true, 'column-spacing': 6 });
		this.add(this.grid);
		this.icon = new GtkImage({ visible: true, 'pixel-size': 16 });
		this.icon.addCssClass('icon');
		this.grid.attach(this.icon, 0, 0, 1, 1);
		this.label = new GtkLabel({ visible: true, label: '', xalign: 0, ellipsize: 'end', 'width-chars': 26 });
		this.label.addCssClass('title');
		this.grid.attach(this.label, 1, 0, 1, 1);
		const close = new GtkButton({ visible: true, relief: 'none' });
		close.add(new GtkImage({ visible: true, 'icon-name': 'window-close', 'pixel-size': 16 }));
		this.grid.attach(close, 2, 0, 1, 1);
		this.preview = new GtkImage({ visible: false });
		this.preview.addCssClass('preview');
		this.grid.attach(this.preview, 0, 1, 3, 1);

		this.connect('button-press-event', (_: unknown, event: PointerEvent) => {
			if ((event.target as Element | null)?.closest('.g-button') === close.element) return false;
			const button = gdkButton(event.button);
			if (button === GDK_BUTTON_PRIMARY)
				this.group.host.send('activate-window', [this.state.windowId]);
			else if (button === GDK_BUTTON_SECONDARY)
				this.group.windowMenu(this.state, event);
			event.preventDefault();
			return true;
		});
		this.element.addEventListener('contextmenu', event => { event.preventDefault(); event.stopPropagation(); });
		this.connect('enter-notify-event', (_: unknown, event: PointerEvent) => {
			if (event.buttons & 1)
				this.group.host.send('activate-window', [this.state.windowId]);
			this.addCssClass('hover_menu_item');
			this.paintHover(true);
			return true;
		});
		this.connect('leave-notify-event', () => {
			this.removeCssClass('hover_menu_item');
			this.paintHover(false);
			return true;
		});
		close.connect('clicked', () => this.group.host.send('close-window', [this.state.windowId]));
		this.update(state);
	}

	// DEFAULT_THEME: grid padding 4px, preview margin 2px 0, and
	// .hover_menu_item alpha (@menu_item_color_hover, 0.2)
	private paintHover(hover: boolean): void {
		this.element.style.backgroundColor = hover && this.group.dock.defaultTheme() ? 'color-mix(in srgb, currentColor 20%, transparent)' : '';
	}

	private lastShowPreviews?: boolean;
	private lastDefaultTheme?: boolean;

	update(state: DockMenuItemState): void {
		const prev = this.state;
		this.state = state;
		if (!prev || prev.iconUrl !== state.iconUrl) this.icon.setProperty('src', state.iconUrl);
		if (!prev || prev.label !== state.label || prev.labelStyle !== state.labelStyle) {
			if (state.labelStyle === 'bold') this.label.setMarkup('<b>' + escapeMarkup(state.label) + '</b>');
			else if (state.labelStyle === 'italic') this.label.setMarkup('<i>' + escapeMarkup(state.label) + '</i>');
			else {
				this.label.setProperty('use-markup', false);
				this.label.setText(state.label);
			}
		}
		if (!prev || prev.activeMenuItem !== state.activeMenuItem) {
			if (state.activeMenuItem) this.addCssClass('active_menu_item');
			else this.removeCssClass('active_menu_item');
		}
		const showPreviews = this.group.dock.state.settings.showPreviews;
		if (this.lastShowPreviews !== showPreviews) {
			this.lastShowPreviews = showPreviews;
			this.preview.setVisible(showPreviews);
		}
		const theme = this.group.dock.defaultTheme();
		if (this.lastDefaultTheme !== theme) {
			this.lastDefaultTheme = theme;
			this.grid.element.style.margin = theme ? '0px' : '';
			this.grid.element.style.padding = theme ? '4px' : '';
			this.preview.element.style.margin = theme ? '2px 0px' : '';
		}
	}
}

// GroupMenu: a GTK_WINDOW_POPUP with the item box
class DockGroupMenuView {
	readonly window: GtkWindow;
	readonly box: GtkBox;
	mVisible = false;
	mMouseHover = false;
	private readonly mPopupIdle = new Idle();
	private readonly items = new Map<string, DockMenuItemView>();
	private unmount: (() => void) | null = null;
	// gtk_window_get_position and get_size keep the last values while hidden
	rect: Rect = { x: 0, y: 0, width: 1, height: 1 };

	constructor(private readonly group: DockGroupView) {
		this.window = new GtkWindow({ type: 'popup', decorated: false, visible: false, 'default-width': 1, 'default-height': 1 });
		this.window.addCssClass('xfce-docklike-window');
		// GtkWindow applies default-width/height (1px) as inline width/height;
		// clear them so the popup sizes to its menu items instead of clipping to 1px.
		this.window.element.style.width = 'max-content';
		this.window.element.style.height = 'auto';
		this.box = new GtkBox({ visible: true, orientation: 'vertical', spacing: 0 });
		this.box.addCssClass('menu');
		// the theme's menu node paints @menu_bgcolor, the GtkMenu background
		this.box.element.classList.add('g-menu');
		this.box.element.style.minWidth = '180px';
		this.box.element.style.boxShadow = '0 2px 8px rgba(0, 0, 0, 0.28)';
		this.window.add(this.box);

		this.mPopupIdle.setup(() => {
			this.popup();
			return false;
		});

		this.window.connect('enter-notify-event', () => {
			this.mMouseHover = true;
			// updatePreview draws nothing without ENABLE_X11
			return true;
		});
		// pointerleave does not fire for moves into children, the
		// GDK_NOTIFY_INFERIOR case the C returns early for
		this.window.connect('leave-notify-event', () => {
			this.group.setMouseLeaveTimeout();
			this.mMouseHover = false;
			return true;
		});
		this.window.element.addEventListener('wheel', event => {
			event.preventDefault();
			this.group.scroll(event);
		}, { passive: false });
	}

	private lastDefaultTheme?: boolean;

	// add () and remove (): the box children follow the worker's list; a
	// shown window is repositioned, and hidden below the threshold
	update(state: DockGroupState): void {
		const before = [...this.items.keys()].join('\n');
		const live = new Set(state.items.map(item => item.windowId));
		for (const [id, view] of this.items) if (!live.has(id)) {
			view.destroy();
			this.items.delete(id);
		}
		for (const item of state.items) {
			let view = this.items.get(item.windowId);
			if (view) view.update(item);
			else {
				view = new DockMenuItemView(this.group, item);
				this.items.set(item.windowId, view);
				this.box.packStart(view, false, true);
			}
		}
		const after = state.items.map(item => item.windowId).join('\n');
		const changed = before !== after;
		if (changed) state.items.forEach((item, i) => this.box.reorderChild(this.items.get(item.windowId)!, i));
		const theme = this.group.dock.defaultTheme();
		if (this.lastDefaultTheme !== theme) {
			this.lastDefaultTheme = theme;
			Object.assign(this.box.element.style, theme ? { margin: '0px', padding: '3px' } : { margin: '', padding: '' });
		}
		if (changed && state.windowsCount < menuThreshold(this.group.dock.state.settings.noWindowsListIfSingle))
			this.window.hide();
		if (changed && this.mVisible)
			this.mPopupIdle.start();
	}

	popup(): void {
		const state = this.group.state;
		if (state.windowsCount < menuThreshold(this.group.dock.state.settings.noWindowsListIfSingle)) return;
		this.mVisible = true;

		this.updateOrientation();

		if (!this.unmount) this.unmount = this.group.host.mountPopup('docklike-menu-' + this.group.dock.uniqueId + '-' + state.key, this.window.element);
		const element = this.window.element;
		element.style.position = 'fixed';
		element.style.visibility = 'hidden';
		this.window.show();
		const size = element.getBoundingClientRect();
		const button = this.group.button.element.getBoundingClientRect();
		const monitor = this.group.host.monitor() ?? { x: 0, y: 0, width: innerWidth, height: innerHeight };
		const dock = this.group.dock.element.getBoundingClientRect();
		const requisition = { width: Math.round(size.width), height: Math.round(size.height) };
		const attach = { x: Math.round(button.left), y: Math.round(button.top), width: Math.round(button.width), height: Math.round(button.height) };
		const arrow = arrowType(this.group.dock.state.screenPosition, { x: dock.left, y: dock.top }, monitor);
		const { x: wx, y: wy } = positionWidget(attach, requisition, arrow, monitor);
		let x = wx;
		let y = wy;
		if (this.group.dock.state.mode === 0) {
			// Match upstream xfce4-docklike-plugin (xfce_panel_plugin_position_widget):
			// flush (0px gap) against the panel edge so moving into the popup never crosses empty space.
			const panelEdge = this.group.dock.element.closest('.xfce4-panel')?.getBoundingClientRect() ?? dock;
			const minX = monitor.x;
			const maxX = Math.max(minX, monitor.x + monitor.width - requisition.width);
			x = Math.min(Math.max(attach.x, minX), maxX);
			if (arrow === 'down') y = Math.min(Math.round(panelEdge.bottom), monitor.y + monitor.height - requisition.height);
			else if (arrow === 'up') y = Math.max(monitor.y, Math.round(panelEdge.top) - requisition.height);
		} else {
			({ x, y } = updatePosition(wx, wy, requisition, attach, this.group.dock.state.mode, monitor));
		}
		element.style.left = x + 'px';
		element.style.top = y + 'px';
		element.style.visibility = '';
		this.rect = { x, y, ...requisition };
	}

	updateOrientation(): void {
		this.box.setProperty('orientation', menuOrientation(this.group.dock.state.settings.showPreviews, this.group.dock.state.mode));
	}

	hide(): void {
		this.mVisible = false;
		this.window.hide();
	}

	getPointerDistance(): number {
		const pointer = this.group.dock.pointer;
		return pointerDistance(this.rect, pointer.x, pointer.y);
	}

	destroy(): void {
		this.mPopupIdle.stop();
		this.unmount?.();
		this.unmount = null;
		this.window.destroy();
	}
}

// Group's GtkButton
class DockGroupView {
	readonly button: GtkButton;
	private readonly image: GtkImage;
	private readonly label: GtkLabel;
	private readonly canvas: HTMLCanvasElement;
	private readonly resizeObserver: ResizeObserver;
	readonly menu: DockGroupMenuView;
	private readonly mLeaveTimeout = new Timeout();
	private readonly mMenuShowTimeout = new Timeout();
	private mTolerablePointerDistance = 0;
	private mContextMenu: GtkMenu | null = null;
	mWindowMenuShown = false;
	state: DockGroupState;

	constructor(readonly dock: DocklikeView, state: DockGroupState) {
		this.state = state;
		this.host = dock.host;
		this.button = new GtkButton({ visible: state.visible, relief: 'none' });
		this.image = new GtkImage({ visible: true, valign: 'center' });
		this.label = new GtkLabel({ visible: true, label: '', 'use-markup': true, halign: 'start', valign: 'start' });
		const overlay = new GtkBox({ visible: true, orientation: 'horizontal' });
		overlay.element.style.position = 'relative';
		overlay.packStart(this.image, true, true);
		overlay.add(this.label);
		Object.assign(this.label.element.style, { position: 'absolute', left: '0', top: '0', pointerEvents: 'none' });
		this.button.add(overlay);
		this.button.addCssClass('flat');
		this.button.addCssClass('group');
		this.label.addCssClass('window_count');
		this.button.element.style.position = 'relative';
		Object.assign(this.button.element.style, {
			height: '100%',
			maxHeight: '100%',
			minHeight: '0',
			padding: '0 4px',
			margin: '0',
			boxSizing: 'border-box',
		});
		this.canvas = document.createElement('canvas');
		Object.assign(this.canvas.style, { position: 'absolute', left: '0', top: '0', width: '100%', height: '100%', pointerEvents: 'none' });
		this.button.element.append(this.canvas);
		this.resizeObserver = new ResizeObserver(entries => {
			const rect = entries[0]?.contentRect;
			const nextSize = rect ? `${Math.round(rect.width)}x${Math.round(rect.height)}` : '';
			if (nextSize && nextSize === this.lastObservedSize) return;
			this.lastObservedSize = nextSize;
			this.dock.queueDraw(this);
		});
		this.resizeObserver.observe(this.button.element);
		this.menu = new DockGroupMenuView(this);

		this.mLeaveTimeout.setup(40, () => {
			const distance = this.menu.getPointerDistance();

			if (distance >= this.mTolerablePointerDistance) {
				this.onMouseLeave();
				return false;
			}

			this.mTolerablePointerDistance -= 10;
			return true;
		});

		this.mMenuShowTimeout.setup(90, () => {
			this.onMouseEnter();
			return false;
		});

		//--------------------------------------------------

		this.button.connect('button-press-event', (_: unknown, event: PointerEvent) => {
			const button = gdkButton(event.button);
			if (button !== GDK_BUTTON_SECONDARY && event.ctrlKey)
				this.dock.beginDrag(this, event);

			if (event.ctrlKey) {
				this.menu.hide();
				return false;
			}

			event.preventDefault();
			this.onButtonPress(button);
			return true;
		});

		this.button.connect('button-release-event', (_: unknown, event: PointerEvent) => {
			const button = gdkButton(event.button);
			if (this.dock.dragging) return true;
			if (button !== GDK_BUTTON_PRIMARY && button !== GDK_BUTTON_MIDDLE)
				return false;
			this.host.send('release', [this.state.key, button, event.shiftKey]);
			return true;
		});
		// the button-press handler stops GTK's own menu for a group; Ctrl+right-click reaches the panel plugin menu
		this.button.element.addEventListener('contextmenu', event => { if (!event.ctrlKey) { event.preventDefault(); event.stopPropagation(); } });
		// GtkButton "clicked" never runs: the press handler returns TRUE
		this.button.element.addEventListener('click', event => event.stopPropagation());

		this.button.element.addEventListener('wheel', event => {
			event.preventDefault();
			this.scroll(event);
		}, { passive: false });

		// drag-motion of a foreign drag (a file from a file manager)
		this.button.element.addEventListener('dragover', event => {
			if (this.dock.dragging) return;
			this.host.send('foreign-drag', [this.state.key]);
			if (this.state.windowsCount && !this.menu.mVisible)
				this.onMouseEnter();
		});

		this.button.connect('enter-notify-event', () => {
			this.button.addCssClass('hover_group');
			this.mLeaveTimeout.stop();
			this.mMenuShowTimeout.start();
			// the preview timeouts draw nothing without ENABLE_X11
			return false;
		});

		this.button.connect('leave-notify-event', () => {
			this.button.removeCssClass('hover_group');
			this.mMenuShowTimeout.stop();

			if (this.state.pinned && !this.state.windowsCount)
				this.onMouseLeave();
			else
				this.setMouseLeaveTimeout();
			return false;
		});

		this.update(state);
	}

	readonly host: DocklikeHost;

	scroll(event: WheelEvent): void {
		const direction = event.deltaY < 0 ? 'up' : event.deltaY > 0 ? 'down' : 'smooth';
		this.host.send('scroll', [this.state.key, direction]);
	}

	private initialized = false;
	private lastIconSize = 0;
	private lastObservedSize = '';
	private lastDrawKey = '';

	invalidateDraw(): void {
		this.lastDrawKey = '';
		this.dock.queueDraw(this);
	}

	update(state: DockGroupState, forceDraw = false): boolean {
		const prev = this.initialized ? this.state : undefined;
		this.initialized = true;
		this.state = state;
		let layoutChanged = false;
		if (!prev || prev.visible !== state.visible) {
			this.button.setVisible(state.visible);
			layoutChanged = true;
		}
		if (!prev || prev.tooltip !== state.tooltip) this.button.setProperty('tooltip-text', state.tooltip ?? '');
		if (!prev || prev.iconUrl !== state.iconUrl) this.image.setProperty('src', state.iconUrl);
		const iconSize = this.dock.state.iconSize;
		if (iconSize && iconSize !== this.lastIconSize) {
			this.lastIconSize = iconSize;
			this.image.setProperty('pixel-size', iconSize);
			layoutChanged = true;
		}
		if (!prev || prev.countMarkup !== state.countMarkup) {
			if (state.countMarkup) this.label.setMarkup(state.countMarkup);
			else this.label.setText('');
		}
		if (!prev || prev.openGroup !== state.openGroup) {
			if (state.openGroup) this.button.addCssClass('open_group');
			else this.button.removeCssClass('open_group');
		}
		if (!prev || prev.active !== state.active) {
			if (state.active) this.button.addCssClass('active_group');
			else this.button.removeCssClass('active_group');
		}
		this.menu.update(state);
		if (!prev || forceDraw || prev.active !== state.active || prev.windowsCount !== state.windowsCount) {
			this.dock.queueDraw(this);
		}
		return layoutChanged;
	}

	// g_signal_connect_after (mButton, "draw"): the indicator over the button
	draw(measured?: { width: number; height: number }, themeColor?: ReturnType<DocklikeView['themeColor']> | null): void {
		let width: number, height: number;
		if (measured) {
			width = measured.width;
			height = measured.height;
		} else {
			const rect = this.button.element.getBoundingClientRect();
			width = Math.round(rect.width);
			height = Math.round(rect.height);
		}
		if (!width || !height) return;
		const scale = window.devicePixelRatio || 1;
		const settings = this.dock.state.settings;
		const resolvedThemeColor = settings.indicatorColorFromTheme ? (themeColor ?? this.dock.themeColor()) : null;
		const colorKey = resolvedThemeColor
			? rgbaToCss(resolvedThemeColor)
			: rgbaToCss(this.state.active ? settings.indicatorColor : settings.inactiveColor);
		const drawKey = `${width}x${height}@${scale}|${this.state.active ? 1 : 0}|${this.state.windowsCount}|${settings.indicatorStyle}|${settings.inactiveIndicatorStyle}|${settings.indicatorOrientation}|${colorKey}|${this.dock.state.mode}|${this.dock.state.screenPosition}`;
		if (drawKey === this.lastDrawKey) return;
		this.lastDrawKey = drawKey;
		const targetW = Math.max(1, Math.round(width * scale));
		const targetH = Math.max(1, Math.round(height * scale));
		if (this.canvas.width !== targetW) this.canvas.width = targetW;
		if (this.canvas.height !== targetH) this.canvas.height = targetH;
		const ctx = this.canvas.getContext('2d');
		if (!ctx) return;
		ctx.setTransform(scale, 0, 0, scale, 0, 0);
		ctx.clearRect(0, 0, width, height);
		paintIndicator(ctx, groupIndicator({
			width, height, active: this.state.active, windowsCount: this.state.windowsCount,
			indicatorStyle: settings.indicatorStyle, inactiveIndicatorStyle: settings.inactiveIndicatorStyle,
			indicatorOrientation: settings.indicatorOrientation,
			colorFromTheme: resolvedThemeColor,
			indicatorColor: settings.indicatorColor, inactiveColor: settings.inactiveColor,
			mode: this.dock.state.mode, screenPosition: this.dock.state.screenPosition,
		}));
	}

	onMouseEnter(): void {
		for (const group of this.dock.groups.values())
			if (group !== this)
				group.onMouseLeave();

		if (this.mContextMenu === null)
			this.menu.popup();
	}

	onMouseLeave(): void {
		if (!this.menu.mMouseHover && !this.mWindowMenuShown)
			this.menu.hide();
	}

	setMouseLeaveTimeout(): void {
		this.mTolerablePointerDistance = 200;
		this.mLeaveTimeout.start();
	}

	// buildContextMenu, popped up by onButtonPress
	private onButtonPress(button: number): void {
		if (button !== GDK_BUTTON_SECONDARY || !this.state.hasContextMenu) return;
		const menu = new GtkMenu({});
		const key = this.state.key;
		for (const entry of this.state.contextMenu) {
			if (entry.kind === 'separator') {
				menu.append(new GtkSeparator({ visible: true }));
				continue;
			}
			if (entry.kind === 'check') {
				const item = new GtkCheckMenuItem({ visible: true, label: entry.label, active: entry.active });
				item.connect('toggled', () => this.host.send(entry.action, [key]));
				menu.append(item);
				continue;
			}
			const item = new GtkMenuItem({ visible: true, label: entry.label });
			item.connect('activate', () => {
				if (entry.action === 'select-launcher') this.dock.selectLauncher(key);
				else this.host.send(entry.action, entry.value === undefined ? [key] : [key, entry.value]);
			});
			menu.append(item);
		}
		this.mContextMenu = menu;
		this.host.menuShown(true);
		menu.connect('deactivate', () => {
			this.mContextMenu = null;
			this.host.menuShown(false);
			queueMicrotask(() => menu.destroy());
		});
		menu.popupAtWidget(this.button, 'south-west', 'north-west');
		this.menu.hide();
	}

	// GroupMenuItem's button-press-event, GDK_BUTTON_SECONDARY:
	// xfw_window_action_menu_new (xfw/xfw-window-action-menu.view.ts),
	// xfce_panel_plugin_register_menu and gtk_menu_popup_at_pointer
	windowMenu(item: DockMenuItemState, event: PointerEvent): void {
		const menu = new XfwWindowActionMenu(item.actions, this.dock.state.actionIcons, action => this.host.send('window-action', [item.windowId, action]));
		this.host.menuShown(true);
		menu.connect('deactivate', () => {
			this.host.menuShown(false);
			this.mWindowMenuShown = false;
			this.setMouseLeaveTimeout();
			queueMicrotask(() => menu.destroy());
		});
		menu.popupAtPointer(event);
		this.mWindowMenuShown = true;
	}

	// ~Group
	destroy(): void {
		this.mLeaveTimeout.stop();
		this.mMenuShowTimeout.stop();
		this.mContextMenu?.popdown();
		this.resizeObserver.disconnect();
		this.menu.destroy();
		this.button.destroy();
	}
}

// Dock::mBox ("docklike-plugin")
export class DocklikeView extends GtkBox {
	state: DockState;
	readonly groups = new Map<number, DockGroupView>();
	readonly pointer = { x: 0, y: 0 };
	dragging: { source: DockGroupView; target: DockGroupView | null; icon: HTMLElement; unmount: (() => void) | null } | null = null;
	private settingsDialog: DocklikeSettingsDialog | null = null;
	private chooser: GtkFileChooserDialog | null = null;
	private readonly dirtyDraw = new Set<DockGroupView>();
	private drawFrame?: number;
	private lastOrder = '';
	private lastOrientation?: 'horizontal' | 'vertical';
	private lastSpacing?: number;
	private lastSizeRequest = '';
	private lastIndicatorConfig = '';
	private readonly onThemeChanged = () => {
		for (const view of this.groups.values()) view.invalidateDraw();
	};
	private readonly trackPointer = (event: PointerEvent) => {
		this.pointer.x = event.clientX;
		this.pointer.y = event.clientY;
	};

	// Coalesce indicator redraws across all groups into one animation frame so
	// getComputedStyle and getBoundingClientRect run in a single read pass.
	queueDraw(group: DockGroupView): void {
		this.dirtyDraw.add(group);
		if (this.drawFrame !== undefined) return;
		this.drawFrame = requestAnimationFrame(() => {
			this.drawFrame = undefined;
			const pending = [...this.dirtyDraw];
			this.dirtyDraw.clear();
			if (!pending.length) return;
			const themeColor = this.state.settings.indicatorColorFromTheme ? this.themeColor() : null;
			const sizes = pending.map(g => {
				const rect = g.button.element.getBoundingClientRect();
				return { width: Math.round(rect.width), height: Math.round(rect.height) };
			});
			for (let i = 0; i < pending.length; i++) {
				pending[i].draw(sizes[i], themeColor);
			}
		});
	}

	constructor(readonly uniqueId: number, state: DockState, readonly host: DocklikeHost) {
		super({ visible: true, orientation: state.orientation, spacing: state.spacing, name: 'docklike-plugin' });
		ensureDocklikeStyle(this.element.ownerDocument);
		this.state = state;
		document.addEventListener('pointermove', this.trackPointer, true);
		this.element.ownerDocument.addEventListener('vgtk:theme-changed', this.onThemeChanged);
		this.update(state);
	}

	private userCssProvider?: GtkCssProvider;
	private lastThemeFile: string | null = null;

	// DEFAULT_THEME applies when there is no readable gtk.css
	defaultTheme(): boolean {
		return this.state.themeFile === null;
	}

	private syncUserCssProvider(themeFile: string | null): void {
		if (themeFile === this.lastThemeFile) return;
		this.lastThemeFile = themeFile;
		const doc = this.element.ownerDocument;
		if (themeFile !== null) {
			if (!this.userCssProvider) this.userCssProvider = new GtkCssProvider();
			this.userCssProvider.loadFromData(themeFile);
			gtkStyleContextAddProviderForScreen(this.userCssProvider, GTK_STYLE_PROVIDER_PRIORITY_USER, doc);
		} else if (this.userCssProvider) {
			gtkStyleContextRemoveProviderForScreen(this.userCssProvider, doc);
		}
	}

	// the GtkMenu's normal "color" of indicatorColorFromTheme; vgtk menus
	// take the panel's theme scope, so the panel text color stands for it
	themeColor() {
		return rgbaParse(getComputedStyle(this.element).color.replace(/\s+/g, '')) ?? { red: 0, green: 0, blue: 0, alpha: 1 };
	}

	update(state: DockState): boolean {
		this.state = state;
		this.syncUserCssProvider(state.themeFile);
		let layoutChanged = false;
		if (this.lastOrientation !== state.orientation) {
			this.lastOrientation = state.orientation;
			this.setProperty('orientation', state.orientation);
			layoutChanged = true;
		}
		if (this.lastSpacing !== state.spacing) {
			this.lastSpacing = state.spacing;
			this.setProperty('spacing', state.spacing);
			layoutChanged = true;
		}
		const sizeReqKey = `${state.sizeRequest[0]},${state.sizeRequest[1]}`;
		if (this.lastSizeRequest !== sizeReqKey) {
			this.lastSizeRequest = sizeReqKey;
			this.setSizeRequest(state.sizeRequest[0], state.sizeRequest[1]);
			layoutChanged = true;
		}
		const s = state.settings;
		const indicatorConfig = `${state.mode}|${state.screenPosition}|${state.themeFile ?? ''}|${s.indicatorStyle}|${s.inactiveIndicatorStyle}|${s.indicatorOrientation}|${s.indicatorColorFromTheme ? 1 : 0}|${rgbaToCss(s.indicatorColor)}|${rgbaToCss(s.inactiveColor)}`;
		const indicatorConfigChanged = indicatorConfig !== this.lastIndicatorConfig;
		this.lastIndicatorConfig = indicatorConfig;

		const live = new Set(state.groups.map(group => group.key));
		for (const [key, view] of this.groups) if (!live.has(key)) {
			view.destroy();
			this.groups.delete(key);
			layoutChanged = true;
		}
		const nextOrder = state.groups.map(group => group.key).join(',');
		const orderChanged = nextOrder !== this.lastOrder;
		this.lastOrder = nextOrder;
		if (orderChanged) layoutChanged = true;
		state.groups.forEach((group, i) => {
			let view = this.groups.get(group.key);
			if (view) {
				if (view.update(group, indicatorConfigChanged)) layoutChanged = true;
			} else {
				view = new DockGroupView(this, group);
				this.groups.set(group.key, view);
				this.packStart(view.button, false, false);
				layoutChanged = true;
			}
			if (orderChanged) this.reorderChild(view.button, i);
		});
		this.settingsDialog?.updateSettings(state.settings);
		return layoutChanged;
	}

	// gtk_drag_begin_with_coordinates of a Ctrl+press: the drag follows the
	// pointer until release, and Ctrl held over a button cancels it
	beginDrag(source: DockGroupView, event: PointerEvent): void {
		if (this.userCssProvider) {
			gtkStyleContextRemoveProviderForScreen(this.userCssProvider, this.element.ownerDocument);
			this.userCssProvider = undefined;
		}
		this.endDrag();
		// onDragBegin: the group icon at GTK_ICON_SIZE_DND (32)
		const icon = document.createElement('img');
		icon.src = source.state.iconUrl;
		Object.assign(icon.style, { position: 'fixed', width: '32px', height: '32px', pointerEvents: 'none', left: event.clientX + 'px', top: event.clientY + 'px' });
		this.dragging = { source, target: null, icon, unmount: this.host.mountPopup('docklike-drag-' + this.uniqueId, icon) };
		const move = (e: PointerEvent) => {
			const drag = this.dragging;
			if (!drag) return;
			drag.icon.style.left = e.clientX + 'px';
			drag.icon.style.top = e.clientY + 'px';
			const target = this.groupAt(e.clientX, e.clientY);
			if (target !== drag.target) {
				// gtk_drag_highlight / gtk_drag_unhighlight
				drag.target?.button.element.classList.remove('drop-active');
				target?.button.element.classList.add('drop-active');
				drag.target = target;
			}
			if (target && e.ctrlKey) {
				cleanup();
				if (this.userCssProvider) {
			gtkStyleContextRemoveProviderForScreen(this.userCssProvider, this.element.ownerDocument);
			this.userCssProvider = undefined;
		}
		this.endDrag();
			}
		};
		const up = (e: PointerEvent) => {
			const drag = this.dragging;
			cleanup();
			const target = this.groupAt(e.clientX, e.clientY);
			if (drag && target) this.host.send('move', [drag.source.state.key, target.state.key]);
			// the release ends the drag, not a click on the button
			setTimeout(() => this.endDrag(), 0);
		};
		const cleanup = () => {
			document.removeEventListener('pointermove', move, true);
			document.removeEventListener('pointerup', up, true);
		};
		document.addEventListener('pointermove', move, true);
		document.addEventListener('pointerup', up, true);
	}

	private groupAt(x: number, y: number): DockGroupView | null {
		const element = document.elementFromPoint(x, y);
		for (const view of this.groups.values())
			if (view.state.visible && element && view.button.element.contains(element)) return view;
		return null;
	}

	private endDrag(): void {
		const drag = this.dragging;
		if (!drag) return;
		this.dragging = null;
		drag.target?.button.element.classList.remove('drop-active');
		drag.unmount?.();
		drag.icon.remove();
	}

	// AppInfos::selectLauncher's GtkFileChooserDialog: *.desktop files only,
	// starting in /usr/share/applications or the first XDG directory
	selectLauncher(key: number): void {
		this.chooser?.destroy();
		const dialog = new GtkFileChooserDialog({ title: 'Select Launcher', action: 'open', visible: true });
		this.chooser = dialog;
		dialog.connect('destroy', () => { if (this.chooser === dialog) this.chooser = null; });
		dialog.connect('folder-requested', (_: unknown, path: string, generation: number) => this.host.requestFolder(path, generation));
		dialog.connect('response', (_: unknown, response: number) => {
			const filename = dialog.getFilename();
			if (response === -3 && filename) this.host.send('select-launcher', [key, filename]);
			dialog.destroy();
		});
		this.host.presentDialog(dialog);
		for (const folder of this.state.launcherShortcuts ?? []) {
			dialog.addShortcutFolder(folder);
		}
		dialog.requestFolder(this.state.launcherFolder);
	}

	// the chooser's listing, filtered by gtk_file_filter_add_pattern "*.desktop"
	setFileList(path: string, entries: readonly GuestFileEntry[], generation: number): void {
		this.chooser?.setDirectory(path, entries.filter(entry => entry.directory || entry.name.endsWith('.desktop')), generation);
	}

	// SettingsDialog::popup ("configure-plugin", remote event "settings")
	configure(): void {
		if (this.settingsDialog) {
			this.settingsDialog.present();
			return;
		}
		const dialog = new DocklikeSettingsDialog(this.state.settings,
			(name: DockSettingName, value) => this.host.send('setting', [name, value]),
			() => this.host.send('help', []),
			child => this.host.presentDialog(child));
		this.settingsDialog = dialog;
		dialog.connect('destroy', () => { if (this.settingsDialog === dialog) this.settingsDialog = null; });
		this.host.presentDialog(dialog);
	}

	// Plugin::aboutDialog: gtk_show_about_dialog (nullptr, ...) in the
	// plugin's own wrapper-2.0 process. license-type GTK_LICENSE_GPL_3_0 has
	// no vgtk counterpart (GtkAboutDialog ports no GTK_LICENSE_* types), so
	// the dialog shows no license line.
	about(): void {
		let process = wrapperProcesses.get(this.uniqueId);
		if (!process) wrapperProcesses.set(this.uniqueId, process = {});
		gtkShowAboutDialog(process, {
			'program-name': 'xfce4-docklike-plugin',
			'logo-icon-name': 'preferences-system',
			version: '0.5.1',
			copyright: 'Copyright © 2003-2026 The Xfce development team',
			authors: ['Nicolas Szabo <nszabo@vivaldi.net>', 'David Keogh <davidtkeogh@gmail.com>'],
			'translator-credits': 'translator-credits',
		}, { mount: dialog => this.host.mountDialog?.(dialog) });
	}

	override destroy(): void {
		if (this.drawFrame !== undefined) {
			cancelAnimationFrame(this.drawFrame);
			this.drawFrame = undefined;
		}
		this.dirtyDraw.clear();
		document.removeEventListener('pointermove', this.trackPointer, true);
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed', this.onThemeChanged);
		if (this.userCssProvider) {
			gtkStyleContextRemoveProviderForScreen(this.userCssProvider, this.element.ownerDocument);
			this.userCssProvider = undefined;
		}
		this.endDrag();
		this.settingsDialog?.destroy();
		this.chooser?.destroy();
		for (const view of this.groups.values()) view.destroy();
		this.groups.clear();
		super.destroy();
	}
}
