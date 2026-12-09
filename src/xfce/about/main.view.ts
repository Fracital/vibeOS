// libxfce4ui 4.21.9, xfce4-about/main.c, GPL-2.0-or-later.
// Copyright (C) 2019 Xfce Development Team.
// GtkBuilder resource translated to vgtk widgets; worker handles platform I/O.
// Skipped: xfce_about_system and xfce_about_vendor (compile-time disabled in
// the wasm build); GObject refs and gtk_main (host owns lifecycle).
// Text buffers and transient windows use the shared vgtk implementations.
import { GtkBox, GtkButton, GtkCheckButton, GtkDialog, GtkGrid, GtkImage, GtkLabel, GtkMenu, GtkMenuItem, GtkMessageDialog, GtkNotebook, GtkScrolledWindow, GtkSeparator, GtkTextBuffer, GtkTextView, GtkViewport } from '../../vgtk';
import type { GtkWidget, GtkTextTag, ViewContext, ViewProgram, ProgramMessage } from '../../vgtk';
import { xfceContributors } from './contributors';
import { aboutDialog } from './xfce4-about-dialog';
import { docsUrl, docsUrlSlug, xfceAboutInfo } from './main.worker';

const margin = 20;
const padding = (size: number) => ({ 'margin-top': size, 'margin-bottom': size, 'margin-start': size, 'margin-end': size });

const xfce4AboutCss = `
.xfce4-about {
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a));
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
	font-size: 13px;
	box-sizing: border-box;
}
.xfce4-about .g-notebook {
	background: transparent;
	border: none;
}
.xfce4-about .g-notebook > .g-header {
	background: transparent;
	border: none;
	border-bottom: 1px solid var(--vgtk-color-borders, #2b2e39);
	padding: 0;
}
.xfce4-about .g-notebook > .g-header > .g-tabs {
	gap: 1px;
	margin: 0;
	padding: 0;
	border: none;
	background: transparent;
}
.xfce4-about .g-notebook > .g-header > .g-tabs > .g-tab {
	padding: 5px 12px;
	margin: 0;
	border: 1px solid transparent;
	border-bottom: none;
	border-radius: 2px 2px 0 0;
	color: var(--vgtk-color-insensitive_fg_color, #8b92a1);
	background: transparent;
	box-shadow: none !important;
	font-weight: 400;
}
.xfce4-about .g-notebook > .g-header > .g-tabs > .g-tab:hover {
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
}
.xfce4-about .g-notebook > .g-header > .g-tabs > .g-tab.checked,
.xfce4-about .g-notebook > .g-header > .g-tabs > .g-tab[aria-selected="true"] {
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a));
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
	border: 1px solid var(--vgtk-color-borders, #2b2e39);
	border-bottom: 1px solid var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a));
	margin-bottom: -1px;
	box-shadow: none !important;
}
.xfce4-about .g-notebook > .g-stack {
	background-color: var(--vgtk-color-theme_bg_color, var(--gtk-bg, #383c4a));
	border: 1px solid var(--vgtk-color-borders, #2b2e39);
	border-top: none;
	border-radius: 0 0 2px 2px;
}
.xfce4-about .g-scrolledwindow:has(> .g-textview) {
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #404552));
}
.xfce4-about .g-textview,
.xfce4-about .g-textview > .g-text {
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #404552));
}
.xfce4-about .inline-toolbar:not([hidden]) {
	display: flex !important;
	flex-direction: row !important;
	padding: 6px 0;
	border-top: 1px solid var(--vgtk-color-borders, #2b2e39);
	width: 100% !important;
	justify-content: center;
	align-items: center;
	gap: 6px;
	transition: none !important;
}
.xfce4-about .inline-toolbar button {
	min-width: 85px;
	flex: 0 0 auto !important;
	transition: none !important;
}
.xfce4-about-license-dialog,
.xfce4-about-license-dialog:focus,
.xfce4-about-license-dialog:focus-visible {
	outline: none !important;
}
.xfce4-about-license-dialog > .g-box {
	padding: 12px 12px 6px 12px !important;
	gap: 8px;
	box-sizing: border-box;
	height: 100%;
	min-height: 0;
}
.xfce4-about-license-dialog .g-scrolledwindow {
	border: 1px solid var(--vgtk-color-borders, #2b2e39);
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #404552));
	min-height: 0;
	overflow: hidden;
}
.xfce4-about-license-dialog .g-textview,
.xfce4-about-license-dialog .g-textview > .g-text {
	background-color: var(--vgtk-color-theme_base_color, var(--gtk-base, #404552));
	font-family: 'DejaVu Sans Mono', monospace;
	font-size: 12px;
	line-height: 1.45;
}
.xfce4-about-license-dialog .dialog-action-area {
	padding: 6px 12px 12px 12px !important;
	gap: 8px;
	flex-shrink: 0;
}
.xfce4-about-license-dialog .dialog-action-area button {
	min-height: 28px;
	min-width: 78px;
	padding: 4px 12px;
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: 6px;
}
.xfce4-about-license-dialog .dialog-action-area button img {
	width: 16px !important;
	height: 16px !important;
	flex: 0 0 16px;
}
.xfce4-about .xfce4-about-system:not([hidden]):not([data-vgtk-inactive]) {
	display: flex !important;
	flex-direction: row !important;
	flex-wrap: wrap !important;
	align-items: flex-start !important;
	gap: 20px;
	padding: 16px 20px 20px 16px;
	background-color: transparent;
	box-sizing: border-box;
	min-width: 0;
}
.xfce4-about .xfce4-about-system-logo:not([hidden]) {
	flex: 0 0 96px !important;
	width: 96px !important;
	display: flex !important;
	justify-content: center;
	align-items: flex-start !important;
	align-self: flex-start !important;
	padding-top: 2px;
}
.xfce4-about .xfce4-about-system-logo img {
	width: 96px !important;
	height: 96px !important;
	object-fit: contain;
	display: block;
}
.xfce4-about .xfce4-about-system-groups:not([hidden]) {
	display: flex !important;
	flex-direction: column !important;
	gap: 14px;
	flex: 1 1 220px;
	min-width: 0;
	align-self: flex-start !important;
}
.xfce4-about .xfce4-about-system-group:not([hidden]) {
	display: grid !important;
	grid-template-columns: minmax(88px, 118px) minmax(0, 1fr);
	column-gap: 12px;
	row-gap: 6px;
	align-items: baseline;
	min-width: 0;
}
.xfce4-about .xfce4-about-system-key {
	color: var(--vgtk-color-insensitive_fg_color, #8b92a1);
	text-align: right;
	font-size: 13px;
	white-space: nowrap;
}
.xfce4-about .xfce4-about-system-val {
	color: var(--vgtk-color-theme_fg_color, var(--gtk-fg, #d3dae3));
	text-align: left;
	font-size: 13px;
	word-break: break-word;
}
.xfce4-about .xfce4-about-actions {
	padding: 8px 12px 12px 12px;
	gap: 8px;
	align-items: center;
	box-sizing: border-box;
}
.xfce4-about .xfce4-about-actions button {
	min-height: 28px;
	min-width: 78px;
	padding: 4px 12px;
	flex: 0 0 auto;
	box-sizing: border-box;
	display: inline-flex;
	align-items: center;
	justify-content: center;
	gap: 6px;
}
.xfce4-about .xfce4-about-actions button img {
	width: 16px !important;
	height: 16px !important;
	flex: 0 0 16px;
}
`;

function ensureAboutStyle(doc: Document | null): void {
	const head = doc?.head;
	if (!head || typeof head.querySelector !== 'function') return;
	if (head.querySelector('style[data-xfce4-about-css]')) return;
	const style = doc.createElement('style');
	style.setAttribute('data-xfce4-about-css', '');
	style.textContent = xfce4AboutCss;
	head.append(style);
}

function buildSystemTab(icon: (name: string, size: number) => GtkImage): GtkScrolledWindow {
	const nav = typeof navigator !== 'undefined' ? navigator : undefined;
	const cores = nav && typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 ? nav.hardwareConcurrency : 0;
	const memGb = nav && typeof (nav as { deviceMemory?: number }).deviceMemory === 'number' ? (nav as { deviceMemory?: number }).deviceMemory : undefined;
	const groups: readonly (readonly [string, string][])[] = [
		[
			['Device', 'vibeOS'],
			['OS Name', 'vibeOS (Xfce Desktop)'],
			['OS Type', '64-bit'],
			['Distributor', 'vibeOS'],
		],
		[
			['Xfce Version', '4.20'],
			['GTK Version', '3.24'],
			['Kernel Version', 'vibeOS 0.1.0'],
			['Windowing System', 'X11'],
		],
		[
			['CPU', cores ? `Virtual CPU x ${cores}` : 'Virtual CPU'],
			['Memory', memGb ? `${memGb.toFixed(1)} GiB` : 'Browser Managed'],
			['GPU', 'WebGL / Software Renderer'],
		],
	];
	const page = new GtkBox({ orientation: 'horizontal', spacing: 24, visible: true });
	page.addCssClass('xfce4-about-system');
	const logoWrap = new GtkBox({ orientation: 'vertical', visible: true, valign: 'start' });
	logoWrap.addCssClass('xfce4-about-system-logo');
	const logoImg = icon('xfce4-logo', 128);
	logoImg.setProperty('valign', 'start');
	logoWrap.packStart(logoImg, false, false);
	page.packStart(logoWrap, false, false);
	const groupsBox = new GtkBox({ orientation: 'vertical', spacing: 18, visible: true, valign: 'start' });
	groupsBox.addCssClass('xfce4-about-system-groups');
	for (const rows of groups) {
		const grid = new GtkGrid({ visible: true, 'column-spacing': 12, 'row-spacing': 5 });
		grid.addCssClass('xfce4-about-system-group');
		rows.forEach(([key, value], rowIndex) => {
			const keyLabel = new GtkLabel({ label: key, xalign: 1, visible: true });
			keyLabel.addCssClass('xfce4-about-system-key');
			const valLabel = new GtkLabel({ label: value, xalign: 0, selectable: true, wrap: true, visible: true });
			valLabel.addCssClass('xfce4-about-system-val');
			grid.attach(keyLabel, 0, rowIndex, 1, 1);
			grid.attach(valLabel, 1, rowIndex, 1, 1);
		});
		groupsBox.packStart(grid, false, false);
	}
	page.packStart(groupsBox, true, true);
	const viewport = new GtkViewport({ visible: true });
	viewport.add(page);
	const scrolled = scroll(viewport);
	scrolled.setProperty('shadow-type', 'none');
	scrolled.setProperty('hscrollbar-policy', 'never');
	return scrolled;
}
const escapeMarkup = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/'/g, '&apos;').replace(/"/g, '&quot;');
const textLabel = (label: string, props: Record<string, unknown> = {}) => new GtkLabel({ label, wrap: true, xalign: 0, yalign: 0, visible: true, ...props });
// GTK mnemonics (use_underline) fire on Alt+letter in the focused window.
const mnemonic = (event: KeyboardEvent, letter: string) => event.altKey && !event.ctrlKey && !event.metaKey
	&& (event.key.toLowerCase() === letter || event.code === 'Key' + letter.toUpperCase());
const menuItem = (menu: GtkMenu, label: string, sensitive: boolean, activate?: () => void) => {
	const item = new GtkMenuItem({ label, visible: true, sensitive });
	if (activate) item.connect('activate', activate);
	menu.append(item);
};

// gtklabel.c gtk_label_do_popup over a link: "Open Link" and "Copy Link
// Address". The browser's own link actions (new tab on middle click, link
// drag, its context menu) do not exist in GTK and are suppressed.
function linkActions(label: GtkLabel, context: ViewContext): void {
	const link = (event: Event) => event.target instanceof Element ? event.target.closest('a') : null;
	label.element.addEventListener('contextmenu', event => {
		const anchor = link(event);
		if (!anchor) return;
		event.preventDefault();
		event.stopPropagation();
		const href = anchor.getAttribute('href') ?? '';
		const menu = new GtkMenu();
		menuItem(menu, 'Open Link', true, () => context.send('open-uri', href));
		menuItem(menu, 'Copy Link Address', true, () => { void context.clipboard?.writeText('clipboard', href).catch(error => console.error('Copy Link Address', error)); });
		menu.popupAtPointer(event, label);
	});
	label.element.addEventListener('auxclick', event => { if (link(event)) event.preventDefault(); });
	label.element.addEventListener('dragstart', event => { if (link(event)) event.preventDefault(); });
}

// gtktextview.c popup and key bindings for a non-editable view: Copy and
// Select All work, the editing items stay insensitive. A selection also
// claims PRIMARY, as gtk_text_buffer_update_primary_selection does.
function readOnlyText(view: GtkTextView, context: ViewContext): void {
	const selected = () => {
		const buffer = view.getBuffer(), bounds = buffer.getSelectionBounds();
		return bounds ? buffer.getText(bounds[0], bounds[1]) : '';
	};
	const copy = () => {
		const text = selected();
		if (text) void context.clipboard?.writeText('clipboard', text).catch(error => console.error('Copy', error));
	};
	const selectAll = (all: boolean) => {
		const buffer = view.getBuffer();
		view.grabFocus();
		if (all) buffer.selectRange(buffer.getStartIter(), buffer.getEndIter());
		else buffer.selectRange(buffer.getIterAtMark(buffer.getInsert()), buffer.getIterAtMark(buffer.getInsert()));
	};
	let primary = '';
	const claimPrimary = () => {
		const text = selected();
		if (!text || text === primary) return;
		primary = text;
		void context.clipboard?.writeText('primary', text).catch(() => {});
	};
	view.getBuffer().connect('mark-set', () => queueMicrotask(claimPrimary));
	view.connect('notify::buffer', () => { primary = ''; view.getBuffer().connect('mark-set', () => queueMicrotask(claimPrimary)); });
	view.element.addEventListener('contextmenu', event => {
		event.preventDefault();
		event.stopPropagation();
		const menu = new GtkMenu();
		menuItem(menu, 'Cut', false);
		menuItem(menu, 'Copy', Boolean(selected()), copy);
		menuItem(menu, 'Paste', false);
		menuItem(menu, 'Delete', false);
		menu.append(new GtkSeparator({ orientation: 'horizontal', visible: true }));
		menuItem(menu, 'Select All', view.getBuffer().getCharCount() > 0, () => selectAll(true));
		menuItem(menu, 'Insert Emoji', false);
		menu.popupAtPointer(event, view);
	});
	view.element.addEventListener('keydown', event => {
		const ctrl = event.ctrlKey && !event.altKey && !event.metaKey;
		const key = event.key.toLowerCase();
		if (ctrl && key === 'a') selectAll(!event.shiftKey);
		else if (ctrl && !event.shiftKey && (key === 'c' || key === 'insert')) copy();
		else return;
		event.preventDefault();
		event.stopPropagation();
	});
}

const scroll = (child: GtkWidget) => {
	const scrolled = new GtkScrolledWindow({ visible: true, 'shadow-type': 'etched-in', vexpand: true, hexpand: true });
	scrolled.add(child);
	return scrolled;
};

export function xfceAboutAbout(vbox: GtkBox, context: ViewContext, icon: (name: string, size: number) => GtkImage): void {
	for (const [name, iconName, displayName, description] of xfceAboutInfo) {
		const grid = new GtkGrid({ 'column-spacing': 12, 'row-spacing': 3, visible: true });
		grid.element.style.gridTemplateColumns = '32px minmax(0, 1fr)';
		const markup = '<b>' + escapeMarkup(displayName) + '</b> (<a href="' + docsUrl + name + docsUrlSlug + '">' + name + '</a>)';
		const component = textLabel(markup, { 'use-markup': true, valign: 'end' });
		component.connect('activate-link', (_widget, href) => context.send('open-uri', String(href)));
		linkActions(component, context);
		grid.attach(icon(iconName, 32), 0, 0, 1, 2);
		grid.attach(component, 1, 0);
		grid.attach(textLabel(description, { valign: 'start' }), 1, 1);
		vbox.add(grid);
	}
}

export function xfceAboutCreditsTranslators(buffer: GtkTextBuffer): void {
	buffer.insert(buffer.getEndIter(), 'Please see <https://www.xfce.org/about/credits>');
	buffer.insert(buffer.getEndIter(), '\n\n');
}

function insertTagged(buffer: GtkTextBuffer, text: string, tag: GtkTextTag): void {
	const offset = buffer.getCharCount();
	buffer.insert(buffer.getEndIter(), text);
	buffer.applyTag(tag, buffer.getIterAtOffset(offset), buffer.getEndIter());
}

export function xfceAboutCredits(buffer: GtkTextBuffer): void {
	const title = buffer.createTag('title', { 'pixels-below-lines': 6, scale: 1.1, weight: 700 });
	const indent = buffer.createTag('indent', { 'left-margin': 24, indent: 0, 'pixels-below-lines': 2 });
	for (const group of xfceContributors) {
		insertTagged(buffer, group.name, title);
		buffer.insert(buffer.getEndIter(), '\n');
		if (group.contributors !== null) {
			for (const user of group.contributors) {
				insertTagged(buffer, user, indent);
				buffer.insert(buffer.getEndIter(), '\n');
			}
		} else xfceAboutCreditsTranslators(buffer);
		buffer.insert(buffer.getEndIter(), '\n');
	}
	buffer.insert(buffer.getEndIter(), "If you know of anyone missing from this list; don't hesitate and file a bug on <https://gitlab.xfce.org/xfce/libxfce4ui/-/issues> .");
	buffer.insert(buffer.getEndIter(), '\n\n');
	insertTagged(buffer, 'Thanks to all who helped making this software available!', title);
	buffer.insert(buffer.getEndIter(), '\n');
}

export function xfceAboutCopyright(buffer: GtkTextBuffer): void {
	buffer.insert(buffer.getEndIter(), 'Xfce 4 is copyright Olivier Fourdan (fourdan@xfce.org). The different components are copyrighted by their respective authors.');
	buffer.insert(buffer.getEndIter(), '\n\n');
	buffer.insert(buffer.getEndIter(), 'The libxfce4ui and libxfce4util packages are distributed under the terms of the GNU Library General Public License as published by the Free Software Foundation; either version 2 of the License, or (at your option) any later version.');
	buffer.insert(buffer.getEndIter(), '\n\n');
	buffer.insert(buffer.getEndIter(), 'The packages thunar, xfce4-appfinder, xfce4-panel, xfce4-session, xfce4-settings, xfconf, xfdesktop and xfwm4 are distributed under the terms of the GNU General Public License as published by the Free Software Foundation; either version 2 of the License, or (at your option) any later version.');
	buffer.insert(buffer.getEndIter(), '\n');
}

type LicensePresenter = (buffer: GtkTextBuffer) => void;

// When a transient dialog closes, the WM gives the keyboard back to its
// parent window and GTK to the widget that had the focus there; the wasm
// About is focused again after its help or License dialog closes. Without
// this the page body keeps the focus and About's keys (Alt+C, Escape) stop
// reaching it until the next click.
function keepFocus(dialog: HTMLElement): () => void {
	// Duck-typed: the view's elements can belong to another realm's document,
	// where instanceof HTMLElement is false.
	const previous = dialog.ownerDocument.activeElement as HTMLElement | null;
	return () => {
		if (previous && typeof previous.focus === 'function' && previous.isConnected && !dialog.contains(previous)) previous.focus();
	};
}
function xfceAboutLicense(present: LicensePresenter, buffer: GtkTextBuffer): void {
	present(buffer);
}
function xfceAboutLicenseGpl(present: LicensePresenter, buffer: GtkTextBuffer): void {
	xfceAboutLicense(present, buffer);
}
function xfceAboutLicenseLgpl(present: LicensePresenter, buffer: GtkTextBuffer): void {
	xfceAboutLicense(present, buffer);
}
function xfceAboutLicenseBsd(present: LicensePresenter, buffer: GtkTextBuffer): void {
	xfceAboutLicense(present, buffer);
}
function xfceAboutHelp(context: ViewContext): void { context.send('help'); }

export function createView(context: ViewContext): ViewProgram {
	const images = new Map<string, GtkImage[]>();
	let iconUrls: Record<string, string> = {};
	const icon = (name: string, size: number) => {
		const image = new GtkImage({ 'icon-name': name, 'pixel-size': size, visible: true, halign: 'center', valign: 'center' });
		if (iconUrls[name]) image.setFromFile(iconUrls[name]);
		const list = images.get(name) ?? [];
		list.push(image);
		images.set(name, list);
		return image;
	};

	const textView = (buffer: GtkTextBuffer, properties: Record<string, unknown> = {}) => {
		const view = new GtkTextView({
			buffer, visible: true, editable: false, 'cursor-visible': false, 'wrap-mode': 'word',
			'left-margin': 3, 'right-margin': 3, ...properties,
		});
		readOnlyText(view, context);
		return view;
	};
	const main = new GtkBox({ orientation: 'vertical', spacing: 2, visible: true, vexpand: true, hexpand: true });
	main.addCssClass('xfce4-about');
	ensureAboutStyle(main.element.ownerDocument);
	Object.assign(main.element.style, { height: '100%', padding: '2px', boxSizing: 'border-box', overflow: 'hidden' });
	const notebook = new GtkNotebook({ visible: true, vexpand: true, hexpand: true, ...padding(6) });
	notebook.element.style.minHeight = '0';
	notebook.element.style.overflow = 'hidden';
	main.packStart(notebook, true, true);
	notebook.appendPage(buildSystemTab(icon), 'System');
	const about = new GtkBox({ orientation: 'vertical', spacing: 12, visible: true, ...padding(18) });
	about.packStart(icon('xfce4-logo', 128), false, false, 12);
	about.packStart(textLabel(aboutDialog.intro));
	const components = new GtkBox({ orientation: 'vertical', spacing: 12, visible: true, ...padding(12) });
	xfceAboutAbout(components, context, icon);
	about.packStart(components);
	const outro = textLabel(aboutDialog.outro, { 'use-markup': true });
	outro.connect('activate-link', (_widget, href) => context.send('open-uri', String(href)));
	linkActions(outro, context);
	about.packStart(outro);
	const viewport = new GtkViewport({ visible: true });
	viewport.add(about);
	const aboutScroll = scroll(viewport);
	aboutScroll.setProperty('shadow-type', 'none');
	aboutScroll.setProperty('hscrollbar-policy', 'never');
	notebook.appendPage(aboutScroll, 'About');
	const creditsBuffer = new GtkTextBuffer();
	xfceAboutCredits(creditsBuffer);
	const creditsScroll = scroll(textView(creditsBuffer, { 'top-margin': 12, 'bottom-margin': 12, 'left-margin': 12, 'right-margin': 12 }));
	creditsScroll.setProperty('hscrollbar-policy', 'never');
	notebook.appendPage(creditsScroll, 'Credits');
	const copyright = new GtkBox({ orientation: 'vertical', visible: true });
	const copyrightBuffer = new GtkTextBuffer();
	xfceAboutCopyright(copyrightBuffer);
	const copyrightScroll = scroll(textView(copyrightBuffer, { 'top-margin': 8, 'bottom-margin': 8, 'left-margin': 10, 'right-margin': 10 }));
	copyrightScroll.setProperty('hscrollbar-policy', 'never');
	copyright.packStart(copyrightScroll, true, true);

	const licenseBuffers = {
		GPL: new GtkTextBuffer({ text: aboutDialog.licenses.GPL }),
		LGPL: new GtkTextBuffer({ text: aboutDialog.licenses.LGPL }),
		BSD: new GtkTextBuffer({ text: aboutDialog.licenses.BSD }),
	};
	const licenseDialog = new GtkDialog({ title: aboutDialog.licenseTitle, modal: true, visible: false,
		'window-position': 'center-on-parent',
		'default-width': aboutDialog.licenseWidth, 'default-height': aboutDialog.licenseHeight });
	licenseDialog.addCssClass('xfce4-about-license-dialog');
	const licenseText = textView(licenseBuffers.GPL, { justification: 'left', 'top-margin': 10, 'bottom-margin': 10, 'left-margin': 12, 'right-margin': 12 });
	const licenseScroll = scroll(licenseText);
	licenseScroll.setProperty('hscrollbar-policy', 'never');
	licenseScroll.setProperty('vscrollbar-policy', 'automatic');
	licenseScroll.setProperty('overlay-scrolling', false);
	licenseDialog.getContentArea().packStart(licenseScroll, true, true);
	const licenseCloseBtn = new GtkButton({
		label: '_Close',
		'use-underline': true,
		image: icon('window-close-symbolic', 16),
		'always-show-image': true,
		visible: true,
	});
	licenseCloseBtn.element.style.boxSizing = 'border-box';
	licenseCloseBtn.element.style.minWidth = '78px';
	licenseCloseBtn.element.style.minHeight = '28px';
	licenseCloseBtn.connect('clicked', () => licenseDialog.response(0));
	licenseDialog.getActionArea().packStart(licenseCloseBtn);
	let closeTransient: (() => void) | undefined;
	let restoreLicenseFocus: (() => void) | undefined;
	const closeLicense = () => {
		licenseDialog.hide();
		closeTransient?.();
		closeTransient = undefined;
		restoreLicenseFocus?.();
		restoreLicenseFocus = undefined;
	};
	licenseDialog.connect('response', closeLicense);
	licenseDialog.connect('delete-event', () => { closeLicense(); return true; });
	licenseDialog.element.addEventListener('keydown', event => {
		if (!mnemonic(event, 'c')) return;
		event.preventDefault();
		closeLicense();
	});
	const presentLicense: LicensePresenter = buffer => {
		if (!context.mountTransient) throw Error('About License requires a transient WM host');
		licenseText.setBuffer(buffer);
		licenseScroll.getVadjustment().setValue(0);
		restoreLicenseFocus ??= keepFocus(licenseDialog.element);
		closeTransient ??= context.mountTransient(licenseDialog);
		licenseDialog.present();
		licenseCloseBtn.grabFocus();
	};
	const licenseButtons = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true, halign: 'center' });
	licenseButtons.addCssClass('inline-toolbar');
	for (const [title, action] of [['GPL', xfceAboutLicenseGpl], ['LGPL', xfceAboutLicenseLgpl], ['BSD', xfceAboutLicenseBsd]] as const) {
		const button = new GtkButton({ label: title, visible: true, 'width-request': 85 });
		button.element.style.boxSizing = 'border-box';
		button.connect('clicked', () => action(presentLicense, licenseBuffers[title]));
		licenseButtons.packStart(button, false, false);
	}
	copyright.packEnd(licenseButtons, false, false);
	notebook.appendPage(copyright, 'Copyright');

	let helpDialog: GtkDialog | undefined;
	let closeHelp: (() => void) | undefined;
	const showHelp = () => {
		if (helpDialog || !context.mountTransient) return;
		const dialog = new GtkMessageDialog({
			title: 'Read the manual',
			'message-type': 'question',
			buttons: 'none',
			'icon-name': 'dialog-question',
			modal: true,
			resizable: false,
			visible: true,
			text: 'Do you want to read the manual online?',
			'secondary-text': 'You will be redirected to the documentation website where the help pages are maintained and translated.',
		});
		const restoreFocus = keepFocus(dialog.element);
		helpDialog = dialog;
		const always = new GtkCheckButton({ label: 'Always go directly to the online documentation', visible: true, halign: 'end', hexpand: true, 'margin-start': 6, 'margin-end': 6 });
		always.connect('toggled', () => context.send('help-auto', always.getActive()));
		dialog.getMessageArea().packEnd(always, false, true);
		dialog.addButton('Cancel', -9);
		dialog.addButton('Read Online', -8);
		dialog.setDefaultResponse(-8);
		dialog.element.addEventListener('keydown', event => {
			if (mnemonic(event, 'c')) dialog.response(-9);
			else if (mnemonic(event, 'r')) dialog.response(-8);
			else if (mnemonic(event, 'a')) always.setActive(!always.getActive());
			else return;
			event.preventDefault();
		});
		dialog.connect('response', (_dialog, response) => {
			context.send('help-response', response === -8);
			closeHelp?.();
			closeHelp = undefined;
			helpDialog = undefined;
			dialog.destroy();
			restoreFocus();
		});
		closeHelp = context.mountTransient(dialog);
		dialog.present();
	};
	const actions = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true });
	actions.addCssClass('xfce4-about-actions');
	for (const [title, iconName, click] of [
		['Help', 'help-browser', () => xfceAboutHelp(context)],
		['Close', 'window-close-symbolic', () => context.requestClose()],
	] as const) {
		const button = new GtkButton({ visible: true });
		if (iconName) {
			const box = new GtkBox({ orientation: 'horizontal', spacing: 6, visible: true, halign: 'center', valign: 'center' });
			box.packStart(icon(iconName, 16), false, false);
			box.packStart(new GtkLabel({ label: title, visible: true }), false, false);
			button.add(box);
			button.addCssClass('image-button');
		} else {
			button.setLabel(title);
		}
		button.addCssClass('text-button');
		button.element.style.boxSizing = 'border-box';
		button.element.style.minWidth = '78px';
		button.element.style.minHeight = '28px';
		button.connect('clicked', click);
		if (title === 'Help') actions.packStart(button, false, false);
		else actions.packEnd(button, false, false);
	}
	main.packEnd(actions, false, true);
	// XfceTitledDialog: Escape is gtk_dialog_close, a delete-event that main.c
	// turns into gtk_main_quit; _Help and _Close are mnemonics.
	// A mapped GtkWindow owns keyboard focus even when no child widget has
	// it, so a click on an unfocusable part (the logo, a label) must still
	// leave the keys with this window.
	const root = context.root;
	root.tabIndex = -1;
	root.addEventListener('pointerdown', event => {
		if (event.target instanceof Element && event.target.closest('button,input,textarea,a,[tabindex]:not([tabindex="-1"]),[contenteditable="true"],.g-text')) return;
		queueMicrotask(() => root.focus({ preventScroll: true }));
	});
	root.addEventListener('keydown', event => {
		if (event.defaultPrevented) return;
		if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && !event.shiftKey && !event.metaKey) context.requestClose();
		else if (mnemonic(event, 'h')) xfceAboutHelp(context);
		else if (mnemonic(event, 'c')) context.requestClose();
		else return;
		event.preventDefault();
		event.stopPropagation();
	});
	root.append(main.element);
	requestAnimationFrame(() => { if (root.isConnected && !root.contains(document.activeElement)) root.focus({ preventScroll: true }); });
	main.showAll();
	context.send('ready');
	return {
		receive(message: ProgramMessage) {
			if (message.type === 'help-confirm') { showHelp(); return; }
			if (message.type !== 'icons' || !message.payload || typeof message.payload !== 'object') return;
			const urls = iconUrls = message.payload as Record<string, string>;
			for (const [name, widgets] of images) for (const widget of widgets) widget.setFromFile(urls[name] ?? '');
		},
		dispose() { closeTransient?.(); closeHelp?.(); helpDialog?.destroy(); main.destroy(); licenseDialog.destroy(); for (const buffer of [creditsBuffer, copyrightBuffer, ...Object.values(licenseBuffers)]) buffer.dispose(); },
	};
}
