// Registers fast native JS nano, vi, vim, view, and nvim commands in vibeOS userland.

import type { CommandContext, RegisterCommand } from '../registry';
import { guestPath } from '../input';
import type { EditorIO, FileStatInfo } from './screen';
import { runNano } from './nano';
import { runVi, type ViVariant } from './vi';
import { runNvim } from './nvim';

const textEncoder = new TextEncoder();

function createEditorIO(ctx: CommandContext): EditorIO {
	let directPtyRead = true;
	let directPtyWrite = true;

	const isatty = async (): Promise<boolean> => {
		try {
			return (await ctx.kernelCall('tty.isatty', { fd: 0 })) === true;
		} catch {
			return false;
		}
	};

	const setRawMode = async (raw: boolean): Promise<void> => {
		try {
			await ctx.kernelCall('tty.setRawMode', { raw });
		} catch {
			// Ignore when not attached to a raw-capable TTY
		}
	};

	const getWinSize = async (): Promise<{ cols: number; rows: number }> => {
		try {
			const res = await ctx.kernelCall('tty.getWinSize', { fd: 0 });
			if (Array.isArray(res) && res.length >= 2) {
				const cols = Number(res[0]);
				const rows = Number(res[1]);
				if (cols > 0 && rows > 0) return { cols, rows };
			}
		} catch {
			// Fallback to env or 80x24
		}
		const envCols = parseInt(ctx.env.COLUMNS ?? '', 10);
		const envRows = parseInt(ctx.env.LINES ?? '', 10);
		return {
			cols: Number.isFinite(envCols) && envCols > 0 ? envCols : 80,
			rows: Number.isFinite(envRows) && envRows > 0 ? envRows : 24,
		};
	};

	const read = async (): Promise<Uint8Array | null> => {
		if (directPtyRead) {
			try {
				const res = await ctx.kernelCall('vibe.pty.read', { wait: true, max: 4096 });
				if (res === null) return null;
				if (res instanceof Uint8Array) return res;
				if (Array.isArray(res)) return Uint8Array.from(res as number[]);
				return new Uint8Array(0);
			} catch (e) {
				const code = (e as { code?: string }).code;
				if (code === 'ENOSYS' || code === 'ENOTTY') {
					directPtyRead = false;
				} else if (ctx.signal.aborted) {
					return null;
				} else {
					directPtyRead = false;
				}
			}
		}
		try {
			const chunk = await ctx.read(4096);
			return chunk.length === 0 ? null : chunk;
		} catch {
			return null;
		}
	};

	const write = async (data: string | Uint8Array): Promise<void> => {
		const bytes = typeof data === 'string' ? textEncoder.encode(data) : data;
		if (bytes.length === 0) return;
		if (directPtyWrite) {
			try {
				let offset = 0;
				while (offset < bytes.length) {
					const chunk = offset === 0 ? bytes : bytes.subarray(offset);
					const written = await ctx.kernelCall('vibe.pty.write', { fd: 1, data: chunk });
					const n = typeof written === 'number' && written > 0 ? written : chunk.length;
					offset += n;
				}
				return;
			} catch {
				directPtyWrite = false;
			}
		}
		await ctx.write(bytes);
	};

	const error = async (data: string | Uint8Array): Promise<void> => {
		await ctx.error(data);
	};

	const resolvePath = (p: string): string => guestPath(ctx, p);

	const stat = async (p: string): Promise<FileStatInfo | null> => {
		try {
			const s = await ctx.fs.stat(p, ctx.caller);
			return {
				isFile: Boolean(s.isFile),
				isDirectory: Boolean(s.isDirectory),
				size: Number(s.size ?? 0),
			};
		} catch (e) {
			const code = (e as { code?: string }).code;
			if (code === 'ENOENT' || code === 'ENOTDIR') return null;
			throw e;
		}
	};

	const readFile = async (p: string): Promise<Uint8Array> => {
		const res = await ctx.fs.readFileBytes(p, ctx.caller);
		if (res instanceof Uint8Array) return res;
		if (Array.isArray(res)) return Uint8Array.from(res as number[]);
		if (ArrayBuffer.isView(res)) {
			const view = res as ArrayBufferView;
			return new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
		}
		return new Uint8Array(0);
	};

	const textDecoder = new TextDecoder('utf-8', { fatal: false });

	const exec = async (cmd: string): Promise<{ output: string; status: number }> => {
		const shells = ['/bin/sh', '/usr/bin/sh', '/bin/dsh', '/usr/bin/dsh'];
		let shellPath: string | null = null;
		for (const candidate of shells) {
			if (ctx.manager.hasBinary(candidate)) {
				shellPath = candidate;
				break;
			}
		}
		if (!shellPath) return { output: 'sh: shell not found\n', status: 127 };
		const child = await ctx.manager.spawn(shellPath, ['-c', cmd], { cwd: ctx.cwd, env: ctx.env });
		const chunks: Uint8Array[] = [];
		const drain = async (stream: ReadableStream<Uint8Array>) => {
			const reader = stream.getReader();
			for (;;) {
				const { done, value } = await reader.read();
				if (done) return;
				chunks.push(value);
			}
		};
		await child.stdin.close();
		const [status] = await Promise.all([child.exit, drain(child.stdout), drain(child.stderr)]);
		const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
		const joined = new Uint8Array(totalLen);
		let offset = 0;
		for (const c of chunks) {
			joined.set(c, offset);
			offset += c.length;
		}
		return { output: textDecoder.decode(joined), status };
	};

	return {
		cwd: ctx.cwd,
		env: ctx.env,
		signal: ctx.signal,
		isatty,
		setRawMode,
		getWinSize,
		onResize(callback: () => void): () => void {
			return ctx.onSignal(sig => {
				if (sig === 'SIGWINCH') callback();
			});
		},
		read,
		write,
		error,
		readFile,
		writeFile: (p: string, data: Uint8Array) => ctx.fs.writeFileBytes(p, data, ctx.caller),
		stat,
		resolvePath,
		exec,
	};
}

const EDITOR_SIGNALS = ['SIGWINCH', 'SIGINT', 'SIGTERM', 'SIGHUP'];

function makeViRunner(variant: ViVariant) {
	return {
		async run(ctx: CommandContext): Promise<number> {
			const res = await runVi(ctx.argv, createEditorIO(ctx), variant);
			return res.status;
		},
	};
}

export function registerCommands(register: RegisterCommand): void {
	register(
		'nano',
		{
			async run(ctx: CommandContext): Promise<number> {
				const res = await runNano(ctx.argv, createEditorIO(ctx));
				return res.status;
			},
		},
		{
			upstream: 'GNU nano 8.2 (vibeOS native JS)',
			description: 'Nano text editor',
			signals: EDITOR_SIGNALS,
		},
	);

	register('vi', makeViRunner('vi'), {
		upstream: 'POSIX vi (vibeOS native JS)',
		description: 'Visual screen editor',
		signals: EDITOR_SIGNALS,
	});

	register('vim', makeViRunner('vim'), {
		upstream: 'Vim 9.1 (vibeOS native JS)',
		description: 'Vi IMproved text editor',
		signals: EDITOR_SIGNALS,
	});

	register('view', makeViRunner('view'), {
		upstream: 'Vim 9.1 view (vibeOS native JS)',
		description: 'Vi IMproved read-only viewer',
		signals: EDITOR_SIGNALS,
	});

	register(
		'nvim',
		{
			async run(ctx: CommandContext): Promise<number> {
				const res = await runNvim(ctx.argv, createEditorIO(ctx));
				return res.status;
			},
		},
		{
			upstream: 'Neovim 0.10.4 (vibeOS native JS)',
			description: 'Neovim modal text editor',
			signals: EDITOR_SIGNALS,
		},
	);
}
