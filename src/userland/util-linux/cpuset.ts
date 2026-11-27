// util-linux 2.41.5 lib/cpuset.c. LGPL-2.1-or-later.
// Copyright (C) 2010 Karel Zak.
export function cpulist_create(cpus:ReadonlySet<number>):string {
 const values=[...cpus].sort((a,b)=>a-b),out:string[]=[];
 for(let i=0;i<values.length;i++){let j=i;while(j+1<values.length&&values[j+1]===values[j]+1)j++;
  out.push(j-i>1?values[i]+'-'+values[j]:values.slice(i,j+1).join(','));i=j;}
 return out.join(',');
}
export function cpumask_create(cpus:ReadonlySet<number>):string{let n=0n;for(const c of cpus)n|=1n<<BigInt(c);return n.toString(16);}
export function cpumask_parse(input:string,max:number):Set<number>|null{
 const out=new Set<number>(),s=input.replace(/^0x/,'');let cpu=0;
 for(let i=s.length-1;i>=0;i--){if(s[i]===',')i--;const c=s[i];if(!c||!/^[0-9a-f]$/i.test(c))return null;const n=parseInt(c,16);
  for(let bit=0;bit<4;bit++)if(cpu+bit<max&&(n&(1<<bit)))out.add(cpu+bit);cpu+=4;
 }return out;
}
export function cpulist_parse(input:string,max:number):Set<number>|null{
 const out=new Set<number>();
 for(const part of input.split(',')){const m=/^(\d+)(?:-(\d+)(?::(\d+))?)?$/.exec(part);if(!m)return null;
  const a=Number(m[1]),b=Number(m[2]??m[1]),s=Number(m[3]??'1');if(![a,b,s].every(Number.isSafeInteger)||a>b||s<1)return null;
  for(let i=a;i<=b&&i<max;i+=s)out.add(i);
 }return out;
}
