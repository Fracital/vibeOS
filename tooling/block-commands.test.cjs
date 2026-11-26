const assert=require('node:assert/strict');
const {test}=require('node:test');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {BlockRegistry}=require(process.env.BLOCK_REGISTRY_TEST_MODULE);
const {runFdisk}=require(process.env.BLOCK_FDISK_TEST_MODULE);
const {runSfdisk}=require(process.env.BLOCK_SFDISK_TEST_MODULE);
const {runLosetup}=require(process.env.BLOCK_LOSETUP_TEST_MODULE);
const {openGuestImageBacking}=require(process.env.BLOCK_BACKING_TEST_MODULE);
const {runMount}=require(process.env.BLOCK_MOUNT_TEST_MODULE);
const {runUmount}=require(process.env.BLOCK_UMOUNT_TEST_MODULE);
const size=32*1024*1024;
const gpt='label: gpt\nlabel-id: 01234567-89ab-cdef-0123-456789abcdef\nunit: sectors\n\nstart=2048,size=4096,type=linux,uuid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee,name="Test data"\n';
const dos='label: dos\nlabel-id: 0x1234abcd\nunit: sectors\n\nstart=2048,size=4096,type=83,bootable\n';
const backing=(bytes,extra={})=>({name:'/image.img',size:bytes.length,readOnly:false,read:async(o,n)=>bytes.slice(o,o+n),write:async(o,b)=>bytes.set(b,o),flush:async()=>{},...extra});
const native=(bin,args)=>execFileSync('/usr/sbin/'+bin,args,{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});
test('sfdisk dump, JSON and metadata agree with native GPT and DOS images',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-block-cmd-'));
 try{
  for(const [label,script] of [['gpt',gpt],['dos',dos]]){
   const file=path.join(root,label+'.img');
   const fd=await fs.open(file,'w');await fd.truncate(size);await fd.close();
   execFileSync('/usr/sbin/sfdisk',['--no-reread','--no-tell-kernel',file],{input:script});
   const bytes=new Uint8Array(await fs.readFile(file));
   const registry=new BlockRegistry();registry.attachLoop(backing(bytes));
   for(const args of [['-d'],['--json'],['--disk-id'],['--part-type']]){
    const extra=args[0]==='--part-type'?['1']:[];
    const expected=native('sfdisk',[...args,file,...extra]).replaceAll(file+'1','/dev/loop0p1').replaceAll(file,'/dev/loop0');
    const actual=await runSfdisk(registry,[...args,'/dev/loop0',...extra],async()=>{throw Error('unexpected stdin');});
    assert.deepEqual(actual,{stdout:expected,stderr:'',status:0},label+' '+args.join(' '));
   }
   const actual=await runFdisk(registry,['-l','/dev/loop0']);
   assert.equal(actual.status,0);
   assert.match(actual.stdout,new RegExp('Disklabel type: '+label));
   // Native formatting uses a width depending on the device path length.
   const wanted=native('fdisk',['-l',file]).split('\n').slice(0,6).join('\n').replaceAll(file,'/dev/loop0');
   assert.equal(actual.stdout.split('\n').slice(0,6).join('\n'),wanted);
  }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('sfdisk named fields write real table, then losetup sees partitions and detaches',async()=>{
 const bytes=new Uint8Array(size),registry=new BlockRegistry();let closes=0;
 const open=async(file,ro)=>backing(bytes,{name:file,readOnly:ro,identity:'test:1',close:async()=>{closes++;}});
 assert.equal((await runLosetup(registry,['-f','--show','/image.img'],open)).stdout,'/dev/loop0\n');
 const result=await runSfdisk(registry,['-q','/dev/loop0'],async()=>gpt);
 assert.equal(result.status,0,result.stderr);
 assert.equal(registry.get('/dev/loop0p1').info.offset,2048*512);
 assert.equal((await runLosetup(registry,['-f','--show','/image.img'],open)).status,1);
 assert.equal(closes,1);
 assert.equal((await runLosetup(registry,['-d','/dev/loop0'],open)).status,0);
 assert.equal(closes,2);
 assert.equal(registry.list().length,0);
});
test('guest backing uses partial writes, caller identity, no truncate and close on detach',async()=>{
 const bytes=new Uint8Array(4096);const caller={pid:99};const registry=new BlockRegistry();let closed=0,flushed=0;
 const fs={
  stat:async(p,c)=>{assert.equal(c,caller);return {isFile:true,size:bytes.length,dev:1,ino:2};},
  openHandle:async(p,flags,c)=>{assert.equal(flags,2);assert.equal(c,caller);return {handle:42,size:bytes.length};},
  readHandle:async(h,n,o,c)=>{assert.equal(h,42);assert.equal(c,caller);return {bytes:bytes.slice(o,o+n),bytesRead:n};},
  writeHandle:async(h,b,o,c)=>{assert.equal(c,caller);const n=Math.min(2,b.length);bytes.set(b.subarray(0,n),o);return {bytesWritten:n};},
  fsyncHandle:async(h,c)=>{assert.equal(c,caller);flushed++;},closeHandle:async(h,c)=>{assert.equal(c,caller);closed++;},
 };
 registry.attachLoop(await openGuestImageBacking(fs,'/home/user/img',caller,false));
 const lease=registry.acquire('/dev/loop0');
 await lease.device.write(512,Uint8Array.of(1,2,3,4,5));await lease.device.flush();lease.release();
 assert.deepEqual(bytes.slice(512,517),Uint8Array.of(1,2,3,4,5));
 await registry.detachLoop('/dev/loop0');assert.equal(closed,1);assert.equal(flushed,2);
});
test('mount listing and failed unavailable routing never create synthetic mount',async()=>{
 const registry=new BlockRegistry();registry.attachLoop(backing(new Uint8Array(8192)));
 let calls=0;
 registry.registerDriver({type:'ext4',mount:async()=>{calls++;return {close:async()=>{}};}});
 const ctx={cwd:'/home/user',caller:{pid:8},argv:[],fs:{readFile:async()=>'/dev/loop0 /mnt/a\\040b ext4 ro 0 0\n',stat:async()=>({isDirectory:true})}};
 assert.equal((await runMount(registry,ctx)).stdout,'/dev/loop0 on /mnt/a b type ext4 (ro)\n');
 ctx.argv=['-t','ext4','/dev/loop0','/mnt'];assert.equal((await runMount(registry,ctx)).status,32);
 assert.equal(calls,0);assert.equal(registry.listMounts().length,0);
 ctx.argv=['/mnt'];assert.equal((await runUmount(registry,ctx)).status,32);
});
test('UDisks providers mutate actual partition table and reject combined format',async()=>{
 const {createBlockProviders}=require(require('path').join(require('path').dirname(process.env.BLOCK_REGISTRY_TEST_MODULE),'blockProviders.js'));
 const bytes=new Uint8Array(size),registry=new BlockRegistry();registry.attachLoop(backing(bytes));
 assert.equal((await runSfdisk(registry,['-q','/dev/loop0'],async()=>gpt)).status,0);
 const p=createBlockProviders(registry);
 assert.equal((await p.inspect(registry.get('/dev/loop0'))).table.type,'gpt');
 assert.equal((await p.inspect(registry.get('/dev/loop0p1'))).partition.name,'Test data');
 const added=await p.createPartition('/dev/loop0',4*1024*1024,1024*1024,'linux','new',{});
 assert.equal(added.path,'/dev/loop0p2');
 await p.updatePartition(added.path,'SetName','renamed');
 assert.equal((await p.inspect(registry.get(added.path))).partition.name,'renamed');
 await assert.rejects(p.createPartition('/dev/loop0',8*1024*1024,1024*1024,'linux','bad',{},'ext4'),{code:'ENOSYS'});
 await p.deletePartition(added.path);
 assert.equal(registry.list().length,2);
 const before=bytes.slice();
 assert.equal((await runSfdisk(registry,['-n','/dev/loop0'],async()=>gpt.replace('size=4096','size=999999999'))).status,1);
 assert.equal((await runSfdisk(registry,['-n','/dev/loop0'],async()=>gpt)).status,0);
 assert.equal((await runSfdisk(registry,['/dev/loop0'],async()=>'' )).status,1);
 assert.deepEqual(bytes,before);
});
test('losetup list columns use actual registry geometry and flags',async()=>{
 const registry=new BlockRegistry();const open=async()=>backing(new Uint8Array(8192));
 assert.equal((await runLosetup(registry,[],open)).stdout,'');
 assert.equal((await runLosetup(registry,['-f','--show','-r','-P','-o','512','--sizelimit','4096','--loop-ref','ref','/image.img'],open)).status,0);
 const list=await runLosetup(registry,['-J','-O','NAME,OFFSET,SIZELIMIT,RO,PARTSCAN,REF,BACK-INO'],open);
 assert.equal(list.status,0);assert.deepEqual(JSON.parse(list.stdout),{loopdevices:[{name:'/dev/loop0',offset:512,sizelimit:4096,ro:true,partscan:true,ref:'ref','back-ino':null}]});
 assert.equal((await runLosetup(registry,['--raw','-n','-O','NAME,MAJ:MIN,OFFSET,RO'],open)).stdout,'/dev/loop0 7:0 512 1\n');
 assert.equal((await runLosetup(registry,['-a'],open)).stdout,'/dev/loop0: []: (/image.img), offset 512, sizelimit 4096\n');
 assert.equal((await runLosetup(registry,['-j','/image.img','-o','0'],open)).stdout,'');
 assert.equal((await runLosetup(registry,['-J','--raw'],open)).status,1);
});
test('fdisk interactive deletion and explicit write, quit and EOF preserve disk',async()=>{
 const {process_fdisk_menu}=require(path.join(path.dirname(process.env.BLOCK_FDISK_TEST_MODULE),'fdisk-menu.js'));
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-fdisk-menu-'));
 try{
  const file=path.join(root,'disk.img'),fd=await fs.open(file,'w');await fd.truncate(size);await fd.close();
  execFileSync('/usr/sbin/sfdisk',['--no-reread','--no-tell-kernel',file],{input:gpt});
  const bytes=new Uint8Array(await fs.readFile(file)),before=bytes.slice(),registry=new BlockRegistry();
  registry.attachLoop(backing(bytes));
  async function run(input){
   const chunks=Buffer.from(input);let offset=0,stdout='',stderr='';
   const status=await process_fdisk_menu(registry,'/dev/loop0',{
    read:async()=>chunks.subarray(offset,offset+=Math.min(3,chunks.length-offset)),
    write:async(s)=>{stdout+=s;},error:async(s)=>{stderr+=s;}
   });
   return {status,stdout,stderr};
  }
  const quit=await run('d\nq\n');
  assert.deepEqual(quit,{status:0,stdout:execFileSync('/usr/sbin/fdisk',['-Lnever','-wnever','-Wnever',file],{input:'d\nq\n',encoding:'utf8',env:{...process.env,LC_ALL:'C'}}),stderr:''});
  assert.deepEqual(bytes,before);
  assert.equal((await run('d\n')).status,0);assert.deepEqual(bytes,before);
  assert.equal((await run('x\nw\n')).status,1);assert.deepEqual(bytes,before);
  assert.equal((await run('n\n\n\n+1M\nw\n')).status,0);
  assert.equal(registry.get('/dev/loop0p2').info.size,1024*1024);
  assert.equal(registry.get('/dev/loop0p2').info.offset,6144*512);
  assert.equal((await run('d\n2\nw\n')).status,0);
  assert.throws(()=>registry.get('/dev/loop0p2'));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('sfdisk implicit and comma-separated allocations match native GPT and DOS geometry',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-sfdisk-default-'));
 try{
  for(const label of ['gpt','dos'])for(const lines of [
   'size=2M\nsize=3M\nsize=+\n',
   ',2M,L\n,3M,S\n,\n',
   'start=4096,size=3000\nsize=2M\nsize=+\n',
   'start=2M,size=2500K\nsize=4M\n',
   'start=2048,size=1M\nstart=8192,size=1M\nsize=1M\n',
  ]){
   const file=path.join(root,'disk.img'),fd=await fs.open(file,'w');await fd.truncate(size);await fd.close();
   const input='label: '+label+'\n'+lines;
   execFileSync('/usr/sbin/sfdisk',['--quiet','--no-reread','--no-tell-kernel',file],{input});
   const expected=JSON.parse(native('sfdisk',['--json',file])).partitiontable;
   const bytes=new Uint8Array(size),registry=new BlockRegistry();registry.attachLoop(backing(bytes));
   const result=await runSfdisk(registry,['-q','/dev/loop0'],async()=>input);
   assert.equal(result.status,0,label+' '+lines+' '+result.stderr);
   const actual=JSON.parse((await runSfdisk(registry,['--json','/dev/loop0'],async()=>'' )).stdout).partitiontable;
   const geometry=table=>table.partitions.map(({start,size,type,bootable})=>({start,size,type,bootable}));
   assert.deepEqual(geometry(actual),geometry(expected),label+' '+lines);
  }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
