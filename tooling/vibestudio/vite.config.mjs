import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from '../../node_modules/vite/dist/node/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');

export default defineConfig({
	root: here,
	base: '/vibestudio-runtime/',
	resolve: {
		alias: {
			'/src': path.join(repoRoot, 'src'),
		},
	},
	build: {
		outDir: path.join(repoRoot, 'dist/vibestudio-runtime'),
		emptyOutDir: true,
		target: 'es2022',
		minify: true,
		sourcemap: false,
		cssCodeSplit: false,
		assetsInlineLimit: 0,
		lib: {
			entry: path.join(here, 'entry.ts'),
			name: 'VibeStudioRuntime',
			formats: ['es'],
			fileName: () => 'vibestudio-runtime.js',
			cssFileName: 'vibestudio-runtime',
		},
		rollupOptions: {
			output: {
				chunkFileNames: 'chunks/[name]-[hash].js',
				assetFileNames: (assetInfo) =>
					assetInfo.names?.[0]?.endsWith('.css')
						? 'vibestudio-runtime.css'
						: 'assets/[name]-[hash][extname]',
			},
		},
	},
});
