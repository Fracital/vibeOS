// libxfce4ui 4.21.9, xfce4-about/main.c, GPL-2.0-or-later.
// Copyright (C) 2019 Xfce Development Team.
// GtkBuilder resource translated to vgtk widgets; worker handles platform I/O.
// Skipped: xfce_about_system and xfce_about_vendor (compile-time disabled in
// the wasm build); GObject refs and gtk_main (host owns lifecycle).
// GtkTextView/GtkTextBuffer and transient WM dialogs are pending vgtk APIs.
// For now, labels show the read-only content; license dialog is in the same view.
import { GtkBox, GtkButton, GtkDialog, GtkGrid, GtkImage, GtkLabel, GtkNotebook, GtkScrolledWindow, GtkViewport } from '../../vgtk';
import type { GtkWidget, ViewContext, ViewProgram, ProgramMessage } from '../../vgtk';
import { xfceContributors } from './contributors';
import { aboutDialog } from './xfce4-about-dialog';
import { docsUrl, docsUrlSlug, xfceAboutInfo } from './main.worker';

const margin = 20;
const padding = (size: number) => ({ 'margin-top': size, 'margin-bottom': size, 'margin-start': size, 'margin-end': size });
const escapeMarkup = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
const textLabel = (label: string, props: Record<string, unknown> = {}) => new GtkLabel({ label, wrap: true, xalign: 0, yalign: 0, visible: true, ...props });
const scroll = (child: GtkWidget) => {
	const scrolled = new GtkScrolledWindow({ visible: true, 'hscrollbar-policy': 'never', vexpand: true, hexpand: true });
	scrolled.add(child);
	return scrolled;
};

export function xfceAboutAbout(vbox: GtkBox, context: ViewContext, icon: (name: string, size: number) => GtkImage): void {
	for (const [name, iconName, displayName, description] of xfceAboutInfo) {
		const grid = new GtkGrid({ 'column-spacing': 12, 'row-spacing': 3, visible: true });
		const markup = '<b>' + escapeMarkup(displayName) + '</b> (<a href="' + docsUrl + name + docsUrlSlug + '">' + name + '</a>)';
		const component = textLabel(markup, { 'use-markup': true, valign: 'end' });
		component.connect('activate-link', (_widget, href) => context.send('open-uri', String(href)));
		grid.attach(icon(iconName, 32), 0, 0, 1, 2);
		grid.attach(component, 1, 0);
		grid.attach(textLabel(description, { valign: 'start' }), 1, 1);
		vbox.add(grid);
	}
}

export function xfceAboutCreditsTranslators(): string {
	return 'Please see <https://www.xfce.org/about/credits>\n\n';
}

export function xfceAboutCredits(): GtkBox {
	const box = new GtkBox({ orientation: 'vertical', visible: true, ...padding(12) });
	for (const group of xfceContributors) {
		box.packStart(textLabel('<b><big>' + escapeMarkup(group.name) + '</big></b>', { 'use-markup': true, 'margin-bottom': 6 }));
		const names = group.contributors === null ? xfceAboutCreditsTranslators() : group.contributors.join('\n') + '\n';
		box.packStart(textLabel(names, { 'margin-start': margin, 'margin-bottom': 6 }));
	}
	box.packStart(textLabel("If you know of anyone missing from this list; don't hesitate and file a bug on <https://gitlab.xfce.org/xfce/libxfce4ui/-/issues> .\n\n"));
	box.packStart(textLabel('<b><big>Thanks to all who helped making this software available!</big></b>', { 'use-markup': true }));
	return box;
}

export function xfceAboutCopyright(): string {
	return 'Xfce 4 is copyright Olivier Fourdan (fourdan@xfce.org). The different components are copyrighted by their respective authors.\n\n'
		+ 'The libxfce4ui and libxfce4util packages are distributed under the terms of the GNU Library General Public License as published by the Free Software Foundation; either version 2 of the License, or (at your option) any later version.\n\n'
		+ 'The packages thunar, xfce4-appfinder, xfce4-panel, xfce4-session, xfce4-settings, xfconf, xfdesktop and xfwm4 are distributed under the terms of the GNU General Public License as published by the Free Software Foundation; either version 2 of the License, or (at your option) any later version.\n';
}

function xfceAboutLicense(dialog: GtkDialog, label: GtkLabel, buffer: string, parent: GtkBox): void {
	label.setText(buffer);
	parent.hide();
	dialog.present();
}
function xfceAboutLicenseGpl(dialog: GtkDialog, label: GtkLabel, parent: GtkBox): void {
	xfceAboutLicense(dialog, label, aboutDialog.licenses.GPL, parent);
}
function xfceAboutLicenseLgpl(dialog: GtkDialog, label: GtkLabel, parent: GtkBox): void {
	xfceAboutLicense(dialog, label, aboutDialog.licenses.LGPL, parent);
}
function xfceAboutLicenseBsd(dialog: GtkDialog, label: GtkLabel, parent: GtkBox): void {
	xfceAboutLicense(dialog, label, aboutDialog.licenses.BSD, parent);
}
function xfceAboutHelp(context: ViewContext): void { context.send('help'); }

export function createView(context: ViewContext): ViewProgram {
	const images = new Map<string, GtkImage[]>();
	const icon = (name: string, size: number) => {
		const image = new GtkImage({ 'icon-name': name, 'pixel-size': size, visible: true, halign: 'center' });
		const list = images.get(name) ?? [];
		list.push(image);
		images.set(name, list);
		return image;
	};

	const main = new GtkBox({ orientation: 'vertical', spacing: 2, visible: true, vexpand: true, hexpand: true });
	main.element.style.height = '100%';
	const notebook = new GtkNotebook({ visible: true, vexpand: true, hexpand: true });
	notebook.element.style.minHeight = '0';
	notebook.element.style.overflow = 'hidden';
	main.packStart(notebook, true, true);
	// main.c removes System page when HAVE_GLIBTOP is false.
	const about = new GtkBox({ orientation: 'vertical', spacing: 12, visible: true, ...padding(18) });
	about.packStart(icon('xfce4-logo', 128), false, false, 12);
	about.packStart(textLabel(aboutDialog.intro));
	const components = new GtkBox({ orientation: 'vertical', spacing: 12, visible: true, ...padding(12) });
	xfceAboutAbout(components, context, icon);
	about.packStart(components);
	const outro = textLabel(aboutDialog.outro, { 'use-markup': true });
	outro.connect('activate-link', (_widget, href) => context.send('open-uri', String(href)));
	about.packStart(outro);
	const viewport = new GtkViewport({ visible: true });
	viewport.add(about);
	notebook.appendPage(scroll(viewport), 'About');
	notebook.appendPage(scroll(xfceAboutCredits()), 'Credits');
	const copyright = new GtkBox({ orientation: 'vertical', visible: true });
	copyright.packStart(scroll(textLabel(xfceAboutCopyright(), padding(9))), true, true);

	const licenseDialog = new GtkDialog({ title: aboutDialog.licenseTitle, modal: true, visible: false });
	licenseDialog.element.style.height = '100%';
	const licenseText = textLabel('', { ...padding(9), xalign: 0.5 });
	licenseDialog.getContentArea().packStart(scroll(licenseText), true, true);
	licenseDialog.addButton('Close', 0);
	const closeLicense = () => { licenseDialog.hide(); main.show(); };
	licenseDialog.connect('response', closeLicense);
	licenseDialog.connect('delete-event', () => { closeLicense(); return true; });
	const licenseButtons = new GtkBox({ orientation: 'horizontal', homogeneous: true, visible: true, halign: 'center' });
	licenseButtons.addCssClass('inline-toolbar');
	for (const [title, action] of [['GPL', xfceAboutLicenseGpl], ['LGPL', xfceAboutLicenseLgpl], ['BSD', xfceAboutLicenseBsd]] as const) {
		const button = new GtkButton({ label: title, visible: true });
		button.connect('clicked', () => action(licenseDialog, licenseText, main));
		licenseButtons.packStart(button);
	}
	copyright.packEnd(licenseButtons, false, false);
	notebook.appendPage(copyright, 'Copyright');

	const actions = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
	for (const [title, name, click] of [['Help', 'help-browser', () => xfceAboutHelp(context)], ['Close', 'window-close-symbolic', () => context.requestClose()]] as const) {
		const button = new GtkButton({ visible: true });
		const content = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
		content.packStart(icon(name, 16), false, false);
		content.packStart(textLabel(title), false, false);
		button.add(content);
		button.connect('clicked', click);
		if (title === 'Help') actions.packStart(button, false, false);
		else actions.packEnd(button, false, false);
	}
	main.packEnd(actions, false, true);
	context.root.append(main.element, licenseDialog.element);
	main.showAll();
	context.send('ready');
	return {
		receive(message: ProgramMessage) {
			if (message.type !== 'icons' || !message.payload || typeof message.payload !== 'object') return;
			const urls = message.payload as Record<string, string>;
			for (const [name, widgets] of images) for (const widget of widgets) widget.setFromFile(urls[name] ?? '');
		},
		dispose() { main.destroy(); licenseDialog.destroy(); },
	};
}
