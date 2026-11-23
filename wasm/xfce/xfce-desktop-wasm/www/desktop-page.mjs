// vibeOS: the native desktop, upstream xfce4-session with upstream
// xfce4-panel as its session client, live in the browser.
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  workers  the process kernel (proc-kernel.mjs): xfce4-session is its
//           first process; it starts the vibeOS failsafe session
//           (vibeos-desktop-session.xml): xfce4-panel, which registers over
//           D-Bus, and an XSMP client. What the panel launches becomes a
//           process too (xfce4-about, xfce4-session-logout, a second
//           xfce4-panel for --preferences). One Web Worker and one wasm
//           module instance per process; GTK programs get their worker from
//           broadway-split.js, so their windows share the one display.
//
// xfconfd serves the panel's default layout (xfce4-panel's own
// migrate/default.xml, configver 2) and the xfce4-session channel from two
// layers: upstream's settings/xfce4-session.xml in /etc/xdg and the vibeOS
// session in /etc/xdg/vibeos, which comes first in XDG_CONFIG_DIRS. Nothing
// is persisted: every load is a new login.
import { DBusWasmRouter, startProcess, runProcess } from './dbus-wasm-host.mjs';
import { ProcKernel } from './proc-kernel.mjs';

const { record } = window.vibeosBroadway;
const lines = [];
window.vibeosDesktopLog = lines;
const log = (text)=>{
	lines.push(text);
	record(text);
};

const home = '/home/xfce';
const channelDir = 'xfce4/xfconf/xfce-perchannel-xml';
const busEnv = {
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	HOME: home,
	XDG_CONFIG_HOME: `${home}/.config`,
	XDG_CONFIG_DIRS: '/etc/xdg/vibeos:/etc/xdg',
	XDG_DATA_DIRS: '/usr/share',
	LANG: 'C.UTF-8'
};
// the environment of the session leader; xfce4-session adds SESSION_MANAGER
// for the programs it starts, which inherit the rest
const sessionEnv = {
	...busEnv,
	USER: 'xfce',
	LOGNAME: 'xfce',
	PATH: '/usr/bin',
	TMPDIR: '/tmp',
	XDG_CACHE_HOME: `${home}/.cache`,
	XDG_CURRENT_DESKTOP: 'XFCE',
	// FONTCONFIG_PATH: fonts.conf includes conf.d relative to it
	FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
	FONTCONFIG_PATH: '/etc/fonts',
	XFSM_VERBOSE: '1'
};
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

function busOptions(name, args) {
	return {
		router,
		name,
		wasmUrl: new URL(`${name}.wasm`, location.href).href,
		args,
		env: busEnv,
		onLine: (who, stream, text)=>log(`${who}${stream === 'stderr' ? ' stderr' : ''}: ${text}`)
	};
}

async function xfconfQuery(args) {
	return runProcess(await factory('xfconf-query'), busOptions('xfconf-query', args));
}

async function startBus() {
	services.bus = startProcess(await factory('gdbus-wasm-bus'), busOptions('gdbus-wasm-bus', ['session']));
	await router.whenBus('session');
	await services.bus.waitFor(/serving wasm:bus=session/);

	const [panel, upstream, vibeos] = await Promise.all(['xfce4-panel-default.xml', 'xfce4-session.xml', 'vibeos-desktop-session.xml']
		.map(async (file)=>(await fetch(file)).text()));
	const createXfconfd = await factory('xfconfd');
	services.xfconfd = startProcess((mod)=>{
		mod.preRun.push(()=>{
			mod.FS.mkdirTree(`/etc/xdg/${channelDir}`);
			mod.FS.writeFile(`/etc/xdg/${channelDir}/xfce4-panel.xml`, panel);
			mod.FS.writeFile(`/etc/xdg/${channelDir}/xfce4-session.xml`, upstream);
			mod.FS.mkdirTree(`/etc/xdg/vibeos/${channelDir}`);
			mod.FS.writeFile(`/etc/xdg/vibeos/${channelDir}/xfce4-session.xml`, vibeos);
		});
		return createXfconfd(mod);
	}, busOptions('xfconfd', []));

	const read = async (channel, property)=>{
		const r = await xfconfQuery(['-c', channel, '-p', property]);
		return r.code === 0 ? r.stdout.join('').trim() : null;
	};
	for(let i = 0; i < 100; i++) {
		if(await read('xfce4-session', '/general/FailsafeSessionName') === 'vibeOS') {
			const count = await read('xfce4-session', '/sessions/vibeOS/Count');
			const configver = await read('xfce4-panel', '/configver');
			log(`desktop-page: xfconfd ready: xfce4-session /general/FailsafeSessionName=vibeOS (vibeOS layer, ${count} clients), xfce4-panel /configver=${configver}, after ${i + 1} queries`);
			return;
		}
		await new Promise((resolve)=>setTimeout(resolve, 100));
	}
	throw new Error('xfconfd did not serve the xfce4-session channel');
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

// the programs of this system: the panel's /usr/bin descriptors
// (xfce4-panel, xfce4-about, xfce4-session-logout) and the session's own
// helpers (iceauth, the XSMP client of the vibeOS session)
const kernel = new ProcKernel({
	log,
	dbusRouter: router,
	display,
	programs: {
		'xfce4-session': { script: 'xfce4-session.js', factory: 'createXfce4Session', display: true },
		'xfce4-session-logout': { script: 'xfce4-session-logout.js', factory: 'createXfce4SessionLogout', display: true },
		'xfce4-panel': { script: 'xfce4-panel.js', factory: 'createXfcePanel', display: true },
		'xfce4-about': { script: 'xfce4-about.js', factory: 'createXfce4About', display: true },
		'xsmp-client': { script: 'xsmp-client.js', factory: 'create_xsmp_client' },
		iceauth: { script: 'iceauth.js', factory: 'createIceauth' }
	}
});

async function main() {
	await window.vibeosSplitStarted;
	await startBus();
	const pid = kernel.spawn({ path: 'xfce4-session', argv: ['xfce4-session'], envp: envp(sessionEnv) });
	log(`desktop-page: started xfce4-session as pid ${pid}`);
	window.vibeosDesktop.pid = pid;
	const status = await kernel.exited(pid);
	log(`desktop-page: xfce4-session exited with wait status ${status}`);
	window.vibeosDesktop.done = { status };
}

window.vibeosDesktop = { kernel, router, services, xfconfQuery, pid: 0, done: null };
main().catch((err)=>{
	log(`desktop-page: FAIL ${err && err.stack ? err.stack : err}`);
	window.vibeosDesktop.done = { error: String(err) };
});
