export type ToolchainBackendKind =
	| 'wasi'
	| 'vibebox'
	| 'wisp-worker'
	| 'x86hle'
	| 'native';

export interface ToolchainInvocation {
	tool: string;
	resolvedPath?: string;
	args: string[];
	cwd: string;
	env?: Record<string, string>;
	stdin?: string | Uint8Array;
	files?: Record<string, Uint8Array | string>;
	timeoutMs?: number;
}

export interface ToolchainExecResult {
	exitCode: number;
	stdout: string;
	stderr: string;
	tool: string;
	resolvedPath: string;
	backend: ToolchainBackendKind;
	durationMs: number;
	outputs?: Record<string, Uint8Array>;
}

export interface ToolchainBackend {
	readonly kind: ToolchainBackendKind;
	readonly name: string;
	resolveBinary(
		tool: string,
		searchPaths?: readonly string[]
	): Promise<string | null> | string | null;
	execute(
		invocation: ToolchainInvocation & { resolvedPath: string }
	): Promise<ToolchainExecResult>;
}

export interface ToolchainProbeEntry {
	found: boolean;
	resolvedPath: string | null;
	searchedPaths: string[];
}

export const DEFAULT_TOOLCHAIN_SEARCH_PATHS: readonly string[] = [
	'/vibedos-wasm/toolchain',
	'/opt/wasi-sdk/bin',
	'/usr/local/bin',
	'/usr/bin',
	'/bin',
];

export const TOOL_BINARY_CANDIDATES: Readonly<Record<string, readonly string[]>> = {
	clang: ['clang.wasm', 'clang', 'clang-19', 'clang-18'],
	'clang++': ['clang++.wasm', 'clang++', 'clang++-19', 'clang++-18'],
	lld: ['lld.wasm', 'lld', 'wasm-ld.wasm', 'wasm-ld', 'ld.lld-19', 'ld.lld-18'],
	'wasm-ld': ['wasm-ld.wasm', 'wasm-ld', 'lld.wasm', 'lld'],
	gcc: ['gcc.wasm', 'gcc', 'gcc-14', 'cc'],
	'g++': ['g++.wasm', 'g++', 'g++-14', 'c++'],
	cc: ['cc', 'clang.wasm', 'clang', 'clang-19', 'gcc'],
	ar: ['llvm-ar.wasm', 'llvm-ar-19', 'llvm-ar-18', 'ar'],
	ranlib: ['llvm-ranlib-19', 'llvm-ranlib-18', 'ranlib'],
	make: ['make.wasm', 'make', 'gmake'],
	cmake: ['cmake.wasm', 'cmake'],
	ninja: ['ninja.wasm', 'ninja'],
};

export class ToolchainBinaryError extends Error {
	readonly code = 'TOOLCHAIN_BINARY_MISSING' as const;
	readonly tool: string;
	readonly backend: ToolchainBackendKind;
	readonly searchedPaths: string[];
	readonly hint: string;

	constructor(params: {
		tool: string;
		backend: ToolchainBackendKind;
		searchedPaths: string[];
		hint?: string;
	}) {
		const pathList =
			params.searchedPaths.length > 0
				? params.searchedPaths.join(', ')
				: '(none)';
		const hint =
			params.hint ??
			`Stage a real ${params.tool} binary on the "${params.backend}" backend or configure toolOverrides["${params.tool}"].`;
		super(
			`Missing toolchain binary "${params.tool}" on backend "${params.backend}". Searched: ${pathList}. ${hint}`
		);
		this.name = 'ToolchainBinaryError';
		this.tool = params.tool;
		this.backend = params.backend;
		this.searchedPaths = [...params.searchedPaths];
		this.hint = hint;
	}

	toJSON() {
		return {
			code: this.code,
			tool: this.tool,
			backend: this.backend,
			searchedPaths: this.searchedPaths,
			hint: this.hint,
			message: this.message,
		};
	}
}

export class ToolchainExecError extends Error {
	readonly code = 'TOOLCHAIN_EXEC_FAILED' as const;
	readonly tool: string;
	readonly resolvedPath: string;
	readonly backend: ToolchainBackendKind;
	readonly exitCode: number;
	readonly stdout: string;
	readonly stderr: string;

	constructor(result: ToolchainExecResult) {
		const detail = (result.stderr || result.stdout).trim();
		super(
			`Toolchain command "${result.tool}" (${result.resolvedPath}) failed with exit code ${result.exitCode} on backend "${result.backend}"${detail ? `: ${detail}` : ''}`
		);
		this.name = 'ToolchainExecError';
		this.tool = result.tool;
		this.resolvedPath = result.resolvedPath;
		this.backend = result.backend;
		this.exitCode = result.exitCode;
		this.stdout = result.stdout;
		this.stderr = result.stderr;
	}
}

export interface ToolchainDriverOptions {
	backend: ToolchainBackend;
	searchPaths?: readonly string[];
	defaultCwd?: string;
	defaultEnv?: Record<string, string>;
	toolOverrides?: Record<string, string>;
}

export interface ToolchainRunOptions {
	cwd?: string;
	env?: Record<string, string>;
	stdin?: string | Uint8Array;
	files?: Record<string, Uint8Array | string>;
	timeoutMs?: number;
	allowNonZero?: boolean;
}

export interface CompileOptions extends ToolchainRunOptions {
	compiler?: string;
	sources: string[];
	output: string;
	includeDirs?: string[];
	defines?: Record<string, string | true>;
	flags?: string[];
	cOnly?: boolean;
	target?: string;
	std?: string;
	optimize?: string;
	wall?: boolean;
}

export interface LinkOptions extends ToolchainRunOptions {
	linker?: string;
	objects: string[];
	output: string;
	libraryDirs?: string[];
	libraries?: string[];
	flags?: string[];
}

export interface ArchiveOptions extends ToolchainRunOptions {
	archiver?: string;
	output: string;
	objects: string[];
	flags?: string[];
}

function joinCandidatePaths(
	candidates: readonly string[],
	searchPaths: readonly string[]
): string[] {
	const out: string[] = [];
	for (const candidate of candidates) {
		if (candidate.includes('/')) {
			out.push(candidate);
			continue;
		}
		if (searchPaths.length === 0) {
			out.push(candidate);
			continue;
		}
		for (const dir of searchPaths) {
			const cleanDir = dir.endsWith('/') ? dir.slice(0, -1) : dir;
			out.push(`${cleanDir}/${candidate}`);
		}
	}
	return out;
}

export class ToolchainDriver {
	readonly backend: ToolchainBackend;
	readonly searchPaths: string[];
	readonly defaultCwd: string;
	readonly defaultEnv: Record<string, string>;
	readonly toolOverrides: Record<string, string>;

	constructor(options: ToolchainDriverOptions) {
		this.backend = options.backend;
		this.searchPaths = [
			...(options.searchPaths ?? DEFAULT_TOOLCHAIN_SEARCH_PATHS),
		];
		this.defaultCwd = options.defaultCwd ?? '/';
		this.defaultEnv = { ...(options.defaultEnv ?? {}) };
		this.toolOverrides = { ...(options.toolOverrides ?? {}) };
	}

	async resolveTool(tool: string): Promise<{
		tool: string;
		resolvedPath: string;
		searchedPaths: string[];
	}> {
		const override = this.toolOverrides[tool];
		const candidates = override
			? [override]
			: tool.includes('/')
				? [tool]
				: [...(TOOL_BINARY_CANDIDATES[tool] ?? [tool])];

		const searchedPaths = joinCandidatePaths(candidates, this.searchPaths);

		for (const candidate of candidates) {
			const resolved = await this.backend.resolveBinary(
				candidate,
				this.searchPaths
			);
			if (resolved) {
				return { tool, resolvedPath: resolved, searchedPaths };
			}
		}

		throw new ToolchainBinaryError({
			tool,
			backend: this.backend.kind,
			searchedPaths,
		});
	}

	async probe(
		tools: readonly string[] = Object.keys(TOOL_BINARY_CANDIDATES)
	): Promise<Record<string, ToolchainProbeEntry>> {
		const report: Record<string, ToolchainProbeEntry> = {};
		for (const tool of tools) {
			try {
				const found = await this.resolveTool(tool);
				report[tool] = {
					found: true,
					resolvedPath: found.resolvedPath,
					searchedPaths: found.searchedPaths,
				};
			} catch (err) {
				if (err instanceof ToolchainBinaryError) {
					report[tool] = {
						found: false,
						resolvedPath: null,
						searchedPaths: err.searchedPaths,
					};
				} else {
					throw err;
				}
			}
		}
		return report;
	}

	async run(
		tool: string,
		args: string[],
		options: ToolchainRunOptions = {}
	): Promise<ToolchainExecResult> {
		const { resolvedPath } = await this.resolveTool(tool);
		const env = { ...this.defaultEnv, ...(options.env ?? {}) };
		const cwd = options.cwd ?? this.defaultCwd;
		const start = Date.now();
		const result = await this.backend.execute({
			tool,
			resolvedPath,
			args: [...args],
			cwd,
			env,
			stdin: options.stdin,
			files: options.files,
			timeoutMs: options.timeoutMs,
		});
		const normalized: ToolchainExecResult = {
			...result,
			tool,
			resolvedPath: result.resolvedPath || resolvedPath,
			backend: result.backend || this.backend.kind,
			durationMs:
				typeof result.durationMs === 'number'
					? result.durationMs
					: Date.now() - start,
		};
		if (!options.allowNonZero && normalized.exitCode !== 0) {
			throw new ToolchainExecError(normalized);
		}
		return normalized;
	}

	async compile(options: CompileOptions): Promise<ToolchainExecResult> {
		const compiler = options.compiler ?? 'clang';
		const args: string[] = [];
		if (options.target) args.push(`--target=${options.target}`);
		if (options.std) args.push(`-std=${options.std}`);
		if (options.optimize) args.push(`-O${options.optimize}`);
		if (options.wall) args.push('-Wall');
		for (const dir of options.includeDirs ?? []) {
			args.push('-I', dir);
		}
		for (const [key, value] of Object.entries(options.defines ?? {})) {
			args.push(value === true ? `-D${key}` : `-D${key}=${value}`);
		}
		if (options.flags) args.push(...options.flags);
		if (options.cOnly) args.push('-c');
		args.push(...options.sources);
		args.push('-o', options.output);
		return this.run(compiler, args, options);
	}

	async link(options: LinkOptions): Promise<ToolchainExecResult> {
		const linker = options.linker ?? 'lld';
		const args: string[] = [];
		if (options.flags) args.push(...options.flags);
		for (const dir of options.libraryDirs ?? []) {
			args.push('-L', dir);
		}
		args.push(...options.objects);
		for (const lib of options.libraries ?? []) {
			args.push(`-l${lib}`);
		}
		args.push('-o', options.output);
		return this.run(linker, args, options);
	}

	async archive(options: ArchiveOptions): Promise<ToolchainExecResult> {
		const archiver = options.archiver ?? 'ar';
		const flags = options.flags ?? ['rcs'];
		return this.run(archiver, [...flags, options.output, ...options.objects], options);
	}
}

export interface WasiBackendAdapter {
	name?: string;
	hasBinary(path: string): Promise<boolean> | boolean;
	runWasi(
		invocation: ToolchainInvocation & { resolvedPath: string }
	): Promise<{
		exitCode: number;
		stdout: string;
		stderr: string;
		outputs?: Record<string, Uint8Array>;
	}>;
}

export function createWasiToolchainBackend(
	adapter: WasiBackendAdapter
): ToolchainBackend {
	return {
		kind: 'wasi',
		name: adapter.name ?? 'wasi-browser',
		async resolveBinary(tool, searchPaths = DEFAULT_TOOLCHAIN_SEARCH_PATHS) {
			if (tool.includes('/')) {
				return (await adapter.hasBinary(tool)) ? tool : null;
			}
			for (const dir of searchPaths) {
				const cleanDir = dir.endsWith('/') ? dir.slice(0, -1) : dir;
				const fullPath = `${cleanDir}/${tool}`;
				if (await adapter.hasBinary(fullPath)) return fullPath;
			}
			return null;
		},
		async execute(invocation) {
			const start = Date.now();
			const res = await adapter.runWasi(invocation);
			return {
				exitCode: res.exitCode,
				stdout: res.stdout,
				stderr: res.stderr,
				tool: invocation.tool,
				resolvedPath: invocation.resolvedPath,
				backend: 'wasi',
				durationMs: Date.now() - start,
				outputs: res.outputs,
			};
		},
	};
}

export interface RemoteBackendAdapter {
	kind: 'vibebox' | 'wisp-worker' | 'x86hle';
	name?: string;
	probe(tool: string, searchPaths?: readonly string[]): Promise<string | null> | string | null;
	exec(
		invocation: ToolchainInvocation & { resolvedPath: string }
	): Promise<Omit<ToolchainExecResult, 'backend' | 'durationMs'> & { durationMs?: number }>;
}

export function createRemoteToolchainBackend(
	adapter: RemoteBackendAdapter
): ToolchainBackend {
	return {
		kind: adapter.kind,
		name: adapter.name ?? adapter.kind,
		resolveBinary(tool, searchPaths) {
			return adapter.probe(tool, searchPaths);
		},
		async execute(invocation) {
			const start = Date.now();
			const res = await adapter.exec(invocation);
			return {
				...res,
				backend: adapter.kind,
				durationMs:
					typeof res.durationMs === 'number'
						? res.durationMs
						: Date.now() - start,
			};
		},
	};
}
