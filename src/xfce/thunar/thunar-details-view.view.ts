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
import type { StandardViewState } from './thunar-standard-view';
import type { FileRow } from './thunar-tree-view-model';
import { syncFileRows } from './thunar-list-store';
const iconColumn=columns.length, uriColumn=columns.length+1;
type Send=(type:string,payload?:CloneValue)=>void;

export class ThunarDetailsView {
	readonly scrolledWindow:GtkScrolledWindow;
	readonly treeView:GtkTreeView;
	private readonly columnWidgets=new Map<ThunarColumn,GtkTreeViewColumn>();
	private readonly send:Send;
	private readonly store=new GtkListStore();
	private applying=false;
	private directory:string|null=null;
	private disposed=false;
	constructor(send:Send){
		this.send=send;
		this.scrolledWindow=new GtkScrolledWindow({'hscrollbar-policy':'automatic','vscrollbar-policy':'automatic',hexpand:true,vexpand:true});
		this.treeView=new GtkTreeView({'selection-mode':'multiple','headers-visible':true,model:this.store,hexpand:true,vexpand:true});
		this.scrolledWindow.add(this.treeView);
		for(const [index,column] of columns.entries()){
			const isName=column==='THUNAR_COLUMN_NAME';
			const right=column==='THUNAR_COLUMN_SIZE'||column==='THUNAR_COLUMN_SIZE_IN_BYTES';
			const widget=new GtkTreeViewColumn({
				title:columnNames[column],textColumn:index,xalign:right?1:0,sortable:true,reorderable:true,minWidth:50,
				visible:isName,expand:isName,
				...(isName?{iconColumn,iconSize:24,spacing:2}:{}),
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
		this.scrolledWindow.showAll();
	}
	private uriAtPath(path:TreePath):string|undefined{
		const iter=this.store.getIter(path);return iter?this.store.get<string>(iter,uriColumn):undefined;
	}
	getSelectedFiles():string[]{
		return this.treeView.getSelectedPaths().map(path=>this.uriAtPath(path)).filter((uri):uri is string=>uri!==undefined);
	}
	private rowValues(row:FileRow):unknown[]{return [...row.values,row.iconUrl,row.uri]}
	private syncRows(rows:FileRow[],selected:string[]):void{
		syncFileRows(this.store,this.treeView,rows,selected,uriColumn,row=>this.rowValues(row));
	}
	private columnsChanged(state:StandardViewState):void{
		let previous:GtkTreeViewColumn|undefined;
		for(const entry of state.columns){
			const column=this.columnWidgets.get(entry.column);if(!column)continue;
			const isName=entry.column==='THUNAR_COLUMN_NAME';
			column.setProperty('visible',entry.visible);
			column.setProperty('sortOrder',entry.column===state.sortColumn?state.sortOrder:undefined);
			column.setProperty('width',state.fixedColumns?Math.max(50,entry.width):undefined);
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
		}finally{this.applying=false}
	}
	dispose():void{
		if(this.disposed)return;this.disposed=true;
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
