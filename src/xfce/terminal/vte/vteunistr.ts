// VTE 0.76.6 src/vteunistr.cc and vteunistr.h.
// Copyright (C) 2008 Red Hat, Inc. Author: Behdad Esfahbod.
// SPDX-License-Identifier: LGPL-3.0-or-later
// GHashTable hash/equal are replaced by the equivalent pair key in Map.
export const UNISTR_START = 0x80000000;
type Decomp = { prefix: number; suffix: number };
let unistrNext = UNISTR_START + 1;
const unistrDecomp: Decomp[] = [{prefix:0,suffix:0}];
const unistrComp = new Map<string,number>();
const decomp = (s: number) => unistrDecomp[s-UNISTR_START];

export function appendUnichar(s: number, c: number): number {
	const key = s+':'+c;
	let ret = unistrComp.get(key) ?? 0;
	if (!ret) {
		if (strlen(s)>10 || unistrNext-UNISTR_START>100000)
			return s;
		ret=unistrNext++;
		unistrDecomp.push({prefix:s,suffix:c});
		unistrComp.set(key,ret);
	}
	return ret;
}
export function appendUnistr(s: number, t: number): number {
	if (s>=unistrNext || t>=unistrNext)
		return s;
	if (t>=UNISTR_START) {
		s=appendUnistr(s,decomp(t).prefix);
		return appendUnichar(s,decomp(t).suffix);
	}
	return appendUnichar(s,t);
}
export function getBase(s: number): number {
	if (s>=unistrNext)
		return s;
	while(s>=UNISTR_START)
		s=decomp(s).prefix;
	return s;
}
export function appendToGunichars(s: number, a: number[]): void {
	if(s>=UNISTR_START) {
		const d=decomp(s);
		appendToGunichars(d.prefix,a);
		s=d.suffix;
	}
	a.push(s);
}
export function replaceBase(s: number, c: number): number {
	if(s>=unistrNext || getBase(s)===c)
		return s;
	const a: number[]=[];
	appendToGunichars(s,a);
	s=c;
	for(let i=1;i<a.length;i++)
		s=appendUnichar(s,a[i]);
	return s;
}
export function appendToString(s: number): string {
	if(s>=unistrNext)
		return '';
	if(s>=UNISTR_START) {
		const d=decomp(s);
		return appendToString(d.prefix)+String.fromCodePoint(d.suffix);
	}
	return String.fromCodePoint(s);
}
export function strlen(s: number): number {
	let len=1;
	if(s>=unistrNext)
		return len;
	while(s>=UNISTR_START) {
		s=decomp(s).prefix;
		len++;
	}
	return len;
}
