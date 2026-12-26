#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function realpathSafe(p) {
	try {
		return realpathSync(p);
	} catch {
		return resolve(p);
	}
}

function isExecutableFile(p) {
	try {
		if (!statSync(p).isFile()) return false;
		if (process.platform !== 'win32') {
			accessSync(p, constants.X_OK);
		}
		return true;
	} catch {
		return false;
	}
}

function resolveVibeboxBinary() {
	const selfPath = realpathSafe(fileURLToPath(import.meta.url));
	const pathValue = process.env.PATH || '';
	const dirs = pathValue.split(delimiter).filter(Boolean);
	const names = process.platform === 'win32'
		? ['vibebox.exe', 'vibebox.cmd', 'vibebox.bat', 'vibebox']
		: ['vibebox'];

	for (const dir of dirs) {
		for (const name of names) {
			const candidate = join(dir, name);
			if (!isExecutableFile(candidate)) continue;
			if (realpathSafe(candidate) === selfPath) continue;
			return candidate;
		}
	}
	return null;
}

const args = process.argv.slice(2);
const binaryPath = resolveVibeboxBinary();
if (!binaryPath) {
	console.error('vibebox binary not found on PATH.');
	console.error('Install it with: curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh');
	process.exit(1);
}

const res = spawnSync(binaryPath, args, { stdio: 'inherit' });
if (res.error) {
	if (res.error.code === 'ENOENT') {
		console.error('vibebox binary not found on PATH.');
		console.error('Install it with: curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh');
	} else {
		console.error(`Failed to run vibebox: ${res.error.message}`);
	}
	process.exit(1);
}
if (res.signal) {
	const sigNum = os.constants.signals[res.signal];
	process.exit(typeof sigNum === 'number' ? 128 + sigNum : 1);
}
process.exit(res.status ?? 1);
