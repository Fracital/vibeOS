import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DirectoryMenuPlugin,patternMatches,sortDirectoryEntries} from './plugins/directorymenu/directorymenu.js';
test('directory filters match GLib wildcard syntax and numeric filenames',()=>{
	assert.equal(patternMatches('*.txt','hello.txt'),true);
	assert.equal(patternMatches('a?.txt','ab.txt'),true);
	assert.equal(patternMatches('a[1].txt','a1.txt'),false);
	assert.equal(patternMatches('a[1].txt','a[1].txt'),true);
	const entries=['file10','file2','.hidden','dir'].map(name=>({name,info:{directory:name==='dir',mtime:0}}));
	assert.deepEqual(sortDirectoryEntries(entries,false,false).map(e=>e.name),['dir','.hidden','file2','file10']);
	assert.deepEqual(sortDirectoryEntries(entries,false,true).map(e=>e.name),['dir','.hidden','file10','file2']);
});
test('directory menu loads guest folders lazily, filters files and launches through guest services',async()=>{
	const calls=[];
	const files=new Map([['/home/user/folder',{directory:true,mtime:1}],['/home/user/.hidden',{directory:true,mtime:0}],['/home/user/readme.txt',{directory:false,mtime:2}],['/home/user/no.png',{directory:false,mtime:3}]]);
	const services={env:{HOME:'/home/user'},icons:{lookup:async name=>({url:name})},fs:{
		readDir:async path=>{calls.push(['read',path]);return path==='/home/user'?[...files.keys()].map(p=>p.split('/').at(-1)):[];},
		stat:async path=>{if(!files.has(path))throw Error('missing');return files.get(path);},
		mkdir:async path=>calls.push(['mkdir',path])
	},launcher:{spawn:async (argv,options)=>calls.push([argv,options]),openUri:async uri=>calls.push(uri)}};
	const plugin=new DirectoryMenuPlugin(services,{'file-pattern':'*.txt'},1,24);
	assert.deepEqual(await plugin.snapshot(),{path:'/home/user',icon:'folder'});
	assert.deepEqual(calls,[]);
	const menu=await plugin.menuLoad('/home/user');
	assert.deepEqual(menu.map(i=>i.label),['Open Folder','Open in Terminal','Create Folder...','Create Text Document...','','folder','readme.txt']);
	await plugin.menuLoad('/home/user/folder');
	await plugin.activate('launch','/home/user/readme.txt');
	await plugin.create('/home/user','new',true,false);
	await assert.rejects(plugin.create('/home/user','folder',true,false),/already exists/);
	assert.deepEqual(calls,[['read','/home/user'],['read','/home/user/folder'],'file:///home/user/readme.txt',['mkdir','/home/user/new']]);
});
