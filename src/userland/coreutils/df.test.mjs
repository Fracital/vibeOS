import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile, stat, statfs, realpath} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(specifier, context, next) {
	if (/^\.\/(canonicalize|common)$/.test(specifier)) return next(specifier+'.ts',context);
	return next(specifier,context);
}});
const {main}=await import('./df.ts');
const unescape=s=>s.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8)));
const dummy=new Set(['autofs','proc','subfs','debugfs','devpts','fusectl','fuse.portal','mqueue','rpc_pipefs','sysfs','devfs','kernfs','ignore','none','cgroup','cgroup2','bpf','securityfs','pstore','tracefs','configfs','efivarfs']);
const io={
	async mounts(){return (await readFile('/proc/self/mountinfo','utf8')).trim().split('\n').map(line=>{
		const [first,second]=line.split(' - '), a=first.split(' '),b=second.split(' '),[major,minor]=a[2].split(':').map(BigInt);
		const dev=(minor&255n)|(major<<8n)|((minor&~255n)<<12n);
		return {source:unescape(b[1]),target:unescape(a[4]),root:unescape(a[3]),type:b[0],dev,dummy:dummy.has(b[0]),remote:b[1].includes(':')||b[1].startsWith('//')};
	});},
	async stat(path){const s=await stat(path,{bigint:true});return {dev:s.dev,mode:Number(s.mode)};},
	async statfs(path){const s=await statfs(path,{bigint:true});return {blocksize:s.bsize,blocks:s.blocks,bfree:s.bfree,bavail:s.bavail,files:s.files,ffree:s.ffree};},
	realpath,sync:async()=>{},
};
// Pseudo filesystems with fixed counts permit byte-exact comparison without a
// race between the native command and an independently sampled guest fixture.
test('df GNU 9.7 C locale oracle',async t=>{
	const cases=[['--help'],['--version'],['--nope'],['-z'],['-B'],['--block-size=0'],['-B0'],['-Bblah'],['-B18446744073709551616'],['--output=source,source'],['--output='],['--output=wat'],['-i','--output'],['--output','-T'],['-P','--output'],['-t','proc','-x','proc'],['-t','nonesuch','/proc'],['/nonexistent-vibeos-df'],['/proc'],['/sys'],['/proc','/sys'],['-h','/proc'],['-H','/proc'],['-i','/proc'],['-P','/proc'],['-T','/proc'],['--output','/proc','/sys'],['--output=target,source,size','/proc'],['--output=source','--output=target','/proc'],['-B1','/proc'],['-B2','/proc'],['-B3K','/proc'],['-B1000','/proc'],['-BM','/proc'],['-BMB','/proc'],['-B1001','/proc'],['-B1MiB','/proc'],['-Bhuman-readable','/proc'],['-Bsi','/proc'],['--total','/proc','/sys'],['--total','--output=target','/proc'],['--total','-t','proc','/proc','/sys'],['-Pi','/proc'],['-Ph','/proc'],['-Fproc','/proc'],['--output=source,pcent','/sys'],['/proc','/nonexistent-vibeos-df']];
	for(const argv of cases)await t.test(JSON.stringify(argv),async()=>{
		const env={LC_ALL:'C',PATH:'/usr/bin:/bin'};
		const expected=spawnSync('df',argv,{env});
		const actual=await main(argv,io,env);
		assert.deepEqual(actual,{stdout:expected.stdout.toString(),stderr:expected.stderr.toString(),status:expected.status});
	});
});
