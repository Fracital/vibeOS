// vibeOS: upstream xfce4-terminal 1.2.0 with VTE 0.76.6 on GTK Broadway,
// running BusyBox sh over a kernel pty (wasm/xfce/terminal-wasm,
// docs/XFCE_TERMINAL_WASM.md).
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session),
//           upstream xfconfd (dbus-wasm-host.mjs) and the process kernel
//           (proc-kernel.mjs with kernel-tty.mjs: processes, sessions,
//           process groups, ptys, pipes, signals)
//  workers  one Web Worker and one module instance per process
//           (proc-worker.js): xfce4-terminal and vte-demo get theirs from
//           broadway-split.js, so their windows are on the one display;
//           VTE starts each shell with vfork () and execve () as a
//           BusyBox process on the slave side of its pty
//
// ?apps=a,b chooses the programs the page starts (default:
// xfce4-terminal). xfconfd keeps user changes (the xfce4-terminal channel)
// in IndexedDB; ?fresh=1 deletes that store first.
// ?fill=1 (vibeOS sets it) gives the programs the page starts VIBEOS_FILL_FRAME=1: its main
// window fills the frame, undecorated and maximized, and follows the frame's
// size (wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c). The page behind it
// is then Adwaita's window background, so no other color shows at an edge.
import { DBusWasmRouter, startProcess, runProcess } from './dbus-wasm-host.mjs';
import { ProcKernel } from './proc-kernel.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
// Adwaita's window background ($bg_color in GTK's
// gtk/theme/Adwaita/_colors.scss), behind a window that fills the frame
const fill = query.get('fill') === '1';
if(fill)document.body.style.background = '#f6f5f4';
const mount = '/home/xfce/.config';
const env = {
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	HOME: '/home/xfce',
	XDG_CONFIG_HOME: mount,
	XDG_CONFIG_DIRS: '/etc/xdg',
	XDG_DATA_DIRS: '/usr/share',
	XDG_CURRENT_DESKTOP: 'XFCE',
	PATH: '/usr/bin:/bin',
	LANG: 'C.UTF-8'
};
const programs = {
	'vte-demo': { script: 'vte-demo.js', factory: 'createVteDemo', display: true },
	'xfce4-terminal': { script: 'xfce4-terminal.js', factory: 'createXfce4Terminal', display: true },
	busybox: { script: 'busybox.js', factory: 'create_busybox' }
};
const router = new DBusWasmRouter();
const factories = new Map();
const processes = {};
const lines = [];

const log = (text)=>{
	lines.push(text);
	record(text);
};

async function factory(name) {
	if(!factories.has(name)) {
		const mod = await import(new URL(`${name}.mjs`, location.href).href);
		factories.set(name, mod.default);
	}
	return factories.get(name);
}

function options(name, args, extra = {}) {
	return {
		router,
		name,
		wasmUrl: new URL(`${name}.wasm`, location.href).href,
		args,
		env,
		onLine: (who, stream, text)=>log(`[${who}${stream === 'stderr' ? ' stderr' : ''}] ${text}`),
		...extra
	};
}

async function run(name, args) {
	return runProcess(await factory(name), options(name, args));
}

function clearStore() {
	return new Promise((resolve)=>{
		const request = indexedDB.deleteDatabase(mount);
		request.onsuccess = request.onerror = request.onblocked = ()=>resolve();
	});
}

async function startSession() {
	if(query.get('fresh') === '1')await clearStore();
	processes.bus = startProcess(await factory('gdbus-wasm-bus'), options('gdbus-wasm-bus', ['session']));
	await router.whenBus('session');
	await processes.bus.waitFor(/serving wasm:bus=session/);
	processes.xfconfd = startProcess(await factory('xfconfd'), options('xfconfd', [], { persist: { mount, idb: true } }));
	// xfconfd owns org.xfce.Xfconf once xfconf-query gets an answer
	for(let i = 0; i < 100; i++) {
		const r = await run('xfconf-query', ['-l']);
		if(r.code === 0) {
			log(`vibeos-terminal-gtk: xfconfd ready (after ${i + 1} queries)`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not answer');
}

function programEnv() {
	const e = {
		...env,
		USER: 'xfce',
		LOGNAME: 'xfce',
		SHELL: '/bin/sh',
		TMPDIR: '/tmp',
		XDG_CACHE_HOME: '/home/xfce/.cache',
		// fonts.conf includes conf.d relative to FONTCONFIG_PATH
		FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
		FONTCONFIG_PATH: '/etc/fonts'
	};
	if(query.has('vte_debug'))e.VTE_DEBUG = query.get('vte_debug');
	// xfce4-terminal takes it out of its environment, so the shell does not
	// inherit it
	if(fill)e.VIBEOS_FILL_FRAME = '1';
	return Object.entries(e).map(([k, v])=>`${k}=${v}`);
}

// GTK processes: their worker comes from broadway-split.js (the adapter of
// wasm/xfce/session-wasm/www/session-page.mjs)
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
		const client = proc.displayClient;
		if(client && client.worker.onmessage)client.worker.onmessage({ data: { type: 'exit' } });
	}
};

const kernel = new ProcKernel({ log, dbusRouter: router, display, programs });

function spawnProgram(program, args = []) {
	if(!programs[program])throw new Error(`unknown program ${program}`);
	const pid = kernel.spawn({ path: `/usr/bin/${program}`, argv: [program, ...args], envp: programEnv() });
	log(`vibeos-terminal-gtk: started ${program} as pid ${pid}`);
	return pid;
}

async function main() {
	await window.vibeosSplitStarted;
	await startSession();
	const apps = query.has('apps') ? query.get('apps').split(',').filter(Boolean) : ['xfce4-terminal'];
	for(const app of apps)spawnProgram(app);
	log('vibeos-terminal-gtk: started');
}

window.vibeosTerminalGtk = {
	router,
	processes,
	kernel,
	lines,
	xfconfQuery: (args)=>run('xfconf-query', args),
	spawn: spawnProgram
};
main().catch((err)=>log(`vibeos-terminal-gtk: FAIL ${err && err.stack ? err.stack : err}`));
