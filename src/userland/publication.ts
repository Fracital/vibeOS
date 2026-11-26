// Coreutils is a process-manager port, not a VGTK window/service descriptor.
// Match enabledNativePorts' explicit per-port override and native-all fallback.
import type {FSBackend, ProcessManager} from '@nightnetwork/dusk';
import type {GuestVfs} from '../dom/guestVfs';
import type {CommandFile} from './registry';

export function nativeCoreutilsEnabled(search: string): boolean {
 const params = new URLSearchParams(search);
 return (params.get('native-coreutils') ?? params.get('native-all')) === '1';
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
 for (const dir of ['/usr','/usr/bin']) {
  if (await missing(vfs,dir)) {
   await fs.mkdir(dir,{recursive:false});
   await vfs.chown(dir,0,0);
   await vfs.chmod(dir,0o755);
  } else {
   const stat = await vfs.lstat(dir);
   if (!stat.isDirectory || stat.isSymlink || stat.uid !== 0 || (stat.mode & 0o022))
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
 return source.replace(resolver, resolver +
  'let portName=commandName.replace(/^\\/(?:usr\\/)?bin\\//,"");' +
  'if('+JSON.stringify([...names])+'.includes(portName)){' +
  'let port=globalThis.__vibeHostCommand(portName);if(port){' +
  'let commands=new Map(ctx.commands);commands.set(portName,port);' +
  'return resolveCoreutilsBase({...ctx,commands},commandName,pathOverride)}}' +
  'return resolveCoreutilsBase(ctx,commandName,pathOverride)}' +
  'async function resolveCoreutilsBase(ctx,commandName,pathOverride){');
}
