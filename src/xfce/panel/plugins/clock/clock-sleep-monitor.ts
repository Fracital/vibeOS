// xfce4-panel e801d6e2, plugins/clock/clock-sleep-monitor.c.
// Copyright (C) 2022 Christian Henz <chrhenz@gmx.de>.
// GPL-2.0-or-later. Sleep monitors emit woke-up so every ClockTimeTimeout
// resyncs at once after a suspend.
import { GObject } from '../../../../vgtk/object.ts';
import type { Bus, BusSignal } from '../../../../vgtk/platform/types.ts';

type Unsubscribe = () => void;

// base class: provides the woke-up signal (clock_sleep_monitor_class_init)
export class ClockSleepMonitor extends GObject {
	// clock_sleep_monitor_init
	constructor() {
		super();
	}

	// begin watching; monitors are created before the plugin is started
	start(): void {}

	// clock_sleep_monitor_finalize
	finalize(): void {
		this.dispose();
	}
}

export interface SleepMonitorHost {
	// the guest system bus; absent when the session publishes none
	systemBus?: Pick<Bus, 'call' | 'subscribe'>;
	fs?: { stat(path: string): Promise<unknown> };
	debug?: (message: string) => void;
}

interface DBusProxy {
	name: string;
	unsubscribe: Unsubscribe;
}

// ClockSleepDBusMonitor: logind or ConsoleKit PrepareForSleep
export class ClockSleepDBusMonitor extends ClockSleepMonitor {
	proxy?: DBusProxy;

	// clock_sleep_dbus_monitor_init
	constructor() {
		super();
	}

	// clock_sleep_dbus_monitor_finalize
	override finalize(): void {
		this.proxy?.unsubscribe();
		this.proxy = undefined;
		super.finalize();
	}

	// on_prepare_sleep_signal
	onPrepareSleepSignal(signal: Pick<BusSignal, 'member' | 'signature' | 'args'>, critical: (message: string) => void = console.error): void {
		if (signal.member !== 'PrepareForSleep') return;
		if (signal.signature !== 'b' || typeof signal.args[0] !== 'boolean') {
			critical('unexpected format string: (' + signal.signature + ')');
			return;
		}
		const goingToSleep = signal.args[0];
		if (!goingToSleep) this.emit('woke-up');
	}

	// proxy_ready, after g_dbus_proxy_new_for_bus resolved the name owner
	proxyReady(name: string, owner: string | null, subscribe: () => Unsubscribe, debug: (message: string) => void): void {
		if (this.proxy) {
			debug('dropping proxy for ' + name);
			return;
		}
		if (owner === null) {
			debug('d-bus service ' + name + ' not active');
			return;
		}
		debug('keeping proxy for ' + name);
		this.proxy = { name, unsubscribe: subscribe() };
	}
}

const sleepServices = [
	['org.freedesktop.login1', '/org/freedesktop/login1', 'org.freedesktop.login1.Manager'],
	['org.freedesktop.ConsoleKit', '/org/freedesktop/ConsoleKit/Manager', 'org.freedesktop.ConsoleKit.Manager'],
] as const;

async function newProxyForBus(monitor: ClockSleepDBusMonitor, host: SleepMonitorHost, service: typeof sleepServices[number], debug: (message: string) => void): Promise<void> {
	const [name, path, interfaceName] = service;
	const bus = host.systemBus;
	if (!bus) {
		debug('could not get proxy: no system bus');
		return;
	}
	let owner: string | null = null;
	try {
		const [result] = await bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetNameOwner', 's', [name]);
		owner = typeof result === 'string' ? result : null;
	} catch {
		owner = null;
	}
	monitor.proxyReady(name, owner, () => bus.subscribe({ sender: name, path, interfaceName }, signal => monitor.onPrepareSleepSignal(signal)), debug);
}

// clock_sleep_dbus_monitor_create. The guest has neither logind nor
// ConsoleKit, so in vibeOS this monitor normally keeps no proxy.
export function clockSleepDBusMonitorCreate(host: SleepMonitorHost = {}): ClockSleepMonitor {
	const debug = host.debug ?? (() => {});
	debug('trying to instantiate d-bus sleep monitor');
	const monitor = new ClockSleepDBusMonitor();
	void (async () => {
		let logind = false;
		try {
			await host.fs?.stat('/run/systemd/seats/');
			logind = !!host.fs;
		} catch {
			logind = false;
		}
		if (!logind) debug('logind not running');
		else await newProxyForBus(monitor, host, sleepServices[0], debug);
		await newProxyForBus(monitor, host, sleepServices[1], debug);
	})();
	return monitor;
}

// vibeOS host suspend: a browser tab or host that slept moves the wall
// clock against the monotonic clock. This is the browser counterpart of
// PrepareForSleep(false); it also catches a host clock change.
export class ClockSleepHostMonitor extends ClockSleepMonitor {
	private timer?: ReturnType<typeof setInterval>;
	private offset: number;

	constructor(private readonly wall: () => number = () => Date.now(), private readonly monotonic: () => number = () => performance.now(), private readonly period = 5000, private readonly threshold = 2000) {
		super();
		this.offset = wall() - monotonic();
	}

	override start(): void {
		if (this.timer !== undefined) return;
		this.offset = this.wall() - this.monotonic();
		this.timer = setInterval(() => this.check(), this.period);
	}

	check(): void {
		const offset = this.wall() - this.monotonic();
		const jumped = Math.abs(offset - this.offset) > this.threshold;
		this.offset = offset;
		if (jumped) this.emit('woke-up');
	}

	override finalize(): void {
		clearInterval(this.timer);
		super.finalize();
	}
}

export type SleepMonitorFactory = (host: SleepMonitorHost) => ClockSleepMonitor | undefined;

// factory registration: collect available implementations in order. The
// D-Bus monitor always instantiates, so the host monitor comes first.
export const sleepMonitorFactories: SleepMonitorFactory[] = [
	() => typeof performance === 'undefined' ? undefined : new ClockSleepHostMonitor(),
	clockSleepDBusMonitorCreate,
];

// clock_sleep_monitor_create
export function clockSleepMonitorCreate(host: SleepMonitorHost = {}, factories = sleepMonitorFactories): ClockSleepMonitor | undefined {
	let monitor: ClockSleepMonitor | undefined;
	for (let i = 0; monitor === undefined && i < factories.length; i++) monitor = factories[i](host);
	if (monitor === undefined && factories.length) host.debug?.('could not instantiate a sleep monitor');
	return monitor;
}
