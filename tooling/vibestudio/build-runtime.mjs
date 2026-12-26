#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const viteBin = path.join(repoRoot, 'node_modules/vite/bin/vite.js');
const configPath = path.join(here, 'vite.config.mjs');
const outDir = path.join(repoRoot, 'dist/vibestudio-runtime');

for (const target of ['entry', 'worker']) {
	const result = spawnSync(process.execPath, [viteBin, 'build', '--config', configPath], {
		cwd: repoRoot,
		env: { ...process.env, VIBESTUDIO_BUILD_TARGET: target },
		stdio: 'inherit',
	});
	if (result.status !== 0) {
		process.exit(result.status ?? 1);
	}
}

for (const file of ['vibestudio-runtime.js', 'vibestudio-worker.js', 'vibestudio-runtime.css']) {
	const full = path.join(outDir, file);
	const st = fs.statSync(full);
	console.log(`${full} (${st.size} bytes)`);
}
