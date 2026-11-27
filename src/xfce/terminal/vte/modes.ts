// VTE 0.76.6 src/modes.hh.
// Copyright (C) 2018 Christian Persch
// SPDX-License-Identifier: LGPL-3.0-or-later
import { ECMAModes, PrivateModes } from './modes-tables.ts';
export const UNKNOWN=-3, ALWAYS_SET=-2, ALWAYS_RESET=-1;
type ModeTable=readonly (readonly [string,number,boolean|null])[];
function setBool(modes: number,shift: number,value: boolean): number {
	return (value?modes|(1<<shift):modes&~(1<<shift))>>>0;
}
function getBool(modes: number,shift: number): boolean {return Boolean((modes>>>shift)&1);}

export class Base {
	private modes=0;
	private defaultModes=0;
	private readonly byName=new Map<string,number>();
	private readonly byParam=new Map<number,number>();
	private readonly names: string[]=[];
	constructor(table: ModeTable,defaults: readonly string[]) {
		for(const [name,param,fixed] of table) {
			const bit=fixed===null?this.names.length:fixed?ALWAYS_SET:ALWAYS_RESET;
			this.byName.set(name,bit);
			this.byParam.set(param,bit);
			if(fixed===null)this.names.push(name);
		}
		for(const name of defaults)this.defaultModes=setBool(this.defaultModes,this.byName.get(name)!,true);
		this.modes=this.defaultModes;
	}
	set(bit: number,value: boolean): void {this.modes=setBool(this.modes,bit,value);}
	get(bit: number): boolean {return getBool(this.modes,bit);}
	setModes(value: number): void {this.modes=value>>>0;}
	getModes(): number {return this.modes;}
	reset(): void {this.setModes(this.defaultModes);}
	modeFromParam(param: number): number {return this.byParam.get(param)??UNKNOWN;}
	modeToString(bit: number): string {
		switch(bit){case UNKNOWN:return 'UNKNOWN';case ALWAYS_SET:return 'ALWAYS_SET';case ALWAYS_RESET:return 'ALWAYS_RESET';}
		return this.names[bit]??'INVALID';
	}
	enabled(name: string): boolean {
		const bit=this.byName.get(name)??UNKNOWN;
		return bit===ALWAYS_SET || (bit>=0&&this.get(bit));
	}
	setNamed(name: string,value: boolean): void {
		const bit=this.byName.get(name)??UNKNOWN;
		if(bit>=0)this.set(bit,value);
	}
	report(param: number): number {
		const bit=this.modeFromParam(param);
		switch(bit){case UNKNOWN:return 0;case ALWAYS_SET:return 3;case ALWAYS_RESET:return 4;}
		return this.get(bit)?1:2;
	}
}
export class ECMA extends Base {
	constructor(){super(ECMAModes,['BDSM']);}
}
export class Private extends Base {
	private savedModes=0;
	constructor(){super(PrivateModes,['DEC_AUTOWRAP','DEC_TEXT_CURSOR','VTE_BIDI_SWAP_ARROW_KEYS',
		'XTERM_ALTBUF_SCROLL','XTERM_META_SENDS_ESCAPE','XTERM_SIXEL_PRIVATE_COLOR_REGISTERS']);}
	pushSaved(mode: number): void {this.savedModes=setBool(this.savedModes,mode,this.get(mode));}
	popSaved(mode: number): boolean {
		const was=getBool(this.savedModes,mode);
		this.savedModes=setBool(this.savedModes,mode,false);
		return was;
	}
	clearSaved(): void {this.savedModes=0;}
}
