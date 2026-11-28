// xfce4-panel e801d6e2, plugins/tasklist/tasklist-widget.c and tasklist.c,
// view half: the plugin box with its handle, the XfceTasklist container
// (requisition, allocation, overflow arrow, scroll), the window and group
// buttons with their events, drag and drop, the proxy, group and overflow
// menus, the group window count and the action menu that
// libxfce4windowingui's xfw-window-action-menu.c builds. GPL-2.0-or-later.
import { GtkCheckMenuItem, GtkContainer, GtkDrawingArea, GtkToggleButton, GtkBox, GtkImage, GtkImageMenuItem, GtkLabel, GtkMenu, GtkMenuItem, GtkRadioMenuItem, GtkSeparator, dragDestSet, dragSourceSet, type GtkWidget, type MenuAnchor, type WidgetProperties } from '../../../../vgtk/index.ts';
import { ChildType, MiddleClick, type TasklistButtonState } from './tasklist-widget.ts';
import type { TasklistPluginState } from './tasklist.ts';
import { XfwWindowState as State } from './tasklist-xfw.ts';
import { tasklistHandleLength, tasklistHandleRects } from './tasklist-handle.ts';
import { ARROW_BUTTON_SIZE, preferredLength, sizeAllocate, type Allocation, type TasklistLayoutChild, type TasklistLayoutParams } from './tasklist-layout.ts';
import { actionMenuItems, proxyMenuItemMarkup, stripMnemonic, type ActionMenuItem } from './tasklist-menu.ts';

// source_targets of tasklist-widget.c
export const WINDOW_TARGET = 'application/x-wnck-window-id';
const DRAG_ACTIVATE_TIMEOUT = 500;
const DND_ICON_SIZE = 32;

// xfce_arrow_button_new (GTK_ARROW_NONE): a toggle button whose state the
// tasklist sets, never a click
class TasklistButton extends GtkToggleButton {
	constructor(properties: WidgetProperties) {
		super(properties);
		this.setDefaultHandler('clicked', () => {}, 'first');
	}
	setToggle(active: boolean): void {
		if (this.getActive() !== active) this.setActiveInternal(active);
	}
}

interface ChildWidget {
	key: string;
	state: TasklistButtonState;
	button: TasklistButton;
	box: GtkBox;
	icon: GtkImage;
	label: GtkLabel;
	badge?: HTMLCanvasElement;
	menuOpen: boolean;
	motionTimer?: ReturnType<typeof setTimeout>;
	cleanup: (() => void)[];
	request?: { key: string; width: number; height: number };
	allocation?: Allocation;
	layout: string;
}

export interface TasklistViewOptions {
	size: number;
	nrows: number;
	mode: number;
	iconSize: number;
	widgetAnchor: MenuAnchor;
	menuAnchor: MenuAnchor;
	send: (event: string, value: string) => void;
	// xfce_panel_plugin_block_autohide
	autohide: (block: boolean) => void;
}

export class TasklistView extends GtkContainer {
	private state?: TasklistPluginState;
	private readonly widgets = new Map<string, ChildWidget>();
	private order: ChildWidget[] = [];
	private readonly arrow: TasklistButton;
	private readonly handle: GtkDrawingArea;
	private readonly handleThemeChanged = () => this.handle.queueDraw();
	private readonly menus = new Set<GtkMenu>();
	private overflow = new Set<string>();
	private nWindows = 0;
	private autohideBlocked = false;
	private ownDrag = false;

	constructor(private readonly options: TasklistViewOptions) {
		super({ visible: true }, 'box');
		this.element.style.position = 'relative';
		this.element.style.overflow = 'hidden';
		// tasklist_plugin_init: the handle is a separate leading 8x8 child
		this.handle = new GtkDrawingArea({ visible: true });
		this.handle.setSizeRequest(8, 8);
		this.add(this.handle);
		this.handle.connect('draw', (_, ctx: CanvasRenderingContext2D, width: number, height: number) => {
			ctx.clearRect(0, 0, width, height);
			const scale = ctx.getTransform().a;
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.fillStyle = getComputedStyle(this.handle.element).color;
			ctx.globalAlpha = 0.5;
			for (const rect of tasklistHandleRects(width, height, this.options.mode === 0, scale))
				ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
			ctx.restore();
		});
		this.element.ownerDocument.addEventListener('vgtk:theme-changed', this.handleThemeChanged);
		// xfce_tasklist_init: the arrow button of the overflow menu
		this.arrow = new TasklistButton({ visible: true, label: '▾', name: 'panel-tasklist-arrow' });
		this.arrow.addCssClass('panel-arrow-button');
		this.add(this.arrow);
		this.arrow.connect('button-press-event', (_, event: PointerEvent) => {
			if (event.button !== 0) return false;
			this.arrow.setToggle(!this.arrow.getActive());
			this.arrowButtonToggled();
			return true;
		});
		this.addCssClass('tasklist');
		// xfce_tasklist_scroll_event: GDK smooth scrolling
		this.element.addEventListener('wheel', event => {
			event.preventDefault();
			this.options.send('tasklist-scroll', JSON.stringify([4, event.deltaX, event.deltaY]));
		}, { passive: false });
	}

	private send(event: string, ...args: unknown[]): void { this.options.send(event, JSON.stringify(args)); }

	private get horizontal(): boolean { return this.options.mode === 0; }
	private get vertical(): boolean { return this.options.mode === 1; }

	// xfce_tasklist_arrow_button_toggled
	private arrowButtonToggled(): void {
		if (!this.arrow.getActive()) return;
		const menu = this.newMenu(() => this.arrowButtonMenuDestroy());
		for (const child of this.order) {
			if (!this.overflow.has(child.key)) continue;
			menu.append(this.proxyMenuItem(child, menu, true));
		}
		this.popupMenu(menu, this.arrow);
	}
	// xfce_tasklist_arrow_button_menu_destroy
	private arrowButtonMenuDestroy(): void { this.arrow.setToggle(false); }

	// xfce_panel_plugin_popup_menu: at the widget, autohide blocked until
	// the menu is gone; panel_utils_destroy_later on deactivate
	private newMenu(deactivate: () => void): GtkMenu {
		const menu = new GtkMenu();
		this.menus.add(menu);
		menu.connect('deactivate', () => {
			this.menus.delete(menu);
			this.options.autohide(false);
			deactivate();
			queueMicrotask(() => menu.destroy());
		});
		return menu;
	}
	private popupMenu(menu: GtkMenu, widget: GtkWidget): void {
		this.options.autohide(true);
		menu.popupAtWidget(widget, this.options.widgetAnchor, this.options.menuAnchor);
	}

	update(state: TasklistPluginState): void {
		const previous = this.state;
		this.state = state;
		const keys = new Set(state.buttons.map(button => button.key));
		for (const [key, child] of this.widgets) if (!keys.has(key)) this.destroyChild(child);
		this.order = state.buttons.map(button => {
			const child = this.widgets.get(button.key) ?? this.childNew(button);
			this.applyChild(child, button, previous);
			return child;
		});
		// window closed: the proxy menu items go with it
		for (const menu of this.menus)
			for (const item of menu.getChildren())
				if (item.element.dataset.tasklistKey && !keys.has(item.element.dataset.tasklistKey)) item.destroy();
		this.arrow.setProperty('relief', state.relief);
		this.handle.setVisible(state.showHandle);
		const blocked = state.autohideBlocks > 0;
		if (blocked !== this.autohideBlocked) {
			this.autohideBlocked = blocked;
			this.options.autohide(blocked);
		}
		this.queueResize();
	}

	// xfce_tasklist_child_new, xfce_tasklist_button_new and
	// xfce_tasklist_group_button_new
	private childNew(state: TasklistButtonState): ChildWidget {
		const button = new TasklistButton({ visible: false });
		button.addCssClass('panel-arrow-button');
		button.addCssClass('tasklist-button');
		const box = new GtkBox({ visible: true, orientation: this.vertical ? 'vertical' : 'horizontal', spacing: 6 });
		button.add(box);
		const icon = new GtkImage({ visible: true });
		icon.element.style.padding = '3px';
		const label = new GtkLabel({ visible: true });
		const child: ChildWidget = { key: state.key, state, button, box, icon, label, menuOpen: false, cleanup: [], layout: '' };
		box.packStart(icon, false, true);
		box.packStart(label, true, true);
		this.add(button);
		this.widgets.set(state.key, child);
		if (state.type === ChildType.Group) {
			button.addCssClass('group-button');
			const badge = this.element.ownerDocument.createElement('canvas');
			Object.assign(badge.style, { position: 'absolute', inset: '0', pointerEvents: 'none', width: '100%', height: '100%' });
			button.element.append(badge);
			child.badge = badge;
			button.connect('button-press-event', (_, event: PointerEvent) => this.groupButtonButtonPressEvent(child, event));
			button.connect('button-release-event', (_, event: PointerEvent) => this.groupButtonButtonReleaseEvent(child, event));
		} else {
			button.connect('button-press-event', (_, event: PointerEvent) => this.buttonButtonPressEvent(child, event));
			button.connect('button-release-event', (_, event: PointerEvent) => this.buttonButtonReleaseEvent(child, event));
			// drag and drop to the pager and to reorder
			child.cleanup.push(dragSourceSet(button, () => child.state.windowId ? { type: WINDOW_TARGET, value: child.state.windowId } : undefined));
			child.cleanup.push(dragDestSet(button, [WINDOW_TARGET], drop => this.buttonDragDataReceived(child, drop.data.value, drop.x, drop.y)));
			button.element.addEventListener('dragstart', event => this.buttonDragBegin(child, event));
		}
		button.element.addEventListener('contextmenu', event => {
			// ctrl reaches the plugin's own menu
			if (!event.ctrlKey) event.preventDefault();
		});
		// the drag-begin and drag-end of child_new block autohide
		button.connect('drag-begin', () => { this.ownDrag = true; this.options.autohide(true); });
		button.connect('drag-end', () => { this.ownDrag = false; this.options.autohide(false); });
		button.element.addEventListener('dragenter', () => this.childDragMotion(child));
		button.element.addEventListener('dragover', () => this.childDragMotion(child));
		button.element.addEventListener('dragleave', event => {
			if (!button.element.contains(event.relatedTarget as Node | null)) this.childDragLeave(child);
		});
		return child;
	}

	private applyChild(child: ChildWidget, state: TasklistButtonState, previous?: TasklistPluginState): void {
		const tasklist = this.state!;
		child.state = state;
		const { button, icon, label, box } = child;
		button.setProperty('relief', state.relief);
		button.element.classList.toggle('suggested-action', state.suggested);
		button.setToggle(state.active || child.menuOpen);
		button.setProperty('tooltip-text', tasklist.showTooltips && state.tooltip !== null ? state.tooltip : '');
		const layout = [tasklist.showLabels, this.options.mode].join();
		if (child.layout !== layout) {
			child.layout = layout;
			// xfce_tasklist_set_show_labels and xfce_tasklist_update_orientation
			box.setProperty('orientation', this.vertical ? 'vertical' : 'horizontal');
			box.setChildPacking(icon, !tasklist.showLabels, true);
			if (!this.vertical) {
				label.setProperty('xalign', 0);
				label.setProperty('yalign', 0.5);
				label.setProperty('angle', 0);
				label.setProperty('ellipsize', 'end');
			} else {
				label.setProperty('yalign', 0);
				label.setProperty('xalign', 0.5);
				label.setProperty('angle', 270);
			}
		}
		label.setVisible(tasklist.showLabels);
		if (label.getProperty('label') !== state.label) label.setProperty('label', state.label);
		label.element.classList.toggle('label-hidden', state.labelHidden);
		label.element.style.opacity = state.labelHidden ? '0.75' : '';
		icon.setVisible(tasklist.minimizedIconLucency > 0);
		const url = state.icon?.url ?? '';
		if (icon.getProperty('src') !== url) icon.setProperty('src', url);
		if (state.icon && icon.getProperty('pixel-size') !== state.icon.size) icon.setProperty('pixel-size', state.icon.size);
		icon.element.classList.toggle('minimized', state.iconMinimized);
		icon.element.style.opacity = state.iconMinimized ? String(tasklist.minimizedIconLucency / 100) : '';
		button.setVisible(state.visible);
		if (child.badge) this.groupButtonButtonDraw(child);
		if (previous && previous.showLabels !== tasklist.showLabels) child.request = undefined;
	}

	private destroyChild(child: ChildWidget): void {
		if (child.motionTimer !== undefined) clearTimeout(child.motionTimer);
		for (const cleanup of child.cleanup.splice(0)) cleanup();
		this.widgets.delete(child.key);
		child.button.destroy();
	}

	// the pointer is in the button: "0,0 = outside the widget in Gtk"
	private inButton(button: GtkWidget, event: PointerEvent): boolean {
		const rect = button.element.getBoundingClientRect();
		const x = event.clientX - rect.left, y = event.clientY - rect.top;
		return !(x === 0 && y === 0) && x >= 0 && x < rect.width && y >= 0 && y < rect.height;
	}

	// control sends the press to the panel plugin, whose menu answers
	// button 3 and control-button 1
	private forwardToPlugin(child: ChildWidget, event: PointerEvent): boolean {
		if (!event.ctrlKey) return false;
		if (event.button === 0) {
			child.button.element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ctrlKey: true, clientX: event.clientX, clientY: event.clientY }));
		}
		return true;
	}

	// xfce_tasklist_button_button_press_event
	private buttonButtonPressEvent(child: ChildWidget, event: PointerEvent): boolean {
		if (this.forwardToPlugin(child, event)) return true;
		if (event.button === 1) event.preventDefault();
		if (event.button !== 2) return false;
		const menu = this.actionMenu(child, null);
		this.addLaunchNewInstanceItem(child, menu, false);
		this.menuOpened(child, menu, () => this.buttonMenuDestroy(child));
		return true;
	}
	private menuOpened(child: ChildWidget, menu: GtkMenu, destroy: () => void): void {
		menu.connect('deactivate', () => { child.menuOpen = false; destroy(); });
		child.menuOpen = true;
		this.popupMenu(menu, child.button);
		child.button.setToggle(true);
	}
	// xfce_tasklist_button_menu_destroy
	private buttonMenuDestroy(child: ChildWidget): void {
		if ((child.state.state & State.Active) === 0) child.button.setToggle(false);
	}

	// xfce_tasklist_button_button_release_event on a window button
	private buttonButtonReleaseEvent(child: ChildWidget, event: PointerEvent): boolean {
		if (!this.inButton(child.button, event)) return false;
		if (event.button === 0) this.send('tasklist-release', child.key, 1, false);
		else if (event.button === 1) this.send('tasklist-release', child.key, 2, false);
		else return false;
		return true;
	}

	// xfce_tasklist_group_button_button_press_event
	private groupButtonButtonPressEvent(child: ChildWidget, event: PointerEvent): boolean {
		if (this.forwardToPlugin(child, event)) return true;
		if (event.button === 1) event.preventDefault();
		if (event.button !== 0 && event.button !== 2) return false;
		const menu = this.groupButtonMenu(child, event.button === 2);
		this.menuOpened(child, menu, () => this.groupButtonMenuDestroy(child));
		return true;
	}
	// xfce_tasklist_group_button_button_release_event
	private groupButtonButtonReleaseEvent(child: ChildWidget, event: PointerEvent): boolean {
		if (event.button !== 1 || !this.inButton(child.button, event)) return false;
		this.send('tasklist-release', child.key, 2, false);
		return this.state?.middleClick !== MiddleClick.Nothing;
	}
	// xfce_tasklist_group_button_menu_destroy: restore the button if no
	// window of the group is active
	private groupButtonMenuDestroy(child: ChildWidget): void {
		const active = child.state.windows.some(key => ((this.widgets.get(key)?.state.state ?? 0) & State.Active) !== 0);
		if (!active) child.button.setToggle(false);
	}

	// xfce_tasklist_button_add_launch_new_instance_item
	private addLaunchNewInstanceItem(child: ChildWidget, menu: GtkMenu, append: boolean): void {
		if (!child.state.canLaunch) return;
		const separator = new GtkSeparator({ visible: true });
		const item = new GtkMenuItem({ visible: true, label: 'Launch New Instance' });
		item.connect('activate', () => this.send('tasklist-launch', child.key));
		if (append) {
			menu.append(separator);
			menu.append(item);
		} else {
			menu.append(item);
			menu.append(separator);
			// gtk_menu_shell_prepend of the separator, then of the item
			const items = menu.getChildren();
			for (const widget of items.slice(0, -2)) {
				menu.remove(widget);
				menu.append(widget);
			}
		}
	}

	// xfce_tasklist_button_proxy_menu_item
	private proxyMenuItem(child: ChildWidget, menu: GtkMenu, _allowWireframe: boolean): GtkImageMenuItem {
		const tasklist = this.state!;
		const state = child.state;
		const item = new GtkImageMenuItem({ visible: true });
		item.element.dataset.tasklistKey = child.key;
		item.add(new GtkLabel({ visible: true, label: proxyMenuItemMarkup(state.label, state.state), 'use-markup': true, xalign: 0, 'max-width-chars': tasklist.menuMaxWidthChars, ellipsize: 'end' }));
		if (tasklist.showTooltips) item.setProperty('tooltip-text', state.label);
		// the button's surface at the button's size: pixel-size is ignored
		// for a surface image
		const image = new GtkImage({ visible: true, src: state.icon?.url ?? '', 'pixel-size': state.icon?.size ?? 16 });
		image.element.style.padding = '3px';
		if (state.iconMinimized) {
			image.element.classList.add('minimized');
			image.element.style.opacity = String(tasklist.minimizedIconLucency / 100);
		}
		item.setImage(image);
		item.connect('activate', () => this.send('tasklist-activate', child.key));
		item.element.addEventListener('pointerup', event => {
			if (event.button !== 1 || !this.inButton(item, event)) return;
			// xfce_tasklist_group_button_menu_close
			if (tasklist.middleClick === MiddleClick.CloseWindow && state.type === ChildType.GroupMenu) {
				item.destroy();
				menu.popdown();
			}
			this.send('tasklist-release', child.key, 2, true);
		});
		item.element.addEventListener('pointerdown', event => { if (event.button === 1) event.preventDefault(); });
		return item;
	}

	// xfce_tasklist_group_button_menu
	private groupButtonMenu(groupChild: ChildWidget, actionMenuEntries: boolean): GtkMenu {
		const menu = this.newMenu(() => {});
		const windows = groupChild.state.windows;
		windows.forEach((key, i) => {
			const child = this.widgets.get(key);
			if (!child || !child.state.visible || child.state.type !== ChildType.GroupMenu) return;
			const item = this.proxyMenuItem(child, menu, !actionMenuEntries);
			menu.append(item);
			if (actionMenuEntries) item.setSubmenu(this.actionMenu(child, menu));
			if (i === windows.length - 1) this.addLaunchNewInstanceItem(child, menu, true);
		});
		if (actionMenuEntries) {
			const icons = this.state!.menuIcons;
			const entry = (label: string, action: string, src?: string) => {
				const item = src !== undefined ? new GtkImageMenuItem({ visible: true, label: stripMnemonic(label), src, 'pixel-size': 16 }) : new GtkMenuItem({ visible: true, label: stripMnemonic(label) });
				item.connect('activate', () => this.send('tasklist-group', groupChild.key, action));
				menu.append(item);
			};
			menu.append(new GtkSeparator({ visible: true }));
			entry('Mi_nimize All', 'minimize-all', icons.minimize);
			entry('Un_minimize All', 'unminimize-all');
			entry('Ma_ximize All', 'maximize-all', icons.maximize);
			entry('_Unmaximize All', 'unmaximize-all');
			menu.append(new GtkSeparator({ visible: true }));
			entry('_Close All', 'close-all', icons.close);
		}
		return menu;
	}

	// xfw_window_action_menu_new over actionMenuItems (tasklist-menu.ts):
	// gtk_widget_show_all, then the hidden items hide
	private actionMenu(child: ChildWidget, parent: GtkMenu | null): GtkMenu {
		const menu = parent ? new GtkMenu() : this.newMenu(() => {});
		const state = child.state;
		this.fillActionMenu(menu, child, actionMenuItems(state.state, state.capabilities, this.state!.workspaces, state.workspace));
		return menu;
	}
	private fillActionMenu(menu: GtkMenu, child: ChildWidget, items: ActionMenuItem[]): void {
		const icons = this.state!.menuIcons;
		let radio: GtkRadioMenuItem | undefined;
		for (const entry of items) {
			const label = stripMnemonic(entry.label);
			let item: GtkWidget;
			if (entry.kind === 'separator') item = new GtkSeparator({ visible: true });
			else if (entry.kind === 'image') item = new GtkImageMenuItem({ visible: true, label, src: entry.icon ? icons[entry.icon] : '', 'pixel-size': 16 });
			else if (entry.kind === 'check') item = new GtkCheckMenuItem({ visible: true, label, active: entry.active === true });
			else if (entry.kind === 'radio') {
				const created: GtkRadioMenuItem = new GtkRadioMenuItem({ visible: true, label, ...(radio ? { group: radio } : {}) });
				radio ??= created;
				item = created;
			} else item = new GtkMenuItem({ visible: true, label });
			if (entry.kind === 'radio' && entry.active) (item as GtkRadioMenuItem).setActive(true);
			if (entry.kind === 'submenu' && entry.submenu) {
				const submenu = new GtkMenu();
				this.fillActionMenu(submenu, child, entry.submenu);
				(item as GtkMenuItem).setSubmenu(submenu);
			}
			item.setSensitive(entry.sensitive);
			item.setProperty('no-show-all', !entry.visible);
			item.setVisible(entry.visible);
			if (entry.action && item instanceof GtkMenuItem)
				item.connect('activate', () => this.send('tasklist-action', child.key, entry.action, entry.workspace));
			menu.append(item);
		}
	}

	// xfce_tasklist_group_button_button_draw: the window count circle
	private groupButtonButtonDraw(child: ChildWidget): void {
		const canvas = child.badge!;
		const width = child.button.element.clientWidth, height = child.button.element.clientHeight;
		const scale = this.element.ownerDocument.defaultView?.devicePixelRatio ?? 1;
		canvas.width = Math.max(1, Math.round(width * scale));
		canvas.height = Math.max(1, Math.round(height * scale));
		const cr = canvas.getContext('2d');
		if (!cr) return;
		cr.setTransform(scale, 0, 0, scale, 0, 0);
		cr.clearRect(0, 0, width, height);
		if (child.state.nWindows <= 1 || !width || !height) return;
		const fg = parseColor(getComputedStyle(child.button.element).color);
		// a third of the sum of the max rgb values
		const bg = fg.r + fg.g + fg.b < 1.5 ? { r: 1, g: 1, b: 1 } : { r: 0, g: 0, b: 0 };
		const text = String(child.state.nWindows);
		cr.font = 'bold 8pt monospace';
		const metrics = cr.measureText(text);
		const logWidth = Math.ceil(metrics.width);
		const logHeight = Math.ceil(metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent);
		const radius = Math.trunc(logHeight / 2);
		const iconWidth = child.state.icon?.size ?? 0, iconHeight = iconWidth;
		const trunc = Math.trunc;
		let x: number, y: number;
		if (this.state!.showLabels) {
			const buttonRect = child.button.element.getBoundingClientRect(), iconRect = child.icon.element.getBoundingClientRect();
			const iconX = trunc(iconRect.left - buttonRect.left), iconY = trunc(iconRect.top - buttonRect.top);
			if (this.vertical) { x = trunc(width / 2) + trunc(iconWidth / 2); y = iconY + iconHeight; }
			else { x = iconX + iconWidth; y = trunc(height / 2) + trunc(iconHeight / 2); }
		} else if (this.vertical) {
			x = trunc(width / 2) + trunc(iconWidth / 2);
			y = trunc(width / 2) + trunc(iconHeight / 2);
		} else {
			x = trunc(height / 2) + trunc(iconWidth / 2);
			y = trunc(height / 2) + trunc(iconHeight / 2);
		}
		if (x + radius > width - 2) x = width - radius - 2;
		if (y + radius > height - 2) y = height - radius - 2;
		if (x - radius < 0) x = radius;
		if (y - radius < 0) y = radius;
		const rgba = (c: { r: number; g: number; b: number }) => 'rgba(' + [c.r * 255, c.g * 255, c.b * 255, fg.a].join(',') + ')';
		cr.beginPath();
		cr.arc(x, y, radius, 0, 2 * Math.PI);
		cr.closePath();
		cr.lineWidth = 1;
		cr.strokeStyle = rgba(bg);
		cr.stroke();
		cr.fillStyle = rgba(fg);
		cr.fill();
		cr.fillStyle = rgba(bg);
		cr.textBaseline = 'top';
		cr.fillText(text, x - trunc(logWidth / 2), y - trunc(logHeight / 2) + 0.25);
	}

	// xfce_tasklist_button_drag_begin: the window icon at the DND size
	private buttonDragBegin(child: ChildWidget, event: DragEvent): void {
		const url = child.state.icon?.url;
		if (!url || !event.dataTransfer) return;
		const image = new Image(DND_ICON_SIZE, DND_ICON_SIZE);
		image.src = url;
		if (image.complete) event.dataTransfer.setDragImage(image, DND_ICON_SIZE / 2, DND_ICON_SIZE / 2);
	}

	// xfce_tasklist_button_drag_data_received: past the middle of the
	// button inserts after it
	private buttonDragDataReceived(child: ChildWidget, windowId: string, x: number, y: number): boolean {
		const rect = child.button.element.getBoundingClientRect();
		const after = this.horizontal ? x >= Math.trunc(rect.width / 2) : y >= Math.trunc(rect.height / 2);
		this.send('tasklist-drop', child.key, windowId, after);
		return true;
	}

	// xfce_tasklist_child_drag_motion: foreign drags activate the window
	// after DRAG_ACTIVATE_TIMEOUT; our own buttons reorder instead
	private childDragMotion(child: ChildWidget): void {
		if (this.ownDrag) return;
		if (child.motionTimer === undefined && !child.button.getActive()) {
			child.motionTimer = setTimeout(() => {
				child.motionTimer = undefined;
				this.send('tasklist-drag-activate', child.key);
			}, DRAG_ACTIVATE_TIMEOUT);
		}
	}
	// xfce_tasklist_child_drag_leave
	private childDragLeave(child: ChildWidget): void {
		if (child.motionTimer !== undefined) clearTimeout(child.motionTimer);
		child.motionTimer = undefined;
	}

	private params(): TasklistLayoutParams {
		const state = this.state;
		return {
			size: this.options.size, nrows: Math.max(1, this.options.nrows), mode: this.options.mode, showLabels: state?.showLabels ?? true,
			maxButtonSize: state?.maxButtonSize ?? 32, minButtonLength: state?.minButtonLength ?? 200, maxButtonLength: state?.maxButtonLength ?? 200,
			rtl: getComputedStyle(this.element).direction === 'rtl',
		};
	}
	private layoutChildren(): TasklistLayoutChild[] {
		return this.order.map(child => {
			const key = [child.state.label, child.state.icon?.url, child.state.icon?.size, child.layout, child.state.visible].join('\n');
			if (child.state.visible && child.request?.key !== key) {
				const width = child.button.getPreferredWidth().natural, height = child.button.getPreferredHeight().natural;
				child.request = { key, width, height };
			}
			return { type: child.state.type, visible: child.state.visible, lastFocused: child.state.lastFocused, width: child.request?.width ?? 0, height: child.request?.height ?? 0 };
		});
	}

	// xfce_tasklist_get_preferred_length plus the plugin box's handle
	private length() {
		const handle = this.state?.showHandle === false ? 0 : tasklistHandleLength(true);
		const { minimum, natural, nWindows } = preferredLength(this.params(), this.layoutChildren());
		this.nWindows = nWindows;
		return { minimum: handle + minimum, natural: handle + natural };
	}
	// xfce_tasklist_get_preferred_width and _height
	override getPreferredWidth() { return this.horizontal ? this.length() : { minimum: this.options.size, natural: this.options.size }; }
	override getPreferredHeight() { return this.horizontal ? { minimum: this.options.size, natural: this.options.size } : this.length(); }

	// xfce_tasklist_size_allocate inside the plugin box after the handle
	override sizeAllocate(rect: Allocation): void {
		super.sizeAllocate(rect);
		const horizontal = this.horizontal;
		const length = horizontal ? rect.width : rect.height;
		const breadth = horizontal ? rect.height : rect.width;
		const handleLength = Math.min(length, this.state?.showHandle === false ? 0 : tasklistHandleLength(true));
		if (handleLength) {
			this.handle.sizeAllocate(horizontal ? { x: 0, y: 0, width: handleLength, height: breadth } : { x: 0, y: 0, width: breadth, height: handleLength });
			this.handle.queueDraw();
		}
		const area = horizontal ? { x: handleLength, y: 0, width: length - handleLength, height: breadth } : { x: 0, y: handleLength, width: breadth, height: length - handleLength };
		const children = this.layoutChildren();
		if (!this.nWindows) this.nWindows = preferredLength(this.params(), children).nWindows;
		const result = sizeAllocate(this.params(), this.nWindows, children, area);
		if (!result) return;
		this.overflow = new Set([...result.overflow].map(i => this.order[i].key));
		this.arrow.sizeAllocate(result.arrow);
		this.arrow.element.style.minWidth = ARROW_BUTTON_SIZE + 'px';
		this.order.forEach((child, i) => {
			const alloc = result.children[i];
			if (!alloc) return;
			child.button.sizeAllocate(alloc);
			const previous = child.allocation;
			child.allocation = alloc;
			if (child.state.type === ChildType.Group && (previous?.width !== alloc.width || previous?.height !== alloc.height)) {
				this.send('tasklist-group-allocate', child.key);
				if (child.badge) requestAnimationFrame(() => this.groupButtonButtonDraw(child));
			}
		});
	}

	override destroy(): void {
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed', this.handleThemeChanged);
		for (const menu of [...this.menus]) menu.popdown();
		for (const child of [...this.widgets.values()]) this.destroyChild(child);
		if (this.autohideBlocked) this.options.autohide(false);
		super.destroy();
	}
}

function parseColor(value: string): { r: number; g: number; b: number; a: number } {
	const parts = /rgba?\(([^)]+)\)/.exec(value)?.[1].split(/[ ,/]+/).filter(Boolean).map(Number) ?? [0, 0, 0, 1];
	return { r: (parts[0] ?? 0) / 255, g: (parts[1] ?? 0) / 255, b: (parts[2] ?? 0) / 255, a: parts[3] ?? 1 };
}
