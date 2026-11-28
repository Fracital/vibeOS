// View-only helpers for the upstream Glade layouts. vgtk owns all widgets.
import { GtkBox, GtkButton, GtkCheckButton, GtkComboBoxText, GtkFrame, GtkLabel, GtkNotebook,
	GtkRadioButton, GtkScale, GtkDialog, GtkImage, type GtkWidget, type ViewContext } from '../../vgtk/index.ts';
import { RangeDebouncer } from './range-debouncer.ts';
import type { SettingMap, SettingValue } from './bindings.ts';
import { DialogPresenter } from './shortcut-dialog.ts';
import type { DialogChrome } from './cli.ts';

export const mnemonic = (label: string): string => label.replace(/_(.)/g, '$1');
export const box = (vertical = true, spacing = 6, margin = 0): GtkBox =>
	new GtkBox({orientation: vertical ? 'vertical' : 'horizontal', spacing,
		'margin-top': margin, 'margin-bottom': margin, 'margin-start': margin, 'margin-end': margin});
export const label = (text: string, markup = false): GtkLabel =>
	new GtkLabel({label: mnemonic(text), xalign: 0, 'use-markup': markup});
// Every frame label of the three Glade files is bold: "<b>...</b>" markup
// in xfwm4-dialog.glade and xfwm4-tweaks-dialog.glade, a weight attribute
// in xfwm4-workspace-dialog.glade.
export const frame = (title: string, child: GtkWidget): GtkFrame => {
	const widget = new GtkFrame({'shadow-type': 'none'});
	const text = mnemonic(title).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	widget.setLabelWidget(new GtkLabel({label: '<b>' + text + '</b>', 'use-markup': true, xalign: 0}));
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
	private readonly helpPresenter: DialogPresenter;
	private readonly helpButton: GtkButton;
	private readonly closeButton: GtkButton;
	private header?: GtkBox;

	constructor(context: ViewContext) {
		this.context = context;
		this.helpPresenter = new DialogPresenter(context);
		this.root.packStart(this.notebook, true, true);
		const actions = box(false);
		const help = new GtkButton({label: 'Help'});
		const close = new GtkButton({label: 'Close'});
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
		this.notebook.appendPage(page, mnemonic(name));
		return page;
	}

	protected set(key: string, value: SettingValue): void {
		if (!this.applying) this.context.send('set', {key, value});
	}
	protected updateWith(update: (values: SettingMap) => void): void { this.updates.push(update); }

	check(parent: GtkBox, key: string, text: string, integer = false, expand = false): GtkCheckButton {
		const widget = new GtkCheckButton({label: mnemonic(text), name: key});
		widget.connect('toggled', () => this.set(key, integer ? Number(widget.getActive()) : widget.getActive()));
		this.updateWith(values => widget.setActive(Boolean(values[key])));
		parent.packStart(widget, expand, true);
		return widget;
	}

	radio(parent: GtkBox, key: string, text: string, value: SettingValue, group?: GtkRadioButton, expand = false): GtkRadioButton {
		const widget = new GtkRadioButton({label: mnemonic(text), group, name: key + '-' + value});
		widget.connect('toggled', () => { if (widget.getActive()) this.set(key, value); });
		this.updateWith(values => { if (Object.is(values[key], value)) widget.setActive(true); });
		parent.packStart(widget, expand, true);
		return widget;
	}

	combo(parent: GtkBox, key: string, choices: readonly (readonly [string,string])[]): GtkComboBoxText {
		const widget = new GtkComboBoxText({name: key});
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
		parent.packStart(label(text));
		const row = box(false, 12);
		row.setProperty('margin-start', 12);
		row.packStart(label('<i>' + low + '</i>', true));
		const widget = new GtkScale({min, max, step: 1, 'draw-value': false, name: key, hexpand: true});
		if (debounce) this.ranges.push(RangeDebouncer.bind(widget, value => this.set(key, value)));
		else widget.connect('value-changed', () => this.set(key, widget.getValue()));
		this.updateWith(values => widget.setValue(Number(values[key])));
		row.packStart(widget, true, true);
		row.packStart(label('<i>' + high + '</i>', true));
		parent.packStart(row);
		return widget;
	}

	showHelp(icon: string): void {
		const dialog = new GtkDialog({title:'Read the manual',modal:true});
		const row = box(false,12,12);
		row.packStart(new GtkImage({src:icon,'pixel-size':48}));
		const text = box(true,12);
		text.packStart(new GtkLabel({label:'<big><b>Do you want to read the manual online?</b></big>','use-markup':true,wrap:true,xalign:0}));
		text.packStart(new GtkLabel({label:'You will be redirected to the documentation website where the help pages are maintained and translated.',wrap:true,xalign:0}));
		row.packStart(text,true,true);
		dialog.getContentArea().packStart(row,true,true);
		const automatic = new GtkCheckButton({label:'Always go directly to the online documentation','halign':'end','margin-start':6,'margin-end':6,hexpand:true});
		automatic.connect('toggled',()=>this.context.send('help-auto',automatic.getActive()));
		dialog.getContentArea().packEnd(automatic,false,true);
		dialog.addButton('Cancel',-9);
		dialog.addButton('Read Online',-8);
		dialog.setDefaultResponse(-8);
		this.helpPresenter.show(dialog,response=>this.context.send('help-response',response===-8));
	}
	showHelpError(error:string):void {
		void this.helpPresenter.confirm('Error','Failed to open web browser for online documentation\n'+error,'Close');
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
		this.helpPresenter.cancel();
		this.applying = true;
		for (const range of this.ranges) range.finalize();
		this.root.destroy();
	}
}
