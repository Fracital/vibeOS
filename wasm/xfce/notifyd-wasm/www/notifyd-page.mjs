// vibeOS: upstream xfce4-notifyd live in the browser.
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  workers  the process kernel (proc-kernel.mjs of the xfce4-session port):
//           xfce4-notifyd (org.freedesktop.Notifications), the settings
//           dialog xfce4-notifyd-config, libnotify's notify-send and
//           notify-watch (a GDBus client that prints the server's
//           NotificationClosed and ActionInvoked signals), one Web Worker
//           and one wasm module instance per process. GTK programs get
//           their worker from broadway-split.js, so their windows are on
//           the one display.
//
// The session bus here is GLib's GDBusDaemon, which has no service
// activation, so this page starts xfce4-notifyd the way a session's
// autostart does (xfce4-notifyd.desktop in /etc/xdg/autostart), before any
// client. xfconfd keeps the xfce4-notifyd channel (theme, position, expire
// timeout, ...) in IndexedDB; ?fresh=1 deletes it first.
//
// ?g_debug= and ?gtk_debug= reach every process; ?nowatch=1 skips
// notify-watch; ?nodaemon=1 skips xfce4-notifyd.
import { DBusWasmRouter, startProcess, runProcess } from './dbus-wasm-host.mjs';
import { ProcKernel } from './proc-kernel.mjs';

const { record } = window.vibeosBroadway;
const query = new URLSearchParams(location.search);
const lines = [];
window.vibeosNotifydLog = lines;
const listeners = [];
const log = (text)=>{
	lines.push(text);
	record(text);
	listeners.slice().forEach((l)=>l(text));
};

const home = '/home/xfce';
const configMount = `${home}/.config`;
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

async function startBus() {
	services.bus = startProcess(await factory('gdbus-wasm-bus'), busOptions('gdbus-wasm-bus', ['session']));
	await router.whenBus('session');
	await services.bus.waitFor(/serving wasm:bus=session/);
	services.xfconfd = startProcess(await factory('xfconfd'), busOptions('xfconfd', [], { persist: { mount: configMount, idb: true } }));
	// xfconfd owns org.xfce.Xfconf once xfconf-query gets an answer (an
	// unset property is exit status 1 with xfconfd's own message)
	for(let i = 0; i < 100; i++) {
		const r = await xfconfQuery(['-c', 'xfce4-notifyd', '-l']);
		if(r.code === 0 || /does not exist on channel|Channel .* does not exist/i.test(r.stderr.join('\n'))) {
			log(`notifyd-page: xfconfd ready after ${i + 1} queries`);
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
// module
const kernel = new ProcKernel({
	log,
	dbusRouter: router,
	display,
	sharedRoots: [home, '/tmp'],
	programs: {
		'xfce4-notifyd': { script: 'xfce4-notifyd.js', factory: 'createXfce4Notifyd', display: true },
		'xfce4-notifyd-config': { script: 'xfce4-notifyd-config.js', factory: 'createXfce4NotifydConfig', display: true },
		'notify-send': { script: 'notify-send.js', factory: 'createNotifySend' },
		'notify-watch': { script: 'notify-watch.js', factory: 'createNotifyWatch' }
	}
});

function spawn(argv) {
	return kernel.spawn({ path: argv[0], argv, envp: envp(sessionEnv) });
}

// resolves with the first log line matching re (from now on)
function waitLog(re, ms = 30000) {
	return new Promise((resolve, reject)=>{
		const timer = setTimeout(()=>{
			listeners.splice(listeners.indexOf(check), 1);
			reject(new Error(`timeout waiting for ${re}`));
		}, ms);
		const check = (text)=>{
			const m = text.match(re);
			if(!m)return;
			clearTimeout(timer);
			listeners.splice(listeners.indexOf(check), 1);
			resolve(m);
		};
		listeners.push(check);
	});
}

async function main() {
	if(query.get('fresh') === '1')await deleteDatabase(configMount);
	await window.vibeosSplitStarted;
	await startBus();
	// notify-watch first: it watches the name, so it sees xfce4-notifyd
	// take org.freedesktop.Notifications and asks it for its capabilities
	const ready = waitLog(/notify-watch\[\d+\]: notify-watch: capabilities/, 90000);
	if(query.get('nowatch') !== '1')window.vibeosNotifyd.watchPid = spawn(['notify-watch']);
	if(query.get('nodaemon') !== '1') {
		window.vibeosNotifyd.pid = spawn(['xfce4-notifyd']);
		log(`notifyd-page: started xfce4-notifyd as pid ${window.vibeosNotifyd.pid}`);
	}
	if(query.get('nowatch') !== '1' && query.get('nodaemon') !== '1')await ready;
	log('notifyd-page: started');
}

window.vibeosNotifyd = {
	kernel,
	router,
	services,
	xfconfQuery,
	spawn,
	waitLog,
	lines,
	toplevels: ()=>JSON.parse(window.vibeosDaemon.UTF8ToString(window.vibeosDaemon._broadway_wasm_toplevels_json())),
	pid: 0,
	watchPid: 0
};
main().catch((err)=>{
	log(`notifyd-page: FAIL ${err && err.stack ? err.stack : err}`);
});
