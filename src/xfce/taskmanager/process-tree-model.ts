// xfce4-taskmanager 1.6.0, src/process-tree-model.c, GPL-2.0-or-later.
// Stable JS object identities replace GNode/XtmCrossLink and stamped GtkTreeIter.
// The shadow flat list is sorted/filtered by the controller; tree order follows
// that list. Removed nodes are invalid, and children of a deleted node become
// roots. The view consumes the projection through incremental GtkTreeStore ops.
import type { TaskRow } from './task-manager.ts';

export interface ProcessNode {
	row: TaskRow;
	children: ProcessNode[];
}
export type ModelPath = readonly number[];
export type ProcessTreeChange =
	| {type:'row-inserted'|'row-changed'|'row-has-child-toggled';path:number[];node:ProcessNode}
	| {type:'row-deleted';path:number[]}
	| {type:'rows-reordered';path:number[];order:number[]};

// No HAVE_WNCK column. Names/types correspond to process-tree-view.h and
// gtk_list_store_new in process-tree-view.c; JS uses numbers for C scalars.
export const processModelColumns = [
	['command','string'],['cmdline','string'],['pid','uint'],['ppid','uint'],['state','string'],
	['vsz','uint64'],['vszStr','string'],['groupVsz','uint64'],['groupVszStr','string'],
	['rss','uint64'],['rssStr','string'],['groupRss','uint64'],['groupRssStr','string'],
	['uid','uint'],['uidName','string'],['cpu','float'],['cpuStr','string'],
	['groupCpu','float'],['groupCpuStr','string'],['prio','int'],['background','string'],
	['foreground','string'],['timestamp','long'],
] as const satisfies readonly (readonly [keyof TaskRow,string])[];

export class ProcessTreeModel {
	readonly roots:ProcessNode[]=[];
	private flat:ProcessNode[]=[];
	private links=new Map<number,ProcessNode>();
	private parents=new Map<ProcessNode,ProcessNode|undefined>();
	private readonly notify:(change:ProcessTreeChange)=>void;
	constructor(notify:(change:ProcessTreeChange)=>void=()=>{}){this.notify=notify;}
	get flags(){return 'iters-persist' as const;}
	get nColumns(){return processModelColumns.length;}
	columnType(column:number){return processModelColumns[column]?.[1];}
	getValue(node:ProcessNode,column:number){this.require(node);const key=processModelColumns[column]?.[0];if(!key)throw RangeError('Invalid column');return node.row[key];}
	get model():readonly TaskRow[]{return this.flat.map(n=>n.row);}
	private require(node:ProcessNode){if(!this.parents.has(node))throw Error('Invalid process iterator');}
	private siblings(parent?:ProcessNode):ProcessNode[]{if(parent)this.require(parent);return parent?.children??this.roots;}
	getIter(path:ModelPath):ProcessNode|undefined{
		let node:ProcessNode|undefined;
		for(const index of path){node=this.siblings(node)[index];if(!node)return;}
		return node;
	}
	getPath(node:ProcessNode):number[]{
		this.require(node);const path:number[]=[];
		for(let child:ProcessNode|undefined=node;child;){const parent:ProcessNode|undefined=this.parents.get(child);path.unshift(this.siblings(parent).indexOf(child));child=parent;}
		return path;
	}
	iterNext(node:ProcessNode):ProcessNode|undefined{this.require(node);const siblings=this.siblings(this.parents.get(node));return siblings[siblings.indexOf(node)+1];}
	iterChildren(parent?:ProcessNode):ProcessNode|undefined{return this.siblings(parent)[0];}
	iterHasChild(node:ProcessNode):boolean{return this.iterNChildren(node)>0;}
	iterNChildren(parent?:ProcessNode):number{return this.siblings(parent).length;}
	iterNthChild(parent:ProcessNode|undefined,index:number):ProcessNode|undefined{return this.siblings(parent)[index];}
	iterParent(node:ProcessNode):ProcessNode|undefined{this.require(node);return this.parents.get(node);}
	private *walk(nodes:readonly ProcessNode[]=this.roots):Generator<ProcessNode>{for(const node of nodes){yield node;yield* this.walk(node.children);}}
	private findNode(pid:number,exclude?:ProcessNode):ProcessNode|undefined{
		if(pid<=0)return;
		return [...this.walk()].find(n=>n!==exclude&&n.row.pid===pid&&(!exclude||!this.ancestor(exclude,n)));
	}
	private ancestor(parent:ProcessNode,child:ProcessNode):boolean{
		for(let n:ProcessNode|undefined=child;n;n=this.parents.get(n))if(n===parent)return true;
		return false;
	}
	private findSibling(parent:ProcessNode|undefined,node:ProcessNode):ProcessNode|undefined{
		for(let i=this.flat.indexOf(node)-1;i>=0;i--){const candidate=this.flat[i];if(this.parents.has(candidate)&&this.parents.get(candidate)===parent)return candidate;}
		return;
	}
	private signalInsert(node:ProcessNode):void{for(const child of this.walk([node]))this.notify({type:'row-inserted',node:child,path:this.getPath(child)});}
	private signalChildren(node:ProcessNode):void{for(const child of this.walk([node]))if(child.children.length)this.toggled(child);}
	private toggled(node:ProcessNode):void{this.notify({type:'row-has-child-toggled',node,path:this.getPath(node)});}
	private attach(node:ProcessNode,parent?:ProcessNode):void{
		const siblings=this.siblings(parent),wasEmpty=siblings.length===0,prev=this.findSibling(parent,node);
		siblings.splice(prev?siblings.indexOf(prev)+1:0,0,node);
		this.parents.set(node,parent);this.signalInsert(node);
		if(parent&&wasEmpty)this.toggled(parent);
		this.signalChildren(node);
	}
	private detach(node:ProcessNode):void{
		const parent=this.parents.get(node),siblings=this.siblings(parent),path=this.getPath(node);
		siblings.splice(siblings.indexOf(node),1);
		this.parents.delete(node);this.notify({type:'row-deleted',path});
		if(parent&&!siblings.length)this.toggled(parent);
	}
	private adoptRoots(node:ProcessNode):void{
		if(node.row.pid<=0)return;
		for(const root of [...this.roots]){
			if(root===node||root.row.ppid!==node.row.pid||this.ancestor(root,node))continue;
			this.detach(root);this.attach(root,node);
		}
	}
	rowInserted(index:number,row:TaskRow):ProcessNode{
		if(this.links.has(row.id))throw Error('Duplicate process row ID');
		const node:ProcessNode={row,children:[]};
		this.links.set(row.id,node);this.flat.splice(index,0,node);
		this.attach(node,this.findNode(row.ppid));this.adoptRoots(node);return node;
	}
	rowChanged(node:ProcessNode,row:TaskRow):void{
		this.require(node);if(node.row.id!==row.id)throw Error('Changed process row ID');
		node.row=row;
		const previous=this.parents.get(node);
		const parent=previous?.row.pid===row.ppid?previous:this.findNode(row.ppid,node);
		if(parent!==this.parents.get(node)){this.detach(node);this.attach(node,parent);}
		else this.notify({type:'row-changed',node,path:this.getPath(node)});
		this.adoptRoots(node);
	}
	rowDeleted(node:ProcessNode):void{
		this.require(node);this.flat.splice(this.flat.indexOf(node),1);this.links.delete(node.row.id);
		this.detach(node);
		// The subtree delete already covers all children; reinsert each orphan
		// at root in shadow-list order. Descendants retain their identities.
		for(const child of node.children.splice(0)){this.parents.delete(child);this.attach(child);}
	}
	rowsReordered(order:readonly number[]):void{
		if(order.length!==this.flat.length||new Set(order).size!==order.length||order.some(i=>!Number.isInteger(i)||i<0||i>=order.length))throw RangeError('Invalid process permutation');
		this.flat=order.map(i=>this.flat[i]);
		const rank=new Map(this.flat.map((node,i)=>[node,i]));
		const reorder=(parent?:ProcessNode)=>{
			const siblings=this.siblings(parent),old=[...siblings];
			siblings.sort((a,b)=>rank.get(a)!-rank.get(b)!);
			const permutation=siblings.map(n=>old.indexOf(n));
			if(permutation.some((v,i)=>v!==i))this.notify({type:'rows-reordered',path:parent?this.getPath(parent):[],order:permutation});
			for(const child of siblings)reorder(child);
		};
		reorder();
	}
	sync(rows:readonly TaskRow[]):void{
		const ids=new Set(rows.map(r=>r.id));if(ids.size!==rows.length)throw Error('Duplicate process row ID');
		for(const node of [...this.flat])if(!ids.has(node.row.id))this.rowDeleted(node);
		for(const row of rows){
			const node=this.links.get(row.id);
			if(!node)this.rowInserted(this.flat.length,row);
			else if(JSON.stringify(node.row)!==JSON.stringify(row))this.rowChanged(node,row);
		}
		const order=rows.map(row=>this.flat.indexOf(this.links.get(row.id)!));
		// Also normalize sibling order after insertion/reparenting.
		this.rowsReordered(order);
	}
	dispose():void{this.roots.length=0;this.flat=[];this.links.clear();this.parents.clear();}
}

export function createProcessTree(rows:readonly TaskRow[]):ProcessNode[]{
	const model=new ProcessTreeModel();model.sync(rows);return model.roots;
}
