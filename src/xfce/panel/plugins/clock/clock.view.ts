// xfce4-panel e801d6e2, plugins/clock/clock.c, clock-digital.c.
// Real GTK label/box/toggle widget tree. Calendar requires GtkCalendar.
import { GtkToggleButton, GtkBox, GtkLabel } from '../../../../vgtk/index.ts';
import type { ClockState } from './clock.ts';

export class ClockView extends GtkToggleButton {
	private readonly box = new GtkBox({ visible: true, orientation: 'vertical', homogeneous: true });
	private labels: GtkLabel[] = [];
	constructor(private readonly angle: number, private readonly changed: () => void) {
		super({ visible: true, relief: 'none', name: 'clock-button' });
		this.add(this.box);
		this.element.setAttribute('aria-label','Clock');
	}

	update(state: ClockState): void {
		if (this.labels.length !== state.labels.length) {
			for (const label of this.labels) label.destroy();
			this.labels = state.labels.map(() => {
				const label = new GtkLabel({ visible: true, angle: this.angle, xalign: 0.5, yalign: 0.5 });
				this.box.packStart(label, false, false);
				return label;
			});
		}
		state.labels.forEach((item, index) => {
			const label = this.labels[index];
			if (item.text !== null) {
				if (item.markup) label.setMarkup(item.text);
				else label.setText(item.text);
			}
			if (item.font) {
				const match = /^(.*?)(?:\s+(Regular|Bold|Italic|Bold Italic))?\s+(\d+(?:\.\d+)?)$/.exec(item.font);
				if (match) {
					label.element.style.fontFamily = match[1];
					label.element.style.fontSize = match[3] + 'pt';
					label.element.style.fontWeight = match[2]?.includes('Bold') ? 'bold' : 'normal';
					label.element.style.fontStyle = match[2]?.includes('Italic') ? 'italic' : 'normal';
				}
			}
		});
		this.setProperty('tooltip-text', state.tooltip ?? '');
		this.changed();
	}
}
