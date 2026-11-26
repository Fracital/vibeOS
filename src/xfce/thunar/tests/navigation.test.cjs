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
test('current-directory property dispatches navigator setter and serializes forward lookup',async()=>{
	const f=fixture();
	f.history.setProperty('current-directory',f.files.get('a'));
	assert.equal(f.current(),'a');
	await f.history.settlePropertyWrites();
	f.history.setProperty('current-directory',f.files.get('b'));
	f.history.setProperty('current-directory',f.files.get('c'));
	await f.history.settlePropertyWrites();
	assert.equal(f.current(),'c');assert.deepEqual(names(f.history,'back'),['b','a']);
	await f.history.actionBack();
	f.history.setProperty('current-directory',f.files.get('c'));
	f.history.setProperty('current-directory',f.files.get('d'));
	await f.history.settlePropertyWrites();
	assert.equal(f.current(),'d');assert.deepEqual(names(f.history,'back'),['c','b','a']);
	assert.throws(()=>f.history.setProperty('current-directory',42),/Invalid/);
});
test('history menu preserves display names, fallback icons and stable entry IDs',async()=>{
	const files=[
		{uri:'file:///',displayName:'File System',directory:true,mounted:true},
		{uri:'file:///home/u',displayName:'u',directory:true,mounted:true},
		{uri:'sftp://host/path',displayName:'remote',directory:true,mounted:true},
		{uri:'file:///docs',displayName:'docs',directory:true,mounted:true},
		{uri:'file:///next',displayName:'next',directory:true,mounted:true},
	];
	const h=new ThunarHistory({lookup:async f=>files.find(x=>x.uri===f.uri)??null,errorNotFound:()=>{}});
	for(const file of files)await h.add(file);
	const lookups=[];
	const services={homeUri:files[1].uri,parseName:uri=>uri.startsWith('file://')?uri.slice(7):uri,
		cachedFileIcon:async uri=>uri===files[3].uri?'blob:cached':undefined,
		lookupIcon:async(name,size,scale)=>{lookups.push([name,size,scale]);return 'blob:'+name}};
	const menu=await h.prepareMenu('back',2,services);
	assert.deepEqual(menu.map(e=>e.displayName),['docs','remote','u','File System']);
	assert.deepEqual(menu.map(e=>e.iconUrl),['blob:cached','blob:folder-remote','blob:user-home','blob:drive-harddisk']);
	assert.deepEqual(lookups,[['folder-remote',16,2],['user-home',16,2],['drive-harddisk',16,2]]);
	assert.equal(menu[0].parseName,'/docs');
	const same=await h.prepareMenu('back',2,services);assert.deepEqual(same.map(x=>x.id),menu.map(x=>x.id));
	await h.activateMenu('back',menu[2].id);assert.equal(h.getCurrentDirectory(),files[1]);
	await h.activateMenu('back',menu[0].id);assert.equal(h.getCurrentDirectory(),files[1]);
});

test('GIO URI list extraction follows GLib comments, whitespace and order', () => {
	assert.deepEqual(gio.extractUriList('# ignored\r\n  file:///a%20b  \r\nfile:///c\n\nhttps://host/d\n'),['file:///a%20b','file:///c','https://host/d']);
	assert.deepEqual(gio.extractUriList('# only\n# comments'),[]);
	assert.deepEqual(gio.fileListToStringv(gio.fileListNewFromString('file:///a%20b\r\nsftp://host/x\n')),['file:///a%20b','sftp://host/x']);
});
test('GIO parent collection and descendant checks use path boundaries', () => {
	const list = gio.fileListNewFromString('file:///a/b\nfile:///a/c\nfile:///a/b/d\nfile:///\n');
	assert.deepEqual(gio.fileListToStringv(gio.fileListGetParents(list)),['file:///a','file:///a/b']);
	assert.equal(gio.isDescendant(list[2],list[0]),true);
	assert.equal(gio.isDescendant(list[0],list[0]),true);
	assert.equal(gio.isDescendant(list[1],list[0]),false);
	assert.equal(gio.isRoot(list[3]),true);
	assert.equal(gio.getLocation(list[0]),'/a/b');
	assert.equal(gio.isTrash(gio.fileListNewFromString('trash:///')[0]),true);
});
test('FAT name rules use parent filesystem and preserve upstream reserved-name handling',async () => {
	const file = gio.fileListNewFromString('file:///mnt/CON.txt')[0];
	assert.equal(await gio.fsUsesFatNameScheme(file,{queryFilesystemInfo:async uri=>{assert.equal(uri,'file:///mnt');return {type:'vfat'}}}),true);
	assert.equal(await gio.fsUsesFatNameScheme(file,{queryFilesystemInfo:async()=>null}),false);
	for(const [a,b] of [['CON.txt','__CON.txt'],['com0','__com0'],['lpt9.','__lpt9.___'],['a:b?c ','a_b_c'],['test.','test.___'],['a\u0001b','a_b'],['com10','com10']]) assert.equal(gio.transformFatBasename(a),b);
});

test('filesystem space retains missing attributes and reserved space semantics',async()=>{
	const source=info=>({queryFilesystemInfo:async()=>info});
	assert.deepEqual(await gio.getFsSpace('file:///mnt',source(null)),{});
	assert.deepEqual(await gio.getFsSpace('file:///mnt',source({totalBytes:1000,freeBytes:250,usedBytes:500})),{total:1000n,free:250n,used:500n,usable:750n});
	assert.equal(gio.getFreeSpaceString(await gio.getFsSpace('file:///mnt',source({totalBytes:1000,freeBytes:250,usedBytes:500})),false),'500 bytes used (67%)  |  250 bytes free (33%)');
	assert.deepEqual(await gio.getFsSpace('file:///mnt',source({totalBytes:1000,freeBytes:250})),{total:1000n,free:250n,used:750n,usable:1000n});
	assert.equal(gio.getFreeSpaceString(await gio.getFsSpace('file:///mnt',source({totalBytes:100,freeBytes:150})),true),null);
	assert.equal(gio.getFreeSpaceString(await gio.getFsSpace('file:///mnt',source({totalBytes:0,freeBytes:0})),false),null);
	assert.deepEqual(await gio.getFsSpace('file:///mnt',source({totalBytes:2n**63n,freeBytes:2n**62n})),{total:2n**63n,free:2n**62n,used:2n**62n,usable:2n**63n});
});
test('device names follow ordered icon patterns, URI schemes are case-sensitive',()=>{
	for(const [name,type] of [['drive-harddisk-solidstate','Solid State Drive'],['drive-harddisk-usb','USB Drive'],['drive-harddisk-other','Harddisk'],['phone-apple-iphone','iPhone'],['phone-android','Phone'],['unknown',null],[null,null]])assert.equal(gio.guessDeviceTypeFromIconName(name),type);
	assert.equal(gio.vfsIsUriSchemeSupported('file',['file']),true);
	assert.equal(gio.vfsIsUriSchemeSupported('FILE',['file']),false);
	assert.equal(gio.vfsIsUriSchemeSupported('trash',null),false);
});
test('component wrappers preserve navigator selected-file dispatch and optional methods',()=>{
	const c=require('../thunar-component.ts'),f=fixture();
	assert.equal(c.getSelectedFiles(f.history),null);c.setSelectedFiles(f.history,['file:///a']);
	let selected=[];const component={getSelectedFiles:()=>selected,setSelectedFiles:files=>{selected=[...files]}};
	c.setSelectedFiles(component,['file:///a']);assert.deepEqual(c.getSelectedFiles(component),['file:///a']);
});
