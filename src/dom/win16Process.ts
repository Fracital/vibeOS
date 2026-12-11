// Starts a Windows 3.x (NE) program on its own worker (src/nt/win16/win16Worker.ts) and
// relays the Win32HtmlRenderer messages both ways. Each program is one worker, so several
// Win16 apps execute on separate cores and a task that never yields leaves the desktop and
// the other tasks running. Without Worker support the task steps on this thread instead.

import type { X86HleHostMessage, X86HleWorkerMessage } from '../nt/x86hle/runner';
import type { Win16WorkerInit } from '../nt/win16/win16Worker';

export interface Win16ProcessOptions {
	exeName: string;
	commandLine: string;
	memoryMb?: number;
}

export interface Win16ProcessHandle {
	readonly threaded: boolean;
	post(msg: X86HleHostMessage): void;
	stop(): void;
}

export async function startWin16Process(
	exeBytes: Uint8Array,
	options: Win16ProcessOptions,
	onMessage: (msg: X86HleWorkerMessage) => void,
): Promise<Win16ProcessHandle> {
	if (typeof Worker !== 'undefined') {
		let worker: Worker | null = null;
		try {
			// keep new URL(...) inline inside new Worker(...) so Vite bundles the worker
			worker = new Worker(new URL('../nt/win16/win16Worker.ts', import.meta.url), {
				type: 'module',
				name: `win16:${options.exeName}`,
			});
		} catch {
			worker = null;
		}
		if (worker) return attachWorker(worker, exeBytes, options, onMessage);
	}
	return startInThread(exeBytes, options, onMessage);
}

function attachWorker(
	worker: Worker,
	exeBytes: Uint8Array,
	options: Win16ProcessOptions,
	onMessage: (msg: X86HleWorkerMessage) => void,
): Win16ProcessHandle {
	let stopped = false;
	worker.onmessage = (ev: MessageEvent<X86HleWorkerMessage>) => {
		if (stopped) return;
		onMessage(ev.data);
		if (ev.data.type === 'exit') {
			stopped = true;
			worker.terminate();
		}
	};
	worker.onerror = (ev) => {
		if (stopped) return;
		ev.preventDefault();
		onMessage({ type: 'error', message: `Win16 worker for ${options.exeName} failed: ${ev.message}` });
	};
	// a private copy, since transferring would detach the caller's bytes (icons read them later)
	const bytes = exeBytes.slice().buffer as ArrayBuffer;
	const init: Win16WorkerInit = {
		type: 'win16-init',
		exeBytes: bytes,
		exeName: options.exeName,
		commandLine: options.commandLine,
		memoryMb: options.memoryMb,
	};
	worker.postMessage(init, [bytes]);
	return {
		threaded: true,
		post(msg) {
			if (!stopped) worker.postMessage(msg);
		},
		stop() {
			if (stopped) return;
			stopped = true;
			// terminate also ends a task stuck in a loop that would never read a stop message
			worker.terminate();
		},
	};
}

async function startInThread(
	exeBytes: Uint8Array,
	options: Win16ProcessOptions,
	onMessage: (msg: X86HleWorkerMessage) => void,
): Promise<Win16ProcessHandle> {
	const { Win16NeRunner } = await import('../nt/win16/win16Runner');
	const runner = new Win16NeRunner(exeBytes, {
		exeName: options.exeName,
		commandLine: options.commandLine,
		memoryMb: options.memoryMb,
		onWorkerMessage: onMessage,
	});
	let raf: number | null = null;
	let stopped = false;
	const tick = (): void => {
		raf = null;
		if (stopped) return;
		if (runner.stepFrame(150_000).exited) return;
		raf = requestAnimationFrame(tick);
	};
	runner.stepFrame(300_000);
	raf = requestAnimationFrame(tick);
	return {
		threaded: false,
		post(msg) {
			if (!stopped) runner.handleHostMessage(msg);
		},
		stop() {
			stopped = true;
			if (raf !== null) cancelAnimationFrame(raf);
			raf = null;
			runner.stop();
		},
	};
}
