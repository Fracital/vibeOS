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
	assert.deepEqual(parseManagerOptions(['xfce4-session','--class','x','--','--disable-tcp']),{kind:'start',disableTcp:false});
	// the wasm Broadway GDK opens only its own display
	assert.deepEqual(parseManagerOptions(['xfce4-session','--display',':1','-V']),{kind:'exit',code:1,stderr:"xfce4-session: Cannot open display: :1.\nType 'xfce4-session --help' for usage.\n"});
	assert.equal(parseManagerOptions(['xfce4-session','--display=','-V']).stderr,"xfce4-session: Cannot open display: .\nType 'xfce4-session --help' for usage.\n");
	assert.equal(parseManagerOptions(['xfce4-session','-V'],{BROADWAY_DISPLAY:':9'}).stderr,"xfce4-session: Cannot open display: .\nType 'xfce4-session --help' for usage.\n");
	assert.equal(parseManagerOptions(['xfce4-session','-V'],{DISPLAY:':9'}).code,0);
	assert.equal(parseManagerOptions(['xfce4-session','--display',':1','--help']).code,0);
	assert.equal(parseManagerOptions(['xfce4-session','--display',':1','--nonsense']).stderr,"xfce4-session: Unknown option --nonsense.\nType 'xfce4-session --help' for usage.\n");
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

test('standalone daemon GOption help and GLib log prefix match frozen build',async()=>{
	const {parseManagerOptions,managerLogLine}=await import('../xfsm-main.ts');
	const version=parseManagerOptions(['xfce4-session','-V']).stdout;
	assert.ok(version.endsWith('xfce4-session/-/issues>.\n'));
	const help=parseManagerOptions(['xfce4-session','-h']).stdout;
	assert.match(help,/-h, --help +Show help options/);
	assert.match(parseManagerOptions(['xfce4-session','--help-all']).stdout,/--gdk-debug=FLAGS +GDK debugging flags to set/);
	assert.match(parseManagerOptions(['xfce4-session','--help-gtk']).stdout,/--gtk-no-debug=FLAGS +GTK\+ debugging flags to unset/);
	const t=new Date(2026,10,26,11,31,25,1);
	assert.equal(managerLogLine(42,'WARNING','No GPG agent found',true,t),'\n(process:42): xfce4-session-\x1b[1;33mWARNING\x1b[0m **: \x1b[34m11:31:25.001\x1b[0m: No GPG agent found\n');
	assert.equal(managerLogLine(42,'CRITICAL','The given address is empty',false,t),'\n(process:42): xfce4-session-CRITICAL **: 11:31:25.001: The given address is empty\n');
});
