// GTK gtk/gtkscrolledwindow.c and gtk/gtkviewport.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Native overflow and adjustments replace GtkScrollbar allocation.
import { GtkBin } from './container';
import { GtkAdjustment } from './adjustment';
import type { GtkWidget, WidgetProperties } from './widget';
const overflow: Record<string, string> = { automatic: 'auto', always: 'scroll', never: 'hidden', external: 'hidden' };
export class GtkViewport extends GtkBin {
	constructor(properties: WidgetProperties = {}) { super(properties, 'viewport'); }
}
export class GtkScrolledWindow extends GtkBin {
	private readonly horizontal = new GtkAdjustment();
	private readonly vertical = new GtkAdjustment();
	private readonly observer: ResizeObserver;
	private syncing = false;
	constructor(properties: WidgetProperties = {}) {
		super({ 'hscrollbar-policy': 'automatic', 'vscrollbar-policy': 'automatic', ...properties }, 'scrolledwindow');
		this.element.style.minHeight = '0';
		this.element.style.minWidth = '0';
		this.observer = new ResizeObserver(() => this.sync());
		this.observer.observe(this.element);
		this.horizontal.connect('value-changed', () => { if (!this.syncing) this.element.scrollLeft = this.horizontal.getValue(); });
		this.vertical.connect('value-changed', () => { if (!this.syncing) this.element.scrollTop = this.vertical.getValue(); });
		this.listen('scroll', () => this.sync());
		this.policy();
	}
	private policy(): void {
		this.element.style.overflowX = overflow[this.getProperty<string>('hscrollbar-policy')] ?? 'auto';
		this.element.style.overflowY = overflow[this.getProperty<string>('vscrollbar-policy')] ?? 'auto';
	}
	private sync(): void {
		this.syncing = true;
		try {
			for (const [adjustment, total, page, value] of [
				[this.horizontal, this.element.scrollWidth, this.element.clientWidth, this.element.scrollLeft],
				[this.vertical, this.element.scrollHeight, this.element.clientHeight, this.element.scrollTop],
			] as const) {
				adjustment.setProperty('upper', total);
				adjustment.setProperty('page-size', page);
				adjustment.setValue(value);
			}
		} finally { this.syncing = false; }
	}
	protected override propertyChanged(name: string, value: unknown): void { super.propertyChanged(name, value); if (name.endsWith('scrollbar-policy')) this.policy(); }
	override add(child: GtkWidget): void { super.add(child); this.observer.observe(child.element); this.sync(); }
	override remove(child: GtkWidget): void { this.observer.unobserve(child.element); super.remove(child); this.sync(); }
	getHadjustment(): GtkAdjustment { return this.horizontal; }
	getVadjustment(): GtkAdjustment { return this.vertical; }
	override dispose(): void { this.observer.disconnect(); this.horizontal.dispose(); this.vertical.dispose(); super.dispose(); }
}
