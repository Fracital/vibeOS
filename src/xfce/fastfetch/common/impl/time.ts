// fastfetch 2.71.0 src/common/impl/time.c, ffTimeToFullStr only.
// Other time functions are not needed by the first set of modules.
export function ffTimeToFullStr(epoch: number, offset: number): string {
	const date = new Date(epoch + offset * 60_000);
	const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
	const mins = String(Math.abs(offset) % 60).padStart(2, '0');
	return date.toISOString().slice(0, -1) + (offset < 0 ? '-' : '+') + hours + mins;
}
export function ffTimeToShortStr(epoch:number,offset:number):string {
 return epoch===0?'':new Date(epoch+offset*60000).toISOString().slice(0,19).replace('T',' ');
}
export function ffTimeGetAge(birth:number,now:number,offset:(epoch:number)=>number){
 if(!birth||now<birth)return {years:0,daysOfYear:0,yearsFraction:0};
 const b=new Date(Math.floor(birth/1000)*1000+offset(birth)*60000),n=new Date(Math.floor(now/1000)*1000+offset(now)*60000);
 const day=(d:Date)=>Math.floor((Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate())-Date.UTC(d.getUTCFullYear(),0,1))/86400000);
 let years=n.getUTCFullYear()-b.getUTCFullYear();if(day(n)<day(b))years--;
 b.setUTCFullYear(b.getUTCFullYear()+years);const start=b.getTime()-offset(b.getTime())*60000;
 const diff=Math.floor((now-start)/1000)>>>0;b.setUTCFullYear(b.getUTCFullYear()+1);
 return {years,daysOfYear:Math.floor(diff/86400),yearsFraction:years+diff/((b.getTime()-offset(b.getTime())*60000-start)/1000)};
}
// Emscripten clock_time_get(CLOCK_REALTIME) multiplies the JS timestamp
// by 1e6 as a binary64 before rounding and storing an i64 nanosecond value.
// libc then truncates nanoseconds to milliseconds. Preserve that conversion,
// including the occasional lost millisecond, before ffTimeGetNow arithmetic.
export function ffTimeGetNow(rawMilliseconds:number):number {
 return Number(BigInt(Math.round(rawMilliseconds*1e6))/1000000n);
}
