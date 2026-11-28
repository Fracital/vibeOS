// Every xfdesktop-settings is a kernel process, as the wasm program is: the
// kernel allocates its PID, the window is that process's view, output goes
// to its stdout and stderr, and main ()'s return or a signal decides its
// wait status. Private integration candidate; not approved for main until
// exact parity.
import type { NativePortDescriptor } from '../../vgtk/platform/nativePorts';
import type { NativeCliInvocation, NativeCliResult, NativeCliViewHost } from '../../vgtk/platform/cli';
import type { PlatformServices } from '../../vgtk/platform';
import { createView } from './settings.view';
import { xfdesktop_settings_plan_pending_s2 } from './cli';
import { main } from './main';

// Signals whose default action terminates a GTK program that installs no
// handlers (signal(7)); stop, continue and ignore defaults are left alone.
const terminating = new Set([1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15, 16, 24, 25, 26, 27, 29, 30, 31]);
const SIGABRT = 6;

function g_error_text(prgname: string, pid: number, message: string, now = new Date()): string {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0');
	const time = pad(now.getHours()) + ':' + pad(now.getMinutes()) + ':' + pad(now.getSeconds()) + '.' + pad(now.getMilliseconds(), 3);
	return '\n(' + prgname + ':' + pid + '): xfdesktop-settings-ERROR **: ' + time + ': ' + message + '\n';
}

async function run(io: NativeCliInvocation, services: PlatformServices, view?: NativeCliViewHost): Promise<NativeCliResult> {
	const encoder = new TextEncoder();
	let writes = Promise.resolve();
	const write = (fd: 1 | 2, text: string) => {
		if (!text) return;
		const bytes = encoder.encode(text);
		writes = writes.then(() => fd === 1 ? io.stdout(bytes) : io.stderr(bytes));
		void writes.catch(() => {});
	};
	const plan = xfdesktop_settings_plan_pending_s2(io.argv);
	write(2, plan.stderr);
	if (plan.kind === 'exit') {
		write(1, plan.stdout);
		await writes;
		return {code: plan.code};
	}
	const argv0 = io.argv[0] ?? 'xfdesktop-settings';
	const prgname = plan.gtk.name ?? argv0.slice(argv0.lastIndexOf('/') + 1);
	// gtk_init_with_args fails without a GError when no display opens, and
	// main.c calls g_error ("Unable to open display."), which aborts.
	if (!view) {
		write(2, g_error_text(prgname, io.pid, 'Unable to open display.'));
		await writes;
		return {signal: SIGABRT};
	}
	let stop!: (result: NativeCliResult) => void;
	const stopped = new Promise<NativeCliResult>(resolve => { stop = resolve; });
	const off = io.onSignal(signal => { if (terminating.has(signal)) stop({signal}); });
	const aborted = () => stop({code: 0});
	io.signal.addEventListener('abort', aborted, {once: true});
	try {
		const result = await main(plan, {services, pid: io.pid, prgname, stdout: text => write(1, text), stderr: text => write(2, text)}, view, stopped);
		await writes;
		return result;
	} finally {
		off();
		io.signal.removeEventListener('abort', aborted);
		await view.close();
	}
}

export const port = {
	id: 'xfdesktop-settings',
	replaces: ['xfdesktop-settings'],
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createView,
	cli: {names: ['xfdesktop-settings'], run},
	// The registry routes every xfdesktop-settings argv to cli.run.
	start() { throw Error('xfdesktop-settings requires a kernel CLI invocation'); },
} satisfies NativePortDescriptor;

export default port;
