// Cairo 1.18.7, cairo-path-fill.c and cairo-spans-compositor.c.
// Dispatch fixed paths to the scan converter selected by the image
// compositor. The box fast path differs from TOR's 15-row grid.
import type {CairoFixedPath} from './cairoPathFixed';
import {clipPolygonEdges} from './cairoPolygon';
import {rectangularScanConvert,tessellateRectilinear,pathFillBoxes,type CoverageBounds} from './cairoRectangularScanConverter';
import {tessellateRectangular} from './cairoRectangularTessellator';
import {torScanConvert} from './cairoTorScanConverter';
import {monoScanConvert} from './cairoMonoScanConverter';
import {tor22ScanConvert} from './cairoTor22ScanConverter';

// _cairo_spans_compositor_fill, clip_and_composite_boxes, composite_polygon.
// This is the no-extra-clip case, including surface bounds.
export function fillCoverage(path:CairoFixedPath,bounds:CoverageBounds,rule:0|1,aa:number,tolerance=0.1,maskless?:Uint8Array):Uint8Array{
	const edges=path.fillEdges(tolerance);
	if(!path.commands().some(op=>op.type===2)&&edges.every(e=>e.p1.x===e.p2.x)){
		const boxes=pathFillBoxes(path.commands(),bounds,aa);
		return rectangularScanConvert(boxes?tessellateRectangular(boxes,rule):tessellateRectilinear(edges,bounds,rule,aa),bounds);
	}
	const clipped=clipPolygonEdges(edges,[{p1:{x:bounds.x*256,y:bounds.y*256},p2:{x:(bounds.x+bounds.width)*256,y:(bounds.y+bounds.height)*256}}]);
	const converter=aa===1?monoScanConvert:aa===4?tor22ScanConvert:torScanConvert;
	return converter(clipped,bounds,rule,maskless);
}
