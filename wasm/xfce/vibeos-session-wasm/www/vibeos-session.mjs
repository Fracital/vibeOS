// vibeOS session runtime (wasm/xfce/vibeos-session-wasm,
// docs/VIBEOS_SESSION.md): one native XFCE session in one page.
//
//  page     broadwayd.wasm and broadway.js (broadway-split.js: the one
//           Broadway display, the size of the page), gdbus-wasm-bus (GLib's
//           GDBusDaemon at wasm:bus=session) and the process kernel
//           (proc-kernel.mjs with kernel-tty.mjs and kernel-fs.mjs:
//           processes, sessions, process groups, ptys, pipes, signals, and
//           the shared file system with /home/xfce in IndexedDB)
//  workers  one Web Worker and one module instance per process
//           (proc-worker.js), every one with the same read-only root file
//           system (rootfs.data, shared, copied on write) and the kernel's
//           /home/xfce and /tmp. xfconfd and xfce4-notifyd are the first
//           processes; everything else starts from window.vibeosSession, from
//           ?apps=, or from another process (g_spawn (), vfork () and
//           execve ()).
//
// ?apps=a,b,c starts those programs once the session is up (a program name
// or a path, with arguments after ':' separated by ':', e.g.
// ?apps=thunar,mousepad:/home/xfce/notes.txt).
// ?wm=1: vibeOS is the window manager (docs/GTK_WINDOW_MANAGER.md): the
// page attaches to window.parent.vibeosGtkWm before any program starts,
// and every program gets VIBEOS_GTK_WM=1.
// ?fresh=1 deletes the stored home directory first.
import { DBusWasmRouter, startProcess } from './dbus-wasm-host.mjs';
import { ProcKernel } from './proc-kernel.mjs';
import { KernelFs } from './kernel-fs.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
const home = '/home/xfce';
const dbName = 'vibeos-session-home';
const wm = query.get('wm') === '1';

// the environment of every process the page starts; a process passes its
// own on to the programs it starts
const sessionEnv = {
	HOME: home,
	USER: 'xfce',
	LOGNAME: 'xfce',
	SHELL: '/bin/sh',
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
	...(wm ? { VIBEOS_GTK_WM: '1' } : {})
};
// xfce4-settings' GTK module (xfsettingsd-gtk-settings-sync: applies the
// xsettings channel to GtkSettings) is linked into the settings programs
// only, so only they, and the dialogs they start, get it
const settingsPrograms = new Set(['xfce4-settings-manager', 'xfce4-appearance-settings', 'xfce4-mime-settings', 'xfce4-settings-editor', 'xfce4-mime-helper']);

const lines = [];
const log = (text)=>{
	lines.push(text);
	if(lines.length > 20000)lines.splice(0, 5000);
	record(text);
};

let programs = null;
let rootfs = null;
let files = null;
let kernel = null;
const router = new DBusWasmRouter();
const exitCallbacks = new Set();
const services = {};

// the root file system: rootfs.json indexes rootfs.data, which every
// process maps read-only (proc-worker.js)
async function loadRootfs() {
	const [index, data] = await Promise.all([
		fetch('rootfs.json').then((r)=>{
			if(!r.ok)throw new Error(`rootfs.json: HTTP ${r.status}`);
			return r.json();
		}),
		fetch('rootfs.data').then((r)=>{
			if(!r.ok)throw new Error(`rootfs.data: HTTP ${r.status}`);
			return r.arrayBuffer();
		})
	]);
	if(data.byteLength !== index.size)throw new Error(`rootfs.data has ${data.byteLength} bytes, the index ${index.size}`);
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
	const bytes = rootfsBytes(path);
	if(bytes == null)return null;
	const head = new TextDecoder().decode(bytes.slice(0, Math.min(bytes.length, 256))).split('\n')[0];
	const m = /^#!\s*vibeos-wasm\s+(\S+)/.exec(head);
	return m ? m[1] : null;
}

// ARGV[0] as execvp () would find it: a path, or a name in PATH
function findProgram(argv0, env) {
	const candidates = argv0.includes('/') ? [argv0] : (env.PATH || sessionEnv.PATH).split(':').filter(Boolean).map((d)=>`${d}/${argv0}`);
	for(const path of candidates) {
		const name = resolveProgram(path);
		if(name && programs[name])return { path, name };
	}
	return null;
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
function spawn(argv, { cwd = home, env = {}, onOutput = null } = {}) {
	if(kernel == null)throw new Error('the session is not running yet');
	if(!Array.isArray(argv) || argv.length === 0)throw new Error('spawn: argv must be a non-empty array');
	const all = { ...sessionEnv, ...env };
	const found = findProgram(String(argv[0]), all);
	if(found == null)throw new Error(`spawn: no program ${argv[0]}`);
	if(settingsPrograms.has(found.name) && all.GTK_MODULES == null)all.GTK_MODULES = 'xfsettingsd-gtk-settings-sync';
	const pid = kernel.spawn({ path: found.path, program: found.name, argv: argv.map(String), envp: envList(all), cwd, onOutput });
	if(pid < 0)throw new Error(`spawn ${argv[0]}: errno ${-pid}`);
	return { pid };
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

function processes() {
	return [...kernel.procs.values()].filter((p)=>!p.exited && !p.placeholder).map((p)=>({
		pid: p.pid,
		ppid: p.ppid,
		pgid: p.pgid,
		sid: p.sid,
		name: p.name,
		argv: [...(p.argv || [])],
		display: !!p.displayClient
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

async function waitForXfconfd() {
	for(let i = 0; i < 200; i++) {
		const r = await xfconfQuery(['-c', 'xsettings', '-p', '/Net/ThemeName']);
		if(r.code === 0 && r.stdout.trim() !== '') {
			log(`vibeos-session: xfconfd ready, xsettings /Net/ThemeName=${r.stdout.trim()} (after ${i + 1} queries)`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not answer');
}

async function busFactory() {
	const mod = await import(new URL('gdbus-wasm-bus.mjs', location.href).href);
	return mod.default;
}

function startApps() {
	if(!query.has('apps'))return;
	query.get('apps').split(',').filter(Boolean).forEach((entry)=>{
		const argv = entry.split(':').filter((s, i)=>i === 0 || s !== '');
		try {
			const { pid } = spawn(argv);
			log(`vibeos-session: started ${argv.join(' ')} as pid ${pid} (?apps=)`);
		} catch (err) {
			log(`vibeos-session: FAIL ?apps= ${entry}: ${err.message}`);
		}
	});
}

async function main() {
	await window.vibeosSplitStarted;
	if(wm) {
		const manager = window.parent !== window ? window.parent.vibeosGtkWm : null;
		if(manager == null)throw new Error('?wm=1 needs a vibeOS parent page with window.vibeosGtkWm');
		manager.attach(window);
		log('vibeos-session: vibeOS is the window manager (?wm=1)');
	}
	if(query.get('fresh') === '1') {
		await new Promise((resolve)=>{
			const request = indexedDB.deleteDatabase(dbName);
			request.onsuccess = request.onerror = request.onblocked = ()=>resolve();
		});
	}
	const [table, root] = await Promise.all([fetch('programs.json').then((r)=>r.json()), loadRootfs()]);
	programs = {};
	Object.entries(table).forEach(([name, p])=>{
		if(!p.alias)programs[name] = p;
	});
	rootfs = root;
	log(`vibeos-session: root file system ${rootfs.index.files.length} files, ${rootfs.buffer.byteLength} bytes; ${Object.keys(programs).length} programs`);

	files = new KernelFs({ log, db: dbName, home });
	await files.start({ skel: skel() });
	// the home directory is written to IndexedDB 150 ms after a change;
	// leaving the page writes what is still pending
	window.addEventListener('pagehide', ()=>{
		files.flush().catch((err)=>log(`vibeos-session: FAIL flush on pagehide: ${err && err.message ? err.message : err}`));
	});

	services.bus = startProcess(await busFactory(), {
		router,
		name: 'gdbus-wasm-bus',
		wasmUrl: new URL('gdbus-wasm-bus.wasm', location.href).href,
		args: ['session'],
		env: {},
		onLine: (who, stream, text)=>log(`[${who}${stream === 'stderr' ? ' stderr' : ''}] ${text}`)
	});
	await router.whenBus('session');
	await services.bus.waitFor(/serving wasm:bus=session/);

	kernel = new ProcKernel({
		log,
		dbusRouter: router,
		display,
		programs,
		fs: files,
		rootfs: { buffer: rootfs.buffer, index: rootfs.index },
		resolve: resolveProgram
	});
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
	services.xfconfd = spawn(['xfconfd']).pid;
	await waitForXfconfd();
	services.notifyd = spawn(['/usr/bin/xfce4-notifyd']).pid;
	log(`vibeos-session: ready (xfconfd pid ${services.xfconfd}, xfce4-notifyd pid ${services.notifyd})`);
}

const ready = main().then(()=>{
	startApps();
	return api;
});
ready.catch((err)=>log(`vibeos-session: FAIL ${err && err.stack ? err.stack : err}`));

const api = {
	ready,
	spawn,
	run,
	processes,
	kill,
	onExit,
	fs: (op, path, data)=>files.page(op, path, data),
	xfconfQuery,
	get kernel() {
		return kernel;
	},
	services,
	lines
};
window.vibeosSession = api;
