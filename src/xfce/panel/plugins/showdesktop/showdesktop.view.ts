// xfce4-panel e801d6e2, plugins/showdesktop/showdesktop.c.
// Widget construction, size_changed and input callbacks. Properties and
// plugin context menu pending independent dialog host.
import { GtkToggleButton, GtkImage } from '../../../../vgtk/index.ts';

export class ShowDesktopView extends GtkToggleButton {
	private updating = false;
	private readonly icon: GtkImage;

	constructor(size: number, iconSize: number, url: string, send: (event: string, value?: boolean) => void) {
		super({ visible: true, relief: 'none', name: 'showdesktop-button' });
		this.addCssClass('flat');
		this.addCssClass('panel-square-button');
		this.setSizeRequest(size, size);
		this.element.setAttribute('aria-label', 'Show Desktop');
		this.icon = new GtkImage({ visible: true, 'icon-name': 'org.xfce.panel.showdesktop', 'pixel-size': iconSize, src: url });
		this.add(this.icon);
		this.connect('toggled', () => {
			if (!this.updating) send('toggled', this.getActive());
		});
		this.connect('enter-notify-event', () => send('enter'));
		this.connect('leave-notify-event', () => send('leave'));
		this.element.addEventListener('dragover', () => send('drag-motion'));
		this.element.addEventListener('dragleave', () => send('drag-leave'));
	}

	update(active: boolean, tooltip?: string): void {
		this.updating = true;
		try {
			this.setActive(active);
			this.setProperty('tooltip-text', tooltip ?? '');
		} finally {
			this.updating = false;
		}
	}
}
