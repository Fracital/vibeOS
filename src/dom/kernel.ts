import { installGuestWispFactory } from './guestNetworkCounters';
import { nativeKernelFeaturesWanted } from './nativeKernelFeatures';
// Browser process and filesystem runtime backed by the independently maintained
// Dusk engine. Each guest JS process runs in its own Web Worker.
import type { BootReplResult } from '@nightnetwork/dusk';
import type { FSBackend } from '@nightnetwork/dusk';
import type * as LunaSshDusk from '@nightnetwork/lunassh/dusk';
import { registerGitCommand } from './git';
import { registerNpmCommands } from './npmCli';
import { registerProcessTools, setProcessStateSource } from './processTools';
import { registerEmulatorCommands } from './vibebox/qemuCli';
import { guardProcEnvironments } from './procSecurity';
import { createGuestFsBackend, normalizePath } from './guestFs';
import { extendGuestIpc, installGuestVfs, type GuestVfs } from './guestVfs';
import { googleDrive } from './googleDriveSync';
import { gvfsManager } from '../gvfs/manager';
import { gvfsMetadata } from '../gvfs/metadata';
import { GVfsTrashBackend } from '../gvfs/trash';
import { LiveEncryptedFs } from '../storage/gocryptfs/liveEncryptor';
import { maybeShowPlymouthLuksPrompt } from '../storage/gocryptfs/plymouthUnlock';
import { mountDiskImage } from '../storage/fs/diskMountManager';
import { MtpClient } from '../storage/mtp/mtpClient';
import { MtpMount } from '../storage/mtp/mtpMount';
import { defaultUserlandFiles, extendPublishedUserlandResolver, nativeCoreutilsDisabled, nativeCoreutilsEnabled, patchUserlandShellResolver, publishUserlandFiles } from '../userland/publication';
import { DEFAULT_LS_COLORS, DSH_CLI_PRELUDE } from '../userland/dshCli';
import { installJobControl, type JobControl } from './jobControl';
import { installPythonStreaming } from './pythonStream';
import { assetUrl } from './types';
import { DEFAULT_EXEC_PATH, envInvocation, executablePath, resolveShellExecutable, shebangScript } from './guestExec';
import { createJsRewriterBridge, prewarmJsRewriter, type JsRewriterBridge } from './jsRewriter';
import { getRelayUrl, startRelayProbe } from './relayEndpoints';
// build variant constants (astro.config.mjs, src/dom/variant.ts)
declare const __VIBEOS_NATIVE__: boolean | undefined;
declare const __VIBEOS_EMBED__: boolean | undefined;
type DuskProcessHandle = Awaited<ReturnType<BootReplResult['processManager']['spawn']>>;
type SpawnOptions = NonNullable<Parameters<BootReplResult['processManager']['spawn']>[2]>;
type RuntimeManager = BootReplResult['processManager'] & {
	runtimeForBinary(name: string): ProcessRuntime;
	setBinaryRuntime(name: string, runtime: ProcessRuntime): void;
};
export const runtimeManager = (manager: BootReplResult['processManager']): RuntimeManager => manager as RuntimeManager;

export const KERNEL_HOME = '/home/user';
export const KERNEL_WORKSPACE = '/home/user/workspace';
export const KERNEL_SHELL = '/bin/dsh';
export const KERNEL_ENV: Record<string, string> = {
	HOME: KERNEL_HOME,
	PWD: KERNEL_WORKSPACE,
	USER: 'user',
	HOSTNAME: 'vibeos',
	PATH: KERNEL_HOME + '/.npm-global/bin:/usr/local/bin:' + DEFAULT_EXEC_PATH,
	TERM: 'xterm-256color',
	SHELL: KERNEL_SHELL,
	HISTFILE: KERNEL_HOME + '/.dsh_history',
	HISTSIZE: '1000',
	DSH_PROMPT: '\u2b22 user@vibeos:',
	LS_COLORS: DEFAULT_LS_COLORS,
};

// pip for python3, on Pyodide's micropip. micropip installs into Pyodide's own
// site-packages, which a reload discards, so pip copies the newly installed top
// level entries into the persisted user site under ~/.local (pythonStream.ts
// adds that directory to sys.path on every run, as `pip install --user` and a
// Linux user site do). It runs as `pip`, `pip3` and `python3 -m pip`. Output
// and exit codes follow real pip for install, uninstall, list, freeze and
// show, as far as micropip allows; a package with no pure-Python or Pyodide
// wheel fails with micropip's message, the way pip fails when no wheel exists.
const PIP_SOURCE = [
	'import sys, os, asyncio, shutil, glob',
	'def _usersite():',
	"    p = os.path.expanduser('~/.local/lib/python%d.%d/site-packages' % sys.version_info[:2])",
	'    os.makedirs(p, exist_ok=True)',
	'    return p',
	'def _purelib():',
	'    import sysconfig',
	"    return sysconfig.get_path('purelib')",
	'def _dists():',
	'    import importlib.metadata as md',
	'    seen = {}',
	'    for d in md.distributions():',
	"        nm = d.metadata['Name']",
	'        if nm and nm not in seen:',
	'            seen[nm] = d.version',
	'    return sorted(seen.items(), key=lambda kv: kv[0].lower())',
	'async def _amain(argv):',
	'    site = _usersite()',
	'    if site not in sys.path:',
	'        sys.path.insert(0, site)',
	'    import importlib',
	'    importlib.invalidate_caches()',
	'    import io, pyodide_js',
	"    await pyodide_js.loadPackage('micropip', messageCallback=lambda m: None, errorCallback=lambda m: None)",
	'    import micropip',
	"    if not argv or argv[0] in ('-h', '--help', 'help'):",
	"        sys.stdout.write('Usage: pip <command> [options]' + chr(10) + 'Commands: install, uninstall, list, freeze, show' + chr(10))",
	'        return 0',
	'    cmd, rest = argv[0], argv[1:]',
	"    reqs = [x for x in rest if not x.startswith('-')]",
	"    if cmd == 'install':",
	'        if not reqs:',
	"            sys.stderr.write('ERROR: You must give at least one requirement to install' + chr(10))",
	'            return 1',
	'        pl = _purelib()',
	'        before = set(os.listdir(pl)) if os.path.isdir(pl) else set()',
	"        sys.stdout.write('Collecting ' + ' '.join(reqs) + chr(10))",
	'        _hold = sys.stdout',
	'        sys.stdout = io.StringIO()',
	'        try:',
	'            await micropip.install(reqs)',
	'        except Exception as e:',
	'            sys.stdout = _hold',
	"            sys.stderr.write('ERROR: ' + str(e) + chr(10))",
	'            return 1',
	'        sys.stdout = _hold',
	'        after = set(os.listdir(pl)) if os.path.isdir(pl) else set()',
	'        for entry in sorted(after - before):',
	'            src = os.path.join(pl, entry)',
	'            dst = os.path.join(site, entry)',
	'            try:',
	'                if os.path.isdir(src):',
	'                    if os.path.isdir(dst):',
	'                        shutil.rmtree(dst)',
	'                    shutil.copytree(src, dst)',
	'                else:',
	'                    shutil.copy2(src, dst)',
	'            except Exception:',
	'                pass',
	'        _inst = dict(_dists())',
	'        _msg = []',
	'        for _r in reqs:',
	"            _rn = _r.lower().replace('_', '-')",
	'            _k = next((k for k in _inst if k.lower() == _rn), _r)',
	'            _v = _inst.get(_k)',
	"            _msg.append(_k + '-' + _v if _v else _k)",
	"        sys.stdout.write('Successfully installed ' + ' '.join(_msg) + chr(10))",
	'        return 0',
	"    if cmd == 'uninstall':",
	'        import importlib.metadata as md',
	'        installed = dict(_dists())',
	'        removed = []',
	'        for name in reqs:',
	"            key = next((k for k in installed if k.lower() == name.lower().replace('_', '-')), None)",
	'            if key is None:',
	"                sys.stderr.write('WARNING: Skipping ' + name + ' as it is not installed.' + chr(10))",
	'                continue',
	'            try:',
	'                dist = md.distribution(key)',
	'                files = dist.files or []',
	'            except Exception:',
	'                files = []',
	'            for base in (site, _purelib()):',
	'                for f in files:',
	'                    try:',
	'                        os.remove(os.path.join(base, str(f)))',
	'                    except Exception:',
	'                        pass',
	"                for di in glob.glob(os.path.join(base, key.replace('-', '_') + '*.dist-info')):",
	'                    shutil.rmtree(di, ignore_errors=True)',
	'            try:',
	'                micropip.uninstall([key])',
	'            except Exception:',
	'                pass',
	"            removed.append(key + '-' + str(installed[key]))",
	'        if removed:',
	"            sys.stdout.write('Successfully uninstalled ' + ' '.join(removed) + chr(10))",
	'        return 0',
	"    if cmd in ('list', 'freeze'):",
	'        rows = _dists()',
	"        if cmd == 'freeze':",
	'            for n, v in rows:',
	"                sys.stdout.write(n + '==' + v + chr(10))",
	'        else:',
	"            sys.stdout.write('Package Version' + chr(10) + '------- -------' + chr(10))",
	'            for n, v in rows:',
	"                sys.stdout.write(n + ' ' + v + chr(10))",
	'        return 0',
	"    if cmd == 'show':",
	'        import importlib.metadata as md',
	'        rc = 0',
	'        for name in reqs:',
	'            try:',
	'                d = md.distribution(name)',
	"                sys.stdout.write('Name: ' + str(d.metadata['Name']) + chr(10) + 'Version: ' + str(d.version) + chr(10) + 'Summary: ' + str(d.metadata.get('Summary') or '') + chr(10))",
	'            except md.PackageNotFoundError:',
	"                sys.stderr.write('WARNING: Package(s) not found: ' + name + chr(10))",
	'                rc = 1',
	'        return rc',
	"    sys.stderr.write('ERROR: unknown command ' + chr(34) + cmd + chr(34) + chr(10))",
	'    return 2',
	'try:',
	'    _rc = asyncio.get_event_loop().run_until_complete(_amain(sys.argv[1:]))',
	'except SystemExit:',
	'    raise',
	'except Exception as _e:',
	"    sys.stderr.write('pip: ' + str(_e) + chr(10))",
	'    _rc = 1',
	'sys.exit(_rc)',
].join('\n');

export type KernelPhase = 'idle' | 'loading' | 'booting' | 'ready' | 'error';
export interface KernelStatus {
	phase: KernelPhase;
	message: string;
}
export interface KernelProcess {
	pid: number;
	stdin: DuskProcessHandle['stdin'];
	stdout: ReadableStream<Uint8Array>;
	stderr: ReadableStream<Uint8Array>;
	master?: DuskProcessHandle['master'];
	exit: Promise<number>;
	kill(): void;
}
export interface ProcessOptions {
	cwd?: string;
	env?: Record<string, string>;
	stdin?: string | Uint8Array;
	pty?: SpawnOptions['pty'];
	signal?: AbortSignal;
}
export interface ExecResult {
	stdout: string;
	stderr: string;
	exitCode: number;
}
export type ProcessRuntime = 'js' | 'wasm';
export interface GuestProcessInfo {
	pid: number;
	ppid: number;
	pgid: number;
	argv: string[];
	execPath: string;
	runtime: ProcessRuntime;
	cwd: string;
	startTime: number;
	nice: number;
	threadCount?: number;
	userMicros?: number;
	systemMicros?: number;
	childUserMicros?: number;
	childSystemMicros?: number;
}

let phase: KernelStatus = { phase: 'idle', message: '' };
const listeners = new Set<(status: KernelStatus) => void>();
const setPhase = (next: KernelPhase, message = ''): void => {
	phase = { phase: next, message };
	// boot timing, readable with performance.getEntriesByType('mark')
	performance.mark('vibeos:kernel-' + next);
	for (const listener of listeners) listener(phase);
};
export const getKernelStatus = (): KernelStatus => ({ ...phase });
export const onKernelStatus = (listener: (status: KernelStatus) => void): (() => void) => {
	listeners.add(listener);
	listener(getKernelStatus());
	return () => {
		listeners.delete(listener);
	};
};

type Dusk = typeof import('@nightnetwork/dusk');
type DuskWindow = Window & { vibeDusk?: Dusk };
let loading: Promise<Dusk> | undefined;
const loadDusk = (): Promise<Dusk> => {
	if ((window as DuskWindow).vibeDusk) return Promise.resolve((window as DuskWindow).vibeDusk!);
	loading ??= new Promise<Dusk>((resolve, reject) => {
		// loader.js only imports duskjs.js (tooling/stage-dusk.mjs): fetch both at
		// once instead of one after the other
		const preload = document.createElement('link');
		preload.rel = 'modulepreload';
		preload.href = assetUrl('/dusk/duskjs.js');
		document.head.append(preload);
		const script = document.createElement('script');
		script.type = 'module';
		script.src = assetUrl('/dusk/loader.js');
		script.onload = () => {
			const dusk = (window as DuskWindow).vibeDusk;
			if (dusk) resolve(dusk);
			else reject(Error('Dusk loaded without its module entry'));
		};
		script.onerror = () => reject(Error('The Dusk worker runtime could not be fetched'));
		document.head.append(script);
	}).catch((error) => {
		loading = undefined;
		throw error;
	});
	return loading;
};

// pick the reachable Wisp relay in the background so the first SSH or curl connection uses it
startRelayProbe();
// LunaSSH's Dusk command is served with the Dusk runtime (tooling/stage-dusk.mjs), as Nova is,
// and imported from there: its module also carries a Node-only socket transport (node:net)
// that a host page's bundler of src/dom/embed.ts cannot resolve (docs/EMBED.md)
let sshLoading: Promise<typeof LunaSshDusk> | undefined;
const loadSsh = (): Promise<typeof LunaSshDusk> => {
	sshLoading ??= (import(/* @vite-ignore */ new URL(assetUrl('/dusk/ssh/dusk.mjs'), location.origin).href) as Promise<typeof LunaSshDusk & {setGuestWebSocketFactory?: (factory:typeof WebSocket)=>void}>).then(module=>{installGuestWispFactory(module);return module;}).catch((error: unknown) => {
		sshLoading = undefined;
		throw error;
	});
	return sshLoading;
};
// LunaSSH's CLI accepts "-l user host" but does not split the familiar
// "user@host" syntax. Normalize both direct process calls and shell commands.
const normalizeSshArgs = (args: string[]): string[] => {
	const normalized = [...args];
	let explicitUser = false;
	let hostIndex = -1;
	for (let index = 0; index < normalized.length; index++) {
		const token = normalized[index];
		if (token === '-l') explicitUser = true;
		if (['-l', '-p', '-i', '-o'].includes(token)) {
			index++;
			continue;
		}
		if (!token.startsWith('-') && hostIndex < 0) hostIndex = index;
	}
	if (hostIndex < 0) return normalized;
	const input = normalized[hostIndex];
	const split = input.lastIndexOf('@');
	if (split < 1 || split === input.length - 1) return normalized;
	const user = input.slice(0, split);
	const hostname = input.slice(split + 1);
	if (!/^[\w.-]+$/.test(user) || /[\s@]/.test(hostname)) return normalized;
	normalized[hostIndex] = hostname;
	if (!explicitUser) normalized.unshift('-l', user);
	return normalized;
};
const makeNetworking = () => ({
	loadLibcurl: async () => {
		const url = new URL(assetUrl('/dusk/nova/nova_wasm.js'), location.origin).href;
		const nova = (await import(/* @vite-ignore */ url)) as {
			default: () => Promise<unknown>;
			LibCurl: new () => unknown;
			setGuestWebSocketFactory?: (factory:typeof WebSocket)=>void;
		};
		installGuestWispFactory(nova);
		await nova.default();
		return new nova.LibCurl();
	},
	get proxyUrl(): string {
		return getRelayUrl();
	},
});

const drain = async (stream: ReadableStream<Uint8Array>, limit: number): Promise<string> => {
	const decoder = new TextDecoder();
	const reader = stream.getReader();
	let total = '';
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (!value) continue;
		if (total.length < limit) total += decoder.decode(value, { stream: true }).slice(0, limit - total.length);
	}
	if (total.length < limit) total += decoder.decode();
	return total;
};

export interface VibeKernel {
	manager: BootReplResult['processManager'];
	fs: FSBackend;
	vfs: GuestVfs;
	jobs: JobControl;
	jsRewriter: JsRewriterBridge;
	// the userland launchers published under /usr/bin for this boot
	userlandNames: ReadonlySet<string>;
	spawn(command: string, args?: string[], options?: ProcessOptions): Promise<KernelProcess>;
	execFile(command: string, args?: string[], options?: ProcessOptions & { maxBuffer?: number }): Promise<ExecResult>;
	exec(command: string, options?: ProcessOptions & { maxBuffer?: number }): Promise<ExecResult>;
	kill(pid: number): boolean;
	pids(): number[];
	processes(): GuestProcessInfo[];
}

// The dsh shell (just-bash in a worker) ships a filesystem adapter that
// hardcodes modes and refuses symlinks, prints fixed ls -l owners and runs
// scripts without an abort signal. Route those through the guest VFS and
// job-control IPC. Every marker must match exactly once or boot fails closed.
// IPC from inside a running script is made in just-bash's trusted scope:
// Dusk delivers queued timer callbacks during a sync IPC call, and the
// defense-in-depth box would otherwise reject that eval and drop the timer
// (dsh now runs with the box off, see the Bash construction below).
const shellPrelude = String.raw`
var vibeTrusted=fn=>typeof DefenseInDepthBox!="undefined"&&DefenseInDepthBox?DefenseInDepthBox.runTrusted(fn):fn(),
vibeIpc=(f,args={})=>{let ipc=globalThis.ipc;if(!ipc)throw new Error("EIO: kernel IPC unavailable");let r=vibeTrusted(()=>ipc.send({f,...args}));if(r.error)throw new Error(String(r.error).split("\n")[0]);return r.value},
vibeLatin=a=>{let s="";for(let i=0;i<(a?a.length:0);i++)s+=String.fromCharCode(a[i]);return s},
vibeSleepCommand={name:"sleep",trusted:!1,async execute(argv,ctx){let own=()=>(init_sleep(),sleepCommand).execute(argv,ctx);if(!ctx.vibeFg||argv.includes("--help"))return own();let env={},token;for(let[k,v]of ctx.env.entries())env[k]=String(v);try{token=vibeIpc("vibe.child.start",{command:"sleep",args:argv,options:{cwd:ctx.cwd,env}})}catch{return own()}for(let killed=!1;;){!killed&&ctx.signal?.aborted&&(killed=!0,vibeIpc("vibe.child.kill",{token,signal:"SIGTERM"}));let r=vibeIpc("vibe.child.wait",{token,wait:50});if(r)return r.status>128&&ctx.signal?.poll?.(),{stdout:vibeLatin(r.stdout),stderr:vibeLatin(r.stderr),exitCode:killed?0:r.status};await new Promise(f=>_setTimeout(f,0))}}},
vibeJobCommand=name=>({name,trusted:!0,async execute(argv,ctx){try{if(name==="umask"){if(argv.length===0)return{stdout:vibeIpc("vibe.umask",{mask:null}).toString(8).padStart(4,"0")+"\n",stderr:"",exitCode:0};if(!/^[0-7]{1,4}$/.test(argv[0]))return{stdout:"",stderr:"dsh: umask: "+argv[0]+": octal number out of range\n",exitCode:1};vibeIpc("vibe.umask",{mask:parseInt(argv[0],8)});return{stdout:"",stderr:"",exitCode:0}}if(name==="kill"){let specs=argv.filter(a=>/^%/.test(a)),args=argv.filter(a=>!/^%/.test(a)),sig="TERM",skip=0;if(args[0]==="-s"&&args[1])sig=args[1],skip=2;else if(/^-[^-]/.test(args[0]||"")&&!/^-[lL]$/.test(args[0]))sig=args[0].slice(1),skip=1;args[skip]==="--"&&skip++;for(let spec of specs)vibeIpc("vibe.jobs.signal",{spec,signal:sig});if(specs.length&&args.length<=skip)return{stdout:"",stderr:"",exitCode:0};let env={};for(let[k,v]of ctx.env.entries())env[k]=String(v);let r=vibeIpc("process.spawnSync",{command:"/bin/kill",args,options:{cwd:ctx.cwd,env}});return{stdout:vibeLatin(r.stdout),stderr:vibeLatin(r.stderr),exitCode:r.status}}if(name==="jobs"){let r=vibeIpc("vibe.jobs.list");return{stdout:vibeLatin(r.stdout),stderr:vibeLatin(r.stderr),exitCode:0,stdoutKind:"bytes"}}if(name==="bg")return{stdout:vibeIpc("vibe.jobs.bg",{spec:argv[0]}),stderr:"",exitCode:0};let r=vibeIpc("vibe.jobs.fg",{spec:argv[0]});return{stdout:vibeLatin(r.stdout),stderr:vibeLatin(r.stderr),exitCode:r.status,stdoutKind:"bytes"}}catch(e){return{stdout:"",stderr:"dsh: "+(e&&e.message||e)+"\n",exitCode:1}}}});
(()=>{let st=s=>({isFile:!!s.isFile,isDirectory:!!s.isDirectory,isSymbolicLink:!!s.isSymlink,mode:s.mode&4095,rawMode:s.mode,size:s.size,mtime:new Date(s.mtimeMs),atime:new Date(s.atimeMs),ctime:new Date(s.ctimeMs),uid:s.uid,gid:s.gid,nlink:s.nlink,ino:s.ino}),P=TfsFs.prototype;
P.stat=async function(p){return st(vibeIpc("fs.stat",{path:p}))};
P.lstat=async function(p){return st(vibeIpc("fs.lstat",{path:p}))};
P.chmod=async function(p,m){vibeIpc("vibe.fs.chmod",{path:p,mode:m})};
P.utimes=async function(p,a,m){vibeIpc("vibe.fs.utimes",{path:p,atime:+a,mtime:+m})};
P.symlink=async function(t,p){vibeIpc("fs.symlink",{target:t,path:p})};
P.readlink=async function(p){return vibeIpc("fs.readlink",{path:p})};
P.realpath=async function(p){return vibeIpc("vibe.fs.realpath",{path:resolvePath("/",p)})};
P.readdirWithFileTypes=async function(p){return vibeIpc("vibe.fs.readdirTypes",{path:p})};P.ensureParent=function(){}})();
globalThis.__vibeLs={line(s){let m=s.rawMode??s.mode??(s.isDirectory?16877:33188),t=s.isSymbolicLink?"l":(m&61440)===16384?"d":(m&61440)===8192?"c":"-",r="",b="rwxrwxrwx";for(let i=0;i<9;i++)r+=m&256>>i?b[i]:"-";m&512&&(r=r.slice(0,8)+(m&1?"t":"T"));let o=u=>u===0?"root":u===1000||u===void 0?"user":String(u);return t+r+" "+(s.nlink??1)+" "+o(s.uid)+" "+o(s.gid)},async arrow(ctx,s,p){if(!s.isSymbolicLink)return"";try{return" -> "+await ctx.fs.readlink(p)}catch{return""}}};
globalThis.__vibeSignal=()=>{let ctl=new AbortController,signal=ctl.signal,last=0,fresh=!0,timer=null,listeners=0,check=()=>{let now=Date.now();if(signal.aborted||now-last<20)return;last=now;let q=[];try{q=vibeIpc("vibe.signal.poll")||[]}catch{}for(let s of q){if(fresh&&(s==="SIGINT"||s==="SIGQUIT"))continue;globalThis.__vibeInterrupted=s;ctl.abort();break}},loop=()=>vibeTrusted(()=>{timer=null;check();!signal.aborted&&listeners>0&&(timer=_setTimeout(loop,50))});check();fresh=!1;return{get aborted(){return check(),signal.aborted},get reason(){return signal.reason},addEventListener(t,f,o){signal.addEventListener(t,f,o);listeners++;timer===null&&typeof _setTimeout=="function"&&vibeTrusted(()=>{timer=_setTimeout(loop,50)})},removeEventListener(t,f,o){signal.removeEventListener(t,f,o);listeners=Math.max(0,listeners-1);listeners===0&&timer!==null&&(vibeTrusted(()=>_clearTimeout(timer)),timer=null)},throwIfAborted(){check(),signal.throwIfAborted()},poll(){return last=0,check(),signal.aborted},dispose(){timer!==null&&vibeTrusted(()=>_clearTimeout(timer));timer=null}}};
globalThis.__vibeHostCommand=(name,ctx,pathOverride)=>{let target;try{let env={};for(let[k,v]of ctx.state.env.entries())env[k]=String(v);if(pathOverride!==void 0)env.PATH=pathOverride;target=vibeIpc("vibe.commands.resolve",{name,cwd:ctx.state.cwd,env});if(!target)return null}catch{return null}return{name,path:target.path,trusted:!0,vibeRegistered:!0,async execute(argv,ctx){try{let env={};for(let[k,v]of ctx.env.entries())env[k]=String(v);let stdin=String(ctx.stdin??""),options={cwd:ctx.cwd,env};stdin.length>0&&(options.stdin=Array.from(stdin,c=>c.charCodeAt(0)&255));ctx.vibeTerminal&&(options.vibeTty=!0,ctx.vibeTtyOut&&(options.vibeTtyOut=!0));ctx.vibeForeground&&!options.vibeTtyOut&&(options.vibeForeground=!0);let cmd=target.command;cmd==="/bin/node"&&ctx.vibeTerminal&&argv.length===0&&(cmd="/bin/vibe-repl");if(ctx.vibeOut&&!options.vibeTtyOut)return await globalThis.__vibeOut.child(cmd,[...target.args,...argv],options,ctx);let r=vibeIpc("process.spawnSync",{command:cmd,args:[...target.args,...argv],options});r.status>128&&ctx.signal?.poll?.();return{stdout:vibeLatin(r.stdout),stderr:vibeLatin(r.stderr),exitCode:r.status}}catch(e){return{stdout:"",stderr:name+": "+(e&&e.message||e)+"\n",exitCode:127}}}}};
globalThis.__vibeBackground=(ctx,node)=>{let text=typeof node.sourceText=="string"?node.sourceText.replace(/\s*&\s*$/,""):typeof serializeStatement=="function"?serializeStatement({...node,background:!1}):"",env={};for(let[k,v]of ctx.state.env.entries())env[k]=String(v);try{let r=vibeIpc("vibe.jobs.spawn",{script:text,cwd:ctx.state.cwd,env});ctx.state.lastBackgroundPid=r.pid;ctx.state.lastExitCode=0;ctx.state.env.set("?","0");return{stdout:"",stderr:r.interactive?"["+r.id+"] "+r.pid+"\n":"",exitCode:0}}catch(e){return{stdout:"",stderr:"dsh: "+(e&&e.message||e)+"\n",exitCode:1}}};
globalThis.__vibeWait=args=>{try{let r=vibeIpc("vibe.jobs.wait",{specs:args.filter(a=>!/^-/.test(a))});return{stdout:vibeLatin(r.stdout),stderr:vibeLatin(r.stderr),exitCode:r.status}}catch(e){return{stdout:"",stderr:"dsh: wait: "+(e&&e.message||e)+"\n",exitCode:1}}};
globalThis.__vibeAfterExec=(r,sig,bash)=>{sig&&sig.dispose&&sig.dispose();let s=globalThis.__vibeInterrupted;if(!s)return bash&&bash.state&&(bash.state.lastExitCode=r.exitCode),r;globalThis.__vibeInterrupted=void 0;let n={SIGHUP:1,SIGINT:2,SIGQUIT:3,SIGUSR1:10,SIGUSR2:12,SIGPIPE:13,SIGALRM:14,SIGTERM:15}[s]||15;if(s!=="SIGINT"&&s!=="SIGQUIT"){let p=globalThis.process;r.stdout&&p?.stdout.write(r.stdout);r.stderr&&p?.stderr.write(r.stderr);p?.exit?.(128+n)}bash&&bash.state&&(bash.state.lastExitCode=128+n);return{...r,exitCode:128+n}};
{let why=e=>{let m=String(e&&e.message||e),c=/^(E[A-Z]+)/.exec(m)?.[1],p=/'([^']*)'/.exec(m)?.[1]||"",t={ENOENT:"No such file or directory",EACCES:"Permission denied",EPERM:"Operation not permitted",ENOTDIR:"Not a directory",EISDIR:"Is a directory",ENOSPC:"No space left on device",EROFS:"Read-only file system",ELOOP:"Too many levels of symbolic links"}[c];return"bash: "+(p?p+": ":"")+(t||m)+"\n"},pre=preOpenOutputRedirects,apply=applyRedirections;preOpenOutputRedirects=async function(ctx,r){try{return await pre(ctx,r)}catch(e){return{stdout:"",stderr:why(e),exitCode:1}}};applyRedirections=async function(ctx,res,...rest){try{return await apply(ctx,res,...rest)}catch(e){return{...res,stdout:"",stderr:(res&&res.stderr||"")+why(e),exitCode:1}}}}
// A builtin runs in the interpreter, not a spawned process. Its effective
// fds are the real caller fds with the shell's virtual pipes and redirections
// overlaid. Keep the overlay scoped to execution, not an output capture flag.
globalThis.__vibeFd={
number(value){let text=String(value);if(!/^\s*[+-]?\d+\s*$/.test(text))return -1;let n=Number(text);return Number.isSafeInteger(n)&&n>=0&&n<=2147483647?n:-1},
base(fd){try{return vibeIpc("tty.isatty",{fd})===!0}catch{return !1}},
isatty(ctx,operand="1"){let fd=this.number(operand);return fd>=0&&(ctx.state.vibeFds?.has(fd)?ctx.state.vibeFds.get(fd):this.base(fd))},
async scope(ctx,changes,fn){let saved=ctx.state.vibeFds;ctx.state.vibeFds=new Map(saved);for(let [fd,tty] of changes)ctx.state.vibeFds.set(fd,tty);try{return await fn()}finally{ctx.state.vibeFds=saved}},
async redirect(ctx,redirs,targets){
 let table=ctx.state.vibeFds??(ctx.state.vibeFds=new Map);
 for(let i=0;i<redirs.length;i++){
  let r=redirs[i],op=r.operator,fd=r.fd??(op.startsWith("<")?0:1),target=targets?.get(i);
  if(r.fdVariable){let allocated=this.number(ctx.state.env.get(r.fdVariable));if(allocated<0)continue;fd=allocated}
  if(target===void 0&&r.target.type==="Word"&&(op===">&"||op==="<&"))target=await expandWord(ctx,r.target);
  let duplicate=op===">&"||op==="<&",m=typeof target==="string"&&(/^\/dev\/fd\/(\d+)$/.exec(target)||({"/dev/stdin":["",0],"/dev/stdout":["",1],"/dev/stderr":["",2]}[target]));
  let tty=!1;
  if(duplicate&&target!=="-"){let source=this.number(String(target).replace(/-$/,""));if(source>=0){tty=this.isatty(ctx,source);if(String(target).endsWith("-"))table.set(source,!1)}}
  else if(m)tty=this.isatty(ctx,m[1]);
  table.set(fd,tty);
  if(op==="&>"||op==="&>>"||(op===">&"&&r.fd==null&&target!=="-"&&this.number(target)<0))table.set(2,tty);
 }
},
async command(ctx,redirs,targets,fn){
 let pipeErr=ctx.state.vibePipeErr;
 if(!redirs?.length&&!pipeErr)return fn();
 let saved=ctx.state.vibeFds;
 ctx.state.vibeFds=new Map(saved);ctx.state.vibePipeErr=!1;
 try{await this.redirect(ctx,redirs??[],targets);if(pipeErr)ctx.state.vibeFds.set(2,this.isatty(ctx,1));return await fn()}
 finally{ctx.state.vibeFds=saved;ctx.state.vibePipeErr=pipeErr}
},
async pipe(ctx,first,last,merge,fn){
 if(first&&last)return fn();
 let changes=[];if(!first)changes.push([0,!1]);if(!last)changes.push([1,!1]);
 let saved=ctx.state.vibePipeErr;ctx.state.vibePipeErr=merge&&!last;
 try{return await this.scope(ctx,changes,fn)}finally{ctx.state.vibePipeErr=saved}
},
async compound(ctx,node,fn){
 if(node.type==="SimpleCommand"||node.type==="FunctionDef")return fn();
 let run=async()=>{let reds=node.redirections??[],expanded=reds.length?await preExpandRedirectTargets(ctx,reds):{targets:new Map};if(expanded.error)return failure(expanded.error,1);return this.command(ctx,reds,expanded.targets,fn)};
 return node.type==="Subshell"?this.scope(ctx,[],run):run()
}};
globalThis.__vibeTty={on:!1,buf:"",tty:!0,filters:new Set("cat tac head tail wc sort uniq grep egrep fgrep sed awk tr tee cut paste rev nl fold expand unexpand column base64 md5sum sha1sum sha256sum od strings xargs jq yq".split(" ")),
run:async function(f){this.on=this.tty;try{return await f()}finally{this.on=!1}},
poll(wait){if(this.buf){let b=this.buf;return this.buf="",b}let v;if(this.tty)try{v=vibeIpc("vibe.tty.read",{wait})}catch{this.tty=!1}if(!this.tty)try{v=vibeIpc("proc.readStdin")}catch{v=null}return v==null?null:vibeLatin(v)},
take(ctx,stop){let s="";for(;;){if((ctx.state?ctx.state.signal:ctx.signal)?.aborted)return s;let c=this.poll(200);if(c===null)return s;s+=c;let i=stop===void 0?-1:s.indexOf(stop);if(i>=0)return this.buf=s.slice(i+1),s.slice(0,i+1)}},
here(ctx,node,stdin,name,args){ctx.state.vibeTtyNow=!!ctx.state.vibeTty&&stdin===""&&ctx.state.groupStdin===""&&!node.redirections.some(r=>r.operator[0]==="<"&&!r.fd);ctx.state.vibeTtyBare=ctx.state.vibeTtyNow&&!node.redirections.length&&!ctx.substitutionDepth&&!ctx.state.vibePipeline;ctx.state.vibeTtyCall=[name,...args]},
child(){if(this.isChild===void 0)try{this.isChild=!!vibeIpc("vibe.tty.is")}catch{this.isChild=!1}return this.isChild},
runChild(f){return this.child()?this.run(f):f()},
ctx(ctx,c,name,registered){ctx.state.vibeTty===!0&&(c.vibeFg=!0);c.vibeOut=globalThis.__vibeOut.on(ctx);c.vibeStdoutTty=globalThis.__vibeFd.isatty(ctx,1);c.vibeWinCols=()=>{let e=Number(ctx.state.env.get("COLUMNS"));if(Number.isFinite(e)&&e>0)return Math.floor(e);try{let w=vibeIpc("tty.getWinSize",{fd:1});if(Array.isArray(w)&&w[0]>0)return w[0]}catch{}return 80};if(!ctx.state.vibeTtyNow)return c;ctx.state.vibeTtyNow=!1;if(c.stdin!=="")return c;if(registered||!this.filters.has(name))return c.vibeTerminal=!0,c.vibeForeground=ctx.state.vibeTtyBare,c.vibeTtyOut=ctx.state.vibeTtyBare&&/^(sh|bash|dsh|jsh)$/.test(name)&&(a=>a.length===1&&a[0]===name||a.length===2&&a[0]!==name&&a[1]===name)(ctx.state.vibeTtyCall||[]),c;let v;Object.defineProperty(c,"stdin",{get:()=>v??=this.take(ctx),configurable:!0,enumerable:!0});return c},
read(ctx,prompt,delim){if(!ctx.state.vibeTtyNow)return;ctx.state.vibeTtyNow=!1;prompt&&vibeTrusted(()=>globalThis.process?.stderr?.write(prompt));ctx.state.groupStdin=this.take(ctx,delim)}};
globalThis.__vibeOut={on:ctx=>!!ctx.state.vibeOut&&!ctx.substitutionDepth,
write(o,e,bytes){let P=globalThis.process,b=t=>bytes?Uint8Array.from(t,c=>c.charCodeAt(0)&255):t;P&&(o||e)&&vibeTrusted(()=>{o&&P.stdout.write(b(o));e&&P.stderr.write(b(e))})},
emit(ctx,r){if(!r||!this.on(ctx)||!r.stdout&&!r.stderr)return r;this.write(r.stdout,"",r.stdoutKind==="bytes");this.write("",r.stderr);return{...r,stdout:"",stderr:"",stdoutKind:void 0}},
async off(ctx,f){let v=ctx.state.vibeOut;if(!v)return f();ctx.state.vibeOut=void 0;try{return await f()}finally{ctx.state.vibeOut=v}},
hold(ctx,reds,f){return ctx.state.vibeOut&&reds?.some(r=>r.operator.includes(">"))?this.off(ctx,f):f()},
async child(command,args,options,ctx){let token=vibeIpc("vibe.child.start",{command,args,options}),put=r=>r&&this.write(vibeLatin(r.stdout),vibeLatin(r.stderr),!0);for(let killed=!1;;){!killed&&ctx.signal?.aborted&&(killed=!0,vibeIpc("vibe.child.kill",{token,signal:"SIGTERM"}));let r=vibeIpc("vibe.child.wait",{token,wait:50});if(r)return put(r),r.status>128&&ctx.signal?.poll?.(),{stdout:"",stderr:"",exitCode:r.status};put(vibeIpc("vibe.child.read",{token}));await new Promise(f=>_setTimeout(f,0))}}};
globalThis.__vibeOut.py=async function(m,ctx){let token;try{token=vibeIpc("vibe.py.start",m)}catch{return null}let put=r=>r&&this.write(vibeLatin(r.stdout),vibeLatin(r.stderr),!0);for(let killed=!1;;){!killed&&ctx.signal?.aborted&&(killed=!0,vibeIpc("vibe.py.kill",{token}));let r=vibeIpc("vibe.py.wait",{token,wait:50});if(r)return put(r),{stdout:"",stderr:"",exitCode:r.exitCode};put(vibeIpc("vibe.py.read",{token}));await new Promise(f=>_setTimeout(f,0))}};
globalThis.__vibeConsole=(c,flush)=>{let w={};for(let k of Object.keys(c))w[k]=(...a)=>{let r=c[k](...a);return flush(),r};return w};
globalThis.__vibeNode=(ctx,stdin,err)=>{let g=globalThis,P=g.process,st=null;try{st=P&&P.stdin}catch{}let live=new Set,o={st:g.setTimeout,si:g.setInterval,ct:g.clearTimeout,ci:g.clearInterval,exit:P&&P.exit},failed=!1,code=0,stopped=!1,ev=["data","end"],before=st?ev.map(e=>st.listeners?st.listeners(e):[]):[],ended=!1,
guard=(f,a)=>{if(stopped)return;try{typeof f=="function"&&f(...a)}catch(e){if(e&&e.vibeExit!==void 0)code=e.vibeExit;else err((e&&e.stack||String(e))+"\n"),code=1;failed=!0}},
wants=()=>!ended&&!!st&&ev.some((e,i)=>(st.listeners?st.listeners(e).length:0)>before[i].length),
give=s=>{let b=Uint8Array.from(s,c=>c.charCodeAt(0)&255),enc=st.readableEncoding||st._readableState?.encoding;guard(()=>st.emit("data",enc?new TextDecoder().decode(b):g.Buffer?g.Buffer.from(b):b),[])},
end=()=>{ended=!0;guard(()=>st.emit("end"),[])};
g.setTimeout=(f,ms,...a)=>{let id=o.st.call(g,()=>{live.delete(id);guard(f,a)},ms);live.add(id);return id};
g.setInterval=(f,ms,...a)=>{let id=o.si.call(g,()=>guard(f,a),ms);live.add(id);return id};
g.clearTimeout=id=>{live.delete(id);o.ct.call(g,id)};g.clearInterval=id=>{live.delete(id);o.ci.call(g,id)};
P&&(P.exit=c=>{throw{vibeExit:Number(c??P.exitCode??0)||0}});
return{get code(){return code},stop(){if(stopped)return;stopped=!0;for(let id of live)o.ct.call(g,id),o.ci.call(g,id);live.clear();g.setTimeout=o.st;g.setInterval=o.si;g.clearTimeout=o.ct;g.clearInterval=o.ci;P&&(P.exit=o.exit);st&&ev.forEach((e,i)=>{for(let f of st.listeners?st.listeners(e):[])before[i].includes(f)||st.removeListener(e,f)})},
async settle(p){if(!p||typeof p.then!="function")return;let done=!1,bad=!1,why;p.then(()=>{done=!0},e=>{done=bad=!0,why=e});for(;!done&&!stopped&&!failed&&!ctx?.signal?.aborted;)await new Promise(f=>_setTimeout(f,10));if(bad)throw why},
async wait(){for(;!stopped&&!failed&&!ctx?.signal?.aborted;){let w=wants();if(w)if(ctx?.vibeTerminal){let c=globalThis.__vibeTty.poll(live.size?10:50);c===null?end():c&&give(c)}else stdin&&give(stdin),end();else if(!live.size)break;await new Promise(f=>_setTimeout(f,w?0:10))}this.stop()}}};
`;
const shellPatches: Array<[string, string]> = [
	// POSIX command -v reports every executable on PATH. just-bash only
	// searches PATH for its own registered commands, so a native program
	// (/bin/btop, /bin/fastfetch) or a user script was "not found" and
	// scripts testing with command -v took them as missing.
	[
		'else if(ctx.commands.has(name)){let pathDirs=(ctx.state.env.get("PATH")??"/usr/bin:/bin").split(":"),foundPath=null;',
		'else if(ctx.commands.has(name)||await(async()=>{for(let dir of(ctx.state.env.get("PATH")??"/usr/bin:/bin").split(":")){if(!dir)continue;try{let stat=await ctx.fs.stat(`${dir}/${name}`);if(!stat.isDirectory&&(stat.mode&73)!==0)return!0}catch{}}return!1})()){let pathDirs=(ctx.state.env.get("PATH")??"/usr/bin:/bin").split(":"),foundPath=null;',
	],
	[
		'case"-t":return!1;case"-N":',
		'case"-t":return globalThis.__vibeFd.isatty(ctx,operand);case"-N":',
	],
	[
		'if(args.length===1)return testResult(!!args[0]);',
		'if(args.length===1)return args[0]==="-t"?testResult(globalThis.__vibeFd.isatty(ctx,1)):testResult(!!args[0]);',
	],
	[
		'let result2=await ctx.executeScript(part.body),exitCode=result2.exitCode;',
		'let result2=await globalThis.__vibeFd.scope(ctx,[[1,!1]],()=>ctx.executeScript(part.body)),exitCode=result2.exitCode;',
	],
	[
		'let cmdResult,controlFlowError=null;try{',
		'let cmdResult,controlFlowError=null,vibeTargets;try{let expanded=await preExpandRedirectTargets(this.ctx,node.redirections);if(expanded.error)return failure(expanded.error,1);vibeTargets=expanded.targets;',
	],
	[
		'cmdResult=await applyRedirections(this.ctx,cmdResult,node.redirections),controlFlowError',
		'cmdResult=await applyRedirections(this.ctx,cmdResult,node.redirections,vibeTargets),controlFlowError',
	],
	[
		'if(commandName==="exec"&&(args.length===0||args[0]==="--")){',
		'if(commandName==="exec"&&(args.length===0||args[0]==="--")){let expanded=await preExpandRedirectTargets(this.ctx,node.redirections);if(expanded.error)return failure(expanded.error,1);await globalThis.__vibeFd.redirect(this.ctx,node.redirections,expanded.targets);',
	],

	[
		'return this._pathsCache=out,this._pathsCacheAt=now,out}};',
		'return this._pathsCache=out,this._pathsCacheAt=now,out}};' + shellPrelude + DSH_CLI_PRELUDE,
	],
	[
		'opts={cwd:dshCwdState,stdin,env:{...proc?.env??{},...positionalEnv,PATH:composeNpmPath(dshCwdState,path2)}},result2=await bash.exec(script,opts),',
		'opts={cwd:dshCwdState,stdin,signal:globalThis.__vibeSignal(),vibeTty:globalThis.__vibeTty.on,vibeOut:!0,vibePersistOptions:!0,vibeInteractive:interactive,env:{...proc?.env??{},...positionalEnv,PWD:dshCwdState,PATH:composeNpmPath(dshCwdState,path2)}},result2=globalThis.__vibeAfterExec(await bash.exec(script,opts),opts.signal,bash),',
	],
	[
		'return{stdout:`-rw-r--r-- 1 user user ${sizeStr} ${dateStr} ${path2}${fileSuffix}\n`,stderr:"",exitCode:0}',
		'{let own=await ctx.fs.lstat(fullPath).catch(()=>stat);return{stdout:`${globalThis.__vibeLs.line(own)} ${sizeStr} ${dateStr} ${path2}${fileSuffix}${await globalThis.__vibeLs.arrow(ctx,own,fullPath)}\n`,stderr:"",exitCode:0}}',
	],
	[
		'let entryStat=await ctx.fs.stat(entryPath),mode=entryStat.isDirectory?"drwxr-xr-x":"-rw-r--r--"',
		'let entryStat=await ctx.fs.lstat(entryPath),mode=globalThis.__vibeLs.line(entryStat)',
	],
	[
		'line:`${mode} 1 user user ${sizeStr} ${dateStr} ${entry}${suffix}\n`',
		'line:`${mode} ${sizeStr} ${dateStr} ${entry}${suffix}${await globalThis.__vibeLs.arrow(ctx,entryStat,entryPath)}\n`',
	],
	[
		// cmd & runs the statement as a background job (just-bash parses & but
		// runs the statement in the foreground).
		'async executeStatement(node){',
		'async executeStatement(node){if(node.background&&globalThis.__vibeBackground)return globalThis.__vibeBackground(this.ctx,node);',
	],
	[
		// just-bash's wait returns at once; wait for the shell's jobs.
		'if(commandName==="wait")return OK;',
		'if(commandName==="wait")return globalThis.__vibeWait?globalThis.__vibeWait(args):OK;',
	],
	[
		// PATH-registered executables override stale command adapters.
		// Unregistered shell builtins retain their existing dispatch.
		'async function resolveCommand(ctx,commandName,pathOverride){',
		'async function resolveCommand(ctx,commandName,pathOverride){if(globalThis.__vibeHostCommand){let c=globalThis.__vibeHostCommand(commandName,ctx,pathOverride);if(c)return{cmd:c,path:c.path}}',
	],
	[
		// The in-process node command reads process.cwd(); keep it on the shell cwd.
		'async execute(args,ctx){let cmd=cache.get(def.name);',
		'async execute(args,ctx){def.name==="node"&&globalThis.process&&ctx.cwd&&(globalThis.process._cwd=ctx.cwd);let cmd=cache.get(def.name);',
	],
	[
		// An interactive line's commands read the terminal (cat, read, a filter
		// given no file): just-bash takes stdin as a string, so a command whose
		// stdin is the terminal reads it when it first asks, up to ^D or ^C.
		'signal:options?.signal,extraArgs:options?.args}',
		'signal:options?.signal,vibeTty:options?.vibeTty,vibeOut:options?.vibeOut,extraArgs:options?.args}',
	],
	[
		'try{exitCode=await runOnce(bash,script,"")}',
		'try{if(globalThis.__vibeTty.exit=!1,exitCode=await globalThis.__vibeTty.run(()=>runOnce(bash,script,"",[],"dsh",!0)),globalThis.__vibeTty.exit)return exitCode}',
	],
	[
		// exit N ends the interactive shell with status N: just-bash turns the
		// ExitError into a result, and the prompt loop only knew a bare exit.
		// The mark sits on the outermost exec's result alone, so an exit in a
		// nested bash -c, a subshell or a pipeline does not end the shell.
		'if(error instanceof ExitError)return this.logResult({stdout:error.stdout,stderr:error.stderr,exitCode:error.exitCode,env:',
		'if(error instanceof ExitError)return this.logResult({stdout:error.stdout,stderr:error.stderr,exitCode:error.exitCode,vibeExit:!0,env:',
	],
	[
		'return result2.stderr&&proc?.stderr.write(result2.stderr),result2.exitCode}',
		'return result2.stderr&&proc?.stderr.write(result2.stderr),result2.vibeExit&&(globalThis.__vibeTty.exit=!0),result2.exitCode}',
	],
	[
		'cmdResult=await this.runCommand(commandName,args,quotedArgs,stdin,!1,!1,stdinSourceFd)',
		'cmdResult=(globalThis.__vibeTty.here(this.ctx,node,stdin,commandName,args),await globalThis.__vibeFd.command(this.ctx,node.redirections,vibeTargets,()=>this.runCommand(commandName,args,quotedArgs,stdin,!1,!1,stdinSourceFd)))',
	],
	[
		'guardedCmdCtx=createDefenseAwareCommandContext(cmdCtx,commandName);',
		'guardedCmdCtx=globalThis.__vibeTty.ctx(ctx,createDefenseAwareCommandContext(cmdCtx,commandName),commandName,cmd.vibeRegistered);',
	],
	[
		'let effectiveStdin=stdin;fileDescriptor>=0?',
		'let effectiveStdin=stdin;fileDescriptor<0&&globalThis.__vibeTty.read(ctx,_prompt,delimiter===""?"\\0":delimiter);fileDescriptor>=0?',
	],
	[
		// The prompt shares the terminal reader, so lines typed ahead reach the
		// command that reads them, and ^D at an empty prompt ends the shell.
		'let chunk=readStdin();if(chunk===null){if(lineBuf.length>0){let rest=lineBuf;return lineBuf="",rest}return null}if(chunk.length===0){await new Promise(r=>setTimeout(r,5));continue}lineBuf+=decode(chunk)',
		'let chunk=globalThis.__vibeTty.poll(0);if(chunk===null){if(lineBuf.length>0){let rest=lineBuf;return lineBuf="",rest}return null}if(chunk.length===0){await new Promise(r=>setTimeout(r,5));continue}lineBuf+=chunk',
	],
	[
		'return lineBuf=lineBuf.slice(nl2+1),line',
		'return globalThis.__vibeTty.buf=lineBuf.slice(nl2+1),lineBuf="",new TextDecoder().decode(Uint8Array.from(line,c=>c.charCodeAt(0)&255))',
	],
	['if(line===null)break;', 'if(line===null){stdout.write("exit\\n");break}'],
	[
		// A Dusk program run from an interactive line with the terminal as its
		// stdin reads the typed lines as it asks for them (jobControl.ts
		// ttyOwner); a bare nested shell also writes to the terminal.
		'stdin.length>0&&(options.stdin=toBytes(stdin));let response=ipc.send({f:"process.spawnSync"',
		'stdin.length>0&&(options.stdin=toBytes(stdin));ctx.vibeTerminal&&(options.vibeTty=!0,ctx.vibeTtyOut&&(options.vibeTtyOut=!0));if(ctx.vibeOut&&!options.vibeTtyOut)try{return await globalThis.__vibeOut.child(`/bin/${name}`,argv,options,ctx)}catch(e){return{stdout:"",stderr:`${name}: ${e&&e.message||e}\n`,exitCode:127}}let response=ipc.send({f:"process.spawnSync"',
	],
	[
		// sh -c and sh FILE started that way: the script's commands read the
		// terminal like an interactive line's, instead of taking what was
		// typed ahead as their stdin.
		'let stdin=readStdinInline(),inlineScriptName=',
		'let stdin=globalThis.__vibeTty.child()?"":readStdinInline(),inlineScriptName=',
	],
	[
		'code=await runOnce(bash,scriptInline,stdin,inlinePositional,inlineScriptName)',
		'code=await globalThis.__vibeTty.runChild(()=>runOnce(bash,scriptInline,stdin,inlinePositional,inlineScriptName))',
	],
	[
		'let stdin=readStdinInline();code=await runOnce(bash,content,stdin,scriptArgs,scriptFile)',
		'let stdin=globalThis.__vibeTty.child()?"":readStdinInline();code=await globalThis.__vibeTty.runChild(()=>runOnce(bash,content,stdin,scriptArgs,scriptFile))',
	],
	// A child that ^C or ^\ ended (status above 128) ends the line, as in
	// bash: the shell's signal check is throttled to 20 ms and missed the
	// SIGINT queued with the child's, so the next statement ran.
	['let result2=response.value;return{stdout:fromBytes(result2?.stdout)', 'let result2=response.value;result2?.status>128&&ctx.signal?.poll?.();return{stdout:fromBytes(result2?.stdout)'],
	// bash on an interactive line runs as a child dsh, as sh does, so ^Z
	// stops the whole script: in-process, a stopped sleep let the rest of
	// bash -c run on. Under env, time or timeout it stays in-process.
	[
		'bashCommand={name:"bash",async execute(args,ctx){if(hasHelpFlag(args))return showHelp(bashHelp);',
		'bashCommand={name:"bash",async execute(args,ctx){if(hasHelpFlag(args))return showHelp(bashHelp);if(ctx.vibeFg)return dpmCommand("sh").execute(args,ctx);',
	],
	// bash, env, time and timeout run their command in-process: it gets the
	// terminal when they have it. vibeTty 2 keeps sleep the builtin there: a
	// child sleep stopped by ^Z would let the rest of bash -c run on.
	[
		'return await ctx.exec(scriptToRun,{env:positionalEnv,cwd:ctx.cwd,stdin:ctx.stdin,stdinKind:"bytes",signal:ctx.signal})',
		'return await ctx.exec(scriptToRun,{env:positionalEnv,cwd:ctx.cwd,stdin:ctx.stdin,stdinKind:"bytes",signal:ctx.signal,vibeTty:ctx.vibeTerminal&&2,vibeOut:ctx.vibeOut})',
	],
	[
		'replaceEnv:!0,stdin:ctx.stdin,stdinKind:"bytes",signal:ctx.signal,args:cmdArgs})',
		'replaceEnv:!0,stdin:ctx.stdin,stdinKind:"bytes",signal:ctx.signal,vibeTty:ctx.vibeTerminal&&2,vibeOut:ctx.vibeOut,args:cmdArgs})',
	],
	[
		'{env:mapToRecord(ctx.env),cwd:ctx.cwd,stdin:ctx.stdin,stdinKind:"bytes",signal:ctx.signal,args:commandArgs.slice(1)}',
		'{env:mapToRecord(ctx.env),cwd:ctx.cwd,stdin:ctx.stdin,stdinKind:"bytes",signal:ctx.signal,vibeTty:ctx.vibeTerminal&&2,vibeOut:ctx.vibeOut,args:commandArgs.slice(1)}',
	],
	[
		// ^C reaches the command timeout runs (it had only timeout's own signal).
		'let controller=new AbortController,timerId;try{let timeoutPromise',
		'let controller=new AbortController,timerId;ctx.signal?.addEventListener?.("abort",()=>controller.abort(),{once:!0});try{let timeoutPromise',
	],
	[
		'{cwd:ctx.cwd,signal:controller.signal,stdin:ctx.stdin,stdinKind:"bytes",args:commandArgs.slice(1)}',
		'{cwd:ctx.cwd,signal:controller.signal,stdin:ctx.stdin,stdinKind:"bytes",vibeTty:ctx.vibeTerminal&&2,vibeOut:ctx.vibeOut,args:commandArgs.slice(1)}',
	],
	[
		// Pyodide takes stdin as one string when the code starts, so python3
		// code that reads input gets the terminal's lines up to ^D first.
		// Output that nothing captures is written as Python prints it
		// (vibe.py.*, pythonStream.ts); captured output takes python.exec.
		'try{let argvForPy=[displayName,...scriptArgs],r=call("python.exec"',
		'try{if(ctx.vibeTerminal&&!stdinText&&/\\b(input|stdin|fileinput)\\b/.test(code)&&(stdinText=globalThis.__vibeTty.take(ctx),ctx.signal?.aborted))return{stdout:"",stderr:"",exitCode:130};let argvForPy=[displayName,...scriptArgs],vr=ctx.vibeOut&&await globalThis.__vibeOut.py({code,argv:argvForPy,stdin:stdinText,scriptPath:scriptPath??void 0},ctx);if(vr)return vr;let r=call("python.exec"',
	],
	[
		// node runs in dsh's own realm (js-exec), and returned once the code's
		// top level settled: its timers ran on after the prompt came back and
		// process.stdin never had data. __vibeNode keeps the command running
		// while the code's timers or stdin listeners are live, feeds stdin
		// (the pipe, or the terminal as typed), and clears what is left when
		// ^C aborts the command, also while the top level still awaits.
		'runCode=async(code,stdin,cwd,args)=>{let g2=globalThis,',
		'runCode=async(code,stdin,cwd,args,vctx)=>{let vloop,g2=globalThis,',
	],
	[
		'g2.console=captureConsole;try{let wrapped=',
		'g2.console=captureConsole;try{let vflush=()=>{if(!vctx?.vibeOut)return;let o=stdoutBuf,e=stderrBuf;stdoutBuf=stderrBuf="",globalThis.__vibeOut.write(o,e)};vctx?.vibeOut&&(g2.console=globalThis.__vibeConsole(captureConsole,vflush));vloop=globalThis.__vibeNode(vctx,stdin,t=>{stderrBuf+=t,vflush()});let wrapped=',
	],
	[
		// The code's promise comes back unsettled (in a box, as an async
		// function's return would adopt it), so ^C can end a top-level await.
		'result2=await DefenseInDepthBox.runTrustedAsync(async()=>(0,eval)(wrapped));',
		'result2=(await DefenseInDepthBox.runTrustedAsync(async()=>({p:(0,eval)(wrapped)}))).p;',
	],
	[
		'return result2&&typeof result2.then=="function"&&await result2,{stdout:stdoutBuf,stderr:stderrBuf,exitCode:0}}catch(e){',
		'return await vloop.settle(result2),await vloop.wait(),{stdout:stdoutBuf,stderr:stderrBuf,exitCode:vloop.code}}catch(e){if(vloop?.stop(),e&&e.vibeExit!==void 0)return{stdout:stdoutBuf,stderr:stderrBuf,exitCode:e.vibeExit};',
	],
	[
		'finally{if(g2.console=origConsole,g2.process)try{origArgv',
		'finally{if(vloop?.stop(),g2.console=origConsole,g2.process)try{origArgv',
	],
	[
		'await runCode(code,parsed.fromStdin?"":stdinText,ctx.cwd,parsed.args)',
		'await runCode(code,parsed.fromStdin?"":stdinText,ctx.cwd,parsed.args,ctx)',
	],
	[
		// just-bash defaults $$ and $PPID to 1 and 0; use the guest process ids.
		// Its defense-in-depth box is off: in a Dusk worker node:async_hooks
		// gives an AsyncLocalStorage under which a .then on the promise of a
		// nested exec never ran, so timeout, env and bash -c with any command
		// (timeout 5 true) never returned. The box keeps a shell script from
		// reaching JavaScript; dsh's user runs JavaScript anyway (node -e).
		'jbFs=new TfsFs,bash=new Bash({fs:jbFs,',
		'jbFs=new TfsFs,bash=new Bash({defenseInDepth:!1,processInfo:{pid:Number(globalThis.process?.pid)||1,ppid:Number(globalThis.process?.ppid)||0,uid:1000,gid:1000},fs:jbFs,',
	],
	// Output used to reach the terminal only when the whole line ended (and ^C
	// dropped it). Each pipeline's output is written as soon as it finishes,
	// unless something captures it: a pipe to a later stage, $(...), or an
	// output redirection of the command, its compound or its function.
	[
		'let exitCode=0,stdoutKind2,lastExecutedIndex=-1,lastPipelineNegated=!1;',
		'stderr=globalThis.__vibeOut.emit(this.ctx,{stdout:"",stderr}).stderr;let exitCode=0,stdoutKind2,lastExecutedIndex=-1,lastPipelineNegated=!1;',
	],
	['let result2=await this.executePipeline(pipeline);', 'let result2=globalThis.__vibeOut.emit(this.ctx,await this.executePipeline(pipeline));'],
	[
		'try{result2=await executeCommand2(command,stdin)}catch(error){if(error instanceof BadSubstitutionError)',
		'try{let savedTty=ctx.state.vibeTty,savedPipeline=ctx.state.vibePipeline;ctx.state.vibePipeline=!!savedPipeline||isMultiCommandPipeline;if(!isFirst)ctx.state.vibeTty=!1;try{result2=await globalThis.__vibeFd.pipe(ctx,isFirst,isLast,node.pipeStderr?.[i],()=>isLast?executeCommand2(command,stdin):globalThis.__vibeOut.off(ctx,()=>executeCommand2(command,stdin)))}finally{ctx.state.vibeTty=savedTty;ctx.state.vibePipeline=savedPipeline}}catch(error){if(error instanceof BadSubstitutionError)',
	],
	[
		'async executeCommand(node,stdin){switch(',
		'async executeCommand(node,stdin){return globalThis.__vibeFd.compound(this.ctx,node,()=>globalThis.__vibeOut.hold(this.ctx,node.redirections,()=>this.vibeCommand(node,stdin)))}async vibeCommand(node,stdin){switch(',
	],
	[
		'execResult=await ctx.executeCommand(func.body,effectiveStdin);',
		'execResult=await globalThis.__vibeFd.command(ctx,func.redirections,preExpandedTargets,()=>globalThis.__vibeOut.hold(ctx,func.redirections,()=>ctx.executeCommand(func.body,effectiveStdin)));',
	],
];
const patchShellSource = (source: string, command: string): string => {
	// Collect all marker positions against the original source in one pass and
	// splice once, avoiding ~30 full 1 MB string copies per shell binary.
	const edits: Array<[start: number, end: number, replacement: string]> = [];
	for (const [marker, replacement] of shellPatches) {
		const index = source.indexOf(marker);
		if (index < 0 || source.indexOf(marker, index + marker.length) >= 0) {
			// Fall back to sequential patching if an earlier replacement introduced a marker.
			let patched = source;
			for (const [m, r] of shellPatches) {
				const i = patched.indexOf(m);
				if (i < 0 || patched.indexOf(m, i + m.length) >= 0)
					throw Error('Dusk shell source changed; refusing to patch ' + command);
				patched = patched.slice(0, i) + r + patched.slice(i + m.length);
			}
			return patched;
		}
		edits.push([index, index + marker.length, replacement]);
	}
	edits.sort((a, b) => a[0] - b[0]);
	for (let i = 1; i < edits.length; i++) {
		if (edits[i][0] < edits[i - 1][1]) {
			let patched = source;
			for (const [m, r] of shellPatches) {
				const idx = patched.indexOf(m);
				if (idx < 0 || patched.indexOf(m, idx + m.length) >= 0)
					throw Error('Dusk shell source changed; refusing to patch ' + command);
				patched = patched.slice(0, idx) + r + patched.slice(idx + m.length);
			}
			return patched;
		}
	}
	const parts: string[] = [];
	let cursor = 0;
	for (const [start, end, replacement] of edits) {
		parts.push(source.slice(cursor, start), replacement);
		cursor = end;
	}
	parts.push(source.slice(cursor));
	return parts.join('');
};

let booting: Promise<VibeKernel> | undefined;
const bootstrap = async (): Promise<VibeKernel> => {
	if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
		throw Error(
			'The browser kernel needs COOP/COEP cross-origin isolation and SharedArrayBuffer. Reload over HTTPS or localhost.'
		);
	}
	setPhase('loading', 'Loading the worker runtime');
	// prewarm the WASM JS rewriter in the background without blocking boot
	const jsRewriter = createJsRewriterBridge();
	(globalThis as typeof globalThis & { __vibeosJsRewriter?: JsRewriterBridge }).__vibeosJsRewriter = jsRewriter;
	void prewarmJsRewriter();
	// the ssh command's module is fetched while Dusk loads and boots; boot still
	// fails if it cannot be loaded, as before
	const sshModule = loadSsh();
	sshModule.catch(() => {});
	const dusk = await loadDusk();
	setPhase('booting', 'Mounting the persistent filesystem and starting process manager');
	// only asked for, not awaited: Firefox settles persist() when the user answers
	// its permission prompt, so awaiting it held the kernel, and every step after
	// it, until that click. The mount does not depend on the answer.
	try {
		void navigator.storage?.persist?.().catch(() => false);
	} catch {
		// private browsing may throw synchronously when storage persistence is blocked
	}
	// The persistent mount is vibeOS's own OPFS backend (src/dom/guestFs.ts),
	// wrapped in LiveEncryptedFs (transparent pass-through when unencrypted;
	// kernel-level gocryptfs v2 parallel Worker encryption when enabled).
	const rawPersistent = await createGuestFsBackend();
	const persistent = new LiveEncryptedFs(rawPersistent);
	(globalThis as unknown as Record<string, unknown>).__vibeosEncryptionBridge = persistent;
	(globalThis as unknown as Record<string, unknown>).__vibeosDiskMountManager = { mountDiskImage };
	(globalThis as unknown as Record<string, unknown>).__vibeosMtpMount = { MtpClient, MtpMount };
	if (typeof document !== 'undefined') {
		await maybeShowPlymouthLuksPrompt(persistent);
	}
	performance.mark('vibeos:kernel-fs');
	const runtime = await dusk.bootRepl(() => {}, {
		skipPidZero: true,
		user: 'user',
		hostname: 'vibeos',
		fs: persistent as never,
		net: makeNetworking() as never,
	});
	const manager = runtime.processManager;
	// Node servers (net.createServer().listen) also listen on the vLAN address through the relay
	if (typeof document !== 'undefined') {
		void Promise.all([import('./duskVlanRelay'), import('../nt/x86hle/wispStream')]).then(([relay, wisp]) => {
			(manager as unknown as { setRelay?: (r: unknown) => void }).setRelay?.(
				relay.createDuskVlanRelay((proto, port, onAccept) => wisp.hostMux().vlanListen(proto, port, onAccept)),
			);
		});
	}
	const fs = (manager as unknown as { fs?: FSBackend }).fs;
	if (!fs) throw Error('Dusk booted without a filesystem backend');
	const vfs = installGuestVfs(manager, fs, persistent);
	googleDrive.attachGuestFs(persistent);
	vfs.mountDrive?.(googleDrive);
	const trashBackend = new GVfsTrashBackend(
		{
			stat: (p) => vfs.stat(p),
			readdir: (p) => fs.readdir(p),
			readFileBytes: (p) => fs.readFileBytes(p),
			writeFileBytes: (p, data) => fs.writeFileBytes(p, data),
			mkdir: (p, options) => fs.mkdir(p, options),
			rm: (p, options) => fs.rm(p, options),
			rename: (from, to) => fs.rename(from, to),
			exists: (p) => fs.exists(p),
			statfs: (p) => vfs.statfs(p),
		},
		KERNEL_HOME
	);
	gvfsManager.mount(trashBackend);
	vfs.attachGVfs?.(gvfsManager);
	void gvfsMetadata.hydrateFromOpfs();
	const jobs = installJobControl(manager, fs, vfs);
	installPythonStreaming(manager);
	vfs.processState = jobs.state;
	setProcessStateSource(jobs.state);
	guardProcEnvironments(fs);
	// Dusk seeds a malformed home and shell field for the guest user.
	await fs.writeFile(
		'/etc/passwd',
		'root:x:0:0:root:/root:/bin/sh\nuser:x:1000:1000:user:' + KERNEL_HOME + ':' + KERNEL_SHELL + '\n'
	);
	const standardEtcFiles: readonly [string, string][] = [
		[
			'/etc/os-release',
			'NAME="vibeOS"\nID=vibeos\nVERSION="0.1.0"\nVERSION_ID="0.1.0"\nPRETTY_NAME="vibeOS 0.1.0"\nHOME_URL="https://vibeos.fracit.al"\nANSI_COLOR="38;2;82;148;226"\n',
		],
		[
			'/etc/lsb-release',
			'DISTRIB_ID=vibeOS\nDISTRIB_RELEASE=0.1.0\nDISTRIB_DESCRIPTION="vibeOS 0.1.0"\n',
		],
		['/etc/hostname', 'vibeos\n'],
		[
			'/etc/hosts',
			'127.0.0.1\tlocalhost vibeos\n::1\t\tlocalhost ip6-localhost ip6-loopback\n',
		],
		['/etc/group', 'root:x:0:\nwheel:x:10:user\nusers:x:100:user\nuser:x:1000:\n'],
		['/etc/shells', '/bin/sh\n/bin/dsh\n/bin/dash\n'],
		['/etc/issue', 'vibeOS 0.1.0 \\n \\l\n\n'],
		['/etc/motd', 'Welcome to vibeOS 0.1.0 (Xfce 4.20)\n'],
		['/etc/profile', 'export PATH=/usr/local/bin:/usr/bin:/bin\nexport HOME=' + KERNEL_HOME + '\n'],
		[
			'/etc/fstab',
			'rootfs\t/\ttmpfs\tdefaults\t0 0\nproc\t/proc\tproc\tdefaults\t0 0\nsysfs\t/sys\tsysfs\tdefaults\t0 0\ntmpfs\t/tmp\ttmpfs\tdefaults\t0 0\n',
		],
	];
	await Promise.all([
		...standardEtcFiles.map(([filePath, content]) => fs.writeFile(filePath, content)),
		...['/var/log', '/var/tmp', '/var/run', '/opt', '/mnt', '/media', '/root', '/srv', '/usr/local/bin'].map((dir) =>
			fs.mkdir(dir, { recursive: true })
		),
	]);
	await fs.mkdir(KERNEL_WORKSPACE, { recursive: true });
	await fs.mkdir(KERNEL_HOME + '/Desktop', { recursive: true });
	const knownHostsFile = KERNEL_HOME + '/.ssh/known_hosts';
	let knownHosts: string[] = [];
	const refreshKnownHosts = async (): Promise<void> => {
		try {
			const content = await fs.readFile(knownHostsFile);
			knownHosts = content
				.split(/\r?\n/g)
				.map((line) => line.trim())
				.filter((line) => line.length > 0 && !line.startsWith('#') && line.split(/\s+/).length >= 3);
		} catch {
			knownHosts = [];
		}
	};
	await refreshKnownHosts();
	fs.subscribe((event) => {
		if (event.path === knownHostsFile) void refreshKnownHosts();
	});
	const { registerSSHCommand } = await sshModule;
	registerSSHCommand(manager, {
		wispUrl: getRelayUrl(),
		initializationOptions: {
			wasmPath: assetUrl('/dusk/ssh/lunassh.wasm'),
			wasmExecPath: assetUrl('/dusk/ssh/wasm_exec.js'),
		},
		readFile: async (path, cwd) => {
			const parts: string[] = [];
			const value = path.startsWith('/') ? path : cwd + '/' + path;
			for (const part of value.split('/')) {
				if (!part || part === '.') continue;
				if (part === '..') parts.pop();
				else parts.push(part);
			}
			return fs.readFile('/' + parts.join('/'));
		},
		getHostKeyPolicy: () => (knownHosts.length ? { knownHosts: [...knownHosts] } : { trustOnFirstUse: true }),
	});
	runtimeManager(manager).setBinaryRuntime('ssh', 'wasm');
	registerGitCommand(manager);
	registerNpmCommands(manager, fs, vfs);
	registerProcessTools(manager);
	registerEmulatorCommands(manager, fs);
	// No eager command module load, registry IPC, or filesystem changes when
	// disabled (native-coreutils=0). Use the staged native program manifest
	// for collision priority.
	let userlandNames: ReadonlySet<string> = new Set();
	if (!nativeCoreutilsDisabled(location.search)) {
		const { initializeUserland, userlandCommandFiles } = await import('../userland/registry');
		let programs = {};
		if (typeof __VIBEOS_NATIVE__ !== 'undefined' && __VIBEOS_NATIVE__ &&
		    !(typeof __VIBEOS_EMBED__ !== 'undefined' && __VIBEOS_EMBED__)) {
			// nativeSession's live binding points at /native/v/<hash>/ once the
			// inline pointer is read (src/dom/nativeSession.ts), so this fetch
			// lands on the immutable versioned path and reuses the head preload.
			const { nativeSessionBase } = await import('./nativeSession');
			const candidates = nativeSessionBase !== '/native/session/'
				? [nativeSessionBase + 'programs.json', '/native/session/programs.json']
				: [nativeSessionBase + 'programs.json'];
			let loaded = false;
			for (const path of candidates) {
				try {
					const response = await fetch(assetUrl(path), { cache: 'no-cache', credentials: 'omit' });
					if (!response.ok || !(response.headers.get('content-type') ?? '').includes('json')) continue;
					programs = await response.json();
					loaded = true;
					break;
				} catch {
					// try next candidate
				}
			}
			if (!loaded) {
				console.warn('vibeOS: Coreutils native program manifest unavailable; using default userland commands');
			}
		}
		initializeUserland(manager, fs, vfs);
		const files = userlandCommandFiles(programs);
		userlandNames = await publishUserlandFiles(nativeCoreutilsEnabled(location.search) ? files : defaultUserlandFiles(files), manager, fs, vfs);
	}
	// dsh asks whether a command it has no adapter for is a streaming host
	// binary of the process manager (registered now or later)
	const binaries = manager as unknown as {
		streamingHostBinaries: Map<string, unknown>;
		isShellWrapper(name: string): boolean;
		aliases: Map<string, { target: string }>;
	};
	extendGuestIpc(manager, (_pid, table) => {
		table['vibe.commands.resolve'] = (message, send) => {
			void (async () => {
				const name = String(message['name']);
				const cwd = String(message['cwd'] || KERNEL_HOME);
				const env = (message['env'] ?? {}) as Record<string, string>;
				send({value: await resolveShellExecutable(fs, {
					hasBinary: path => manager.hasBinary(path),
					isShellWrapper: path => binaries.isShellWrapper(path),
				}, name, cwd, env)});
			})().catch(error => send({error: String(error.message || error)}));
		};
		table['vibe.commands.host'] = (message, send) => {
			const name = String(message['name']);
			const target = binaries.aliases.get('/bin/' + name)?.target ?? name;
			send({ value: /^[A-Za-z0-9._+-]+$/.test(name) && (binaries.streamingHostBinaries.has(target) || userlandNames.has(name)) });
		};
		table['vibe.js.rewrite'] = (message, send) => {
			try {
				if (!jsRewriter.isReady()) {
					send({ value: { ready: false, rewritten: false } });
					return;
				}
				const code = String(message['code'] ?? '');
				const profile = message['profile'] === 'repl' ? 'repl' : 'node';
				const url = typeof message['url'] === 'string' ? message['url'] : undefined;
				const isModule = Boolean(message['module']);
				const rawMap = message['sourceMap'];
				const sourceMap = rawMap === false || rawMap === 'external' || rawMap === 'inline' ? rawMap : undefined;
				const sourceFile = typeof message['sourceFile'] === 'string' ? message['sourceFile'] : undefined;
				const sourceRoot = typeof message['sourceRoot'] === 'string' ? message['sourceRoot'] : undefined;
				const result =
					profile === 'repl'
						? jsRewriter.rewriteReplInputSync(code, { url, module: isModule, sourceMap, sourceFile, sourceRoot })
						: jsRewriter.rewriteGuestModuleSync(code, { url, module: isModule, sourceMap, sourceFile, sourceRoot });
				if (!result) {
					send({ value: { ready: true, rewritten: false } });
					return;
				}
				send({
					value: {
						ready: true,
						rewritten: true,
						code: result.code,
						map: result.map ?? null,
						marks: result.marks,
						key: result.key,
					},
				});
			} catch (error) {
				send({ error: String((error as Error)?.message || error) });
			}
		};
		extendPublishedUserlandResolver(table, userlandNames, manager, vfs, normalizePath, _pid);
	});
	// env is a real host executable. It searches guest PATH, preserves
	// argv and environment, and forwards byte streams and child status.
	manager.registerStreamingHostBinary('/usr/bin/env', context => {
		let child: DuskProcessHandle | undefined, killed = false;
		const exit = (async () => {
			try {
				const result = await envInvocation(fs, manager, context.args, context.cwd, context.env);
				if (!('command' in result)) {
					await context.stdout(new TextEncoder().encode(Object.entries(result.env).map(([key,value])=>key+'='+value+'\n').join('')));
					return 0;
				}
				if (killed) return 137;
				child = await manager.spawn(result.command,result.args,{cwd:context.cwd,env:result.env});
				if (killed) child.kill();
				void context.stdin.pipeTo(new WritableStream({
					write: bytes => child!.stdin.write(bytes),
					close: () => child!.stdin.close(),
				})).catch(()=>undefined);
				const [status] = await Promise.all([
					child.exit,
					child.stdout.pipeTo(new WritableStream({write:context.stdout})),
					child.stderr.pipeTo(new WritableStream({write:context.stderr})),
				]);
				return status;
			} catch(error) {
				await context.stderr(new TextEncoder().encode('env: '+String((error as Error).message)+'\n'));
				const code = (error as {code?: string}).code;
				return code === 'ENOENT' ? 127 : code === 'EACCES' ? 126 : 125;
			}
		})();
		return {exit,kill(){killed=true;child?.kill();}};
	});
	manager.registerAlias('/bin/env','/usr/bin/env');
	manager.registerAlias('env','/usr/bin/env');
	// If the app tree owns /usr/bin, its immutable overlay supplies this
	// link instead; otherwise create the actual guest link at bootstrap.
	if (!await fs.exists('/usr/bin/env')) {
		await fs.mkdir('/usr/bin',{recursive:true});
		await vfs.symlink('/bin/env','/usr/bin/env');
	}
	// The POSIX shell searches /bin. Host commands are registered with bare
	// names by their adapters, so expose explicit /bin aliases as well.
	manager.registerAlias('/bin/git', 'git');
	manager.registerAlias('/bin/ssh', 'ssh');
	// Match the executable path users expect inside a shell script. Dusk
	// provides /bin/sh but does not resolve bare sh as a nested command.
	manager.registerAlias('sh', '/bin/sh');
	// Dusk's just-bash shell sees synthetic /bin entries as plain scripts.
	// Give it real command adapters that dispatch into the ProcessManager.
	// Git works as a normal POSIX command including pipelines/redirection.
	// SSH one-shot commands work here; interactive SSH uses its own session.
	for (const name of ['git', 'ssh'] as const) {
		manager.registerHostBinary(name, async ({ args, cwd, env, stdin }) => {
			const child = await manager.spawn(name, name === 'ssh' ? normalizeSshArgs(args) : args, {
				cwd,
				env,
				stdin,
			});
			const [stdout, stderr, status] = await Promise.all([
				drain(child.stdout, 4 * 1024 * 1024),
				drain(child.stderr, 4 * 1024 * 1024),
				child.exit,
			]);
			return { stdout, stderr, status };
		});
	}
	// vibeSleepCommand runs sleep on an interactive line as the sleep child of
	// processTools.ts, so ^Z stops it, and calls the builtin (sleepCommand)
	// everywhere else.
	const dshMarker = 'customCommands:[curlCommand2,python3Command2,pythonCommand,';
	const dshReplacement =
		dshMarker +
		'dpmCommand("git"),dpmCommand("ssh"),dpmCommand("sh"),dpmCommand("ps"),vibeJobCommand("kill"),dpmCommand("pgrep"),dpmCommand("uname"),dpmCommand("id"),dpmCommand("hostname"),dpmCommand("groups"),vibeJobCommand("jobs"),vibeJobCommand("fg"),vibeJobCommand("bg"),vibeJobCommand("umask"),dpmCommand("vibeos-open"),vibeSleepCommand,vibeLsCommand,vibeGrepCommand,vibeEgrepCommand,vibeFgrepCommand,vibeDiffCommand,';
	const patchedShellCache = new Map<string, string>();
	for (const command of ['/bin/dsh', '/bin/sh', '/bin/jsh']) {
		const original = manager.getBinarySource(command);
		if (!original?.includes(dshMarker) || !original.includes('sleepCommand={name:"sleep",'))
			throw Error('Dusk shell command ABI changed: ' + command);
		let finalSource = patchedShellCache.get(original);
		if (finalSource === undefined) {
			const source = patchUserlandShellResolver(patchShellSource(original, command), userlandNames);
			finalSource = source.replace(dshMarker, dshReplacement);
			patchedShellCache.set(original, finalSource);
		}
		manager.registerBinary(command, finalSource);
	}
	// Dusk's stock Node entry treats a temporarily empty PTY read as EOF.
	// Keep the Node REPL input pump alive until the user exits the REPL.
	// This binary runs in the same isolated SpiderMonkey Worker as /bin/node.
	manager.registerBinary(
		'/bin/vibe-repl',
		String.raw`
		"use strict";
		const main = async () => {
			const proc = globalThis.process;
			const req = globalThis.require;
			if(!proc || !req){
				proc?.stderr.write("vibe-repl: process or require unavailable\n");
				proc?.exit(1);
				return;
			}
			globalThis.util = req('node:util');
			const nodeUtil = globalThis.util;
			if(typeof globalThis.__vibeRepl !== 'object' || !globalThis.__vibeRepl){
				globalThis.__vibeRepl = {
					import: (_base, specifier) => globalThis.__import__(specifier),
					meta: (url) => ({
						url,
						dirname: typeof proc.cwd === 'function' ? proc.cwd() : '/',
						resolve: (specifier) => specifier,
					}),
				};
			}
			const events = {data: [], end: []};
			const input = {
				on(event, fn){
					(events[event] ??= []).push(fn);
					return this;
				},
				resume(){return this;},
				setEncoding(){return this;},
			};
			const emit = (name, data) => {
				for(const fn of [...(events[name] ?? [])]){
					try{fn(data);}catch(error){proc.stderr.write(String(error) + "\n");}
				}
			};
			let stopped = false;
			proc.stdout.write("Welcome to Node.js " + (proc.version ?? "v20.0.0") + ".\n");
			proc.stdout.write('Type ".help" for more information.\n');
			let repl;
			// Dusk's bundled node:repl currently prints error.stack verbatim,
			// including generated internal worker-loader URLs. Keep the real
			// error type and message, but format user input errors like Node.
			const evaluate = (source, _context, _filename, callback) => {
				const finish = (error, result) => {
					if(!error){callback(null, result);return;}
					const name = typeof error.name === 'string' && error.name
						? error.name : 'Error';
					const message = typeof error.message === 'string'
						? error.message : String(error);
					const clean = new Error(message);
					clean.name = name;
					clean.stack = name + ': ' + message;
					callback(clean);
				};
						// Dusk's REPL classifies import(...) as a declaration and
						// discards its result. Its loader exposes __import__ for guests.
						// Rewrite code tokens only, never user strings or comments.
						const rewriteImports = source => {
							let output = '';
							let index = 0;
							let previous = '';
							const wordCharacter = character => /[\w$]/.test(character ?? '');
							while(index < source.length){
								const start = index;
								const character = source[index];
								if(character === '"' || character === "'" || character === '\`'){
									index++;
									while(index < source.length){
										if(source[index] === '\\'){index += 2;continue;}
										if(source[index++] === character)break;
									}
									output += source.slice(start, index);
									previous = 'literal';
									continue;
								}
								if(character === '/' && source[index + 1] === '/'){
									index = source.indexOf('\n', index + 2);
									if(index < 0)index = source.length;
									output += source.slice(start, index);
									continue;
								}
								if(character === '/' && source[index + 1] === '*'){
									const end = source.indexOf('*/', index + 2);
									index = end < 0 ? source.length : end + 2;
									output += source.slice(start, index);
									continue;
								}
								const regexpStart = ['', '(', '[', '{', '=', ':', ',', '!', '+', '-', '*', '?', '&', '|', '^', '~', '<', '>', ';', 'return', 'throw', 'case', 'yield', 'await'].includes(previous);
								if(character === '/' && regexpStart){
									let next = index + 1;
									let inClass = false;
									let closed = false;
									while(next < source.length && source[next] !== '\n'){
										if(source[next] === '\\'){next += 2;continue;}
										if(source[next] === '[')inClass = true;
										if(source[next] === ']')inClass = false;
										if(source[next++] === '/' && !inClass){closed = true;break;}
									}
									if(closed){
										while(/[a-z]/i.test(source[next] ?? ''))next++;
										index = next;
										output += source.slice(start, index);
										previous = 'literal';
										continue;
									}
								}
								if(/[a-z_$]/i.test(character)){
									index++;
									while(wordCharacter(source[index]))index++;
									const word = source.slice(start, index);
									if(word === 'import' && previous !== '.' && /^\s*\(/.test(source.slice(index))){
										output += '__import__';
									}else output += word;
									previous = word;
									continue;
								}
								output += character;
								index++;
								if(!/\s/.test(character))previous = character;
							}
							return output;
						};
						let executable = null;
						const ipc = globalThis.ipc;
						if(ipc && typeof globalThis.__import__ === 'function'){
							try{
								const rewritten = ipc.send({
									f: 'vibe.js.rewrite',
									profile: 'repl',
									code: source,
									url: 'repl:///session',
									module: false,
									sourceMap: false,
								});
								if(rewritten && !rewritten.error && rewritten.value && rewritten.value.rewritten && typeof rewritten.value.code === 'string'){
									executable = rewritten.value.code;
								}
							}catch{}
						}
						if(executable === null)executable = rewriteImports(source);
					try{repl._defaultEval(executable, finish);}
				catch(error){finish(error);}
			};
			repl = req('node:repl').start({
				prompt: '> ',
				input,
				output: proc.stdout,
				useColors: true,
				ignoreUndefined: true,
				eval: evaluate,
				writer: value => nodeUtil.inspect(value, {
					depth: 2,
					colors: true,
					breakLength: 80,
					maxArrayLength: 40,
					maxStringLength: 5000,
				}).slice(0, 12000),
			});
			// Dusk's REPL completeness scanner treats a parenthesis inside a
			// regexp literal as an unmatched expression delimiter. Bypass that
			// scanner only when the JS parser accepts the entire input already.
			// This preserves multiline input, dot commands and REPL eval output.
			const stockHandleLine = repl._handleLine;
			if(typeof stockHandleLine === 'function' && typeof repl._eval === 'function'){
				repl._handleLine = function(line){
					const combined = this._multilineBuffer
						? this._multilineBuffer + '\n' + line : line;
					let complete = false;
					if(combined.includes('/') && !combined.trimStart().startsWith('.')){
						try{new Function('return (' + combined + '\n)');complete = true;}
						catch{
							try{new Function(combined);complete = true;}catch{}
						}
					}
					if(complete){
						this._multilineBuffer = '';
						this._eval(combined + '\n', this.context, 'repl',
							(error, result) => this._finishEval(error, result));
						return;
					}
					return stockHandleLine.call(this, line);
				};
			}
			// The real Node REPL exposes built-in modules as lazy globals.
			// Dusk lacks that convenience, so populate its per-session scope
			// with modules that can actually be resolved in this guest.
			const builtins = [
				'fs', 'path', 'util', 'url', 'http', 'https',
				'stream', 'events', 'buffer', 'timers', 'assert', 'repl',
			];
			for(const name of builtins){
				try{
					// Dusk copies REPL context onto WorkerGlobalScope before
					// every evaluation. Do not seed read-only browser globals
					// such as crypto or navigator, which would crash eval.
					// The Dusk worker IPC uses globalThis.os.file.readFile,
					// so replacing os with node:os would break all guest IPC.
					let prototype = globalThis;
					let readonly = false;
					while(prototype){
						const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
						if(descriptor){
							readonly = !descriptor.writable && typeof descriptor.set !== 'function';
							break;
						}
						prototype = Object.getPrototypeOf(prototype);
					}
					if(!readonly)repl.context[name] = req('node:' + name);
				}
				catch{ /* unavailable modules must still fail upon require */ }
			}
			repl.context.require = req;
			repl.context.process = proc;
			repl.context.Buffer = globalThis.Buffer;
			repl.on('exit', () => {stopped = true;});
				const history = [];
				let historyIndex = 0;
				let pendingLine = '';
				let escape = '';
				let ctrlCCount = 0;
				let exitCode = 0;
				const handleInterrupt = () => {
					if(pendingLine.length > 0 || (repl && repl._multilineBuffer)){
						pendingLine = '';
						ctrlCCount = 0;
						proc.stdout.write('^C\n');
						emit('data', new TextEncoder().encode('.break\n'));
						return;
					}
					if(ctrlCCount === 0){
						ctrlCCount = 1;
						proc.stdout.write('\n(To exit, press Ctrl+C again or Ctrl+D or type .exit)\n> ');
						return;
					}
					stopped = true;
					proc.stdout.write('\n');
				};
				if(typeof proc.on === 'function'){
					proc.on('SIGINT', handleInterrupt);
				}else{
					const prevOnSignal = globalThis.__process?.onSignal;
					const rec = globalThis.__process ??= {};
					rec.onSignal = (sig, num) => {
						if(sig === 'SIGINT'){handleInterrupt();return;}
						prevOnSignal?.(sig, num);
					};
				}
				const handleEof = () => {
					if(pendingLine.length === 0 && !(repl && repl._multilineBuffer)){
						stopped = true;
						proc.stdout.write('\n');
					}
				};
				const pollSignals = () => {
					const ipc = globalThis.ipc;
					if(!ipc)return;
					let q = [];
					try{q = ipc.send({f: 'vibe.signal.poll'}).value || [];}catch{}
					for(const sig of q){
						if(sig === 'SIGINT'){handleInterrupt();}
						else if(sig === 'SIGTERM' || sig === 'SIGHUP' || sig === 'SIGQUIT'){
							const nums = {SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGTERM: 15};
							exitCode = 128 + (nums[sig] || 15);
							stopped = true;
							proc.stdout.write('\n');
							break;
						}
					}
				};
				const inputDecoder = new TextDecoder();
				const acceptInput = chunk => {
					const text = inputDecoder.decode(chunk, {stream: true});
					for(const character of text){
						if(stopped)return;
						if(escape){
							escape += character;
							if(escape === '\x1b[A' || escape === '\x1b[B'){
								ctrlCCount = 0;
								if(history.length){
									historyIndex = Math.max(0, Math.min(history.length, historyIndex + (character === 'A' ? -1 : 1)));
									pendingLine = history[historyIndex] ?? '';
								}
								escape = '';
							}else if(escape.length >= 3 || !'\x1b['.startsWith(escape)){
								escape = '';
							}
							continue;
						}
						if(character === '\x1b'){escape = character;continue;}
						if(character === '\x03'){
							handleInterrupt();
							continue;
						}
						if(character === '\x04'){
							handleEof();
							if(stopped)return;
							continue;
						}
						ctrlCCount = 0;
						if(character === '\x7f' || character === '\b'){
							pendingLine = pendingLine.slice(0, -1);
							continue;
						}
						if(character === '\r' || character === '\n'){
							const line = pendingLine;
							pendingLine = '';
							if(line && history.at(-1) !== line){
								history.push(line);
								if(history.length > 1000)history.shift();
							}
							historyIndex = history.length;
							emit('data', new TextEncoder().encode(line + '\n'));
							continue;
						}
						pendingLine += character;
					}
				};
			while(!stopped){
				pollSignals();
				if(stopped)break;
				let chunk = null;
				let sawEof = false;
				try{
					const ipc = globalThis.ipc;
					if(ipc){
						const raw = ipc.send({f: 'proc.readStdin'}).value;
						if(raw === null)sawEof = true;
						else if(Array.isArray(raw) && raw.length)chunk = new Uint8Array(raw);
					}else{
						chunk = proc.stdin.read();
					}
				}catch(error){
					proc.stderr.write(String(error) + "\n");
					break;
				}
				if(sawEof){
					handleEof();
					if(stopped)break;
				}
				if(chunk?.length){
					acceptInput(chunk);
				}else{
					await new Promise(resolve => setTimeout(resolve, 16));
				}
			}
			emit('end');
			proc.exit(exitCode);
		};
		const record = globalThis.__process ??= {};
		record._exitReserved = true;
		record.__mainPromise = main();
		record.__mainPromise.catch(error => {
			globalThis.process?.stderr.write(String(error) + "\n");
			globalThis.process?.exit(1);
		});
	`
	);
	// CPython through the shared Pyodide worker (src/dom/pythonStream.ts
	// replaces python.*). Replaces Dusk's loadPython binary so a script or -c
	// receives stdin and runs in the process cwd, and the no-argument REPL is
	// CPython's own code.InteractiveConsole over the live terminal: it echoes
	// expression values, reads input(), raises KeyboardInterrupt on Ctrl+C and
	// leaves on Ctrl+D. The interactive run asks for a tty (tty:true), which
	// pythonStream grants only to a /bin/python3 process; -c and scripts take
	// their captured stdin. dsh gives bare `python3` the terminal through the
	// vibeTtyOut path, the same as a nested sh.
	for (const pythonPath of ['/bin/python3', '/usr/bin/python3']) manager.registerBinary(
		pythonPath,
		String.raw`
		"use strict";
		(() => {
			const LF = String.fromCharCode(10);
			const call = (f, args = {}) => {
				const ipc = globalThis.ipc;
				if (!ipc) throw new Error("ipc unavailable");
				const r = ipc.send({ f, ...args });
				if (r.error) throw new Error(r.error);
				return r.value;
			};
			const readStdinAll = () => {
				const ipc = globalThis.ipc;
				if (!ipc) return "";
				let s = "";
				for (let i = 0; i < 1e5; i++) {
					const v = ipc.send({ f: "proc.readStdin" }).value;
					if (v == null || !Array.isArray(v) || v.length === 0) break;
					for (let j = 0; j < v.length; j++) s += String.fromCharCode(v[j]);
				}
				return s;
			};
			const cwdOf = (proc) => {
				try { if (typeof proc.cwd === "function") { const c = proc.cwd(); if (c) return c; } } catch {}
				return (proc.env && proc.env.PWD) || "/home/user";
			};
			// The interactive console banner and loop are CPython's own, so the
			// prompts, expression echo, tracebacks, KeyboardInterrupt text and
			// EOF behaviour match a real python3 session.
			const REPL_SOURCE = [
				"import sys, code, linecache",
				"_help = 'Type ' + chr(34) + 'help' + chr(34) + ', ' + chr(34) + 'copyright' + chr(34) + ', ' + chr(34) + 'credits' + chr(34) + ' or ' + chr(34) + 'license' + chr(34) + ' for more information.'",
				"_banner = 'Python ' + sys.version + ' on ' + sys.platform + chr(10) + _help",
				// Register each entered statement in linecache so a traceback shows
				// the offending source line and its PEP 657 caret, as CPython's own
				// interactive interpreter does.
				"class _Console(code.InteractiveConsole):",
				"    def runsource(self, source, filename='<stdin>', symbol='single'):",
				"        linecache.cache[filename] = (len(source), None, source.splitlines(True), filename)",
				"        return code.InteractiveConsole.runsource(self, source, filename, symbol)",
				"_Console(locals={'__name__': '__main__', '__doc__': None}, filename='<stdin>').interact(banner=_banner, exitmsg='')",
			].join(LF);
			const PIP_DRIVER = ${JSON.stringify(PIP_SOURCE)};
			const main = async () => {
				const proc = globalThis.process;
				if (!proc) return 1;
				const argv = proc.argv.slice(1);
				let inlineCode = null, scriptPath = null, moduleName = null, readFromStdin = false, scriptArgs = [], showVersion = false, showHelp = false;
				for (let i = 0; i < argv.length; i++) {
					const a = argv[i];
					if (a === "-c" && i + 1 < argv.length) { inlineCode = argv[i + 1]; for (let j = i + 2; j < argv.length; j++) scriptArgs.push(argv[j]); break; }
					if (a === "-m" && i + 1 < argv.length) { moduleName = argv[i + 1]; for (let j = i + 2; j < argv.length; j++) scriptArgs.push(argv[j]); break; }
					if (a === "--version" || a === "-V") { showVersion = true; break; }
					if (a === "--help" || a === "-h") { showHelp = true; break; }
					if (a === "-") { readFromStdin = true; for (let j = i + 1; j < argv.length; j++) scriptArgs.push(argv[j]); break; }
					if (a === "-u" || a === "-E" || a === "-B" || a === "-s" || a === "-I") continue;
					if (a.startsWith("-") && a.length > 1) { proc.stderr.write("python3: unrecognized option: " + a + LF); proc.exit && proc.exit(2); return 2; }
					scriptPath = a; for (let j = i + 1; j < argv.length; j++) scriptArgs.push(argv[j]); break;
				}
				if (showHelp) { proc.stdout.write("python3 [-c CODE | SCRIPT | -] [args...]" + LF); proc.exit && proc.exit(0); return 0; }
				if (showVersion) {
					try { proc.stdout.write("Python " + call("python.version").version + LF); proc.exit && proc.exit(0); return 0; }
					catch (e) { proc.stderr.write("python3: " + (e && e.message || e) + LF); proc.exit && proc.exit(1); return 1; }
				}
				const cwd = cwdOf(proc);
				const finish = (r) => { if (r.stdout) proc.stdout.write(r.stdout); if (r.stderr) proc.stderr.write(r.stderr); const c = r.exitCode == null ? 0 : r.exitCode; proc.exit && proc.exit(c); return c; };
				if (inlineCode === null && scriptPath === null && moduleName === null && !readFromStdin) {
					const piped = readStdinAll();
					if (piped.length > 0) {
						try { return finish(call("python.exec", { code: piped, argv: ["python3", ...scriptArgs], stdin: "", cwd })); }
						catch (e) { proc.stderr.write("python3: " + (e && e.message || e) + LF); proc.exit && proc.exit(1); return 1; }
					}
					// Interactive REPL over the live terminal. dsh delivers this
					// foreground job's keystrokes only while this process reads its
					// own stdin, so pump stdin into the run (vibe.pty.feed) and let
					// the interpreter read it back through the tty.
					try {
						const ipc = globalThis.ipc;
						const token = call("vibe.py.start", { code: REPL_SOURCE, argv: ["python3"], tty: true, cwd });
						let ended = false;
						for (;;) {
							const v = ipc.send({ f: "proc.readStdin" }).value;
							let fed = false;
							if (v === null) { if (!ended) { call("vibe.pty.feed", { eof: true }); ended = true; } }
							else if (Array.isArray(v) && v.length) { call("vibe.pty.feed", { data: v }); fed = true; }
							const r = call("vibe.py.wait", { token, wait: fed ? 0 : 40 });
							if (r) { const c = r.exitCode == null ? 0 : r.exitCode; proc.exit && proc.exit(c); return c; }
						}
					} catch (e) { proc.stderr.write("python3: " + (e && e.message || e) + LF); proc.exit && proc.exit(1); return 1; }
				}
				let code, displayName = "<string>";
				const stdin = readStdinAll();
				if (moduleName !== null) {
					displayName = moduleName;
					// pip is driven by micropip, not a module on disk; every other
					// module runs through runpy, as python3 -m MODULE does.
					code = moduleName === "pip" || moduleName === "micropip"
						? PIP_DRIVER
						: "import runpy\nrunpy.run_module(" + JSON.stringify(moduleName) + ", run_name=" + JSON.stringify("__main__") + ", alter_sys=True)\n";
				}
				else if (inlineCode !== null) { code = inlineCode; displayName = "<-c>"; }
				else if (readFromStdin) { code = stdin; displayName = "<stdin>"; }
				else {
					const fs = globalThis.__fs;
					if (!fs) { proc.stderr.write("python3: __fs unavailable" + LF); proc.exit && proc.exit(1); return 1; }
					try { code = fs.readFile(scriptPath); }
					catch (e) { proc.stderr.write("python3: can't open file '" + scriptPath + "': " + (e && e.message || e) + LF); proc.exit && proc.exit(2); return 2; }
					displayName = scriptPath;
				}
				const forwardedStdin = readFromStdin ? "" : stdin;
				try { return finish(call("python.exec", { code, argv: [displayName, ...scriptArgs], stdin: forwardedStdin, scriptPath: scriptPath == null ? void 0 : scriptPath, cwd })); }
				catch (e) { proc.stderr.write("python3: " + (e && e.message || e) + LF); proc.exit && proc.exit(1); return 1; }
			};
			const record = globalThis.__process ??= {};
			record._exitReserved = true;
			record.__mainPromise = main();
			record.__mainPromise.catch(error => { globalThis.process?.stderr.write(String(error) + LF); globalThis.process?.exit(1); });
		})();
	`
	);
	// pip and pip3 are `python3 -m pip`: the micropip-backed pip driver above.
	for (const pipPath of ['/bin/pip', '/bin/pip3', '/usr/bin/pip', '/usr/bin/pip3']) manager.registerBinary(
		pipPath,
		String.raw`
		"use strict";
		(() => {
			const proc = globalThis.process;
			const ipc = globalThis.ipc;
			if (!proc || !ipc) { proc && proc.exit && proc.exit(1); return; }
			const args = proc.argv.slice(1);
			const env = {};
			try { for (const entry of Object.entries(proc.env || {})) env[entry[0]] = String(entry[1]); } catch {}
			let cwd = "/home/user";
			try { if (typeof proc.cwd === "function") { const c = proc.cwd(); if (c) cwd = c; } } catch {}
			const decode = (b) => { let s = ""; for (const x of (b || [])) s += String.fromCharCode(x & 255); return s; };
			let r;
			try { r = ipc.send({ f: "process.spawnSync", command: "/bin/python3", args: ["-m", "pip"].concat(args), options: { cwd, env } }); }
			catch (e) { proc.stderr.write("pip: " + (e && e.message || e) + "\n"); proc.exit && proc.exit(1); return; }
			if (r && r.error) { proc.stderr.write("pip: " + r.error + "\n"); proc.exit && proc.exit(1); return; }
			const v = r && r.value;
			if (v) {
				if (v.stdout) proc.stdout.write(decode(v.stdout));
				if (v.stderr) proc.stderr.write(decode(v.stderr));
				proc.exit && proc.exit(v.status || 0);
			} else { proc.exit && proc.exit(0); }
		})();
	`
	);
	const spawn: VibeKernel['spawn'] = async (command, args = [], options = {}) => {
		// Dusk's synthetic /bin/curl script is a shell trampoline. Launching the
		// actual dsh builtin avoids the trampoline's broken direct-stdout path,
		// while quoting every argument before crossing the shell boundary.
		const curl = command === '/bin/curl' || command === 'curl';
		const safeArgs = curl
			? ['-c', 'curl ' + args.map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ')]
			: args;
		const merged: SpawnOptions = {
			cwd: options.cwd ?? KERNEL_WORKSPACE,
			env: { ...KERNEL_ENV, ...options.env, PWD: options.cwd ?? KERNEL_WORKSPACE },
			pty: options.pty,
			stdin: options.stdin,
		};
		if (options.signal?.aborted) throw new DOMException('The operation was aborted', 'AbortError');
		const isSsh = command === 'ssh' || command === '/bin/ssh';
		let target = curl ? KERNEL_SHELL : isSsh ? 'ssh' : command;
		let actualArgs = isSsh ? normalizeSshArgs(safeArgs) : safeArgs;
		if(!curl&&!isSsh&&!manager.hasBinary(target)) {
			const path=await executablePath(fs,manager,target,merged.cwd!,merged.env!);
			const resolved=path && await shebangScript(fs,manager,path,actualArgs,merged.cwd!,merged.env!);
			if(resolved){target=resolved.command;actualArgs=resolved.args;}
			else if(path)target=path;
		}
		const raw = await manager.spawn(target, actualArgs, merged);
		// Job control owns ^C/^Z routing for terminal shells, and a process
		// ended by a signal reports 128+n like a POSIX wait status.
		if (options.pty && ['/bin/dsh', '/bin/sh', 'dsh', 'sh'].includes(target)) jobs.markInteractive(raw.pid);
		const kill = (): void => {
			try {
				jobs.deliver(raw.pid, 'SIGKILL');
			} catch {
				raw.kill();
			}
		};
		const handle: KernelProcess = { ...raw, exit: raw.exit.then((code) => jobs.exitCode(raw.pid, code)), kill };
		if (options.signal) {
			const signal = options.signal;
			signal.addEventListener('abort', kill, { once: true });
			void handle.exit.finally(() => signal.removeEventListener('abort', kill));
			if (signal.aborted) kill();
		}
		return handle;
	};
	const execFile: VibeKernel['execFile'] = async (command, args = [], options = {}) => {
		const process = await spawn(command, args, options);
		const limit = Math.max(1024, options.maxBuffer ?? 1024 * 1024);
		const [stdout, stderr, exitCode] = await Promise.all([
			drain(process.stdout, limit),
			drain(process.stderr, limit),
			process.exit,
		]);
		return { stdout, stderr, exitCode };
	};
	const kernel: VibeKernel = {
		manager,
		fs,
		vfs,
		jobs,
		jsRewriter,
		userlandNames,
		spawn,
		execFile,
		exec: (command, options) => execFile(KERNEL_SHELL, ['-c', command], options),
		kill: (pid) => {
			if (!manager.getProcess(pid)) return false;
			jobs.deliver(pid, 'SIGKILL');
			return true;
		},
		pids: () => manager.activePids(),
		processes: () =>
			manager
				.activePids()
				.map((pid) => manager.getProcessRecord(pid))
				.filter((record): record is NonNullable<typeof record> => record !== undefined)
				.map((record) => ({
					pid: record.pid,
					ppid: record.ppid,
					pgid: record.pgid,
					argv: [...record.argv],
					execPath: record.execPath,
					runtime: (record as typeof record & { runtime: ProcessRuntime }).runtime,
					cwd: record.cwd,
					startTime: record.startTime,
					nice: (record as typeof record & {nice?:number}).nice ?? 0,
					threadCount: (record as typeof record & GuestProcessInfo).threadCount,
					userMicros: (record as typeof record & GuestProcessInfo).userMicros,
					systemMicros: (record as typeof record & GuestProcessInfo).systemMicros,
					childUserMicros: (record as typeof record & GuestProcessInfo).childUserMicros,
					childSystemMicros: (record as typeof record & GuestProcessInfo).childSystemMicros,
				})),
	};
	// the full build: the native session's programs are commands here
	// (src/dom/nativeHost.ts); the lite build has no native session. The
	// guard is inline (as in src/dom/variant.ts) so the bundler drops the
	// nativeHost chunk from builds without it; an imported constant does not.
	if (
		typeof __VIBEOS_NATIVE__ !== 'undefined' &&
		__VIBEOS_NATIVE__ &&
		!(typeof __VIBEOS_EMBED__ !== 'undefined' && __VIBEOS_EMBED__)
	)
		void import('./nativeHost')
			.then((module) => module.installNativeCommands(kernel))
			.catch((error: unknown) => console.warn('vibeOS: native commands are unavailable', error));
	setPhase('ready', 'Kernel running');
	return kernel;
};

export const getKernel = (): Promise<VibeKernel> => {
	booting ??= bootstrap().catch((error) => {
		booting = undefined;
		setPhase('error', error instanceof Error ? error.message : String(error));
		throw error;
	});
	return booting;
};
