const assert = require('node:assert/strict');
const { test } = require('node:test');
const { XfconfClient, variantFor } = require('../../../../.parity/settings-tests/vgtk/platform/xfconfChannel.js');
const { ShortcutsProvider } = require('../../../../.parity/settings-tests/xfce/settings/keyboard/xfce-shortcuts-provider.js');
const { KeyboardSettings } = require('../../../../.parity/settings-tests/xfce/settings/keyboard/xfce-keyboard-settings.js');

function fixture() {
	const shortcuts = 'xfce4-keyboard-shortcuts';
	const data = new Map([
		[shortcuts + ':/providers', variantFor(['xfwm4'])],
		[shortcuts + ':/commands/default/<Alt>F2', variantFor('xfce4-appfinder --collapsed')],
		[shortcuts + ':/commands/default/<Alt>F2/startup-notify', variantFor(true)],
		[shortcuts + ':/xfwm4/default/<Alt>F4', variantFor('close_window_key')],
		['keyboards:/Default/KeyRepeat', variantFor(true)],
		['xsettings:/Net/CursorBlinkTime', variantFor(900, 'i')],
	]);
	const calls = [], events = [];
	let emit;
	const key = (channel, path) => channel + ':' + path;
	const within = (path, base) => base === '/' || path === base || path.startsWith(base + '/');
	const transport = {
		async get(channel, path) { return structuredClone(data.get(key(channel,path))); },
		async getAll(channel, base) {
			return Object.fromEntries([...data].filter(([k]) => k.startsWith(channel + ':'))
				.map(([k,v]) => [k.slice(channel.length+1),structuredClone(v)]).filter(([p]) => within(p,base)));
		},
		async set(channel,path,value) {
			calls.push(['set',channel,path,structuredClone(value)]);
			data.set(key(channel,path),structuredClone(value));
			emit(channel,path,value);
		},
		async reset(channel,path,recursive) {
			calls.push(['reset',channel,path,recursive]);
			for (const k of [...data.keys()]) {
				if (!k.startsWith(channel + ':')) continue;
				const p = k.slice(channel.length+1);
				if (p === path || recursive && within(p,path)) {
					data.delete(k);
					emit(channel,p,undefined);
				}
			}
		},
		subscribe(callback) { emit = callback; return () => {}; },
	};
	const client = new XfconfClient(transport);
	const channel = client.channel(shortcuts);
	return {data, calls, events, client, channel, shortcuts,
		provider: new ShortcutsProvider(channel,'commands'),
		keyboard: new KeyboardSettings({xfconf:client}, (type,payload) => events.push([type,payload]))};
}

test('provider registers, clones default subtree including startup notify, then enables override', async () => {
	const f = fixture();
	await f.provider.constructed();
	assert.deepEqual(await f.channel.getProperty('/providers'), ['xfwm4','commands']);
	assert.deepEqual(await f.provider.getShortcuts(), [{
		propertyName:'/commands/custom/<Alt>F2',shortcut:'<Alt>F2',command:'xfce4-appfinder --collapsed',snotify:true
	}]);
	assert.deepEqual(f.calls.at(-1), ['set',f.shortcuts,'/commands/custom/override',variantFor(true,'b')]);
});

test('shortcut writes reset existing subtree, set notification before command, remove notification on edit', async () => {
	const f = fixture();
	await f.provider.constructed();
	f.calls.length = 0;
	await f.provider.setShortcut('<Alt>F2','new-app',true);
	assert.deepEqual(f.calls, [
		['reset',f.shortcuts,'/commands/custom/<Alt>F2',true],
		['set',f.shortcuts,'/commands/custom/<Alt>F2/startup-notify',variantFor(true,'b')],
		['set',f.shortcuts,'/commands/custom/<Alt>F2',variantFor('new-app','s')],
	]);
	await f.provider.setShortcut('<Alt>F2','other-app',false);
	assert.equal((await f.provider.getShortcut('<Alt>F2')).snotify,false);
	await f.provider.resetShortcut('<Alt>F2');
	assert.equal(await f.provider.getShortcut('<Alt>F2'),undefined);
	await f.provider.resetToDefaults();
	assert.equal((await f.provider.getShortcut('<Alt>F2')).command,'xfce4-appfinder --collapsed');
});

test('cross-provider conflicts keep old shortcut until confirmed; raw Return and space rejected', async () => {
	const f = fixture();
	await f.keyboard.constructed();
	assert.equal(await f.keyboard.validateShortcut('Return',async()=>true),false);
	assert.equal(await f.keyboard.validateShortcut('space',async()=>true),false);
	let seen;
	assert.equal(await f.keyboard.validateShortcut('<Alt>F4',async info=>{seen=info;return false;}),false);
	assert.equal(seen.provider.name,'xfwm4');
	assert.equal(seen.shortcut.command,'close_window_key');
	assert.equal(await f.channel.getProperty('/xfwm4/custom/<Alt>F4'),'close_window_key');
	assert.equal(await f.keyboard.validateShortcut('<Alt>F4',async()=>true),true);
	assert.equal(await f.channel.getProperty('/xfwm4/custom/<Alt>F4'),undefined);
	await f.keyboard.addShortcut('<Alt>F4','thunar',false);
	assert.equal(await f.channel.getProperty('/commands/custom/<Alt>F4'),'thunar');
	f.keyboard.dispose();
});

test('behavior settings write original channels and wire signatures, external change reaches worker', async () => {
	const f = fixture();
	await f.keyboard.constructed();
	assert.ok(f.events.some(([type,payload])=>type==='binding' && payload.path==='/Net/CursorBlinkTime' && payload.value===900));
	await f.keyboard.setBinding('/Default/KeyRepeat/Rate',35);
	await f.keyboard.setBinding('/Net/CursorBlink',true);
	assert.equal(f.data.get('keyboards:/Default/KeyRepeat/Rate').signature,'i');
	assert.equal(f.data.get('xsettings:/Net/CursorBlink').signature,'b');
	await f.client.channel('xsettings').setProperty('/Net/CursorBlinkTime',1100,'i');
	assert.ok(f.events.some(([type,payload])=>type==='binding' && payload.path==='/Net/CursorBlinkTime' && payload.value===1100));
	await assert.rejects(f.keyboard.setBinding('/Default/KeyRepeat','true'),/Invalid/);
	f.keyboard.dispose();
});

test('keyboard main replays settings after view mount, honors optional shortcut command and does not replace conflicts without confirmation',async()=>{
	const {main,parseShortcutsOption}=require('../../../../.parity/settings-tests/xfce/settings/keyboard/main.js');
	assert.deepEqual(parseShortcutsOption(['xfce4-keyboard-settings','--shortcuts']),{show:true});
	assert.deepEqual(parseShortcutsOption(['xfce4-keyboard-settings','--shortcuts=thunar']),{show:true,command:'thunar'});
	assert.deepEqual(parseShortcutsOption(['xfce4-keyboard-settings']),{show:false});
	const f=fixture(),opened=[];
	const h=await main({async openView(options){opened.push(options);f.events.length=0;}},{services:{xfconf:f.client},argv:['xfce4-keyboard-settings','--shortcuts=thunar'],send:(type,payload)=>f.events.push([type,payload])});
	assert.equal(opened[0].title,'Keyboard');
	assert.ok(f.events.some(([type,p])=>type==='binding'&&p.path==='/Net/CursorBlinkTime'&&p.value===900));
	await h.receive({type:'ready'});await h.receive({type:'ready'});
	assert.deepEqual(f.events.filter(([type])=>type==='show-shortcuts'),[['show-shortcuts',{show:true,command:'thunar'}]]);
	await h.receive({type:'check-shortcut',payload:{request:1,shortcut:'<Alt>F4'}});
	assert.deepEqual(f.events.at(-1),['shortcut-check',{request:1,valid:true,conflict:{provider:'xfwm4',command:'close_window_key'}}]);
	await h.receive({type:'save-shortcut',payload:{shortcut:'<Alt>F4',command:'thunar',snotify:false,confirmed:false}});
	assert.equal(await f.channel.getProperty('/xfwm4/custom/<Alt>F4'),'close_window_key');
	await h.receive({type:'save-shortcut',payload:{shortcut:'<Alt>F4',command:'thunar',snotify:false,confirmed:true}});
	assert.equal(await f.channel.getProperty('/xfwm4/custom/<Alt>F4'),undefined);
	assert.equal(await f.channel.getProperty('/commands/custom/<Alt>F4'),'thunar');
	h.dispose();
});
