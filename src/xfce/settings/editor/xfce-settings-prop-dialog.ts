// xfce4-settings/xfce4-settings-editor/xfce-settings-prop-dialog.c
// aacc6077e924fc0947b906b5a45e1d86526bb6a1, (c) 2012 Nick Schermer.
// SPDX-License-Identifier: GPL-2.0-only
// Non-UI validation and typed value conversion. Use exact integer text rather
// than losing 64-bit values through JavaScript Number. UI follows separately.
import type { Variant } from '../../../vgtk/platform';
export const valueTypes=[
	{label:'Empty',signature:''},{label:'String',signature:'s'},{label:'Boolean',signature:'b'},
	{label:'Int',signature:'i'},{label:'Double',signature:'d'},{label:'Unsigned Int',signature:'u'},
	{label:'Int64',signature:'x'},{label:'Unsigned Int64',signature:'t'}
] as const;
export type PropertyType=typeof valueTypes[number]['signature'];
// Same property-name grammar as xfconf/xfconf-backend.c (validated again by daemon).
export function propertyValidationError(path:string):string|undefined{
	if(!path.startsWith('/'))return "Property names must start with a '/' character";
	if(path==='/')return "The root element ('/') is not a valid property name";
	for(let i=1;i<path.length;i++){
		if(!/[A-Za-z0-9_{}<>|,\[\].:/-]/.test(path[i]))return "Property names can only include the ASCII characters A-Z, a-z, 0-9, '_', '-', ':', '.', ',', '[', ']', '{', '}', '<' and '>', as well as '/' as a separator";
		if(path[i]==='/'&&path[i-1]==='/')return "Property names cannot have two or more consecutive '/' characters";
	}
	if(path.endsWith('/'))return "Property names cannot end with a '/' character";
	return undefined;
}
const bounds:Record<string,[bigint,bigint]>={i:[-2147483648n,2147483647n],u:[0n,4294967295n],x:[-(1n<<63n),(1n<<63n)-1n],t:[0n,(1n<<64n)-1n]};
export function propertyValue(signature:PropertyType,input:string|boolean):Variant|undefined{
	if(signature==='')return undefined;
	if(signature==='s'){if(typeof input!=='string')throw TypeError('Expected string');return {signature,value:input};}
	if(signature==='b'){if(typeof input!=='boolean')throw TypeError('Expected boolean');return {signature,value:input};}
	if(typeof input!=='string')throw TypeError('Expected numeric text');
	if(signature==='d'){
		if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(input.trim())||!Number.isFinite(Number(input)))throw Error('Invalid double');
		return {signature,value:Number(input)};
	}
	if(!bounds[signature]||!/^[-+]?\d+$/.test(input.trim()))throw Error('Invalid integer');
	const n=BigInt(input),[min,max]=bounds[signature];
	if(n<min||n>max)throw RangeError('Integer out of range');
	return {signature,value:signature==='x'||signature==='t'?n:Number(n)};
}
