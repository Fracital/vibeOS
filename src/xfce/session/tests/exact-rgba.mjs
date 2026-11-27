// Lossless PNG read/write and exact window comparison. No scaling,
// tolerance, alpha masking, or normalization. Browser screenshots are
// cropped to the actual mapped window allocation only.
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { decodePng } from '../../../../tooling/cdp-browser.mjs';

export function cropPng(buffer, rect) {
	const source=decodePng(buffer);
	const {x,y,width,height}=rect;
	assert.ok([x,y,width,height].every(Number.isInteger));
	assert.ok(x>=0&&y>=0&&width>0&&height>0&&x+width<=source.width&&y+height<=source.height,'window outside screenshot');
	const data=Buffer.alloc(width*height*4);
	for(let row=0;row<height;row++){
		const start=((y+row)*source.width+x)*4;
		source.data.copy(data,row*width*4,start,start+width*4);
	}
	return {width,height,data};
}
const crc32=bytes=>{
	let crc=0xffffffff;
	for(const byte of bytes){
		crc^=byte;
		for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
	}
	return (crc^0xffffffff)>>>0;
};
function chunk(type,bytes){
	const name=Buffer.from(type,'ascii'),length=Buffer.alloc(4),crc=Buffer.alloc(4);
	length.writeUInt32BE(bytes.length);
	crc.writeUInt32BE(crc32(Buffer.concat([name,bytes])));
	return Buffer.concat([length,name,bytes,crc]);
}
export function encodePng({width,height,data}){
	assert.equal(data.length,width*height*4);
	const header=Buffer.alloc(13);
	header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);
	header[8]=8;header[9]=6;
	const stride=width*4,raw=Buffer.alloc(height*(stride+1));
	for(let row=0;row<height;row++)data.copy(raw,row*(stride+1)+1,row*stride,(row+1)*stride);
	return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
export function compareRgba(a,b){
	const width=Math.max(a.width,b.width),height=Math.max(a.height,b.height);
	const data=Buffer.alloc(width*height*4);
	let pixelsDiffer=0;
	for(let y=0;y<height;y++)for(let x=0;x<width;x++){
		const ai=x<a.width&&y<a.height?(y*a.width+x)*4:-1;
		const bi=x<b.width&&y<b.height?(y*b.width+x)*4:-1;
		const di=(y*width+x)*4;
		if(ai<0&&bi<0)continue;
		if(ai<0||bi<0||a.data.readUInt32BE(ai)!==b.data.readUInt32BE(bi)){
			pixelsDiffer++;data.set([255,0,255,255],di);
		}else a.data.copy(data,di,ai,ai+4);
	}
	return {result:{wasm:[a.width,a.height],native:[b.width,b.height],pixelsDiffer,exact:pixelsDiffer===0&&a.width===b.width&&a.height===b.height},diff:{width,height,data}};
}
