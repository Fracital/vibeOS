// vibeOS: upstream xfce4-session live in the browser, with a GTK program
// that registers through libxfce4ui's XfceSMClient as the session client.
// A copy of wasm/xfce/session-wasm/www/session-page.mjs; what differs is the
// program table (xfce-smclient-test) and the vibeOS layer of the channel
// (smclient-session.xml).
//
//  page     broadwayd.wasm and upstream broadway.js (broadway-split.js),
//           gdbus-wasm-bus (GLib's GDBusDaemon at wasm:bus=session) and
//           upstream xfconfd, through dbus-wasm-host.mjs
//  workers  the process kernel (proc-kernel.mjs): xfce4-session, iceauth,
//           xfce-smclient-test and xfce4-session-logout, one Web
//           Worker and one wasm module instance per process. GTK programs
//           get their worker from broadway-split.js, so their windows are
//           on the one display.
//
// xfconfd serves the xfce4-session channel from two system layers:
// upstream's settings/xfce4-session.xml in /etc/xdg and the vibeOS minimal
// session (smclient-session.xml) in /etc/xdg/vibeos, which comes first in
// XDG_CONFIG_DIRS.
import { DBusWasmRouter, startProcess, runProcess } from './dbus-wasm-host.mjs';
import { ProcKernel } from './proc-kernel.mjs';

const { record } = window.vibeosBroadway;
const lines = [];
window.vibeosSessionLog = lines;
const log = (text)=>{
	lines.push(text);
	record(text);
};

const home = '/home/xfce';
const channelDir = 'xfce4/xfconf/xfce-perchannel-xml';
const xdgConfigDirs = '/etc/xdg/vibeos:/etc/xdg';
const busEnv = {
	DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
	HOME: home,
	XDG_CONFIG_HOME: `${home}/.config`,
	XDG_CONFIG_DIRS: xdgConfigDirs,
	XDG_DATA_DIRS: '/usr/share',
	LANG: 'C.UTF-8'
};
// the environment of the session leader; xfce4-session adds SESSION_MANAGER
// for the programs it starts
const sessionEnv = {
	...busEnv,
	USER: 'xfce',
	LOGNAME: 'xfce',
	PATH: '/usr/bin',
	TMPDIR: '/tmp',
	XDG_CACHE_HOME: `${home}/.cache`,
	XDG_CURRENT_DESKTOP: 'XFCE',
	FONTCONFIG_FILE: '/etc/fonts/fonts.conf',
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

	const upstream = await (await fetch('xfce4-session.xml')).text();
	const vibeos = await (await fetch('smclient-session.xml')).text();
	const createXfconfd = await factory('xfconfd');
	services.xfconfd = startProcess((mod)=>{
		mod.preRun.push(()=>{
			mod.FS.mkdirTree(`/etc/xdg/${channelDir}`);
			mod.FS.writeFile(`/etc/xdg/${channelDir}/xfce4-session.xml`, upstream);
			mod.FS.mkdirTree(`/etc/xdg/vibeos/${channelDir}`);
			mod.FS.writeFile(`/etc/xdg/vibeos/${channelDir}/xfce4-session.xml`, vibeos);
		});
		return createXfconfd(mod);
	}, busOptions('xfconfd', []));

	for(let i = 0; i < 100; i++) {
		const r = await xfconfQuery(['-c', 'xfce4-session', '-p', '/general/FailsafeSessionName']);
		if(r.code === 0 && r.stdout.join('').trim() === 'vibeOS') {
			const upstreamCount = await xfconfQuery(['-c', 'xfce4-session', '-p', '/sessions/Failsafe/Count']);
			log(`session-page: xfconfd ready: /general/FailsafeSessionName=vibeOS (vibeOS layer), /sessions/Failsafe/Count=${upstreamCount.stdout.join('').trim()} (upstream layer), after ${i + 1} queries`);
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
		// the same path as a worker that reports its exit to the display:
		// close its streams so broadwayd destroys its windows
		const client = proc.displayClient;
		if(client && client.worker.onmessage)client.worker.onmessage({ data: { type: 'exit' } });
	}
};

const kernel = new ProcKernel({
	log,
	dbusRouter: router,
	display,
	programs: {
		'xfce4-session': { script: 'xfce4-session.js', factory: 'createXfce4Session', display: true },
		'xfce4-session-logout': { script: 'xfce4-session-logout.js', factory: 'createXfce4SessionLogout', display: true },
		'xfce-smclient-test': { script: 'xfce-smclient-test.js', factory: 'createXfceSmclientTest', display: true },
		iceauth: { script: 'iceauth.js', factory: 'createIceauth' }
	}
});

function logout(args = []) {
	return kernel.spawn({ path: 'xfce4-session-logout', argv: ['xfce4-session-logout', ...args], envp: envp(sessionEnv) });
}

async function main() {
	await window.vibeosSplitStarted;
	await startBus();
	const pid = kernel.spawn({ path: 'xfce4-session', argv: ['xfce4-session'], envp: envp(sessionEnv) });
	log(`session-page: started xfce4-session as pid ${pid}`);
	window.vibeosSession.pid = pid;
	const status = await kernel.exited(pid);
	log(`session-page: xfce4-session exited with wait status ${status}`);
	window.vibeosSession.done = { status };
}

window.vibeosSession = { kernel, router, services, xfconfQuery, logout, pid: 0, done: null };
main().catch((err)=>{
	log(`session-page: FAIL ${err && err.stack ? err.stack : err}`);
	window.vibeosSession.done = { error: String(err) };
});
