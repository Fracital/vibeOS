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
 await assert.rejects(fs.page('stat','/home/u\0x'),{code:'EACCES'});
 await assert.rejects(fs.page('list','/home/u'),{code:'EACCES'});
 alive=false;await assert.rejects(fs.request(81,4,0,0,bytes),{code:'ESRCH'});
});

test('paths outside home and /tmp reach the server, which applies the guest permissions',async()=>{
 const seen=[];
 // a read-only rootfs directory has ctime null; a tmpfs lock file has ctime
 const server={page:async(op,path)=>{seen.push([op,path]);if(path==='/usr/share')return {ino:5,mode:0o40755,ctime:null};if(path==='/usr/share/x-c')throw Object.assign(Error('EACCES: permission denied'),{code:'EACCES'});throw Object.assign(Error('ENOENT: no such file or directory'),{code:'ENOENT',errno:-2});},
 async request(){return {value:0};}};
 const fs=createGuestAuthorityFs(server,81,'/home/u',()=>true);
 await assert.rejects(fs.page('stat','/nonexistent/dir'),{code:'ENOENT'});
 // the rootfs directory stat passes (ino and mode present) and records the parent
 assert.equal((await fs.page('stat','/home/u/../../usr/share')).ino,5);
 await assert.rejects(fs.page('write','/usr/share/x-c',new Uint8Array()),{code:'EACCES'});
 assert.deepEqual(seen.map(([,path])=>path),['/nonexistent/dir','/usr/share','/usr/share/x-c']);
 const wire=payload({dir:5,name:'x-c',mode:0o100644});
 assert.deepEqual(await fs.request(81,4,0,0,wire),{value:0});
});
test('a stat without ino or mode is rejected as unavailable metadata',async()=>{
 const server={page:async()=>({ctime:5}),async request(){return {value:0};}};
 const fs=createGuestAuthorityFs(server,81,'/home/u',()=>true);
 await assert.rejects(fs.page('stat','/home/u/x'),/metadata unavailable/);
});
