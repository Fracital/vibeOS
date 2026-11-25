// View-only helpers for the upstream Glade layouts. vgtk owns all widgets.
import { GtkBox, GtkButton, GtkCheckButton, GtkComboBoxText, GtkFrame, GtkLabel, GtkNotebook,
	GtkRadioButton, GtkScale, GtkDialog, GtkImage, type GtkWidget, type ViewContext } from '../../vgtk/index.ts';
import { RangeDebouncer } from './range-debouncer.ts';
import type { SettingMap, SettingValue } from './bindings.ts';
import { DialogPresenter } from './shortcut-dialog.ts';

export const mnemonic = (label: string): string => label.replace(/_(.)/g, '$1');
export const box = (vertical = true, spacing = 6, margin = 0): GtkBox =>
	new GtkBox({orientation: vertical ? 'vertical' : 'horizontal', spacing,
		'margin-top': margin, 'margin-bottom': margin, 'margin-start': margin, 'margin-end': margin});
export const label = (text: string, markup = false): GtkLabel =>
	new GtkLabel({label: mnemonic(text), xalign: 0, 'use-markup': markup});
export const frame = (title: string, child: GtkWidget): GtkFrame => {
	const widget = new GtkFrame({label: mnemonic(title), 'shadow-type': 'none'});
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

	constructor(context: ViewContext) {
		this.context = context;
		this.helpPresenter = new DialogPresenter(context);
		this.root.packStart(this.notebook, true, true);
		const actions = box(false);
		const help = new GtkButton({label: 'Help'});
		const close = new GtkButton({label: 'Close'});
		help.connect('clicked', () => this.context.send('help'));
		close.connect('clicked', () => this.context.requestClose());
		actions.packStart(help);
		actions.packEnd(close);
		this.root.packEnd(actions);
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
