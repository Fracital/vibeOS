// SPDX-License-Identifier: LGPL-2.1-or-later
// GdkPixbuf 2.44.8 gdk-pixbuf/io-gif.c (Copyright (C) 1999 The Free Software
// Foundation, Jonathan Blandford), io-gif-animation.c (Copyright (C) 1999
// The Free Software Foundation, Havoc Pennington) and lzw.c (Copyright (C)
// 2018 Canonical Ltd, Robert Ancell): the GIF loader the wasm GdkPixbuf build
// links in (meson builtin_loaders=png,gif). gdk_pixbuf_new_from_file runs
// module->load, gdk_pixbuf__gif_image_load, which returns the static image
// of the animation: the first frame composited on a transparent canvas.
//
// Skipped:
// - io-gif.c progressive loading (begin_load, load_increment, stop_load),
//   load_animation and fill_vtable/fill_info: the page has no module
//   registry and GdkPixbufLoader gives the same static image.
// - io-gif-animation.c iterators past the first frame (advance, delay time,
//   on_currently_loading_frame), the DISPOSE and REVERT steps between
//   frames and get_size: the static image never leaves the first frame.
import type {Pixbuf} from './pixbufPaint';

class GifError extends Error {}

// lzw.c
const LZW_CODE_MAX=12,MAX_CODES=1<<LZW_CODE_MAX;
class LZWDecoder {
	private readonly minCodeSize:number;
	private codeSize:number;
	private readonly clearCode:number;
	private readonly eoiCode:number;
	private readonly index=new Uint8Array(MAX_CODES);
	private readonly extends_=new Uint16Array(MAX_CODES);
	private codeTableSize=0;
	private code=0;
	private codeBits=0;
	private lastCode:number;
	// lzw_decoder_new
	constructor(codeSize:number){
		this.minCodeSize=codeSize;this.codeSize=codeSize;
		this.clearCode=1<<(codeSize-1);this.eoiCode=this.clearCode+1;
		for(let i=0;i<=this.eoiCode;i++){this.index[i]=i;this.extends_[i]=this.eoiCode;this.codeTableSize++;}
		this.lastCode=this.clearCode;
	}
	// add_code
	private addCode(code:number):void{
		let c=code;
		while(this.extends_[c]!==this.eoiCode)c=this.extends_[c];
		this.index[this.codeTableSize]=this.index[c];
		this.extends_[this.codeTableSize]=this.lastCode;
		this.codeTableSize++;
	}
	// write_indexes
	private writeIndexes(output:Uint8Array,at:number,outputLength:number):number{
		if(this.code>=this.codeTableSize)return 0;
		let c=this.code,indexCount=1;
		while(this.extends_[c]!==this.eoiCode){c=this.extends_[c];indexCount++;}
		c=this.code;
		let offset=indexCount-1;
		for(;;){
			if(offset<outputLength)output[at+offset]=this.index[c];
			if(this.extends_[c]===this.eoiCode)return indexCount;
			c=this.extends_[c];offset--;
		}
	}
	// lzw_decoder_feed
	feed(input:Uint8Array,output:Uint8Array):number{
		const outputLength=output.length;
		let nWritten=0;
		if(this.lastCode===this.eoiCode)return 0;
		for(let i=0;i<input.length;i++){
			let d=input[i];
			for(let available=8;available>0;){
				const nBits=Math.min(this.codeSize-this.codeBits,available);
				const newBits=d&((1<<nBits)-1);
				d>>=nBits;available-=nBits;
				this.code=newBits<<this.codeBits|this.code;
				this.codeBits+=nBits;
				if(this.codeBits<this.codeSize)continue;
				if(this.code===this.eoiCode){this.lastCode=this.code;return nWritten;}
				if(this.code===this.clearCode){
					this.codeTableSize=this.eoiCode+1;
					this.codeSize=this.minCodeSize;
				}else{
					if(this.lastCode!==this.clearCode&&this.codeTableSize<MAX_CODES){
						if(this.code<this.codeTableSize)this.addCode(this.code);
						else this.addCode(this.lastCode);
						if(this.codeTableSize===(1<<this.codeSize)&&this.codeSize<LZW_CODE_MAX)this.codeSize++;
					}
					if(this.code>=this.codeTableSize){this.lastCode=this.eoiCode;return nWritten;}
					nWritten+=this.writeIndexes(output,nWritten,outputLength-nWritten);
				}
				this.lastCode=this.code;this.code=0;this.codeBits=0;
				if(nWritten>=outputLength)return outputLength;
			}
		}
		return nWritten;
	}
}

// io-gif-animation.h GdkPixbufFrame (the fields the first frame uses)
interface GdkPixbufFrame {
	lzwData:number[];lzwCodeSize:number;xOffset:number;yOffset:number;width:number;height:number;
	interlace:boolean;colorMap:Uint8Array;transparentIndex:number;
}
interface GdkPixbufGifAnim {colorMap:Uint8Array;frames:GdkPixbufFrame[];width:number;height:number}

const GIF_START=0,GIF_GET_COLORMAP=1,GIF_GET_NEXT_STEP=2,GIF_GET_FRAME_INFO=3,GIF_GET_EXTENSION=4,GIF_GET_COLORMAP2=5,GIF_PREPARE_LZW=6,GIF_GET_LZW=7,GIF_DONE=8;
const INTERLACE=0x40,LOCALCOLORMAP=0x80;
const lmToUint=(a:number,b:number)=>(b<<8)|a;

// GifContext with FILE reads over a byte array: gif_read fails on a short
// read without an error (no ferror), which is the -1 "needs more" result
class GifContext {
	state=GIF_START;width=0;height=0;hasGlobalCmap=false;globalColormapSize=0;globalBitPixel=0;
	frameColorMap=[new Uint8Array(256),new Uint8Array(256),new Uint8Array(256)];frameColormapSize=0;frameBitPixel=0;
	animation:GdkPixbufGifAnim={colorMap:new Uint8Array(256*3),frames:[],width:0,height:0};
	frame:GdkPixbufFrame|null=null;transparentIndex=-1;disposal=0;
	frameLen=0;frameHeight=0;frameInterlace=false;xOffset=0;yOffset=0;
	extensionLabel=0;extensionFlag=false;inLoopExtension=false;
	blockCount=0;blockBuf=new Uint8Array(280);lzwSetCodeSize=0;
	error:string|undefined;
	private pos=0;
	private readonly bytes:Uint8Array;
	constructor(bytes:Uint8Array){this.bytes=bytes;}
	// gif_read
	read(buffer:Uint8Array,len:number):boolean{
		if(this.pos+len>this.bytes.length){this.pos=this.bytes.length;return false;}
		buffer.set(this.bytes.subarray(this.pos,this.pos+len));this.pos+=len;return true;
	}
	readByte():number|undefined{return this.pos<this.bytes.length?this.bytes[this.pos++]:(this.pos=this.bytes.length,undefined);}
}

// gif_get_colormap
function gifGetColormap(c:GifContext):number{
	const rgb=new Uint8Array(3);
	while(c.globalColormapSize<c.globalBitPixel){
		if(!c.read(rgb,3))return -1;
		c.animation.colorMap.set(rgb,c.globalColormapSize*3);
		c.globalColormapSize++;
	}
	return 0;
}
// gif_get_colormap2
function gifGetColormap2(c:GifContext):number{
	const rgb=new Uint8Array(3);
	while(c.frameColormapSize<c.frameBitPixel){
		if(!c.read(rgb,3))return -1;
		c.frameColorMap[0][c.frameColormapSize]=rgb[0];c.frameColorMap[1][c.frameColormapSize]=rgb[1];c.frameColorMap[2][c.frameColormapSize]=rgb[2];
		c.frameColormapSize++;
	}
	return 0;
}
// get_data_block: block_count must be 0 on the first call
function getDataBlock(c:GifContext,empty?:{value:boolean}):number{
	if(c.blockCount===0){const b=c.readByte();if(b===undefined)return -1;c.blockCount=b;}
	if(c.blockCount===0&&empty){empty.value=true;return 0;}
	if(!c.read(c.blockBuf,c.blockCount))return -1;
	return 0;
}
// gif_set_get_extension
function gifSetGetExtension(c:GifContext):void{c.state=GIF_GET_EXTENSION;c.extensionFlag=true;c.extensionLabel=0;c.blockCount=0;}
// gif_get_extension
function gifGetExtension(c:GifContext):number{
	let retval:number;
	const empty={value:false};
	if(c.extensionFlag){
		if(c.extensionLabel===0){const b=c.readByte();if(b===undefined)return -1;c.extensionLabel=b;}
		switch(c.extensionLabel){
			case 0xf9:
				retval=getDataBlock(c);
				if(retval!==0)return retval;
				// the transparency only applies before the frame is created
				if(c.frame===null){
					c.disposal=(c.blockBuf[0]>>2)&0x7;
					c.transparentIndex=(c.blockBuf[0]&0x1)!==0?c.blockBuf[3]:-1;
				}
				c.blockCount=0;c.extensionFlag=false;
				break;
			case 0xff:
				if(!c.inLoopExtension){
					retval=getDataBlock(c);
					if(retval!==0)return retval;
					const id=String.fromCharCode(...c.blockBuf.subarray(0,11));
					if(id==='NETSCAPE2.0'||id==='ANIMEXTS1.0')c.inLoopExtension=true;
					c.blockCount=0;
				}
				if(c.inLoopExtension){
					do{
						retval=getDataBlock(c,empty);
						if(retval!==0)return retval;
						c.blockCount=0;
					}while(!empty.value);
					c.inLoopExtension=false;c.extensionFlag=false;
					return 0;
				}
				break;
			default:break;
		}
	}
	do{
		retval=getDataBlock(c,empty);
		if(retval!==0)return retval;
		c.blockCount=0;
	}while(!empty.value);
	return 0;
}
// gif_get_lzw
function gifGetLzw(c:GifContext):number{
	if(c.frame===null){
		// gdk_pixbuf_calculate_rowstride and the G_MAXINT size check
		const rowstride=c.frameLen*4;
		if(rowstride*c.frameHeight>=0x7fffffff){c.error='Not enough memory to load GIF file';return -2;}
		const colorMap=new Uint8Array(256*3);
		if(c.frameColormapSize>0){for(let i=0;i<256;i++){colorMap[i*3]=c.frameColorMap[0][i];colorMap[i*3+1]=c.frameColorMap[1][i];colorMap[i*3+2]=c.frameColorMap[2][i];}}
		c.frame={lzwData:[],lzwCodeSize:c.lzwSetCodeSize,width:c.frameLen,height:c.frameHeight,xOffset:c.xOffset,yOffset:c.yOffset,
			interlace:c.frameInterlace,colorMap:c.frameColormapSize>0?colorMap:c.animation.colorMap,transparentIndex:c.transparentIndex};
		c.animation.frames.push(c.frame);
	}
	for(;;){
		const empty={value:false};
		const retval=getDataBlock(c,empty);
		if(retval!==0)return retval;
		if(empty.value){c.frame=null;c.state=GIF_GET_NEXT_STEP;return 0;}
		for(let i=0;i<c.blockCount;i++)c.frame.lzwData.push(c.blockBuf[i]);
		c.blockCount=0;
	}
}
// gif_prepare_lzw
function gifPrepareLzw(c:GifContext):number{
	const b=c.readByte();if(b===undefined)return -1;
	c.lzwSetCodeSize=b;
	if(b>=12){c.error='GIF image is corrupt (incorrect LZW compression)';return -2;}
	c.state=GIF_GET_LZW;
	return 0;
}
// gif_init
function gifInit(c:GifContext):number{
	const buf=new Uint8Array(13);
	if(!c.read(buf,13))return -1;
	if(String.fromCharCode(buf[0],buf[1],buf[2])!=='GIF'){c.error='File does not appear to be a GIF file';return -2;}
	const version=String.fromCharCode(buf[3],buf[4],buf[5]);
	if(version!=='87a'&&version!=='89a'){c.error='Version '+version+' of the GIF file format is not supported';return -2;}
	c.width=lmToUint(buf[6],buf[7]);c.height=lmToUint(buf[8],buf[9]);
	c.globalBitPixel=2<<(buf[10]&0x07);
	c.hasGlobalCmap=(buf[10]&0x80)!==0;
	c.animation.width=c.width;c.animation.height=c.height;
	if(c.width===0||c.height===0){c.error='Resulting GIF image has zero size';return -2;}
	if(c.hasGlobalCmap){c.globalColormapSize=0;c.state=GIF_GET_COLORMAP;}
	else c.state=GIF_GET_NEXT_STEP;
	return 0;
}
// gif_get_frame_info
function gifGetFrameInfo(c:GifContext):number{
	const buf=new Uint8Array(9);
	if(!c.read(buf,9))return -1;
	c.frameLen=lmToUint(buf[4],buf[5]);c.frameHeight=lmToUint(buf[6],buf[7]);
	c.xOffset=lmToUint(buf[0],buf[1]);c.yOffset=lmToUint(buf[2],buf[3]);
	c.frameInterlace=(buf[8]&INTERLACE)===INTERLACE;
	c.frameColormapSize=0;
	if((buf[8]&LOCALCOLORMAP)===LOCALCOLORMAP){
		c.frameBitPixel=1<<((buf[8]&0x07)+1);
		c.state=GIF_GET_COLORMAP2;
		return 0;
	}
	if(!c.hasGlobalCmap){
		c.state=GIF_DONE;
		c.error='GIF image has no global colormap, and a frame inside it has no local colormap.';
		return -2;
	}
	c.state=GIF_PREPARE_LZW;
	return 0;
}
// gif_get_next_step
function gifGetNextStep(c:GifContext):number{
	for(;;){
		const ch=c.readByte();
		if(ch===undefined)return -1;
		if(ch===0x3b){c.state=GIF_DONE;return 0;}
		if(ch===0x21){gifSetGetExtension(c);return 0;}
		if(ch!==0x2c)continue;
		c.state=GIF_GET_FRAME_INFO;
		return 0;
	}
}
// gif_main_loop
function gifMainLoop(c:GifContext):number{
	let retval=0;
	do{
		switch(c.state){
			case GIF_START:retval=gifInit(c);break;
			case GIF_GET_COLORMAP:retval=gifGetColormap(c);if(retval===0)c.state=GIF_GET_NEXT_STEP;break;
			case GIF_GET_NEXT_STEP:retval=gifGetNextStep(c);break;
			case GIF_GET_FRAME_INFO:retval=gifGetFrameInfo(c);break;
			case GIF_GET_EXTENSION:retval=gifGetExtension(c);if(retval===0)c.state=GIF_GET_NEXT_STEP;break;
			case GIF_GET_COLORMAP2:retval=gifGetColormap2(c);if(retval===0)c.state=GIF_PREPARE_LZW;break;
			case GIF_PREPARE_LZW:retval=gifPrepareLzw(c);break;
			case GIF_GET_LZW:retval=gifGetLzw(c);break;
			default:return 0;
		}
	}while(retval===0||retval===-3);
	return retval;
}

// io-gif-animation.c composite_frame onto last_frame_data
function compositeFrame(anim:GdkPixbufGifAnim,frame:GdkPixbufFrame,pixels:Uint8Array):void{
	const decoder=new LZWDecoder(frame.lzwCodeSize+1);
	const indexBuffer=new Uint8Array(frame.width*frame.height);
	const interlaceRows=new Uint16Array(frame.height);
	if(frame.interlace){
		let n=0;
		for(let row=0;row<frame.height;row+=8)interlaceRows[n++]=row;
		for(let row=4;row<frame.height;row+=8)interlaceRows[n++]=row;
		for(let row=2;row<frame.height;row+=4)interlaceRows[n++]=row;
		for(let row=1;row<frame.height;row+=2)interlaceRows[n++]=row;
	}else for(let row=0;row<frame.height;row++)interlaceRows[row]=row;
	const nIndexes=decoder.feed(Uint8Array.from(frame.lzwData),indexBuffer);
	for(let i=0;i<nIndexes;i++){
		const index=indexBuffer[i];
		if(index===frame.transparentIndex)continue;
		const x=i%frame.width+frame.xOffset,y=interlaceRows[Math.floor(i/frame.width)]+frame.yOffset;
		if(x>=anim.width||y>=anim.height)continue;
		const offset=(y*anim.width+x)*4;
		pixels[offset]=frame.colorMap[index*3];pixels[offset+1]=frame.colorMap[index*3+1];pixels[offset+2]=frame.colorMap[index*3+2];pixels[offset+3]=255;
	}
}

// gdk_pixbuf_gif_anim_get_static_image: an iterator at time 0 renders the
// first frame on a zeroed RGBA canvas (gdk_pixbuf_gif_anim_iter_get_pixbuf)
function gdkPixbufGifAnimGetStaticImage(anim:GdkPixbufGifAnim,maxPixels:number):Pixbuf|null{
	if(!anim.frames.length)return null;
	// gdk_pixbuf_new fails for a buffer it cannot allocate
	if(anim.width*anim.height>maxPixels)return null;
	const data=new Uint8Array(anim.width*anim.height*4);
	compositeFrame(anim,anim.frames[0],data);
	return {width:anim.width,height:anim.height,data,hasAlpha:true};
}

// gif_init's size_func arguments, as gdk_pixbuf_get_file_info sees them
export function gdkPixbufGifImageInfo(bytes:Uint8Array):{width:number;height:number}|undefined{
	const c=new GifContext(bytes);
	return gifInit(c)===0?{width:c.width,height:c.height}:undefined;
}

// gdk_pixbuf__gif_image_load: a truncated file with at least one frame
// still gives that frame (the GError is set, the pixbuf is returned)
export function gdkPixbufGifImageLoad(bytes:Uint8Array,options:{maxPixels?:number}={}):Pixbuf{
	const c=new GifContext(bytes);
	const retval=gifMainLoop(c);
	if(retval===-1||!c.animation.frames.length){
		c.error??='GIF file was missing some data (perhaps it was truncated somehow?)';
	}else if(retval===-2)throw new GifError(c.error??'GIF error');
	const pixbuf=gdkPixbufGifAnimGetStaticImage(c.animation,options.maxPixels??64*1024*1024);
	if(!pixbuf)throw new GifError(c.error??'Not enough memory to load GIF file');
	return pixbuf;
}
export {GifError};
