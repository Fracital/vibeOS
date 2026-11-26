// Patch the verified Dusk 1.0.1 browser bundle during staging, never node_modules.
// bootRepl only accepts "tfs" or "memory" for its persistent mount. vibeOS
// supplies its own OPFS backend (src/dom/guestFs.ts) because Dusk's TFS
// backend reads files and metadata outside its mutation lock and lets TFS
// rewrite .TFS_STORE from unawaited promises, which races OPFS writable
// commits. The patch lets an FSBackend object be passed as options.fs and
// leaves the original string choices unchanged. Unknown upstream bundles
// fail closed.
import { createHash } from 'node:crypto';

export const BACKEND_PATCH_REVISION = 'dusk-injected-persistent-backend-v5-foreground-transport';
const expectedSha256 = '20da7079d741ed990b736e0bc4fa5451b6e2af5aeced596a1788008d548020be';
const original =
	'  const persistent = ((options == null ? void 0 : options.fs) ?? "tfs") === "memory" ? createMemoryBackend() : await createTfsBackend();';
const replacement =
	'  const persistent = typeof (options == null ? void 0 : options.fs) === "object" && options.fs !== null ? options.fs : ((options == null ? void 0 : options.fs) ?? "tfs") === "memory" ? createMemoryBackend() : await createTfsBackend();';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

export const patchDuskBackend = (source) => {
	if (sha256(source) !== expectedSha256)
		throw Error('Dusk runtime fingerprint mismatch. Review upstream before injecting the vibeOS filesystem.');
	const index = source.indexOf(original);
	if (index < 0 || source.indexOf(original, index + original.length) >= 0)
		throw Error('Expected exactly one Dusk persistent backend selection; refusing an ambiguous patch.');
	const before = source.slice(Math.max(0, index - 1200), index);
	const after = source.slice(index + original.length, index + original.length + 200);
	if (
		!before.includes('const bootRepl = async (write, options) =>') ||
		!after.includes('const engineHolder = { engine: null };')
	)
		throw Error('Dusk bootRepl context changed; refusing to patch the persistent mount.');
	let patched = source.slice(0, index) + replacement + source.slice(index + original.length);
	// Dusk 1.0.1 resolves aliases and shell wrappers before allocating
	// its process record. Record the declared executable runtime there,
	// not from the name displayed by ps. SpiderMonkey's JS engine being
	// wasm does not make a JavaScript guest command a wasm program.
	const replace = (before, after, count = 1) => {
		if(patched.split(before).length - 1 !== count)throw Error('Dusk process runtime anchor changed: ' + before);
		patched = patched.split(before).join(after);
	};
	replace('    __publicField(this, "processes", /* @__PURE__ */ new Map());',
		'    __publicField(this, "processes", /* @__PURE__ */ new Map());\n    this.binaryRuntimes = new Map();');
	replace('  registerBinary(name, jsSource) {',
		'  runtimeForBinary(name) {\n    return this.binaryRuntimes.get(this.resolveAlias(name, []).cmd) || "js";\n  }\n  setBinaryRuntime(name, runtime) {\n    if (runtime !== "js" && runtime !== "wasm") throw Error("invalid process runtime");\n    this.binaryRuntimes.set(name, runtime);\n  }\n  registerBinary(name, jsSource) {');
	replace('      execPath: r.execPath,','      execPath: r.execPath,\n      runtime: r.runtime,');
	replace('execPath: cmd,','execPath: cmd, runtime: this.runtimeForBinary(cmd),',3);
	replace('execPath: "/bin/node",\n      env,','execPath: "/bin/node", runtime: "js",\n      env,');
	replace('execPath: "/bin/node",\n              env,','execPath: "/bin/node", runtime: "js",\n              env,');
	replace('    this.registerLazyBinary("/bin/python", loadPython);',
		'    this.registerLazyBinary("/bin/python", loadPython);\n    this.setBinaryRuntime("/bin/python", "wasm");\n    this.setBinaryRuntime("/bin/python3", "wasm");');
	replace('    for (const [name, src] of Object.entries(BUILTIN_BINARIES)) {',
		'    for (const name of ["/bin/dpm", "/bin/npm", "/bin/pnpm", "/bin/npx", "/bin/dpx"]) this.setBinaryRuntime(name, "wasm");\n    for (const [name, src] of Object.entries(BUILTIN_BINARIES)) {');
	// The memory backend's namespace is synchronous; check and rename in
	// the same invocation, never across an await in the layout adapter.
	replace('    rename: async (from, to) => {\n      vfs.rename(from, to);', '    renameNoReplace: async (from, to) => {\n      if (vfs.exists(to)) throw errWithCode("EEXIST: " + to, "EEXIST");\n      if (!vfs.stat(dirname(norm(to))).isDirectory) throw errWithCode("ENOTDIR: " + to, "ENOTDIR");\n      vfs.rename(from, to);\n      emit({ type: "rename", path: to, previousPath: from });\n    },\n    rename: async (from, to) => {\n      vfs.rename(from, to);');
	replace('    mkdir: async (path, opts) => {\n      vfs.mkdir(path, opts);', '    mkdir: async (path, opts) => {\n      if (!opts?.recursive) {\n        if (vfs.exists(path)) throw errWithCode("EEXIST: " + path, "EEXIST");\n        if (!vfs.stat(dirname(norm(path))).isDirectory) throw errWithCode("ENOTDIR: " + path, "ENOTDIR");\n      }\n      vfs.mkdir(path, opts);');
	replace('    async rename(from, to, caller) {\n      const f = norm(from);', '    async renameNoReplace(from, to, caller) {\n      const f = norm(from), t = norm(to);\n      const fm = pickMount(f), tm = pickMount(t);\n      if ((fm?.prefix ?? "") !== (tm?.prefix ?? "")) throw exdev(from, to);\n      if (fm) {\n        if (!fm.backend.renameNoReplace) throw errWithCode("ENOSYS: renameNoReplace", "ENOSYS");\n        return withPersistentEventMount(fm, () => fm.backend.renameNoReplace(pathForMount(f, fm), pathForMount(t, fm), caller));\n      }\n      return ephemeral.renameNoReplace(f, t, caller);\n    },\n    async rename(from, to, caller) {\n      const f = norm(from);');
	// Dusk's generated /bin shell wrappers must stay in the in-process
	// shell dispatch, otherwise resolving them starts the same command again.
	replace('  hasBinary(name) {', '  isShellWrapper(name) { const target = this.resolveAlias(name, []).cmd; return JSH_COMMAND_SET.has(target) && !this.streamingHostBinaries.has(target) && !this.hostBinaries.has(target); }\n  hasBinary(name) {');
	replace('  async spawn(cmd, args = [], options = {}) {\n    var _a, _b;', '  async spawn(cmd, args = [], options = {}) {\n    var _a, _b;\n    const invokedArgv0 = options.argv0 ?? cmd;');
	replace('streamingHostBinary({\n        args,', 'streamingHostBinary({\n        pid, callerPid: parentPid2, argv0: invokedArgv0,\n        args,');

	replace('        stdin,\n        stdout: (chunk) => trackHostWrite(writeStdout(chunk)),\n        stderr: (chunk) => trackHostWrite(writeStderr(chunk))',
		'        tty: options._vibeForeground?.tty,\n        stdin: options._vibeForeground?.stdin ?? stdin,\n        stdout: (chunk) => trackHostWrite(options._vibeForeground ? options._vibeForeground.stdout(chunk) : writeStdout(chunk)),\n        stderr: (chunk) => trackHostWrite(options._vibeForeground ? options._vibeForeground.stderr(chunk) : writeStderr(chunk))');

	replace('      "proc.readStdin": (_m, send) => {\n        const chunk = stdinBuffer.shift();', '      "proc.readStdin": (_m, send) => {\n        if (_m.max === 0) return send({ value: [] });\n        const chunk = stdinBuffer.shift();', 2);

	if (patched.length > 25 * 1024 * 1024 || patched === source)
		throw Error('Patched Dusk bundle failed safety checks.');
	return { patched, upstreamSha256: expectedSha256, patchedSha256: sha256(patched) };
};
