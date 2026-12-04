// xfconf 4.21.2, xfconfd/main.c integration with the shared native-port host.
// The boot instance starts on the shell Worker before any wasm client calls
// org.xfce.Xfconf; a guest "xfconfd" command runs main () as a native CLI.
import type { NativeCliInvocation, NativeCliResult } from '../../vgtk/platform/cli';
import type { NativeBootProcess, NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import type { Bus, FileSystem, Variant } from '../../vgtk/platform/types';
import type { XfconfTransport } from '../../vgtk/platform/xfconfCache';
import { BusXfconfTransport } from '../../vgtk/platform/xfconfChannel';
import type { XfconfDaemon } from './xfconf-daemon';
import type { DBusPeer, ReadBody } from './xfconf-dbus';
import { guestLockingUser } from './xfconf-locking-utils';
import { readMachineId } from './xfconfd.worker';
import { startXfconfd, type XfconfdInstance, type XfconfdProcess, type XfconfdServices } from './xfconfd-main';

export interface XfconfdHost {
	// The host opens a dedicated DBusClient on the guest session bus.
	connectDBus(): Promise<DBusPeer & { close(): void }>;
	readDBusBody: ReadBody;
}

export interface XfconfdContext {
	argv?: readonly string[];
	pid?: number;
	process?: NativeBootProcess;
	services: {
		fs: FileSystem;
		env: Readonly<Record<string, string>>;
		bus?: Bus;
	};
}

type Change = (channel: string, path: string, value: Variant | undefined) => void;

// The shell's direct client of the boot daemon. Once that daemon has exited
// the shell reaches org.xfce.Xfconf over the bus, like every wasm client.
export class DirectXfconfTransport implements XfconfTransport {
	private live = true;
	private readonly subscriptions = new Set<{ callback: Change; off: () => void }>();
	constructor(private readonly daemon: XfconfDaemon, private readonly bus?: XfconfTransport) {}
	private get target(): XfconfTransport {
		if (this.live) return this.daemon;
		if (!this.bus) throw new Error('xfconfd has exited and no session bus is available');
		return this.bus;
	}
	exited(): void {
		if (!this.live) return;
		this.live = false;
		for (const entry of this.subscriptions) {
			entry.off();
			entry.off = this.bus?.subscribe(entry.callback) ?? (() => {});
		}
	}
	listChannels(): Promise<string[]> { return this.target.listChannels!(); }
	isPropertyLocked(channel: string, path: string): Promise<boolean> { return this.target.isPropertyLocked!(channel, path); }
	get(channel: string, path: string): Promise<Variant | undefined> { return this.target.get(channel, path); }
	getAll(channel: string, base: string): Promise<Record<string, Variant>> { return this.target.getAll(channel, base); }
	set(channel: string, path: string, value: Variant): Promise<void> { return this.target.set(channel, path, value); }
	reset(channel: string, path: string, recursive: boolean): Promise<void> { return this.target.reset(channel, path, recursive); }
	subscribe(callback: Change): () => void {
		const entry = { callback, off: this.live ? this.daemon.subscribe(callback) : this.bus?.subscribe(callback) ?? (() => {}) };
		this.subscriptions.add(entry);
		return () => {
			entry.off();
			this.subscriptions.delete(entry);
		};
	}
}

// g_get_user_name: the guest session runs as the user its environment names.
function services(host: XfconfdHost, fs: FileSystem, env: Readonly<Record<string, string>>): XfconfdServices {
	return {
		fs, readBody: message => host.readDBusBody(message),
		connectDBus: () => host.connectDBus(),
		user: guestLockingUser(env.USER ?? env.LOGNAME ?? 'somebody', fs),
		machineId: () => readMachineId(fs),
	};
}

// The CLI has no host of its own; it shares the boot instance's bus access.
let cliHost: XfconfdHost | undefined;

async function runCli(io: NativeCliInvocation, platform: { fs: FileSystem }): Promise<NativeCliResult> {
	if (!cliHost) {
		await io.stderr(new TextEncoder().encode('xfconfd: the session bus is not available\n'));
		return { code: 1 };
	}
	const proc: XfconfdProcess = {
		pid: io.pid, argv: io.argv, env: io.env,
		stdout: bytes => io.stdout(bytes), stderr: bytes => io.stderr(bytes),
		isatty: fd => io.isatty(fd),
		setSignalDisposition: io.setSignalDisposition ? (signal, disposition) => io.setSignalDisposition!(signal, disposition) : undefined,
		onSignal: handler => io.onSignal(handler),
	};
	const started = await startXfconfd(proc, { ...services(cliHost, platform.fs, io.env), announceOwner: true });
	if ('code' in started) return { code: started.code };
	// SIGKILL: no main loop teardown and no flush.
	const kill = () => { void started.connection.close(); };
	io.signal.addEventListener('abort', kill, { once: true });
	try { return { code: await started.exited }; }
	finally { io.signal.removeEventListener('abort', kill); }
}

export const port = {
	id: 'xfconfd',
	replaces: ['xfconfd'],
	busNames: ['org.xfce.Xfconf'],
	cli: { names: ['xfconfd'], run: (io, platform) => runCli(io, platform) },
	async start(host: XfconfdHost, ctx: XfconfdContext): Promise<{
		transport: XfconfTransport;
		dispose(): Promise<void>;
	}> {
		cliHost = host;
		const { fs, env } = ctx.services;
		const boot = ctx.process;
		const decoder = new TextDecoder();
		const proc: XfconfdProcess = {
			pid: ctx.pid ?? boot?.pid ?? 0, argv: ctx.argv ?? ['xfconfd'], env,
			stdout: bytes => boot ? boot.stdout(bytes) : Promise.resolve(),
			stderr: async bytes => {
				if (boot) await boot.stderr(bytes);
				else console.error(decoder.decode(bytes));
			},
			setSignalDisposition: boot ? (signal, disposition) => boot.setSignalDisposition(signal, disposition) : undefined,
			onSignal: boot ? handler => boot.onSignal(handler) : undefined,
		};
		const started = await startXfconfd(proc, services(host, fs, env));
		if ('code' in started) throw new Error('Native xfconfd exited with status ' + started.code);
		const instance: XfconfdInstance = started;
		if (!await instance.connection.acquired) {
			instance.quit();
			await instance.exited;
			throw new Error('Native xfconfd did not take org.xfce.Xfconf on the session bus');
		}
		const transport = new DirectXfconfTransport(instance.daemon, ctx.services.bus ? new BusXfconfTransport(ctx.services.bus) : undefined);
		let disposing = false;
		// Idle shutdown, a lost name or a signal ends main (); the kernel then
		// reaps the process like the wasm daemon's exit.
		void instance.stopping.then(() => transport.exited());
		void instance.exited.then(async code => {
			if (!disposing) await boot?.exit(code);
		}).catch(console.error);
		return {
			transport,
			async dispose() {
				disposing = true;
				transport.exited();
				instance.quit();
				await instance.exited;
			},
		};
	},
} satisfies NativePortDescriptor;
export default port;
