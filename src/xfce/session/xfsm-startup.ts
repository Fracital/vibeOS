// xfce4-session f6e8535b, xfsm-startup.c:524-765 and xfsm-manager.c:371-451.
// The session owns the configured failsafe and saved client groups when
// selected. The launcher and process table are the virtual kernel's.
import { spawnWait, type GuestSyncLauncher } from './guest-spawn.ts';
import type { Processes } from '../../vgtk/platform/types';
import type { XfsmProperties } from './xfsm-properties.ts';
import { XfsmManager, ManagerState } from './xfsm-manager.ts';
import type { SessionClientLaunch, SessionClientLauncher, SessionClientLifecycle } from './session-launch-seam.ts';
import { bootMark } from '../../vgtk/platform/bootTrace.ts';

type StartupServices = { launcher: GuestSyncLauncher; processes: Pick<Processes, 'list'>; env: Readonly<Record<string, string>> };
const STARTUP_TIMEOUT = 8000;
const MAX_RESTART_ATTEMPTS = 5;
const RESTART_RESET_TIMEOUT = 5 * 60 * 1000;
export class XfsmStartup {
	private readonly pending = new Map<XfsmProperties, (ok: boolean) => void>();
	private stopped = false;
	private readonly nativeClients = new Map<XfsmProperties, {lifecycle: SessionClientLifecycle; off: () => void}>();
	private failsafe = false;
	private readonly awaitingGuest = new Set<XfsmProperties>();
	private unclaimedRegistrations = 0;
	private readonly childWaits=new Map<number,Promise<number>>();
	private readonly resetTimers = new Map<XfsmProperties, ReturnType<typeof setTimeout>>();
	private readonly timers = new Set<ReturnType<typeof setTimeout>>();
	readonly manager: XfsmManager;
	readonly services: StartupServices;
	private readonly launchSessionClient?: SessionClientLauncher;
	constructor(manager: XfsmManager, services: StartupServices, launchSessionClient?: SessionClientLauncher) {
		this.manager = manager;
		this.services = services;
		this.launchSessionClient = launchSessionClient;
	}
	private expand(s: string): string {
		return s.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => this.services.env[a ?? b] ?? '');
	}
	private async spawn(properties: XfsmProperties, command: string[]): Promise<SessionClientLaunch> {
		const argv = command.map(arg => this.expand(arg));
		const options = {cwd: properties.getString('CurrentDirectory')};
		if (this.launchSessionClient) return this.launchSessionClient(argv, options);
		return {kind:'guest', pid:await this.services.launcher.spawn(argv, options)};
	}
	private waitChild(pid:number):Promise<number>{
		let wait=this.childWaits.get(pid);
		if(wait)return wait;
		if(!this.services.launcher.waitForExit)return Promise.reject(Error('Guest child wait is unavailable'));
		wait=this.services.launcher.waitForExit(pid);
		this.childWaits.set(pid,wait);
		void wait.then(()=>this.childWaits.delete(pid),()=>this.childWaits.delete(pid));
		return wait;
	}
	reregistered(properties:XfsmProperties):void{
		properties.setDefaultChildWatch(this.services.launcher.waitForExit?pid=>this.waitChild(pid):undefined);
	}
	releaseProperties(properties:XfsmProperties):void{
		this.pending.get(properties)?.(false);
		clearTimeout(this.resetTimers.get(properties));
		this.resetTimers.delete(properties);
		properties.free(this.services.launcher.waitForExit?pid=>this.waitChild(pid):undefined);
	}

	registered(properties: XfsmProperties): void {
		bootMark('session:registered:' + (properties.getStrv('RestartCommand')?.[0] ?? '?'));
		const registered = this.pending.get(properties);
		if (registered) registered(true);
		else if (this.failsafe && this.manager.state === ManagerState.Startup) {
			// New clients have new IDs in failsafe mode. As upstream,
			// count registrations within the currently starting group.
			const guest = this.awaitingGuest.values().next().value;
			if (guest) this.pending.get(guest)?.(true);
			else if (this.pending.size) this.unclaimedRegistrations++;
		}
		if (properties.restartAttempts > 0 && !this.resetTimers.has(properties)) {
			const timer = setTimeout(() => {
				properties.restartAttempts = 0;
				this.resetTimers.delete(properties);
			}, RESTART_RESET_TIMEOUT);
			this.resetTimers.set(properties, timer);
		}
	}
	private async startProperties(properties: XfsmProperties): Promise<"registered" | "spawn-failed" | "client-failed"> {
		const command = properties.getStrv('RestartCommand');
		if (!command?.length || !properties.canAutorun() || this.stopped) return 'spawn-failed';
		this.reregistered(properties); // Release any prior startup child watch.
		const queue = this.manager.startingProperties;
		queue.push(properties);
		let registered = false;
		let spawned = false;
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
			this.awaitingGuest.delete(properties);
			const i = queue.indexOf(properties);
			if (i !== -1) queue.splice(i, 1);
			resolve(ok);
		};
		this.pending.set(properties, finish);
		try {
			const launched = await this.spawn(properties, command);
			if (launched.kind === 'native') {
				spawned = true;
				let active = true;
				const off = launched.lifecycle.onExit(() => {
					if (!active) return;
					active = false;
					this.nativeClients.delete(properties);
					if (!done) finish(false);
					else if (registered && !this.stopped) void this.failedProperties(properties);
				});
				if (active && !this.stopped) this.nativeClients.set(properties,{lifecycle:launched.lifecycle,off});
				timer = setTimeout(() => finish(false), STARTUP_TIMEOUT);
				this.timers.add(timer);
				void launched.ready.then(
					() => finish(active && !this.stopped),
					() => finish(false),
				);
				await completed;
				// xfsm_startup_timeout -> xfsm_startup_handle_failed_startup: a client
				// that does not register within STARTUP_TIMEOUT keeps running, the
				// session only stops waiting for it. Stopping a live one here killed the
				// native panel whenever a cold boot took over 8 s (status 0 exit, legacy
				// shell; panel 6-boot gate, boot 4, 2026-12-02). One that already exited
				// or failed to start has nothing left to stop.
				if (!registered && !active) {
					this.nativeClients.delete(properties);
					off();
				}
				return registered ? 'registered' : 'client-failed';
			}
			const pid = launched.pid;
			if (pid <= 0) throw Error('Session client did not start');
			spawned = true;
			properties.pid = pid;
			properties.ownsChild = true;
			// A client can register before the spawn acknowledgement arrives.
			if(done&&registered)this.reregistered(properties);
			if (!done && this.failsafe) {
				this.awaitingGuest.add(properties);
				if (this.unclaimedRegistrations > 0) {
					this.unclaimedRegistrations--;
					finish(true);
				}
			}
			if (!done) {
				timer = setTimeout(() => finish(false), STARTUP_TIMEOUT);
				this.timers.add(timer);
				if(this.services.launcher.waitForExit){
					void this.waitChild(pid).then(()=>{
						if(!done){properties.pid=-1;properties.ownsChild=false;finish(false);}
					},()=>{ /* timeout remains authoritative */ });
				}else{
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
			}
		} catch { finish(false); }
		await completed;
		this.reregistered(properties); // Transfer the child watch on success or timeout.
		return registered ? 'registered' : spawned ? 'client-failed' : 'spawn-failed';
	}
	// Saved discard and shutdown commands are not variable-expanded; they
	// use the saved working directory and SM Environment vector.
	async runCommand(properties: XfsmProperties, command: string[], wait = false): Promise<number> {
		const entries = properties.getStrv('Environment');
		const env = entries ? Object.fromEntries(entries.flatMap(entry => {
			const at = entry.indexOf('=');
			return at > 0 ? [[entry.slice(0, at), entry.slice(at + 1)]] : [];
		})) : undefined;
		const options={cwd:properties.getString('CurrentDirectory'),env};
		return wait ? spawnWait(this.services.launcher,command,options) : this.services.launcher.spawn(command,options);
	}

	async failedProperties(properties: XfsmProperties): Promise<void> {
		if (this.stopped || !properties.areUseful()) {this.releaseProperties(properties);return;}
		clearTimeout(this.resetTimers.get(properties));
		this.resetTimers.delete(properties);
		const hint = properties.getUchar('RestartStyleHint', 0);
		if (hint === 1) this.manager.restartProperties.push(properties);
		else if (hint === 2) {
			while (!this.stopped && ++properties.restartAttempts <= MAX_RESTART_ATTEMPTS) {
				const result = await this.startProperties(properties);
				if (result === 'registered') return;
				if (result === 'spawn-failed') break;
			}
			if (!this.stopped) this.manager.restartProperties.push(properties);
			else this.releaseProperties(properties);
		} else {
			const discard = properties.getStrv('DiscardCommand');
			if (discard?.length) await this.runCommand(properties, discard).catch(() => {});
			this.releaseProperties(properties);
		}
	}
	private isBackgroundDaemon(properties: XfsmProperties): boolean {
		const cmd = properties.getStrv('RestartCommand');
		if (!cmd?.length) return false;
		const base = cmd[0].slice(cmd[0].lastIndexOf('/') + 1).toLowerCase();
		return base === 'thunar' && cmd.includes('--daemon');
	}
	async restore(autostart?: () => Promise<unknown>, failsafe = false, options?: { deferBackground?: boolean }): Promise<void> {
		this.failsafe = failsafe;
		const queue = this.manager.pendingProperties;
		queue.sort((a, b) => a.compare(b));
		const deferBackground = options?.deferBackground === true;
		const deferred: XfsmProperties[] = [];
		if (deferBackground) {
			for (let i = queue.length - 1; i >= 0; i--) {
				if (this.isBackgroundDaemon(queue[i])) deferred.unshift(...queue.splice(i, 1));
			}
			if (!this.stopped && queue.length) {
				const critical = queue.splice(0);
				this.unclaimedRegistrations = 0;
				bootMark('session:group-critical');
				await Promise.all(critical.map(async p => {
					if (!p.canAutorun()) { this.releaseProperties(p); return; }
					const result = await this.startProperties(p);
					bootMark('session:group-' + p.getUchar('_GSM_Priority', 50) + ':' + (p.getStrv('RestartCommand')?.[0] ?? '?') + ':' + result);
					if (result !== 'registered') await this.failedProperties(p);
				}));
			}
		} else {
			while (!this.stopped && queue.length) {
				const priority = queue[0].getUchar('_GSM_Priority', 50);
				this.unclaimedRegistrations = 0;
				const group: XfsmProperties[] = [];
				while (queue[0]?.getUchar('_GSM_Priority', 50) === priority) group.push(queue.shift()!);
				bootMark('session:group-' + priority);
				await Promise.all(group.map(async p => {
					if (!p.canAutorun()) { this.releaseProperties(p); return; }
					const result = await this.startProperties(p);
					bootMark('session:group-' + priority + ':' + (p.getStrv('RestartCommand')?.[0] ?? '?') + ':' + result);
					if (result !== 'registered') await this.failedProperties(p);
				}));
			}
		}
		if (!this.stopped && this.manager.state === ManagerState.Startup) {
			this.failsafe = false;
			this.unclaimedRegistrations = 0;
			if (deferBackground) {
				bootMark('session:autostart-done');
				this.manager.signalStartupDone();
				const bgTimer = setTimeout(() => {
					this.timers.delete(bgTimer);
					if (this.stopped) return;
					void Promise.all([
						...deferred.map(async p => {
							if (this.stopped) return;
							if (!p.canAutorun()) { this.releaseProperties(p); return; }
							const result = await this.startProperties(p);
							if (result !== 'registered') await this.failedProperties(p);
						}),
						Promise.resolve().then(() => autostart?.()),
					]).catch(() => {});
				}, 0);
				this.timers.add(bgTimer);
			} else {
				await autostart?.();
				bootMark('session:autostart-done');
				if (!this.stopped && this.manager.state === ManagerState.Startup) this.manager.signalStartupDone();
			}
		}
	}
	async stopNativeClients(): Promise<void> {
		const clients = [...this.nativeClients.values()];
		this.nativeClients.clear();
		for (const {off} of clients) off();
		await Promise.all(clients.map(({lifecycle}) => lifecycle.stop()));
	}
	dispose(): void {
		this.stopped = true;
		for (const resolve of this.pending.values()) resolve(false);
		for (const timer of this.timers) clearTimeout(timer);
		this.timers.clear();
		for (const timer of this.resetTimers.values()) clearTimeout(timer);
		this.resetTimers.clear();
	}
}
