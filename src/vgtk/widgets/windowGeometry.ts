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
// gtk_window_compute_hints: GTK 3.24's extra_width/height are zero;
// an explicit base already contains any application-derived CSD.
// Never add it twice. Keep the existing host client-coordinate ABI.
export function computeGtkWindowHints(hints:GtkWindowGeometryHints,requisition:{width:number;height:number}):GtkWindowGeometryHints{
	const validated=validateGeometryHints(hints);
	return {...validated,minWidth:Math.max(validated.minWidth,requisition.width),minHeight:Math.max(validated.minHeight,requisition.height)};
}
type GeometryRequest={hints:GtkWindowGeometryHints|undefined};
const requests=new WeakMap<HTMLElement,GeometryRequest>();
export function windowGeometryRequest(element:HTMLElement):GeometryRequest|undefined{return requests.get(element);}
export function setWindowGeometryHints(element:HTMLElement,hints?:GtkWindowGeometryHints):void{
	const request={hints:hints===undefined?undefined:validateGeometryHints(hints)};
	requests.set(element,request);
	element.dispatchEvent(new CustomEvent<GeometryRequest>('vgtk:geometry-hints-request',{bubbles:true,detail:request}));
}
