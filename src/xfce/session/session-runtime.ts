// Native session assembly. The shared shell host supplies the virtual
// process kernel and boot environment. No DOM or host OS power calls.
import type { NativePortContext, NativePortHandle, NativePortHost } from '../../vgtk/platform/nativePorts';
import type { SessionActions } from '../../vgtk/platform/types';
import { IceConnection, iceAuthority, type IceStream } from './ice-layer.ts';
import { SmLayer } from './sm-layer.ts';
import { XfsmManager, ManagerState, type ShutdownType } from './xfsm-manager.ts';
import { XfsmSessionStore, sessionFileName } from './xfsm-session-store.ts';
import { createWorker } from './xfsm-logout-dialog.worker.ts';

// Pending vgtk host extension requested in vgtk-api-requests.md. Fail
// before replacing the fallback if the boot adapter does not supply it.
export interface SessionHost extends NativePortHost {
	listenNativeIce(path: string, accept: (info: { id: number; pid: number; hostname: string; port: MessagePort }) => void): Promise<() => void>;
	installSessionEnvironment(env: { SESSION_MANAGER: string; ICEAUTHORITY: string }): Promise<() => void>;
	sessionDisplayName(): Promise<string>;
	virtualSessionActions: SessionActions;
}

export function portStream(port: MessagePort): IceStream {
	let closed = false;
	const data = new Set<(bytes: Uint8Array) => void>();
	const close = new Set<() => void>();
	const finish = (notify: boolean) => {
		if (closed) return;
		closed = true;
		if (notify) port.postMessage({ type: 'close' });
		port.close();
		for (const fn of close) fn();
		data.clear();
		close.clear();
	};
	port.onmessage = event => {
		if (event.data?.type === 'data' && event.data.bytes instanceof Uint8Array) {
			for (const fn of data) fn(event.data.bytes);
		} else if (event.data?.type === 'close') finish(false);
	};
	port.onmessageerror = () => finish(true);
	return {
		send(bytes) { if (!closed) port.postMessage({ type: 'data', bytes }); },
		close() { finish(true); },
		onData(fn) { data.add(fn); return () => { data.delete(fn); }; },
		onClose(fn) { close.add(fn); return () => { close.delete(fn); }; },
	};
}

export async function startSession(host: NativePortHost, ctx: NativePortContext): Promise<NativePortHandle> {
	const sessionHost = host as Partial<SessionHost>;
	if (!sessionHost.listenNativeIce || !sessionHost.installSessionEnvironment ||
		!sessionHost.sessionDisplayName || !sessionHost.virtualSessionActions)
		throw new Error('Native session requires the ICE and virtual session boot adapters');
	const adapter = sessionHost as SessionHost;
	const services = ctx.services;
	const lowLevel = adapter.virtualSessionActions;
	const previousActions = services.session;
	const channel = services.xfconf.channel('xfce4-session');
	const sessionName = await channel.getProperty('/general/SessionName', 'Default') || 'Default';
	const store = new XfsmSessionStore(services.fs, sessionFileName(services.env, await adapter.sessionDisplayName()));
	const cookie = crypto.getRandomValues(new Uint8Array(16));
	const id = crypto.randomUUID();
	const path = '/tmp/.ICE-wasm/' + id;
	const authority = '/tmp/.ICEauthority-' + id;
	const networkId = 'wasm/emscripten:' + path;
	const connections = new Set<IceConnection>();
	let unlisten: (() => void) | undefined;
	let unsetEnv: (() => void) | undefined;
	let authorityWritten = false;
	let showing = false;
	let disposed = false;
	let settleShutdown: ((error?: unknown) => void) | undefined;
	const closeDialog = async () => {
		showing = false;
		await host.closeView();
	};
	const showDialog = async () => {
		if (showing || disposed) return;
		showing = true;
		try { await host.openView({ title: 'Log Out', modal: true, kind: 'popup' }); }
		catch (error) { showing = false; throw error; }
	};
	const manager = new XfsmManager({
		pid: 0,
		storeSession: props => store.storeSession(sessionName, props, [services.windows.getWorkspace()]),
		storeFailed: error => { settleShutdown?.(error); },
		shutdownCancelled: () => { settleShutdown?.(new Error('Session shutdown cancelled')); },
		requestShutdown: () => { void showDialog().catch(error => ctx.send('error', String(error))); },
		quit: type => { void lowLevel.invoke(type).then(() => settleShutdown?.(), error => settleShutdown?.(error)); },
	});
	const sm = new SmLayer(manager);
	const direct: SessionActions = {
		capabilities: () => lowLevel.capabilities(),
		async invoke(action) {
			if (!(await lowLevel.capabilities())[action]) throw new Error('Session action unavailable: ' + action);
			if (action !== 'logout' && action !== 'restart' && action !== 'shutdown') {
				await lowLevel.invoke(action);
				return;
			}
			if (manager.state !== ManagerState.Idle || settleShutdown) throw new Error('Session manager is busy');
			const save = await channel.getProperty('/general/SaveOnExit', false) ?? false;
			await channel.setProperty('/general/SessionName', sessionName);
			await new Promise<void>((resolve, reject) => {
				settleShutdown = error => {
					settleShutdown = undefined;
					if (error) reject(error); else resolve();
				};
				try { manager.saveYourselfGlobal({ saveType: 2, shutdown: true, interactStyle: 2, fast: false }, action as ShutdownType, save); }
				catch (error) { settleShutdown(error); }
			});
		},
	};
	const actions: SessionActions = {
		capabilities: direct.capabilities,
		async invoke(action) {
			if (action === 'logout' && await channel.getProperty('/general/PromptOnLogout', true)) await showDialog();
			else await direct.invoke(action);
		},
	};
	const dialog = createWorker({
		...ctx, services: { ...services, session: direct },
		send(type, payload) {
			ctx.send(type, payload);
			if (type === 'close') void closeDialog().catch(error => ctx.send('error', String(error)));
		},
	});
	const dispose = async () => {
		if (disposed) return;
		disposed = true;
		dialog.dispose?.();
		manager.dispose();
		settleShutdown?.(new Error('Session manager stopped'));
		if (services.session === actions) services.session = previousActions;
		unsetEnv?.();
		unlisten?.();
		for (const connection of connections) connection.close();
		connections.clear();
		if (authorityWritten) await services.fs.unlink(authority);
	};
	try {
		manager.pendingProperties.push(...await store.loadSession(sessionName));
		await services.fs.writeFileAtomic(authority, iceAuthority(networkId, cookie));
		authorityWritten = true;
		unlisten = await adapter.listenNativeIce(path, info => {
			const conn = new IceConnection(portStream(info.port), sm, info.hostname, cookie, () => connections.delete(conn));
			connections.add(conn);
		});
		unsetEnv = await adapter.installSessionEnvironment({ SESSION_MANAGER: networkId, ICEAUTHORITY: authority });
		manager.signalStartupDone();
		services.session = actions;
		return {
			receive: message => dialog.receive(message),
			async launch(argv) {
				if (argv.includes('--halt')) await direct.invoke('shutdown');
				else if (argv.includes('--reboot')) await direct.invoke('restart');
				else if (argv.includes('--logout')) await direct.invoke('logout');
				else if (argv.includes('--suspend')) await direct.invoke('suspend');
				else if (argv.includes('--hibernate')) await direct.invoke('hibernate');
				else if (argv.length === 1) await showDialog();
				else throw new Error('Unsupported session logout arguments');
			},
			dispose,
		};
	} catch (error) {
		await dispose();
		throw error;
	}
}
