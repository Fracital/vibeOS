import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ProcKernel} from '../www/proc-kernel.mjs';

test('pick validates live PID, cancels on signal and owner exit, rejects overlapping picks',async()=>{
	let resolvePick,observed;
	const k=new ProcKernel({programs:{},log:()=>{},shellApi:()=>({pickWindow(signal){
		observed=signal;
		return new Promise(resolve=>{resolvePick=resolve;signal.addEventListener('abort',()=>resolve(0),{once:true});});
	}})});
	const requester=k.registerPageProcess({argv:['xfce4-taskmanager']});
	const target=k.registerPageProcess({argv:['thunar']});
	const first=k.pickWindow(requester);
	assert.equal(await k.pickWindow(target),-10);
	resolvePick(target);
	assert.equal(await first,target);
	const stale=k.pickWindow(requester);
	k.unregisterPageProcess(target);
	resolvePick(target);
	assert.equal(await stale,0);
	const controller=new AbortController();
	const pending=k.pickWindow(requester,controller.signal);
	controller.abort();
	assert.equal(await pending,0);
	assert.equal(observed.aborted,true);
	const untilExit=k.pickWindow(requester);
	k.kill(requester,9);
	assert.equal(await untilExit,0);
	assert.equal(await k.pickWindow(requester),-71);
});
