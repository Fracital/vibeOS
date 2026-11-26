const { registerHooks } = require('node:module');
const { test } = require('node:test');
const assert = require('node:assert/strict');
registerHooks({resolve(specifier,context,next){
	try{return next(specifier,context)}
	catch(e){if(specifier.startsWith('.')&&!specifier.endsWith('.ts'))return next(specifier+'.ts',context);throw e;}
}});
const {ThunarPreferences,propertySpecs,readLegacyConfiguration}=require('../thunar-preferences.ts');
function fixture(initial={}){
	const store=new Map(Object.entries(initial)),calls=[],handlers=new Map();
	let next=1;
	const emit=(path,value)=>{for(const fn of handlers.values())fn(channel,path,value)};
	const channel={
		async getProperty(p){return store.get(p)},getCached(p){return store.get(p)},
		async setProperty(p,v,s){calls.push(['set',p,v,s]);store.set(p,v);emit(p,v)},
		async resetProperty(p,r){calls.push(['reset',p,r]);store.delete(p);emit(p,undefined)},
		async hasProperty(p){return store.has(p)},async prefetch(p){calls.push(['prefetch',p])},
		connect(name,fn){assert.equal(name,'property-changed');handlers.set(next,fn);return next++},
		disconnect(id){handlers.delete(id)}
	};
	return {channel,store,calls,remote(p,v){if(v===undefined)store.delete(p);else store.set(p,v);emit(p,v)},handlers};
}
test('all 100 non-VTE properties and dynamic capability defaults',()=>{
	const p=new ThunarPreferences(null,{trash:false,metadata:true});
	assert.equal(Object.keys(propertySpecs).length,100);
	assert.equal(p.getProperty('default-view'),'void');
	assert.equal(p.getProperty('last-window-width'),640);
	assert.equal(p.getProperty('last-window-height'),480);
	assert.equal(p.getProperty('misc-show-delete-action'),true);
	assert.equal(p.getProperty('misc-highlighting-enabled'),true);
	assert.equal(p.getProperty('misc-status-bar-active-info'),15);
	assert.equal(p.getProperty('last-icon-view-zoom-level'),'THUNAR_ZOOM_LEVEL_100_PERCENT');
	assert.equal(p.getProperty('misc-thumbnail-max-file-size'),0n);
	assert.equal(p.getProperty('last-tabs-left'),null);
	assert.throws(()=>p.getProperty('terminal-visible'),/Unknown/);
});
test('legacy migration preserves existing values and writes upstream names',async()=>{
	const f=fixture({'/last-window-width':900});
	const p=new ThunarPreferences(f.channel,{trash:true,metadata:false});
	await p.init(async()=>new Map([['LastWindowWidth','800'],['LastWindowHeight','500'],['MiscSingleClick','TRUE'],['MiscShowThumbnails','FALSE'],['LastSortOrder','GTK_SORT_DESCENDING']]));
	assert.equal(p.getProperty('last-window-width'),900);
	assert.equal(p.getProperty('last-window-height'),500);
	assert.equal(p.getProperty('misc-single-click'),true);
	assert.equal(p.getProperty('last-sort-order'),'GTK_SORT_DESCENDING');
	assert.equal(p.getProperty('misc-thumbnail-mode'),'THUNAR_THUMBNAIL_MODE_NEVER');
	assert.equal(p.getProperty('last-view'),'ThunarIconView');
	assert.equal(p.getProperty('misc-show-delete-action'),false);
	assert.equal(f.calls.find(c=>c[1]==='/last-window-height')[3],'i');
	assert.equal(f.calls.find(c=>c[1]==='/last-sort-order')[3],'s');
	assert.equal(f.calls.find(c=>c[1]==='/misc-single-click')[3],'b');
});
test('already migrated channel uses existing values and receives live changes',async()=>{
	const f=fixture({'/last-view':'ThunarDetailsView'});
	const p=new ThunarPreferences(f.channel,{trash:true,metadata:false});
	await p.init(async()=>{throw Error('unexpected migration')});
	const events=[];p.connect('notify',(_,name)=>events.push(name));
	f.remote('/last-view','ThunarCompactView');
	f.remote('/unknown',1);
	assert.equal(p.getProperty('last-view'),'ThunarCompactView');
	await p.set('last-show-hidden',true);
	assert.deepEqual(events,['last-view','last-show-hidden']);
	p.dispose();assert.equal(f.handlers.size,0);
});
test('typed writes and resetting string arrays use xfconf representation',async()=>{
	const f=fixture({'/last-view':'ThunarIconView'}),p=new ThunarPreferences(f.channel,{trash:true,metadata:false});
	await p.init();
	await p.set('last-tabs-left',['file:///home','trash:///']);
	await p.set('misc-thumbnail-max-file-size',2n**40n);
	await p.set('misc-single-click-timeout',500);
	await p.set('last-tabs-left',[]);
	assert.deepEqual(f.calls.slice(1),[
		['set','/last-tabs-left',['file:///home','trash:///'],'av'],
		['set','/misc-thumbnail-max-file-size',2n**40n,'t'],
		['set','/misc-single-click-timeout',500,'u'],
		['reset','/last-tabs-left',false]
	]);
	assert.equal(p.getProperty('last-tabs-left'),null);
	await assert.rejects(p.set('last-window-height',0),/Invalid integer/);
	await assert.rejects(p.set('last-toolbar-item-order',''),/Read-only/);
});
test('legacy config reader searches guest XDG paths and Configuration group',async()=>{
	const seen=[];
	const rc=await readLegacyConfiguration({async readFile(path){
		seen.push(path);if(path.startsWith('/home'))throw Error('not found');
		return new TextEncoder().encode('[Other]\nLastView=bad\n[Configuration]\nLastView=ThunarDetailsView\n#comment\nLastWindowWidth=640\n');
	}},['/home/u/.config','/etc/xdg']);
	assert.deepEqual(seen,['/home/u/.config/Thunar/thunarrc','/etc/xdg/Thunar/thunarrc']);
	assert.deepEqual([...rc],[['LastView','ThunarDetailsView'],['LastWindowWidth','640']]);
});
