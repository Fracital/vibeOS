// Thunar 4.21.7 c5787ce8, thunar-tree-view-model.c / thunar-standard-view.c.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Flat view model adapter: preserve GtkTreeIter identity across file list
// changes, and restore selection from the authoritative worker URI snapshot.
import type { GtkListStore, TreePath, TreeIter } from '../../vgtk/widgets/treeStore';
import type { CloneValue } from '../../vgtk/shell';
import type { StandardViewState, ViewScrollRequest } from './thunar-standard-view';

interface Selection {
	getSelectedPaths(): TreePath[];
	selectPath(path: TreePath): void;
	unselectPath(path: TreePath): void;
}

export function syncFileRows<Row extends {uri:string}>(
	store: GtkListStore, view: Selection, rows: readonly Row[],
	selected: readonly string[], uriColumn: number, values: (row: Row)=>unknown[]
): void {
	const desired = new Set(rows.map(row=>row.uri));
	if (desired.size !== rows.length) throw Error('Duplicate Thunar file URI');
	const iters = new Map<string, TreeIter>();
	for (const iter of store.getRows()) {
		const uri = store.get<string>(iter, uriColumn);
		if (!desired.has(uri)) store.remove(iter);
		else iters.set(uri, iter);
	}
	for (const row of rows) {
		const cells = values(row);
		const iter = iters.get(row.uri);
		if (iter) {
			for (const [column,value] of cells.entries()) store.set(iter,column,value);
		} else iters.set(row.uri,store.append(cells));
	}
	const positions = new Map(store.getRows().map((iter,index)=>[iter,index]));
	const order = rows.map(row=>positions.get(iters.get(row.uri)!)!);
	if (order.some((old,index)=>old!==index)) store.reorder(order);
	syncFileSelection(store,view,selected,uriColumn,iters);
}

export function syncFileSelection(store:GtkListStore,view:Selection,selected:readonly string[],uriColumn:number,
	iters=new Map(store.getRows().map(iter=>[store.get<string>(iter,uriColumn),iter]))):void{
	const selection = new Set(selected);
	const current = new Set<string>();
	for (const path of view.getSelectedPaths()) {
		const iter = store.getIter(path);
		if (!iter) continue;
		const uri = store.get<string>(iter,uriColumn);
		if (!selection.has(uri)) view.unselectPath(path);
		else current.add(uri);
	}
	for (const uri of selection) {
		const iter = iters.get(uri);
		if (iter && !current.has(uri)) view.selectPath(store.getPath(iter));
	}
}

// Page half of thunar_standard_view_scroll_position_save and scroll_to_file.
// Keep file identity across row reorders; resolve the current GtkTreePath only
// after the real widget has allocated its rows. No application-side geometry.
export interface ViewViewportOperations {
	mapped():boolean;
	getVisibleRange():{start:TreePath;end:TreePath}|undefined;
	setCursor(path:TreePath,selected:readonly string[]):boolean;
	scrollToPath(path:TreePath,request:ViewScrollRequest):boolean;
}
interface ViewportFrames {request(callback:()=>void):number;cancel(id:number):void}
const browserFrames:ViewportFrames={request:callback=>requestAnimationFrame(callback),cancel:id=>cancelAnimationFrame(id)};
export class ThunarViewportSync {
	private readonly store:GtkListStore;
	private readonly uriColumn:number;
	private readonly operations:ViewViewportOperations;
	private readonly send:(type:string,payload?:CloneValue)=>void;
	private readonly frames:ViewportFrames;
	private state?:StandardViewState;
	private frame?:number;
	private cursorSerial=0;
	private scrollSerial=0;
	private lastReport?:string;
	private disposed=false;
	constructor(store:GtkListStore,uriColumn:number,operations:ViewViewportOperations,send:(type:string,payload?:CloneValue)=>void,frames=browserFrames){
		this.store=store;this.uriColumn=uriColumn;this.operations=operations;this.send=send;this.frames=frames;
	}
	update(state:StandardViewState):void{
		if(this.state?.directory!==state.directory||this.state?.viewType!==state.viewType)this.lastReport=undefined;
		this.state=state;this.queue();
	}
	queue():void{
		if(this.disposed||this.frame!==undefined)return;
		this.frame=this.frames.request(()=>{this.frame=undefined;this.flush()});
	}
	private pathFor(uri:string):TreePath|undefined{
		const iter=this.store.getRows().find(row=>this.store.get<string>(row,this.uriColumn)===uri);
		return iter?this.store.getPath(iter):undefined;
	}
	private flush():void{
		const state=this.state;
		if(this.disposed||!state||state.loading||!this.operations.mapped())return;
		const cursor=state.cursorRequest;
		if(cursor&&cursor.serial>this.cursorSerial){
			const path=this.pathFor(cursor.uri);
			if(path&&this.operations.setCursor(path,state.selected))this.cursorSerial=cursor.serial;
		}
		const scroll=state.scrollRequest;
		if(scroll&&scroll.serial>this.scrollSerial){
			const path=this.pathFor(scroll.uri);
			if(path&&this.operations.scrollToPath(path,scroll))this.scrollSerial=scroll.serial;
		}
		this.report();
	}
	report():void{
		const state=this.state;
		if(this.disposed||!state?.directory||state.loading||!this.operations.mapped())return;
		const range=this.operations.getVisibleRange();
		const iter=range&&this.store.getIter(range.start);
		if(!iter)return;
		const firstUri=this.store.get<string>(iter,this.uriColumn);
		if(!firstUri||firstUri===this.lastReport)return;
		this.lastReport=firstUri;
		this.send('visible-range',{directory:state.directory,firstUri,viewType:state.viewType});
	}
	dispose():void{
		if(this.disposed)return;this.disposed=true;
		if(this.frame!==undefined)this.frames.cancel(this.frame);
		this.frame=undefined;this.state=undefined;
	}
}
