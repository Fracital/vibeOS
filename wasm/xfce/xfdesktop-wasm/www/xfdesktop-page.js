// vibeOS: upstream xfdesktop live in the browser.
//
// The same split Broadway layout and process kernel as the xfce4-panel page
// (wasm/xfce/xfce-panel-wasm/www/xfce-panel-page.js); each wasm module is a
// process with its own linear memory:
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  workers  the process kernel (proc-kernel.mjs, from session-wasm): every
//           program of its table is a process, one Web Worker and one
//           module instance each (proc-worker.js). xfdesktop is the first;
//           what it launches (xfce_spawn () from garcon's Applications
//           menu) becomes another process through GLib's patched spawn:
//           gtk-client, the GTK demo window. A name outside the table is
//           ENOENT. GTK processes get their worker from broadway-split.js,
//           so their windows share the one display.
//  page     upstream xfconf-query, one module instance per command
//
// xfconfd reads xfce4-desktop.xml (vibeOS defaults: the backdrop image and
// the icon style) as the system channel
// /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-desktop.xml and keeps
// user changes in IndexedDB. ?fresh=1 deletes that store first.
//
// GTK's Broadway backend cannot lower a window (gdk_window_broadway_lower ()
// is empty upstream and the protocol has no such request), so the desktop
// stays below other windows because it is mapped first, as a session
// starts it first, and because broadwayd never raises a DESKTOP type window
// on a click.
import { DBusWasmRouter, startProcess, runProcess } from './dbus-wasm-host.mjs';
import { ProcKernel } from './proc-kernel.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
const mount = '/home/xfce/.config';
const systemChannel = '/etc/xdg/xfce4/xfconf/xfce-perchannel-xml';
// GdkWindowTypeHint
const typeHintDesktop = 7;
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
// the environment of the xfdesktop process; its children inherit it
// through GLib's spawn
const desktopEnv = {
	...env,
	USER: 'xfce',
	LOGNAME: 'xfce',
	TMPDIR: '/tmp',
	XDG_CACHE_HOME: '/home/xfce/.cache',
	// FONTCONFIG_PATH: fonts.conf includes conf.d relative to it
	FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
	FONTCONFIG_PATH: '/etc/fonts'
};
if(query.has('g_debug'))desktopEnv.G_DEBUG = query.get('g_debug');
if(query.has('gtk_debug'))desktopEnv.GTK_DEBUG = query.get('gtk_debug');
const envp = (vars)=>Object.entries(vars).map(([k, v])=>`${k}=${v}`);
const router = new DBusWasmRouter();
const factories = new Map();
const processes = {};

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

function toplevels() {
	const daemon = window.vibeosDaemon;
	return daemon ? JSON.parse(daemon.UTF8ToString(daemon._broadway_wasm_toplevels_json())) : [];
}

async function startSession() {
	if(query.get('fresh') === '1')await clearStore();
	processes.bus = startProcess(await factory('gdbus-wasm-bus'), options('gdbus-wasm-bus', ['session']));
	await router.whenBus('session');
	await processes.bus.waitFor(/serving wasm:bus=session/);

	const defaults = await (await fetch('xfce4-desktop.xml')).text();
	const createXfconfd = await factory('xfconfd');
	processes.xfconfd = startProcess((mod)=>{
		mod.preRun.push(()=>{
			mod.FS.mkdirTree(systemChannel);
			mod.FS.writeFile(`${systemChannel}/xfce4-desktop.xml`, defaults);
		});
		return createXfconfd(mod);
	}, options('xfconfd', [], { persist: { mount, idb: true } }));

	// xfconfd owns org.xfce.Xfconf once it answers
	for(let i = 0; i < 100; i++) {
		const r = await run('xfconf-query', ['-c', 'xfce4-desktop', '-p', '/desktop-icons/style']);
		if(r.code === 0) {
			record(`vibeos-desktop: xfconfd ready, xfce4-desktop /desktop-icons/style=${r.stdout.join('').trim()} (after ${i + 1} queries)`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not serve the xfce4-desktop channel');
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
		// close its streams so broadwayd destroys its windows, as for a
		// process that died
		const client = proc.displayClient;
		if(client && client.worker.onmessage)client.worker.onmessage({ data: { type: 'exit' } });
	}
};

// the programs of this system, the same set as the /usr/bin descriptors in
// the module's file system (build-xfdesktop-wasm.sh)
const kernel = new ProcKernel({
	log: record,
	dbusRouter: router,
	display,
	programs: {
		xfdesktop: { script: 'xfdesktop.js', factory: 'createXfdesktop', display: true },
		'gtk-client': { script: 'gtk-client.js', factory: 'createGtkClient', display: true }
	}
});

function spawnDesktop() {
	const pid = kernel.spawn({ path: 'xfdesktop', argv: ['xfdesktop'], envp: envp(desktopEnv) });
	processes.xfdesktop = pid;
	return pid;
}

async function desktopMapped(timeout) {
	const end = Date.now() + timeout;
	while(Date.now() < end) {
		if(toplevels().some((t)=>t.type_hint === typeHintDesktop && t.visible))return true;
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	return false;
}

async function main() {
	await window.vibeosSplitStarted;
	await startSession();
	const pid = spawnDesktop();
	record(`vibeos-desktop: started xfdesktop as pid ${pid}`);
	if(!await desktopMapped(120000))record('vibeos-desktop: FAIL the desktop window was not mapped in 120 s');
}

window.vibeosDesktop = {
	router,
	kernel,
	processes,
	toplevels,
	xfconfQuery: (args)=>run('xfconf-query', args)
};
main().catch((err)=>record(`vibeos-desktop: FAIL ${err && err.stack ? err.stack : err}`));
