// GTK gtk/gtkpaned.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// A DOM separator and pointer capture replace the GDK input window.
import { GtkContainer } from './container';
import { GtkWidget, type WidgetProperties } from './widget';

export class GtkPaned extends GtkContainer {
	private first?: GtkWidget;
	private second?: GtkWidget;
	private readonly handle: HTMLElement;
	private readonly observer: ResizeObserver;
	private dragging?: { pointer: number; coordinate: number; position: number };
	constructor(properties: WidgetProperties = {}) {
		super({ orientation: 'horizontal', position: -1, ...properties }, 'paned');
		this.element.style.display = 'flex';
		this.element.style.minWidth = '0';
		this.element.style.minHeight = '0';
		this.handle = document.createElement('div');
		this.handle.className = 'g-separator';
		this.handle.tabIndex = 0;
		this.handle.setAttribute('role', 'separator');
		this.element.append(this.handle);
		this.listen('pointerdown', event => {
			const pointer = event as PointerEvent;
			if (pointer.button !== 0) return;
			this.dragging = { pointer: pointer.pointerId, coordinate: this.coordinate(pointer), position: this.position() };
			this.handle.setPointerCapture(pointer.pointerId);
			pointer.preventDefault();
		}, this.handle);
		this.listen('pointermove', event => {
			const pointer = event as PointerEvent;
			if (this.dragging?.pointer !== pointer.pointerId) return;
			this.setProperty('position', this.clamp(this.dragging.position + this.coordinate(pointer) - this.dragging.coordinate));
		}, this.handle);
		for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) this.listen(name, () => { this.dragging = undefined; }, this.handle);
		this.listen('keydown', event => {
			const key = event as KeyboardEvent;
			const delta = key.key === 'ArrowLeft' || key.key === 'ArrowUp' ? -1 : key.key === 'ArrowRight' || key.key === 'ArrowDown' ? 1 : 0;
			if (delta) { this.setProperty('position', this.clamp(this.position() + delta * (key.shiftKey ? 10 : 1))); key.preventDefault(); }
		}, this.handle);
		this.observer = new ResizeObserver(() => this.layout());
		this.observer.observe(this.element);
		this.layout();
	}
	private vertical(): boolean { return this.getProperty('orientation') === 'vertical'; }
	private coordinate(event: PointerEvent): number { return this.vertical() ? event.clientY : event.clientX; }
	private clamp(position: number): number {
		const available = (this.vertical() ? this.element.clientHeight : this.element.clientWidth) - 6;
		return Math.max(0, Math.min(Math.max(0, available), Math.round(position)));
	}
	private position(): number {
		const position = this.getProperty<number>('position');
		if (position >= 0) return position;
		return this.first ? (this.vertical() ? this.first.element.offsetHeight : this.first.element.offsetWidth) : 0;
	}
	private layout(): void {
		const vertical = this.vertical();
		this.element.style.flexDirection = vertical ? 'column' : 'row';
		this.handle.style.flex = '0 0 6px';
		this.handle.style.cursor = vertical ? 'row-resize' : 'col-resize';
		this.handle.style.touchAction = 'none';
		this.handle.hidden = !(this.first && this.second);
		this.handle.setAttribute('aria-orientation', vertical ? 'horizontal' : 'vertical');
		if (this.first) {
			const position = this.getProperty<number>('position');
			this.first.element.style.flex = this.second && position >= 0 ? '0 0 ' + this.clamp(position) + 'px' : '1 1 0';
			this.first.element.style.minWidth = '0';
			this.first.element.style.minHeight = '0';
			this.element.prepend(this.first.element);
		}
		this.element.append(this.handle);
		if (this.second) {
			this.second.element.style.flex = '1 1 0';
			this.second.element.style.minWidth = '0';
			this.second.element.style.minHeight = '0';
			this.element.append(this.second.element);
		}
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (name === 'orientation' || name === 'position') this.layout();
	}
	pack1(child: GtkWidget, _resize = false, _shrink = true): void {
		if (this.first) throw Error('GtkPaned first child already set');
		super.add(child); this.first = child; this.layout();
	}
	pack2(child: GtkWidget, _resize = true, _shrink = true): void {
		if (this.second) throw Error('GtkPaned second child already set');
		super.add(child); this.second = child; this.layout();
	}
	override add(child: GtkWidget): void { if (this.first) this.pack2(child); else this.pack1(child); }
	override remove(child: GtkWidget): void {
		super.remove(child);
		if (child === this.first) this.first = undefined;
		if (child === this.second) this.second = undefined;
		this.layout();
	}
	override dispose(): void { this.observer.disconnect(); super.dispose(); }
}
