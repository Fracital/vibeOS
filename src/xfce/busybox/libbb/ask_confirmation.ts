// BusyBox 1.37.0 libbb/ask_confirmation.c (GPL-2.0-or-later).
// Copyright (C) 2003 Manuel Novoa III.
import {fflush,getc,stdin,type FILE} from '../runtime/stdio.ts';
export function bb_ask_y_confirmation_FILE(fp:FILE):boolean{
	let first=0;
	fflush(null);
	for(let c;(c=getc(fp))!==-1&&c!==10;){
		if(first===0&&c!==32&&c!==9)first=c|0x20;
	}
	return first===121;
}
export const bb_ask_y_confirmation=()=>bb_ask_y_confirmation_FILE(stdin);
