// Executable lookup is a guest filesystem operation, never host PATH.
import type { FSBackend } from '@nightnetwork/dusk';
import { normalizePath } from './guestFs';

export const DEFAULT_EXEC_PATH = '/usr/bin:/bin';

type BinaryRegistry = { hasBinary(path: string): boolean };
export interface GuestExec {
	command: string;
	args: string[];
	env: Record<string, string>;
}

const errno = (code: string, message: string): Error => Object.assign(Error(code + ': ' + message), { code });

export const executablePath = async (
	fs: FSBackend, registry: BinaryRegistry, name: string, cwd: string, env: Record<string, string>
): Promise<string | null> => {
	if (!name || name.includes('\0')) return null;
	const absolute = (path: string): string => normalizePath(path.startsWith('/') ? path : cwd + '/' + path);
	const candidates = name.includes('/') ? [absolute(name)] :
		(env.PATH ?? DEFAULT_EXEC_PATH).split(':').map(dir => absolute((dir || '.') + '/' + name));
	let denied = false;
	for (const candidate of candidates) {
		if (registry.hasBinary(candidate)) return candidate;
		try {
			const st = await fs.stat(candidate);
			if (!st.isFile || !('mode' in st) || !(Number(st.mode) & 0o111)) { denied = true; continue; }
			return candidate;
		} catch (error) {
			const code = (error as {code?: string}).code;
			if (code === 'EACCES') denied = true;
			else if (code && code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
		}
	}
	if (denied) throw errno('EACCES', name);
	return null;
};

// Interpreters a shebang may name, keyed by the basename it is written with and
// mapped to the registered guest binary that runs it. node is Dusk's js-exec
// engine, python3/python are Dusk's Pyodide loader (src/dom/pythonStream.ts
// replaces its python.* IPC), and sh is the patched dsh. All four are spawnable
// binaries, so a shebang script runs by spawning the mapped binary with the
// script path as its first operand, the way execve does on Linux.
const SHEBANG_INTERPRETERS: Record<string, string> = {
	node: '/bin/node',
	python3: '/bin/python3',
	python: '/bin/python',
	sh: '/bin/sh',
};

const basename = (token: string): string => (token.includes('/') ? token.slice(token.lastIndexOf('/') + 1) : token);

// Resolve a supported shebang script to the interpreter invocation that runs
// it. Reads the first line, and for `#!INTERP [ARG]` (node, python3, python,
// sh, or `/usr/bin/env PROG`) returns the spawnable interpreter plus the
// optional single shebang argument, the script path, then the caller's args.
// Any other file (an unsupported interpreter, no shebang, a registered binary)
// returns null, so the shell keeps its original dispatch for it.
export const shebangScript = async (
	fs: FSBackend, registry: BinaryRegistry, path: string, args: string[], cwd: string, env: Record<string, string>
): Promise<GuestExec | null> => {
	if (registry.hasBinary(path)) return null;
	const st = await fs.stat(path);
	if (!st.isFile || !('mode' in st) || !(Number(st.mode) & 0o111)) throw errno('EACCES', path);
	const opened = await fs.openHandle(path, 0);
	let header: string;
	try {
		const {bytes,bytesRead} = await fs.readHandle(opened.handle,512,0);
		header = new TextDecoder().decode(bytes.subarray(0,bytesRead)).split('\n',1)[0].trimEnd();
	} finally {
		await fs.closeHandle(opened.handle);
	}
	if (!header.startsWith('#!')) return null;
	// Linux splits the shebang into the interpreter path and at most one
	// argument (the rest of the line, unsplit). env then splits that argument
	// into the program it runs and that program's own leading arguments.
	const rest = header.slice(2).replace(/^[ \t]+/, '');
	if (!rest) return null;
	const space = rest.search(/[ \t]/);
	const interpreter = space < 0 ? rest : rest.slice(0, space);
	const argument = space < 0 ? '' : rest.slice(space + 1).trim();
	if (basename(interpreter) === 'env') {
		if (!argument) return null;
		const tokens = argument.split(/[ \t]+/);
		if (tokens[0] === '-S') tokens.shift();
		const program = tokens.shift();
		if (!program) return null;
		const command = await executablePath(fs, registry, program, cwd, env);
		if (!command) throw errno('ENOENT', program);
		return { command, args: [...tokens, path, ...args], env };
	}
	const command = SHEBANG_INTERPRETERS[basename(interpreter)] ??
		(registry.hasBinary(interpreter) ? interpreter : await executablePath(fs, registry, basename(interpreter), cwd, env));
	if (!command) return null;
	return { command, args: [...(argument ? [argument] : []), path, ...args], env };
};

export const envInvocation = async (
	fs: FSBackend, registry: BinaryRegistry, args: string[], cwd: string, inherited: Record<string, string>
): Promise<GuestExec | { env: Record<string, string> }> => {
	let env = { ...inherited }, i = 0;
	for (; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--') { i++; break; }
		if (arg === '-' || arg === '-i' || arg === '--ignore-environment') { env = {}; continue; }
		if (arg === '-u' || arg === '--unset') {
			if (++i >= args.length) throw errno('EINVAL', 'env: missing variable name');
			delete env[args[i]];continue;
		}
		if (arg.startsWith('--unset=')) { delete env[arg.slice(8)];continue; }
		if (arg.startsWith('-')) throw errno('EINVAL', 'env: unsupported option ' + arg);
		break;
	}
	for (; i < args.length && /^[^=\0]+=/u.test(args[i]); i++) {
		const at = args[i].indexOf('=');
		env[args[i].slice(0, at)] = args[i].slice(at + 1);
	}
	if (i === args.length) return { env };
	const command = await executablePath(fs, registry, args[i], cwd, env);
	if (!command) throw errno('ENOENT', args[i]);
	const tail = args.slice(i + 1);
	return await shebangScript(fs, registry, command, tail, cwd, env) ?? { command, args: tail, env };
};

// Shell adapters implement the unmodified Dusk stock commands in-process. All
// other registered executables and supported scripts retain PATH priority.
export const resolveShellExecutable = async (
	fs: FSBackend, registry: BinaryRegistry & {isShellWrapper(path: string): boolean},
	name: string, cwd: string, env: Record<string, string>
): Promise<{path: string; command: string; args: string[]} | null> => {
	const path = await executablePath(fs, registry, name, cwd, env);
	if (!path) return null;
	const script = await shebangScript(fs, registry, path, [], cwd, env);
	if (script) return {path, command: script.command, args: script.args};
	if (registry.hasBinary(path) && !registry.isShellWrapper(path)) return {path, command: path, args: []};
	return null;
};
