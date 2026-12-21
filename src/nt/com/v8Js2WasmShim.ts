// Host JS/WASM shim for guest v8::Isolate / v8::Context / v8::Script::Compile / Run
// and jscript.dll script evaluation. Executes guest JavaScript and WebAssembly directly
// on the host V8/SpiderMonkey/JSC engine with sandboxed context bindings and optional
// Stomp-proxied fetch, eliminating x86 JS interpretation overhead.

export interface V8FetchResponse {
	status: number;
	ok: boolean;
	text: () => Promise<string>;
	json: () => Promise<unknown>;
}

export type V8StompFetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<V8FetchResponse>;

export interface V8ScriptResult {
	ok: boolean;
	value?: unknown;
	error?: string;
}

export interface V8RuntimeStats {
	isolatesCreated: number;
	contextsCreated: number;
	scriptsCompiled: number;
	scriptsExecuted: number;
	wasmInstantiations: number;
}

interface V8IsolateRecord {
	id: number;
	disposed: boolean;
	contextIds: Set<number>;
	scriptIds: Set<number>;
}

interface V8ContextRecord {
	id: number;
	isolateId: number;
	sandbox: Record<string, unknown>;
}

interface V8CompiledScriptRecord {
	id: number;
	isolateId: number;
	contextId: number;
	source: string;
	fn: (sandbox: Record<string, unknown>) => unknown;
}

export class V8Js2WasmRuntime {
	private nextIsolateId = 1;
	private nextContextId = 1;
	private nextScriptId = 1;
	private readonly isolates = new Map<number, V8IsolateRecord>();
	private readonly contexts = new Map<number, V8ContextRecord>();
	private readonly scripts = new Map<number, V8CompiledScriptRecord>();
	private readonly stompFetch: V8StompFetch | null;

	readonly stats: V8RuntimeStats = {
		isolatesCreated: 0,
		contextsCreated: 0,
		scriptsCompiled: 0,
		scriptsExecuted: 0,
		wasmInstantiations: 0,
	};

	constructor(stompFetch: V8StompFetch | null = null) {
		this.stompFetch = stompFetch;
	}

	createIsolate(): number {
		const id = this.nextIsolateId++;
		this.isolates.set(id, {
			id,
			disposed: false,
			contextIds: new Set(),
			scriptIds: new Set(),
		});
		this.stats.isolatesCreated++;
		return id;
	}

	disposeIsolate(isolateId: number): boolean {
		const iso = this.isolates.get(isolateId);
		if (!iso || iso.disposed) return false;
		iso.disposed = true;
		for (const cid of iso.contextIds) this.contexts.delete(cid);
		for (const sid of iso.scriptIds) this.scripts.delete(sid);
		this.isolates.delete(isolateId);
		return true;
	}

	createContext(isolateId: number, bindings: Record<string, unknown> = {}): number {
		const iso = this.isolates.get(isolateId);
		if (!iso || iso.disposed) {
			throw new Error(`Invalid or disposed v8::Isolate ${isolateId}`);
		}
		const id = this.nextContextId++;
		const sandbox: Record<string, unknown> = Object.create(null);

		// Safe built-ins exposed inside the sandboxed guest context
		sandbox.Math = Math;
		sandbox.JSON = JSON;
		sandbox.Date = Date;
		sandbox.Array = Array;
		sandbox.Object = Object;
		sandbox.Number = Number;
		sandbox.String = String;
		sandbox.Boolean = Boolean;
		sandbox.Uint8Array = Uint8Array;
		sandbox.Int32Array = Int32Array;
		sandbox.Uint32Array = Uint32Array;
		sandbox.Float64Array = Float64Array;
		sandbox.DataView = DataView;
		sandbox.Map = Map;
		sandbox.Set = Set;
		sandbox.Promise = Promise;
		sandbox.parseInt = parseInt;
		sandbox.parseFloat = parseFloat;
		sandbox.isNaN = isNaN;
		sandbox.isFinite = isFinite;
		sandbox.encodeURIComponent = encodeURIComponent;
		sandbox.decodeURIComponent = decodeURIComponent;
		sandbox.WebAssembly = {
			Module: WebAssembly.Module,
			Instance: WebAssembly.Instance,
			Memory: WebAssembly.Memory,
			compile: (bytes: BufferSource) => WebAssembly.compile(bytes),
			instantiate: (bytesOrMod: BufferSource | WebAssembly.Module, imports?: WebAssembly.Imports) => {
				this.stats.wasmInstantiations++;
				return WebAssembly.instantiate(bytesOrMod as BufferSource, imports);
			},
		};
		if (this.stompFetch) {
			sandbox.fetch = this.stompFetch;
		}
		for (const key of Object.keys(bindings)) {
			const desc = Object.getOwnPropertyDescriptor(bindings, key);
			if (desc) Object.defineProperty(sandbox, key, desc);
		}
		sandbox.globalThis = sandbox;
		sandbox.window = sandbox;

		this.contexts.set(id, { id, isolateId, sandbox });
		iso.contextIds.add(id);
		this.stats.contextsCreated++;
		return id;
	}

	getContextGlobal(contextId: number, key: string): unknown {
		return this.contexts.get(contextId)?.sandbox[key];
	}

	setContextGlobal(contextId: number, key: string, value: unknown): void {
		const ctx = this.contexts.get(contextId);
		if (ctx) ctx.sandbox[key] = value;
	}

	// v8::Script::Compile(context, source)
	compileScript(contextId: number, source: string): { ok: true; scriptId: number } | { ok: false; error: string } {
		const ctx = this.contexts.get(contextId);
		if (!ctx) return { ok: false, error: `Invalid v8::Context ${contextId}` };
		const iso = this.isolates.get(ctx.isolateId);
		if (!iso || iso.disposed) return { ok: false, error: `Disposed v8::Isolate ${ctx.isolateId}` };

		try {
			const trimmed = source.trim();
			// Compile with a Proxy-backed `with(scope)` so bare identifiers resolve into the sandbox
			// without leaking host globals; preserve V8 completion value for single or multi-statement
			// scripts ending with an expression.
			let fn: (sandbox: Record<string, unknown>) => unknown;
			try {
				const exprFn = new Function('__scope__', `with (__scope__) { return (\n${trimmed}\n); }`);
				fn = (sandbox) => exprFn(this.makeScopeProxy(sandbox));
			} catch {
				let compiledFn: Function | null = null;
				const noTrailSemi = trimmed.replace(/;\s*$/, '');
				const lastSemi = noTrailSemi.lastIndexOf(';');
				if (lastSemi !== -1) {
					const head = noTrailSemi.slice(0, lastSemi + 1);
					const tail = noTrailSemi.slice(lastSemi + 1).trim();
					if (tail) {
						try {
							compiledFn = new Function('__scope__', `with (__scope__) {\n${head}\nreturn (${tail});\n}`);
						} catch {
							compiledFn = null;
						}
					}
				}
				const finalFn = compiledFn ?? new Function('__scope__', `with (__scope__) {\n${source}\n}`);
				fn = (sandbox) => finalFn(this.makeScopeProxy(sandbox));
			}

			const scriptId = this.nextScriptId++;
			this.scripts.set(scriptId, {
				id: scriptId,
				isolateId: ctx.isolateId,
				contextId,
				source,
				fn,
			});
			iso.scriptIds.add(scriptId);
			this.stats.scriptsCompiled++;
			return { ok: true, scriptId };
		} catch (err) {
			return { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
	}

	// v8::Script::Run(context)
	runScript(scriptId: number): V8ScriptResult {
		const script = this.scripts.get(scriptId);
		if (!script) return { ok: false, error: `Invalid v8::Script ${scriptId}` };
		const ctx = this.contexts.get(script.contextId);
		if (!ctx) return { ok: false, error: `Invalid v8::Context ${script.contextId}` };
		try {
			this.stats.scriptsExecuted++;
			const value = script.fn(ctx.sandbox);
			return { ok: true, value };
		} catch (err) {
			return { ok: false, error: err instanceof Error ? err.message : String(err) };
		}
	}

	// jscript.dll IActiveScript::ParseScriptText convenience helper
	evalJScript(contextId: number, source: string): V8ScriptResult {
		const compiled = this.compileScript(contextId, source);
		if (!compiled.ok) return { ok: false, error: compiled.error };
		return this.runScript(compiled.scriptId);
	}

	private makeScopeProxy(sandbox: Record<string, unknown>): Record<string, unknown> {
		return new Proxy(sandbox, {
			has(_target, key) {
				if (key === Symbol.unscopables) return false;
				return true;
			},
			get(target, key) {
				if (key === Symbol.unscopables) return undefined;
				return Reflect.get(target, key);
			},
			set(target, key, value) {
				target[key as string] = value;
				return true;
			},
		});
	}
}
