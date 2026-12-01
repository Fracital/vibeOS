// xfconf-query runs inside the actual kernel process lifetime. Keep the
// GMainLoop cancellation and stdio scoped to the invocation, not the shell.
import { main } from './main.ts';
import type { QueryClient } from './main.ts';
import type { NativePortDescriptor, NativeCliInvocation, NativeCliResult, PlatformServices } from '../../vgtk/platform';

async function run(io: NativeCliInvocation, services: PlatformServices): Promise<NativeCliResult> {
	const xfconf = services.xfconf;
	if (!xfconf.listChannels || !xfconf.openQueryChannel) throw Error('Native xfconf process-scoped query access is unavailable');
	const channels = new Map<string, ReturnType<NonNullable<typeof xfconf.openQueryChannel>>>();
	const client: QueryClient = {
		channel(name) {
			let scoped = channels.get(name);
			if (!scoped) { scoped = xfconf.openQueryChannel!(name); channels.set(name, scoped); }
			return scoped.channel;
		},
		listChannels: () => xfconf.listChannels!(),
	};
	const controller = new AbortController();
	const abort = () => controller.abort();
	let delivered = 0;
	const off = io.onSignal(signal => {
		if ([1, 2, 3, 4, 6, 8, 10, 11, 12, 13, 14, 15, 24, 25, 26, 27, 29, 31].includes(signal)) {
			delivered = signal;
			controller.abort();
		}
	});
	io.signal.addEventListener('abort', abort, { once: true });
	if (io.signal.aborted) abort();
	const encoder = new TextEncoder();
	let pending: Promise<void> = Promise.resolve();
	let writeError: unknown;
	const write = (fd: 1 | 2, text: string) => {
		const bytes = encoder.encode(text);
		pending = pending.then(async () => {
			if (!controller.signal.aborted) await (fd === 1 ? io.stdout(bytes) : io.stderr(bytes));
		}).catch(error => { writeError = error; controller.abort(); });
	};
	try {
		const code = await main(io.argv.slice(1), client, { stdout: text => write(1, text), stderr: text => write(2, text), signal: controller.signal, pid: io.pid });
		await pending;
		if (delivered) return { signal: delivered };
		if (writeError) throw writeError;
		return { code };
	} finally {
		for (const scoped of channels.values()) scoped.close();
		off();
		io.signal.removeEventListener('abort', abort);
	}
}
export const port = {
	id: 'xfconf-query',
	replaces: ['xfconf-query'],
	busNames: [],
	startup: 'on-demand',
	cli: { names: ['xfconf-query'], run },
	start() { throw Error('xfconf-query requires a kernel CLI invocation'); },
} satisfies NativePortDescriptor;
export default port;
