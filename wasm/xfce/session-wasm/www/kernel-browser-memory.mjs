// Browser memory measurements and guest linear-memory capacity are distinct
// scopes: measureUserAgentSpecificMemory can include JS and WASM. Never add
// that origin footprint to either the JS heap or the guest WASM allocations.
const bytes=value=>Number.isSafeInteger(value)&&value>=0?value:null;
export class BrowserMemorySampler {
	constructor(perf,interval=10000){
		this.perf=perf;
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
		return {originBytes:this.originBytes,jsUsed,jsLimit};
	}
	close(){this.active=false;clearInterval(this.timer);}
}

export function measuredMemoryFields(wasm,browser){
	const fields={VibeosWasmHeapAllocated:wasm.allocated,SwapTotal:0,SwapFree:0};
	// Configured maxima, not physical RAM or a promise that the browser
	// can satisfy all growth. No total without all live maxima.
	if(wasm.limit!==null&&Number.isSafeInteger(wasm.limit)&&wasm.limit>=wasm.allocated){
		fields.VibeosWasmHeapLimit=wasm.limit;
		fields.MemTotal=wasm.limit;
		fields.MemFree=fields.MemAvailable=wasm.limit-wasm.allocated;
	}
	for(const [field,key] of [['VibeosBrowserMemory','originBytes'],['VibeosJsHeapUsed','jsUsed'],['VibeosJsHeapLimit','jsLimit']]){
		const value=bytes(browser?.[key]);
		if(value!==null)fields[field]=value;
	}
	return fields;
}
