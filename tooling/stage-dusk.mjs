// Dusk ships a worker/chunk graph with URLs relative to its module.
// Serve it intact as static assets instead of bundling the workers into Astro.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { patchDuskCounters } from './patch-dusk-counters.mjs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PATCH_REVISION, WORLD_CHUNK, patchDuskPath } from './patch-dusk-path.mjs';
import { BACKEND_PATCH_REVISION, DPM_VERSION, patchDuskBackend } from './patch-dusk-backend.mjs';
import { SHELL_PATCH_REVISION, patchDuskShell } from './patch-dusk-shell.mjs';
import { LOADER_PATCH_REVISION, NATIVE_LOADER, patchDuskLoader } from './patch-dusk-loader.mjs';
import { NODE_ENTRY_CHUNK, NODE_ENTRY_PATCH_REVISION, patchDuskNodeEntry } from './patch-dusk-node-entry.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const lib = join(root, 'node_modules/@nightnetwork/dusk/lib');
const nova = join(root, 'node_modules/@nightnetwork/nova');
const dpm = join(root, 'node_modules/@nightnetwork/dpm');
const ssh = join(root, 'node_modules/@nightnetwork/lunassh');
const target = join(root, 'public/dusk');
const pkg = join(root, 'node_modules/@nightnetwork/dusk/package.json');
if (!existsSync(lib) || !existsSync(pkg)) throw Error('Install @nightnetwork/dusk before staging.');
const version = JSON.parse(readFileSync(pkg, 'utf8')).version;
const sshVersion = JSON.parse(readFileSync(join(ssh, 'package.json'), 'utf8')).version;
// Validate the exact upstream bundle before touching the currently staged assets.
const upstreamWorld = readFileSync(join(lib, 'chunks', WORLD_CHUNK), 'utf8');
const worldPatch = patchDuskPath(upstreamWorld, WORLD_CHUNK);
const upstreamMain = readFileSync(join(lib, 'duskjs.js'), 'utf8');
const backendPatch = patchDuskBackend(upstreamMain);
const shellPatch = patchDuskShell(backendPatch.patched);
const loaderPatch = patchDuskLoader(readFileSync(join(lib, 'assets', NATIVE_LOADER), 'utf8'));
const nodeEntryPatch = patchDuskNodeEntry(readFileSync(join(lib, 'chunks', NODE_ENTRY_CHUNK), 'utf8'));
// python3 runs Pyodide in a worker of vibeOS's own (src/dom/pythonStream.ts),
// loaded the way Dusk loads it, from the chunks Dusk's bundle imports; their
// names carry a content hash, so pyodide.js names them for the worker.
const chunkOf = (name) => {
	const found = new RegExp('import\\("\\./chunks/(' + name + '-[\\w-]+\\.js)"\\)').exec(upstreamMain);
	if (!found) throw Error('stage-dusk: Dusk ' + version + ' no longer imports a ' + name + ' chunk; update the Pyodide loader for src/dom/pythonStream.ts.');
	return found[1];
};
const pyodideLoader = `export { loadPyodide } from './chunks/${chunkOf('pyodide')}';\nexport { version } from './chunks/${chunkOf('package')}';\n`;
const counterAssets = patchDuskCounters(readFileSync(join(nova,'nova_wasm.js'),'utf8'),readFileSync(join(ssh,'dist/index.mjs'),'utf8'),readFileSync(join(ssh,'dist/dusk.mjs'),'utf8'));
const stamp = join(target, '.version');
const release = [
	...Object.values(counterAssets).map(text=>createHash('sha256').update(text).digest('hex')),
	version,
	sshVersion,
	PATCH_REVISION,
	worldPatch.upstreamSha256,
	worldPatch.patchedSha256,
	BACKEND_PATCH_REVISION,
	backendPatch.upstreamSha256,
	backendPatch.patchedSha256,
	SHELL_PATCH_REVISION,
	shellPatch.upstreamSha256,
	shellPatch.patchedSha256,
	LOADER_PATCH_REVISION,
	loaderPatch.patchedSha256,
	NODE_ENTRY_PATCH_REVISION,
	nodeEntryPatch.patchedSha256,
	createHash('sha256').update(pyodideLoader).digest('hex').slice(0, 16),
].join('-');
if (
	existsSync(stamp) &&
	readFileSync(stamp, 'utf8') === release &&
	existsSync(join(target, 'loader.js')) &&
	existsSync(join(target, 'pyodide.js')) &&
	existsSync(join(target, 'nova/nova_wasm_bg.wasm')) &&
	existsSync(join(target, 'ssh/lunassh.wasm')) &&
	existsSync(join(target, 'ssh/dusk.mjs')) &&
	existsSync(join(target, 'dpm/dpm_wasm.js')) &&
	Object.entries(counterAssets).every(([name,text])=>existsSync(join(target,name))&&readFileSync(join(target,name),'utf8')===text) &&
	existsSync(join(target, 'chunks', WORLD_CHUNK)) &&
	createHash('sha256')
		.update(readFileSync(join(target, 'chunks', WORLD_CHUNK)))
		.digest('hex') === worldPatch.patchedSha256 &&
	createHash('sha256')
		.update(readFileSync(join(target, 'duskjs.js')))
		.digest('hex') === shellPatch.patchedSha256 &&
	createHash('sha256')
		.update(readFileSync(join(target, 'assets', NATIVE_LOADER)))
		.digest('hex') === loaderPatch.patchedSha256 &&
	createHash('sha256')
		.update(readFileSync(join(target, 'chunks', NODE_ENTRY_CHUNK)))
		.digest('hex') === nodeEntryPatch.patchedSha256
) {
	process.exit(0);
}
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(lib, target, {
	recursive: true,
	filter: (file) => !file.endsWith('.map') && relative(lib, file).split('/')[0] !== 'types',
});
writeFileSync(join(target, 'chunks', WORLD_CHUNK), worldPatch.patched);
writeFileSync(join(target, 'duskjs.js'), shellPatch.patched);
writeFileSync(join(target, 'assets', NATIVE_LOADER), loaderPatch.patched);
writeFileSync(join(target, 'chunks', NODE_ENTRY_CHUNK), nodeEntryPatch.patched);
writeFileSync(join(target, 'loader.js'), "import * as dusk from './duskjs.js';\nwindow.vibeDusk = dusk;\n");
writeFileSync(join(target, 'pyodide.js'), pyodideLoader);
for (const [packageName, from] of [
	['DUSK-LICENSE', join(root, 'node_modules/@nightnetwork/dusk/LICENSE')],
	['DUSK-ESBUILD-LICENSE', join(root, 'node_modules/@nightnetwork/dusk/ESBUILD-LICENSE.md')],
	['NOVA-LICENSE', join(nova, 'LICENSE')],
]) {
	if (existsSync(from)) cpSync(from, join(target, packageName));
}
// duskjs.js imports the dpm command module (npm, npx, pnpm, dpm) from
// ./dpm/dpm_wasm.js (patch-dusk-backend.mjs); its wasm is lib's dpm_wasm_bg.wasm.
if (!existsSync(join(dpm, 'dist/dpm_wasm.js'))) throw Error('Install @nightnetwork/dpm for npm.');
if (JSON.parse(readFileSync(join(dpm, 'package.json'), 'utf8')).version !== DPM_VERSION) throw Error('@nightnetwork/dpm is not ' + DPM_VERSION + ', the version npm --version reports; update DPM_VERSION.');
mkdirSync(join(target, 'dpm'), { recursive: true });
cpSync(join(dpm, 'dist/dpm_wasm.js'), join(target, 'dpm', 'dpm_wasm.js'));
if (existsSync(join(dpm, 'LICENSE'))) cpSync(join(dpm, 'LICENSE'), join(target, 'dpm', 'LICENSE'));
if (!existsSync(nova)) throw Error('Install @nightnetwork/nova for Wisp networking.');
mkdirSync(join(target, 'nova'), { recursive: true });
for (const name of ['nova_wasm.js', 'nova_wasm_bg.wasm']) cpSync(join(nova, name), join(target, 'nova', name));
mkdirSync(join(target, 'ssh'), { recursive: true });
// dusk.mjs (the ssh command, src/dom/kernel.ts imports it from here) and the client it imports
for (const name of ['lunassh.wasm', 'wasm_exec.js', 'dusk.mjs', 'index.mjs']) cpSync(join(ssh, 'dist', name), join(target, 'ssh', name));
if (existsSync(join(ssh, 'LICENSE.md'))) cpSync(join(ssh, 'LICENSE.md'), join(target, 'ssh', 'LICENSE.md'));
for(const [name,text] of Object.entries(counterAssets))writeFileSync(join(target,name),text);
writeFileSync(stamp, release);
console.log('Staged Dusk ' + version + ' worker runtime and Nova networking assets.');
