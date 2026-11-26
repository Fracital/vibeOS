const assert = require('node:assert/strict');
const { test } = require('node:test');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { BlockRegistry } = require(process.env.BLOCK_REGISTRY_TEST_MODULE);
const { runBlkid } = require(process.env.BLOCK_BLKID_TEST_MODULE);

test('blkid ext2/3/4 native output and CRC rejection', async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-blkid-'));
	try {
		for (const type of ['ext2','ext3','ext4']) {
			const filename = path.join(root,type + '.img');
			const file = await fs.open(filename,'w+');
			try {
				await file.truncate(32*1024*1024);
				execFileSync('/usr/sbin/mke2fs',['-q','-F','-t',type,'-L','Test Disk','-U','01234567-89ab-cdef-0123-456789abcdef',filename]);
				const registry = new BlockRegistry();
				registry.attachLoop({name:filename,size:32*1024*1024,readOnly:false,
					read:async (offset,length) => { const b=Buffer.alloc(length); const {bytesRead}=await file.read(b,0,length,offset); return b.subarray(0,bytesRead); },
					write:async (offset,bytes) => { await file.write(bytes,0,bytes.length,offset); },
					flush:async () => file.sync()});
				for (const args of [['-c','/dev/null'],['-p'],['-p','-o','export'],['-p','-o','json'],['-p','-s','UUID','-o','value'],['-o','device'],['-p','-s','NONEXISTENT']]) {
					const expected = spawnSync('/usr/sbin/blkid',[...args,filename],{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});
					const actual = await runBlkid(registry,[...args,'/dev/loop0']);
					assert.deepEqual(actual,{stdout:expected.stdout.replaceAll(filename,'/dev/loop0'),stderr:expected.stderr,status:expected.status},type+' '+args.join(' '));
				}
				if(type==='ext4') {
					await file.write(Buffer.from([0x12]),0,1,1024+120);
					assert.equal((await runBlkid(registry,['-p','/dev/loop0'])).status,2);
				}
			} finally { await file.close(); }
		}
	} finally { await fs.rm(root,{recursive:true,force:true}); }
});
test('blkid exFAT label, UUID, geometry and boot checksum rejection',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-exfat-'));
 try{
  const filename=path.join(root,'exfat.img'),file=await fs.open(filename,'w+'),size=32*1024*1024;
  try{
   await file.truncate(size);execFileSync('/usr/sbin/mkfs.exfat',['-L','TEST DISK',filename],{stdio:'ignore'});
   const registry=new BlockRegistry();
   registry.attachLoop({name:filename,size,readOnly:false,read:async(o,n)=>{const b=Buffer.alloc(n);const r=await file.read(b,0,n,o);return b.subarray(0,r.bytesRead);},write:async(o,b)=>{await file.write(b,0,b.length,o);},flush:async()=>file.sync()});
   for(const args of [['-c','/dev/null'],['-p'],['-p','-o','export'],['-p','-o','json'],['-p','-s','UUID','-o','value']]){
    const expected=spawnSync('/usr/sbin/blkid',[...args,filename],{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});
    assert.deepEqual(await runBlkid(registry,[...args,'/dev/loop0']),{stdout:expected.stdout.replaceAll(filename,'/dev/loop0'),stderr:expected.stderr,status:expected.status},args.join(' '));
   }
   await file.write(Buffer.from([0x12]),0,1,120);
   assert.equal((await runBlkid(registry,['-p','/dev/loop0'])).status,2);
  }finally{await file.close();}
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('blkid FAT12/16/32 native label, serial and geometry',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-fat-'));
 try{
  for(const [fat,size] of [[12,1440*1024],[16,32*1024*1024],[32,64*1024*1024]]){
   const filename=path.join(root,'fat'+fat+'.img'),file=await fs.open(filename,'w+');
   try{
    await file.truncate(size);execFileSync('/usr/sbin/mkfs.fat',['-F',String(fat),'-n','TEST DISK','-i','1234abcd',filename],{stdio:'ignore'});
    const registry=new BlockRegistry();registry.attachLoop({name:filename,size,readOnly:false,read:async(o,n)=>{const b=Buffer.alloc(n);const r=await file.read(b,0,n,o);return b.subarray(0,r.bytesRead);},write:async(o,b)=>{await file.write(b,0,b.length,o);},flush:async()=>file.sync()});
    for(const args of [['-c','/dev/null'],['-p'],['-p','-o','export'],['-p','-o','json'],['-p','-s','UUID','-o','value']]){
     const expected=spawnSync('/usr/sbin/blkid',[...args,filename],{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});
     assert.deepEqual(await runBlkid(registry,[...args,'/dev/loop0']),{stdout:expected.stdout.replaceAll(filename,'/dev/loop0'),stderr:expected.stderr,status:expected.status},'FAT'+fat+' '+args.join(' '));
    }
   }finally{await file.close();}
  }
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('blkid low-level offset, size and inverted type/usage filters',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-blkid-offset-'));
 try{
  const filename=path.join(root,'image'),file=await fs.open(filename,'w+'),size=16*1024*1024;
  try{
   await file.truncate(size);execFileSync('/usr/sbin/mke2fs',['-q','-F','-t','ext4','-E','offset=1048576','-L','PROBE',filename,'8192']);
   const registry=new BlockRegistry();registry.attachLoop({name:filename,size,readOnly:false,read:async(o,n)=>{const b=Buffer.alloc(n);const r=await file.read(b,0,n,o);return b.subarray(0,r.bytesRead);},write:async()=>{throw Error('read only');},flush:async()=>{}});
   for(const args of [['-p','-O','1M'],['-p','-O','1M','-S','8M'],['-p','-O','1M','-S','512'],['-p','-O','32M'],['-p','-O','1M','-n','ext4'],['-p','-O','1M','-n','noext4'],['-p','-O','1M','-u','filesystem'],['-p','-O','1M','-u','nofilesystem'],['-p','-O','1M','-u','bad'],['-p','-O','nonsense'],['-p','-O','1M','-n','no'],['-p','-O','1M','-n','ext4','-u','filesystem']]){
    const expected=spawnSync('/usr/sbin/blkid',[...args,filename],{encoding:'utf8',env:{...process.env,LC_ALL:'C'}});
    assert.deepEqual(await runBlkid(registry,[...args,'/dev/loop0']),{stdout:expected.stdout.replaceAll(filename,'/dev/loop0'),stderr:expected.stderr,status:expected.status},args.join(' '));
   }
  }finally{await file.close();}
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
