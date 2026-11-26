// iceauth 1.0.11, iceauth.c and process.c. See iceauth.LICENSE.
// Each invocation has its own globals, command input and authority lock.
import type { CommandIO } from './cli.ts';
import { decode, encode, guestPath } from './cli.ts';
import type { FileSystem } from '../../vgtk/platform/types';
import { readAuthEntries, writeAuthEntries, binaryEqual, iceAuthFileName, type IceAuthFileEntry } from './iceauth-file.ts';

export interface IceAuthLock {
	// Real virtual FS IceLockAuthFile semantics: exclusive -c/-l files,
	// stale lock recovery, retries and timeout. No page or host filesystem.
	acquire(path: string, retries: number, timeoutSeconds: number, deadtimeSeconds: number, signal?: AbortSignal): Promise<() => void | Promise<void>>;
	break(path: string): Promise<void>;
}
export interface IceAuthServices {
	fs: Pick<FileSystem, 'readFile' | 'stat' | 'writeFile' | 'writeFileAtomic'>;
	locks: IceAuthLock;
	// CLI finalization preserves -n on replacement failure, unlike the
	// manager's private authority atomic-write API.
	replaceAuthority?(path:string,bytes:Uint8Array):Promise<void>;
}
export class AuthorityWriteError extends Error{
	readonly stage:'open'|'write'|'replace';
	constructor(stage:'open'|'write'|'replace',cause:unknown){super(String(cause),{cause});this.stage=stage;}
}
const table = [
	['add',2,'add       add an entry\n          add protoname protodata netid authname authdata'],
	['exit',3,'exit      save changes and exit program'],
	['extract',3,'extract   extract entries into file\n          extract filename <protoname=$> <protodata=$> <netid=$> <authname=$>'],
	['help',1,'help      print help\n          help <topic>'],
	['info',1,'info      print information about entries'],
	['list',1,'list      list entries\n          list <protoname=$> <protodata=$> <netid=$> <authname=$>'],
	['merge',1,'merge     merge entries from files\n          merge filename1 <filename2> <filename3> ...'],
	['quit',1,'quit      abort changes and exit program'],
	['remove',1,'remove    remove entries\n          remove <protoname=$> <protodata=$> <netid=$> <authname=$>'],
	['source',1,'source    read commands from file\n          source filename'],
	['?',1,'?         list available commands'],
] as const;
const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2,'0')).join('');
const rawAuth = (name: string) => name === 'SUN-DES-1' || name === 'KERBEROS-V5-1';
const quoted = (s: string) => s.length > 1 && s.startsWith('"') && s.endsWith('"');
function cvthexkey(s: string): Uint8Array {
	s = s.replace(/[ \t\r\n\f\v]/g, '');
	if (!s.length || s.length % 2 || !/^[a-fA-F0-9]+$/.test(s)) throw Error('Invalid hex');
	return Uint8Array.from(s.match(/../g)!, b => parseInt(b, 16));
}
function printHelp(topic?: string): string {
	return '\n' + table.filter(([name]) => topic === undefined || name.startsWith(topic)).map(([, , help]) => help + '\n\n').join('');
}
// A guest pipe may remain open when the application catches a signal.
// Do not wait for EOF before auth_finalize releases the authority lock.
async function nextInput(iterator: AsyncIterator<Uint8Array>, signal?: AbortSignal): Promise<IteratorResult<Uint8Array>> {
	if (!signal) return iterator.next();
	if (signal.aborted) return {done:true,value:undefined};
	let stop!: () => void;
	const interrupted = new Promise<IteratorResult<Uint8Array>>(resolve => {
		stop = () => resolve({done:true,value:undefined});
		signal.addEventListener('abort',stop,{once:true});
	});
	try { return await Promise.race([iterator.next(),interrupted]); }
	finally { signal.removeEventListener('abort',stop); }
}
async function closeInput(iterator: AsyncIterator<Uint8Array>, signal?: AbortSignal): Promise<void> {
	const closed = iterator.return?.();
	if (signal?.aborted) {
		// An async generator cannot return until its outstanding next settles.
		// The guest kernel owns and closes the actual stdin stream at exit.
		void closed?.catch(()=>{});
	} else await closed;
}
export async function runIceAuth(io: CommandIO, services: IceAuthServices): Promise<number> {
	const { fs, locks } = services;
	const program = io.argv[0] || 'iceauth';
	const out = (s: string) => io.stdout(encode(s));
	const err = (s: string) => io.stderr(encode(s));
	const usage = (status: number) => {
		err('usage:  ' + program + ' [-options ...] [command arg ...]\n\nwhere options include:\n' +
			'    -f authfilename                name of authority file to use\n' +
			'    -v                             turn on extra messages\n' +
			'    -q                             turn off extra messages\n' +
			'    -i                             ignore locks on authority file\n' +
			'    -b                             break locks on authority file\n' +
			'    -u, --help                     print usage and exit\n' +
			'    -V, --version                  print version and exit\n\nand commands have the following syntax:\n' +
			printHelp() + '\nA dash may be used with the "merge" and "source" to read from the\nstandard input.  Commands beginning with "n" use numeric format.\n\n');
		return status;
	};
	let filename: string | undefined, verbose: boolean | undefined, ignoreLocks = false, breakLocks = false;
	let command: readonly string[] = ['source','-'], input = '(stdin)';
	for (let i=1; i<io.argv.length; i++) {
		const arg = io.argv[i];
		if (!arg.startsWith('-')) { command = io.argv.slice(i); input = '(argv)'; verbose ??= false; break; }
		for (let j=1; j<arg.length; j++) {
			switch(arg[j]) {
				case 'f': if (++i >= io.argv.length) { err(program + ': -f requires an argument\n'); return usage(1); } filename = io.argv[i]; break;
				case 'V': out('iceauth 1.0.11\n'); return 0;
				case 'v': verbose = true; break;
				case 'q': verbose = false; break;
				case 'b': breakLocks = true; break;
				case 'i': ignoreLocks = true; break;
				case 'u': return usage(0);
				case '-':
					if (arg.slice(j) === '-help') return usage(0);
					if (arg.slice(j) === '-version') { out('iceauth 1.0.11\n'); return 0; }
					// fall through
				default: err(program + ": unrecognized option '-" + arg.slice(j) + "'\n"); return usage(1);
			}
		}
	}
	verbose ??= io.isatty(1);
	filename ??= iceAuthFileName(io.env);
	if (filename === undefined) { err(program + ':  unable to generate an authority file name\n'); return 1; }
	const path = guestPath(io.cwd, filename);
	let unlock: (() => void | Promise<void>) | undefined;
	if (breakLocks && verbose) out('Attempting to break locks on authority file ' + filename + '\n');
	try {
		if (ignoreLocks) { if (breakLocks) await locks.break(path); }
		else unlock = await locks.acquire(path, 10, 2, breakLocks ? 0 : 600, io.signal);
	} catch (error) {
		if (io.caughtSignal?.() !== undefined) return 0;
		err(program + ':  ' + (String(error).includes('timeout') ? 'timeout' : 'error') + ' in locking authority file ' + filename + '\n');
		return 1;
	}
	let entries: IceAuthFileEntry[] = [], existed = false, allowed = true, modified = false, done = false, dying = false, usedStdin = false;
	try {
		let info;
		try { info = await fs.stat(path); } catch { /* missing */ }
		existed = info !== undefined;
		if (info?.readonly) { allowed = false; err(program + ':  ' + filename + ' not writable, changes will be ignored\n'); }
		try { entries = readAuthEntries(await fs.readFile(path)); existed = true; }
		catch { if (existed) return 1; err(program + ':  creating new authority file ' + filename + '\n'); }
		if (verbose) out((ignoreLocks ? 'Ignoring locks on' : 'Using') + ' authority file ' + filename + '\n');

		const merge = (incoming: IceAuthFileEntry[]) => {
			let nnew = 0, nrepl = 0, ndup = 0;
			if (!entries.length) { entries.push(...incoming); nnew = incoming.length; }
			else for (const b of incoming) {
				const index = entries.findIndex(a => a.protocolName === b.protocolName && a.networkId === b.networkId && a.authName === b.authName);
				if (index < 0) { entries.push(b); nnew++; }
				else if (binaryEqual(entries[index].authData,b.authData)) { ndup++; }
				else { entries[index] = b; nrepl++; }
			}
			if (nnew + nrepl > 0) modified = true;
			return { nnew, nrepl, ndup };
		};
		const matching = (args: readonly string[]) => {
			const fields = new Map<string,string>();
			for (const arg of args) {
				const eq = arg.indexOf('=');
				if (eq > 0 && ['protoname','protodata','netid','authname'].includes(arg.slice(0,eq))) fields.set(arg.slice(0,eq),arg.slice(eq+1));
			}
			return entries.filter(e => fields.size && [...fields].every(([k,v]) => {
				if (k === 'protoname') return e.protocolName === v;
				if (k === 'netid') return e.networkId === v;
				if (k === 'authname') return e.authName === v;
				const bytes = encode(v);
				return e.protocolData.every((byte,i) => bytes[i] === byte);
			}));
		};
		const processCommand = async (source: string, line: number, args: readonly string[]): Promise<number> => {
			if (!args.length || io.signal?.aborted) return 1;
			const cmd = args[0];
			const prefix = () => program + ': ' + source + ':' + line + ':  ';
			const bad = () => { err(prefix() + 'bad "' + cmd + '" command line\n'); return 1; };
			const openStream = async (name: string): Promise<AsyncIterable<Uint8Array> | undefined> => {
				if (name === '-') {
					if (usedStdin) { err(prefix() + cmd + ':  stdin already in use\n'); return; }
					usedStdin = true;
					if (io.stdinChunks) return io.stdinChunks();
					return (async function* () { yield await io.stdin(); })();
				}
				try {
					const bytes = await fs.readFile(guestPath(io.cwd,name));
					return (async function* () { yield bytes; })();
				} catch { err(prefix() + cmd + ':  unable to open file ' + name + '\n'); }
			};
			const open = async (name: string) => {
				const chunks = await openStream(name);
				if (!chunks) return;
				const parts: Uint8Array[] = [];
				let length = 0;
				const iterator = chunks[Symbol.asyncIterator]();
				try {
					while (!io.signal?.aborted) {
						const next = await nextInput(iterator,io.signal);
						if (next.done) break;
						parts.push(next.value); length += next.value.length;
					}
				} finally { await closeInput(iterator,io.signal); }
				if (io.signal?.aborted) return;
				const bytes = new Uint8Array(length);
				let pos = 0;
				for (const part of parts) { bytes.set(part,pos); pos += part.length; }
				return bytes;
			};
			const full = table.find(([name,min]) => cmd.length >= min && name.startsWith(cmd))?.[0];
			switch (full) {
				case 'help': {
					const help = printHelp(args[1]);
					out(help);
					if (help === '\n') err(prefix() + 'no help for nonexistent command "' + args[1] + '"\n');
					return 0;
				}
				case '?': {
					let s = 'Commands:\n', col = 72;
					for (const [name] of table) {
						if (col + name.length > 72) { if (col !== 72 || s !== 'Commands:\n') s += '\n'; s += '        '; col = 8; }
						s += name.padEnd(10); col += 10;
					}
					out(s + '\n'); return 0;
				}
				case 'info':
					if (args.length !== 1) return bad();
					out('Authority file:       ' + filename + '\nFile new:             ' + (existed?'no':'yes') +
						'\nFile locked:          ' + (ignoreLocks?'no':'yes') + '\nNumber of entries:    ' + entries.length +
						'\nChanges honored:      ' + (allowed?'yes':'no') + '\nChanges made:         ' + (modified?'yes':'no') +
						'\nCurrent input:        ' + source + ':' + line + '\n');
					return 0;
				case 'list':
					for (const e of args.length === 1 ? entries : matching(args.slice(1))) {
						out(e.protocolName + ' ' + (hex(e.protocolData) || '""') + ' ' + e.networkId + ' ' + e.authName + ' ');
						if (!e.authData.length) out('""');
						else if (rawAuth(e.authName)) io.stdout(e.authData);
						else out(hex(e.authData));
						out('\n');
						await io.flush?.();
					}
					return 0;
				case 'add': {
					if (args.length !== 6) return bad();
					const [,protocolName,pd,networkId,authName,ad] = args;
					let protocolData, authData;
					try { protocolData = quoted(pd) ? encode(pd.slice(1,-1)) : pd ? cvthexkey(pd) : new Uint8Array(); }
					catch { err(prefix() + 'protodata_hex contains odd number of or non-hex characters\n'); return 1; }
					try { authData = quoted(ad) ? encode(ad.slice(1,-1)) : rawAuth(protocolName) ? encode(ad) : cvthexkey(ad); }
					catch { err(prefix() + 'authdata_hex contains odd number of or non-hex characters\n'); return 1; }
					const { ndup } = merge([{protocolName,protocolData,networkId,authName,authData}]);
					if (ndup) err(prefix() + 'no records added - all duplicate\n');
					return 0;
				}
				case 'remove': {
					if (args.length < 2) return bad();
					const selected = new Set(matching(args.slice(1)));
					entries = entries.filter(e => !selected.has(e));
					if (selected.size) modified = true;
					if (verbose) out(selected.size + ' entries removed\n');
					return 0;
				}
				case 'extract': {
					if (args.length < 3) return bad();
					const selected = matching(args.slice(2)), name = args[1];
					if (!selected.length) { err('No matches found, authority file "' + name + '" not written\n'); return 0; }
					try {
						const bytes = writeAuthEntries(selected);
						if (name === '-') io.stdout(bytes);
						else await fs.writeFile(guestPath(io.cwd,name),bytes);
					} catch {
						err(prefix() + cmd + ':  unable to open file ' + name + '\n' + prefix() + 'unable to open extraction file "' + name + '"\n');
						return 1;
					}
					if (verbose) out(selected.length + ' entries written to "' + (name === '-'?'(stdout)':name) + '"\n');
					return 0;
				}
				case 'merge': {
					if (args.length < 2) return bad();
					const incoming: IceAuthFileEntry[] = [];
					let lastHead=-1;
					for (const name of args.slice(1)) {
						const bytes = await open(name);
						if (!bytes) continue;
						const parsed = readAuthEntries(bytes);
						if (!parsed.length) err(prefix() + 'unable to read any entries from file "' + (name==='-'?'(stdin)':name) + '"\n');
						else {
							// Upstream do_merge passes the head, not the tail, to add_to_list.
							if(lastHead>=0)incoming.splice(lastHead+1);
							lastHead=incoming.length;
							incoming.push(...parsed);
						}
					}
					if (incoming.length) {
						const {nnew,nrepl} = merge(incoming);
						if (verbose) out((nnew+nrepl) + ' entries read in:  ' + nnew + ' new, ' + nrepl + ' replacement' + (nrepl===1?'':'s') + '\n');
					}
					return 0; // upstream deliberately returns 0 despite open/read errors
				}
				case 'source': {
					if (args.length !== 2 || !args[1]) return bad();
					const name = args[1], src = name==='-'?'(stdin)':name;
					const stream = await openStream(name);
					if (!stream) return 1;
					const iterator = stream[Symbol.asyncIterator]();
					let errors = 0, lineno = 0, at = 0, ended = false;
					let chunk: Uint8Array = new Uint8Array();
					try {
						while (!done && !io.signal?.aborted) {
							if (verbose && name==='-' && io.isatty(0)) out('iceauth> ');
							await io.flush?.();
							const buffer = new Uint8Array(1023); // musl/Emscripten BUFSIZ - 1
							let length = 0;
							while (length < buffer.length) {
								if (at === chunk.length) {
									if (ended) break;
									const next = await nextInput(iterator,io.signal);
									if (next.done) { ended = true; break; }
									chunk = next.value;
									at = 0;
									continue;
								}
								const byte = chunk[at++];
								buffer[length++] = byte;
								if (byte === 10) break;
							}
							if (io.signal?.aborted || !length) break;
							lineno++;
							const bytes = buffer.subarray(0,length);
							const nul = bytes.indexOf(0);
							const line = decode(nul < 0 ? bytes : bytes.subarray(0,nul));
							if (!line.length || line[0] === '#') continue;
							if (!line.endsWith('\n')) { err(program + ': ' + src + ':' + lineno + ':  line too long\n'); errors++; break; }
							const words = line.slice(0,-1).trim().split(/[ \t\r\f\v]+/).filter(Boolean);
							errors += await processCommand(src,lineno,words);
						}
					} finally { await closeInput(iterator,io.signal); }
					return errors;
				}
				case 'exit': done = true; return 0;
				case 'quit': done = dying = true; return 0;
				default: err(prefix() + 'unknown command "' + cmd + '"\n'); return 1;
			}
		};
		const status = await processCommand(input,1,command);
		dying ||= Boolean(io.signal?.aborted);
		if (modified) {
			if (dying) {
				if (verbose) {
					if (io.caughtSignal?.() !== undefined) err('\r\n');
					err('\nAborting changes to authority file ' + filename + '\n');
				}
			}
			else if (!allowed) err(program + ':  ' + filename + ' not writable, changes ignored\n');
			else {
				if (verbose) out((ignoreLocks?'Ignoring locks and writing':'Writing') + ' authority file ' + filename + '\n');
				if(encode(filename).length+3>1024)err(program+':  unable to write authority file filename too long\n');
				else try {
					const bytes=writeAuthEntries(entries);
					if(services.replaceAuthority)await services.replaceAuthority(path,bytes);
					else await fs.writeFileAtomic(path,bytes);
				}catch(error){
					const stage=error instanceof AuthorityWriteError?error.stage:'write';
					if(stage==='replace')err(program+':  unable to link authority file '+filename+', use '+filename+'-n\n');
					else {
						if(stage==='open')err(program+':  unable to open tmp file "'+filename+'-n"\n');
						err(program+':  unable to write authority file '+filename+'-n\n');
					}
				}
			}
		}
		return io.caughtSignal?.() !== undefined || (dying && !io.signal?.aborted) ? 0 : status || io.signal?.aborted ? 1 : 0;
	} finally { await unlock?.(); }
}
