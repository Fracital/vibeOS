// GNU coreutils 9.7 lib/randperm.c (GPL-3.0-or-later).
// Copyright (C) 2006-2025 Free Software Foundation, Inc. Written by Paul Eggert.
import type { RandintSource } from './randint';
const SIZE_MAX=0xffffffffffffffffn;
export function randperm_bound(h:bigint,n:bigint):bigint{
	const lg_n=BigInt(n===0n?1:n.toString(2).length+1);
	const ar=lg_n*h;
	return ar>SIZE_MAX?SIZE_MAX:ar/8n+(ar%8n===0n?0n:1n);
}
function swap(v:bigint[],i:number,j:number):void{const t=v[i];v[i]=v[j];v[j]=t;}
// sparse_swap: JS Map replaces the upstream sparse hash table.
function sparse_swap(sv:Map<bigint,bigint>,v:bigint[],i:bigint,j:bigint):void{
	const v1=sv.get(i)??i,v2=sv.get(j)??j;
	sv.set(i,v2);sv.set(j,v1);v[Number(i)]=v2;
}
export async function randperm_new(r:RandintSource,h:bigint,n:bigint):Promise<bigint[]>{
	if(h===0n)return [];
	if(h===1n)return [await r.choose(n)];
	const sparse=n>=131072n&&n/h>=32n;
	const sv=new Map<bigint,bigint>();
	const v=sparse?new Array<bigint>(Number(h)):Array.from({length:Number(n)},(_,i)=>BigInt(i));
	for(let i=0n;i<h;i++){
		const j=i+await r.choose(n-i);
		if(sparse)sparse_swap(sv,v,i,j);else swap(v,Number(i),Number(j));
	}
	v.length=Number(h);return v;
}
