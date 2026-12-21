import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { buildCommits } from './tooling/build-commits.mjs';
import { vibeKernelHmrPlugin } from './tooling/vite-kernel-hmr.mjs';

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

// Per-port chunk boundary. src/vgtk/platform/registry.ts loads these with
// import.meta.glob('../../xfce/**/port.ts'), so each is a dynamic entry point.
// Without an explicit group they fall into the catch-all desktop group below,
// which brings every port's dependency chain (fastfetch logo data alone is
// 574 KB of source; thunar's Unicode tables are 107 KB) into the main module
// the page loads at boot. A port's own tree matches its directory under
// src/xfce/, which keeps shared helpers (src/vgtk/*, src/userland/*) in the
// desktop chunk where every port reaches them.
// screenshooter is kept in the desktop chunk: its port statically imports
// several src/dom/ modules (clipboardPage, clipboardStore, wmHost,
// xfwmBehavior, screenshotSnapshot) that rolldown leaves in the main chunk
// instead of duplicating, which makes the port chunk import back into main
// and breaks the acyclic chunk-graph invariant that tooling/immutable-assets
// dependencyOrder relies on for stable final-byte hashes.
const portModule = /\/src\/xfce\/(?!screenshooter\/|fastfetch\/(?:tests|tools)\/|.+\/tests\/|.+\/tools\/)[^/]+\//;
// Electron runtime (src/electron/*) and isomorphic-git are lazy-loaded only
// when an Electron app (VS Code, Vesktop) or git is launched. Keep them out of
// the initial boot bundle. Entry-only modules (index.astro, desktop.ts,
// apps.ts) stay in e.[hash].js while shared runtime modules live in d.[hash].js
// so electron -> d.[hash].js and e.[hash].js -> electron -> d.[hash].js stay
// strictly acyclic for tooling/immutable-assets dependencyOrder.
const electronModule = /\/src\/electron\/(?!wispNet\.ts$)/;
const stompRealmAdapterModule = /\/src\/runtime\/stompRealmAdapter\.ts$/;
const stompRealmCoreModule = /\/src\/runtime\/stompRealmCore\.ts$/;
const stompViewportModule = /\/src\/runtime\/stompViewport\.ts$/;
const gitModule = /\/node_modules\/isomorphic-git\//;
const entryOnlyModule = /(?:\/src\/pages\/index\.astro|\/src\/dom\/(?:desktop|apps)\.ts$)/;
// Separate-origin vibeDOS host page and emulator runtime stay out of the main
// desktop chunk; vibeDosProtocol.ts is a tiny zero-dep leaf shared by both, and
// brotliDecode lives in its own lazy chunk so desktop does not pull in vibedos-host.
const vibeDosBrotliModule = /\/src\/dos\/(?:brotliDecode(?:\.ts|Vendor\.js)|vibeHot\.ts|kernelHmr\.ts)$/;
const vibeDosHostModule = /(?:\/src\/pages\/vibedos-host\.astro|\/src\/dom\/vibebox\/vibeDos(?:Host|GpuWorker)\.ts$|\/src\/dos\/(?!brotliDecode(?:\.ts|Vendor\.js)$|vibeHot\.ts$|kernelHmr\.ts$))/;
const vibeDosProtocolModule = /\/src\/dom\/vibebox\/vibeDosProtocol\.ts$/;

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
			return /^_astro\/(?:rolldown-runtime|r)\.[^/]+\.js$/.test(name) && dep?.type === 'chunk' && !dep.imports.length && !dep.dynamicImports.length;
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

// Inject <link rel=modulepreload> for the entry chunk and the two depth-two
// imports (rolldown-runtime, vgtk-text) the main module always needs, into
// dist/index.html's head. The names here are the vite-emitted ones; later
// tooling/protect-build.mjs rewrites them to the final content-addressed
// names along with every other _astro reference in the HTML. Measured cold
// loads pointed at this chunk graph (fast-boot 2026-12-01): the main module
// is 2.87 MB and ends at ~400 ms, and rolldown/vgtk-text start only once it
// parses; preloading them in the head saves one dependency-discovery hop.
// vgtk-pixops is also a depth-two import but it is tiny (17 KB) and never
// gates boot, so it is not hinted here.
const preloadHints = {
	name: 'vibeos-preload-hints',
	hooks: {
		'astro:build:done': async ({dir, logger}) => {
			const out = fileURLToPath(dir);
			const astroDir = `${out}/_astro`;
			const indexPath = `${out}/index.html`;
			let files;
			try {
				files = await readdir(astroDir);
			} catch {
				return;
			}
			const find = (prefix, ext) => files.find(name => name.startsWith(prefix) && name.endsWith(ext));
			const entry = find('e.', '.js') ?? find('index.astro_astro_type_script_index_0_lang', '.js');
			const desktopCore = find('d.', '.js');
			const rolldown = find('r.', '.js') ?? find('rolldown-runtime', '.js');
			const vgtkText = 'vgtk-text.js';
			const hints = [];
			if(entry)hints.push(`<link rel="modulepreload" href="/_astro/${entry}">`);
			if(desktopCore)hints.push(`<link rel="modulepreload" href="/_astro/${desktopCore}">`);
			if(rolldown)hints.push(`<link rel="modulepreload" href="/_astro/${rolldown}">`);
			if(files.includes(vgtkText))hints.push(`<link rel="modulepreload" href="/_astro/${vgtkText}">`);
			if(nativeEnabled){
				// Boot-critical native fetch, placeholder /native/session/ URL
				// that tooling/version-native.mjs rewrites to the versioned
				// /native/v/<hash>/ one after it stamps the deployment.
				// rootfs-light.json and rootfs-light.data.gz are already fetched
				// earlier in <head> by the inline script in index.astro (preloading
				// them after the inline script caused duplicate fetches and unused-
				// preload warnings). native-port-boot.mjs is only imported inside
				// the Web Worker, so a document preload can never match it.
				// programs.json is intentionally not preloaded because kernel.ts
				// fetches it with credentials: 'omit' and no-cache.
				hints.push('<link rel="preload" as="fetch" crossorigin="anonymous" href="/native/session/apps-catalog.json">');
				// Preload the two always-booted shell port chunks as ES modules so
				// they match dynamic import() in registry.ts with no preload warnings.
				if(files.includes('xfce-panel.js'))hints.push('<link rel="modulepreload" href="/_astro/xfce-panel.js">');
				if(files.includes('xfce-xfdesktop.js'))hints.push('<link rel="modulepreload" href="/_astro/xfce-xfdesktop.js">');
			}
			if(!hints.length)return;
			const html = await readFile(indexPath, 'utf8');
			const marker = '</head>';
			if(!html.includes(marker))throw Error('vibeos-preload-hints: no </head> in dist index.html');
			await writeFile(indexPath, html.replace(marker, hints.join('') + marker));
			logger.info(`preload hints: injected ${hints.length} <link> tag(s) into ${indexPath}`);
		},
	},
};

export default defineConfig({
	output: 'static',
	outDir: nativeEnabled ? './dist' : './dist-lite',
	integrations: [preloadHints, liteOutput],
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
			'Cross-Origin-Resource-Policy': 'cross-origin',
			'Origin-Agent-Cluster': '?1',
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
									{name: 'vgtk-pixops', test: pixopsModule, priority: 3},
									{name: 'vgtk-text', test: textModule, priority: 3},
									// one per-port chunk, matched by its src/xfce/<port>/ directory
									{
										name: id => {
											const m = /\/src\/xfce\/([^/]+)\//.exec(id);
											return m ? `xfce-${m[1]}` : 'xfce';
										},
										test: portModule,
										priority: 3,
									},
									{name: 'git', test: gitModule, priority: 3},
									{name: 'vibedos-brotli', test: vibeDosBrotliModule, priority: 4},
									{name: 'vibedos-protocol', test: vibeDosProtocolModule, priority: 3},
									{name: 'vibedos-host', test: vibeDosHostModule, priority: 3},
									{
										name: 'desktop',
										test: id =>
											!pixopsModule.test(id) &&
											!textModule.test(id) &&
											!portModule.test(id) &&
											!electronModule.test(id) &&
											!stompRealmAdapterModule.test(id) &&
											!stompRealmCoreModule.test(id) &&
											!stompViewportModule.test(id) &&
											!gitModule.test(id) &&
											!vibeDosBrotliModule.test(id) &&
											!vibeDosHostModule.test(id) &&
											!vibeDosProtocolModule.test(id) &&
											!entryOnlyModule.test(id),
										priority: 2,
									},
									{name: 'stomp-realm-core', test: stompRealmCoreModule, priority: 3},
									{name: 'stomp-viewport', test: stompViewportModule, priority: 3},
									{name: 'stomp-realm-adapter', test: stompRealmAdapterModule, priority: 3},
									{name: 'electron', test: electronModule, priority: 1},
								],
							},
							entryFileNames: chunk =>
								chunk.facadeModuleId && /\/src\/pages\/vibedos-host\.astro/.test(chunk.facadeModuleId)
									? '_astro/vh.[hash].js'
									: '_astro/e.[hash].js',
							chunkFileNames: chunk =>
								chunk.name === 'vgtk-pixops' ||
								chunk.name === 'vgtk-text' ||
								chunk.name === 'xfce-panel' ||
								chunk.name === 'xfce-xfdesktop' ||
								chunk.name === 'xfce-notifyd' ||
								chunk.name === 'xfce-session'
									? `_astro/${chunk.name}.js`
									: chunk.name === 'desktop'
										? '_astro/d.[hash].js'
										: chunk.name === 'rolldown-runtime'
											? '_astro/r.[hash].js'
											: '_astro/c.[hash].js',
							assetFileNames: asset => asset.names?.some(n => n.startsWith('vibeos-kfs.')) ? '_astro/[name].[hash][extname]' : '_astro/a.[hash][extname]',
						},
					},
				},
			},
		},
		define: {
			__VIBEOS_NATIVE__: JSON.stringify(nativeEnabled),
			__VIBEOS_COMMITS__: JSON.stringify(buildCommits()),
			__VIBEOS_BUILD_TIME__: JSON.stringify(Date.now()),
			// the site is never the embedded desktop (src/dom/embed.ts, docs/EMBED.md)
			__VIBEOS_EMBED__: 'false',
			__VIBEOS_DEV_RELAY__: JSON.stringify(process.env.VIBEOS_DEV_RELAY || ''),
		},
		plugins: [pixopsChunk, vibeKernelHmrPlugin(), {
			name: 'vibeos-cross-origin-isolation',
			configureServer(server) {
				server.middlewares.use((request, response, next) => {
					response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
					response.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
					response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
					response.setHeader('Origin-Agent-Cluster', '?1');
					const pathname = (request.url ?? '').split('?', 1)[0];
					if (/^\/vibedos-states\/[^/]+\.vds\.br$/.test(pathname)) {
						response.setHeader('Content-Type', 'application/octet-stream');
					}
					next();
				});
			},
			configurePreviewServer(server) {
				server.middlewares.use((request, response, next) => {
					response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
					response.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
					response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
					response.setHeader('Origin-Agent-Cluster', '?1');
					const pathname = (request.url ?? '').split('?', 1)[0];
					if (/^\/vibedos-states\/[^/]+\.vds\.br$/.test(pathname)) {
						response.setHeader('Content-Type', 'application/octet-stream');
					}
					next();
				});
			},
		}],
		server: {
			headers: {
				'Cross-Origin-Opener-Policy': 'same-origin',
				'Cross-Origin-Embedder-Policy': 'credentialless',
				'Cross-Origin-Resource-Policy': 'cross-origin',
				'Origin-Agent-Cluster': '?1',
			},
		},
	},
});
