// libxfce4ui 4.21.9 xfce-icon-view.c:3300-3654,3703-3890.
// The cell preferred-size queries belong to the caller; this is the
// integer row/column allocation, not a CSS grid or DOM track heuristic.
export interface CellRequest {width:number;height:number;xpad:number;ypad:number;xalign:number;yalign:number}
export interface IconRequest {cells:CellRequest[]}
export interface Rect {x:number;y:number;width:number;height:number}
export interface IconAllocation extends Rect {cells:Rect[];row:number;col:number}
export interface IconLayoutOptions {width:number;height:number;itemWidth:number;columns:number;margin:number;focus:number;spacing:number;rowSpacing:number;columnSpacing:number;horizontal:boolean;columnMajor:boolean;rtl:boolean}
export interface IconLayout {items:IconAllocation[];width:number;height:number;rows:number;cols:number}
const max=(values:number[])=>values.reduce((a,b)=>Math.max(a,b),0);
const sum=(values:number[],spacing:number)=>values.reduce((a,b)=>a+b,0)+Math.max(0,values.length-1)*spacing;
export function layoutIcons(requests:readonly IconRequest[],o:IconLayoutOptions,previous?:Pick<IconLayout,'width'|'height'|'rows'|'cols'>):IconLayout{
	const {margin:m,focus:f,spacing:s,rowSpacing:rs,columnSpacing:cs,horizontal:h,columnMajor:cm}=o;
	const sizes=requests.map(({cells})=>({width:h?sum(cells.map(c=>c.width),s):max(cells.map(c=>c.width)),height:h?max(cells.map(c=>c.height)):sum(cells.map(c=>c.height),s)}));
	const itemWidth=Math.max(1,o.itemWidth<0?max(sizes.map(c=>c.width)):o.itemWidth);
	const itemHeight=Math.max(1,max(sizes.map(c=>c.height)));
	const run=(limit=0):IconLayout=>{
		const items:IconAllocation[]=[];
		let index=0,major=0,offset=m,maximum=0,firstCount=0;
		while(index<requests.length){
			const group:{index:number;area:IconAllocation;span:number}[]=[];
			let minor=0,current=2*(m+f),cursor=m+f;
			while(index<requests.length){
				const size=sizes[index],unit=cm?itemHeight:itemWidth,gap=cm?rs:cs;
				const span=Math.max(1,1+Math.trunc(((cm?size.height:size.width)-1)/(unit+gap)));
				const extent=span*unit+(span-1)*gap;
				current+=extent+gap+2*f;
				const full=cm?current>=o.height:(o.columns<=0?current>o.width:minor>=o.columns);
				if(group.length&&(full||(limit>0&&minor>=limit)))break;
				const area:IconAllocation=cm?{x:offset,y:cursor+f,width:size.width,height:extent,row:minor,col:major,cells:[]}:
					{x:o.rtl?o.width-extent-cursor:cursor,y:offset+f,width:extent,height:size.height,row:major,col:minor,cells:[]};
				group.push({index,area,span});maximum=Math.max(maximum,current);
				cursor=current-(m+f);minor+=span;index++;
			}
			if(major===0)firstCount=group.length;
			const count=max(group.map(g=>requests[g.index].cells.length));
			const widths=Array.from({length:count},(_,i)=>max(group.map(g=>requests[g.index].cells[i]?.width??0)));
			const heights=Array.from({length:count},(_,i)=>max(group.map(g=>requests[g.index].cells[i]?.height??0)));
			let next=offset;
			for(const {index:i,area} of group){
				if(cm)area.width=h?sum(widths,s):max(widths);
				else area.height=h?max(heights):sum(heights,s);
				let x=area.x,y=area.y;
				for(const [j,c] of requests[i].cells.entries()){
					let w=h?c.width:area.width,ht=h?area.height:heights[j];
					if(!h&&c.width>area.width){area.width=c.width;w=c.width;}
					// Renderers receive the entire cell allocation; their
					// align and pad are applied once by the paint hook.
					const cx=h&&o.rtl?area.x+area.width-(x-area.x+w):x;
					area.cells.push({x:cx-area.x,y:y-area.y,width:w,height:ht});
					if(h)x+=w+s;else y+=ht+s;
				}
				if(!cm&&o.rtl)area.col=minor-1-area.col;
				next=Math.max(next,cm?area.x+area.width+f+cs:area.y+area.height+f+rs);
				items.push(area);
			}
			offset=next;major++;
		}
		return {items,width:cm?offset+m:maximum,height:cm?maximum:offset+m,rows:cm?firstCount:major,cols:cm?major:firstCount};
	};
	let layout=run();
	// The native allocator retries when a newly necessary perpendicular
	// scrollbar would prevent the added row/column from fitting.
	if(previous){
		if(cm&&layout.rows===previous.rows+1&&layout.width>o.width&&previous.width<=o.width)layout=run(previous.rows);
		if(!cm&&layout.cols===previous.cols+1&&layout.height>o.height&&previous.height<=o.height)layout=run(previous.cols);
	}
	return layout;
}
