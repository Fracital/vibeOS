// xfce4-session f6e8535b, xfsm-startup.c:524-765 and xfsm-manager.c:371-451.
// The boot owner starts the shell services. Only saved session clients are
// started here; the launcher and process table are the virtual kernel's.
import type { Launcher, Processes } from '../../vgtk/platform/types';
import type { XfsmProperties } from './xfsm-properties.ts';
import { XfsmManager, ManagerState } from './xfsm-manager.ts';

type StartupServices = { launcher: Pick<Launcher, 'spawn'>; processes: Pick<Processes, 'list'>; env: Readonly<Record<string, string>> };
const STARTUP_TIMEOUT = 8000;
const MAX_RESTART_ATTEMPTS = 5;
export class XfsmStartup {
	private readonly pending = new Map<XfsmProperties, (ok: boolean) => void>();
	private stopped = false;
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	readonly manager: XfsmManager;
	readonly services: StartupServices;
	constructor(manager: XfsmManager, services: StartupServices) {
		this.manager = manager;
		this.services = services;
	}
	private expand(s: string): string {
		return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => this.services.env[a ?? b] ?? '');
	}
	private async spawn(properties: XfsmProperties, command: string[]): Promise<number> {
		return this.services.launcher.spawn(command.map(arg => this.expand(arg)), { cwd: properties.getString('CurrentDirectory') });
	}
	registered(properties: XfsmProperties): void {
		this.pending.get(properties)?.(true);
	}
	private async startProperties(properties: XfsmProperties): Promise<boolean> {
		const command = properties.getStrv('RestartCommand');
		if (!command?.length || !properties.canAutorun() || this.stopped) return false;
		const queue = this.manager.startingProperties;
		queue.push(properties);
		let registered = false;
		let done = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let poll: ReturnType<typeof setTimeout> | undefined;
		let resolve!: (value: boolean) => void;
		const completed = new Promise<boolean>(r => { resolve = r; });
		const finish = (ok: boolean) => {
			if (done) return;
			done = true;
			registered = ok;
			if (timer) { clearTimeout(timer); this.timers.delete(timer); }
			if (poll) { clearTimeout(poll); this.timers.delete(poll); }
			this.pending.delete(properties);
			const i = queue.indexOf(properties);
			if (i !== -1) queue.splice(i, 1);
			resolve(ok);
		};
		this.pending.set(properties, finish);
		try {
			const pid = await this.spawn(properties, command);
			if (pid <= 0) throw Error('Session client did not start');
			properties.pid = pid;
			properties.ownsChild = true;
			if (!done) {
				timer = setTimeout(() => finish(false), STARTUP_TIMEOUT);
				this.timers.add(timer);
				const watch = async () => {
					if (poll) this.timers.delete(poll);
					if (done) return;
					try {
						const procs = await this.services.processes.list();
						if (done) return;
						if (!procs.some(p => p.pid === pid)) {
							properties.pid = -1;
							properties.ownsChild = false;
							finish(false);
							return;
						}
					} catch { /* registration timeout remains authoritative */ }
					if (!done) { poll = setTimeout(() => { void watch(); }, 250); this.timers.add(poll); }
				};
				poll = setTimeout(() => { void watch(); }, 250);
				this.timers.add(poll);
			}
		} catch { finish(false); }
		await completed;
		return registered;
	}
	async failedProperties(properties: XfsmProperties): Promise<void> {
		if (this.stopped || !properties.areUseful()) return;
		const hint = properties.getUchar('RestartStyleHint', 0);
		if (hint === 1) this.manager.restartProperties.push(properties);
		else if (hint === 2) {
			while (!this.stopped && ++properties.restartAttempts <= MAX_RESTART_ATTEMPTS) {
				if (await this.startProperties(properties)) return;
			}
			if (!this.stopped) this.manager.restartProperties.push(properties);
		} else {
			const discard = properties.getStrv('DiscardCommand');
			if (discard?.length) await this.spawn(properties, discard).catch(() => {});
		}
	}
	async restore(autostart?: () => Promise<unknown>): Promise<void> {
		const queue = this.manager.pendingProperties;
		queue.sort((a, b) => a.compare(b));
		while (!this.stopped && queue.length) {
			const priority = queue[0].getUchar('_GSM_Priority', 50);
			const group: XfsmProperties[] = [];
			while (queue[0]?.getUchar('_GSM_Priority', 50) === priority) group.push(queue.shift()!);
			await Promise.all(group.map(async p => {
				if (!p.canAutorun()) return;
				if (!await this.startProperties(p)) await this.failedProperties(p);
			}));
		}
		if (!this.stopped && this.manager.state === ManagerState.Startup) {
			await autostart?.();
			if (!this.stopped && this.manager.state === ManagerState.Startup) this.manager.signalStartupDone();
		}
	}
	dispose(): void {
		this.stopped = true;
		for (const resolve of this.pending.values()) resolve(false);
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
	}
}
