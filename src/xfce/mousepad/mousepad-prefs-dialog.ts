// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-prefs-dialog.c, process side.
// SPDX-License-Identifier: GPL-2.0-or-later
//
// The settings live in the Mousepad process and the widgets in its view,
// so mousepad_prefs_dialog_init runs here over property objects that stand
// for the builder objects the C code binds or handles (the spin buttons,
// combo boxes and the font button). Their properties behave as the GTK
// widget properties do for GSettings bindings and "changed" handlers, and
// every change crosses to the view (mousepad-prefs-dialog.view.ts), whose
// user edits come back as property writes. The check buttons are
// actionable widgets of the "app" action group and cross as action states.
import {GObject} from '../../vgtk/object';
import type {CloneValue,ProgramMessage} from '../../vgtk/shell';
import type {NativeCliWindow} from '../../vgtk/platform/cli';
import type {GSimpleActionGroup} from '../../vgtk/platform/gaction';
import {G_SETTINGS_BIND_DEFAULT,G_SETTINGS_BIND_GET,G_SETTINGS_BIND_NO_SENSITIVITY} from './gsettings-keyfile';
import {MOUSEPAD_SETTING,G_CONNECT_SWAPPED,mousepadSettingBind,mousepadSettingConnect,mousepadSettingDisconnect,mousepadSettingGetBoolean,mousepadSettingGetString,mousepadSettingReset,mousepadSettingSetBoolean,mousepadSettingSetString,mousepadSettingSetUint} from './mousepad-settings';
import {mousepad_encoding_find} from './mousepad-encoding';
import type {MousepadWindow} from './mousepad-window';
import {
	MOUSEPAD_PLUGIN_PROVIDERS,PREFS_CHECK_ACTIONS,PREFS_COMBOS,PREFS_SPINS,PREFS_VIEW_MESSAGES,
	WID_ENCODING_COMBO,WID_FONT_BUTTON,WID_OPENING_MODE_COMBO,WID_RECENT_SPIN,WID_RIGHT_MARGIN_SPIN,WID_SCHEME_COMBO,
	WID_SEARCH_SPIN,WID_SESSION_COMBO,WID_SMART_HOME_END_COMBO,WID_TAB_MODE_COMBO,WID_TAB_WIDTH_SPIN,
	WID_TOOLBAR_ICON_SIZE_COMBO,WID_TOOLBAR_STYLE_COMBO,
	type PrefsAdjustment,type PrefsComboSpec,type PrefsSnapshot,
} from './mousepad-prefs-dialog-ui';

// gtkspinbutton.c EPSILON
const EPSILON=1e-10;

// GtkSpinButton "value" over its GtkAdjustment: gtk_spin_button_set_value
// ignores a change under EPSILON, gtk_adjustment_set_value clamps (page
// size 0) and signals only a real change, and gtk_spin_button_value_changed
// emits value-changed before notify::value
export class PrefsSpin extends GObject{
	constructor(readonly adjustment:PrefsAdjustment){super({value:adjustment.value});}
	override setProperty(name:string,value:unknown):void{
		if(name!=='value'){super.setProperty(name,value);return;}
		const next=Number(value),current=this.getProperty<number>('value');
		if(!Number.isFinite(next)||!(Math.abs(next-current)>EPSILON))return;
		const clamped=Math.max(this.adjustment.lower,Math.min(next,this.adjustment.upper));
		if(clamped===current)return;
		this.freezeNotify();
		super.setProperty('value',clamped);
		this.emit('value-changed');
		this.thawNotify();
	}
	getValue():number{return this.getProperty<number>('value');}
}

// GtkComboBox "active" and "active-id" over a list store:
// gtk_combo_box_set_active_internal, _get_active_id and _set_active_id
export class PrefsCombo extends GObject{
	readonly rows:(string|number)[][];
	readonly idColumn:number;
	private active:number;
	constructor(spec:PrefsComboSpec){
		super();
		this.rows=spec.rows.map(row=>[...row]);
		this.idColumn=spec.idColumn;
		this.active=spec.active>=0&&spec.active<this.rows.length?spec.active:-1;
	}
	getActive():number{return this.active;}
	setActive(index:number):void{
		if(index<-1)return;
		this.setActiveInternal(index===-1?null:index);
	}
	private setActiveInternal(path:number|null):void{
		const valid=this.active>=0;
		if(path!==null&&valid&&path===this.active)return;
		this.active=-1;
		// do not emit "changed" when an already invalid selection is set to invalid
		if(path===null){if(!valid)return;}
		// a path past the last row makes no valid row reference
		else this.active=path<this.rows.length?path:-1;
		this.emit('changed');
		this.notify('active');
		if(this.idColumn>=0)this.notify('active-id');
	}
	getActiveId():string|null{
		if(this.idColumn<0||this.active<0)return null;
		return String(this.rows[this.active][this.idColumn]);
	}
	setActiveId(id:string|null):boolean{
		if(id===null){this.setActive(-1);return true;}
		if(this.idColumn<0)return false;
		const index=this.rows.findIndex(row=>String(row[this.idColumn])===id);
		if(index>=0)this.setActiveInternal(index);
		this.notify('active-id');
		return index>=0;
	}
	override getProperty<T=unknown>(name:string):T{
		if(name==='active')return this.active as T;
		if(name==='active-id')return this.getActiveId() as T;
		return super.getProperty<T>(name);
	}
	override setProperty(name:string,value:unknown):void{
		if(name==='active'){this.setActive(Number(value));return;}
		if(name==='active-id'){this.setActiveId(value==null?null:String(value));return;}
		super.setProperty(name,value);
	}
}

export interface MousepadPrefsDialogHost {
	// mousepad_dialogs_clear_recent: true for the Clear response
	clearRecent():Promise<boolean>;
}

// MousepadPrefsDialog without its widgets: mousepad_prefs_dialog_init and
// the handlers it connects
export class MousepadPrefsDialog{
	readonly spins=new Map<string,PrefsSpin>();
	readonly combos=new Map<string,PrefsCombo>();
	// the "font" property of the GtkFontButton, "Sans 12" in the .ui
	readonly font=new GObject({font:'Sans 12'});
	private blocked=false;
	private disposed=false;
	private readonly cleanup:(()=>void)[]=[];
	constructor(private readonly host:MousepadPrefsDialogHost,schemes:readonly (readonly [string,string])[],private readonly encodings:readonly string[]){
		for(const [id,adjustment] of Object.entries(PREFS_SPINS))this.spins.set(id,new PrefsSpin(adjustment));
		for(const [id,spec] of Object.entries(PREFS_COMBOS))this.combos.set(id,new PrefsCombo(spec));

		// setup color scheme combo box
		this.setupColorSchemesCombo(schemes);

		// setup tab mode combo box
		const tabMode=this.combo(WID_TAB_MODE_COMBO);
		tabMode.setActive(mousepadSettingGetBoolean(MOUSEPAD_SETTING.INSERT_SPACES)?1:0);
		this.connect(tabMode,'changed',()=>this.tabModeChanged(tabMode));
		this.connectSetting(MOUSEPAD_SETTING.INSERT_SPACES,()=>this.tabModeSettingChanged());

		// setup encoding combo box
		this.setupEncodingCombo();

		// bind the font button "font" property to the "font" setting
		this.bind(MOUSEPAD_SETTING.FONT,this.font,'font',G_SETTINGS_BIND_DEFAULT|G_SETTINGS_BIND_NO_SENSITIVITY);

		// bind the recent menu spin button to the setting
		const recent=this.spin(WID_RECENT_SPIN);
		this.bind(MOUSEPAD_SETTING.RECENT_MENU_ITEMS,recent,'value',G_SETTINGS_BIND_GET);
		this.connect(recent,'value-changed',()=>void this.recentSpinChanged(recent));

		// bind the search spin button to the setting
		this.bind(MOUSEPAD_SETTING.SEARCH_HISTORY_SIZE,this.spin(WID_SEARCH_SPIN),'value',G_SETTINGS_BIND_DEFAULT);

		// bind simple spin buttons to the settings
		this.bind(MOUSEPAD_SETTING.RIGHT_MARGIN_POSITION,this.spin(WID_RIGHT_MARGIN_SPIN),'value',G_SETTINGS_BIND_DEFAULT);
		this.bind(MOUSEPAD_SETTING.TAB_WIDTH,this.spin(WID_TAB_WIDTH_SPIN),'value',G_SETTINGS_BIND_DEFAULT);

		// bind simple combo boxes to the settings
		this.bind(MOUSEPAD_SETTING.SMART_HOME_END,this.combo(WID_SMART_HOME_END_COMBO),'active-id',G_SETTINGS_BIND_DEFAULT);
		this.bind(MOUSEPAD_SETTING.TOOLBAR_STYLE,this.combo(WID_TOOLBAR_STYLE_COMBO),'active-id',G_SETTINGS_BIND_DEFAULT);
		this.bind(MOUSEPAD_SETTING.TOOLBAR_ICON_SIZE,this.combo(WID_TOOLBAR_ICON_SIZE_COMBO),'active-id',G_SETTINGS_BIND_DEFAULT);
		this.bind(MOUSEPAD_SETTING.OPENING_MODE,this.combo(WID_OPENING_MODE_COMBO),'active-id',G_SETTINGS_BIND_DEFAULT);
		this.bind(MOUSEPAD_SETTING.SESSION_RESTORE,this.combo(WID_SESSION_COMBO),'active-id',G_SETTINGS_BIND_DEFAULT);
	}
	spin(id:string):PrefsSpin{return this.spins.get(id)!;}
	combo(id:string):PrefsCombo{return this.combos.get(id)!;}
	private bind(setting:string,object:GObject,property:string,flags:number):void{
		this.cleanup.push(mousepadSettingBind(setting,object,property,flags));
	}
	private connect(object:GObject,signal:string,callback:()=>void):void{
		const id=object.connect(signal,callback);
		this.cleanup.push(()=>object.disconnect(id));
	}
	// MOUSEPAD_SETTING_CONNECT_OBJECT (..., self, G_CONNECT_SWAPPED): the
	// handler goes with the dialog
	private connectSetting(setting:string,callback:()=>void):void{
		const handler=()=>callback();
		mousepadSettingConnect(setting,handler,this,G_CONNECT_SWAPPED);
		this.cleanup.push(()=>mousepadSettingDisconnect(setting,handler,this));
	}

	// mousepad_prefs_dialog_color_scheme_changed
	private colorSchemeChanged(combo:PrefsCombo):void{
		const row=combo.rows[combo.getActive()];
		// gtk_combo_box_get_active_iter fails without an active row; the C
		// code then reads an unset iter, which no user action can reach
		if(!row)return;
		this.blocked=true;
		mousepadSettingSetString(MOUSEPAD_SETTING.COLOR_SCHEME,String(row[0]));
		this.blocked=false;
	}
	// mousepad_prefs_dialog_color_scheme_setting_changed
	private colorSchemeSettingChanged():void{
		// don't do anything when the combo box is itself updating the setting
		if(this.blocked)return;
		const newId=mousepadSettingGetString(MOUSEPAD_SETTING.COLOR_SCHEME);
		const combo=this.combo(WID_SCHEME_COMBO);
		const index=combo.rows.findIndex(row=>row[0]===newId);
		if(index>=0)combo.setActive(index);
	}
	// mousepad_prefs_dialog_setup_color_schemes_combo: the scheme manager's
	// ids and names, after the "None" row of the .ui
	private setupColorSchemesCombo(schemes:readonly (readonly [string,string])[]):void{
		const combo=this.combo(WID_SCHEME_COMBO);
		for(const [id,name] of schemes)combo.rows.push([id,name]);
		// set the active item from the settings
		this.colorSchemeSettingChanged();
		this.connect(combo,'changed',()=>this.colorSchemeChanged(combo));
		this.connectSetting(MOUSEPAD_SETTING.COLOR_SCHEME,()=>this.colorSchemeSettingChanged());
	}
	// mousepad_prefs_dialog_tab_mode_changed: in the combo box, id 0 is
	// tabs, and 1 is spaces
	private tabModeChanged(combo:PrefsCombo):void{
		this.blocked=true;
		mousepadSettingSetBoolean(MOUSEPAD_SETTING.INSERT_SPACES,combo.getActive()===1);
		this.blocked=false;
	}
	// mousepad_prefs_dialog_tab_mode_setting_changed
	private tabModeSettingChanged():void{
		if(this.blocked)return;
		this.combo(WID_TAB_MODE_COMBO).setActive(mousepadSettingGetBoolean(MOUSEPAD_SETTING.INSERT_SPACES)?1:0);
	}
	// mousepad_prefs_dialog_encoding_changed
	private encodingChanged(combo:PrefsCombo):void{
		const encoding=combo.getActive()+1;
		const charset=this.encodings[encoding-1];
		// MOUSEPAD_ENCODING_NONE has no charset; no user action selects it
		if(charset===undefined)return;
		this.blocked=true;
		mousepadSettingSetString(MOUSEPAD_SETTING.DEFAULT_ENCODING,charset);
		this.blocked=false;
	}
	// mousepad_prefs_dialog_encoding_setting_changed
	private encodingSettingChanged():void{
		if(this.blocked)return;
		const charset=mousepadSettingGetString(MOUSEPAD_SETTING.DEFAULT_ENCODING)??'';
		this.combo(WID_ENCODING_COMBO).setActive(mousepad_encoding_find(charset)-1);
	}
	// mousepad_prefs_dialog_setup_encoding_combo: one row per encoding
	// from MOUSEPAD_ENCODING_NONE + 1
	private setupEncodingCombo():void{
		const combo=this.combo(WID_ENCODING_COMBO);
		this.encodings.forEach((charset,i)=>combo.rows.push([i+1,charset]));
		this.encodingSettingChanged();
		this.connect(combo,'changed',()=>this.encodingChanged(combo));
		this.connectSetting(MOUSEPAD_SETTING.DEFAULT_ENCODING,()=>this.encodingSettingChanged());
	}
	// mousepad_prefs_dialog_recent_spin_changed: ask user for confirmation
	// before clearing recent history
	private async recentSpinChanged(spin:PrefsSpin):Promise<void>{
		// guint n_items = gtk_spin_button_get_value ()
		const items=Math.trunc(spin.getValue())>>>0;
		if(items>0||await this.host.clearRecent())mousepadSettingSetUint(MOUSEPAD_SETTING.RECENT_MENU_ITEMS,items);
		else mousepadSettingReset(MOUSEPAD_SETTING.RECENT_MENU_ITEMS);
	}

	// a user edit of a widget in the view
	setFromView(object:string,property:string,value:unknown):void{
		if(this.disposed)return;
		const spin=this.spins.get(object),combo=this.combos.get(object);
		if(spin&&property==='value'&&typeof value==='number')spin.setProperty('value',value);
		else if(combo&&property==='active'&&Number.isInteger(value))combo.setActive(value as number);
		else if(object===WID_FONT_BUTTON&&property==='font'&&typeof value==='string')this.font.setProperty('font',value);
	}
	// the crossing properties: spin "value", combo "active", font "font"
	properties():Record<string,Record<string,CloneValue>>{
		const out:Record<string,Record<string,CloneValue>>={};
		for(const [id,spin] of this.spins)out[id]={value:spin.getValue()};
		for(const [id,combo] of this.combos)out[id]={active:combo.getActive()};
		out[WID_FONT_BUTTON]={font:this.font.getProperty<string>('font')};
		return out;
	}
	// every crossing property change, from the view or from a setting
	watch(changed:(object:string,property:string,value:CloneValue)=>void):void{
		for(const [id,spin] of this.spins)this.connect(spin,'notify::value',()=>changed(id,'value',spin.getValue()));
		for(const [id,combo] of this.combos)this.connect(combo,'notify::active',()=>changed(id,'active',combo.getActive()));
		this.connect(this.font,'notify::font',()=>changed(WID_FONT_BUTTON,'font',this.font.getProperty<string>('font')));
	}
	schemes():[string,string][]{return this.combo(WID_SCHEME_COMBO).rows.slice(COMBO_FIXED_SCHEME_ROWS).map(row=>[String(row[0]),String(row[1])]);}
	// mousepad_prefs_dialog_finalize: bindings and setting handlers go
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;
		for(const cleanup of this.cleanup.splice(0))cleanup();
	}
}
// the "None" row the .ui puts before the scheme manager's rows
const COMBO_FIXED_SCHEME_ROWS=PREFS_COMBOS[WID_SCHEME_COMBO].rows.length;

export interface MousepadPrefsControllerOptions {
	// the toplevel of a Mousepad window, the dialog's transient parent
	surfaceOf(window:MousepadWindow):NativeCliWindow|undefined;
	// a toplevel for a parentless dialog: a dock view of this process, whose
	// own root is never mapped, so only the dialog maps
	openStandalone(receive:(message:ProgramMessage)=>Promise<void>):Promise<NativeCliWindow>;
	// gtk_source_style_scheme_manager_get_scheme_ids with each scheme's name
	schemes():Promise<[string,string][]>;
	// the families a GtkFontChooserDialog lists
	fonts():Promise<CloneValue>;
	// the charset of every encoding after MOUSEPAD_ENCODING_NONE
	encodings:readonly string[];
	actions:GSimpleActionGroup;
	// whether the application outlives the window that is the dialog's parent
	alive():boolean;
}
interface Surface {native:NativeCliWindow;owned:boolean}

// application->prefs_dialog: one dialog per application, shown in the view
// of its transient parent or, without one, in a standalone surface
export class MousepadPrefsController{
	private dialog:MousepadPrefsDialog|null=null;
	private surface:Surface|null=null;
	private response:(()=>void)|undefined;
	private page=0;
	private serial=0;
	private readonly pending=new Map<number,(clear:boolean)=>void>();
	private queue=Promise.resolve();
	private readonly unwatch:()=>void;
	private readonly actionNames=new Set([...PREFS_CHECK_ACTIONS,...MOUSEPAD_PLUGIN_PROVIDERS.map(p=>p.name)]);
	constructor(private readonly options:MousepadPrefsControllerOptions){
		// GtkActionable: a check button follows its action's state
		this.unwatch=options.actions.connect({actionStateChanged:(name,state)=>{
			if(this.dialog&&this.surface&&this.actionNames.has(name))this.surface.native.send('prefs-action',{name,state:state.value as CloneValue});
		}});
	}
	get open():boolean{return this.dialog!==null;}
	private serialize(task:()=>Promise<void>):Promise<void>{
		const next=this.queue.catch(()=>{}).then(task);this.queue=next;return next;
	}
	// mousepad_application_action_preferences
	present(window:MousepadWindow|undefined,response:()=>void):Promise<void>{
		return this.serialize(async()=>{
			// if the dialog isn't already shown, create one
			if(!this.dialog){
				const schemes=await this.options.schemes();
				const dialog=new MousepadPrefsDialog({clearRecent:()=>this.clearRecent()},schemes,this.options.encodings);
				this.dialog=dialog;this.response=response;this.page=0;
				dialog.watch((object,property,value)=>{if(this.dialog===dialog)this.surface?.native.send('prefs-property',{object,property,value});});
			}
			// associate it with the active window, if any
			await this.attach(window?this.options.surfaceOf(window):undefined);
			// show it to the user
			this.surface?.native.send('prefs-present');
		});
	}
	private snapshot(dialog:MousepadPrefsDialog):PrefsSnapshot{
		const actions:Record<string,CloneValue>={};
		for(const name of this.actionNames)actions[name]=(this.options.actions.lookupAction(name)?.state?.value??false) as CloneValue;
		return {properties:dialog.properties(),actions,schemes:dialog.schemes(),encodings:[...this.options.encodings],plugins:MOUSEPAD_PLUGIN_PROVIDERS.map(p=>({...p})),page:this.page};
	}
	// gtk_window_set_transient_for: a different parent maps the dialog in
	// that parent's view, keeping its notebook page
	private async attach(parent:NativeCliWindow|undefined):Promise<void>{
		if(parent?this.surface?.native===parent:this.surface?.owned)return;
		const dialog=this.dialog;if(!dialog)return;
		const old=this.surface;
		let native:NativeCliWindow;
		if(parent)native=parent;
		else{
			let opened:NativeCliWindow|undefined;
			native=opened=await this.options.openStandalone(message=>opened?this.receive(opened,message).then(()=>{}):Promise.resolve());
			if(this.dialog!==dialog){await native.close();return;}
		}
		this.surface={native,owned:!parent};
		this.cancelClearRecent();
		native.send('prefs-open',this.snapshot(dialog) as unknown as CloneValue);
		if(old){old.native.send('prefs-close');if(old.owned)await old.native.close();}
	}
	// a parent window goes: the dialog stays up without a parent while the
	// application runs, as a GtkWindow outlives its transient parent
	windowClosed(native:NativeCliWindow):Promise<void>{
		return this.serialize(async()=>{
			if(!this.surface||this.surface.native!==native||this.surface.owned)return;
			this.surface=null;
			this.cancelClearRecent();
			if(this.options.alive())await this.attach(undefined);
			else await this.close(false);
		});
	}
	private cancelClearRecent():void{
		for(const resolve of this.pending.values())resolve(false);
		this.pending.clear();
	}
	private clearRecent():Promise<boolean>{
		const surface=this.surface;
		if(!surface)return Promise.resolve(false);
		const request=++this.serial;
		return new Promise(resolve=>{this.pending.set(request,resolve);surface.native.send('prefs-clear-recent',{request});});
	}
	// gtk_widget_destroy on the dialog; response runs for a user close
	private async close(user:boolean):Promise<void>{
		const dialog=this.dialog,surface=this.surface;
		if(!dialog)return;
		this.dialog=null;this.surface=null;
		this.cancelClearRecent();
		dialog.dispose();
		if(surface){
			if(!user)surface.native.send('prefs-close');
			if(surface.owned)await surface.native.close();
		}
		const response=this.response;this.response=undefined;
		if(user)response?.();
	}
	// mousepad_application_shutdown
	destroy():Promise<void>{return this.serialize(()=>this.close(false));}
	// messages of the dialog's view; false for other messages
	async receive(native:NativeCliWindow,message:ProgramMessage):Promise<boolean>{
		if(!PREFS_VIEW_MESSAGES.includes(message.type))return false;
		const dialog=this.dialog;
		// a reply from a view the dialog has left
		if(!dialog||this.surface?.native!==native)return true;
		const data=(message.payload??{}) as {object?:string;property?:string;value?:unknown;name?:string;page?:number;request?:number;clear?:boolean};
		switch(message.type){
			case 'prefs-property':
				if(typeof data.object==='string'&&typeof data.property==='string')dialog.setFromView(data.object,data.property,data.value);
				break;
			case 'prefs-activate':
				if(typeof data.name==='string'&&this.actionNames.has(data.name)){
					await this.options.actions.activateAction(data.name,null);
					// an unchanged state still answers the button's own toggle
					const state=this.options.actions.lookupAction(data.name)?.state?.value;
					if(this.dialog===dialog)this.surface?.native.send('prefs-action',{name:data.name,state:(state??false) as CloneValue});
				}
				break;
			case 'prefs-page':
				if(Number.isInteger(data.page))this.page=data.page!;
				break;
			case 'prefs-clear-recent-answer':{
				const resolve=typeof data.request==='number'?this.pending.get(data.request):undefined;
				if(resolve){this.pending.delete(data.request!);resolve(data.clear===true);}
				break;
			}
			case 'prefs-fonts':{
				let families:CloneValue=[];
				try{families=await this.options.fonts();}catch{families=[];}
				if(this.dialog===dialog)this.surface?.native.send('prefs-fonts',{families});
				break;
			}
			case 'prefs-response':
				await this.serialize(()=>this.dialog===dialog?this.close(true):Promise.resolve());
				break;
		}
		return true;
	}
	dispose():void{this.unwatch();}
}
