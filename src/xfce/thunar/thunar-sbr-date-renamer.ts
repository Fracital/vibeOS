// Thunar 4.21.7 c5787ce8, plugins/thunar-sbr/thunar-sbr-date-renamer.c, with
// the C library the wasm build links: musl strftime (emscripten
// system/lib/libc/musl/src/time/strftime.c, including emscripten's change
// that prints a trailing "%"), the C locale strings of musl
// src/locale/langinfo.c, and emscripten's localtime (_localtime_js and
// _tzset_js in the generated thunar.js: local time of the JS Date, zone
// names "UTC+HHMM").
// Copyright (c) 2006 Benedikt Meurer <benny@xfce.org>
// Copyright (c) 2007 Nick Schermer <nick@xfce.org>
// LGPL-2.0-or-later; musl is MIT licensed. See THUNAR.LICENSE.
// -Dgexiv2=disabled: no "Date Picture Taken" mode and no EXIF parsing.
import { ThunarxRenamer, type RenamerFile, type RenamerPropertySpec, type RenamerValue } from './thunarx-renamer';
import { dateModeValues, offsetModeValues, THUNAR_SBR_DATE_MODE_NOW, THUNAR_SBR_DATE_MODE_ATIME, THUNAR_SBR_OFFSET_MODE_LEFT } from './thunar-sbr-enum-types';

// struct tm as emscripten's localtime_r fills it
export interface Tm {
	sec:number;min:number;hour:number;mday:number;mon:number;year:number;wday:number;yday:number;isdst:number;
	gmtoff:number;zone:string;
}
// _localtime_js and _tzset_js: the JS Date's local time; the zone name is
// tzname[isdst], built from this year's January and July offsets
export function localtime(seconds:number):Tm{
	const date=new Date(seconds*1000);
	const start=new Date(date.getFullYear(),0,1);
	const summerOffset=new Date(date.getFullYear(),6,1).getTimezoneOffset(),winterOffset=start.getTimezoneOffset();
	const isdst=Number(summerOffset!==winterOffset&&date.getTimezoneOffset()===Math.min(winterOffset,summerOffset));
	// ydayFromDate
	const yday=Math.round((new Date(date.getFullYear(),date.getMonth(),date.getDate()).getTime()-new Date(date.getFullYear(),0,1).getTime())/86400000);
	const year=new Date().getFullYear();
	const winter=new Date(year,0,1).getTimezoneOffset(),summer=new Date(year,6,1).getTimezoneOffset();
	const extractZone=(offset:number)=>{
		const abs=Math.abs(offset);
		return 'UTC'+(offset>=0?'-':'+')+String(Math.floor(abs/60)).padStart(2,'0')+String(abs%60).padStart(2,'0');
	};
	// northern hemisphere: winter is standard time
	const [stdName,dstName]=summer<winter?[extractZone(winter),extractZone(summer)]:[extractZone(summer),extractZone(winter)];
	return {
		sec:date.getSeconds(),min:date.getMinutes(),hour:date.getHours(),mday:date.getDate(),mon:date.getMonth(),
		year:date.getFullYear()-1900,wday:date.getDay(),yday,isdst,gmtoff:-(date.getTimezoneOffset()*60),
		zone:isdst?dstName:stdName,
	};
}

// musl C locale nl_langinfo strings
const ABDAY=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
const DAY=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const ABMON=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const MON=['January','February','March','April','May','June','July','August','September','October','November','December'];
const D_T_FMT='%a %b %e %T %Y',D_FMT='%m/%d/%y',T_FMT='%H:%M:%S',T_FMT_AMPM='%I:%M:%S %p';

// is_leap
function isLeap(y:number):boolean{
	if(y>0x7fffffff-1900)y-=2000;
	y+=1900;
	return !(y%4)&&(!!(y%100)||!(y%400));
}
// unsigned int arithmetic of week_num and the %U %W conversions
const u=(n:number)=>n>>>0;
// week_num: the ISO 8601 week number
function weekNum(tm:Tm):number{
	let val=Math.floor(u(tm.yday+7-u(tm.wday+6)%7)/7);
	if(u(tm.wday+371-tm.yday-2)%7<=2)val++;
	if(!val){
		val=52;
		const dec31=u(tm.wday+7-tm.yday-1)%7;
		if(dec31===4||(dec31===5&&isLeap(tm.year%400-1)))val++;
	}else if(val===53){
		const jan1=u(tm.wday+371-tm.yday)%7;
		if(jan1!==4&&(jan1!==3||!isLeap(tm.year)))val=1;
	}
	return val;
}
// snprintf "%lld", "%*lld" and "%0*lld"
function formatNumber(val:number,width:number,pad:string):string{
	const digits=String(Math.abs(val)),sign=val<0?'-':'';
	if(pad==='-')return sign+digits;
	if(pad==='_')return (sign+digits).padStart(width,' ');
	return sign+digits.padStart(width-sign.length,'0');
}
// __strftime_fmt_1: the text of one conversion, or null for an unknown one
function strftimeFmt1(f:string,tm:Tm,pad:string):string|null{
	let val:number,width=2,defPad='0';
	switch(f){
		case 'a':return tm.wday>6||tm.wday<0?'-':ABDAY[tm.wday];
		case 'A':return tm.wday>6||tm.wday<0?'-':DAY[tm.wday];
		case 'h':case 'b':return tm.mon>11||tm.mon<0?'-':ABMON[tm.mon];
		case 'B':return tm.mon>11||tm.mon<0?'-':MON[tm.mon];
		case 'c':return strftimeL(D_T_FMT,tm,100)||null;
		case 'C':val=Math.trunc((1900+tm.year)/100);break;
		case 'e':defPad='_';val=tm.mday;break;
		case 'd':val=tm.mday;break;
		case 'D':return strftimeL('%m/%d/%y',tm,100)||null;
		case 'F':return strftimeL('%Y-%m-%d',tm,100)||null;
		case 'g':case 'G':
			val=tm.year+1900;
			if(tm.yday<3&&weekNum(tm)!==1)val--;
			else if(tm.yday>360&&weekNum(tm)===1)val++;
			if(f==='g')val%=100;
			else width=4;
			break;
		case 'H':val=tm.hour;break;
		case 'I':val=tm.hour;if(!val)val=12;else if(val>12)val-=12;break;
		case 'j':val=tm.yday+1;width=3;break;
		case 'm':val=tm.mon+1;break;
		case 'M':val=tm.min;break;
		case 'n':return '\n';
		case 'p':return tm.hour>=12?'PM':'AM';
		case 'r':return strftimeL(T_FMT_AMPM,tm,100)||null;
		case 'R':return strftimeL('%H:%M',tm,100)||null;
		// __tm_to_secs (tm) - tm_gmtoff: the time the tm was made from
		case 's':val=Math.floor(Date.UTC(tm.year+1900,tm.mon,tm.mday,tm.hour,tm.min,tm.sec)/1000)-tm.gmtoff;width=1;break;
		case 'S':val=tm.sec;break;
		case 't':return '\t';
		case 'T':return strftimeL('%H:%M:%S',tm,100)||null;
		case 'u':val=tm.wday?tm.wday:7;width=1;break;
		case 'U':val=Math.floor(u(tm.yday+7-tm.wday)/7);break;
		case 'W':val=Math.floor(u(tm.yday+7-u(tm.wday+6)%7)/7);break;
		case 'V':val=weekNum(tm);break;
		case 'w':val=tm.wday;width=1;break;
		case 'x':return strftimeL(D_FMT,tm,100)||null;
		case 'X':return strftimeL(T_FMT,tm,100)||null;
		case 'y':val=(tm.year+1900)%100;if(val<0)val=-val;break;
		case 'Y':
			val=tm.year+1900;
			if(val>=10000)return '+'+val;
			width=4;
			break;
		case 'z':{
			if(tm.isdst<0)return '';
			const v=Math.trunc(tm.gmtoff/3600)*100+Math.trunc(tm.gmtoff%3600/60);
			// "%+.4ld"
			return (v<0?'-':'+')+String(Math.abs(v)).padStart(4,'0');
		}
		case 'Z':return tm.isdst<0?'':tm.zone;
		case '%':return '%';
		default:return null;
	}
	return formatNumber(val,width,pad||defPad);
}
// __strftime_l with a 1024 byte buffer (thunar_sbr_get_time_string): the
// output, or '' when it does not fit or a conversion is unknown (length 0)
export function strftimeL(format:string,tm:Tm,size=1024):string{
	const encoder=new TextEncoder();
	let s='',l=0;
	// one element per character, so a "%" is never half of a pair
	const f=Array.from(format);
	for(let i=0;l<size;i++){
		if(i>=f.length)return s;
		// emscripten: a trailing "%" is printed
		if(f[i]!=='%'||i+1>=f.length){
			s+=f[i];l+=encoder.encode(f[i]).length;
			continue;
		}
		i++;
		let pad='';
		if(f[i]==='-'||f[i]==='_'||f[i]==='0')pad=f[i++];
		const plus=f[i]==='+';
		if(plus)i++;
		let p=i,width=0;
		while(f[p]>='0'&&f[p]<='9')p++;
		if(p>i)width=Number(f.slice(i,p).join(''));
		if(f[p]==='C'||f[p]==='F'||f[p]==='G'||f[p]==='Y'){
			if(!width&&p!==i)width=1;
		}else width=0;
		i=p;
		if(f[i]==='E'||f[i]==='O')i++;
		let t=strftimeFmt1(f[i]??'',tm,pad);
		if(t===null)break;
		if(width){
			// trim off any sign and leading zeros, then count the digits
			if(t[0]==='+'||t[0]==='-')t=t.slice(1);
			while(t[0]==='0'&&t[1]>='0'&&t[1]<='9')t=t.slice(1);
			let k=t.length;
			if(width<k)width=k;
			let d=0;
			while(t[d]>='0'&&t[d]<='9')d++;
			if(tm.year< -1900){s+='-';l++;width--}
			else if(plus&&d+(width-k)>=(f[p]==='C'?3:5)){s+='+';l++;width--}
			for(;width>k&&l<size;width--){s+='0';l++}
			k=t.length;
		}
		const bytes=encoder.encode(t).length;
		if(bytes>size-l){l=size;break}
		s+=t;l+=bytes;
	}
	return '';
}

// ThunarSbrDateRenamer
export class ThunarSbrDateRenamer extends ThunarxRenamer {
	readonly typeName='ThunarSbrDateRenamer';
	readonly propertySpecs:readonly RenamerPropertySpec[]=[
		{name:'mode',type:'enum',enumValues:dateModeValues},
		{name:'format',type:'string'},
		{name:'offset',type:'uint'},
		{name:'offset-mode',type:'enum',enumValues:offsetModeValues},
	];
	private mode=THUNAR_SBR_DATE_MODE_NOW;
	private offset=0;
	private offsetMode=THUNAR_SBR_OFFSET_MODE_LEFT;
	private format:string|null=null;
	// time (NULL); tests replace it
	now:()=>number=()=>Math.floor(Date.now()/1000);
	// thunar_sbr_date_renamer_new; "format" is G_PARAM_CONSTRUCT with "%Y%m%d"
	constructor(){super('Insert Date / Time');this.setFormat('%Y%m%d');this.constructed()}
	override getProperty<T=RenamerValue>(name:string):T{
		switch(name){
			case 'mode':return this.mode as T;
			case 'format':return this.format as T;
			case 'offset':return this.offset as T;
			case 'offset-mode':return this.offsetMode as T;
		}
		throw Error('invalid property '+name);
	}
	override setProperty(name:string,value:unknown):void{
		switch(name){
			case 'mode':this.setMode(Number(value));break;
			case 'format':this.setFormat(value===null?null:String(value));break;
			case 'offset':this.setOffset(Number(value)>>>0);break;
			case 'offset-mode':this.setOffsetMode(Number(value));break;
		}
	}
	// the setters emit "changed", then notify
	setMode(mode:number):void{if(this.mode===mode)return;this.mode=mode;this.changed();this.notify('mode')}
	setFormat(format:string|null):void{if(this.format===format)return;this.format=format;this.changed();this.notify('format')}
	setOffset(offset:number):void{if(this.offset===offset)return;this.offset=offset;this.changed();this.notify('offset')}
	setOffsetMode(offsetMode:number):void{if(this.offsetMode===offsetMode)return;this.offsetMode=offsetMode;this.changed();this.notify('offset-mode')}

	// thunar_sbr_get_time: seconds, 0 when the file info has no such time
	private getTime(file:RenamerFile):number{
		if(this.mode===THUNAR_SBR_DATE_MODE_NOW)return this.now();
		const info=file.getInfo();
		const ms=this.mode===THUNAR_SBR_DATE_MODE_ATIME?info?.atime:info?.mtime;
		return ms==null?0:Math.floor(ms/1000);
	}
	// thunar_sbr_date_renamer_process
	protected override realProcess(file:RenamerFile,text:string):string{
		// return when there is no text in the custom format entry
		if(this.format===null||this.format==='')return text;
		const chars=Array.from(text),textLength=chars.length;
		// the offset is unsigned: a right offset beyond the text wraps around
		const offset=this.offsetMode===THUNAR_SBR_OFFSET_MODE_LEFT?this.offset:(textLength-this.offset)>>>0;
		if(offset>textLength)return text;
		const fileTime=this.getTime(file);
		if(fileTime===0)return text;
		// thunar_sbr_get_time_string: NULL (nothing inserted) when strftime
		// returns 0
		return chars.slice(0,offset).join('')+strftimeL(this.format,localtime(fileTime))+chars.slice(offset).join('');
	}
}
