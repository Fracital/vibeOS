// Deterministic PNG and GIF test images for the GdkPixbuf loader ports
// (theme/ioPng.ts, theme/ioGif.ts). build-pixbuf-loader-oracle.sh writes the
// same corpus to disk and records what the real gdk-pixbuf 2.44.8 loaders
// over libpng 1.6.60 decode in pixbuf-loader-oracle.json. The expectations
// are hashes of the decoded pixels, so they do not depend on the zlib
// version that compressed the corpus.
import {deflateSync} from 'node:zlib';

const rng=seed=>()=>{seed=(Math.imul(seed,1103515245)+12345)>>>0;return seed>>>8;};

let crcTable;
function crc32(b){
	if(!crcTable){crcTable=new Uint32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xedb88320^(c>>>1):c>>>1;crcTable[n]=c>>>0;}}
	let c=0xffffffff;for(const x of b)c=crcTable[(c^x)&0xff]^(c>>>8);return (c^0xffffffff)>>>0;
}
const u32=v=>[v>>>24&255,v>>>16&255,v>>>8&255,v&255];
export function chunk(name,data,{badCrc=false}={}){
	const body=[...Buffer.from(name,'latin1'),...data];
	const crc=crc32(body)^(badCrc?1:0);
	return [...u32(data.length),...body,...u32(crc>>>0)];
}
const SIG=[137,80,78,71,13,10,26,10];
const ihdr=(w,h,depth,type,interlace)=>chunk('IHDR',[...u32(w),...u32(h),depth,type,0,0,interlace]);

// filtered scanlines for one (sub)image; filter types rotate by row
function filterRows(rows,bpp,startFilter){
	const out=[];let prev=new Uint8Array(rows[0]?.length??0);
	rows.forEach((row,y)=>{
		const f=(y+startFilter)%5;out.push(f);
		for(let i=0;i<row.length;i++){
			const a=i>=bpp?row[i-bpp]:0,b=prev[i],c=i>=bpp?prev[i-bpp]:0;
			let p=0;
			if(f===1)p=a;else if(f===2)p=b;else if(f===3)p=(a+b)>>1;
			else if(f===4){const q=a+b-c,pa=Math.abs(q-a),pb=Math.abs(q-b),pc=Math.abs(q-c);p=pa<=pb&&pa<=pc?a:pb<=pc?b:c;}
			out.push((row[i]-p)&255);
		}
		prev=row;
	});
	return out;
}
// samples[y][x] = channel values at the file bit depth
function packRows(samples,width,depth,channels){
	return samples.map(line=>{
		const bits=width*channels*depth,row=new Uint8Array(Math.ceil(bits/8));
		let bit=0;
		for(const v of line.flat()){
			if(depth===16){row[bit>>3]=v>>8;row[(bit>>3)+1]=v&255;}
			else if(depth===8)row[bit>>3]=v;
			else row[bit>>3]|=v<<(8-depth-(bit&7));
			bit+=depth;
		}
		return row;
	});
}
function imageData(samples,width,height,depth,channels,interlace,startFilter=0){
	const bpp=Math.max(1,(depth*channels)>>3);
	if(!interlace)return filterRows(packRows(samples,width,depth,channels),bpp,startFilter);
	const out=[];
	for(const [x0,y0,dx,dy] of [[0,0,8,8],[4,0,8,8],[0,4,4,8],[2,0,4,4],[0,2,2,4],[1,0,2,2],[0,1,1,2]]){
		const sub=[];
		for(let y=y0;y<height;y+=dy){const line=[];for(let x=x0;x<width;x+=dx)line.push(samples[y][x]);sub.push(line);}
		if(!sub.length||!sub[0].length)continue;
		out.push(...filterRows(packRows(sub,sub[0].length,depth,channels),bpp,startFilter));
	}
	return out;
}
function samplesFor(width,height,depth,channels,seed,limit){
	const r=rng(seed),max=limit??(depth===16?65535:(1<<depth)-1);
	return Array.from({length:height},()=>Array.from({length:width},()=>Array.from({length:channels},()=>r()%(max+1))));
}
const png=(...chunks)=>Uint8Array.from([...SIG,...chunks.flat()]);
const idat=(raw,parts=1)=>{
	const z=[...deflateSync(Uint8Array.from(raw))],out=[],step=Math.ceil(z.length/parts);
	for(let i=0;i<z.length;i+=step)out.push(chunk('IDAT',z.slice(i,i+step)));
	return out.flat();
};

export function pngCorpus(){
	const files={};
	const types=[[0,[1,2,4,8,16]],[2,[8,16]],[3,[1,2,4,8]],[4,[8,16]],[6,[8,16]]];
	const sizes=[[1,1],[3,5],[17,9],[33,7]];
	let seed=1;
	for(const [type,depths] of types)for(const depth of depths)for(const interlace of [0,1])for(const [w,h] of sizes){
		const channels=type===2?3:type===4?2:type===6?4:1;
		seed++;
		const base=`png-t${type}-d${depth}-i${interlace}-${w}x${h}`;
		if(type===3){
			const n=1<<depth,entries=Math.min(n,7+seed%5);
			const palette=[];const r=rng(seed*7);for(let i=0;i<3*Math.min(n,entries);i++)palette.push(r()&255);
			const samples=samplesFor(w,h,depth,1,seed,n-1);
			const raw=imageData(samples,w,h,depth,1,interlace,seed);
			const plte=chunk('PLTE',palette);
			files[base]=png(ihdr(w,h,depth,3,interlace),plte,idat(raw),chunk('IEND',[]));
			files[base+'-trns']=png(ihdr(w,h,depth,3,interlace),plte,chunk('tRNS',Array.from({length:Math.min(3,entries)},(_,i)=>i*90)),idat(raw),chunk('IEND',[]));
			files[base+'-trns-opaque']=png(ihdr(w,h,depth,3,interlace),plte,chunk('tRNS',[255,255]),idat(raw),chunk('IEND',[]));
			continue;
		}
		const samples=samplesFor(w,h,depth,channels,seed);
		const raw=imageData(samples,w,h,depth,channels,interlace,seed);
		files[base]=png(ihdr(w,h,depth,type,interlace),idat(raw,2),chunk('IEND',[]));
		if(type===0||type===2){
			const key=samples[0][0];
			const trns=type===0?[key[0]>>8,key[0]&255]:key.flatMap(v=>[v>>8,v&255]);
			files[base+'-trns']=png(ihdr(w,h,depth,type,interlace),chunk('tRNS',trns),idat(raw),chunk('IEND',[]));
		}
	}
	// a tRNS key above the bit depth range, masked by png_do_expand
	{
		const s=[[[1],[0],[1]],[[0],[1],[0]]];
		const raw=imageData(s,3,2,1,1,0);
		files['png-gray1-trns-masked']=png(ihdr(3,2,1,0,0),chunk('tRNS',[0x12,0x03]),idat(raw),chunk('IEND',[]));
		const s8=[[[5,6,7],[8,9,10]]];
		const raw8=imageData(s8,2,1,8,3,0);
		files['png-rgb8-trns-masked']=png(ihdr(2,1,8,2,0),chunk('tRNS',[1,5,2,6,3,7]),idat(raw8),chunk('IEND',[]));
	}
	// palette indexes past num_palette expand to black (png_calloc palette)
	{
		const s=[[[0],[1],[5],[7]]];
		const raw=imageData(s,4,1,4,1,0);
		files['png-palette-index-past-plte']=png(ihdr(4,1,4,3,0),chunk('PLTE',[10,20,30,40,50,60]),idat(raw),chunk('IEND',[]));
		files['png-palette-trns-past']=png(ihdr(4,1,4,3,0),chunk('PLTE',[10,20,30,40,50,60]),chunk('tRNS',[7]),idat(raw),chunk('IEND',[]));
		// a 16 entry PLTE on a 1 bit image keeps two entries
		const s1=[[[0],[1]]];
		files['png-palette-plte-too-long']=png(ihdr(2,1,1,3,0),chunk('PLTE',Array.from({length:48},(_,i)=>i*5)),idat(imageData(s1,2,1,1,1,0)),chunk('IEND',[]));
	}
	// chunk handling
	const s=samplesFor(5,4,8,3,99),raw=imageData(s,5,4,8,3,0,2),head=ihdr(5,4,8,2,0);
	const key=[s[1][1][0],s[1][1][1],s[1][1][2]].flatMap(v=>[0,v]);
	files['png-chunk-ancillary-unknown']=png(head,chunk('vbOs',[1,2,3]),idat(raw),chunk('IEND',[]));
	files['png-chunk-gama-srgb']=png(head,chunk('gAMA',[0,0,0xb1,0x8f]),chunk('sRGB',[0]),idat(raw),chunk('IEND',[]));
	files['png-chunk-critical-unknown']=png(head,chunk('VBOS',[1]),idat(raw),chunk('IEND',[]));
	files['png-chunk-trns-bad-crc']=png(head,chunk('tRNS',key,{badCrc:true}),idat(raw),chunk('IEND',[]));
	files['png-chunk-trns-after-idat']=png(head,idat(raw),chunk('tRNS',key),chunk('IEND',[]));
	files['png-chunk-trns-twice']=png(head,chunk('tRNS',key),chunk('tRNS',[0,1,0,2,0,3]),idat(raw),chunk('IEND',[]));
	files['png-chunk-trns-wrong-length']=png(head,chunk('tRNS',[0,1]),idat(raw),chunk('IEND',[]));
	files['png-chunk-idat-bad-crc']=png(head,chunk('IDAT',[...deflateSync(Uint8Array.from(raw))],{badCrc:true}),chunk('IEND',[]));
	files['png-chunk-ihdr-bad-crc']=png(chunk('IHDR',[...u32(5),...u32(4),8,2,0,0,0],{badCrc:true}),idat(raw),chunk('IEND',[]));
	files['png-chunk-iend-bad-crc']=png(head,idat(raw),chunk('IEND',[],{badCrc:true}));
	files['png-chunk-iend-data']=png(head,idat(raw),chunk('IEND',[1,2]));
	files['png-chunk-no-iend']=png(head,idat(raw));
	files['png-chunk-idat-split-many']=png(head,idat(raw,9),chunk('IEND',[]));
	files['png-chunk-idat-zero-after']=png(head,idat(raw),chunk('IDAT',[]),chunk('IEND',[]));
	files['png-chunk-idat-after-other']=png(head,idat(raw),chunk('tEXt',[...Buffer.from('a\0b')]),chunk('IDAT',[...deflateSync(Uint8Array.from([0,1,2]))]),chunk('IEND',[]));
	files['png-chunk-idat-split-by-text']=(()=>{const z=[...deflateSync(Uint8Array.from(raw))],h=z.length>>1;return png(head,chunk('IDAT',z.slice(0,h)),chunk('tEXt',[...Buffer.from('a\0b')]),chunk('IDAT',z.slice(h)),chunk('IEND',[]));})();
	files['png-chunk-zlib-trailing-junk']=png(head,chunk('IDAT',[...deflateSync(Uint8Array.from(raw)),9,9,9]),chunk('IEND',[]));
	files['png-chunk-zlib-no-adler']=(()=>{const z=[...deflateSync(Uint8Array.from(raw))];return png(head,chunk('IDAT',z.slice(0,-4)),chunk('IEND',[]));})();
	files['png-chunk-zlib-bad-adler']=(()=>{const z=[...deflateSync(Uint8Array.from(raw))];z[z.length-1]^=1;return png(head,chunk('IDAT',z),chunk('IEND',[]));})();
	files['png-chunk-too-much-data']=png(head,idat([...raw,0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]),chunk('IEND',[]));
	files['png-chunk-not-enough-data']=png(head,idat(raw.slice(0,raw.length-3)),chunk('IEND',[]));
	files['png-chunk-bad-filter']=(()=>{const r=[...raw];r[0]=7;return png(head,idat(r),chunk('IEND',[]));})();
	files['png-chunk-bad-depth']=png(ihdr(5,4,4,2,0),idat(raw),chunk('IEND',[]));
	files['png-chunk-bad-interlace']=png(ihdr(5,4,8,2,2),idat(raw),chunk('IEND',[]));
	files['png-chunk-zero-width']=png(ihdr(0,4,8,2,0),idat(raw),chunk('IEND',[]));
	files['png-chunk-plte-missing']=png(ihdr(2,1,8,3,0),idat([0,0,0]),chunk('IEND',[]));
	files['png-chunk-plte-after-idat']=png(ihdr(2,1,8,3,0),chunk('PLTE',[1,2,3]),idat([0,0,0]),chunk('PLTE',[4,5,6]),chunk('IEND',[]));
	files['png-chunk-plte-in-gray']=png(ihdr(2,1,8,0,0),chunk('PLTE',[1,2,3]),idat([0,7,9]),chunk('IEND',[]));
	files['png-chunk-plte-bad-crc-rgb']=png(head,chunk('PLTE',[1,2,3],{badCrc:true}),idat(raw),chunk('IEND',[]));
	files['png-chunk-plte-bad-crc-palette']=png(ihdr(2,1,8,3,0),chunk('PLTE',[1,2,3],{badCrc:true}),idat([0,0,0]),chunk('IEND',[]));
	files['png-chunk-bad-name']=png(head,chunk('vb1s',[1]),idat(raw),chunk('IEND',[]));
	files['png-chunk-truncated-chunk']=png(head,idat(raw)).slice(0,-5);
	files['png-not-png']=Uint8Array.from([137,80,78,71,1,2,3,4,5,6]);
	return files;
}

// GIF LZW encoder (variable code size, optional clear codes)
function lzwEncode(indexes,minCodeSize,{clearEvery=0}={}){
	const clear=1<<minCodeSize,eoi=clear+1;
	let codeSize=minCodeSize+1,next=eoi+1,dict=new Map(),bits=0,acc=0;const out=[];
	const emit=c=>{acc|=c<<bits;bits+=codeSize;while(bits>=8){out.push(acc&255);acc>>>=8;bits-=8;}};
	const reset=()=>{dict=new Map();codeSize=minCodeSize+1;next=eoi+1;};
	emit(clear);
	let w=-1,count=0;
	for(const k of indexes){
		if(clearEvery&&++count%clearEvery===0&&w>=0){emit(w);emit(clear);reset();w=-1;}
		if(w<0){w=k;continue;}
		const key=w*4096+k;
		if(dict.has(key)){w=dict.get(key);continue;}
		emit(w);
		if(next<4096){dict.set(key,next++);if(next>(1<<codeSize)&&codeSize<12)codeSize++;}
		w=k;
	}
	if(w>=0)emit(w);
	emit(eoi);
	if(bits>0)out.push(acc&255);
	return out;
}
const le16=v=>[v&255,v>>8];
const blocks=data=>{const out=[];for(let i=0;i<data.length;i+=255){const b=data.slice(i,i+255);out.push(b.length,...b);}out.push(0);return out;};
function gifFrame({x=0,y=0,w,h,indexes,minCodeSize,localPalette,interlace=false,gce,clearEvery}){
	const out=[];
	if(gce)out.push(0x21,0xf9,4,(gce.disposal??0)<<2|(gce.transparent!==undefined?1:0),...le16(gce.delay??0),gce.transparent??0,0);
	let flags=interlace?0x40:0;
	if(localPalette){const n=Math.log2(localPalette.length/3)-1;flags|=0x80|n;}
	out.push(0x2c,...le16(x),...le16(y),...le16(w),...le16(h),flags);
	if(localPalette)out.push(...localPalette);
	let order=indexes;
	if(interlace){
		const rows=[];for(let r=0;r<h;r+=8)rows.push(r);for(let r=4;r<h;r+=8)rows.push(r);for(let r=2;r<h;r+=4)rows.push(r);for(let r=1;r<h;r+=2)rows.push(r);
		order=rows.flatMap(r=>indexes.slice(r*w,r*w+w));
	}
	out.push(minCodeSize,...blocks(lzwEncode(order,minCodeSize,{clearEvery})));
	return out;
}
function gif({w,h,globalPalette,version='89a',frames,extensions=[]}){
	const out=[...Buffer.from('GIF'+version,'latin1'),...le16(w),...le16(h)];
	if(globalPalette){const n=Math.log2(globalPalette.length/3)-1;out.push(0x80|0x70|n,0,0,...globalPalette);}
	else out.push(0x70,0,0);
	for(const e of extensions)out.push(...e);
	for(const f of frames)out.push(...gifFrame(f));
	out.push(0x3b);
	return Uint8Array.from(out);
}
const paletteOf=(n,seed)=>{const r=rng(seed);return Array.from({length:3*n},()=>r()&255);};
const indexesOf=(n,count,seed)=>{const r=rng(seed);return Array.from({length:count},()=>r()%n);};

export function gifCorpus(){
	const files={};
	let seed=500;
	for(const bits of [1,2,3,4,5,6,7,8])for(const interlace of [false,true])for(const [w,h] of [[1,1],[7,3],[19,13]]){
		seed++;
		const n=1<<bits,min=Math.max(2,bits);
		files[`gif-bits${bits}-i${+interlace}-${w}x${h}`]=gif({w,h,globalPalette:paletteOf(n,seed),frames:[{w,h,minCodeSize:min,interlace,indexes:indexesOf(n,w*h,seed)}]});
	}
	const pal=paletteOf(16,7),idx=indexesOf(16,12*10,8);
	files['gif-transparent']=gif({w:12,h:10,globalPalette:pal,frames:[{w:12,h:10,minCodeSize:4,indexes:idx,gce:{transparent:3}}]});
	files['gif-local-palette']=gif({w:12,h:10,frames:[{w:12,h:10,minCodeSize:4,indexes:idx,localPalette:paletteOf(16,9)}]});
	files['gif-local-over-global']=gif({w:12,h:10,globalPalette:pal,frames:[{w:12,h:10,minCodeSize:4,indexes:idx,localPalette:paletteOf(4,10).concat(paletteOf(12,11))}]});
	files['gif-offset-partial']=gif({w:12,h:10,globalPalette:pal,frames:[{x:8,y:6,w:9,h:7,minCodeSize:4,indexes:indexesOf(16,63,12)}]});
	files['gif-small-frame']=gif({w:12,h:10,globalPalette:pal,frames:[{x:2,y:3,w:4,h:2,minCodeSize:4,indexes:indexesOf(16,8,13)}]});
	files['gif-two-frames']=gif({w:12,h:10,globalPalette:pal,frames:[{w:6,h:5,minCodeSize:4,indexes:indexesOf(16,30,14),gce:{disposal:2,delay:5}},{w:12,h:10,minCodeSize:4,indexes:idx}]});
	files['gif-loop-and-comment']=gif({w:12,h:10,globalPalette:pal,extensions:[[0x21,0xff,11,...Buffer.from('NETSCAPE2.0'),3,1,0,0,0],[0x21,0xfe,5,...Buffer.from('hello'),0]],frames:[{w:12,h:10,minCodeSize:4,indexes:idx}]});
	files['gif-87a']=gif({w:12,h:10,globalPalette:pal,version:'87a',frames:[{w:12,h:10,minCodeSize:4,indexes:idx}]});
	files['gif-clear-codes']=gif({w:40,h:30,globalPalette:paletteOf(256,15),frames:[{w:40,h:30,minCodeSize:8,indexes:indexesOf(256,1200,16),clearEvery:97}]});
	files['gif-long-runs']=gif({w:64,h:64,globalPalette:pal,frames:[{w:64,h:64,minCodeSize:4,indexes:Array.from({length:4096},(_,i)=>(i>>7)&15)}]});
	files['gif-gce-after-frame']=(()=>{const g=[...gif({w:12,h:10,globalPalette:pal,frames:[{w:12,h:10,minCodeSize:4,indexes:idx}]})];g.splice(g.length-1,0,0x21,0xf9,4,1,0,0,5,0);return Uint8Array.from(g);})();
	const whole=gif({w:12,h:10,globalPalette:pal,frames:[{w:12,h:10,minCodeSize:4,indexes:idx}]});
	files['gif-truncated-data']=whole.slice(0,whole.length-30);
	files['gif-truncated-header']=whole.slice(0,10);
	files['gif-no-terminator']=whole.slice(0,whole.length-1);
	files['gif-no-colormap']=gif({w:12,h:10,frames:[{w:12,h:10,minCodeSize:4,indexes:idx}]});
	files['gif-bad-version']=gif({w:12,h:10,globalPalette:pal,version:'90a',frames:[{w:12,h:10,minCodeSize:4,indexes:idx}]});
	files['gif-zero-size']=gif({w:0,h:10,globalPalette:pal,frames:[{w:12,h:10,minCodeSize:4,indexes:idx}]});
	files['gif-bad-code-size']=(()=>{const g=[...whole],at=13+48+10;g[at]=12;return Uint8Array.from(g);})();
	files['gif-no-frames']=Uint8Array.from([...whole.slice(0,13+48),0x3b]);
	files['gif-junk-before-frame']=(()=>{const g=[...whole];g.splice(13+48,0,0x00,0x11,0x22);return Uint8Array.from(g);})();
	return files;
}
