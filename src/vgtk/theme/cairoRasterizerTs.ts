// TypeScript Cairo image surface adapter. The guest C adapter remains
// the oracle until the complete context/clip gate passes.
import type {TextRasterizerModule} from './textRasterizer';
import {CairoFixedPath,backendPoint,identityMatrix,multiplyMatrix,type CairoMatrix} from './cairo/cairoPathFixed';
import {appendArc} from './cairo/cairoArc';
import {fillCoverage} from './cairo/cairoFillCoverage';
import {strokeCoverage} from './cairo/cairoStrokeCoverage';
import {normalizeDash,type DashPattern} from './cairo/cairoStrokeDash';
import type {StrokeStyle} from './cairo/cairoStrokePolygon';
import {pathFillBoxes,type CoverageBounds} from './cairo/cairoRectangularScanConverter';
import {imagePattern,inverseMatrix,type ImagePixels} from './cairo/cairoImagePattern';
import {compositeImage,solidSource,solidWithPaintAlpha,type SolidRgba} from './cairo/cairoImageComposite';

const maxPixels=16777216;
const finite=(values:readonly number[])=>{
	if(!values.every(Number.isFinite))throw RangeError('Invalid Cairo coordinate');
};
const enumValue=(value:number,min:number,max:number)=>{
	if(!Number.isInteger(value)||value<min||value>max)throw RangeError('Invalid Cairo enum');
};
const unit=(value:number)=>{
	if(!Number.isFinite(value)||value<0||value>1)throw RangeError('Invalid Cairo color or alpha');
};
type Source={rgba:SolidRgba}|{image:ImagePixels;matrix:CairoMatrix};
interface State{
	ctm:CairoMatrix;source:Source;clip:CoverageBounds;style:StrokeStyle;
	dash:DashPattern;aa:number;rule:0|1;op:number;
}
const translation=(x0:number,y0:number):CairoMatrix=>({...identityMatrix(),x0,y0});
const scaling=(xx:number,yy:number):CairoMatrix=>({...identityMatrix(),xx,yy});

export class TsCairoRasterizer{
	private readonly surfaces=new Set<TsCairoImageSurface>();
	private disposed=false;
	constructor(private readonly module?:TextRasterizerModule){}
	createSurface(width:number,height:number,deviceScale=1):TsCairoImageSurface{
		if(this.disposed)throw Error('Disposed Cairo rasterizer');
		finite([width,height,deviceScale]);
		const w=Math.round(width*deviceScale),h=Math.round(height*deviceScale);
		if(width<=0||height<=0||deviceScale<=0||!Number.isSafeInteger(w*h)||w<=0||h<=0||w*h>maxPixels)
			throw RangeError('Invalid Cairo image dimensions');
		const surface=new TsCairoImageSurface(this.module??this,width,height,deviceScale,w,h,()=>this.surfaces.delete(surface));
		this.surfaces.add(surface);return surface;
	}
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;
		for(const surface of this.surfaces)surface.dispose();
	}
}

export class TsCairoImageSurface{
	private readonly image:ImagePixels;
	private readonly device:CairoMatrix;
	private readonly path=new CairoFixedPath();
	private readonly stack:State[]=[];
	private state:State;
	private disposed=false;
	private clear=true;
	constructor(private readonly owner:unknown,readonly width:number,readonly height:number,readonly deviceScale:number,
		readonly pixelWidth:number,readonly pixelHeight:number,private readonly onDispose:()=>void){
		this.image={width:pixelWidth,height:pixelHeight,pixels:new Uint32Array(pixelWidth*pixelHeight)};
		this.device=scaling(deviceScale,deviceScale);
		this.state={ctm:identityMatrix(),source:{rgba:[0,0,0,1]},clip:{x:0,y:0,width:pixelWidth,height:pixelHeight},
			style:{width:2,cap:0,join:0,miterLimit:10},dash:{dashes:[],offset:0},aa:0,rule:0,op:2};
	}
	private check(...args:number[]):void{
		if(this.disposed)throw Error('Disposed Cairo image');finite(args);
	}
	private point(x:number,y:number){return backendPoint(this.state.ctm,this.device,x,y,this.state.style.width);}
	moveTo(x:number,y:number):void{this.check(x,y);this.path.moveTo(this.point(x,y));}
	lineTo(x:number,y:number):void{this.check(x,y);this.path.lineTo(this.point(x,y));}
	curveTo(x1:number,y1:number,x2:number,y2:number,x3:number,y3:number):void{
		this.check(x1,y1,x2,y2,x3,y3);this.path.curveTo(this.point(x1,y1),this.point(x2,y2),this.point(x3,y3));
	}
	rectangle(x:number,y:number,width:number,height:number):void{
		this.check(x,y,width,height);this.moveTo(x,y);this.lineTo(x+width,y);this.lineTo(x+width,y+height);this.lineTo(x,y+height);this.closePath();
	}
	arc(x:number,y:number,radius:number,a:number,b:number):void{
		this.check(x,y,radius,a,b);
		if(radius<0)throw RangeError('Invalid Cairo arc radius');
		appendArc(this,this.state.ctm,0.1,x,y,radius,a,b);
	}
	newPath():void{this.check();this.path.clear();}
	closePath():void{this.check();this.path.closePath();}
	translate(x:number,y:number):void{this.check(x,y);this.state.ctm=multiplyMatrix(translation(x,y),this.state.ctm);}
	scale(x:number,y:number):void{
		this.check(x,y);if(!x||!y)throw RangeError('Invalid Cairo scale');
		this.state.ctm=multiplyMatrix(scaling(x,y),this.state.ctm);
	}
	save():void{this.check();this.stack.push({...this.state});}
	restore():void{
		this.check();const state=this.stack.pop();if(!state)throw Error('Cairo restore failed');this.state=state;
	}
	// _cairo_clip_intersect_path, initial integral-box path. Reject
	// other clips until their polygon/clip-mask oracle is implemented.
	clip():void{
		this.check();const b=this.state.clip,boxes=pathFillBoxes(this.path.commands(),b,this.state.aa);
		if(!boxes||boxes.length>1||boxes.some(v=>[v.p1.x,v.p1.y,v.p2.x,v.p2.y].some(n=>n%256)))
			throw Error('Cairo TypeScript clip requires an integral rectangle');
		if(!boxes.length)this.state.clip={x:b.x,y:b.y,width:0,height:0};
		else{
			const {p1,p2}=boxes[0];
			const x=Math.max(b.x,Math.min(p1.x,p2.x)/256),y=Math.max(b.y,Math.min(p1.y,p2.y)/256);
			this.state.clip={x,y,width:Math.max(0,Math.min(b.x+b.width,Math.max(p1.x,p2.x)/256)-x),
				height:Math.max(0,Math.min(b.y+b.height,Math.max(p1.y,p2.y)/256)-y)};
		}
		this.path.clear();
	}
	setSourceRgb(r:number,g:number,b:number):void{this.setSourceRgba(r,g,b,1);}
	setSourceRgba(r:number,g:number,b:number,a:number):void{this.check();[r,g,b,a].forEach(unit);this.state.source={rgba:[r,g,b,a]};}
	setLineWidth(width:number):void{
		this.check(width);if(width<0)throw RangeError('Invalid Cairo line width');
		this.state.style={...this.state.style,width};
	}
	setMiterLimit(miterLimit:number):void{
		this.check(miterLimit);if(miterLimit<0)throw RangeError('Invalid Cairo miter limit');
		this.state.style={...this.state.style,miterLimit};
	}
	setLineCap(cap:number):void{this.check();enumValue(cap,0,2);this.state.style={...this.state.style,cap:cap as 0|1|2};}
	setLineJoin(join:number):void{this.check();enumValue(join,0,2);this.state.style={...this.state.style,join:join as 0|1|2};}
	setAntialias(aa:number):void{this.check();enumValue(aa,0,6);this.state.aa=aa;}
	setOperator(op:number):void{this.check();enumValue(op,0,28);this.state.op=op;}
	setFillRule(rule:number):void{this.check();enumValue(rule,0,1);this.state.rule=rule as 0|1;}
	setDash(dashes:readonly number[],offset=0):void{
		this.check(...dashes,offset);
		if(dashes.some(v=>v<0)||dashes.length&&!dashes.some(v=>v>0)||dashes.length>65536)throw RangeError('Invalid Cairo dash pattern');
		this.state.dash=normalizeDash(dashes,offset);
	}
	setSourceSurface(source:TsCairoImageSurface,x=0,y=0):void{
		this.check(x,y);source.check();
		if(source.owner!==this.owner)throw Error('Cairo source belongs to a different module');
		const m=multiplyMatrix(multiplyMatrix(inverseMatrix(multiplyMatrix(this.state.ctm,this.device)),translation(-x,-y)),source.device);
		this.state.source={image:source.image,matrix:m};
	}
	private draw(kind:'paint'|'fill'|'stroke',alpha=1):void{
		this.check();
		const {clip:b,style,ctm,dash,aa,op,rule,source}=this.state;
		if(!b.width||!b.height||op===6)return;
		const maskless=op===13?new Uint8Array(b.width*b.height):undefined;
		const coverage=kind==='fill'?fillCoverage(this.path,b,rule,aa,0.1,maskless):
			kind==='stroke'?strokeCoverage(this.path,style,multiplyMatrix(ctm,this.device),dash,b,aa):undefined;
		const pixels=this.image.pixels;
		const full=b.x===0&&b.y===0&&b.width===this.pixelWidth&&b.height===this.pixelHeight;
		const target=full?pixels:new Uint32Array(b.width*b.height);
		if(!full)for(let y=0;y<b.height;y++)target.set(pixels.subarray((b.y+y)*this.pixelWidth+b.x,(b.y+y)*this.pixelWidth+b.x+b.width),y*b.width);
		const src='rgba' in source?solidSource(source.rgba):imagePattern(
			source.image===this.image?{...source.image,pixels:source.image.pixels.slice()}:source.image,source.matrix,b,op);
		const reduced=solidWithPaintAlpha(src,op,alpha);
		compositeImage(target,reduced.source,op,coverage,this.clear,reduced.alpha,b.width,aa===1,maskless);
		if(!full)for(let y=0;y<b.height;y++)pixels.set(target.subarray(y*b.width,(y+1)*b.width),(b.y+y)*this.pixelWidth+b.x);
		this.clear=full&&kind==='paint'&&alpha===1&&(op===0||op===1&&'rgba' in source&&source.rgba[3]===0);
	}
	fill():void{this.fillPreserve();this.path.clear();}
	fillPreserve():void{this.draw('fill');}
	stroke():void{this.strokePreserve();this.path.clear();}
	strokePreserve():void{this.draw('stroke');}
	paint():void{this.draw('paint');}
	paintWithAlpha(alpha:number):void{unit(alpha);this.draw('paint',alpha);}
	readPixels():Uint8Array{
		this.check();const bytes=new Uint8Array(this.image.pixels.length*4),view=new DataView(bytes.buffer);
		for(let i=0;i<this.image.pixels.length;i++)view.setUint32(i*4,this.image.pixels[i],true);
		return bytes;
	}
	readRgba():Uint8ClampedArray<ArrayBuffer>{
		this.check();const rgba=new Uint8ClampedArray(this.image.pixels.length*4);
		for(let i=0;i<this.image.pixels.length;i++){
			const p=this.image.pixels[i],a=p>>>24,f=a?255/a:0;
			rgba[i*4]=Math.round(((p>>>16)&255)*f);rgba[i*4+1]=Math.round(((p>>>8)&255)*f);rgba[i*4+2]=Math.round((p&255)*f);rgba[i*4+3]=a;
		}
		return rgba;
	}
	dispose():void{
		if(this.disposed)return;
		this.disposed=true;this.stack.length=0;this.path.clear();this.onDispose();
	}
}
