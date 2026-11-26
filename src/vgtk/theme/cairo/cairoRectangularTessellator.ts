// Cairo 1.18.7, src/cairo-bentley-ottmann-rectangular.c and
// cairo-combsort-inline.h. Copyright 2009 Intel Corporation.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
import type {FixedBox} from './cairoPolygon';
interface Edge{x:number;dir:number;top:number;right:Edge|null;prev:Edge|null;next:Edge|null}
interface Rect{left:Edge;right:Edge;top:number;bottom:number}
const edge=(x:number,dir:number):Edge=>({x,dir,top:0,right:null,prev:null,next:null});

// _rectangle_sort, native combsort11.
function sortRects(list:Rect[]):void{
	let gap=list.length,swapped:boolean;
	do{
		gap=Math.max(1,Math.floor(10*gap/13));if(gap===9||gap===10)gap=11;
		swapped=gap>1;
		for(let i=0;i<list.length-gap;i++)if(list[i].top>list[i+gap].top){
			[list[i],list[i+gap]]=[list[i+gap],list[i]];swapped=true;
		}
	}while(swapped);
}

// merge_sorted_edges and sort_edges. Equality is resolved in the same
// order as the two alternating C list walks, not a JS stable sort.
function merge(a:Edge,b:Edge):Edge{
	let head:Edge,prev=a.prev!;
	if(a.x<=b.x)head=a;
	else{b.prev=prev;head=b;[a,b]=[b,a];}
	// The previous pointer is shared with the already-linked prefix.
	let first:Edge|null=a,second:Edge|null=b;
	for(;;){
		const x=second!.x;
		while(first&&first.x<=x){prev=first;first=first.next;}
		second!.prev=prev;prev.next=second;
		if(!first)return head;
		const bx=first.x;
		while(second&&second.x<=bx){prev=second;second=second.next;}
		first.prev=prev;prev.next=first;
		if(!second)return head;
	}
}
function sortEdges(list:Edge,level:number):{head:Edge;remaining:Edge|null}{
	const other=list.next;
	if(!other)return {head:list,remaining:null};
	let remaining=other.next,head:Edge;
	if(list.x<=other.x){head=list;other.next=null;}
	else{head=other;other.prev=list.prev;other.next=list;list.prev=other;list.next=null;}
	for(let i=0;i<level&&remaining;i++){
		const next=sortEdges(remaining,i);remaining=next.remaining;head=merge(head,next.head);
	}
	return {head,remaining};
}

// _cairo_bentley_ottmann_tessellate_boxes. Inputs are oriented boxes
// with canonical y and possibly reversed x. Retain the C update and
// continuation logic (including coincident-edge deletion behavior).
export function tessellateRectangular(input:readonly FixedBox[],rule:0|1):FixedBox[]{
	if(input.length<=1)return input.map(b=>({p1:{x:Math.min(b.p1.x,b.p2.x),y:b.p1.y},p2:{x:Math.max(b.p1.x,b.p2.x),y:b.p2.y}}));
	let rects=input.map(b=>{
		const dir=b.p1.x<b.p2.x?1:-1;
		return {left:edge(Math.min(b.p1.x,b.p2.x),dir),right:edge(Math.max(b.p1.x,b.p2.x),-dir),top:b.p1.y,bottom:b.p2.y};
	});
	const min=Math.min(...rects.map(r=>r.top>>8)),max=Math.max(...rects.map(r=>r.top>>8))+1;
	if(max-min<rects.length){
		const buckets:Rect[][]=Array.from({length:max-min},()=>[]);
		for(const r of rects)buckets[(r.top>>8)-min].unshift(r);
		for(const b of buckets)sortRects(b);
		rects=buckets.flat();
	}else sortRects(rects);

	// sweep_line_init.
	const head=edge(-2147483648,0),tail=edge(2147483647,0),out:FixedBox[]=[];
	head.next=tail;tail.prev=head;
	let pending:Edge|null=null,insertX=2147483647,cursor=tail,currentY=-2147483648,lastY=currentY;
	const heap:(Rect|null)[]=[null];
	// pqueue_push, rectangle_pop_stop.
	const push=(r:Rect)=>{
		let i=heap.length;heap.push(r);
		while(i>1&&r.bottom<heap[i>>1]!.bottom){heap[i]=heap[i>>1];i>>=1;}
		heap[i]=r;
	};
	const pop=()=>{
		const r=heap.pop()!;if(heap.length===1)return;
		let i=1;
		while(i*2<heap.length){
			let child=i*2;
			if(child+1<heap.length&&heap[child+1]!.bottom<heap[child]!.bottom)child++;
			if(heap[child]!.bottom>=r.bottom)break;
			heap[i]=heap[child];i=child;
		}
		heap[i]=r;
	};
	// edge_end_box, edge_start_or_continue_box.
	const end=(left:Edge,bot:number)=>{
		if(left.top<bot)out.push({p1:{x:left.x,y:left.top},p2:{x:left.right!.x,y:bot}});
		left.right=null;
	};
	const start=(left:Edge,right:Edge,top:number)=>{
		if(left.right===right)return;
		if(left.right){
			if(left.right.x===right.x){left.right=right;return;}
			end(left,top);
		}
		if(left.x!==right.x){left.top=top;left.right=right;}
	};
	// active_edges_insert.
	const insertPending=()=>{
		let prev=cursor;
		if(prev.x>insertX){do{prev=prev.prev!;}while(prev.x>insertX);}
		else while(prev.next!.x<insertX)prev=prev.next!;
		prev.next=merge(prev.next!,sortEdges(pending!,0xffffffff).head);
		cursor=pending!;pending=null;insertX=2147483647;
	};
	// active_edges_to_traps.
	const emit=()=>{
		if(lastY===currentY)return;
		if(pending)insertPending();
		let pos=head.next!;
		if(pos===tail)return;
		if(rule===0){
			do{
				const left=pos;let winding=left.dir,right=left.next!;
				while(right.x===left.x){
					if(right.right){left.top=right.top;left.right=right.right;right.right=null;}
					winding+=right.dir;right=right.next!;
				}
				if(winding===0){if(left.right)end(left,currentY);pos=right;continue;}
				for(;;){
					if(right.right)end(right,currentY);
					winding+=right.dir;
					if(winding===0&&right.x!==right.next!.x)break;
					right=right.next!;
				}
				start(left,right,currentY);pos=right.next!;
			}while(pos!==tail);
		}else{
			do{
				let right=pos.next!,count=0;
				for(;;){
					if(right.right)end(right,currentY);
					if((++count&1)&&right.x!==right.next!.x)break;
					right=right.next!;
				}
				start(pos,right,currentY);pos=right.next!;
			}while(pos!==tail);
		}
		lastY=currentY;
	};
	// sweep_line_delete_edge, sweep_line_delete, sweep_line_insert.
	const deleteEdge=(e:Edge)=>{
		if(e.right){
			const next=e.next!;
			if(next.x===e.x){next.top=e.top;next.right=e.right;}
			else end(e,currentY);
		}
		if(cursor===e)cursor=e.prev!;
		e.prev!.next=e.next;e.next!.prev=e.prev;
	};
	const remove=(r:Rect)=>{
		let update=true;
		if(rule===0&&r.left.prev!.dir===r.left.dir)update=r.left.next!==r.right;
		deleteEdge(r.left);deleteEdge(r.right);pop();return update;
	};
	const insert=(r:Rect)=>{
		if(pending)pending.prev=r.right;
		r.right.next=pending;r.right.prev=r.left;r.left.next=r.right;r.left.prev=null;
		pending=r.left;insertX=Math.min(insertX,r.left.x);push(r);
	};
	// _cairo_bentley_ottmann_tessellate_rectangular.
	let update=false,i=0;
	while(i<rects.length){
		const r=rects[i];
		if(r.top!==currentY){
			let stop=heap[1];
			while(stop&&stop.bottom<r.top){
				if(stop.bottom!==currentY){if(update){emit();update=false;}currentY=stop.bottom;}
				update=remove(stop)||update;stop=heap[1];
			}
			if(update){emit();update=false;}
			currentY=r.top;
		}
		do{insert(rects[i++]);}while(i<rects.length&&rects[i].top===currentY);
		update=true;
	}
	while(heap[1]){
		const r=heap[1]!;
		if(r.bottom!==currentY){if(update){emit();update=false;}currentY=r.bottom;}
		update=remove(r)||update;
	}
	return out;
}
