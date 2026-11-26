// xfce4-panel e801d6e2, plugins/pager/pager-buttons.c.
// Broadway workspace buttons, not the X11-only libwnck miniature path.
import { GtkGrid, GtkToggleButton, GtkLabel } from '../../../../vgtk/index.ts';
import { rebuildIdle } from './pager-buttons.ts';
import type { PagerState } from './pager.ts';

class WorkspaceButton extends GtkToggleButton {
	constructor(active: boolean) {
		super({ visible: true, active, relief: 'none' });
		this.addCssClass('panel-convenience-button');
		this.setDefaultHandler('clicked', () => {}, 'first');
	}
	updateActiveState(active: boolean): void { this.setActiveInternal(active); }
}
export class PagerView extends GtkGrid {
	private buttons = new Map<number, WorkspaceButton>();
	private shape = '';
	constructor(private readonly mode: number, private readonly size: number,
		private readonly send: (event: string, value: number) => void) {
		super({ visible: true, 'row-homogeneous': true, 'column-homogeneous': true });
		this.addCssClass('pager');
		this.element.addEventListener('wheel', e => {
			const direction = Math.sign(e.deltaY || e.deltaX);
			if (direction) this.send('scroll', direction);
			e.preventDefault();
		}, { passive: false });
	}
	update(state: PagerState): void {
		const buttons = rebuildIdle(state, this.mode === 1);
		const shape = JSON.stringify(buttons.map(({active: _, ...b}) => b));
		if (shape === this.shape) {
			for (const button of buttons) this.buttons.get(button.id)?.updateActiveState(button.active);
			return;
		}
		this.shape = shape;
		for (const widget of this.getChildren()) widget.destroy();
		this.buttons.clear();
		for (const item of buttons) {
			const button = new WorkspaceButton(item.active);
			button.add(new GtkLabel({ visible: true, label: item.label, angle: this.mode === 1 ? 270 : 0 }));
			button.connect('clicked', () => { if (!button.getActive()) this.send('workspace', item.id); });
			this.attach(button, item.left, item.top);
			this.buttons.set(item.id, button);
		}
	}
	override getPreferredWidth() { return this.mode === 0 ? super.getPreferredWidth() : {minimum:this.size,natural:this.size}; }
	override getPreferredHeight() { return this.mode === 0 ? {minimum:this.size,natural:this.size} : super.getPreferredHeight(); }
}
