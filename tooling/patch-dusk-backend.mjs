// Patch the verified Dusk 1.0.1 browser bundle during staging, never node_modules.
// bootRepl only accepts "tfs" or "memory" for its persistent mount. vibeOS
// supplies its own OPFS backend (src/dom/guestFs.ts) because Dusk's TFS
// backend reads files and metadata outside its mutation lock and lets TFS
// rewrite .TFS_STORE from unawaited promises, which races OPFS writable
// commits. The patch lets an FSBackend object be passed as options.fs and
// leaves the original string choices unchanged. Unknown upstream bundles
// fail closed.
import { createHash } from 'node:crypto';

export const BACKEND_PATCH_REVISION = 'dusk-injected-persistent-backend-v11-host-binary-spawn-dpm-npm-cli-vlan-listen';
// The @nightnetwork/dpm version npm --version reports; stage-dusk refuses an
// installed dpm of any other version.
export const DPM_VERSION = '1.0.0';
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
		'    __publicField(this, "processes", /* @__PURE__ */ new Map());\n    this.binaryRuntimes = new Map();\n    this.spawnNice = new Map();\n    this.exitedAccounting = new Map();');
	replace('  registerBinary(name, jsSource) {',
		'  runtimeForBinary(name) {\n    return this.binaryRuntimes.get(this.resolveAlias(name, []).cmd) || "js";\n  }\n  setBinaryRuntime(name, runtime) {\n    if (runtime !== "js" && runtime !== "wasm") throw Error("invalid process runtime");\n    this.binaryRuntimes.set(name, runtime);\n  }\n  registerBinary(name, jsSource) {');
	replace('  const lengthBuffer = new SharedArrayBuffer(4);', '  const lengthBuffer = new SharedArrayBuffer(4);\n  const accountingBuffer = nativeTransport ? new SharedArrayBuffer(24) : null;\n  const accountingWords = accountingBuffer ? new BigUint64Array(accountingBuffer) : null;\n  let accounted = 0, accountingEnded = false;\n  const accounting = () => {\n    if (!accountingWords) return undefined;\n    if(accountingEnded)return Math.floor(accounted);\n    for(let i=0;i<4;i++){const seq=Atomics.load(accountingWords,0);if(seq&1n)continue;const total=Number(Atomics.load(accountingWords,1)),start=Number(Atomics.load(accountingWords,2));if(seq!==Atomics.load(accountingWords,0))continue;accounted=Math.max(accounted,total+(start?Math.max(0,(performance.timeOrigin+performance.now())*1000-start):0));break;}\n    return Math.floor(accounted);\n  };');
	replace('worker.postMessage({ lengthBuffer, valueBuffer, pid, ...init }, transfer);','worker.postMessage({ lengthBuffer, valueBuffer, pid, accountingBuffer, ...init }, transfer);');
	replace('    worker.terminate();\n    exitResolve(exitCode);','    accounting();\n    accountingEnded=true;\n    worker.terminate();\n    exitResolve(exitCode);');
	replace('    pid,\n    run: (js) => new Promise','    pid, accounting,\n    run: (js) => new Promise');
	replace('  _emitChildExit(rec, code) {\n    const parent = this.processes.get(rec.ppid);','  _emitChildExit(rec, code) {\n    const parent = this.processes.get(rec.ppid);\n    const own={userMicros:rec.engine?.accounting?.(),systemMicros:rec.systemMicros??0,childUserMicros:rec.childUserMicros??0,childSystemMicros:rec.childSystemMicros??0,childUserUnknown:!!rec.childUserUnknown}; this.exitedAccounting.set(rec.pid,own); if(this.exitedAccounting.size>1024)this.exitedAccounting.delete(this.exitedAccounting.keys().next().value); if(parent){parent.childUserUnknown ||= own.userMicros==null || own.childUserUnknown; parent.childUserMicros=(parent.childUserMicros??0)+(own.userMicros??0)+own.childUserMicros;parent.childSystemMicros=(parent.childSystemMicros??0)+own.systemMicros+own.childSystemMicros; }');
	replace('      execPath: r.execPath,','      execPath: r.execPath,\n      runtime: r.runtime, nice: r.nice ?? 0, threadCount: r.engine ? 1 : undefined, userMicros: r.engine?.accounting?.(), systemMicros: r.systemMicros, childUserMicros: r.childUserUnknown ? undefined : (r.childUserMicros ?? 0), childUserUnknown: !!r.childUserUnknown, childSystemMicros: r.childSystemMicros ?? 0,');
	replace('const pid = this.nextPid++;\n    const stdinBytes', 'const pid = this.nextPid++;\n    const inheritedNice = this.spawnNice.get(pid); this.spawnNice.delete(pid);\n    const stdinBytes');
	replace('ppid: parentPid2,\n        pgid:', 'ppid: parentPid2, nice: inheritedNice ?? this.processes.get(parentPid2)?.nice ?? 0,\n        pgid:');
	replace('ppid: parentPid,\n      pgid:', 'ppid: parentPid, nice: this.spawnNice.get(pid) ?? this.processes.get(parentPid)?.nice ?? 0,\n      pgid:', 2);
	// The regular spawn consumes its reservation before its first await.
	replace('const record = {\n      pid,\n      ppid: parentPid, nice: this.spawnNice.get(pid)', 'const record = {\n      pid,\n      ppid: parentPid, nice: inheritedNice');
	replace('ppid: parentPid,\n              pgid:', 'ppid: parentPid, nice: this.processes.get(parentPid)?.nice ?? 0,\n              pgid:');

	replace('execPath: cmd,','execPath: cmd, runtime: this.runtimeForBinary(cmd),',3);
	replace('execPath: "/bin/node",\n      env,','execPath: "/bin/node", runtime: "js",\n      env,');
	replace('execPath: "/bin/node",\n              env,','execPath: "/bin/node", runtime: "js",\n              env,');
	replace('    this.registerLazyBinary("/bin/python", loadPython);',
		'    this.registerLazyBinary("/bin/python", loadPython);\n    this.setBinaryRuntime("/bin/python", "wasm");\n    this.setBinaryRuntime("/bin/python3", "wasm");');
	replace('    for (const [name, src] of Object.entries(BUILTIN_BINARIES)) {',
		'    for (const name of ["/bin/dpm", "/bin/npm", "/bin/pnpm", "/bin/npx", "/bin/dpx"]) this.setBinaryRuntime(name, "wasm");\n    for (const [name, src] of Object.entries(BUILTIN_BINARIES)) {');
	// Native launchers are data in the synthetic /bin, not JS binary
	// sources. Keep their read/stat view separate from ProcessManager's
	// executable source map (which the worker would otherwise evaluate).
	replace('  registerBinary(name, jsSource) {',
		'  registerNativeDescriptor(path, source) { if (!/^\\/bin\\/[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(path) || !this.hasBinary(path) || !/^#!vibeos-wasm [A-Za-z0-9][A-Za-z0-9._+-]*\\n$/.test(source)) throw Error("invalid native descriptor"); (this.nativeDescriptors ??= new Map()).set(path, source); }\n  registerBinary(name, jsSource) {');
	replace('  const fileFor = async (name) => {\n    const src = pm.getBinarySource(name);',
		'  const fileFor = async (name) => {\n    const descriptor = pm.nativeDescriptors?.get(name);\n    if (descriptor !== void 0) return descriptor;\n    const src = pm.getBinarySource(name);');
	replace('      if (pm.hasBinary(name)) return staticStat(true, false);',
		'      if (pm.hasBinary(name)) return {...staticStat(true, false), size: pm.nativeDescriptors?.get(name)?.length ?? 0};');
	// The memory backend's namespace is synchronous; check and rename in
	// the same invocation, never across an await in the layout adapter.
	replace('    rename: async (from, to) => {\n      vfs.rename(from, to);', '    renameNoReplace: async (from, to) => {\n      if (vfs.exists(to)) throw errWithCode("EEXIST: " + to, "EEXIST");\n      if (!vfs.stat(dirname(norm(to))).isDirectory) throw errWithCode("ENOTDIR: " + to, "ENOTDIR");\n      vfs.rename(from, to);\n      emit({ type: "rename", path: to, previousPath: from });\n    },\n    rename: async (from, to) => {\n      vfs.rename(from, to);');
	replace('    mkdir: async (path, opts) => {\n      vfs.mkdir(path, opts);', '    mkdir: async (path, opts) => {\n      if (!opts?.recursive) {\n        if (vfs.exists(path)) throw errWithCode("EEXIST: " + path, "EEXIST");\n        if (!vfs.stat(dirname(norm(path))).isDirectory) throw errWithCode("ENOTDIR: " + path, "ENOTDIR");\n      }\n      vfs.mkdir(path, opts);');
	replace('    async rename(from, to, caller) {\n      const f = norm(from);', '    async renameNoReplace(from, to, caller) {\n      const f = norm(from), t = norm(to);\n      const fm = pickMount(f), tm = pickMount(t);\n      if ((fm?.prefix ?? "") !== (tm?.prefix ?? "")) throw exdev(from, to);\n      if (fm) {\n        if (!fm.backend.renameNoReplace) throw errWithCode("ENOSYS: renameNoReplace", "ENOSYS");\n        return withPersistentEventMount(fm, () => fm.backend.renameNoReplace(pathForMount(f, fm), pathForMount(t, fm), caller));\n      }\n      return ephemeral.renameNoReplace(f, t, caller);\n    },\n    async rename(from, to, caller) {\n      const f = norm(from);');
	// All unmodified Dusk stock binaries (including its handwritten legacy
	// rm/ls/cat/etc. stubs) are shell-adapter placeholders. In particular the
	// old rm stub passes relative names straight to __fs, bypassing cwd.
	// Compare the registered source, not the command name: an actual JS or
	// host replacement at that same PATH entry must still win.
	replace('  hasBinary(name) {', '  isShellWrapper(name) { const target = this.resolveAlias(name, []).cmd; return Object.prototype.hasOwnProperty.call(BUILTIN_BINARIES,target) && this.binaries.get(target) === BUILTIN_BINARIES[target] && !this.streamingHostBinaries.has(target) && !this.hostBinaries.has(target); }\n  hasBinary(name) {');
	replace('    if (!JSH_COMMAND_SET.has(cmd)) return { cmd, args };', '    if (!JSH_COMMAND_SET.has(cmd) || !this.isShellWrapper(cmd)) return { cmd, args };');
	replace('  async spawn(cmd, args = [], options = {}) {\n    var _a, _b;', '  async spawn(cmd, args = [], options = {}) {\n    var _a, _b;\n    const invokedArgv0 = options.argv0 ?? cmd;');
	replace('streamingHostBinary({\n        args,', 'streamingHostBinary({\n        pid, callerPid: parentPid2, argv0: invokedArgv0,\n        args,');

	replace('        stdin,\n        stdout: (chunk) => trackHostWrite(writeStdout(chunk)),\n        stderr: (chunk) => trackHostWrite(writeStderr(chunk))',
		'        tty: options._vibeForeground?.tty,\n        stdin: options._vibeForeground?.stdin ?? stdin,\n        stdout: (chunk) => trackHostWrite(options._vibeForeground ? options._vibeForeground.stdout(chunk) : writeStdout(chunk)),\n        stderr: (chunk) => trackHostWrite(options._vibeForeground ? options._vibeForeground.stderr(chunk) : writeStderr(chunk))');

	replace('      "proc.readStdin": (_m, send) => {\n        const chunk = stdinBuffer.shift();', '      "proc.readStdin": (_m, send) => {\n        if (_m.max === 0) return send({ value: [] });\n        const chunk = stdinBuffer.shift();', 2);

	// Only spawnSync ran a plain host binary (dpm, npm, npx, pnpm, dpx). The
	// async spawn that dsh uses for a foreground command (vibe.child.start)
	// fell through to the worker path, which evaluated the synthetic /bin
	// placeholder "#!/bin/sh" with new Function: `npm i` failed with
	// "'#' not followed by identifier" in Firefox and "Invalid or
	// unexpected token" in Chromium. spawn now runs it as spawnSync does
	// and streams its result. stdin is the bytes the caller passed, as in
	// spawnSync; a terminal stream would never end.
	replace('  registerStreamingHostBinary(name, binary) {',
		'  hostBinaryStream(cmd, stdinBytes) {\n' +
		'    const hostBinary = this.hostBinaries.get(cmd);\n' +
		'    if (!hostBinary) return void 0;\n' +
		'    return (context) => ({\n' +
		'      exit: (async () => {\n' +
		'        const call = { args: context.args, cwd: context.cwd, env: context.env };\n' +
		'        if (stdinBytes) call.stdin = stdinBytes;\n' +
		'        let result;\n' +
		'        try {\n' +
		'          result = await hostBinary(call);\n' +
		'        } catch (error) {\n' +
		'          await context.stderr(new TextEncoder().encode(cmd.split("/").pop() + ": " + (error && error.message || error) + "\\n"));\n' +
		'          return 1;\n' +
		'        }\n' +
		'        const toBytes = (data) => data instanceof Uint8Array ? data : new TextEncoder().encode(data ?? "");\n' +
		'        const out = toBytes(result.stdout), err = toBytes(result.stderr);\n' +
		'        if (out.length) await context.stdout(out);\n' +
		'        if (err.length) await context.stderr(err);\n' +
		'        return result.status ?? 0;\n' +
		'      })(),\n' +
		'      kill: () => {}\n' +
		'    });\n' +
		'  }\n' +
		'  registerStreamingHostBinary(name, binary) {');
	replace('    const streamingHostBinary = this.streamingHostBinaries.get(cmd);\n',
		'    const streamingHostBinary = this.streamingHostBinaries.get(cmd) ?? this.hostBinaryStream(cmd, stdinBytes);\n');
	// Node strips a leading BOM and then a hashbang line before it compiles
	// a file. The entry body kept a BOM, and a guest file run through the
	// new Function fallback kept its hashbang, which only parses at byte 0
	// of a script. Strip both, keeping the line so line numbers hold.
	replace('      body = `(new Function(__fs.readFile(${JSON.stringify(cmd)})))();`;\n    }\n    if (body.startsWith("#!")) body = body.slice(body.indexOf("\\n") + 1);',
		'      body = `(new Function(__fs.readFile(${JSON.stringify(cmd)}).replace(/^\\\\uFEFF?(?:#![^\\\\n]*)?/, "")))();`;\n    }\n    if (body.charCodeAt(0) === 65279) body = body.slice(1);\n    if (body.startsWith("#!")) body = body.slice(body.indexOf("\\n") + 1);');
	// The dpm command module is a bare specifier, which nothing maps in the
	// browser (no import map), so every npm, npx, pnpm and dpm run rejected
	// before dpm started. stage-dusk serves the same package file next to
	// duskjs.js; its wasm is already dpm_wasm_bg.wasm there.
	replace('createDpmWasmCommandLoader(() => import("@nightnetwork/dpm"), dpmWasmUrl);',
		'createDpmWasmCommandLoader(() => import("./dpm/dpm_wasm.js"), dpmWasmUrl);');
	// dpm's browser core installs named packages only: `npm i` with no name
	// failed with "install requires a package name", and `npm --version`
	// and `npx --version` with "not supported in the browser Rust core".
	// npm installs a project's dependencies, devDependencies and
	// optionalDependencies from package.json for a bare install, and reports
	// "up to date" when there are none; install flags such as -D are dropped
	// rather than fetched as package names. --version prints the dpm version
	// (stage-dusk checks it against the installed @nightnetwork/dpm).
	replace('    this.registerHostBinary("/bin/npm", (context) => runDpm({ ...context, args: ["npm", ...context.args] }));',
		'    const npmCli = async (context, args) => {\n' +
		'      const [command, ...rest] = args;\n' +
		'      if (command === "--version" || command === "-v") return { status: 0, stdout: "' + DPM_VERSION + '\\n", stderr: "" };\n' +
		'      if (command !== "install" && command !== "i" && command !== "add") return runDpm({ ...context, args: ["npm", ...args] });\n' +
		'      const names = rest.filter((arg) => !arg.startsWith("-"));\n' +
		'      if (names.length) return runDpm({ ...context, args: ["npm", "install", ...names] });\n' +
		'      const file = (context.cwd ?? "/").replace(/\\/+$/, "") + "/package.json";\n' +
		'      let manifest = {};\n' +
		'      if (await this.fs.exists(file)) {\n' +
		'        try { manifest = JSON.parse(await this.fs.readFile(file)); }\n' +
		'        catch (error) { return { status: 1, stdout: "", stderr: "npm: " + file + ": " + (error && error.message || error) + "\\n" }; }\n' +
		'      }\n' +
		'      const specs = [];\n' +
		'      for (const field of ["dependencies", "optionalDependencies", "devDependencies"])\n' +
		'        for (const [name, range] of Object.entries(manifest && manifest[field] || {})) specs.push(name + "@" + range);\n' +
		'      if (!specs.length) return { status: 0, stdout: "up to date, no dependencies to install\\n", stderr: "" };\n' +
		'      return runDpm({ ...context, args: ["npm", "install", ...specs] });\n' +
		'    };\n' +
		'    this.registerHostBinary("/bin/npm", (context) => npmCli(context, context.args));');
	replace('    this.registerHostBinary("/bin/npx", (context) => runDpm({ ...context, args: ["npm", "exec", ...context.args] }));',
		'    this.registerHostBinary("/bin/npx", (context) => context.args[0] === "--version" || context.args[0] === "-v" ? npmCli(context, ["--version"]) : runDpm({ ...context, args: ["npm", "exec", ...context.args] }));');
	// new Worker(file) from worker_threads loads its file the same way.
	replace('              body = `(new Function(__fs.readFile(${JSON.stringify(filename)})))();`;',
		'              body = `(new Function(__fs.readFile(${JSON.stringify(filename)}).replace(/^\\\\uFEFF?(?:#![^\\\\n]*)?/, "")))();`;');
	// net.listen(port) binds 0.0.0.0, and Dusk only hands a named address to the host relay. vibeOS's
	// relay is the vLAN (src/dom/duskVlanRelay.ts): a wildcard bind must listen on the vLAN address
	// too, so a Node server started with listen(3000) is reachable by other vibeOS members. Loopback
	// binds stay in the page.
	replace('          const relayEligible = this.relay && boundHost !== "0.0.0.0" && boundHost !== "127.0.0.1" && boundHost !== "localhost" && boundHost !== "::1";',
		'          const relayEligible = this.relay && boundHost !== "127.0.0.1" && boundHost !== "localhost" && boundHost !== "::1";');

	if (patched.length > 25 * 1024 * 1024 || patched === source)
		throw Error('Patched Dusk bundle failed safety checks.');
	return { patched, upstreamSha256: expectedSha256, patchedSha256: sha256(patched) };
};
