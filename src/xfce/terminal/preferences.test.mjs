import {test} from 'node:test';
import assert from 'node:assert/strict';
import {TerminalPreferences,preferenceNames,defaultPreference,transformPreference} from '../../../.parity/app-oracle/js/preferences.js';
function fixture(){
	const state=new Map(),writes=[],handlers=new Map();let id=0;
	const channel={getProperty:async k=>state.get(k),setProperty:async(k,v,s)=>{writes.push([k,v,s]);state.set(k,v);for(const h of handlers.values())h(channel,k,v);},connect:(s,h)=>{handlers.set(++id,h);return id;},disconnect:i=>handlers.delete(i)};
	return {p:new TerminalPreferences(channel),state,writes,handlers};
}
test('upstream defaults and typed xfconf storage',async()=>{
	const {p,state,writes}=fixture();
	assert.equal(preferenceNames.length,95);
	assert.equal(await p.get('font-name'),'Monospace 12');
	assert.equal(await p.get('scrolling-lines'),1000);
	assert.equal(await p.get('title-mode'),2);
	assert.equal(defaultPreference('color-palette').split(';').length,16);
	await p.set('scrolling-lines',4000);await p.set('title-mode',1);await p.set('misc-bell',true);await p.set('cell-width-scale',1.25);
	assert.deepEqual(writes,[['/scrolling-lines',4000,'u'],['/title-mode','TERMINAL_TITLE_PREPEND','s'],['/misc-bell',true,'b'],['/cell-width-scale',1.25,'d']]);
	assert.equal(await p.get('title-mode'),1);
	state.set('/title-mode','unknown');assert.equal(await p.get('title-mode'),0);
	await p.set('scrolling-lines',-1);await p.set('title-mode',8);assert.equal(writes.length,4);
	assert.equal(Object.keys(await p.snapshot()).length,95);
});
test('legacy transforms, migration, notifications and disconnect',async()=>{
	const {p,writes,handlers}=fixture(),events=[];
	p.subscribe(n=>events.push(n));
	assert.equal(transformPreference('misc-bell','false'),true);
	assert.equal(transformPreference('misc-bell','FALSE'),false);
	const entries={FontName:'Mono 11',ScrollingLines:'2000',MiscBell:'TRUE',TitleMode:'TERMINAL_TITLE_HIDE'};
	for(let n=1;n<=16;n++)entries['ColorPalette'+n]='#'+n;
	await p.migrate(entries,true);
	assert.equal(await p.get('font-name'),'Mono 11');
	assert.equal(await p.get('title-mode'),3);
	assert.equal((await p.get('color-palette')).split(';').length,16);
	assert.equal(events.length,5);assert.equal(writes.length,5);
	p.dispose();assert.equal(handlers.size,0);
});
