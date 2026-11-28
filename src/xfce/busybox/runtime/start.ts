// The program image: a factory of the shape proc-worker.js
// (wasm/xfce/session-wasm/www/proc-worker.js) calls for busybox.wasm,
// self[factory] (Module) -> Promise, with the start-up order of the
// busybox.wasm glue (native-a7fa4c5d session-www/busybox.js: FS.staticInit
// at load, then run (): preRun, initRuntime (FS.init, TTY.init, the SOCKFS
// and PIPEFS pseudo mounts, the constructors: vibeos_proc_init with
// vibeos_kfd_setup), then callMain), so the file system has the same nodes
// and inode numbers as in busybox.wasm.

import { FS, TTY, setOutput } from './emscripten-fs.js';
import { M, ExitStatus, type ModuleArg } from './module.ts';
import { vibeosProcInit } from './proc.ts';
import { initEnviron, exit } from './libc.ts';
import { cOf } from './cstr.ts';

export type Main = (argv: string[]) => number;

// SOCKFS.mount and PIPEFS.mount: one directory root node each
const pseudoFs = { mount: () => FS.createNode(null, '/', 0o40777, 0) };

export function start(main: Main, Module: ModuleArg): Promise<ModuleArg> {
	M.mod = Module;
	const print = Module.print ?? ((s: string) => console.log(s));
	const printErr = Module.printErr ?? ((s: string) => console.error(s));
	setOutput(print, printErr);
	// the glue runs FS.staticInit () while the script loads
	FS.staticInit();
	const ENV: Record<string, string | undefined> = {};
	Module.FS = FS;
	Module.ENV = ENV;
	let status = 0;
	try {
		const pre = Module.preRun ? (typeof Module.preRun === 'function' ? [Module.preRun] : Module.preRun) : [];
		pre.forEach((cb) => cb(Module));
		// initRuntime ()
		if (!FS.initialized) FS.init();
		TTY.init();
		FS.mount(pseudoFs, {}, null);
		FS.mount(pseudoFs, {}, null);
		vibeosProcInit();
		FS.ignorePermissions = false;
		initEnviron(ENV, Module.thisProgram || './this.program');
		const argv = [Module.thisProgram || './this.program', ...(Module.arguments || [])].map(cOf);
		// main () of BusyBox never returns (run_applet_and_exit ()); if it
		// does, callMain's exitJS () ends the process
		status = main(argv);
		exit(status);
	} catch (e) {
		if (e instanceof ExitStatus) return Promise.resolve(Module);
		printErr(`busybox-js: ${e && (e as Error).stack ? (e as Error).stack : e}`);
		Module.onAbort?.(e);
		return Promise.reject(e);
	}
	return Promise.resolve(Module);
}
