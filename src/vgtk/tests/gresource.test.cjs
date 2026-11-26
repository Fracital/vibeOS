const {test}=require('node:test');
const assert=require('node:assert/strict');
const {deflateSync}=require('node:zlib');
const {GResource}=require('../../../.parity/vgtk-tests/theme/gresource.js');
const {GuestThemeSource,guestThemeRoots}=require('../../../.parity/vgtk-tests/theme/guestTheme.js');
const {ThemeEngine}=require('../../../.parity/vgtk-tests/theme/engine.js');

function resource(path,payload,compressed=false){
	const key=Buffer.from(path),data=compressed?deflateSync(payload):Buffer.concat([payload,Buffer.alloc(1)]);
	const start=64,end=start+8+data.length+7;
	const bytes=Buffer.alloc(end+key.length);
	bytes.write('GVariant');bytes.writeUInt32LE(24,16);bytes.writeUInt32LE(60,20);
	bytes.writeUInt32LE(1,28);
	let hash=5381;for(const c of key)hash=(Math.imul(hash,33)+(c<128?c:c-256))>>>0;
	bytes.writeUInt32LE(hash,36);bytes.writeUInt32LE(0xffffffff,40);
	bytes.writeUInt32LE(end,44);bytes.writeUInt16LE(key.length,48);bytes[50]=118;
	bytes.writeUInt32LE(start,52);bytes.writeUInt32LE(end,56);
	bytes.writeUInt32LE(payload.length,start);bytes.writeUInt32LE(compressed?1:0,start+4);
	data.copy(bytes,start+8);bytes.write('\0(uuay)',end-7);key.copy(bytes,end);
	return bytes;
}
test('GVDB lookup decodes raw and zlib (uuay) resources without changing bytes',async()=>{
	const bytes=Buffer.from('button { color: red; }');
	for(const compressed of [false,true]){
		const archive=new GResource(resource('/gtk/gtk.css',bytes,compressed));
		assert.deepEqual(Buffer.from(await archive.read('/gtk/gtk.css')),bytes);
		assert.equal(await archive.read('/gtk/missing.css'),undefined);
	}
	const malformed=resource('/a',bytes);malformed.writeUInt32LE(5,64);
	await assert.rejects(new GResource(malformed).read('/a'),/size/);
});
test('named themes honor user data, home, system version search and local GResource',async()=>{
	const css=Buffer.from('button { color: #123456; }');
	const files=new Map([
		['/user/data/themes/Arc/gtk-3.20/gtk.css',Buffer.from('@import "resource:///gtk/gtk.css";')],
		['/user/data/themes/Arc/gtk-3.20/gtk.gresource',resource('/gtk/gtk.css',css,true)],
		['/usr/share/themes/Arc/gtk-3.24/gtk.css',Buffer.from('button { color: red; }')],
		['/usr/share/themes/ZOMG-PONIES!/xfce-notify-4.0/gtk.css',Buffer.from('button {color: blue;}')],
	]);
	const fs={async stat(path){if(!files.has(path))throw Error('ENOENT');return {directory:false};},
		async readFile(path){if(!files.has(path))throw Error('ENOENT');return files.get(path);}};
	const source=new GuestThemeSource(fs);
	const roots=guestThemeRoots({HOME:'/home/u',XDG_DATA_HOME:'/user/data',XDG_DATA_DIRS:'/usr/share'});
	assert.deepEqual(roots,['/user/data/themes','/home/u/.themes','/usr/share/themes']);
	const engine=new ThemeEngine(source,roots);
	assert.match((await engine.load('Arc')).css,/color:#123456/);
	assert.match(await engine.loadComponent('ZOMG-PONIES!','xfce-notify-4.0/gtk.css','xfce-notifyd-bubble'),/color:blue/);
	await assert.rejects(engine.load('../Arc'),/Invalid/);
	source.dispose();
});
