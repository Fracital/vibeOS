import test from 'node:test';
import assert from 'node:assert/strict';
import {childSetup,GnomeCompatibility} from '../xfsm-compat-gnome.ts';
import {KdeCompatibility} from '../xfsm-compat-kde.ts';
test('GNOME child_setup keeps lifetime FD in child environment',()=>assert.deepEqual(childSetup(7),{GNOME_KEYRING_LIFETIME_FD:'7'}));
test('GNOME keyring startup parses output and closes only read end',async()=>{
	const calls=[];
	const g=new GnomeCompatibility({pipe:async()=>({readFd:7,closeRead:()=>calls.push('read'),closeWrite:()=>calls.push('write')}),spawn:async(...args)=>{calls.push(args);return {status:0,stdout:'GNOME_KEYRING_PID=123\nA=x=y\nignored\n'};},setenv:(...args)=>calls.push(args),kill:async(...args)=>calls.push(args)},assert.fail);
	await g.startup();await g.startup();
	assert.deepEqual(calls,[[['gnome-keyring-daemon','--start'],7,{GNOME_KEYRING_LIFETIME_FD:'7'}],['GNOME_KEYRING_PID','123'],['A','x=y'],'read']);
	await g.shutdown();await g.shutdown();g.dispose();
	assert.deepEqual(calls.slice(-2),[[123,15],'write']);
});
test('GNOME absent executable warns and keeps lifetime pipe cleanup',async()=>{
	const warnings=[],calls=[];
	const g=new GnomeCompatibility({pipe:async()=>({readFd:7,closeRead:()=>calls.push('read'),closeWrite:()=>calls.push('write')}),spawn:async()=>{throw Error('ENOENT');},setenv:assert.fail,kill:async()=>assert.fail()},v=>warnings.push(v));
	await g.keyringStartup();assert.match(warnings[0],/Failed to run gnome-keyring-daemon/);
	await g.keyringShutdown();g.dispose();assert.deepEqual(calls,['read','write']);
});
test('KDE run_timeout waits for actual child and reports failure',async()=>{
	const warnings=[],calls=[];
	const k=new KdeCompatibility({spawn:async()=>1,waitForExit:async pid=>{calls.push(pid);throw Error('ECHILD');}},v=>warnings.push(v));
	await k.runTimeout(8);assert.deepEqual(calls,[8]);assert.match(warnings[0],/Failed to wait for process 8/);
});
test('KDE run quotes guest argv, startup exports settings, shutdown is idempotent',async()=>{
	const calls=[];
	const k=new KdeCompatibility({spawn:async argv=>{calls.push(argv);return calls.length;},waitForExit:async pid=>{calls.push(pid);return 0;}},assert.fail);
	await k.startup('local/vibeos:123',2);await k.startup('ignored',1);await k.shutdown();await k.shutdown();
	assert.deepEqual(calls.filter(Array.isArray).map(a=>a.slice(4)),[['kdeinit4'],['qdbus','org.kde.klauncher','/KLauncher','setLaunchEnv','SESSION_MANAGER','local/vibeos:123'],['qdbus','org.kde.klauncher','/KLauncher','setLaunchEnv','KDE_MULTIHEAD','true'],['kdeinit4_shutdown']]);
	assert.equal(calls.filter(a=>typeof a==='number').length,4);
	assert.deepEqual(calls[0].slice(0,4),['env','DYLD_FORCE_FLAT_NAMESPACE=','LD_BIND_NOW=true','SESSION_MANAGER=']);
});
