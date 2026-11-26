// GTK gtk/gtksizerequest.c:gtk_distribute_natural_allocation,
// gtkcellareaboxcontext.c:allocate_for_orientation, and
// gtkcellareabox.c:get_allocated_cells. Each GtkCellLayout-packed
// fixed renderer is its own non-aligned cell group.
export interface CellAreaRequest {minimum:number;natural:number;expand:boolean;visible:boolean}
export function allocateCellArea(requests:readonly CellAreaRequest[],width:number,spacing:number):number[]{
	const sizes=requests.map(r=>Math.max(0,Math.ceil(r.minimum)));
	const natural=requests.map((r,i)=>Math.max(sizes[i],Math.ceil(r.natural)));
	// Context includes group zero if cached, even when invisible; remaining
	// groups must be visible (GtkCellLayout sets align=FALSE).
	const groups=requests.flatMap((r,i)=>natural[i]>0&&(i===0||r.visible)?[i]:[]);
	let extra=Math.max(0,Math.floor(width)-Math.max(0,groups.length-1)*spacing-groups.reduce((sum,i)=>sum+sizes[i],0));
	const spreading=[...groups].sort((a,b)=>(natural[a]-sizes[a])-(natural[b]-sizes[b])||a-b);
	for(let i=0;i<spreading.length&&extra>0;i++){
		const index=spreading[i],glue=Math.ceil(extra/(spreading.length-i));
		const add=Math.min(glue,natural[index]-sizes[index]);
		sizes[index]+=add;extra-=add;
	}
	// GTK counts all expand groups in the context, including invisible ones.
	const count=requests.filter(r=>r.expand).length;
	if(count){
		const share=Math.floor(extra/count);let remainder=extra%count;
		for(const i of groups)if(requests[i].expand){sizes[i]+=share+(remainder>0?1:0);if(remainder>0)remainder--;}
	}
	return requests.map((r,i)=>r.visible&&groups.includes(i)?sizes[i]:0);
}
