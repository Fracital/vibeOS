// GTK gtk/gtkradiobutton.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// JS sets represent the group list.
import { GtkCheckButton } from './checkButton';
import type { WidgetProperties } from './widget';

export class GtkRadioButton extends GtkCheckButton {
	private readonly group: Set<GtkRadioButton>;
	constructor(properties: WidgetProperties = {}) {
		const peer = properties.group as GtkRadioButton | undefined;
		super({ active: peer === undefined, ...properties }, 'radiobutton', 'radio');
		this.group = peer?.group ?? new Set();
		this.group.add(this);
		this.element.setAttribute('role', 'radio');
		if (this.getActive()) {
			for (const member of this.group) if (member !== this) member.setActiveInternal(false);
		}
	}
	protected override toggle(): void {
		if (this.getActive()) return;
		for (const member of this.group) if (member !== this && member.getActive()) member.setActiveInternal(false);
		this.setActiveInternal(true);
	}
	override setActive(active: boolean): void {
		if (active) super.setActive(true);
		else if (this.getActive()) {
			const other = [...this.group].find(member => member !== this);
			other?.setActive(true);
		}
	}
	override destroy(): void {
		const active = this.getActive();
		this.group.delete(this);
		if (active) this.group.values().next().value?.setActive(true);
		super.destroy();
	}
}
