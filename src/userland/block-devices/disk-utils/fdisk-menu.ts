// util-linux 2.41.5 disk-utils/fdisk-menu.c, generic_menu_cb and menu dispatch.
// Copyright (C) 2014 Karel Zak <kzak@redhat.com>
// SPDX-License-Identifier: GPL-2.0-or-later
// Standard GPT/DOS primary layouts only. Unsupported commands terminate the
// editor rather than interpreting their subsequent replies as write commands.
import type { BlockRegistry } from '../blockRegistry';
import type { PartitionTable } from '../libblkid/partitions/types';
import { probePartitionTable } from '../partitionProbe';
import { writePartitionTable } from '../partitionWrite';
import { list_disk_geometry, list_disklabel } from './fdisk';
import { parsePartType } from '../libfdisk/script';
import { dosNames,gptNames } from '../libfdisk/partNames';
import { message,parseSize,type BlockCommandContext } from '../commandTypes';
import { size_to_human_string } from '../lib/strutils';

const snapshot=(table:PartitionTable|null)=>JSON.stringify(table,(_,value)=>typeof value==='bigint'?String(value):value);
export async function process_fdisk_menu(registry:BlockRegistry,path:string,io:Pick<BlockCommandContext,'read'|'write'|'error'>):Promise<number>{
 const decoder=new TextDecoder();let buffer='',eof=false;
 const get_user_reply=async(prompt:string):Promise<string|null>=>{
  await io.write(prompt);
  while(!buffer.includes('\n')&&!eof){
   const bytes=await io.read(4096);
   if(bytes.length)buffer+=decoder.decode(bytes,{stream:true});else{buffer+=decoder.decode();eof=true;}
   if(buffer.length>65536)throw Error('input line too long');
  }
  if(!buffer.length&&eof)return null;
  const end=buffer.indexOf('\n'),line=end<0?buffer:buffer.slice(0,end);
  buffer=end<0?'':buffer.slice(end+1);
  return line.trim();
 };
 try{
  const device=registry.get(path),info=device.info;
  if(info.parent)throw Error('partition table on partition');
  const initial=await probePartitionTable(device),original=snapshot(initial);
  let table=initial?{...initial,partitions:initial.partitions.map(part=>({...part}))}:null;
  const sector=info.sectorSize,total=info.size/sector,alignment=Math.ceil(1024*1024/sector);
  const create=async(type:'gpt'|'dos')=>{
   if(initial&&initial.type!==type)throw Error('partition table conversion not yet ported');
   const id=type==='gpt'?crypto.randomUUID():crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8,'0');
   const entries=Math.ceil(128*128/sector),last=total-entries-2,minimum=entries+2;
   table={type,id,partitions:[],...(type==='gpt'?{firstLba:minimum<alignment&&alignment<last?alignment:minimum,lastLba:last,tableLength:128}:{})};
   await io.write(type==='gpt'?'Created a new GPT disklabel (GUID: '+id.toUpperCase()+').\n':'Created a new DOS disklabel with disk identifier 0x'+id+'.\n');
  };
  const select=async():Promise<number|null>=>{
   const numbers=table!.partitions.map(p=>p.number).sort((a,b)=>a-b);
   if(!numbers.length){await io.error('No partition is defined yet!\n');return null;}
   if(numbers.length===1){await io.write('Selected partition '+numbers[0]+'\n');return numbers[0];}
   const reply=await get_user_reply('Partition number ('+numbers.join(',')+', default '+numbers.at(-1)+'): ');
   if(reply===null)return null;
   const number=reply===''?numbers.at(-1)!:Number(reply);
   if(!numbers.includes(number)){await io.error('Value out of range.\n');return null;}return number;
  };
  await io.write('\nWelcome to fdisk (util-linux 2.41.5).\nChanges will remain in memory only, until you decide to write them.\nBe careful before using the write command.\n\n');
  if(info.readOnly)await io.error('Device is open in read-only mode.\n');
  if(!table)await io.write('Device does not contain a recognized partition table.\n');
  for(;;){
   const reply=await get_user_reply('\nCommand (m for help): '),key=reply?.[0]??(reply===null?'q':'');
   if(key==='q'){await io.write('\n');return 0;}
   if(key==='p'){await io.write(list_disk_geometry(info)+list_disklabel(info,table));continue;}
   if(key==='m'){await io.write('\nSupported commands:\n   d   delete a partition\n   n   add a new primary partition\n   p   print the partition table\n   t   change a partition type\n   g   create a new empty GPT partition table\n   o   create a new empty MBR (DOS) partition table\n   w   write table to disk and exit\n   q   quit without saving changes\n');continue;}
   if(key==='g'||key==='o'){await create(key==='g'?'gpt':'dos');continue;}
   if(!['d','n','t','w'].includes(key)){await io.error((key||'empty')+': unknown or unported command\n');return 1;}
   if(!table||table.type==='PMBR'||!table.id||table.partitions.some(p=>p.extended||table!.type==='dos'&&p.number>4))throw Error('select a supported primary partition table first');
   if(key==='w'){
    if(info.readOnly)throw Error('Device is open in read-only mode.');
    const spec={type:table.type,id:table.id,partitions:table.partitions};
    await writePartitionTable(registry,path,previous=>{
     if(registry.get(path)!==device||snapshot(previous)!==original)throw Error('partition table changed; retry');
     return spec;
    });
    await io.write('The partition table has been altered.\nSyncing disks.\n\n');return 0;
   }
   if(key==='d'||key==='t'){
    const number=await select();if(number===null)continue;
    const part=table.partitions.find(p=>p.number===number)!;
    if(key==='d'){table.partitions=table.partitions.filter(p=>p.number!==number);await io.write('Partition '+number+' has been deleted.\n');continue;}
    const value=await get_user_reply((table.type==='gpt'?'Partition type':'Hex code')+' or alias (type L to list all): ');
    if(value===null)continue;
    const type=parsePartType(table.type,value),names=table.type==='gpt'?gptNames:dosNames;
    if(!names[type]||table.type==='dos'&&['5','f','85','ee'].includes(type))throw Error('unsupported partition type');
    const old=names[part.type]??part.type;part.type=type;
    await io.write("Changed type of partition '"+old+"' to '"+names[type]+"'.\n");continue;
   }
   if(table.type==='gpt'&&table.tableLength!==128)throw Error('nonstandard GPT layout mutation not yet ported');
   const limit=table.type==='gpt'?128:4;
   const available=Array.from({length:limit},(_,i)=>i+1).filter(n=>!table!.partitions.some(p=>p.number===n));
   if(!available.length)throw Error('no free partition slots');
   if(table.type==='dos'){
    await io.write('Partition type\n   p   primary ('+table.partitions.length+' primary, 0 extended, '+available.length+' free)\n   e   extended (container for logical partitions)\n');
    const choice=await get_user_reply('Select (default p): ');
    if(choice===null)continue;if(choice==='')await io.write('\nUsing default response p.\n');else if(choice!=='p')throw Error('extended partitions not yet ported');
   }
   const numberText=await get_user_reply('Partition number ('+available[0]+'-'+available.at(-1)+', default '+available[0]+'): ');
   if(numberText===null)continue;const number=numberText===''?available[0]:Number(numberText);
   if(!available.includes(number))throw Error('partition number out of range');
   const first=table.type==='gpt'?table.firstLba!:Math.min(alignment,total-1),last=table.type==='gpt'?table.lastLba!:Math.min(total-1,0xffffffff);
   const used=table.partitions.slice().sort((a,b)=>a.offset-b.offset);
   let start=first,stop=last;
   for(const p of used){const pStart=p.offset/sector,pEnd=pStart+p.size/sector-1;if(start<pStart){stop=pStart-1;break;}start=Math.max(start,pEnd+1);}
   const aligned=Math.ceil(start/alignment)*alignment;if(aligned<=stop)start=aligned;
   if(start>stop)throw Error('no free sectors');
   const firstText=await get_user_reply('First sector ('+start+'-'+stop+', default '+start+'): ');
   if(firstText===null)continue;
   const offset=firstText===''?start:Number(firstText);
   if(!Number.isSafeInteger(offset)||offset<start||offset>stop)throw Error('first sector out of range');
   const defaultEnd=Math.max(offset,Math.floor((stop+1)/alignment)*alignment-1);
   const lastText=await get_user_reply('Last sector, +/-sectors or +/-size{K,M,G,T,P} ('+offset+'-'+stop+', default '+defaultEnd+'): ');
   if(lastText===null)continue;
   const end=lastText===''?defaultEnd:lastText.startsWith('+')?offset+(/^[+]\d+$/.test(lastText)?Number(lastText.slice(1)):Math.ceil(parseSize(lastText.slice(1))/sector))-1:Number(lastText);
   if(!Number.isSafeInteger(end)||end<offset||end>stop)throw Error('last sector out of range');
   const type=parsePartType(table.type,'linux'),size=(end-offset+1)*sector;
   table.partitions.push({number,offset:offset*sector,size,type,flags:0n,...(table.type==='gpt'?{uuid:crypto.randomUUID()}:{} )});
   table.partitions.sort((a,b)=>a.number-b.number);
   const human=size_to_human_string(size),suffix=human.slice(-1);
   await io.write("\nCreated a new partition "+number+" of type '"+(table.type==='gpt'?'Linux filesystem':'Linux')+"' and of size "+human.slice(0,-1)+(suffix==='B'?' bytes':' '+suffix+'iB')+".\n");
  }
 }catch(error){await io.error('fdisk: '+message(error)+'\n');return 1;}
}
