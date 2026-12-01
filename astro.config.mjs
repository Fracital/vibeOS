import { readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { buildCommits } from './tooling/build-commits.mjs';

// Build variants (docs/BUILD_VARIANTS.md). VIBEOS_VARIANT=full (the default)
// builds dist/ with the native wasm XFCE runtimes staged in public/native/.
// VIBEOS_VARIANT=lite builds dist-lite/ without them: /native/ and its
// _headers rules are removed from the output and the client gets
// __VIBEOS_NATIVE__ = false (src/dom/variant.ts), which drops the native menu
// entries. Both variants stay cross-origin isolated, because the browser
// kernel (Terminal, file manager, desktop icons) needs SharedArrayBuffer.
const variant = process.env.VIBEOS_VARIANT || 'full';
if(variant !== 'full' && variant !== 'lite')throw new Error(`VIBEOS_VARIANT must be full or lite, got ${variant}`);
const nativeEnabled = variant === 'full';
const pixopsModule = /\/src\/vgtk\/theme\/(?:pixbufPaint|pixops)\.ts$/;
// The TypeScript text stack (Pango, HarfBuzz, FreeType, fontconfig, FriBidi,
// Cairo and the rasterizers over them) is a closed import graph. Under estrogen's
// bytecode VM it blocked the page for up to 10.7 s when About opened at 2x
// (2026-12-01, against 43 ms for the wasm text module), so it takes the
// literal pool like the pixbuf modules.
const textModule = /\/src\/vgtk\/theme\/(?:(?:pango|harfbuzz|freetype|fontconfig|fribidi|cairo)\/[^/]+|textRasterizer|textRasterizerTs|cairoRasterizerTs|fontDescription|textBackend)\.ts$/;

// only the two self-contained pixbuf modules may take the literal-pool path.
// the final protected asset still gets its content hash in protect-build.
const pixopsChunk = {
	name: 'vibeos-pixops-chunk-boundary',
	generateBundle(_options, bundle) {
		if(this.environment.name !== 'client')return;
		const chunk = bundle['_astro/vgtk-pixops.js'];
		if(!chunk || chunk.type !== 'chunk' || chunk.imports.length || chunk.dynamicImports.length ||
			(Object.keys(chunk.modules).length !== 2 || Object.keys(chunk.modules).some(id => !pixopsModule.test(id)))){
			throw Error('Unexpected module or dependency in vgtk-pixops chunk');
		}
		// The text chunk may import only rolldown's runtime helpers, which
		// import nothing: an import back into the desktop chunk would make the
		// chunk graph cyclic, and final-byte hashes need it acyclic.
		const text = bundle['_astro/vgtk-text.js'];
		const runtimeOnly = imports => imports.every(name => {
			const dep = bundle[name];
			return /^_astro\/rolldown-runtime\.[^/]+\.js$/.test(name) && dep?.type === 'chunk' && !dep.imports.length && !dep.dynamicImports.length;
		});
		if(!text || text.type !== 'chunk' || !runtimeOnly(text.imports) || text.dynamicImports.length ||
			!Object.keys(text.modules).length || Object.keys(text.modules).some(id => !textModule.test(id))){
			const foreign = text ? Object.keys(text.modules).filter(id => !textModule.test(id)) : [];
			throw Error(`Unexpected module or dependency in vgtk-text chunk: imports ${JSON.stringify(text?.imports)}, dynamic ${JSON.stringify(text?.dynamicImports)}, foreign modules ${JSON.stringify(foreign)}`);
		}
	},
};

// remove the _headers rules (with their leading comments) for /native/ paths
const withoutNativeRules = (text) => text
	.split(/\n{2,}/)
	.filter((block) => !block.split('\n').some((line) => /^\/native\//.test(line)))
	.join('\n\n')
	.replace(/\n*$/, '\n');

const liteOutput = {
	name: 'vibeos-lite-output',
	hooks: {
		'astro:build:done': async ({dir, logger}) => {
			if(nativeEnabled)return;
			const out = fileURLToPath(dir);
			await rm(`${out}/native`, {recursive: true, force: true});
			const headers = `${out}/_headers`;
			await writeFile(headers, withoutNativeRules(await readFile(headers, 'utf8')));
			logger.info('lite build: removed /native/ and its _headers rules');
		},
	},
};

export default defineConfig({
	output: 'static',
	outDir: nativeEnabled ? './dist' : './dist-lite',
	integrations: [liteOutput],
	devToolbar: {
		enabled: false,
	},
	build: {
		format: 'file',
	},
	server: {
		headers: {
			'Cross-Origin-Opener-Policy': 'same-origin',
			'Cross-Origin-Embedder-Policy': 'credentialless',
		},
	},
	vite: {
		// Final-byte hashes require an acyclic chunk graph. The page's lazy
		// chunks import its entry back, so keep those modules in one chunk.
		// Worker entrypoints and emitted binary assets remain separate.
		build: {rolldownOptions: {output: {codeSplitting: false}}},
		environments: {
			client: {
				build: {
					rolldownOptions: {
						output: {
							codeSplitting: {
								groups: [
									{name: 'vgtk-pixops', test: pixopsModule, priority: 1},
									{name: 'vgtk-text', test: textModule, priority: 1},
									{name: 'desktop', test: id => !pixopsModule.test(id) && !textModule.test(id)},
								],
							},
							chunkFileNames: chunk => chunk.name === 'vgtk-pixops' || chunk.name === 'vgtk-text' ? `_astro/${chunk.name}.js` : '_astro/[name].[hash].js',
						},
					},
				},
			},
		},
		define: {
			__VIBEOS_NATIVE__: JSON.stringify(nativeEnabled),
			__VIBEOS_COMMITS__: JSON.stringify(buildCommits()),
			// the site is never the embedded desktop (src/dom/embed.ts, docs/EMBED.md)
			__VIBEOS_EMBED__: 'false',
		},
		plugins: [pixopsChunk, {
			name: 'vibeos-cross-origin-isolation',
			configureServer(server) {
				server.middlewares.use((_request, response, next) => {
					response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
					response.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
					next();
				});
			},
			configurePreviewServer(server) {
				server.middlewares.use((_request, response, next) => {
					response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
					response.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
					next();
				});
			},
		}],
		server: {
			headers: {
				'Cross-Origin-Opener-Policy': 'same-origin',
				'Cross-Origin-Embedder-Policy': 'credentialless',
			},
		},
	},
});
