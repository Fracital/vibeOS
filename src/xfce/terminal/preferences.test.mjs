import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TerminalPreferences,preferenceNames,defaultPreference,transformPreference,rcParse,rcParseLine,resourceConfigDirs,resourceLookup} from './preferences.ts';
function fixture(){
	const state=new Map(),writes=[],handlers=new Map();let id=0;
	const channel={getProperty:async k=>state.get(k),setProperty:async(k,v,s)=>{writes.push([k,v,s]);state.set(k,v);for(const h of handlers.values())h(channel,k,v);},connect:(s,h)=>{handlers.set(++id,h);return id;},disconnect:i=>handlers.delete(i)};
	return {p:new TerminalPreferences(channel),state,writes,handlers};
}
// a guest file tree confined to the test
function files(tree){
	return {
		async readFile(path){if(!(path in tree))throw Object.assign(Error('ENOENT '+path),{code:'ENOENT'});return new TextEncoder().encode(tree[path]);},
		async stat(path){if(!(path in tree))throw Object.assign(Error('ENOENT '+path),{code:'ENOENT'});return {directory:false};},
	};
}
test('the 94 bcc92696 properties, their defaults and typed xfconf storage',async()=>{
	const {p,state,writes}=fixture();
	assert.equal(preferenceNames.length,94);
	assert.ok(!preferenceNames.includes('binding-shift-enter'));
	assert.equal(await p.get('font-name'),'Monospace 12');
	assert.equal(await p.get('scrolling-lines'),1000);
	assert.equal(await p.get('title-mode'),2);
	assert.equal(defaultPreference('color-palette').split(';').length,16);
	await p.set('scrolling-lines',4000);await p.set('title-mode',1);await p.set('misc-bell',true);await p.set('cell-width-scale',1.25);
	assert.deepEqual(writes,[['/scrolling-lines',4000,'u'],['/title-mode','TERMINAL_TITLE_PREPEND','s'],['/misc-bell',true,'b'],['/cell-width-scale',1.25,'d']]);
	assert.equal(await p.get('title-mode'),1);
	state.set('/title-mode','unknown');assert.equal(await p.get('title-mode'),0);
	assert.equal(await p.set('scrolling-lines',-1),false);assert.equal(await p.set('title-mode',8),false);assert.equal(writes.length,4);
	assert.equal(Object.keys(await p.snapshot()).length,94);
	// without a channel (xfconf_init failed) every property is its default
	assert.equal(await new TerminalPreferences().get('scrolling-lines'),1000);
});
test('transform_string_to_* of terminal_preferences_class_init',()=>{
	assert.equal(transformPreference('misc-bell','false'),true);
	assert.equal(transformPreference('misc-bell','FALSE'),false);
	assert.equal(transformPreference('scrolling-lines',' 12abc'),12);
	assert.equal(transformPreference('scrolling-lines','-1'),4294967295);
	assert.equal(transformPreference('scrolling-lines','99999999999'),4294967295);
	assert.equal(transformPreference('cell-width-scale','1.5x'),1.5);
	assert.equal(transformPreference('title-mode','TERMINAL_TITLE_HIDE'),3);
});
test('XfceRcSimple lines: groups, escapes, trimming and one character keys',()=>{
	assert.deepEqual(rcParseLine('  [Configuration] junk\n'),{section:'Configuration'});
	assert.deepEqual(rcParseLine('Key = a\\tb\\ \n'),{key:'Key',value:'a\tb ',locale:null});
	assert.deepEqual(rcParseLine('Name[de]=x\n'),{key:'Name',value:'x',locale:'de'});
	assert.equal(rcParseLine('K=1\n'),null);
	assert.equal(rcParseLine('# c=1\n'),null);
	const groups=rcParse('A0=x\n[Configuration]\nFontName=Mono 9\nFontName=Mono 10\n[Other]\nX1=y\n[Configuration]\nMiscBell=TRUE\n');
	assert.deepEqual(Object.fromEntries(groups.get('Configuration')),{FontName:'Mono 10',MiscBell:'TRUE'});
});
test('terminal_preferences_load_rc_file: lookup order, migration, notifications',async()=>{
	assert.deepEqual(resourceConfigDirs({HOME:'/home/u'}),['/home/u/.config','/etc/xdg']);
	assert.deepEqual(resourceConfigDirs({HOME:'/home/u',XDG_CONFIG_HOME:'/c',XDG_CONFIG_DIRS:'/a:/etc/xdg:/b'}),['/c','/a','/etc/xdg','/b']);
	const tree={'/etc/xdg/xfce4/terminal/terminalrc':'[Configuration]\nFontName=Sys 8\n','/home/u/.config/Terminal/terminalrc':'[Configuration]\nFontName=Old 7\n'};
	assert.equal(await resourceLookup(files(tree),{HOME:'/home/u'},'xfce4/terminal/terminalrc'),'/etc/xdg/xfce4/terminal/terminalrc');
	// the new location wins and the channel exists: no migration
	let f=fixture();
	assert.equal(await f.p.init(async()=>['xfce4-terminal'],files(tree),{HOME:'/home/u'}),null);
	assert.equal(f.writes.length,0);
	// the old Terminal location also migrates ColorPalette1..16
	f=fixture();const events=[];f.p.subscribe(n=>events.push(n));
	const old={'/home/u/.config/Terminal/terminalrc':'[Configuration]\nFontName=Mono 11\nScrollingLines=2000\nMiscBell=TRUE\nTitleMode=TERMINAL_TITLE_HIDE\nScrollingLines=99999999999\n'+
		Array.from({length:16},(_,i)=>'ColorPalette'+(i+1)+'=#'+(i+1)).join('\n')+'\n'};
	assert.equal(await f.p.init(async()=>[],files(old),{HOME:'/home/u'}),'/home/u/.config/Terminal/terminalrc');
	assert.equal(await f.p.get('font-name'),'Mono 11');
	assert.equal(await f.p.get('title-mode'),3);
	// an out of range uint is refused, as g_object_set_property validates it
	assert.equal(f.state.get('/scrolling-lines'),undefined);
	assert.equal((await f.p.get('color-palette')).split(';').length,16);
	assert.equal(f.writes.length,4);
	// each property notifies once after the thaw, missing ones too; the
	// refused scrolling-lines does not
	assert.equal(new Set(events).size,93);
	assert.equal(events.length,93);
	f.p.dispose();assert.equal(f.handlers.size,0);
	// 15 palette entries still migrate, with a trailing separator
	f=fixture();
	await f.p.loadRcFile(files({'/home/u/.config/Terminal/terminalrc':'[Configuration]\n'+Array.from({length:15},(_,i)=>'ColorPalette'+(i+1)+'=#'+(i+1)).join('\n')}),{HOME:'/home/u'});
	assert.ok((await f.p.get('color-palette')).endsWith('#15;'));
});
