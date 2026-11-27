// top.c signals_set, sig_endpgm, sig_paused, sig_resize.
// The session provider must deliver caught signals and implement real stop
// and continue. No fake process stop or host process signals.
export type SignalAction='ignore'|'exit'|'pause'|'resize'|'fatal';
export function signal_action(sig:number,batch:boolean):SignalAction{
	if(sig===1&&batch)return 'ignore';
	if([1,2,3,10,12,13,14,15].includes(sig))return 'exit';
	if([20,21,22].includes(sig))return 'pause';
	if([18,28].includes(sig))return 'resize';
	if([9,17,19].includes(sig))return 'ignore'; // uncatchable or SIGCHLD
	return 'fatal';
}
export interface SignalHost {
	restore():Promise<void>;
	enter():Promise<void>;
	invalidate?():void;
	suspendSelf?():Promise<void>; // resolves only after real SIGCONT
	error(text:string):Promise<void>;
}
export async function apply_signal(host:SignalHost,sig:number,batch:boolean):Promise<{exit:number|null;redraw:boolean}>{
	switch(signal_action(sig,batch)){
		case 'ignore':return {exit:null,redraw:false};
		case 'exit':return {exit:0,redraw:false};
		case 'resize':host.invalidate?.();return {exit:null,redraw:true};
		case 'pause':
			if(!host.suspendSelf)throw Error('Session job control: stop/continue unavailable');
			if(!batch)await host.restore();
			await host.suspendSelf();
			if(!batch)await host.enter();
			host.invalidate?.();return {exit:null,redraw:true};
		case 'fatal':
			// Guest re-raise requires a provider API. Preserve nonzero status
			// instead of reporting successful termination.
			await host.error('top: fatal signal '+sig+'\n');
			return {exit:128+sig,redraw:false};
	}
}
