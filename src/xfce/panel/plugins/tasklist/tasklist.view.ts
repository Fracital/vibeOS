// xfce4-panel e801d6e2, plugins/tasklist/tasklist-widget.c.
// Actual GTK buttons, group menus and overflow arrow. Style metrics,
// complete context menus, scrolling and DND are not yet parity verified.
import { GtkContainer, GtkDrawingArea, GtkToggleButton, GtkButton, GtkBox, GtkImage, GtkLabel, GtkMenu, GtkMenuItem, type MenuAnchor, type WidgetProperties } from '../../../../vgtk/index.ts';
import type { TaskButton } from './tasklist-widget.ts';
import { tasklistHandleLength, tasklistHandleRects } from './tasklist-handle.ts';

class TasklistButton extends GtkToggleButton {
	constructor(properties: WidgetProperties) {
		super(properties);
		this.setDefaultHandler('clicked', () => {}, 'first');
	}
}

export class TasklistView extends GtkContainer {
	private buttons: TaskButton[] = [];
	private widgets: GtkToggleButton[] = [];
	private menus: GtkMenu[] = [];
	private readonly arrow: GtkButton;
	private readonly handle: GtkDrawingArea;
	private readonly handleThemeChanged = () => this.handle.queueDraw();
	private readonly overflowMenu = new GtkMenu();
	private overflow: TaskButton[] = [];

	constructor(private readonly size: number, private readonly nrows: number, private readonly mode: number, private readonly iconSize: number, private readonly labels: boolean, private readonly flat: boolean, private readonly tooltips: boolean, private readonly widgetAnchor: MenuAnchor, private readonly menuAnchor: MenuAnchor, private readonly send: (action: string, id: string) => void, private readonly showHandle = true) {
		super({ visible: true }, 'box');
		this.addCssClass('tasklist');
		this.element.style.position = 'relative';
		// tasklist_plugin_init: the handle is a separate leading 8x8 child.
		this.handle = new GtkDrawingArea({ visible: this.showHandle });
		this.handle.setSizeRequest(8, 8);
		this.add(this.handle);
		this.handle.connect('draw', (_, ctx: CanvasRenderingContext2D, width: number, height: number) => {
			ctx.clearRect(0, 0, width, height);
			const scale = ctx.getTransform().a;
			ctx.save();
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.fillStyle = getComputedStyle(this.handle.element).color;
			ctx.globalAlpha = 0.5;
			for (const rect of tasklistHandleRects(width, height, this.mode === 0, scale))
				ctx.fillRect(rect.x, rect.y, rect.width, rect.height);
			ctx.restore();
		});
		this.element.ownerDocument.addEventListener('vgtk:theme-changed', this.handleThemeChanged);
		this.arrow = new GtkButton({ visible: false, label: '\u25be' });
		this.arrow.addCssClass('panel-arrow-button');
		this.add(this.arrow);
		this.arrow.connect('clicked', () => this.popup(this.overflowMenu, this.arrow, this.overflow.flatMap(b => b.windows)));
	}

	private popup(menu: GtkMenu, widget: GtkButton, windows: TaskButton['windows']): void {
		for (const child of menu.getChildren()) child.destroy();
		for (const window of windows) {
			const item = new GtkMenuItem({ visible: true, label: window.title });
			item.connect('activate', () => this.send('activate', window.id));
			menu.append(item);
		}
		menu.popupAtWidget(widget, this.widgetAnchor, this.menuAnchor);
	}

	update(buttons: TaskButton[]): void {
		for (const menu of this.menus) { menu.popdown(); menu.destroy(); }
		for (const widget of this.widgets) widget.destroy();
		this.menus = [];
		this.widgets = [];
		this.buttons = buttons;
		for (const button of buttons) {
			const widget = new TasklistButton({ visible: true, active: button.active, relief: this.flat ? 'none' : 'normal', 'tooltip-text': this.tooltips ? button.title : '' });
			widget.addCssClass('panel-arrow-button');
			widget.addCssClass('tasklist-button');
			if (button.urgent) widget.addCssClass('needs-attention');
			const box = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 4 });
			const image = new GtkImage({ visible: true, src: button.icon, 'pixel-size': this.iconSize });
			if (button.minimized) image.element.style.opacity = '0.5';
			box.packStart(image, !this.labels, !this.labels);
			if (this.labels) {
				const label = new GtkLabel({ visible: true, label: button.title, ellipsize: 'end', xalign: 0 });
				if (button.minimized) label.addCssClass('label-hidden');
				box.packStart(label, true, true);
			}
			widget.add(box);
			const menu = new GtkMenu();
			this.menus.push(menu);
			widget.connect('clicked', () => button.windows.length > 1 ? this.popup(menu, widget, button.windows) : this.send('activate', button.windows[0].id));
			widget.connect('button-release-event', (_, arg) => {
				if ((arg as PointerEvent).button !== 1 || button.windows.length !== 1) return false;
				this.send('middle', button.windows[0].id);
				return true;
			});
			this.add(widget);
			this.widgets.push(widget);
		}
	}

	private rows(): number {
		return this.mode === 2 && this.labels ? 1 : Math.max(1, this.nrows, this.labels ? Math.trunc(this.size / 32) : 1);
	}

	private length() {
		const columns = Math.ceil(this.buttons.length / this.rows());
		const handle = tasklistHandleLength(this.showHandle);
		return { minimum: handle + (this.buttons.length ? 20 : 0), natural: handle + columns * (this.labels && this.mode !== 2 ? 200 : Math.trunc(this.size / this.rows())) };
	}
	override getPreferredWidth() { return this.mode === 0 ? this.length() : { minimum: this.size, natural: this.size }; }
	override getPreferredHeight() { return this.mode === 0 ? { minimum: this.size, natural: this.size } : this.length(); }

	override sizeAllocate(rect: {x: number; y: number; width: number; height: number}): void {
		super.sizeAllocate(rect);
		const horizontal = this.mode === 0;
		let width = horizontal ? rect.width : rect.height;
		const height = horizontal ? rect.height : rect.width;
		const handleLength = Math.min(width, tasklistHandleLength(this.showHandle));
		if (this.showHandle) {
			this.handle.sizeAllocate(horizontal ? { x: 0, y: 0, width: handleLength, height } : { x: 0, y: 0, width: height, height: handleLength });
			this.handle.queueDraw();
		}
		width -= handleLength;
		const rows = this.rows();
		const minLength = this.labels && this.mode !== 2 ? 50 : Math.max(1, Math.trunc(height / rows));
		const overflow = Math.ceil(this.buttons.length / rows) * minLength > width;
		const target = overflow ? Math.max(0, Math.trunc((width - 20) / minLength) * rows) : this.buttons.length;
		const hidden = new Set(this.buttons.map((button, i) => ({ button, i })).filter(v => v.button.windows.length === 1).sort((a, b) => a.button.lastFocused - b.button.lastFocused).slice(0, Math.max(0, this.buttons.length - target)).map(v => v.i));
		this.overflow = this.buttons.filter((_, i) => hidden.has(i));
		const arrow = this.overflow.length > 0;
		const alloc = (x: number, y: number, w: number, h: number) => horizontal ? { x: x + handleLength, y, width: w, height: h } : { x: y, y: x + handleLength, width: h, height: w };
		this.arrow.setVisible(arrow);
		if (arrow) {
			width = Math.max(0, width - 20);
			this.arrow.sizeAllocate(alloc(width, 0, 20, height));
		}
		let cols = Math.ceil((this.buttons.length - hidden.size) / rows);
		let x = 0, w = 0, y = 0, i = 0;
		const h = Math.trunc(height / rows);
		for (let j = 0; j < this.widgets.length; j++) {
			const widget = this.widgets[j];
			widget.setVisible(!hidden.has(j));
			if (hidden.has(j)) continue;
			if (i % rows === 0) {
				w = this.labels && this.mode !== 2 ? Math.min(200, Math.trunc((width - x) / Math.max(1, cols--))) : h;
				y = 0;
			}
			widget.sizeAllocate(alloc(x, y, Math.max(1, w), h));
			y += h;
			if (++i % rows === 0) x += w;
		}
	}

	override destroy(): void {
		this.element.ownerDocument.removeEventListener('vgtk:theme-changed', this.handleThemeChanged);
		for (const menu of [...this.menus, this.overflowMenu]) { menu.popdown(); menu.destroy(); }
		super.destroy();
	}
}
