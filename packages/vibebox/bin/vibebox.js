#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const args = process.argv.slice(2);
const res = spawnSync('vibebox', args, { stdio: 'inherit' });
if (res.error && res.error.code === 'ENOENT') {
	console.error('vibebox binary not found on PATH.');
	console.error('Install it with: curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh');
	process.exit(1);
}
process.exit(res.status ?? 0);
