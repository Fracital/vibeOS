// Page-side native session adapter. The shared vgtk host forwards these
// operations over its RPC channel and transfers each accepted MessagePort.
// The kernel is the actual ProcKernel (or its Worker proxy), and sessionEnv
// is the object used by vibeos-session.mjs's spawn(), not a copy.
import type { NativeIceConnection, NativeSessionEnvironment } from '../../vgtk/platform/nativePorts';
import type { Unsubscribe } from '../../vgtk/platform/types';

export interface SessionIceKernel {
	listenNativeIce(path: string, accept: (connection: NativeIceConnection) => void): Unsubscribe | Promise<Unsubscribe>;
}

export function createSessionHostAdapter(kernel: SessionIceKernel, sessionEnv: Record<string, string>) {
	const listeners = new Set<Unsubscribe>();
	let restoreEnv: Unsubscribe | undefined;
	let disposed = false;
	return {
		async listenNativeIce(path: string, accept: (connection: NativeIceConnection) => void): Promise<Unsubscribe> {
			if (disposed) throw Error('Session host is disposed');
			if (!path.startsWith('/tmp/.ICE-wasm/') || path.includes('/../') || path.includes('\0'))
				throw Error('Invalid virtual ICE path');
			const off = await kernel.listenNativeIce(path, accept);
			if (disposed) { off(); throw Error('Session host is disposed'); }
			const unsubscribe = () => { if (listeners.delete(unsubscribe)) off(); };
			listeners.add(unsubscribe);
			return unsubscribe;
		},
		async installSessionEnvironment(env: NativeSessionEnvironment): Promise<Unsubscribe> {
			if (disposed || restoreEnv) throw Error('Native session environment already installed or disposed');
			if (!env.SESSION_MANAGER.startsWith('wasm/emscripten:/tmp/.ICE-wasm/') ||
				!env.ICEAUTHORITY.startsWith('/tmp/.ICEauthority-')) throw Error('Invalid native session environment');
			const old = { SESSION_MANAGER: sessionEnv.SESSION_MANAGER, ICEAUTHORITY: sessionEnv.ICEAUTHORITY };
			Object.assign(sessionEnv, env);
			const undo = () => {
				if (restoreEnv !== undo) return;
				restoreEnv = undefined;
				for (const key of ['SESSION_MANAGER', 'ICEAUTHORITY'] as const) {
					if (sessionEnv[key] !== env[key]) continue;
					if (old[key] === undefined) delete sessionEnv[key];
					else sessionEnv[key] = old[key];
				}
			};
			restoreEnv = undo;
			return undo;
		},
		dispose() {
			if (disposed) return;
			disposed = true;
			restoreEnv?.();
			for (const off of [...listeners]) off();
		},
	};
}
