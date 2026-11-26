// xfce4-panel e801d6e2, plugins/directorymenu/directorymenu.c.
import {GtkToggleButton,GtkMenu,GtkImage,GtkImageMenuItem,GtkSeparator,GtkDialog,GtkGrid,GtkLabel,GtkEntry,type MenuAnchor} from '../../../../vgtk/index.ts';
import type {DirectoryItem,DirectoryState} from './directorymenu.ts';
export class DirectoryMenuView extends GtkToggleButton {
	private menu?: GtkMenu;
	private pointer?:{clientX:number;clientY:number};
	private readonly submenus=new Map<string,{menu:GtkMenu;item:GtkImageMenuItem}>();
	constructor(private readonly state:DirectoryState,size:number,iconSize:number,private readonly a:MenuAnchor,private readonly b:MenuAnchor,private readonly send:(event:string,value:string)=>void){
		super({visible:true,relief:'none','tooltip-text':state.path,name:'directorymenu-button'});
		this.addCssClass('panel-square-button');
		this.setSizeRequest(size,size);
		this.add(new GtkImage({visible:true,src:state.icon,'pixel-size':iconSize}));
		this.connect('toggled',()=>{
			if(this.getActive())this.send('directory-load',state.path);
			else this.menu?.popdown();
		});
	}
	remotePopup(pointer?:{clientX:number;clientY:number}):void{if(this.getActive())return;this.pointer=pointer;this.setActive(true);}
	updateMenu(path:string,items:DirectoryItem[]):void{
		const root=path===this.state.path;
		if(root&&!this.getActive())return;
		const child=this.submenus.get(path);
		if(!root&&!child?.menu.getProperty('visible'))return;
		const menu=root?new GtkMenu():child!.menu;
		if(root){this.menu?.destroy();this.submenus.clear();this.menu=menu;menu.connect('deactivate',()=>this.setActive(false));}
		for(const old of menu.getChildren())old.destroy();
		for(const item of items){
			if(item.kind==='separator'){menu.append(new GtkSeparator({visible:true}));continue;}
			const mi=new GtkImageMenuItem({visible:true,label:item.label,src:item.icon,'tooltip-text':item.tooltip||''});
			if(item.kind==='directory'){
				const sub=new GtkMenu();mi.setSubmenu(sub);this.submenus.set(item.path,{menu:sub,item:mi});
				sub.connect('show',()=>this.send('directory-load',item.path));
			}else mi.connect('activate',()=>this.send('directory-action',JSON.stringify([item.action,item.path])));
			menu.append(mi);
		}
		if(root){if(this.pointer)menu.popupAtPointer(this.pointer,this);else menu.popupAtWidget(this,this.a,this.b);this.pointer=undefined;}
		else menu.popupAtWidget(child!.item,'north-east','north-west');
	}
	override destroy():void{this.menu?.popdown();this.menu?.destroy();super.destroy();}
}
export class DirectoryCreateView extends GtkDialog {
	constructor(folder:boolean,initial:string,respond:(name:string,open:boolean)=>void){
		super({title:folder?'Create New Folder':'Create New Text Document',modal:true,visible:true});
		const grid=new GtkGrid({visible:true,'row-spacing':9,'column-spacing':12,'margin':6});
		grid.attach(new GtkImage({visible:true,'icon-name':folder?'folder':'text-x-generic','pixel-size':48}),0,0,1,2);
		grid.attach(new GtkLabel({visible:true,label:'Enter the new name:',xalign:0}),1,0,1,1);
		const entry=new GtkEntry({visible:true,text:initial,hexpand:true});grid.attach(entry,1,1,1,1);this.add(grid);
		this.addButton('Cancel',-6);const create=this.addButton('Create',1),open=this.addButton('Create & Open',2);this.setDefaultResponse(1);
		entry.connect('changed',()=>{const sensitive=entry.getText().length>0;create.setProperty('sensitive',sensitive);open.setProperty('sensitive',sensitive);});
		this.connect('response',(_,response:number)=>respond(response>0?entry.getText():'',response===2));
	}
}
