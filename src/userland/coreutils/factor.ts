// GNU coreutils 9.7 src/factor.c (GPL-3.0-or-later).
// Copyright (C) 1986-2025 Free Software Foundation, Inc.
// Arbitrary precision path: division, Miller-Rabin, Lucas proof, Pollard rho.
import {ancillary,quote,version,type CommandResult} from './common';
export interface FactorIO {read(n:number):Promise<Uint8Array>;write(s:string):Promise<void>;signal?:AbortSignal}
let cachedPrimes:bigint[]|null=null;
function getPrimes():bigint[]{
 if(cachedPrimes)return cachedPrimes;
 const list:bigint[]=[];
 for(let p=2;p<10000;p++){if(list.every(q=>q*q>p||BigInt(p)%q!==0n))list.push(BigInt(p));}
 cachedPrimes=list;
 return list;
}
const gcd=(a:bigint,b:bigint):bigint=>{a=a<0n?-a:a;while(b){const t=a%b;a=b;b=t;}return a;};
function powm(a:bigint,b:bigint,n:bigint):bigint{
 let r=1n;a%=n;while(b){if(b&1n)r=r*a%n;a=a*a%n;b>>=1n;}return r;
}
function millerrabin(n:bigint,a:bigint):boolean{
 if(a%n===0n)return true;
 let q=n-1n,k=0;while(!(q&1n)){q>>=1n;k++;}
 let x=powm(a,q,n);if(x===1n||x===n-1n)return true;
 while(--k>0){x=x*x%n;if(x===n-1n)return true;if(x===1n)return false;}return false;
}
class Factoring {
 private steps=0;
 private proven=new Map<bigint,boolean>();
 private signal?:AbortSignal;
 constructor(signal?:AbortSignal){this.signal=signal;}
 private async checkpoint():Promise<void>{
  if(this.signal?.aborted)throw Error('Interrupted');
  if(++this.steps%2048===0){await new Promise<void>(r=>setTimeout(r,0));if(this.signal?.aborted)throw Error('Interrupted');}
 }
 async prime_p(n:bigint):Promise<boolean>{
  const cached=this.proven.get(n);if(cached!==undefined)return cached;
  if(n<2n)return false;
  const primes=getPrimes();
  for(const p of primes){if(p*p>n)return true;if(n%p===0n)return false;}
  for(const a of [2n,3n,5n,7n,11n,13n,17n])if(!millerrabin(n,a)){this.proven.set(n,false);return false;}
  // The upstream proof factors n-1, then searches for a Lucas witness.
  const factors=[...new Set(await this.factor(n-1n))];
  for(const a of primes){
   await this.checkpoint();
   if(!millerrabin(n,a)){this.proven.set(n,false);return false;}
   if(factors.every(p=>powm(a,(n-1n)/p,n)!==1n)){this.proven.set(n,true);return true;}
  }
  // The C table is finite; extend the base search rather than accepting
  // an unproven probable prime.
  for(let a=primes[primes.length-1]+2n;a<n;a+=2n){
   await this.checkpoint();
   if(!millerrabin(n,a)){this.proven.set(n,false);return false;}
   if(factors.every(p=>powm(a,(n-1n)/p,n)!==1n)){this.proven.set(n,true);return true;}
  }
  return false;
 }
 async factor_using_pollard_rho(n:bigint):Promise<bigint>{
  // Brent's batched gcd path from mp_factor_using_pollard_rho.
  for(let a=1n;;a++){
   const step=(x:bigint)=>(x*x+a)%n;
   let x=2n,y=2n,z=2n,P=1n,k=1,l=1,d=1n;
   while(d===1n){
    do{
     x=step(x);P=P*(z-x)%n;
     if(k%32===1){d=gcd(P,n);if(d!==1n)break;y=x;}
     await this.checkpoint();
    }while(--k!==0);
    if(d!==1n)break;
    z=x;k=l;l*=2;
    for(let i=0;i<k;i++){x=step(x);await this.checkpoint();}
    y=x;
   }
   do{y=step(y);d=gcd(z-y,n);await this.checkpoint();}while(d===1n);
   if(d!==n)return d;
  }
 }
 async factor(n:bigint):Promise<bigint[]>{
  const factors:bigint[]=[];if(n<2n)return factors;
  const primes=getPrimes();
  for(const p of primes){
   while(n%p===0n){factors.push(p);n/=p;}
   if(p*p>n)break;
  }
  if(n===1n)return factors;
  if(await this.prime_p(n))factors.push(n);
  else {const d=await this.factor_using_pollard_rho(n);factors.push(...await this.factor(d),...await this.factor(n/d));}
  return factors.sort((a,b)=>a<b?-1:a>b?1:0);
 }
}
const usage=()=> 'Usage: factor [OPTION] [NUMBER]...\nPrint the prime factors of each specified integer NUMBER.  If none\nare specified on the command line, read them from standard input.\n\n  -h, --exponents   print repeated factors in form p^e unless e is 1\n'+ancillary('factor');
const q=(s:string)=>quote(s)===s?"'"+s+"'":quote(s);
export async function main(argv:readonly string[],io:FactorIO,env:Record<string,string>={}):Promise<CommandResult>{
 let stdout='',stderr='',status=0,exponents=false;const numbers:string[]=[];
 const result=()=>({stdout,stderr,status});
 const fail=(s:string)=>{status=1;stderr="factor: "+s+"\nTry 'factor --help' for more information.\n";return result();};
 for(let i=0;i<argv.length;i++){
  const arg=argv[i];if(arg==='--'){numbers.push(...argv.slice(i+1));break;}
  if(!arg.startsWith('-')||arg==='-'){numbers.push(arg);if(env.POSIXLY_CORRECT!==undefined){numbers.push(...argv.slice(i+1));break;}continue;}
  if(arg.startsWith('--')){const opt=['--help','--version','--exponents'].find(s=>s.startsWith(arg));if(opt==='--help'){stdout=usage();return result();}if(opt==='--version'){stdout=version('factor','Paul Rubin, Torbjorn Granlund, and Niels Moller');return result();}if(opt==='--exponents'){exponents=true;continue;}return fail("unrecognized option '"+arg+"'");}
  for(const c of arg.slice(1)){if(c==='h')exponents=true;else return fail("invalid option -- '"+c+"'");}
 }
 const state=new Factoring(io.signal);
 const print_factors=async(input:string)=>{
  const s=input.replace(/^ *\+?/,'');if(!/^\d+$/.test(s)){stderr+='factor: '+q(input)+' is not a valid positive integer\n';status=1;return;}
  const n=BigInt(s),factors=await state.factor(n);let line=n+':';
  for(let i=0;i<factors.length;i++){
   let e=1;if(exponents)while(factors[i+1]===factors[i]){i++;e++;}
   line+=' '+factors[i]+(e>1?'^'+e:'');
  }
  await io.write(line+'\n');
 };
 if(numbers.length){for(const n of numbers)await print_factors(n);}
 else {
  const decoder=new TextDecoder('utf-8',{ignoreBOM:true});let pending='';
  for(;;){const b=await io.read(32768);if(!b.length)break;pending+=decoder.decode(b,{stream:true});const parts=pending.split(/[ \t\n]+/);pending=parts.pop()!;for(const p of parts)if(p)await print_factors(p.split('\0')[0]);}
  pending+=decoder.decode();if(pending)await print_factors(pending.split('\0')[0]);
 }
 return result();
}
