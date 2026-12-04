// vibeOS process kernel for wasm programs in Web Workers: the page side of
// wasm/xfce/session-wasm/proc (vibeos-proc.c, vibeos-kfd.c, vibeos-kfd.js)
// and proc-worker.js. One kernel serves every program of a page; see
// docs/VIBEOS_SESSION.md, docs/XFCE_SESSION_WASM.md and
// docs/XFCE_TERMINAL_WASM.md.
//
// Each process is one Emscripten module instance in its own Worker, with
// its own memory, file descriptors, environment and pid. The kernel:
//
//  - starts programs (posix spawn semantics: argv, envp, working directory,
//    stdout/stderr inherited, discarded or captured into a parent's pipe),
//    reports exits to the parent as wait statuses (SIGCHLD + waitpid ()),
//    and delivers signals;
//  - routes the wasm Xtrans transport (ICE, and so XSMP) between processes,
//    and joins processes to the D-Bus bus of dbus-wasm-host.mjs (MessagePort
//    per connection, unchanged GDBus bytes);
//  - joins GTK processes to one broadwayd: a program marked
//    { display: true } gets its worker from the display adapter
//    (broadway-split.js's spawn ()), so its windows are on the one display;
//  - holds the files of the home directory and /tmp for every process
//    (kernel-fs.mjs): one shared, live file system, with open file handles
//    that descriptors pass between programs;
//  - kernel files: pty pairs with a line discipline and pipes between
//    processes (kernel-tty.mjs). A process holds endpoints; its fds refer to
//    them, and fds without FD_CLOEXEC are inherited by the programs it
//    starts. Reads and writes are requests answered when they can complete
//    (blocking), at once (O_NONBLOCK), or with EINTR when a caught signal
//    cancels them. Readiness changes go to every holder (FRAME_KSTATE).
//  - sessions, process groups and controlling terminals: setsid (),
//    setpgid (), TIOCSCTTY, tcsetpgrp (); VINTR and friends signal the
//    foreground process group; hangup sends SIGHUP to the session.
//  - signal dispositions: each process reports default, ignore or catch per
//    signal, and the kernel applies the default actions itself (terminate,
//    terminate with core, ignore). There are no stopped processes: SIGSTOP,
//    SIGTSTP, SIGTTIN and SIGTTOU are ignored by default (no job control
//    stops), see docs/XFCE_TERMINAL_WASM.md.
//  - vfork () (a reserved pid that holds the parent's endpoints until the
//    child calls execve () or _exit ()) and execve () of program images.
//  - host processes: a program marked { host: true } is not a wasm module
//    but a process of the page's host kernel (in vibeOS, the vibeOS
//    kernel: dsh, its commands, node; src/dom/nativeHost.ts). It has a pid,
//    a session, a process group and descriptors here like any process, and
//    no worker: the host carries its descriptors' data with hostCall () and
//    reports its end with hostExit (); every signal but SIGKILL goes to the
//    host (docs/UNIFIED_KERNEL.md).
//
// Everything sent to a process goes into its inbox ring (frames below),
// because a worker that sleeps in main () never runs its own event loop.
// The page itself can hold endpoints as pid 0 (openpt (), pipe ()).
import { E, SIG, KIND, Pipe, Pty, IOC, POLL, encodeTermios, decodeTermios, NiceScheduler } from './kernel-tty.mjs';
import { KernelFs, OP as FS } from './kernel-fs.mjs';
import { ProcFs } from './kernel-proc.mjs';

const FRAME_DATA = 1;
const FRAME_CLOSE = 2;
const FRAME_SIGNAL = 3;
const FRAME_CHILD = 4;
const FRAME_REPLY = 5;
const FRAME_KSTATE = 6;
const FRAME_PGID = 7;
const ringHeader = 32;
const maxChunk = 65536;
const SIGKILL = 9;

// request codes of vibeos-proc.h
const K = {
	READ: 1, WRITE: 2, IOCTL: 3, OPENPT: 4, OPENPTS: 5, PIPE: 6, SETSID: 7, SETPGID: 8, GETPGID: 9,
	GETSID: 10, VFORK: 11, EXEC: 12, CLOSE: 13, VEXIT: 14, KILL: 15, SIGDISP: 16, OPENTTY: 17, FS: 18,
	UNAME: 19, PICK_WINDOW: 20, PROC_AVAILABLE: 21, SETPRIORITY: 22, GETPRIORITY: 23, WAITED: 24
};
const O_NOCTTY = 0o400;
const O_NONBLOCK = 0o4000;

// default actions (Emscripten's raise.c table, which follows POSIX)
const terminate = new Set([1, 2, 9, 13, 14, 15, 10, 12, 26, 27, 29]);
const core = new Set([3, 4, 5, 6, 7, 8, 11, 24, 25, 31]);

const int32s = (...v)=>new Uint8Array(new Int32Array(v).buffer);

// The page and Worker must resolve exactly the same packed root image.
// Links are stored as [path,target], as rootfs.py and proc-worker agree.
export function rootProgramResolver(rootfs) {
	const files=new Map(rootfs.index.files.map(entry=>[entry[0],entry]));
	const links=new Map(rootfs.index.links || []);
	const normalize=path=>{
		const parts=[];
		for(const part of path.split('/')) {
			if(part==='..')parts.pop();
			else if(part && part!=='.')parts.push(part);
		}
		return '/'+parts.join('/');
	};
	const entryFor=path=>{
		path=normalize(path);
		for(let hops=0;hops<40;hops++){
			const parts=path.split('/').filter(Boolean);
			let changed=false;
			for(let i=0;i<parts.length;i++){
				const prefix='/'+parts.slice(0,i+1).join('/');
				const link=links.get(prefix);
				if(link===undefined)continue;
				const base=link.startsWith('/')?link:prefix.slice(0,prefix.lastIndexOf('/'))+'/'+link;
				path=normalize(base+'/'+parts.slice(i+1).join('/'));changed=true;break;
			}
			if(!changed)return files.get(path);
		}
		return null;
	};
	const header=path=>{
		const f=entryFor(path);
		if(!f || !(f[1]&0o111))return '';
		return new TextDecoder().decode(new Uint8Array(rootfs.buffer,f[2],Math.min(f[3]-f[2],512)).slice()).split('\n')[0].trimEnd();
	};
	return path=>{
		const head=header(path);
		const descriptor=/^#![ \t]*vibeos-wasm[ \t]+(\S+)$/.exec(head);
		if(descriptor)return {program:descriptor[1],path};
		const script=/^#![ \t]*(\/[^ \t]+)(?:[ \t]+(.+))?$/.exec(head);
		if(!script)return null;
		const interpreter=/^#![ \t]*vibeos-wasm[ \t]+(\S+)$/.exec(header(script[1]));
		if(!interpreter)return null;
		return {program:interpreter[1],path,prefix:[script[1],...(script[2]?[script[2]]:[]),path]};
	};
}

// The native app tree is packed once, never fetched from each GTK Worker.
// Preserve real native descriptors on collisions; exclude arbitrary paths.
export function mergeNativeAppTree(root,tree) {
	const allowed=path=>typeof path==='string' && !path.includes('\0') &&
		!path.split('/').some(part=>part==='.'||part==='..') &&
		(path==='/opt'||path.startsWith('/opt/')||/^\/usr\/bin\/[^/]+$/.test(path)&&path!=='/usr/bin/env');
	const dirs=new Map(root.index.dirs),files=new Map(root.index.files.map(f=>[f[0],f])),links=new Map(root.index.links || []);
	const appDirs=tree?.dirs || [],appFiles=tree?.files || [],appLinks=tree?.links || [];
	dirs.set('/opt',0o40555);
	for(const [path,mode] of appDirs) {
		if(path==='/usr'||path==='/usr/bin')continue;
		if(!allowed(path)||!Number.isInteger(mode)||(mode&0o170000)!==0o40000)throw Error('Invalid app directory '+path);
		if(!dirs.has(path)&&!files.has(path)&&!links.has(path))dirs.set(path,mode&~0o222);
	}
	const pending=[];
	const occupied=path=>dirs.has(path)||files.has(path)||links.has(path);
	let size=root.buffer.byteLength;
	for(const entry of appFiles) {
		const {path,mode,bytes}=entry;
		if(!allowed(path)||!Number.isInteger(mode)||(mode&0o170000)!==0o100000||!(ArrayBuffer.isView(bytes) && Object.prototype.toString.call(bytes)==='[object Uint8Array]'))throw Error('Invalid app file '+path);
		if(occupied(path))continue;
		if(!dirs.has(path.slice(0,path.lastIndexOf('/'))))throw Error('App file parent absent '+path);
		files.set(path,[path,mode&~0o222,size,size+bytes.length]);
		pending.push([size,bytes]);size+=bytes.length;
	}
	for(const [path,target] of appLinks) {
		if(!allowed(path)||typeof target!=='string'||!target.startsWith('/opt/')||!files.has(target))throw Error('Invalid app link '+path);
		if(!occupied(path))links.set(path,target);
	}
	const buffer=size===root.buffer.byteLength?root.buffer:new SharedArrayBuffer(size);
	if(buffer!==root.buffer) {
		const view=new Uint8Array(buffer);
		view.set(new Uint8Array(root.buffer));
		for(const [offset,bytes] of pending)view.set(bytes,offset);
	}
	const index={...root.index,size,dirs:[...dirs].sort(([a],[b])=>a.localeCompare(b)),files:[...files.values()],links:[...links]};
	return {buffer,index,byPath:files};
}

// Page-owned grant contexts. The authenticated PID comes from the
// kernel's process record, never a message from a guest. Only the system
// relay gets a grant key; ordinary session traffic keeps its direct port.
// The bus owner provides ADOPT/hold-based leases and consumes one-use tokens.
export function createKernelDbusFdBroker(fs,router,loadGrants=async()=>(await import('./dbus-fd-grants.mjs')).createGuestFdGrants) {
	const entries=new Map();
	let next=0,closed=false;
	const entry=(pid,key)=>{
		const value=entries.get(key);
		if(!value||value.pid!==pid)throw Error('Unknown system D-Bus grant connection');
		return value;
	};
	return {
		async open(pid) {
			if(closed)throw Error('System D-Bus grant broker closed');
			if(!Number.isSafeInteger(pid)||pid<=0)throw Error('Invalid system D-Bus sender');
			const create=await loadGrants();
			if(closed)throw Error('System D-Bus grant broker closed');
			const grants=create(fs,pid);
			let port;
			try {
				port=router?.connect?.('system',{guestIdentity:grants.identity});
				if(!port)throw Error('System D-Bus unavailable');
				const key=++next;entries.set(key,{pid,grants});
				return {port,key};
			} catch(error){grants.close();port?.close();throw error;}
		},
		async mint(pid,key,handles){return entry(pid,key).grants.mint(handles);},
		discard(pid,key,tokens){
			const value=entries.get(key);
			if(value?.pid!==pid)return;
			for(const token of tokens){try{value.grants.identity.claimGrant(token).release();}catch{/* consumed/expired */}}
		},
		close(pid,key){
			const value=entries.get(key);
			if(value?.pid!==pid)return;
			entries.delete(key);value.grants.close();
		},
		closeAll(){
			closed=true;for(const value of entries.values())value.grants.close();entries.clear();
		}
	};
}

// A dedicated process worker can wait while the kernel and page asynchronously
// retain descriptors. The acknowledgement is success only after the frame is
// queued. The COMMITTING state prevents a timeout from racing the send.
const FD_PENDING=0,FD_COMMITTING=1,FD_SENT=2,FD_FAILED=-1;
const fdAck=(state,value)=>{Atomics.store(state,0,value);Atomics.notify(state,0);};
const failFdAck=state=>{if(Atomics.compareExchange(state,0,FD_PENDING,FD_FAILED)===FD_PENDING)Atomics.notify(state,0);};

export class ProcKernel {
	// programs: { name: { script, factory, display, entry } }, log (line) => void;
	// entry: the program's name in a module that holds several programs
	// (build-vibeos-session-wasm.sh, multicall.py); the process gets it as
	// VIBEOS_PROGRAM, which the module's main () reads and removes;
	// display: { createWorker (proc, init, onMessage) => Worker, onExit (proc) };
	// fs: a started KernelFs (default: one in memory, home /home/xfce);
	// rootfs: { buffer: SharedArrayBuffer, index } the read-only root file
	// system every process gets (proc-worker.js), or null when each
	// program brings its own data package;
	// resolve (path) => NAME: the program a spawn of PATH starts (the NAME of
	// its "#!vibeos-wasm NAME" descriptor), or null for the last component
	// of PATH;
	// host: the host kernel of the programs marked { host: true }:
	// { spawn (proc, init), signal (proc, sig), reaped (proc) } (see
	// hostCall () and hostExit ()), or null;
	// allocPid () => a new pid, when the host kernel shares its pid space
	// (default: this kernel counts from 100). fs.request () may answer with
	// a promise (a file system served by the host kernel).
	// pthreadUrl: the URL of pthread-port.js. With it, the kernel makes the
	// pthread Workers of every process ('pthread-worker'), since a Worker
	// that a process worker makes can block forever in Firefox under load;
	// without it, processes make their own, as before.
	// system: what uname () and /proc and /sys report (kernel-proc.mjs):
	// { uname, bootTime, display, hostProcesses, pageProcesses, hostSignal }.
	// hostSignal (pid, sig) => boolean: a signal to a process of the host
	// kernel that /proc lists (kill () of a pid that is not this kernel's).
	// workerFactory: the page's worker broker when this kernel itself runs
	// in a Worker. shellApi: the page's native-shell service, looked up on
	// demand so the desktop need not have installed it during construction.
	// programImages: { program: { program, applets } }, a JS image that runs
	// the listed applets of a multicall program in place of its wasm build
	// (src/xfce/busybox/port.ts); every other applet stays the wasm program.
	// fullRoot (reason) => null once ROOTFS is the full root image, or a promise
	// that settles when the page has set this.rootfs to it: the session
	// boots on rootfs-light (vibeos-session.mjs), which lacks the icons and
	// program data a wasm process reads, so a wasm process starts only after
	// the full image is in.
	constructor({ programs, log, dbusRouter = null, systemBusFds=false, dbusFdBroker=null, display = null, workerUrl = 'proc-worker.js', fs = null, rootfs = null, resolve = null, host = null, allocPid = null, pthreadUrl = null, system = {}, workerFactory = (url, options)=>new Worker(url, options), shellApi = ()=>globalThis.window?.parent?.vibeosNativeShell, programImages = null, fullRoot = null }) {
		this.programs = programs;
		this.programImages = programImages || {};
		this.log = log;
		this.rootfs = rootfs;
		this.fullRoot = fullRoot;
		this.kernelCounters=system.kernelCounters===true;
		this.resolve = resolve;
		if(fs == null) {
			fs = new KernelFs({ log });
			// without a database it is ready before start () returns
			fs.start();
		}
		this.fs = fs;
		this.uname = { sysname: 'vibeOS', nodename: 'vibeos', release: '0.1.0', version: '#1 Browser Worker Userspace', machine: 'wasm32', ...(system.uname || {}) };
		this.procfs = new ProcFs(this, { ...system, uname: this.uname });
		this.hostSignal = typeof system.hostSignal === 'function' ? system.hostSignal : null;
		this.hostSetNice = system.hostSetNice || null;
		this.scheduler = new NiceScheduler();
		this.host = host;
		this.allocPid = allocPid;
		this.listeners = new Set();
		this.dbusRouter = dbusRouter;
		this.dbusFdBroker=dbusFdBroker??(systemBusFds?createKernelDbusFdBroker(fs,dbusRouter):null);
		this.display = display;
		this.workerUrl = workerUrl;
		this.workerFactory = workerFactory;
		this.setCliHost(null);
		this.activePick = null;
		this.shellApi = shellApi;
		this.pthreadUrl = pthreadUrl;
		// url => Promise<WebAssembly.Module>: each wasm file is fetched and
		// compiled once on the page, and every process of it instantiates that
		// one compiled module (proc-worker.js, 'wasm-module')
		this.modules = new Map();
		this.nextPid = 100;
		this.nextEndpoint = 1;
		this.procs = new Map();
		this.endpoints = new Map();
		this.ptys = new Map();
		this.iceListeners = new Map();
		this.iceConns = new Map();
		this.exitWaiters = new Map();
		this.pageEndpoints = new Map();
		this.events = [];
		// Pty.transcript of the last ptys opened, newest last
		this.transcripts = [];
		// the page: pid 0, holder of the endpoints it opened
		this.page = { pid: 0, sid: 0, pgid: 0, ctty: null, page: true, exited: false, holds: new Set() };
	}

	// a pty transcript as text: what was typed into the master (input) and
	// what the terminal read from it (output)
	transcriptText(t) {
		const text = (list)=>{
			const all = new Uint8Array(list.reduce((n, b)=>n + b.length, 0));
			let at = 0;
			list.forEach((b)=>{
				all.set(b, at);
				at += b.length;
			});
			return new TextDecoder().decode(all);
		};
		return { pty: t.pty, input: text(t.input), output: text(t.output) };
	}

	event(kind, detail) {
		const entry = { t: performance.now(), kind, ...detail };
		this.events.push(entry);
		if(this.events.length > 5000)this.events.splice(0, 1000);
		this.listeners.forEach((cb)=>{
			try {
				cb(entry);
			} catch (err) {
				this.log(`kernel: FAIL event listener: ${err && err.stack ? err.stack : err}`);
			}
		});
		return entry;
	}

	// CB (event) for every kernel event (spawn, exec, exit, signal, ...);
	// returns the function that removes it
	subscribe(cb) {
		this.listeners.add(cb);
		return ()=>this.listeners.delete(cb);
	}

	procAvailable(path,field,caller=0) {return this.procfs.procAvailable(path,field,caller);}
	readProc(op,path,caller=0) {return this.procfs.readPage(op,path,caller);}

	// All ordinary processes in this guest run as uid 1000. Linux allows
	// an unprivileged owner to lower its scheduling priority, not raise it.
	priorityTargets(who,caller,which) {
		if(![0,1,2].includes(which)||!Number.isSafeInteger(who)||who<0)return -E.EINVAL;
		const list=this.procfs.processes(),self=list.get(caller);
		if(caller!==0&&!self)return -E.ESRCH;
		if(which===0){const p=list.get(who||caller);return p?[p]:-E.ESRCH;}
		if(which===1){const group=who||self?.pgid;if(!group)return -E.ESRCH;const matches=[...list.values()].filter(p=>p.pgid===group);return matches.length?matches:-E.ESRCH;}
		if(who!==0&&who!==1000)return -E.ESRCH;
		return list.size?[...list.values()]:-E.ESRCH;
	}
	setPriority(who,nice,caller=0,which=0) {
		if(!Number.isSafeInteger(nice))return -E.EINVAL;
		nice=Math.min(19,Math.max(-20,nice));
		const targets=this.priorityTargets(who,caller,which);
		if(typeof targets==='number')return targets;
		if(targets.some(p=>nice<(p.nice??0)))return -E.EACCES;
		for(const info of targets){
			if(info.proc){
				info.proc.nice=nice;
				if(info.proc.host)this.hostSetNice?.(info.pid,nice);
			}else if(info.pageRecord)info.pageRecord.nice=nice;
			else if(!this.hostSetNice?.(info.pid,nice))return -E.ESRCH;
			this.event('priority',{pid:info.pid,nice});
		}
		return 0;
	}
	// Nonnegative transport encoding avoids colliding with negative errno.
	getPriority(who,caller=0,which=0) {
		const targets=this.priorityTargets(who,caller,which);
		return typeof targets==='number'?targets:Math.min(...targets.map(p=>p.nice??0))+20;
	}

	newPid() {
		const pid=this.allocPid ? this.allocPid() : this.nextPid++;
		this.lastPid=pid;
		this.spawnCount=(this.spawnCount??0)+1;
		return pid;
	}

	newProc(fields) {
		return {
			worker: null,
			inbox: null,
			queue: [],
			retry: 0,
			exited: false,
			stopRequested:false, stopped:false, stoppedCalls:[], stoppedReplies:[],
			signaled: 0,
			nice: 0, systemMicros: 0, childUserMicros: 0, childSystemMicros: 0, cpuOffset: 0,
			dbus: new Map(),
			dbusDirect: new Set(),
			dbusFds: new Map(),
			broadway: null,
			holds: new Set(),
			disp: new Int8Array(65),
			ctty: null,
			placeholder: false,
			...fields
		};
	}

	// the program PATH names. A slash is a root file system path. A bare name
	// is what g_spawn_async () passes: glib's wasm spawn leaves the PATH
	// search to the host, so a file on PATH whose descriptor names a
	// program wins (the host command /bin/vibeos-open), and otherwise a
	// program registered under that name (mousepad).
	programFor(programName, path, envp) {
		if(programName && this.programs[programName])return { program: programName, path };
		const fromFile = (file) => {
			const resolved = this.resolve ? this.resolve(file) : null;
			const name = typeof resolved==='string'?resolved:resolved?.program;
			return name && this.programs[name] ? { program: name, path: file, prefix:resolved?.prefix } : null;
		};
		if(path.includes('/')) {
			const file = fromFile(path);
			if(file)return file;
			// a path whose descriptor does not name a program still runs the
			// program registered under the file's name, as before the PATH search
			const base = path.slice(path.lastIndexOf('/') + 1);
			if(this.programs[base])return { program: base, path };
			return null;
		}
		let pathEnv = '';
		for(const entry of envp || []) {
			if(entry.startsWith('PATH='))pathEnv = entry.slice(5);
		}
		for(const dir of (pathEnv || '/usr/bin:/bin').split(':')) {
			if(!dir)continue;
			const found = fromFile(`${dir}/${path}`);
			if(found)return found;
		}
		if(this.programs[path])return { program: path, path };
		return null;
	}

	// The JS image of a multicall program, when it owns the applet ARGS run:
	// argv[0]'s name (a login shell's leading '-' dropped, as appletlib.c
	// does), or for the program's own name the applet in argv[1]. The
	// dispatcher's own forms (no applet, --list, --help) go to the image only
	// when it lists the program itself.
	programImageFor(programKey, args) {
		const image = this.programImages[programKey];
		const entry = image && this.programs[image.program];
		if(!entry || entry.host || entry.display)return null;
		const base = (value)=>String(value).slice(String(value).lastIndexOf('/') + 1);
		let applet = base(args[0] ?? '');
		if(applet.startsWith('-'))applet = applet.slice(1);
		if(applet === programKey && args.length > 1 && !String(args[1]).startsWith('-'))applet = base(args[1]);
		return image.applets.includes(applet) ? entry : null;
	}

	// Only declared, enabled CLI names participate in routing. The full
	// argv predicate is evaluated by the port registry, not by the kernel.
	setCliHost(host) {
		this.cliHost = host;
		this.cliNames = new Set(host?.metadata?.flatMap(p=>p.cliNames || []) || []);
	}

	// returns the pid, or -errno. fds: [{ fd, id, flags }] endpoints the
	// child gets at those numbers (spawn by a process: its inheritable
	// kernel descriptors; spawn by the page: endpoints the page holds).
	// session: true makes the page's child a session leader (the default for
	// a program the page starts, like a login), false keeps it in no session.
	// onOutput (fd, line): the lines a process the page starts writes to its
	// inherited stdout (1) and stderr (2), instead of the log.
	// fixedPid: the pid a new process gets (a pid the host kernel gave a
	// process of its own that this one becomes, so both kernels name it
	// alike); hostPpid: the parent it reports, a process of the host kernel.
	spawn({ path, argv, envp, cwd = null, ppid = 0, detached = false, stdoutFd = -1, stderrFd = -1, fds = [], sigign = [], pid = 0, program: programName = null, onOutput = null, fixedPid = 0, hostPpid = 0, foreground = false, jobGroup = false, desktopId = undefined }) {
		const found = this.programFor(programName, path, envp);
		if(!found) {
			this.event('spawn-failed', { name: programName || path, ppid });
			return -E.ENOENT;
		}
		const programKey = found.program;
		const commandPath = found.path;
		let program = this.programs[programKey];
		// a host program is named by its command, not by the descriptor
		const name = program.host ? commandPath.slice(commandPath.lastIndexOf('/') + 1) || programKey : programKey;
		const originalArgs = argv && argv.length ? argv.map(String) : [name];
		const args = found.prefix ? [...found.prefix,...originalArgs.slice(1)] : originalArgs;
		let cli = false;
		try { cli = this.cliNames.has(args[0].split('/').pop()) && this.cliHost.route(args) === 'cli'; }
		catch(error) { this.log('kernel: FAIL CLI route '+error.message);return -E.EIO; }
		// the process keeps the program's name and /proc identity; only the
		// image its worker loads changes
		if(!cli && !program.host)program = this.programImageFor(programKey, args) || program;
		const runtime = cli ? 'js' : program.host ? (program.runtimes?.[name] || 'js') : (program.runtime || 'wasm');
		const parent = ppid ? this.procs.get(ppid) : this.page;
		if(!parent || parent.exited)return -E.ESRCH;
		let proc;
		if(pid) {
			// a vfork () child becomes the program
			proc = this.procs.get(pid);
			Object.assign(proc, { name, detached, stdoutFd, stderrFd, placeholder: false });
		} else {
			if(fixedPid && this.procs.has(fixedPid))return -10;
			pid = fixedPid || this.newPid();
			if(fixedPid){this.lastPid=pid;this.spawnCount=(this.spawnCount??0)+1;}
			proc = this.newProc({
				pid, ppid, name, detached, stdoutFd, stderrFd,
				pgid: ppid && !jobGroup ? parent.pgid : pid,
				sid: ppid && !jobGroup ? parent.sid : pid,
				ctty: ppid && !jobGroup ? parent.ctty : null,
				onOutput,
				hostPpid, nice: parent.nice ?? ((fixedPid||hostPpid) ? this.procfs.processes().get(fixedPid||hostPpid)?.nice : 0) ?? 0
			});
			this.procs.set(pid, proc);
		}
		proc.argv = args;
		proc.path = commandPath;
		// Explicit launch metadata wins. GIO publishes its exact desktop file
		// path when launching through a native launcher.
		const launched=(envp||[]).find(value=>value.startsWith('GIO_LAUNCHED_DESKTOP_FILE='))?.slice('GIO_LAUNCHED_DESKTOP_FILE='.length);
		const normalizeId=id=>typeof id==='string' && id && !/[/\\\u0000-\u001f\u007f]/.test(id) && id!=='.desktop' ? (id.endsWith('.desktop')?id:id+'.desktop') : undefined;
		const gioId=launched && launched!==parent.launchDesktopFile ? launched.match(/^\/(?:usr(?:\/local)?\/share|home\/[^/]+\/\.local\/share(?:\/vibeos)?)\/applications\/([^/]+\.desktop)$/)?.[1] : undefined;
		proc.launchDesktopFile=launched;
		proc.desktopId=normalizeId(desktopId) ?? normalizeId(gioId);
		proc.program=program.host ? commandPath : programKey;
		proc.runtime = runtime;
		proc.host = false;
		// a vfork () child that execs keeps the time it started
		proc.started ??= Date.now();
		// exec: caught signals return to the default, ignored ones stay
		proc.disp = new Int8Array(65);
		sigign.forEach((sig)=>{
			if(sig > 0 && sig < 65)proc.disp[sig] = 1;
		});

		// the descriptors: hold exactly the endpoints the child gets
		const wanted = new Set();
		const initFds = [];
		(fds || []).forEach((d)=>{
			if(d == null)return;
			// an open file of the shared file system: the child shares it
			if(d.kh != null && (this.procfs.hold(d.kh, pid) || this.fs.hold(d.kh, pid))) {
				initFds.push({ fd: d.fd, kh: d.kh, flags: d.flags & ~0o2000000 });
				return;
			}
			if(d.path != null) {
				initFds.push({ fd: d.fd, path: d.path, flags: d.flags, pos: d.pos || 0 });
				return;
			}
			const ep = this.endpoints.get(d.id);
			if(ep == null)return;
			wanted.add(ep.id);
			initFds.push({ fd: d.fd, id: ep.id, kind: ep.kind, flags: d.flags & ~0o2000000, index: ep.obj.index ?? 0 });
		});
		[...proc.holds].forEach((id)=>{
			if(!wanted.has(id))this.release(proc, id);
		});
		wanted.forEach((id)=>this.hold(proc, id));
		if(foreground) {
			const slave=this.endpoints.get(initFds.find(d=>d.fd===0)?.id);
			if(slave?.kind===KIND.PTS)this.acquireCtty(proc,slave.obj);
		}

		const env = {};
		(envp || []).forEach((e)=>{
			const at = e.indexOf('=');
			if(at > 0)env[e.slice(0, at)] = e.slice(at + 1);
		});
		if(program.entry && !cli)env.VIBEOS_PROGRAM = program.entry;
		this.event('spawn', { pid, ppid, name, argv: proc.argv, pgid: proc.pgid, sid: proc.sid, runtime });
		this.log(`kernel: spawn ${name} pid ${pid} (parent ${ppid}) argv ${JSON.stringify(proc.argv)}`);
		const image=Symbol();proc.workerImage=image;
		const onMessage = (msg)=>{
			if(this.dbusFdBroker&&(proc.workerImage!==image||proc.exited))return;
			try {
				this.onMessage(proc, msg);
			} catch (err) {
				this.log(`kernel: FAIL message from ${name}: ${err && err.stack ? err.stack : err}`);
			}
		};
		const init = {
			...(this.kernelCounters?{counters:true}:{}),
			script: program.script,
			factory: program.factory,
			pid,
			// getppid () of a command the host kernel runs is its shell
			ppid: ppid || proc.hostPpid || 0,
			pgid: proc.pgid,
			sid: proc.sid, nice: proc.nice,
			argv: proc.argv,
			env,
			cwd: cwd || env.HOME || '/',
			// proc: the /proc and /sys mounts (kernel-proc.mjs), apart from
			// MOUNTS so a runtime built before them keeps Emscripten's /proc
			kfs: { mounts: this.fs.mounts().filter(([path])=>path!=='/dev'), devices: this.fs.mounts().find(([path])=>path==='/dev') ?? null, proc: this.procfs.mounts(), gen: this.fs.genBuffer, slots: this.fs.slotBuffer ?? null },
			rootfs: this.rootfs,
			fds: initFds,
			sigign: sigign.filter((s)=>s > 0),
			pthreadUrl: this.pthreadUrl,
			systemBusFds:!!this.dbusFdBroker,
			foreground
		};
		if(cli)return this.spawnCli(proc,init);
		if(program.host)return this.spawnHost(proc, init, commandPath);
		// the readiness of each endpoint, ahead of everything else
		wanted.forEach((id)=>this.sendState(this.endpoints.get(id), proc, true));
		if(program.display) {
			if(this.display == null) {
				this.log(`kernel: FAIL ${name} needs a display and this kernel has none`);
				this.reap(proc, 127, 0);
				return -E.ENOENT;
			}
			// the display adapter creates the worker, posts init and hands
			// every message that is not a Broadway one to onMessage
			proc.display = true;
			this.withFullRoot(proc, image, init, ()=>{ proc.worker = this.display.createWorker(proc, init, onMessage); });
			return pid;
		}
		if(this.launchDbusHelper(proc, init, programKey, onMessage, image))return pid;
		this.withFullRoot(proc, image, init, ()=>{
			proc.worker = this.workerFactory(this.workerUrl);
			proc.worker.onmessage = (e)=>onMessage(e.data);
			proc.worker.onerror = (e)=>this.log(`kernel: FAIL worker ${name} ${e.message}`);
			proc.worker.postMessage(init);
		});
		return pid;
	}

	// START makes the worker of a wasm process once the full root image is
	// in (fullRoot). Until then the process has no worker: its frames wait
	// in proc.queue as they do before any worker reports its inbox, and a
	// signal that ends it, or an execve () that replaces IMAGE, drops START.
	withFullRoot(proc, image, init, start) {
		const pending = this.fullRoot?.(`the wasm ${proc.name}`);
		if(!pending) {
			init.rootfs = this.rootfs;
			start();
			return;
		}
		pending.then(()=>{
			if(proc.exited || proc.workerImage !== image)return;
			init.rootfs = this.rootfs;
			start();
		}, (err)=>{
			if(proc.exited || proc.workerImage !== image)return;
			this.log(`kernel: FAIL ${proc.name}: the root file system did not load: ${err && err.message ? err.message : err}`);
			this.reap(proc, 127, 0);
		});
	}

	// Page/JS service instances have actual kernel PIDs and wait status.
	// Their controller owns the implementation, not a second process table.
	registerPageProcess({argv, runtime = 'js', fixedPid = 0, path = null, desktopId = undefined, ppid = 0}, callbacks = {}) {
		if(!Array.isArray(argv) || !argv.length || !argv[0] || !['js','wasm'].includes(runtime))
			throw new Error('invalid page process');
		const pid = fixedPid || this.newPid();
		if(this.procs.has(pid))throw new Error('page process PID already used');
		if(fixedPid){this.lastPid=pid;this.spawnCount=(this.spawnCount??0)+1;}
		const name = String(argv[0]).split('/').pop();
		// A page process another one started (xfce_spawn with child_process
		// TRUE: xfce4-appfinder launching a JS port) reports that process as
		// its parent; a parent that is not a live process leaves it at 0.
		const parent = this.procs.get(ppid);
		if(!Number.isInteger(ppid) || !parent || parent.exited || ppid === pid)ppid = 0;
		const proc = this.newProc({pid, ppid, pgid:pid, sid:pid, name, argv:argv.map(String),
			path:path || null, program:path || argv[0], desktopId, runtime, started:Date.now(), pageManaged:true, pageCallbacks:callbacks, stdoutFd:-1, stderrFd:-1, pageLines:new Map()});
		this.procs.set(pid, proc);
		this.event('spawn', {pid,ppid,pgid:pid,sid:pid,name,argv:proc.argv,runtime});
		return pid;
	}

	// A boot controller has the same page stdout/stderr sinks as a
	// top-level wasm process. Keep byte decoding per descriptor and flush
	// the final partial line on reap, not through a fabricated CLI PID.
	writePageProcess(pid,fd,bytes) {
		const proc=this.procs.get(pid);
		if(!proc?.pageManaged||proc.exited)return -E.ESRCH;
		// The page shell and iframe kernel can have different JS realms.
		// Validate the actual view kind, then snapshot into this realm.
		if((fd!==1&&fd!==2)||!ArrayBuffer.isView(bytes)||Object.prototype.toString.call(bytes)!=='[object Uint8Array]')return -E.EINVAL;
		const owned=new Uint8Array(bytes);
		this.pageProcessOutput(proc,fd,owned);
		return owned.length;
	}
	pageProcessOutput(proc,fd,bytes,final=false) {
		let line=proc.pageLines.get(fd);
		if(!line){line={decoder:new TextDecoder(),pending:''};proc.pageLines.set(fd,line);}
		line.pending+=line.decoder.decode(bytes,{stream:!final});
		const parts=line.pending.split('\n');line.pending=parts.pop();
		for(const text of parts)this.output(proc,fd,text);
		if(final&&line.pending){this.output(proc,fd,line.pending);line.pending='';}
	}
	setPageProcessSignalDisposition(pid,signal,disposition) {
		const proc=this.procs.get(pid);
		if(!proc?.pageManaged||proc.exited)return -E.ESRCH;
		const disp=['default','ignore','catch'].indexOf(disposition);
		if(!Number.isInteger(signal)||signal<1||signal>64||disp<0||([9,19].includes(signal)&&disp!==0))return -E.EINVAL;
		// a caught signal reaches the controller's handler, as sigaction ()
		// does for a wasm process (xfconfd quits its main loop on SIGTERM)
		if(disp===2&&typeof proc.pageCallbacks?.onSignal!=='function')return -E.EINVAL;
		proc.disp[signal]=disp;return 0;
	}

	unregisterPageProcess(pid, code = 0, signal = 0) {
		const proc = this.procs.get(pid);
		if(!proc?.pageManaged || proc.exited)return false;
		this.reap(proc, code, signal);
		return true;
	}

	// CLI v1: descriptors and wait status belong to this process, not the
	// controller. Reuse the same endpoint queue and FS request machinery.
	spawnCli(proc, init) {
		const {port1,port2}=new MessageChannel();
		const fds=new Map(init.fds.map(d=>[d.fd,d]));
		for(const fd of [0,1,2])if(!fds.has(fd))fds.set(fd,{fd,stdio:true,flags:fd===0?0:1});
		const cli={port:port1,fds,pending:new Map(),last:0,lines:new Map(),closed:false};
		proc.cli=cli;
		const size=d=>{
			const ep=this.endpoints.get(d.id);
			return ep?.obj instanceof Pty ? {rows:ep.obj.winsize.rows,columns:ep.obj.winsize.cols} : undefined;
		};
		cli.sizes=()=>[...fds.values()].flatMap(d=>{const t=size(d);return t?[{fd:d.fd,...t}]:[];});
		const reply=(id,value,bytes)=>{
			if(proc.cli!==cli || cli.closed || !cli.pending.delete(id))return;
			const copy=bytes?.length ? new Uint8Array(bytes) : undefined;
			cli.port.postMessage({type:'reply',id,value,...(copy?{bytes:copy}:{})},copy?[copy.buffer]:[]);
		};
		cli.reply=reply;
		const fail=error=>{
			if(proc.cli!==cli || proc.exited)return;
			this.log('kernel: FAIL CLI '+proc.name+'['+proc.pid+']: '+error.message);
			this.reap(proc,127,0);
		};
		cli.writeOutput=(fd,bytes,final=false)=>{
			const target=fd===1?proc.stdoutFd:proc.stderrFd;
			if(target===-2)return;
			const parent=this.procs.get(proc.ppid);
			if(target>=0 && parent && !parent.exited) {
				if(bytes.length)this.frame(parent,FRAME_DATA,target,0,bytes);
				return;
			}
			let line=cli.lines.get(fd);
			if(!line){line={decoder:new TextDecoder(),pending:''};cli.lines.set(fd,line);}
			line.pending+=line.decoder.decode(bytes,{stream:!final});
			const parts=line.pending.split('\n');
			line.pending=parts.pop();
			for(const text of parts)this.output(proc,fd,text);
			if(final && line.pending){this.output(proc,fd,line.pending);line.pending='';}
		};
		const fsCall=async(d,op,max,bytes)=>{
			const payload=new Uint8Array(4+(bytes?.length || 0));
			if(bytes)payload.set(bytes,4);
			const r=await (this.procfs.request(proc.pid,op,d.kh,max,payload) ?? this.fs.request(proc.pid,op,d.kh,max,payload));
			return r;
		};
		const request=async m=>{
			const id=m.id;
			if(!Number.isSafeInteger(id)||id<=cli.last)throw Error('Invalid CLI request ID');
			cli.last=id;
			cli.pending.set(id,m);
			if(m.op==='sigaction') {
				const signal=m.signal,disp=['default','ignore','catch'].indexOf(m.disposition);
				if(!Number.isInteger(signal)||signal<1||signal>64||disp<0||([9,19].includes(signal)&&disp!==0))return reply(id,-E.EINVAL);
				proc.disp[signal]=disp;
				return reply(id,0);
			}
			const d=fds.get(m.fd);
			if(!d)return reply(id,-E.EBADF);
			const ep=this.endpoints.get(d.id);
			if(m.op==='close') {
				fds.delete(m.fd);
				for(const [token,pending] of cli.pending)if(token!==id && pending.fd===m.fd) {
					this.cancel(proc,token);reply(token,-E.EINTR);
				}
				if(ep && ![...fds.values()].some(other=>other.id===d.id))this.release(proc,d.id);
				if(d.kh!=null && ![...fds.values()].some(other=>other.kh===d.kh))await fsCall(d,FS.CLOSE,0);
				if(d.stdio && m.fd!==0)cli.writeOutput(m.fd,new Uint8Array(),true);
				return reply(id,0);
			}
			if(m.op==='ioctl') {
				if(!ep)return reply(id,-E.ENOTTY);
				if(!Number.isInteger(m.request)||!Number.isInteger(m.arg)||m.bytes!=null&&!(m.bytes instanceof Uint8Array))return reply(id,-E.EINVAL);
				this.kcall(proc,{op:K.IOCTL,a:d.id,b:m.request,c:m.arg,bytes:m.bytes,token:id});
				return;
			}
			const reading=m.op==='read',writing=m.op==='write';
			if(!reading&&!writing)return reply(id,-E.ENOSYS);
			if(reading && (d.flags&3)===1 || writing && (d.flags&3)===0)return reply(id,-E.EBADF);
			if(reading&&(!Number.isSafeInteger(m.max)||m.max<0)||writing&&!(m.bytes instanceof Uint8Array))return reply(id,-E.EINVAL);
			const n=reading?Math.min(m.max,maxChunk):Math.min(m.bytes.length,maxChunk);
			if(n===0)return reply(id,0);
			const bytes=writing?m.bytes.subarray(0,n):undefined;
			if(ep) {
				this.kcall(proc,{op:reading?K.READ:K.WRITE,a:d.id,b:n,c:m.nonblock||d.flags&O_NONBLOCK?1:0,bytes,token:id});
				return;
			}
			if(d.kh!=null) {
				const r=await fsCall(d,reading?FS.READ:FS.WRITE,reading?n:0,bytes);
				return reply(id,r.value,reading&&r.value>0?r.bytes.subarray(8,8+r.value):undefined);
			}
			if(d.stdio) {
				if(reading)return reply(id,0);
				cli.writeOutput(m.fd,bytes);
				return reply(id,n);
			}
			// Local immutable MEMFS descriptors can be read from the exact
			// root image. Do not invent mutable local file contents.
			if(d.path==='/dev/null')return reply(id,reading?0:n);
			if(reading && d.path && this.rootfs) {
				const entry=this.rootfs.index.files.find(f=>f[0]===d.path);
				if(entry) {
					const pos=Math.min(d.pos||0,entry[3]-entry[2]);
					const value=Math.min(n,entry[3]-entry[2]-pos);
					d.pos=pos+value;
					return reply(id,value,new Uint8Array(this.rootfs.buffer,entry[2]+pos,value));
				}
			}
			return reply(id,-E.ENOSYS);
		};
		port1.onmessage=({data:m})=>{
			if(proc.exited || proc.cli!==cli || !m || typeof m!=='object')return;
			if(m.type==='request')void request(m).catch(fail);
			else if(m.type==='cancel' && cli.pending.has(m.id))this.cancel(proc,m.id);
			else if(m.type==='exit') {
				const code=Number.isInteger(m.code)&&m.code>=0&&m.code<=255&&m.signal===undefined;
				const signal=Number.isInteger(m.signal)&&m.signal>0&&m.signal<=64&&m.code===undefined;
				if(!code&&!signal)return fail(Error('Invalid CLI exit status'));
				this.reap(proc,code?m.code:0,signal?m.signal:0);
			}
		};
		port1.onmessageerror=()=>fail(Error('CLI message error'));
		port1.start();
		// A CLI process can have no WASM inbox. Only its invocation port
		// receives replies and caught signals.
		proc.queue=[];
		const spec={version:1,pid:proc.pid,ppid:init.ppid,pgid:proc.pgid,sid:proc.sid,
			argv:init.argv,cwd:init.cwd,env:init.env,fds:[...fds.values()].map(d=>{
				const terminalSize=size(d);return {fd:d.fd,isatty:!!terminalSize,...(terminalSize?{terminalSize}:{})};
			})};
		try { Promise.resolve(this.cliHost.startCli(spec,port2)).catch(fail); }
		catch(error) {port2.close();fail(error);}
		return proc.pid;
	}

	closeCli(proc,signal=0) {
		const cli=proc.cli;
		if(!cli)return;
		for(const fd of cli.lines.keys())cli.writeOutput(fd,new Uint8Array(),true);
		for(const id of cli.pending.keys())cli.reply(id,-E.EINTR);
		cli.port.postMessage(signal?{type:'abort',signal,reason:'Kernel signal '+signal}:{type:'reaped'});
		cli.closed=true;cli.port.onmessage=null;cli.port.close();proc.cli=null;
	}

	waitForExit(pid) { return this.exited(pid); }

	// These small D-Bus programs do not need their own wasm instance.
	// Keep the original worker for unported argv or inherited descriptors.
	launchDbusHelper(proc, init, name, onMessage, image) {
		if(!this.dbusRouter?.jsHelpers || init.fds.length ||
			!['xfce4-popup-applicationsmenu', 'xfce4-popup-whiskermenu', 'notify-send'].includes(name))return false;
		const wasm = ()=>{
			if(proc.exited)return;
			this.withFullRoot(proc, image, init, ()=>{
				proc.worker = this.workerFactory(this.workerUrl);
				proc.worker.onmessage = (e)=>onMessage(e.data);
				proc.worker.onerror = (e)=>this.log(`kernel: FAIL worker ${name} ${e.message}`);
				proc.worker.postMessage(init);
			});
		};
		import('./dbus-helpers.mjs').then(async({ planHelper, runHelper })=>{
			if(proc.exited)return;
			const plan = planHelper(name, init.argv);
			if(!plan) { wasm(); return; }
			const controller = new AbortController();
			this.exited(proc.pid).then(()=>controller.abort());
			const write = (fd, text)=>{ if(!proc.exited)this.output(proc, fd, text); };
			const run = async(argv)=>{
				if(proc.exited)return 1;
				const child = this.spawn({
					path: argv[0], argv, ppid: proc.pid, cwd: init.cwd,
					envp: Object.entries(init.env).map(([k,v])=>k+'='+v),
					onOutput: write
				});
				if(child < 0) { write(2, argv[0]+': spawn failed (errno '+(-child)+')'); return 127; }
				return (await this.exited(child)) === 0 ? 0 : 1;
			};
			const code = await runHelper(plan, {
				router: this.dbusRouter, pid: proc.pid, signal: controller.signal, write, run
			});
			this.reap(proc, code, 0);
		}, wasm).catch(err=>{
			if(!proc.exited) {
				this.output(proc, 2, String(err));
				this.reap(proc, 1, 0);
			}
		});
		return true;
	}

	// Capture raw output from the real child pipes. Exit and pipe EOF are
	// independent: descendants may retain inherited write descriptors.
	async spawnCapture(spec, signal) {
		if(signal?.aborted)throw new DOMException('Capture aborted','AbortError');
		const buffers=[[],[]],lengths=[0,0],pipes=[];
		let pid=0,aborted=false,overflow=false;
		let stop;
		const interrupted=new Promise(resolve=>stop=resolve);
		const cancel=()=>{
			aborted=true;
			if(pid>0)this.killpg(pid,9);
			stop();
		};
		const eofs=[0,1].map(i=>new Promise(resolve=>{
			const ids=this.openPipe({
				onData:bytes=>{
					lengths[i]+=bytes.length;
					if(lengths[i]>64*1024*1024) {
						overflow=true;
						queueMicrotask(cancel);
						return;
					}
					buffers[i].push(bytes);
				},
				onEnd:resolve
			});
			pipes.push(ids);
		}));
		// Real stdin pipe with its writer closed: EOF, never the parent's
		// terminal or a synthetic line-based output callback.
		const stdin=this.openPipe();
		signal?.addEventListener('abort',cancel,{once:true});
		try {
			pid=this.spawn({...spec,ppid:0,detached:false,onOutput:null,
				fds:[{fd:0,id:stdin.r,flags:0},...pipes.map((p,i)=>({fd:i+1,id:p.w,flags:1}))]});
			this.pageClose(stdin.r);this.pageClose(stdin.w);
			for(const pipe of pipes)this.pageClose(pipe.w);
			if(pid<0)throw Object.assign(Error('spawn errno '+(-pid)),{errno:-pid});
			if(signal?.aborted)cancel();
			const result=await Promise.race([
				Promise.all([this.exited(pid),...eofs]),
				interrupted.then(()=>null)
			]);
			if(aborted) {
				await this.exited(pid);
				if(overflow)throw Object.assign(Error('Capture exceeds 64 MiB per stream'),{code:'EFBIG',errno:22});
				throw new DOMException('Capture aborted','AbortError');
			}
			const join=i=>{
				const bytes=new Uint8Array(lengths[i]);let at=0;
				for(const part of buffers[i]){bytes.set(part,at);at+=part.length;}
				return bytes;
			};
			return {stdout:join(0),stderr:join(1),status:result[0]};
		} finally {
			signal?.removeEventListener('abort',cancel);
			this.pageClose(stdin.r);this.pageClose(stdin.w);
			for(const pipe of pipes){this.pageClose(pipe.r);this.pageClose(pipe.w);}
		}
	}


	// Only the WM consumes pointer events; the kernel owns the caller
	// lifetime and validates the returned PID.
	async pickWindow(pid, signal) {
		const proc=this.procs.get(pid);
		if(!proc || proc.exited || proc.placeholder)return -E.ESRCH;
		if(signal?.aborted)return 0;
		if(this.activePick)return -10; // EBUSY
		const api=this.shellApi();
		if(!api?.pickWindow)return -E.ENOSYS;
		const abort=new AbortController(),pick={proc,abort};
		this.activePick=pick;
		const cancel=()=>abort.abort();
		signal?.addEventListener('abort',cancel,{once:true});
		try {
			const target=await api.pickWindow(abort.signal);
			if(abort.signal.aborted)return 0;
			if(Number.isInteger(target)&&target<0)return target;
			const p=this.procs.get(target);
			return p&&!p.exited&&!p.placeholder?target:0;
		} catch(error) {
			return abort.signal.aborted?0:-E.EIO;
		} finally {
			signal?.removeEventListener('abort',cancel);
			if(this.activePick===pick)this.activePick=null;
		}
	}


	// ---- host processes ----

	// PROC runs PATH in the host kernel; INIT is what a worker would get
	spawnHost(proc, init, path) {
		proc.host = true;
		proc.hostToken = 0;
		proc.hostReplies = new Map();
		proc.hostPath = path;
		// the host applies every disposition itself; ignored ones stay ignored
		for(let sig = 1; sig < 65; sig++)if(sig !== SIGKILL && proc.disp[sig] !== 1)proc.disp[sig] = 2;
		if(this.host == null) {
			this.log(`kernel: FAIL ${path} is a host program and this kernel has no host`);
			this.reap(proc, 127, 0);
			return -E.ENOENT;
		}
		try {
			this.host.spawn(proc, init);
		} catch (err) {
			this.log(`kernel: FAIL host spawn of ${path}: ${err && err.stack ? err.stack : err}`);
			queueMicrotask(()=>this.reap(proc, 127, 0));
		}
		return proc.pid;
	}

	// a request of host process PROC, as its worker would send it:
	// { op, a, b, c, bytes }; resolves with { value, bytes } (a request
	// without a reply, K.CLOSE, resolves at once)
	hostCall(proc, msg) {
		if(proc.exited)return Promise.resolve({ value: -E.EBADF, bytes: null });
		if(msg.op === K.CLOSE) {
			this.kcall(proc, { ...msg, token: 0, as: 0 });
			return Promise.resolve({ value: 0, bytes: null });
		}
		return new Promise((resolve)=>{
			const token = ++proc.hostToken;
			proc.hostReplies.set(token, (value, bytes)=>resolve({ value, bytes }));
			this.kcall(proc, { ...msg, token, as: 0 });
		});
	}

	// the host process PROC ended with exit CODE or by SIGNAL
	hostExit(proc, code, signal = 0, accounting) {
		if(proc && !proc.exited){
			proc.hostFinal=accounting;
			this.reap(proc, code, signal);
		}
	}

	// what the kernel sends a host process: replies and signals
	hostFrame(proc, type, a, b, payload) {
		if(type === FRAME_REPLY) {
			const cb = proc.hostReplies.get(a);
			if(cb == null)return;
			proc.hostReplies.delete(a);
			cb(b, payload || null);
			return;
		}
		if(type === FRAME_SIGNAL && this.host) {
			try {
				this.host.signal(proc, a);
			} catch (err) {
				this.log(`kernel: FAIL host signal ${a} to ${proc.name}[${proc.pid}]: ${err && err.stack ? err.stack : err}`);
			}
		}
	}

	exited(pid) {
		const proc = this.procs.get(pid);
		if(proc == null || proc.exited)return Promise.resolve(proc ? proc.status : null);
		return new Promise((resolve)=>{
			if(!this.exitWaiters.has(pid))this.exitWaiters.set(pid, []);
			this.exitWaiters.get(pid).push(resolve);
		});
	}

	// inbox ring: [seq, head, tail, closed, cap] then data; the page only
	// advances head, the process's pump thread only tail
	frame(proc, type, a, b, payload) {
		if(proc == null || proc.exited || proc.page)return;
		if(proc.cli) {
			if(type===FRAME_REPLY)proc.cli.reply(a,b,payload);
			else if(type===FRAME_SIGNAL)proc.cli.port.postMessage({type:'signal',signal:a,...(a===SIG.WINCH?{terminalSizes:proc.cli.sizes()}:{})});
			return;
		}
		if(proc.host) {
			this.hostFrame(proc, type, a, b, payload);
			return;
		}
		const bytes = payload || new Uint8Array(0);
		if(type === FRAME_DATA && bytes.length > maxChunk) {
			for(let at = 0; at < bytes.length; at += maxChunk)this.frame(proc, type, a, b, bytes.subarray(at, at + maxChunk));
			return;
		}
		const padded = (bytes.length + 3) & ~3;
		const out = new Uint8Array(16 + padded);
		new Uint32Array(out.buffer, 0, 4).set([type, a >>> 0, b >>> 0, bytes.length]);
		out.set(bytes, 16);
		proc.queue.push(out);
		this.flush(proc);
	}

	flush(proc) {
		if(proc.inbox == null || proc.exited)return;
		const { header, data, cap } = proc.inbox;
		let wrote = false;
		while(proc.queue.length > 0) {
			const chunk = proc.queue[0];
			const head = Atomics.load(header, 1) >>> 0;
			const tail = Atomics.load(header, 2) >>> 0;
			const free = cap - ((head - tail) >>> 0);
			// a frame is published whole, so the pump never sees half of one
			if(free < chunk.length)break;
			const at = head % cap;
			const first = Math.min(chunk.length, cap - at);
			data.set(chunk.subarray(0, first), at);
			if(chunk.length > first)data.set(chunk.subarray(first), 0);
			Atomics.store(header, 1, (head + chunk.length) | 0);
			proc.queue.shift();
			wrote = true;
		}
		if(wrote) {
			Atomics.add(header, 0, 1);
			Atomics.notify(header, 0);
		}
		if(proc.queue.length > 0 && !proc.retry)proc.retry = setTimeout(()=>{
			proc.retry = 0;
			this.flush(proc);
		}, 2);
	}

	reply(proc, token, value, bytes) {
		if(!token)return;
		if(proc.stopRequested&&!proc.exited){
			proc.stopped=true;
			proc.stoppedReplies.push([token,value,bytes]);
			return;
		}
		this.frame(proc, FRAME_REPLY, token, value, bytes);
	}

	// ---- signals ----

	// delivers SIG to PROC by its disposition; returns 0 or -errno
	deliverTo(proc, sig) {
		if(proc == null || proc.exited || proc.page)return -E.ESRCH;
		this.event('signal', { pid: proc.pid, signal: sig });
		if(sig === 0)return 0;
		const stopSignal=sig===19||([20,21,22].includes(sig)&&proc.disp[sig]===0);
		if(stopSignal){
			// Browser Workers have no preemptive suspend. Gate actual kernel
			// calls/replies; expose T only after a syscall boundary is reached.
			if(proc.pageManaged||proc.placeholder)return -E.ENOSYS;
			proc.stopRequested=true;
			if(proc.host){
				this.frame(proc,FRAME_SIGNAL,sig,0);
				proc.stopped=true;
			}
			return 0;
		}
		if(sig===SIG.CONT){
			proc.stopRequested=false;proc.stopped=false;
			const replies=proc.stoppedReplies.splice(0),calls=proc.stoppedCalls.splice(0);
			for(const [token,value,bytes] of replies)this.reply(proc,token,value,bytes);
			if(proc.host)this.frame(proc,FRAME_SIGNAL,sig,0);
			for(const msg of calls)this.kcall(proc,msg);
			if(proc.host)return 0;
		}
		if(proc.pageManaged) {
			if(sig!==SIGKILL&&proc.disp[sig]===1)return 0;
			if(sig!==SIGKILL&&proc.disp[sig]===2){proc.pageCallbacks.onSignal(sig);return 0;}
			if(sig === SIGKILL || terminate.has(sig) || core.has(sig))this.reap(proc,0,sig);
			else proc.pageCallbacks?.onSignal?.(sig);
			return 0;
		}
		if(proc.placeholder) {
			// a vfork () child shares its parent's memory and runs the
			// parent's code until it execs; it keeps the signal for then
			(proc.pendingSignals = proc.pendingSignals || []).push(sig);
			return 0;
		}
		const disp = sig === SIGKILL ? 0 : proc.disp[sig];
		if(disp === 2) {
			proc.signaled = sig;
			this.frame(proc, FRAME_SIGNAL, sig, 0);
			if(proc.host&&(sig===SIG.INT||sig===SIG.QUIT||sig===SIG.TSTP||sig===SIG.WINCH)){
				for(const ep of this.endpoints.values())for(const r of [...ep.readers])if(r.proc===proc)this.cancel(proc,r.token);
			}
			return 0;
		}
		if(disp === 1)return 0;
		if(terminate.has(sig) || core.has(sig)) {
			this.reap(proc, 0, core.has(sig) ? sig | 0x80 : sig);
			return 0;
		}
		// default ignore: SIGCHLD, SIGCONT, SIGURG, SIGWINCH; and the stop
		// signals, since this kernel has no stopped state
		return 0;
	}

	// signal () of the session kernel, kept for the page
	signal(pid, sig) {
		const proc = this.procs.get(pid);
		// a process of the host kernel that /proc lists (xfce4-taskmanager
		// ends a dsh the same way it ends a program of this kernel)
		if((proc == null || proc.exited) && pid > 0 && this.hostSignal && this.procfs.isHostProcess(pid))
			return this.hostSignal(pid, sig) ? 0 : -E.ESRCH;
		return this.deliverTo(proc, sig);
	}

	killpg(pgrp, sig) {
		let found = 0;
		this.procs.forEach((p)=>{
			if(!p.exited && p.pgid === pgrp) {
				found++;
				this.deliverTo(p, sig);
			}
		});
		return found ? 0 : -E.ESRCH;
	}

	kill(pid, sig) {
		if(pid < -1)return this.killpg(-pid, sig);
		if(pid === -1) {
			this.procs.forEach((p)=>{
				if(!p.exited)this.deliverTo(p, sig);
			});
			return 0;
		}
		const proc = this.procs.get(pid);
		// a process of the host kernel that /proc lists (xfce4-taskmanager
		// ends a dsh the same way it ends a program of this kernel)
		if((proc == null || proc.exited) && pid > 0 && this.hostSignal && this.procfs.isHostProcess(pid))
			return this.hostSignal(pid, sig) ? 0 : -E.ESRCH;
		return this.deliverTo(proc, sig);
	}

	groupInSession(pgrp, sid) {
		for(const p of this.procs.values())if(!p.exited && p.pgid === pgrp && p.sid === sid)return true;
		return false;
	}

	// ---- endpoints ----

	newEndpointId() {
		return this.nextEndpoint++;
	}

	register(obj) {
		obj.endpoints().forEach((ep)=>this.endpoints.set(ep.id, ep));
	}

	hold(proc, id) {
		const ep = this.endpoints.get(id);
		if(ep == null || ep.holders.has(proc.pid))return;
		ep.holders.add(proc.pid);
		ep.everHeld = true;
		proc.holds.add(id);
		this.changed(ep.obj);
	}

	release(proc, id) {
		const ep = this.endpoints.get(id);
		proc.holds.delete(id);
		if(ep == null || !ep.holders.delete(proc.pid))return;
		ep.sent.delete(proc.pid);
		// requests of this process on it are void
		ep.readers = ep.readers.filter((r)=>r.proc !== proc);
		ep.writers = ep.writers.filter((w)=>w.proc !== proc);
		if(ep.holders.size === 0)ep.obj.released(ep);
		this.changed(ep.obj);
		const obj = ep.obj;
		if(obj.endpoints().every((e)=>e.holders.size === 0)) {
			obj.endpoints().forEach((e)=>this.endpoints.delete(e.id));
			if(obj instanceof Pty)this.ptys.delete(obj.index);
		}
	}

	// readiness to the holders that have not heard it yet
	sendState(ep, proc, force = false) {
		const mask = ep.obj.mask(ep);
		if(!force && ep.sent.get(proc.pid) === mask)return;
		ep.sent.set(proc.pid, mask);
		if(proc.page) {
			const cb = this.pageEndpoints.get(ep.id);
			if(cb && cb.onState)cb.onState(mask);
			return;
		}
		this.frame(proc, FRAME_KSTATE, ep.id, mask);
	}

	// after any change to OBJ: complete waiting requests, tell holders the
	// new readiness, then send the replies. A process applies its frames in
	// order, so the readiness reaches its poll () before the reply wakes the
	// thread that read or wrote; with the reply first, that thread could
	// poll () again, see the mask from before its own read (POLLIN on a
	// drained master) and block in read () with nothing more to come.
	// REPLIES holds [proc, token, value, bytes] of a request the caller
	// completed itself.
	changed(obj, replies = []) {
		obj.endpoints().forEach((ep)=>{
			while(ep.readers.length > 0) {
				const r = ep.readers[0];
				const res = obj.read(ep, r.max, false);
				if(res == null)break;
				ep.readers.shift();
				replies.push([r.proc, r.token, res.value, res.bytes]);
			}
			while(ep.writers.length > 0) {
				const w = ep.writers[0];
				const res = obj.write(ep, w.bytes.subarray(w.done), false, w.as);
				if(res == null)break;
				if(res.value < 0) {
					ep.writers.shift();
					replies.push([w.proc, w.token, w.done > 0 ? w.done : res.value]);
					continue;
				}
				if(res.value===0&&w.done<w.bytes.length)break;
				w.done += res.value;
				if(w.done < w.bytes.length)continue;
				ep.writers.shift();
				replies.push([w.proc, w.token, w.done]);
			}
		});
		obj.endpoints().forEach((ep)=>{
			ep.holders.forEach((pid)=>{
				const p = pid === 0 ? this.page : this.procs.get(pid);
				if(p)this.sendState(ep, p);
			});
		});
		replies.forEach(([p, token, value, bytes])=>this.reply(p, token, value, bytes));
		// the page reads its endpoints as soon as there is data
		obj.endpoints().forEach((ep)=>{
			const pending=ep.pageRead;
			if(pending && ep.holders.has(0)) {
				const r=obj.read(ep,pending.max,true);
				if(r.value!==-E.EAGAIN) {
					ep.pageRead=null;
					if(r.value>0) {
						pending.resolve(r.bytes);
						queueMicrotask(()=>this.changed(obj));
					} else if(r.value===0||r.value===-E.EIO)pending.resolve(null);
					else pending.reject(Object.assign(Error('read errno '+(-r.value)),{errno:-r.value}));
				}
			}
			if(ep.pageWritable && (obj.mask(ep)&(POLL.OUT|POLL.HUP|POLL.ERR))) {
				const resolve=ep.pageWritable;
				ep.pageWritable=null;
				resolve(!!(obj.mask(ep)&POLL.OUT));
			}
			const cb = this.pageEndpoints.get(ep.id);
			if(cb && cb.onData && ep.holders.has(0)) {
				let drained=false;
				for(;;) {
					const res = obj.read(ep, 65536, true);
					if(res.value > 0){drained=true;cb.onData(res.bytes);}
					else {
						if(res.value === -E.EIO || res.value === 0)cb.onEnd && cb.onEnd(res.value);
						break;
					}
				}
				if(drained && obj.endpoints().some(e=>e.writers.length))queueMicrotask(()=>this.changed(obj));
			}
		});
	}

	newPty(holder, flags) {
		let index = 0;
		while(this.ptys.has(index))index++;
		const pty = new Pty(this, index, this.newEndpointId(), this.newEndpointId());
		this.ptys.set(index, pty);
		this.transcripts.push(pty.transcript);
		if(this.transcripts.length > 16)this.transcripts.shift();
		this.register(pty);
		this.hold(holder, pty.m.id);
		this.event('openpt', { pid: holder.pid, pty: index });
		return pty;
	}

	openSlave(caller, pty, flags) {
		if(pty.locked)return -E.EIO;
		if(!pty.masterOpen || pty.hungUp)return -E.EIO;
		this.hold(caller, pty.s.id);
		// a session leader without a terminal acquires it (Linux, without O_NOCTTY)
		if(!(flags & O_NOCTTY) && caller.pid === caller.sid && !caller.ctty && !pty.session)this.acquireCtty(caller, pty);
		return pty.s.id;
	}

	acquireCtty(caller, pty) {
		pty.session = caller.sid;
		pty.fg = caller.pgid;
		this.procs.forEach((p)=>{
			if(!p.exited && p.sid === caller.sid)p.ctty = pty;
		});
		this.event('ctty', { pid: caller.pid, sid: caller.sid, pty: pty.index });
	}

	dropCtty(caller, pty) {
		if(caller.pid === caller.sid) {
			if(pty.fg)this.killpg(pty.fg, SIG.HUP);
			pty.session = 0;
			pty.fg = 0;
			this.procs.forEach((p)=>{
				if(p.ctty === pty && p.sid === caller.sid)p.ctty = null;
			});
		} else {
			caller.ctty = null;
		}
	}

	hangup(pty) {
		this.event('hangup', { pty: pty.index, session: pty.session });
		const leader = this.procs.get(pty.session);
		if(leader && !leader.exited)this.deliverTo(leader, SIG.HUP);
		if(pty.fg && pty.fg !== pty.session)this.killpg(pty.fg, SIG.HUP);
	}

	// Page-owned foreground jobs use the same endpoints as native dup2.
	// No callback drain here: the consumer pulls one bounded chunk at a time.
	openForeground(spec, options, merged=false) {
		const held=[],fds=[];
		let input,output,stderr,pty;
		try {
			if(merged) {
				const stdin=this.openPipe(),out=this.openPipe();
				input=stdin.w;output=out.r;
				held.push(stdin.r,stdin.w,out.r,out.w);
				fds.push({fd:0,id:stdin.r,flags:0},{fd:1,id:out.w,flags:1});
				if(merged==='split'){
					const err=this.openPipe();
					stderr=err.r;held.push(err.r,err.w);
					fds.push({fd:2,id:err.w,flags:1});
				}else fds.push({fd:2,id:out.w,flags:1});
			} else {
				pty=this.openpt();
				input=output=pty.m.id;
				held.push(input);
				const slave=this.openSlave(this.page,pty,2|O_NOCTTY);
				if(slave<0)throw Object.assign(Error('open slave'),{errno:-slave});
				held.push(slave);
				if(options.termios)pty.setTermios(decodeTermios(encodeTermios(options.termios)));
				const dims=[options.rows,options.columns,options.pixelWidth,options.pixelHeight];
				if(dims.some(n=>!Number.isInteger(n)||n<0||n>65535))throw Error('invalid tty dimensions');
				pty.winsize={rows:dims[0],cols:dims[1],xpixel:dims[2],ypixel:dims[3]};
				for(const fd of [0,1,2])fds.push({fd,id:slave,flags:2});
			}
			const owner=spec.callerPid||0;
			const ppid=this.procs.has(owner)&&!this.procs.get(owner).exited?owner:0;
			const pid=this.spawn({...spec,ppid,hostPpid:ppid?0:owner,jobGroup:true,foreground:!merged,fds});
			if(pid<0)throw Object.assign(Error('spawn errno '+(-pid)),{errno:-pid});
			for(const id of held)if(id!==input&&id!==output&&id!==stderr)this.pageClose(id);
			return {pid,input,output,stderr};
		} catch(error) {
			for(const id of held)this.pageClose(id);
			throw error;
		}
	}

	// Single pending pull per reader. A wait is awakened by a real kernel
	// change, including EOF, rather than a page polling timer.
	pageRead(id,max=65536) {
		const ep=this.endpoints.get(id);
		if(!ep?.holders.has(0))return Promise.resolve(null);
		if(!Number.isSafeInteger(max)||max<0)return Promise.reject(Object.assign(Error('EINVAL'),{errno:E.EINVAL}));
		if(max===0)return Promise.resolve(new Uint8Array());
		max=Math.min(65536,max);
		if(ep.pageRead)throw Error('concurrent page read');
		const r=ep.obj.read(ep,max,true);
		if(r.value>0){this.changed(ep.obj);return Promise.resolve(r.bytes);}
		if(r.value===0||r.value===-E.EIO)return Promise.resolve(null);
		if(r.value!==-E.EAGAIN)return Promise.reject(Object.assign(Error('read errno '+(-r.value)),{errno:-r.value}));
		return new Promise((resolve,reject)=>{ep.pageRead={max,resolve,reject};});
	}
	pageWaitWritable(id) {
		const ep=this.endpoints.get(id);
		if(!ep?.holders.has(0))return Promise.resolve(false);
		if(ep.obj.mask(ep)&POLL.OUT)return Promise.resolve(true);
		if(ep.pageWritable)throw Error('concurrent writable wait');
		return new Promise(resolve=>{ep.pageWritable=resolve;});
	}

	// the page as a terminal emulator: a pty whose master the page holds.
	// onData (bytes), onEnd () when the slave side is gone
	openpt({ onData, onEnd, onState } = {}) {
		const pty = this.newPty(this.page, 0);
		pty.locked = false;
		this.pageEndpoints.set(pty.m.id, { onData, onEnd, onState });
		return pty;
	}

	// the page as the reader of a pipe: { r, w } endpoint ids, the page
	// holding both. A process given W for a descriptor writes to a pipe, so
	// isatty () is 0 there (Emscripten's default stdout is a tty).
	// onData (bytes); onEnd () once no one holds the write end
	openPipe({ onData, onEnd } = {}) {
		const pipe = new Pipe(this, this.newEndpointId(), this.newEndpointId());
		this.register(pipe);
		this.hold(this.page, pipe.r.id);
		this.hold(this.page, pipe.w.id);
		this.pageEndpoints.set(pipe.r.id, { onData, onEnd });
		return { r: pipe.r.id, w: pipe.w.id };
	}

	pageWrite(id, bytes) {
		const ep = this.endpoints.get(id);
		if(ep == null || !ep.holders.has(0))return -E.EBADF;
		const res = ep.obj.write(ep, bytes, true, this.page);
		this.changed(ep.obj);
		return res ? res.value : -E.EAGAIN;
	}

	pageIoctl(id, req, arg = 0, bytes = null) {
		const ep = this.endpoints.get(id);
		if(ep == null || !ep.holders.has(0))return { value: -E.EBADF };
		const res = ep.obj.ioctl(ep, this.page, req, arg, bytes);
		this.changed(ep.obj);
		return res;
	}

	pageClose(id) {
		this.pageEndpoints.delete(id);
		const ep=this.endpoints.get(id);
		ep?.pageRead?.resolve(null);
		ep?.pageWritable?.(false);
		if(ep){ep.pageRead=null;ep.pageWritable=null;}
		this.release(this.page, id);
	}

	// ---- requests from processes ----

	// the process a request acts for: the sender, or its vfork () child
	actor(proc, as) {
		if(!as || as === proc.pid)return proc;
		const child = this.procs.get(as);
		if(child && child.placeholder && child.ppid === proc.pid)return child;
		return proc;
	}

	kcall(proc, msg) {
		if(proc.exited)return;
		this.scheduler.run(proc.pid,proc.nice??0,()=>{
			if(proc.exited)return;
			const start=performance.now();
			try{this.kcallNow(proc,msg);}
			finally{proc.systemMicros=(proc.systemMicros??0)+(performance.now()-start)*1000;}
		});
	}

	kcallNow(proc, msg) {
		if(proc.exited)return;
		if(proc.stopRequested && msg.op!=='cancel'){
			proc.stopped=true;
			proc.stoppedCalls.push(msg);
			return;
		}
		if(msg.op === 'cancel') {
			this.cancel(proc, msg.token);
			return;
		}
		const who = this.actor(proc, msg.as);
		const reply = (value, bytes)=>this.reply(proc, msg.token, value, bytes);
		const endpoint = ()=>{
			const ep = this.endpoints.get(msg.a);
			return ep && ep.holders.has(who.pid) ? ep : null;
		};
		switch(msg.op) {
		case K.READ: {
			const ep = endpoint();
			if(ep == null)return reply(-E.EBADF);
			if(!Number.isSafeInteger(msg.b)||msg.b<0)return reply(-E.EINVAL);
			if(msg.b===0)return reply(0,new Uint8Array());
			const res = ep.obj.read(ep, msg.b, !!msg.c);
			if(res == null) {
				ep.readers.push({ proc, token: msg.token, max: msg.b });
				return;
			}
			this.changed(ep.obj, [[proc, msg.token, res.value, res.bytes]]);
			return;
		}
		case K.WRITE: {
			const ep = endpoint();
			if(ep == null)return reply(-E.EBADF);
			const bytes = msg.bytes || new Uint8Array(0);
			const res = ep.obj.write(ep, bytes, !!msg.c, who);
			if(res == null) {
				ep.writers.push({ proc, as: who, token: msg.token, bytes, done: 0 });
				return;
			}
			if(res.value >= 0 && res.value < bytes.length && !msg.c) {
				ep.writers.push({ proc, as: who, token: msg.token, bytes, done: res.value });
				this.changed(ep.obj);
				return;
			}
			this.changed(ep.obj, [[proc, msg.token, res.value]]);
			return;
		}
		case K.IOCTL: {
			const ep = endpoint();
			if(ep == null)return reply(-E.EBADF);
			const res = ep.obj.ioctl(ep, who, msg.b, msg.c, msg.bytes);
			this.changed(ep.obj, [[proc, msg.token, res.value, res.bytes]]);
			return;
		}
		case K.OPENPT: {
			const pty = this.newPty(who, msg.c);
			this.sendState(pty.m, proc, true);
			return reply(pty.m.id, int32s(pty.m.id, pty.index));
		}
		case K.OPENPTS: {
			let pty = null;
			if(msg.b === 1) {
				const ep = endpoint();
				if(ep == null || ep.kind !== KIND.PTM)return reply(-E.EBADF);
				pty = ep.obj;
			} else {
				pty = this.ptys.get(msg.a);
			}
			if(pty == null)return reply(-E.ENOENT);
			const id = this.openSlave(who, pty, msg.c);
			if(id < 0)return reply(id);
			this.sendState(pty.s, proc, true);
			return reply(id, int32s(id, pty.index));
		}
		case K.OPENTTY: {
			if(!who.ctty)return reply(-E.ENXIO);
			const pty = who.ctty;
			if(pty.hungUp)return reply(-E.EIO);
			this.hold(who, pty.s.id);
			this.sendState(pty.s, proc, true);
			return reply(pty.s.id, int32s(pty.s.id, pty.index));
		}
		case K.PIPE: {
			const pipe = new Pipe(this, this.newEndpointId(), this.newEndpointId());
			this.register(pipe);
			this.hold(who, pipe.r.id);
			this.hold(who, pipe.w.id);
			this.sendState(pipe.r, proc, true);
			this.sendState(pipe.w, proc, true);
			return reply(0, int32s(pipe.r.id, pipe.w.id));
		}
		case K.CLOSE:
			this.release(who, msg.a);
			return;
		case K.SETSID: {
			if(who.pgid === who.pid)return reply(-E.EPERM);
			who.sid = who.pid;
			who.pgid = who.pid;
			who.ctty = null;
			this.event('setsid', { pid: who.pid });
			return reply(who.pid);
		}
		case K.SETPGID: {
			const target = this.procs.get(msg.a);
			const pgid = msg.b;
			if(target == null || target.exited)return reply(-E.ESRCH);
			if(target !== who && target.ppid !== who.pid)return reply(-E.ESRCH);
			if(target.sid !== who.sid)return reply(-E.EPERM);
			if(target.pid === target.sid)return reply(-E.EPERM);
			if(pgid !== target.pid && !this.groupInSession(pgid, who.sid))return reply(-E.EPERM);
			target.pgid = pgid;
			this.event('setpgid', { pid: target.pid, pgid });
			const parent = this.procs.get(target.ppid);
			if(parent && parent !== proc)this.frame(parent, FRAME_PGID, target.pid, pgid);
			return reply(0);
		}
		case K.GETPGID: {
			const target = msg.a ? this.procs.get(msg.a) : who;
			return reply(target && !target.exited ? target.pgid : -E.ESRCH);
		}
		case K.GETSID: {
			const target = msg.a ? this.procs.get(msg.a) : who;
			return reply(target && !target.exited ? target.sid : -E.ESRCH);
		}
		case K.VFORK: {
			const pid = this.newPid();
			const child = this.newProc({
				pid, ppid: proc.pid, name: `${proc.name} (vfork)`, detached: false, stdoutFd: -1, stderrFd: -1,
				pgid: proc.pgid, sid: proc.sid, ctty: proc.ctty, placeholder: true, argv: [], nice:proc.nice, started:Date.now()
			});
			child.disp = Int8Array.from(proc.disp);
			this.procs.set(pid, child);
			proc.holds.forEach((id)=>this.hold(child, id));
			this.event('vfork', { pid, ppid: proc.pid });
			return reply(pid);
		}
		case K.EXEC: {
			let image;
			try {
				image = JSON.parse(new TextDecoder().decode(msg.bytes));
			} catch (err) {
				return reply(-E.EINVAL);
			}
			const self = !msg.as || msg.as === proc.pid;
			if(!this.programs[image.program])return reply(-E.ENOEXEC);
			this.event('exec', { pid: who.pid, program: image.program, argv: image.argv });
			if(self) {
				this.execSelf(proc, image);
				return;
			}
			const pending = who.pendingSignals || [];
			who.pendingSignals = null;
			const res = this.spawn({
				pid: who.pid, ppid: who.ppid, program: image.program, path: image.path, argv: image.argv,
				envp: image.envp, cwd: image.cwd, fds: image.fds, sigign: image.sigign
			});
			reply(res < 0 ? res : 0);
			pending.forEach((sig)=>this.deliverTo(who, sig));
			return;
		}
		case K.VEXIT: {
			const child = this.procs.get(msg.a);
			if(child && child.placeholder && child.ppid === proc.pid)this.reap(child, (msg.b >> 8) & 0xff, 0);
			return;
		}
		case K.KILL:
			return reply(this.kill(msg.a, msg.b));
		case K.SIGDISP:
			if(msg.a > 0 && msg.a < 65)who.disp[msg.a] = msg.b;
			return;
		case K.FS: {
			// file handles belong to the process that sends the request; a
			// file system served by the host kernel answers with a promise
			const res = this.procfs.request(proc.pid, msg.a, msg.b, msg.c, msg.bytes) ?? this.fs.request(proc.pid, msg.a, msg.b, msg.c, msg.bytes);
			if(res && typeof res.then === 'function') {
				res.then((r)=>reply(r.value, r.bytes), (err)=>{
					this.log(`kernel: FAIL file system request ${msg.a} of ${proc.name}[${proc.pid}]: ${err && err.stack ? err.stack : err}`);
					reply(-E.EIO);
				});
				return;
			}
			return reply(res.value, res.bytes);
		}
		case K.PICK_WINDOW: {
			const abort=new AbortController();
			const requests=proc.pickRequests ??= new Map();
			requests.set(msg.token,abort);
			void this.pickWindow(who.pid,abort.signal).then(value=>{
				if(requests.delete(msg.token))reply(value);
			});
			return;
		}
		case K.SETPRIORITY:
			return reply(this.setPriority(msg.b,msg.c,who.pid,msg.a));
		case K.GETPRIORITY:
			return reply(this.getPriority(msg.b,who.pid,msg.a));
		case K.WAITED: {
			const child=this.procs.get(msg.a);
			if(!child||!child.exited||child.ppid!==who.pid||child.waitAccounted)return reply(-E.ESRCH);
			child.waitAccounted=true;
			who.childUserUnknown ||= child.finalUserMicros==null || !!child.childUserUnknown;
			who.childUserMicros+=(child.finalUserMicros??0)+(child.childUserMicros??0);
			who.childSystemMicros+=(child.systemMicros??0)+(child.childSystemMicros??0);
			return reply(0);
		}
		case K.PROC_AVAILABLE: {
			try {
				const [path,field]=new TextDecoder().decode(msg.bytes).split('\0');
				if(!path.startsWith('/proc/')&&!path.startsWith('/sys/'))return reply(-E.EINVAL);
				return reply(this.procfs.procAvailable(path,field||null,who.pid)?1:0);
			}catch{return reply(-E.EINVAL);}
		}
		case K.UNAME: {
			// struct utsname, field by field (vibeos-uname.c)
			const u = this.uname;
			const text = [u.sysname, u.nodename, u.release, u.version, u.machine].map((f)=>`${f}\0`).join('');
			return reply(0, new TextEncoder().encode(text));
		}
		default:
			this.log(`kernel: unknown request ${msg.op} from ${proc.name}[${proc.pid}]`);
			return reply(-E.ENOSYS);
		}
	}

	cancel(proc, token) {
		const pick=proc.pickRequests?.get(token);
		if(pick) { proc.pickRequests.delete(token);pick.abort();this.reply(proc,token,-E.EINTR);return; }
		for(const ep of this.endpoints.values()) {
			const r = ep.readers.findIndex((x)=>x.proc === proc && x.token === token);
			if(r >= 0) {
				ep.readers.splice(r, 1);
				this.reply(proc, token, -E.EINTR);
				return;
			}
			const w = ep.writers.findIndex((x)=>x.proc === proc && x.token === token);
			if(w >= 0) {
				const done = ep.writers[w].done;
				ep.writers.splice(w, 1);
				this.reply(proc, token, done > 0 ? done : -E.EINTR);
				return;
			}
		}
		// already answered: the reply is on its way
	}

	// execve () of a running process: the same pid, a new program
	execSelf(proc, image) {
		const old = proc.worker;
		proc.cpuOffset=this.procfs.cpuOf(proc);
		this.procfs.guestCpu?.exec(proc);
		proc.cpu=null;proc.heapMax=0;
		this.closeCli(proc);
		this.closeSystemDbusAll(proc);
		proc.workerImage=null;
		if(proc.retry)clearTimeout(proc.retry);
		proc.inbox = null;
		proc.queue = [];
		proc.worker = null;
		if(old)old.terminate();
		this.endThreads(proc);
		if(this.display && proc.display) {
			proc.display = false;
			this.display.onExit(proc);
		}
		this.spawn({
			pid: proc.pid, ppid: proc.ppid, program: image.program, path: image.path, argv: image.argv,
			envp: image.envp, cwd: image.cwd, fds: image.fds, sigign: image.sigign
		});
	}

	output(proc, fd, text) {
		const target = fd === 1 ? proc.stdoutFd : proc.stderrFd;
		if(target === -2)return;
		if(target === -1 && proc.onOutput) {
			proc.onOutput(fd, text);
			return;
		}
		const parent = this.procs.get(proc.ppid);
		if(target >= 0 && parent && !parent.exited) {
			this.frame(parent, FRAME_DATA, target, 0, new TextEncoder().encode(`${text}\n`));
			return;
		}
		this.log(`${proc.name}[${proc.pid}]: ${text}`);
	}

	// the compiled module of URL, fetched and compiled once per page; a
	// failed compile is forgotten so a later process tries again
	compiled(url) {
		let module = this.modules.get(url);
		if(module == null) {
			const started = performance.now();
			module = WebAssembly.compileStreaming(fetch(url)).then((m)=>{
				this.log(`kernel: compiled ${url.slice(url.lastIndexOf('/') + 1)} in ${Math.round(performance.now() - started)} ms`);
				return m;
			});
			module.catch(()=>this.modules.delete(url));
			this.modules.set(url, module);
		}
		return module;
	}

	onMessage(proc, msg) {
		switch(msg.type) {
		case 'inbox':
			// the most this process's heap may grow to
			// (emscripten_get_heap_max (); /proc/meminfo)
			proc.heapMax = typeof msg.heapMax === 'number' ? msg.heapMax : 0;
			// the microseconds its threads ran (vibeos-cpu.c; /proc/PID/stat)
			proc.cpu = typeof msg.cpuPtr === 'number' && msg.cpuPtr % 8 === 0 && msg.cpuPtr > 0 ? new BigUint64Array(msg.memory.buffer, msg.cpuPtr, 1) : null;
			proc.cpuLive=this.kernelCounters&&msg.livePtr?{memory:msg.memory,ptr:msg.livePtr,count:msg.liveCount}:null;
			proc.inbox = {
				memory: msg.memory,
				cap: msg.cap,
				header: new Int32Array(msg.memory.buffer, msg.ptr, ringHeader / 4),
				data: new Uint8Array(msg.memory.buffer, msg.ptr + ringHeader, msg.cap)
			};
			this.flush(proc);
			break;
		case 'output':
			this.output(proc, msg.fd, msg.text);
			break;
		case 'k':
			this.kcall(proc, msg);
			break;
		case 'spawn': {
			const pid = this.spawn({
				path: msg.path, argv: msg.argv, envp: msg.envp, cwd: msg.cwd,
				ppid: proc.pid, detached: msg.detached, stdoutFd: msg.stdoutFd, stderrFd: msg.stderrFd,
				fds: msg.fds, sigign: msg.sigign
			});
			const child = this.procs.get(pid);
			this.reply(proc, msg.token, pid, pid > 0 && child ? int32s(child.pgid) : null);
			break;
		}
		case 'kill':
			this.reply(proc, msg.token, this.kill(msg.target, msg.signal));
			break;
		case 'proc-exit':
			this.reap(proc, msg.code, 0);
			break;
		case 'wasm-module': {
			// a process asks for its compiled module (proc-worker.js)
			const worker = proc.worker;
			this.compiled(msg.url).then(
				(module)=>{
					if(worker && proc.worker === worker && !proc.exited)worker.postMessage({ type: 'wasm-module', url: msg.url, module });
				},
				(err)=>{
					this.log(`kernel: FAIL compile ${msg.url}: ${err && err.message ? err.message : err}`);
					if(worker && proc.worker === worker && !proc.exited)worker.postMessage({ type: 'wasm-module', url: msg.url, error: String(err && err.message ? err.message : err) });
				}
			);
			break;
		}
		case 'pthread-worker': {
			// pthread-port.js: a pthread Worker of this process, made here
			const worker = proc.worker;
			if(worker == null || proc.exited || this.pthreadUrl == null) {
				msg.port.close();
				break;
			}
			const thread = this.workerFactory(this.pthreadUrl, { name: 'em-pthread' });
			thread.onerror = (e)=>{
				// the process's own handler reports it, as for a Worker it made
				e.preventDefault();
				if(proc.worker === worker && !proc.exited)worker.postMessage({ type: 'pthread-error', id: msg.id, message: e.message, filename: e.filename, lineno: e.lineno });
			};
			thread.postMessage({ port: msg.port, url: msg.url, module: msg.module }, [msg.port]);
			if(proc.threads == null)proc.threads = new Map();
			proc.threads.set(msg.id, thread);
			break;
		}
		case 'pthread-active':
			if(!proc.livePthreads)proc.livePthreads=new Set();
			if(msg.active)proc.livePthreads.add(msg.id);else proc.livePthreads.delete(msg.id);
			break;
		case 'pthread-terminate': {
			proc.livePthreads?.delete(msg.id);
			const thread = proc.threads?.get(msg.id);
			if(thread) {
				thread.terminate();
				proc.threads.delete(msg.id);
			}
			break;
		}
		case 'ice-listen':
			if(this.iceListeners.has(msg.path)) {
				this.log(`kernel: FAIL ICE listener ${msg.path} exists`);
				break;
			}
			this.iceListeners.set(msg.path, { pid: proc.pid, fd: msg.fd });
			this.event('ice-listen', { pid: proc.pid, path: msg.path });
			break;
		case 'ice-unlisten':
			if(this.iceListeners.get(msg.path)?.pid === proc.pid)this.iceListeners.delete(msg.path);
			break;
		case 'ice-connect':
			this.iceConnect(proc, msg);
			break;
		case 'ice-accepted': {
			const conn = this.iceConns.get(msg.id);
			if(conn == null || conn.b.native || conn.b.pid !== proc.pid)break;
			conn.b.fd = msg.fd;
			conn.toB.forEach((bytes)=>this.frame(this.procs.get(conn.b.pid), FRAME_DATA, conn.b.fd, 0, bytes));
			conn.toB = [];
			if(conn.a.closed)this.frame(this.procs.get(conn.b.pid), FRAME_CLOSE, conn.b.fd, 0);
			break;
		}
		case 'ice-send':
			this.iceSend(proc, msg.id, new Uint8Array(msg.bytes));
			break;
		case 'ice-close':
			this.iceClose(proc.pid, msg.id);
			break;
		case 'dbus-connect':
			this.dbusConnect(proc, msg);
			break;
		case 'dbus-output': {
			const port = proc.dbusFds.get(msg.id)?.port ?? proc.dbus.get(msg.id);
			// the bus side takes raw stream bytes as ArrayBuffers
			if(port)port.postMessage(msg.bytes.buffer, [msg.bytes.buffer]);
			break;
		}
		case 'dbus-output-with-fds':
			void this.dbusOutputWithFds(proc,msg);
			break;
		case 'dbus-eof': {
			if(proc.dbusFds.has(msg.id)){this.closeSystemDbus(proc,msg.id);break;}
			const port = proc.dbus.get(msg.id);
			if(port)port.postMessage('eof');
			break;
		}
		case 'native-shell-subscribe': {
			const api = this.shellApi();
			if(proc.nativeShellUnsubscribe)proc.nativeShellUnsubscribe();
			const notify = ()=>{
				if(!proc.exited && proc.worker)proc.worker.postMessage({
					type: 'native-shell-state',
					windows: api ? api.windows() : []
				});
			};
			proc.nativeShellUnsubscribe = api ? api.subscribe(notify) : null;
			if(!api)notify();
			break;
		}
		case 'native-shell-unsubscribe':
			if(proc.nativeShellUnsubscribe)proc.nativeShellUnsubscribe();
			proc.nativeShellUnsubscribe = null;
			break;
		case 'native-shell-action': {
			const api = this.shellApi();
			if(!api)break;
			if(msg.action === 1)api.activate(msg.id);
			else if(msg.action === 2)api.close(msg.id);
			else if(msg.action === 3 || msg.action === 4)api.setMinimized(msg.id, msg.action === 3);
			else if(msg.action === 5 || msg.action === 6)api.setMaximized(msg.id, msg.action === 5);
			break;
		}
		default:
			this.log(`kernel: unknown message ${msg.type} from ${proc.name}[${proc.pid}]`);
			break;
		}
	}

	// Native session manager listener. Accepted streams use a transferable
	// port, so the shell Worker owns protocol parsing, not the kernel.
	listenNativeIce(path, accept) {
		if(this.iceListeners.has(path))throw new Error('ICE listener already exists: ' + path);
		const listener = { native: true, accept };
		this.iceListeners.set(path, listener);
		return ()=>{
			if(this.iceListeners.get(path) !== listener)return;
			this.iceListeners.delete(path);
			for(const conn of this.iceConns.values()) {
				if(conn.b.listener === listener)this.closeNativeIce(conn, true);
			}
		};
	}

	connectNativeIce(proc, msg, listener) {
		if(this.iceConns.has(msg.id)) {
			this.frame(proc, FRAME_CLOSE, msg.fd, 0);
			return;
		}
		const { port1, port2 } = new MessageChannel();
		const conn = {
			id: msg.id,
			a: { pid: proc.pid, fd: msg.fd, closed: false },
			b: { native: true, listener, port: port1, closed: false }
		};
		this.iceConns.set(msg.id, conn);
		port1.onmessage = ({ data })=>{
			if(this.iceConns.get(conn.id) !== conn)return;
			if(data?.type === 'data' && data.bytes instanceof Uint8Array)
				this.frame(proc, FRAME_DATA, msg.fd, 0, data.bytes);
			else if(data?.type === 'close')this.closeNativeIce(conn, true);
		};
		port1.onmessageerror = ()=>this.closeNativeIce(conn, true);
		try {
			listener.accept({ id: msg.id, pid: proc.pid, hostname: this.uname.nodename, port: port2 });
		} catch(err) {
			port2.close();
			this.closeNativeIce(conn, true);
			this.log('kernel: native ICE accept failed: ' + err);
		}
	}

	closeNativeIce(conn, notifyClient) {
		if(this.iceConns.get(conn.id) !== conn)return;
		this.iceConns.delete(conn.id);
		if(notifyClient)this.frame(this.procs.get(conn.a.pid), FRAME_CLOSE, conn.a.fd, 0);
		conn.b.port.postMessage({ type: 'close' });
		conn.b.port.close();
	}

	iceConnect(proc, msg) {
		const listener = this.iceListeners.get(msg.path);
		if(listener?.native) {
			this.connectNativeIce(proc, msg, listener);
			return;
		}
		if(listener == null || !this.procs.has(listener.pid) || this.procs.get(listener.pid).exited) {
			// connection refused: the client reads end of stream
			this.event('ice-refused', { pid: proc.pid, path: msg.path });
			this.frame(proc, FRAME_CLOSE, msg.fd, 0);
			return;
		}
		const conn = {
			id: msg.id,
			a: { pid: proc.pid, fd: msg.fd, closed: false },
			b: { pid: listener.pid, fd: null, closed: false },
			toB: []
		};
		this.iceConns.set(msg.id, conn);
		this.event('ice-connect', { id: msg.id, client: proc.pid, server: listener.pid, path: msg.path });
		const id = new Uint8Array(new Int32Array([msg.id]).buffer);
		this.frame(this.procs.get(listener.pid), FRAME_DATA, listener.fd, 0, id);
	}

	iceSend(proc, id, bytes) {
		const conn = this.iceConns.get(id);
		if(conn == null)return;
		if(conn.b.native) {
			if(proc.pid === conn.a.pid)conn.b.port.postMessage({ type: 'data', bytes });
			return;
		}
		if(proc.pid === conn.a.pid) {
			if(conn.b.fd == null)conn.toB.push(bytes);
			else this.frame(this.procs.get(conn.b.pid), FRAME_DATA, conn.b.fd, 0, bytes);
		} else {
			this.frame(this.procs.get(conn.a.pid), FRAME_DATA, conn.a.fd, 0, bytes);
		}
	}

	iceClose(pid, id) {
		const conn = this.iceConns.get(id);
		if(conn == null)return;
		if(conn.b.native) {
			if(pid === conn.a.pid)this.closeNativeIce(conn, false);
			return;
		}
		const [self, other] = pid === conn.a.pid ? [conn.a, conn.b] : [conn.b, conn.a];
		if(self.closed)return;
		self.closed = true;
		if(other.fd != null && !other.closed)this.frame(this.procs.get(other.pid), FRAME_CLOSE, other.fd, 0);
		if(conn.a.closed && conn.b.closed)this.iceConns.delete(id);
	}

	// A bus in its own Worker (dbusRouter.connectDirect, startBusWorker () in
	// dbus-wasm-host.mjs) gets a port that goes straight to the process
	// worker, so the connection's bytes never pass through this page. A bus
	// on this page keeps the relay: the worker posts dbus-output, and the
	// bytes for the process come back through its inbox.
	connectSystemDbus(proc,msg) {
		const worker=proc.worker,broker=this.dbusFdBroker;
		if(!worker||proc.exited||!Number.isSafeInteger(msg.id)||proc.dbusFds.has(msg.id)||proc.dbus.has(msg.id))return;
		const entry={worker,fd:msg.fd,port:null,key:null};
		proc.dbusFds.set(msg.id,entry);
		const live=()=>!proc.exited&&proc.worker===worker&&proc.dbusFds.get(msg.id)===entry;
		void broker.open(proc.pid).then(({port,key})=>{
			if(!live()){
				port.postMessage('eof');port.close();
				return broker.close(proc.pid,key);
			}
			entry.port=port;entry.key=key;
			port.onmessage=({data})=>{
				if(!live())return;
				if(data==='eof'){
					this.frame(proc,FRAME_CLOSE,msg.fd,0);
					this.closeSystemDbus(proc,msg.id,false);
				}else if(data instanceof ArrayBuffer)this.frame(proc,FRAME_DATA,msg.fd,0,new Uint8Array(data));
				else {this.frame(proc,FRAME_CLOSE,msg.fd,0);this.closeSystemDbus(proc,msg.id);}
			};
			worker.postMessage({type:'dbus-relay',id:msg.id});
		}).catch(error=>{
			if(!live())return;
			this.log('kernel: FAIL system D-Bus connection: '+error.message);
			this.closeSystemDbus(proc,msg.id);
			worker.postMessage({type:'dbus-relay',id:msg.id});
			this.frame(proc,FRAME_CLOSE,msg.fd,0);
		});
	}

	closeSystemDbus(proc,id,sendEof=true) {
		const entry=proc.dbusFds.get(id);
		if(!entry)return;
		proc.dbusFds.delete(id);
		if(entry.port){
			try{if(sendEof)entry.port.postMessage('eof');}catch{/* port already closed */}finally{entry.port.close();}
		}
		if(entry.key!==null)Promise.resolve(this.dbusFdBroker.close(proc.pid,entry.key)).catch(error=>this.log('kernel: FAIL D-Bus grant close: '+error.message));
	}
	closeSystemDbusAll(proc){for(const id of proc.dbusFds.keys())this.closeSystemDbus(proc,id);}

	async dbusOutputWithFds(proc,msg) {
		if(!(msg.ack instanceof SharedArrayBuffer)||msg.ack.byteLength!==4)return;
		const state=new Int32Array(msg.ack);
		if(Atomics.load(state,0)!==FD_PENDING)return;
		const entry=proc.dbusFds.get(msg.id),broker=this.dbusFdBroker;
		const live=()=>!!entry?.port&&entry.key!==null&&!proc.exited&&proc.worker===entry.worker&&proc.dbusFds.get(msg.id)===entry;
		if(!broker||!live()||!(msg.bytes instanceof Uint8Array)||!msg.bytes.length||msg.bytes.length>128*1024*1024||
			!Array.isArray(msg.handles)||!msg.handles.length||msg.handles.length>16||msg.handles.some(h=>!Number.isSafeInteger(h)||h<=0)){
			failFdAck(state);return;
		}
		let grants;
		try{
			grants=await broker.mint(proc.pid,entry.key,msg.handles);
			if(!Array.isArray(grants)||grants.length!==msg.handles.length||new Set(grants).size!==grants.length||grants.some(token=>typeof token!=='string'||!token))throw Error('Invalid retained FD grants');
			if(!live()||Atomics.compareExchange(state,0,FD_PENDING,FD_COMMITTING)!==FD_PENDING){
				await broker.discard(proc.pid,entry.key,grants);
				failFdAck(state);return;
			}
			// The frame and ordinary bytes share the same port. The process
			// cannot close its GUnixFDList or issue the next write before ACK.
			const bytes=msg.bytes.byteOffset===0&&msg.bytes.byteLength===msg.bytes.buffer.byteLength?msg.bytes:msg.bytes.slice();
			entry.port.postMessage({bytes:bytes.buffer,grants},[bytes.buffer]);
			fdAck(state,FD_SENT);
		}catch(error){
			if(Atomics.load(state,0)===FD_COMMITTING)fdAck(state,FD_FAILED);
			else failFdAck(state);
			if(grants)try{await broker.discard(proc.pid,entry.key,grants);}catch{/* connection already closed */}
			this.log('kernel: D-Bus FD export rejected: '+error.message);
		}
	}

	dbusConnect(proc, msg) {
		if(msg.bus==='system'&&this.dbusFdBroker){this.connectSystemDbus(proc,msg);return;}
		if(this.dbusRouter?.openAsync) {
			const worker = proc.worker;
			this.dbusRouter.openAsync(msg.bus).then((direct)=>{
				if(proc.exited || proc.worker !== worker) {
					direct?.port.postMessage('eof');
					direct?.port.close();
					if(direct?.key != null)this.dbusRouter.disconnect(direct.key);
					return;
				}
				if(direct == null) {
					worker?.postMessage({ type: 'dbus-relay', id: msg.id });
					this.frame(proc, FRAME_CLOSE, msg.fd, 0);
					return;
				}
				if(direct.relay) {
					proc.dbus.set(msg.id,direct.port);
					direct.port.onmessage = ({data})=>{
						if(data === 'eof')this.frame(proc,FRAME_CLOSE,msg.fd,0);
						else this.frame(proc,FRAME_DATA,msg.fd,0,new Uint8Array(data));
					};
					worker.postMessage({type:'dbus-relay',id:msg.id});
					return;
				}
				if(direct.key != null)proc.dbusDirect.add(direct.key);
				worker.postMessage({ type: 'dbus-port', id: msg.id, port: direct.port }, [direct.port]);
			}, (error)=>{
				if(proc.exited || proc.worker !== worker)return;
				this.log('kernel: FAIL D-Bus connection: ' + error.message);
				worker?.postMessage({ type: 'dbus-relay', id: msg.id });
				this.frame(proc, FRAME_CLOSE, msg.fd, 0);
			});
			return;
		}
		const direct = this.dbusRouter && this.dbusRouter.connectDirect && proc.worker ? this.dbusRouter.connectDirect(msg.bus) : null;
		if(direct != null) {
			proc.dbusDirect.add(direct.key);
			proc.worker.postMessage({ type: 'dbus-port', id: msg.id, port: direct.port }, [direct.port]);
			return;
		}
		if(proc.worker)proc.worker.postMessage({ type: 'dbus-relay', id: msg.id });
		const port = this.dbusRouter ? this.dbusRouter.connect(msg.bus) : null;
		if(port == null) {
			this.log(`kernel: no D-Bus bus ${msg.bus} for ${proc.name}`);
			this.frame(proc, FRAME_CLOSE, msg.fd, 0);
			return;
		}
		proc.dbus.set(msg.id, port);
		port.onmessage = (event)=>{
			if(event.data === 'eof') {
				this.frame(proc, FRAME_CLOSE, msg.fd, 0);
				return;
			}
			this.frame(proc, FRAME_DATA, msg.fd, 0, new Uint8Array(event.data));
		};
	}

	// the pthread Workers the kernel made for PROC ('pthread-worker') end
	// with its worker, as Workers the process made itself would
	endThreads(proc) {
		if(proc.threads == null)return;
		proc.threads.forEach((thread)=>thread.terminate());
		proc.threads = null;
		proc.livePthreads?.clear();
	}

	// SIGNAL: the low 7 bits are the signal, 0x80 a core dump
	reap(proc, code, signal) {
		if(proc.exited)return;
		// Emscripten ends a process killed by a signal's default action with
		// exit code 128 + signal; report that as the signal, as a kernel would
		if(!proc.cli && signal === 0 && proc.signaled && code === 128 + proc.signaled)signal = proc.signaled;
		this.closeCli(proc,signal);
		if(proc.pageLines){for(const fd of proc.pageLines.keys())this.pageProcessOutput(proc,fd,new Uint8Array(),true);proc.pageLines.clear();}
		if(this.activePick?.proc===proc)this.activePick.abort.abort();
		proc.pickRequests?.forEach(abort=>abort.abort());
		proc.pickRequests?.clear();
		const liveFinal=this.procfs.guestCpu?.retire(proc);
		proc.finalUserMicros=proc.host ? proc.hostFinal?.userMicros : this.kernelCounters ? liveFinal : proc.cpu ? this.procfs.cpuOf(proc) : undefined;
		if(proc.host){
			proc.systemMicros+=(proc.hostFinal?.systemMicros??0);
			proc.childUserMicros+=(proc.hostFinal?.childUserMicros??0);
			proc.childSystemMicros+=(proc.hostFinal?.childSystemMicros??0);
			proc.childUserUnknown ||= !!proc.hostFinal?.childUserUnknown;
		}
		proc.exited = true;
		proc.stoppedCalls.length=0;proc.stoppedReplies.length=0;
		proc.status = signal ? signal & 0xff : (code & 0xff) << 8;
		this.event('exit', { pid: proc.pid, name: proc.name, code, signal });
		if(proc.pageManaged) {
			try { proc.pageCallbacks?.onExit?.(code,signal); } catch(error) { this.log('kernel: FAIL page process exit '+error.message); }
		}
		this.log(`kernel: ${proc.name}[${proc.pid}] ${signal ? `killed by signal ${signal & 0x7f}` : `exited with status ${code}`}`);
		if(proc.retry)clearTimeout(proc.retry);
		if(proc.nativeShellUnsubscribe) {
			proc.nativeShellUnsubscribe();
			proc.nativeShellUnsubscribe = null;
		}
		if(proc.worker)proc.worker.terminate();
		this.endThreads(proc);
		if(proc.host) {
			// requests still waiting end; the host ends its process
			const waiting = [...proc.hostReplies.values()];
			proc.hostReplies.clear();
			waiting.forEach((cb)=>cb(-E.EIO, null));
			if(this.host) {
				try {
					this.host.reaped(proc);
				} catch (err) {
					this.log(`kernel: FAIL host reap of ${proc.name}[${proc.pid}]: ${err && err.stack ? err.stack : err}`);
				}
			}
		}

		// its endpoints, open files and pending requests
		this.closeSystemDbusAll(proc);
		[...proc.holds].forEach((id)=>this.release(proc, id));
		this.fs.releaseAll(proc.pid);
		this.procfs.releaseAll(proc.pid);
		this.endpoints.forEach((ep)=>{
			ep.readers = ep.readers.filter((r)=>r.proc !== proc);
			ep.writers = ep.writers.filter((w)=>w.proc !== proc);
		});
		// the controlling process of a terminal is gone: hangup
		if(proc.pid === proc.sid)this.ptys.forEach((pty)=>{
			if(pty.session === proc.sid) {
				if(pty.fg && pty.fg !== proc.pid)this.killpg(pty.fg, SIG.HUP);
				pty.session = 0;
				pty.fg = 0;
			}
		});
		// children of an exited process belong to the page
		this.procs.forEach((p)=>{
			if(p.ppid === proc.pid && !p.exited)p.ppid = 0;
		});

		const parent = this.procs.get(proc.ppid);
		[proc.stdoutFd, proc.stderrFd].forEach((fd)=>{
			if(fd >= 0 && parent)this.frame(parent, FRAME_CLOSE, fd, 0);
		});
		if(parent && !proc.detached && !parent.exited) {
			this.frame(parent, FRAME_CHILD, proc.pid, proc.status);
			this.deliverTo(parent, SIG.CHLD);
		}

		this.iceListeners.forEach((l, path)=>{
			if(l.pid === proc.pid)this.iceListeners.delete(path);
		});
		[...this.iceConns.values()].forEach((conn)=>{
			if(conn.a.pid === proc.pid || conn.b.pid === proc.pid)this.iceClose(proc.pid, conn.id);
		});
		proc.dbus.forEach((port)=>{
			port.postMessage('eof');
			port.close();
		});
		proc.dbus.clear();
		// a direct port died with the worker: the bus ends the connection
		proc.dbusDirect.forEach((key)=>this.dbusRouter.disconnect(key));
		proc.dbusDirect.clear();
		if(this.display && proc.display) {
			proc.display = false;
			this.display.onExit(proc);
		}
		(this.exitWaiters.get(proc.pid) || []).forEach((resolve)=>resolve(proc.status));
		this.exitWaiters.delete(proc.pid);
	}
}

// The only output in flight is one pull, acknowledged by awaiting onData.
// pause can retain at most that one chunk; the kernel queue stays bounded.
export async function foregroundPty(kernel,spec,options,handlers) {
	const {pid,input,output}=await kernel.openForeground(spec,options,false);
	let closed=false,enabled=true,resume=null,waitingWritable=false;
	const wait=()=>kernel.waitForExit(pid);
	const ioctl=async(req,bytes=null)=>{
		const r=await kernel.pageIoctl(input,req,0,bytes);
		if(r.value<0)throw Object.assign(Error('ioctl errno '+(-r.value)),{errno:-r.value});
		return r.bytes;
	};
	const checked=async value=>{
		const n=await value;
		if(n<0)throw Object.assign(Error('tty errno '+(-n)),{errno:-n});
		return n;
	};
	const tcgetattr=async()=>decodeTermios(await ioctl(IOC.TCGETS));
	const close=async()=>{
		if(closed)return;
		closed=true;resume?.();await kernel.pageClose(input);
	};
	const job={
		pid,wait,close,tcgetattr,
		async tcsetattr(t,when='now') {
			await ioctl(when==='flush'?IOC.TCSETSF:when==='drain'?IOC.TCSETSW:IOC.TCSETS,encodeTermios(t));
		},
		async getWinsize() {
			const b=await ioctl(IOC.TIOCGWINSZ),v=new DataView(b.buffer,b.byteOffset,b.byteLength);
			return {rows:v.getUint16(0,true),columns:v.getUint16(2,true),pixelWidth:v.getUint16(4,true),pixelHeight:v.getUint16(6,true)};
		},
		async resize(rows,columns,pixelWidth,pixelHeight) {
			const dims=[rows,columns,pixelWidth,pixelHeight];
			if(dims.some(n=>!Number.isInteger(n)||n<0||n>65535))throw Error('invalid tty dimensions');
			await ioctl(IOC.TIOCSWINSZ,new Uint8Array(Uint16Array.from(dims).buffer));
		},
		async getEraseChar(){return (await tcgetattr()).cc[2];},
		async setReadEnabled(value){enabled=!!value;if(enabled)resume?.();},
		async signal(sig){await checked(kernel.killAcknowledged?kernel.killAcknowledged(-pid,sig):kernel.kill(-pid,sig));},
		async write(bytes) {
			const n=await kernel.pageWrite(input,bytes);
			if((n===-E.EAGAIN||n>=0&&n<bytes.length)&&!waitingWritable){
				waitingWritable=true;
				void Promise.resolve(kernel.pageWaitWritable(input)).then(ready=>{waitingWritable=false;if(ready&&!closed)handlers.onWritable?.();});
			}
			return checked(n);
		}
	};
	void wait().then(status=>handlers.onExit?.(status));
	void (async()=>{
		try {
			for(;;) {
				if(!enabled&&!closed)await new Promise(resolve=>{resume=resolve;});
				if(closed)break;
				const bytes=await kernel.pageRead(output);
				if(bytes===null)break;
				if(!enabled&&!closed)await new Promise(resolve=>{resume=resolve;});
				if(closed)break;
				await handlers.onData?.(bytes);
			}
		} finally {await close();handlers.onEnd?.();}
	})().catch(error=>kernel.log?.('kernel: foreground output '+error.message));
	return job;
}

export async function mergedPipe(kernel,spec,signal,split=false) {
	if(signal?.aborted)throw new DOMException('Aborted','AbortError');
	const {pid,input,output,stderr}=await kernel.openForeground(spec,{},split?'split':true);
	const checked=async result=>{const n=await result;if(n<0)throw Object.assign(Error('pipe errno '+(-n)),{errno:-n});return n;};
	const sendSignal=sig=>checked(kernel.killAcknowledged?kernel.killAcknowledged(-pid,sig):kernel.kill(-pid,sig));
	const closeInput=()=>kernel.pageClose(input),closeOutput=()=>kernel.pageClose(output);
	const close=async()=>{await closeInput();await closeOutput();if(stderr!==undefined)await kernel.pageClose(stderr);};
	const abort=()=>{void sendSignal(9).catch(()=>undefined).finally(close);};
	signal?.addEventListener('abort',abort,{once:true});
	if(signal?.aborted)abort();
	const wait=()=>kernel.waitForExit(pid);
	void wait().finally(()=>signal?.removeEventListener('abort',abort));
	return {pid,waitWritable:()=>Promise.resolve(kernel.pageWaitWritable(input)),read:max=>kernel.pageRead(output,max),...(split?{readError:max=>kernel.pageRead(stderr,max)}:{}),write:bytes=>checked(kernel.pageWrite(input,bytes)),closeInput,closeOutput,close,wait,signal:sendSignal};
}
