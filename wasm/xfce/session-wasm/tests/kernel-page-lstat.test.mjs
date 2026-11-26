import assert from 'node:assert/strict';
import {test} from 'node:test';
import {KernelFs,OP} from '../www/kernel-fs.mjs';

test('page lstat preserves the final symlink, including dangling links',async()=>{
	const fs=new KernelFs();await fs.start();
	fs.page('write','/tmp/target','contents');
	const dir=fs.page('stat','/tmp').ino;
	for(const [name,target] of [['link','target'],['dangling','missing']])
		fs.run(0,OP.SYMLINK,0,0,{dir,name,target},null);
	assert.equal(fs.page('lstat','/tmp/target').type,'file');
	assert.equal(fs.page('lstat','/tmp').type,'dir');
	for(const [name,target] of [['link','target'],['dangling','missing']]){
		const info=fs.page('lstat','/tmp/'+name);
		assert.equal(info.type,'link');
		assert.equal(info.mode&0o170000,0o120000);
		assert.equal(info.target,target);
		assert.equal(info.ino,fs.page('stat','/tmp/'+name).ino);
	}
	assert.throws(()=>fs.page('lstat','/tmp/missing'),{errno:44});
});
