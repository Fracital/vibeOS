const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createGuestAuthorityFs}=require('../../../.parity/vgtk-tests/platform/authorityFs.js');
const payload=args=>{
 const bytes=Buffer.from(JSON.stringify(args)),wire=new Uint8Array(bytes.length+4);
 new DataView(wire.buffer).setUint32(0,bytes.length,true);wire.set(bytes,4);return wire;
};
test('authority uses real PID and exclusive guest MKNOD without changing errno',async()=>{
 let alive=true,created=false;
 const server={page:async(op,path)=>{assert.equal(path,'/home/u');return {ino:17,mode:0o40700,ctime:123};},
 async request(pid,op,a,b,wire){assert.equal(pid,81);assert.equal(op,4);assert.deepEqual(JSON.parse(new TextDecoder().decode(wire.subarray(4))),{dir:17,name:'.ICEauthority-l',mode:0o100600});if(created)return {value:-20};created=true;return {value:0};}};
 const fs=createGuestAuthorityFs(server,81,'/home/u',()=>alive);
 const bytes=payload({dir:17,name:'.ICEauthority-l',mode:0o100600});
 await assert.rejects(fs.request(81,4,0,0,bytes),{code:'EACCES'});
 assert.equal((await fs.page('stat','/home/u')).ctime,123);
 assert.deepEqual(await fs.request(81,4,0,0,bytes),{value:0});
 assert.deepEqual(await fs.request(81,4,0,0,bytes),{value:-20});
 await assert.rejects(fs.request(82,4,0,0,bytes),{code:'EACCES'});
 await assert.rejects(fs.request(81,6,0,0,bytes),{code:'EACCES'});
 await assert.rejects(fs.page('stat','/home/u/../../etc'),{code:'EACCES'});
 alive=false;await assert.rejects(fs.request(81,4,0,0,bytes),{code:'ESRCH'});
});

test('outside the writable roots a missing path is ENOENT and an existing one EACCES',async()=>{
 const server={page:async(op,path)=>{assert.equal(op,'stat');if(path==='/usr/share')return {ino:5,mode:0o40755,ctime:1};throw Object.assign(Error('ENOENT: no such file or directory'),{code:'ENOENT',errno:-2});},
 async request(){throw Error('no request expected');}};
 const fs=createGuestAuthorityFs(server,81,'/home/u',()=>true);
 await assert.rejects(fs.page('stat','/nonexistent/dir'),{code:'ENOENT'});
 await assert.rejects(fs.page('stat','/usr/share'),{code:'EACCES'});
 await assert.rejects(fs.page('read','/nonexistent/dir/x'),{code:'EACCES'});
 await assert.rejects(fs.page('write','/usr/share/x',new Uint8Array()),{code:'EACCES'});
});
