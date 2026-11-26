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
