// Thunar 4.21.7 c5787ce8, thunar/thunar-abstract-icon-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// GTK icon view selection, activation, model and zoom binding. XfceIconView
// gesture drawing, DnD, rubber-band selection, cursor/scroll and search need
// vgtk APIs. Compact column-major allocation needs XfceIconView layout mode.
import { GtkIconView } from '../../vgtk/widgets/iconView';
import { GtkScrolledWindow } from '../../vgtk/widgets/scrolledWindow';
import { GtkListStore, type TreePath } from '../../vgtk/widgets/treeStore';
import type { CloneValue } from '../../vgtk/shell';
import { columns } from './thunar-enum-types';
import type { StandardViewState } from './thunar-standard-view';
import type { FileRow } from './thunar-tree-view-model';
import { syncFileRows, syncFileSelection, ThunarViewportSync } from './thunar-list-store';
import { isContextMenuKey, lastSelectedRect, queuePopup, suppressDomContextMenu, type MenuPointer } from './thunar-menu.view';
import {
	GVFS_META_EMBLEMS,
	GVFS_META_HIGHLIGHT_BG,
	GVFS_META_HIGHLIGHT_FG,
	gvfsMetadata,
} from '../../gvfs/metadata';
import { attachViewDndController } from './thunar-dnd';

export interface IconViewLayout {
	orientation:'horizontal'|'vertical'; width:number; margin:number; layout:'rows'|'columns';
	wrapWidth:number; maxChars:number; iconPadding:number;
	rowSpacing:number; columnSpacing:number;
	textXalign:number; textYalign:number; textAlignment:'left'|'center';
	textEllipsize:'none'|'middle'; textWrapMode:'word-char'|'none';
}
type IconScrolling = {
	getVisibleRange?():{start:TreePath;end:TreePath}|undefined;
	setCursor?(path:TreePath,cell:undefined,startEditing:boolean):void;
	scrollToPath?(path:TreePath,useAlign:boolean,rowAlign:number,colAlign:number):void;
}
export abstract class ThunarAbstractIconView {
	readonly scrolledWindow=new GtkScrolledWindow({'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic',hexpand:true,vexpand:true});
	readonly iconView:GtkIconView;
	private readonly store=new GtkListStore();
	private applying=false;
	private directory:string|null=null;
	private disposed=false;
	private readonly viewport:ThunarViewportSync;
	private readonly viewportObserver:ResizeObserver;
	private readonly stopMetadataSub:()=>void;
	private readonly stopDnd:()=>void;
	private readonly send:(type:string,payload?:CloneValue)=>void;
	private lastRows:FileRow[]=[];
	constructor(privateSend:(type:string,payload?:CloneValue)=>void){
		this.send=privateSend;
		this.scrolledWindow.setShadowType('in');
		this.scrolledWindow.addCssClass('standard-view');
		this.iconView=new GtkIconView({'selection-mode':'multiple',model:this.store,'text-column':0,'pixbuf-column':1,hexpand:true,vexpand:true});
		this.scrolledWindow.add(this.iconView);
		const scrolling:GtkIconView&IconScrolling=this.iconView;
		this.viewport=new ThunarViewportSync(this.store,2,{
			mapped:()=>this.iconView.element.isConnected&&this.iconView.element.getClientRects().length>0,
			getVisibleRange:()=>scrolling.getVisibleRange?.(),
			setCursor:(path,selected)=>{
				if(!scrolling.setCursor)return false;
				this.applying=true;
				try{scrolling.setCursor(path,undefined,false);syncFileSelection(this.store,this.iconView,selected,2)}
				finally{this.applying=false}
				return true;
			},
			scrollToPath:(path,request)=>{
				if(!scrolling.scrollToPath)return false;
				scrolling.scrollToPath(path,request.useAlign,request.rowAlign,request.colAlign);
				return true;
			},
		},privateSend);
		for(const adjustment of [this.scrolledWindow.getHadjustment(),this.scrolledWindow.getVadjustment()])
			adjustment.connect('value-changed',()=>{if(!this.applying)this.viewport.report()});
		this.viewportObserver=new ResizeObserver(()=>this.viewport.queue());
		this.viewportObserver.observe(this.scrolledWindow.element);
		this.iconView.connect('selection-changed',()=>{if(!this.applying)privateSend('selection',this.getSelectedItems())});
		this.iconView.connect('item-activated',(_sender,path:TreePath)=>{const uri=this.uriAtPath(path);if(uri)privateSend('activate',uri)});
		this.iconView.connect('button-press-event',(_sender,event:PointerEvent)=>this.buttonPress(event));
		this.iconView.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
			// thunar_abstract_icon_view_key_press_event: "Menu" or "<Shift>F10"
			if(!isContextMenuKey(event))return false;
			this.contextMenu?.();return true;
		});
		this.scrolledWindow.element.addEventListener('pointerdown',event=>{
			if(event.button===0&&event.target===this.scrolledWindow.element)this.iconView.grabFocus();
		});
		suppressDomContextMenu(this.scrolledWindow.element);
		this.stopMetadataSub=gvfsMetadata.subscribeMetadata(()=>this.queueMetadataDecorations());
		this.stopDnd=attachViewDndController({
			container:this.scrolledWindow.element,
			dropSurface:this.scrolledWindow.element,
			itemFromEvent:(target)=>{
				const cell=target instanceof Element?target.closest('.g-cell'):null;
				if(!(cell instanceof HTMLElement))return undefined;
				const cells=this.iconView.element.querySelectorAll<HTMLElement>('.g-cell');
				const idx=Array.prototype.indexOf.call(cells,cell);
				const row=idx>=0?this.lastRows[idx]:undefined;
				return row?{element:cell,uri:row.uri,directory:row.directory}:undefined;
			},
			getSelectedUris:()=>this.getSelectedItems(),
			getCurrentDirectoryUri:()=>this.directory,
			onDrop:(payload)=>this.send('drop-files',payload as unknown as CloneValue),
		});
		this.scrolledWindow.showAll();
	}
	// thunar_standard_view_context_menu, set by the window
	contextMenu?:(pointer?:MenuPointer)=>void;
	// thunar_abstract_icon_view_button_press_event, middle button: open folder in a new tab
	middleClick?:(uri:string)=>void;
	// thunar_abstract_icon_view_button_press_event, right button: an item is
	// selected (Control keeps the others) and the menu queued; an empty
	// area without modifiers clears the selection and opens the folder menu
	private buttonPress(event:PointerEvent):boolean{
		if(event.button===1&&this.middleClick){
			const view=this.iconView,rect=view.element.getBoundingClientRect();
			const item=view.getItemAtPos(event.clientX-rect.left-view.element.clientLeft,event.clientY-rect.top-view.element.clientTop);
			const row=item?this.lastRows[item.path[0]]:undefined;
			if(row?.directory){event.preventDefault();this.middleClick(row.uri);return true;}
			return false;
		}
		if(event.button!==2||!this.contextMenu)return false;
		const view=this.iconView,rect=view.element.getBoundingClientRect();
		view.grabFocus();
		const item=view.getItemAtPos(event.clientX-rect.left-view.element.clientLeft,event.clientY-rect.top-view.element.clientTop);
		if(item){
			const selected=view.getSelectedPaths().some(other=>other.length===item.path.length&&other.every((index,i)=>index===item.path[i]));
			if(!selected){if(!event.ctrlKey)view.unselectAll();view.selectPath(item.path)}
			queuePopup(view.element,event,pointer=>this.contextMenu?.(pointer));
		}else if(!(event.ctrlKey||event.shiftKey||event.altKey||event.metaKey)){
			view.unselectAll();
			this.contextMenu({clientX:event.clientX,clientY:event.clientY});
		}
		return true;
	}
	// thunar_gtk_menu_popup_at_focus: the last selected item
	keyboardAnchor():DOMRect|undefined{return lastSelectedRect(this.iconView.element,null)}
	protected abstract getLayout(state:StandardViewState):IconViewLayout;
	private uriAtPath(path:TreePath):string|undefined{const iter=this.store.getIter(path);return iter?this.store.get<string>(iter,2):undefined}
	getSelectedItems():string[]{return this.iconView.getSelectedPaths().map(path=>this.uriAtPath(path)).filter((uri):uri is string=>uri!==undefined)}
	getRows():readonly FileRow[]{return this.lastRows}
	getCursorIndex():number{
		const cursor=this.iconView.getCursor();
		if(cursor&&cursor.length>0)return cursor[0];
		const selected=this.iconView.getSelectedPaths()[0];
		return selected&&selected.length>0?selected[0]:-1;
	}
	selectAndScrollIndex(index:number):FileRow|undefined{
		const row=this.lastRows[index];
		if(!row)return undefined;
		const path:TreePath=[index];
		this.applying=true;
		try{
			this.iconView.unselectAll();
			this.iconView.selectPath(path);
			this.iconView.setCursor(path,undefined,false);
		}finally{this.applying=false}
		this.send('selection',this.getSelectedItems());
		const cell=this.iconView.element.querySelectorAll<HTMLElement>('.g-cell')[index];
		cell?.scrollIntoView?.({block:'nearest'});
		return row;
	}
	activateIndex(index:number):boolean{
		const row=this.lastRows[index];
		if(!row)return false;
		this.send('activate',row.uri);
		return true;
	}
	grabFocus():void{this.iconView.grabFocus()}
	private rowValues(row:FileRow):string[]{return [row.values[columns.indexOf('THUNAR_COLUMN_NAME')],row.iconUrl,row.uri]}
	private syncRows(rows:FileRow[],selected:string[]):void{
		this.lastRows=rows;
		syncFileRows(this.store,this.iconView,rows,selected,2,row=>this.rowValues(row));
		this.queueMetadataDecorations();
	}
	private queueMetadataDecorations():void{
		queueMicrotask(()=>{if(!this.disposed)this.applyMetadataDecorations()});
	}
	private applyMetadataDecorations():void{
		const cells=this.iconView.element.querySelectorAll<HTMLElement>('.g-cell');
		for(let i=0;i<cells.length&&i<this.lastRows.length;i++){
			const cell=cells[i],row=this.lastRows[i];
			cell.draggable=true;
			const bg=gvfsMetadata.getMetadata(row.uri,GVFS_META_HIGHLIGHT_BG);
			const fg=gvfsMetadata.getMetadata(row.uri,GVFS_META_HIGHLIGHT_FG);
			const emblems=gvfsMetadata.getMetadata(row.uri,GVFS_META_EMBLEMS);
			const bgStr=typeof bg==='string'&&bg?bg:'';
			const fgStr=typeof fg==='string'&&fg?fg:'';
			const label=cell.querySelector<HTMLElement>('.g-cell-label, span, div:last-of-type')??cell;
			label.style.backgroundColor=bgStr;
			label.style.color=fgStr;
			if(bgStr)label.style.borderRadius='3px';
			cell.querySelector('.thunar-gvfs-emblems')?.remove();
			const mergedEmblems=new Map<string,string|undefined>();
			for(const item of row.emblems??[])mergedEmblems.set(item.name,item.iconUrl);
			const gvfsList=Array.isArray(emblems)?emblems:typeof emblems==='string'&&emblems?[emblems]:[];
			for(const name of gvfsList)if(!mergedEmblems.has(name))mergedEmblems.set(name,undefined);
			if(mergedEmblems.size){
				const badge=cell.ownerDocument.createElement('span');
				badge.className='thunar-gvfs-emblems';
				Object.assign(badge.style,{
					position:'absolute',right:'2px',top:'2px',display:'inline-flex',alignItems:'center',gap:'2px',
					pointerEvents:'none',zIndex:'2',fontSize:'9px',lineHeight:'1',
				});
				let count=0;
				for(const [name,iconUrl] of mergedEmblems){
					if(count++>=4)break;
					const short=name.startsWith('emblem-')?name.slice(7):name;
					if(iconUrl){
						const img=cell.ownerDocument.createElement('img');
						img.className='thunar-emblem-icon';
						img.src=iconUrl;
						img.alt=short;
						img.title=short;
						badge.append(img);
					}else{
						const chip=cell.ownerDocument.createElement('span');
						chip.textContent=short.slice(0,3);
						chip.title=short;
						Object.assign(chip.style,{
							padding:'1px 3px',borderRadius:'3px',background:'rgba(24,24,28,0.82)',
							color:'#ffffff',fontWeight:'600',letterSpacing:'0.02em',
						});
						badge.append(chip);
					}
				}
				cell.append(badge);
			}
		}
	}
	applyState(state:StandardViewState):void{
		if(this.disposed)return;this.applying=true;
		try{
			if(this.directory!==state.directory){
				this.directory=state.directory;this.scrolledWindow.getHadjustment().setValue(0);this.scrolledWindow.getVadjustment().setValue(0);
			}
			const layout=this.getLayout(state);
			for(const [name,value] of Object.entries({'item-orientation':layout.orientation,'item-width':layout.width,margin:layout.margin,'pixbuf-size':state.iconSize,'single-click-activate':state.singleClick,'layout-mode':layout.layout,'text-wrap-width':layout.wrapWidth,'text-width-chars':layout.maxChars,'item-padding':0,'icon-xpad':1,'icon-ypad':layout.iconPadding,'text-xpad':2,'text-ypad':2,'row-spacing':layout.rowSpacing,'column-spacing':layout.columnSpacing,'text-xalign':layout.textXalign,'text-yalign':layout.textYalign,'text-alignment':layout.textAlignment,'text-ellipsize':layout.textEllipsize,'text-wrap-mode':layout.textWrapMode}))this.iconView.setProperty(name,value);
			this.syncRows(state.rows,state.selected);
			this.viewport.update(state);
		}finally{this.applying=false}
	}
	dispose():void{if(this.disposed)return;this.disposed=true;this.stopDnd();this.stopMetadataSub();this.viewportObserver.disconnect();this.viewport.dispose();this.applying=true;this.scrolledWindow.destroy();this.store.dispose()}
}
