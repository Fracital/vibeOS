import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,writeFile,readFile,stat,readdir,realpath,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c);}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e;}}});
const {main:sysctl}=await import('./procps/sysctl.ts'),{main:lsmem}=await import('./util-linux/lsmem.ts');
const env={LC_ALL:'C',PATH:'/usr/sbin:/usr/bin:/bin'};
const native=(name,args)=>{const r=spawnSync(name,args,{env,encoding:'utf8'});return {stdout:r.stdout,stderr:r.stderr,status:r.status};};
const nativeIO={read:p=>readFile(p,'utf8'),list:readdir,stat:async p=>{const s=await stat(p);return {mode:s.mode,isDirectory:s.isDirectory(),isFile:s.isFile()};},realpath,write:async()=>{throw Error('test must not write host sysctl');},readStdin:async()=>''};
test('sysctl native read-only comparisons, never writes host settings',async()=>{
 for(const args of [['--help'],['--version'],['kernel.ostype'],['kernel/osrelease'],['-n','kernel.ostype','kernel.osrelease'],['-b','kernel.ostype'],['-N','kernel.osrelease'],['-e','vibeos.nonexistent'],['vibeos.nonexistent'],['-Nq','kernel.ostype'],['-r','ostype$','kernel.ostype','kernel.osrelease'],['-r','[','kernel.ostype'],['--dry-run','kernel.ostype=foo'],['-w','kernel.ostype']])assert.deepEqual(await sysctl(args,nativeIO),native('sysctl',args),args.join(' '));
});
test('sysctl actual guest config precedence and symlink boundary',async()=>{
 const values=new Map([['/proc/sys/kernel/a','old\n'],['/proc/sys/kernel/b','old\n'],['/tmp/settings','kernel.*=new\n-kernel.b\nkernel.a=override\n']]);
 const calls=[],io={read:async p=>{if(!values.has(p))throw Error('ENOENT');return values.get(p);},list:async p=>p.startsWith('/proc/sys/kernel')?['a','b']:['kernel'],stat:async p=>{if(['/proc/sys','/proc/sys/','/proc/sys/kernel','/proc/sys/kernel/'].includes(p))return {mode:0o40755,isDirectory:true,isFile:false};if(values.has(p)||p==='/proc/sys/kernel/escape')return {mode:0o100644,isDirectory:false,isFile:true};throw Error('ENOENT');},realpath:async p=>p.endsWith('escape')?'/etc/passwd':p.replace(/\/$/,''),write:async(p,s)=>{calls.push([p,s]);values.set(p,s);},readStdin:async()=>''};
 assert.deepEqual(await sysctl(['-p','/tmp/settings'],io),{stdout:'kernel.a = override\n',stderr:'',status:0});
 assert.deepEqual(calls,[['/proc/sys/kernel/a','override\n']]);
 assert.equal((await sysctl(['kernel.escape=oops'],io)).status,1);assert.equal(calls.length,1);
});
test('lsmem native private sysroot, actual data, no host mutation',async t=>{
 const root=await mkdtemp(tmpdir()+'/vibe-mem-');t.after(()=>rm(root,{recursive:true,force:true}));
 const base=root+'/sys/devices/system/memory';await mkdir(base,{recursive:true});await writeFile(base+'/block_size_bytes','80000000\n');
 for(const [i,state,rem,node,zones] of [[0,'online',1,0,'Normal Movable'],[1,'online',1,0,'Normal Movable'],[2,'offline',0,1,'Movable'],[4,'online',0,1,'Normal']]){
 const p=base+'/memory'+i;await mkdir(p+'/node'+node,{recursive:true});await writeFile(p+'/state',state+'\n');await writeFile(p+'/removable',String(rem)+'\n');await writeFile(p+'/valid_zones',zones+'\n');
 }
 for(const args of [['--help'],['--version'],['-b'],['-b','--summary=only'],['-b','-r'],['-b','-J'],['-b','-P'],['-a','-b','-J','--output-all'],['-S','STATE','-b','-r'],['-b','-r','-o','BLOCK,SIZE'],['-J','--summary=only'],['-J','-r']]){
  const a=['-s',root,...args];assert.deepEqual(await lsmem(a,nativeIO),native('lsmem',a),args.join(' '));
 }
});
const {main:lscpu}=await import('./util-linux/lscpu.ts'),{main:lslocks,parseLock}=await import('./util-linux/lslocks.ts'),{main:dmesg}=await import('./util-linux/dmesg.ts');
test('lscpu native CPU list and online status',async()=>{
 for(const args of [['--help'],['--version'],['-p=CPU,ONLINE'],['-p=CPU,ONLINE','-a'],['-p=CPU,ONLINE','-c'],['-e=CPU,ONLINE','-r'],['-e=CPU,ONLINE','-J'],['-a'],['-a','-b'],['-s','/vibeos-nonexistent']])assert.deepEqual(await lscpu(args,nativeIO),native('lscpu',args),args.join(' '));
});
test('lslocks native private inherited lock and parser',async t=>{
 const {open,readlink}=await import('node:fs/promises'),root=await mkdtemp(tmpdir()+'/vibe-lock-data-');t.after(()=>rm(root,{recursive:true,force:true}));
 const file=root+'/lock';await writeFile(file,'abc');const h=await open(file,'r+');t.after(()=>h.close());
 assert.equal(spawnSync('flock',['-x','3'],{stdio:['ignore','ignore','ignore',h.fd]}).status,0);
 const io={...nativeIO,fdInfo:async p=>{const s=await stat(p,{bigint:true});return {inode:s.ino,size:s.size,path:await readlink(p)};}};
 for(const args of [['--help'],['--version'],['-J','-r'],['-p','2147483647','-J'],['-p','2147483647','-r'],['-H'],['-H','-J'],['-p',String(process.pid),'-b','-J','-o','COMMAND,PID,TYPE,SIZE,MODE,START,END,PATH']])assert.deepEqual(await lslocks(args,io),native('lslocks',args),args.join(' '));
 assert.equal(parseLock('12: -> POSIX ADVISORY WRITE 45 08:01:9007199254740999 0 EOF').inode,9007199254740999n);
});
test('dmesg file formats and filters, no host ring operations',async t=>{
 const root=await mkdtemp(tmpdir()+'/vibe-dmesg-');t.after(()=>rm(root,{recursive:true,force:true}));
 const file=root+'/log',kmsg=root+'/kmsg';await writeFile(file,'<6>[    1.123456] hello\n<3>[    2.000001] error\n<14>[    3.333333] user info\n');await writeFile(kmsg,'6,1,1123456,-;hello\n\0');
 for(const args of [['--help'],['--version'],['-F',file],['-F',file,'-r'],['-F',file,'-t'],['-F',file,'-x'],['-F',file,'-d'],['-F',file,'-J'],['-F',file,'-Jx'],['-F',file,'-l','err'],['-F',file,'-k'],['-F',file,'-u'],['-F',file,'--time-format=delta'],['-F',file,'--time-format=raw'],['-K',kmsg]])assert.deepEqual(await dmesg(args,nativeIO),native('dmesg',args),args.join(' '));
 assert.equal((await dmesg([],nativeIO)).status,1);assert.equal((await dmesg(['--clear'],nativeIO)).status,1);
});
