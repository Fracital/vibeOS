// xdg-user-dirs-update on the guest kernel: the C library calls the port
// makes, on the command's filesystem view, caller and environment.
import type { CommandContext, RegisterCommand } from '../registry';
import type { OpenHandleWithMode } from '../../dom/guestVfs';
import { guestPath } from '../input';
import { main, type UpdateIO } from './xdg-user-dirs-update';

const O_WRONLY = 1, O_RDWR = 2, O_CREAT = 64, O_EXCL = 128, O_TRUNC = 512;
// guestFs.ts GUEST_UID: every guest process runs as uid 1000. A value import
// of it would pull the guest filesystem into the userland chunk.
const GUEST_UID = '1000';
// glibc's __gen_tempname: six of these 62 letters, and at least 62**3 tries
// before mkstemp gives up with EEXIST.
const letters = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const attempts = 62 * 62 * 62;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const latin = (bytes: Uint8Array): string => {
 let text = '';
 for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
 return text;
};
const bytesOf = (text: string): Uint8Array => Uint8Array.from(text, c => c.charCodeAt(0));
const errno = (code: string, path: string): Error => Object.assign(Error(code + ': ' + path), {code});
const codeOf = (error: unknown): string | undefined => (error as {code?: string} | null)?.code;

function randomLetters(count: number): string {
 let out = '';
 while (out.length < count) {
  // 248 is the largest multiple of 62 a byte holds; higher bytes would skew the draw
  for (const byte of crypto.getRandomValues(new Uint8Array(count * 2))) if (byte < 248 && out.length < count) out += letters[byte % 62];
 }
 return out;
}

export function updateIO(ctx: CommandContext, output: (fd: 1 | 2, bytes: string) => void): UpdateIO {
 const fs = ctx.fs as CommandContext['fs'] & {openHandle: OpenHandleWithMode};
 const positions = new Map<number, number>();
 // Linux paths are bytes; the guest filesystem names files by their UTF-8 text.
 const path = (bytes: string): string => {
  if (bytes === '') throw errno('ENOENT', bytes);
  return guestPath(ctx, decoder.decode(bytesOf(bytes)));
 };
 const open = async (bytes: string, flags: number, mode: number): Promise<number> => {
  const {handle} = await fs.openHandle(path(bytes), flags, ctx.caller, mode);
  positions.set(handle, 0);
  return handle;
 };
 const readBytes = async (bytes: string): Promise<string> => latin(await ctx.fs.readFileBytes(path(bytes), ctx.caller));
 return {
  getenv: name => ctx.env[name] === undefined ? undefined : latin(encoder.encode(ctx.env[name])),
  async passwdHome() {
   // getpwuid through the files database: the first entry with the uid
   let passwd: string;
   try { passwd = await readBytes('/etc/passwd'); } catch { return null; }
   for (const line of passwd.split('\n')) {
    const fields = line.split(':');
    if (fields.length >= 7 && fields[2] === GUEST_UID) return fields[5];
   }
   return null;
  },
  async stat(bytes) {
   const info = await ctx.fs.stat(path(bytes), ctx.caller);
   return {isFile: info.isFile, isDirectory: info.isDirectory};
  },
  async readFile(bytes) {
   try { return await readBytes(bytes); } catch { return null; }
  },
  async mkdir(bytes, mode) {
   // guestVfs's mkdir applies options.mode less the caller's umask, as mkdir(2)
   await ctx.fs.mkdir(path(bytes), {mode} as {recursive?: boolean}, ctx.caller);
  },
  async mkstemp(template) {
   if (!template.endsWith('XXXXXX')) throw errno('EINVAL', template);
   for (let attempt = 0; attempt < attempts; attempt++) {
    const name = template.slice(0, -6) + randomLetters(6);
    try {
     return {fd: await open(name, O_RDWR | O_CREAT | O_EXCL, 0o600), path: name};
    } catch (error) {
     if (codeOf(error) !== 'EEXIST') throw error;
    }
   }
   throw errno('EEXIST', template);
  },
  fopenWrite: bytes => open(bytes, O_WRONLY | O_CREAT | O_TRUNC, 0o666),
  async write(fd, text) {
   const data = bytesOf(text);
   let at = 0;
   while (at < data.length) {
    const {bytesWritten} = await ctx.fs.writeHandle(fd, data.subarray(at), positions.get(fd) ?? 0, ctx.caller);
    if (bytesWritten <= 0) throw errno('EIO', String(fd));
    at += bytesWritten;
    positions.set(fd, (positions.get(fd) ?? 0) + bytesWritten);
   }
  },
  async close(fd) {
   positions.delete(fd);
   await ctx.fs.closeHandle(fd, ctx.caller);
  },
  rename: async (from, to) => ctx.fs.rename(path(from), path(to), ctx.caller),
  unlink: async bytes => ctx.fs.rm(path(bytes), {}, ctx.caller),
  // The guest has no locale data, so setlocale (LC_ALL, "") fails for every
  // name but C and POSIX (which glibc reports as C) and leaves the C locale.
  setlocale: () => ({messages: 'C', codeset: 'ANSI_X3.4-1968'}),
  // The C locale never opens a message catalog: gettext returns the msgid.
  bindtextdomain: () => {},
  gettext: msgid => msgid,
  // The guest has no gconv modules. It converts to the C locale's codeset,
  // also named by "" (the locale charset); iconv(3) fails on every byte
  // above 0x7f there, valid UTF-8 or not. Any other name fails to open.
  iconv_open: tocode => tocode === '' || tocode === 'ANSI_X3.4-1968' ? utf8 => (/[\x80-\xff]/.test(utf8) ? null : utf8) : null,
  output,
 };
}

export function registerCommands(register: RegisterCommand): void {
 register('xdg-user-dirs-update', {async run(ctx) {
  const chunks: [1 | 2, string][] = [];
  const status = await main(ctx.argv.map(arg => latin(encoder.encode(arg))), updateIO(ctx, (fd, bytes) => chunks.push([fd, bytes])));
  for (const [fd, bytes] of chunks) await (fd === 1 ? ctx.write : ctx.error)(bytesOf(bytes));
  return status;
 }}, {upstream: 'xdg-user-dirs 0.18 xdg-user-dirs-update.c', description: 'Update XDG user dir configuration'});
}
