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
	constructor(privateSend:(type:string,payload?:CloneValue)=>void){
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
		this.scrolledWindow.showAll();
	}
	protected abstract getLayout(state:StandardViewState):IconViewLayout;
	private uriAtPath(path:TreePath):string|undefined{const iter=this.store.getIter(path);return iter?this.store.get<string>(iter,2):undefined}
	getSelectedItems():string[]{return this.iconView.getSelectedPaths().map(path=>this.uriAtPath(path)).filter((uri):uri is string=>uri!==undefined)}
	private rowValues(row:FileRow):string[]{return [row.values[columns.indexOf('THUNAR_COLUMN_NAME')],row.iconUrl,row.uri]}
	private syncRows(rows:FileRow[],selected:string[]):void{
		syncFileRows(this.store,this.iconView,rows,selected,2,row=>this.rowValues(row));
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
	dispose():void{if(this.disposed)return;this.disposed=true;this.viewportObserver.disconnect();this.viewport.dispose();this.applying=true;this.scrolledWindow.destroy();this.store.dispose()}
}
