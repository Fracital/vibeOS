import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){if(s.startsWith('.')&&!/\.[a-z]+$/.test(s))return n(s+'.ts',c);return n(s,c);}});
const {registerCommands}=await import('./accounting.command.ts');
const {cpuListCount,statfsUsage,procText}=await import('./accounting.ts');
const commands=new Map();
registerCommands((name,module)=>commands.set(name,module.run));
const encoder=new TextEncoder();
function fixture(unavailable=new Set(),overrides={}){
 const out=[],err=[],calls=[],caller={pid:43};
 const files={'/proc/self/mounts':'opfs /home/user opfs rw 0 0\nproc /proc proc rw 0 0\nmemfs / memfs rw 0 0\n','/sys/devices/system/cpu/online':'0-3\n','/sys/devices/system/cpu/possible':'0-5\n'};
 const proc={'/proc/uptime':'86465.00 0.00\n','/proc/meminfo':'MemTotal: 1024 kB\nMemFree: 128 kB\nMemAvailable: 512 kB\nCached: 64 kB\nSReclaimable: 32 kB\nShmem: 16 kB\nBuffers: 16 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n','/proc/loadavg':'0.52 0.19 0.07 1/9 41\n'};
 const ctx={pid:43,caller,argv:[],env:{TZ:'UTC'},cwd:'/home/user',signal:new AbortController().signal,
  write:async s=>out.push(s),error:async s=>err.push(s),
  fs:{readFileBytes:async()=>{throw Object.assign(Error(),{code:'ENOENT'});},readFile:async(p,c)=>{assert.equal(c,caller);assert.ok(p in files,p);return files[p];}},
  vfs:{stat:async(p,c)=>{assert.equal(c,caller);return {dev:p.startsWith('/home/user')?5:p.startsWith('/proc')?4:3,mode:0o40755,isDirectory:true};},readlink:async()=>{throw Object.assign(Error(),{code:'EINVAL'});}},
  async kernelCall(op,a){calls.push([op,a]);if(op==='vibe.proc.available')return !unavailable.has(a.field);if(op==='vibe.proc.read')return Array.from(encoder.encode(proc[a.path]));if(op==='vibe.fs.statfs')return a.path.startsWith('/home/user')?{totalBytes:102400,freeBytes:51200,availableBytes:51200,filesystemId:'opfs',capacityScope:'origin'}:{totalBytes:null,freeBytes:null,availableBytes:null};throw Error(op);},
  ...overrides};
 return {ctx,out,err,calls,run:async(name,argv=[])=>{ctx.argv=argv;const status=await commands.get(name)(ctx);return {status,stdout:out.join(''),stderr:err.join('')};}};
}
test('four accounting commands register and use measured fields only',async()=>{
 assert.deepEqual([...commands.keys()],['df','free','uptime','nproc']);
 const f=fixture();assert.deepEqual(await f.run('nproc'),{status:0,stdout:'4\n',stderr:''});
 assert.deepEqual(await fixture().run('nproc',['--all']),{status:0,stdout:'6\n',stderr:''});
 assert.deepEqual(await fixture(new Set(['idle'])).run('uptime',['-p']),{status:0,stdout:'up 1 day, 1 minute\n',stderr:''});
 // No utmp in the guest: getutent finds no entries, as on Linux.
 assert.deepEqual(await fixture().run('uptime'),{status:0,stdout:' '+new Date().toISOString().slice(11,19)+' up 1 day, 1 min,  0 user,  load average: 0.52, 0.19, 0.07\n',stderr:''});
 const noload=fixture(new Set(['load1']));assert.equal((await noload.run('uptime')).status,1);assert.equal(noload.out.join(''),'');
 const m=fixture(new Set(['MemTotal']));assert.equal((await m.run('free')).status,1);assert.equal(m.out.join(''),'');assert.ok(!m.calls.some(([op])=>op==='vibe.proc.read'));
 const measured=fixture();assert.equal((await measured.run('free')).status,0);assert.match(measured.out.join(''),/Mem:\s+1024\s+512\s+128\s+16\s+112\s+512/);
 // The guest kernel's page cache rows are compatibility zeros it reports
 // unavailable; procps leaves an absent field at 0.
 const nocache=fixture(new Set(['Cached','SReclaimable','Shmem','Buffers']));assert.equal((await nocache.run('free')).status,0);
 assert.equal(nocache.out.join(''),'               total        used        free      shared  buff/cache   available\nMem:            1024         512         128           0           0         512\nSwap:              0           0           0\n');
 const lohi=fixture(new Set(['HighFree','HighTotal','LowFree','LowTotal']));assert.equal((await lohi.run('free',['-l'])).status,0);assert.match(lohi.out.join(''),/Low:\s+1024\s+896\s+128\nHigh:\s+0\s+0\s+0\n/);
 const commit=fixture(new Set(['CommitLimit']));assert.equal((await commit.run('free',['-v'])).status,1);
 const d=fixture();assert.equal((await d.run('df',['/home/user'])).status,0);assert.match(d.out.join(''),/opfs\s+100\s+50\s+50\s+50%\s+\/home\/user/);
 const unknown=fixture();assert.equal((await unknown.run('df',['-i','/home/user'])).status,0);assert.match(unknown.out.join(''),/opfs\s+-\s+-\s+-\s+-/);
 assert.equal((await fixture().run('df',['--sync'])).status,1);
});
test('unknown capacities stay unknown, CPU ranges are validated and merged',()=>{
 assert.deepEqual(statfsUsage({totalBytes:null,freeBytes:null,availableBytes:null}),{blocksize:1n,blocks:null,bfree:null,bavail:null,files:null,ffree:null});
 assert.equal(cpuListCount('0-3,2-5,9'),7);assert.throws(()=>cpuListCount('5-2'));assert.throws(()=>cpuListCount(''));
});
test('help is available when kernel calls are unavailable',async()=>{
 for(const name of commands.keys()){const f=fixture(new Set(),{kernelCall:async()=>{throw Error('must not call');}});assert.equal((await f.run(name,['--help'])).status,0);}
});
