// GTK GdkGeometry client-coordinate size hints. Geometry is expressed in
// logical pixels; the WM owns frame extents and applies the constraints.
export interface GtkWindowGeometryHints {
	baseWidth:number;
	baseHeight:number;
	minWidth:number;
	minHeight:number;
	widthInc:number;
	heightInc:number;
}
export function validateGeometryHints(hints:GtkWindowGeometryHints):GtkWindowGeometryHints{
	const result={baseWidth:hints.baseWidth,baseHeight:hints.baseHeight,minWidth:hints.minWidth,minHeight:hints.minHeight,widthInc:hints.widthInc,heightInc:hints.heightInc};
	for(const [key,value] of Object.entries(result)){
		if(!Number.isSafeInteger(value)||value<(key.endsWith('Inc')?1:0))throw Error('Invalid GtkWindow geometry hint '+key);
	}
	return result;
}
type GeometryRequest={hints:GtkWindowGeometryHints|undefined};
const requests=new WeakMap<HTMLElement,GeometryRequest>();
export function windowGeometryRequest(element:HTMLElement):GeometryRequest|undefined{return requests.get(element);}
export function setWindowGeometryHints(element:HTMLElement,hints?:GtkWindowGeometryHints):void{
	const request={hints:hints===undefined?undefined:validateGeometryHints(hints)};
	requests.set(element,request);
	element.dispatchEvent(new CustomEvent<GeometryRequest>('vgtk:geometry-hints-request',{bubbles:true,detail:request}));
}
