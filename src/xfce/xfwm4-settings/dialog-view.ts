// View-only helpers for the upstream Glade layouts. vgtk owns all widgets.
import { GtkBox, GtkButton, GtkCheckButton, GtkComboBoxText, GtkFrame, GtkLabel, GtkNotebook,
	GtkRadioButton, GtkScale, GtkDialog, GtkImage, type GtkWidget, type ViewContext } from '../../vgtk/index.ts';
import { RangeDebouncer } from './range-debouncer.ts';
import type { SettingMap, SettingValue } from './bindings.ts';
import type { DialogContext } from './shortcut-dialog.ts';
import type { DialogChrome } from './cli.ts';
import { xfceMessageDialogNew, runXfceMessageDialog } from '../libxfce4ui/xfce-dialogs.view.ts';
import type { XfceMessageDialogSpec } from '../libxfce4ui/xfce-dialogs.ts';

// The 'xfce-dialog' message: the worker's XfceMessageDialogSpec with the icon
// URLs it resolved (keyed name + '@' + pixel size, as help.ts iconKey does).
export interface MessageDialogRequest { id: number; spec: XfceMessageDialogSpec; icons: Readonly<Record<string, string>> }

export const box = (vertical = true, spacing = 6, margin = 0): GtkBox =>
	new GtkBox({orientation: vertical ? 'vertical' : 'horizontal', spacing,
		'margin-top': margin, 'margin-bottom': margin, 'margin-start': margin, 'margin-end': margin});
// gtk_label_new_with_mnemonic: the Glade labels keep their '_' marker and
// underline the mnemonic through vgtk use-underline (commit 36de846d).
export const label = (text: string, markup = false): GtkLabel =>
	new GtkLabel({label: text, xalign: 0, 'use-markup': markup, 'use-underline': true});
// Every frame label of the three Glade files is bold: "<b>...</b>" markup
// in xfwm4-dialog.glade and xfwm4-tweaks-dialog.glade, a weight attribute
// in xfwm4-workspace-dialog.glade. use_underline keeps the frame mnemonic
// (for example The_me, Title _alignment).
export const frame = (title: string, child: GtkWidget): GtkFrame => {
	const widget = new GtkFrame({'shadow-type': 'none'});
	const text = title.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	widget.setLabelWidget(new GtkLabel({label: '<b>' + text + '</b>', 'use-markup': true, 'use-underline': true, xalign: 0}));
	widget.element.style.display = 'flex';
	widget.element.style.flexDirection = 'column';
	child.setProperty('margin-start', 12);
	child.setProperty('margin-top', 6);
	widget.add(child);
	return widget;
};

export class DialogView {
	readonly root = box(true, 0);
	readonly notebook = new GtkNotebook({vexpand: true, hexpand: true, 'margin-top':6, 'margin-bottom':6, 'margin-start':6, 'margin-end':6});
	protected applying = true;
	protected values: SettingMap = {};
	private readonly updates: ((values: SettingMap) => void)[] = [];
	private readonly ranges: RangeDebouncer[] = [];
	protected readonly context: ViewContext;
	private readonly helpButton: GtkButton;
	private readonly closeButton: GtkButton;
	private header?: GtkBox;

	constructor(context: ViewContext) {
		this.context = context;
		Object.assign(this.root.element.style, {width: '100%', height: '100%', minWidth: '0', minHeight: '0', overflow: 'hidden'});
		Object.assign(this.notebook.element.style, {minWidth: '0', minHeight: '0', overflow: 'hidden'});
		this.root.packStart(this.notebook, true, true);
		const actions = box(false, 8);
		actions.setProperty('margin-start', 12);
		actions.setProperty('margin-end', 12);
		actions.setProperty('margin-top', 4);
		actions.setProperty('margin-bottom', 12);
		// xfwm4-dialog.glade _Help and _Close (use_underline), Alt+H and Alt+C.
		const help = new GtkButton({label: '_Help', 'use-underline': true});
		const close = new GtkButton({label: '_Close', 'use-underline': true});
		Object.assign(help.element.style, {minWidth: '72px', flex: '0 0 auto'});
		Object.assign(close.element.style, {minWidth: '72px', flex: '0 0 auto'});
		help.connect('clicked', () => this.context.send('help'));
		close.connect('clicked', () => this.response(0));
		actions.packStart(help);
		actions.packEnd(close);
		this.root.packEnd(actions);
		this.helpButton = help;
		this.closeButton = close;
		this.root.element.addEventListener('keydown', event => this.keyPress(event));
	}

	// The non-Help responses of xfwm_settings_response,
	// wm_tweaks_dialog_response and workspace_dialog_response all run
	// gtk_main_quit, which the process turns into exit status 0.
	private response(_responseId: number): void { this.context.requestClose(); }

	// GtkDialog binds Escape and XfceTitledDialog Ctrl+W and Ctrl+Shift+W
	// (xfce-titled-dialog.c:135-138) to "close", which sends the dialog a
	// delete event: response GTK_RESPONSE_DELETE_EVENT. Window bindings run
	// after the focus widget, so a key a widget consumed does not close.
	private keyPress(event: KeyboardEvent): void {
		if (event.defaultPrevented || event.altKey || event.metaKey) return;
		const target = event.target instanceof Element ? event.target.closest('[role="dialog"]') : null;
		if (target && this.root.element.contains(target)) return;
		const escape = event.key === 'Escape' && !event.ctrlKey && !event.shiftKey;
		const closeKey = event.ctrlKey && (event.key === 'w' || event.key === 'W');
		if (!escape && !closeKey) return;
		event.preventDefault();
		this.response(-4);
	}

	// xfce_titled_dialog_init and the Glade button images. With a header
	// bar the title moves into it beside a close button, and the action
	// buttons stay at the bottom, Help secondary
	// (xfce_titled_dialog_constructed). The header bar draws only the
	// close window button: the view cannot minimize or maximize its frame.
	configureChrome(chrome: DialogChrome): void {
		const image = (name: string) => chrome.icons?.[name] ? new GtkImage({'icon-name': name, src: chrome.icons[name], 'pixel-size': 16}) : undefined;
		const helpImage = image('help-browser-symbolic'), closeImage = image('window-close-symbolic');
		if (helpImage) this.helpButton.setProperty('image', helpImage);
		if (closeImage) this.closeButton.setProperty('image', closeImage);
		this.header?.destroy();
		this.header = undefined;
		if (!chrome.useHeader) return;
		const header = box(false, 6);
		header.element.classList.add('g-headerbar', 'titlebar', 'header-bar');
		const title = new GtkLabel({label: chrome.title, hexpand: true});
		title.element.classList.add('title');
		header.packStart(title, true, true);
		const close = new GtkButton({relief: 'none'});
		close.element.classList.add('titlebutton', 'close');
		const icon = image('window-close-symbolic');
		if (icon) close.setProperty('image', icon);
		close.setProperty('always-show-image', true);
		close.connect('clicked', () => this.response(-4));
		header.packEnd(close);
		this.root.packStart(header);
		this.root.reorderChild(header, 0);
		this.header = header;
		if (this.root.element.isConnected) header.showAll();
	}

	page(name: string, vertical = true, margin = 12): GtkBox {
		const page = box(vertical, 6, margin);
		Object.assign(page.element.style, {minWidth: '0', minHeight: '0', overflowY: 'auto', overflowX: 'hidden', boxSizing: 'border-box'});
		// gtk_notebook_append_page_menu with a mnemonic tab label: Alt+letter
		// switches to the page (gtk_notebook_mnemonic_activate_switch_page).
		this.notebook.appendPage(page, new GtkLabel({label: name, 'use-underline': true, visible: true}));
		return page;
	}

	protected set(key: string, value: SettingValue): void {
		if (!this.applying) this.context.send('set', {key, value});
	}
	protected updateWith(update: (values: SettingMap) => void): void { this.updates.push(update); }

	check(parent: GtkBox, key: string, text: string, integer = false, expand = false): GtkCheckButton {
		const widget = new GtkCheckButton({label: text, 'use-underline': true, name: key});
		widget.connect('toggled', () => this.set(key, integer ? Number(widget.getActive()) : widget.getActive()));
		this.updateWith(values => widget.setActive(Boolean(values[key])));
		parent.packStart(widget, expand, true);
		return widget;
	}

	radio(parent: GtkBox, key: string, text: string, value: SettingValue, group?: GtkRadioButton, expand = false): GtkRadioButton {
		const widget = new GtkRadioButton({label: text, 'use-underline': true, group, name: key + '-' + value});
		widget.connect('toggled', () => { if (widget.getActive()) this.set(key, value); });
		this.updateWith(values => { if (Object.is(values[key], value)) widget.setActive(true); });
		parent.packStart(widget, expand, true);
		return widget;
	}

	combo(parent: GtkBox, key: string, choices: readonly (readonly [string,string])[]): GtkComboBoxText {
		const widget = new GtkComboBoxText({name: key});
		Object.assign(widget.element.style, {minWidth: '0', maxWidth: '100%'});
		for (const [text, value] of choices) widget.append(value, text);
		widget.connect('changed', () => {
			const value = widget.getProperty<string>('active-id');
			if (value !== undefined) this.set(key, value);
		});
		this.updateWith(values => widget.setProperty('active-id', String(values[key])));
		parent.packStart(widget);
		return widget;
	}

	scale(parent: GtkBox, key: string, text: string, min: number, max: number,
		low: string, high: string, debounce = true): GtkScale {
		const caption = label(text);
		parent.packStart(caption);
		const row = box(false, 12);
		row.element.style.alignItems = 'center';
		row.setProperty('margin-start', 12);
		row.packStart(label('<i>' + low + '</i>', true));
		const widget = new GtkScale({min, max, step: 1, 'draw-value': false, name: key, hexpand: true});
		// xfwm4-dialog.glade mnemonic_widget: Alt+letter focuses the scale.
		caption.setMnemonicWidget(widget);
		if (debounce) this.ranges.push(RangeDebouncer.bind(widget, value => this.set(key, value)));
		else widget.connect('value-changed', () => this.set(key, widget.getValue()));
		this.updateWith(values => widget.setValue(Number(values[key])));
		row.packStart(widget, true, true);
		row.packStart(label('<i>' + high + '</i>', true));
		parent.packStart(row);
		return widget;
	}

	// The worker's xfce_dialog_show_help question and xfce_dialog_show_error
	// (and xfwm4's reset confirmation) arrive as one XfceMessageDialogSpec,
	// built on vgtk by xfce-dialogs.view.ts. Each check toggle and the final
	// response go back to the worker; the worker owns what they mean.
	showMessageDialog(request: MessageDialogRequest): void {
		const iconSource = (name: string, size: number): string | undefined => request.icons[name + '@' + size];
		const {dialog} = xfceMessageDialogNew(request.spec, {
			iconSource,
			toggled: active => this.context.send('xfce-dialog-toggled', {id: request.id, active}),
		});
		void runXfceMessageDialog(dialog, widget => this.autoMountDialog(widget))
			.then(response => this.context.send('xfce-dialog-response', {id: request.id, response}));
	}

	// ViewContext.mountTransient puts a child dialog on screen with the shared
	// WM frame; without it the dialog is an inert overlay in the native window
	// until that adapter lands (not a parity claim). Returns an idempotent
	// unmount.
	protected mountDialog(dialog: GtkDialog): () => void {
		const context = this.context as DialogContext;
		if (context.mountTransient) {
			const release = context.mountTransient(dialog);
			let done = false;
			return () => { if (!done) { done = true; release(); } };
		}
		const parent = this.context.root;
		const previous = parent.ownerDocument.activeElement as HTMLElement | null;
		const children = [...parent.children] as HTMLElement[];
		const inert = children.map(child => child.inert);
		for (const child of children) child.inert = true;
		parent.append(dialog.element);
		let done = false;
		return () => {
			if (done) return;
			done = true;
			children.forEach((child, index) => { child.inert = inert[index]; });
			if (previous?.isConnected) previous.focus({preventScroll: true});
		};
	}
	// Mount for runXfceMessageDialog, which destroys the dialog itself: unmount
	// on that destroy.
	private autoMountDialog(dialog: GtkDialog): void {
		const release = this.mountDialog(dialog);
		dialog.connect('destroy', () => release());
	}

	apply(values: SettingMap): void {
		this.values = values;
		this.applying = true;
		try { for (const update of this.updates) update(values); }
		finally { this.applying = false; }
	}
	mount(): void {
		// GtkWindow allocates its client area to the dialog's vbox, rather than
		// allowing the vbox's natural height to grow a toplevel scrollbar.
		this.root.element.style.width = '100%';
		this.root.element.style.height = '100%';
		this.root.element.style.minHeight = '0';
		this.root.element.style.boxSizing = 'border-box';
		this.context.root.replaceChildren(this.root.element);
		this.root.showAll();
	}
	dispose(): void {
		this.applying = true;
		for (const range of this.ranges) range.finalize();
		this.root.destroy();
	}
}
