import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, stat, open, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { registerHooks } from 'node:module';
registerHooks({resolve(specifier,context,next){if(specifier==='./common')return next('./common.ts',context);return next(specifier,context);}});
const { main } = await import('./truncate.ts');

test('truncate GNU 9.7 file and CLI parity', async t => {
	const root = await mkdtemp(join(tmpdir(),'vibe-truncate-'));
	t.after(()=>rm(root,{recursive:true,force:true}));
	const a=join(root,'oracle'), b=join(root,'port');
	await mkdir(a);await mkdir(b);
	const handles = new Map();
	const convert=s=>({size:s.size,blksize:s.blksize,usable_st_size:s.isFile()||s.isSymbolicLink()});
	const io={stat:p=>stat(join(b,p),{bigint:true}).then(convert),open:async(p,w,c)=>{const f=await open(join(b,p),(w?constants.O_WRONLY:constants.O_RDONLY)|(c?constants.O_CREAT:0)|constants.O_NONBLOCK,0o666);handles.set(f.fd,f);return f.fd;},fstat:fd=>handles.get(fd).stat({bigint:true}).then(convert),seek_end:async fd=>(await handles.get(fd).stat({bigint:true})).size,ftruncate:(fd,n)=>handles.get(fd).truncate(Number(n)),close:async fd=>{await handles.get(fd).close();handles.delete(fd);}};
	const cases=[['--help'],['--version'],[],['--size'],['--reference'],['-x'],['--blah'],['-s','foo','x'],['-s','9223372036854775808','x'],['-s','/0','x'],['-s','>+1','x'],['-s','1'],['-r','missing','x'],['-r','ref','-s','1','x'],['-o','-r','ref','x'],['-s','2','x'],['-s','0','x'],['-s','+3','x'],['-s','-3','x'],['-s','-10','x'],['-s','<2','x'],['-s','>8','x'],['-s','/4','x'],['-s','%4','x'],['-s','1K','x'],['-s','1kB','x'],['-s','1MiB','x'],['-s','K','x'],['-s','-1','new'],['-s','4','new'],['-c','-s','4','new'],['-c','-s','1','missing/child'],['-s','1','missing/child'],['-s','1','.'],['-r','ref','x'],['-r','ref','-s','+2','x'],['-r','ref','-s','%4','x'],['-o','-s','1','x'],['-o','-s','9223372036854775807','x'],['-s','+9223372036854775807','x'],['-s','2','x','new','missing/child'],['x','-s2'],['--size=3','x'],['-cs2','new'],['-s','+2','-s','1','x']];
	for(const args of cases)await t.test(JSON.stringify(args),async()=>{
		for(const dir of [a,b]){await writeFile(join(dir,'x'),'abcde');await writeFile(join(dir,'ref'),'1234567');await rm(join(dir,'new'),{force:true});}
		const native=spawnSync('truncate',args,{cwd:a,env:{...process.env,LC_ALL:'C'}});
		const actual=await main(args,io);
		assert.deepEqual(actual,{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});
		for(const name of ['x','ref','new']){
			const read=path=>readFile(path).catch(e=>e.code);
			assert.deepEqual(await read(join(b,name)),await read(join(a,name)),name);
		}
		assert.equal(handles.size,0);
	});
});
