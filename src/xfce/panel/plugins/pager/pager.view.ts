// xfce4-panel e801d6e2, plugins/pager/pager-buttons.c and pager.c.
// Broadway workspace buttons, not the X11-only libwnck miniature path.
import { GtkGrid, GtkToggleButton, GtkLabel } from '../../../../vgtk/index.ts';
import { activeButtons, blockButtonPress, rebuildIdle } from './pager-buttons.ts';
import type { PagerState } from './pager.ts';

class WorkspaceButton extends GtkToggleButton {
	private blocked = false;
	private updating = false;
	constructor(active: boolean, toggled: () => void) {
		super({ visible: true, active, relief: 'none' });
		this.addCssClass('panel-convenience-button');
		// pager_buttons_button_press_event returns TRUE, so GtkButton never
		// sees the press and the click does not toggle
		this.connect('button-press-event', (_, event: PointerEvent) => {
			this.blocked = blockButtonPress(event.button + 1, event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey, this.getActive());
			return false;
		});
		this.setDefaultHandler('clicked', () => {
			const blocked = this.blocked;
			this.blocked = false;
			if (!blocked) this.toggle();
		}, 'first');
		this.connect('toggled', () => {
			if (!this.updating && this.getActive()) toggled();
		});
	}
	// pager_buttons_screen_workspace_changed sets each button's state
	updateActiveState(active: boolean): void {
		this.updating = true;
		try { this.setActiveInternal(active); } finally { this.updating = false; }
	}
}

export class PagerView extends GtkGrid {
	private buttons: WorkspaceButton[] = [];
	private shape = '';
	constructor(private readonly mode: number, private readonly size: number,
		private readonly send: (event: string, value: number) => void) {
		// pager_buttons_init: homogeneous rows and columns keep small
		// panels from allocating outside the panel size
		super({ visible: true, 'row-homogeneous': true, 'column-homogeneous': true });
		this.addCssClass('pager');
		// pager_plugin_scroll_event handles every scroll on the plugin
		this.element.addEventListener('wheel', e => {
			const direction = e.deltaY < 0 ? -1 : e.deltaY > 0 ? 1 : e.deltaX < 0 ? -1 : e.deltaX > 0 ? 1 : 0;
			if (direction) this.send('scroll', direction);
			e.preventDefault();
		}, { passive: false });
	}
	// pager_buttons_queue_rebuild collapses to a rebuild only when the
	// layout changed; an active workspace change only sets button states.
	update(state: PagerState): void {
		const vertical = this.mode === 1;
		const layout = rebuildIdle(state, vertical);
		const shape = JSON.stringify(layout.map(({active: _, ...b}) => b));
		if (shape === this.shape) {
			activeButtons(state).forEach((active, n) => this.buttons[n]?.updateActiveState(active));
			return;
		}
		this.shape = shape;
		for (const widget of this.getChildren()) widget.destroy();
		this.buttons = [];
		for (const item of layout) {
			const button = new WorkspaceButton(item.active, () => this.send('workspace', item.id));
			button.add(new GtkLabel({ visible: true, label: item.label, angle: vertical ? 270 : 0 }));
			this.attach(button, item.left, item.top);
			this.buttons.push(button);
		}
	}
	// pager_plugin_get_preferred_width/height: the panel size on the
	// cross axis, the grid's own request along the panel
	override getPreferredWidth() { return this.mode === 0 ? super.getPreferredWidth() : {minimum:this.size,natural:this.size}; }
	override getPreferredHeight() { return this.mode === 0 ? {minimum:this.size,natural:this.size} : super.getPreferredHeight(); }
}
