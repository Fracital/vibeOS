import test from 'node:test';
import assert from 'node:assert/strict';
import {LogoutLifecycle,thumbnailDimensions,captureLogoutScreenshot,saveLogoutScreenshot} from '../xfsm-logout-lifecycle.ts';

test('root screenshot ratio is derived from actual backing dimensions',()=>{
	assert.deepEqual(thumbnailDimensions(1280,800),[256,160]);
	assert.deepEqual(thumbnailDimensions(800,1280),[160,256]);
	assert.deepEqual(thumbnailDimensions(512,321),[256,160]);
	assert.deepEqual(thumbnailDimensions(512,323),[256,162]);
	assert.throws(()=>thumbnailDimensions(0,0));
});
test('logout grab retries, screenshot precedes mapping, cancel drops and confirm returns pixels',async()=>{
	const events=[];let probes=0;
	const image={width:2,height:1,rgba:Uint8Array.of(1,2,3,4,5,6,7,8),displayName:'Broadway'};
	const host={
		tryGrabLogoutKeyboard:async target=>{events.push(target);if(target==='hidden'&&probes++===0)return;return()=>events.push('release-'+target);},
		captureRootWindow:async()=>{events.push('capture');return image;},
		openView:async options=>events.push(options.kind),
		closeView:async()=>events.push('close'),
	};
	const dialog=new LogoutLifecycle(host,msg=>assert.fail(msg),async ms=>events.push(ms));
	assert.equal(await dialog.open(false,true),true);
	assert.equal(await dialog.open(false,true),false);
	assert.equal(await dialog.close(false),undefined);
	assert.deepEqual(events,['hidden',50,'hidden','release-hidden','capture','popup','view','release-view','close']);
	await dialog.open(false,true);
	const captured=await dialog.close(true);
	assert.deepEqual(captured,image);
	assert.notEqual(captured.rgba,image.rgba);
});
test('accessibility path skips root capture and keyboard grab and WM close does not recurse',async()=>{
	const events=[];
	const dialog=new LogoutLifecycle({
		openView:async options=>events.push(options),
		closeView:async()=>assert.fail('already closed'),
		tryGrabLogoutKeyboard:async()=>assert.fail('accessibility'),
		captureRootWindow:async()=>assert.fail('accessibility'),
	},msg=>assert.fail(msg));
	await dialog.open(true,true);
	assert.deepEqual(events,[{title:'Log Out',modal:true,resizable:false,kind:'window',decorated:false,keepAbove:true}]);
	assert.equal(await dialog.close(false,true),undefined);
});
test('thumbnail save passes real RGBA to shared scaler and writes only guest cache',async()=>{
	const image={width:1280,height:800,rgba:new Uint8Array(1280*800*4),displayName:'Broadway'};
	const encoded=Uint8Array.of(4,5,6),calls=[];
	const host={encodeScaledRootPng:async (shot,w,h)=>{assert.equal(shot,image);assert.deepEqual([w,h],[256,160]);return encoded;}};
	const fs={mkdir:async (...args)=>calls.push(args),writeFileAtomic:async (...args)=>calls.push(args)};
	await saveLogoutScreenshot(host,fs,{HOME:'/home/user'},'Default',image);
	assert.deepEqual(calls,[['/home/user/.cache/sessions/thumbs-Broadway',true],['/home/user/.cache/sessions/thumbs-Broadway/Default.png',encoded]]);
	await assert.rejects(captureLogoutScreenshot({}),/root backing/);
	await assert.rejects(saveLogoutScreenshot({},fs,{HOME:'/home/user'},'Default',image),/pixbuf scaling/);
});

test('contended keyboard warns after exactly 41 hidden attempts and one mapped attempt',async()=>{
	const events=[];
	const dialog=new LogoutLifecycle({
		tryGrabLogoutKeyboard:async target=>{events.push(target);},
		openView:async()=>events.push('map'),
		closeView:async()=>events.push('unmap'),
	},message=>events.push(message),async ms=>events.push(ms));
	assert.equal(await dialog.open(false,false),true);
	assert.equal(events.filter(x=>x==='hidden').length,41);
	assert.equal(events.filter(x=>x===50).length,40);
	assert.equal(events.filter(x=>x==='view').length,1);
	assert.deepEqual(events.slice(-4),['Failed to grab the keyboard for logout window','map','view','Failed to grab the keyboard for logout window']);
	await dialog.close(false);
	assert.equal(events.at(-1),'unmap');
});

test('close racing view acquisition releases late grab before unmapping and rejects a second dialog',async()=>{
	const events=[];
	let resolveGrab,atGrab;
	const grabbing=new Promise(resolve=>atGrab=resolve);
	const dialog=new LogoutLifecycle({
		tryGrabLogoutKeyboard:async target=>{
			if(target==='hidden')return()=>events.push('release-hidden');
			atGrab();return new Promise(resolve=>resolveGrab=resolve);
		},
		openView:async()=>events.push('map'),
		closeView:async()=>events.push('unmap'),
	},message=>assert.fail(message));
	const opening=dialog.open(false,false);
	await grabbing;
	const closing=dialog.close(false);
	assert.equal(dialog.active,true);
	assert.equal(await dialog.open(false,false),false);
	assert.deepEqual(events,['release-hidden','map']);
	resolveGrab(()=>events.push('release-view'));
	assert.equal(await opening,false);
	await closing;
	assert.equal(dialog.active,false);
	assert.deepEqual(events,['release-hidden','map','release-view','unmap']);
});

test('failed open clears the singleton and unmaps any partial view',async()=>{
	let closes=0;
	const dialog=new LogoutLifecycle({
		tryGrabLogoutKeyboard:async()=>()=>{},
		openView:async()=>{throw Error('map failed');},
		closeView:async()=>{closes++;},
	},message=>assert.fail(message));
	await assert.rejects(dialog.open(false,false),/map failed/);
	assert.equal(dialog.active,false);
	assert.equal(closes,1);
});
