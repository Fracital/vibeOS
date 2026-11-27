// VTE 0.76.6 src/tabstops.hh.
// Copyright (C) 2018 Christian Persch
// SPDX-License-Identifier: LGPL-3.0-or-later
// wasm unsigned long is 32 bits; typed arrays preserve its bit layout.
export class Tabstops {
	static readonly npos=0xffffffff;
	private mSize=0;
	private mCapacity=0;
	private mStorage=new Uint32Array(0);

	private bits(): number {return 32;}
	private block(pos: number): number {return Math.floor(pos/this.bits());}
	private blockFirst(pos: number): number {return (pos&~(this.bits()-1))>>>0;}
	private mask(pos: number): number {return (1<<(pos&(this.bits()-1)))>>>0;}
	private maskLower(pos: number): number {return (~(this.mask(pos)|(this.mask(pos)-1)))>>>0;}
	private maskUpper(pos: number): number {return (this.mask(pos)-1)>>>0;}

	private nextPosition(pos: number): number {
		let b=this.block(pos);
		let v=(this.mStorage[b]&this.maskLower(pos))>>>0;
		if(v!==0)return b*this.bits()+31-Math.clz32(v&-v);
		while(++b<this.mCapacity) {
			v=this.mStorage[b];
			if(v!==0)return b*this.bits()+31-Math.clz32(v&-v);
		}
		return Tabstops.npos;
	}
	private previousPosition(pos: number): number {
		let b=this.block(pos);
		let v=(this.mStorage[b]&this.maskUpper(pos))>>>0;
		if(v!==0)return (b+1)*this.bits()-Math.clz32(v)-1;
		while(b>0) {
			v=this.mStorage[--b];
			if(v!==0)return (b+1)*this.bits()-Math.clz32(v)-1;
		}
		return Tabstops.npos;
	}

	constructor(size=80,setDefault=true,tabWidth=8) {this.resize(size,setDefault,tabWidth);}
	size(): number {return this.mSize;}
	resize(size: number,setDefault=true,tabWidth=8): void {
		const newCapacity=(Math.ceil(size/32)+1)&~1;
		if(newCapacity>this.mCapacity) {
			const next=new Uint32Array(newCapacity);
			next.set(this.mStorage.subarray(0,this.mCapacity));
			this.mStorage=next;
		}
		if(size>this.mSize) {
			let b=this.block(this.mSize);
			this.mStorage[b]&=this.maskUpper(this.mSize);
			while(++b<newCapacity)this.mStorage[b]=0;
		}
		const oldSize=this.mSize;
		this.mSize=size;
		this.mCapacity=newCapacity;
		if(setDefault) {
			const r=oldSize%tabWidth;
			const start=r?oldSize+tabWidth-r:oldSize;
			for(let i=start;i<this.mSize;i+=tabWidth)this.set(i);
		}
	}
	clear(): void {this.mStorage.fill(0,0,this.mCapacity);}
	reset(tabWidth=8): void {
		this.clear();
		for(let i=0;i<this.mSize;i+=tabWidth)this.set(i);
	}
	set(pos: number): void {this.mStorage[this.block(pos)]|=this.mask(pos);}
	unset(pos: number): void {this.mStorage[this.block(pos)]&=~this.mask(pos);}
	get(pos: number): boolean {return Boolean(this.mStorage[this.block(pos)]&this.mask(pos));}
	getNext(pos: number,count=1,endpos=Tabstops.npos): number {
		while(count-- && pos<this.mSize && pos<endpos)pos=this.nextPosition(pos);
		return pos<endpos?pos:endpos;
	}
	getPrevious(pos: number,count=1,endpos=Tabstops.npos): number {
		while(count-- && pos!==Tabstops.npos && (endpos===Tabstops.npos||pos>endpos))
			pos=this.previousPosition(pos);
		return pos!==Tabstops.npos && (endpos===Tabstops.npos||pos>endpos)?pos:endpos;
	}
}
