// xfconf 4.21.2, xfconfd/xfconf-lifecycle-manager.c.
// GPL-2.0-only, copyright 2009 Jannis Pohlmann.
// The GMutex is not needed: JS runs the GMainLoop callbacks one at a time.
// The "shutdown" signal becomes the onShutdown callback list.

export const shutdownTimeoutSeconds = 300;

type Timer = ReturnType<typeof setTimeout>;
export interface LifecycleClock {
	setTimeout(callback: () => void, ms: number): Timer;
	clearTimeout(id: Timer): void;
}

export class XfconfLifecycleManager {
	private timeoutId: Timer | undefined;
	private useCount = 0;
	private shutdownEmitted = false;
	private readonly shutdown = new Set<() => void>();

	constructor(private readonly clock: LifecycleClock = globalThis) {}

	onShutdown(callback: () => void): () => void {
		this.shutdown.add(callback);
		return () => { this.shutdown.delete(callback); };
	}

	get emitted(): boolean { return this.shutdownEmitted; }

	// g_timeout_add_seconds returns TRUE to reschedule while the daemon is in use.
	private schedule(): void {
		this.timeoutId = this.clock.setTimeout(() => this.timeout(), shutdownTimeoutSeconds * 1000);
	}

	private timeout(): void {
		if (this.useCount > 0) {
			this.schedule();
			return;
		}
		this.timeoutId = undefined;
		for (const callback of [...this.shutdown]) callback();
		// Upstream sets the flag after emitting "shutdown".
		this.shutdownEmitted = true;
	}

	start(): void {
		if (this.timeoutId !== undefined) return;
		this.schedule();
	}

	keepAlive(): void {
		// Once shutdown has been emitted nothing can prevent it.
		if (this.shutdownEmitted) return;
		if (this.timeoutId !== undefined) this.clock.clearTimeout(this.timeoutId);
		this.schedule();
	}

	incrementUseCount(): void { this.useCount++; }

	decrementUseCount(): void {
		if (this.useCount > 0) this.useCount--;
	}

	// g_object_unref of the manager in main (): the timeout source is
	// not removed by finalize, but the process exits right after.
	dispose(): void {
		if (this.timeoutId !== undefined) this.clock.clearTimeout(this.timeoutId);
		this.timeoutId = undefined;
		this.shutdown.clear();
	}
}
