// GTK 3.24 gtkwindow.c:get_shadow_width, gtk_window_get_preferred_*,
// gtk_window_update_csd_size, gtk_window_compute_configure_request_size.
// The native WM owns the actual frame. This is the provisional GTK
// geometry seen by a client between realization and its first map.
export interface WindowSize {width:number;height:number}
export interface WindowRequisition {minimum:WindowSize;natural:WindowSize}
export interface WindowEdges {top:number;right:number;bottom:number;left:number}
export interface WindowDecoration {shadow:WindowEdges;title:WindowRequisition}
export interface ProvisionalWindowGeometry {
 contentRequisition:WindowSize;
 contentAllocation:WindowSize;
 windowAllocation:WindowSize;
 csd:WindowSize;
 windowRequisition:WindowRequisition;
}
export const zeroWindowSize=():WindowSize=>({width:0,height:0});
const sides=['top','right','bottom','left'] as const;
const zeroEdges=():WindowEdges=>({top:0,right:0,bottom:0,left:0});
export const noWindowDecoration=():WindowDecoration=>({shadow:zeroEdges(),title:{minimum:zeroWindowSize(),natural:zeroWindowSize()}});
const px=(value:string)=>parseFloat(value)||0;

// gtkcairoblur.c:_gtk_cairo_blur_compute_pixels. CSS blur is the
// radius accepted by GTK's triple-box filter, not a browser shadow
// bounding box. Transparent shadows still contribute extents.
export function gtkShadowClipRadius(radius:number):number{
 return Math.floor(radius*(3*Math.sqrt(2*Math.PI)/4)*1.5+0.5);
}
export interface DecorationShadow {x:number;y:number;radius:number;spread:number;inset?:boolean}
export function decorationShadowExtents(shadows:readonly DecorationShadow[]):WindowEdges{
 const result=zeroEdges();
 for(const shadow of shadows){
  if(shadow.inset)continue;
  const r=gtkShadowClipRadius(shadow.radius)+shadow.spread;
  const extent={top:r-shadow.y,right:r+shadow.x,bottom:r+shadow.y,left:r-shadow.x};
  for(const side of sides)result[side]=Math.max(result[side],Math.ceil(extent[side]));
 }
 return result;
}
// GTK get_shadow_width: border + padding + max(shadow, resize margin).
export function windowShadowWidth(border:WindowEdges,padding:WindowEdges,margin:WindowEdges,shadows:readonly DecorationShadow[],popup=false):WindowEdges{
 const extent=decorationShadowExtents(shadows);
 for(const side of sides)extent[side]+=border[side]+padding[side]+(popup?0:Math.max(0,margin[side]-extent[side]));
 return extent;
}
export function parseComputedShadows(value:string):DecorationShadow[]{
 if(value==='none'||!value.trim())return [];
 let depth=0,start=0;const layers:string[]=[];
 for(let i=0;i<value.length;i++){const c=value[i];if(c==='(')depth++;else if(c===')')depth--;else if(c===','&&!depth){layers.push(value.slice(start,i));start=i+1;}}
 layers.push(value.slice(start));
 return layers.map(layer=>{
  // Computed CSS places color before or after the lengths; strip
  // parenthesized color functions, which can themselves contain commas.
  const lengths=layer.replace(/[\w-]+\([^)]*\)/g,'').match(/[-+]?(?:\d+(?:\.\d*)?|\.\d+)px\b/g)?.map(px)??[];
  if(lengths.length<2||lengths.length>4)throw Error('Unsupported computed GTK decoration shadow '+layer);
  const [x,y,radius=0,spread=0]=lengths;
  return {x,y,radius,spread,inset:/\binset\b/.test(layer)};
 });
}
function cssEdges(style:CSSStyleDeclaration,kind:'border'|'padding'|'margin'):WindowEdges{
 const result=zeroEdges();
 for(const side of sides)result[side]=Math.round(px(style.getPropertyValue(kind+'-'+side+(kind==='border'?'-width':''))));
 return result;
}
export function measureDecorationShadow(node:HTMLElement,popup=false):WindowEdges{
 const style=getComputedStyle(node);
 return windowShadowWidth(cssEdges(style,'border'),cssEdges(style,'padding'),cssEdges(style,'margin'),parseComputedShadows(style.boxShadow),popup);
}
export function windowDecorationSize(decoration:WindowDecoration):WindowSize{
 return {width:decoration.shadow.left+decoration.shadow.right,height:decoration.shadow.top+decoration.shadow.bottom+decoration.title.natural.height};
}
// gtk_window_get_preferred_{width,height}: the title and child share
// width, while their heights stack. The container border is around
// the child, not the title or the decoration's CSS gadget.
export function gtkWindowRequisition(content:WindowRequisition,decoration:WindowDecoration,borderWidth=0):WindowRequisition{
 const {shadow,title}=decoration,sw=shadow.left+shadow.right,sh=shadow.top+shadow.bottom,b=2*borderWidth;
 const axis=(key:'minimum'|'natural'):WindowSize=>({
  width:sw+Math.max(title[key].width,content[key].width+b),
  height:sh+title[key].height+content[key].height+b,
 });
 return {minimum:axis('minimum'),natural:axis('natural')};
}
// GTK interprets default/resize sizes as content-area dimensions;
// include CSD only in the provisional GDK allocation, never twice
// in the native host's client-coordinate size request.
export function gtkWindowUpdateCsdSize(size:WindowSize,decoration:WindowDecoration,include=true):WindowSize{
 const csd=windowDecorationSize(decoration),sign=include?1:-1;
 return {width:size.width<0?size.width:Math.max(1,size.width+sign*csd.width),height:size.height<0?size.height:Math.max(1,size.height+sign*csd.height)};
}
export function provisionalWindowGeometry(content:WindowRequisition,decoration:WindowDecoration,borderWidth=0,defaultSize:WindowSize={width:-1,height:-1},workarea?:WindowSize):ProvisionalWindowGeometry{
 const csd=windowDecorationSize(decoration),windowRequisition=gtkWindowRequisition(content,decoration,borderWidth);
 const explicit=gtkWindowUpdateCsdSize(defaultSize,decoration);
 const axis=(key:keyof WindowSize):number=>Math.max(1,windowRequisition.minimum[key],defaultSize[key]>0?explicit[key]:Math.min(windowRequisition.natural[key],workarea?.[key]??Infinity));
 const windowAllocation={width:axis('width'),height:axis('height')};
 const contentAllocation={width:Math.max(1,windowAllocation.width-csd.width-2*borderWidth),height:Math.max(1,windowAllocation.height-csd.height-2*borderWidth)};
 return {contentRequisition:{...content.natural},contentAllocation,windowAllocation,csd,windowRequisition};
}
