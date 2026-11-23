// vibeOS: upstream Mousepad live in the browser.
//
// Separately loaded wasm modules, each a process with its own linear memory:
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session, which
//           GtkApplication registers on), through dbus-wasm-host.mjs
//  worker   mousepad.wasm (mousepad-worker.js): main () on a pthread,
//           Broadway streams and the D-Bus connection bridged by the worker
//
// The home directory /home/xfce of every Mousepad process is Emscripten's
// IDBFS, kept in the IndexedDB database "/home/xfce": documents saved in
// Mousepad and its preferences survive a reload. The preferences are
// GSettings through upstream's keyfile backend (-Dkeyfile-settings=true),
// the file /home/xfce/.config/Mousepad/settings.conf; Mousepad does not
// use xfconf. A new store starts as a copy of /etc/skel (Documents/hello.c
// and hello.py). ?fresh=1 deletes the store first.
//
// ?files=a,b are the files Mousepad opens (default
// /home/xfce/Documents/hello.c); ?g_debug= and ?gtk_debug= set G_DEBUG and
// GTK_DEBUG.
// ?fill=1 (vibeOS sets it) gives Mousepad VIBEOS_FILL_FRAME=1: its main
// window fills the frame, undecorated and maximized, and follows the frame's
// size (wasm/xfce/session-wasm/proc/vibeos-gtk-frame.c). The page behind it
// is then Adwaita's window background, so no other color shows at an edge.
// ?wm=1 (vibeOS sets it, docs/GTK_WINDOW_MANAGER.md) makes vibeOS the window
// manager instead: this page runs in a hidden frame, every GTK surface is
// drawn into the vibeOS document by window.parent.vibeosGtkWm, each toplevel
// is a vibeOS window, and Mousepad gets VIBEOS_GTK_WM=1 so vibeos-gtk-frame.c
// leaves the frame to vibeOS.
import { DBusWasmRouter, startProcess } from './dbus-wasm-host.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
// Adwaita's window background ($bg_color in GTK's
// gtk/theme/Adwaita/_colors.scss), behind a window that fills the frame
const wm = query.get('wm') === '1';
const fill = !wm && query.get('fill') === '1';
if(fill)document.body.style.background = '#f6f5f4';
const home = '/home/xfce';
const env = {
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	HOME: home,
	USER: 'xfce',
	LOGNAME: 'xfce',
	TMPDIR: '/tmp',
	XDG_CONFIG_HOME: `${home}/.config`,
	XDG_CACHE_HOME: `${home}/.cache`,
	XDG_DATA_HOME: `${home}/.local/share`,
	XDG_CONFIG_DIRS: '/etc/xdg',
	XDG_DATA_DIRS: '/usr/share',
	XDG_CURRENT_DESKTOP: 'XFCE',
	PATH: '/usr/bin',
	LANG: 'C.UTF-8',
	// FONTCONFIG_PATH: fonts.conf includes conf.d relative to it
	FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
	FONTCONFIG_PATH: '/etc/fonts'
};
if(query.has('g_debug'))env.G_DEBUG = query.get('g_debug');
if(query.has('gtk_debug'))env.GTK_DEBUG = query.get('gtk_debug');
const router = new DBusWasmRouter();
const processes = {};
const pendingSyncs = new Map();
let serial = 0;

function options(name, args) {
	return {
		router,
		name,
		wasmUrl: new URL(`${name}.wasm`, location.href).href,
		args,
		env,
		onLine: (who, stream, text)=>record(`[${who}${stream === 'stderr' ? ' stderr' : ''}] ${text}`)
	};
}

function clearStore() {
	return new Promise((resolve)=>{
		const request = indexedDB.deleteDatabase(home);
		request.onsuccess = request.onerror = request.onblocked = ()=>resolve();
	});
}

function toplevels() {
	const daemon = window.vibeosDaemon;
	return daemon ? JSON.parse(daemon.UTF8ToString(daemon._broadway_wasm_toplevels_json())) : [];
}

// reads PATH from the IndexedDB store itself (what IDBFS wrote), not from
// any module's memory: Emscripten IDBFS keeps one record per path in the
// object store FILE_DATA, { timestamp, mode, contents }
function readStoredFile(path) {
	return new Promise((resolve, reject)=>{
		const open = indexedDB.open(home);
		open.onerror = ()=>reject(open.error);
		open.onsuccess = ()=>{
			const db = open.result;
			if(!db.objectStoreNames.contains('FILE_DATA')) {
				db.close();
				resolve(null);
				return;
			}
			const req = db.transaction(['FILE_DATA'], 'readonly').objectStore('FILE_DATA').get(path);
			req.onerror = ()=>{
				db.close();
				reject(req.error);
			};
			req.onsuccess = ()=>{
				db.close();
				const entry = req.result;
				if(entry == null || entry.contents == null) {
					resolve(entry ? { mode: entry.mode, timestamp: entry.timestamp, text: null } : null);
					return;
				}
				resolve({ mode: entry.mode, timestamp: entry.timestamp, text: new TextDecoder().decode(entry.contents) });
			};
		};
	});
}

async function startSession() {
	if(query.get('fresh') === '1')await clearStore();
	const mod = await import(new URL('gdbus-wasm-bus.mjs', location.href).href);
	processes.bus = startProcess(mod.default, options('gdbus-wasm-bus', ['session']));
	await router.whenBus('session');
	await processes.bus.waitFor(/serving wasm:bus=session/);
	record('vibeos-mousepad: session bus ready');
}

function onWorkerMessage(msg) {
	if(msg.type === 'dbus-connect') {
		router.whenBus(msg.bus).then(()=>router.buses.get(msg.bus)(msg.port));
		return;
	}
	if(msg.type === 'synced') {
		const done = pendingSyncs.get(msg.id);
		pendingSyncs.delete(msg.id);
		if(done)done(msg.error);
	}
}

// starts Mousepad with ARGS in its own worker; the Broadway client name is
// unique per process
function spawnMousepad(args) {
	const name = `mousepad#${++serial}`;
	const client = window.vibeosSpawn(name, [], {
		// the module script in the URL is for its pthread workers
		worker: 'mousepad-worker.js?script=mousepad.js',
		init: {
			script: 'mousepad.js',
			factory: 'createMousepad',
			name: 'mousepad',
			args,
			env: { ...env, ...(fill ? { VIBEOS_FILL_FRAME: '1' } : {}), ...(wm ? { VIBEOS_GTK_WM: '1' } : {}) },
			persist: { mount: home, skel: '/etc/skel' }
		},
		onMessage: onWorkerMessage
	});
	processes[name] = client;
	record(`vibeos-mousepad: started ${name} ${args.join(' ')}`);
	return name;
}

// asks the worker of NAME to write its home directory to IndexedDB now
function sync(name) {
	const client = processes[name];
	if(!client)return Promise.reject(new Error(`no process ${name}`));
	const id = ++serial;
	return new Promise((resolve)=>{
		pendingSyncs.set(id, resolve);
		client.worker.postMessage({ type: 'sync', id });
	});
}

async function main() {
	await window.vibeosSplitStarted;
	// the window manager takes over broadway.js before the first surface
	if(wm) {
		const manager = window.parent !== window ? window.parent.vibeosGtkWm : null;
		if(manager == null)throw new Error('?wm=1 needs a vibeOS parent page with window.vibeosGtkWm');
		manager.attach(window);
		record(`vibeos-mousepad: vibeOS is the window manager`);
	}
	await startSession();
	const files = query.has('files') ? query.get('files').split(',').filter(Boolean) : [`${home}/Documents/hello.c`];
	spawnMousepad(files);
	record('vibeos-mousepad: started');
}

window.vibeosMousepad = {
	router,
	processes,
	toplevels,
	spawn: spawnMousepad,
	sync,
	readStoredFile
};
main().catch((err)=>record(`vibeos-mousepad: FAIL ${err && err.stack ? err.stack : err}`));
