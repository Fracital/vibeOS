// Worker entry for one Win16 task: the NE image, its Cpu16, its message loop, window
// procedures and GDI painting all run here, so every Windows 3.x program gets its own
// core and a program that never yields stalls only its own worker. The page keeps the
// compositor and input routing (src/dom/win16Process.ts).

import type { X86HleHostMessage, X86HleWorkerMessage } from '../x86hle/runner';
import { Win16NeRunner } from './win16Runner';

export interface Win16WorkerInit {
	type: 'win16-init';
	exeBytes: ArrayBuffer;
	exeName: string;
	commandLine: string;
	memoryMb?: number;
}

type Win16WorkerInbound = Win16WorkerInit | X86HleHostMessage;

const scope = self as unknown as {
	postMessage(msg: unknown, transfer?: Transferable[]): void;
	onmessage: ((ev: MessageEvent<Win16WorkerInbound>) => void) | null;
};

// one slice of guest code between host event checks; long enough to amortise the
// yield, short enough that input and timers are seen within a frame
const SLICE_MS = 8;
// a task blocked in GetMessage only needs to wake for WM_TIMER, whose 55 ms tick
// granularity this poll interval stays well under
const IDLE_POLL_MS = 10;

let runner: Win16NeRunner | null = null;
let pending: 'none' | 'now' | 'timer' = 'none';
let idleTimer: ReturnType<typeof setTimeout> | null = null;

// MessageChannel instead of setTimeout(0): nested zero timeouts clamp to 4 ms, which
// would cap a busy task at a fraction of its core
const yieldChannel = new MessageChannel();
yieldChannel.port1.onmessage = () => {
	pending = 'none';
	run();
};

function schedule(waiting: boolean): void {
	if (!waiting) {
		if (pending === 'now') return;
		if (idleTimer !== null) clearTimeout(idleTimer);
		idleTimer = null;
		pending = 'now';
		yieldChannel.port2.postMessage(null);
		return;
	}
	if (pending !== 'none') return;
	pending = 'timer';
	idleTimer = setTimeout(() => {
		idleTimer = null;
		pending = 'none';
		run();
	}, IDLE_POLL_MS);
}

function post(msg: X86HleWorkerMessage): void {
	if (msg.type === 'framebuffer') {
		scope.postMessage(msg, [msg.rgba]);
		return;
	}
	scope.postMessage(msg);
}

function run(): void {
	if (!runner) return;
	const t0 = performance.now();
	let res = runner.stepFrame(50_000);
	while (!res.exited && !res.waitingForMessage && performance.now() - t0 < SLICE_MS) {
		res = runner.stepFrame(50_000);
	}
	if (res.exited) {
		runner = null;
		return;
	}
	schedule(res.waitingForMessage);
}

scope.onmessage = (ev) => {
	const msg = ev.data;
	if (msg.type === 'win16-init') {
		try {
			runner = new Win16NeRunner(new Uint8Array(msg.exeBytes), {
				exeName: msg.exeName,
				commandLine: msg.commandLine,
				memoryMb: msg.memoryMb,
				onWorkerMessage: post,
			});
		} catch (err) {
			post({ type: 'error', message: `Win16 loader failed for ${msg.exeName}: ${String(err)}` });
			return;
		}
		schedule(false);
		return;
	}
	if (!runner) return;
	runner.handleHostMessage(msg);
	if (msg.type === 'stop') {
		runner = null;
		return;
	}
	schedule(false);
};
