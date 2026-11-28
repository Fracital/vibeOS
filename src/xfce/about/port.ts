// Every xfce4-about is a kernel process, as the wasm program is: the kernel
// allocates its PID, the window is that process's view, options print to
// its stdout, and closing the window or a signal decides its wait status.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import type { NativeCliInvocation, NativeCliResult, NativeCliViewHost } from '../../vgtk/platform/cli';
import type { PlatformServices } from '../../vgtk/platform';
import type { ProgramMessage } from '../../vgtk/shell';
import { createWorker, aboutWindow, type AboutProcess } from './main.worker';
import { createView } from './main.view';
import { planAbout } from './cli';

// Signals whose default action terminates a GTK program that installs no
// handlers (signal(7)); stop, continue and ignore defaults are left alone.
const terminating = new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 29, 30, 31]);

async function run(io: NativeCliInvocation, services: PlatformServices, view?: NativeCliViewHost): Promise<NativeCliResult> {
	const encoder = new TextEncoder();
	let writes = Promise.resolve();
	const write = (fd: 1 | 2, text: string) => {
		if (!text) return;
		const bytes = encoder.encode(text);
		writes = writes.then(() => fd === 1 ? io.stdout(bytes) : io.stderr(bytes));
		void writes.catch(() => {});
	};
	const plan = planAbout(io.argv, io.env, () => new Date(), io.isatty(2));
	write(2, plan.stderr);
	if (plan.kind === 'exit') {
		write(1, plan.stdout);
		await writes;
		return { code: plan.code };
	}
	// gtk_init_with_args fails without a display; the session always has one.
	if (!view) {
		write(1, 'xfce4-about: Cannot open display: .\nType \'xfce4-about --help\' for usage information.\n');
		await writes;
		return { code: 1 };
	}
	let finish!: (result: NativeCliResult) => void;
	const done = new Promise<NativeCliResult>(resolve => { finish = resolve; });
	const off = io.onSignal(signal => { if (terminating.has(signal)) finish({ signal }); });
	const aborted = () => finish({ code: 0 });
	io.signal.addEventListener('abort', aborted, { once: true });
	const forward = (fd: 1 | 2, bytes: Uint8Array) => {
		const copy = bytes.slice();
		writes = writes.then(() => fd === 1 ? io.stdout(copy) : io.stderr(copy));
		void writes.catch(() => {});
	};
	const process: AboutProcess = {
		stdout: bytes => forward(1, bytes),
		stderr: bytes => forward(2, bytes),
		abort: () => finish({ code: 134 }),
		prgname: plan.options.name ?? 'xfce4-about',
		pid: io.pid,
		color: io.isatty(2),
		fatalWarnings: plan.options.fatalWarnings,
	};
	const worker = await createWorker({ id: 'cli:' + io.pid, services, send: (type, payload) => view.send(type, payload) }, process);
	try {
		// The delete-event and Close button both run gtk_main_quit: exit 0.
		await view.open(aboutWindow, (message: ProgramMessage) => worker.receive(message), () => finish({ code: 0 }));
		const result = await done;
		await writes;
		return result;
	} finally {
		off();
		io.signal.removeEventListener('abort', aborted);
		await worker.dispose?.();
		await view.close();
	}
}

export const port = {
	id: 'about',
	replaces: ['xfce4-about'],
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createView,
	cli: { names: ['xfce4-about'], run },
	// The registry routes every xfce4-about argv to cli.run.
	start() { throw Error('xfce4-about requires a kernel CLI invocation'); },
} satisfies NativePortDescriptor;

export default port;
