// Thunar 4.21.7 c5787ce8, thunar-gdk-extensions.c, cairo_create_surface.
// GPL-2.0-or-later; see THUNAR.LICENSE.
// Cairo's native-endian RGB24 or premultiplied ARGB32 memory layout.
// RGB24's unused byte is zero here, not a meaningful pixel channel.
export interface PixbufData {width:number;height:number;rowstride:number;channels:3|4;pixels:Uint8Array}
export interface CairoSurfaceData {width:number;height:number;stride:number;format:'RGB24'|'ARGB32';scale:number;pixels:Uint8Array}
export function cairoCreateSurface(pixbuf:PixbufData,scale:number,littleEndian=true):CairoSurfaceData{
	const {width,height,rowstride,channels,pixels}=pixbuf;
	if(!Number.isSafeInteger(width)||width<1||!Number.isSafeInteger(height)||height<1||
		!Number.isSafeInteger(rowstride)||rowstride<width*channels||
		(channels!==3&&channels!==4)||!Number.isSafeInteger(scale)||scale<1||
		pixels.byteLength<(height-1)*rowstride+width*channels)throw new RangeError('Invalid pixbuf');
	const stride=4*width;
	const result=new Uint8Array(height*stride);
	const mult=(c:number,a:number)=>{const t=c*a+0x7f;return ((t>>>8)+t)>>>8};
	for(let y=0;y<height;y++){
		for(let x=0;x<width;x++){
			const p=y*rowstride+x*channels,q=y*stride+x*4;
			const a=channels===4?pixels[p+3]:0;
			const r=channels===4?mult(pixels[p],a):pixels[p];
			const g=channels===4?mult(pixels[p+1],a):pixels[p+1];
			const b=channels===4?mult(pixels[p+2],a):pixels[p+2];
			if(littleEndian){result[q]=b;result[q+1]=g;result[q+2]=r;result[q+3]=a}
			else{result[q]=a;result[q+1]=r;result[q+2]=g;result[q+3]=b}
		}
	}
	return {width,height,stride,format:channels===3?'RGB24':'ARGB32',scale,pixels:result};
}
