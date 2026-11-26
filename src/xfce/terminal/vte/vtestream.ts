// VTE 0.76.6 src/vtestream.h interface, logical byte stream.
// Copyright (C) 2009, 2010 Red Hat, Inc.
// SPDX-License-Identifier: LGPL-3.0-or-later
// The JS backing is memory, not the upstream encrypted/compressed file.
// Compression, file-backed eviction and vtestream-file/base internals pending.
export class ByteStream {
	private storage = new Uint8Array(0);
	private start = 0;
	private end = 0;
	private origin = 0;

	reset(offset: number): void {
		this.start=this.end=this.origin=offset;
		this.storage=new Uint8Array(0);
	}
	read(offset: number, len: number): Uint8Array | undefined {
		if(offset<this.start || offset+len>this.end)
			return undefined;
		return this.storage.subarray(offset-this.origin,offset-this.origin+len);
	}
	append(data: Uint8Array): void {
		if(this.end-this.origin+data.length>this.storage.length) {
			const len=this.end-this.start;
			const next=new Uint8Array(Math.max(128,this.storage.length*2,len+data.length));
			next.set(this.storage.subarray(this.start-this.origin,this.end-this.origin));
			this.storage=next;
			this.origin=this.start;
		}
		this.storage.set(data,this.end-this.origin);
		this.end+=data.length;
	}
	truncate(offset: number): void {
		if(offset<this.start || offset>this.end)
			throw new RangeError('stream truncation outside range');
		this.end=offset;
	}
	advanceTail(offset: number): void {
		if(offset<this.start || offset>this.end)
			throw new RangeError('stream tail outside range');
		this.start=offset;
		// Reclaim old capacity on large scrollback jumps.
		if(this.start-this.origin>this.storage.length/2) {
			const next=new Uint8Array(Math.max(128,this.end-this.start));
			next.set(this.storage.subarray(this.start-this.origin,this.end-this.origin));
			this.storage=next;
			this.origin=this.start;
		}
	}
	tail(): number { return this.start; }
	head(): number { return this.end; }
}
