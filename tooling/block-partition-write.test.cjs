const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { BlockRegistry } = require(process.env.BLOCK_REGISTRY_TEST_MODULE);
const { writePartitionTable } = require(process.env.BLOCK_PARTITION_WRITE_TEST_MODULE);
const size = 32*1024*1024, sector = 512;
const gptType = '0fc63daf-8483-4772-8e79-3d69d8477de4';
const gptUuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

test('GPT and DOS primary partition writes match native bytes on disposable images', async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(),'vibeos-partition-write-'));
	try {
		for (const type of ['gpt','dos']) {
			const gpt = type === 'gpt';
			const id = gpt ? '01234567-89ab-cdef-0123-456789abcdef' : '1234abcd';
			const file = path.join(root,type+'.img');
			const native = await fs.open(file,'w+');
			try {
				await native.truncate(size);
				const script = 'label: '+type+'\nlabel-id: '+(gpt?id:'0x'+id)+'\nunit: sectors\n\nstart=2048,size=4096,type='+(gpt?gptType+',uuid='+gptUuid+',name="Test data"':'83,bootable')+'\n';
				execFileSync('/usr/sbin/sfdisk',['--no-reread','--no-tell-kernel',file],{input:script});
				const bytes = new Uint8Array(size), registry = new BlockRegistry();
				registry.attachLoop({name:'image',size,readOnly:false,read:async(o,l)=>bytes.slice(o,o+l),write:async(o,b)=>{bytes.set(b,o);},flush:async()=>{}});
				const spec = {type,id,partitions:[{number:1,offset:2048*sector,size:4096*sector,type:gpt?gptType:'83',uuid:gpt?gptUuid:undefined,name:gpt?'Test data':undefined,flags:gpt?0n:128n}]};
				const table = await writePartitionTable(registry,'/dev/loop0',spec);
				assert.equal(table.id,id);
				assert.equal(table.partitions[0].size,4096*sector);
				assert.equal(registry.get('/dev/loop0p1').info.offset,2048*sector);
				const first = Buffer.alloc(34*sector), last = Buffer.alloc(33*sector);
				await native.read(first,0,first.length,0);
				await native.read(last,0,last.length,size-last.length);
				assert.deepEqual(Buffer.from(bytes.subarray(0,first.length)),first,type+' front');
				assert.deepEqual(Buffer.from(bytes.subarray(size-last.length)),last,type+' back');
				const old = bytes.slice(0,34*sector);
				const lease = registry.acquire('/dev/loop0p1');
				await assert.rejects(writePartitionTable(registry,'/dev/loop0',spec),{code:'EBUSY'});
				lease.release();
				await assert.rejects(writePartitionTable(registry,'/dev/loop0',{...spec,partitions:[...spec.partitions,{...spec.partitions[0],number:2}]}),{code:'EINVAL'});
				assert.deepEqual(bytes.slice(0,34*sector),old);
				await writePartitionTable(registry,'/dev/loop0',{...spec,partitions:[]});
				assert.equal(registry.list().length,1);
			} finally { await native.close(); }
		}
	} finally { await fs.rm(root,{recursive:true,force:true}); }
});

test('partial backing write failure invalidates stale partition views', async () => {
	const bytes = new Uint8Array(size), registry = new BlockRegistry();
	let fail = false;
	registry.attachLoop({name:'image',size,readOnly:false,read:async(o,l)=>bytes.slice(o,o+l),
		write:async(o,b)=>{if(fail) throw new Error('backing error'); bytes.set(b,o);},flush:async()=>{}});
	const spec = {type:'dos',id:'1234abcd',partitions:[{number:1,offset:2048*sector,size:4096*sector,type:'83',flags:0n}]};
	await writePartitionTable(registry,'/dev/loop0',spec);
	assert.equal(registry.list().length,2);
	fail=true;
	await assert.rejects(writePartitionTable(registry,'/dev/loop0',{...spec,partitions:[]}),/backing error/);
	assert.equal(registry.list().length,1);
});
