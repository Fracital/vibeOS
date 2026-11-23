// vibeOS: upstream Thunar live in the browser.
//
// The same split Broadway layout as the xfdesktop and xfce4-settings pages;
// each wasm module is a process with its own linear memory:
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  worker   thunar.wasm (thunar-client-worker.js): main () on a pthread,
//           Broadway streams and D-Bus connections bridged by the worker
//  page     upstream xfconf-query, one module instance per command
//
// Thunar keeps its preferences (view type, zoom, side pane, ...) in the
// xfconf channel "thunar"; xfconfd keeps user changes in IndexedDB, so they
// survive a reload. ?fresh=1 deletes that store first. The file system
// Thunar shows is its own module's (MEMFS, staged by build-thunar-wasm.sh):
// changes made through Thunar last until the page is reloaded.
//
// ?path=/some/dir opens that folder instead of the home directory;
// ?g_debug= and ?gtk_debug= set G_DEBUG and GTK_DEBUG for Thunar.
// ?fill=1 (vibeOS sets it) gives Thunar VIBEOS_FILL_FRAME=1: its main
// window fills the frame, undecorated and maximized, and follows the frame's
// size (wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c). The page behind it
// is then Adwaita's window background, so no other color shows at an edge.
// ?wm=1 (vibeOS sets it, docs/GTK_WINDOW_MANAGER.md) makes vibeOS the window
// manager instead: this page runs in a hidden frame, every GTK surface is
// drawn into the vibeOS document by window.parent.vibeosGtkWm, each toplevel
// is a vibeOS window, and Thunar gets VIBEOS_GTK_WM=1 so vibeos-gtk-frame.c
// leaves the frame to vibeOS.
import { DBusWasmRouter, startProcess, runProcess } from './dbus-wasm-host.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
// Adwaita's window background ($bg_color in GTK's
// gtk/theme/Adwaita/_colors.scss), behind a window that fills the frame
const wm = query.get('wm') === '1';
const fill = !wm && query.get('fill') === '1';
if(fill)document.body.style.background = '#f6f5f4';
const mount = '/home/xfce/.config';
const env = {
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	HOME: '/home/xfce',
	USER: 'xfce',
	XDG_CONFIG_HOME: mount,
	XDG_CONFIG_DIRS: '/etc/xdg',
	XDG_DATA_HOME: '/home/xfce/.local/share',
	XDG_DATA_DIRS: '/usr/share',
	XDG_CACHE_HOME: '/home/xfce/.cache',
	XDG_CURRENT_DESKTOP: 'XFCE',
	PATH: '/usr/bin',
	LANG: 'C.UTF-8'
};
const router = new DBusWasmRouter();
const factories = new Map();
const processes = {};
const fsWaiters = new Map();
const userDirs = ['Desktop', 'Documents', 'Downloads', 'Music', 'Pictures', 'Templates', 'Videos'];
let fsSerial = 0;
let thunar = null;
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
	processes.xfconfd = startProcess(await factory('xfconfd'), options('xfconfd', [], { persist: { mount, idb: true } }));

	// xfconfd owns org.xfce.Xfconf once it lists its channels
	for(let i = 0; i < 100; i++) {
		const r = await run('xfconf-query', ['-l']);
		if(r.code === 0) {
			record(`vibeos-thunar: xfconfd ready (after ${i + 1} queries): ${r.stdout.join(' ').replace(/\s+/g, ' ').trim()}`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not answer');
}

function onWorkerMessage(msg) {
	// a worker asks for a D-Bus connection: hand its port to the bus module
	if(msg.type === 'dbus-connect') {
		router.whenBus(msg.bus).then(()=>router.buses.get(msg.bus)(msg.port));
		return;
	}
	if(msg.type === 'fs-result') {
		const w = fsWaiters.get(msg.id);
		if(w == null)return;
		fsWaiters.delete(msg.id);
		if(msg.error != null)w.reject(new Error(msg.error));
		else w.resolve(msg.result);
	}
}

// a request to the Thunar process's file system (thunar-client-worker.js)
function fs(op, path, extra = {}) {
	if(thunar == null)return Promise.reject(new Error('Thunar is not running'));
	const id = ++fsSerial;
	return new Promise((resolve, reject)=>{
		fsWaiters.set(id, { resolve, reject });
		thunar.worker.postMessage({ type: 'fs', id, op, path, ...extra });
	});
}

function spawnThunar(args) {
	const name = `thunar#${++serial}`;
	thunar = window.vibeosSpawn(name, [], {
		// the module script in the URL is for its pthread workers
		worker: 'thunar-client-worker.js?script=thunar.js',
		init: {
			script: 'thunar.js',
			factory: 'createThunar',
			name: 'thunar',
			args,
			// the XDG user directories of ~/.config/user-dirs.dirs, created
			// at session start as xdg-user-dirs-update does
			mkdirs: userDirs.map((d)=>`${env.HOME}/${d}`),
			env: {
				...env,
				FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
				FONTCONFIG_PATH: '/etc/fonts',
				G_DEBUG: query.get('g_debug') || '',
				GTK_DEBUG: query.get('gtk_debug') || '',
				G_MESSAGES_DEBUG: query.get('g_messages_debug') || '',
				...(fill ? { VIBEOS_FILL_FRAME: '1' } : {}),
				...(wm ? { VIBEOS_GTK_WM: '1' } : {})
			}
		},
		onMessage: onWorkerMessage
	});
	record(`vibeos-thunar: started ${name} ${args.join(' ')}`);
	return name;
}

function toplevels() {
	const daemon = window.vibeosDaemon;
	return daemon ? JSON.parse(daemon.UTF8ToString(daemon._broadway_wasm_toplevels_json())) : [];
}

async function main() {
	await window.vibeosSplitStarted;
	// the window manager takes over broadway.js before the first surface
	if(wm) {
		const manager = window.parent !== window ? window.parent.vibeosGtkWm : null;
		if(manager == null)throw new Error('?wm=1 needs a vibeOS parent page with window.vibeosGtkWm');
		manager.attach(window);
		record(`vibeos-thunar: vibeOS is the window manager`);
	}
	await startSession();
	spawnThunar([query.get('path') || env.HOME]);
}

window.vibeosThunar = {
	router,
	processes,
	toplevels,
	fs,
	xfconfQuery: (args)=>run('xfconf-query', args),
	client: ()=>thunar
};
main().catch((err)=>record(`vibeos-thunar: FAIL ${err && err.stack ? err.stack : err}`));
