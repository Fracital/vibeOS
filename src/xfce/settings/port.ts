// Every xfce4-settings-manager is a kernel process, as the wasm program is:
// the kernel allocates its PID, the window is that process's view, options
// print to its stdout, and the window closing or a signal decides its wait
// status. Other settings dialogs keep their own ports or guest programs.
import type { NativePortDescriptor, PlatformServices } from '../../vgtk/platform';
import { GuestGarcon } from '../../vgtk/platform/guestDesktop';
import type { NativeCliInvocation, NativeCliResult, NativeCliViewHost } from '../../vgtk/platform/cli';
import { main } from './manager/main';
import { createView } from './manager/xfce-settings-manager-dialog.view';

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
	let terminate!: (result: NativeCliResult) => void;
	const terminated = new Promise<NativeCliResult>(resolve => { terminate = resolve; });
	const off = io.onSignal(signal => { if (terminating.has(signal)) terminate({ signal }); });
	const aborted = () => terminate({ code: 0 });
	io.signal.addEventListener('abort', aborted, { once: true });
	// main.c garcon_set_environment ("XFCE"): OnlyShowIn and NotShowIn are read
	// against XFCE whatever XDG_CURRENT_DESKTOP says
	const garcon = new GuestGarcon(services.fs, { ...io.env, XDG_CURRENT_DESKTOP: 'XFCE' });
	try {
		const result = await main({
			argv: io.argv, env: io.env, cwd: io.cwd, pid: io.pid, stderrIsTty: io.isatty(2), write, terminated,
		}, { ...services, garcon }, view);
		await writes;
		return result;
	} finally {
		off();
		io.signal.removeEventListener('abort', aborted);
		garcon.dispose();
	}
}

export const port = {
	id: 'settings',
	replaces: ['xfce4-settings-manager'],
	busNames: [],
	startup: 'on-demand',
	instancePolicy: 'per-launch',
	view: createView,
	cli: { names: ['xfce4-settings-manager'], run },
	// The registry routes every xfce4-settings-manager argv to cli.run, so
	// a vibeOS launch also spawns the kernel process.
	start() { throw Error('xfce4-settings-manager requires a kernel CLI invocation'); },
} satisfies NativePortDescriptor;

export default port;
