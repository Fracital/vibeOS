// End-to-end check of the wasm D-Bus session bus with upstream xfconfd,
// upstream xfconf-query and the libxfconf probe. Shared by the Node smoke
// (smoke-dbus-node.mjs) and the browser page (www/index.html).
//
// phase 'first': start the bus and xfconfd on an empty persistent config
//   directory, exercise every client path, then restart xfconfd alone.
// phase 'second': run after everything was torn down (a new Node router or a
//   reloaded page) and checks that the stored settings come back.

import { DBusWasmRouter, startProcess, runProcess, startBusWorker } from './dbus-wasm-host.mjs';

export const SIGINT = 2;
export const SIGTERM = 15;
const CONFIG = '/home/xfce/.config';
const XML_DIR = `${CONFIG}/xfce4/xfconf/xfce-perchannel-xml`;
const TYPED = 'vibeos-test';
const CLI = 'vibeos-cli';

export class Session {
	constructor({ base, persist, onLine, busMode = 'js' }) {
		this.base = base;
		this.busMode = busMode;
		this.persist = persist;
		this.onLine = onLine;
		this.router = new DBusWasmRouter();
		this.factories = new Map();
		this.env = {
			DBUS_SESSION_BUS_ADDRESS: 'wasm:bus=session',
			HOME: '/home/xfce',
			XDG_CONFIG_HOME: CONFIG,
			XDG_CONFIG_DIRS: '/etc/xdg',
			LANG: 'C.UTF-8',
		};
	}

	async factory(name) {
		if (!this.factories.has(name)) {
			const mod = await import(new URL(`${name}.mjs`, this.base).href);
			this.factories.set(name, mod.default);
		}
		return this.factories.get(name);
	}

	async options(name, args, extra) {
		return {
			router: this.router,
			name,
			wasmUrl: new URL(`${name}.wasm`, this.base).href,
			args,
			env: this.env,
			onLine: this.onLine,
			...extra,
		};
	}

	async start(name, args = [], extra = {}) {
		return startProcess(await this.factory(name), await this.options(name, args, extra));
	}

	async run(name, args = []) {
		return runProcess(await this.factory(name), await this.options(name, args, {}));
	}

	async startBus() {
		if (this.busMode === 'js' && typeof Worker !== 'undefined' && typeof document !== 'undefined') {
			const bus = startBusWorker({
				bus: 'session', implementation: 'js', name: 'gdbus-js-bus',
				workerUrl: new URL('dbus-wasm-bus-worker.mjs', this.base).href,
				onLine: this.onLine,
			});
			this.router = bus.router;
			this.bus = { exited: Promise.resolve(0), raise: () => bus.terminate() };
			await bus.ready;
			return bus.waitFor(/serving wasm:bus=session/);
		}
		if (this.busMode === 'js') {
			const { GDBusDaemon } = await import('./gdbus-daemon.mjs');
			const daemon = new GDBusDaemon({ onError: error => this.onLine?.('gdbus-js-bus', 'stderr', String(error.stack ?? error)) });
			const accept = port => daemon.accept(port);
			this.router.registerBus('session', accept);
			const banner = 'GDBusDaemon (JavaScript) serving wasm:bus=session';
			this.onLine?.('gdbus-js-bus', 'stdout', banner);
			let resolve;
			this.bus = {
				exited: new Promise(r => { resolve = r; }),
				raise: () => { this.router.unregisterBus('session', accept); daemon.close(); resolve(0); },
			};
			return banner;
		}
		this.bus = await this.start('gdbus-wasm-bus', ['session']);
		await this.router.whenBus('session');
		return this.bus.waitFor(/serving wasm:bus=session/);
	}

	async startXfconfd() {
		const proc = await this.start('xfconfd', [], { persist: this.persist });
		for (let i = 0; i < 100; i++) {
			const r = await this.run('xfconf-probe', ['names', 'org.xfce.Xfconf']);
			const owner = r.stdout.find((l) => l.startsWith('OWNER org.xfce.Xfconf '));
			if (owner) return { proc, owner: owner.split(' ')[2], tries: i + 1 };
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		throw new Error('xfconfd never acquired org.xfce.Xfconf');
	}
}

export async function runScenario({ base, persist, phase, report, onLine, busMode = 'js' }) {
	const session = new Session({ base, persist, onLine, busMode });
	const check = (ok, text) => report(ok ? 'PASS' : 'FAIL', text);
	const query = (args) => session.run('xfconf-query', args);

	const banner = await session.startBus();
	check(true, `bus: ${banner.replace('gdbus-wasm-bus: ', '')}`);

	if (phase === 'first') {
		const before = await session.run('xfconf-probe', ['names', 'org.xfce.Xfconf']);
		const noOwner = before.stdout.find((l) => l.startsWith('NOOWNER'));
		const ping = before.stdout.find((l) => l.startsWith('PING'));
		check(
			before.code === 0 && /NameHasNoOwner/.test(noOwner ?? '') && /ServiceUnknown/.test(ping ?? ''),
			`bus before xfconfd: ${before.stdout.filter((l) => /^(UNIQUE|NAMES|NOOWNER|PING)/.test(l)).join(' | ')}`,
		);
	}

	const nameWatch = await session.start('xfconf-probe', ['watch-name', 'org.xfce.Xfconf', phase === 'first' ? '4' : '2', '120000']);
	// g_bus_watch_name reports the initial state first: no owner yet
	await nameWatch.waitFor(/^VANISHED org\.xfce\.Xfconf/);
	const daemon = await session.startXfconfd();
	check(true, `xfconfd owns org.xfce.Xfconf as ${daemon.owner} (after ${daemon.tries} GetNameOwner polls)`);
	const after = await session.run('xfconf-probe', ['names', 'org.xfce.Xfconf']);
	check(
		after.stdout.some((l) => l === `PING org.xfce.Xfconf ok`) && after.stdout.some((l) => l.includes('org.xfce.Xfconf')),
		`bus routes to xfconfd: ${after.stdout.filter((l) => /^(NAMES|OWNER|PING)/.test(l)).join(' | ')}`,
	);

	if (phase === 'first') {
		// two subscribers: the libxfconf probe (typed values) and upstream xfconf-query -m
		const watcher = await session.start('xfconf-probe', ['watch', TYPED, '10', '60000']);
		await watcher.waitFor(/^READY /);
		const monitor = await session.start('xfconf-query', ['-c', CLI, '-m', '-v']);
		await monitor.waitFor(/^Start monitoring channel/);

		const set = await session.run('xfconf-probe', ['set-typed', TYPED]);
		check(set.code === 0, `libxfconf set ${set.stdout.filter((l) => l.startsWith('ok ')).length} typed properties (bool, int, uint, uint64, double, string, string list, mixed array, uint16 array, int16 array)`);
		const watchCode = await watcher.exited;
		const signals = watcher.output().filter((l) => l.startsWith('SIGNAL '));
		const distinct = new Set(signals.map((l) => l.split(' ')[2]));
		check(watchCode === 0 && distinct.size === 10, `property-changed delivered to a second libxfconf client: ${distinct.size} properties in ${signals.length} signals`);
		for (const line of signals) report('INFO', `  ${line}`);

		const get = await session.run('xfconf-probe', ['get-typed', TYPED]);
		check(get.code === 0, `libxfconf typed read back: ${get.stdout.filter((l) => l.startsWith('ok ')).length} checks, ${get.stdout.filter((l) => l.startsWith('FAIL ')).join('; ') || 'no failures'}`);
		for (const line of get.stdout.filter((l) => / \/probe\//.test(l))) report('INFO', `  ${line}`);

		// upstream behavior: a single XfconfUint16/XfconfInt16 GValue is sent as 0
		const g16 = await session.run('xfconf-probe', ['uint16-gvalue', 'vibeos-gvalue16']);
		const u16 = await query(['-c', 'vibeos-gvalue16', '-p', '/gvalue16/uint16']);
		const i16 = await query(['-c', 'vibeos-gvalue16', '-p', '/gvalue16/int16']);
		const crit = g16.stderr.filter((l) => /g_value_get_u?int: assertion/.test(l)).length;
		report('NOTE', `upstream libxfconf: xfconf_channel_set_property (XfconfUint16 65000, XfconfInt16 -1234) stored ${u16.stdout[0]} and ${i16.stdout[0]}, client logged ${crit} GLib criticals (g_value_get_uint/int on an Xfconf type)`);
		const q16 = await query(['-c', 'vibeos-gvalue16', '-p', '/cli/uint16', '-n', '-t', 'uint16', '-s', '65000']);
		const q16get = await query(['-c', 'vibeos-gvalue16', '-p', '/cli/uint16']);
		report('NOTE', `upstream xfconf-query -t uint16 -s 65000: exit ${q16.code}, reads back ${q16get.stdout[0]}`);

		const cli = [
			[['-c', CLI, '-p', '/panel/size', '-n', '-t', 'int', '-s', '28'], 0, []],
			[['-c', CLI, '-p', '/panel/size'], 0, ['28']],
			[['-c', CLI, '-p', '/panel/name', '-n', '-t', 'string', '-s', 'Panel 1'], 0, []],
			[['-c', CLI, '-p', '/panel/visible', '-n', '-t', 'bool', '-s', 'true'], 0, []],
			[['-c', CLI, '-p', '/panel/ratio', '-n', '-t', 'double', '-s', '0.5'], 0, []],
			[['-c', CLI, '-p', '/panel/count', '-n', '-t', 'uint64', '-s', '12345678901'], 0, []],
			[['-c', CLI, '-p', '/panel/plugins', '-n', '-a', '-t', 'int', '-s', '1', '-t', 'string', '-s', 'launcher'], 0, []],
			[['-c', CLI, '-p', '/panel/plugins'], 0, ['Value is an array with 2 items:', '', '1', 'launcher']],
			[['-c', CLI, '-p', '/panel/size', '-s', '30'], 0, []],
			[['-c', CLI, '-p', '/panel/name', '-r'], 0, []],
			[['-c', CLI, '-p', '/panel/name'], 1, []],
			[['-c', CLI, '-l', '-v'], 0, null],
		];
		let cliOk = true;
		for (const [args, code, expected] of cli) {
			const r = await query(args);
			const ok = r.code === code && (expected === null || JSON.stringify(r.stdout) === JSON.stringify(expected));
			if (!ok) cliOk = false;
			report(ok ? 'INFO' : 'FAIL', `  xfconf-query ${args.join(' ')} -> exit ${r.code} ${JSON.stringify([...r.stdout, ...r.stderr])}`);
			if (args.includes('-v')) {
				check(r.stdout.some((l) => /^\/panel\/size\s+30$/.test(l)) && !r.stdout.some((l) => l.startsWith('/panel/name')), `property listing after modify and reset: ${r.stdout.map((l) => l.replace(/\s+/g, ' ')).join(', ')}`);
			}
		}
		check(cliOk, 'upstream xfconf-query create, get, typed set, array, modify, reset, list');

		// the perchannel-xml backend lists channels from *.xml files, which it
		// writes 5 s after the last change (WRITE_TIMEOUT)
		const early = await query(['-l']);
		report('NOTE', `xfconf-query -l before the first save: ${JSON.stringify(early.stdout)}`);
		await new Promise((resolve) => setTimeout(resolve, 6000));
		const listed = await query(['-l']);
		check(
			listed.stdout.includes(`  ${CLI}`) && listed.stdout.includes(`  ${TYPED}`),
			`channel listing after the timed save: ${listed.stdout.slice(1).map((l) => l.trim()).join(', ')}`,
		);

		const monitorLines = monitor.output().filter((l) => /^(set|reset): /.test(l));
		check(
			monitorLines.includes('set: /panel/size (28)') && monitorLines.includes('set: /panel/size (30)') && monitorLines.includes('reset: /panel/name'),
			`xfconf-query -m (second subscriber) saw ${monitorLines.length} changes: ${monitorLines.join(', ')}`,
		);
		monitor.raise(SIGINT);
		await monitor.exited;

		// stop xfconfd the way a session manager does; it flushes its XML files
		daemon.proc.raise(SIGTERM);
		const code = await daemon.proc.exited;
		const xml = daemon.proc.readFile(`${XML_DIR}/${TYPED}.xml`) ?? '';
		check(
			code === 0 && xml.includes('<value type="uint" value="65000"/>') && xml.includes('<property name="string" type="string" value="vibeOS ☃ desktop"/>'),
			`xfconfd SIGTERM exit ${code}, ${TYPED}.xml ${xml.length} bytes in the persistent store`,
		);
		const restarted = await session.startXfconfd();
		const again = await session.run('xfconf-probe', ['get-typed', TYPED]);
		const size = await query(['-c', CLI, '-p', '/panel/size']);
		check(again.code === 0 && size.stdout[0] === '30', `xfconfd restart (${restarted.owner}): typed values and /panel/size=${size.stdout[0]} reloaded from XML`);
		const watchNameCode = await nameWatch.exited;
		check(
			watchNameCode === 0,
			`NameOwnerChanged seen by g_bus_watch_name: ${nameWatch.output().filter((l) => /^(APPEARED|VANISHED)/.test(l)).join(', ')}`,
		);
		restarted.proc.raise(SIGTERM);
		await restarted.proc.exited;
	} else {
		await nameWatch.exited;
		const get = await session.run('xfconf-probe', ['get-typed', TYPED]);
		const size = await query(['-c', CLI, '-p', '/panel/size']);
		const plugins = await query(['-c', CLI, '-p', '/panel/plugins']);
		const list = await query(['-l']);
		const xml = daemon.proc.readFile(`${XML_DIR}/${TYPED}.xml`) ?? '';
		check(
			get.code === 0 && size.stdout[0] === '30' && plugins.stdout.join('|') === 'Value is an array with 2 items:||1|launcher',
			`after full restart (${TYPED}.xml ${xml.length} bytes from the persistent store): ${get.stdout.filter((l) => l.startsWith('ok ')).length} typed checks pass, /panel/size=${size.stdout[0]}, channels ${list.stdout.slice(1).map((l) => l.trim()).join(', ')}`,
		);
		daemon.proc.raise(SIGTERM);
		await daemon.proc.exited;
	}
	session.bus.raise(SIGTERM);
	await session.bus.exited;
}
