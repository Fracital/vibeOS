// Thunar 4.21.7 c5787ce8, thunar/thunar-details-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Details widget, column order/visibility/zoom and selection/activation.
// GtkCellRenderers are vgtk tree columns. Exact column sizing, middle
// ellipsis and expandable folder behavior remain pending.
import { GtkTreeView, GtkTreeViewColumn } from '../../vgtk/widgets/treeView';
import { GtkListStore, type TreePath } from '../../vgtk/widgets/treeStore';
import { GtkScrolledWindow } from '../../vgtk/widgets/scrolledWindow';
import type { CloneValue, ProgramMessage, ViewContext, ViewProgram } from '../../vgtk/shell';
import { columns, columnNames, type ThunarColumn } from './thunar-enum-types';
import { detailsNameRendererProperties } from './thunar-column-model';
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
export const DETAILS_HEADER_HEIGHT = 24;
export function detailsRowHeightForIconSize(iconSize: number): number {
	return Math.max(22, Math.round(iconSize) + 6);
}
const iconColumn=columns.length, uriColumn=columns.length+1;
type Send=(type:string,payload?:CloneValue)=>void;
// Shared vgtk API is being ported separately. Until that held patch is
// present, do not synthesize cursor positions or visible rows in Thunar.
type TreeScrolling = {
	getVisibleRange?():{start:TreePath;end:TreePath}|undefined;
	setCursor?(path:TreePath,column:GtkTreeViewColumn|undefined,startEditing:boolean):void;
	scrollToCell?(path:TreePath,column:GtkTreeViewColumn|undefined,useAlign:boolean,rowAlign:number,colAlign:number):void;
};

export class ThunarDetailsView {
	readonly scrolledWindow:GtkScrolledWindow;
	readonly treeView:GtkTreeView;
	private readonly columnWidgets=new Map<ThunarColumn,GtkTreeViewColumn>();
	private readonly send:Send;
	private readonly store=new GtkListStore();
	private applying=false;
	private directory:string|null=null;
	private disposed=false;
	private readonly viewport:ThunarViewportSync;
	private readonly viewportObserver:ResizeObserver;
	private readonly stopMetadataSub:()=>void;
	private readonly stopDnd:()=>void;
	private lastRows:FileRow[]=[];
	constructor(send:Send){
		this.send=send;
		this.scrolledWindow=new GtkScrolledWindow({'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic',hexpand:true,vexpand:true});
		this.scrolledWindow.setShadowType('in');
		this.scrolledWindow.addCssClass('standard-view');
		this.treeView=new GtkTreeView({'selection-mode':'multiple','headers-visible':true,'enable-search':false,model:this.store,hexpand:true,vexpand:true});
		this.scrolledWindow.add(this.treeView);
		const scrolling:GtkTreeView&TreeScrolling=this.treeView;
		this.viewport=new ThunarViewportSync(this.store,uriColumn,{
			mapped:()=>this.treeView.element.isConnected&&this.treeView.element.getClientRects().length>0,
			getVisibleRange:()=>scrolling.getVisibleRange?.(),
			setCursor:(path,selected)=>{
				if(!scrolling.setCursor)return false;
				this.applying=true;
				try{
					scrolling.setCursor(path,this.treeView.getColumns()[0],false);
					syncFileSelection(this.store,this.treeView,selected,uriColumn);
				}finally{this.applying=false}
				return true;
			},
			scrollToPath:(path,request)=>{
				if(!scrolling.scrollToCell)return false;
				scrolling.scrollToCell(path,this.treeView.getColumns()[0],request.useAlign,request.rowAlign,request.colAlign);
				return true;
			},
		},send);
		for(const adjustment of [this.scrolledWindow.getHadjustment(),this.scrolledWindow.getVadjustment()])
			adjustment.connect('value-changed',()=>{if(!this.applying)this.viewport.report()});
		this.viewportObserver=new ResizeObserver(()=>this.viewport.queue());
		this.viewportObserver.observe(this.scrolledWindow.element);
		for(const [index,column] of columns.entries()){
			const isName=column==='THUNAR_COLUMN_NAME';
			const right=column==='THUNAR_COLUMN_SIZE'||column==='THUNAR_COLUMN_SIZE_IN_BYTES';
			const widget=new GtkTreeViewColumn({
				title:columnNames[column],sortColumnId:index,textColumn:index,xalign:right?1:0,sortable:true,reorderable:true,minWidth:50,
				visible:isName,expand:isName,resizable:true,
				...(isName?detailsNameRendererProperties(iconColumn):{}),
			});
			widget.connect('clicked',()=>this.send('sort',column));
			this.columnWidgets.set(column,widget);this.treeView.appendColumn(widget);
		}
		this.treeView.connect('columns-changed',()=>{
			if(this.applying)return;
			const reverse=new Map([...this.columnWidgets].map(([key,value])=>[value,key]));
			const order=this.treeView.getColumns().map(widget=>reverse.get(widget)!);
			if(order.length===columns.length)this.send('column-order',order);
		});
		this.treeView.connect('selection-changed',()=>{
			if(!this.applying)this.send('selection',this.getSelectedFiles());
		});
		this.treeView.connect('row-activated',(_sender,path:TreePath)=>{
			const uri=this.uriAtPath(path);if(uri!==undefined)this.send('activate',uri);
		});
		this.treeView.connect('button-press-event',(_sender,event:PointerEvent)=>this.buttonPress(event));
		this.treeView.connect('key-press-event',(_sender,event:KeyboardEvent)=>{
			// thunar_details_view_key_press_event: "Menu" or "<Shift>F10"
			if(!isContextMenuKey(event))return false;
			this.contextMenu?.();return true;
		});
		this.scrolledWindow.element.addEventListener('pointerdown',event=>{
			if(event.button===0&&event.target===this.scrolledWindow.element)this.treeView.grabFocus();
		});
		suppressDomContextMenu(this.scrolledWindow.element);
		this.stopMetadataSub=gvfsMetadata.subscribeMetadata(()=>this.queueMetadataDecorations());
		this.stopDnd=attachViewDndController({
			container:this.scrolledWindow.element,
			dropSurface:this.scrolledWindow.element,
			itemFromEvent:(target)=>{
				const tr=target instanceof Element?target.closest('tbody tr'):null;
				if(!(tr instanceof HTMLTableRowElement))return undefined;
				const trs=this.treeView.element.querySelectorAll<HTMLTableRowElement>('tbody tr');
				const idx=Array.prototype.indexOf.call(trs,tr);
				const row=idx>=0?this.lastRows[idx]:undefined;
				return row?{element:tr,uri:row.uri,directory:row.directory}:undefined;
			},
			getSelectedUris:()=>this.getSelectedFiles(),
			getCurrentDirectoryUri:()=>this.directory,
			onDrop:(payload)=>this.send('drop-files',payload as unknown as CloneValue),
		});
		this.scrolledWindow.showAll();
	}
	// thunar_standard_view_context_menu, set by the window; a pointer opens
	// the menu there, none at the keyboard focus
	contextMenu?:(pointer?:MenuPointer)=>void;
	// thunar_details_view_button_press_event, middle button: open folder in a new tab
	middleClick?:(uri:string)=>void;
	// thunar_details_view_button_press_event, right button: an empty area
	// clears the selection and opens the folder menu; the Name column
	// selects the clicked row, other columns only drop a selection that
	// does not contain it
	private buttonPress(event:PointerEvent):boolean{
		if(event.button===1&&this.middleClick){
			const tree=this.treeView,rect=tree.element.getBoundingClientRect();
			const path=tree.getPathAtPos(event.clientX-rect.left,event.clientY-rect.top);
			const row=path?this.lastRows[path[0]]:undefined;
			if(row?.directory){event.preventDefault();this.middleClick(row.uri);return true;}
			return false;
		}
		if(event.button!==2||!this.contextMenu)return false;
		const tree=this.treeView,rect=tree.element.getBoundingClientRect();
		tree.grabFocus();
		const path=tree.getPathAtPos(event.clientX-rect.left,event.clientY-rect.top);
		const modifiers=event.ctrlKey||event.shiftKey||event.altKey||event.metaKey;
		if(!modifiers&&!path)tree.unselectAll();
		if(!path){this.contextMenu({clientX:event.clientX,clientY:event.clientY});return true}
		const selected=tree.getSelectedPaths().some(other=>other.length===path.length&&other.every((index,i)=>index===path[i]));
		if(!selected){
			tree.unselectAll();
			if(this.columnAtEvent(event)==='THUNAR_COLUMN_NAME'&&this.uriAtPath(path)!==undefined)tree.selectPath(path);
		}
		queuePopup(tree.element,event,pointer=>this.contextMenu?.(pointer));
		return true;
	}
	// the visible column under the pointer (gtk_tree_view_get_path_at_pos)
	private columnAtEvent(event:PointerEvent):ThunarColumn|undefined{
		const cell=event.target instanceof Element?event.target.closest('td'):null;
		if(!(cell instanceof HTMLTableCellElement))return undefined;
		const visible=this.treeView.getColumns().filter(column=>column.getProperty('visible'));
		const widget=visible[cell.cellIndex];
		return [...this.columnWidgets].find(([,value])=>value===widget)?.[0];
	}
	// thunar_gtk_menu_popup_at_focus: the first cell of the last selected row
	keyboardAnchor():DOMRect|undefined{return lastSelectedRect(this.treeView.element,'td')}
	private uriAtPath(path:TreePath):string|undefined{
		const iter=this.store.getIter(path);return iter?this.store.get<string>(iter,uriColumn):undefined;
	}
	getSelectedFiles():string[]{
		return this.treeView.getSelectedPaths().map(path=>this.uriAtPath(path)).filter((uri):uri is string=>uri!==undefined);
	}
	getRows():readonly FileRow[]{return this.lastRows}
	getCursorIndex():number{
		const selected=this.treeView.getSelectedPaths()[0];
		return selected&&selected.length>0?selected[0]:-1;
	}
	selectAndScrollIndex(index:number):FileRow|undefined{
		const row=this.lastRows[index];
		if(!row)return undefined;
		const path:TreePath=[index];
		this.applying=true;
		try{
			this.treeView.setCursor(path,this.columnWidgets.get('THUNAR_COLUMN_NAME'),false);
		}finally{this.applying=false}
		this.send('selection',this.getSelectedFiles());
		const tr=this.treeView.element.querySelectorAll<HTMLTableRowElement>('tbody tr')[index];
		tr?.scrollIntoView?.({block:'nearest'});
		return row;
	}
	activateIndex(index:number):boolean{
		const row=this.lastRows[index];
		if(!row)return false;
		this.send('activate',row.uri);
		return true;
	}
	grabFocus():void{this.treeView.grabFocus()}
	private rowValues(row:FileRow):unknown[]{return [...row.values,row.iconUrl,row.uri]}
	private syncRows(rows:FileRow[],selected:string[]):void{
		this.lastRows=rows;
		syncFileRows(this.store,this.treeView,rows,selected,uriColumn,row=>this.rowValues(row));
		this.queueMetadataDecorations();
	}
	private queueMetadataDecorations():void{
		queueMicrotask(()=>{if(!this.disposed)this.applyMetadataDecorations()});
	}
	private applyMetadataDecorations():void{
		const trs=this.treeView.element.querySelectorAll<HTMLTableRowElement>('tbody tr');
		for(let i=0;i<trs.length&&i<this.lastRows.length;i++){
			const tr=trs[i],row=this.lastRows[i];
			tr.draggable=true;
			const bg=gvfsMetadata.getMetadata(row.uri,GVFS_META_HIGHLIGHT_BG);
			const fg=gvfsMetadata.getMetadata(row.uri,GVFS_META_HIGHLIGHT_FG);
			const emblems=gvfsMetadata.getMetadata(row.uri,GVFS_META_EMBLEMS);
			tr.style.backgroundColor=typeof bg==='string'&&bg?bg:'';
			tr.style.color=typeof fg==='string'&&fg?fg:'';
			tr.querySelector('.thunar-gvfs-emblems')?.remove();
			const mergedEmblems=new Map<string,string|undefined>();
			for(const item of row.emblems??[])mergedEmblems.set(item.name,item.iconUrl);
			const gvfsList=Array.isArray(emblems)?emblems:typeof emblems==='string'&&emblems?[emblems]:[];
			for(const name of gvfsList)if(!mergedEmblems.has(name))mergedEmblems.set(name,undefined);
			const firstCell=tr.querySelector<HTMLElement>('td');
			if(firstCell&&mergedEmblems.size){
				const badge=tr.ownerDocument.createElement('span');
				badge.className='thunar-gvfs-emblems';
				Object.assign(badge.style,{
					display:'inline-flex',alignItems:'center',gap:'3px',marginLeft:'6px',verticalAlign:'middle',
					fontSize:'10px',lineHeight:'1',
				});
				let count=0;
				for(const [name,iconUrl] of mergedEmblems){
					if(count++>=4)break;
					const short=name.startsWith('emblem-')?name.slice(7):name;
					if(iconUrl){
						const img=tr.ownerDocument.createElement('img');
						img.className='thunar-emblem-icon';
						img.src=iconUrl;
						img.alt=short;
						img.title=short;
						badge.append(img);
					}else{
						const chip=tr.ownerDocument.createElement('span');
						chip.textContent=short;
						Object.assign(chip.style,{
							padding:'1px 4px',borderRadius:'3px',background:'rgba(24,24,28,0.78)',
							color:'#ffffff',fontWeight:'600',
						});
						badge.append(chip);
					}
				}
				firstCell.append(badge);
			}
		}
	}
	private columnsChanged(state:StandardViewState):void{
		this.treeView.element.style.setProperty('--thunar-details-row-height',`${detailsRowHeightForIconSize(state.iconSize)}px`);
		let previous:GtkTreeViewColumn|undefined;
		for(const entry of state.columns){
			const column=this.columnWidgets.get(entry.column);if(!column)continue;
			const isName=entry.column==='THUNAR_COLUMN_NAME';
			column.setProperty('visible',entry.visible);
			column.setProperty('sortOrder',entry.column===state.sortColumn?state.sortOrder:undefined);
			column.setProperty('width',state.fixedColumns?Math.max(1,entry.width):undefined);
			column.setProperty('sizing',state.fixedColumns?'fixed':'grow-only');
			column.setProperty('expand',isName&&!state.fixedColumns);
			if(isName)column.setProperty('iconSize',state.iconSize);
			const index=this.treeView.getColumns().indexOf(column);
			const predecessor=this.treeView.getColumns()[index-1];
			if(predecessor!==previous)this.treeView.moveColumnAfter(column,previous);
			previous=column;
		}
	}
	applyState(state:StandardViewState):void{
		if(this.disposed)return;
		this.applying=true;
		try{
			if(this.directory!==state.directory){
				this.directory=state.directory;
				this.scrolledWindow.getHadjustment().setValue(0);
				this.scrolledWindow.getVadjustment().setValue(0);
			}
			this.treeView.setProperty('activate-on-single-click',state.singleClick);
			this.columnsChanged(state);
			this.syncRows(state.rows,state.selected);
			this.viewport.update(state);
		}finally{this.applying=false}
	}
	dispose():void{
		if(this.disposed)return;this.disposed=true;
		this.stopDnd();
		this.stopMetadataSub();
		this.viewportObserver.disconnect();this.viewport.dispose();
		this.applying=true;this.scrolledWindow.destroy();this.store.dispose();
		for(const column of this.columnWidgets.values())column.dispose();
		this.columnWidgets.clear();
	}
}
export function createDetailsView(context:ViewContext):ViewProgram{
	const details=new ThunarDetailsView((type,payload)=>context.send(type,payload));
	context.root.append(details.scrolledWindow.element);
	return {
		receive(message:ProgramMessage){
			if(message.type==='state')details.applyState(message.payload as unknown as StandardViewState);
		},
		dispose(){details.dispose()},
	};
}
