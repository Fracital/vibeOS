// vibeOS process kernel: /proc and /sys, the page side of two more $VKFILES
// mounts (wasm/xfce/session-wasm/proc/vibeos-kfd.js, "extra" mounts), used
// by proc-kernel.mjs. See docs/VIBEOS_SESSION.md, "/proc and /sys".
//
// Programs read system facts the Linux way: fastfetch, ps, top and GLib
// walk /proc/PID/stat for parents, read /proc/uptime, /proc/meminfo and
// /proc/cpuinfo, and find displays under /sys/class/drm. Here the kernel
// answers those reads from what it knows: its process table (and the host
// kernel's, so the pid space is the one vibeOS has), the time the system
// started, the memory its processes hold, the browser's core count and
// memory class, the size of the display, the browser's WebGL renderer and
// the storage the browser grants the origin.
//
// Every file is generated when it is opened (a snapshot per open file, as
// Linux's seq files are). Nothing here is cached by the processes: every
// attribute carries g: -1, which never equals the shared change counter,
// and v: 1, which tells vibeos-kfd.js not to remember absent names (a pid
// that is not there now may be there on the next lookup). Both trees are
// read only.

import {GuestCpuAccounting} from './kernel-counters.mjs';
import {GuestLoadAverage} from './kernel-loadavg.mjs';
import {measuredMemoryFields} from './kernel-browser-memory.mjs';

const ENOENT = 44, EINVAL = 28, ENOSYS = 52, EBADF = 8, EROFS = 69, ENOTDIR = 54, EISDIR = 31;
const S_IFDIR = 0o040000, S_IFREG = 0o100000, S_IFLNK = 0o120000;
const O_ACCMODE = 3, O_RDONLY = 0;

// the operation numbers of kernel-fs.mjs (vibeos-kfd.js VKFILES.OP)
const OP = {
	LOOKUP: 1, GETATTR: 2, SETATTR: 3, MKNOD: 4, SYMLINK: 5, READLINK: 6, UNLINK: 7, RMDIR: 8,
	RENAME: 9, READDIR: 10, OPEN: 11, CLOSE: 12, READ: 13, WRITE: 14, SEEK: 15, HSTAT: 16,
	HSETATTR: 17, ADOPT: 18, STATFS: 19
};

// inode numbers: fixed nodes from FIXED, a process's entries from PIDS
// (pid * 16 + the entry's index); handles from HANDLES. kernel-fs.mjs and
// nativeFs.ts count theirs from small numbers, far below these.
const FIXED = 0x40000000;
const PIDS = 0x48000000;
const HANDLES = 0x40000000;
const PROC_ROOT = FIXED + 1;
const SYS_ROOT = FIXED + 2;

// the entries of /proc/PID, by index (0 is the directory)
const pidEntries = ['', 'stat', 'cmdline', 'comm', 'exe', 'status', 'loginuid', 'fd', 'mounts', 'mountinfo', 'statm'];

// statvfs () flags (Linux's ST_RDONLY, ST_NOSUID)
const ST_RDONLY = 1, ST_NOSUID = 2;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

class ProcError extends Error {
	constructor(errno) {
		super(`errno ${errno}`);
		this.errno = errno;
	}
}
const fail = (errno)=>{
	throw new ProcError(errno);
};

// the engine that runs the processes' WebAssembly, named after the browser
const wasmEngine = (ua)=>/Firefox\//.test(ua) ? 'SpiderMonkey' : /Chrome\/|Chromium\//.test(ua) ? 'V8' : /Safari\//.test(ua) ? 'JavaScriptCore' : '';

// the browser's WebGL renderer, the GPU it draws with as the browser names
// it: Firefox gives it as RENDERER (rounded to a model family), Chromium
// only through WEBGL_debug_renderer_info (RENDERER is "WebKit WebGL")
const webglRenderer = ()=>{
	try {
		const canvas = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(1, 1);
		const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
		if(!gl)return '';
		let name = String(gl.getParameter(gl.RENDERER) || '');
		if(!name || /^(WebKit WebGL|Mozilla)$/.test(name)) {
			const info = gl.getExtension('WEBGL_debug_renderer_info');
			if(info)name = String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL) || '');
		}
		const lose = gl.getExtension('WEBGL_lose_context');
		if(lose)lose.loseContext();
		return /^(WebKit WebGL|Mozilla)$/.test(name) ? '' : name.replace(/[\n\0]/g, ' ').trim();
	} catch (err) {
		return '';
	}
};

// the browser vibeOS runs in: { name, version }
const browserOf = (nav)=>{
	const ua = String(nav && nav.userAgent || '');
	const firefox = /Firefox\/([\d.]+)/.exec(ua);
	if(firefox)return { name: 'Firefox', version: firefox[1], vendor: 'Mozilla' };
	const brands = nav && nav.userAgentData && Array.isArray(nav.userAgentData.brands) ? nav.userAgentData.brands : [];
	const known = brands.filter((b)=>!/not.a.brand/i.test(b.brand));
	const brand = known.find((b)=>b.brand !== 'Chromium') || known[0];
	const chrome = /(HeadlessChrome|Chrome|Chromium)\/([\d.]+)/.exec(ua);
	if(brand)return { name: brand.brand, version: chrome && chrome[2].split('.')[0] === brand.version ? chrome[2] : brand.version, vendor: 'Google' };
	if(chrome)return { name: chrome[1], version: chrome[2], vendor: 'Google' };
	const safari = /Version\/([\d.]+).*Safari\//.exec(ua);
	if(safari)return { name: 'Safari', version: safari[1], vendor: 'Apple' };
	return { name: 'Web browser', version: '', vendor: '' };
};

export class ProcFs {
	// kernel: the ProcKernel (its process table); options:
	//  bootTime: when the system started (ms since the epoch);
	//  uname: { sysname, nodename, release, version, machine };
	//  display () => { width, height } in CSS pixels, or null;
	//  hostProcesses () => [{ pid, ppid, pgid, argv, execPath, startTime, runtime }]:
	//    the processes of the host kernel (the vibeOS kernel's dsh, node,
	//    commands) that have no process here;
	//  pageProcesses: [{ pid, name, argv, runtime }] parts of the system that run on
	//    the page itself, not as programs (the window manager)
	constructor(kernel, { bootTime = Date.now() - performance.now(), uname, display = null, hostProcesses = null, pageProcesses = [], blockSnapshot = null, diskSnapshot = null, kernelCounters = false, browserMemory = null, networkSnapshot = null } = {}) {
		this.kernel = kernel;
		this.bootTime = bootTime;
		this.uptimeStart = Math.max(0,Date.now()-bootTime);
		this.uptimeClock = performance.now();
		this.uname = uname;
		this.display = display;
		this.hostProcesses = hostProcesses;
		this.pageProcesses = pageProcesses;
		this.blockSnapshot = blockSnapshot || (()=>({sys:{},mounts:"",partitions:"major minor  #blocks  name\n\n"}));
		this.diskSnapshot = diskSnapshot || null;
		this.blockNodes=new Map();
		this.nextBlockIno=FIXED+0x100000;
		this.devBlockNodes=new Map();
		this.nextDevBlockIno=FIXED+0x200000;
		this.handles = new Map();
		this.nextHandle = HANDLES;
		this.fixed = new Map();
		this.mountTime = Date.now();
		// navigator.storage.estimate (): { quota, usage } of the origin, or
		// null until it answers (statfs () of the shared file system)
		this.storage = null;
		this.storageAsked = 0;
		this.askStorage();
		this.gpu = null;
		// CPU time in microseconds: pid => the last figure read from a live
		// process of this kernel, and what the processes that ended had
		// used (the cpu line of /proc/stat counts both, as Linux does)
		this.cpuSeen = new Map();
		this.cpuEnded = 0;
		this.cpuObserved = false;
		this.hostCpuSeen = new Map();
		this.hostCpuEnded = { user: 0, system: 0 };
		this.guestCpu=kernelCounters?new GuestCpuAccounting(kernel):null;
		this.browserMemory=kernelCounters?browserMemory:null;
		this.networkSnapshot=kernelCounters?networkSnapshot:null;
		this.guestLoad=kernelCounters?new GuestLoadAverage():null;
		if(this.guestLoad){
			this.loadTimer=setInterval(()=>this.sampleLoad(),5000);
			this.loadTimer.unref?.();
		}
		this.mountIds = new Map();
		this.nextMountId = 1;
		this.build();
	}

	close(){if(this.loadTimer!=null)clearInterval(this.loadTimer);this.loadTimer=null;}
	sampleLoad(now=performance.now()){
		if(!this.guestLoad)return false;
		const snapshot=this.guestCpu.snapshot();
		const available=this.guestLoad.sample(now,snapshot);
		if(available)this.loadRunning=snapshot.running;
		return available;
	}
	loadAvailable(){return !!this.guestLoad?.available&&this.guestCpu.snapshot().available;}
	loadavgText(){
		const snapshot=this.guestCpu.snapshot();
		return this.guestLoad.text(snapshot.available?snapshot.running:this.loadRunning,this.processes().size,this.kernel.lastPid??0);
	}

	// the microseconds the threads of PROC (a process of this kernel) ran:
	// vibeos-cpu.c's counter in its memory, 0 for a process without one
	cpuOf(proc) {
		if(proc.exited && proc.finalUserMicros!=null)return proc.finalUserMicros;
		let us = this.cpuSeen.get(proc.pid) || 0;
		if(proc.cpu && !proc.exited) {
			try {
				us = Math.max(us,(proc.cpuOffset??0)+Number(Atomics.load(proc.cpu, 0)));
				this.cpuObserved = true;
			} catch (err) {
				// a memory that is gone with its worker: the last figure
			}
		}
		this.cpuSeen.set(proc.pid, us);
		return us;
	}

	// the microseconds every process of this kernel ran since it started
	cpuTotal() {
		let total = 0;
		const live = new Set();
		for(const p of this.kernel.procs.values()) {
			if(p.exited || p.placeholder)continue;
			live.add(p.pid);
			total += this.cpuOf(p);
		}
		for(const [pid, us] of this.cpuSeen) {
			if(live.has(pid))continue;
			this.cpuEnded += us;
			this.cpuSeen.delete(pid);
		}
		return total + this.cpuEnded;
	}

	isHostProcess(pid) {
		if(!this.hostProcesses)return false;
		try {
			return (this.hostProcesses() || []).some((h)=>h.pid === pid);
		} catch (err) {
			return false;
		}
	}

	hostProcessList() {
		if(!this.hostProcesses)return [];
		try {
			const list = this.hostProcesses() || [];
			return list.filter((h)=>{
				const p = this.kernel.procs.get(h.pid);
				return !p || p.exited || p.placeholder;
			});
		} catch (err) {
			return [];
		}
	}

	hostCpuTotals() {
		let user = 0, system = 0, running = 0;
		const live = new Set();
		for(const h of this.hostProcessList()) {
			live.add(h.pid);
			const prev = this.hostCpuSeen.get(h.pid) || { user: 0, system: 0 };
			const u = Math.max(prev.user, Number.isFinite(h.userMicros) && h.userMicros > 0 ? h.userMicros : 0);
			const s = Math.max(prev.system, Number.isFinite(h.systemMicros) && h.systemMicros > 0 ? h.systemMicros : 0);
			this.hostCpuSeen.set(h.pid, { user: u, system: s });
			user += u;
			system += s;
			if(h.state === 'R')running++;
		}
		for(const [pid, prev] of this.hostCpuSeen) {
			if(live.has(pid))continue;
			this.hostCpuEnded.user += prev.user;
			this.hostCpuEnded.system += prev.system;
			this.hostCpuSeen.delete(pid);
		}
		return { user: user + this.hostCpuEnded.user, system: system + this.hostCpuEnded.system, running };
	}

	hostRssTotal() {
		let rss = 0;
		for(const h of this.hostProcessList()) {
			if(Number.isFinite(h.rssBytes) && h.rssBytes > 0)rss += h.rssBytes;
		}
		return rss;
	}

	// refreshes this.storage, at most once a second; a statfs () answers
	// with the last estimate, the request itself cannot wait for a promise
	askStorage() {
		const nav = globalThis.navigator;
		if(!nav || !nav.storage || typeof nav.storage.estimate !== 'function')return;
		if(Date.now() - this.storageAsked < 1000)return;
		this.storageAsked = Date.now();
		nav.storage.estimate().then((e)=>{
			if(e && typeof e.quota === 'number')this.storage = { quota: e.quota, usage: e.usage || 0 };
		}, ()=>{});
	}

	// [mount path, root inode] pairs for the processes (kfs.extra)
	mounts() {
		return [['/proc', PROC_ROOT], ['/sys', SYS_ROOT]];
	}

	// The virtual Wisp relay interface counts measured DATA payloads and
	// frames, not physical NIC/IP packets. Unknown means absent.
	networkFields(){
		try{
			const n=this.networkSnapshot?.();
			if(n&&['up','down'].includes(n.operstate)&&['rxBytes','txBytes','rxPackets','txPackets'].every(k=>Number.isSafeInteger(n[k])&&n[k]>=0))return n;
		}catch{}
		return null;
	}
	networkText(){
		const n=this.networkFields();if(!n)fail(ENOENT);
		return 'Inter-|   Receive                                                |  Transmit\n'+
			' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed\n'+
			' wisp0: '+[n.rxBytes,n.rxPackets,0,0,0,0,0,0,n.txBytes,n.txPackets,0,0,0,0,0,0].join(' ')+'\n';
	}

	// ---- the fixed tree ----

	build() {
		const add = (ino, parent, name, kind, extra = {})=>{
			const node = { ino, parent, name, kind, entries: kind === 'dir' ? new Map() : null, ...extra };
			this.fixed.set(ino, node);
			if(parent)this.fixed.get(parent).entries.set(name, ino);
			return ino;
		};
		let next = FIXED + 16;
		const dir = (parent, name)=>add(next++, parent, name, 'dir');
		const file = (parent, name, text)=>add(next++, parent, name, 'file', { text });
		add(PROC_ROOT, 0, '', 'dir', { pids: true });
		add(SYS_ROOT, 0, '', 'dir');
		add(next++, PROC_ROOT, 'self', 'link', { link: (pid)=>String(pid) });
		file(PROC_ROOT, 'uptime', ()=>this.uptimeText());
		file(PROC_ROOT, 'meminfo', ()=>this.meminfoText());
		file(PROC_ROOT, 'cpuinfo', ()=>this.cpuinfoText());
		file(PROC_ROOT, 'stat', ()=>this.statText());
		if(this.guestLoad)add(next++,PROC_ROOT,'loadavg','file',{text:()=>this.loadavgText(),visible:()=>this.loadAvailable()});
		file(PROC_ROOT, 'version', ()=>{
			const u = this.uname;
			return `${u.sysname} version ${u.release} (${u.machine}) ${u.version}\n`;
		});
		// no swap: the header and no device, as Linux prints it
		file(PROC_ROOT, 'swaps', ()=>'Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority\n');
		file(PROC_ROOT, 'mounts', ()=>this.mountsText());
		file(PROC_ROOT, 'filesystems', ()=>this.filesystemsText());
		file(PROC_ROOT,'partitions',()=>this.blockSnapshot()?.partitions||'major minor  #blocks  name\n\n');
		add(next++, PROC_ROOT, 'diskstats', 'file', { text: ()=>this.diskstatsText(), visible: ()=>this.diskVolumes().length > 0 });
		this.blockRoot=dir(SYS_ROOT,'block');
		this.devBlockRoot=dir(dir(SYS_ROOT,'dev'),'block');
		const sys = {
			class: dir(SYS_ROOT, 'class'),
			devices: dir(SYS_ROOT, 'devices')
		};
		if(this.networkSnapshot){
			const visible=()=>!!this.networkFields();
			const net=add(next++,PROC_ROOT,'net','dir',{visible});
			add(next++,net,'dev','file',{visible,text:()=>this.networkText()});
			const cls=add(next++,sys.class,'net','dir',{visible});
			const relay=add(next++,cls,'wisp0','dir',{visible});
			add(next++,relay,'operstate','file',{visible,text:()=>this.networkFields().operstate+'\n'});
			const stats=add(next++,relay,'statistics','dir',{visible});
			for(const [name,key] of [['rx_bytes','rxBytes'],['tx_bytes','txBytes'],['rx_packets','rxPackets'],['tx_packets','txPackets']])
				add(next++,stats,name,'file',{visible,text:()=>this.networkFields()[key]+'\n'});
		}
		// the display vibeOS draws on, as a DRM connector
		const drm = dir(sys.class, 'drm');
		// the GPU: the browser's WebGL renderer as a device of the Open
		// Firmware bus (its modalias names it; the fastfetch patch reads a
		// "webgl" type), empty when the browser has no WebGL
		file(dir(dir(drm, 'card0'), 'device'), 'modalias', ()=>{
			if(this.gpu === null)this.gpu = webglRenderer();
			return this.gpu ? `of:NgpuTwebglC${this.gpu}\n` : '';
		});
		const card = dir(drm, 'card0-Virtual-1');
		const size = ()=>(this.display ? this.display() : null);
		file(card, 'status', ()=>(size() ? 'connected\n' : 'disconnected\n'));
		file(card, 'enabled', ()=>(size() ? 'enabled\n' : 'disabled\n'));
		file(card, 'modes', ()=>{
			const s = size();
			return s ? `${s.width}x${s.height}\n` : '';
		});
		// the machine vibeOS runs on is the browser (Host in fastfetch)
		const dmi = dir(dir(dir(sys.devices, 'virtual'), 'dmi'), 'id');
		const nav = globalThis.navigator;
		file(dmi, 'product_name', ()=>`${browserOf(nav).name}\n`);
		file(dmi, 'product_version', ()=>`${browserOf(nav).version}\n`);
		file(dmi, 'sys_vendor', ()=>`${browserOf(nav).vendor}\n`);
	}

	// ---- file contents ----

	uptimeText() {
		const up = Math.max(0,this.uptimeStart+performance.now()-this.uptimeClock)/1000;
		// the idle time of all cores is not something a page can know
		return `${up.toFixed(2)} 0.00\n`;
	}

	// Measured WASM linear memory, not resident host RAM. Deduplicate
	// memories shared by threads; a missing maximum is not a zero limit.
	wasmHeapTotals() {
		const memories=new Map();
		for(const proc of this.kernel.procs.values()) {
			if(proc.exited||proc.placeholder||!proc.inbox?.memory)continue;
			try {
				const mem=proc.inbox.memory, allocated=mem.buffer.byteLength;
				const limit=Number.isFinite(proc.heapMax)&&proc.heapMax>=allocated?proc.heapMax:null;
				const prev=memories.get(mem);
				memories.set(mem,{allocated,limit:prev?.limit??limit});
			} catch {}
		}
		const records=[...memories.values()];
		return {allocated:records.reduce((a,m)=>a+m.allocated,0),
			limit:records.length&&records.every(m=>m.limit!==null)?records.reduce((a,m)=>a+m.limit,0):null};
	}

	memoryFields(){
		let browser=null;
		try{browser=this.browserMemory?.();}catch{}
		const fields=measuredMemoryFields(this.wasmHeapTotals(),browser);
		const hostRss=this.hostRssTotal();
		if(hostRss>0&&fields.MemTotal!=null){
			fields.MemFree=Math.max(0,(fields.MemFree??0)-hostRss);
			fields.MemAvailable=Math.max(0,(fields.MemAvailable??0)-hostRss);
		}
		return fields;
	}

	meminfoText() {
		if(this.guestCpu){
			const fields=this.memoryFields();
			// Linux parser compatibility only; there is no measured cache.
			const order=['MemTotal','MemFree','MemAvailable'];
			const totals=order.filter(k=>Object.hasOwn(fields,k)).map(k=>[k,fields[k]]);
			const diagnostic=Object.entries(fields).filter(([k])=>!order.includes(k)&&k!=='SwapTotal'&&k!=='SwapFree');
			// With no ceiling, keep the measured allocation visible, not
			// a fake MemTotal. Availability remains false for the totals.
			const rows=totals.length?[...totals,['Buffers',0],['Cached',0],['SwapTotal',0],['SwapFree',0],...diagnostic]:
				[...diagnostic,['Buffers',0],['Cached',0],['SwapTotal',0],['SwapFree',0]];
			return rows.map(([k,v])=>`${k}: ${Math.round(v/1024)} kB`).join('\n')+'\n';
		}
		const nav = globalThis.navigator;
		const kb = (bytes)=>`${Math.round(bytes / 1024)} kB`;
		// what the session's processes hold: each one's wasm memory, and the
		// page's JavaScript heap where the browser reports it (Chromium)
		let used = 0;
		for(const proc of this.kernel.procs.values()) {
			if(proc.exited || proc.inbox == null)continue;
			try {
				used += proc.inbox.memory.buffer.byteLength;
			} catch (err) {
				// a memory that is gone with its worker
			}
		}
		const heap = globalThis.performance && performance.memory ? performance.memory.usedJSHeapSize : 0;
		used += (heap || 0) + this.hostRssTotal();
		const lines = [];
		// the total: navigator.deviceMemory, the device's memory in GiB,
		// rounded down to a power of two and capped by the browser
		// (Chromium). Firefox and Safari have none; then it is the most the
		// session's processes may hold, the sum of their heap limits
		// (emscripten_get_heap_max (), which vibeos-proc.c sends with its
		// inbox), with what they hold now as used
		let total = nav && typeof nav.deviceMemory === 'number' ? nav.deviceMemory * 1024 * 1024 * 1024 : 0;
		if(total === 0) {
			for(const proc of this.kernel.procs.values())
				if(!proc.exited && proc.inbox != null)total += proc.heapMax || 0;
		}
		if(total > 0) {
			const free = Math.max(0, total - used);
			lines.push(`MemTotal:       ${kb(total)}`, `MemFree:        ${kb(free)}`, `MemAvailable:   ${kb(free)}`);
		}
		lines.push('Buffers:        0 kB', 'Cached:         0 kB', 'SwapTotal:      0 kB', 'SwapFree:       0 kB');
		const measured=this.wasmHeapTotals();
		lines.push('VibeosWasmHeapAllocated: '+kb(measured.allocated));
		if(measured.limit!==null)lines.push('VibeosWasmHeapLimit: '+kb(measured.limit));
		return lines.join('\n') + '\n';
	}

	diskVolumes() {
		const snap = this.diskSnapshot?.();
		return Array.isArray(snap?.volumes) ? snap.volumes : [];
	}

	diskstatsText() {
		const vols = this.diskVolumes();
		if(!vols.length)return '';
		return vols.map((v)=>{
			const io = v.io || {};
			return `${String(v.major).padStart(4)} ${String(v.minor).padStart(7)} ${v.name} ${io.reads ?? 0} ${io.readsMerged ?? 0} ${io.sectorsRead ?? 0} ${io.readMs ?? 0} ${io.writes ?? 0} ${io.writesMerged ?? 0} ${io.sectorsWritten ?? 0} ${io.writeMs ?? 0} ${io.ioInProgress ?? 0} ${io.ioMs ?? 0} ${io.weightedIoMs ?? 0}`;
		}).join('\n') + '\n';
	}

	diskStatfsJson() {
		const bsize = 4096;
		const out = {};
		for(const v of this.diskVolumes()) {
			if(!v.mountPoint || !(v.totalBytes > 0))continue;
			const flags = ST_NOSUID | (v.readOnly ? ST_RDONLY : 0);
			const free = Math.max(0, v.freeBytes ?? (v.totalBytes - (v.usedBytes ?? 0)));
			out[v.mountPoint] = {
				bsize,
				frsize: bsize,
				blocks: Math.floor(v.totalBytes / bsize),
				bfree: Math.floor(free / bsize),
				bavail: Math.floor(free / bsize),
				files: 0,
				ffree: 0,
				fsid: (v.major << 8) | (v.minor & 0xff),
				flags,
				namelen: 255
			};
		}
		return JSON.stringify(out);
	}

	// the mounts of a process, as /proc/mounts lists them: its own root (a
	// memory copy of the root file system image, no capacity of its own),
	// the shared file system's home (vkfs, the type of the $VKFILES mount),
	// its /tmp (memory only, a tmpfs), these trees and the ptys
	mountsText() {
		const diskVols = this.diskVolumes();
		if(diskVols.length > 0) {
			const escape = s=>s.replace(/[\\ \t\n]/g, c=>'\\'+c.charCodeAt(0).toString(8).padStart(3,'0'));
			return this.mountRecords().map(r=>`${escape(r.source)} ${r.escaped} ${r.type} ${r.opts} 0 0`).join('\n') + '\n';
		}
		const fs = this.kernel.fs;
		const shared = fs && typeof fs.mounts === 'function' ? fs.mounts() : [];
		const lines = ['rootfs / rootfs rw 0 0'];
		shared.forEach(([path], i)=>{
			if(path==='/dev')return;
			lines.push(i === 0 ? `vkfs ${path} vkfs rw,nosuid,nodev,relatime 0 0` : `tmpfs ${path} tmpfs rw,nosuid,nodev 0 0`);
		});
		lines.push('proc /proc proc rw,nosuid,nodev,noexec,relatime 0 0', 'sysfs /sys sysfs ro,nosuid,nodev,noexec,relatime 0 0',
			'devpts /dev/pts devpts rw,nosuid,noexec,relatime,mode=620 0 0');
		return lines.join('\n') + '\n' + (this.blockSnapshot()?.mounts||'');
	}

	// The native session has one mount namespace. The mount table is the
	// same registry as /proc/mounts; stable guest mount IDs are independent
	// of physical device IDs. Linux's optional propagation fields are absent.
	mountRecords() {
		const escape=s=>s.replace(/[\\ \t\n]/g,c=>'\\'+c.charCodeAt(0).toString(8).padStart(3,'0'));
		const shared=this.kernel.fs?.mounts?.()??[];
		const snapshot=this.blockSnapshot()??{};
		const diskVols=this.diskVolumes();
		const volByMount=new Map(diskVols.map(v=>[v.mountPoint,v]));
		const seenPaths=new Set();
		const rootVol=volByMount.get('/');
		const rows=[rootVol
			? {source:rootVol.device,path:'/',type:rootVol.fsType,opts:rootVol.readOnly?'ro,relatime':'rw,relatime',ino:null,device:rootVol.major+':'+rootVol.minor,diskVol:rootVol}
			: {source:'rootfs',path:'/',type:'rootfs',opts:'rw',ino:null}];
		seenPaths.add('/');
		for(const [path,ino] of shared) {
			seenPaths.add(path);
			const vol=volByMount.get(path);
			if(vol) {
				rows.push({source:vol.device,path,type:vol.fsType,opts:vol.readOnly?'ro,nosuid,nodev,relatime':'rw,nosuid,nodev,relatime',ino:path==='/dev'?null:ino,device:vol.major+':'+vol.minor,diskVol:vol});
			} else {
				const type=path==='/dev'?'devtmpfs':path===shared[0]?.[0]?'vkfs':'tmpfs';
				rows.push({source:type,path,type,opts:'rw,nosuid,nodev',ino:type==='devtmpfs'?null:ino});
			}
		}
		for(const vol of diskVols) {
			if(seenPaths.has(vol.mountPoint))continue;
			seenPaths.add(vol.mountPoint);
			rows.push({source:vol.device,path:vol.mountPoint,type:vol.fsType,opts:vol.readOnly?'ro,nosuid,nodev,relatime':'rw,nosuid,nodev,relatime',ino:null,device:vol.major+':'+vol.minor,diskVol:vol});
		}
		rows.push({source:'proc',path:'/proc',type:'proc',opts:'rw,nosuid,nodev,noexec,relatime',ino:PROC_ROOT},
			{source:'sysfs',path:'/sys',type:'sysfs',opts:'ro,nosuid,nodev,noexec,relatime',ino:SYS_ROOT},
			{source:'devpts',path:'/dev/pts',type:'devpts',opts:'rw,nosuid,noexec,relatime,mode=620',ino:null});
		const unescape=s=>s.replace(/\\([0-7]{3})/g,(_,n)=>String.fromCharCode(parseInt(n,8)));
		for(const line of (snapshot.mounts??'').split('\n').filter(Boolean)) {
			const [source,target,type,opts]=line.split(/\s+/);
			if(!source||!target||!type||!opts)continue;
			const targetPath=unescape(target);
			if(seenPaths.has(targetPath))continue;
			const device=snapshot.devices?.find(d=>d.path===unescape(source));
			if(!device)continue;
			seenPaths.add(targetPath);
			rows.push({source:unescape(source),path:targetPath,type,opts,ino:null,device:device.major+':'+device.minor});
		}
		for(const row of rows) {
			const key=JSON.stringify([row.path,row.source,row.type]);
			if(!this.mountIds.has(key))this.mountIds.set(key,this.nextMountId++);
			row.id=this.mountIds.get(key); row.escaped=escape(row.path);
			row.device??='0:'+row.id;
		}
		const live=new Set(rows.map(r=>JSON.stringify([r.path,r.source,r.type])));
		for(const key of this.mountIds.keys())if(!live.has(key))this.mountIds.delete(key);
		for(const row of rows) {
			const parent=rows.filter(r=>r!==row&&(r.path==='/'||row.path.startsWith(r.path+'/'))).sort((a,b)=>b.path.length-a.path.length)[0];
			row.parent=parent?.id??row.id;
			row.line=row.id+' '+row.parent+' '+row.device+' / '+row.escaped+' '+row.opts+' - '+row.type+' '+escape(row.source)+' '+row.opts;
		}
		return rows;
	}
	mountinfoText() { return this.mountRecords().map(r=>r.line).join('\n')+'\n'; }
	filesystemsText() {
		const types=new Map([['rootfs',true],['vkfs',true],['tmpfs',true],['proc',true],['sysfs',true],['devpts',true],['devtmpfs',true]]);
		for(const r of this.mountRecords())if(!types.has(r.type))types.set(r.type,false);
		return [...types].map(([type,nodev])=>(nodev?'nodev\t':'\t')+type).join('\n')+'\n';
	}

	// statvfs () of the mount whose root is INO: null to leave the answer
	// to the process (Emscripten's defaults)
	statfs(ino) {
		const bsize = 4096;
		const reply = (bytes, free, avail, flags)=>({
			bsize, frsize: bsize, blocks: Math.floor(bytes / bsize), bfree: Math.floor(free / bsize),
			bavail: Math.floor(avail / bsize), files: 0, ffree: 0, fsid: 0, flags, namelen: 255
		});
		// /proc and /sys hold no data, as on Linux
		if(ino >= FIXED)return reply(0, 0, 0, ST_NOSUID | (ino === SYS_ROOT ? ST_RDONLY : 0));
		const fs = this.kernel.fs;
		const shared = fs && typeof fs.mounts === 'function' ? fs.mounts() : [];
		const own = typeof fs?.quota === 'number' && typeof fs.used === 'number';
		if(shared.length && ino === shared[0][1]) {
			const homeVol = this.diskVolumes().find(v=>v.mountPoint === shared[0][0] && v.totalBytes > 0);
			if(homeVol) {
				const free = Math.max(0, homeVol.freeBytes ?? (homeVol.totalBytes - (homeVol.usedBytes ?? 0)));
				return reply(homeVol.totalBytes, free, free, ST_NOSUID | (homeVol.readOnly ? ST_RDONLY : 0));
			}
			// the home: what the browser grants the origin (it holds the
			// store, the Origin Private File System or IndexedDB), within
			// the file system's own quota where it has one (kernel-fs.mjs)
			this.askStorage();
			let total = this.storage ? this.storage.quota : 0;
			let free = this.storage ? Math.max(0, this.storage.quota - this.storage.usage) : 0;
			if(own) {
				total = total ? Math.min(total, fs.quota) : fs.quota;
				free = this.storage ? Math.min(free, fs.quota - fs.used) : fs.quota - fs.used;
			}
			return total > 0 ? reply(total, Math.max(0, free), Math.max(0, free), ST_NOSUID) : null;
		}
		// /tmp is page memory: its capacity is the file system's quota where
		// it has one; otherwise there is no figure, and the process answers
		return own ? reply(fs.quota, fs.quota - fs.used, fs.quota - fs.used, ST_NOSUID) : null;
	}

	// the CPU time of the machine in clock ticks (100 a second, as
	// sysconf (_SC_CLK_TCK) reports): user is what the processes of this
	// kernel ran (vibeos-cpu.c), idle the rest of uptime times the cores.
	// The page itself (broadwayd, the bus, the window manager), the vibeOS
	// kernel's processes and nice, system and iowait time are not measured
	// and count as idle. A browser does not say which core ran a Worker,
	// so each cpuN line is an equal share of the total.
	statText() {
		const host = this.hostCpuTotals();
		if(this.guestCpu){
			const a=this.guestCpu.snapshot();
			const cores=Math.max(1,globalThis.navigator?.hardwareConcurrency||1);
			const ticks=us=>Math.floor(us/10000);
			const user=(a.available?ticks(a.user):0)+ticks(host.user);
			const system=ticks(a.system+host.system);
			// Virtual capacity of the reported logical CPUs, not physical
			// CPU idle. Overcommit can exceed that capacity, so clamp at 0.
			const capacity=Math.floor((this.uptimeStart+performance.now()-this.uptimeClock)*cores/10);
			const idle=(a.available||host.user>0||host.system>0)?Math.max(0,capacity-user-system):0;
			// No browser core affinity, nice split, IRQ, steal or I/O wait.
			// Keep the Linux aggregate slots; omit the invented cpuN split.
			return `cpu  ${user} 0 ${system} ${idle} 0 0 0 0 0 0
btime ${Math.floor(this.bootTime/1000)}
processes ${this.kernel.spawnCount??0}
procs_running ${a.running+host.running}
procs_blocked 0
`;
		}
		const nav = globalThis.navigator;
		const cores = Math.max(1, nav && nav.hardwareConcurrency || 1);
		const up = Math.max(0, Date.now() - this.bootTime) / 10;
		const user = Math.round((this.cpuTotal() + host.user) / 10000);
		const system = Math.round(host.system / 10000);
		const idle = Math.max(0, Math.round(up * cores) - user - system);
		const line = (name, u, s, i)=>`${name} ${u} 0 ${s} ${i} 0 0 0 0 0 0`;
		const lines = [line('cpu ', user, system, idle)];
		for(let i = 0; i < cores; i++)lines.push(line(`cpu${i}`, Math.round(user / cores), Math.round(system / cores), Math.round(idle / cores)));
		let running = 0;
		for(const p of this.kernel.procs.values())if(!p.exited && !p.placeholder)running++;
		lines.push(`btime ${Math.floor(this.bootTime / 1000)}`, `processes ${this.kernel.nextPid - 100}`, `procs_running ${running + host.running}`, 'procs_blocked 0');
		return lines.join('\n') + '\n';
	}

	cpuinfoText() {
		const nav = globalThis.navigator;
		const cores = Math.max(1, nav && nav.hardwareConcurrency || 1);
		const engine = wasmEngine(String(nav && nav.userAgent || ''));
		// "Wasm": fastfetch's CPU line with the logo has to fit an 80
		// column terminal, also as "Wasm (JavaScriptCore) (16)"
		const model = `Wasm${engine ? ` (${engine})` : ''}`;
		// model name ahead of processor: fastfetch takes the name of a CPU
		// of an architecture it does not know from the first of "model
		// name", "cpu model" and "processor" it meets
		let text = '';
		for(let i = 0; i < cores; i++) {
			text += `model name\t: ${model}\nprocessor\t: ${i}\ncpu cores\t: ${cores}\n\n`;
		}
		return text;
	}

	// ---- processes ----

	// pid => { pid, ppid, pgid, sid, name, argv, exe, start, tty, self }
	processes() {
		const out = new Map();
		const exeOf = (path, name)=>path && path.includes('/') ? path : `/usr/bin/${name}`;
		for(const p of this.kernel.procs.values()) {
			if(p.exited || p.placeholder)continue;
			out.set(p.pid, {
				pid: p.pid, ppid: p.ppid || p.hostPpid || 0, pgid: p.pgid, sid: p.sid,
				name: p.name, argv: p.argv || [p.name], exe: p.pageManaged && !p.path ? null : exeOf(p.path, p.name), runtime: p.runtime,
				nice:p.nice??0, start: p.started || this.bootTime, tty: p.ctty && p.ctty.index != null ? p.ctty.index : -1, proc: p
			});
		}
		if(this.hostProcesses) {
			let list = [];
			try {
				list = this.hostProcesses() || [];
			} catch (err) {
				list = [];
			}
			for(const h of list) {
				if(out.has(h.pid)){
					const info=out.get(h.pid);
					if(info.proc?.host)info.hostRecord=h;
					continue;
				}
				const exe = h.execPath || (h.argv && h.argv[0]) || '';
				out.set(h.pid, {
					pid: h.pid, ppid: h.ppid || 0, pgid: h.pgid || h.pid, sid: h.pgid || h.pid,
					name: exe.slice(exe.lastIndexOf('/') + 1) || 'host', argv: h.argv && h.argv.length ? h.argv : [exe],
					exe, runtime: h.runtime, state:h.state, nice:h.nice??0, hostRecord:h, start: h.startTime || this.bootTime, tty: -1
				});
			}
		}
		for(const p of this.pageProcesses) {
			if(!out.has(p.pid))out.set(p.pid, { pid: p.pid, ppid: 0, pgid: p.pid, sid: p.pid, name: p.name, argv: p.argv || [p.name], exe: null, runtime: p.runtime, start: p.started || this.bootTime, tty: -1, nice:p.nice??0, pageRecord:p });
		}
		return out;
	}

	// { vsize, rss } in bytes of PROC (a process of this kernel): its wasm
	// heap limit and the memory it has now; zeros for anything else
	memoryOf(proc) {
		let rss = 0;
		if(proc && !proc.exited && proc.inbox) {
			try {
				rss = proc.inbox.memory.buffer.byteLength;
			} catch (err) {
				rss = 0;
			}
		}
		return { vsize: proc ? Math.max(proc.heapMax || 0, rss) : 0, rss };
	}

	// The browser does not expose host scheduler CPU counters or private JS
	// heap sizes per process. Return undefined for those, rather than claim
	// zero is measured. /proc/stat's numeric slots retain Linux's shape;
	// procAvailable reports which fields have backing measurements.
	accountingOf(info) {
		const p=info.proc,h=info.hostRecord;
		const m=this.memoryOf(p);
		const wasmMemory=p?.inbox && m.vsize>0;
		const hostMem=h && Number.isFinite(h.rssBytes) && h.rssBytes>=0;
		const user=this.guestCpu&&!p?.host ? this.guestCpu.sample(p)?.busy??h?.userMicros : p?.cpu ? this.cpuOf(p) : h?.userMicros;
		const system=p && !p.pageManaged ? (p.systemMicros??0)+(h?.systemMicros??0) : h?.systemMicros;
		return {
			utime:user, stime:system,
			cutime:h ? h.childUserMicros : p?.childUserUnknown ? undefined : p?.childUserMicros,
			cstime:h?.childSystemMicros??p?.childSystemMicros,
			priority:20+(info.nice??0), nice:info.nice??0,
			num_threads:p?.inbox ? 1+(p.livePthreads?.size??0) : h?.threadCount,
			starttime:Math.max(0,Math.floor((info.start-this.bootTime)/10)),
			vsize:wasmMemory?m.vsize:hostMem?Math.max(Number.isFinite(h.vsizeBytes)?h.vsizeBytes:h.rssBytes,h.rssBytes):undefined,
			rss:wasmMemory?m.rss:hostMem?h.rssBytes:undefined
		};
	}

	stateOf(info,caller){
		if(info.proc?.stopped||info.state==='T')return 'T';
		if(!info.proc&&(info.state==='R'||info.state==='S'))return info.state;
		if(this.guestCpu){
			const row=this.guestCpu.sample(info.proc);
			if(row)return row.runnable||this.kernel.scheduler?.queues.has(info.pid)||this.kernel.scheduler?.activePid===info.pid?'R':'S';
		}
		return info.pid===caller?'R':'S';
	}
	pidEntryText(info, entry, caller) {
		const uid = 1000;
		switch(entry) {
		case 'stat': {
			const state = this.stateOf(info,caller);
			// tty_nr: /dev/pts/N is major 136, minor N
			const tty = info.tty >= 0 ? (136 << 8) | (info.tty & 0xff) | ((info.tty >> 8) << 20) : 0;
			const a=this.accountingOf(info);
			const ticks=a.starttime;
			const comm = info.name.slice(0, 15);
			// utime: the clock ticks its threads ran (vibeos-cpu.c); vsize:
			// the most its wasm memory may grow to; rss: its wasm memory
			// now, in pages of 65536 bytes, the size getpagesize () and
			// sysconf (_SC_PAGESIZE) return to a wasm program
			// (xfce4-taskmanager multiplies by it). A process of the host
			// kernel or the page has none of these here.
			const clock=us=>Math.floor((us??0)/10000);
			const threads=a.num_threads??0;
			return `${info.pid} (${comm}) ${state} ${info.ppid} ${info.pgid} ${info.sid} ${tty} -1 0 0 0 0 0 ${clock(a.utime)} ${clock(a.stime)} ${clock(a.cutime)} ${clock(a.cstime)} ${a.priority} ${a.nice} ${threads} 0 ${ticks} ${a.vsize??0} ${Math.floor((a.rss??0)/65536)} 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0\n`;
		}
		case 'cmdline':
			return info.argv.map((a)=>`${a}\0`).join('');
		case 'comm':
			return `${info.name.slice(0, 15)}\n`;
		case 'status': {
			const m = this.accountingOf(info);
			const kb = (bytes)=>`${Math.round(bytes / 1024)} kB`;
			const mem = m.vsize!=null ? `VmSize:\t${kb(m.vsize)}\nVmRSS:\t${kb(m.rss)}\n` : '';
			return `Name:\t${info.name.slice(0, 15)}\nState:\t${({T:'T (stopped)',R:'R (running)',S:'S (sleeping)'})[this.stateOf(info,caller)]}\nTgid:\t${info.pid}\nPid:\t${info.pid}\nPPid:\t${info.ppid}\nUid:\t${uid}\t${uid}\t${uid}\t${uid}\nGid:\t${uid}\t${uid}\t${uid}\t${uid}\n${mem}${m.num_threads!=null?'Threads:\t'+m.num_threads+'\n':''}${['js','wasm'].includes(info.runtime) ? 'VibeosRuntime:\t'+info.runtime+'\n' : ''}`;
		}
		case 'mounts':
			return this.mountsText();
		case 'mountinfo':
			return this.mountinfoText();
		case 'statm': {
			const a=this.accountingOf(info);
			if(a.rss==null||a.vsize==null)fail(ENOENT);
			return Math.ceil(a.vsize/65536)+' '+Math.floor(a.rss/65536)+' 0 0 0 0 0\n';
		}
		case 'loginuid':
			return `${uid}`;
		default:
			return '';
		}
	}

	// Native clients use the same procfs nodes and explicit caller PID.
	readPage(op,path,caller=0) {
		if(path.startsWith('/proc/self/'))path='/proc/'+caller+path.slice('/proc/self'.length);
		const mount=this.mounts().find(([base])=>path===base||path.startsWith(base+'/'));
		if(!mount)fail(ENOENT);
		let node=this.node(mount[1],caller);
		for(const part of path.slice(mount[0].length).split('/').filter(Boolean))node=this.lookup(node,part,caller);
		if(op==='stat')return this.attr(node,caller);
		if(op==='list' && node.kind==='dir')return node.entries().map(([name])=>name);
		if(op==='read' && node.kind==='file')return encoder.encode(node.text(caller));
		if(op==='readlink' && node.kind==='link')return node.link(caller);
		throw new Error('Unsupported procfs operation: '+op+' '+path);
	}

	// ---- nodes ----

	// { ino, kind: 'dir' | 'file' | 'link', text (caller) => string,
	//   link (caller) => string, entries (caller) => [[name, ino]] }
	refreshBlockNodes() {
		const tree=this.blockSnapshot()?.sys||{};
		for(const [path,ino] of [...this.blockNodes])if(!Object.hasOwn(tree,path)){this.blockNodes.delete(path);this.fixed.delete(ino);}
		this.fixed.get(this.blockRoot).entries.clear();
		for(const path of Object.keys(tree).filter(p=>p.startsWith('/sys/block/')).sort((a,b)=>a.split('/').length-b.split('/').length)){
			const parentPath=path.slice(0,path.lastIndexOf('/'));
			const parent=parentPath==='/sys/block'?this.blockRoot:this.blockNodes.get(parentPath);
			if(parent==null||!this.fixed.get(parent)?.entries)continue;
			let ino=this.blockNodes.get(path);
			if(ino==null){ino=this.nextBlockIno++;this.blockNodes.set(path,ino);}
			const name=path.slice(path.lastIndexOf('/')+1), value=tree[path];
			this.fixed.set(ino,{ino,parent,name,kind:value===null?'dir':'file',entries:value===null?new Map():null,text:()=>String(this.blockSnapshot()?.sys?.[path]??'')});
			this.fixed.get(parent).entries.set(name,ino);
		}
	}

	refreshDevBlockNodes() {
		const vols = this.diskVolumes();
		const liveKeys = new Set();
		const rootEntries = this.fixed.get(this.devBlockRoot).entries;
		rootEntries.clear();
		const ensureNode = (key, parent, name, kind, textFn)=>{
			liveKeys.add(key);
			let ino = this.devBlockNodes.get(key);
			if(ino == null) {
				ino = this.nextDevBlockIno++;
				this.devBlockNodes.set(key, ino);
			}
			this.fixed.set(ino, {
				ino, parent, name, kind,
				entries: kind === 'dir' ? new Map() : null,
				text: textFn
			});
			this.fixed.get(parent).entries.set(name, ino);
			return ino;
		};
		if(vols.length > 0) {
			ensureNode('statfs', this.devBlockRoot, 'statfs', 'file', ()=>this.diskStatfsJson());
			for(const v of vols) {
				const devKey = `${v.major}:${v.minor}`;
				const devDirIno = ensureNode(devKey, this.devBlockRoot, devKey, 'dir', null);
				ensureNode(`${devKey}/stat`, devDirIno, 'stat', 'file', ()=>{
					const cur = this.diskVolumes().find(x=>x.major === v.major && x.minor === v.minor);
					const io = cur?.io || {};
					return `${io.reads ?? 0} ${io.readsMerged ?? 0} ${io.sectorsRead ?? 0} ${io.readMs ?? 0} ${io.writes ?? 0} ${io.writesMerged ?? 0} ${io.sectorsWritten ?? 0} ${io.writeMs ?? 0} ${io.ioInProgress ?? 0} ${io.ioMs ?? 0} ${io.weightedIoMs ?? 0}\n`;
				});
			}
		}
		for(const [key, ino] of [...this.devBlockNodes]) {
			if(!liveKeys.has(key)) {
				this.devBlockNodes.delete(key);
				this.fixed.delete(ino);
			}
		}
	}

	procAvailable(path,field,caller=0) {
		try { this.readPage('stat',path,caller); } catch { return false; }
		if(field==null||field==='')return true;
		if(path.startsWith('/proc/self/'))path='/proc/'+caller+path.slice('/proc/self'.length);
		if(path==='/proc/net/dev')return ['interfaces','wisp0:rx_bytes','wisp0:tx_bytes','wisp0:rx_packets','wisp0:tx_packets'].includes(field);
		if(path==='/sys/class/net')return field==='interfaces';
		if(path==='/sys/class/net/wisp0/operstate')return field==='operstate';
		if(path.startsWith('/sys/class/net/wisp0/statistics/'))return field===path.split('/').pop();
		if(path==='/proc/cpuinfo')return ['model name','processor','cpu cores'].includes(field);
		if(path==='/proc/uptime')return field==='uptime'||field==='1';
		if(path==='/proc/meminfo'&&this.guestCpu){const fields=this.memoryFields();return field==='guest_wasm_memory'?Object.hasOwn(fields,'VibeosWasmHeapLimit'):Object.hasOwn(fields,field);}
		if(path==='/proc/meminfo')return field==='VibeosWasmHeapAllocated'||(field==='VibeosWasmHeapLimit'&&this.wasmHeapTotals().limit!==null)||field==='SwapTotal'||field==='SwapFree';
		if(path==='/proc/loadavg')return this.loadAvailable()&&['load1','load5','load15','loadavg','running','total','lastPid'].includes(field);
		if(path==='/proc/stat'){
			if(this.guestCpu){
				const a=this.guestCpu.snapshot();
				return ['btime','processes','system','kernel_counters'].includes(field)||
					(a.available&&['user','idle','procs_running','vibeos_wasm_busy_ticks'].includes(field));
			}
			return field==='btime'||(field==='vibeos_wasm_busy_ticks'&&this.cpuObserved);
		}
		if(path==='/proc/diskstats')return this.diskVolumes().length>0;
		if(path==='/proc/filesystems')return field==='types';
		if(/^\/proc\/\d+\/mountinfo$/.test(path)){
			if(field==='mounts')return true;
			const m=/^statvfs:(.*):(blocks|frsize|bfree|bavail)$/.exec(field);
			if(!m)return false;
			const row=this.mountRecords().find(r=>r.escaped===m[1]);
			if(!row)return false;
			if(row.diskVol&&Number.isFinite(row.diskVol.totalBytes)&&row.diskVol.totalBytes>0)return true;
			return row.ino!=null&&Number.isFinite(this.statfs(row.ino)?.[m[2]]);
		}
		const identity=/^\/proc\/(\d+)\/(cmdline|exe|comm|mounts)$/.exec(path);
		if(identity)return true;
		const match=/^\/proc\/(\d+)\/(stat|status|statm)$/.exec(path);
		if(match){
			const info=this.processes().get(Number(match[1]));
			if(!info)return false;
			if(field==='State'||field==='state'||field==='3')return !!info.proc?.stopped||info.state==='T'||!!this.guestCpu?.sample(info.proc);
			const a=this.accountingOf(info);
			if(match[2]==='statm')return (field==='wasm_heap_pages'||field==='wasm_heap_limit_pages')&&a.rss!=null&&a.vsize!=null;
			if(match[2]==='stat'){
				if(field==='physical_rss')return false;
				if(field==='guest_wasm_rss')return !!this.guestCpu&&a.rss!=null;
				// Aliases identify the existing byte/page quantities in
				// stat. RSS is in WASM pages, vsize in bytes.
				if(field==='wasm_heap_pages')return a.rss!=null;
				if(field==='wasm_heap_limit_bytes')return a.vsize!=null;
			}
			if(match[2]==='status'){
				if(field==='Threads')return a.num_threads!=null;
				if(field==='VmSize'||field==='VmRSS')return a.vsize!=null;
				return ['Name','Tgid','Pid','PPid','Uid','Gid','VibeosRuntime'].includes(field) && (field!=='VibeosRuntime'||['js','wasm'].includes(info.runtime));
			}
			const names=['pid','comm','ppid','pgrp','session','starttime','1','2','4','5','6','22'];
			if(names.includes(String(field)))return true;
			const name=({14:'utime',15:'stime',16:'cutime',17:'cstime',18:'priority',19:'nice',20:'num_threads',22:'starttime',23:'vsize',24:'rss'})[field]??field;
			return Object.hasOwn(a,name)&&Number.isFinite(a[name]);
		}
		// Scalar identity and actual registry data, not invented counters.
		return /^\/proc\/(?:partitions|mounts|version|swaps)$/.test(path)||path.startsWith('/sys/block/')||path.startsWith('/sys/dev/block/');
	}

	node(ino, caller) {
		if(ino===this.blockRoot || (ino>=FIXED+0x100000&&ino<FIXED+0x200000))this.refreshBlockNodes();
		if(ino===this.devBlockRoot || (ino>=FIXED+0x200000&&ino<PIDS))this.refreshDevBlockNodes();
		const fixed = this.fixed.get(ino);
		if(fixed) {
			if(fixed.visible&&!fixed.visible())fail(ENOENT);
			return {
				ino, kind: fixed.kind, mtime: this.mountTime,
				text: fixed.text,
				link: fixed.link ? ()=>fixed.link(caller) : null,
				entries: fixed.kind === 'dir' ? ()=>{
					const list = [...fixed.entries].filter(([,ino])=>{const child=this.fixed.get(ino);return !child?.visible||child.visible();});
					if(fixed.pids)for(const pid of [...this.processes().keys()].sort((a, b)=>a - b))list.push([String(pid), PIDS + pid * 16]);
					return list;
				} : null
			};
		}
		if(ino < PIDS)fail(ENOENT);
		const pid = Math.floor((ino - PIDS) / 16);
		const index = (ino - PIDS) % 16;
		const info = this.processes().get(pid);
		if(info == null || index >= pidEntries.length)fail(ENOENT);
		const entry = pidEntries[index];
		const hasStatm=()=>this.accountingOf(info).rss!=null;
		if(entry==='statm'&&!hasStatm())fail(ENOENT);
		if(entry === '' || entry === 'fd') {
			return {
				ino, kind: 'dir', mtime: info.start,
				entries: entry === '' ? ()=>pidEntries.map((name, i)=>[name, PIDS + pid * 16 + i]).filter(([name])=>name && (name !== 'exe' || info.exe) && (name !== 'statm' || hasStatm())) : ()=>[]
			};
		}
		if(entry === 'exe') {
			if(!info.exe)fail(ENOENT);
			return { ino, kind: 'link', mtime: info.start, link: ()=>info.exe };
		}
		return { ino, kind: 'file', mtime: info.start, text: ()=>this.pidEntryText(info, entry, caller) };
	}

	attr(node, caller) {
		const mode = node.kind === 'dir' ? S_IFDIR | 0o555 : node.kind === 'link' ? S_IFLNK | 0o777 : S_IFREG | 0o444;
		const target = node.kind === 'link' ? node.link() : undefined;
		const size = node.kind === 'file' ? encoder.encode(node.text(caller)).length : node.kind === 'link' ? target.length : 0;
		return {
			ino: node.ino, mode, nlink: node.kind === 'dir' ? 2 : 1, uid: 0, gid: 0, size,
			atime: node.mtime, mtime: node.mtime, ctime: node.mtime, target,
			g: -1, gn: -1, gd: -1, v: 1
		};
	}

	lookup(dir, name, caller) {
		if(dir.kind !== 'dir')fail(ENOTDIR);
		const found = dir.entries().find(([n])=>n === name);
		if(found == null)fail(ENOENT);
		return this.node(found[1], caller);
	}

	// ---- requests (the shapes of kernel-fs.mjs run ()) ----

	// whether the JSON of PAYLOAD (N bytes) has a number of 10 digits, the
	// shape of every inode of this tree (0x40000000 and up)
	mayOwn(payload, n) {
		let digits = 0;
		for(let i = 4; i < 4 + n; i++) {
			const c = payload[i];
			if(c >= 48 && c <= 57) {
				if(++digits >= 10)return true;
			} else {
				digits = 0;
			}
		}
		return false;
	}

	// the mount root of inode INO
	rootOf(ino) {
		for(let node = this.fixed.get(ino); node; node = this.fixed.get(node.parent)) {
			if(node.parent === 0)return node.ino;
		}
		return PROC_ROOT;
	}

	hold(h, pid) {
		const handle = this.handles.get(h);
		if(handle == null)return false;
		handle.holders.add(pid);
		return true;
	}

	releaseAll(pid) {
		for(const handle of [...this.handles.values()]) {
			handle.holders.delete(pid);
			if(handle.holders.size === 0)this.handles.delete(handle.h);
		}
	}

	// a request from process PID ({ value, bytes }, the shapes of
	// kernel-fs.mjs), or null when it is not for this tree: a handle this
	// tree opened, or an inode in its range
	request(pid, op, a, b, payload) {
		// statvfs () for every tree: the shared file system's servers
		// (kernel-fs.mjs, nativeFs.ts) know no browser storage
		if(op === OP.STATFS) {
			let ino = 0;
			try {
				const n = payload && payload.length >= 4 ? new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true) : 0;
				ino = n > 0 ? Number(JSON.parse(decoder.decode(payload.subarray(4, 4 + n))).ino) : 0;
			} catch (err) {
				return { value: -EINVAL };
			}
			const stats = this.statfs(ino);
			return stats ? { value: 0, bytes: encoder.encode(JSON.stringify(stats)) } : { value: -ENOSYS };
		}
		const handleOp = op === OP.CLOSE || op === OP.READ || op === OP.WRITE || op === OP.SEEK || op === OP.HSTAT || op === OP.HSETATTR || op === OP.ADOPT;
		if(handleOp && !this.handles.has(a))return null;
		let args = {};
		if(payload && payload.length >= 4) {
			const n = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0, true);
			if(n > 0) {
				// the inode numbers of the other trees are below FIXED; this
				// skips parsing their requests twice
				if(!handleOp && !this.mayOwn(payload, n))return null;
				args = JSON.parse(decoder.decode(payload.subarray(4, 4 + n)));
			}
		}
		if(!handleOp) {
			const ino = args.ino ?? args.dir ?? args.odir;
			if(typeof ino !== 'number' || ino < FIXED)return null;
		}
		try {
			return this.run(pid, op, a, b, args);
		} catch (err) {
			if(err instanceof ProcError)return { value: -err.errno };
			this.kernel.log(`kernel-proc: FAIL operation ${op}: ${err && err.stack ? err.stack : err}`);
			return { value: -EINVAL };
		}
	}

	run(pid, op, a, b, args) {
		const json = (obj)=>({ value: 0, bytes: encoder.encode(JSON.stringify(obj)) });
		const handleOf = (h)=>{
			const handle = this.handles.get(h);
			if(handle == null || !handle.holders.has(pid))fail(EBADF);
			return handle;
		};
		switch(op) {
		case OP.LOOKUP: {
			const dir = this.node(args.dir, pid);
			if(args.name === '.')return json(this.attr(dir, pid));
			return json(this.attr(this.lookup(dir, args.name, pid), pid));
		}
		case OP.GETATTR:
			return json(this.attr(this.node(args.ino, pid), pid));
		case OP.READLINK: {
			const node = this.node(args.ino, pid);
			if(node.kind !== 'link')fail(EINVAL);
			return json({ target: node.link() });
		}
		case OP.READDIR: {
			const dir = this.node(args.ino, pid);
			if(dir.kind !== 'dir')fail(ENOTDIR);
			const entries = [];
			for(const [name, ino] of dir.entries()) {
				try {
					entries.push([name, this.attr(this.node(ino, pid), pid)]);
				} catch (err) {
					// a process that ended while listing
					if(!(err instanceof ProcError))throw err;
				}
			}
			return json({ entries, g: -1, gd: -1 });
		}
		case OP.OPEN: {
			const node = this.node(args.ino, pid);
			if((b & O_ACCMODE) !== O_RDONLY)fail(node.kind === 'dir' ? EISDIR : EROFS);
			const h = this.nextHandle++;
			const data = node.kind === 'file' ? encoder.encode(node.text(pid)) : new Uint8Array(0);
			this.handles.set(h, { h, ino: node.ino, data, pos: 0, holders: new Set([pid]), attr: this.attr(node, pid) });
			return { value: h };
		}
		case OP.CLOSE: {
			const handle = this.handles.get(a);
			if(handle) {
				handle.holders.delete(pid);
				if(handle.holders.size === 0)this.handles.delete(a);
			}
			return { value: 0 };
		}
		case OP.READ: {
			const handle = handleOf(a);
			const implicit = args.pos == null || args.pos < 0;
			const start = implicit ? handle.pos : args.pos;
			const bytes = handle.data.subarray(Math.min(start, handle.data.length), Math.min(start + Math.max(0, b), handle.data.length));
			if(implicit)handle.pos = start + bytes.length;
			const out = new Uint8Array(8 + bytes.length);
			new DataView(out.buffer).setFloat64(0, start, true);
			out.set(bytes, 8);
			return { value: bytes.length, bytes: out };
		}
		case OP.SEEK: {
			const handle = handleOf(a);
			const base = args.whence === 1 ? handle.pos : args.whence === 2 ? handle.data.length : 0;
			const pos = base + args.offset;
			if(pos < 0 || ![0, 1, 2].includes(args.whence))fail(EINVAL);
			handle.pos = pos;
			return json({ pos });
		}
		case OP.HSTAT:
			return json(handleOf(a).attr);
		case OP.ADOPT: {
			const handle = handleOf(a);
			return json({ attr: handle.attr, path: null, flags: O_RDONLY, pos: handle.pos, root: this.rootOf(handle.ino) });
		}
		case OP.SETATTR:
		case OP.MKNOD:
		case OP.SYMLINK:
		case OP.UNLINK:
		case OP.RMDIR:
		case OP.RENAME:
		case OP.WRITE:
		case OP.HSETATTR:
			fail(EROFS);
		}
		fail(EINVAL);
		return { value: -EINVAL };
	}
}
