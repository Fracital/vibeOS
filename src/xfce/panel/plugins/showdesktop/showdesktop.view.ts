// xfce4-panel e801d6e2, plugins/showdesktop/showdesktop.c.
// show_desktop_plugin_init widgets and their input callbacks; the worker
// owns the state, and size_changed squares the plugin in panel.view.ts.
import { GtkToggleButton, GtkImage } from '../../../../vgtk/index.ts';
import { panelUtilsSetAtkInfo } from '../../panel-utils.view.ts';

export class ShowDesktopView extends GtkToggleButton {
	private updating = false;
	private readonly icon: GtkImage;

	constructor(size: number, iconSize: number, url: string, send: (event: string, value?: boolean) => void) {
		super({ visible: true, relief: 'none', name: 'showdesktop-button' });
		this.addCssClass('panel-convenience-button');
		this.addCssClass('flat');
		this.icon = new GtkImage({ visible: true, 'icon-name': 'org.xfce.panel.showdesktop', 'pixel-size': iconSize, src: url });
		this.add(this.icon);
		this.connect('toggled', () => {
			if (!this.updating) send('toggled', this.getActive());
		});
		this.connect('enter-notify-event', () => send('enter'));
		this.connect('leave-notify-event', () => send('leave'));
		// gtk_drag_dest_set with no targets: motion highlights the button
		// and gdk_drag_status (context, 0) refuses the drop, so dragover
		// never calls preventDefault.
		this.element.addEventListener('dragover', () => {
			this.element.classList.add('drop-active');
			send('drag-motion');
		});
		this.element.addEventListener('dragleave', (event) => {
			if (this.element.contains(event.relatedTarget as Node | null)) return;
			this.element.classList.remove('drop-active');
			send('drag-leave');
		});
	}

	update(active: boolean, tooltip?: string): void {
		this.updating = true;
		try {
			this.setActive(active);
			this.setProperty('tooltip-text', tooltip ?? '');
			// show_desktop_plugin_update_tooltip: a NULL description keeps the last one
			panelUtilsSetAtkInfo(this, 'Show Desktop', tooltip || null);
		} finally {
			this.updating = false;
		}
	}
}
