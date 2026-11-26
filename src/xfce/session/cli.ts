// Per-invocation process I/O. This adapter is intentionally independent of
// NativePortHandle.launch(), which has no stdout, stdin or exit status.
export interface CommandIO {
	argv: readonly string[];
	env: Readonly<Record<string, string>>;
	cwd: string;
	stdin(): Promise<Uint8Array>;
	// A real terminal/pipe supplies chunks; the bulk reader is used when
	// the command is invoked with already-closed stdin.
	stdinChunks?(): AsyncIterable<Uint8Array>;
	stdout(bytes: Uint8Array): void;
	flush?(): Promise<void>;
	stderr(bytes: Uint8Array): void;
	isatty(fd: 0 | 1 | 2): boolean;
	signal?: AbortSignal;
	// Signal caught by an application handler, distinct from kernel cancellation.
	caughtSignal?(): number | undefined;
}
export const encode = (s: string): Uint8Array => new TextEncoder().encode(s);
export const decode = (b: Uint8Array): string => new TextDecoder().decode(b);
export function guestPath(cwd: string, path: string): string {
	const result: string[] = [];
	for (const part of (path.startsWith('/') ? path : cwd + '/' + path).split('/')) {
		if (part === '..') result.pop();
		else if (part && part !== '.') result.push(part);
	}
	return '/' + result.join('/');
}
