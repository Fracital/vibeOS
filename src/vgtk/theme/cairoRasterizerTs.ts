// TypeScript Cairo image surface adapter. The guest C adapter remains
// the oracle until the complete context/clip gate passes.
import type {TextRasterizerModule} from './textRasterizer';
import type {CairoSurface} from './cairoRasterizer';
import {CairoFixedPath,backendPoint,identityMatrix,multiplyMatrix,type CairoMatrix} from './cairo/cairoPathFixed';
import {appendArc} from './cairo/cairoArc';
import {fillCoverage} from './cairo/cairoFillCoverage';
import {strokeCoverage} from './cairo/cairoStrokeCoverage';
import {normalizeDash,type DashPattern} from './cairo/cairoStrokeDash';
import type {StrokeStyle} from './cairo/cairoStrokePolygon';
import {rectangularScanConvert,type CoverageBounds} from './cairo/cairoRectangularScanConverter';
import {alignedBoxes,boundsBox,boxExtents,boxEdges,containsBox,intersectBoxes,rectilinearPathBoxes} from './cairo/cairoClipBoxes';
import {clipPolygonEdges,type FixedBox} from './cairo/cairoPolygon';
import {clipPolygon,pathClipBounds,polygonBox,type ClipPath} from './cairo/cairoClipPolygon';
import {rasterizeTrapezoids} from './cairo/pixmanTrapezoid';
import {lerpArgb32} from './cairo/cairoImageComposite';
import {mulUn8} from './cairo/pixmanCombine32';
import {intersectPolygons,tessellateTrapezoids} from './cairo/cairoPolygonIntersect';
import {torScanConvert} from './cairo/cairoTorScanConverter';
import {tor22ScanConvert} from './cairo/cairoTor22ScanConverter';
import {monoScanConvert} from './cairo/cairoMonoScanConverter';
import {strokeBoxes} from './cairo/cairoStrokeBoxes';
import {strokePolygon} from './cairo/cairoStrokePolygon';
import {strokeDashedPolygon} from './cairo/cairoStrokeDashedPolygon';
import {imagePattern,inverseMatrix,type ImagePixels} from './cairo/cairoImagePattern';
import {boundedByMask,compositeImage,solidSource,solidWithPaintAlpha,type SolidRgba} from './cairo/cairoImageComposite';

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
	ctm:CairoMatrix;source:Source;clip:readonly FixedBox[];clipPaths:readonly ClipPath[];style:StrokeStyle;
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
		this.state={ctm:identityMatrix(),source:{rgba:[0,0,0,1]},clip:[boundsBox({x:0,y:0,width:pixelWidth,height:pixelHeight})],
			clipPaths:[],style:{width:2,cap:0,join:0,miterLimit:10},dash:{dashes:[],offset:0},aa:0,rule:0,op:2};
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
	// _cairo_clip_intersect_path and the rectilinear box intersection.
	clip():void{
		this.check();
		const b=boxExtents(this.state.clip),boxes=rectilinearPathBoxes(this.path,b,this.state.rule,this.state.aa);
		if(boxes)this.state.clip=intersectBoxes(this.state.clip,boxes);
		else{
			this.state.clip=intersectBoxes(this.state.clip,pathClipBounds(this.path));
			this.state.clipPaths=[{edges:this.path.fillEdges(),rule:this.state.rule,aa:this.state.aa},...this.state.clipPaths];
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
	setSourceSurface(source:CairoSurface,x=0,y=0):void{
		this.check(x,y);
		if(!(source instanceof TsCairoImageSurface))throw Error('Cairo source belongs to a different backend');
		source.check();
		if(source.owner!==this.owner)throw Error('Cairo source belongs to a different module');
		const m=multiplyMatrix(multiplyMatrix(inverseMatrix(multiplyMatrix(this.state.ctm,this.device)),translation(-x,-y)),source.device);
		this.state.source={image:source.image,matrix:m};
	}
	private draw(kind:'paint'|'fill'|'stroke',alpha=1):void{
		this.check();
		const {clip,clipPaths,style,ctm,dash,aa,op,rule,source}=this.state;
		const b=boxExtents(clip);
		if(!b.width||!b.height||op===6)return;
		const maskless=op===13?new Uint8Array(b.width*b.height):undefined;
		let coverage:Uint8Array|undefined;
		let effectiveOp=op;
		let unboundedClip:Uint8Array|undefined;
		const aligned=alignedBoxes(clip),whole=clip.length===1&&aligned&&!clipPaths.length;
		const matrix=multiplyMatrix(ctm,this.device);
		const trapMask=(edges:readonly import('./cairo/cairoPolygon').FixedEdge[],fillRule:0|1,antialias:number)=>{
				const traps=tessellateTrapezoids(clipPolygonEdges(edges,[]),fillRule);
				return rasterizeTrapezoids(tessellateTrapezoids(traps.flatMap(t=>[t.left,t.right]),0),b,antialias===1);
			};
			const mixed=clipPaths.some(p=>p.aa!==clipPaths[0].aa);
		const boxShape=kind==='paint'?clip:kind==='fill'?rectilinearPathBoxes(this.path,b,rule,aa):strokeBoxes(this.path,style,matrix,dash,aa,b);
		const fallback=clipPaths.length&&(mixed||!boxShape&&clipPaths[0].aa!==aa);
		let shapeMaskFallback=false;
		if(fallback){
			const clipBoxes=kind==='paint'?[boundsBox(b)]:clip;
			const rounded=clipBoxes.map(box=>boundsBox(boxExtents([box])));
			const shapeRegion=boundedByMask(op)?rounded:clip;
			const clipMasks=(paths:readonly ClipPath[],boxes:readonly FixedBox[],initial?:Uint8Array)=>{
				const cm=initial??rectangularScanConvert(boxes,b);
				for(const p of paths){
					const scan=p.aa===1?monoScanConvert:p.aa===4?tor22ScanConvert:torScanConvert;
					const mask=scan(clipPolygonEdges(p.edges,[boundsBox(b)]),b,p.rule);
					for(let i=0;i<cm.length;i++)cm[i]=mulUn8(cm[i],mask[i]);
				}
				return cm;
			};
			const boxes=boxShape?intersectBoxes(boxShape,shapeRegion):undefined;
			if(boundedByMask(op)&&op!==1&&boxes&&alignedBoxes(boxes)&&alignedBoxes(boxShape!)){
				// spans compositor get_clip_surface processes newest AA
				// group followed by the complementary DEFAULT/NONE group.
				const aa0=clipPaths[0].aa,aa1=aa0===0?1:0;
				const cp=clipPolygon(clipPaths.filter(p=>p.aa===aa0),clipBoxes);
				const scan=aa0===1?monoScanConvert:aa0===4?tor22ScanConvert:torScanConvert;
				const cm=scan(cp.edges,b,cp.rule);
				const other=clipPaths.filter(p=>p.aa===aa1);
				if(other.length){
					const p=clipPolygon(other,[boundsBox(b)]);
					const m=(aa1===1?monoScanConvert:torScanConvert)(p.edges,b,p.rule);
					for(let i=0;i<cm.length;i++)cm[i]=mulUn8(cm[i],m[i]);
				}
				coverage=rectangularScanConvert(boxes,b);
				for(let i=0;i<cm.length;i++)coverage[i]=mulUn8(coverage[i],cm[i]);
				shapeMaskFallback=true;
			}else{
				if(boxShape){
					const raw=kind==='paint'?clip:kind==='fill'?rectilinearPathBoxes(this.path,b,rule,aa)!:strokeBoxes(this.path,style,matrix,dash,aa,b)!;
					const rb=intersectBoxes(raw,shapeRegion);
					coverage=boundedByMask(op)?rectangularScanConvert(rb,b):
						alignedBoxes(rb)?rectangularScanConvert(rb,b):trapMask(boxEdges(rb),0,0);
				}else{
					const edges=kind==='fill'?this.path.fillEdges():dash.dashes.length?
						strokeDashedPolygon(this.path,style,matrix,dash):strokePolygon(this.path,style,matrix);
					const scan=aa===1?monoScanConvert:aa===4?tor22ScanConvert:torScanConvert;
					const fr=kind==='fill'?rule:0;
					const clipped=shapeRegion.length===1?clipPolygonEdges(edges,shapeRegion):
						intersectPolygons(clipPolygonEdges(edges,[boundsBox(b)]),boxEdges(shapeRegion),fr,0);
					coverage=boundedByMask(op)?scan(clipped,b,shapeRegion.length===1?fr:0):trapMask(clipPolygonEdges(edges,shapeRegion),fr,aa);
				}
				if(boundedByMask(op)){
					const cm=rectangularScanConvert(clipBoxes,b);
					for(let i=0;i<cm.length;i++)coverage[i]=mulUn8(coverage[i],cm[i]);
					coverage=clipMasks(clipPaths,clipBoxes,coverage);
					shapeMaskFallback=true;
				}else if(mixed)unboundedClip=clipMasks(clipPaths,clipBoxes);
				else{
					const cp=clipPolygon(clipPaths,clipBoxes);unboundedClip=trapMask(cp.edges,cp.rule,cp.aa);
				}
			}
		}else if(!whole&&!boundedByMask(op)){
			const region=aligned&&!clipPaths.length;
			const cp=clipPaths.length?clipPolygon(clipPaths,kind==='paint'?[boundsBox(b)]:clip):{edges:boxEdges(clip),rule:0 as const,aa:0};
			unboundedClip=region?rectangularScanConvert(clip,b):trapMask(cp.edges,cp.rule,cp.aa);
			const boxes=kind==='paint'?clip:kind==='fill'?rectilinearPathBoxes(this.path,b,rule,aa):strokeBoxes(this.path,style,matrix,dash,aa,b);
			if(boxes){
				const clipped=intersectBoxes(boxes,clip);
				const ext=boxExtents(clipped),pixelAligned=alignedBoxes(clipped);
				coverage=pixelAligned?rectangularScanConvert(clipped,b):
					rasterizeTrapezoids(tessellateTrapezoids(clipPolygonEdges(boxEdges(clipped),[]),0),b,false);
				// fixup_unbounded_boxes returns early if the bounded and
				// unbounded dimensions match, leaving holes unchanged.
				if(kind==='paint'&&!clipPaths.length&&!region){
					coverage=rectangularScanConvert(clip,b);
					unboundedClip=undefined;
				}else if(region&&pixelAligned&&ext.width===b.width&&ext.height===b.height)unboundedClip=coverage;
			}
			else{
				const edges=kind==='fill'?this.path.fillEdges():dash.dashes.length?
					strokeDashedPolygon(this.path,style,matrix,dash):strokePolygon(this.path,style,matrix);
				const fillRule=kind==='fill'?rule:0;
				const traps=tessellateTrapezoids(clipPolygonEdges(edges,clip),fillRule);
				coverage=rasterizeTrapezoids(tessellateTrapezoids(traps.flatMap(t=>[t.left,t.right]),0),b,aa===1);
			}
		}else if(clipPaths.length){
			if(!boundedByMask(op))throw Error('Cairo TypeScript complex clip with unbounded operator is not yet supported');
			const boxes=kind==='paint'?clip:kind==='fill'?rectilinearPathBoxes(this.path,b,rule,aa):strokeBoxes(this.path,style,matrix,dash,aa,b);
			if(boxes){
				const result=clipPolygon(clipPaths,kind==='paint'?boxes:intersectBoxes(boxes,clip));
				const scan=result.aa===1?monoScanConvert:result.aa===4?tor22ScanConvert:torScanConvert;
				coverage=scan(result.edges,b,result.rule,maskless);
			}else{
				const edges=kind==='fill'?this.path.fillEdges():dash.dashes.length?
					strokeDashedPolygon(this.path,style,matrix,dash):strokePolygon(this.path,style,matrix);
				const fillRule=kind==='fill'?rule:0;
				const clipped=clip.length===1?clipPolygonEdges(edges,clip):
					intersectPolygons(clipPolygonEdges(edges,[boundsBox(b)]),boxEdges(clip),fillRule,0);
				// _cairo_clip_copy_path drops boxes already applied to the shape.
				const result=clipPolygon(clipPaths,polygonBox(clipped));
				if(result.aa!==aa)throw Error('Cairo TypeScript mixed-antialias drawing with path clip is not yet supported');
				const combined=intersectPolygons(clipped,result.edges,clip.length===1?fillRule:0,result.rule);
				const scan=aa===1?monoScanConvert:aa===4?tor22ScanConvert:torScanConvert;
				coverage=scan(combined,b,0,maskless);
			}
		}else if(whole){
			if(kind==='stroke'&&op===0&&'rgba' in source){
				const boxes=strokeBoxes(this.path,style,matrix,dash,aa,b);
				// cairo-image-compositor.c fill_boxes retains the stroke source for CLEAR.
				if(boxes&&alignedBoxes(boxes))effectiveOp=1;
			}
			coverage=kind==='fill'?fillCoverage(this.path,b,rule,aa,0.1,maskless):
				kind==='stroke'?strokeCoverage(this.path,style,matrix,dash,b,aa):undefined;
		}else{
			if(!boundedByMask(op))throw Error('Cairo TypeScript complex clip with unbounded operator is not yet supported');
			const boxes=kind==='paint'?clip:kind==='fill'?rectilinearPathBoxes(this.path,b,rule,aa):strokeBoxes(this.path,style,matrix,dash,aa,b);
			if(boxes){
				const result=kind==='paint'?boxes:intersectBoxes(boxes,clip);
				const ext=boxExtents(result);
				// clip_and_composite_boxes uses rectangular spans if an
				// integral rectangle encloses the entire result. Otherwise
				// it falls through to the default TOR polygon compositor.
				if(kind==='stroke'&&op===0&&'rgba' in source&&alignedBoxes(result))effectiveOp=1;
				coverage=kind==='paint'||alignedBoxes(result)||containsBox(clip,boundsBox(ext))?
					rectangularScanConvert(result,b):torScanConvert(clipPolygonEdges(boxEdges(result),[]),b,0,maskless);
			}else{
				const edges=kind==='fill'?this.path.fillEdges():dash.dashes.length?
					strokeDashedPolygon(this.path,style,matrix,dash):strokePolygon(this.path,style,matrix);
				const scan=aa===1?monoScanConvert:aa===4?tor22ScanConvert:torScanConvert;
				const fillRule=kind==='fill'?rule:0;
				const clipped=clip.length===1?clipPolygonEdges(edges,clip):
					intersectPolygons(clipPolygonEdges(edges,[boundsBox(b)]),boxEdges(clip),fillRule,0);
				coverage=scan(clipped,b,clip.length===1?fillRule:0,maskless);
			}
		}
		const pixels=this.image.pixels;
		const full=b.x===0&&b.y===0&&b.width===this.pixelWidth&&b.height===this.pixelHeight;
		const inPlace=full;
		const target=inPlace?pixels:new Uint32Array(b.width*b.height);
		if(!inPlace)for(let y=0;y<b.height;y++)target.set(pixels.subarray((b.y+y)*this.pixelWidth+b.x,(b.y+y)*this.pixelWidth+b.x+b.width),y*b.width);
		const src='rgba' in source?solidSource(source.rgba):imagePattern(
			source.image===this.image?{...source.image,pixels:source.image.pixels.slice()}:source.image,source.matrix,b,op);
		const reduced=solidWithPaintAlpha(src,op,alpha);
		const before=unboundedClip?target.slice():undefined;
		if(shapeMaskFallback&&(effectiveOp===1||effectiveOp===0)&&coverage&&reduced.alpha===1){
			for(let i=0;i<target.length;i++)target[i]=lerpArgb32(target[i],effectiveOp===0?0:reduced.source.word(i),coverage[i]);
		}else compositeImage(target,reduced.source,effectiveOp,coverage,this.clear,reduced.alpha,b.width,aa===1,maskless);
		if(before&&unboundedClip)for(let i=0;i<target.length;i++)target[i]=lerpArgb32(before[i],target[i],unboundedClip[i]);
		if(!inPlace)for(let y=0;y<b.height;y++)pixels.set(target.subarray(y*b.width,(y+1)*b.width),(b.y+y)*this.pixelWidth+b.x);
		this.clear=full&&whole&&kind==='paint'&&alpha===1&&(op===0||op===1&&'rgba' in source&&source.rgba[3]===0);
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
