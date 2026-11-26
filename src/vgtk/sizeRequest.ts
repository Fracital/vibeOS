// GTK 3.24 gtk/gtksizerequest.c, f90db0289333c52b86b08060d6c5ee49742adb28.
// Copyright (C) 2007-2010 Openismus GmbH, LGPL-2.0-or-later.
// gtk_distribute_natural_allocation, without GtkRequestedSize.data.
export interface RequestedSize { minimum: number; natural: number }

export function distributeNaturalAllocation(extra: number, requests: RequestedSize[]): number {
	// distribute equally among the children until each reaches its natural size.
	if (extra < 0) return 0;
	const sorted = requests.map((request, index) => ({ index, gap: Math.max(0, request.natural - request.minimum) }))
		.sort((a, b) => a.gap - b.gap || a.index - b.index);
	for (let i = 0; i < sorted.length && extra > 0; i++) {
		const request = requests[sorted[i].index];
		const glue = Math.ceil(extra / (sorted.length - i));
		const add = Math.min(glue, Math.max(0, request.natural - request.minimum));
		request.minimum += add;
		extra -= add;
	}
	return extra;
}

// gtkgrid.c: gtk_grid_request_non_spanning, _homogeneous, _spanning,
// _compute_expand, _sum and _distribute_non_homogeneous. This is the
// axis allocation without the separate baseline split. The caller measures
// visible children contextually in the opposite-axis allocation.
export interface GridAxisChild extends RequestedSize {
	position: number;
	span: number;
	visible: boolean;
	expand: boolean;
}
export interface GridLineRequest extends RequestedSize {
	position: number;
	empty: boolean;
	expand: boolean;
}
export interface GridAxisRequest extends RequestedSize {
	lines: GridLineRequest[];
	spacing: number;
	homogeneous: boolean;
}
export function requestGridAxis(children:readonly GridAxisChild[],spacing:number,homogeneous:boolean):GridAxisRequest {
	if(!Number.isSafeInteger(spacing)||spacing<0)throw RangeError('Invalid grid spacing');
	const lines=new Map<number,GridLineRequest>();
	for(const child of children){
		if(!Number.isSafeInteger(child.position)||!Number.isSafeInteger(child.span)||child.span<1||
			!Number.isSafeInteger(child.position+child.span)||!Number.isSafeInteger(child.minimum)||
			!Number.isSafeInteger(child.natural)||child.minimum<0||child.natural<child.minimum)
			throw RangeError('Invalid grid child requisition');
		if(!child.visible)continue;
		for(let pos=child.position;pos<child.position+child.span;pos++){
			if(!lines.has(pos))lines.set(pos,{position:pos,empty:false,expand:false,minimum:0,natural:0});
		}
	}
	const ordered=[...lines.values()].sort((a,b)=>a.position-b.position);
	const spanLines=(child:GridAxisChild)=>Array.from({length:child.span},(_,i)=>lines.get(child.position+i)!);
	for(const child of children){
		if(!child.visible||child.span!==1)continue;
		const line=lines.get(child.position)!;
		line.minimum=Math.max(line.minimum,child.minimum);
		line.natural=Math.max(line.natural,child.natural);
		line.expand ||= child.expand;
	}
	const makeHomogeneous=()=>{
		if(!homogeneous)return;
		const minimum=ordered.reduce((n,line)=>Math.max(n,line.minimum),0);
		const natural=ordered.reduce((n,line)=>Math.max(n,line.natural),0);
		for(const line of ordered){line.minimum=minimum;line.natural=natural;}
	};
	makeHomogeneous();
	for(const child of children){
		if(!child.visible||child.span===1)continue;
		const span=spanLines(child),gap=spacing*(child.span-1);
		const expanding=span.filter(line=>line.expand);
		const targets=expanding.length?expanding:span;
		for(const metric of ['minimum','natural'] as const){
			const requested=child[metric];
			let extra=requested-gap-span.reduce((n,line)=>n+line[metric],0);
			if(extra<=0)continue;
			if(homogeneous){
				const size=Math.ceil((requested-gap)/child.span);
				for(const line of span)line[metric]=Math.max(line[metric],size);
			}else{
				// Integer division, with the remainder going to later tracks
				// just as gtk_grid_request_spanning distributes each line.
				let left=targets.length;
				for(const line of targets){
					const add=Math.trunc(extra/left--);
					line[metric]+=add;extra-=add;
				}
			}
		}
	}
	makeHomogeneous();
	// Spanning expandable children only make new expanding lines if none
	// of their lines already expands. Apply all need-expand flags together.
	const needExpand=new Set<GridLineRequest>();
	for(const child of children){
		if(!child.visible||!child.expand||child.span===1)continue;
		const span=spanLines(child);
		if(!span.some(line=>line.expand))for(const line of span)needExpand.add(line);
	}
	for(const line of needExpand)line.expand=true;
	const gap=spacing*Math.max(0,ordered.length-1);
	const minimum=ordered.reduce((n,line)=>n+line.minimum,gap);
	const natural=ordered.reduce((n,line)=>n+Math.max(line.minimum,line.natural),gap);
	return {lines:ordered,minimum,natural,spacing,homogeneous};
}
export interface GridLineAllocation {
	position: number;
	offset: number;
	size: number;
}
export function allocateGridAxis(request:GridAxisRequest,total:number):GridLineAllocation[] {
	if(!Number.isSafeInteger(total)||total<0)throw RangeError('Invalid grid allocation');
	const lines=request.lines.filter(line=>!line.empty);
	if(!lines.length)return [];
	const available=Math.max(0,total-(lines.length-1)*request.spacing);
	let sizes:number[];
	if(request.homogeneous){
		const size=Math.trunc(available/lines.length),rest=available%lines.length;
		sizes=lines.map((_,i)=>size+(i<rest?1:0));
	}else{
		const natural=lines.map(line=>({minimum:line.minimum,natural:Math.max(line.minimum,line.natural)}));
		const remaining=distributeNaturalAllocation(available-natural.reduce((n,line)=>n+line.minimum,0),natural);
		const count=lines.filter(line=>line.expand).length;
		const each=count?Math.trunc(remaining/count):0;
		let rest=count?remaining%count:0;
		sizes=natural.map((line,i)=>line.minimum+(lines[i].expand?each+(rest-->0?1:0):0));
	}
	let offset=0;
	return lines.map((line,i)=>{
		const allocation={position:line.position,offset,size:sizes[i]};
		offset+=sizes[i]+request.spacing;
		return allocation;
	});
}
