import type { PlatformServices } from './platform';
import type { DisplayHost } from './display';
import type { DesktopKeyboardGrab } from './widgets/inputGrab';
import type { GtkDialog } from './widgets/window';
import type {ViewClipboard} from './platform/textClipboard';

export type CloneValue = null | undefined | string | boolean | number | bigint | ArrayBuffer | ArrayBufferView |
	Date | CloneValue[] | { [key: string]: CloneValue } | Map<CloneValue, CloneValue> | Set<CloneValue>;
export interface ProgramMessage { type: string; payload?: CloneValue }
export interface ProgramEnvelope { program: string; message: ProgramMessage; generation?: number }
export interface ProgramBatch { type: 'batch'; messages: ProgramEnvelope[] }
export type ShellCommand = ProgramBatch | { type: 'start' | 'stop'; program: string; generation?: number };
export type ShellEvent = ProgramBatch | { type: 'error'; program: string; message: string };

interface Context {
	id: string;
	send(type: string, payload?: CloneValue): void;
}
export interface WorkerContext extends Context { services: PlatformServices }
export interface ViewContext extends Context {
	// Interactive GTK actions may wait arbitrarily long for a modal reply.
	send(type:string,payload?:CloneValue,waitForUser?:boolean):void;
	root: HTMLElement;
	/** Scope of the owning GTK process, for explicitly detached surfaces. */
	themeScope?:string;
	display?: DisplayHost;
	keyboardGrab?: DesktopKeyboardGrab;
	clipboard?: ViewClipboard;
	// Real WM child frame. A persistent parent remains mounted on child close.
	mountTransient?(dialog: GtkDialog): () => void;
	requestClose(): void;
	/** The frame opened with NativeViewOptions.clientDecorated. */
	clientDecorated?: boolean;
}
export interface WorkerProgram {
	receive(message: ProgramMessage): void | Promise<void>;
	dispose?(): void | Promise<void>;
}
export interface ViewProgram {
	receive(message: ProgramMessage): void | Promise<void>;
	dispose?(): void;
	/** GtkWidget delete-event for the WM close button: true keeps the
	 * window open (a confirmation dialog). ViewContext.requestClose is the
	 * program's own close and does not ask again. */
	deleteEvent?(): boolean;
}
export type WorkerFactory = (context: WorkerContext) => WorkerProgram | Promise<WorkerProgram>;
export type ViewFactory = (context: ViewContext) => ViewProgram;
export interface ShellEndpoint<Incoming, Outgoing> {
	postMessage(message: Outgoing): void;
	addEventListener(type: 'message', listener: (event: MessageEvent<Incoming>) => void): void;
	removeEventListener(type: 'message', listener: (event: MessageEvent<Incoming>) => void): void;
}
interface WorkerInstance {
	ready: Promise<WorkerProgram>;
	queue: Promise<void>;
	active: boolean;
	generation?: number;
}

export class ShellWorker {
	private readonly factories = new Map<string, WorkerFactory>();
	private readonly programs = new Map<string, WorkerInstance>();
	private readonly pending: { envelope: ProgramEnvelope; instance: WorkerInstance }[] = [];
	private scheduled = false;
	private disposed = false;
	private readonly listener = (event: MessageEvent<ShellCommand>) => this.receive(event.data);

	constructor(private readonly endpoint: ShellEndpoint<ShellCommand, ShellEvent>, private readonly services: PlatformServices) {
		endpoint.addEventListener('message', this.listener);
	}

	register(id: string, factory: WorkerFactory): void {
		if (this.factories.has(id)) throw new Error('Duplicate worker program: ' + id);
		this.factories.set(id, factory);
	}

	private error(program: string, error: unknown): void {
		if (!this.disposed) this.endpoint.postMessage({
			type: 'error', program, message: error instanceof Error ? error.message : String(error),
		});
	}

	private send(id: string, instance: WorkerInstance, type: string, payload?: CloneValue): void {
		if (!instance.active || this.disposed) return;
		// Snapshot now, not when the batch is flushed.
		this.pending.push({ envelope: { program: id, generation: instance.generation, message: structuredClone({ type, payload }) }, instance });
		if (this.scheduled) return;
		this.scheduled = true;
		queueMicrotask(() => {
			this.scheduled = false;
			const messages = this.pending.splice(0).filter(entry => entry.instance.active).map(entry => entry.envelope);
			if (!this.disposed && messages.length) this.endpoint.postMessage({ type: 'batch', messages });
		});
	}

	private start(id: string, generation?: number): void {
		if (this.programs.has(id)) return;
		const factory = this.factories.get(id);
		if (!factory) {
			this.error(id, 'Unknown worker program: ' + id);
			return;
		}
		const instance: WorkerInstance = {
			active: true,
			generation,
			ready: Promise.resolve().then(() => factory({
				id, services: this.services, send: (type, payload) => this.send(id, instance, type, payload),
			})),
			queue: Promise.resolve(),
		};
		this.programs.set(id, instance);
		instance.ready.catch(error => {
			if (instance.active) this.error(id, error);
			instance.active = false;
			if (this.programs.get(id) === instance) this.programs.delete(id);
		});
	}

	private stop(id: string, generation?: number): void {
		const instance = this.programs.get(id);
		if (!instance || (generation !== undefined && instance.generation !== generation)) return;
		this.programs.delete(id);
		instance.active = false;
		void (async () => {
			try {
				const program = await instance.ready;
				await instance.queue;
				await program.dispose?.();
			} catch (error) {
				this.error(id, error);
			}
		})();
	}

	private receive(command: ShellCommand): void {
		if (this.disposed) return;
		if (command.type === 'start') this.start(command.program, command.generation);
		else if (command.type === 'stop') this.stop(command.program, command.generation);
		else if (command.type === 'batch') {
			for (const envelope of command.messages) {
				const instance = this.programs.get(envelope.program);
				if (!instance || instance.generation !== envelope.generation) continue;
				const previous = instance.queue;
				instance.queue = (async () => {
					try {
						await previous;
						const program = await instance.ready;
						if (instance.active) await program.receive(envelope.message);
					} catch (error) {
						if (instance.active) this.error(envelope.program, error);
					}
				})();
			}
		}
	}

	dispose(): void {
		this.disposed = true;
		this.endpoint.removeEventListener('message', this.listener);
		for (const id of this.programs.keys()) this.stop(id);
		this.pending.length = 0;
	}
}

interface ViewInstance { program: ViewProgram; active: boolean; generation: number }
export interface FrameScheduler {
	request(callback: FrameRequestCallback): number;
	cancel(handle: number): void;
}
const defaultFrames: FrameScheduler = {
	request: callback => requestAnimationFrame(callback),
	cancel: handle => cancelAnimationFrame(handle),
};

export class ShellHost {
	private readonly factories = new Map<string, ViewFactory>();
	private readonly programs = new Map<string, ViewInstance>();
	private readonly pending: { message: ProgramMessage; instance: ViewInstance; id: string }[] = [];
	private frame: number | undefined;
	private nextGeneration = 1;
	private disposed = false;
	private readonly listener = (event: MessageEvent<ShellEvent>) => this.receive(event.data);

	constructor(
		private readonly endpoint: ShellEndpoint<ShellEvent, ShellCommand>,
		private readonly onError: (id: string, error: unknown) => void = (id, error) => console.error(id, error),
		private readonly frames: FrameScheduler = defaultFrames,
		private readonly display?: DisplayHost,
	) {
		endpoint.addEventListener('message', this.listener);
	}

	register(id: string, factory: ViewFactory): void {
		if (this.factories.has(id)) throw new Error('Duplicate view program: ' + id);
		this.factories.set(id, factory);
	}

	start(id: string, root: HTMLElement): void {
		if (this.disposed) throw new Error('ShellHost is disposed');
		if (this.programs.has(id)) throw new Error('View already started: ' + id);
		const factory = this.factories.get(id);
		if (!factory) throw new Error('Unknown view program: ' + id);
		const initial: ProgramEnvelope[] = [];
		const generation = this.nextGeneration++;
		let ready = false;
		const program = factory({
			id, root, display: this.display,
			requestClose: () => queueMicrotask(() => { if (this.programs.get(id) === instance) this.stop(id); }),
			send: (type, payload) => {
				if (this.disposed || (ready && this.programs.get(id) !== instance)) return;
				const envelope = { program: id, generation, message: { type, payload } };
				if (!ready) initial.push(structuredClone(envelope));
				else this.endpoint.postMessage({ type: 'batch', messages: [envelope] });
			},
		});
		const instance = { program, active: true, generation };
		this.programs.set(id, instance);
		ready = true;
		this.endpoint.postMessage({ type: 'start', program: id, generation });
		if (initial.length) this.endpoint.postMessage({ type: 'batch', messages: initial });
	}

	stop(id: string): void {
		const instance = this.programs.get(id);
		if (!instance) return;
		this.programs.delete(id);
		instance.active = false;
		try {
			instance.program.dispose?.();
		} finally {
			this.endpoint.postMessage({ type: 'stop', program: id, generation: instance.generation });
		}
	}

	private receive(event: ShellEvent): void {
		if (this.disposed) return;
		if (event.type === 'error') {
			this.onError(event.program, event.message);
			return;
		}
		for (const envelope of event.messages) {
			const instance = this.programs.get(envelope.program);
			if (instance && instance.generation === envelope.generation) this.pending.push({ message: envelope.message, instance, id: envelope.program });
		}
		if (this.frame !== undefined || !this.pending.length) return;
		this.frame = this.frames.request(() => {
			this.frame = undefined;
			for (const entry of this.pending.splice(0)) {
				if (!entry.instance.active) continue;
				try {
					const result = entry.instance.program.receive(entry.message);
					if (result) void result.catch(error => this.onError(entry.id, error));
				} catch (error) {
					this.onError(entry.id, error);
				}
			}
		});
	}

	dispose(): void {
		this.disposed = true;
		this.endpoint.removeEventListener('message', this.listener);
		if (this.frame !== undefined) this.frames.cancel(this.frame);
		this.frame = undefined;
		this.pending.length = 0;
		for (const id of this.programs.keys()) this.stop(id);
	}
}
