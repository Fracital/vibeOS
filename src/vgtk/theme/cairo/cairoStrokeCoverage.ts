// Cairo 1.18.7 cairo-spans-compositor.c, _cairo_spans_compositor_stroke.
import type {CairoFixedPath,CairoMatrix} from './cairoPathFixed';
import type {DashPattern} from './cairoStrokeDash';
import type {StrokeStyle} from './cairoStrokePolygon';
import {strokePolygon} from './cairoStrokePolygon';
import {strokeDashedPolygon} from './cairoStrokeDashedPolygon';
import {strokeBoxes} from './cairoStrokeBoxes';
import {rectangularScanConvert,type CoverageBounds} from './cairoRectangularScanConverter';
import {clipPolygonEdges} from './cairoPolygon';
import {torScanConvert} from './cairoTorScanConverter';
import {monoScanConvert} from './cairoMonoScanConverter';
import {tor22ScanConvert} from './cairoTor22ScanConverter';

// _cairo_spans_compositor_stroke, no extra clip beyond surface bounds.
export function strokeCoverage(path:CairoFixedPath,style:StrokeStyle,m:CairoMatrix,pattern:DashPattern,bounds:CoverageBounds,aa:number,tolerance=0.1):Uint8Array{
	if(style.width<=0)return new Uint8Array(bounds.width*bounds.height);
	const boxes=strokeBoxes(path,style,m,pattern,aa,bounds);
	if(boxes)return rectangularScanConvert(boxes,bounds);
	const edges=pattern.dashes.length?strokeDashedPolygon(path,style,m,pattern,tolerance):strokePolygon(path,style,m,tolerance);
	const clipped=clipPolygonEdges(edges,[{p1:{x:bounds.x*256,y:bounds.y*256},p2:{x:(bounds.x+bounds.width)*256,y:(bounds.y+bounds.height)*256}}]);
	const converter=aa===1?monoScanConvert:aa===4?tor22ScanConvert:torScanConvert;
	return converter(clipped,bounds,0);
}
