import test from 'node:test';
import assert from 'node:assert/strict';
import { startupAgents, startAssistiveTechnologies } from '../xfsm-startup-agents.ts';
const run=async settings=>{
 const warnings=[], paths=[];
 await startupAgents({getProperty:async(k,f)=>settings[k]??f},{env:{PATH:'/bin:/usr/bin'},fs:{stat:async p=>{paths.push(p);throw Error('ENOENT');}}},w=>warnings.push(w));
 return {warnings,paths};
};
test('frozen guest searches GNOME then GPG then SSH and reports absent agents in order',async()=>{
 assert.deepEqual(await run({'/compat/LaunchGNOME':true}),{warnings:['No GPG agent found','No SSH authentication agent found'],paths:['/bin/gnome-keyring-daemon','/usr/bin/gnome-keyring-daemon','/bin/gpg-agent','/usr/bin/gpg-agent','/bin/ssh-agent','/usr/bin/ssh-agent']});
});
test('configured and disabled authentication agents preserve upstream warning branches',async()=>{
 assert.deepEqual((await run({'/startup/gpg-agent/enabled':false,'/startup/ssh-agent/type':'gpg-agent'})).warnings,['gpg-agent is configured as SSH agent, but gpg-agent is disabled or not found']);
 assert.deepEqual((await run({'/startup/ssh-agent/type':'unknown'})).warnings,['No GPG agent found','Unknown SSH authentication agent "unknown" set']);
 assert.deepEqual(await run({'/startup/gpg-agent/enabled':false,'/startup/ssh-agent/enabled':false}),{warnings:[],paths:[]});
});
test('assistive login attempts filtered autostart before warning',async()=>{
 const events=[];
 await startAssistiveTechnologies(async()=>{events.push('launch');return 0},w=>events.push(w));
 assert.deepEqual(events,['launch','No assistive technology service provider was started!']);
});
