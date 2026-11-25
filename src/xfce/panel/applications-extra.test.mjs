import {test} from 'node:test';
import assert from 'node:assert/strict';
import {uninstallDesktopId,uninstallApplication} from './plugins/application-uninstall.js';
import {Query,launcherScore,normalize,NO_MATCH} from './plugins/whiskermenu/query.js';
import {readPinned,writePinned} from './plugins/docklike/settings.js';

const app=(id,categories,path='/home/user/.local/share/applications/'+id)=>({id,path,name:'App',categories,keywords:[]});
test('uninstall matches both approved categories in user applications only',async()=>{
	const env={HOME:'/home/user'};
	const web=app('vibeos-webapp-a.desktop',['X-vibeOS-WebApps']);
	const wasm=app('vibeos-wasm-user.desktop',['X-vibeOS-WebAssembly']);
	assert.equal(uninstallDesktopId(web,env),web.id);
	assert.equal(uninstallDesktopId(wasm,env),wasm.id);
	assert.equal(uninstallDesktopId(app('vibeos-wasm-hello.desktop',['X-vibeOS-WebAssembly'],'/usr/share/applications/vibeos-wasm-hello.desktop'),env),undefined);
	assert.equal(uninstallDesktopId(app('fake.desktop',['X-vibeOS-WebAssembly']),env),undefined);
	assert.equal(uninstallDesktopId(app('foo.desktop',['Utility']),env),undefined);
	assert.equal(uninstallDesktopId(app('web.desktop',['X-vibeOS-WebApps'],'/home/user/.local/share/applications/nested/web.desktop'),env),undefined);
	const calls=[];
	assert.equal(await uninstallApplication(web,env,{spawn:async argv=>{calls.push(argv);return 1;}}),true);
	assert.deepEqual(calls,[['vibeos-webapp','--uninstall',web.id]]);
	assert.equal(await uninstallApplication(app('foo.desktop',['Utility']),env,{spawn:async()=>assert.fail()}),false);
});
test('Whisker query follows upstream direct, word and character match priority',()=>{
	assert.equal(new Query('App').match('app'),4);
	assert.equal(new Query('App').match('application'),8);
	assert.equal(new Query('App').match('test application'),0x10);
	assert.equal(new Query('foo bar').match('foo and bar'),0x20);
	assert.equal(new Query('bar foo').match('foo and bar'),0x40);
	assert.equal(new Query('app').match('wrapper'),0x80);
	assert.equal(new Query('fm').matchAsCharacters('file manager'),0x100);
	assert.equal(new Query('flm').matchAsCharacters('file manager'),0x200);
	assert.equal(new Query('no').match('file manager'),NO_MATCH);
	assert.equal(normalize('Straße'),'strasse');
	assert.equal(launcherScore({...app('x.desktop',[]),name:'File Manager'},new Query('fm')),0x500);
});
test('Docklike GLib string-list retains order, legacy paths, escapes and unrelated settings',()=>{
	const text='[user]\niconSize=24\npinned=/usr/share/applications/thunar.desktop;web\\;app;xfce4-terminal;\n[other]\nkeep=true\n';
	assert.deepEqual(readPinned(text),['thunar','web;app','xfce4-terminal']);
	const updated=writePinned(text,['web;app','thunar']);
	assert.deepEqual(readPinned(updated),['web;app','thunar']);
	assert.ok(updated.includes('iconSize=24'));assert.ok(updated.includes('[other]\nkeep=true'));
	assert.equal(readPinned(writePinned('',[])).length,0);
});
