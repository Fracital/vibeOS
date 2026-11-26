// util-linux 2.41.5 libblkid/src/superblocks/exfat.c
// Copyright (C) 2010 Andrew Nayenko <resver@gmail.com>
// This file may be redistributed under the terms of the GNU Lesser General Public License.
import type { BlockDevice } from '../../blockRegistry';
import type { ProbeTags } from './ext';
const view=(bytes:Uint8Array)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
const block_size=(sb:Uint8Array)=>2**sb[108];
const cluster_size=(sb:Uint8Array)=>block_size(sb)*2**sb[109];
const block_to_offset=(sb:Uint8Array,block:number)=>block*block_size(sb);
const cluster_to_offset=(sb:Uint8Array,cluster:number)=>block_to_offset(sb,view(sb).getUint32(88,true)+(cluster-2)*2**sb[109]);
const exfat_boot_checksum=(sectors:Uint8Array,sectorSize:number):number=>{
	let sum=0;
	for(let i=0;i<sectorSize*11;i++){
		if(i===106||i===107||i===112)continue;
		sum=(((sum>>>1)|(sum<<31))+sectors[i])>>>0;
	}
	return sum;
};
const exfat_validate_checksum=async(device:BlockDevice,sb:Uint8Array):Promise<boolean>=>{
	const sector=block_size(sb),bytes=await device.read(0,sector*12);
	if(bytes.length!==sector*12)return false;
	const expected=exfat_boot_checksum(bytes,sector),v=view(bytes);
	for(let i=0;i<sector;i+=4)if(v.getUint32(sector*11+i,true)!==expected)return false;
	return true;
};
const exfat_valid_superblock=async(device:BlockDevice,sb:Uint8Array):Promise<boolean>=>{
	const v=view(sb);
	if(v.getUint16(510,true)!==0xaa55||sb[0]!==0xeb||sb[1]!==0x76||sb[2]!==0x90||
		new TextDecoder().decode(sb.subarray(3,11))!=='EXFAT   '||sb.subarray(11,64).some(n=>n!==0))return false;
	if(sb[110]<1||sb[110]>2||sb[108]<9||sb[108]>12||sb[109]>25-sb[108])return false;
	const fat=v.getUint32(80,true),length=v.getUint32(84,true),heap=v.getUint32(88,true),count=v.getUint32(92,true),root=v.getUint32(96,true);
	if(fat<24||fat>heap-length*sb[110]||heap<fat+length*sb[110]||heap>2**31||root<2||root>count+1)return false;
	return exfat_validate_checksum(device,sb);
};
const next_cluster=async(device:BlockDevice,sb:Uint8Array,cluster:number):Promise<number>=>{
	const bytes=await device.read(block_to_offset(sb,view(sb).getUint32(80,true))+cluster*4,4);
	return bytes.length===4?view(bytes).getUint32(0,true):0;
};
const find_label=async(device:BlockDevice,sb:Uint8Array):Promise<string|undefined>=>{
	let cluster=view(sb).getUint32(96,true);
	const seen=new Set<number>();
	const max=256*1024*1024,cs=cluster_size(sb);
	for(let scanned=0;scanned<max;){
		if(cluster<2||cluster>0xffffff6||seen.has(cluster))return;
		seen.add(cluster);
		const offset=cluster_to_offset(sb,cluster);
		if(!Number.isSafeInteger(offset)||offset>=device.info.size)return;
		for(let i=0;i<cs&&scanned<max;i+=32,scanned+=32){
			const entry=await device.read(offset+i,32);
			if(entry.length!==32||entry[0]===0)return;
			if(entry[0]===0x83)return new TextDecoder('utf-16le').decode(entry.subarray(2,2+Math.min(entry[1]*2,22))).trimEnd()||undefined;
		}
		cluster=await next_cluster(device,sb,cluster);
	}
};
export const probe_exfat=async(device:BlockDevice,low:boolean):Promise<ProbeTags|null>=>{
	const sb=await device.read(0,512);
	if(sb.length!==512||!await exfat_valid_superblock(device,sb))return null;
	const tags:ProbeTags=[],v=view(sb),label=await find_label(device,sb);
	if(label)tags.push(['LABEL',label]);
	const serial=v.getUint32(100,true).toString(16).toUpperCase().padStart(8,'0');
	tags.push(['UUID',serial.slice(0,4)+'-'+serial.slice(4)]);
	if(low)tags.push(['VERSION',sb[105]+'.'+sb[104]],['FSBLOCKSIZE',String(block_size(sb))]);
	tags.push(['BLOCK_SIZE',String(block_size(sb))]);
	if(low)tags.push(['FSSIZE',String(BigInt(block_size(sb))*v.getBigUint64(72,true))]);
	tags.push(['TYPE','exfat']);
	if(low)tags.push(['USAGE','filesystem']);
	return tags;
};
