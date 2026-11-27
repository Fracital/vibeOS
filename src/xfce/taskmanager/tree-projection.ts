// Task Manager-owned adapter from worker process-tree snapshots to GtkTreeStore.
// No shared toolkit edits. Row identities are stable across ordinary refreshes
// and sorting; reparenting is the GTK delete/insert subtree operation.
export type WireNode={id:number;children:WireNode[]};
export interface ProjectionStore<I>{
	getRows(parent?:I):I[];
	getPath(iter:I):number[];
	insert(position:number,values:unknown[],parent?:I):I;
	remove(iter:I):boolean;
	reorder(order:readonly number[],parent?:I):void;
	set(iter:I,column:number,value:unknown):void;
}
export class TreeProjection<I>{
	readonly iters=new Map<number,{iter:I;values:unknown[];path:number[];parent?:number}>();
	readonly paths=new Map<string,number>();
	constructor(private readonly store:ProjectionStore<I>){}
	sync(nodes:readonly WireNode[],values:(id:number)=>unknown[]):{parentsGainingChildren:number[]}{
		const wanted=new Map<number,number|undefined>();
		const parentIds=new Set<number>();
		const visit=(items:readonly WireNode[],parent?:number)=>{for(const n of items){if(wanted.has(n.id))throw Error('Duplicate projection ID');wanted.set(n.id,parent);if(n.children.length)parentIds.add(n.id);visit(n.children,n.id);}};
		visit(nodes);
		const oldParents=new Set([...this.iters.values()].map(v=>v.parent).filter((id):id is number=>id!==undefined));
		const discard=(id:number)=>{for(const [child,entry] of [...this.iters])if(entry.parent===id)discard(child);this.iters.delete(id);};
		// Delete top-level stale/reparented subtrees once; descendants are
		// removed by GtkTreeStore.remove and subsequently inserted if needed.
		for(const [id,entry] of [...this.iters]){
			if(!this.iters.has(id))continue;
			if(!wanted.has(id)||wanted.get(id)!==entry.parent){this.store.remove(entry.iter);discard(id);}
		}
		const syncSiblings=(items:readonly WireNode[],parent?:number,parentIter?:I)=>{
			for(const [index,node] of items.entries()){
				const next=values(node.id);let cached=this.iters.get(node.id);
				if(!cached){cached={iter:this.store.insert(index,next,parentIter),values:next,path:[],parent};this.iters.set(node.id,cached);}
				else{next.forEach((v,i)=>{if(!Object.is(v,cached!.values[i]))this.store.set(cached!.iter,i,v);});cached.values=next;}
				syncSiblings(node.children,node.id,cached.iter);
			}
			const old=this.store.getRows(parentIter),order=items.map(n=>old.indexOf(this.iters.get(n.id)!.iter));
			if(order.some((v,i)=>v!==i))this.store.reorder(order,parentIter);
		};
		syncSiblings(nodes);this.paths.clear();
		for(const [id,entry] of this.iters){entry.path=this.store.getPath(entry.iter);this.paths.set(entry.path.join('.'),id);}
		return {parentsGainingChildren:[...parentIds].filter(id=>!oldParents.has(id))};
	}
}
