// vibeOS: upstream xfce4-appfinder live in the browser.
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  workers  the process kernel (proc-kernel.mjs of the xfce4-session port):
//           xfce4-appfinder and every program it launches, one Web Worker
//           and one wasm module instance per process. GTK programs get
//           their worker from broadway-split.js, so their windows are on
//           the one display.
//
// xfconfd keeps the xfce4-appfinder channel (window size, category pane,
// view options) in IndexedDB. xfce4-appfinder keeps its command history
// and frecency in ~/.cache/xfce4/appfinder and its bookmarks in
// ~/.config/xfce4/appfinder/favorites, plain files in its own file system.
// The kernel shares files under the home directory between processes as
// copies; this page also keeps the kernel's copy in IndexedDB, so a reload
// starts xfce4-appfinder with the files it wrote before. ?fresh=1 deletes
// both stores first.
//
// ?args=a,b passes arguments to the first xfce4-appfinder (default none:
// the expanded window); ?g_debug= and ?gtk_debug= reach every process.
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
const lines = [];
window.vibeosAppfinderLog = lines;
const log = (text)=>{
	lines.push(text);
	record(text);
};

const home = '/home/xfce';
const configMount = `${home}/.config`;
const homeStore = 'vibeos-appfinder-home';
const busEnv = {
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	HOME: home,
	XDG_CONFIG_HOME: configMount,
	XDG_CONFIG_DIRS: '/etc/xdg',
	XDG_DATA_DIRS: '/usr/share',
	LANG: 'C.UTF-8'
};
// the environment a session gives the programs it starts
const sessionEnv = {
	...busEnv,
	USER: 'xfce',
	LOGNAME: 'xfce',
	PATH: '/usr/bin',
	TMPDIR: '/tmp',
	XDG_CACHE_HOME: `${home}/.cache`,
	XDG_DATA_HOME: `${home}/.local/share`,
	XDG_CURRENT_DESKTOP: 'XFCE',
	// FONTCONFIG_PATH: fonts.conf includes conf.d relative to it
	FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
	FONTCONFIG_PATH: '/etc/fonts'
};
if(query.has('g_debug'))sessionEnv.G_DEBUG = query.get('g_debug');
if(query.has('gtk_debug'))sessionEnv.GTK_DEBUG = query.get('gtk_debug');
// xfce4-appfinder takes it out of its environment, so the programs it
// launches do not fill the frame
if(fill)sessionEnv.VIBEOS_FILL_FRAME = '1';
const envp = (env)=>Object.entries(env).map(([k, v])=>`${k}=${v}`);

const router = new DBusWasmRouter();
const factories = new Map();
const services = {};

async function factory(name) {
	if(!factories.has(name)) {
		const mod = await import(new URL(`${name}.mjs`, location.href).href);
		factories.set(name, mod.default);
	}
	return factories.get(name);
}

function busOptions(name, args, extra = {}) {
	return {
		router,
		name,
		wasmUrl: new URL(`${name}.wasm`, location.href).href,
		args,
		env: busEnv,
		onLine: (who, stream, text)=>log(`${who}${stream === 'stderr' ? ' stderr' : ''}: ${text}`),
		...extra
	};
}

async function xfconfQuery(args) {
	return runProcess(await factory('xfconf-query'), busOptions('xfconf-query', args));
}

function deleteDatabase(name) {
	return new Promise((resolve)=>{
		const request = indexedDB.deleteDatabase(name);
		request.onsuccess = request.onerror = request.onblocked = ()=>resolve();
	});
}

// the kernel's shared home files in IndexedDB: one record, path -> bytes
function openHomeStore() {
	return new Promise((resolve, reject)=>{
		const request = indexedDB.open(homeStore, 1);
		request.onupgradeneeded = ()=>request.result.createObjectStore('files');
		request.onsuccess = ()=>resolve(request.result);
		request.onerror = ()=>reject(request.error);
	});
}

let homeDb = null;
let saveTimer = 0;
const homeSaves = [];

async function loadHome(kernel) {
	homeDb = await openHomeStore();
	const files = await new Promise((resolve, reject)=>{
		const request = homeDb.transaction('files').objectStore('files').get('home');
		request.onsuccess = ()=>resolve(request.result || {});
		request.onerror = ()=>reject(request.error);
	});
	Object.entries(files).forEach(([path, bytes])=>kernel.sharedFiles.set(path, new Uint8Array(bytes)));
	log(`appfinder-page: home store: ${Object.keys(files).length} files ${JSON.stringify(Object.keys(files))}`);
}

function saveHome(kernel) {
	if(homeDb == null || saveTimer)return;
	saveTimer = setTimeout(()=>{
		saveTimer = 0;
		const files = {};
		kernel.sharedFiles.forEach((bytes, path)=>{
			files[path] = bytes;
		});
		const tx = homeDb.transaction('files', 'readwrite');
		tx.objectStore('files').put(files, 'home');
		tx.oncomplete = ()=>{
			homeSaves.push({ t: performance.now(), files: Object.keys(files) });
			log(`appfinder-page: saved home store: ${JSON.stringify(Object.keys(files))}`);
		};
		tx.onerror = ()=>log(`appfinder-page: FAIL home store ${tx.error}`);
	}, 100);
}

async function startBus() {
	services.bus = startProcess(await factory('gdbus-wasm-bus'), busOptions('gdbus-wasm-bus', ['session']));
	await router.whenBus('session');
	await services.bus.waitFor(/serving wasm:bus=session/);
	services.xfconfd = startProcess(await factory('xfconfd'), busOptions('xfconfd', [], { persist: { mount: configMount, idb: true } }));
	// xfconfd owns org.xfce.Xfconf once xfconf-query gets an answer (an
	// unset property is exit status 1 with xfconfd's own message)
	for(let i = 0; i < 100; i++) {
		const r = await xfconfQuery(['-c', 'xfce4-appfinder', '-l']);
		if(r.code === 0 || /does not exist on channel|Channel .* does not exist/i.test(r.stderr.join('\n'))) {
			log(`appfinder-page: xfconfd ready after ${i + 1} queries`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not answer');
}

// GTK processes: their worker comes from broadway-split.js, which carries
// the Broadway streams and passes every other message to the kernel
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
		// close its streams so broadwayd destroys its windows
		const client = proc.displayClient;
		if(client && client.worker.onmessage)client.worker.onmessage({ data: { type: 'exit' } });
	}
};

// the process table: program name (the basename the kernel resolves) to
// module. /usr/bin also lists xfce4-about, which has no module here.
const appfinder = { script: 'xfce4-appfinder.js', factory: 'createXfceAppfinder', display: true };
const kernel = new ProcKernel({
	log,
	dbusRouter: router,
	display,
	sharedRoots: [home, '/tmp'],
	programs: {
		'xfce4-appfinder': appfinder,
		xfrun4: appfinder,
		'gtk-client': { script: 'gtk-client.js', factory: 'createGtkClientProcess', display: true }
	}
});
// every file a process hands over also goes to IndexedDB
const syncShared = kernel.syncShared.bind(kernel);
kernel.syncShared = (msg)=>{
	syncShared(msg);
	if(Object.keys(msg.changed || {}).length || (msg.removed || []).length)saveHome(kernel);
};
// a running xfce4-appfinder hands over what it wrote once a second
setInterval(()=>{
	kernel.procs.forEach((proc, pid)=>{
		if(!proc.exited && (proc.name === 'xfce4-appfinder' || proc.name === 'xfrun4'))kernel.collect(pid);
	});
}, 1000);

function spawn(argv) {
	return kernel.spawn({ path: argv[0], argv, envp: envp(sessionEnv) });
}

async function main() {
	if(query.get('fresh') === '1') {
		await deleteDatabase(configMount);
		await deleteDatabase(homeStore);
	}
	await loadHome(kernel);
	await window.vibeosSplitStarted;
	await startBus();
	const args = query.has('args') ? query.get('args').split(',').filter(Boolean) : [];
	const pid = spawn(['xfce4-appfinder', ...args]);
	log(`appfinder-page: started xfce4-appfinder as pid ${pid}`);
	window.vibeosAppfinder.pid = pid;
	log('appfinder-page: started');
}

window.vibeosAppfinder = {
	kernel,
	router,
	services,
	homeSaves,
	xfconfQuery,
	spawn,
	toplevels: ()=>JSON.parse(window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json())),
	pid: 0
};
main().catch((err)=>{
	log(`appfinder-page: FAIL ${err && err.stack ? err.stack : err}`);
});
