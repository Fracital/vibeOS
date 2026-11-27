// Browser memory measurements and guest linear-memory capacity are distinct
// scopes: measureUserAgentSpecificMemory can include JS and WASM. Never add
// that origin footprint to either the JS heap or the guest WASM allocations.
const bytes=value=>Number.isSafeInteger(value)&&value>=0?value:null;
export class BrowserMemorySampler {
	constructor(perf,interval=10000,nav=globalThis.navigator){
		this.perf=perf;
		this.nav=nav;
		this.active=true;
		this.pending=false;
		this.originBytes=null;
		this.refresh();
		this.timer=setInterval(()=>this.refresh(),interval);
		this.timer.unref?.();
	}
	async refresh(){
		if(!this.active||this.pending||typeof this.perf?.measureUserAgentSpecificMemory!=='function')return;
		this.pending=true;
		try{
			const result=await this.perf.measureUserAgentSpecificMemory();
			if(this.active)this.originBytes=bytes(result?.bytes);
		}catch{if(this.active)this.originBytes=null;}
		finally{this.pending=false;}
	}
	snapshot(){
		let jsUsed=null,jsLimit=null;
		try{
			const mem=this.perf?.memory;
			jsUsed=bytes(mem?.usedJSHeapSize);
			jsLimit=bytes(mem?.jsHeapSizeLimit);
		}catch{}
		let deviceBytes=null;
		try{deviceBytes=bytes(this.nav?.deviceMemory*1024**3);}catch{}
		return {originBytes:this.originBytes,jsUsed,jsLimit,deviceBytes};
	}
	close(){this.active=false;clearInterval(this.timer);}
}

export function measuredMemoryFields(wasm,browser){
	const fields={};
	const allocated=bytes(wasm.allocated);
	const wasmLimit=bytes(wasm.limit);
	const jsUsed=bytes(browser?.jsUsed),jsLimit=bytes(browser?.jsLimit);
	const origin=bytes(browser?.originBytes),device=bytes(browser?.deviceBytes);
	// Match numerator and denominator scopes. Origin-wide measurement may
	// overlap both JS and WASM; never add it to either. Device memory is
	// a coarse browser-reported estimate, not a guaranteed allocation.
	let total=null,used=null;
	if(wasmLimit>0&&allocated!==null&&wasmLimit>=allocated){
		total=wasmLimit;used=allocated;
	}else if(jsLimit>0&&jsUsed!==null){
		total=jsLimit;used=jsUsed;
	}else if(device>0&&(origin!==null||allocated>0)){
		total=device;used=origin??allocated;
	}
	// Linux consumers (including btop) expect MemTotal first and may stop
	// at Cached or SwapFree. Put the standard totals ahead of diagnostics.
	if(total!==null){
		fields.MemTotal=total;
		fields.MemFree=fields.MemAvailable=Math.max(0,total-used);
	}
	if(allocated!==null)fields.VibeosWasmHeapAllocated=allocated;
	if(wasmLimit>0&&allocated!==null&&wasmLimit>=allocated)fields.VibeosWasmHeapLimit=wasmLimit;
	for(const [field,value] of [['VibeosBrowserMemory',origin],['VibeosJsHeapUsed',jsUsed],['VibeosJsHeapLimit',jsLimit],['VibeosDeviceMemory',device]]){
		if(value!==null)fields[field]=value;
	}
	fields.SwapTotal=fields.SwapFree=0;
	return fields;
}
