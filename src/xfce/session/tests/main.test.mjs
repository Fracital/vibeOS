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

test('manager GOption parsing distinguishes boot, version, help and invalid options',async()=>{
	const {parseManagerOptions}=await import('../xfsm-main.ts');
	assert.deepEqual(parseManagerOptions(['xfce4-session','--disable-tcp']),{kind:'start',disableTcp:true});
	assert.deepEqual(parseManagerOptions(['xfce4-session','--display',':1','--','--disable-tcp']),{kind:'start',disableTcp:false});
	assert.match(parseManagerOptions(['xfce4-session','-V']).stdout,/xfce4-session 4.21.2-dev-0a38247 \(Xfce 4.21\)/);
	assert.match(parseManagerOptions(['xfce4-session','--help']).stdout,/--disable-tcp +Disable binding to TCP ports/);
	assert.equal(parseManagerOptions(['xfce4-session','--unknown']).code,1);
});
test('manager process entry installs signal policy and rejects duplicate before parsing options',async()=>{
	const {runManagerCommand}=await import('../xfsm-main.ts');
	const events=[],output=[];
	const services={fs:{stat:async()=>assert.fail()},ignoreSigpipe:async()=>events.push('ignore'),initialize:async()=>events.push('init'),start:async disable=>{events.push(disable);return 0;}};
	const make=(args,env={})=>({argv:['xfce4-session',...args],env:{DBUS_SESSION_BUS_ADDRESS:'wasm:bus=session',...env},stdout:b=>output.push(new TextDecoder().decode(b)),stderr:b=>output.push(new TextDecoder().decode(b))});
	assert.equal(await runManagerCommand(make(['--version'],{SESSION_MANAGER:'existing'}),services),1);
	assert.deepEqual(events,['ignore']);assert.match(output.pop(),/Another session manager/);
	assert.equal(await runManagerCommand(make(['--version']),services),0);
	assert.deepEqual(events,['ignore','ignore','init']);assert.match(output.pop(),/Copyright \(c\) 2003-2026/);
	assert.equal(await runManagerCommand(make(['--disable-tcp']),services),0);
	assert.deepEqual(events.slice(-3),['ignore','init',true]);
});
