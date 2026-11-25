// GTK gtk/gtkprogressbar.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Pulse advances a fixed fraction, without GTK frame-clock animation.
import { GtkWidget } from './widget';
import type { WidgetProperties } from './widget';

export class GtkProgressBar extends GtkWidget {
	private readonly progress: HTMLElement;
	private readonly text: HTMLElement;
	constructor(properties: WidgetProperties = {}) {
		super({ fraction: 0, text: '', 'show-text': false, 'pulse-step': 0.1, ...properties }, 'progressbar');
		this.element.setAttribute('role', 'progressbar');
		const trough = document.createElement('div');
		trough.className = 'g-trough';
		this.progress = document.createElement('div');
		this.progress.className = 'g-progress';
		this.text = document.createElement('span');
		this.text.className = 'g-text';
		trough.append(this.progress);
		this.element.append(this.text, trough);
		this.update();
	}
	private update(): void {
		const fraction = this.getProperty<number>('fraction');
		this.progress.style.width = fraction * 100 + '%';
		this.element.setAttribute('aria-valuenow', String(fraction * 100));
		this.text.hidden = !this.getProperty('show-text');
		this.text.textContent = this.getProperty<string>('text') || Math.round(fraction * 100) + '%';
	}
	protected override propertyChanged(name: string, value: unknown): void {
		super.propertyChanged(name, value);
		if (['fraction', 'text', 'show-text'].includes(name)) this.update();
	}
	setFraction(fraction: number): void { this.setProperty('fraction', Math.min(1, Math.max(0, fraction))); }
	pulse(): void { this.setFraction((this.getProperty<number>('fraction') + this.getProperty<number>('pulse-step')) % 1); }
}
