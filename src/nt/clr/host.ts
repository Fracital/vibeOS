// Process host for managed executables: what mscoree.dll!_CorExeMain does once the loader has
// mapped a .NET image. Creates a ClrRuntime with the TypeScript BCL, preloads the private
// assemblies the image references, runs the entry point and turns the outcome into a process
// exit code.

import { collectionTypes } from './bcl/collections';
import { coreTypes } from './bcl/core';
import { textTypes } from './bcl/text';
import { ClrExit } from './interp';
import { Metadata, TABLE, imageFromFile, imageFromMapped } from './metadata';
import type { PeImageView } from './metadata';
import { ClrRuntime } from './runtime';
import type { ClrHostServices } from './runtime';
import { ManagedException } from './values';

// exit status of a process killed by an unhandled managed exception (the SEH code the
// desktop CLR raises, 'CCR' + 0xE0)
export const CLR_UNHANDLED_EXIT = 0xE0434352 | 0;

// names the TypeScript BCL answers for; never looked up on disk
const FRAMEWORK = /^(mscorlib|netstandard|System(\..*)?|Microsoft\..*|WindowsBase|PresentationCore|PresentationFramework|Accessibility)$/i;

export interface ManagedProcessOptions {
	// Windows path of the executable, for AppDomain.BaseDirectory and Assembly.Location
	path: string;
	// arguments after the program name
	args?: string[];
	write: ClrHostServices['write'];
	log?: (msg: string) => void;
	// bytes of a private assembly (for example C:\app\Lib.dll for 'Lib'); null when absent
	readAssembly?: (name: string, baseDirectory: string) => Promise<Uint8Array | null>;
	// extra runtime services (pinvoke, windowing) installed by the Win32 bridge
	services?: Record<string, unknown>;
}

export interface ManagedProcessResult {
	exitCode: number;
	// set when the process ended on an unhandled exception
	unhandled?: string;
}

// Splits a Windows command line the way CommandLineToArgvW does for the common cases
// (whitespace separates, double quotes group).
export function splitCommandLine(raw: string): string[] {
	const out: string[] = [];
	let cur = '';
	let quoted = false;
	let any = false;
	for (const ch of raw) {
		if (ch === '"') {
			quoted = !quoted;
			any = true;
		} else if (!quoted && /\s/.test(ch)) {
			if (any) out.push(cur);
			cur = '';
			any = false;
		} else {
			cur += ch;
			any = true;
		}
	}
	if (any) out.push(cur);
	return out;
}

function assemblyRefNames(view: PeImageView): string[] {
	const md = new Metadata(view);
	const out: string[] = [];
	for (let rid = 1; rid <= md.count(TABLE.AssemblyRef); rid++) out.push(md.str(md.row(TABLE.AssemblyRef, rid).name as number));
	return out;
}

// Reads every non-framework assembly reachable from `root` through AssemblyRef rows, because
// the runtime resolves types synchronously while file access is asynchronous.
async function preloadPrivateAssemblies(
	root: PeImageView,
	baseDirectory: string,
	read: NonNullable<ManagedProcessOptions['readAssembly']>,
): Promise<Map<string, Uint8Array>> {
	const found = new Map<string, Uint8Array>();
	const seen = new Set<string>();
	const queue = assemblyRefNames(root);
	while (queue.length > 0) {
		const name = queue.shift()!;
		const key = name.toLowerCase();
		if (seen.has(key) || FRAMEWORK.test(name)) continue;
		seen.add(key);
		const bytes = await read(name, baseDirectory);
		if (bytes === null) continue;
		found.set(key, bytes);
		try {
			queue.push(...assemblyRefNames(imageFromFile(bytes)));
		} catch {
			// a native DLL with a managed-looking name; the type load reports it later
		}
	}
	return found;
}

// exception types that mean the Rust CLR (rust/crates/vibe-clr) lacks something the TS BCL may
// have; a run ending on one of them is repeated on the TS CLR
const RUST_GAP = /^System\.(MissingMethodException|MissingFieldException|TypeLoadException|NotSupportedException|NotImplementedException|InvalidProgramException)\b/;

function preferredClrEngine(): 'rust' | 'ts' {
	try {
		return globalThis.localStorage?.getItem('vibeos.clr.engine') === 'ts' ? 'ts' : 'rust';
	} catch {
		return 'rust';
	}
}

// the program on the Rust CLR (wasm32 build in ./vibeClrWasm); null when it should run on the TS
// CLR instead. Output is held until the run ends, so a fallback never shows it twice.
async function runOnRustClr(
	mapped: Uint8Array,
	privates: Map<string, Uint8Array>,
	opts: ManagedProcessOptions,
): Promise<ManagedProcessResult | null> {
	let rt: import('./vibeClrWasm/vibe_clr.js').ClrRuntime;
	try {
		const mod = await import('./vibeClrWasm/vibe_clr.js');
		await mod.default({ module_or_path: new URL('./vibeClrWasm/vibe_clr_bg.wasm', import.meta.url) });
		rt = new mod.ClrRuntime();
	} catch (err) {
		opts.log?.(`Rust CLR unavailable: ${String(err)}`);
		return null;
	}
	try {
		for (const [name, bytes] of privates) rt.addAssembly(name, bytes);
		const exitCode = rt.runImage(mapped, opts.path, opts.args ?? [], true);
		const unhandled = rt.unhandled;
		if (unhandled && RUST_GAP.test(unhandled)) {
			opts.log?.(`Rust CLR stopped on ${unhandled}; running on the TS CLR`);
			return null;
		}
		const out = rt.takeStdout();
		const err = rt.takeStderr();
		if (out) await opts.write(1, out);
		if (err) await opts.write(2, err);
		return unhandled ? { exitCode, unhandled } : { exitCode };
	} catch (err) {
		// a wasm trap: nothing was written yet, so the TS CLR can take over
		opts.log?.(`Rust CLR failed: ${String(err)}`);
		return null;
	} finally {
		rt.free();
	}
}

export async function runManagedProcess(
	image: Uint8Array | PeImageView,
	opts: ManagedProcessOptions,
): Promise<ManagedProcessResult> {
	const view = image instanceof Uint8Array ? imageFromMapped(image) : image;
	const slash = opts.path.lastIndexOf('\\');
	const baseDirectory = slash >= 0 ? opts.path.slice(0, slash + 1) : 'C:\\';
	// the Rust CLR has no P/Invoke or windowing services, so a host that installs them stays on TS
	if (image instanceof Uint8Array && !opts.services && preferredClrEngine() === 'rust') {
		const privates = opts.readAssembly ? await preloadPrivateAssemblies(view, baseDirectory, opts.readAssembly) : new Map<string, Uint8Array>();
		const res = await runOnRustClr(image, privates, opts);
		if (res) return res;
	}
	const rt = new ClrRuntime({ write: opts.write, log: opts.log });
	rt.registerNatives([...coreTypes(), ...textTypes(), ...collectionTypes()]);
	rt.baseDirectory = baseDirectory;
	rt.commandLineArgs = [opts.path, ...(opts.args ?? [])];
	if (opts.services) Object.assign(rt.services, opts.services);
	if (opts.readAssembly) {
		const privates = await preloadPrivateAssemblies(view, baseDirectory, opts.readAssembly);
		rt.assemblyResolver = (name) => privates.get(name.toLowerCase()) ?? null;
	}
	const asm = rt.loadAssembly(view, opts.path);
	if (asm.entryPoint === 0 || asm.entryPoint >>> 24 !== TABLE.MethodDef) {
		await opts.write(2, 'This assembly has no managed entry point.\r\n');
		return { exitCode: 1 };
	}
	try {
		const main = rt.resolveMethodToken(asm, asm.entryPoint, { typeArgs: [], methodArgs: [] });
		const args = main.paramCount > 0 ? [rt.arrayFrom(rt.tString, opts.args ?? [])] : [];
		const ret = await rt.invoke(main, args);
		return { exitCode: typeof ret === 'number' ? ret | 0 : rt.exitCode | 0 };
	} catch (e) {
		if (e instanceof ClrExit) return { exitCode: e.code | 0 };
		if (e instanceof ManagedException) {
			const type = rt.typeOf(e.obj)?.fullName ?? 'System.Exception';
			const text = `${type}: ${rt.exceptionMessage(e.obj)}`;
			await opts.write(2, `\r\nUnhandled Exception: ${text}\r\n`);
			return { exitCode: CLR_UNHANDLED_EXIT, unhandled: text };
		}
		throw e;
	}
}
