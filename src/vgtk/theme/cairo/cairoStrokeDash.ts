// Cairo 1.18.7, src/cairo-gstate.c, cairo-stroke-dash.c.
// Copyright 2002 University of Southern California, 2005 Red Hat, Inc.
// LGPL-2.1-only OR MPL-1.1, see adjacent license files.
export interface DashPattern{dashes:readonly number[];offset:number}
const fixedError=1/512;

// _cairo_gstate_set_dash. Preserve the interior-zero coalescing and
// native degenerate off-length threshold, then normalize the offset.
export function normalizeDash(input:readonly number[],offset:number):DashPattern{
	if(!input.length)return {dashes:[],offset:0};
	const dashes:number[]=[];
	let total=0,onTotal=0,offTotal=0;
	for(let i=0;i<input.length;i++){
		if(input[i]<0)throw RangeError('Invalid Cairo dash');
		if(input[i]===0&&i>0&&i<input.length-1){
			if(input[++i]<0)throw RangeError('Invalid Cairo dash');
			dashes[dashes.length-1]+=input[i];
		}else dashes.push(input[i]);
		if(input[i]){
			total+=input[i];if(i&1)offTotal+=input[i];else onTotal+=input[i];
		}
	}
	if(total===0)throw RangeError('Invalid Cairo dash');
	if(dashes.length&1){total*=2;onTotal+=offTotal;}
	if(total-onTotal<fixedError)return {dashes:[],offset:0};
	offset%=total;if(offset<0)offset+=total;if(offset<=0)offset=0;
	return {dashes,offset};
}

// _cairo_stroker_dash_init, _cairo_stroker_dash_start,
// _cairo_stroker_dash_step. Do not skip a zero-length leading dash:
// round caps render it, and the initial phase is observable.
export class CairoStrokeDash{
	index=0;on=true;startsOn=true;remain=0;
	constructor(readonly pattern:DashPattern){this.start();}
	get dashed():boolean{return this.pattern.dashes.length!==0;}
	start():void{
		if(!this.dashed)return;
		const {dashes}=this.pattern;
		let offset=this.pattern.offset,on=true,i=0;
		while(offset>0&&offset>=dashes[i]){
			offset-=dashes[i];on=!on;if(++i===dashes.length)i=0;
		}
		this.index=i;this.on=this.startsOn=on;this.remain=dashes[i]-offset;
	}
	step(length:number):void{
		this.remain-=length;
		if(this.remain<fixedError){
			if(++this.index===this.pattern.dashes.length)this.index=0;
			this.on=!this.on;this.remain+=this.pattern.dashes[this.index];
		}
	}
}
