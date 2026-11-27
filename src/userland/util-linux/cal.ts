// util-linux 2.41.5 misc-utils/cal.c.
/*
 * Copyright (c) 1989, 1993, 1994
 *	The Regents of the University of California.  All rights reserved.
 *
 * This code is derived from software contributed to Berkeley by
 * Kim Letkeman.
 *
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions
 * are met:
 * 1. Redistributions of source code must retain the above copyright
 *    notice, this list of conditions and the following disclaimer.
 * 2. Redistributions in binary form must reproduce the above copyright
 *    notice, this list of conditions and the following disclaimer in the
 *    documentation and/or other materials provided with the distribution.
 * 3. All advertising materials mentioning features or use of this software
 *    must display the following acknowledgement:
 *	This product includes software developed by the University of
 *	California, Berkeley and its contributors.
 * 4. Neither the name of the University nor the names of its contributors
 *    may be used to endorse or promote products derived from this software
 *    without specific prior written permission.
 *
 * THIS SOFTWARE IS PROVIDED BY THE REGENTS AND CONTRIBUTORS ``AS IS'' AND
 * ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE
 * ARE DISCLAIMED.  IN NO EVENT SHALL THE REGENTS OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS
 * OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
 * HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT
 * LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY
 * OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF
 * SUCH DAMAGE.
 */
// C-locale calendar arithmetic and output; terminal color/width via provider.
import {getopt,int32,bad,ok,UsageError} from './getopt';
import type {CommandResult} from '../coreutils/common';
const names=['January','February','March','April','May','June','July','August','September','October','November','December'];
const weekdays=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const options=[{short:'1',long:'one'},{short:'3',long:'three'},{short:'s',long:'sunday'},{short:'m',long:'monday'},{short:'j',long:'julian'},{short:'n',long:'months',arg:'required' as const},{short:'S',long:'span'},{short:'y',long:'year'},{short:'Y',long:'twelve'},{short:'w',long:'week',arg:'optional' as const},{short:'v',long:'vertical'},{short:'c',long:'columns',arg:'required' as const},{short:'color',long:'color',arg:'optional' as const},{short:'reform',long:'reform',arg:'required' as const},{short:'iso',long:'iso'}];
const GREGORIAN=-2147483648,JULIAN=2147483647;
const help=`
Usage:
 cal [options] [[[day] month] year]
 cal [options] <timestamp|monthname>

Display a calendar, or some part of it.
Without any arguments, display the current month.

Options:
 -1, --one             show only a single month (default)
 -3, --three           show three months spanning the date
 -n, --months <num>    show num months starting with date's month
 -S, --span            span the date when displaying multiple months
 -s, --sunday          Sunday as first day of week
 -m, --monday          Monday as first day of week
 -j, --julian          use day-of-year for all calendars
     --reform <val>    Gregorian reform date (1752|gregorian|iso|julian)
     --iso             alias for --reform=iso
 -y, --year            show the whole year
 -Y, --twelve          show the next twelve months
 -w, --week[=<num>]    show US or ISO-8601 week numbers
 -v, --vertical        show day vertically instead of line
 -c, --columns <width> amount of columns to use
     --color[=<when>]  colorize messages (auto, always or never)
                         colors are enabled by default

 -h, --help            display this help
 -V, --version         display version

For more details see cal(1).
`;
export interface CalIO {
 now():{year:number;month:number;day:number};
 // Full util-linux timestamp parsing and timezone handling are external.
 timestamp?(s:string):{year:number;month:number;day:number}|undefined;
 width?():number|undefined;
 tty?:boolean;
}
const leap=(y:number,reform:number)=>y<=reform?y%4===0:y%4===0&&(y%100!==0||y%400===0);
const monthDays=(m:number,y:number,r:number)=>[31,leap(y,r)?29:28,31,30,31,30,31,31,30,31,30,31][m-1];
const doy=(d:number,m:number,y:number,r:number)=>{for(let i=1;i<m;i++)d+=monthDays(i,y,r);return d;};
const trunc=Math.trunc;
function dow(d:number,m:number,y:number,r:number):number{
 const reform=[0,3,2,5,0,3,5,1,4,6,2,4],old=[5,1,0,3,5,1,3,6,2,4,0,2];
 y-=Number(m<3)+(y===r+1?14:0);
 if(r<y||y===r&&(m>9||m===9&&d>13))return (y+trunc(y/4)-trunc(y/100)+trunc(y/400)+reform[m-1]+d)%7;
 if(y<r||y===r&&(m<9||m===9&&d<3))return (y+trunc(y/4)+old[m-1]+d)%7;
 return 7;
}
function weekNumber(d:number,m:number,y:number,r:number,mon:boolean,requested:number):number{
 const wday=dow(1,1,y,r);
 let f=mon?wday+(wday>=5?-2:5):wday+6;
 if(d>31)m=1;const yd=doy(d,m,y,r);if(y===r&&yd>=258)f-=11;
 if(yd+f<7)return weekNumber(31,12,y-1,r,mon,requested);
 const wd=dow(d,m,y,r),last=dow(31,12,y,r);
 if(mon&&!requested&&yd>=363&&wd>=1&&wd<=3&&last>=1&&last<=3)return weekNumber(1,1,y+1,r,mon,requested);
 return trunc((yd+f)/7);
}
const monthName=(s:string)=>names.findIndex(n=>n.toLowerCase()===s.toLowerCase()||n.slice(0,3).toLowerCase()===s.toLowerCase())+1;
const center=(s:string,w:number)=>{s=s.slice(0,w);const n=w-s.length;return ' '.repeat(Math.ceil(n/2))+s+' '.repeat(Math.floor(n/2));};
const yearString=(y:number)=>String(y).padStart(4,'0');
export function main(argv:readonly string[],io:CalIO,env:Record<string,string>={}):CommandResult{
 const error=(msg:string,help=false)=>bad('cal',msg,help);
 let count=0,span=false,mon=false,julian=false,yflag=false,Yflag=false,weeks=false,requested=0,vertical=false,cols=-1,reform=1752,color='auto';
 const seen=new Set<string>();let args:string[];
 try{
  const iter=getopt(argv,options,env.POSIXLY_CORRECT===undefined);
  for(;;){const n=iter.next();if(n.done){args=n.value;break;}const {option:o,value:v,provided}=n.value;
   if('Yny'.includes(o)&&[...'Yny'].some(x=>x!==o&&seen.has(x)))return error('mutually exclusive arguments: --twelve --months --year');
   seen.add(o);
   switch(o){
    case 'h':return ok(help);case 'V':return ok('cal from util-linux 2.41.5\n');
    case '1':count=1;break;case '3':count=3;span=true;break;case 'S':span=true;break;
    case 's':mon=false;break;case 'm':mon=true;break;case 'j':julian=true;break;case 'y':yflag=true;break;case 'Y':Yflag=true;break;case 'v':vertical=true;break;
    case 'n':if(!/^\s*\+?\d+$/.test(v))return error("invalid month argument: '"+v+"'");count=Number(v);if(count>4294967295)return error("invalid month argument: '"+v+"': Numerical result out of range");break;
    case 'w':weeks=true;if(provided){requested=int32(v.replace(/^=/,''),'invalid week argument');if(requested<1||requested>54)return error('illegal week value: use 1-54');}break;
    case 'iso':reform=GREGORIAN;break;
    case 'reform':{const r=v.toLowerCase();if(r==='1752')reform=1752;else if(r==='gregorian'||r==='iso')reform=GREGORIAN;else if(r==='julian')reform=JULIAN;else return error("invalid --reform value: '"+v+"'");break;}
    case 'color':color=provided?v:'auto';if(!['auto','always','never'].includes(color))return error("unsupported color mode: '"+color+"'");break;
    case 'c':if(v==='auto')cols=-2;else {cols=int32(v,'failed to parse columns');if(cols<0)return error("failed to parse columns: '"+v+"'");}break;
   }
  }
  let now=io.now(),month=0,year=now.year,day=0;
  if(args.length===1&&!/^\d+$/.test(args[0])){
   const t=io.timestamp?.(args[0]);if(t)now=t;else {month=monthName(args[0]);if(!month)return error('failed to parse timestamp or unknown month name: '+args[0]);}
   args=[];
  }
  year=now.year;
  if(args.length>3)return error('bad usage',true);
  if(args.length===3){day=int32(args.shift()!,'illegal day value');if(day<1||day>31)return error('illegal day value: use 1-31');}
  if(args.length===2){const a=args.shift()!;month=/^\d/.test(a)?int32(a,'illegal month value: use 1-12'):monthName(a);if(!/^\d/.test(a)&&month===0)return error('unknown month name: '+a);if(month<1||month>12)return error('illegal month value: use 1-12');}
  if(args.length===1){
   year=int32(args[0],'illegal year value');if(year<1)return error('illegal year value: use positive integer');if(year===JULIAN)return error('illegal year value');
   if(day){const max=monthDays(month,year,reform);if(day>max)return error('illegal day value: use 1-'+max);day=doy(day,month,year,reform);}else if(now.year===year)day=doy(now.day,now.month,now.year,GREGORIAN);
   if(!month&&!requested){month=now.month;if(!count)yflag=true;}
  }else if(!requested){day=doy(now.day,now.month,now.year,GREGORIAN);if(!month)month=now.month;}
  if(requested){
   const wd=dow(1,1,year,reform);let d=requested*7-wd;if(year===reform&&d>=258)d+=11;d-=mon?(wd>=5?-2:5):6;d=Math.max(1,d);
   let m=1;while(m<=12&&d>monthDays(m,year,reform))d-=monthDays(m++,year,reform);
   if(m>12&&mon&&requested!==weekNumber(31,12,year-1,reform,mon,requested))return error("illegal week value: year "+year+" doesn't have week "+requested);
   if(!month)month=m>12?1:m;
  }
  const colored=color==='always'||color==='auto'&&io.tty;
  if(!colored){day=0;requested=0;}
  const highlight=(s:string)=>'\x1b[7m'+s+'\x1b[0m';
  let gutter=yflag||Yflag?3:2;if(vertical)gutter=1;
  const dw=julian?4:3,ww=dw*7+(weeks?3:0)-1;
  if((yflag||Yflag)&&!count)count=12;
  count ||= 1;
  let perRow=count>1?3:1;
  if(count>1&&cols>0)perRow=cols;
  else if(count>1&&io.tty){const mw=julian?27:20,w=Math.max(mw,io.width?.()??80),n=Math.max(1,trunc((w-(trunc(w/mw)-1)*gutter)/mw));perRow=cols===-2?n:Math.min(n,3);}
  // Bound output allocation rather than allocating unchecked C-style arrays.
  if(count>12000||perRow>12000)return error('calendar output too large');
  let start=yflag?1:month,curYear=year;
  if(span){let n=start-trunc(count/2);if(n<1){n=-n;curYear-=trunc(n/12)+1;if(n>12)n%=12;start=12-n;}else start=n;}
  const headings=Array.from({length:7},(_,i)=>center(weekdays[(i+Number(mon))%7],dw-1)).join(' ');
  const hint=names.some(n=>n.length+yearString(year).length>ww);
  let output=yflag?center(yearString(year),perRow*ww+(perRow-1)*gutter)+'\n\n':'';
  type Month={m:number;y:number;days:number[];weeks:number[]};
  const fill=(m:number,y:number):Month=>{
   let first=dow(1,m,y,reform),j=julian?doy(1,m,y,reform):1,end=j+monthDays(m,y,reform),blank=0;
   if(mon){first--;if(first<0)first=6;}
   const ds=Array.from({length:42},()=>{if(first>0){first--;return -1;}if(j<end){if(y===reform&&m===9&&(j===3||j===247))j+=11;return j++;}blank++;return -1;});
   const ws:number[]=[];let num=weekNumber(1,m,y,reform,mon,requested),lines=6-trunc(blank/7);
   for(let i=0;i<6;i++){if(lines-->0){if(num>52)num=weekNumber(ds[i*7],m,y,reform,mon,requested);ws.push(num++);}else ws.push(-1);}
   return {m,y,days:ds,weeks:ws};
  };
  const printDay=(m:Month,d:number,width:number)=>{if(d<0)return ' '.repeat(width);const s=String(d).padStart(width);const req=julian?day:day+1-doy(1,m.m,m.y,reform);if(colored&&day&&m.y===year&&m.m===month&&d===req)return ' '.repeat(width-(dw-1))+highlight(String(d).padStart(dw-1));return s;};
  const printWeek=(w:number,width:number)=>w<0?' '.repeat(width):colored&&requested===w?' '.repeat(width-2)+highlight(String(w).padStart(2)):String(w).padStart(width);
  for(let offset=0;offset<count;offset+=perRow){
   const ms:Month[]=[];for(let i=0;i<Math.min(perRow,count-offset);i++){ms.push(fill(start,curYear));if(++start>12){start=1;curYear++;}}
   const gap=' '.repeat(gutter);
   const labels=ms.map(m=>hint||yflag?names[m.m-1]:names[m.m-1]+' '+yearString(m.y));
   if(vertical){
    if(offset)output+='\n';
    const line=(ss:string[])=>' '.repeat(dw+1)+ss.map(s=>s.slice(0,dw*6).padEnd(dw*6)+gap).join('')+'\n';
    output+=line(labels);if(hint&&!yflag)output+=line(ms.map(m=>yearString(m.y)));
    for(let d=0;d<7;d++)output+=weekdays[(d+Number(mon))%7].slice(0,dw-1).padEnd(dw-1)+ms.map(m=>Array.from({length:6},(_,i)=>printDay(m,m.days[d+i*7],dw)).join('')).join(gap)+'\n';
    if(weeks)output+=' '.repeat(dw-1)+ms.map(m=>m.weeks.map(w=>printWeek(w,dw)).join('')).join(gap)+'\n';
   }else{
    output+=labels.map(s=>center(s,ww)).join(gap)+'\n';if(hint&&!yflag)output+=ms.map(m=>center(yearString(m.y),ww)).join(gap)+'\n';
    output+=ms.map(()=> (weeks?' '.repeat(julian?dw-1:dw):'')+headings).join(gap)+'\n';
    for(let w=0;w<6;w++)output+=ms.map(m=>(weeks?printWeek(m.weeks[w],2):'')+m.days.slice(w*7,w*7+7).map((d,i)=>printDay(m,d,i===0&&!weeks?dw-1:dw)).join('')).join(gap)+'\n';
   }
  }
  return ok(output);
 }catch(e){if(e instanceof UsageError)return error(e.message,e.help);throw e;}
}
