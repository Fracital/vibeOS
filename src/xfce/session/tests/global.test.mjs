import test from 'node:test';
import assert from 'node:assert/strict';
import {delegateIsAuthorized} from '../xfsm-caller.ts';
import {XfsmVerbose} from '../xfsm-global.ts';
test('xfsm_delegate_is_authorized requires a positive caller PID matching guest parent',async()=>{
	const peer={busCall:async(...args)=>{assert.deepEqual(args,['GetConnectionUnixProcessID','s',[':1.7']]);return [42];}};
	assert.equal(await delegateIsAuthorized(peer,':1.7',42),true);
	assert.equal(await delegateIsAuthorized(peer,':1.7',43),false);
	assert.equal(await delegateIsAuthorized(peer,undefined,42),false);
	assert.equal(await delegateIsAuthorized({busCall:async()=>{throw Error('unknown PID');}},':1.7',0),false);
});
test('xfsm_enable_verbose prints its activation once',()=>{
	const out=[];
	const verbose=new XfsmVerbose({},undefined,assert.fail,s=>out.push(s));
	verbose.enable();verbose.enable();
	assert.equal(verbose.isEnabled(),true);
	assert.deepEqual(out,['xfce4-session: Session Manager running in verbose mode.\n']);
});
import {gValueNew,gValueFree} from '../xfsm-global.ts';
test('xfsm_g_value_new initializes null boxed values and zero uchar',()=>{
	assert.equal(gValueNew('string').value,null);
	assert.equal(gValueNew('strv').value,null);
	assert.equal(gValueNew('uchar').value,0);
});
test('xfsm_g_value_free unsets type and releases copied boxed vector',()=>{
	const box=gValueNew('strv'), input=['a'];
	box.set('strv',input);input.push('b');
	assert.deepEqual(box.value,['a']);
	gValueFree(box);gValueFree(null);
	assert.equal(box.type,undefined);assert.equal(box.value,null);
});
