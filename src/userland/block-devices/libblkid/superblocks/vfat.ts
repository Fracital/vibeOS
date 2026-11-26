// util-linux 2.41.5 libblkid/src/superblocks/vfat.c
// Copyright (C) 1999 Andries Brouwer; 1999, 2000, 2003 Theodore Ts'o;
// 2001 Andreas Dilger; 2004 Kay Sievers; 2008 Karel Zak.
// This file may be redistributed under the terms of the GNU Lesser General Public License.
import type { BlockDevice } from '../../blockRegistry';
import type { ProbeTags } from './ext';
const dv=(bytes:Uint8Array)=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
const text=(bytes:Uint8Array)=>new TextDecoder().decode(bytes);
const FAT12_MAX=0xff4,FAT16_MAX=0xfff4,FAT32_MAX=0x0ffffff6;
const power2=(n:number)=>n>0&&(n&(n-1))===0;
interface Geometry {sector:number;reserved:number;count:number;fatSize:number;clusters:number;dirEntries:number;fat16:number;fat32:number}
const fat_valid_superblock=(sb:Uint8Array):Geometry|null=>{
	const v=dv(sb),magic16=text(sb.subarray(54,62)),magic32=text(sb.subarray(82,90));
	const named=magic32.startsWith('MSWIN')||magic32==='FAT32   '||magic16.startsWith('MSDOS')||['FAT16   ','FAT12   ','FAT     '].includes(magic16);
	if(!named){
		if(v.getUint16(510,true)!==0xaa55||['JFS     ','HPFS    '].includes(magic16))return null;
	}
	if(text(sb.subarray(3,11))==='-FVE-FS-')return null;
	const fats=sb[16],reserved=v.getUint16(14,true),media=sb[21],spc=sb[13],sector=v.getUint16(11,true);
	if(!fats||!reserved||!(media>=0xf8||media===0xf0)||!power2(spc)||!power2(sector)||sector<512||sector>4096)return null;
	const dirEntries=v.getUint16(17,true),count=v.getUint16(19,true)||v.getUint32(32,true),fat16=v.getUint16(22,true),fat32=v.getUint32(36,true);
	const fatSize=(fat16||fat32)*fats,dirSize=Math.ceil(dirEntries*32/sector);
	const clusters=Math.floor((count-reserved-fatSize-dirSize)/spc);
	const max=!fat16&&fat32?FAT32_MAX:clusters>FAT12_MAX?FAT16_MAX:FAT12_MAX;
	if(clusters<0||clusters>max||!(fat16||fat32))return null;
	return {sector,reserved,count,fatSize,clusters,dirEntries,fat16,fat32};
};
const search_fat_label=async(device:BlockDevice,offset:number,entries:number):Promise<string|undefined>=>{
	const bytes=await device.read(offset,entries*32);
	for(let i=0;i<Math.min(entries,Math.floor(bytes.length/32));i++){
		const ent=bytes.subarray(i*32,(i+1)*32),v=dv(ent),attr=ent[11];
		if(!ent[0])break;
		if(ent[0]===0xe5||v.getUint16(20,true)||v.getUint16(26,true)||(attr&0x3f)===0x0f)continue;
		if((attr&(0x08|0x10))===0x08){
			const out=ent.slice(0,11);if(out[0]===0x05)out[0]=0xe5;
			return text(out).trimEnd();
		}
	}
};
export const probe_vfat=async(device:BlockDevice,low:boolean):Promise<ProbeTags|null>=>{
	const sb=await device.read(0,512);if(sb.length!==512)return null;
	const g=fat_valid_superblock(sb);if(!g)return null;
	const v=dv(sb),tags:ProbeTags=[];
	let label:string|undefined,bootLabel:string|undefined,serial:number|undefined,version:string|undefined;
	if(g.fat16){
		label=await search_fat_label(device,(g.reserved+g.fatSize)*g.sector,g.dirEntries);
		if(sb[38]===0x29)bootLabel=text(sb.subarray(43,54));
		if(sb[38]===0x28||sb[38]===0x29)serial=v.getUint32(39,true);
		tags.push(['SEC_TYPE','msdos']);
		if(g.clusters<FAT12_MAX)version='FAT12';else if(g.clusters<FAT16_MAX)version='FAT16';
	}else if(g.fat32){
		const bufSize=sb[13]*g.sector,startData=g.reserved+g.fatSize,entries=g.fat32*g.sector/4;
		let next=v.getUint32(44,true),maxloop=100;
		while(next>=2&&next<entries&&--maxloop){
			label=await search_fat_label(device,(startData+(next-2)*sb[13])*g.sector,bufSize/32);
			if(label!==undefined)break;
			const buf=await device.read(g.reserved*g.sector+next*4,bufSize);
			if(buf.length<4)break;
			next=dv(buf).getUint32(0,true)&0x0fffffff;
		}
		version='FAT32';
		if(sb[66]===0x29)bootLabel=text(sb.subarray(71,82));
		serial=v.getUint32(67,true);
		const fsinfo=v.getUint16(48,true);
		if(fsinfo){
			const buf=await device.read(fsinfo*g.sector,512);
			if(buf.length!==512)return null;
			const b=dv(buf);
			if(![0,0x41615252,0x41645252].includes(b.getUint32(0,true))||![0,0x61417272].includes(b.getUint32(484,true)))return null;
		}
	}
	if(bootLabel&&bootLabel!=='NO NAME    ')tags.push(['LABEL_FATBOOT',bootLabel.trimEnd()]);
	if(label)tags.push(['LABEL',label]);
	if(serial!==undefined){const hex=serial.toString(16).toUpperCase().padStart(8,'0');tags.push(['UUID',hex.slice(0,4)+'-'+hex.slice(4)]);}
	if(low&&version)tags.push(['VERSION',version]);
	if(low)tags.push(['FSBLOCKSIZE',String(sb[13]*g.sector)]);
	tags.push(['BLOCK_SIZE',String(g.sector)]);
	if(low)tags.push(['FSSIZE',String(BigInt(g.sector)*BigInt(g.count))]);
	tags.push(['TYPE','vfat']);
	if(low)tags.push(['USAGE','filesystem']);
	return tags;
};
