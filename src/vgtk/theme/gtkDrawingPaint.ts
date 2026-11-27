// gtk/gtkrender.c: gtk_do_render_line. Keep the coverage and its
// composition on the same Cairo surface, rather than blending a browser
// canvas containing already quantized transparent pixels.
import type {CairoSurface} from './cairoRasterizer';
import {getGuestPageText} from './guestText';
import {publishClientRaster,needsClientRaster} from './clientPaintProducer';
import type {Rgba} from './roundedLabelPaint';

export function gtkRenderLine(cr:CairoSurface,color:Rgba,x0:number,y0:number,x1:number,y1:number):void{
 cr.save();
 try{
  cr.setLineCap(2); // CAIRO_LINE_CAP_SQUARE
  cr.setLineWidth(1);
  cr.moveTo(x0+.5,y0+.5);cr.lineTo(x1+.5,y1+.5);
  cr.setSourceRgba(...color);cr.stroke();
 }finally{cr.restore();}
}

// The caller supplies a proven uniform backdrop (or leaves it transparent).
// The semantic drawing area, allocation and draw signal remain unchanged.
export function paintGtkCairoDrawing(context:CanvasRenderingContext2D,width:number,height:number,draw:(cr:CairoSurface)=>void,backdrop?:Rgba):boolean{
 const service=getGuestPageText();if(!service)return false;
 const canvas=context.canvas,scale=canvas.ownerDocument.defaultView?.devicePixelRatio??1;
 if(canvas.width!==Math.round(width*scale)||canvas.height!==Math.round(height*scale))return false;
 const cr=service.createCairoSurface(width,height,scale);
 try{
  if(backdrop){cr.setSourceRgba(...backdrop);cr.paint();}
  draw(cr);
  context.putImageData(new ImageData(cr.readRgba(),canvas.width,canvas.height),0,0);
  if(needsClientRaster(canvas))publishClientRaster(canvas,canvas.width,canvas.height,cr.readPixels());
  return true;
 }finally{cr.dispose();}
}
