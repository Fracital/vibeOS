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

export interface IconViewLayout {
	orientation:'horizontal'|'vertical'; width:number; margin:number; layout:'rows'|'columns';
	wrapWidth:number; maxChars:number; iconPadding:number;
}
export abstract class ThunarAbstractIconView {
	readonly scrolledWindow=new GtkScrolledWindow({'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic',hexpand:true,vexpand:true});
	readonly iconView:GtkIconView;
	private store=new GtkListStore();
	private rows:FileRow[]=[];
	private applying=false;
	private directory:string|null=null;
	private disposed=false;
	constructor(privateSend:(type:string,payload?:CloneValue)=>void){
		this.iconView=new GtkIconView({'selection-mode':'multiple',model:this.store,'text-column':0,'pixbuf-column':1,hexpand:true,vexpand:true});
		this.scrolledWindow.add(this.iconView);
		this.iconView.connect('selection-changed',()=>{if(!this.applying)privateSend('selection',this.getSelectedItems())});
		this.iconView.connect('item-activated',(_sender,path:TreePath)=>{const uri=this.uriAtPath(path);if(uri)privateSend('activate',uri)});
		this.scrolledWindow.showAll();
	}
	protected abstract getLayout(state:StandardViewState):IconViewLayout;
	private uriAtPath(path:TreePath):string|undefined{const iter=this.store.getIter(path);return iter?this.store.get<string>(iter,2):undefined}
	getSelectedItems():string[]{return this.iconView.getSelectedPaths().map(path=>this.uriAtPath(path)).filter((uri):uri is string=>uri!==undefined)}
	private rowValues(row:FileRow):string[]{return [row.values[columns.indexOf('THUNAR_COLUMN_NAME')],row.iconUrl,row.uri]}
	private syncRows(rows:FileRow[],selected:string[]):void{
		const selection=new Set(selected),current=new Set(this.getSelectedItems());
		const sameOrder=rows.length===this.rows.length&&rows.every((row,index)=>row.uri===this.rows[index].uri);
		if(!sameOrder||[...current].some(uri=>!selection.has(uri))){
			const old=this.store,next=new GtkListStore();
			for(const row of rows)next.append(this.rowValues(row));
			this.store=next;this.iconView.setModel(next);old.dispose();
			for(const [index,row] of rows.entries())if(selection.has(row.uri))this.iconView.selectPath([index]);
		}else for(const [index,row] of rows.entries()){
			const iter=this.store.getIter([index]);if(!iter)continue;
			for(const [column,value] of this.rowValues(row).entries())if(this.store.get(iter,column)!==value)this.store.set(iter,column,value);
			if(selection.has(row.uri)&&!current.has(row.uri))this.iconView.selectPath([index]);
		}
		this.rows=rows;
	}
	applyState(state:StandardViewState):void{
		if(this.disposed)return;this.applying=true;
		try{
			if(this.directory!==state.directory){
				this.directory=state.directory;this.scrolledWindow.getHadjustment().setValue(0);this.scrolledWindow.getVadjustment().setValue(0);
			}
			const layout=this.getLayout(state);
			for(const [name,value] of Object.entries({'item-orientation':layout.orientation,'item-width':layout.width,margin:layout.margin,'pixbuf-size':state.iconSize,'single-click-activate':state.singleClick,'layout-mode':layout.layout,'text-wrap-width':layout.wrapWidth,'text-width-chars':layout.maxChars,'icon-ypad':layout.iconPadding}))this.iconView.setProperty(name,value);
			this.syncRows(state.rows,state.selected);
		}finally{this.applying=false}
	}
	dispose():void{if(this.disposed)return;this.disposed=true;this.applying=true;this.scrolledWindow.destroy();this.store.dispose()}
}
