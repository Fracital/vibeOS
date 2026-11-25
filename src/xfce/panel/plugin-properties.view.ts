// xfce4-panel e801d6e2, separator-dialog.glade, showdesktop-dialog.glade.
// Each dialog binds directly to its plugin's xfconf properties via the worker.
import { GtkBox, GtkCheckButton, GtkComboBoxText, GtkDialog, GtkFrame, GtkLabel, GtkSpinButton, type GtkWidget } from '../../vgtk/index.ts';
import type { ConfiguredPlugin } from './panel-application.ts';
import { propertySpec, type PropertyValue } from './plugin-properties.ts';

export const pluginTitles: Record<string, string> = {
	applicationsmenu: 'Applications Menu', tasklist: 'Window Buttons', separator: 'Separator',
	pager: 'Workspace Switcher', systray: 'Status Tray Items', clock: 'Clock',
	actions: 'Action Buttons', showdesktop: 'Show Desktop', launcher: 'Launcher', directorymenu: 'Directory Menu',
};

export class PluginPropertiesView extends GtkDialog {
	private updating = false;
	private readonly bindings = new Map<string, {set(value: PropertyValue): void}>();
	private boundProperties: ConfiguredPlugin['properties'];
	private separatorSize?: GtkSpinButton;
	constructor(readonly plugin: ConfiguredPlugin, private readonly changed: (key: string, value: PropertyValue) => void, help: () => void) {
		super({title: pluginTitles[plugin.name ?? ''] ?? plugin.name, resizable: false, visible: true});
		this.boundProperties = plugin.properties;
		const content = this.getContentArea();
		content.setProperty('spacing', 6);
		content.element.style.padding = '6px';
		if (plugin.name === 'separator') {
			const box = this.frame('Appearance');
			this.combo(box, 'Style:', 'style', ['Transparent', 'Separator', 'Handle', 'Dots']);
			this.check(box, 'Expand', 'expand');
			this.separatorSize = this.spin(box, 'Size:', 'size', 1, 0xffffffff);
		} else if (plugin.name === 'showdesktop') {
			const box = this.frame('Behavior');
			this.check(box, 'Show on mouse hover', 'show-on-hover');
			this.check(box, 'Show tooltip', 'show-tooltip');
		}
		this.updateProperties(plugin.properties);
		this.addButton('Help', -11);
		this.addButton('Close', -7);
		this.setDefaultResponse(-7);
		this.connect('response', (_, response) => {
			if (response === -11) help();
			else this.destroy();
		});
	}
	private frame(title: string): GtkBox {
		const frame = new GtkFrame({label:title, 'shadow-type':'none', visible:true});
		const box = new GtkBox({orientation:'vertical', spacing:6, visible:true, 'margin-start':12, 'margin-top':6, 'margin-bottom':6});
		frame.add(box); this.getContentArea().packStart(frame, false, true);
		return box;
	}
	private row(box: GtkBox, title: string, control: GtkWidget): void {
		const row = new GtkBox({orientation:'horizontal', spacing:6, visible:true});
		row.packStart(new GtkLabel({label:title, xalign:0, visible:true}), true, true);
		row.packEnd(control, false, false);
		box.packStart(row, false, true);
	}
	private check(box: GtkBox, label: string, key: string): GtkCheckButton {
		const widget = new GtkCheckButton({label, visible:true});
		box.packStart(widget,false,true);
		this.bindings.set(key,{set: value => widget.setActive(Boolean(value))});
		widget.connect('toggled', () => this.change(key,widget.getActive()));
		return widget;
	}
	private combo(box: GtkBox, label: string, key: string, options: string[]): void {
		const widget = new GtkComboBoxText({visible:true});
		options.forEach((option, i) => widget.append(String(i),option));
		this.row(box,label,widget);
		this.bindings.set(key,{set:value => widget.setProperty('active',Number(value))});
		widget.connect('changed', () => this.change(key,widget.getProperty<number>('active')));
	}
	private spin(box: GtkBox, label: string, key: string, min: number, max: number): GtkSpinButton {
		const widget = new GtkSpinButton({visible:true,lower:min,upper:max,step:1,numeric:true});
		this.row(box,label,widget);
		this.bindings.set(key,{set:value => widget.setValue(Number(value))});
		widget.connect('value-changed', () => this.change(key,widget.getValueAsInt()));
		return widget;
	}
	private change(key: string, value: PropertyValue): void {
		if (this.updating) return;
		this.boundProperties={...this.boundProperties,[key]:value};
		if(key==='expand') this.separatorSize?.setSensitive(!value);
		this.changed(key,value);
	}
	updateProperties(properties: ConfiguredPlugin['properties']): void {
		this.updating=true;
		try {
			this.boundProperties=properties;
			for(const [key,binding] of this.bindings) {
				const spec=propertySpec(this.plugin.name ?? '',key);
				const value=properties[key] ?? spec?.initial;
				if(typeof value==='boolean'||typeof value==='number'||typeof value==='string') binding.set(value);
			}
			this.separatorSize?.setSensitive(properties.expand!==true);
		} finally { this.updating=false; }
	}
}
