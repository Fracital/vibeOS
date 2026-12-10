import test from 'node:test';
import assert from 'node:assert/strict';
import {ProcFs} from '../www/kernel-proc.mjs';
const fixture=(opts={})=>{
 const kernel={procs:new Map(),nextPid:100,fs:{mounts:()=>[]},log:()=>{}};
 const fs=new ProcFs(kernel,{uname:{sysname:'Linux',release:'6',machine:'wasm32',version:'test'},...opts});
 return {kernel,fs,read:(path,caller=0)=>new TextDecoder().decode(fs.readPage('read',path,caller))};
};
test('CPU identity is browser topology, not measured frequency',()=>{
 const {fs,read}=fixture();
 assert.match(read('/proc/cpuinfo'),/^model name\s*: Wasm/);
 for(const f of ['model name','processor','cpu cores'])assert.equal(fs.procAvailable('/proc/cpuinfo',f),true);
 assert.equal(fs.procAvailable('/proc/cpuinfo','cpu MHz'),false);
 assert.doesNotMatch(read('/proc/cpuinfo'),/cpu MHz/);
 assert.equal(fs.procAvailable('/sys/devices/system/cpu/cpufreq/policy0/scaling_cur_freq',null),false);
});
test('load averages require a runnable/uninterruptible provider, not synthetic zero',()=>{
 const {fs,read}=fixture();
 for(const f of [null,'load1','load5','load15','loadavg','running','total','lastPid'])assert.equal(fs.procAvailable('/proc/loadavg',f),false);
 assert.throws(()=>read('/proc/loadavg'),{errno:44});
});
test('aggregate compatibility ticks preserve measured WASM elapsed intervals across exit/exec',()=>{
 const {kernel,fs,read}=fixture();
 const ticks=()=>Number(read('/proc/stat').split(/\s+/)[1]);
 assert.equal(fs.procAvailable('/proc/stat','vibeos_wasm_busy_ticks'),false);
 const cpu=new BigInt64Array(new SharedArrayBuffer(8));
 Atomics.store(cpu,0,20000n);
 const p={pid:101,cpu};kernel.procs.set(p.pid,p);
 assert.equal(ticks(),2);
 assert.equal(fs.procAvailable('/proc/stat','vibeos_wasm_busy_ticks'),true);
 p.cpuOffset=20000;Atomics.store(cpu,0,10000n);
 assert.equal(ticks(),3);
 p.exited=true;assert.equal(ticks(),3);kernel.procs.delete(p.pid);assert.equal(ticks(),3);
 for(const f of ['user','nice','system','idle','iowait','irq','softirq','steal','guest','guest_nice','cpu0','cpu0:user'])assert.equal(fs.procAvailable('/proc/stat',f),false);
 assert.equal(fs.procAvailable('/proc/stat','btime'),true);
});
test('WASM memory scope has real KiB allocations, deduplicates shared memory, and never claims physical RAM',()=>{
 const {kernel,fs,read}=fixture();
 assert.match(read('/proc/meminfo'),/VibeosWasmHeapAllocated: 0 kB/);
 assert.equal(fs.procAvailable('/proc/meminfo','VibeosWasmHeapLimit'),false);
 const memory=new WebAssembly.Memory({initial:1,maximum:4,shared:true});
 kernel.procs.set(1,{pid:1,inbox:{memory},heapMax:262144});
 kernel.procs.set(2,{pid:2,inbox:{memory},heapMax:262144});
 assert.match(read('/proc/meminfo'),/VibeosWasmHeapAllocated: 64 kB\nVibeosWasmHeapLimit: 256 kB/);
 memory.grow(1);assert.match(read('/proc/meminfo'),/VibeosWasmHeapAllocated: 128 kB/);
 assert.equal(fs.procAvailable('/proc/meminfo','VibeosWasmHeapLimit'),true);
 for(const f of ['MemTotal','MemFree','MemAvailable','Cached','Buffers','SReclaimable','Shmem'])assert.equal(fs.procAvailable('/proc/meminfo',f),false);
 for(const f of ['SwapTotal','SwapFree'])assert.equal(fs.procAvailable('/proc/meminfo',f),true);
 assert.match(read('/proc/swaps'),/^Filename[^\n]*\n$/);
 kernel.procs.clear();assert.match(read('/proc/meminfo'),/VibeosWasmHeapAllocated: 0 kB/);
});
test('mountinfo shares live registry and exposes only backed mount capacity',()=>{
 let snapshot={devices:[{path:'/dev/loop0',major:7,minor:0}],mounts:'/dev/loop0 /home/user/a\\040b ext4 ro 0 0\n'};
 const {kernel,fs,read}=fixture({blockSnapshot:()=>snapshot});
 kernel.fs={mounts:()=>[['/home/user',1],['/tmp',2],['/dev',3]],quota:81920,used:8192};
 kernel.procs.set(101,{pid:101,name:'test'});
 const path='/proc/self/mountinfo',text=read(path,101);
 assert.match(text,/7:0 \/ \/home\/user\/a\\040b ro - ext4 \/dev\/loop0 ro/);
 assert.equal(text,read('/proc/101/mountinfo'));
 assert.match(read('/proc/filesystems'),/nodev\tvkfs\n/);
 assert.match(read('/proc/filesystems'),/\text4\n/);
 assert.equal(fs.procAvailable(path,'mounts',101),true);
 assert.equal(fs.procAvailable(path,'statvfs:/home/user:blocks',101),true);
 assert.equal(fs.statfs(1).blocks,20);
 assert.equal(fs.statfs(1).bavail,18);
 assert.equal(fs.procAvailable(path,'statvfs:/home/user/a\\040b:blocks',101),false);
 assert.equal(fs.procAvailable(path,'statvfs:/:blocks',101),false);
 assert.equal(fs.procAvailable(path,'mounts',999),false);
 assert.equal(fs.procAvailable('/proc/diskstats',null),false);
 snapshot={devices:[],mounts:''};
 assert.doesNotMatch(read(path,101),/loop0/);
 assert.doesNotMatch(read('/proc/filesystems'),/ext4/);
 assert.equal(fs.procAvailable(path,'statvfs:/tmp:blocks',101),true);
 delete kernel.fs.quota;assert.equal(fs.procAvailable(path,'statvfs:/tmp:blocks',101),false);
});
test('network interfaces and traffic stay unavailable without an actual guest network provider',()=>{
 const {fs,read}=fixture();
 for(const [path,field] of [['/sys/class/net',null],['/sys/class/net','interfaces'],['/sys/class/net/lo/address','address'],['/sys/class/net/eth0/statistics/rx_bytes',null],['/sys/class/net/eth0/statistics/tx_bytes',null],['/proc/net/dev','eth0:rx_bytes'],['/proc/net/dev','eth0:tx_bytes']]){
  assert.equal(fs.procAvailable(path,field),false);assert.throws(()=>read(path),{errno:44});
 }
});
test('PID statm uses the native 64 KiB WASM page ABI; no physical RSS or storage I/O',()=>{
 const {kernel,fs,read}=fixture();
 const memory=new WebAssembly.Memory({initial:2,maximum:8});
 const proc={pid:101,name:'guest',ppid:1,pgid:101,sid:101,inbox:{memory},heapMax:524288,livePthreads:new Set([1,2]),nice:0,started:fs.bootTime+1000,stopped:true};
 kernel.procs.set(101,proc);
 kernel.procs.set(102,{pid:102,name:'host',pageManaged:true});
 assert.equal(read('/proc/self/statm',101),'8 2 0 0 0 0 0\n');
 assert.equal(fs.procAvailable('/proc/101/statm','wasm_heap_pages'),true);
 assert.equal(fs.procAvailable('/proc/101/statm','resident'),false);
 assert.equal(fs.procAvailable('/proc/101/stat','physical_rss'),false);
 assert.equal(fs.procAvailable('/proc/101/stat','wasm_heap_pages'),true);
 assert.equal(fs.procAvailable('/proc/101/stat','wasm_heap_limit_bytes'),true);
 assert.equal(fs.procAvailable('/proc/101/stat','state'),true);
 assert.equal(fs.procAvailable('/proc/101/stat','num_threads'),true);
 assert.match(read('/proc/101/status'),/Threads:\t3/);
 assert.equal(fs.procAvailable('/proc/102/statm',null),false);
 assert.equal(fs.procAvailable('/proc/102/stat','rss'),false);
 for(const [path,f] of [['/proc/101/smaps','Rss'],['/proc/101/io','read_bytes'],['/proc/101/io','write_bytes']])assert.equal(fs.procAvailable(path,f),false);
 memory.grow(1);assert.equal(read('/proc/101/statm'),'8 3 0 0 0 0 0\n');
 proc.exited=true;assert.equal(fs.procAvailable('/proc/101/statm',null),false);
});
test('uptime is monotonic elapsed seconds, idle is compatibility only',()=>{
 const {kernel,fs,read}=fixture({bootTime:Date.now()-12345});
 const a=read('/proc/uptime');assert.match(a,/^12\.\d\d 0\.00\n$/);
 kernel.procs.set(101,{pid:101,name:'test'});
 assert.ok(parseFloat(read('/proc/uptime'))>=parseFloat(a));
 assert.equal(fs.procAvailable('/proc/uptime','uptime'),true);
 assert.equal(fs.procAvailable('/proc/uptime','1'),true);
 assert.equal(fs.procAvailable('/proc/uptime','idle'),false);
 assert.equal(fs.procAvailable('/proc/uptime','2'),false);
});
test('diskSnapshot exposes real mounts, non-nodev filesystems, statvfs, diskstats and sysfs block io',()=>{
 const snap={volumes:[
  {id:'vibeos-sys:vda1',device:'/dev/vda1',name:'vda1',major:254,minor:1,mountPoint:'/boot/efi',fsType:'vfat',readOnly:false,totalBytes:512*1024*1024,usedBytes:32*1024*1024,freeBytes:480*1024*1024,io:{reads:1,readsMerged:0,sectorsRead:8,readMs:1,writes:0,writesMerged:0,sectorsWritten:0,writeMs:0,ioInProgress:0,ioMs:1,weightedIoMs:1}},
  {id:'vibeos-sys:vda2',device:'/dev/vda2',name:'vda2',major:254,minor:2,mountPoint:'/',fsType:'ext4',readOnly:false,totalBytes:16*1024*1024*1024,usedBytes:2*1024*1024*1024,freeBytes:14*1024*1024*1024,io:{reads:10,readsMerged:0,sectorsRead:128,readMs:5,writes:2,writesMerged:0,sectorsWritten:16,writeMs:2,ioInProgress:0,ioMs:7,weightedIoMs:7}},
  {id:'vibeos-sys:vda3',device:'/dev/vda3',name:'vda3',major:254,minor:3,mountPoint:'/home/user',fsType:'ext4',readOnly:false,totalBytes:48*1024*1024*1024,usedBytes:1*1024*1024*1024,freeBytes:47*1024*1024*1024,io:{reads:42,readsMerged:0,sectorsRead:512,readMs:12,writes:7,writesMerged:0,sectorsWritten:64,writeMs:4,ioInProgress:0,ioMs:16,weightedIoMs:16}}
 ]};
 const {kernel,fs,read}=fixture({diskSnapshot:()=>snap});
 kernel.fs={mounts:()=>[['/home/user',1],['/tmp',2],['/dev',3]]};
 kernel.procs.set(101,{pid:101,name:'btop'});
 const mountinfo=read('/proc/self/mountinfo',101);
 assert.match(mountinfo,/254:2 \/ \/ rw,relatime - ext4 \/dev\/vda2 rw,relatime/);
 assert.match(mountinfo,/254:3 \/ \/home\/user rw,nosuid,nodev,relatime - ext4 \/dev\/vda3 rw,nosuid,nodev,relatime/);
 assert.match(mountinfo,/254:1 \/ \/boot\/efi rw,nosuid,nodev,relatime - vfat \/dev\/vda1 rw,nosuid,nodev,relatime/);
 const mounts=read('/proc/mounts');
 assert.match(mounts,/\/dev\/vda2 \/ ext4 rw,relatime 0 0/);
 assert.match(mounts,/\/dev\/vda3 \/home\/user ext4 rw,nosuid,nodev,relatime 0 0/);
 const fsys=read('/proc/filesystems');
 assert.match(fsys,/^\text4$/m);
 assert.match(fsys,/^\tvfat$/m);
 for(const mp of ['/','/home/user','/boot/efi'])
  for(const f of ['blocks','frsize','bfree','bavail'])
   assert.equal(fs.procAvailable('/proc/self/mountinfo',`statvfs:${mp}:${f}`,101),true);
 assert.equal(fs.statfs(1).blocks,Math.floor(48*1024*1024*1024/4096));
 assert.equal(fs.statfs(1).bavail,Math.floor(47*1024*1024*1024/4096));
 assert.equal(fs.procAvailable('/proc/diskstats',null),true);
 const diskstats=read('/proc/diskstats');
 assert.match(diskstats,/254\s+3 vda3 42 0 512 12 7 0 64 4 0 16 16/);
 assert.equal(fs.procAvailable('/sys/dev/block/254:3/stat',null),true);
 assert.equal(read('/sys/dev/block/254:3/stat'),'42 0 512 12 7 0 64 4 0 16 16\n');
 const statfsMap=JSON.parse(read('/sys/dev/block/statfs'));
 assert.equal(statfsMap['/'].blocks,Math.floor(16*1024*1024*1024/4096));
 assert.equal(statfsMap['/boot/efi'].bavail,Math.floor(480*1024*1024/4096));
});
