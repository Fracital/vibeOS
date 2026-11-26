import test from 'node:test';
import assert from 'node:assert/strict';
import { requireSessionBus } from '../xfsm-main.ts';

test('xfsm_dbus_require_session accepts preinstalled guest bus even with empty address',async()=>{
	const fs={stat:async()=>assert.fail('PATH lookup with preinstalled bus')};
	assert.equal(await requireSessionBus({DBUS_SESSION_BUS_ADDRESS:'wasm:bus=session'},['xfce4-session'],fs,assert.fail),true);
	assert.equal(await requireSessionBus({DBUS_SESSION_BUS_ADDRESS:''},['xfce4-session'],fs,assert.fail),true);
});
test('xfsm_dbus_require_session warns and continues on actual guest missing dbus-launch',async()=>{
	const seen=[],warnings=[];
	assert.equal(await requireSessionBus({PATH:'/bin:/usr/bin'},['xfce4-session'],{stat:async p=>{seen.push(p);throw Error('ENOENT');}},s=>warnings.push(s)),true);
	assert.deepEqual(seen,['/bin/dbus-launch','/usr/bin/dbus-launch']);
	assert.deepEqual(warnings,['dbus-launch not found, the desktop will not work properly!']);
});
test('xfsm_dbus_require_session constructs original exec argv and reports exec failure',async()=>{
	const warnings=[];
	const fs={stat:async()=>({directory:false,executable:true})};
	assert.equal(await requireSessionBus({PATH:'/usr/bin'},['xfce4-session','--disable-tcp'],fs,s=>warnings.push(s),async(program,argv)=>{
		assert.equal(program,'dbus-launch');
		assert.deepEqual(argv,['/usr/bin/dbus-launch','--sh-syntax','--exit-with-session','xfce4-session','--disable-tcp']);
		throw Error('EACCES');
	}),false);
	assert.deepEqual(warnings,['Could not spawn /usr/bin/dbus-launch: EACCES']);
});
