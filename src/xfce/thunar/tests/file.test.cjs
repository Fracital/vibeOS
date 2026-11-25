const { registerHooks } = require('node:module');
const { test } = require('node:test');
const assert = require('node:assert/strict');
registerHooks({resolve(specifier, context, next) {
	try { return next(specifier, context); }
	catch (e) { if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context); throw e; }
}});
const { localLocation, ThunarFileCache } = require('../thunar-file.ts');
test('local locations canonicalize guest paths without URL query or fragment interpretation', () => {
	assert.deepEqual(localLocation('a #?.txt', '/home/user'), {path:'/home/user/a #?.txt',uri:'file:///home/user/a%20%23%3F.txt'});
	assert.deepEqual(localLocation('file://localhost/home//a/../b'), {path:'/home/b',uri:'file:///home/b'});
	assert.deepEqual(localLocation('/../../'), {path:'/',uri:'file:///'});
	for (const input of ['trash:///','file://remote/x','file:///x%2Fy','file:///x%00','file:///x?y','file:///x#y']) assert.throws(()=>localLocation(input));
});
test('same guest file has shared identity even with concurrent lookups', async () => {
	let calls=0;
	const cache=new ThunarFileCache({stat:async path=>{calls++; assert.equal(path,'/home/a b'); return {size:42,mtime:1,directory:false};}});
	const [first,second]=await Promise.all([cache.getForUri('/home/a b'),cache.getForUri('file:///home/a%20b')]);
	assert.equal(first,second); assert.equal(calls,1);
	assert.equal(first.getSize(),42); assert.equal(first.displayName,'a b');
	assert.equal(first.directory,false); assert.equal(first.mounted,true);
	assert.equal(cache.getWithInfo(localLocation('/home/a b'),{size:0,mtime:0,directory:true}),first);
});
test('hidden and backup names, explicit metadata, reload and eviction', async () => {
	let info={size:3,mtime:1,directory:false};
	const cache=new ThunarFileCache({stat:async()=>{if(!info)throw Error('missing');return info;}});
	const file=await cache.getForUri('/a~');
	assert.equal(file.isHidden(),true);
	assert.equal((await cache.getForUri('/.hidden')).isHidden(),true);
	const events=[];
	file.connect('changed',()=>events.push('changed'));
	file.connect('destroy',()=>events.push('destroy'));
	info={size:9,mtime:2,directory:true};
	await cache.reload(file);
	assert.equal(file.getSize(),9); assert.equal(file.directory,true);
	info=null;
	await assert.rejects(cache.reload(file),/missing/);
	assert.deepEqual(events,['changed','destroy']);
	assert.equal(cache.cacheLookup(localLocation('/a~')),null);
	await assert.rejects(cache.getForUri('/a~'),/missing/);
	info={size:1,mtime:3,directory:false};
	assert.notEqual(await cache.getForUri('/a~'),file);
});
