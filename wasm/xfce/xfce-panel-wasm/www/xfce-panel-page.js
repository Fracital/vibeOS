// vibeOS: upstream xfce4-panel live in the browser.
//
// This page runs four kinds of separately loaded wasm modules, each a
// process with its own linear memory:
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  workers  the process kernel (proc-kernel.mjs, from session-wasm): every
//           program of its table is a process, one Web Worker and one
//           module instance each (proc-worker.js). xfce4-panel is the
//           first; what it launches (xfce_spawn () from the Applications
//           Menu, the action buttons) becomes another process through
//           GLib's patched spawn: a second xfce4-panel for
//           "xfce4-panel --preferences", which asks the running one over
//           D-Bus, xfce4-about, xfce4-session-logout. A name outside the
//           table is ENOENT. GTK processes get their worker from
//           broadway-split.js, so their windows share the one display.
//  worker   gtk-client.wasm, a plain GTK window for the tasklist (started by
//           the page, not a process of the kernel)
//  page     upstream xfconf-query, one module instance per command
//
// xfconfd reads the panel's own default layout (xfce4-panel's
// migrate/default.xml, configver 2) as the system channel
// /etc/xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-panel.xml, the way
// distributions ship panel defaults, and keeps user changes in IndexedDB.
// ?fresh=1 deletes that store first.
import { DBusWasmRouter, startProcess, runProcess } from './dbus-wasm-host.mjs';
import { ProcKernel } from './proc-kernel.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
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
// the environment of the panel process; its children inherit it through
// GLib's spawn
const panelEnv = {
	...env,
	USER: 'xfce',
	LOGNAME: 'xfce',
	TMPDIR: '/tmp',
	XDG_CACHE_HOME: '/home/xfce/.cache',
	// FONTCONFIG_PATH: fonts.conf includes conf.d relative to it
	FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
	FONTCONFIG_PATH: '/etc/fonts',
	PANEL_DEBUG: query.get('panel_debug') || ''
};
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

async function startSession() {
	if(query.get('fresh') === '1')await clearStore();
	processes.bus = startProcess(await factory('gdbus-wasm-bus'), options('gdbus-wasm-bus', ['session']));
	await router.whenBus('session');
	await processes.bus.waitFor(/serving wasm:bus=session/);

	const defaults = await (await fetch('xfce4-panel-default.xml')).text();
	const createXfconfd = await factory('xfconfd');
	processes.xfconfd = startProcess((mod)=>{
		mod.preRun.push(()=>{
			mod.FS.mkdirTree(systemChannel);
			mod.FS.writeFile(`${systemChannel}/xfce4-panel.xml`, defaults);
		});
		return createXfconfd(mod);
	}, options('xfconfd', [], { persist: { mount, idb: true } }));

	// xfconfd owns org.xfce.Xfconf once it answers; configver comes from
	// the system channel
	for(let i = 0; i < 100; i++) {
		const r = await run('xfconf-query', ['-c', 'xfce4-panel', '-p', '/configver']);
		if(r.code === 0 && r.stdout.includes('2')) {
			record(`vibeos-panel: xfconfd ready, xfce4-panel /configver=2 from the system channel (after ${i + 1} queries)`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not serve the xfce4-panel channel');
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
// the panel's file system (build-xfce-panel-wasm.sh)
const kernel = new ProcKernel({
	log: record,
	dbusRouter: router,
	display,
	programs: {
		'xfce4-panel': { script: 'xfce4-panel.js', factory: 'createXfcePanel', display: true },
		'xfce4-about': { script: 'xfce4-about.js', factory: 'createXfce4About', display: true },
		'xfce4-session-logout': { script: 'xfce4-session-logout.js', factory: 'createXfce4SessionLogout', display: true }
	}
});

function spawnPanel() {
	const pid = kernel.spawn({ path: 'xfce4-panel', argv: ['xfce4-panel'], envp: envp(panelEnv) });
	processes.panel = pid;
	return pid;
}

function spawnDemo() {
	return window.vibeosSpawn('Demo', ['--title', 'GTK demo window', '--x', '220', '--y', '160']);
}

async function main() {
	await window.vibeosSplitStarted;
	await startSession();
	if(query.get('demo') !== '0')spawnDemo();
	const pid = spawnPanel();
	record(`vibeos-panel: started xfce4-panel as pid ${pid}`);
}

window.vibeosPanel = {
	router,
	kernel,
	processes,
	xfconfQuery: (args)=>run('xfconf-query', args),
	spawnDemo
};
main().catch((err)=>record(`vibeos-panel: FAIL ${err && err.stack ? err.stack : err}`));
