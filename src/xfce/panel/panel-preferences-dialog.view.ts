// xfce4-panel e801d6e2, panel/panel-preferences-dialog.c and
// common/resources/panel-preferences-dialog.glade.
// Copyright (C) 2008-2010 Nick Schermer <nick@xfce.org>; GPL-2.0-or-later.
import {GtkDialog,GtkBox,GtkButton,GtkCheckButton,GtkComboBoxText,GtkFrame,GtkLabel,GtkNotebook,GtkScale,GtkSpinButton,GtkSwitch,GtkListStore,GtkTreeView,GtkTreeViewColumn,GtkFileChooserButton,type GtkWidget,type MonitorInfo} from '../../vgtk/index.ts';
import type {ConfiguredPanel,ConfiguredPlugin,PanelConfiguration,PanelConfigValue} from './panel-application.ts';
import {panelProperties,type PanelPropertyKey} from './panel-preferences-properties.ts';
import {bindingsUpdate,lengthTransformTo,lengthTransformFrom} from './panel-preferences-dialog.ts';
import {pluginTitles} from './plugin-properties.view.ts';
import {implementedPluginNames} from './panel-module.ts';

export interface PreferencesCallbacks {
	change(id:number,key:string,value:PanelConfigValue):void;
	action(action:string,id:number,value?:PanelConfigValue):void;
	properties(plugin:ConfiguredPlugin):void;
	confirm(title:string,description:string,action:()=>void):void;
	addItems(id:number):void;
	chooseBackground(id:number,initial:string):void;
}
export class PanelPreferencesView extends GtkDialog {
	private config:PanelConfiguration;
	private monitors:MonitorInfo[];
	private selectedId:number;
	private updating=false;
	private readonly selector:GtkComboBoxText;
	private readonly book:GtkNotebook;
	private readonly removeButton:GtkButton;
	private readonly propertiesControls=new Map<PanelPropertyKey,{get():PanelConfigValue;set(value:PanelConfigValue):void}>();
	private readonly store=new GtkListStore(['string','int']);
	private readonly list=new GtkTreeView({model:this.store,'headers-visible':false,'selection-mode':'multiple',visible:true});
	private readonly output:GtkComboBoxText;
	private readonly outputRow:GtkBox;
	private readonly span:GtkCheckButton;
	private readonly struts:GtkCheckButton;
	private readonly below:GtkCheckButton;
	private readonly length:GtkScale;
	private readonly backgroundFile:GtkFileChooserButton;
	private readonly backgroundFileRow:GtkBox;
	private readonly iconSize:GtkSpinButton;
	private readonly iconSizeRow:GtkBox;
	private readonly iconAuto:GtkSwitch;
	private readonly itemButtons:GtkButton[]=[];
	private readonly itemProps:GtkButton;
	private readonly itemRemove:GtkButton;
	private readonly itemUp:GtkButton;
	private readonly itemDown:GtkButton;
	constructor(config:PanelConfiguration,monitors:MonitorInfo[],id:number,private readonly callbacks:PreferencesCallbacks){
		super({title:'Panel Preferences','default-width':440,'default-height':490,visible:true});
		this.config=config;this.monitors=monitors;this.selectedId=id;
		const area=this.getContentArea();area.setProperty('spacing',6);
		area.element.style.padding='6px';
		const header=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		this.selector=new GtkComboBoxText({visible:true});
		header.packStart(this.selector,true,true);
		const add=new GtkButton({label:'+',visible:true,'tooltip-text':'Add a new panel'});
		add.connect('clicked',()=>callbacks.action('add-panel',this.selectedId));
		header.packStart(add,false,false);
		this.removeButton=new GtkButton({label:'-',visible:true,'tooltip-text':'Remove the currently selected panel'});
		this.removeButton.connect('clicked',()=>callbacks.confirm('Are you sure you want to remove panel '+this.selectedId+'?','The panel and plugin configurations will be permanently removed',()=>callbacks.action('remove-panel',this.selectedId)));
		header.packStart(this.removeButton,false,false);
		const profiles=new GtkButton({label:'Backup and restore',visible:true});
		profiles.connect('clicked',()=>callbacks.action('profiles',this.selectedId));header.packEnd(profiles,false,false);
		area.packStart(header,false,true);
		this.book=new GtkNotebook({visible:true});area.packStart(this.book,true,true);
		const display=new GtkBox({orientation:'vertical',spacing:6,visible:true});this.book.appendPage(display,'Display');
		const general=this.frame(display,'General');
		this.combo(general,'Mode:','mode',['Horizontal','Vertical','Deskbar']);
		this.output=new GtkComboBoxText({visible:true});
		this.outputRow=this.row(general,'Output:',this.output);
		this.output.connect('changed',()=>{const value=this.output.getProperty<string>('active-id');if(value)this.change('output-name',value);});
		this.span=this.check(general,'Span monitors','span-monitors');
		this.check(general,'Lock panel','position-locked');
		this.combo(general,'Automatically hide the panel:','autohide-behavior',['Never','Intelligently','Always']);
		this.struts=this.check(general,'Reserve space on screen edges for the panel','enable-struts');
		this.below=this.check(general,'Keep panel below windows','keep-below');
		const measurements=this.frame(display,'Measurements');
		this.spin(measurements,'Row size (pixels):','size',16,128);
		this.spin(measurements,'Number of rows:','nrows',1,6);
		this.length=new GtkScale({visible:true,min:1,max:1,step:1});this.row(measurements,'Length (pixels):',this.length);
		this.length.connect('value-changed',()=>this.change('length',lengthTransformFrom(this.length.getValue(),this.length.getProperty<number>('max'))));
		this.spin(measurements,'Border width (pixels):','border-width',0,128);
		this.check(measurements,'Automatically increase the length','length-adjust');
		const appearance=new GtkBox({orientation:'vertical',spacing:6,visible:true});this.book.appendPage(appearance,'Appearance');
		const dark=this.frame(appearance,'General');
		this.toggle(dark,'Dark mode','dark-mode');
		const background=this.frame(appearance,'Background');
		this.combo(background,'Style:','background-style',['None (use system style)','Solid color','Background image']);
		// GtkColorButton is not yet available in vgtk.
		this.backgroundFile=new GtkFileChooserButton({visible:true,title:'Select A Background Image'});
		this.backgroundFileRow=this.row(background,'File:',this.backgroundFile);
		this.backgroundFile.connect('choose-file',()=>callbacks.chooseBackground(this.selectedId,this.backgroundFile.getFilename()??'/'));
		const icons=this.frame(appearance,'Icons');
		this.iconAuto=new GtkSwitch({visible:true});this.row(icons,'Adjust size automatically',this.iconAuto);
		this.iconSize=new GtkSpinButton({lower:0,upper:100,step:1,visible:true,numeric:true});
		this.iconSizeRow=this.row(icons,'Fixed icon size (pixels):',this.iconSize);
		this.iconSize.connect('value-changed',()=>this.change('icon-size',this.iconSize.getValueAsInt()));
		this.iconAuto.connect('state-set',(_,state)=>{this.change('icon-size',state?0:Math.max(16,this.iconSize.getValueAsInt()));return false;});
		const opacity=this.frame(appearance,'Opacity');
		this.scale(opacity,'Enter:','enter-opacity',0,100);this.scale(opacity,'Leave:','leave-opacity',0,100);
		const items=new GtkBox({orientation:'vertical',spacing:6,visible:true});this.book.appendPage(items,'Items');
		this.list.appendColumn(new GtkTreeViewColumn({title:'Items',textColumn:0,expand:true}));
		items.packStart(this.list,true,true);
		const toolbar=new GtkBox({orientation:'horizontal',spacing:6,visible:true});items.packEnd(toolbar,false,true);
		const button=(label:string,tip:string,action:()=>void)=>{
			const b=new GtkButton({label,visible:true,'tooltip-text':tip});b.connect('clicked',action);toolbar.packStart(b,false,false);return b;
		};
		button('+','Add new items',()=>callbacks.addItems(this.selectedId));
		this.itemRemove=button('-','Remove selected items',()=>{
			const selected=this.selectedItems();if(!selected.length)return;
			const title=selected.length===1?'Are you sure that you want to remove "'+(pluginTitles[selected[0].name??'']??selected[0].name)+'"?':'Are you sure that you want to remove these '+selected.length+' items?';
			callbacks.confirm(title,'If you remove the items from the panel, they are permanently lost.',()=>callbacks.action('remove-items',this.selectedId,selected.map(p=>p.id)));
		});
		this.itemProps=button('Properties','Edit selected item',()=>{const p=this.selectedItems();if(p.length===1)callbacks.properties(p[0]);});
		this.itemUp=button('Up','Move item up',()=>this.moveItem(-1));this.itemDown=button('Down','Move item down',()=>this.moveItem(1));
		this.itemButtons.push(this.itemRemove,this.itemProps,this.itemUp,this.itemDown);
		this.list.connect('selection-changed',()=>this.updateItemSelection());
		this.list.connect('row-activated',()=>{const p=this.selectedItems();if(p.length===1)callbacks.properties(p[0]);});
		this.selector.connect('changed',()=>{
			if(this.updating)return;
			const id=Number(this.selector.getProperty<string>('active-id'));
			if(this.config.panels.some(p=>p.id===id)){this.selectedId=id;this.updateSnapshot(this.config,this.monitors);}
		});
		this.addButton('Help',-11);this.addButton('Close',-7);this.setDefaultResponse(-7);
		this.connect('response',(_,response)=>{if(response===-11)callbacks.action('help',this.selectedId);else this.destroy();});
		this.updateSnapshot(config,monitors);
	}
	private frame(parent:GtkBox,title:string):GtkBox{
		const frame=new GtkFrame({label:title,visible:true,'shadow-type':'none'});
		const box=new GtkBox({orientation:'vertical',spacing:6,visible:true,'margin-start':12,'margin-top':6,'margin-bottom':6});
		frame.add(box);parent.packStart(frame,false,true);return box;
	}
	private row(parent:GtkBox,label:string,widget:GtkWidget):GtkBox{
		const row=new GtkBox({orientation:'horizontal',spacing:6,visible:true});
		row.packStart(new GtkLabel({label,visible:true,xalign:0}),true,true);row.packEnd(widget,false,false);
		parent.packStart(row,false,true);return row;
	}
	private check(parent:GtkBox,label:string,key:PanelPropertyKey):GtkCheckButton{
		const w=new GtkCheckButton({label,visible:true});parent.packStart(w,false,true);
		this.propertiesControls.set(key,{get:()=>w.getActive(),set:v=>w.setActive(Boolean(v))});
		w.connect('toggled',()=>this.change(key,w.getActive()));return w;
	}
	private toggle(parent:GtkBox,label:string,key:PanelPropertyKey){
		const w=new GtkSwitch({visible:true});this.row(parent,label,w);
		this.propertiesControls.set(key,{get:()=>w.getActive(),set:v=>w.setActive(Boolean(v))});
		w.connect('state-set',(_,value)=>{this.change(key,Boolean(value));return false;});
	}
	private combo(parent:GtkBox,label:string,key:PanelPropertyKey,values:string[]){
		const w=new GtkComboBoxText({visible:true});values.forEach((v,i)=>w.append(String(i),v));this.row(parent,label,w);
		this.propertiesControls.set(key,{get:()=>w.getProperty<number>('active'),set:v=>w.setProperty('active',Number(v))});
		w.connect('changed',()=>this.change(key,w.getProperty<number>('active')));
	}
	private spin(parent:GtkBox,label:string,key:PanelPropertyKey,lower:number,upper:number){
		const w=new GtkSpinButton({lower,upper,step:1,visible:true,numeric:true});this.row(parent,label,w);
		this.propertiesControls.set(key,{get:()=>w.getValueAsInt(),set:v=>w.setValue(Number(v))});
		w.connect('value-changed',()=>this.change(key,w.getValueAsInt()));
	}
	private scale(parent:GtkBox,label:string,key:PanelPropertyKey,min:number,max:number){
		const w=new GtkScale({min,max,step:1,visible:true});this.row(parent,label,w);
		this.propertiesControls.set(key,{get:()=>w.getValue(),set:v=>w.setValue(Number(v))});
		w.connect('value-changed',()=>this.change(key,w.getValue()));
	}
	private change(key:PanelPropertyKey,value:PanelConfigValue){if(!this.updating)this.callbacks.change(this.selectedId,key,value);}
	private selectedPanel():ConfiguredPanel|undefined{return this.config.panels.find(p=>p.id===this.selectedId);}
	private selectedItems():ConfiguredPlugin[]{
		const p=this.selectedPanel();return this.list.getSelectedPaths().map(path=>p?.plugins[path[0]]).filter((item):item is ConfiguredPlugin=>Boolean(item));
	}
	private updateItemSelection(){
		const paths=this.list.getSelectedPaths(),p=this.selectedPanel();const one=paths.length===1,idx=paths[0]?.[0]??-1;
		this.itemProps.setSensitive(one);this.itemRemove.setSensitive(paths.length>0);
		this.itemUp.setSensitive(one&&idx>0);this.itemDown.setSensitive(one&&idx<(p?.plugins.length??0)-1);
	}
	private moveItem(delta:number){
		const paths=this.list.getSelectedPaths(),p=this.selectedPanel();if(paths.length!==1||!p)return;
		const ids=p.plugins.map(plugin=>plugin.id),index=paths[0][0],next=index+delta;
		if(next<0||next>=ids.length)return;[ids[index],ids[next]]=[ids[next],ids[index]];
		this.callbacks.action('reorder-items',p.id,ids);
	}
	selectPanel(id:number){if(this.config.panels.some(p=>p.id===id)){this.selectedId=id;this.updateSnapshot(this.config,this.monitors);}}
	updateSnapshot(config:PanelConfiguration,monitors:MonitorInfo[]){
		const previous=this.selectedItems().map(item=>item.id);
		this.config=config;this.monitors=monitors;this.updating=true;
		try{
			if(!this.selectedPanel())this.selectedId=config.panels[0]?.id??-1;
			this.selector.removeAll();for(const panel of config.panels)this.selector.append(String(panel.id),'Panel '+panel.id);
			this.selector.setProperty('active-id',String(this.selectedId));
			const p=this.selectedPanel();if(!p)return;
			this.removeButton.setSensitive(config.panels.length>1);
			for(const [key,control] of this.propertiesControls)control.set(key==='dark-mode'?config.darkMode:p.properties[key]??panelProperties[key].initial);
			const outputs=bindingsUpdate(monitors.map(m=>({connector:m.id})),typeof p.properties['output-name']==='string'?p.properties['output-name']:null);
			this.output.removeAll();for(const item of outputs.rows)this.output.append(item.name,item.title);
			this.output.setProperty('active',outputs.active);this.outputRow.setProperty('no-show-all',!outputs.visible);this.outputRow.setVisible(outputs.visible);
			this.span.setSensitive(outputs.spanMonitorsSensitive);
			const hide=Number(p.properties['autohide-behavior']??0);this.struts.setSensitive(hide===0);this.below.setSensitive(hide===0);
			const monitor=monitors.find(m=>m.id===p.properties['output-name'])??monitors.find(m=>m.primary)??monitors[0];
			const upper=Math.max(1,monitor?(Number(p.properties.mode??0)===0?monitor.width:monitor.height):1);
			this.length.setProperty('max',upper);this.length.setValue(lengthTransformTo(Number(p.properties.length??10),upper));
			const iconSize=Number(p.properties['icon-size']??0);this.iconSize.setValue(iconSize);this.iconAuto.setActive(iconSize===0);
			this.iconSizeRow.setProperty('no-show-all',iconSize===0);this.iconSizeRow.setVisible(iconSize!==0);
			const file=typeof p.properties['background-image']==='string'?p.properties['background-image']:'';
			if(file)this.backgroundFile.setFilename(file);
			const hasImage=Number(p.properties['background-style']??0)===2;
			this.backgroundFileRow.setProperty('no-show-all',!hasImage);this.backgroundFileRow.setVisible(hasImage);
			this.store.clear();for(const plugin of p.plugins)this.store.append([pluginTitles[plugin.name??'']??plugin.name,plugin.id]);
			const selected=p.plugins.findIndex(plugin=>previous.includes(plugin.id));if(selected>=0)this.list.selectPath([selected]);
			this.updateItemSelection();
		}finally{this.updating=false;}
	}
}
export class AddItemsView extends GtkDialog {
	constructor(add:(name:string)=>void){
		super({title:'Add New Items','default-width':360,'default-height':420,visible:true});
		const model=new GtkListStore(['string','string']);
		for(const name of [...implementedPluginNames].sort((a,b)=>pluginTitles[a].localeCompare(pluginTitles[b])))model.append([pluginTitles[name],name]);
		const view=new GtkTreeView({model,'headers-visible':false,visible:true});
		view.appendColumn(new GtkTreeViewColumn({title:'Items',textColumn:0}));
		this.getContentArea().packStart(view,true,true);
		const addSelected=()=>{const path=view.getSelectedPaths()[0],iter=path&&model.getIter(path);if(iter)add(model.get<string>(iter,1));};
		view.connect('row-activated',addSelected);
		this.addButton('Add',-3);this.addButton('Close',-7);
		this.connect('response',(_,id)=>{if(id===-3)addSelected();else this.destroy();});
	}
}
