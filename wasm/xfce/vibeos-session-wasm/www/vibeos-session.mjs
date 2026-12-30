// vibeOS session runtime (wasm/xfce/vibeos-session-wasm,
// docs/VIBEOS_SESSION.md): one native XFCE session in one page.
//
//  page     broadwayd.wasm and broadway.js (broadway-split.js: the one
//           Broadway display, the size of the page), gdbus-wasm-bus (GLib's
//           GDBusDaemon at wasm:bus=session) and the process kernel
//           (proc-kernel.mjs with kernel-tty.mjs: processes, sessions,
//           process groups, ptys, pipes, signals, and the shared file
//           system of /home/user and /tmp)
//  workers  one Web Worker and one module instance per process
//           (proc-worker.js), every one with the same read-only root file
//           system (rootfs.data, shared, copied on write) and the kernel's
//           /home/user and /tmp. xfconfd and xfce4-notifyd are the first
//           processes; everything else starts from window.vibeosSession, from
//           ?apps=, or from another process (g_spawn (), vfork () and
//           execve ()).
//
// Inside vibeOS (a parent page with window.vibeosNativeHost,
// src/dom/nativeHost.ts, docs/UNIFIED_KERNEL.md) the page runs on the
// vibeOS kernel: the shared file system is the vibeOS kernel's own (its
// /home/user in the Origin Private File System and its /tmp), the user's
// shell is dsh, and every command of the vibeOS kernel is a host program
// here (its name in /bin points at the host descriptor), so a native
// program that starts sh, ls, node or xfce-open starts it in the vibeOS
// kernel; pids come from the vibeOS kernel's pid counter. Without that
// parent (the session's own smoke) the file system is kernel-fs.mjs with
// the home directory in IndexedDB and the shell is BusyBox sh.
//
// ?apps=a,b,c starts those programs once the session is up (a program name
// or a path, with arguments after ':' separated by ':', e.g.
// ?apps=thunar,mousepad:/home/user/notes.txt).
// ?wm=1: vibeOS is the window manager (docs/GTK_WINDOW_MANAGER.md): the
// page attaches to window.parent.vibeosGtkWm before any program starts,
// and every program gets VIBEOS_GTK_WM=1.
// ?fresh=1 deletes the stored home directory first.
// ?bus=wasm opts into the WASM bus; the JavaScript bus (GDBusDaemon) is the default.
// ?bus=page runs the WASM bus on this page instead of in its own Worker
// (the fallback when that Worker cannot start).
import { DBusWasmRouter, startBusWorker, startProcess } from './dbus-wasm-host.mjs';
import { ProcKernel, rootProgramResolver, mergeNativeAppTree, foregroundPty, mergedPipe } from './proc-kernel.mjs';
import { startKernelWorker } from './kernel-page.mjs';
import { KernelFs, rootImagePage } from './kernel-fs.mjs';
import { BrowserMemorySampler } from './kernel-browser-memory.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
const home = '/home/user';
const dbName = 'vibeos-session-home';
const wm = query.get('wm') === '1';
// the vibeOS kernel, when this page runs inside vibeOS
const nativeHost = (()=>{
	try {
		return window.parent !== window ? window.parent.vibeosNativeHost ?? null : null;
	} catch (err) {
		return null;
	}
})();
// the program of a host descriptor (session-wasm/vibeos-session-wasm stage 2)
const hostProgram = 'vibeos-host';
// the vibeOS window manager of the parent page (src/dom/gtkWm.ts)
const wmManager = (()=>{
	try {
		return window.parent !== window ? window.parent.vibeosGtkWm ?? null : null;
	} catch (err) {
		return null;
	}
})();
// Without ?wm=1 (an all-JS boot: src/dom/nativeSession.ts passes it only
// when a wasm GTK program is reachable at boot) broadwayd is deferred, and a
// wasm GTK program started later (a native-<id>=0 opt-out, a program with no
// JS port) still needs the window manager, or its window never maps: the
// page attaches it when broadwayd starts for that first client
// (broadway-split.js vibeosSplitBeforeClients) instead of at boot.
const lazyWm = !wm && nativeHost != null && wmManager != null;

// the environment of every process the page starts; a process passes its
// own on to the programs it starts
const sessionEnv = {
	HOME: home,
	USER: 'user',
	LOGNAME: 'user',
	SHELL: nativeHost ? '/bin/dsh' : '/bin/sh',
	PATH: '/usr/bin:/bin',
	LANG: 'C.UTF-8',
	TMPDIR: '/tmp',
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	XDG_CONFIG_HOME: `${home}/.config`,
	XDG_CACHE_HOME: `${home}/.cache`,
	XDG_DATA_HOME: `${home}/.local/share`,
	XDG_CONFIG_DIRS: '/etc/xdg',
	XDG_DATA_DIRS: '/usr/share',
	XDG_CURRENT_DESKTOP: 'XFCE',
	// fonts.conf includes conf.d relative to FONTCONFIG_PATH
	FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
	FONTCONFIG_PATH: '/etc/fonts',
	GTK_PATH: '/usr/lib/gtk-3.0',
	// the window manager hook: vibeos-gtk-frame.c leaves the frame of every
	// window to vibeOS (docs/GTK_WINDOW_MANAGER.md)
	...(wm || lazyWm ? { VIBEOS_GTK_WM: '1' } : {})
};
// xfce4-settings' GTK module (xfsettingsd-gtk-settings-sync) applies the
// xsettings channel to GtkSettings and follows its changes, the part of
// xfsettingsd a Broadway display needs: every GTK program that links
// libxfconf-0 has it linked in (build-vibeos-session-wasm.sh,
// gtk-settings-sync-loader.c), so a theme, icon theme or font chosen in
// Appearance applies to the running panel, desktop and applications. The
// programs it starts inherit it with the environment. gtk-client (the GTK
// demo) has no xfconf and so no module.
const settingsSyncModule = 'xfsettingsd-gtk-settings-sync';
const noSettingsSync = new Set(['gtk-client']);

// boot timing marks, read by tooling/probe-boot-timing.mjs
const mark = (name)=>{
	try { performance.mark('session:' + name); } catch {}
};
const lines = [];
const log = (text)=>{
	lines.push(text);
	if(lines.length > 20000)lines.splice(0, 5000);
	record(text);
};

// The boot programs' modules, compiled from the first moment of the page:
// ProcKernel compiles a module only when the first process of it asks
// (proc-kernel.mjs compiled ()), so xfconfd, the panel and xfdesktop each
// waited 140 ms (Chromium) to 340 ms (Firefox) for gtk-shell.wasm or
// xfconfd.wasm after the bus and the home directory were up. Compiling
// runs off the main thread and overlaps the root file system load.
//
// A wasm module is listed here only when its program is reached as wasm on
// this boot. xfconfd is unconditional (still the only xfconfd implementation).
// gtk-shell.wasm is skipped when every GTK wasm program is replaced by a JS
// port (defaultNativePorts in src/vgtk/platform/nativeDefaults.ts covers all
// 18 on train-6); xfconf-query.wasm is skipped when the xfconf-query JS port
// is on (default on train-6, used by the page's mirrorXfconf). The
// native-<id>=0 or native-all=0 escape hatch brings the wasm back.
const jsPortDefaults = new Set(['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'xfconfd', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'xfconf-query', 'notifyd-config', 'thunar', 'terminal', 'mousepad', 'fastfetch', 'busybox', 'screenshooter']);
const isJsPortOn = (id) => (query.get('native-' + id) ?? query.get('native-all') ?? (jsPortDefaults.has(id) ? '1' : null)) === '1';
const gtkWasmProgramIds = ['panel', 'xfdesktop', 'notifyd', 'taskmanager', 'appfinder', 'session', 'settings', 'xfwm4-settings', 'xfdesktop-settings', 'about', 'notifyd-config', 'thunar', 'terminal', 'mousepad'];
const needsGtkShell = gtkWasmProgramIds.some((id) => !isJsPortOn(id));
const earlyModuleFiles = [];
if (!isJsPortOn('xfconfd')) earlyModuleFiles.push('xfconfd.wasm');
if (needsGtkShell) earlyModuleFiles.push('gtk-shell.wasm');
if (!isJsPortOn('xfconf-query')) earlyModuleFiles.push('xfconf-query.wasm');
const earlyModules = new Map(earlyModuleFiles.map((file)=>{
	const url = new URL(file, location.href).href;
	const module = WebAssembly.compileStreaming(fetch(url));
	module.catch(()=>{});
	return [url, module];
}));

let programs = null;
let rootfs = null;
let rootResolver = null;
let files = null;
let kernel = null;
// the session bus's router: the bus Worker's, or a page router when the
// bus runs on this page (startBus ())
let router = null;
const exitCallbacks = new Set();
const services = {};
let nativePorts = null;
// Read by startBus's activation filter once the JS bus owner lands it.
// Both registries are validated before any native name is reserved.
let nativePortMetadata = [];

// The bytes of NAME (rootfs.data or rootfs-light.data). Inside vibeOS the
// page may have them already: it read the BusyBox launchers from them
// (src/dom/nativeApplications.ts) and leaves them as
// window.vibeosNativeRootfs, so Firefox does not download the file a second
// time. Otherwise NAME.gz (stage-native.mjs), since the CDN sends a .data
// file uncompressed (13.0 MB against 6.1 MB for rootfs.data), and NAME where
// the .gz or DecompressionStream is missing.
async function fetchRootfsData(name, shared = undefined) {
	const url = new URL(name, location.href).href;
	try {
		const share = shared !== undefined ? shared : (window.parent !== window ? window.parent.vibeosNativeRootfs : null);
		if(share && share.url === url && share.bytes){
			const bytesP = share.bytes;
			share.bytes = null;
			if(!share.index && window.parent !== window && window.parent.vibeosNativeRootfs === share){
				window.parent.vibeosNativeRootfs = null;
			}
			const bytes = await bytesP;
			return bytes.buffer.byteLength === bytes.byteLength ? bytes.buffer : bytes.slice().buffer;
		}
	} catch (err) {
		console.warn(`vibeOS session: the page's ${name} did not load, fetching it`, err);
	}
	if(typeof DecompressionStream === 'function'){
		try {
			const r = await fetch(name + '.gz');
			if(!r.ok)throw new Error(`HTTP ${r.status}`);
			const buffer = await r.arrayBuffer();
			const head = new Uint8Array(buffer, 0, Math.min(2, buffer.byteLength));
			// a server that decoded the .gz itself (Content-Encoding) sent the plain bytes
			if(head[0] !== 0x1f || head[1] !== 0x8b)return buffer;
			return await new Response(new Blob([buffer]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
		} catch (err) {
			console.warn(`vibeOS session: ${name}.gz did not load, fetching ${name}`, err);
		}
	}
	const r = await fetch(name);
	if(!r.ok)throw new Error(`${name}: HTTP ${r.status}`);
	return r.arrayBuffer();
}

async function fetchRootfsIndex(base, shared = undefined) {
	try {
		const share = shared !== undefined ? shared : (window.parent !== window ? window.parent.vibeosNativeRootfs : null);
		if(share && share.index){
			const indexP = share.index;
			share.index = null;
			if(!share.bytes && window.parent !== window && window.parent.vibeosNativeRootfs === share){
				window.parent.vibeosNativeRootfs = null;
			}
			const parsed = await indexP;
			if(parsed && Array.isArray(parsed.files)){
				return parsed;
			}
		}
	} catch (err) {
		console.warn(`vibeOS session: reused ${base}.json failed, fetching`, err);
	}
	const r = await fetch(base + '.json');
	if(!r.ok)throw new Error(`${base}.json: HTTP ${r.status}`);
	return r.json();
}

// the root file system: BASE.json (rootfs or rootfs-light) indexes
// BASE.data, which every process maps read-only (proc-worker.js)
async function loadRootfs(base = 'rootfs') {
	const zones=query.get('guest-local-time')==='1' ? await import('./guest-timezone.mjs') : null;
	const share = window.parent !== window ? window.parent.vibeosNativeRootfs : null;
	const [index, data, timezone] = await Promise.all([
		fetchRootfsIndex(base, share),
		fetchRootfsData(base + '.data', share),
		zones ? zones.loadGuestTimeZone() : null
	]);
	if(data.byteLength !== index.size)throw new Error(`${base}.data has ${data.byteLength} bytes, the index ${index.size}`);
	// mtab follows the caller's live procfs, including mounted images.
	index.files=index.files.filter(([path])=>path!=='/etc/mtab');
	index.links=index.links.filter(([path])=>path!=='/etc/mtab');
	index.links.push(['/etc/mtab','/proc/self/mounts']);
	if(timezone) {
		sessionEnv.TZ=timezone.name;
		return zones.packGuestTimeZone(index,data,timezone);
	}
	const buffer = new SharedArrayBuffer(data.byteLength);
	new Uint8Array(buffer).set(new Uint8Array(data));
	const byPath = new Map(index.files.map((f)=>[f[0], f]));
	return { buffer, index, byPath };
}

function rootfsBytes(path) {
	const f = rootfs.byPath.get(path);
	return f ? new Uint8Array(rootfs.buffer, f[2], f[3] - f[2]) : null;
}

// /etc/skel: what a new home directory starts with
function skel() {
	const prefix = '/etc/skel/';
	const dirs = rootfs.index.dirs.filter(([p])=>p.startsWith(prefix)).map(([p])=>p.slice(prefix.length));
	const out = {};
	rootfs.index.files.forEach(([p])=>{
		if(p.startsWith(prefix))out[p.slice(prefix.length)] = rootfsBytes(p).slice();
	});
	return { dirs, files: out };
}

// the program a path starts: the NAME of its "#!vibeos-wasm NAME"
// descriptor in the root file system
function resolveProgram(path) {
	return rootResolver?.(path)?.program ?? null;
}

// ARGV[0] as execvp () would find it: a path, or a name in PATH.
function findProgram(argv0, env, cwd=home) {
	const absolute=path=>path.startsWith('/')?path:cwd+'/'+path;
	const candidates = argv0.includes('/') ? [absolute(argv0)] : (env.PATH ?? sessionEnv.PATH).split(':').map(d=>absolute(d||'.')+'/'+argv0);
	for(const path of candidates) {
		const found=rootResolver?.(path);
		if(found && programs[found.program])return {path,name:found.program,prefix:found.prefix};
	}
	return null;
}

// inside vibeOS: the commands of the vibeOS kernel (NAMES) become host
// programs of this kernel. A name the root file system has as a program of
// its own (thunar, mousepad, xfconf-query, ...) stays that program; a
// BusyBox applet of the same name (sh, ls, cat, ...) gives way to the vibeOS
// kernel's command, so both kernels have one command of each name. The
// descriptors all point at the one host descriptor in rootfs.data.
function publishHostCommands(rootfs, names) {
	const blob = rootfs.byPath.get('/usr/lib/vibeos/host-command');
	if(blob == null)throw new Error('the root file system has no /usr/lib/vibeos/host-command (rebuild stage 2)');
	const resolver = rootProgramResolver(rootfs);
	const resolveProgram = (path)=>resolver(path)?.program ?? null;
	let added = 0;
	let replaced = 0;
	names.forEach((name)=>{
		if(!/^[A-Za-z0-9._+-]+$/.test(name))return;
		const paths = [`/usr/bin/${name}`, `/bin/${name}`];
		const own = paths.map((p)=>resolveProgram(p)).find((p)=>p != null && p !== 'busybox' && p !== hostProgram);
		if(own)return;
		paths.forEach((path)=>{
			const entry = rootfs.byPath.get(path);
			if(entry && resolveProgram(path) === hostProgram)return;
			// Registered host commands are discoverable through both PATH directories.
			// Replacing a BusyBox symlink must remove its link entry too.
			const link=rootfs.index.links.findIndex(([p])=>p===path);
			if(link>=0)rootfs.index.links.splice(link,1);
			const next = [path, 0o100755, blob[2], blob[3]];
			if(entry) {
				rootfs.index.files[rootfs.index.files.indexOf(entry)] = next;
				replaced++;
			} else {
				rootfs.index.files.push(next);
				added++;
			}
			rootfs.byPath.set(path, next);
		});
	});
	log(`vibeos-session: ${names.length} commands of the vibeOS kernel are host programs (${added} new in /bin, ${replaced} BusyBox applets replaced)`);
}

function envList(env) {
	return Object.entries(env).filter(([, v])=>v != null).map(([k, v])=>`${k}=${v}`);
}

// GTK processes: their worker comes from broadway-split.js, which carries
// their Broadway streams to broadwayd and passes every other message to
// the kernel
const display = {
	createWorker(proc, init, onMessage) {
		const client = window.vibeosSpawn(`${proc.name}[${proc.pid}]`, [], {
			worker: 'proc-worker.js',
			init,
			onMessage
		});
		proc.displayClient = client;
		return client.worker;
	},
	onExit(proc) {
		// closes the process's streams, so broadwayd destroys its windows,
		// and ends the worker
		const client = proc.displayClient;
		if(client && client.worker.onmessage)client.worker.onmessage({ data: { type: 'exit' } });
		proc.displayClient = null;
	}
};

// window.vibeosSession.spawn (): ARGV with { cwd, env (added to the
// session's), onOutput (fd, line) }. Returns { pid }.
// pid: the pid the process gets (a pid of the vibeOS kernel's own process
// for this program, so both kernels name it alike); ppid: the parent it
// reports (a process of the vibeOS kernel). Neither changes who gets its
// exit: the page does.
// tty: { rows, cols, onData (bytes) }: the process gets a terminal of that
// size for stdin, stdout and stderr, whose output goes to onData as it is
// written (a command of a shell on a native terminal, src/dom/nativeHost.ts)
// pipe (fd, bytes): stdout and stderr are pipes whose bytes go to pipe as
// they are written, so isatty (1) is 0 (a dsh command in a pipeline, a
// redirect or $(...))
function spawn(argv, { cwd = home, env = {}, onOutput = null, pid: fixedPid = 0, ppid: hostPpid = 0, nativeOnly = false, tty = null, pipe = null, desktopId = undefined } = {}) {
	if(kernel == null)throw new Error('the session is not running yet');
	if(!Array.isArray(argv) || argv.length === 0)throw new Error('spawn: argv must be a non-empty array');
	const all = { ...sessionEnv, ...env };
	const found = findProgram(String(argv[0]), all, cwd);
	if(found == null || (nativeOnly && found.name === hostProgram))throw new Error(`spawn: no program ${argv[0]}`);
	if(programs[found.name]?.display && !noSettingsSync.has(found.name) && all.GTK_MODULES == null)all.GTK_MODULES = settingsSyncModule;
	// The Worker creates and owns all tty and pipe endpoints. The page
	// reserves the PID immediately, as the public spawn API requires.
	if(kernel.spawnPage) {
		const pid = kernel.spawnPage({
			path: found.path, program: found.name, argv: found.prefix ? [...found.prefix,...argv.slice(1).map(String)] : argv.map(String), envp: envList(all), cwd, fixedPid, hostPpid, desktopId
		}, {tty,pipe,onOutput});
		if(pid < 0)throw new Error(`spawn ${argv[0]}: errno ${-pid}`);
		return {pid};
	}
	const terminal = tty ? openTerminal(tty) : null;
	const pipes = !terminal && pipe ? [1, 2].map((fd)=>openOutput(fd, pipe)) : [];
	const fds = terminal ? [0, 1, 2].map((fd)=>({ fd, id: terminal.slave, flags: O_RDWR })) : pipes.map((p, i)=>({ fd: i + 1, id: p.w, flags: O_WRONLY }));
	const pid = kernel.spawn({ path: found.path, program: found.name, argv: found.prefix ? [...found.prefix,...argv.slice(1).map(String)] : argv.map(String), envp: envList(all), cwd, onOutput, fixedPid, hostPpid, desktopId, fds });
	// the process holds the terminal (or the pipes' write ends) now; the
	// page keeps only the master (the read ends)
	if(terminal)kernel.pageClose(terminal.slave);
	pipes.forEach((p)=>kernel.pageClose(p.w));
	if(pid < 0) {
		if(terminal)kernel.pageClose(terminal.master);
		pipes.forEach((p)=>kernel.pageClose(p.r));
		throw new Error(`spawn ${argv[0]}: errno ${-pid}`);
	}
	return { pid };
}

// Capture uses kernel-owned pipes and waits for both EOFs, not just the
// child's exit notification. No tty echo or newline transformation.
async function spawnCapture(argv,{cwd=home,env={},signal}={}) {
	if(!kernel || !Array.isArray(argv) || !argv.length)throw Error('spawnCapture: invalid argv or session');
	const all={...sessionEnv,...env};
	const found=findProgram(String(argv[0]),all,cwd);
	if(!found)throw Object.assign(Error('spawnCapture: no program '+argv[0]),{code:'ENOENT',errno:44});
	if(programs[found.name]?.display && !noSettingsSync.has(found.name) && all.GTK_MODULES==null)all.GTK_MODULES=settingsSyncModule;
	return kernel.spawnCapture({path:found.path,program:found.name,argv:found.prefix?[...found.prefix,...argv.slice(1).map(String)]:argv.map(String),envp:envList(all),cwd},signal);
}

function foregroundSpec(argv,{executable,cwd=home,env={},callerPid=0,fixedPid=0}={}) {
	if(!kernel || !Array.isArray(argv)||!argv.length)throw Error('invalid argv or session');
	const all={...sessionEnv,...env};
	const found=executable&&programs[executable]?{path:executable===hostProgram?String(argv[0]):'/usr/bin/'+executable,name:executable}:findProgram(String(executable??argv[0]),all,cwd);
	if(!found)throw Object.assign(Error('no program '+(executable??argv[0])),{errno:44,code:'ENOENT'});
	return {path:found.path,program:found.name,argv:found.prefix?[...found.prefix,...argv.slice(1).map(String)]:argv.map(String),envp:envList(all),cwd,callerPid,fixedPid};
}
const pty={spawn:(argv,options,handlers)=>foregroundPty(kernel,foregroundSpec(argv,options),options,handlers)};
const spawnMerged=(argv,options={})=>mergedPipe(kernel,foregroundSpec(argv,options),options.signal);
async function spawnStream(argv,options={}) {
	const spec=foregroundSpec(argv,options);
	if(programs[spec.program]?.host)throw Object.assign(Error('native program required'),{code:'ENOEXEC',errno:45});
	let release;
	if(options.leasedDevice){
		if(!nativeHost?.bindBlockLease)throw Object.assign(Error('block lease provider unavailable'),{code:'ENOSYS',errno:52});
		spec.fixedPid ||= kernel.newPid();
		release=await nativeHost.bindBlockLease(spec.fixedPid,options.leasedDevice);
	}
	try {
		const child=await mergedPipe(kernel,spec,options.signal,true);
		if(release){
			const wait=child.wait;
			const ended=wait().then(async status=>{await release();return status;});
			child.wait=()=>ended;
		}
		return child;
	}catch(error){await release?.();throw error;}
}


const O_WRONLY = 1, O_RDWR = 2, O_NOCTTY = 0o400, OPOST = 0o1;

// a pipe for spawn ()'s pipe option: { r, w } endpoint ids
function openOutput(fd, onData) {
	const ids = kernel.openPipe({
		onData: (bytes)=>onData(fd, bytes),
		// the last writer closed it: the process (and any child) ended
		onEnd: ()=>queueMicrotask(()=>kernel.pageClose(ids.r))
	});
	return ids;
}
// a pty for spawn ()'s tty option: { master, slave } endpoint ids
function openTerminal({ rows, cols, onData }) {
	let master = 0;
	const pty = kernel.openpt({
		onData: (bytes)=>onData(bytes),
		// the last holder of the slave side closed it: the process ended
		onEnd: ()=>queueMicrotask(()=>kernel.pageClose(master))
	});
	master = pty.m.id;
	// the bytes as the program writes them: the terminal of the shell that
	// receives them turns newlines into CR LF itself
	pty.termios.oflag &= ~OPOST;
	pty.winsize = { rows: rows || 24, cols: cols || 80, xpixel: 0, ypixel: 0 };
	const slave = kernel.openSlave(kernel.page, pty, O_RDWR | O_NOCTTY);
	return { master, slave };
}

// the program PATH or NAME (looked up in PATH) starts in this session:
// 'native' for a wasm program, 'host' for a command of the vibeOS kernel,
// null for none
function programKind(argv0) {
	const found = programs ? findProgram(String(argv0), sessionEnv) : null;
	if(found == null)return null;
	return found.name === hostProgram ? 'host' : 'native';
}

// runs ARGV to its end: { code, signal, stdout, stderr }
async function run(argv, options = {}) {
	const out = { 1: [], 2: [] };
	const { pid } = spawn(argv, { ...options, onOutput: (fd, text)=>out[fd === 2 ? 2 : 1].push(text) });
	const status = await kernel.exited(pid);
	return {
		pid,
		code: (status >> 8) & 0xff,
		signal: status & 0x7f,
		stdout: out[1].join('\n'),
		stderr: out[2].join('\n')
	};
}

// host: a process of the vibeOS kernel (its pid there may differ; see
// docs/UNIFIED_KERNEL.md); ppid: a process of this kernel, or of the vibeOS
// kernel for a program started from there
function processes() {
	return [...kernel.procs.values()].filter((p)=>!p.exited && !p.placeholder).map((p)=>({
		pid: p.pid,
		ppid: p.ppid || p.hostPpid || 0,
		pgid: p.pgid,
		sid: p.sid,
		name: p.name,
		program: p.program,
		desktopId: p.desktopId,
		argv: [...(p.argv || [])],
		display: !!p.displayClient,
		host: !!p.host,
		runtime: p.runtime
	}));
}

const signals = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGUSR1: 10, SIGUSR2: 12, SIGTERM: 15, SIGCONT: 18, SIGSTOP: 19 };
function kill(pid, signal = 15) {
	const sig = typeof signal === 'string' ? signals[signal.toUpperCase().startsWith('SIG') ? signal.toUpperCase() : `SIG${signal.toUpperCase()}`] : signal;
	if(!Number.isInteger(sig) || sig < 0 || sig > 64)throw new Error(`kill: bad signal ${signal}`);
	return kernel.kill(pid, sig);
}

// CB ({ pid, name, code, signal }) for every process that ends; returns
// the function that removes it. The same detail is a 'vibeos-session-exit'
// event on window.
function onExit(cb) {
	exitCallbacks.add(cb);
	return ()=>exitCallbacks.delete(cb);
}

function xfconfQuery(args) {
	return run(['xfconf-query', ...args.map(String)]);
}

// xfconfd, and a promise that resolves once it owns org.xfce.Xfconf:
// xfconfd-ready.c writes "vibeos-xfconfd: owns NAME" then, so no process is
// started to find out. Its other output goes to the log as before.
function startXfconfd() {
	let pid = 0;
	let owned;
	const ready = new Promise((resolve)=>{
		owned = resolve;
	});
	({ pid } = spawn(['xfconfd'], {
		onOutput: (fd, text)=>{
			if(fd === 1 && /^vibeos-xfconfd: owns org\.xfce\.Xfconf$/.test(text)) {
				owned(true);
				return;
			}
			log(`xfconfd[${pid}]: ${text}`);
		}
	}));
	return { pid, ready };
}

async function waitForXfconfd({ pid, ready }) {
	const started = performance.now();
	let timer = null;
	const timeout = new Promise((resolve)=>{
		timer = setTimeout(()=>resolve(false), 30000);
	});
	const gone = kernel.exited(pid).then(()=>false);
	const owned = await Promise.race([ready, gone, timeout]);
	clearTimeout(timer);
	if(!owned)throw new Error(`xfconfd (pid ${pid}) did not take org.xfce.Xfconf on the session bus`);
	log(`vibeos-session: xfconfd ready, owns org.xfce.Xfconf (${Math.round(performance.now() - started)} ms after it started)`);
}

// The session bus runs in its own Worker (dbus-wasm-bus-worker.mjs): its
// syscalls and its port traffic stay off this thread, and every process
// gets a port straight to it (ProcKernel dbusConnect ()), so D-Bus bytes
// between processes never pass through this page. If that Worker cannot
// start, or with ?bus=page, the bus runs on this page as before.
async function startBus(metadata) {
	const onLine = (who, stream, text)=>log(`[${who}${stream === 'stderr' ? ' stderr' : ''}] ${text}`);
	if(query.get('bus') !== 'page') {
		const implementation = query.get('bus') === 'wasm' ? 'wasm' : 'js';
		let activatable = [], dropOnNativeOwner = [];
		if (implementation === 'js') {
			const { loadServices, nativeActivationPolicy } = await import('./dbus-activation.mjs');
			const decoder = new TextDecoder();
			activatable = loadServices(
				rootfs.index.files.map(([path])=>path),
				path=>decoder.decode(rootfsBytes(path).slice()),
				message=>log('vibeos-session: D-Bus service: ' + message)
			);
			const policy = nativeActivationPolicy(activatable, metadata);
			activatable = policy.services;
			dropOnNativeOwner = policy.dropOnNativeOwner;
		}
		// Several names can share one executable (Thunar and notifyd).
		const launches = new Map();
		const bus = startBusWorker({
			implementation,
			services: activatable,
			dropOnNativeOwner,
			onActivate: async (argv, name)=>{
				const key = JSON.stringify(argv);
				if(launches.has(key))return launches.get(key);
				const { pid } = spawn(argv, { nativeOnly: true });
				log(`vibeos-session: activating ${name} as pid ${pid}`);
				const exited = kernel.exited(pid).then(status=>(status >> 8) || (status & 0x7f)).finally(()=>launches.delete(key));
				launches.set(key, exited);
				return exited;
			},
			bus: 'session',
			name: 'gdbus-wasm-bus',
			moduleUrl: new URL('gdbus-wasm-bus.mjs', location.href).href,
			wasmUrl: new URL('gdbus-wasm-bus.wasm', location.href).href,
			workerUrl: new URL('dbus-wasm-bus-worker.mjs', location.href).href,
			pthreadUrl: new URL('pthread-port.js', location.href).href,
			args: ['session'],
			onLine
		});
		try {
			await Promise.race([
				bus.ready.then(()=>bus.waitFor(/serving wasm:bus=session/, 30000)),
				new Promise((resolve, reject)=>setTimeout(()=>reject(new Error('no bus after 30 s')), 30000))
			]);
			services.bus = bus;
			router = bus.router;
			// Opt in until the full shell and notification regression passes.
			router.jsHelpers = implementation === 'js' && query.get('helpers') === 'js';
			log('vibeos-session: the session bus runs in its own Worker');
			return;
		} catch (err) {
			bus.terminate();
			log(`vibeos-session: FAIL the bus Worker: ${err && err.message ? err.message : err}; the bus runs on the page`);
		}
	}
	router = new DBusWasmRouter();
	services.bus = startProcess(await busFactory(), {
		router,
		name: 'gdbus-wasm-bus',
		wasmUrl: new URL('gdbus-wasm-bus.wasm', location.href).href,
		args: ['session'],
		env: {},
		onLine
	});
	await router.whenBus('session');
	await services.bus.waitFor(/serving wasm:bus=session/);
}

async function busFactory() {
	const mod = await import(new URL('gdbus-wasm-bus.mjs', location.href).href);
	return mod.default;
}

async function startApps() {
	if(!query.has('apps'))return;
	for(const entry of query.get('apps').split(',').filter(Boolean)) {
		const argv = entry.split(':').filter((s, i)=>i === 0 || s !== '');
		try {
			if(nativePorts?.route(argv)==='gui') {
				const metadata = nativePortMetadata.find(port=>port.replaces.some(name=>name.split('/').pop() === argv[0].split('/').pop()));
				if(metadata?.startup === 'on-demand')await nativePorts.launch(argv);
				continue;
			}
			const { pid } = spawn(argv);
			log(`vibeos-session: started ${argv.join(' ')} as pid ${pid} (?apps=)`);
		} catch (err) {
			log(`vibeos-session: FAIL ?apps= ${entry}: ${err.message}`);
		}
	}
}

// what /proc and /sys report (kernel-proc.mjs): the system started with the
// vibeOS page, and the display is that page's viewport (the top window when
// it is reachable: inside vibeOS this page is a hidden frame and the windows
// are drawn on the top page), and the host kernel's processes share the pid
// space
function systemFacts() {
	let top = window;
	try {
		if(window.top && window.top.performance && window.top.innerWidth > 0)top = window.top;
	} catch (err) {
		// a vibeOS page of another origin
	}
	const counters=query.get('kernel-counters')!=='0';
	const memory=counters?new BrowserMemorySampler(top.performance,10000,top.navigator):null;
	if(memory)window.addEventListener('pagehide',event=>{if(!event.persisted)memory.close();});
	return {
		bootTime: Math.min(performance.timeOrigin, top.performance.timeOrigin),
		kernelCounters: counters,
		browserMemory: memory?()=>memory.snapshot():null,
		networkSnapshot: counters?()=>nativeHost?.networkSnapshot?.()??null:null,
		display: ()=>({ width: top.innerWidth, height: top.innerHeight }),
		blockSnapshot:()=>nativeHost?.blockSnapshot?.(),
		diskSnapshot:()=>nativeHost?.diskSnapshot?.()??null,
		hostProcesses: nativeHost && typeof nativeHost.processes === 'function' ? ()=>nativeHost.processes() : null,
		hostSignal: nativeHost && typeof nativeHost.signal === 'function' ? (pid, sig)=>nativeHost.signal(pid, sig) : null,
		hostSetNice: (pid,nice)=>nativeHost?.setNice?.(pid,nice)??false
	};
}

// vibeOS's xfwm4 port on the parent page (src/dom/gtkWm.ts) manages this
// page's windows from here on: a process of the system without a program
let wmAttached = false;
function attachWm(reason) {
	if(wmAttached)return;
	wmAttached = true;
	wmManager.attach(window);
	if(kernel)addWmProcess();
	log(`vibeos-session: vibeOS is the window manager (${reason})`);
}
function addWmProcess() {
	kernel.procfs.pageProcesses.push({ pid: nativeHost ? nativeHost.allocPid() : kernel.newPid(), name: 'xfwm4', argv: ['xfwm4'], runtime:'js', started:Date.now() });
}
if(lazyWm)window.vibeosSplitBeforeClients = ()=>attachWm('first wasm GTK client');

// rootfs-light: { absent, links, fullSize } while the root image is the
// light one (absent: path => [mode, size] of every file of the full image
// it left out; links: all of the full image's), null once the full image
// is in
let lightRoot = null;
let fullRootLoad = null;
// what main () changed in the root image, replayed on the full one
let hostCommandNames = null;
let nativeAppTree = null;
// the kernel's file system under the packed root, and the page facade over both
let backing = null;
let rootPage = null;

// null when the root image is the full one, else the promise of the full
// image (the kernel waits on it before it starts a wasm process). REASON
// names what needed it, for the log.
function fullRoot(reason = 'a wasm process') {
	if(!lightRoot)return null;
	if(!fullRootLoad)log(`vibeos-session: loading the full root file system for ${reason}`);
	fullRootLoad ??= loadFullRoot().catch((err)=>{
		fullRootLoad = null;
		throw err;
	});
	return fullRootLoad;
}

async function loadFullRoot() {
	const started = performance.now();
	let root = mergeNativeAppTree(await loadRootfs(), null);
	if(hostCommandNames) {
		publishHostCommands(root, hostCommandNames);
		root = mergeNativeAppTree(root, nativeAppTree);
	}
	rootfs = root;
	rootResolver = rootProgramResolver(root);
	if(kernel)kernel.rootfs = { buffer: root.buffer, index: root.index };
	if(backing)rootPage = rootImagePage(root, backing.page.bind(backing), home);
	lightRoot = null;
	log(`vibeos-session: full root file system ${root.index.files.length} files, ${root.buffer.byteLength} bytes (${Math.round(performance.now() - started)} ms)`);
}

// The page's view of the light image: its files and the absent ones, so a
// stat, an exists or a listing answers as on the full image. An absent
// file has no bytes here; the facade loads the full image before any read
// reaches one (lightRead ()).
function lightPageImage(root) {
	const files = [...root.index.files];
	const present = new Set(files.map(([path])=>path));
	for(const [path, [mode, size]] of lightRoot.absent)if(!present.has(path))files.push([path, mode, 0, size]);
	return { buffer: root.buffer, index: { ...root.index, files } };
}

// The light image's answer to a page call that does not need the full
// image, or undefined when it does (the bytes of an absent file) or when
// the root page answers it. Paths in the home directory, /tmp and the
// kernel's mounts never come from the root image.
function lightRead(op, requested, data) {
	const under = (p, b)=>p === b || p.startsWith(b + '/');
	const clean = (p)=>{
		const parts = [];
		for(const part of String(p).split('/')){if(part === '..')parts.pop();else if(part && part !== '.')parts.push(part);}
		return '/' + parts.join('/');
	};
	const outside = (p)=>under(p, home) || under(p, '/tmp') || ['/proc', '/sys', '/dev'].some((m)=>under(p, m));
	const resolve = (p)=>{
		for(let hops = 0; hops <= 40; hops++) {
			const parts = p.split('/').filter(Boolean);
			let changed = false;
			for(let i = 0; i < parts.length; i++) {
				const name = '/' + parts.slice(0, i + 1).join('/');
				if(outside(name))return p;
				const link = lightRoot.links.get(name);
				if(link === undefined)continue;
				const base = link.startsWith('/') ? link : name.slice(0, name.lastIndexOf('/')) + '/' + link;
				p = clean(base + '/' + parts.slice(i + 1).join('/'));
				changed = true;
				break;
			}
			if(!changed)return p;
		}
		return p;
	};
	if(typeof requested !== 'string' || !requested.startsWith('/'))return { root: true };
	const p = resolve(clean(requested));
	if(outside(p))return { root: true };
	// the size of the whole image, as rootImagePage reports it once loaded
	if(op === 'statfs')return { value: { type: 'rootfs', filesystemId: 'rootfs', totalBytes: lightRoot.fullSize, usedBytes: lightRoot.fullSize, freeBytes: 0, availableBytes: 0, capacityScope: 'mount' } };
	if(['read', 'text', 'copy'].includes(op) && lightRoot.absent.has(p) && !rootfs.byPath.has(p))return { load: `${op} ${p}` };
	return { root: true };
}

async function main() {
	mark('main');
	await window.vibeosSplitStarted;
	mark('split-started');
	if(wm) {
		if(wmManager == null)throw new Error('?wm=1 needs a vibeOS parent page with window.vibeosGtkWm');
		// attach () opens the manager stream on broadwayd; a deferred
		// broadway-split.js boot has resolved vibeosSplitStarted without one
		await window.vibeosEnsureDaemon?.();
		attachWm('?wm=1');
	}
	if(query.get('fresh') === '1') {
		await new Promise((resolve)=>{
			const request = indexedDB.deleteDatabase(dbName);
			request.onsuccess = request.onerror = request.onblocked = ()=>resolve();
		});
	}
	let kernelMode = query.get('kernel');
	if(!kernelMode && window.parent !== window) {
		try { kernelMode = new URLSearchParams(window.parent.location.search).get('kernel'); } catch {}
	}
	// The page kernel boots on rootfs-light (tooling/rootfs-light.mjs) and
	// loads the full image when a wasm process starts or a page call reads
	// the bytes of a file it left out (fullRoot (), lightRead ()). The
	// kernel Worker has no such gate, and ?rootfs=full keeps the old boot.
	const light = kernelMode !== 'worker' && query.get('rootfs') !== 'full'
		? loadRootfs('rootfs-light').catch((err)=>{
			log(`vibeos-session: rootfs-light did not load (${err && err.message ? err.message : err}), loading the full root image`);
			return null;
		})
		: null;
	const [table, root] = await Promise.all([fetch('programs.json').then((r)=>r.json()), light ? light.then((image)=>image ?? loadRootfs()) : loadRootfs()]);
	programs = {};
	Object.entries(table).forEach(([name, p])=>{
		if(!p.alias)programs[name] = p;
	});
	mark('rootfs');
	lightRoot = root.index.absent ? { absent: new Map(root.index.absent.map(([path, mode, size])=>[path, [mode, size]])), links: new Map(root.index.links), fullSize: root.index.full.size } : null;
	rootfs = mergeNativeAppTree(root,null);
	rootResolver=rootProgramResolver(rootfs);
	log(`vibeos-session: root file system${lightRoot ? ' (rootfs-light)' : ''} ${rootfs.index.files.length} files, ${rootfs.buffer.byteLength} bytes; ${Object.keys(programs).length} programs`);

	if(nativeHost) {
		// the vibeOS kernel's file system; a home directory that has no
		// XDG directories yet gets those of /etc/skel
		files = await nativeHost.attachSession({ log, skel: skel(), home, timezone: root.timezone });
		programs[hostProgram] = { host: true, runtimes: nativeHost.commandRuntimes?.() || {} };
		hostCommandNames = nativeHost.commands();
		publishHostCommands(rootfs, hostCommandNames);
		nativeAppTree = await nativeHost.appTree?.();
		rootfs=mergeNativeAppTree(rootfs,nativeAppTree);
		rootResolver=rootProgramResolver(rootfs);
		log(`vibeos-session: on the vibeOS kernel: ${home} and /tmp are its files, the shell is dsh`);
		mark('attached');
	} else {
		files = new KernelFs({ log, db: dbName, home });
		await files.start({ skel: skel() });
	}
	// A page caller sees the same packed root image as a native process.
	// Keep the host server's identity/lifetime unchanged; the facade is local.
	backing=files;
	rootPage=rootImagePage(lightRoot ? lightPageImage(rootfs) : rootfs,backing.page.bind(backing),home);
	const page=async(op,path,data)=>{
		if(lightRoot) {
			const light = lightRead(op,path,data);
			if(light.value)return light.value;
			if(light.load)await fullRoot(light.load);
		}
		return rootPage(op,path,data);
	};
	files=new Proxy(backing,{get(target,key){
		if(key==='page')return page;
		const value=Reflect.get(target,key,target);
		return typeof value==='function'?value.bind(target):value;
	}});
	// the home directory is written to IndexedDB 150 ms after a change;
	// leaving the page writes what is still pending
	window.addEventListener('pagehide', ()=>{
		files.flush().catch((err)=>log(`vibeos-session: FAIL flush on pagehide: ${err && err.message ? err.message : err}`));
	});

	// No native code or worker startup on the default wasm path. The parent
	// attaches the factory only for explicit native UI switches.
	const factory = window.frameElement?.vibeosNativePortFactory;
	if(factory) {
		mark('port-factory');
		nativePorts = await factory(location.search, new URL('.', location.href).href);
		nativePortMetadata = nativePorts.metadata;
		mark('port-factory-done');
	}
	// A standalone session cannot silently ignore a requested port. Keep
	// these ids in sync with src/vgtk/platform/nativePorts.ts.
	const portIds = ['panel','xfdesktop','notifyd','taskmanager','appfinder','xfconfd','session','settings','xfwm4-settings','xfdesktop-settings','about','xfconf-query','notifyd-config','thunar','terminal','mousepad','fastfetch','busybox','screenshooter'];
	if(!nativePorts && portIds.some(id=>(query.get('native-'+id) ?? query.get('native-all')) === '1'))
		throw new Error('Native port host unavailable in this session');
	// The JS BusyBox (src/xfce/busybox) runs the applets whose corpus matches
	// busybox.wasm byte for byte; busybox.wasm keeps sh, vi and every other
	// applet. A default-on image that fails to load leaves busybox.wasm for
	// every applet; an explicit native-busybox=1 fails loudly instead.
	let programImages = null;
	if(nativePortMetadata.some(port=>port.id === 'busybox')) {
		try {
			const response = await fetch('busybox-js.json');
			if(!response.ok)throw new Error(`busybox-js.json: HTTP ${response.status}`);
			const { applets } = await response.json();
			if(!Array.isArray(applets) || applets.some(name=>typeof name !== 'string'))throw new Error('busybox-js.json has no applet list');
			programs['busybox-js'] = { script: 'busybox-js.js', factory: 'create_busybox_js', display: false, runtime: 'js' };
			programImages = { busybox: { program: 'busybox-js', applets } };
			log(`vibeos-session: the JS BusyBox runs ${applets.length} applets, busybox.wasm the rest`);
		} catch (err) {
			if((query.get('native-busybox') ?? query.get('native-all')) === '1')throw err;
			log(`vibeos-session: FAIL JS BusyBox image: ${err && err.message ? err.message : err}; busybox.wasm runs every applet`);
		}
	}
	await startBus(nativePortMetadata);
	mark('bus');
	// The kernel owns the sole registry and providers. Do not create a
	// second registry or advertise a system address before it is wired.
	const systemContext = await nativeHost?.systemBusContext?.();
	if (systemContext?.registry) {
		const { createSystemBus, combineBusRouters, SYSTEM_ADDRESS } = await import('./dbus-system.mjs');
		services.systemBus = createSystemBus(systemContext);
		router = combineBusRouters(router, services.systemBus.router);
		sessionEnv.DBUS_SYSTEM_BUS_ADDRESS = SYSTEM_ADDRESS;
		window.addEventListener('pagehide', ()=>services.systemBus.close(), { once: true });
	}

	const kernelOptions = {
		log,
		dbusRouter: router,
		// Set by the system-bus owner only after real registry/providers exist.
		systemBusFds: !!services.systemBus,
		display,
		programs,
		programImages,
		fs: files,
		rootfs: { buffer: rootfs.buffer, index: rootfs.index },
		fullRoot,
		resolve: path=>rootResolver(path),
		host: nativeHost ? nativeHost.kernelHost : null,
		allocPid: nativeHost ? nativeHost.allocPid : null,
		pthreadUrl: new URL('pthread-port.js', location.href).href,
		system: systemFacts()
	};
	if(kernelMode === 'worker') {
		kernel = await startKernelWorker(kernelOptions, {
			spawnDisplay: (name,init,onMessage)=>window.vibeosSpawn(name,[],{worker:'proc-worker.js',init,onMessage}),
			shellApi: ()=>{ try { return window.parent.vibeosNativeShell; } catch { return null; } }
		});
		window.addEventListener('pagehide', event=>{if(!event.persisted)kernel.close();});
		log('vibeos-session: the process kernel runs in its own Worker');
	} else {
		kernel = new ProcKernel(kernelOptions);
		window.addEventListener('pagehide',event=>{if(!event.persisted)kernel.procfs.close();});
	}
	// a failed early compile is forgotten, as in compiled (): the process compiles again
	for(const [url, module] of earlyModules) {
		kernel.modules.set(url, module);
		module.catch(()=>kernel.modules.delete(url));
	}
	// attached before the kernel existed (?wm=1): its xfwm4 process now
	if(wmAttached)addWmProcess();
	if(nativeHost)nativeHost.kernelStarted(kernel);
	mark('kernel');
	kernel.subscribe((e)=>{
		if(e.kind !== 'exit')return;
		const detail = { pid: e.pid, name: e.name, code: e.code, signal: e.signal };
		exitCallbacks.forEach((cb)=>{
			try {
				cb(detail);
			} catch (err) {
				log(`vibeos-session: FAIL exit callback: ${err && err.stack ? err.stack : err}`);
			}
		});
		window.dispatchEvent(new CustomEvent('vibeos-session-exit', { detail }));
	});

	// the session's services, as xfce4-session would start them: xfconfd
	// (the configuration store, the user's channels in ~/.config/xfce4/xfconf),
	// then xfce4-notifyd (org.freedesktop.Notifications). xfsettingsd is not
	// part of this runtime (docs/VIBEOS_SESSION.md).
	if(nativePorts) {
		const previousEnvironment = {};
		await nativePorts.initialize({
			env: {...sessionEnv}, rootfs, files, kernel, home, spawn, spawnCapture, kill, pty,
			async connectDBus() {
				await router.whenBus('session');
				const port = router.connect('session', { nativePort: true });
				if(!port)throw new Error('Session bus unavailable');
				return port;
			},
			installEnvironment(env) {
				for(const key of ['SESSION_MANAGER','ICEAUTHORITY']) {
					if(typeof env[key] !== 'string' || !env[key])throw new Error('Missing session environment '+key);
				}
				for(const key of ['SESSION_MANAGER','ICEAUTHORITY']) {
					previousEnvironment[key] = sessionEnv[key];
					sessionEnv[key] = env[key];
				}
			},
			removeEnvironment() {
				for(const key of ['SESSION_MANAGER','ICEAUTHORITY']) {
					if(previousEnvironment[key] === undefined)delete sessionEnv[key];
					else sessionEnv[key] = previousEnvironment[key];
				}
			},
		});
		await kernel.setCliHost(nativePorts);
		mark('ports-initialized');
	}
	let xfconfdPid = 0;
	if(nativePorts && await nativePorts.startService('xfconfd')) {
		// The JS port (src/xfce/xfconfd/port.ts) runs the same 300 s
		// lifecycle timer as the wasm daemon, on a registered page process.
		xfconfdPid = [...(kernel.procs?.values?.() ?? [])].find((p)=>p.name === 'xfconfd' && p.pageManaged && !p.exited)?.pid ?? 0;
		if(!xfconfdPid)log('vibeos-session: xfconfd keepalive: no xfconfd page process, the JS daemon may quit when idle');
	} else {
		const xfconfd = startXfconfd();
		services.xfconfd = xfconfd.pid;
		await waitForXfconfd(xfconfd);
		xfconfdPid = xfconfd.pid;
	}
	if(xfconfdPid) {
		// the session bus cannot restart an idle xfconfd (xfconfd-keepalive.mjs)
		const { keepXfconfdAlive } = await import('./xfconfd-keepalive.mjs');
		keepXfconfdAlive({
			connect: async ()=>(await import('./dbus-js-client.mjs')).DBusClient.connect(router),
			exited: kernel.exited(xfconfdPid),
			onError: (error)=>log(`vibeos-session: xfconfd keepalive: ${error && error.message ? error.message : error}`),
		});
	}
	if(nativePorts) {
		const [, notifydStarted] = await Promise.all([
			nativePorts.startService('session'),
			nativePorts.startService('notifyd'),
		]);
		if(!notifydStarted) services.notifyd = spawn(['/usr/bin/xfce4-notifyd']).pid;
		await nativePorts.startBoot();
	} else {
		services.notifyd = spawn(['/usr/bin/xfce4-notifyd']).pid;
	}
	mark('ready');
	if(nativePorts)services.nativePorts = nativePortMetadata;
	log(`vibeos-session: ready (xfconfd ${services.xfconfd === undefined ? 'native' : 'pid '+services.xfconfd}, xfce4-notifyd ${services.notifyd === undefined ? 'native' : 'pid '+services.notifyd})`);
}

const ready = main().then(async()=>{
	await startApps();
	return api;
});
ready.catch((err)=>{
	log(`vibeos-session: FAIL ${err && err.stack ? err.stack : err}`);
	void nativePorts?.dispose().catch(console.error);
});

const api = {
	ready,
	spawn,
	spawnCapture,
	windowIcon: async (theme,name)=>{
		if(!programs['vibeos-window-icon'])throw Error('GTK window icon helper is not staged');
		if(typeof theme!=='string'||typeof name!=='string'||!theme||!name||theme.includes('/')||theme.includes(String.fromCharCode(0))||name.includes(String.fromCharCode(0)))throw Error('Invalid icon request');
		const result=await kernel.spawnCapture({
			path:'/usr/bin/vibeos-window-icon',program:'vibeos-window-icon',
			argv:['vibeos-window-icon',theme,name],envp:envList(sessionEnv),cwd:home
		});
		return result.status===0?result.stdout:null;
	},
	pty,
	spawnMerged,
	spawnStream,
	procAvailable:(path,field,caller=0)=>kernel.procAvailable(path,field,caller),
	setPriority:(pid,nice,caller=0,which=0)=>Promise.resolve(kernel.setPriority(pid,nice,caller,which)),
	getPriority:(pid,caller=0,which=0)=>Promise.resolve(kernel.getPriority(pid,caller,which)),
	readProc:(op,path,caller=0)=>kernel.readProc(op,path,caller),
	killAcknowledged:(pid,sig)=>Promise.resolve(kernel.killAcknowledged?kernel.killAcknowledged(pid,sig):kernel.kill(pid,sig)),
	run,
	processes,
	registerPageProcess: (spec,callbacks)=>Promise.resolve(kernel.registerPageProcess(spec,callbacks)),
	unregisterPageProcess: (pid,code=0,signal=0)=>Promise.resolve(kernel.unregisterPageProcess(pid,code,signal)),
	kill,
	onExit,
	programKind,
	launchNative: async (argv,environment)=>{
		const route=nativePorts?.route(argv);
		if(route==='cli'){spawn(argv,{env:environment});return true;}
		return route==='gui'?await nativePorts.launch(argv,environment):false;
	},
	replacesNative: argv0=>nativePorts?.replaces(argv0) ?? false,
	disposeNative: ()=>nativePorts?.dispose() ?? Promise.resolve(),
	// inside vibeOS the page's file access is asynchronous (a promise)
	fs: (op, path, data)=>files.page(op, path, data),
	xfconfQuery,
	get kernel() {
		return kernel;
	},
	services,
	lines
};
window.vibeosSession = api;
