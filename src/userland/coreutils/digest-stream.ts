// GNU coreutils 9.7 lib/{md5,sha1,sha256,sha512,sm3}.c (LGPL-2.1-or-later).
// Copyright (C) 1995-2025 Free Software Foundation, Inc.
// MD5: Ulrich Drepper; SHA1: Scott G. Miller; SHA2: David Madore; SM3: Jia Zhang.
// src/{cksum,sum}.c (GPL-3.0-or-later). Scalar bytewise implementations.
// BLAKE2b: src/blake2/blake2b-ref.c, Copyright 2012 Samuel Neves, CC0-1.0.
const k256 = [
	0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
	0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
	0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
	0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
	0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
	0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
	0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
	0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
const k512 = [
	0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
	0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
	0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
	0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
	0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
	0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
	0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
	0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
	0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
	0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
	0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
	0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
	0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
	0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
	0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
	0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
	0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
	0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
	0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
	0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n,
];
const kMD5 = [
	0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee, 0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
	0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be, 0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
	0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa, 0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
	0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed, 0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
	0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c, 0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
	0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05, 0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
	0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039, 0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
	0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1, 0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391,
];
const sigma = [
  [  0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15 ] ,
  [ 14, 10,  4,  8,  9, 15, 13,  6,  1, 12,  0,  2, 11,  7,  5,  3 ] ,
  [ 11,  8, 12,  0,  5,  2, 15, 13, 10, 14,  3,  6,  7,  1,  9,  4 ] ,
  [  7,  9,  3,  1, 13, 12, 11, 14,  2,  6,  5, 10,  4,  0, 15,  8 ] ,
  [  9,  0,  5,  7,  2,  4, 10, 15, 14,  1, 11, 12,  6,  8,  3, 13 ] ,
  [  2, 12,  6, 10,  0, 11,  8,  3,  4, 13,  7,  5, 15, 14,  1,  9 ] ,
  [ 12,  5,  1, 15, 14, 13,  4, 10,  0,  7,  6,  3,  9,  2,  8, 11 ] ,
  [ 13, 11,  7, 14, 12,  1,  3,  9,  5,  0, 15,  4,  8,  6,  2, 10 ] ,
  [  6, 15, 14,  9, 11,  3,  0,  8, 12,  2, 13,  7,  1,  4, 10,  5 ] ,
  [ 10,  2,  8,  4,  7,  6,  1,  5, 15, 11,  9, 14,  3, 12, 13 , 0 ] ,
  [  0,  1,  2,  3,  4,  5,  6,  7,  8,  9, 10, 11, 12, 13, 14, 15 ] ,
  [ 14, 10,  4,  8,  9, 15, 13,  6,  1, 12,  0,  2, 11,  7,  5,  3 ]
];
export type Algorithm='bsd'|'sysv'|'crc'|'crc32b'|'md5'|'sha1'|'sha224'|'sha256'|'sha384'|'sha512'|'blake2b'|'sm3';
export const bits:Record<Algorithm,number>={bsd:16,sysv:16,crc:32,crc32b:32,md5:128,sha1:160,sha224:224,sha256:256,sha384:384,sha512:512,blake2b:512,sm3:256};
export interface Digest {bytes:Uint8Array;length:bigint;sum?:number}
export interface DigestStream {update(chunk:Uint8Array):void;finish():Digest}
const rol=(x:number,n:number)=>(x<<n)|(x>>>(32-n));
const ror=(x:number,n:number)=>(x>>>n)|(x<<(32-n));
const u64=(n:bigint)=>BigInt.asUintN(64,n);
const ror64=(x:bigint,n:bigint)=>u64((x>>n)|(x<<(64n-n)));
const iv512=[0x6a09e667f3bcc908n,0xbb67ae8584caa73bn,0x3c6ef372fe94f82bn,0xa54ff53a5f1d36f1n,0x510e527fade682d1n,0x9b05688c2b3e6c1fn,0x1f83d9abfb41bd6bn,0x5be0cd19137e2179n];
const iv384=[0xcbbb9d5dc1059ed8n,0x629a292a367cd507n,0x9159015a3070dd17n,0x152fecd8f70e5939n,0x67332667ffc00b31n,0x8eb44a8768581511n,0xdb0c2e0d64f98fa7n,0x47b5481dbefa4fa4n];
const iv256=[0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
const iv224=[0xc1059ed8,0x367cd507,0x3070dd17,0xf70e5939,0xffc00b31,0x68581511,0x64f98fa7,0xbefa4fa4];
const ivSM3=[0x7380166f,0x4914b2b9,0x172442d7,0xda8a0600,0xa96f30bc,0x163138aa,0xe38dee4d,0xb0fb0e4e];
const ivMD5=[0x67452301,0xefcdab89,0x98badcfe,0x10325476];
const ivSHA1=[...ivMD5,0xc3d2e1f0];
const view=(b:Uint8Array)=>new DataView(b.buffer,b.byteOffset,b.byteLength);
function sha256_process_block(h:number[],block:Uint8Array):void{
 const d=view(block),w=new Uint32Array(64);for(let i=0;i<16;i++)w[i]=d.getUint32(i*4);for(let i=16;i<64;i++){const a=w[i-15],b=w[i-2];w[i]=w[i-16]+(ror(a,7)^ror(a,18)^(a>>>3))+w[i-7]+(ror(b,17)^ror(b,19)^(b>>>10));}
 let [a,b,c,d0,e,f,g,j]=h;for(let i=0;i<64;i++){const t1=(j+(ror(e,6)^ror(e,11)^ror(e,25))+((e&f)^(~e&g))+k256[i]+w[i])|0;const t2=((ror(a,2)^ror(a,13)^ror(a,22))+((a&b)^(a&c)^(b&c)))|0;[a,b,c,d0,e,f,g,j]=[(t1+t2)|0,a,b,c,(d0+t1)|0,e,f,g];}
 [a,b,c,d0,e,f,g,j].forEach((v,i)=>h[i]=(h[i]+v)>>>0);
}
function sha512_process_block(h:bigint[],block:Uint8Array):void{
 const d=view(block),w=new Array<bigint>(80);for(let i=0;i<16;i++)w[i]=d.getBigUint64(i*8);for(let i=16;i<80;i++){const a=w[i-15],b=w[i-2];w[i]=u64(w[i-16]+(ror64(a,1n)^ror64(a,8n)^(a>>7n))+w[i-7]+(ror64(b,19n)^ror64(b,61n)^(b>>6n)));}
 let [a,b,c,d0,e,f,g,j]=h;for(let i=0;i<80;i++){const t1=u64(j+(ror64(e,14n)^ror64(e,18n)^ror64(e,41n))+((e&f)^(~e&g))+k512[i]+w[i]);const t2=u64((ror64(a,28n)^ror64(a,34n)^ror64(a,39n))+((a&b)^(a&c)^(b&c)));[a,b,c,d0,e,f,g,j]=[u64(t1+t2),a,b,c,u64(d0+t1),e,f,g];}
 [a,b,c,d0,e,f,g,j].forEach((v,i)=>h[i]=u64(h[i]+v));
}
function sha1_process_block(h:number[],block:Uint8Array):void{
 const d=view(block),w=new Uint32Array(80);for(let i=0;i<16;i++)w[i]=d.getUint32(i*4);for(let i=16;i<80;i++)w[i]=rol(w[i-3]^w[i-8]^w[i-14]^w[i-16],1);
 let [a,b,c,d0,e]=h;for(let i=0;i<80;i++){const f=i<20?(b&c)|(~b&d0):i<40?b^c^d0:i<60?(b&c)|(b&d0)|(c&d0):b^c^d0;const k=i<20?0x5a827999:i<40?0x6ed9eba1:i<60?0x8f1bbcdc:0xca62c1d6;[a,b,c,d0,e]=[(rol(a,5)+f+e+k+w[i])|0,a,rol(b,30),c,d0];}
 [a,b,c,d0,e].forEach((v,i)=>h[i]=(h[i]+v)>>>0);
}
function md5_process_block(h:number[],block:Uint8Array):void{
 const d=view(block),w=Array.from({length:16},(_,i)=>d.getUint32(i*4,true));let [a,b,c,d0]=h;const shift=[[7,12,17,22],[5,9,14,20],[4,11,16,23],[6,10,15,21]];
 for(let i=0;i<64;i++){const f=i<16?(b&c)|(~b&d0):i<32?(b&d0)|(c&~d0):i<48?b^c^d0:c^(b|~d0);const g=i<16?i:i<32?(5*i+1)%16:i<48?(3*i+5)%16:(7*i)%16;[a,b,c,d0]=[d0,(b+rol((a+f+kMD5[i]+w[g])|0,shift[i>>4][i%4]))|0,b,c];}
 [a,b,c,d0].forEach((v,i)=>h[i]=(h[i]+v)>>>0);
}
function sm3_process_block(h:number[],block:Uint8Array):void{
 const d=view(block),w=new Uint32Array(68),p0=(x:number)=>x^rol(x,9)^rol(x,17),p1=(x:number)=>x^rol(x,15)^rol(x,23);
 for(let i=0;i<16;i++)w[i]=d.getUint32(i*4);for(let i=16;i<68;i++)w[i]=p1(w[i-16]^w[i-9]^rol(w[i-3],15))^rol(w[i-13],7)^w[i-6];
 let [a,b,c,d0,e,f,g,j]=h;for(let i=0;i<64;i++){const s1=rol((rol(a,12)+e+rol(i<16?0x79cc4519:0x7a879d8a,i))|0,7),s2=s1^rol(a,12);const ff=i<16?a^b^c:(a&b)|(a&c)|(b&c),gg=i<16?e^f^g:(e&f)|(~e&g);const t1=(ff+d0+s2+(w[i]^w[i+4]))|0,t2=(gg+j+s1+w[i])|0;[a,b,c,d0,e,f,g,j]=[t1,a,rol(b,9),c,p0(t2),e,rol(f,19),g];}
 [a,b,c,d0,e,f,g,j].forEach((v,i)=>h[i]=(h[i]^v)>>>0);
}
function blake2b_compress(h:bigint[],block:Uint8Array,total:bigint,last:boolean):void{
 const d=view(block),m=Array.from({length:16},(_,i)=>d.getBigUint64(i*8,true)),v=[...h,...iv512];v[12]^=u64(total);v[13]^=u64(total>>64n);if(last)v[14]^=0xffffffffffffffffn;
 function G(r:number,i:number,a:number,b:number,c:number,d:number){v[a]=u64(v[a]+v[b]+m[sigma[r][2*i]]);v[d]=ror64(v[d]^v[a],32n);v[c]=u64(v[c]+v[d]);v[b]=ror64(v[b]^v[c],24n);v[a]=u64(v[a]+v[b]+m[sigma[r][2*i+1]]);v[d]=ror64(v[d]^v[a],16n);v[c]=u64(v[c]+v[d]);v[b]=ror64(v[b]^v[c],63n);}
 for(let r=0;r<12;r++){G(r,0,0,4,8,12);G(r,1,1,5,9,13);G(r,2,2,6,10,14);G(r,3,3,7,11,15);G(r,4,0,5,10,15);G(r,5,1,6,11,12);G(r,6,2,7,8,13);G(r,7,3,4,9,14);}
 for(let i=0;i<8;i++)h[i]^=v[i]^v[i+8];
}
// Buffered stream: the C conclude_ctx padding and length accounting are
// shared across the Merkle-Damgard family; BLAKE2 retains its last block.
function blockStream(size:number,compress:(b:Uint8Array,total:bigint,last:boolean)=>void,finish:(total:bigint)=>Uint8Array,blake=false,little=false):DigestStream{
 let total=0n,used=0,processed=0n;const buf=new Uint8Array(size);let done=false;
 return {update(chunk){if(done)throw Error('digest already finished');total+=BigInt(chunk.length);for(let pos=0;pos<chunk.length;){if(used===size){processed+=BigInt(size);compress(buf,processed,false);used=0;}const n=Math.min(size-used,chunk.length-pos);buf.set(chunk.subarray(pos,pos+n),used);used+=n;pos+=n;}},finish(){if(done)throw Error('digest already finished');done=true;if(blake){buf.fill(0,used);compress(buf,total,true);}else{if(used===size){compress(buf,processed+BigInt(size),false);used=0;}const bytes=size===128?16:8;buf[used++]=128;if(used>size-bytes){buf.fill(0,used);compress(buf,total,false);used=0;}buf.fill(0,used);const d=view(buf),n=total*8n;d.setBigUint64(size-8,u64(n),little);if(bytes===16)d.setBigUint64(size-16,u64(n>>64n));compress(buf,total,true);}return {bytes:finish(total),length:total};}};
}
function simpleStream(a:Algorithm):DigestStream{
 let n=0n,s=a==='crc32b'?0xffffffff:0;const updateCRC=(b:number)=>{if(a==='crc'){s^=b<<24;for(let i=0;i<8;i++)s=(s<<1)^((s&0x80000000)?0x04c11db7:0);}else{s^=b;for(let i=0;i<8;i++)s=(s>>>1)^((s&1)?0xedb88320:0);}};
 return {update(chunk){n+=BigInt(chunk.length);for(const b of chunk){if(a==='bsd')s=(((s>>>1)|((s&1)<<15))+b)&0xffff;else if(a==='sysv')s=(s+b)>>>0;else updateCRC(b);}},finish(){if(a==='crc')for(let t=n;t;t>>=8n)updateCRC(Number(t&255n));if(a==='crc'||a==='crc32b')s=(~s)>>>0;else if(a==='sysv'){s=(s&65535)+(s>>>16);s=(s&65535)+(s>>>16);}const b=new Uint8Array(bits[a]/8);if(b.length===2)view(b).setUint16(0,s);else view(b).setUint32(0,s);return {bytes:b,length:n,sum:s};}};
}
export function createDigest(a:Algorithm,length=bits[a]):DigestStream{
 if(['bsd','sysv','crc','crc32b'].includes(a))return simpleStream(a);
 if(a==='sha384'||a==='sha512'||a==='blake2b'){const h=[...(a==='sha384'?iv384:iv512)],blake=a==='blake2b';if(blake){if(length<8||length>512||length%8)throw Error('invalid BLAKE2b length');h[0]^=0x01010000n|BigInt(length/8);}return blockStream(128,(b,t,last)=>blake?blake2b_compress(h,b,t,last):sha512_process_block(h,b),()=>{const b=new Uint8Array(64),d=view(b);h.forEach((n,i)=>d.setBigUint64(i*8,n,blake));return b.slice(0,length/8);},blake);}
 const h=[...(a==='md5'?ivMD5:a==='sha1'?ivSHA1:a==='sha224'?iv224:a==='sm3'?ivSM3:iv256)],fn=a==='md5'?md5_process_block:a==='sha1'?sha1_process_block:a==='sm3'?sm3_process_block:sha256_process_block;
 return blockStream(64,b=>fn(h,b),()=>{const b=new Uint8Array(h.length*4),d=view(b);h.forEach((n,i)=>d.setUint32(i*4,n,a==='md5'));return b.slice(0,length/8);},false,a==='md5');
}
