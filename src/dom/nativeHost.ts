import { guestNetworkSnapshot } from './guestNetworkCounters';
import { diskMountManager, type DiskProcSnapshot } from '../storage/fs/diskMountManager';
import { shellExitStatus } from './waitStatus';
import { nativeKernelFeaturesWanted } from './nativeKernelFeatures';
import { jsOnlyProgramsSelected } from '../vgtk/platform/nativeDefaults';
import {launchPreferredApplication} from './nativeLaunchRouting';
import { bindBlockLease, blockSnapshot, installSessionBlockRegistry, sessionSystemBusContext, type BlockDevice, type SessionBlockRegistry, type SessionSystemBusProviders } from './nativeBlock';
import { cancelPythonProcess } from './pythonStream';
import { clearProcessSignals, dispatchProcessSignal } from './processSignalDisposition';
import { envInvocation, type GuestExec } from './guestExec';
// One process world for vibeOS and its native session (full build only,
// docs/UNIFIED_KERNEL.md). The native session (src/dom/nativeSession.ts,
// wasm/xfce/vibeos-session-wasm) runs upstream XFCE programs as wasm
// processes of its own process kernel (proc-kernel.mjs); the vibeOS kernel
// (src/dom/kernel.ts) runs dsh, node and every vibeOS command as Dusk
// processes. This module joins the two:
//
//  - window.vibeosNativeHost, which the session page looks for in its
//    parent: the session serves /home/user and /tmp from the vibeOS kernel's
//    file system (src/dom/nativeFs.ts), takes its pids from the vibeOS
//    kernel's counter, and lists the vibeOS kernel's commands in its PATH as
//    host programs;
//  - host processes: a native program that starts a vibeOS command (VTE
//    starting the user's shell, Thunar starting xfce-open, g_spawn () of sh)
//    gets a process of the native kernel that is a Dusk process here, with
//    the same pid. Its terminal, pipes and files are carried both ways, and
//    signals sent to it in the native kernel reach the Dusk process;
//  - native commands in dsh: each program of the session is a command of the
//    vibeOS kernel (a streaming host binary under its name and /bin/NAME)
//    that starts it in the session with the shell's working directory,
//    arguments and environment, with the pid of its Dusk record, its output
//    on the command's stdout and stderr, and its exit status back; job
//    control signals reach the native process;
//  - ps, pgrep and kill see the session's processes (src/dom/processTools.ts).
import type { ProcessManager } from '@nightnetwork/dusk';
import { getKernel, KERNEL_ENV, KERNEL_HOME, KERNEL_SHELL, runtimeManager, type ProcessRuntime, type VibeKernel } from './kernel';
import { createKernelFs, createNativeFs, kernelFsWanted, NATIVE_HOME, NATIVE_TMP, type NativeFsServer, type NativeSkel } from './nativeFs';
import { SIGNALS } from './jobControl';
import { extendGuestIpc, type IpcTable, type IpcFunc } from './guestVfs';
import { getHostProcess, listHostProcesses, signalHostProcess } from './hostProcessRegistry';
import { setForeignProcessSource, type ForeignProcess } from './processTools';
import { nativeSessionBase, runningNativeSession, startNativeSession, type VibeosSessionApi } from './nativeSession';
import { assetUrl } from './types';
import { getVirtualSessionActions } from './sessionActions';
import { TerminalPtyPort, registerTerminalPort, terminalPort, setForegroundLauncher } from './terminalPty';

// request codes of vibeos-proc.h (proc-kernel.mjs K)
const K = { READ: 1, WRITE: 2, IOCTL: 3, FS: 18 } as const;
// kernel-tty.mjs
const KIND_PTS = 2;
const TCGETS = 0x5401;
const TCSETS = 0x5402;
const TIOCGWINSZ = 0x5413;
// WASI errno values
const EINTR = 27;
// $VKFILES operations (nativeFs.ts)
const FS_READ = 13;
const FS_WRITE = 14;
const SIGWINCH = 28;
const SIGKILL = 9;

// the programs of the session that are not commands: services the session
// starts itself, and its BusyBox
const notCommands = new Set(['busybox', 'xfconfd', 'xfce4-notifyd']);
// Explicit applet publication: keep all existing host shell adapters and
// userland replacements, and preserve BusyBox's argv[0] dispatch.
const busyboxLaunchers = ['/bin/busybox', '/bin/stty', '/bin/vi'] as const;
// Applets compiled into busybox.wasm (busybox-1.37.0.config CONFIG_TTY,
// CONFIG_RESET; busybox --list on live 2026-11-28) that the staged rootfs
// has no launcher file for. BusyBox dispatches on argv[0], so the launcher
// is the same one line. yes is held: a dsh pipeline does not close the
// writer when the reader exits, so yes | head never returns.
// hexdump and realpath are the GNU and util-linux userland ports.
const busyboxApplets = ['/bin/tty', '/bin/reset'] as const;
const busyboxLauncher = '#!vibeos-wasm busybox\n';
const nativeCommandPrograms = new Map<string, string>();
// shell variables and session settings a native program must not inherit
// from dsh: the session sets its own
const privateEnv =
	/^(PATH|HOME|PWD|OLDPWD|SHLVL|SHELL|HISTFILE|HISTSIZE|DSH_PROMPT|PS1|PS2|IFS|DBUS_.*|XDG_.*|FONTCONFIG_.*|GTK_.*|GDK_.*|VIBEOS_.*|LD_.*)$/;

interface NativeFd {
	fd: number;
	id?: number;
	kind?: number;
	kh?: number;
	path?: string;
	flags: number;
}
interface NativeInit {
	pid: number;
	ppid: number;
	argv: string[];
	env: Record<string, string>;
	cwd: string;
	fds: NativeFd[];
	foreground?: boolean;
	nice?: number;
}
interface NativeProc {
	pid: number;
	ppid: number;
	name: string;
	exited: boolean;
	host?: boolean;
	hostPath?: string;
	nice?: number;
}
interface NativeReply {
	value: number;
	bytes: Uint8Array | null;
}
interface ExitAccounting {
	userMicros?:number; systemMicros?:number; childUserMicros?:number; childSystemMicros?:number; childUserUnknown?:boolean;
}
interface NativeKernel {
	hostCall(
		proc: NativeProc,
		msg: { op: number; a?: number; b?: number; c?: number; bytes?: Uint8Array | null }
	): Promise<NativeReply>;
	hostExit(proc: NativeProc, code: number, signal?: number, accounting?:ExitAccounting): void;
	output(proc: NativeProc, fd: number, text: string): void;
}
interface DuskHandle {
	pid: number;
	exit: Promise<number>;
	stdin: { write(chunk: Uint8Array): Promise<void>; close(): Promise<void> };
	stdout: ReadableStream<Uint8Array>;
	stderr: ReadableStream<Uint8Array>;
	master?: {
		masterWrite(bytes: Uint8Array): void;
		onMasterData(cb: (bytes: Uint8Array) => void): void;
		resize(cols: number, rows: number): void;
	};
	kill(): void;
}
interface DuskRecord {
	pid: number;
	ppid: number;
	execPath: string;
}
interface Bridge {
	proc: NativeProc;
	duskPid: number;
	pty: number;
	master: DuskHandle['master'] | null;
	transport?: TerminalPtyPort;
	releaseTransport?: () => void;
	streamSignals?: Set<(signal:number)=>void>;
	duskEnded: boolean;
	nativeEnded: boolean;
}

interface NativeAppTree {
	dirs: Array<[string,number]>;
	files: Array<{path:string;mode:number;bytes:Uint8Array}>;
	links: Array<[string,string]>;
}

export interface VibeosNativeHost {
	bindBlockLease(pid:number,device:BlockDevice):()=>Promise<void>;
	blockSnapshot: typeof blockSnapshot;
	diskSnapshot: () => DiskProcSnapshot;
	networkSnapshot: typeof guestNetworkSnapshot;
	systemBusContext():ReturnType<typeof sessionSystemBusContext>;
	attachSession(options: { log: (line: string) => void; skel: NativeSkel; home: string; timezone?: { name: string; bytes: Uint8Array } }): Promise<NativeFsServer>;
	commands(): string[];
	commandRuntimes(): Record<string, ProcessRuntime>;
	appTree(): Promise<NativeAppTree | undefined>;
	kernelHost: {
		spawn(proc: NativeProc, init: NativeInit): void;
		signal(proc: NativeProc, signal: number): void;
		reaped(proc: NativeProc): void;
	};
	allocPid(): number;
	kernelStarted(kernel: NativeKernel): void;
	// the vibeOS kernel's processes, for the session's /proc (kernel-proc.mjs)
	processes(): Array<{ pid: number; ppid: number; pgid: number; argv: string[]; execPath: string; startTime: number; runtime: ProcessRuntime; state?: string; nice: number; threadCount?:number; userMicros?:number; systemMicros?:number; childUserMicros?:number; childSystemMicros?:number; rssBytes?:number; vsizeBytes?:number }>;
	// a signal to one of those processes (kill () in the session of a pid
	// that /proc lists, xfce4-taskmanager's End and Kill); false if none
	signal(pid: number, signal: number): boolean;
	setNice(pid:number,nice:number):boolean;
}

const encoder = /* @__PURE__ */ new TextEncoder();
const signalName = (signal: number): string | undefined =>
	Object.keys(SIGNALS).find((name) => SIGNALS[name] === signal);
const under = (path: string, prefix: string): boolean => path === prefix || path.startsWith(prefix + '/');
const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

let vibe: VibeKernel | null = null;
let nativeKernel: NativeKernel | null = null;
let files: NativeFsServer | null = null;
let log: (line: string) => void = (line) => console.info(line);
const bridges = new Map<NativeProc, Bridge>();
// the native programs that are commands of the vibeOS kernel
const nativeCommands = new Set<string>();
// native processes started from the vibeOS kernel, by pid: their end
const running = new Map<number, (code: number) => void>();

const counterOf = (kernel: VibeKernel): { nextPid: number } => kernel.manager as unknown as { nextPid: number };

// a Dusk spawn that gives the new process PID, a pid this counter handed to
// the native kernel: Dusk numbers a process synchronously, before its spawn
// () first awaits, so the counter is set around that call alone
const spawnWithPid = (kernel: VibeKernel, pid: number, spawn: () => Promise<DuskHandle>, nice = 0): Promise<DuskHandle> => {
	const counter = counterOf(kernel);
	const saved = counter.nextPid;
	if (pid <= 0 || pid >= saved || kernel.manager.getProcessRecord(pid)) return spawn();
	counter.nextPid = pid;
	const reservations=(kernel.manager as unknown as {spawnNice:Map<number,number>}).spawnNice;
	reservations.set(pid,nice);
	try {
		return spawn();
	} finally {
		counter.nextPid = Math.max(saved, counter.nextPid);
		reservations.delete(pid);
	}
};

// ---- host processes: native processes that are Dusk processes ----

const hostCall = (proc: NativeProc, msg: Parameters<NativeKernel['hostCall']>[1]): Promise<NativeReply> => {
	if (!nativeKernel) return Promise.resolve({ value: -8, bytes: null });
	return nativeKernel.hostCall(proc, msg);
};
const fsPayload = (data: Uint8Array | null): Uint8Array => {
	const out = new Uint8Array(4 + (data ? data.length : 0));
	if (data) out.set(data, 4);
	return out;
};

// a sink for a native descriptor: its endpoint, its open file, or the
// kernel's output routing (the parent's capture, the page or the log)
const sinkFor = (proc: NativeProc, fd: number, entry: NativeFd | undefined): ((bytes: Uint8Array | null) => Promise<void>) => {
	if (entry?.id != null) {
		const id = entry.id;
		return async (bytes) => {
			if (bytes) for(let at=0;at<bytes.length;){const r=await hostCall(proc,{op:K.WRITE,a:id,b:0,c:0,bytes:bytes.subarray(at)});if(r.value===-EINTR)continue;if(r.value<=0)throw Error('write errno '+(-r.value));at+=r.value;}
		};
	}
	if (entry?.kh != null) {
		const kh = entry.kh;
		return async (bytes) => {
			if (bytes?.length) await hostCall(proc, { op: K.FS, a: FS_WRITE, b: kh, c: 0, bytes: fsPayload(bytes) });
		};
	}
	if (entry?.path != null) return async () => undefined;
	let pending = '';
	const text = new TextDecoder();
	return async (bytes) => {
		pending += bytes ? text.decode(bytes, { stream: true }) : text.decode();
		const lines = pending.split('\n');
		pending = bytes ? (lines.pop() ?? '') : '';
		if (!bytes && lines[lines.length - 1] === '') lines.pop();
		for (const line of lines) nativeKernel?.output(proc, fd, line);
	};
};
const pumpStream = async (stream: ReadableStream<Uint8Array>, sink: (bytes: Uint8Array | null) => Promise<void>): Promise<void> => {
	const reader = stream.getReader();
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (value?.length) await sink(value);
		}
	} finally {
		await sink(null);
	}
};

// the native terminal becomes a raw byte channel: the Dusk pty behind it
// has the line discipline (echo, ^C, ^Z, line editing) the shell expects
const makeRaw = async (proc: NativeProc, id: number): Promise<void> => {
	const current = await hostCall(proc, { op: K.IOCTL, a: id, b: TCGETS, c: 0 });
	if (current.value < 0 || !current.bytes) return;
	const termios = current.bytes.slice();
	const view = new DataView(termios.buffer);
	const clear = (offset: number, bits: number): void => view.setUint32(offset, view.getUint32(offset, true) & ~bits, true);
	// iflag: IGNBRK BRKINT PARMRK ISTRIP INLCR IGNCR ICRNL IXON; oflag: OPOST;
	// lflag: ISIG ICANON ECHO ECHONL IEXTEN
	clear(0, 0o1 | 0o2 | 0o10 | 0o40 | 0o100 | 0o200 | 0o400 | 0o2000);
	clear(4, 0o1);
	clear(12, 0o1 | 0o2 | 0o10 | 0o100 | 0o100000);
	// VMIN 1, VTIME 0
	termios[17 + 6] = 1;
	termios[17 + 5] = 0;
	await hostCall(proc, { op: K.IOCTL, a: id, b: TCSETS, c: 0, bytes: termios });
};
const winsize = async (proc: NativeProc, id: number): Promise<{ cols: number; rows: number; pixelWidth: number; pixelHeight: number }> => {
	const reply = await hostCall(proc, { op: K.IOCTL, a: id, b: TIOCGWINSZ, c: 0 });
	if (reply.value < 0 || !reply.bytes || reply.bytes.length < 4) return { cols: 80, rows: 24, pixelWidth: 0, pixelHeight: 0 };
	const view = new DataView(reply.bytes.buffer, reply.bytes.byteOffset, reply.bytes.byteLength);
	const rows = view.getUint16(0, true);
	const cols = view.getUint16(2, true);
	return { cols: cols || 80, rows: rows || 24, pixelWidth: reply.bytes.length >= 8 ? view.getUint16(4,true) : 0, pixelHeight: reply.bytes.length >= 8 ? view.getUint16(6,true) : 0 };
};

// A foreground runtime must not attach Dusk's second line discipline.
// Bind its worker IPC to the kernel-owned descriptors before engine launch.
const directTtys = new Map<number, { proc: NativeProc; init: NativeInit }>();
const hookedManagers = new WeakSet<ProcessManager>();
const installDirectTty = (manager: ProcessManager): void => {
	if(hookedManagers.has(manager))return;
	hookedManagers.add(manager);
	const internal=manager as unknown as {engineFactory(pid:number,funcs:IpcTable):Promise<unknown>};
	const original=internal.engineFactory.bind(manager);
	internal.engineFactory=(pid,funcs)=>{
		const binding=directTtys.get(pid);
		if(binding){
			const {proc,init}=binding;
			const fd=(n:number)=>init.fds.find(d=>d.fd===n);
			const tty=(n:number)=>fd(n)?.kind===KIND_PTS?fd(n)?.id:undefined;
			const run=(fn:(m:Record<string,unknown>)=>Promise<unknown>):IpcFunc=>(m,send)=>{
				void fn(m).then(value=>send({value}),error=>send({error:String(error.message||error)}));
			};
			const ioctl=async(n:number,request:number,bytes?:Uint8Array)=>{
				const id=tty(n);
				if(id===undefined)throw Error('ENOTTY');
				const r=await hostCall(proc,{op:K.IOCTL,a:id,b:request,c:0,bytes});
				if(r.value<0)throw Error('tty errno '+(-r.value));
				return r.bytes;
			};
			const read=async(wait:boolean,max=65536)=>{
				const id=tty(0);
				if(id===undefined)return null;
				if(!Number.isSafeInteger(max)||max<0)throw Error('EINVAL');
				if(max===0)return [];
				const r=await hostCall(proc,{op:K.READ,a:id,b:Math.min(65536,max),c:wait?0:1});
				if(r.value===-6||r.value===-EINTR)return [];
				if(r.value<0)throw Error('read errno '+(-r.value));
				return r.value===0?null:Array.from(r.bytes!.slice(0,r.value));
			};
			const write=async(n:number,bytes:Uint8Array)=>{
				const d=fd(n);
				if(d?.id==null)throw Error('EBADF');
				const r=await hostCall(proc,{op:K.WRITE,a:d.id,b:0,c:0,bytes});
				if(r.value<0)throw Error('write errno '+(-r.value));
				return r.value;
			};
			funcs['proc.readStdin']=run(m=>read(m['wait']===true,Number(m['max']??65536)));
			funcs['vibe.pty.read']=run(m=>read(m['wait']!==false,Number(m['max']??65536)));
			funcs['vibe.pty.write']=run(m=>write(Number(m['fd']??1),m['data'] instanceof Uint8Array?m['data']:Uint8Array.from(m['data'] as number[])));
			funcs['vibe.pty.ioctl']=run(async m=>Array.from(await ioctl(Number(m['fd']??0),Number(m['request']),m['bytes']?Uint8Array.from(m['bytes'] as number[]):undefined)??[]));
			funcs['tty.isatty']=(m,send)=>send({value:tty(Number(m['fd']))!==undefined});
			funcs['tty.getWinSize']=run(async m=>{
				const b=await ioctl(Number(m['fd']??0),TIOCGWINSZ);
				const v=new DataView(b!.buffer,b!.byteOffset,b!.byteLength);
				return [v.getUint16(2,true),v.getUint16(0,true)];
			});
			let saved:Uint8Array|undefined;
			funcs['tty.setRawMode']=run(async m=>{
				if(m['raw']){
					if(!saved)saved=(await ioctl(0,TCGETS))!.slice();
					const b=saved.slice(),v=new DataView(b.buffer);
					v.setUint32(0,v.getUint32(0,true)&~(0o1|0o2|0o10|0o40|0o100|0o200|0o400|0o2000),true);
					v.setUint32(4,v.getUint32(4,true)&~1,true);
					v.setUint32(8,(v.getUint32(8,true)&~(0o60|0o400))|0o60,true);
					v.setUint32(12,v.getUint32(12,true)&~(0o1|0o2|0o10|0o100|0o100000),true);
					b[23]=1;b[22]=0;
					await ioctl(0,TCSETS,b);
				}else if(saved){await ioctl(0,TCSETS,saved);saved=undefined;}
				return true;
			});
			// Direct writes acknowledge only after the kernel accepts bytes.
			funcs['proc.write']=run(m=>write(Number(m['fd']??1),Uint8Array.from(m['data'] as number[]??[])));
			for(const [key,n] of [['console.log',1],['console.error',2]] as const)
				funcs[key]=run(m=>write(n,encoder.encode((m['args'] as unknown[]??[]).map(String).join(' ')+'\n')));
		}
		return original(pid,funcs);
	};
};

const startBridge = async (proc: NativeProc, init: NativeInit): Promise<void> => {
	const kernel = vibe ?? (await getKernel());
	const manager = kernel.manager;
	const name = (proc.hostPath ?? proc.name).split('/').pop() || proc.name;
	let command = proc.hostPath && manager.hasBinary(proc.hostPath) ? proc.hostPath : '/bin/' + name;
	let args = init.argv.slice(1);
	let cwd = init.cwd || KERNEL_HOME;
	try {
		if (!(await kernel.fs.stat(cwd)).isDirectory) cwd = KERNEL_HOME;
	} catch {
		cwd = KERNEL_HOME;
	}
	let env: Record<string, string> = {
		...KERNEL_ENV,
		...init.env,
		HOME: KERNEL_HOME,
		SHELL: KERNEL_SHELL,
		PWD: cwd,
	};
	// execve of a script supplies the interpreter as argv[0] and the
	// original file path in hostPath. Resolve env before reserving the
	// Dusk PID, so the node runtime uses the same kernel process record.
	if (init.argv[0] === '/usr/bin/env' || name === 'env') {
		const result = await envInvocation(kernel.fs,manager,args,cwd,env);
		if ('command' in result) {
			const resolved: GuestExec=result;
			command=resolved.command;args=resolved.args;env=resolved.env;
		} else command='/usr/bin/env';
	} else if (init.argv[0] === '/bin/node' && name !== 'node') {
		command='/bin/node';
	}
	const fdOf = (fd: number): NativeFd | undefined => init.fds.find((entry) => entry.fd === fd);
	const terminal = [0, 1, 2].map(fdOf).find((entry) => entry?.kind === KIND_PTS && entry.id != null);
	const bridge: Bridge = { proc, duskPid: 0, pty: terminal?.id ?? 0, master: null, duskEnded: false, nativeEnded: false };
	bridges.set(proc, bridge);
	const end = (code: number): void => {
		bridge.duskEnded = true;
		clearProcessSignals(manager,bridge.duskPid || proc.pid);
		bridge.releaseTransport?.();
		bridges.delete(proc);
		const exits=(manager as unknown as {exitedAccounting?:Map<number,ExitAccounting>}).exitedAccounting;
		const accounting=exits?.get(bridge.duskPid);
		exits?.delete(bridge.duskPid);
		if (!bridge.nativeEnded) nativeKernel?.hostExit(proc, code & 0xff,0,accounting);
	};

	// A shell a terminal emulator starts on its own PTY (the JS
	// xfce4-terminal through the session pty.spawn; no shell bridge is its
	// parent) takes the PTY path below, as the wasm xfce4-terminal's shell
	// does: the same Dusk line discipline, echo and bracketed paste bytes.
	// The foreground handoff is for commands a shell starts.
	const terminalShell = init.foreground && ['dsh', 'sh', 'jsh'].includes(name) && ![...bridges.values()].some(b => b.proc.pid === proc.ppid);
	if (terminal?.id != null && init.foreground && !terminalShell) {
		const registry=manager as unknown as {resolveAlias(command:string,args:string[]):{cmd:string};streamingHostBinaries:Map<string,unknown>};
		if(registry.streamingHostBinaries.has(registry.resolveAlias(command,args).cmd)){
			const signals=new Set<(signal:number)=>void>();
			bridge.streamSignals=signals;
			const endpoint=(fd:number)=>{
				const entry=fdOf(fd);
				if(entry?.id==null)throw Error('EBADF');
				return entry.id;
			};
			const tty={
				isatty:(fd:number)=>fdOf(fd)?.kind===KIND_PTS,
				async read(max=65536,wait=true):Promise<Uint8Array|null>{
					if(!Number.isSafeInteger(max)||max<0)throw Error('EINVAL');
					if(max===0)return new Uint8Array();
					const r=await hostCall(proc,{op:K.READ,a:endpoint(0),b:Math.min(65536,max),c:wait?0:1});
					if(r.value===-6||r.value===-EINTR)return new Uint8Array();
					if(r.value<0)throw Error('read errno '+(-r.value));
					return r.value===0?null:r.bytes!.slice(0,r.value);
				},
				async write(fd:number,bytes:Uint8Array):Promise<number>{
					const r=await hostCall(proc,{op:K.WRITE,a:endpoint(fd),b:0,c:0,bytes});
					if(r.value<0)throw Error('write errno '+(-r.value));
					return r.value;
				},
				async ioctl(fd:number,request:number,bytes?:Uint8Array):Promise<Uint8Array>{
					if(fdOf(fd)?.kind!==KIND_PTS)throw Error('ENOTTY');
					const r=await hostCall(proc,{op:K.IOCTL,a:endpoint(fd),b:request,c:0,bytes});
					if(r.value<0)throw Error('ioctl errno '+(-r.value));
					return r.bytes??new Uint8Array();
				},
				onSignal(listener:(signal:number)=>void){signals.add(listener);return ()=>signals.delete(listener);},
			};
			// A lazy input stream and direct tty.read share fd 0. Consumers
			// choose one; no hidden read-ahead or second line discipline.
			const stdin=new ReadableStream<Uint8Array>({async pull(controller){
				for(;;){
					const bytes=await tty.read();
					if(bytes===null){controller.close();return;}
					if(bytes.length){controller.enqueue(bytes);return;}
				}
			}},{highWaterMark:0});
			const sink=(fd:number)=>async(bytes:Uint8Array)=>{
				for(let at=0;at<bytes.length;){
					const n=await tty.write(fd,bytes.subarray(at));
					if(n<=0)throw Error('short tty write');
					at+=n;
				}
			};
			try{
				const child=await spawnWithPid(kernel,proc.pid,()=>manager.spawn(command,args,{cwd,env,_parentPid:proc.ppid,_vibeForeground:{tty,stdin,stdout:sink(1),stderr:sink(2)}} as never) as unknown as Promise<DuskHandle>,proc.nice ?? init.nice ?? 0);
				bridge.duskPid=child.pid;
				if(bridge.nativeEnded)child.kill();
				if(child.pid!==proc.pid)throw Error('foreground Dusk PID mismatch');
				end(kernel.jobs.exitCode(child.pid,await child.exit));
			}finally{signals.clear();}
			return;
		}
		installDirectTty(manager);
		directTtys.set(proc.pid,{proc,init});
		try {
			const child=await spawnWithPid(kernel,proc.pid,()=>manager.spawn(command,args,{cwd,env,_parentPid:proc.ppid} as never) as unknown as Promise<DuskHandle>,proc.nice ?? init.nice ?? 0);
			bridge.duskPid=child.pid;
			// a shell on the terminal's own PTY is interactive, as on the
			// non-foreground PTY path below: SIGINT from Ctrl+C ends the
			// foreground job, not the shell (the JS xfce4-terminal starts its
			// shell here through the session pty.spawn, and dsh died with 130)
			if (['dsh', 'sh', 'jsh'].includes(name)) kernel.jobs.markInteractive(child.pid);
			if(bridge.nativeEnded)child.kill();
			if(child.pid!==proc.pid)throw Error('foreground Dusk PID mismatch');
			const code=kernel.jobs.exitCode(child.pid,await child.exit);
			end(code);
		} finally {directTtys.delete(proc.pid);}
		return;
	}

	if (terminal?.id != null) {
		const id = terminal.id;
		const size = await winsize(proc, id);
		await makeRaw(proc, id);
		const child = await spawnWithPid(kernel, proc.pid, () =>
			manager.spawn(command, args, { cwd, env, pty: size, _parentPid: proc.ppid } as never) as unknown as Promise<DuskHandle>,proc.nice ?? init.nice ?? 0
		);
		bridge.duskPid = child.pid;
		if (child.pid !== proc.pid) log('native-host: ' + name + ' is pid ' + proc.pid + ' in the session and ' + child.pid + ' in the vibeOS kernel');
		if (['dsh', 'sh', 'jsh'].includes(name)) kernel.jobs.markInteractive(child.pid);
		const master = child.master!;
		bridge.master = master;
		if (bridge.nativeEnded) child.kill();
		// the shell's output to the terminal, in order
		let writes: Promise<unknown> = Promise.resolve();
		let hungUp = false;
		const output = (bytes: Uint8Array): Promise<void> => {
			if (hungUp) return Promise.resolve();
			const copy = bytes.slice();
			const written = writes.then(async () => {
				for (let at = 0; at < copy.length;) {
					const reply = await hostCall(proc, {op:K.WRITE,a:id,b:0,c:0,bytes:copy.subarray(at)});
					if (reply.value === -EINTR) continue;
					if (reply.value <= 0) throw Error('terminal write errno '+(-reply.value));
					at += reply.value;
				}
			});
			writes = written.catch(() => undefined);
			return written;
		};
		const transport = new TerminalPtyPort({
			write: bytes => master.masterWrite(bytes),
			resize: dims => master.resize(dims.columns,dims.rows),
			// Foreground handoff always needs the current outer geometry.
			getWinsize: async () => {
				const reply = await hostCall(proc, { op: K.IOCTL, a: id, b: TIOCGWINSZ, c: 0 });
				if (reply.value < 0 || !reply.bytes || reply.bytes.length < 4)
					throw Error('terminal winsize ioctl failed: '+reply.value);
				const view = new DataView(reply.bytes.buffer, reply.bytes.byteOffset, reply.bytes.byteLength);
				const rows = view.getUint16(0,true), columns = view.getUint16(2,true);
				if (!rows || !columns) throw Error('terminal winsize is unallocated');
				return {rows,columns,pixelWidth:reply.bytes.length>=8?view.getUint16(4,true):0,pixelHeight:reply.bytes.length>=8?view.getUint16(6,true):0};
			},
			output,
			error: error => log('terminal transport: '+errorText(error)),
		}, {columns:size.cols,rows:size.rows,pixelWidth:size.pixelWidth,pixelHeight:size.pixelHeight});
		bridge.transport = transport;
		bridge.releaseTransport = registerTerminalPort(child.pid,transport);
		master.onMasterData(bytes => { void output(bytes).catch(() => undefined); });
		// what the terminal types, to the shell
		void (async () => {
			for (;;) {
				const reply = await hostCall(proc, { op: K.READ, a: id, b: 65536, c: 0 });
				if (reply.value > 0 && reply.bytes) {
					if (nativeKernelFeaturesWanted()) await transport.writeFromOuter(reply.bytes.slice(0, reply.value));
					else transport.write(reply.bytes.slice(0, reply.value));
					continue;
				}
				if (reply.value === -EINTR) continue;
				break;
			}
			// the terminal went away: the shell gets SIGHUP
			hungUp = true;
			bridge.releaseTransport?.();
			if (!bridge.duskEnded) {
				try {
					kernel.jobs.deliver(child.pid, 'SIGHUP');
				} catch {
					// it ended meanwhile
				}
			}
		})();
		const code = kernel.jobs.exitCode(child.pid, await child.exit);
		// a write to a terminal that hung up may never be answered
		await Promise.race([writes, new Promise((resolve) => setTimeout(resolve, hungUp ? 0 : 2000))]);
		end(code);
		return;
	}

	const child = await spawnWithPid(kernel, proc.pid, () =>
		manager.spawn(command, args, { cwd, env, _parentPid: proc.ppid } as never) as unknown as Promise<DuskHandle>,proc.nice ?? init.nice ?? 0
	);
	bridge.duskPid = child.pid;
	if (bridge.nativeEnded) child.kill();
	const input = fdOf(0);
	void (async () => {
		try {
			if (input?.id != null || input?.kh != null) {
				for (;;) {
					const reply =
						input.id != null
							? await hostCall(proc, { op: K.READ, a: input.id, b: 65536, c: 0 })
							: await hostCall(proc, { op: K.FS, a: FS_READ, b: input.kh!, c: 65536, bytes: fsPayload(null) });
					if (reply.value === -EINTR) continue;
					if (reply.value <= 0 || !reply.bytes) break;
					const data = input.id != null ? reply.bytes.slice(0, reply.value) : reply.bytes.slice(8, 8 + reply.value);
					await child.stdin.write(data);
				}
			}
		} finally {
			await child.stdin.close().catch(() => undefined);
		}
	})();
	const [code] = await Promise.all([
		child.exit,
		pumpStream(child.stdout, sinkFor(proc, 1, fdOf(1))),
		pumpStream(child.stderr, sinkFor(proc, 2, fdOf(2))),
	]);
	end(kernel.jobs.exitCode(child.pid, code));
};

const kernelHost: VibeosNativeHost['kernelHost'] = {
	spawn: (proc, init) => {
		startBridge(proc, init).catch((error: unknown) => {
			log('native-host: FAIL ' + proc.name + '[' + proc.pid + ']: ' + errorText(error));
			bridges.delete(proc);
			nativeKernel?.hostExit(proc, 127);
		});
	},
	signal: (proc, signal) => {
		const bridge = bridges.get(proc);
		if (!bridge || !vibe || bridge.duskEnded) return;
		const kernel = vibe;
		if(signal!==18 && dispatchProcessSignal(kernel.manager,bridge.duskPid || proc.pid,signal))return;
		if(bridge.streamSignals){for(const listener of bridge.streamSignals){try{listener(signal);}catch(error){log(errorText(error));}}}
		if (signal === SIGWINCH && bridge.pty && bridge.master) {
			const master = bridge.master;
			if(bridge.transport && (nativeKernelFeaturesWanted() || bridge.transport.ownsForeground)){
				void bridge.transport.refreshWinsize().catch(error=>log('terminal winsize: '+errorText(error)));
				return;
			}
			void winsize(proc, bridge.pty).then(({cols,rows,pixelWidth,pixelHeight}) => {
				if (bridge.transport) bridge.transport.resize({columns:cols,rows,pixelWidth,pixelHeight});
				else master.resize(cols,rows);
			});
			return;
		}
		if(signal===SIGWINCH&&directTtys.has(proc.pid)&&bridge.duskPid){
			const manager=kernel.manager as unknown as {_deliverSignalWithPayload(pid:number,signal:string,payload:unknown):void};
			void winsize(proc,bridge.pty).then(({cols,rows})=>manager._deliverSignalWithPayload(bridge.duskPid,'SIGWINCH',{cols,rows}));
			return;
		}
		const name = signalName(signal);
		if (!name || !bridge.duskPid) return;
		try {
			kernel.jobs.deliver(bridge.duskPid, name);
		} catch {
			// the Dusk process already ended
		}
	},
	reaped: (proc) => {
		const bridge = bridges.get(proc);
		if (!bridge) return;
		bridge.nativeEnded = true;
		bridge.releaseTransport?.();
		bridge.streamSignals?.clear();
		if(vibe){
			clearProcessSignals(vibe.manager,bridge.duskPid || proc.pid);
			if(bridge.duskPid)cancelPythonProcess(vibe.manager,bridge.duskPid);
		}
		if (bridge.duskEnded || !bridge.duskPid || !vibe) return;
		try {
			vibe.jobs.deliver(bridge.duskPid, 'SIGKILL');
		} catch {
			// it ended meanwhile
		}
	},
};

// ---- native programs as commands of the vibeOS kernel ----

const nativeEnv = (env: Record<string, string>, cwd: string): Record<string, string> => {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(env))
		if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && !privateEnv.test(key)) out[key] = String(value);
	out['PWD'] = cwd;
	return out;
};

const nativeCommand =
	(kernel: VibeKernel, name: string, program = name) =>
	({ args, cwd, env, stdin, stdout, stderr, pid, callerPid, argv0 }: {
		args: string[]; cwd: string; env: Record<string, string>; stdin: ReadableStream<Uint8Array>;
		stdout(chunk: Uint8Array): Promise<void>; stderr(chunk: Uint8Array): Promise<void>;
		pid?: number; callerPid?: number; argv0?: string;
	}) => {
		// jobControl exposes this intent only during manager.spawn(). Capture it
		// synchronously in the host binary callback, before starting or awaiting
		// the session; redirected/pipelined commands must still use pipes.
		const toTerminal = callerPid !== undefined && kernel.jobs.startsToTerminal(callerPid);
		const abort = new AbortController();
		const exit = (async (): Promise<number> => {
			let child: import('./nativeSession').GuestStream | import('./nativeSession').GuestPty | undefined;
			const reader = stdin.getReader();
			let input: Promise<void> | undefined;
			try {
				const session = runningNativeSession() ?? await startNativeSession();
				if (abort.signal.aborted) return 128 + SIGKILL;
				const options = { executable: program, fixedPid: pid, callerPid, cwd, env: nativeEnv(env, cwd), signal: abort.signal };
				const shell = toTerminal
					? [...bridges.values()].find(b => b.duskPid === callerPid && b.pty && !b.nativeEnded) : undefined;
				if (shell) {
					const size = await winsize(shell.proc, shell.pty);
					let writable: (() => void) | undefined;
					let ended = false;
					child = await session.pty.spawn([argv0 ?? name, ...args], {...options, rows: size.rows, columns: size.cols, pixelWidth: 0, pixelHeight: 0}, {
						onData: stdout, onExit: () => { ended = true; writable?.(); }, onEnd: () => { ended = true; writable?.(); }, onWritable: () => writable?.()
					});
					const tty = child;
					input = (async () => {
						for (;;) {
							const chunk = await reader.read();
							if (chunk.done) { await tty.write(Uint8Array.of(4)); return; }
							let at = 0;
							while (at < chunk.value.length && !abort.signal.aborted && !ended) {
								const n = await tty.write(chunk.value.subarray(at)).catch(e => { if (e.errno === 6) return 0; throw e; });
								if (n > 0) at += n;
								else await new Promise<void>(r => { writable = r; });
							}
						}
					})();
				} else {
					const pipe = await session.spawnStream([argv0 ?? name, ...args], options);
					child = pipe;
					input = (async () => {
						try {
							for (;;) {
								const chunk = await reader.read();
								if (chunk.done) break;
								let at = 0;
								while (at < chunk.value.length) {
									const n = await pipe.write(chunk.value.subarray(at)).catch(e => { if (e.errno === 6) return 0; throw e; });
									if (n > 0) at += n;
									else if (!await pipe.waitWritable()) return;
								}
							}
						} finally { await pipe.closeInput(); }
					})();
				}
				const job = child;
				if (pid) kernel.jobs.setForeign(pid, signal => { const n = SIGNALS[signal]; if (n) void job.signal(n); });
				void input.catch(() => {});
				const killJob = () => { void job.signal(SIGKILL).catch(() => {}); };
				abort.signal.addEventListener('abort', killJob, {once:true});
				if (abort.signal.aborted) killJob();
				const drain = async (read: () => Promise<Uint8Array | null>, sink: (b: Uint8Array) => Promise<void>) => {
					for (;;) { const b = await read(); if (b === null) return; await sink(b); }
				};
				const drains = 'readError' in job ? [drain(() => job.read(), stdout), drain(() => job.readError(), stderr)] : [];
				const [status] = await Promise.all([job.wait(), ...drains]);
				return shellExitStatus(status);
			} catch (error) {
				if (abort.signal.aborted) return 128 + SIGKILL;
				await stderr(encoder.encode(name + ': ' + errorText(error) + '\n'));
				return 127;
			} finally {
				if (pid) kernel.jobs.setForeign(pid, null);
				void reader.cancel().catch(() => {});
				await child?.close();
			}
		})();
		return { exit, kill: () => abort.abort() };
	};

// xfce-open and exo-open (XFCE's launcher of preferred applications, what
// Thunar's "Open Terminal Here" and many desktop files run): the session's
// terminal and file manager, the text editor for files, and the vibeOS
// browser for web addresses (through window.vibeosApps when the vibeOS
// application registry is installed)
interface AppsApi {
	launch(name: string, args?: string[]): Promise<boolean>;
}
const appsApi = (): AppsApi | null => (window as unknown as { vibeosApps?: AppsApi }).vibeosApps ?? null;
const openCommand = (kernel: VibeKernel, name: string) => async ({ args, cwd }: { args: string[]; cwd: string }) => {
	const usage = 'usage: ' + name + ' [--working-directory DIR] [--launch TYPE [PARAMETER...] | URL-OR-FILE...]\n';
	let directory = cwd;
	let launch: string | null = null;
	const rest: string[] = [];
	for (let index = 0; index < args.length; index++) {
		const arg = args[index];
		if (arg === '--working-directory') directory = args[++index] ?? directory;
		else if (arg.startsWith('--working-directory=')) directory = arg.slice('--working-directory='.length);
		else if (arg === '--launch') launch = args[++index] ?? '';
		else if ((arg === '--help' || arg === '-h') && launch === null && rest.length === 0) return { stdout: usage, stderr: '', status: 0 };
		else rest.push(arg);
	}
	const absolute = (path: string): string => (path.startsWith('/') ? path : (cwd === '/' ? '' : cwd) + '/' + path);
	// g_file_new_for_commandline_arg: a file: URI names its own path and
	// another URI stays as it is; only a plain path is relative to the
	// working directory. xfdesktop and the directory menu pass file: URIs to
	// --launch FileManager, and Thunar got /home/user/file:///home/user/...
	const commandlineArg = (arg: string): string => {
		if (/^file:\/\//i.test(arg)) return decodeURIComponent(arg.replace(/^file:\/\/(localhost)?/i, '')) || '/';
		if (/^[a-z][a-z0-9+.-]*:/i.test(arg)) return arg;
		return absolute(arg);
	};
	const run = async (argv: string[]): Promise<string | null> => {
		try {
			const session = await startNativeSession();
			const dir = under(directory, NATIVE_HOME) || under(directory, NATIVE_TMP) ? directory : NATIVE_HOME;
			await launchPreferredApplication(session,argv,dir);
			return null;
		} catch (error) {
			return name + ': ' + argv[0] + ': ' + errorText(error) + '\n';
		}
	};
	const web = async (url?: string): Promise<string | null> => {
		const apps = appsApi();
		if (!apps) return name + ': no web browser: the vibeOS application registry (window.vibeosApps) is not installed\n';
		const argv = url ? ['--launch', 'WebBrowser', url] : ['--launch', 'WebBrowser'];
		return (await apps.launch('xfce-open', argv)) ? null : name + ': the web browser did not start\n';
	};
	const errors: string[] = [];
	if (launch !== null) {
		const type = launch.toLowerCase();
		let error: string | null;
		if (type === 'terminalemulator') {
			const argv = ['xfce4-terminal', '--working-directory', absolute(directory)];
			if (rest.length > 0) {
				if (rest[0].startsWith('-')) argv.push(...rest);
				else if (rest.length === 1) argv.push('-e', rest[0]);
				else argv.push('-x', ...rest);
			}
			error = await run(argv);
		}
		else if (type === 'filemanager') error = await run(['thunar', ...(rest.length ? rest.map(commandlineArg) : [absolute(directory)])]);
		else if (type === 'webbrowser') error = await web(rest[0]);
		else error = name + ': no preferred application for "' + launch + '"\n';
		if (error) errors.push(error);
	} else {
		if (!rest.length) return { stdout: '', stderr: usage, status: 2 };
		for (const target of rest) {
			let error: string | null;
			if (/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith('file:')) error = await web(target);
			else {
				const path = absolute(target.startsWith('file://') ? decodeURIComponent(target.slice(7)) : target);
				let directoryTarget = false;
				try {
					directoryTarget = (await kernel.fs.stat(path)).isDirectory;
				} catch {
					errors.push(name + ': ' + target + ': No such file or directory\n');
					continue;
				}
				error = await run(directoryTarget ? ['thunar', path] : ['mousepad', path]);
			}
			if (error) errors.push(error);
		}
	}
	return { stdout: '', stderr: errors.join(''), status: errors.length ? 1 : 0 };
};

const registerStreaming = (
	manager: ProcessManager,
	name: string,
	run: (context: { args: string[]; cwd: string }) => Promise<{ stdout: string; stderr: string; status: number }>
): void => {
	manager.registerStreamingHostBinary(name, ({ args, cwd, stdout, stderr }) => ({
		exit: (async () => {
			const result = await run({ args, cwd });
			if (result.stdout) await stdout(encoder.encode(result.stdout));
			if (result.stderr) await stderr(encoder.encode(result.stderr));
			return result.status;
		})(),
		kill: () => undefined,
	}));
	manager.registerAlias('/bin/' + name, name);
};

let commandsInstalled: Promise<void> | null = null;
export const installNativeCommands = (kernel: VibeKernel): Promise<void> => {
	commandsInstalled ??= (async () => {
		vibe = kernel;
		// Published native commands need a real foreground PTY on the default
		// desktop too. Keep the extended host/program resolver opt-in.
		setForegroundLauncher((callerPid, command, args, options, onStart) => {
			const port = terminalPort(callerPid), session = runningNativeSession();
			if (!port || !session || !kernel.manager.getProcessRecord(callerPid)) return undefined;
			const name = command.split('/').pop() || command;
			const launcherPath = command === '/bin/'+name || command === '/usr/bin/'+name;
			const native = nativeCommands.has(name) && (command === name || launcherPath);
			const manager = kernel.manager as unknown as {
				hasBinary(command:string):boolean; resolveAlias(command:string,args:string[]):{cmd:string};
				hostBinaries:Map<string,unknown>; streamingHostBinaries:Map<string,unknown>;
			};
			// A typed published userland launcher (stty, script) needs the
			// terminal's termios, winsize and job signals on the default
			// desktop, as a native command does. Its worker otherwise reads
			// a Dusk pipe: no TCGETS, and script's output only at exit. The
			// shell resolves a typed name to its path (vibe.commands.resolve).
			const userland = !native && launcherPath && kernel.userlandNames.has(name) && manager.hasBinary('/usr/bin/'+name);
			if (!native && !userland && !nativeKernelFeaturesWanted()) return undefined;
			const target = manager.resolveAlias(command,args).cmd;
			const registered = manager.hasBinary(command);
			const kind = native ? 'native' : registered ? 'host' : session.programKind(command);
			if (!kind) return undefined;
			if (kind === 'host' && manager.hostBinaries.has(target) && !manager.streamingHostBinaries.has(target)) return undefined;
			const cwd=options.cwd ?? KERNEL_HOME;
			return port.run(session.pty.spawn.bind(session.pty), [command,...args], {
				executable:native?(nativeCommandPrograms.get(name) ?? name):kind==='host'&&registered?'vibeos-host':command, callerPid, cwd,
				env:kind==='native'?nativeEnv(options.env??{},cwd):options.env,
			}, job=>onStart(job.pid,job.signal.bind(job))).then(shellExitStatus);
		});
		let table: Record<string, { alias?: string }>;
		try {
			const response = await fetch(assetUrl(nativeSessionBase + 'programs.json'), { cache: 'no-cache' });
			if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) throw Error('HTTP ' + response.status);
			table = (await response.json()) as Record<string, { alias?: string }>;
		} catch (error) {
			console.warn('vibeOS: the native session is not staged; its programs are not commands', error);
			return;
		}
		const manager = kernel.manager;
		extendGuestIpc(manager,(pid,funcs)=>{
			const reply=(send:Parameters<IpcFunc>[1],task:()=>Promise<unknown>)=>{void task().then(value=>send({value}),e=>send({error:errorText(e)}));};
			const procPath=(m:Record<string,unknown>)=>{
				const path=String(m['path']);
				if(!/^\/(proc|sys)(\/|$)/.test(path)||path.split('/').includes('..'))throw Error('EINVAL: proc path');
				return path;
			};
			const getSession=()=>runningNativeSession()??startNativeSession();
			funcs['vibe.proc.available']=(m,send)=>reply(send,async()=>{
				const session=await getSession();
				return session.procAvailable(procPath(m),m['field']==null?null:String(m['field']),pid);
			});
			funcs['vibe.proc.read']=(m,send)=>reply(send,async()=>{
				const session=await getSession();
				const op=String(m['op']??'read');
				if(!['read','stat','list','readlink'].includes(op))throw Error('EINVAL: proc operation');
				const result=await session.readProc(op,procPath(m),pid);
				return ArrayBuffer.isView(result)?Array.from(result as Uint8Array):result;
			});
			funcs['vibe.proc.batch']=(m,send)=>reply(send,async()=>{
				const ops=m['ops'];
				if(!Array.isArray(ops)||ops.length>4096)throw Error('EINVAL: proc batch');
				const session=await getSession();
				return await Promise.all(ops.map(async entry=>{
					if(!entry||typeof entry!=='object')return {ok:false,error:'EINVAL: proc batch entry'};
					const req=entry as Record<string,unknown>;
					try{
						const path=procPath(req);
						const op=String(req['op']??'read');
						if(op==='available'){
							const val=await session.procAvailable(path,req['field']==null?null:String(req['field']),pid);
							return {ok:true,value:val===true};
						}
						if(!['read','stat','list','readlink'].includes(op))throw Error('EINVAL: proc operation');
						const result=await session.readProc(op,path,pid);
						return {ok:true,value:ArrayBuffer.isView(result)?Array.from(result as Uint8Array):result};
					}catch(e){
						return {ok:false,error:errorText(e)};
					}
				}));
			});
			// the shared-mime-info database lives in the session's root file
			// system only; the JS gio (src/userland/xdg-utils) reads it here
			funcs['vibe.sysdata.read']=(m,send)=>reply(send,async()=>{
				const path=String(m['path']);
				if(!/^\/usr\/share\/mime\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(path))throw Error('EINVAL: system data path');
				const session=await getSession();
				return await session.fs('read',path);
			});
			funcs['vibe.proc.kill']=(m,send)=>reply(send,async()=>{
				const session=await getSession();
				const target=Number(m['pid']),sig=Number(m['signal']);
				if(!Number.isSafeInteger(target)||target<=0||!Number.isInteger(sig)||sig<0||sig>64)throw Error('EINVAL: kill');
				return session.killAcknowledged(target,sig);
			});
			funcs['vibe.proc.setpriority']=(m,send)=>reply(send,async()=>{
				const session=await getSession();
				const result=await session.setPriority(Number(m['pid']??0),Number(m['nice']),pid,Number(m['which']??0));
				if(result<0)throw Error(({2:'EACCES',28:'EINVAL',71:'ESRCH',63:'EPERM',52:'ENOSYS'} as Record<number,string>)[-result]??'EIO');
				return result;
			});
			funcs['vibe.proc.getpriority']=(m,send)=>reply(send,async()=>{
				const session=await getSession();
				const result=await session.getPriority(Number(m['pid']??0),pid,Number(m['which']??0));
				if(result<0)throw Error(({28:'EINVAL',71:'ESRCH'} as Record<number,string>)[-result]??'EIO');
				return result-20;
			});
		});
		// a selected port's JS-only program is a command like the packaged ones
		for (const name of jsOnlyProgramsSelected(new URLSearchParams(location.search))) if (!Object.hasOwn(table, name)) table[name] = {};
		for (const name of Object.keys(table)) {
			if (notCommands.has(name) || !/^[a-z0-9][a-z0-9._+-]*$/i.test(name)) continue;
			manager.registerStreamingHostBinary(name, nativeCommand(kernel, name));
			runtimeManager(manager).setBinaryRuntime(name, 'wasm');
			manager.registerAlias('/bin/' + name, name);
			nativeCommands.add(name);
		}
		if (table.busybox) {
			const { readNativeLaunchers } = await import('./nativeApplications');
			const descriptors = await readNativeLaunchers(assetUrl(nativeSessionBase), busyboxLaunchers);
			for (const path of busyboxApplets) if (!descriptors.has(path)) descriptors.set(path, busyboxLauncher);
			const registry = manager as typeof manager & { registerNativeDescriptor(path: string, source: string): void };
			for (const [path, descriptor] of descriptors) {
				const name = path.slice('/bin/'.length);
				// Opt-in coreutils stty already owns its aliases; do not
				// replace it or any genuine registered command.
				if (manager.hasBinary(path) || manager.hasBinary('/usr/bin/' + name) || manager.hasBinary(name)) continue;
				manager.registerStreamingHostBinary(name, nativeCommand(kernel, name, 'busybox'));
				runtimeManager(manager).setBinaryRuntime(name, 'wasm');
				manager.registerAlias(path, name);
				registry.registerNativeDescriptor(path, descriptor);
				nativeCommands.add(name);
				nativeCommandPrograms.set(name, 'busybox');
			}
		}
		for (const name of ['xfce-open', 'exo-open'])
			if (!manager.hasBinary(name) && !manager.hasBinary('/bin/' + name)) registerStreaming(manager, name, openCommand(kernel, name));
		if (!manager.hasBinary('xflock4') && !manager.hasBinary('/bin/xflock4')) {
			registerStreaming(manager, 'xflock4', async () => {
				try {
					await getVirtualSessionActions().invoke('lock');
					return { stdout: '', stderr: '', status: 0 };
				} catch (error) {
					return { stdout: '', stderr: 'xflock4: ' + errorText(error) + '\n', status: 1 };
				}
			});
		}
		setForeignProcessSource({
			list: (): ForeignProcess[] => {
				const session = runningNativeSession();
				if (!session) return [];
				return session
					.processes()
					.filter((proc) => !proc.host)
					.map((proc) => ({ pid: proc.pid, ppid: proc.ppid, pgid: proc.pgid, name: proc.name, argv: proc.argv }));
			},
			signal: (pid, signal) => {
				const session = runningNativeSession();
				const number = SIGNALS[signal];
				if (!session || !number) return false;
				return session.kill(pid, number) >= 0;
			},
		});
	})();
	return commandsInstalled;
};

// the names native programs find in the session's PATH as vibeOS commands
const hostCommandNames = (kernel: VibeKernel): string[] => {
	const names = new Set<string>();
	for (const entry of kernel.manager.listBinaries()) {
		const name = entry.startsWith('/usr/bin/') ? entry.slice(9) : entry.startsWith('/bin/') ? entry.slice(5) : entry.includes('/') ? '' : entry;
		if (name && !nativeCommands.has(name) && /^[A-Za-z0-9._+-]+$/.test(name)) names.add(name);
	}
	return [...names].sort();
};

// the session ended: what waited on its processes ends with SIGHUP
export const nativeSessionEnded = (): void => {
	for (const [pid, end] of [...running]) {
		running.delete(pid);
		end(128 + 1);
	}
	for (const bridge of [...bridges.values()]) kernelHost.reaped(bridge.proc);
	bridges.clear();
	nativeKernel = null;
	files = null;
};

// Both block commands and the system bus use the owner's singleton. The
// modules are optional until their owner lands; a partial installation is
// an integration error, never a replacement with a second registry.
const registryModules=import.meta.glob('../userland/block-devices/sessionRegistry.ts') as Record<string,()=>Promise<{sessionBlockRegistry:SessionBlockRegistry}>>;
const providerModules=import.meta.glob('../userland/block-devices/blockProviders.ts') as Record<string,()=>Promise<{createBlockProviders(registry:SessionBlockRegistry):SessionSystemBusProviders}>>;
let blockRegistryInstall:Promise<void>|undefined;
const installProductionBlockRegistry=()=>blockRegistryInstall??=(async()=>{
	const registry=Object.values(registryModules)[0],providers=Object.values(providerModules)[0];
	if(!registry&&!providers)return;
	if(!registry||!providers)throw Error('Incomplete session block device provider');
	const [{sessionBlockRegistry},{createBlockProviders}]=await Promise.all([registry(),providers()]);
	installSessionBlockRegistry(sessionBlockRegistry,createBlockProviders(sessionBlockRegistry));
})();

let installed = false;
export const installNativeHost = (): void => {
	if (installed) return;
	installed = true;
	const host: VibeosNativeHost = {
		blockSnapshot,
		diskSnapshot: () => diskMountManager.getDiskSnapshot(),
		networkSnapshot:guestNetworkSnapshot,
		systemBusContext:()=>nativeKernelFeaturesWanted()&&files?sessionSystemBusContext(()=>files?.drain?.()??Promise.resolve()):undefined,
		bindBlockLease:(pid,device)=>{const release=bindBlockLease(pid,device);return async()=>{await files?.drain?.();release();};},
		attachSession: async (options) => {
			if(nativeKernelFeaturesWanted())await installProductionBlockRegistry();
			const kernel = await getKernel();
			vibe = kernel;
			// The opt-in native session selected the browser's IANA zone and
			// supplied the exact TZif bytes from its pinned database.
			if (options.timezone) {
				const { name, bytes } = options.timezone;
				if (name !== Intl.DateTimeFormat().resolvedOptions().timeZone)
					throw Error('Native session time zone differs from browser');
				await kernel.fs.writeFileBytes('/etc/localtime', bytes);
				await kernel.vfs.chown('/etc/localtime', 0, 0);
				await kernel.vfs.chmod('/etc/localtime', 0o444);
				KERNEL_ENV.TZ = name;
			}
			await installNativeCommands(kernel);
			log = options.log;
			if (options.home !== NATIVE_HOME) throw Error('the session home ' + options.home + ' is not ' + NATIVE_HOME);
			files ??= kernelFsWanted() ? await createKernelFs(kernel, options.log) : createNativeFs(kernel, options.log);
			await files.applySkel(options.skel);
			return files;
		},
		commands: () => (vibe ? hostCommandNames(vibe) : []),
		appTree: async () => {
			const vfs=vibe?.vfs as (VibeKernel['vfs'] & {nativeAppTree?():Promise<NativeAppTree>})|undefined;
			const tree=await vfs?.nativeAppTree?.();
			// the /usr/bin descriptor of a selected port's JS-only program, as
			// the session build writes one for each wasm program
			const names=jsOnlyProgramsSelected(new URLSearchParams(location.search));
			if(!names.length)return tree;
			const encoder=new TextEncoder();
			return {dirs:tree?.dirs??[],links:tree?.links??[],files:[...(tree?.files??[]),...names.map(name=>({path:'/usr/bin/'+name,mode:0o100755,bytes:encoder.encode('#!vibeos-wasm '+name+'\n')}))]};
		},
		commandRuntimes: () => vibe ? Object.fromEntries(hostCommandNames(vibe).map(name => [
			name, runtimeManager(vibe!.manager).runtimeForBinary('/bin/' + name)
		])) : {},
		kernelHost,
		allocPid: () => {
			if (!vibe) throw Error('the vibeOS kernel is not running');
			return counterOf(vibe).nextPid++;
		},
		kernelStarted: (kernel) => {
			nativeKernel = kernel;
		},
		processes: () => {
			const duskList = vibe
				? vibe.processes().map((p) => ({
						pid: p.pid,
						ppid: p.ppid,
						pgid: p.pgid,
						argv: [...p.argv],
						execPath: p.execPath,
						startTime: p.startTime,
						runtime: p.runtime,
						state: vibe!.jobs.state(p.pid),
						nice: p.nice,
						threadCount: p.threadCount,
						userMicros: p.userMicros,
						systemMicros: p.systemMicros,
						childUserMicros: p.childUserMicros,
						childSystemMicros: p.childSystemMicros,
					}))
				: [];
			const seen = new Set(duskList.map((p) => p.pid));
			const hostList = listHostProcesses()
				.filter((p) => !seen.has(p.pid))
				.map((p) => ({
					pid: p.pid,
					ppid: p.ppid,
					pgid: p.pgid,
					argv: [...p.cmdline],
					execPath: p.execPath,
					startTime: p.startTime,
					runtime: p.runtime,
					state: p.state,
					nice: p.nice,
					threadCount: p.threadCount,
					userMicros: p.userMicros,
					systemMicros: p.systemMicros,
					rssBytes: p.rssBytes,
					vsizeBytes: p.vsizeBytes,
				}));
			return [...duskList, ...hostList];
		},
		setNice:(pid,nice)=>vibe?.jobs.setNice(pid,nice)??false,
		signal: (pid, signal) => {
			if (getHostProcess(pid)) {
				if (signal === 0) return true;
				const name = signalName(signal);
				if (!name) return false;
				return signalHostProcess(pid, name);
			}
			if (!vibe || !vibe.processes().some((p) => p.pid === pid)) return false;
			if (signal === 0) return true;
			const name = signalName(signal);
			if (!name) return false;
			try {
				vibe.jobs.deliver(pid, name);
				return true;
			} catch {
				return false;
			}
		},
	};
	(window as unknown as { vibeosNativeHost?: VibeosNativeHost }).vibeosNativeHost = host;
};

