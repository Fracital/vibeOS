import test from 'node:test';
import assert from 'node:assert/strict';
import { KernelFs } from '../../../../wasm/xfce/session-wasm/www/kernel-fs.mjs';
import { createIceAuthGuestServices } from '../iceauth-guest.ts';
import { runIceAuth } from '../iceauth.ts';
import { runSessionCommand } from '../session-commands.ts';

test('iceauth uses real guest MKNOD locks and writes private authority inodes', async () => {
	const kernel = new KernelFs({home:'/home/user'});
	await kernel.start();
	const services = createIceAuthGuestServices(kernel,123);
	const path = '/tmp/auth';
	const io = argv => ({
		argv:['iceauth','-f',path,...argv], cwd:'/tmp', env:{}, stdin:async()=>new Uint8Array(),
		isatty:()=>false, stdout:()=>{},stderr:()=>{},
	});
	assert.equal(await runIceAuth(io(['add','ICE','""','network','MIT-MAGIC-COOKIE-1','012345']),services),0);
	assert.equal(kernel.page('stat',path).mode & 0o777,0o600);
	assert.equal(kernel.page('exists',path+'-c'),false);
	assert.equal(kernel.page('exists',path+'-l'),false);
	assert.equal(kernel.page('exists',path+'-n'),false);
	const first = await services.locks.acquire(path,1,0,600);
	await assert.rejects(services.locks.acquire(path,1,0,600),/timeout/);
	await first();
	assert.equal(await runSessionCommand(io(['extract','exported','protoname=ICE']),{...services,bus:{call:async()=>[]}}),0);
	assert.equal(kernel.page('stat','/tmp/exported').mode & 0o777,0o600);
	assert.deepEqual(kernel.page('read',path),kernel.page('read','/tmp/exported'));
});

test('guest iceauth keeps the -n recovery file when final installation fails',async()=>{
 const kernel=new KernelFs({home:'/home/user'});await kernel.start();
 const original=kernel.page.bind(kernel);
 const server={request:kernel.request.bind(kernel),page:(op,path,data)=>{
  if(op==='rename'&&path==='/tmp/auth-n')throw Error('EACCES');
  return original(op,path,data);
 }};
 const services=createIceAuthGuestServices(server,123);
 const errors=[];
 const status=await runIceAuth({argv:['iceauth','-f','/tmp/auth','add','ICE','""','net','cookie','ff'],cwd:'/',env:{},stdin:async()=>new Uint8Array(),isatty:()=>false,stdout:()=>{},stderr:b=>errors.push(b)},services);
 assert.equal(status,0);
 assert.match(Buffer.concat(errors).toString(),/unable to link authority file \/tmp\/auth, use \/tmp\/auth-n/);
 assert.equal(kernel.page('exists','/tmp/auth-n'),true);
 assert.equal(kernel.page('stat','/tmp/auth-n').mode&0o777,0o600);
 assert.equal(kernel.page('exists','/tmp/auth-l'),false);
});

test('iceauth locks a rootfs directory through the page layout, not the kernel MKNOD',async()=>{
 // /usr/share is page-side rootfs: its stat carries filesystemId 'rootfs' and a
 // layout inode the C kernel does not know, so MKNOD there must not be used.
 const files=new Map(),dirs=new Set(['/','/usr','/usr/share']);
 let mknods=0;
 const enoent=p=>Object.assign(Error('ENOENT: '+p),{code:'ENOENT'});
 const server={
  request:async()=>{mknods++;return {value:-44};},
  page:async(op,path,data)=>{
   if(op==='stat'){
    if(dirs.has(path))return {ino:7,mode:0o040755,size:0,filesystemId:'rootfs'};
    if(files.has(path))return {ino:8,mode:0o100644,size:files.get(path).length,ctime:Date.now(),filesystemId:'rootfs'};
    throw enoent(path);
   }
   if(op==='write'){files.set(path,Uint8Array.from(data));return data.length;}
   if(op==='read'){if(!files.has(path))throw enoent(path);return files.get(path);}
   if(op==='unlink'){if(!files.delete(path))throw enoent(path);return 0;}
   if(op==='rename'){files.set(String(data),files.get(path));files.delete(path);return 0;}
   throw Error('unexpected '+op);
  },
 };
 const services=createIceAuthGuestServices(server,123);
 const release=await services.locks.acquire('/usr/share/x',1,0,600);
 assert.equal(files.has('/usr/share/x-c'),true);
 assert.equal(files.has('/usr/share/x-l'),true);
 await assert.rejects(services.locks.acquire('/usr/share/x',1,0,600),/timeout/);
 await release();
 assert.equal(files.has('/usr/share/x-l'),false);
 const errors=[];
 const status=await runIceAuth({argv:['iceauth','-f','/usr/share/x','list'],cwd:'/',env:{},stdin:async()=>new Uint8Array(),isatty:()=>false,stdout:()=>{},stderr:b=>errors.push(b)},services);
 assert.equal(status,0);
 assert.match(Buffer.concat(errors).toString(),/creating new authority file \/usr\/share\/x/);
 assert.equal(mknods,0);
});
