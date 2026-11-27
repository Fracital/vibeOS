// Linux kernel/sched/loadavg.c calc_load, with the fixed-point constants
// from include/linux/sched/loadavg.h. BigInt avoids JS 32-bit shifts.
export const FSHIFT=11n;
export const FIXED_1=1n<<FSHIFT;
export const EXP=[1884n,2014n,2037n];

export function calcLoad(load,exp,active) {
	let newload=load*exp+active*(FIXED_1-exp);
	if(active>=load)newload+=FIXED_1-1n;
	return newload/FIXED_1;
}
export function formatLoad(load){
	// proc/loadavg.c rounds with FIXED_1/200 before LOAD_INT/LOAD_FRAC.
	const rounded=load+FIXED_1/200n;
	const integer=rounded/FIXED_1,fraction=(rounded%FIXED_1)*100n/FIXED_1;
	return integer+'.'+String(fraction).padStart(2,'0');
}

export class GuestLoadAverage {
	constructor(){
		this.loads=[0n,0n,0n];
		this.available=false;
		this.lastSample=null;
	}
	sample(now,snapshot){
		if(!snapshot.available||!Number.isSafeInteger(snapshot.running)||snapshot.running<0){
			this.available=false;
			this.loads=[0n,0n,0n];
			this.lastSample=null;
			return false;
		}
		// Timer quantization and interval catch-up can deliver a callback
		// slightly early. Accept one observed five-second window within
		// 100 ms of its nominal boundary, not a second sample on a read.
		if(this.lastSample!==null&&now-this.lastSample<4900)return this.available;
		// A suspended/throttled browser has no observations for missed
		// intervals. Restart the measured sequence instead of inventing
		// historical active counts or pretending those windows were idle.
		if(this.lastSample!==null&&now-this.lastSample>=10000)this.loads=[0n,0n,0n];
		this.lastSample=now;
		const active=BigInt(snapshot.running)*FIXED_1;
		this.loads=this.loads.map((load,i)=>calcLoad(load,EXP[i],active));
		this.available=true;
		return true;
	}
	text(running,total,lastPid){
		return this.loads.map(formatLoad).join(' ')+` ${running}/${total} ${lastPid}\n`;
	}
}
