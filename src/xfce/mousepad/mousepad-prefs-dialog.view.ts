// Mousepad 0.7.0 e9b6bebf, mousepad/resources/ui/mousepad-prefs-dialog.ui and
// the widget side of mousepad/mousepad-prefs-dialog.c, as vgtk widgets.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The builder tree is translated object by object (comments give the .ui
// line). The settings logic runs in the process (mousepad-prefs-dialog.ts):
// a user edit of a spin button, combo box or the font button goes there as
// a property write, and every property change, user made or not, comes back
// to the widget. Check buttons activate their "app" action and show its
// state, as GtkActionable does.
import {GtkDialog,GtkMessageDialog} from '../../vgtk/widgets/window';
import {GtkBox} from '../../vgtk/widgets/box';
import {GtkGrid} from '../../vgtk/widgets/grid';
import {GtkLabel} from '../../vgtk/widgets/label';
import {GtkAccelLabel} from '../../vgtk/widgets/accelLabel';
import {GtkButton} from '../../vgtk/widgets/button';
import {GtkImage} from '../../vgtk/widgets/image';
import {GtkCheckButton} from '../../vgtk/widgets/checkButton';
import {GtkSpinButton} from '../../vgtk/widgets/spinButton';
import {GtkAdjustment} from '../../vgtk/widgets/adjustment';
import {GtkComboBox} from '../../vgtk/widgets/comboBox';
import {GtkListStore} from '../../vgtk/widgets/treeStore';
import {GtkFontButton} from '../../vgtk/widgets/fontButton';
import {GtkFontChooserDialog} from '../../vgtk/widgets/chooser';
import {GtkFrame,GtkNotebook} from '../../vgtk/widgets/misc';
import {GtkScrolledWindow} from '../../vgtk/widgets/scrolledWindow';
import type {GtkToggleButton} from '../../vgtk/widgets/toggleButton';
import type {GtkWidget} from '../../vgtk/widgets/widget';
import type {CloneValue,ProgramMessage,ViewContext} from '../../vgtk/shell';
import type {FontFamily} from '../../vgtk/platform/choosers';
import {
	PREFS_COMBOS,PREFS_DIALOG_ICON,PREFS_DIALOG_TITLE,PREFS_SPINS,
	WID_ENCODING_COMBO,WID_FONT_BUTTON,WID_OPENING_MODE_COMBO,WID_RECENT_SPIN,WID_RIGHT_MARGIN_SPIN,WID_SCHEME_COMBO,
	WID_SEARCH_SPIN,WID_SESSION_COMBO,WID_SMART_HOME_END_COMBO,WID_TAB_MODE_COMBO,WID_TAB_WIDTH_SPIN,
	WID_TOOLBAR_ICON_SIZE_COMBO,WID_TOOLBAR_STYLE_COMBO,
	type PrefsPluginProvider,type PrefsSnapshot,
} from './mousepad-prefs-dialog-ui';

// mousepad_dialogs_clear_recent: MOUSEPAD_RESPONSE_CANCEL and _CLEAR
const MOUSEPAD_RESPONSE_CANCEL=0,MOUSEPAD_RESPONSE_CLEAR=1;
// GTK_RESPONSE_ACCEPT of the font chooser
const GTK_RESPONSE_ACCEPT=-3;

// a GtkFrame of the .ui: shadow none, label xalign 0, a bold label widget
function frame(title:string,child:GtkWidget):GtkFrame{
	const widget=new GtkFrame({visible:true,'label-xalign':0,'shadow-type':'none'});
	widget.setLabelWidget(new GtkLabel({visible:true,label:'<b>'+title+'</b>','use-markup':true}));
	widget.add(child);
	return widget;
}
// the content area of every frame: margins 12, 6, 6, 6
const inset={'margin-start':12,'margin-end':6,'margin-top':6,'margin-bottom':6};
const vbox=(spacing:number,extra:Record<string,unknown>={})=>new GtkBox({visible:true,orientation:'vertical',spacing,...inset,...extra});
const label=(text:string,extra:Record<string,unknown>={})=>new GtkLabel({visible:true,label:text,xalign:0,...extra});
// every child of a .ui GtkBox is packed expand False, fill True
const pack=(box:GtkBox,...children:GtkWidget[])=>{for(const child of children)box.packStart(child,false,true,0);};

export class MousepadPrefsDialogView{
	readonly dialog:GtkDialog;
	readonly notebook:GtkNotebook;
	private readonly spins=new Map<string,GtkSpinButton>();
	private readonly combos=new Map<string,GtkComboBox>();
	private readonly checks=new Map<string,GtkCheckButton[]>();
	private readonly fontButton:GtkFontButton;
	private readonly pluginsTab:GtkScrolledWindow;
	private readonly pluginsBox:GtkBox;
	private readonly actions:Record<string,CloneValue>;
	private readonly plugins:PrefsPluginProvider[];
	private pluginsSignal=0;
	private fontChooser?:{dialog:GtkFontChooserDialog;unmount:()=>void};
	private readonly clearDialogs=new Set<{dialog:GtkMessageDialog;unmount:()=>void}>();
	private fontsWanted=false;
	private applying=false;
	private dead=false;
	private unmount?:()=>void;
	constructor(private readonly ctx:ViewContext,snapshot:PrefsSnapshot){
		this.actions={...snapshot.actions};
		this.plugins=snapshot.plugins;
		this.applying=true;
		try{
			// mousepad_prefs_dialog_init: title and icon, then the notebook in the
			// content area (expand FALSE, fill TRUE)
			this.dialog=new GtkDialog({title:PREFS_DIALOG_TITLE,'icon-name':PREFS_DIALOG_ICON,'default-width':440,'default-height':460,visible:true});
			Object.assign(this.dialog.getActionArea().element.style,{padding:'6px 10px 10px 10px',boxSizing:'border-box'});
			this.notebook=new GtkNotebook({visible:true});
			Object.assign(this.notebook.element.style,{minWidth:'0',minHeight:'0'});
			this.fontButton=new GtkFontButton({visible:true,'receives-default':true,'font-name':String(snapshot.properties[WID_FONT_BUTTON]?.font??'Sans 12')});
			this.pluginsBox=new GtkBox({visible:true,'border-width':6,orientation:'vertical',spacing:6});
			// shown only if there is at least one plugin
			this.pluginsTab=new GtkScrolledWindow({visible:snapshot.plugins.length>0,'no-show-all':snapshot.plugins.length===0});
			this.pluginsTab.add(this.pluginsBox);
			this.build(snapshot);
			this.dialog.getContentArea().packStart(this.notebook,true,true,0);
			for(const [name,state] of Object.entries(snapshot.actions))this.setAction(name,state);
			this.notebook.setCurrentPage(snapshot.page);
		}finally{this.applying=false;}
		// the "Plugins" tab is filled on demand, to not slow down the dialog opening
		if(snapshot.plugins.length){
			this.pluginsSignal=this.notebook.connect('switch-page',(_n,page:GtkWidget)=>this.pluginsTabSwitched(page));
			const current=this.notebook.getNthPage(this.notebook.getCurrentPage());
			if(current)this.pluginsTabSwitched(current);
		}
		this.notebook.connect('switch-page',(_n,_page:GtkWidget,index:number)=>{if(!this.dead)this.ctx.send('prefs-page',{page:index});});
		// mousepad_application_prefs_dialog_response: any response destroys it
		this.dialog.connect('response',(_d,response:number)=>{
			if(this.dead)return;
			this.ctx.send('prefs-response',{response});
			this.destroy();
		});
		const unmount=this.ctx.mountTransient?.(this.dialog);
		if(!unmount)throw Error('Mousepad preferences require a transient host');
		this.unmount=unmount;
	}
	// a check button with an action-name: GtkActionable
	private check(text:string|null,action:string,extra:Record<string,unknown>={}):GtkCheckButton{
		const button=new GtkCheckButton({visible:true,'receives-default':false,...(text===null?{}:{label:text}),...extra});
		const list=this.checks.get(action)??[];list.push(button);this.checks.set(action,list);
		button.connect('toggled',()=>{if(!this.applying&&!this.dead)this.ctx.send('prefs-activate',{name:action});});
		return button;
	}
	// GtkBuilder bind-property "active" to "sensitive", sync-create
	private bindSensitive(source:GtkToggleButton,target:GtkWidget,invert=false):void{
		const sync=()=>target.setSensitive(source.getActive()!==invert);
		source.connect('toggled',sync);sync();
	}
	private spin(id:string,extra:Record<string,unknown>={}):GtkSpinButton{
		const a=PREFS_SPINS[id];
		const adjustment=new GtkAdjustment({lower:a.lower,upper:a.upper,value:a.value,'step-increment':a.step,'page-increment':a.page});
		const spin=new GtkSpinButton({visible:true,'can-focus':true,adjustment,numeric:true,...extra});
		this.spins.set(id,spin);
		spin.connect('value-changed',()=>{if(!this.applying&&!this.dead)this.ctx.send('prefs-property',{object:id,property:'value',value:spin.getValue()});});
		return spin;
	}
	private combo(id:string,rows:readonly (readonly (string|number)[])[],extra:Record<string,unknown>={}):GtkComboBox{
		const spec=PREFS_COMBOS[id];
		const model=new GtkListStore(id===WID_ENCODING_COMBO?['gint','gchararray']:rows[0]?.map(()=>'gchararray')??['gchararray']);
		for(const row of rows)model.append([...row]);
		const combo=new GtkComboBox({visible:true,model,'text-column':spec.textColumn,'id-column':spec.idColumn,...extra});
		this.combos.set(id,combo);
		combo.connect('changed',()=>{if(!this.applying&&!this.dead)this.ctx.send('prefs-property',{object:id,property:'active',value:combo.getActive()});});
		return combo;
	}
	private build(snapshot:PrefsSnapshot):void{
		// "View" tab, .ui:220-508
		const view=new GtkBox({visible:true,vexpand:true,'border-width':6,orientation:'vertical'});
		Object.assign(view.element.style,{minWidth:'0',minHeight:'0',overflowY:'auto',boxSizing:'border-box'});
		const display=vbox(2);
		const longLine=this.check('Long line margin at column:','preferences.view.show-right-margin');
		// .ui:303: an extra box so the binding with the checkbox takes effect
		// at initialization, only necessary for GtkSpinButtons
		const longLineBox=new GtkBox({visible:true,spacing:6});
		pack(longLineBox,this.spin(WID_RIGHT_MARGIN_SPIN));
		this.bindSensitive(longLine,longLineBox);
		const longLineRow=new GtkBox({visible:true,spacing:6});
		pack(longLineRow,longLine,longLineBox);
		pack(display,
			this.check('Show line numbers','preferences.view.show-line-numbers'),
			this.check('Display whitespace','preferences.view.show-whitespace'),
			this.check('Display line endings','preferences.view.show-line-endings'),
			longLineRow,
			this.check('Highlight current line','preferences.view.highlight-current-line'),
			this.check('Highlight matching brackets','preferences.view.match-braces'),
			this.check('Wrap long lines','preferences.view.word-wrap'));
		const font=new GtkGrid({visible:true,...inset,'row-spacing':6,'column-spacing':6});
		const defaultFont=this.check('Use system monospace font','preferences.view.use-default-monospace-font');
		font.attach(defaultFont,0,0,1,1);
		font.attach(this.fontButton,0,1,1,1);
		this.bindSensitive(defaultFont,this.fontButton,true);
		this.fontButton.connect('notify::font-name',()=>{if(!this.applying&&!this.dead)this.ctx.send('prefs-property',{object:WID_FONT_BUTTON,property:'font',value:this.fontButton.getFontName()});});
		this.fontButton.connect('choose-font',()=>{if(!this.dead){this.fontsWanted=true;this.ctx.send('prefs-fonts');}});
		const scheme=new GtkBox({visible:true,...inset,spacing:2});
		pack(scheme,this.combo(WID_SCHEME_COMBO,[...PREFS_COMBOS[WID_SCHEME_COMBO].rows,...snapshot.schemes]));
		pack(view,frame('Display',display),frame('Font',font),frame('Color Scheme',scheme));
		this.notebook.appendPage(view,new GtkLabel({visible:true,label:'View'}));

		// "Editor" tab, .ui:512-735
		const editor=new GtkBox({visible:true,'border-width':6,orientation:'vertical',spacing:6});
		Object.assign(editor.element.style,{minWidth:'0',minHeight:'0',overflowY:'auto',boxSizing:'border-box'});
		const indentation=new GtkGrid({visible:true,...inset,'row-spacing':6,'column-spacing':6});
		Object.assign(indentation.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',minWidth:'0',maxWidth:'100%'});
		indentation.attach(label('Tab width:'),0,0,1,1);
		indentation.attach(label('Tab mode:'),0,1,1,1);
		indentation.attach(this.spin(WID_TAB_WIDTH_SPIN),1,0,1,1);
		indentation.attach(this.combo(WID_TAB_MODE_COMBO,PREFS_COMBOS[WID_TAB_MODE_COMBO].rows),1,1,1,1);
		indentation.attach(this.check('Enable automatic indentation','preferences.view.auto-indent'),0,2,2,1);
		const smart=vbox(6);
		const backspace=this.check(null,'preferences.view.smart-backspace');
		backspace.add(new GtkLabel({visible:true,label:'Backspace: Delete indent spaces as tabs',wrap:true,'max-width-chars':40}));
		const homeEnd=new GtkBox({visible:true});
		pack(homeEnd,this.combo(WID_SMART_HOME_END_COMBO,PREFS_COMBOS[WID_SMART_HOME_END_COMBO].rows));
		pack(smart,
			this.check('Tab: Indent selection (Shift+Tab: Unindent)','preferences.view.indent-on-tab',{'tooltip-text':'Indent/unindent the currently selected text or the current line'}),
			backspace,
			label('Home/End: Detect leading/trailing whitespace:'),
			homeEnd);
		pack(editor,frame('Indentation',indentation),frame('Smart Keys',smart));
		this.notebook.appendPage(editor,new GtkLabel({visible:true,label:'Editor'}));

		// "Window" tab, .ui:740-1096
		const window=new GtkBox({visible:true,'border-width':6,orientation:'vertical',spacing:6});
		Object.assign(window.element.style,{minWidth:'0',minHeight:'0',overflowY:'auto',boxSizing:'border-box'});
		const general=vbox(2);
		pack(general,
			this.check('Client-side decorations (restart required)','preferences.window.client-side-decorations'),
			this.check('Show full filename in title bar','preferences.window.path-in-title'),
			this.check('Show application name in title bar','preferences.window.app-name-in-title'),
			this.check('Remember window size','preferences.window.remember-size'),
			this.check('Remember window position','preferences.window.remember-position'),
			this.check('Remember window state','preferences.window.remember-state'));
		const toolbar=new GtkGrid({visible:true,...inset,'row-spacing':6,'column-spacing':6});
		Object.assign(toolbar.element.style,{gridTemplateColumns:'auto minmax(0, 1fr)',minWidth:'0',maxWidth:'100%'});
		const toolbarVisible=this.check('Show toolbar','preferences.window.toolbar-visible');
		const styleLabel=label('Style:'),iconSizeLabel=label('Icon Size:');
		const style=this.combo(WID_TOOLBAR_STYLE_COMBO,PREFS_COMBOS[WID_TOOLBAR_STYLE_COMBO].rows);
		const iconSize=this.combo(WID_TOOLBAR_ICON_SIZE_COMBO,PREFS_COMBOS[WID_TOOLBAR_ICON_SIZE_COMBO].rows);
		toolbar.attach(toolbarVisible,0,0,2,1);
		toolbar.attach(styleLabel,0,1,1,1);
		toolbar.attach(iconSizeLabel,0,2,1,1);
		toolbar.attach(style,1,1,1,1);
		toolbar.attach(iconSize,1,2,1,1);
		for(const widget of [styleLabel,iconSizeLabel,style,iconSize])this.bindSensitive(toolbarVisible,widget);
		const tabs=vbox(2);
		const opening=new GtkBox({visible:true,'margin-top':2,spacing:6});
		pack(opening,label('Open files in:'),this.combo(WID_OPENING_MODE_COMBO,PREFS_COMBOS[WID_OPENING_MODE_COMBO].rows));
		pack(tabs,
			this.check('Always show tabs even with one file','preferences.window.always-show-tabs'),
			this.check('Expand tabs to fill available space','preferences.window.expand-tabs'),
			this.check('Cycled notebook tab switching','preferences.window.cycle-tabs'),
			opening);
		pack(window,frame('General',general),frame('Toolbar',toolbar),frame('Notebook Tabs',tabs));
		this.notebook.appendPage(window,new GtkLabel({visible:true,label:'Window'}));

		// "File" tab, .ui:1101-1439
		const file=new GtkBox({visible:true,'border-width':6,orientation:'vertical',spacing:6});
		Object.assign(file.element.style,{minWidth:'0',minHeight:'0',overflowY:'auto',boxSizing:'border-box'});
		const saving=vbox(2);
		pack(saving,
			this.check('Ensure new line at file end','preferences.file.add-last-end-of-line'),
			this.check("Make a copy with '~' suffix",'preferences.file.make-backup'));
		const history=vbox(2);
		const session=new GtkBox({visible:true,'margin-top':2,spacing:6});
		pack(session,label('Session restore:'),this.combo(WID_SESSION_COMBO,PREFS_COMBOS[WID_SESSION_COMBO].rows,
			{'tooltip-text':'When "unsaved documents" or "always" is selected, Mousepad won\'t ask for saving modified documents when quitting'}));
		const lengths=new GtkGrid({visible:true,'margin-top':2,'row-spacing':4,'column-spacing':6});
		lengths.attach(label('Recent file menu length:'),0,0,1,1);
		lengths.attach(this.spin(WID_RECENT_SPIN,{'tooltip-text':"'0' disables and wipes recent history"}),1,0,1,1);
		lengths.attach(label('Search history size:'),0,1,1,1);
		lengths.attach(this.spin(WID_SEARCH_SPIN),1,1,1,1);
		pack(history,session,lengths);
		const misc=vbox(2);
		const monitorGrid=new GtkGrid({visible:true,'row-spacing':4,'column-spacing':4});
		const monitor=this.check(null,'preferences.file.monitor-changes');
		const reload=this.check('Automatic reloading','preferences.file.auto-reload');
		monitorGrid.attach(monitor,0,0,1,1);
		monitorGrid.attach(label('File monitoring'),1,0,1,1);
		monitorGrid.attach(reload,1,1,1,1);
		this.bindSensitive(monitor,reload);
		const encoding=new GtkBox({visible:true,'margin-top':2,spacing:6});
		pack(encoding,label('Default encoding:'),this.combo(WID_ENCODING_COMBO,snapshot.encodings.map((charset,i)=>[i+1,charset])));
		pack(misc,monitorGrid,encoding);
		pack(file,frame('File Saving',saving),frame('History',history),frame('Miscellaneous',misc));
		this.notebook.appendPage(file,new GtkLabel({visible:true,label:'File'}));

		// "Plugins" tab, .ui:1444-1466
		this.notebook.appendPage(this.pluginsTab,new GtkLabel({visible:true,label:'Plugins'}));

		for(const [object,properties] of Object.entries(snapshot.properties))
			for(const [property,value] of Object.entries(properties))this.setProperty(object,property,value);
	}
	// mousepad_prefs_dialog_plugins_tab: one frame and grid per category,
	// one check button per provider, its accel label and tooltip, and a
	// prefs button shown when the plugin has a setting box
	private pluginsTabSwitched(page:GtkWidget):void{
		// filter other tabs
		if(page!==this.pluginsTab)return;
		this.notebook.disconnect(this.pluginsSignal);
		let category:string|null=null,grid:GtkGrid|undefined;
		this.applying=true;
		try{
			this.plugins.forEach((provider,n)=>{
				// update current category: new frame, new grid
				if(category!==provider.category){
					category=provider.category;
					grid=new GtkGrid({'column-spacing':6,'row-spacing':6,...inset});
					const widget=new GtkFrame({'shadow-type':'none'});
					widget.setLabelWidget(new GtkLabel({label:'<b>'+category+'</b>','use-markup':true}));
					this.pluginsBox.packStart(widget,false,true,0);
					widget.add(grid);
					widget.showAll();
				}
				const check=this.check(null,provider.name,{'tooltip-text':provider.tooltip});
				grid!.attach(check,0,n,1,1);
				const accel=new GtkAccelLabel({label:provider.label,hexpand:true});
				// no accelerator is set for a plugin action
				accel.setAccel(0,0);
				check.add(accel);
				// the plugin has no setting box here (no plugin is loaded), so
				// its prefs button stays hidden
				const prefs=new GtkButton({'no-show-all':true});
				prefs.add(new GtkImage({visible:true,'icon-name':'preferences-system','icon-size':4}));
				grid!.attach(prefs,1,n,1,1);
				this.setAction(provider.name,this.actions[provider.name]??false);
				check.showAll();
			});
		}finally{this.applying=false;}
	}
	private setAction(name:string,state:CloneValue):void{
		this.actions[name]=state;
		const was=this.applying;this.applying=true;
		try{for(const button of this.checks.get(name)??[])button.setActive(state===true);}
		finally{this.applying=was;}
	}
	private setProperty(object:string,property:string,value:CloneValue):void{
		const was=this.applying;this.applying=true;
		try{
			if(property==='value'&&typeof value==='number')this.spins.get(object)?.setValue(value);
			else if(property==='active'&&typeof value==='number')this.combos.get(object)?.setActive(value);
			else if(object===WID_FONT_BUTTON&&property==='font'&&typeof value==='string')this.fontButton.setFontName(value);
		}finally{this.applying=was;}
	}
	// mousepad_dialogs_clear_recent
	private clearRecent(request:number):void{
		const dialog=new GtkMessageDialog({title:'Clear Documents History',modal:true,'message-type':'question',
			text:'Remove all entries from the documents history?',
			'secondary-text':'Clearing the documents history will permanently remove all currently listed entries.',visible:true});
		dialog.addButton('_Cancel',MOUSEPAD_RESPONSE_CANCEL);
		dialog.setDefaultResponse(MOUSEPAD_RESPONSE_CANCEL);
		dialog.addButton('Clea_r',MOUSEPAD_RESPONSE_CLEAR);
		const entry={dialog,unmount:()=>{}};
		let answered=false;
		dialog.connect('response',(_d,response:number)=>{
			if(answered)return;answered=true;
			this.clearDialogs.delete(entry);entry.unmount();dialog.destroy();
			if(!this.dead)this.ctx.send('prefs-clear-recent-answer',{request,clear:response===MOUSEPAD_RESPONSE_CLEAR});
		});
		entry.unmount=this.ctx.mountTransient?.(dialog)??(()=>{});
		this.clearDialogs.add(entry);
		dialog.present();
	}
	// gtk_font_button_clicked: a GtkFontChooserDialog over the guest fonts
	private chooseFont(families:FontFamily[]):void{
		if(!this.fontsWanted)return;
		this.fontsWanted=false;
		this.fontChooser?.unmount();this.fontChooser?.dialog.destroy();
		const dialog=new GtkFontChooserDialog({title:this.fontButton.getProperty<string>('title')||'Pick a Font',visible:true});
		dialog.setFonts(families);
		const chooser={dialog,unmount:()=>{}};
		dialog.connect('response',(_d,response:number)=>{
			if(this.fontChooser!==chooser)return;
			const font=dialog.getFont();
			this.fontChooser=undefined;chooser.unmount();dialog.destroy();
			if(response===GTK_RESPONSE_ACCEPT&&font&&!this.dead)this.fontButton.chooseFont(font);
		});
		chooser.unmount=this.ctx.mountTransient?.(dialog)??(()=>{});
		this.fontChooser=chooser;
		dialog.present();
	}
	receive(message:ProgramMessage):void{
		if(this.dead)return;
		const data=(message.payload??{}) as {object?:string;property?:string;value?:CloneValue;name?:string;state?:CloneValue;request?:number;families?:FontFamily[]};
		switch(message.type){
			case 'prefs-property':if(typeof data.object==='string'&&typeof data.property==='string')this.setProperty(data.object,data.property,data.value??null);break;
			case 'prefs-action':if(typeof data.name==='string')this.setAction(data.name,data.state??false);break;
			case 'prefs-present':this.dialog.present();break;
			case 'prefs-clear-recent':if(typeof data.request==='number')this.clearRecent(data.request);break;
			case 'prefs-fonts':this.chooseFont(Array.isArray(data.families)?data.families:[]);break;
		}
	}
	ownsFocus():boolean{
		const active=this.dialog.element.ownerDocument.activeElement;
		return !!active&&(this.dialog.element.contains(active)||!!this.fontChooser?.dialog.element.contains(active)||[...this.clearDialogs].some(d=>d.dialog.element.contains(active)));
	}
	destroy():void{
		if(this.dead)return;
		this.dead=true;
		for(const entry of [...this.clearDialogs]){entry.unmount();entry.dialog.destroy();}
		this.clearDialogs.clear();
		if(this.fontChooser){this.fontChooser.unmount();this.fontChooser.dialog.destroy();this.fontChooser=undefined;}
		this.unmount?.();this.unmount=undefined;
		this.dialog.destroy();
	}
}

// The dialog in one Mousepad view: opened, moved away and closed by the process
export class MousepadPrefsHost{
	private view?:MousepadPrefsDialogView;
	constructor(private readonly ctx:ViewContext){}
	// true for a prefs-* message
	receive(message:ProgramMessage):boolean{
		if(!message.type.startsWith('prefs-'))return false;
		if(message.type==='prefs-open'){
			this.view?.destroy();
			this.view=new MousepadPrefsDialogView(this.ctx,message.payload as unknown as PrefsSnapshot);
		}else if(message.type==='prefs-close'){this.view?.destroy();this.view=undefined;}
		else this.view?.receive(message);
		return true;
	}
	ownsFocus():boolean{return !!this.view?.ownsFocus();}
	dispose():void{this.view?.destroy();this.view=undefined;}
}
