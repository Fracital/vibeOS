import test from 'node:test';
import assert from 'node:assert/strict';
import {fallbackAuth,fallbackCanSleep,fallbackTryAction} from '../xfsm-shutdown-fallback.ts';
import {loadKioskSettings,XfsmGuestShutdown} from '../xfsm-shutdown.ts';
import {XfsmInhibitor} from '../xfsm-inhibitor.ts';
import {XfsmInhibition,InhibitionFlag} from '../xfsm-inhibition.ts';
import {createSessionActions} from '../session-actions.ts';

test('frozen fallback has no backend or polkit and reports compiled command text',()=>{
	for(const action of ['shutdown','restart','suspend','hibernate','hybrid-sleep'])assert.equal(fallbackAuth(action),false);
	for(const action of ['suspend','hibernate','hybrid-sleep'])assert.equal(fallbackCanSleep(action),false);
	assert.throws(()=>fallbackTryAction('shutdown'),/Failed to shutdown \(\/sbin\/shutdown -h now\)/);
	assert.throws(()=>fallbackTryAction('restart'),/Failed to restart \(\/sbin\/shutdown -r now\)/);
	for(const action of ['suspend','hibernate','hybrid-sleep'])assert.throws(()=>fallbackTryAction(action),new RegExp('Failed to '+action+' \\(\/usr\/bin\/false\\)'));
});

test('kiosk policy uses guest UID/group, module override, common group, global default',async()=>{
	const files=new Map([
		['/etc/passwd','root:x:0:0:root:/root:/bin/sh\nxfce:x:1000:1000:vibeOS User:/home/xfce:/bin/sh'],
		['/etc/group','root:x:0:\nusers:x:1000:'],
		['/etc/xdg/xfce4/kiosk/kioskrc','[General]\nDefault=NONE\n[xfce4-session]\nShutdown=%users\nSaveSession=root'],
	]);
	const fs={readFile:async p=>{if(!files.has(p))throw Error('ENOENT');return new TextEncoder().encode(files.get(p));}};
	assert.deepEqual(await loadKioskSettings(fs),{shutdown:true,saveSession:false});
	files.set('/etc/xdg/xfce4/kiosk/xfce4-session.kioskrc','Shutdown=NONE\nSaveSession=xfce\n');
	assert.deepEqual(await loadKioskSettings(fs),{shutdown:false,saveSession:true});
	files.delete('/etc/xdg/xfce4/kiosk/kioskrc');files.delete('/etc/xdg/xfce4/kiosk/xfce4-session.kioskrc');
	assert.deepEqual(await loadKioskSettings(fs),{shutdown:true,saveSession:true});
	files.delete('/etc/passwd');
	assert.deepEqual(await loadKioskSettings(fs),{shutdown:false,saveSession:false});
});

test('shutdown helper owns kiosk and inhibitor queries, locks before sleep fallback, never calls host power',async()=>{
	const calls=[],inhibitors=new XfsmInhibitor();
	const actions=createSessionActions({lock:()=>calls.push('lock'),logout:()=>calls.push('logout'),shutdown:()=>assert.fail('host power'),restart:()=>assert.fail('host power')});
	const channel={getProperty:async(key,fallback)=>key==='/shutdown/LockScreen'?true:fallback};
	const h=new XfsmGuestShutdown(actions,inhibitors,{shutdown:false,saveSession:false},channel);
	assert.equal(h.canSaveSession(),false);assert.equal(h.canLogout(),true);assert.equal(h.hasUpdatePrepared(),false);
	assert.deepEqual(await h.capabilities(),{lock:true,logout:true,restart:false,shutdown:false,suspend:false,hibernate:false,'switch-user':false});
	await assert.rejects(h.tryType('shutdown'),/blocked by the kiosk/);
	await assert.rejects(h.tryType('suspend'),/Failed to suspend/);
	assert.deepEqual(calls,['lock']);
	inhibitors.add(new XfsmInhibition('editor',0,InhibitionFlag.Logout,'busy',42));
	assert.equal(h.canLogout(),false);
	await assert.rejects(h.invoke('logout'),/unavailable/);
	inhibitors.remove(42);await h.invoke('logout');
	assert.deepEqual(calls,['lock','logout']);
	h.dispose();await assert.rejects(h.invoke('lock'),/disposed/);
});
