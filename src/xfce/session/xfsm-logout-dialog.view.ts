// xfce4-session f6e8535b, xfsm-logout-dialog.c.
// Copyright (c) 2003-2004 Benedikt Meurer, 2011 Nick Schermer.
// The view host owns modal mounting and keyboard grab. Widgets come from
// vgtk; this narrow contract is temporary until its widget exports land.
import * as vgtk from '../../vgtk';
import type { ViewContext, ViewProgram } from '../../vgtk/shell';
import type { LogoutModel } from './xfsm-logout-dialog.worker';

interface Widget {
	element: HTMLElement;
	show(): void;
	hide(): void;
	setSensitive(value: boolean): void;
	addCssClass(name: string): void;
	grabFocus(): void;
	destroy(): void;
	connect(name: string, callback: (...args: unknown[]) => void): number;
}
interface Box extends Widget { packStart(child: Widget, expand?: boolean, fill?: boolean, padding?: number): void }
interface Button extends Widget { add(child: Widget): void }
type Constructor<T> = new (props?: Record<string, unknown>) => T;
interface Widgets {
	GtkBox: Constructor<Box>;
	GtkButton: Constructor<Button>;
	GtkLabel: Constructor<Widget>;
	GtkImage: Constructor<Widget>;
	GtkSeparator: Constructor<Widget>;
}

export function createLogoutView(context: ViewContext, gtk: Widgets): ViewProgram {
	let main: Box | undefined;
	let cancel: Button | undefined;
	let buttons: Button[] = [];
	let errorBox: Box | undefined;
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
		main = new gtk.GtkBox({ orientation: 'vertical', spacing: 6 });
		main.addCssClass('keycap');
		main.addCssClass('xfsm-logout-dialog');
		const label = new gtk.GtkLabel({ label: model.title, xalign: 0.5 });
		label.addCssClass('xfsm-logout-label');
		main.packStart(label, false, true, 0);
		main.packStart(new gtk.GtkSeparator({ orientation: 'horizontal' }), false, true, 0);
		const vbox = new gtk.GtkBox({ orientation: 'vertical', spacing: 6 });
		vbox.addCssClass('xfsm-logout-buttons');
		main.packStart(vbox, true, true, 0);
		let focus: Button | undefined;
		let logout: Button | undefined;
		for (const row of model.rows) {
			const hbox = new gtk.GtkBox({ orientation: 'horizontal', spacing: 6, homogeneous: true });
			vbox.packStart(hbox, false, true, 0);
			for (const spec of row) {
				const button = new gtk.GtkButton();
				const content = new gtk.GtkBox({ orientation: 'vertical', spacing: 6 });
				content.addCssClass('xfsm-logout-button-content');
				const image = new gtk.GtkImage({ src: spec.src, 'pixel-size': 48 });
				content.packStart(image, true, true, 0);
				content.packStart(new gtk.GtkLabel({ label: spec.label.replace('_', '') }), false, true, 0);
				button.add(content);
				button.setSensitive(spec.enabled);
				button.connect('clicked', () => { if (!busy && spec.enabled) context.send('choose', spec.action); });
				hbox.packStart(button, true, true, 0);
				buttons.push(button);
				if (spec.enabled && spec.action === model.focus) focus = button;
				if (spec.enabled && spec.action === 'logout') logout = button;
			}
		}
		cancel = new gtk.GtkButton({ label: 'Cancel', halign: 'end' });
		cancel.connect('clicked', () => { if (!busy) context.send('cancel'); });
		main.packStart(cancel, false, false, 0);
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
				buttons.forEach(button => button.hide());
				cancel?.setSensitive(true);
				errorBox?.destroy();
				errorBox = new gtk.GtkBox({ orientation: 'vertical', spacing: 6 });
				const title = new gtk.GtkLabel({ label: 'An error occurred', xalign: 0 });
				title.addCssClass('xfsm-logout-error-label');
				errorBox.packStart(title, false, true, 0);
				errorBox.packStart(new gtk.GtkLabel({ label: String(message.payload), wrap: true, xalign: 0 }), false, true, 0);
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

export function createView(context: ViewContext): ViewProgram {
	const gtk = vgtk as unknown as Widgets;
	if (!gtk.GtkBox || !gtk.GtkButton || !gtk.GtkLabel || !gtk.GtkImage || !gtk.GtkSeparator)
		throw new Error('The vgtk logout dialog widgets are not available yet');
	return createLogoutView(context, gtk);
}
