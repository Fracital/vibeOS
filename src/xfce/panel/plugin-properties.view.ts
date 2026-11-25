// xfce4-panel e801d6e2, separator-dialog.glade, showdesktop-dialog.glade.
// Each dialog binds directly to its plugin's xfconf properties via the worker.
import { GtkBox, GtkCheckButton, GtkComboBoxText, GtkDialog, GtkFrame, GtkLabel, GtkSpinButton, GtkEntry, GtkSwitch, GtkNotebook, GtkRadioButton, GtkFileChooserButton, type GtkWidget } from '../../vgtk/index.ts';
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
	private readonly dependencies: (()=>void)[]=[];
	private readonly modeControls: {widget:GtkWidget;modes:number[]}[]=[];
	private values = new Map<string,PropertyValue>();
	constructor(readonly plugin: ConfiguredPlugin, private readonly changed: (key: string, value: PropertyValue) => void, help: () => void, private readonly chooseFile?:(key:string,initial:string,folder:boolean)=>void) {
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
		} else if(plugin.name==='pager'){
			const box=this.frame('Appearance');
			const appearance=new GtkComboBoxText({visible:true,active:0,sensitive:false});
			appearance.appendText('Buttons');appearance.appendText('Miniature View');this.row(box,'Appearance:',appearance);
			this.spin(box,'Number of rows:','rows',1,10);
			this.toggle(box,'Show workspace numbers','numbering');
			this.toggle(box,'Switch workspaces using the mouse wheel','workspace-scrolling');
			const wrap=this.toggle(box,'Wrap around workspaces','wrap-workspaces');
			this.dependencies.push(()=>wrap.setSensitive(this.values.get('workspace-scrolling')!==false));
		} else if(plugin.name==='tasklist'){
			const appearance=this.frame('Appearance');
			this.check(appearance,'Show button labels','show-labels');
			this.check(appearance,'Show flat buttons','flat-buttons');
			this.check(appearance,'Show handle','show-handle');
			this.check(appearance,'Show tooltips','show-tooltips');
			this.combo(appearance,'Sorting order:','sort-order',['Timestamp','Group title and timestamp','Window title','Group title and window title','None, allow drag-and-drop']);
			const behavior=this.frame('Behaviour');
			this.combo(behavior,'Middle click action:','middle-click',['Nothing','Close Window','Minimize Window','New Instance']);
			this.check(behavior,'Group windows by application','grouping');
			this.check(behavior,'Switch windows using the mouse wheel','window-scrolling');
			const filtering=this.frame('Filtering');
			this.check(filtering,'Show only minimized windows','show-only-minimized');
			// The monitor combo needs the guest monitor list and exact monitor IDs.
		} else if(plugin.name==='directorymenu'){
			const appearance=this.frame('Appearance');
			this.file(appearance,'Base Directory:','base-directory',true);
			this.entry(appearance,'Icon:','icon-name');
			const menu=this.frame('Menu');
			this.check(menu,'Show "Open Folder"','open-folder');
			this.check(menu,'Show "Open in Terminal"','open-in-terminal');
			this.check(menu,'Show "New Folder"','new-folder');
			this.check(menu,'Show "New Text Document"','new-document');
			const sorting=this.frame('Sorting');
			this.combo(sorting,'Sort by:','sort-mode',['Name','Modification Date']);
			this.check(sorting,'Reverse sort order','sort-reversed');
			const filtering=this.frame('Filtering');
			this.check(filtering,'Show hidden files','hidden-files');
			this.entry(filtering,'File Pattern:','file-pattern');
		} else if(plugin.name==='applicationsmenu'){
			const appearance=this.frame('Appearance');
			this.entry(appearance,'Icon:','button-icon');
			this.entry(appearance,'Button title:','button-title');
			this.check(appearance,'Show button title','show-button-title');
			this.check(appearance,'Show button on one line','small');
			this.check(appearance,'Show generic application names','show-generic-names');
			this.check(appearance,'Show icons in menu','show-menu-icons');
			this.check(appearance,'Show application descriptions','show-tooltips');
			const menu=this.frame('Menu File');
			const def=new GtkRadioButton({label:'Use the default menu',visible:true});
			const custom=new GtkRadioButton({label:'Use custom menu file:',group:def,visible:true});
			menu.add(def);menu.add(custom);
			this.bindings.set('custom-menu',{set:v=>custom.setActive(Boolean(v))});
			custom.connect('toggled',()=>this.change('custom-menu',custom.getActive()));
			const file=this.file(menu,'Menu File:','custom-menu-file',false);
			this.dependencies.push(()=>file.setSensitive(this.values.get('custom-menu')===true));
		} else if(plugin.name==='launcher'){
			const book=new GtkNotebook({visible:true});
			const advanced=new GtkBox({orientation:'vertical',spacing:6,visible:true});
			book.appendPage(advanced,'Advanced');this.getContentArea().add(book);
			this.check(advanced,'Disable tooltips','disable-tooltips');
			this.check(advanced,'Show label instead of icon','show-label');
			this.check(advanced,'Show last used item in panel','move-first');
			this.combo(advanced,'Arrow button position:','arrow-position',['Default','North','West','East','South','Inside Button']);
		} else if(plugin.name==='actions'){
			const general=this.frame('General');
			this.combo(general,'Appearance:','appearance',['Action Buttons','Session Menu']);
			this.combo(general,'Title:','button-title',['Full Name','Username','User ID','Custom']);
			const custom=this.entry(general,'Custom title:','custom-title');
			this.dependencies.push(()=>custom.setSensitive(this.values.get('button-title')===3));
			this.check(this.frame('Actions'),'Show confirmation dialog','ask-confirmation');
		} else if(plugin.name==='systray'){
			const icons=this.frame('Icons');
			const size=this.spin(icons,'Fixed icon size (pixels):','icon-size',0,64);
			const auto=new GtkSwitch({visible:true});
			this.row(icons,'Adjust size automatically',auto);
			auto.connect('state-set',(_,state)=>{this.change('icon-size',state?0:22);return false;});
			this.dependencies.push(()=>{const automatic=this.values.get('icon-size')===0;auto.setActive(automatic);size.setSensitive(!automatic);});
			const behavior=this.frame('Behavior');
			this.check(behavior,'Arrange items in a single row','single-row');
			this.check(behavior,'Hide items by default','hide-new-items');
			this.check(behavior,'Square items','square-icons');
			const features=this.frame('Features');
			this.check(features,'Menu is primary action','menu-is-primary');
			this.check(features,'Request symbolic icons','symbolic-icons');
		} else if(plugin.name==='clock'){
			const settings=this.frame('Time Settings');
			this.entry(settings,'Timezone:','timezone');
			this.entry(settings,'Time configuration tool:','time-config-tool');
			const calendar=this.frame('Calendar');
			this.entry(calendar,'Command:','command');
			this.check(calendar,'Show week numbers','show-week-numbers');
			const appearance=this.frame('Appearance');
			this.entry(appearance,'Tooltip format:','tooltip-format');
			this.combo(appearance,'Layout:','mode',['Analog','Binary','Digital','Fuzzy','LCD']);
			const options=this.frame('Clock Options');
			const analog=new GtkBox({orientation:'vertical',spacing:6,visible:true});options.add(analog);
			this.check(analog,'Display seconds','show-seconds');this.modeControls.push({widget:analog,modes:[0,1,4]});
			const military=new GtkBox({orientation:'vertical',spacing:6,visible:true});options.add(military);
			this.check(military,'24-hour clock','show-military');this.modeControls.push({widget:military,modes:[0,4]});
			const binary=new GtkBox({orientation:'vertical',spacing:6,visible:true});options.add(binary);
			this.combo(binary,'Binary mode:','binary-mode',['Decimal','Sexagesimal','Binary time']);
			this.check(binary,'Show grid','show-grid');this.modeControls.push({widget:binary,modes:[1]});
			const inactive=new GtkBox({orientation:'vertical',spacing:6,visible:true});options.add(inactive);
			this.check(inactive,'Show inactive segments','show-inactive');this.modeControls.push({widget:inactive,modes:[1,4]});
			const lcd=new GtkBox({orientation:'vertical',spacing:6,visible:true});options.add(lcd);
			this.check(lcd,'Show AM/PM','show-meridiem');this.check(lcd,'Flash time separators','flash-separators');this.modeControls.push({widget:lcd,modes:[4]});
			const fuzzy=new GtkBox({orientation:'vertical',spacing:6,visible:true});options.add(fuzzy);
			this.spin(fuzzy,'Fuzziness:','fuzziness',0,3);this.modeControls.push({widget:fuzzy,modes:[3]});
			const digital=new GtkBox({orientation:'vertical',spacing:6,visible:true});options.add(digital);
			this.combo(digital,'Layout:','digital-layout',['Date, then time','Time, then date','Date Only','Time Only']);
			this.entry(digital,'Date font:','digital-date-font');this.entry(digital,'Date format:','digital-date-format');
			this.entry(digital,'Time font:','digital-time-font');this.entry(digital,'Time format:','digital-time-format');
			this.modeControls.push({widget:digital,modes:[2]});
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
	private entry(box:GtkBox,label:string,key:string):GtkEntry{
		const widget=new GtkEntry({visible:true});this.row(box,label,widget);
		this.bindings.set(key,{set:v=>widget.setText(String(v))});
		widget.connect('changed',()=>this.change(key,widget.getText()));return widget;
	}
	private toggle(box:GtkBox,label:string,key:string):GtkSwitch{
		const widget=new GtkSwitch({visible:true});this.row(box,label,widget);
		this.bindings.set(key,{set:v=>widget.setActive(Boolean(v))});
		widget.connect('state-set',(_,v)=>{this.change(key,Boolean(v));return false;});return widget;
	}
	private file(box:GtkBox,label:string,key:string,folder:boolean):GtkFileChooserButton{
		const widget=new GtkFileChooserButton({visible:true,action:folder?'select-folder':'open'});
		this.row(box,label,widget);
		this.bindings.set(key,{set:v=>{if(v)widget.setFilename(String(v));}});
		widget.connect('choose-file',()=>this.chooseFile?.(key,widget.getFilename()??'/',folder));
		return widget;
	}
	private updateDependencies():void{
		const before=this.updating;this.updating=true;
		try {
			this.separatorSize?.setSensitive(this.values.get('expand')!==true);
			for(const dep of this.dependencies)dep();
			for(const {widget,modes} of this.modeControls){const visible=modes.includes(Number(this.values.get('mode')));widget.setProperty('no-show-all',!visible);widget.setVisible(visible);}
		}finally{this.updating=before;}
	}
	private change(key: string, value: PropertyValue): void {
		if (this.updating) return;
		this.boundProperties={...this.boundProperties,[key]:value};
		this.values.set(key,value);this.updateDependencies();
		this.changed(key,value);
	}
	updateProperties(properties: ConfiguredPlugin['properties']): void {
		this.updating=true;
		try {
			this.boundProperties=properties;
			for(const [key,binding] of this.bindings) {
				const spec=propertySpec(this.plugin.name ?? '',key);
				let value=properties[key] ?? spec?.initial;
				if(this.plugin.name==='clock' && properties[key]===undefined && Number(properties.mode)===4 && key==='show-military') value=true;
				if(typeof value==='boolean'||typeof value==='number'||typeof value==='string') {this.values.set(key,value);binding.set(value);}
			}
			this.updateDependencies();
		} finally { this.updating=false; }
	}
}
