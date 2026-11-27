// FreeType 2.13.3 src/raster/ftraster.c, ftrend1.c: black raster.
// Profiles and scanline turns use arrays rather than the bounded C arena.
import {ftOutlineDecompose, ftOutlineGetCBox, type FtVector} from './ftoutln.js';
import type {FtOutline} from './ttgload.js';
import type {FtBitmap} from './ftsmooth.js';

const FLOW_UP = 8, TOP = 16, BOTTOM = 32;
interface Profile {
	flags: number;
	start: number;
	x: number[];
	next?: Profile;
}
const split = (a: FtVector[]): [FtVector[], FtVector[]] => {
	const n = a.length - 1;
	const axis = (k: 'x' | 'y'): [number[], number[]] => {
		const p = a.map(v => v[k]);
		if (n === 2) {
			const u = p[0] + p[1], v = p[1] + p[2], mid = (u + v) >> 2;
			return [[p[0], u >> 1, mid], [mid, v >> 1, p[2]]];
		}
		const u = p[0] + p[1], v = p[1] + p[2], w = p[2] + p[3];
		const mid = (u + v + v + w) >> 3;
		return [[p[0], u >> 1, (u + v) >> 2, mid], [mid, (v + w) >> 2, w >> 1, p[3]]];
	};
	const [xl,xr] = axis('x'), [yl,yr] = axis('y');
	return [xl.map((x,i)=>({x,y:yl[i]})), xr.map((x,i)=>({x,y:yr[i]}))];
};
const fm = (a: number,b: number,c: number) => Math.trunc(Math.imul(a,b)/c);

class BlackRaster {
	private readonly bits: number;
	private readonly unit: number;
	private readonly half: number;
	private readonly step: number;
	private readonly max: number;
	private profiles: Profile[] = [];
	private contour: Profile[] = [];
	private active?: Profile;
	private last: FtVector = {x:0,y:0};
	private mode: number;

	constructor(highPrecision: boolean, size: number, mode: number) {
		this.bits = highPrecision ? 12 : 6;
		this.unit = 1 << this.bits;
		this.half = this.unit >> 1;
		this.step = highPrecision ? 256 : 32;
		this.max = (size - 1) * this.unit;
		this.mode = mode;
	}
	private floor(x: number) { return x & -this.unit; }
	private ceil(x: number) { return (x+this.unit-1)&-this.unit; }
	private endProfile() {
		const p = this.active;
		if (!p || !p.x.length) return;
		if (p.flags & FLOW_UP) {
			if (this.last.y - this.floor(this.last.y) >= this.half) p.flags |= TOP;
		} else {
			if (this.ceil(this.last.y)-this.last.y >= this.half) p.flags |= BOTTOM;
			p.start -= p.x.length-1;
			p.x.reverse();
		}
		this.contour.push(p);
		this.profiles.push(p);
	}
	private direction(up: boolean) {
		if (this.active && Boolean(this.active.flags & FLOW_UP) === up) return;
		this.endProfile();
		let flags = this.mode;
		const y = this.last.y;
		let e = up ? this.ceil(y) : this.floor(y);
		if (up) {
			flags |= FLOW_UP;
			if (e-y >= this.half) flags |= BOTTOM;
		} else if (y-e >= this.half) flags |= TOP;
		e = Math.max(0,Math.min(this.max,e));
		this.active = {flags,start:e>>this.bits,x:y===e?[this.last.x]:[]};
	}
	private line(to: FtVector) {
		const from = this.last;
		if (from.y !== to.y) {
			const up = from.y < to.y;
			this.direction(up);
			const y1 = up ? from.y : -from.y, y2 = up ? to.y : -to.y;
			const min = up ? 0 : -this.max, max = up ? this.max : 0;
			let e = Math.max(min,this.ceil(y1));
			const end = Math.min(max,this.floor(y2));
			if (e===y1) e+=this.unit;
			if (e<=end) {
				const dx=to.x-from.x, dy=y2-y1;
				let ix=Math.trunc((e-y1)*dx/dy), x=from.x+ix;
				const out=this.active!.x;
				out.push(x);
				let ax=dx*(e-y1)-dy*ix;
				ix=fm(this.unit,dx,dy);
				let rx=dx*this.unit-dy*ix;
				let sign=1;
				if (to.x<x) {ax=-ax;rx=-rx;sign=-1;}
				for (e+=this.unit;e<=end;e+=this.unit) {
					x+=ix;ax+=rx;
					if (ax>=dy) {ax-=dy;x+=sign;}
					out.push(x);
				}
			}
		}
		this.last=to;
	}
	private bezier(a: FtVector[], depth=0) {
		if (depth>64) throw Error('Black raster subdivision limit');
		const from=a[0], to=a[a.length-1];
		const ymin=this.floor(Math.min(from.y,to.y)), ymax=this.ceil(Math.max(from.y,to.y));
		if (a.slice(1,-1).some(p=>p.y<ymin||p.y>ymax)) {
			const [l,r]=split(a);this.bezier(l,depth+1);this.bezier(r,depth+1);return;
		}
		if (from.y!==to.y) {
			const up=from.y<to.y;
			this.direction(up);
			const b=up?a:a.map(p=>({x:p.x,y:-p.y}));
			const y1=b[0].y,y2=b[b.length-1].y;
			let e=Math.max(up?0:-this.max,this.ceil(y1));
			const end=Math.min(up?this.max:0,this.floor(y2));
			if (e===y1)e+=this.unit;
			const out=this.active!.x;
			const walk=(arc:FtVector[],d:number)=>{
				if (e>end)return;
				if(d>64)throw Error('Black raster arc subdivision limit');
				const p=arc[0],q=arc[arc.length-1];
				if(q.y>e){
					const dy=q.y-p.y,dx=q.x-p.x;
					if(dy>this.step||Math.abs(dx)>this.step){const [l,r]=split(arc);walk(l,d+1);walk(r,d+1);}
					else{out.push(q.x-fm(q.y-e,dx,dy));e+=this.unit;}
				}else if(q.y===e){out.push(q.x);e+=this.unit;}
			};
			walk(b,0);
		}
		this.last=to;
	}
	convert(outline: FtOutline,dx:number,dy:number,flipped:boolean) {
		const scale=this.unit>>6;
		let first=0;
		for(const end of outline.contours){
			const points=outline.points.slice(first,end+1).map(p=>{
				const x=(p.x+dx)*scale-this.half,y=(p.y+dy)*scale-this.half;
				return {x:flipped?y:x,y:flipped?x:y,tag:p.tag};
			});
			first=end+1;
			this.contour=[];this.active=undefined;
			if(points[0].tag&4)this.mode=(points[0].tag>>>5)&7;
			ftOutlineDecompose(points,[points.length-1],{
				moveTo:p=>{this.last=p;},
				lineTo:p=>this.line(p),
				conicTo:(c,p)=>this.bezier([this.last,c,p]),
				cubicTo:(c,d,p)=>this.bezier([this.last,c,d,p]),
			});
			if(!this.contour.length)continue;
			const p=this.active as Profile|undefined;
			if(p && !(this.last.y&(this.unit-1)) && this.last.y>=0 && this.last.y<=this.max &&
				!((p.flags^this.contour[0].flags)&FLOW_UP))p.x.pop();
			this.endProfile();
			for(let i=0;i<this.contour.length;i++)this.contour[i].next=this.contour[(i+1)%this.contour.length];
		}
	}
	draw(bytes:Uint8Array,width:number,height:number,pitch:number,flipped:boolean){
		const max=flipped?height-1:width-1;
		const has=(x:number,y:number)=>{
			if(flipped)[x,y]=[y,x];
			return !!(bytes[(height-1-y)*pitch+(x>>3)]&(128>>(x&7)));
		};
		const set=(x:number,y:number)=>{
			if(flipped)[x,y]=[y,x];
			bytes[(height-1-y)*pitch+(x>>3)]|=128>>(x&7);
		};
		let left:Profile[]=[],right:Profile[]=[];
		const at=(p:Profile,y:number)=>p.x[y-p.start];
		for(let y=0;y<=(this.max>>this.bits);y++){
			for(const p of this.profiles)if(p.start===y){
				const arr=p.flags&FLOW_UP?left:right;
				let i=0;while(i<arr.length&&at(arr[i],y)<at(p,y))i++;
				arr.splice(i,0,p);
			}
			const drops:[number,number][]=[];
			for(let i=0;i<Math.min(left.length,right.length);i++){
				const p=left[i],q=right[i];
				let x1=at(p,y),x2=at(q,y);
				if(x1>x2)[x1,x2]=[x2,x1];
				const e1=this.ceil(x1),e2=this.floor(x2);
				if(e1<=e2){
					if(flipped){
						if(x1===e1&&e1>=0&&(e1>>this.bits)<=max)set(e1>>this.bits,y);
						if(x2===e2&&e2>=0&&(e2>>this.bits)<=max)set(e2>>this.bits,y);
					}else for(let x=Math.max(0,e1>>this.bits);x<=Math.min(max,e2>>this.bits);x++)set(x,y);
					continue;
				}
				if(p.flags&2)continue;
				if(p.flags&1){
					if(y===p.start+p.x.length-1&&p.next===q&&!(p.flags&TOP&&x2-x1>=this.half))continue;
					if(y===p.start&&q.next===p&&!(p.flags&BOTTOM&&x2-x1>=this.half))continue;
				}
				if(p.flags&4){
					x2=this.floor((x1+x2+this.unit*63/64)>>1);
					x1=x1>x2?x2+this.unit:x2-this.unit;
				}else{x2=e2;x1=e1;}
				drops.push([x2>>this.bits,x1>>this.bits]);
			}
			for(let [a,b] of drops){
				if(a<0||a>max)a=b;
				else if(b>=0&&b<=max&&has(b,y))continue;
				if(a>=0&&a<=max)set(a,y);
			}
			const next=(arr:Profile[])=>arr.filter(p=>y+1<p.start+p.x.length).sort((a,b)=>at(a,y+1)-at(b,y+1));
			left=next(left);right=next(right);
		}
	}
}

export function ftMonoRender(outline:FtOutline,highPrecision:boolean,dx=0,dy=0,dropMode=1):FtBitmap{
	const box=ftOutlineGetCBox(outline.points.map(p=>({x:p.x+dx,y:p.y+dy})));
	const round=(min:number,max:number)=>{
		let lo=(min+31)>>6,hi=(max+32)>>6;
		if(lo===hi){if(((min+31)&63)-31+((max+32)&63)-32<0)lo--;else hi++;}
		return [lo,hi];
	};
	const [left,right]=round(box.xMin,box.xMax),[bottom,top]=round(box.yMin,box.yMax);
	const width=right-left,rows=top-bottom,pitch=((width+15)>>4)<<1;
	const bytes=new Uint8Array(pitch*rows);
	for(const flipped of [false,true]){
		const raster=new BlackRaster(highPrecision,flipped?width:rows,dropMode);
		raster.convert(outline,dx-left*64,dy-bottom*64,flipped);
		raster.draw(bytes,width,rows,pitch,flipped);
	}
	return {width,rows,pitch,left,top,pixelMode:1,bytes};
}
