// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/plugin.cpp: the panel
// button (xfce_panel_create_toggle_button, size_changed, mode_changed),
// show_menu, the view half of remote_event, configure and show_about.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// A controller outlives the panel's re-renders: the window, its pages and
// the settings dialog stay while each render gets a new button.
import {
	GtkBox,GtkImage,GtkImageMenuItem,GtkLabel,GtkMenu,GtkMenuItem,GtkMessageDialog,GtkSeparator,GtkToggleButton,
	type DisplayHost,type GtkDialog,type GtkWidget,type MenuAnchor,type MonitorInfo,
} from '../../../../vgtk/index.ts';
import type {MenuItemSpec,PointerLike} from './page.ts';
import {SettingsDialog} from './settings-dialog.view.ts';
import {Commands} from './settings.ts';
import {PLUGIN_WEBSITE,WindowPosition} from './whiskermenu.ts';
import type {WhiskerMessage,WhiskerState} from './whiskermenu-types.ts';
import {WhiskerWindow,activateCommand,type WindowHost} from './window.view.ts';
import {buttonLayout,clampPosition,remoteEventIgnored} from './window-model.ts';
import {gtkShowAboutDialog,panelProcess} from '../../vgtk-panel/xfce-panel-convenience.view.ts';
import {XFCE_LICENSE_GPL} from '../../panel-dialogs.ts';

// meson.build and xfce-revision.h of the wasm build: PACKAGE_NAME,
// VERSION_FULL (VERSION, REVISION "UNKNOWN" adds nothing) and COPYRIGHT_YEAR
const PACKAGE_NAME='xfce4-whiskermenu-plugin';
const VERSION_FULL='2.10.1';
const COPYRIGHT_YEAR='2026';

export interface WhiskerViewHost {
	readonly display:DisplayHost;
	presentDialog(dialog:GtkDialog):void;
	chooseFile?(id:number,title:string,folder:string,filename:string|null,done:(filename:string)=>void):void;
	// ViewContext.mountTransient, for the about dialog that hides between uses
	mountDialog?(dialog:GtkDialog):()=>void;
	pointer():{clientX:number;clientY:number}|undefined;
	readonly themeScope?:string;
}
export interface WhiskerButtonOptions {
	mode:number;size:number;nrows:number;iconSize:number;scale?:number;
	widgetAnchor:MenuAnchor;menuAnchor:MenuAnchor;
	blockAutohide(block:boolean):void;
}

// the toggle button whose presses, not clicks, open and close the menu
class WhiskerButton extends GtkToggleButton {
	readonly icon=new GtkImage({visible:true,sensitive:false});
	readonly label=new GtkLabel({visible:false,'use-markup':true,sensitive:false});
	readonly box=new GtkBox({visible:true,orientation:'horizontal',spacing:2});
	constructor(press:(button:WhiskerButton)=>void){
		super({visible:true,relief:'none',name:'whiskermenu-button'});
		this.addCssClass('panel-convenience-button');
		this.setDefaultHandler('clicked',()=>{},'first');
		this.add(this.box);
		this.box.packStart(this.icon,true,false);
		this.box.packStart(this.label,true,true);
		this.connect('button-press-event',(_:unknown,event:PointerEvent)=>{
			if(event.button!==0)return false;
			press(this);
			return true;
		});
	}
	setPressed(active:boolean):void{this.setActiveInternal(active);}
}

export class WhiskerMenuController {
	private window:WhiskerWindow|null=null;
	private dialog:SettingsDialog|null=null;
	private button:WhiskerButton|null=null;
	private options:WhiskerButtonOptions|null=null;
	private hideTime=0;
	private autohideBlocked=false;
	private loaded=false;
	private smallValue=false;
	private readonly windowHost:WindowHost;
	constructor(readonly id:number,private readonly host:WhiskerViewHost,private readonly sendEvent:(event:string,value?:unknown)=>void,private state:WhiskerState){
		this.windowHost={
			display:host.display,mountId:'whiskermenu-'+id,
			state:()=>this.state,
			send:(event,value)=>this.send(event,value),
			presentDialog:dialog=>host.presentDialog(dialog),
			popupMenu:(items,event,done,anchor)=>this.popupMenu(items,event,done,anchor),
			menuPosition:(width,height)=>this.menuPosition(width,height),
			buttonMonitor:()=>this.buttonMonitor(),
			buttonElement:()=>this.button?.element??null,
			pointer:()=>host.pointer(),
			menuHidden:()=>{this.hideTime=0;},
			hidden:()=>this.windowHidden(),
			setLoaded:loaded=>this.setLoaded(loaded),
		};
		// Window::Window loads the applications
		this.window=new WhiskerWindow(this.windowHost);
	}
	private send(event:string,value?:unknown):void{this.sendEvent(event,value===undefined?'':JSON.stringify(value));}
	update(state:WhiskerState):void{
		this.state=state;
		this.window?.updateCommands();
		this.reloadButton();
	}
	isSmall():boolean{return this.smallValue;}
	// the plugin construction of the button, for one panel render
	createButton(options:WhiskerButtonOptions):GtkWidget{
		this.options=options;
		const button=new WhiskerButton(pressed=>{
			if(!pressed.getActive())this.showMenu(WindowPosition.PositionAtButton);
			else this.window?.hide();
		});
		button.setPressed(this.window?.isVisible()===true&&this.autohideBlocked);
		this.button=button;
		this.reloadButton();
		return button;
	}
	// Plugin::reload_button / set_button_style / mode_changed / size_changed
	private reloadButton():void{
		const button=this.button,options=this.options;
		if(!button||!options)return;
		const settings=this.state.settings;
		button.icon.setProperty('src',this.state.buttonIcon);
		button.icon.setVisible(settings.buttonIconVisible);
		button.label.setMarkup(settings.buttonTitle);
		button.label.setVisible(settings.buttonTitleVisible);
		button.label.setProperty('angle',options.mode===1?270:0);
		if(settings.buttonTitleVisible)button.element.removeAttribute('title');
		else button.setProperty('tooltip-text',settings.buttonTitle.replace(/<[^>]*>/g,''));
		button.icon.setSensitive(this.loaded);
		button.label.setSensitive(this.loaded);
		const labelWidth=settings.buttonTitleVisible?button.label.getPreferredWidth().natural:0;
		const layout=buttonLayout({titleVisible:settings.buttonTitleVisible,iconVisible:settings.buttonIconVisible,singleRow:settings.buttonSingleRow},
			options.size,options.nrows,options.iconSize,options.mode,labelWidth,options.scale??1);
		button.box.setChildPacking(button.icon,layout.iconExpand,layout.iconExpand,0);
		button.icon.setProperty('pixel-size',layout.pixelSize);
		// a file icon keeps its aspect within the 6 times wider box
		if(this.state.fileIcon){
			button.icon.element.style.maxWidth=layout.fileWidth+'px';
			button.icon.element.style.maxHeight=layout.fileHeight+'px';
		}
		button.setSizeRequest(layout.square,layout.square);
		this.smallValue=layout.small;
		button.box.setChildPacking(button.label,layout.labelExpand,layout.labelExpand,0);
		button.box.setProperty('orientation',layout.orientation);
	}
	// Plugin::set_loaded
	private setLoaded(loaded:boolean):void{
		this.loaded=loaded;
		this.button?.icon.setSensitive(loaded);
		this.button?.label.setSensitive(loaded);
	}
	// Plugin::show_menu; the opacity no longer needs a new window, the page composites
	showMenu(position:number):void{
		position=clampPosition(position);
		if(position===WindowPosition.PositionAtButton){
			this.autohideBlocked=true;
			this.options?.blockAutohide(true);
			this.button?.setPressed(true);
		}
		this.window?.show(position);
		this.hideTime=0;
	}
	// the window "hide" handler
	private windowHidden():void{
		this.hideTime=performance.now();
		this.button?.setPressed(false);
		if(this.autohideBlocked)this.options?.blockAutohide(false);
		this.autohideBlocked=false;
	}
	// Plugin::remote_event after the worker matched the name
	remoteEvent(position:number):void{
		if(this.hideTime){
			const ignored=remoteEventIgnored(this.hideTime,performance.now());
			this.hideTime=0;
			if(ignored)return;
		}
		if(this.window?.isVisible())this.window.hide();
		else this.showMenu(position);
	}
	// xfce_panel_plugin_position_widget: beside the button, away from the panel edge
	private menuPosition(width:number,height:number):{x:number;y:number}|null{
		const button=this.button,options=this.options;
		if(!button||!options||!button.element.isConnected)return null;
		const rect=button.element.getBoundingClientRect();
		const anchor=options.widgetAnchor;
		if(options.mode===0){
			return anchor.startsWith('north')?{x:Math.round(rect.left),y:Math.round(rect.top-height)}:{x:Math.round(rect.left),y:Math.round(rect.bottom)};
		}
		return anchor.endsWith('west')&&options.menuAnchor.endsWith('east')?{x:Math.round(rect.left-width),y:Math.round(rect.top)}:{x:Math.round(rect.right),y:Math.round(rect.top)};
	}
	private buttonMonitor():MonitorInfo|undefined{
		const rect=this.button?.element.getBoundingClientRect();
		const monitors=this.host.display.monitors();
		if(!rect)return undefined;
		const x=rect.left+rect.width/2,y=rect.top+rect.height/2;
		return monitors.find(m=>x>=m.x&&x<m.x+m.width&&y>=m.y&&y<m.y+m.height);
	}
	private popupMenu(items:MenuItemSpec[],event:PointerLike|null,done:()=>void,anchor:GtkWidget):void{
		const menu=new GtkMenu({'theme-scope':this.host.themeScope});
		for(const item of items){
			if(item.separator){menu.append(new GtkSeparator({visible:true}));continue;}
			const iconIsUrl=!!item.icon&&/[:/]/.test(item.icon);
			const menuItem=item.icon?new GtkImageMenuItem({visible:true,label:item.label,...(iconIsUrl?{src:item.icon}:{'icon-name':item.icon}),sensitive:item.sensitive!==false})
				:new GtkMenuItem({visible:true,label:item.label,sensitive:item.sensitive!==false});
			if(item.activate)menuItem.connect('activate',item.activate);
			menu.append(menuItem);
		}
		menu.connect('deactivate',()=>{done();queueMicrotask(()=>menu.destroy());});
		if(event?.clientX!==undefined&&event.clientY!==undefined)menu.popupAtPointer({clientX:event.clientX,clientY:event.clientY},anchor);
		else menu.popupAtWidget(anchor,'north-west','north-west');
	}
	// the worker's messages
	receive(message:WhiskerMessage):void{
		switch(message.kind){
			case 'popup':this.remoteEvent(message.position);break;
			case 'error':{
				// xfce_dialog_show_error
				const dialog=new GtkMessageDialog({visible:true,'message-type':'error',buttons:'close',text:message.primary,'secondary-text':message.secondary});
				dialog.connect('response',()=>dialog.destroy());
				this.host.presentDialog(dialog);
				break;
			}
			case 'confirm':{
				// xfce_dialog_confirm
				const dialog=new GtkMessageDialog({visible:true,'message-type':'question',buttons:'cancel',text:message.primary,'secondary-text':message.secondary});
				dialog.addButton(message.confirmLabel,-3);
				dialog.setDefaultResponse(-3);
				let answered=false;
				const answer=(accept:boolean)=>{if(answered)return;answered=true;this.send('confirm-response',{serial:message.serial,accept});};
				dialog.connect('response',(_:unknown,response:number)=>{answer(response===-3);dialog.destroy();});
				dialog.connect('destroy',()=>answer(false));
				this.host.presentDialog(dialog);
				break;
			}
			case 'configure':this.configure();break;
			case 'about':this.showAbout();break;
			default:this.window?.receive(message);
		}
	}
	// Plugin::configure
	configure():void{
		if(this.dialog){this.dialog.present();return;}
		const chooseFile=this.host.chooseFile;
		const dialog=new SettingsDialog({state:()=>this.state,send:(event,value)=>this.send(event,value),presentDialog:d=>this.host.presentDialog(d),
			chooseFile:chooseFile&&((title,folder,filename,done)=>chooseFile(this.id,title,folder,filename,done))});
		this.dialog=dialog;
		dialog.connect('destroy',()=>{this.dialog=null;});
		this.host.presentDialog(dialog);
	}
	// Plugin::show_about: gtk_show_about_dialog (nullptr, ...) in the panel
	// process, where the wasm build links Whisker Menu
	showAbout():void{
		gtkShowAboutDialog(panelProcess,{
			authors:['Graeme Gott <graeme@gottcode.org>'],
			comments:'Alternate application launcher for Xfce',
			copyright:'Copyright © 2013-'+COPYRIGHT_YEAR+' Graeme Gott',
			license:XFCE_LICENSE_GPL,
			'logo-icon-name':'org.xfce.panel.whiskermenu',
			'program-name':PACKAGE_NAME,
			'translator-credits':'translator-credits',
			version:VERSION_FULL,
			website:PLUGIN_WEBSITE,
		},{mount:dialog=>this.host.mountDialog?.(dialog)});
	}
	// xfce_panel_plugin_menu_insert_item: the Edit Applications command
	// Command::get_menu_item is gtk_menu_item_new_with_mnemonic: label keeps the marker
	menuEditorItem():{label:string;icon:string;visible:boolean;sensitive:boolean;activate:()=>void}{
		const command=this.state.commands[Commands.CommandMenuEditor];
		return {label:command.text,icon:command.menuIcon,visible:command.shown,sensitive:command.valid,
			activate:()=>activateCommand(this.windowHost,Commands.CommandMenuEditor)};
	}
	destroy():void{
		this.dialog?.destroy();this.dialog=null;
		this.window?.destroy();this.window=null;
		if(this.autohideBlocked)this.options?.blockAutohide(false);
	}
}

// the panel view's Whisker Menu controllers by plugin id
export class WhiskerMenuViews {
	private readonly controllers=new Map<number,WhiskerMenuController>();
	constructor(private readonly host:WhiskerViewHost,private readonly send:(id:number,event:string,value:string)=>void){}
	render(id:number,state:WhiskerState,options:WhiskerButtonOptions):{widget:GtkWidget;small:boolean}{
		let controller=this.controllers.get(id);
		if(!controller){
			controller=new WhiskerMenuController(id,this.host,(event,value)=>this.send(id,event,String(value??'')),state);
			this.controllers.set(id,controller);
		}else controller.update(state);
		const widget=controller.createButton(options);
		return {widget,small:controller.isSmall()};
	}
	update(id:number,state:WhiskerState):void{this.controllers.get(id)?.update(state);}
	receive(id:number,message:WhiskerMessage):void{this.controllers.get(id)?.receive(message);}
	get(id:number):WhiskerMenuController|undefined{return this.controllers.get(id);}
	// controllers of removed plugins go with them
	prune(ids:readonly number[]):void{
		for(const [id,controller] of this.controllers)if(!ids.includes(id)){controller.destroy();this.controllers.delete(id);}
	}
	destroy():void{
		for(const controller of this.controllers.values())controller.destroy();
		this.controllers.clear();
	}
}
