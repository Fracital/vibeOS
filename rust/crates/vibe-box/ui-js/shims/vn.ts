// The vibeNative host interface (docs/VIBENATIVE_RUNTIME.md) as the vibeBox shims use it: host
// calls are JSON in, JSON out, and the one onmessage hook fans out to per-name listeners.

interface VibeNativeGlobal {
	host(name: string, arg: string): string;
	onmessage: ((name: string, json: string) => void) | null;
	bindSurface(canvas: HTMLCanvasElement, name: string): void;
	openView?(id: string, x: number, y: number, w: number, h: number): void;
	moveView?(id: string, x: number, y: number, w: number, h: number): void;
	closeView?(id: string): void;
	emit?(name: string, json: string): void;
}

declare const vibeNative: VibeNativeGlobal | undefined;

export const native: VibeNativeGlobal | null = typeof vibeNative !== 'undefined' ? vibeNative : null;

export function host<T = unknown>(name: string, arg: unknown = null): T | null {
	if (!native) return null;
	const raw = native.host(name, JSON.stringify(arg));
	if (!raw) return null;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return null;
	}
}

const listeners = new Map<string, Set<(data: any) => void>>();

export function on(name: string, fn: (data: any) => void): () => void {
	let set = listeners.get(name);
	if (!set) {
		set = new Set();
		listeners.set(name, set);
	}
	set.add(fn);
	return () => set?.delete(fn);
}

if (native) {
	native.onmessage = (name: string, json: string) => {
		const set = listeners.get(name);
		if (!set) return;
		let data: unknown = null;
		try {
			data = JSON.parse(json);
		} catch {
			data = json;
		}
		for (const fn of [...set]) {
			try {
				fn(data);
			} catch (err) {
				console.error(`vibeNative ${name}: ${err instanceof Error ? err.stack ?? err.message : err}`);
			}
		}
	};
}
