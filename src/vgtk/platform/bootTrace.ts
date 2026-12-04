// Boot timing marks for the native shell (tooling/probe-boot-timing.mjs).
// A page mark is a plain performance mark. The port worker has its own
// timeline, which the probe cannot read, so its marks also go to the page
// endpoint (sessionPage.ts 'boot.mark'), which re-marks them at the same
// wall-clock time in the top page's timeline.
type Sink=(name:string,at:number)=>void;
let sink:Sink|undefined;
const pending:[string,number][]=[];

export function bootMark(name:string):void{
	const perf=globalThis.performance;
	if(!perf)return;
	try{perf.mark('vgtk:'+name);}catch{/* a mark is never worth a failed boot */}
	const at=perf.timeOrigin+perf.now();
	if(sink)sink(name,at);
	else if(typeof document==='undefined'&&pending.length<512)pending.push([name,at]);
}

// worker side: marks taken before the RPC endpoint existed are sent too
export function bootMarkSink(next:Sink):void{
	sink=next;
	for(const [name,at] of pending.splice(0))next(name,at);
}

// page side: a worker mark at its wall-clock time
export function remark(name:string,at:number):void{
	const perf=globalThis.performance;
	if(typeof name!=='string'||!Number.isFinite(at)||!perf)return;
	try{perf.mark('worker:'+name,{startTime:Math.max(0,at-perf.timeOrigin)});}catch{/* see bootMark */}
}
