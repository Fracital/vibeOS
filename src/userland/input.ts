import type { CommandContext } from './registry';

export function guestPath(ctx: Pick<CommandContext, 'cwd'>, path: string): string {
 if (!path) throw Object.assign(Error('No such file or directory'), {code: 'ENOENT'});
 // Preserve components for the filesystem's own symlink/parent resolver.
 return path.startsWith('/') ? path : ctx.cwd.replace(/\/$/, '') + '/' + path;
}

export async function openInput(ctx: CommandContext, path: string) {
 const target = guestPath(ctx, path);
 const {handle} = await ctx.fs.openHandle(target, 0, ctx.caller);
 let position = 0, closed = false;
 try {
  const info = await ctx.fs.fstatHandle(handle, ctx.caller);
  if (info.isDirectory) throw Object.assign(Error('Is a directory'), {code: 'EISDIR'});
  return {
   size: BigInt(info.size),
   regular: info.isFile,
   async read(n: number): Promise<Uint8Array> {
    if (ctx.signal.aborted) throw Error('Process exited');
    const {bytes, bytesRead} = await ctx.fs.readHandle(handle, n, position, ctx.caller);
    position += bytesRead;
    return bytes.subarray(0, bytesRead);
   },
   async seek(offset: bigint): Promise<void> {
    if (!info.isFile) throw Object.assign(Error('Illegal seek'), {code: 'ESPIPE'});
    if (offset < 0n || offset > BigInt(Number.MAX_SAFE_INTEGER)) throw Object.assign(Error('Invalid argument'), {code: 'EINVAL'});
    position = Number(offset);
   },
   async close(): Promise<void> {
    if (closed) return;
    closed = true;
    await ctx.fs.closeHandle(handle, ctx.caller);
   },
  };
 } catch(e) {
  await ctx.fs.closeHandle(handle, ctx.caller);
  throw e;
 }
}
