// xfce4-panel e801d6e2, plugins/launcher/launcher.c: the button, arrow button
// and item menu of launcher_plugin_init, pack_widgets, size_changed,
// button_update, menu_construct, menu_popup and the pointer and drag handlers.
// GPL-2.0-or-later.
import {GtkBox,GtkButton,GtkToggleButton,GtkImage,GtkLabel,GtkMenu,GtkImageMenuItem,type GtkTooltip,type MenuAnchor} from '../../../../vgtk/index.ts';
import {LauncherArrow,defaultArrowType,sizeChanged,menuPopupDelay,type LauncherState} from './launcher.ts';
import {supportedDrop,uriListExtract,dropTargets,itemQueryTooltip,buttonQueryTooltip} from './launcher-exec.ts';

export type ArrowType='up'|'down'|'left'|'right';

// xfce_panel_plugin_arrow_type: the direction the menu opens, which the
// panel view already encodes in the menu anchors
export function arrowTypeFromAnchors(widget:MenuAnchor,menu:MenuAnchor):ArrowType{
	const vertical=(anchor:MenuAnchor)=>anchor.split('-')[0];
	if(vertical(widget)!==vertical(menu))return vertical(widget)==='north'?'up':'down';
	return widget.endsWith('east')?'right':'left';
}
const glyphs:Record<ArrowType,string>={up:'▴',down:'▾',left:'◂',right:'▸'};

// a GDK button number from a DOM pointer button
const gdkButton=(event:PointerEvent)=>event.button+1;
// modifiers == GDK_CONTROL_MASK under the default accelerator mask
const onlyControl=(event:MouseEvent)=>event.ctrlKey&&!event.shiftKey&&!event.altKey&&!event.metaKey;

export class LauncherView extends GtkBox {
	private menu?:GtkMenu;
	private menuTimeout:ReturnType<typeof setTimeout>|undefined;
	private leaveTimeout:ReturnType<typeof setTimeout>|undefined;
	private popped=false;
	private syncing=false;
	private lastButton=1;
	private dragPointer?:{x:number;y:number};
	private state:LauncherState;
	private button!:GtkButton;
	private arrow!:GtkToggleButton;
	private readonly arrowType:ArrowType;
	private readonly trackDrag=(event:DragEvent)=>{this.dragPointer={x:event.clientX,y:event.clientY};};
	constructor(state:LauncherState,private readonly mode:number,private readonly size:number,private readonly nrows:number,private readonly iconSize:number,
		private readonly widgetAnchor:MenuAnchor,private readonly menuAnchor:MenuAnchor,
		private readonly send:(event:string,value:string)=>void){
		super({visible:true,orientation:'horizontal'});
		this.state=state;
		this.arrowType=arrowTypeFromAnchors(widgetAnchor,menuAnchor);
		this.element.ownerDocument.addEventListener('dragover',this.trackDrag,true);
		this.build();
	}

	private get arrowInside():boolean{return this.state.arrow===LauncherArrow.Internal&&this.state.items.length>=2;}

	update(state:LauncherState):void{
		this.menuDestroy();
		for(const child of this.getChildren())child.destroy();
		this.state=state;
		this.build();
	}

	// launcher_plugin_init (launcher.c:346), arrow_visibility, pack_widgets,
	// size_changed and button_update for the current state
	private build():void{
		const state=this.state;
		const first=state.items[0];
		const horizontal=this.mode===0;
		this.button=new GtkButton({visible:true,relief:'none',name:'launcher-button'});
		this.button.addCssClass('panel-convenience-button');
		this.button.element.style.position='relative';
		// launcher_plugin_init (launcher.c:372) and the disable-tooltips
		// property (launcher.c:856)
		this.button.setHasTooltip(!state.disableTooltips);
		this.button.connect('query-tooltip',(_w,_x:number,_y:number,_keyboard:boolean,tooltip:GtkTooltip)=>buttonQueryTooltip(tooltip,this.state));
		if(state.showLabel)this.button.add(new GtkLabel({visible:true,label:first?first.name:'No items',angle:this.mode===1?270:0}));
		else this.button.add(new GtkImage({visible:true,src:first?first.icon:state.fallbackIcon,'pixel-size':this.iconSize}));
		// panel_utils_set_atk_info (button, name, comment)
		if(first&&!state.showLabel){
			this.button.element.setAttribute('aria-label',first.name);
			if(first.comment)this.button.element.setAttribute('aria-description',first.comment);
		}
		this.arrow=new GtkToggleButton({visible:false,relief:'none',name:'launcher-arrow',label:glyphs[this.arrowType],'tooltip-text':''});
		this.arrow.addCssClass('panel-arrow-button');
		this.arrow.element.setAttribute('aria-label','Open launcher menu');
		// launcher_plugin_arrow_visibility (launcher.c:2244)
		const arrowVisible=state.arrow!==LauncherArrow.Internal&&state.items.length>=2;
		this.arrow.setVisible(arrowVisible);
		// launcher_plugin_pack_widgets (launcher.c:1398)
		const pos=defaultArrowType(state.arrow,horizontal);
		if(!arrowVisible||state.arrow===LauncherArrow.Internal){
			this.packStart(this.button,true,true);
			this.packStart(this.arrow,false,false);
		}else{
			this.setProperty('orientation',pos===LauncherArrow.West||pos===LauncherArrow.East?'horizontal':'vertical');
			const endArrow=pos===LauncherArrow.South||pos===LauncherArrow.East;
			if(endArrow){this.packStart(this.button,false,false);this.packEnd(this.arrow,true,true);}
			else{this.packStart(this.arrow,true,true);this.packEnd(this.button,false,false);}
		}
		const dims=sizeChanged(this.size,this.nrows,pos,horizontal,arrowVisible);
		if(arrowVisible)this.arrow.setSizeRequest(dims.arrowWidth,dims.arrowHeight);
		this.setSizeRequest(state.showLabel?-1:dims.width,state.showLabel?-1:dims.height);
		if(this.arrowInside)this.buttonDraw();
		// launcher_plugin_button_state_changed (launcher.c:1919): an
		// insensitive button or arrow makes the other one insensitive too
		const sync=(a:GtkButton,b:GtkButton)=>a.connect('notify::sensitive',()=>{
			if(!a.getProperty<boolean>('sensitive')&&b.getProperty<boolean>('sensitive'))b.setSensitive(false);
		});
		sync(this.button,this.arrow);sync(this.arrow,this.button);
		this.connectButton();
		this.connectArrow();
	}

	// launcher_plugin_button_draw (launcher.c:2175): gtk_render_arrow in a
	// corner, a third of the button width, rotated to the arrow type
	private buttonDraw():void{
		const mark=document.createElement('span');
		mark.dataset.launcherInsideArrow=this.arrowType;
		mark.setAttribute('aria-hidden','true');
		const corner:Record<ArrowType,[string,string]>={up:['top','right'],down:['bottom','left'],right:['bottom','right'],left:['top','left']};
		const [v,h]=corner[this.arrowType];
		Object.assign(mark.style,{position:'absolute',[v]:'0',[h]:'0',width:'33%',lineHeight:'1',pointerEvents:'none',textAlign:'center'});
		mark.textContent=glyphs[this.arrowType];
		this.button.element.append(mark);
	}

	private connectButton():void{
		const button=this.button;
		// launcher_plugin_button_press_event (launcher.c:1931)
		button.connect('button-press-event',(_,event:PointerEvent)=>{
			if(gdkButton(event)!==1||onlyControl(event))return false;
			this.popped=false;
			if(this.arrowInside)this.menuPopup();
			else if(this.menuTimeout===undefined&&this.state.items.length>=2)
				this.menuTimeout=setTimeout(()=>{this.menuTimeout=undefined;this.menuPopup();},menuPopupDelay);
			return false;
		});
		// launcher_plugin_button_release_event (launcher.c:1971)
		button.connect('button-release-event',(_,event:PointerEvent)=>{
			this.clearMenuTimeout();
			if(!this.state.items.length||this.arrowInside)return false;
			// the menu grab takes the release once the delayed menu is open
			if(this.popped)return false;
			const rect=button.element.getBoundingClientRect();
			if(event.clientX<rect.left||event.clientX>rect.right||event.clientY<rect.top||event.clientY>rect.bottom)return false;
			const gdk=gdkButton(event);
			if(gdk===1||gdk===2){this.send('release',String(gdk));return false;}
			return true;
		});
		// launcher_plugin_button_drag_motion (launcher.c:2101)
		button.element.addEventListener('dragover',event=>{
			const target=supportedDrop(event.dataTransfer?.types??[],event.ctrlKey);
			if(!target)return;
			if(!this.state.items.length){if(event.dataTransfer)event.dataTransfer.dropEffect='none';return;}
			event.preventDefault();
			if(!this.arrowInside){
				if(event.dataTransfer)event.dataTransfer.dropEffect='copy';
				button.element.classList.add('drop-active');
				return;
			}
			if(event.dataTransfer)event.dataTransfer.dropEffect='none';
			this.arrowDragMotion();
		});
		// launcher_plugin_button_drag_leave (launcher.c:2158)
		button.element.addEventListener('dragleave',event=>{
			if(button.element.contains(event.relatedTarget as Node|null))return;
			if(!this.arrowInside)button.element.classList.remove('drop-active');
			else this.arrowDragLeave();
		});
		// launcher_plugin_button_drag_drop (launcher.c:2137) and
		// button_drag_data_received (launcher.c:2034)
		button.element.addEventListener('drop',event=>{
			const target=supportedDrop(event.dataTransfer?.types??[],event.ctrlKey);
			button.element.classList.remove('drop-active');
			if(!target)return;
			event.preventDefault();
			if(this.arrowInside||!this.state.items.length)return;
			const uris=uriListExtract(target,event.dataTransfer?.getData(target)??'');
			if(uris.length)this.send('drop',JSON.stringify([null,uris]));
		});
	}

	private connectArrow():void{
		const arrow=this.arrow;
		// launcher_plugin_arrow_press_event (launcher.c:2258)
		arrow.connect('button-press-event',(_,event:PointerEvent)=>{
			if(gdkButton(event)===1){this.menuPopup();return false;}
			return true;
		});
		// the toggle follows the menu, not the click
		arrow.connect('toggled',()=>{
			if(this.syncing)return;
			const active=this.menu?.getProperty<boolean>('visible')===true||this.menuTimeout!==undefined;
			if(arrow.getActive()!==active)this.setArrowActive(active);
		});
		// launcher_plugin_arrow_drag_motion (launcher.c:2277)
		arrow.element.addEventListener('dragover',event=>{
			if(!supportedDrop(event.dataTransfer?.types??[],event.ctrlKey))return;
			if(event.dataTransfer)event.dataTransfer.dropEffect='none';
			this.arrowDragMotion();
		});
		arrow.element.addEventListener('dragleave',event=>{
			if(arrow.element.contains(event.relatedTarget as Node|null))return;
			this.arrowDragLeave();
		});
	}

	private setArrowActive(active:boolean):void{
		this.syncing=true;
		try{this.arrow.setActive(active);}finally{this.syncing=false;}
	}
	// the inside arrow marks the button checked instead of the toggle
	private setPopupState(active:boolean):void{
		if(this.state.arrow!==LauncherArrow.Internal)this.setArrowActive(active);
		else this.button.element.classList.toggle('checked',active);
	}

	private arrowDragMotion():void{
		if(this.arrow.getActive()||this.menuTimeout!==undefined)return;
		this.setArrowActive(true);
		this.menuTimeout=setTimeout(()=>{this.menuTimeout=undefined;this.menuPopup();},menuPopupDelay);
	}

	// launcher_plugin_arrow_drag_leave (launcher.c:2361) and its timeout
	private arrowDragLeave():void{
		if(this.menuTimeout!==undefined){this.clearMenuTimeout();this.setArrowActive(false);return;}
		clearTimeout(this.leaveTimeout);
		this.leaveTimeout=setTimeout(()=>{
			this.leaveTimeout=undefined;
			const menu=this.menu;
			if(!menu)return;
			if(!menu.getProperty<boolean>('visible')){this.setArrowActive(false);return;}
			const rect=menu.element.getBoundingClientRect(),p=this.dragPointer;
			if(!p||p.x<rect.left||p.x>rect.right||p.y<rect.top||p.y>rect.bottom){menu.popdown();this.setArrowActive(false);}
		},menuPopupDelay);
	}

	private clearMenuTimeout():void{
		if(this.menuTimeout!==undefined){clearTimeout(this.menuTimeout);this.menuTimeout=undefined;}
	}

	// launcher_plugin_menu_construct (launcher.c:1576)
	private menuConstruct():GtkMenu{
		const menu=new GtkMenu();
		menu.element.addEventListener('pointerup',event=>{this.lastButton=gdkButton(event);},true);
		menu.element.addEventListener('keydown',()=>{this.lastButton=1;},true);
		// launcher_plugin_menu_deactivate (launcher.c:1453)
		menu.connect('deactivate',()=>this.setPopupState(false));
		const entries:GtkImageMenuItem[]=[];
		for(const [n,item] of this.state.items.entries()){
			// skip the first entry when the arrow is visible
			if(n===0&&this.state.arrow!==LauncherArrow.Internal)continue;
			const mi=new GtkImageMenuItem({visible:true,label:item.name||'Unnamed Item',src:item.icon,'pixel-size':this.iconSize});
			// only connect the tooltip signal if tips are enabled
			if(!this.state.disableTooltips){
				mi.setHasTooltip(true);
				mi.connect('query-tooltip',(_w,_x:number,_y:number,_keyboard:boolean,tooltip:GtkTooltip)=>itemQueryTooltip(tooltip,item));
			}
			// launcher_plugin_menu_item_activate (launcher.c:1474)
			mi.connect('activate',()=>{const button=this.lastButton;this.lastButton=1;this.send('menu-activate',JSON.stringify([item.serial,button]));});
			// GTK_DEST_DEFAULT_ALL: the first drop_targets entry the source offers
			mi.element.addEventListener('dragover',event=>{
				if(dropTargets.some(target=>event.dataTransfer?.types.includes(target))){event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='copy';}
			});
			mi.element.addEventListener('dragleave',event=>{if(!mi.element.contains(event.relatedTarget as Node|null))this.arrowDragLeave();});
			// launcher_plugin_menu_item_drag_data_received (launcher.c:1523)
			mi.element.addEventListener('drop',event=>{
				const target=dropTargets.find(target=>event.dataTransfer?.types.includes(target));
				if(!target)return;
				event.preventDefault();
				const uris=uriListExtract(target,event.dataTransfer?.getData(target)??'');
				if(uris.length)this.send('drop',JSON.stringify([item.serial,uris]));
				menu.popdown();
				this.setPopupState(false);
			});
			entries.push(mi);
		}
		// depending on the menu position we prepend or append
		if(this.arrowType==='up')entries.reverse();
		for(const mi of entries)menu.append(mi);
		return menu;
	}

	// launcher_plugin_menu_popup (launcher.c:1694)
	private menuPopup():void{
		this.clearMenuTimeout();
		this.menu??=this.menuConstruct();
		this.popped=true;
		this.setPopupState(true);
		this.menu.popupAtWidget(this.button,this.widgetAnchor,this.menuAnchor);
	}

	// launcher_plugin_menu_destroy (launcher.c:1753)
	private menuDestroy():void{
		this.clearMenuTimeout();
		clearTimeout(this.leaveTimeout);this.leaveTimeout=undefined;
		if(this.menu){
			const menu=this.menu;this.menu=undefined;
			menu.popdown();menu.destroy();
			this.setPopupState(false);
		}
	}

	// launcher_plugin_remote_event (launcher.c:1171) "popup"
	remotePopup():void{
		if(this.state.items.length>=2&&this.menu?.getProperty<boolean>('visible')!==true)this.menuPopup();
	}

	override destroy():void{
		this.menuDestroy();
		this.element.ownerDocument.removeEventListener('dragover',this.trackDrag,true);
		super.destroy();
	}
}
