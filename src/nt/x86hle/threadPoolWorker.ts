// Dedicated ES module Web Worker entry point for Win32ThreadPool and Win32ThreadManager.
// Attaches directly to shared WebAssembly.Memory, futex slots, WaitOnAddress buckets, and
// a per-worker SyscallMailbox to run Win32 work items and guest x86-32 threads off the main thread.

import { CALLBACK_RETURN_SENTINEL, X86Cpu } from './cpu';
import { GuestMemory, HLE_THUNK_BASE, HLE_THUNK_STRIDE } from './memory';
import { SyscallMailbox, Win32ThreadPool } from './threading';

export interface WorkerInitMessage {
	type: 'init';
	workerId: number;
	processorCount: number;
	wasmMemory: WebAssembly.Memory;
	futexBuffer: SharedArrayBuffer | ArrayBuffer;
	waitBucketBuffer: SharedArrayBuffer | ArrayBuffer;
	mailboxBuffer: SharedArrayBuffer | ArrayBuffer;
}

export interface WorkerRunWorkMessage {
	type: 'run-work';
	workId: number;
	workHandle: number;
	poolHandle: number;
	callbackAddr: number;
	context: number;
	flags: number;
	processorNumber: number;
	guestStackBase?: number;
	tebAddr?: number;
	maxInstructions?: number;
}

export interface WorkerRunThreadMessage {
	type: 'run-thread';
	wasmMemory: WebAssembly.Memory;
	futexBuffer: SharedArrayBuffer | ArrayBuffer;
	mailboxBuffer: SharedArrayBuffer | ArrayBuffer;
	tid: number;
	tebAddr: number;
	stackBase: number;
	startAddr: number;
	param: number;
	maxInstructions?: number;
}

export type ThreadPoolWorkerInboundMessage =
	| WorkerInitMessage
	| WorkerRunWorkMessage
	| WorkerRunThreadMessage;

export interface WorkerWorkDoneMessage {
	type: 'work-done';
	workId: number;
	workerId: number;
	result: number;
	error?: string;
}

export interface WorkerThreadExitMessage {
	type: 'thread-exit';
	tid: number;
	exitCode: number;
	error?: string;
}

export type ThreadPoolWorkerOutboundMessage =
	| WorkerWorkDoneMessage
	| WorkerThreadExitMessage;

export type WorkerWorkHandler = (
	msg: WorkerRunWorkMessage,
	ctx: {
		mem: GuestMemory;
		pool: Win32ThreadPool;
		mailbox: SyscallMailbox;
		workerId: number;
	},
) => Promise<number> | number;

interface WorkerScopeLike {
	postMessage(message: unknown): void;
	addEventListener(type: string, listener: (ev: { data: unknown }) => void): void;
}

const DEFAULT_MAX_INSTRUCTIONS = 10_000_000;

export class ThreadPoolWorkerHost {
	private readonly post: (msg: ThreadPoolWorkerOutboundMessage) => void;
	private readonly workHandler?: WorkerWorkHandler;

	workerId = 0;
	processorCount = 1;
	mem: GuestMemory | null = null;
	pool: Win32ThreadPool | null = null;
	mailbox: SyscallMailbox | null = null;

	constructor(post: (msg: ThreadPoolWorkerOutboundMessage) => void, workHandler?: WorkerWorkHandler) {
		this.post = post;
		this.workHandler = workHandler;
	}

	async handleMessage(raw: unknown): Promise<void> {
		if (!raw || typeof raw !== 'object') return;
		const msg = raw as ThreadPoolWorkerInboundMessage;
		switch (msg.type) {
			case 'init':
				this.handleInit(msg);
				break;
			case 'run-work':
				await this.handleRunWork(msg);
				break;
			case 'run-thread':
				this.handleRunThread(msg);
				break;
		}
	}

	private handleInit(msg: WorkerInitMessage): void {
		this.workerId = msg.workerId;
		this.processorCount = msg.processorCount;
		this.mem = new GuestMemory(16, 512, { shared: true, wasmMemory: msg.wasmMemory });
		this.mailbox = new SyscallMailbox(msg.mailboxBuffer);
		this.pool = new Win32ThreadPool(this.mem, {
			processorCount: msg.processorCount,
			futexBuffer: msg.futexBuffer,
			waitBucketBuffer: msg.waitBucketBuffer,
		});
	}

	private executeGuestFunction(
		mem: GuestMemory,
		mailbox: SyscallMailbox,
		entryAddr: number,
		args: number[],
		stackBase: number,
		tebAddr: number,
		tid: number,
		maxInstructions: number,
	): number {
		const cpu = new X86Cpu(mem);
		cpu.fsBase = tebAddr >>> 0;
		let esp = stackBase >>> 0;
		for (let i = args.length - 1; i >= 0; i--) {
			esp = (esp - 4) >>> 0;
			mem.writeU32(esp, args[i] >>> 0);
		}
		esp = (esp - 4) >>> 0;
		mem.writeU32(esp, CALLBACK_RETURN_SENTINEL);
		cpu.esp = esp;
		cpu.eip = entryAddr >>> 0;

		for (let i = 0; i < maxInstructions; i++) {
			if (cpu.halted || (cpu.eip >>> 0) === CALLBACK_RETURN_SENTINEL) {
				break;
			}
			const step = cpu.step();
			if (step.kind === 'ok') continue;
			if (step.kind === 'hle') {
				const thunkId = ((step.thunkAddr - HLE_THUNK_BASE) / HLE_THUNK_STRIDE) | 0;
				const res = mailbox.requestSyscall(thunkId, cpu.esp, tid);
				cpu.eax = res.eax >>> 0;
				cpu.esp = res.esp >>> 0;
				// Pop return address left on guest stack by the call to the HLE thunk if unchanged.
				const retAddr = mem.readU32(cpu.esp);
				cpu.esp = (cpu.esp + 4) >>> 0;
				cpu.eip = retAddr >>> 0;
				continue;
			}
			break;
		}
		return cpu.eax >>> 0;
	}

	private async handleRunWork(msg: WorkerRunWorkMessage): Promise<void> {
		if (!this.mem || !this.pool || !this.mailbox) {
			this.post({
				type: 'work-done',
				workId: msg.workId,
				workerId: this.workerId,
				result: 0,
				error: 'Worker not initialized before run-work',
			});
			return;
		}

		try {
			let result = 0;
			if (this.workHandler) {
				result = await this.workHandler(msg, {
					mem: this.mem,
					pool: this.pool,
					mailbox: this.mailbox,
					workerId: this.workerId,
				});
			} else if (msg.callbackAddr !== 0 && msg.guestStackBase) {
				result = this.executeGuestFunction(
					this.mem,
					this.mailbox,
					msg.callbackAddr,
					[msg.context],
					msg.guestStackBase,
					msg.tebAddr ?? 0,
					(this.workerId + 1) * 4,
					msg.maxInstructions ?? DEFAULT_MAX_INSTRUCTIONS,
				);
			}
			this.post({
				type: 'work-done',
				workId: msg.workId,
				workerId: this.workerId,
				result: result >>> 0,
			});
		} catch (err) {
			this.post({
				type: 'work-done',
				workId: msg.workId,
				workerId: this.workerId,
				result: 0,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	private handleRunThread(msg: WorkerRunThreadMessage): void {
		try {
			const mem = new GuestMemory(16, 512, { shared: true, wasmMemory: msg.wasmMemory });
			const mailbox = new SyscallMailbox(msg.mailboxBuffer);
			const exitCode = this.executeGuestFunction(
				mem,
				mailbox,
				msg.startAddr,
				[msg.param],
				msg.stackBase,
				msg.tebAddr,
				msg.tid,
				msg.maxInstructions ?? DEFAULT_MAX_INSTRUCTIONS,
			);
			this.post({
				type: 'thread-exit',
				tid: msg.tid,
				exitCode: exitCode >>> 0,
			});
		} catch (err) {
			this.post({
				type: 'thread-exit',
				tid: msg.tid,
				exitCode: 1,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}
}

// Auto-bind when executed inside a browser DedicatedWorkerGlobalScope.
const workerScope = globalThis as unknown as Partial<WorkerScopeLike> & { window?: unknown };
if (
	typeof workerScope.window === 'undefined' &&
	typeof workerScope.postMessage === 'function' &&
	typeof workerScope.addEventListener === 'function'
) {
	const host = new ThreadPoolWorkerHost((msg) => workerScope.postMessage!(msg));
	workerScope.addEventListener('message', (ev) => {
		void host.handleMessage(ev.data);
	});
}
