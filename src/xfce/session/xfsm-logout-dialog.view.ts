// xfce4-session f6e8535b, xfsm-logout-dialog.c.
// Copyright (c) 2003-2004 Benedikt Meurer, 2011 Nick Schermer.
// The view host owns modal mounting and keyboard grab.
import { GtkBox, GtkButton, GtkLabel, GtkImage, GtkSeparator } from '../../vgtk';
import type { ViewContext, ViewProgram } from '../../vgtk/shell';
import type { LogoutModel } from './xfsm-logout-dialog.worker';

export function createView(context: ViewContext): ViewProgram {
	let main: GtkBox | undefined;
	let cancel: GtkButton | undefined;
	let buttons: GtkButton[] = [];
	let errorBox: GtkBox | undefined;
	let buttonBox: GtkBox | undefined;
	let busy = false;
	const style = context.root.ownerDocument.createElement('style');
	style.textContent = '.xfsm-logout-dialog{font-size:initial;padding:12px}.xfsm-logout-label{font-size:1.2em;font-weight:bold;text-align:center}.xfsm-logout-button-content{padding:6px}.xfsm-logout-error-label{font-weight:bold}';
	context.root.append(style);
	const keydown = (event: KeyboardEvent) => {
		if (event.key === 'Escape' && !busy) { event.preventDefault(); context.send('cancel'); }
	};
	context.root.addEventListener('keydown', keydown);
	const render = (model: LogoutModel) => {
		main?.destroy();
		buttons = [];
		errorBox = undefined;
		busy = false;
		main = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
		main.addCssClass('keycap');
		main.addCssClass('xfsm-logout-dialog');
		const label = new GtkLabel({ visible: true, label: model.title, xalign: 0.5 });
		label.addCssClass('xfsm-logout-label');
		main.packStart(label, false, true, 0);
		main.packStart(new GtkSeparator({ visible: true, orientation: 'horizontal' }), false, true, 0);
		const vbox = buttonBox = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
		vbox.addCssClass('xfsm-logout-buttons');
		main.packStart(vbox, true, true, 0);
		let focus: GtkButton | undefined;
		let logout: GtkButton | undefined;
		for (const row of model.rows) {
			const hbox = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 6, homogeneous: true });
			vbox.packStart(hbox, false, true, 0);
			for (const spec of row) {
				const button = new GtkButton({ visible: true });
				const content = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
				content.addCssClass('xfsm-logout-button-content');
				const image = new GtkImage({ visible: true, src: spec.src ?? '', 'pixel-size': 48 });
				content.packStart(image, true, true, 0);
				content.packStart(new GtkLabel({ visible: true, label: spec.label.replace('_', '') }), false, true, 0);
				button.add(content);
				button.setSensitive(spec.enabled);
				button.connect('clicked', () => { if (!busy && spec.enabled) context.send('choose', spec.action); });
				hbox.packStart(button, true, true, 0);
				buttons.push(button);
				if (spec.enabled && spec.action === model.focus) focus = button;
				if (spec.enabled && spec.action === 'logout') logout = button;
			}
		}
		cancel = new GtkButton({ visible: true, label: 'Cancel', halign: 'end' });
		cancel.connect('clicked', () => { if (!busy) context.send('cancel'); });
		const actions = new GtkBox({ visible: true, orientation: 'horizontal', spacing: 6 });
		actions.packEnd(cancel, false, true, 0);
		main.packStart(actions, false, true, 0);
		context.root.append(main.element);
		main.show();
		(focus ?? logout ?? cancel).grabFocus();
	};
	context.send('ready');
	return {
		receive(message) {
			if (message.type === 'model') render(message.payload as LogoutModel);
			else if (message.type === 'busy') {
				busy = true;
				buttons.forEach(button => button.setSensitive(false));
				cancel?.setSensitive(false);
			} else if (message.type === 'error' && main) {
				busy = false;
				buttonBox?.hide();
				cancel?.setSensitive(true);
				errorBox?.destroy();
				errorBox = new GtkBox({ visible: true, orientation: 'vertical', spacing: 6 });
				const title = new GtkLabel({ visible: true, label: 'An error occurred', xalign: 0 });
				title.addCssClass('xfsm-logout-error-label');
				errorBox.packStart(title, false, true, 0);
				errorBox.packStart(new GtkLabel({ visible: true, label: String(message.payload), wrap: true, xalign: 0 }), false, true, 0);
				main.packStart(errorBox, true, true, 0);
				errorBox.show();
				cancel?.grabFocus();
			} else if (message.type === 'close') {
				// requestClose is the agreed host seam, not yet in shell.ts.
				const host = context as ViewContext & { requestClose?: () => void };
				if (host.requestClose) host.requestClose();
				else main?.hide();
			}
		},
		dispose() {
			context.root.removeEventListener('keydown', keydown);
			main?.destroy();
			style.remove();
		},
	};
}
