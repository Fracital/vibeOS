// GVDB resource value reader: gvdb-reader.c and gio/gresource.c do_lookup.
// Only the GResource (uuay) schema is accepted, not general GVariant values.
// Copyright (c) 2010 Codethink Limited (GVDB format)
// SPDX-License-Identifier: LGPL-2.1-or-later
export class GResource {
	private readonly view:DataView;
	private readonly items:number;
	private readonly count:number;
	private readonly buckets:number;
	private readonly bloomWords:number;
	private readonly bloomShift:number;
	private readonly bloomStart:number;
	private readonly bucketStart:number;
	constructor(private readonly bytes:Uint8Array){
		this.view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
		const signature=new TextDecoder().decode(bytes.subarray(0,8));
		if(bytes.length<24||(signature!=='GVariant'&&signature!=='raVGtnai')||this.u32(8)!==0)throw Error('Invalid GVDB header');
		const start=this.u32(16),end=this.u32(20);
		this.bounds(start,end,4);
		if(end-start<8)throw Error('Invalid GVDB hash header');
		const bloom=this.u32(start);
		this.bloomWords=bloom&0x07ffffff;this.bloomShift=bloom>>>27;
		this.buckets=this.u32(start+4);
		this.bloomStart=start+8;
		this.bucketStart=this.bloomStart+4*this.bloomWords;
		this.items=this.bucketStart+4*this.buckets;
		if(this.items>end||(end-this.items)%24)throw Error('Invalid GVDB hash items');
		this.count=(end-this.items)/24;
	}
	private u32(at:number){return this.view.getUint32(at,true);}
	private bounds(start:number,end:number,alignment=1){
		if(start>end||end>this.bytes.length||start%alignment)throw Error('Invalid GVDB pointer');
	}
	private key(item:number):Uint8Array{
		const start=this.u32(item+8),size=this.view.getUint16(item+12,true);
		this.bounds(start,start+size);return this.bytes.subarray(start,start+size);
	}
	private checkName(item:number,key:Uint8Array):boolean{
		let end=key.length;
		for(let depth=0;depth<=this.count;depth++){
			const name=this.key(item);end-=name.length;
			if(end<0)return false;
			for(let i=0;i<name.length;i++)if(name[i]!==key[end+i])return false;
			const parent=this.u32(item+4);
			if(end===0&&parent===0xffffffff)return true;
			if(parent>=this.count||!name.length)return false;
			item=this.items+parent*24;
		}
		return false;
	}
	private lookup(path:string):number|undefined{
		if(!this.buckets||!this.count)return;
		const key=new TextEncoder().encode(path);
		let hash=5381;
		for(const byte of key)hash=(Math.imul(hash,33)+(byte<128?byte:byte-256))>>>0;
		if(this.bloomWords){
			const word=this.u32(this.bloomStart+4*((hash>>>5)%this.bloomWords));
			const mask=((1<<(hash&31))|(1<<((hash>>>this.bloomShift)&31)))>>>0;
			if(((word&mask)>>>0)!==mask)return;
		}
		const bucket=hash%this.buckets,start=this.u32(this.bucketStart+4*bucket);
		const end=bucket===this.buckets-1?this.count:Math.min(this.count,this.u32(this.bucketStart+4*(bucket+1)));
		for(let n=start;n<end;n++){
			const item=this.items+n*24;
			if(this.u32(item)===hash&&this.bytes[item+14]===118&&this.checkName(item,key))return item;
		}
	}
	async read(path:string):Promise<Uint8Array|undefined>{
		if(path.endsWith('/'))path=path.slice(0,-1);
		const item=this.lookup(path);
		if(item===undefined)return;
		const start=this.u32(item+16),end=this.u32(item+20);
		this.bounds(start,end,8);
		// GVariant variant serialization: child data, NUL, child type.
		if(end-start<15||new TextDecoder().decode(this.bytes.subarray(end-7,end))!=='\0(uuay)')throw Error('Invalid GResource variant');
		const size=this.u32(start),flags=this.u32(start+4);
		const data=this.bytes.subarray(start+8,end-7);
		if(flags===0){
			if(data.length!==size+1||data[size]!==0)throw Error('Invalid GResource data size');
			return data.slice(0,size);
		}
		if(flags!==1)throw Error('Unsupported GResource flags');
		// GZlibDecompressor's ZLIB format, not gzip or raw deflate.
		const stream=new Blob([new Uint8Array(data)]).stream().pipeThrough(new DecompressionStream('deflate'));
		const reader=stream.getReader();const out=new Uint8Array(size);let at=0;
		try{
			for(;;){const result=await reader.read();if(result.done)break;
				if(at+result.value.length>size)throw Error('GResource decompressed size exceeded');
				out.set(result.value,at);at+=result.value.length;}
		}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
		if(at!==size)throw Error('Invalid GResource decompressed size');
		return out;
	}
}
