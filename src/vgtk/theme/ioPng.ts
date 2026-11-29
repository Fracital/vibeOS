// SPDX-License-Identifier: LGPL-2.1-or-later AND libpng-2.0
// GdkPixbuf 2.44.8 gdk-pixbuf/io-png.c (Copyright (C) 1999 Mark Crichton,
// Copyright (C) 1999 The Free Software Foundation), the PNG loader the wasm
// GdkPixbuf build links in (meson builtin_loaders=png,gif), and the parts of
// libpng 1.6.60 (pngrutil.c, pngread.c, pngrtran.c, Copyright (c) 2018-2025
// Cosmin Truta, 1998-2018 Glenn Randers-Pehrson) that its non-progressive
// gdk_pixbuf__png_image_load path runs: png_read_info, png_read_image and
// png_read_end with the transformations of setup_png_transformations.
//
// Skipped from io-png.c:
// - the progressive loader (begin_load, load_increment, stop_load, the info,
//   row and end callbacks): gdk_pixbuf_new_from_file uses module->load; the
//   GdkPixbufLoader path differs only for truncated files, where it keeps the
//   rows decoded so far over DEFAULT_FILL_COLOR.
// - the saver (real_save_png, save, save_to_callback, is_save_option_supported)
//   and fill_vtable/fill_info: no module registry in the page.
// - tEXt/zTXt/iTXt, iCCP and pHYs to pixbuf options: the terminal background
//   reads pixels only. Those chunks are still parsed for libpng's chunk
//   ordering and CRC rules.
import type {Pixbuf} from './pixbufPaint';

const PNG_COLOR_MASK_PALETTE=1,PNG_COLOR_MASK_COLOR=2,PNG_COLOR_MASK_ALPHA=4;
const PNG_COLOR_TYPE_GRAY=0,PNG_COLOR_TYPE_PALETTE=3,PNG_COLOR_TYPE_RGB=2;
// pnglibconf.h (scripts/pnglibconf.h.prebuilt, which the wasm build matches)
const PNG_USER_WIDTH_MAX=1000000,PNG_USER_HEIGHT_MAX=1000000;
const PNG_HAVE_IHDR=1,PNG_HAVE_PLTE=2,PNG_HAVE_IDAT=4,PNG_AFTER_IDAT=8,PNG_HAVE_IEND=0x10,PNG_HAVE_CHUNK_AFTER_IDAT=0x2000;

class PngError extends Error {}
const pngError=(message:string):never=>{throw new PngError(message);};

let crcTable:Uint32Array|undefined;
// png.c png_calculate_crc (zlib crc32)
function crc32(bytes:Uint8Array,start:number,end:number):number{
	if(!crcTable){
		crcTable=new Uint32Array(256);
		for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crcTable[n]=c>>>0;}
	}
	let c=0xffffffff;
	for(let i=start;i<end;i++)c=crcTable[(c^bytes[i])&0xff]^(c>>>8);
	return (c^0xffffffff)>>>0;
}

interface PngState {
	width:number;height:number;bitDepth:number;colorType:number;interlace:number;channels:number;
	mode:number;palette:Uint8Array;numPalette:number;transAlpha:Uint8Array;numTrans:number;
	transGray:number;transRed:number;transGreen:number;transBlue:number;
	seen:Set<string>;idat:Uint8Array[];
}

// pngrutil.c check_chunk_name: ISO 646 letters only
const checkChunkName=(b:Uint8Array,at:number)=>{for(let i=0;i<4;i++){const c=b[at+i];if(!(c>=65&&c<=90||c>=97&&c<=122))return false;}return true;};
const ancillary=(name:string)=>(name.charCodeAt(0)&0x20)!==0;

// png_handle_IHDR and png_check_IHDR
function pngHandleIHDR(s:PngState,data:Uint8Array):void{
	s.mode|=PNG_HAVE_IHDR;
	const u31=(at:number)=>{const v=((data[at]<<24)|(data[at+1]<<16)|(data[at+2]<<8)|data[at+3])>>>0;if(v>0x7fffffff)pngError('PNG unsigned integer out of range');return v;};
	const width=u31(0),height=u31(4),bitDepth=data[8],colorType=data[9],compression=data[10],filter=data[11],interlace=data[12];
	let error=false;
	if(width===0||width>PNG_USER_WIDTH_MAX)error=true;
	if(height===0||height>PNG_USER_HEIGHT_MAX)error=true;
	if(![1,2,4,8,16].includes(bitDepth))error=true;
	if(colorType<0||colorType===1||colorType===5||colorType>6)error=true;
	if(colorType===PNG_COLOR_TYPE_PALETTE&&bitDepth>8||(colorType===2||colorType===4||colorType===6)&&bitDepth<8)error=true;
	if(interlace>=2)error=true;
	if(compression!==0)error=true;
	// PNG_MNG_FEATURES_SUPPORTED without png_permit_mng_features
	if(filter!==0)error=true;
	if(error)pngError('Invalid IHDR data');
	s.width=width;s.height=height;s.bitDepth=bitDepth;s.colorType=colorType;s.interlace=interlace;
	s.channels=colorType===2?3:colorType===4?2:colorType===6?4:1;
}

// png_handle_PLTE
function pngHandlePLTE(s:PngState,data:Uint8Array):void{
	let errmsg:string|undefined;
	if(s.mode&PNG_HAVE_PLTE)errmsg='duplicate';
	else if(s.mode&PNG_HAVE_IDAT)errmsg='out of place';
	else if(!(s.colorType&PNG_COLOR_MASK_COLOR))errmsg='ignored in grayscale PNG';
	else if(data.length>3*256||data.length%3)errmsg='invalid';
	else if(s.colorType!==PNG_COLOR_TYPE_PALETTE&&(s.seen.has('tRNS')||s.seen.has('bKGD')))errmsg='out of place';
	if(errmsg!==undefined){
		if(s.colorType===PNG_COLOR_TYPE_PALETTE)pngError(errmsg);
		return;
	}
	// palette entries beyond 1 << bit_depth are dropped silently
	const max=s.colorType===PNG_COLOR_TYPE_PALETTE?1<<s.bitDepth:256;
	const num=data.length>3*max?max:data.length/3;
	// png_set_PLTE: a 256 entry png_calloc, so an index past num_palette is black
	s.palette=new Uint8Array(3*256);s.palette.set(data.subarray(0,3*num));s.numPalette=num;
	s.mode|=PNG_HAVE_PLTE;
}

// png_handle_tRNS
function pngHandleTRNS(s:PngState,data:Uint8Array):boolean{
	const u16=(at:number)=>(data[at]<<8)|data[at+1];
	if(s.colorType===PNG_COLOR_TYPE_GRAY){
		if(data.length!==2)return false;
		s.numTrans=1;s.transGray=u16(0);
	}else if(s.colorType===PNG_COLOR_TYPE_RGB){
		if(data.length!==6)return false;
		s.numTrans=1;s.transRed=u16(0);s.transGreen=u16(2);s.transBlue=u16(4);
	}else if(s.colorType===PNG_COLOR_TYPE_PALETTE){
		if(!(s.mode&PNG_HAVE_PLTE))return false;
		if(data.length>s.numPalette||data.length>256||data.length===0)return false;
		s.numTrans=data.length;s.transAlpha=new Uint8Array(256);s.transAlpha.set(data);
	}else return false;
	return true;
}

// pngrutil.c read_chunks[]: position rules and lengths for the chunks whose
// errors decide whether the image loads (critical) or whether tRNS applies
const before:Record<string,number>={tRNS:PNG_HAVE_IDAT,bKGD:PNG_HAVE_IDAT,cHRM:PNG_HAVE_PLTE|PNG_HAVE_IDAT,gAMA:PNG_HAVE_PLTE|PNG_HAVE_IDAT,
	iCCP:PNG_HAVE_PLTE|PNG_HAVE_IDAT,sBIT:PNG_HAVE_PLTE|PNG_HAVE_IDAT,sRGB:PNG_HAVE_PLTE|PNG_HAVE_IDAT,hIST:PNG_HAVE_IDAT,pHYs:PNG_HAVE_IDAT};
const singles=new Set(['IHDR','IEND','tRNS','cHRM','gAMA','iCCP','sBIT','sRGB','cICP','mDCV','eXIf','cLLI','bKGD','hIST','pHYs','tIME','acTL','oFFs','pCAL','sCAL']);

// png_handle_chunk for one chunk outside the IDAT stream
function pngHandleChunk(s:PngState,name:string,data:Uint8Array,crcOk:boolean):void{
	if(name!=='IHDR'&&!(s.mode&PNG_HAVE_IHDR))pngError('missing IHDR');
	const critical=!ancillary(name);
	let errmsg:string|undefined;
	if(name==='IHDR'&&s.mode&PNG_HAVE_IHDR)errmsg='out of place';
	else if(name==='IEND'&&!(s.mode&PNG_AFTER_IDAT))errmsg='out of place';
	else if(before[name]!==undefined&&s.mode&before[name])errmsg='out of place';
	else if(name==='hIST'&&!(s.mode&PNG_HAVE_PLTE))errmsg='out of place';
	else if(singles.has(name)&&s.seen.has(name))errmsg='duplicate';
	else if(name==='IHDR'&&data.length!==13)errmsg='too short';
	else if(name==='tRNS'&&data.length>256)errmsg='too long';
	if(errmsg!==undefined){
		if(critical)pngError(errmsg);
		return;
	}
	let handled=true;
	switch(name){
		case 'IHDR':
			if(!crcOk)pngError('CRC error');
			pngHandleIHDR(s,data);break;
		case 'PLTE':
			// png_crc_finish_critical, as ancillary unless the image is colour mapped
			if(!crcOk){if(s.colorType===PNG_COLOR_TYPE_PALETTE)pngError('CRC error');return;}
			pngHandlePLTE(s,data);handled=(s.mode&PNG_HAVE_PLTE)!==0;break;
		case 'IEND':
			// the IEND CRC is handled as ancillary
			s.mode|=PNG_AFTER_IDAT|PNG_HAVE_IEND;break;
		case 'tRNS':
			handled=crcOk&&pngHandleTRNS(s,data);
			if(!handled)s.numTrans=0;
			break;
		default:
			// png_handle_unknown (PNG_HANDLE_CHUNK_AS_DEFAULT) and the
			// ancillary handlers whose data GdkPixbuf does not use
			if(critical)pngError('unhandled critical chunk');
			handled=crcOk;
	}
	if(handled)s.seen.add(name);
}

// zlib inflate of the IDAT stream, as png_read_IDAT_data consumes it: too
// little data is "Not enough image data", data after the image or after the
// zlib stream end is benign
async function pngInflateIDAT(parts:Uint8Array[],size:number):Promise<Uint8Array>{
	const out=new Uint8Array(size);
	const reader=new Blob(parts as Uint8Array<ArrayBuffer>[]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
	let used=0;
	try{
		for(;;){
			const {done,value}=await reader.read();
			if(done)break;
			const take=Math.min(value.length,size-used);
			out.set(value.subarray(0,take),used);used+=take;
		}
	}catch(error){
		// "Extra compressed data" once the rows are complete
		if(!(used===size&&/junk/i.test(String((error as Error)?.message??error))))pngError('IDAT: '+String((error as Error)?.message??error));
	}finally{await reader.cancel().catch(()=>{});}
	if(used<size)pngError('Not enough image data');
	return out;
}

const paeth=(a:number,b:number,c:number)=>{const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);return pa<=pb&&pa<=pc?a:pb<=pc?b:c;};
// png_read_filter_row; bpp is the filter byte distance
function pngReadFilterRow(filter:number,row:Uint8Array,prev:Uint8Array,bpp:number):void{
	const n=row.length;
	switch(filter){
		case 0:return;
		case 1:for(let i=bpp;i<n;i++)row[i]=(row[i]+row[i-bpp])&0xff;return;
		case 2:for(let i=0;i<n;i++)row[i]=(row[i]+prev[i])&0xff;return;
		case 3:for(let i=0;i<n;i++)row[i]=(row[i]+((i>=bpp?row[i-bpp]:0)+prev[i]>>1))&0xff;return;
		case 4:for(let i=0;i<n;i++)row[i]=(row[i]+paeth(i>=bpp?row[i-bpp]:0,prev[i],i>=bpp?prev[i-bpp]:0))&0xff;return;
		default:pngError('bad adaptive filter value');
	}
}

// setup_png_transformations: png_set_expand for palette, low bit depth grey
// and tRNS; png_set_strip_16; png_set_gray_to_rgb; png_set_interlace_handling.
// The output is always 8 bit RGB or RGBA (has_alpha from the transformed
// colour type).
function setupPngTransformations(s:PngState):{hasAlpha:boolean}{
	const expandTrns=s.numTrans>0;
	const hasAlpha=(s.colorType&PNG_COLOR_MASK_ALPHA)!==0||expandTrns;
	return {hasAlpha};
}

// png_do_expand_palette, png_do_expand (with the tRNS key compared at the
// file bit depth, low bit depth keys masked and scaled as libpng does),
// png_do_chop (high byte of 16 bit samples) and png_do_gray_to_rgb for one
// unfiltered row, written to the RGBA pixbuf at pixel stride dx
function pngTransformRow(s:PngState,row:Uint8Array,width:number,data:Uint8Array,offset:number,dx:number,hasAlpha:boolean):void{
	const depth=s.bitDepth,type=s.colorType;
	const sample=(i:number):number=>{
		if(depth===8)return row[i];
		if(depth===16)return (row[2*i]<<8)|row[2*i+1];
		const perByte=8/depth,shift=8-depth*(1+i%perByte);
		return (row[Math.floor(i/perByte)]>>shift)&((1<<depth)-1);
	};
	for(let x=0;x<width;x++){
		const q=offset+x*dx*4;
		let r:number,g:number,b:number,a=255;
		if(type===PNG_COLOR_TYPE_PALETTE){
			const index=sample(x);
			r=s.palette[index*3];g=s.palette[index*3+1];b=s.palette[index*3+2];
			if(s.numTrans)a=index>=s.numTrans?255:s.transAlpha[index];
		}else if(type===PNG_COLOR_TYPE_GRAY){
			const v=sample(x);
			let v8:number;
			if(depth<8){
				const scale=depth===1?0xff:depth===2?0x55:0x11;
				v8=v*scale;
				if(s.numTrans&&v8===(s.transGray&((1<<depth)-1))*scale)a=0;
			}else if(depth===8){v8=v;if(s.numTrans&&v===(s.transGray&0xff))a=0;}
			else{v8=v>>8;if(s.numTrans&&v===s.transGray)a=0;}
			r=g=b=v8;
		}else if(type===4){
			if(depth===8){r=g=b=row[2*x];a=row[2*x+1];}
			else{r=g=b=row[4*x];a=row[4*x+2];}
		}else if(type===PNG_COLOR_TYPE_RGB){
			if(depth===8){
				r=row[3*x];g=row[3*x+1];b=row[3*x+2];
				if(s.numTrans&&r===(s.transRed&0xff)&&g===(s.transGreen&0xff)&&b===(s.transBlue&0xff))a=0;
			}else{
				const R=(row[6*x]<<8)|row[6*x+1],G=(row[6*x+2]<<8)|row[6*x+3],B=(row[6*x+4]<<8)|row[6*x+5];
				r=R>>8;g=G>>8;b=B>>8;
				if(s.numTrans&&R===s.transRed&&G===s.transGreen&&B===s.transBlue)a=0;
			}
		}else{
			if(depth===8){r=row[4*x];g=row[4*x+1];b=row[4*x+2];a=row[4*x+3];}
			else{r=row[8*x];g=row[8*x+2];b=row[8*x+4];a=row[8*x+6];}
		}
		data[q]=r;data[q+1]=g;data[q+2]=b;data[q+3]=hasAlpha?a:255;
	}
}

// png_read_sig, png_read_info and (unless stopping at the first IDAT, as the
// progressive reader's info callback does) png_read_end's chunk loop
function pngReadChunks(bytes:Uint8Array,stopAtIdat:boolean):PngState{
	// png_read_sig
	const sig=[137,80,78,71,13,10,26,10];
	if(bytes.length<8||sig.some((b,i)=>bytes[i]!==b)){
		if(bytes.length>=4&&sig.slice(0,4).every((b,i)=>bytes[i]===b))pngError('PNG file corrupted by ASCII conversion');
		pngError('Not a PNG file');
	}
	const s:PngState={width:0,height:0,bitDepth:0,colorType:0,interlace:0,channels:0,mode:0,palette:new Uint8Array(768),numPalette:0,
		transAlpha:new Uint8Array(256),numTrans:0,transGray:0,transRed:0,transGreen:0,transBlue:0,seen:new Set(),idat:[]};
	let p=8;
	// png_read_info, then png_read_end once the IDAT run is over
	while(!(s.mode&PNG_HAVE_IEND)){
		// png_read_chunk_header; a short read is png_error ("Read Error")
		if(p+8>bytes.length)pngError('Read Error');
		if(bytes[p]>=0x80)pngError('bad header (invalid length)');
		const length=((bytes[p]<<24)|(bytes[p+1]<<16)|(bytes[p+2]<<8)|bytes[p+3])>>>0;
		if(!checkChunkName(bytes,p+4))pngError('bad header (invalid type)');
		const name=String.fromCharCode(bytes[p+4],bytes[p+5],bytes[p+6],bytes[p+7]);
		const end=p+8+length;
		if(end+4>bytes.length)pngError('Read Error');
		const data=bytes.subarray(p+8,end);
		const crcOk=crc32(bytes,p+4,end)===(((bytes[end]<<24)|(bytes[end+1]<<16)|(bytes[end+2]<<8)|bytes[end+3])>>>0);
		p=end+4;
		if(name==='IDAT'){
			if(!(s.mode&PNG_HAVE_IHDR))pngError('Missing IHDR before IDAT');
			if(s.colorType===PNG_COLOR_TYPE_PALETTE&&!(s.mode&PNG_HAVE_PLTE))pngError('Missing PLTE before IDAT');
			// every IDAT CRC is critical, including the ignored ones after the run
			if(!crcOk)pngError('CRC error');
			// "Too many IDATs found": benign, the data is not read
			if(!(s.mode&PNG_AFTER_IDAT))s.idat.push(data);
			s.mode|=PNG_HAVE_IDAT;
			if(stopAtIdat)return s;
			continue;
		}
		if(s.mode&PNG_HAVE_IDAT)s.mode|=PNG_HAVE_CHUNK_AFTER_IDAT|PNG_AFTER_IDAT;
		pngHandleChunk(s,name,data,crcOk);
	}
	return s;
}

// png_info_callback's size_func arguments, as gdk_pixbuf_get_file_info sees them
export function gdkPixbufPngImageInfo(bytes:Uint8Array):{width:number;height:number}{
	const s=pngReadChunks(bytes,true);
	if(!(s.mode&PNG_HAVE_IDAT))pngError('Missing IDAT');
	return {width:s.width,height:s.height};
}

// gdk_pixbuf__png_image_load: png_read_info, the transformations,
// png_read_image (Adam7 handled by png_read_row per pass) and png_read_end.
// Rejects with the libpng or GdkPixbuf error where those return NULL.
export async function gdkPixbufPngImageLoad(bytes:Uint8Array,options:{maxPixels?:number}={}):Promise<Pixbuf>{
	const s=pngReadChunks(bytes,false);
	const {hasAlpha}=setupPngTransformations(s);
	const {width,height}=s;
	// gdk_pixbuf_new fails for a buffer it cannot allocate
	if(width*height>(options.maxPixels??64*1024*1024))pngError('Insufficient memory to load PNG file');
	const pixelBits=s.bitDepth*s.channels,bpp=Math.max(1,pixelBits>>3);
	const passes=s.interlace?[[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]]:[[0,0,1,1]];
	const rows=passes.map(([x0,y0,dx,dy])=>({x0,y0,dx,dy,w:Math.max(0,Math.ceil((width-x0)/dx)),h:Math.max(0,Math.ceil((height-y0)/dy))})).filter(r=>r.w&&r.h);
	const rowBytes=(w:number)=>Math.ceil(w*pixelBits/8);
	const raw=await pngInflateIDAT(s.idat,rows.reduce((n,r)=>n+(rowBytes(r.w)+1)*r.h,0));
	const data=new Uint8Array(width*height*4);
	let offset=0;
	for(const pass of rows){
		const n=rowBytes(pass.w);
		let prev=new Uint8Array(n),row=new Uint8Array(n);
		for(let y=0;y<pass.h;y++){
			const filter=raw[offset++];
			row.set(raw.subarray(offset,offset+n));offset+=n;
			pngReadFilterRow(filter,row,prev,bpp);
			pngTransformRow(s,row,pass.w,data,((pass.y0+y*pass.dy)*width+pass.x0)*4,pass.dx,hasAlpha);
			[prev,row]=[row,prev];
		}
	}
	return {width,height,data,hasAlpha};
}
export {PngError};
