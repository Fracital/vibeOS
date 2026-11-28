// Coreutils is a process-manager port, not a VGTK window/service descriptor.
// Match enabledNativePorts' explicit per-port override and native-all fallback.
import type {FSBackend, ProcessManager} from '@nightnetwork/dusk';
import type {GuestVfs, IpcTable} from '../dom/guestVfs';
import type {CommandFile} from './registry';
// guestFs.ts GUEST_UID and GUEST_GID; a value import of it would pull the
// guest filesystem into the userland chunk.
const GUEST_UID = 1000, GUEST_GID = 1000;

export function nativeCoreutilsEnabled(search: string): boolean {
 const params = new URLSearchParams(search);
 return (params.get('native-coreutils') ?? params.get('native-all')) === '1';
}

// An explicit native-coreutils=0 (or native-all=0 with no native-coreutils)
// turns every userland command off, the default included.
export function nativeCoreutilsDisabled(search: string): boolean {
 const params = new URLSearchParams(search);
 return (params.get('native-coreutils') ?? params.get('native-all')) === '0';
}

// Names a JS port would take over from a program the default URL already
// runs (/bin/stty). They publish only with native-coreutils=1 until vida's
// default-on go (.handoff/js-ports-default-on.md). Every other registered
// name is absent on the default URL (live probe 2026-11-27,
// tooling/probe-unix-commands.mjs), so it publishes by default.
export const replacingUserlandNames: ReadonlySet<string> = new Set(['stty']);
export function defaultUserlandFiles(files: readonly CommandFile[]): CommandFile[] {
 return files.filter(file => !replacingUserlandNames.has(file.path.slice(file.path.lastIndexOf('/')+1)));
}

const decoder = new TextDecoder();
const pathPattern = /^\/usr\/bin\/([A-Za-z0-9][A-Za-z0-9._+-]*)$/;
async function missing(vfs: Pick<GuestVfs,'lstat'>, path: string): Promise<boolean> {
 try { await vfs.lstat(path); return false; }
 catch (error) { if ((error as {code?: string}).code === 'ENOENT') return true; throw error; }
}

// Dusk's /bin is synthetic and read-only. Install the actual guest files
// into the boot's memory filesystem, register their source in the existing
// ProcessManager, and expose the /bin aliases used by its default PATH.
// Native WASM descriptors are owned by the native session's manifest and
// existing native command installer, never evaluated as Dusk JavaScript.
export async function publishUserlandFiles(
 files: readonly CommandFile[],
 manager: Pick<ProcessManager,'registerBinary'|'registerAlias'|'hasBinary'>,
 fs: Pick<FSBackend,'mkdir'|'writeFileBytes'>,
 vfs: Pick<GuestVfs,'lstat'|'chmod'|'chown'>,
): Promise<ReadonlySet<string>> {
 const entries: {file: CommandFile; name: string; source: string}[] = [];
 const seen = new Set<string>();
 for (const file of files) {
  const match = pathPattern.exec(file.path);
  if (!match || file.mode !== 0o100755 || seen.has(file.path)) throw Error('Invalid userland launcher: '+file.path);
  seen.add(file.path);
  const source = decoder.decode(file.bytes);
  if (source.startsWith('#!vibeos-wasm ')) continue;
  if (!source.startsWith('#!/usr/bin/env node\n')) throw Error('Invalid userland launcher interpreter: '+file.path);
  // Never take over a pre-existing /usr/bin entry, including a symlink.
  if (manager.hasBinary(file.path) || !await missing(vfs,file.path)) throw Error('Userland launcher already exists: '+file.path);
  entries.push({file,name:match[1],source});
 }
 if (!entries.length) return new Set();
 // The directories get the owner just-bash gives them when it creates
 // them itself (initCommonDirectories, run as the guest user): each dsh
 // writes a stub /usr/bin/NAME for its own commands (tar, history, time,
 // sha1sum), and which and command lookup find those commands only
 // through the stubs. A root-owned /usr/bin made the writes fail and hid
 // them. The launchers themselves stay root-owned and read only.
 for (const dir of ['/usr','/usr/bin']) {
  if (await missing(vfs,dir)) {
   await fs.mkdir(dir,{recursive:false});
   await vfs.chown(dir,GUEST_UID,GUEST_GID);
   await vfs.chmod(dir,0o755);
  } else {
   const stat = await vfs.lstat(dir);
   if (!stat.isDirectory || stat.isSymlink || (stat.uid !== 0 && stat.uid !== GUEST_UID) || (stat.mode & 0o022))
    throw Error('Unsafe userland launcher directory: '+dir);
  }
 }
 for (const {file} of entries) {
  await fs.writeFileBytes(file.path,file.bytes);
  await vfs.chown(file.path,0,0);
  await vfs.chmod(file.path,file.mode & 0o7777);
 }
 for (const {file,name,source} of entries) {
  manager.registerBinary(file.path,source);
  // Alias before Dusk's stock JSH-wrapper elision, so direct launches
  // use the registered port even for a stock command name.
  manager.registerAlias('/bin/'+name,file.path);
 }
 return new Set(entries.map(entry=>entry.name));
}

// Apply only when the selected launchers exist. The original resolver
// handles PATH order, executable modes, and all other command semantics.
// A per-lookup command map keeps the port adapter from leaking into a
// later invocation of e.g. /tmp/factor.
export function patchUserlandShellResolver(source: string, names: ReadonlySet<string>): string {
 if (!names.size) return source;
 const resolver = 'async function resolveCommand(ctx,commandName,pathOverride){';
 if (source.split(resolver).length !== 2) throw Error('Dusk coreutils resolver ABI changed');
 // c41f9a9 resolves through caller cwd and PATH and returns an
 // authoritative path. Do not fall back to the legacy basename adapter.
 if (source.includes('globalThis.__vibeHostCommand=(name,ctx,pathOverride)=>')) {
  return source.replace(resolver, resolver +
   'let portName=commandName.replace(/^\\/(?:usr\\/)?bin\\//,"");' +
   'if('+JSON.stringify([...names])+'.includes(portName)){' +
   // If the authoritative provider defers to an ordinary shell script,
   // do not let the stock resolver reuse a cached system launcher for
   // this name after a PATH assignment (including a temporary one).
   'if(!commandName.includes("/"))pathOverride=pathOverride??ctx.state.env.get("PATH")??"/usr/bin:/bin";' +
   'let port=globalThis.__vibeHostCommand(commandName,ctx,pathOverride);' +
   'if(port)return{cmd:port,path:port.path}}');
 }
 return source.replace(resolver, resolver +
  'let portName=commandName.replace(/^\\/(?:usr\\/)?bin\\//,"");' +
  'if('+JSON.stringify([...names])+'.includes(portName)){' +
  'let port=globalThis.__vibeHostCommand(portName);if(port){' +
  'let commands=new Map(ctx.commands);commands.set(portName,port);' +
  'return resolveCoreutilsBase({...ctx,commands},commandName,pathOverride)}}' +
  'return resolveCoreutilsBase(ctx,commandName,pathOverride)}' +
  'async function resolveCoreutilsBase(ctx,commandName,pathOverride){');
}


// The newer kernel resolver is authoritative for its own executables and
// shebang scripts. Only extend its null (unsupported executable) result,
// and only if the first executable on the caller's actual PATH is one of
// our registered launchers. Do not take over another file of the same name.
export function extendPublishedUserlandResolver(
 table: IpcTable, names: ReadonlySet<string>,
 manager: Pick<ProcessManager,'hasBinary'>, vfs: Pick<GuestVfs,'stat'>,
 normalize: (path: string)=>string, pid: number,
): void {
 const original=table['vibe.commands.resolve'];
 if (!original || !names.size) return;
 table['vibe.commands.resolve']=(message,send)=>original(message,reply=>{
  if (reply.error || reply.value!=null) {send(reply);return;}
  void (async()=>{
   const name=String(message.name);
   if (!name || name.includes('\0')) return send(reply);
   const cwd=String(message.cwd||'/home/user');
   const env=(message.env??{}) as Record<string,string>;
   const absolute=(path:string)=>normalize(path.startsWith('/')?path:cwd+'/'+path);
   const paths=name.includes('/')?[absolute(name)]:
    (env.PATH??'/usr/bin:/bin').split(':').map(dir=>absolute((dir||'.')+'/'+name));
   for (const path of paths) {
    const match=/^\/(?:usr\/)?bin\/([A-Za-z0-9][A-Za-z0-9._+-]*)$/.exec(path);
    if (manager.hasBinary(path)) {
     if (match && names.has(match[1])) return send({value:{path,command:path,args:[]}});
     return send(reply);
    }
    try {
     const stat=await vfs.stat(path,{pid});
     if(stat.isFile&&(stat.mode&0o111))return send(reply);
    } catch(error) {
     const code=(error as {code?:string}).code;
     if(code!=='ENOENT'&&code!=='ENOTDIR'&&code!=='EACCES')throw error;
    }
   }
   send(reply);
  })().catch(error=>send({error:String(error.message||error)}));
 });
}
