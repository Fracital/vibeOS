#!/usr/bin/env node
// Bundles the browser vibeBox UI (src/dom/vibebox: manager, runtime, settings, wizard, dialogs,
// the perf overlay) unchanged for the vibeNative runtime inside the vibebox binary. A few modules
// that only make sense in the page (the vibeDOS Worker bridges, the Win32 desktop launchers, the
// page's file manager) resolve to the native shims in shims/ instead; every other module is the
// same file the browser runs.
//
//   node bundle.mjs <out-dir>
//
// Writes <out-dir>/vibebox-ui.mjs (one ES module), <out-dir>/vibebox-ui.css (every stylesheet
// the desktop imports, in the order the page applies them, so the cascade matches the browser;
// vibebox puts it inline in the document),
// and <out-dir>/inputs.txt (absolute source paths; vibebox rebuilds when one is newer).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const { rolldown } = await import(join(repo, 'node_modules/rolldown/dist/index.mjs'));
const out = resolve(process.argv[2] ?? join(homedir(), '.cache/vibebox/ui'));
mkdirSync(out, { recursive: true });

// module path suffix (without extension) -> shim
const SHIMS = {
	'/src/dom/vibebox/vibeDosBridge': 'shims/vibeDosBridge.ts',
	'/src/dom/vibebox/vibeRustEngine': 'shims/vibeRustEngine.ts',
	'/src/dom/vibebox/vibeNativeWinSession': 'shims/vibeNativeWinSession.ts',
	'/src/dom/vibebox/v86Session': 'shims/v86Session.ts',
	'/src/dom/vibebox/vmBootPrefetch': 'shims/vmBootPrefetch.ts',
	'/src/dom/vmDiskMount': 'shims/vmDiskMount.ts',
	'/src/dom/fileManager': 'shims/fileManager.ts',
	'/src/dom/fsPromises': 'shims/fsPromises.ts',
	'/src/dom/win32Runner': 'shims/win32Runner.ts',
	'/src/nt/x86hle/kernelDesktop': 'shims/kernelDesktop.ts',
};

const isCss = (id) => /\.css(\?.*)?$/.test(id);
const t0 = performance.now();

// pass 1: the UI script
const inputs = new Set();
const pureReal = new Set();
// ?raw stylesheets (vqt.css): the page puts them into a <style> at the end of <head> when the
// module loads, after the page's own sheets
const rawSheets = [];
const ui = await rolldown({
	input: join(here, 'entry.ts'),
	platform: 'browser',
	logLevel: 'warn',
	treeshake: true,
	plugins: [
		{
			name: 'vibebox-native',
			async resolveId(id, importer, opts) {
				if (isCss(id)) {
					if (id.endsWith('?raw')) {
						const r = await this.resolve(id.slice(0, -4), importer, opts);
						return r ? `\0raw:${r.id}.js` : null;
					}
					// the page's stylesheets come in through pass 2, in the page's order
					return '\0css-stub';
				}
				const r = await this.resolve(id, importer, { ...opts, skipSelf: true });
				if (!r) return null;
				// below a real module a shim re-exports from, everything stays real and side effect
				// free, so the module's own imports resolve as in the page and only what the
				// re-exported functions use is kept
				if (importer && pureReal.has(importer)) {
					pureReal.add(r.id);
					return { id: r.id, moduleSideEffects: false };
				}
				const bare = r.id.replace(/\.(ts|js|mjs)$/, '');
				for (const [suffix, shim] of Object.entries(SHIMS)) {
					if (!bare.endsWith(suffix)) continue;
					// a shim re-exporting the pure parts of the module it stands in for gets the real
					// module, without its side effects, so only those exports and their imports stay
					if (importer === join(here, shim)) {
						pureReal.add(r.id);
						return { id: r.id, moduleSideEffects: false };
					}
					return join(here, shim);
				}
				// the manager takes winlogon's fast logon timing from src/nt; nothing else of src/nt
				// runs here, so none of its module side effects do
				if (r.id.includes('/src/nt/')) return { id: r.id, moduleSideEffects: false };
				return null;
			},
			load(id) {
				if (id === '\0css-stub') return 'export default "";';
				if (id.startsWith('\0raw:')) {
					const file = id.slice(5, -3);
					inputs.add(file);
					if (!rawSheets.includes(file)) rawSheets.push(file);
					return `export default ${JSON.stringify(readFileSync(file, 'utf8'))};`;
				}
				return null;
			},
		},
	],
});
const { output } = await ui.generate({ format: 'esm', codeSplitting: false, sourcemap: false });
await ui.close();
const chunk = output.find((o) => o.type === 'chunk' && o.isEntry);
if (!chunk) throw new Error('rolldown produced no entry chunk');
for (const id of chunk.moduleIds) if (id.startsWith('/')) inputs.add(id);
if (process.env.VIBEBOX_UI_SIZES) for (const [id, m] of Object.entries(chunk.modules).sort((a, b) => b[1].renderedLength - a[1].renderedLength).slice(0, 25)) console.log(m.renderedLength, id);

// pass 2: the page's stylesheets. Vite emits the CSS of a page in module evaluation order (a
// module's imports first, depth first, in source order), so walk the desktop entry's graph the
// same way and keep each sheet the first time it is reached.
const sheets = [];
const cssEntry = join(here, 'css-entry.ts');
const graph = await rolldown({
	input: cssEntry,
	platform: 'browser',
	logLevel: 'silent',
	treeshake: false,
	plugins: [
		{
			name: 'css-order',
			async resolveId(id, importer, opts) {
				if (/\.(wasm|png|svg|jpg|gif|woff2?)(\?.*)?$/.test(id) || /\?(url|worker|raw|capture)/.test(id)) return `\0asset:${id}`;
				if (isCss(id)) {
					const r = await this.resolve(id.replace(/\?.*$/, ''), importer, opts);
					// a .js id: rolldown refuses to load anything named .css
					return r ? { id: `\0css:${r.id}.js`, moduleSideEffects: true } : null;
				}
				return null;
			},
			load(id) {
				if (id.startsWith('\0asset:')) return 'export default "";';
				if (id.startsWith('\0css:')) return 'export {};';
				return null;
			},
			buildEnd() {
				const seen = new Set();
				const walk = (id) => {
					if (seen.has(id)) return;
					seen.add(id);
					const info = this.getModuleInfo(id);
					if (!info) return;
					for (const dep of info.importedIds) walk(dep);
					if (id.startsWith('\0css:')) sheets.push(id.slice(5, -3));
				};
				walk(cssEntry);
			},
		},
	],
});
// rolldown builds lazily: generate runs the graph (and buildEnd), the output is not used
await graph.generate({ format: 'esm', codeSplitting: false });
await graph.close();

// root-relative url()s already name files under public/, which is the document root natively too;
// a relative url() names a file beside its stylesheet, which the page build would have copied
// relative @imports are inlined, as the page build does, since the bundled sheet lives elsewhere.
// vibe-html resolves every url() under the document root (public/), as the site serves it, so a
// url() relative to a stylesheet in src/ would point nowhere: there is none today, and the bundle
// refuses one rather than drawing without it.
const sheetText = (file) => {
	inputs.add(file);
	const text = readFileSync(file, 'utf8').replace(/@import\s+(['"])(\.{1,2}\/[^'"]+)\1\s*;/g, (_m, _q, rel) => sheetText(resolve(dirname(file), rel)));
	const rel = /url\(\s*['"]?\.{1,2}\//.exec(text);
	if (rel) throw new Error(`${relative(repo, file)}: a relative url() (${rel[0]}...) has no file under public/ natively`);
	return text;
};
const css = [...sheets, ...rawSheets].map((file) => `/* ${relative(repo, file)} */\n${sheetText(file)}`).join('\n');

// write then rename, so a vibebox reading mid-rebuild never sees half a file
const put = (name, text) => {
	const tmp = join(out, `${name}.${process.pid}`);
	writeFileSync(tmp, text);
	renameSync(tmp, join(out, name));
};
put('vibebox-ui.mjs', chunk.code);
put('vibebox-ui.css', css);
put('inputs.txt', [...inputs].sort().join('\n') + '\n');
console.log(
	`bundled ${chunk.moduleIds.length} modules (${(chunk.code.length / 1e6).toFixed(2)} MB) and ${sheets.length} stylesheets (${(css.length / 1e6).toFixed(2)} MB) in ${(performance.now() - t0).toFixed(0)} ms`
);
