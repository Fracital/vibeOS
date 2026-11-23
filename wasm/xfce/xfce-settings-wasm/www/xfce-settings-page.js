// vibeOS: upstream xfce4-settings live in the browser.
//
// Separately loaded wasm modules, each a process with its own linear memory:
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  workers  the vibeOS process kernel (proc-kernel.mjs and proc-worker.js
//           from wasm/xfce/session-wasm): one Web Worker and one module
//           instance per process, main () on a pthread. GTK programs get
//           their worker from broadway-split.js, so their windows are on the
//           one display. The page starts the settings manager; the manager
//           starts the dialogs itself (xfce_spawn_command_line () ->
//           g_spawn_async () -> vibeos_proc_spawn ()), each a new process
//           with its own pid, the manager as its parent.
//  page     upstream xfconf-query, one module instance per command
//
// xfconfd reads xfce4-settings' own xfsettingsd/xsettings.xml as the system
// channel /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xsettings.xml, the way
// distributions install it, and keeps user changes in IndexedDB. ?fresh=1
// deletes that store first.
//
// Every program gets GTK_MODULES=xfsettingsd-gtk-settings-sync, upstream's
// GTK module that applies the xsettings channel to GtkSettings and follows
// its changes (how xfce4-settings restyles GTK programs where there is no
// XSETTINGS manager). ?gtk_modules=0 leaves it out.
//
// ?apps=a,b chooses the programs the page itself starts (default: the
// settings manager). ?xfsettingsd_debug=gtk-settings and ?fc_debug=N reach
// every program as XFSETTINGSD_DEBUG and FC_DEBUG.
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
const systemChannel = '/etc/xdg/xfce4/xfconf/xfce-perchannel-xml';
const env = {
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	HOME: '/home/xfce',
	XDG_CONFIG_HOME: mount,
	XDG_CONFIG_DIRS: '/etc/xdg',
	XDG_DATA_DIRS: '/usr/share',
	XDG_CURRENT_DESKTOP: 'XFCE',
	PATH: '/usr/bin',
	LANG: 'C.UTF-8'
};
// the program table of the kernel: exactly the programs that have a
// descriptor in /usr/bin (build-xfce-settings-wasm.sh), so what
// g_find_program_in_path () finds is what a spawn can start
const programs = {
	'xfce4-settings-manager': { script: 'xfce4-settings-manager.js', factory: 'createXfceSettingsManager', display: true },
	'xfce4-appearance-settings': { script: 'xfce4-appearance-settings.js', factory: 'createXfceAppearanceSettings', display: true },
	'xfce4-settings-editor': { script: 'xfce4-settings-editor.js', factory: 'createXfceSettingsEditor', display: true },
	'xfce4-mime-settings': { script: 'xfce4-mime-settings.js', factory: 'createXfceMimeSettings', display: true },
	'xfce4-mime-helper': { script: 'xfce4-mime-helper.js', factory: 'createXfceMimeHelper', display: true }
};
const router = new DBusWasmRouter();
const factories = new Map();
const processes = {};
let serial = 0;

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
		onLine: (who, stream, text)=>record(`[${who}${stream === 'stderr' ? ' stderr' : ''}] ${text}`),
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

	const defaults = await (await fetch('xsettings-default.xml')).text();
	const createXfconfd = await factory('xfconfd');
	processes.xfconfd = startProcess((mod)=>{
		mod.preRun.push(()=>{
			mod.FS.mkdirTree(systemChannel);
			mod.FS.writeFile(`${systemChannel}/xsettings.xml`, defaults);
		});
		return createXfconfd(mod);
	}, options('xfconfd', [], { persist: { mount, idb: true } }));

	// xfconfd owns org.xfce.Xfconf once it answers
	for(let i = 0; i < 100; i++) {
		const r = await run('xfconf-query', ['-c', 'xsettings', '-p', '/Net/ThemeName']);
		if(r.code === 0 && r.stdout.join('').trim() !== '') {
			record(`vibeos-settings: xfconfd ready, xsettings /Net/ThemeName=${r.stdout.join('').trim()} (after ${i + 1} queries)`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not serve the xsettings channel');
}

// the environment of every process the page starts; a process passes its
// own on to the programs it spawns
function programEnv() {
	const e = {
		...env,
		USER: 'xfce',
		LOGNAME: 'xfce',
		TMPDIR: '/tmp',
		XDG_CACHE_HOME: '/home/xfce/.cache',
		// fonts.conf includes conf.d relative to FONTCONFIG_PATH
		FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
		FONTCONFIG_PATH: '/etc/fonts',
		GTK_PATH: '/usr/lib/gtk-3.0'
	};
	if(query.get('gtk_modules') !== '0')e.GTK_MODULES = 'xfsettingsd-gtk-settings-sync';
	if(query.has('xfsettingsd_debug'))e.XFSETTINGSD_DEBUG = query.get('xfsettingsd_debug');
	if(query.has('fc_debug'))e.FC_DEBUG = query.get('fc_debug');
	// a program takes it out of its environment, so the dialogs the settings
	// manager starts float over it
	if(fill)e.VIBEOS_FILL_FRAME = '1';
	return Object.entries(e).map(([k, v])=>`${k}=${v}`);
}

// GTK processes: their worker comes from broadway-split.js, which carries
// the Broadway streams and passes every other message to the kernel (the
// adapter of wasm/xfce/session-wasm/www/session-page.mjs)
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
		// close the process's streams so broadwayd destroys its windows
		const client = proc.displayClient;
		if(client && client.worker.onmessage)client.worker.onmessage({ data: { type: 'exit' } });
	}
};

const kernel = new ProcKernel({
	log: record,
	dbusRouter: router,
	display,
	programs
});

// starts PROGRAM (a key of programs) with ARGS as a new process of the
// page; returns its pid
function spawnProgram(program, args = []) {
	if(!programs[program])throw new Error(`unknown program ${program}`);
	const pid = kernel.spawn({ path: `/usr/bin/${program}`, argv: [program, ...args], envp: programEnv() });
	record(`vibeos-settings: started ${program} as pid ${pid}`);
	return pid;
}

async function main() {
	await window.vibeosSplitStarted;
	await startSession();
	const apps = query.has('apps') ? query.get('apps').split(',').filter(Boolean) : ['xfce4-settings-manager'];
	for(const app of apps)spawnProgram(app);
	record('vibeos-settings: started');
}

window.vibeosSettings = {
	router,
	processes,
	kernel,
	xfconfQuery: (args)=>run('xfconf-query', args),
	spawn: spawnProgram
};
main().catch((err)=>record(`vibeos-settings: FAIL ${err && err.stack ? err.stack : err}`));
