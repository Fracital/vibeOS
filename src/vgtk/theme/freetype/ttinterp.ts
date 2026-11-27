// FreeType 2.13.3 src/truetype/ttinterp.c: TT_RunIns, stack,
// control flow, graphics state, CVT, projection and outline instructions.
import {ftMulFix,ftDivFix} from './ftcalc.js';
import type {SfntFace} from './ttload.js';
import type {FtPoint} from './ttgload.js';

type Vector={x:number;y:number};
type Zone={cur:FtPoint[];org:Vector[];orus:Vector[];contours:number[]};
const X={x:0x4000,y:0},Y={x:0,y:0x4000};
const zero=():FtPoint=>({x:0,y:0,tag:0});
const empty=(n=0):Zone=>({cur:Array.from({length:n},zero),org:Array.from({length:n},zero),orus:Array.from({length:n},zero),contours:[]});
const defaults=()=>({rp0:0,rp1:0,rp2:0,dual:X,proj:X,free:X,loop:1,min:64,round:1,auto:true,cut:68,
	widthCut:0,width:0,deltaBase:9,deltaShift:3,control:0,scan:false,scanType:0,z0:1,z1:1,z2:1});
const pixRound=(n:number)=>(n+32)&-64;
function muldiv(a:number,b:number,c:number,round=true):number {
	const sign=(a<0?-1:1)*(b<0?-1:1)*(c<0?-1:1);
	const v=BigInt(Math.abs(a))*BigInt(Math.abs(b)),d=BigInt(Math.abs(c));
	return c ? Number(BigInt.asIntN(32,BigInt(sign)*((v+(round?d/2n:0n))/d))) : sign*0x7fffffff;
}
const dot14=(x:number,y:number,v:Vector)=>{
	const n=BigInt(x)*BigInt(v.x)+BigInt(y)*BigInt(v.y);
	return Number((n+8192n+(n<0n?-1n:0n))>>14n);
};
// FT_Vector_NormLen (ftcalc.c), then Normalize truncates 16.16 to 2.14.
function normalize(x0:number,y0:number,prior:Vector):Vector {
	if(!x0&&!y0)return prior;
	if(!x0)return {x:0,y:y0<0?-16384:16384};
	if(!y0)return {x:x0<0?-16384:16384,y:0};
	let x=Math.abs(x0)>>>0,y=Math.abs(y0)>>>0,l=(Math.max(x,y)+(Math.min(x,y)>>>1))>>>0;
	let shift=Math.clz32(l);
	shift-=15+Number(l>=(0xaaaaaaaa>>>shift));
	if(shift>0){x=(x<<shift)>>>0;y=(y<<shift)>>>0;l=(Math.max(x,y)+(Math.min(x,y)>>>1))>>>0;}
	else{x>>>=-shift;y>>>=-shift;l>>>=-shift;}
	let b=65536-l,z:number,u:number,v:number;
	do{
		u=(x+(Math.imul(x,b)>>16))>>>0;
		v=(y+(Math.imul(y,b)>>16))>>>0;
		z=Math.trunc(-((Math.imul(u,u)+Math.imul(v,v))|0)/512);
		z=Math.trunc(Math.imul(z,(65536+b)>>8)/65536);
		b+=z;
	}while(z>0);
	return {x:Math.trunc((x0<0?-u:u)/4),y:Math.trunc((y0<0?-v:v)/4)};
}

export class TTInterpreter {
	gs=defaults();
	cvt:number[]=[];
	storage:number[]=[];
	readonly definitions=new Map<number,{code:Uint8Array;start:number;end:number}>();
	readonly instructionDefs=new Map<number,{code:Uint8Array;start:number;end:number}>();
	stack:number[]=[];
	twilight:Zone;
	points:Zone=empty();
	scale=0;ppem=0;pointSize=0;
	backward=false;
	subpixel=false;
	verticalLCD=false;
	grayClearType=false;
	composite=false;
	private iupx=false;
	private iupy=false;
	private initialRange=1;
	private steps=0;
	private period=64;
	private phase=0;
	private threshold=0;
	private maxStack:number;
	private preparedGS=defaults();
	private preparedCVT:number[]=[];
	private preparedStorage:number[]=[];
	constructor(readonly face:SfntFace){
		const maxp=face.table('maxp');
		this.twilight=empty(maxp.u16(16)+4);
		this.storage=Array(maxp.u16(18)).fill(0);
		this.maxStack=maxp.u16(24)+32;
	}
	private zone(n:number):Zone{return n===0?this.twilight:this.points;}
	private point(z:Zone,i:number,which:'cur'|'org'|'orus'='cur'):Vector{
		const p=z[which][i];if(!p)throw Error('TT point out of bounds '+i);return p;
	}
	private projection(a:Vector,b:Vector={x:0,y:0},dual=false):number{
		return dot14(a.x-b.x,a.y-b.y,dual?this.gs.dual:this.gs.proj);
	}
	private denom():number {
		const {free:f,proj:p}=this.gs;
		const d=f.x===16384?p.x:f.y===16384?p.y:((f.x*p.x+f.y*p.y)>>14);
		return Math.abs(d)<1024?16384:d;
	}
	private move(z:Zone,i:number,d:number,original=false){
		const p=this.point(z,i,original?'org':'cur'),f=this.gs.free,den=this.denom();
		if(f.x){
			if(original||!this.backward)p.x+=muldiv(d,f.x,den);
			if(!original)z.cur[i].tag|=8;
		}
		if(f.y){
			if(original||!this.backward||!(this.iupx&&this.iupy))p.y+=muldiv(d,f.y,den);
			if(!original)z.cur[i].tag|=16;
		}
	}
	private shift(z:Zone,i:number,dx:number,dy:number,touch=true){
		const p=z.cur[i];if(!p)return;
		if(this.gs.free.x){if(!this.backward)p.x+=dx;if(touch)p.tag|=8;}
		if(this.gs.free.y){if(!this.backward||!(this.iupx&&this.iupy))p.y+=dy;if(touch)p.tag|=16;}
	}
	private oldDist(z:Zone,i:number,r:Zone,j:number,scaled=true):number{
		if(z===this.twilight||r===this.twilight)return this.projection(this.point(z,i,'org'),this.point(r,j,'org'),true);
		const d=this.projection(this.point(z,i,'orus'),this.point(r,j,'orus'),true);
		return scaled?ftMulFix(d,this.scale):d;
	}
	private round(n:number):number{
		const a=Math.abs(n),s=n<0?-1:1;
		let v=a;
		switch(this.gs.round){
			case 0:v=(a&-64)+32;break;
			case 1:v=pixRound(a);break;
			case 2:v=(a+16)&-32;break;
			case 3:v=a&-64;break;
			case 4:v=(a+63)&-64;break;
			case 5:break;
			case 6:v=((a+this.threshold-this.phase)&-this.period)+this.phase;if(v<0)v=this.phase;break;
			case 7:v=Math.trunc((a+this.threshold-this.phase)/this.period)*this.period+this.phase;if(v<0)v=this.phase;break;
		}
		return s*v||0;
	}
	private superRound(n:number,diagonal:boolean){
		const grid=diagonal?0x2d41:0x4000;
		let p=(n&0xc0)===0?grid>>1:(n&0xc0)===0x80?grid*2:grid;
		this.phase=(p*((n>>4)&3)>>2)>>8;
		this.threshold=((n&15)?Math.trunc(((n&15)-4)*p/8):p-1)>>8;
		this.period=p>>8;this.gs.round=diagonal?7:6;
	}
	private pop(){if(!this.stack.length)throw Error('TT stack underflow');return this.stack.pop()!;}
	private push(...v:number[]){if(this.stack.length+v.length>this.maxStack)throw Error('TT stack overflow');this.stack.push(...v.map(x=>x|0));}
	private binary(fn:(a:number,b:number)=>number){const b=this.pop(),a=this.pop();this.push(fn(a,b));}
	private loop(fn:(i:number)=>void){for(let i=0;i<this.gs.loop;i++)fn(this.pop());this.gs.loop=1;}
	private codeLen(code:Uint8Array,i:number){
		const op=code[i];return op===0x40||op===0x41?2+code[i+1]*(1+(op&1)):op>=0xb0&&op<=0xbf?1+((op&7)+1)*(op>=0xb8?2:1):1;
	}
	private skip(code:Uint8Array,start:number,elseAllowed:boolean){
		let depth=1;
		for(let i=start;i<code.length;i+=this.codeLen(code,i)){
			const op=code[i];if(op===0x58)depth++;else if(op===0x59&&!--depth)return i+1;
			else if(op===0x1b&&elseAllowed&&depth===1)return i+1;
		}
		throw Error('Unterminated TT IF');
	}
	private iup(axis:'x'|'y'){
		if(this.backward&&this.iupx&&this.iupy)return;
		if(axis==='x')this.iupx=true;else this.iupy=true;
		const z=this.points,mask=axis==='x'?8:16;let start=0;
		const interpolate=(from:number,to:number,r1:number,r2:number)=>{
			if(z.orus[r1][axis]>z.orus[r2][axis])[r1,r2]=[r2,r1];
			const u1=z.orus[r1][axis],u2=z.orus[r2][axis],o1=z.org[r1][axis],o2=z.org[r2][axis];
			const c1=z.cur[r1][axis],c2=z.cur[r2][axis];
			const scale=u1===u2?0:ftDivFix(c2-c1,u2-u1);
			for(let i=from;i<=to;i++){
				const x=z.org[i][axis];
				z.cur[i][axis]=x<=o1?x+c1-o1:x>=o2?x+c2-o2:c1===c2||u1===u2?c1:c1+ftMulFix(z.orus[i][axis]-u1,scale);
			}
		};
		for(const end of z.contours){
			const touched:number[]=[];for(let i=start;i<=end;i++)if(z.cur[i].tag&mask)touched.push(i);
			if(touched.length===1){const t=touched[0],d=z.cur[t][axis]-z.org[t][axis];for(let i=start;i<=end;i++)if(i!==t)z.cur[i][axis]+=d;}
			else if(touched.length){
				for(let i=1;i<touched.length;i++)interpolate(touched[i-1]+1,touched[i]-1,touched[i-1],touched[i]);
				interpolate(touched.at(-1)!+1,end,touched.at(-1)!,touched[0]);
				interpolate(start,touched[0]-1,touched.at(-1)!,touched[0]);
			}
			start=end+1;
		}
	}
	private vectorLine(a:number,b:number,rotate:boolean,old:boolean,prior:Vector){
		const p=this.point(this.zone(this.gs.z1),a,old?'org':'cur'),q=this.point(this.zone(this.gs.z2),b,old?'org':'cur');
		const x=p.x-q.x,y=p.y-q.y;
		return !x&&!y?X:normalize(rotate?-y:x,rotate?x:y,prior);
	}
	private relative(op:number,indirect:boolean){
		const ci=indirect?this.pop():-1,i=this.pop(),g=this.gs,z=this.zone(g.z1),r=this.zone(g.z0),j=g.rp0;
		let d:number,od:number;
		if(indirect){
			d=ci===-1?0:this.cvt[ci]??0;
			if(Math.abs(d-g.width)<g.widthCut)d=d<0?-g.width:g.width;
			if(z===this.twilight){
				const p=this.point(r,j,'org');z.org[i]={x:p.x+dot14(d,0,{x:g.free.x,y:0}),y:p.y+dot14(d,0,{x:g.free.y,y:0})};
				Object.assign(z.cur[i],z.org[i]);
			}
			od=this.projection(this.point(z,i,'org'),this.point(r,j,'org'),true);
			if(g.auto&&((od^d)<0))d=-d;
			if(op&4){if(g.z0===g.z1&&Math.abs(d-od)>g.cut)d=od;d=this.round(d);}
		}else{
			od=this.oldDist(z,i,r,j);
			if(g.widthCut>0&&od<g.width+g.widthCut&&od>g.width-g.widthCut)od=od<0?-g.width:g.width;
			d=op&4?this.round(od):od;
		}
		if(op&8)d=od>=0?Math.max(d,g.min):Math.min(d,-g.min);
		this.move(z,i,d-this.projection(this.point(z,i),this.point(r,j)));
		g.rp1=j;g.rp2=i;if(op&16)g.rp0=i;
	}
	private execute(code:Uint8Array,start=0,end=code.length,depth=0){
		if(depth>32)throw Error('TT call depth');
		for(let ip=start;ip<end;){
			if(++this.steps>1000000)throw Error('TT instruction limit');
			const at=ip,op=code[ip++],g=this.gs;
			try{
			if(op===0x40||op===0x41||(op>=0xb0&&op<=0xbf)){
				const n=op<=0x41?code[ip++]:(op&7)+1,word=op===0x41||op>=0xb8;
				for(let i=0;i<n;i++){
					if(ip+(word?2:1)>code.length)throw Error('TT truncated PUSH');
					const v=word?(code[ip++]<<8)|code[ip++]:code[ip++];
					this.push(word?(v<<16)>>16:v);
				}
				continue;
			}
			if(op>=0xc0){this.relative(op,op>=0xe0);continue;}
			const z0=this.zone(g.z0),z1=this.zone(g.z1),z2=this.zone(g.z2);
			switch(op){
				case 0:case 1:case 2:case 3:case 4:case 5:{const v=op&1?X:Y;if(op<4)g.dual=g.proj=v;if(op<2||op>=4)g.free=v;break;}
				case 6:case 7:case 8:case 9:case 0x86:case 0x87:{
					const b=this.pop(),a=this.pop();const prior=op===8||op===9?g.free:g.proj;
					const v=this.vectorLine(a,b,!!(op&1),false,prior);
					if(op===8||op===9)g.free=v;else{g.proj=v;g.dual=op>=0x86?this.vectorLine(a,b,!!(op&1),true,g.dual):v;}break;
				}
				case 0x0a:case 0x0b:{const y=(this.pop()<<16)>>16,x=(this.pop()<<16)>>16;if(op===0x0a)g.dual=g.proj=normalize(x,y,g.proj);else g.free=normalize(x,y,g.free);break;}
				case 0x0c:this.push(g.proj.x,g.proj.y);break;
				case 0x0d:this.push(g.free.x,g.free.y);break;
				case 0x0e:g.free=g.proj;break;
				case 0x0f:{
					const b1=this.point(z0,this.pop()),b0=this.point(z0,this.pop()),a1=this.point(z1,this.pop()),a0=this.point(z1,this.pop()),p=z2.cur[this.pop()];
					const dbx=b1.x-b0.x,dby=b1.y-b0.y,dax=a1.x-a0.x,day=a1.y-a0.y,dx=b0.x-a0.x,dy=b0.y-a0.y;
					const det=muldiv(dax,-dby,64)+muldiv(day,dbx,64),dot=muldiv(dax,dbx,64)+muldiv(day,dby,64);
					if(19*Math.abs(det)>Math.abs(dot)){const v=muldiv(dx,-dby,64)+muldiv(dy,dbx,64);p.x=a0.x+muldiv(v,dax,det);p.y=a0.y+muldiv(v,day,det);}
					else{p.x=Math.trunc((a0.x+a1.x+b0.x+b1.x)/4);p.y=Math.trunc((a0.y+a1.y+b0.y+b1.y)/4);}
					p.tag|=24;break;
				}
				case 0x10:g.rp0=this.pop()&65535;break;
				case 0x11:g.rp1=this.pop()&65535;break;
				case 0x12:g.rp2=this.pop()&65535;break;
				case 0x13:case 0x14:case 0x15:case 0x16:{const n=this.pop();if(n===0||n===1){if(op===0x13||op===0x16)g.z0=n;if(op===0x14||op===0x16)g.z1=n;if(op===0x15||op===0x16)g.z2=n;}break;}
				case 0x17:g.loop=this.pop();if(g.loop<0||g.loop>65535)throw Error('TT loop');break;
				case 0x18:g.round=1;break;
				case 0x19:g.round=0;break;
				case 0x1a:g.min=this.pop();break;
				case 0x1b:ip=this.skip(code,ip,false);break;
				case 0x1c:ip=at+this.pop();break;
				case 0x1d:g.cut=this.pop();break;
				case 0x1e:g.widthCut=this.pop();break;
				case 0x1f:g.width=ftMulFix(this.pop(),this.scale);break;
				case 0x20:{const a=this.pop();this.push(a,a);break;}
				case 0x21:this.pop();break;
				case 0x22:this.stack=[];break;
				case 0x23:{const b=this.pop(),a=this.pop();this.push(b,a);break;}
				case 0x24:this.push(this.stack.length);break;
				case 0x25:{const n=this.pop();this.push(this.stack[this.stack.length-n]??0);break;}
				case 0x26:{const n=this.pop();if(n>0&&n<=this.stack.length)this.push(this.stack.splice(this.stack.length-n,1)[0]);break;}
				case 0x27:{const b=this.pop(),a=this.pop(),d=Math.trunc(this.projection(this.point(z0,b),this.point(z1,a))/2);this.move(z1,a,d);this.move(z0,b,-d);break;}
				case 0x29:{const i=this.pop();if(g.free.x)z0.cur[i].tag&=~8;if(g.free.y)z0.cur[i].tag&=~16;break;}
				case 0x2a:case 0x2b:{const fn=this.pop(),count=op===0x2a?this.pop():1,f=this.definitions.get(fn);if(!f)throw Error('TT unknown function '+fn);if(count>65535)throw Error('TT call count');for(let i=0;i<count;i++)this.execute(f.code,f.start,f.end,depth+1);break;}
				case 0x2c:case 0x89:{const fn=this.pop(),begin=ip;while(ip<code.length&&code[ip]!==0x2d)ip+=this.codeLen(code,ip);if(ip>=code.length)throw Error('TT unterminated FDEF');(op===0x2c?this.definitions:this.instructionDefs).set(fn,{code,start:begin,end:ip});ip++;break;}
				case 0x2d:return;
				case 0x2e:case 0x2f:{const i=this.pop(),d=this.projection(this.point(z0,i));this.move(z0,i,op&1?this.round(d)-d:0);g.rp0=g.rp1=i;break;}
				case 0x30:case 0x31:this.iup(op&1?'x':'y');break;
				case 0x32:case 0x33:case 0x34:case 0x35:case 0x36:case 0x37:{
					const r=op&1?z0:z1,j=op&1?g.rp1:g.rp2;
					const d=this.projection(this.point(r,j),this.point(r,j,'org')),den=this.denom();
					const dx=muldiv(d,g.free.x,den),dy=muldiv(d,g.free.y,den);
					if(op<0x34)this.loop(i=>this.shift(z2,i,dx,dy));
					else if(op<0x36){const c=this.pop(),lo=c?z2.contours[c-1]+1:0,hi=z2.contours[c];for(let i=lo;i<=hi;i++)if(z2!==r||i!==j)this.shift(z2,i,dx,dy);}
					else{const zone=this.zone(this.pop()),limit=zone===this.twilight?zone.cur.length:zone.cur.length-4;for(let i=0;i<limit;i++)if(zone!==r||i!==j)this.shift(zone,i,dx,dy,false);}
					break;
				}
				case 0x38:{const d=this.pop(),dx=dot14(d,0,{x:g.free.x,y:0}),dy=dot14(d,0,{x:g.free.y,y:0});this.loop(i=>{if(!this.backward)this.shift(z2,i,dx,dy);else if(!g.z0||!g.z1||!g.z2||(!(this.iupx&&this.iupy)&&((this.composite&&g.free.y)||(z2.cur[i].tag&16))))this.shift(z2,i,0,dy);});break;}
				case 0x39:{const tw=!g.z0||!g.z1||!g.z2,which=tw?'org':'orus',base=this.point(z0,g.rp1,which),cur=this.point(z0,g.rp1),old=this.projection(this.point(z1,g.rp2,which),base,true),range=this.projection(this.point(z1,g.rp2),cur);
					this.loop(i=>{const d=this.projection(this.point(z2,i,which),base,true),c=this.projection(this.point(z2,i),cur);this.move(z2,i,(old?muldiv(d,range,old):d)-c);});break;}
				case 0x3a:case 0x3b:{const d=this.pop(),i=this.pop();if(z1===this.twilight){z1.org[i]={...this.point(z0,g.rp0,'org')};this.move(z1,i,d,true);Object.assign(z1.cur[i],z1.org[i]);}this.move(z1,i,d-this.projection(this.point(z1,i),this.point(z0,g.rp0)));g.rp1=g.rp0;g.rp2=i;if(op&1)g.rp0=i;break;}
				case 0x3c:this.loop(i=>this.move(z1,i,-this.projection(this.point(z1,i),this.point(z0,g.rp0))));break;
				case 0x3d:g.round=2;break;
				case 0x3e:case 0x3f:{const c=this.pop(),i=this.pop();let d=this.cvt[c]??0;if(z0===this.twilight){z0.org[i]={x:dot14(d,0,{x:g.free.x,y:0}),y:dot14(d,0,{x:g.free.y,y:0})};Object.assign(z0.cur[i],z0.org[i]);}const old=this.projection(this.point(z0,i));if(op&1){if(Math.abs(d-old)>g.cut)d=old;d=this.round(d);}this.move(z0,i,d-old);g.rp0=g.rp1=i;break;}
				case 0x42:case 0x44:case 0x70:{const v=this.pop(),i=this.pop(),arr=op===0x42?this.storage:this.cvt;if(i>=0&&i<arr.length)arr[i]=op===0x70?ftMulFix(v,this.scale):v;break;}
				case 0x43:this.push(this.storage[this.pop()]??0);break;
				case 0x45:this.push(this.cvt[this.pop()]??0);break;
				case 0x46:case 0x47:this.push(this.projection(this.point(z2,this.pop(),op&1?'org':'cur'),{x:0,y:0},!!(op&1)));break;
				case 0x48:{const d=this.pop(),i=this.pop();this.move(z2,i,d-this.projection(this.point(z2,i)));if(z2===this.twilight)z2.org[i]={...z2.cur[i]};break;}
				case 0x49:case 0x4a:{const b=this.pop(),a=this.pop();this.push(op&1?this.projection(this.point(z0,a),this.point(z1,b)):this.oldDist(z0,a,z1,b));break;}
				case 0x4b:this.push(this.ppem);break;
				case 0x4c:this.push(this.pointSize);break;
				case 0x4d:g.auto=true;break;
				case 0x4e:g.auto=false;break;
				case 0x4f:this.pop();break;
				case 0x50:this.binary((a,b)=>Number(a<b));break;
				case 0x51:this.binary((a,b)=>Number(a<=b));break;
				case 0x52:this.binary((a,b)=>Number(a>b));break;
				case 0x53:this.binary((a,b)=>Number(a>=b));break;
				case 0x54:this.binary((a,b)=>Number(a===b));break;
				case 0x55:this.binary((a,b)=>Number(a!==b));break;
				case 0x56:case 0x57:this.push(Number(!!(this.round(this.pop())&64)===!(op&1)));break;
				case 0x58:if(!this.pop())ip=this.skip(code,ip,true);break;
				case 0x59:break;
				case 0x5a:this.binary((a,b)=>Number(!!a&&!!b));break;
				case 0x5b:this.binary((a,b)=>Number(!!a||!!b));break;
				case 0x5c:this.push(Number(!this.pop()));break;
				case 0x5d:case 0x71:case 0x72:case 0x73:case 0x74:case 0x75:{const count=this.pop();for(let j=0;j<count;j++){const i=this.pop(),b=this.pop(),offset=op===0x5d||op===0x73?0:op===0x71||op===0x74?16:32;if(this.ppem!==g.deltaBase+offset+((b&240)>>4))continue;let d=(b&15)-8;if(d>=0)d++;d*=1<<(6-g.deltaShift);if(op>=0x73){if(i>=0&&i<this.cvt.length)this.cvt[i]+=d;}else if(z0.cur[i]&&(!this.backward||(!(this.iupx&&this.iupy)&&((this.composite&&g.free.y)||(z0.cur[i].tag&16)))))this.move(z0,i,d);}break;}
				case 0x5e:g.deltaBase=this.pop();break;
				case 0x5f:g.deltaShift=this.pop();break;
				case 0x60:this.binary((a,b)=>a+b);break;
				case 0x61:this.binary((a,b)=>a-b);break;
				case 0x62:this.binary((a,b)=>muldiv(a,64,b,false));break;
				case 0x63:this.binary((a,b)=>muldiv(a,b,64));break;
				case 0x64:this.push(Math.abs(this.pop()));break;
				case 0x65:this.push(-this.pop());break;
				case 0x66:this.push(this.pop()&-64);break;
				case 0x67:this.push((this.pop()+63)&-64);break;
				case 0x68:case 0x69:case 0x6a:case 0x6b:this.push(this.round(this.pop()));break;
				case 0x6c:case 0x6d:case 0x6e:case 0x6f:break;
				case 0x76:case 0x77:this.superRound(this.pop(),!!(op&1));break;
				case 0x78:case 0x79:{const cond=this.pop(),off=this.pop();if(!!cond===(op===0x78))ip=at+off;break;}
				case 0x7a:g.round=5;break;
				case 0x7c:g.round=4;break;
				case 0x7d:g.round=3;break;
				case 0x7e:case 0x7f:this.pop();break;
				case 0x80:this.loop(i=>{if(!this.backward||!(this.iupx&&this.iupy))this.points.cur[i].tag^=1;});break;
				case 0x81:case 0x82:{const hi=this.pop(),lo=this.pop();if(!this.backward||!(this.iupx&&this.iupy))for(let i=lo;i<=hi;i++)this.points.cur[i].tag=op===0x81?this.points.cur[i].tag|1:this.points.cur[i].tag&~1;break;}
				case 0x85:{const a=this.pop(),t=a&255;if(t===255)g.scan=true;else if(!t)g.scan=false;else{if((a&256)&&this.ppem<=t)g.scan=true;if((a&2048)&&this.ppem>t)g.scan=false;}break;}
				case 0x88:{const a=this.pop();let v=a&1?40:0;if(this.subpixel){if(a&64)v|=1<<13;if(a&256&&this.verticalLCD)v|=1<<15;if(a&1024)v|=1<<17;if(a&2048)v|=1<<18;if(a&4096&&this.grayClearType)v|=1<<19;}this.push(v);break;}
				case 0x8a:{const c=this.pop(),b=this.pop(),a=this.pop();this.push(b,c,a);break;}
				case 0x8b:this.binary(Math.max);break;
				case 0x8c:this.binary(Math.min);break;
				case 0x8d:{const a=this.pop();if(a>=0)g.scanType=a&65535;break;}
				case 0x8e:{const selector=this.pop(),val=this.pop(),flag=1<<(selector-1);if(selector>=1&&selector<=3&&(val===0||val===flag)){if(this.initialRange===2)g.control=(g.control&~flag)|val;else if(this.initialRange===3&&selector===3&&this.subpixel)this.backward=val!==4;}break;}
				default:{const f=this.instructionDefs.get(op);if(!f)throw Error('Unported TT instruction');this.execute(f.code,f.start,f.end,depth+1);}
			}
			if(ip<start||ip>end)throw Error('TT jump out of code range');
			}catch(e){throw Error('TT opcode '+op.toString(16)+' at '+at+': '+String(e));}
		}
	}
	private run(code:Uint8Array,range:number){
		this.stack=[];this.steps=0;this.initialRange=range;this.iupx=this.iupy=false;this.execute(code);
	}
	// tt_size_run_fpgm and tt_size_run_prep (ttobjs.c).
	prepare(size26:number,mode:number){
		this.gs=defaults();this.scale=this.ppem=this.pointSize=0;this.subpixel=false;this.verticalLCD=false;this.grayClearType=false;this.backward=false;
		this.definitions.clear();this.instructionDefs.clear();
		this.cvt=[];this.storage.fill(0);
		this.run(this.face.tables.get('fpgm')?.bytes??new Uint8Array(),1);
		this.ppem=pixRound(size26)>>6;
		this.scale=ftDivFix(this.face.table('head').u16(16)&8?this.ppem*64:size26,this.face.unitsPerEm);
		this.pointSize=this.ppem*64;
		const cvt=this.face.tables.get('cvt ');
		this.cvt=cvt?Array.from({length:cvt.bytes.length/2},(_,i)=>ftMulFix(cvt.i16(i*2),this.scale)):[];
		this.gs=defaults();this.storage.fill(0);this.twilight=empty(this.twilight.cur.length);
		this.subpixel=mode!==2;this.verticalLCD=this.subpixel&&!!(mode&4);this.grayClearType=this.subpixel&&!(mode&3)&&!(mode&4);
		this.run(this.face.tables.get('prep')?.bytes??new Uint8Array(),2);
		Object.assign(this.gs,{dual:X,proj:X,free:X,rp0:0,rp1:0,rp2:0,z0:1,z1:1,z2:1,loop:1});
		this.backward=this.subpixel&&!(this.gs.control&4);
		this.preparedGS={...this.gs};this.preparedCVT=[...this.cvt];this.preparedStorage=[...this.storage];
	}
	beginGlyph(){
		this.gs={...this.preparedGS};this.cvt=[...this.preparedCVT];this.storage=[...this.preparedStorage];
		this.backward=this.subpixel&&!(this.gs.control&4);
	}
	// TT_Hint_Glyph: original scaled points precede rounding of phantoms.
	hint(points:FtPoint[],originals:Vector[],contours:number[],code:Uint8Array,composite=false){
		this.gs={...this.preparedGS,dual:X,proj:X,free:X,z0:1,z1:1,z2:1,loop:1,round:1};
		this.cvt=[...this.preparedCVT];this.storage=[...this.preparedStorage];
		const scale=this.scale,n=points.length;
		this.composite=composite;
		this.points={cur:points,org:points.map(p=>({...p})),orus:originals,contours};
		if(composite)this.scale=65536;
		for(let i=n-4;i<n;i++){const k=i<n-2?'x':'y';points[i][k]=pixRound(points[i][k]);}
		try{
			if(code.length){
				this.run(code,3);
				if(n>4)points[0].tag|=(this.gs.scanType<<5)|4;
			}
		}finally{this.scale=scale;}
	}
	outlineFlags():number{
		const g=this.gs;
		return (this.ppem<24?256:0)|(!g.scan?8:g.scanType===0?32:g.scanType===1?0:g.scanType===4?48:g.scanType===5?16:8);
	}
	prepState():number[]{
		const g=this.gs;
		return [this.scale,this.ppem,this.pointSize,this.definitions.size,g.min,g.round,Number(g.auto),g.cut,g.widthCut,g.width,g.deltaBase,g.deltaShift,g.control,(g.scan?256:0)|g.scanType,this.cvt.length,this.storage.length,...this.cvt,...this.storage];
	}
}
