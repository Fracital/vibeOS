// xfconf 4.21.2, xfconfd/main.c as run by the native port host.
// GPL-2.0-only. startXfconfd (xfconfd-main.ts) is the translated main ();
// this file supplies the guest machine ID and the test entry point.
import type { BackendOptions, XfconfFileSystem } from './xfconf-backend-perchannel-xml';
import type { XfconfDaemon } from './xfconf-daemon';
import type { DBusPeer, ReadBody } from './xfconf-dbus';
import { startXfconfd, type XfconfdInstance, type XfconfdProcess } from './xfconfd-main';

export interface NativeXfconfOptions extends BackendOptions {
	fs: XfconfFileSystem;
	peer: DBusPeer;
	readBody: ReadBody;
	search: string;
	argv?: readonly string[];
	onStderr?: (text: string) => void;
	isatty?: boolean;
}

// Both the dbus-wasm reference and ref-aefc3ef embed this exact path.
export const machineIdPath = '/home/dev/src/xfce-demo/build/prefix/var/lib/dbus/machine-id';
const etcMachineId = '/etc/machine-id';

export async function readMachineId(fs: Pick<XfconfFileSystem, 'readFile'>): Promise<string> {
	let data: Uint8Array;
	let firstError: unknown;
	try { data = await fs.readFile(machineIdPath); }
	catch (error) {
		firstError = error;
		try { data = await fs.readFile(etcMachineId); }
		catch {
			const code = (firstError as { code?: string })?.code ?? /\b(EACCES|EPERM|ENOTDIR|EISDIR|EIO)\b/.exec(String(firstError))?.[1];
			const reason = code === 'EACCES' || code === 'EPERM' ? 'Permission denied' :
				code === 'ENOTDIR' ? 'Not a directory' : code === 'EISDIR' ? 'Is a directory' :
					code === 'EIO' ? 'Input/output error' : 'No such file or directory';
			throw new Error('Unable to load ' + machineIdPath + ' or ' + etcMachineId +
				': Failed to open file “' + machineIdPath + '”: ' + reason);
		}
	}
	// g_file_get_contents appends a NUL. GLib validates through that NUL:
	// exactly 32 lowercase hex digits, a newline and at least one nonzero digit.
	const text = new TextDecoder().decode(data);
	const nul = text.indexOf('\0');
	const terminated = nul < 0 ? text : text.slice(0, nul);
	if (!/^[0-9a-f]{32}\n$/.test(terminated) || /^0{32}\n$/.test(terminated)) {
		throw new Error('Invalid machine ID in ' + machineIdPath + ' or ' + etcMachineId);
	}
	return terminated.slice(0, 32);
}

export function nativeXfconfEnabled(search: string): boolean {
	const params = new URLSearchParams(search);
	return (params.get('native-xfconfd') ?? params.get('native-all')) === '1';
}

// The caller keeps ownership of the connection and closes it later.
function borrowPeer(peer: DBusPeer): DBusPeer & { close(): void } {
	return {
		busCall: (member, signature, values) => peer.busCall(member, signature, values),
		onMessage: listener => peer.onMessage(listener),
		onClose: peer.onClose ? listener => peer.onClose!(listener) : undefined,
		onSignal: peer.onSignal ? listener => peer.onSignal!(listener) : undefined,
		get closed() { return peer.closed; },
		reply: (message, signature, values, errorName) => peer.reply(message, signature, values, errorName),
		signal: message => peer.signal(message),
		close() {},
	};
}

// Runs main () on a caller-owned connection with the given directories in
// place of the guest environment. Resolves once the name is owned.
export async function startNativeXfconfd(options: NativeXfconfOptions): Promise<{
	daemon: XfconfDaemon;
	instance: XfconfdInstance;
	dispose(): Promise<void>;
} | undefined> {
	if (!nativeXfconfEnabled(options.search)) return undefined;
	const decoder = new TextDecoder();
	const env: Record<string, string> = { XDG_CONFIG_HOME: options.configHome, XDG_CONFIG_DIRS: options.configDirs.join(':') };
	// The test file systems only map the configuration home.
	for (const name of ['XDG_CACHE_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) env[name] = options.configHome;
	const proc: XfconfdProcess = {
		pid: 1, argv: options.argv ?? ['xfconfd'], env,
		stdout: async () => {},
		stderr: async bytes => { options.onStderr?.(decoder.decode(bytes)); },
		isatty: () => options.isatty ?? false,
	};
	const started = await startXfconfd(proc, {
		fs: options.fs, readBody: options.readBody, user: options.user, saveDelay: options.saveDelay,
		connectDBus: async () => borrowPeer(options.peer),
		machineId: () => readMachineId(options.fs),
	});
	if ('code' in started) throw new Error('Native xfconfd exited with status ' + started.code);
	if (!await started.connection.acquired) {
		started.quit();
		await started.exited;
		throw new Error('Native xfconfd could not own org.xfce.Xfconf');
	}
	let disposal: Promise<void> | undefined;
	return {
		daemon: started.daemon,
		instance: started,
		dispose() {
			disposal ??= (async () => {
				started.quit();
				await started.exited;
			})();
			return disposal;
		},
	};
}
