const { registerHooks } = require('node:module');
const { test } = require('node:test');
const assert = require('node:assert/strict');
registerHooks({resolve(specifier, context, next) {
	try { return next(specifier, context); }
	catch (e) { if (specifier.startsWith('.') && !specifier.endsWith('.ts')) return next(specifier + '.ts', context); throw e; }
}});
const { ThunarHistory } = require('../thunar-history.ts');
const gio = require('../thunar-gio-extensions.ts');
const make = name => ({uri:'file:///' + name, displayName:name, directory:true, mounted:true});
function fixture() {
	const files = new Map(['a','b','c','d','e'].map(name => [name, make(name)]));
	const errors = [], changes = [];
	const history = new ThunarHistory({lookup:async file => files.get(file.displayName) ?? null,errorNotFound:file => errors.push(file.displayName)});
	for (const event of ['notify::current-directory','history-changed','change-directory']) history.connect(event, (_, arg) => changes.push([event,arg?.displayName ?? null]));
	return {history, files, errors, changes, add: name => history.add(files.get(name)), current: () => history.getCurrentDirectory()?.displayName};
}
const names = (h, d) => h.showMenu(d).map(x => x.displayName);
test('current-directory changes notify then history-changed; duplicate object and null do not',async () => {
	const f=fixture(); await f.add('a'); await f.add('a'); await f.history.setCurrentDirectory(null);
	assert.deepEqual(f.changes.map(x=>x[0]),['notify::current-directory','history-changed']);
	assert.deepEqual(names(f.history,'back'),['a']);
});
test('back and forward preserve nearest-first list order',async () => {
	const f=fixture(); for (const n of ['a','b','c','d']) await f.add(n);
	await f.history.actionBackNth(f.history.showMenu('back')[2]);
	assert.equal(f.current(),'a'); assert.deepEqual(names(f.history,'forward'),['b','c','d']);
	await f.history.actionForwardNth(f.history.showMenu('forward')[1]);
	assert.equal(f.current(),'c'); assert.deepEqual(names(f.history,'back'),['b','a']); assert.deepEqual(names(f.history,'forward'),['d']);
	assert.equal((await f.history.peekBack()).displayName,'b');
	assert.equal((await f.history.peekForward()).displayName,'d');
});
test('direct navigation to first forward item keeps remaining forward history',async () => {
	const f=fixture(); for (const n of ['a','b','c']) await f.add(n);
	await f.history.actionBack(); await f.history.actionBack(); await f.add('b');
	assert.equal(f.current(),'b'); assert.deepEqual(names(f.history,'forward'),['c']);
	await f.add('e'); assert.equal(f.history.hasForward(),false);
});
test('missing or unmounted entry is removed without moving directory',async () => {
	const f=fixture(); for (const n of ['a','b','c']) await f.add(n);
	f.files.delete('b'); await f.history.actionBack(); assert.equal(f.current(),'c');
	assert.deepEqual(f.errors,['b']); assert.deepEqual(names(f.history,'back'),['a']);
	f.files.set('a',{...make('a'),mounted:false}); await f.history.actionBack();
	assert.deepEqual(f.errors,['b','a']); assert.equal(f.history.hasBack(),false);
});
test('copied histories are independent and back emits navigation intent',async () => {
	const f=fixture(); await f.add('a'); await f.add('b'); const copy=f.history.copy();
	await f.history.actionBack(); assert.equal(copy.getCurrentDirectory().displayName,'b');
	assert.deepEqual(names(copy,'back'),['a']); assert.deepEqual(f.changes.at(-1),['change-directory','a']);
});
test('guest roots and bookmark paths preserve URI escaping', () => {
	assert.equal(gio.newForHome('/home/a b'),'file:///home/a%20b');
	assert.equal(gio.newForBookmarks('/home/u/.config/'),'file:///home/u/.config/gtk-3.0/bookmarks');
	assert.equal(gio.newForRoot(),'file:///'); assert.equal(gio.newForRecent(),'recent:///');
	assert.equal(gio.newForTrash(),'trash:///'); assert.equal(gio.newForComputer(),'computer://'); assert.equal(gio.newForNetwork(),'network://');
});
test('vibeOS filesystem type null patch and bcachefs name lengths',async () => {
	for (const [type,length] of [[undefined,255],['ext4',255],['bcachefs',512],['x-bcachefs',512]]) {
		assert.equal(await gio.getFsMaxNameLength('file:///',{queryFilesystemInfo:async()=>({type})}),length);
	}
	assert.equal(await gio.getFsMaxNameLength(null,{queryFilesystemInfo:async()=>{throw Error('must not call')}}),255);
	assert.equal(await gio.getFsMaxNameLength('file:///',{queryFilesystemInfo:async()=>{throw Error('no statfs')}}),255);
});
