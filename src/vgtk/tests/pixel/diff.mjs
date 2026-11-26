// Exact RGBA comparison. Never scale, align, or ignore a different pixel.
import { deflateSync } from 'node:zlib';
import { decodePng } from '../../../../tooling/cdp-browser.mjs';
import { writeFile } from 'node:fs/promises';
const crcTable=Uint32Array.from({length:256},(_,n)=>{
	for(let i=0;i<8;i++)n=n&1?0xedb88320^(n>>>1):n>>>1;
	return n>>>0;
});
function chunk(name,data) {
	const type=Buffer.from(name), length=Buffer.alloc(4), crc=Buffer.alloc(4);
	length.writeUInt32BE(data.length);
	let value=0xffffffff;
	for(const b of Buffer.concat([type,data]))value=crcTable[(value^b)&255]^(value>>>8);
	crc.writeUInt32BE((value^0xffffffff)>>>0);
	return Buffer.concat([length,type,data,crc]);
}
export function encodePng(image) {
	const {width,height,data}=image;
	const header=Buffer.alloc(13);header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
	const stride=width*4, raw=Buffer.alloc((stride+1)*height);
	for(let y=0;y<height;y++)data.copy(raw,y*(stride+1)+1,y*stride,(y+1)*stride);
	return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
}
export function cropPng(buffer,bounds,scale) {
	const image=decodePng(buffer), x=Math.round(bounds.x*scale), y=Math.round(bounds.y*scale);
	const width=Math.round((bounds.x+bounds.width)*scale)-x, height=Math.round((bounds.y+bounds.height)*scale)-y;
	if(x<0||y<0||width<=0||height<=0||x+width>image.width||y+height>image.height)throw Error('Screenshot bounds outside viewport');
	const data=Buffer.alloc(width*height*4);
	for(let row=0;row<height;row++)image.data.copy(data,row*width*4,((y+row)*image.width+x)*4,((y+row)*image.width+x+width)*4);
	return {width,height,data};
}
export function compareExact(reference,candidate) {
	const width=Math.max(reference.width,candidate.width),height=Math.max(reference.height,candidate.height);
	const difference=Buffer.alloc(width*height*4);
	let count=0,maxDelta=0,x0=width,y0=height,x1=-1,y1=-1;
	for(let y=0;y<height;y++)for(let x=0;x<width;x++){
		const a=x<reference.width&&y<reference.height?reference.data.subarray((y*reference.width+x)*4,(y*reference.width+x)*4+4):null;
		const b=x<candidate.width&&y<candidate.height?candidate.data.subarray((y*candidate.width+x)*4,(y*candidate.width+x)*4+4):null;
		const at=(y*width+x)*4;
		let delta=!a||!b?255:0;
		if(a&&b)for(let channel=0;channel<4;channel++)delta=Math.max(delta,Math.abs(a[channel]-b[channel]));
		if(delta){
			count++;maxDelta=Math.max(maxDelta,delta);x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);
			difference[at]=255;difference[at+2]=!a||!b?255:0;difference[at+3]=255;
		}else{
			difference[at]=Math.round(a[0]*0.25);difference[at+1]=Math.round(a[1]*0.25);difference[at+2]=Math.round(a[2]*0.25);difference[at+3]=255;
		}
	}
	const geometryEqual=reference.width===candidate.width&&reference.height===candidate.height;
	return {report:{identical:geometryEqual&&count===0,geometryEqual,reference:[reference.width,reference.height],candidate:[candidate.width,candidate.height],
		differingPixels:count,totalPixels:width*height,maxChannelDelta:maxDelta,
		diffBounds:count?{x:x0,y:y0,width:x1-x0+1,height:y1-y0+1}:null},image:{width,height,data:difference}};
}
export async function savePair(prefix,reference,candidate) {
	const {report,image}=compareExact(reference,candidate);
	await Promise.all([writeFile(prefix+'-gtk.png',encodePng(reference)),writeFile(prefix+'-vgtk.png',encodePng(candidate)),writeFile(prefix+'-diff.png',encodePng(image))]);
	return report;
}
