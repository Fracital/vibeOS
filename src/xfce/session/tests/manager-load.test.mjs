import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseManagerSession,loadManager,loadManagerSession,loadManagerSettings} from '../xfsm-manager-load.ts';
import {XfsmSessionStore} from '../xfsm-session-store.ts';
const path='/home/guest/.cache/sessions/xfce4-session-vibeos:0';
function setup(text,overrides={}){
	const settings={ '/general/SessionName':'Default','/general/FailsafeSessionName':'Default','/sessions/Default/IsFailsafe':true,'/sessions/Default/Count':1,'/sessions/Default/Client0_Command':['panel'],...overrides};
	const writes=[],warnings=[];
	const channel={getProperty:async(k,d)=>settings[k]??d,setProperty:async(k,v)=>{writes.push([k,v]);settings[k]=v;}};
	const store=new XfsmSessionStore({mkdir:async()=>{},readDir:async()=>text===undefined?[]:[path.split('/').pop()],readFile:async()=>new TextEncoder().encode(text)},path);
	return {store,channel,writes,warnings,warn:m=>warnings.push(m)};
}
const valid='[Session: Default]\nCount=1\nClient0_ClientId=one\nClient0_Hostname=vibeos\nClient0_RestartCommand=panel\n';
test('xfsm_manager_choose_session only opens chooser with a nonempty session list',async()=>{
	assert.equal(await chooseManagerSession([],assert.fail,'Default'),undefined);
	const result=await chooseManagerSession([{name:'Default'}],async(s,n)=>{assert.equal(n,'Default');assert.equal(s.length,1);return {kind:'new',name:'Other'};},'Default');
	assert.deepEqual(result,{kind:'new',name:'Other'});
});
test('xfsm_manager_load_session writes chosen name before validating Count and does not reopen cache',async()=>{
	const f=setup('[Session: Default]\nCount=0\n');
	const cfg={name:'Default',chooser:false};
	assert.deepEqual(await loadManagerSession(f.store,f.channel,cfg,assert.fail,f.warn),[]);
	assert.deepEqual(f.writes,[['/general/SessionName','Default']]);
});
test('xfsm_manager_load_settings selects failsafe for no saved clients, new session, or corrupt cache',async()=>{
	for(const data of [undefined,'malformed','[Session: Default]\nCount=0\n']){
		const f=setup(data,{'/general/SessionName':''});
		const result=await loadManagerSettings(f.store,f.channel,{},'vibeos',1,assert.fail,f.warn);
		assert.equal(result.failsafe,true);assert.equal(result.settings.name,'Default');
		assert.deepEqual(result.properties[0].getStrv('RestartCommand'),['panel']);
	}
	const f=setup(valid,{'/chooser/AlwaysDisplay':true});
	const result=await loadManager(f.store,f.channel,'vibeos',1,async()=>({kind:'new',name:'New'}),f.warn);
	assert.equal(result.failsafe,true);assert.equal(result.settings.name,'New');
	assert.deepEqual(f.writes,[]);
});
test('xfsm_manager_load reads compatibility/accessibility before loading saved properties',async()=>{
	const f=setup(valid,{'/compat/LaunchGNOME':true,'/compat/LaunchKDE':true,'/general/StartAssistiveTechnologies':true});
	const result=await loadManager(f.store,f.channel,'vibeos',1,assert.fail,f.warn);
	assert.deepEqual(result.settings,{name:'Default',chooser:false,compatGnome:true,compatKde:true,startAt:true});
	assert.equal(result.failsafe,false);assert.equal(result.properties[0].clientId,'one');
	const cancel=setup(valid,{'/chooser/AlwaysDisplay':true});
	assert.deepEqual(await loadManager(cancel.store,cancel.channel,'vibeos',1,async()=>({kind:'logout'}),cancel.warn),{kind:'logout'});
});
