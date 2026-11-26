import type {RegisterCommand} from '../registry';
import {main} from './cal';
export function registerCommands(register:RegisterCommand):void{
 register('cal',{async run(ctx){
  const zone=ctx.env.TZ||undefined;
  const local=(date:Date)=>{
   const parts=new Intl.DateTimeFormat('en-US',{timeZone:zone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'numeric',day:'numeric'}).formatToParts(date);
   const value=(key:string)=>Number(parts.find(p=>p.type===key)?.value);
   return {year:value('year'),month:value('month'),day:value('day')};
  };
  const result=main(ctx.argv,{now:()=>local(new Date()),timestamp:s=>{
   // Absolute ISO calendar dates; do not guess relative timestamp syntax.
   const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(s);if(!m)return undefined;
   const year=Number(m[1]),month=Number(m[2]),day=Number(m[3]);
   const d=new Date(0);d.setUTCFullYear(year,month-1,day);
   if(year<1||d.getUTCFullYear()!==year||d.getUTCMonth()+1!==month||d.getUTCDate()!==day)return undefined;
   return {year,month,day};
  }},ctx.env);
  await ctx.write(result.stdout);await ctx.error(result.stderr);return result.status;
 }},{upstream:'util-linux 2.41.5 misc-utils/cal.c',description:'Display a calendar'});
}
