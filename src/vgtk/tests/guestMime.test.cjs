const {test}=require('node:test');
const assert=require('node:assert/strict');
const {GuestMimeGlobs,parseMimeAliases}=require('../../../.parity/vgtk-tests/platform/guestMime.js');
const {GuestFileSystem}=require('../../../.parity/vgtk-tests/platform/guestFs.js');
test('guest globs use weight, literal, specificity and case-sensitive flags',()=>{
	const db=new GuestMimeGlobs('50:text/plain:*.txt\n50:application/gzip:*.gz\n50:application/x-tar:*.tar.gz\n10:text/x-readme:README\n50:text/x-c:*.C:cs\n50:application/x-a:*.a\n50:application/x-b:*.a',parseMimeAliases('text/x-c text/x-csrc'));
	assert.equal(db.match('x.TXT'),'text/plain');
	assert.equal(db.match('x.tar.gz'),'application/x-tar');
	assert.equal(db.match('README'),'text/x-readme');
	assert.equal(db.match('x.C'),'text/x-csrc');
	assert.equal(db.match('x.c'),undefined);
	assert.equal(db.match('x.a'),undefined);
});
test('stat follows guest symbolic link, lstat and readlink retain actual attributes',async()=>{
	const attrs={'/home/u/a.txt':{mode:0o120777,size:1,mtime:7,ctime:8,ino:1,target:'b'},'/home/u/b':{mode:0o100644,size:8,mtime:9,ctime:10,ino:2}};
	const fs=new GuestFileSystem(async(op,path,data)=>{
		if(op==='lstat')return attrs[path];
		if(op==='stat'&&data?.follow===true)return attrs['/home/u/b'];
		if(op==='read')return new TextEncoder().encode(path.endsWith('globs2')?'50:text/plain:*.txt':'');
		throw Error(op);
	});
	const info=await fs.stat('/home/u/a.txt');
	assert.equal(info.kind,'regular');assert.equal(info.inode,2);assert.equal(info.ctime,10);assert.equal(info.mimeType,'text/plain');assert.equal(info.symlink,true);
	assert.equal((await fs.lstat('/home/u/a.txt')).kind,'symbolic-link');
	assert.equal(await fs.readlink('/home/u/a.txt'),'b');
});
