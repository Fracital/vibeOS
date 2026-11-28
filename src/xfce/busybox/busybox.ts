// The JS BusyBox program image: create_busybox_js (Module) is the factory
// proc-worker.js calls (programs.json script busybox-js.js, factory
// create_busybox_js), as it calls create_busybox for busybox.wasm.

import { start } from './runtime/start.ts';
import { main } from './libbb/appletlib.ts';
import type { ModuleArg } from './runtime/module.ts';

export function create_busybox_js(Module: ModuleArg): Promise<ModuleArg> {
	return start(main, Module);
}

(globalThis as any).create_busybox_js = create_busybox_js;
