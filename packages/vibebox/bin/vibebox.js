#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import {
	accessSync,
	closeSync,
	constants,
	openSync,
	readSync,
	realpathSync,
	statSync,
} from 'node:fs';
import os from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_SHIM_DEPTH = 1;
const SHIM_PROBE_BYTES = 4096;
const UNSAFE_CMD_CHARS = /[\r\n\0&|<>^%!"]/;

function realpathSafe(p) {
	try {
		return realpathSync(p);
	} catch {
		return resolve(p);
	}
}

function normalizePathForCompare(p) {
	const resolved = realpathSafe(p);
	return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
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

function isVibeboxNodeShim(p) {
	let fd;
	try {
		fd = openSync(p, 'r');
		const buf = Buffer.allocUnsafe(SHIM_PROBE_BYTES);
		const bytesRead = readSync(fd, buf, 0, SHIM_PROBE_BYTES, 0);
		if (bytesRead === 0) return false;
		const head = buf.subarray(0, bytesRead).toString('utf8');
		if (isWindowsCmdWrapper(p)) {
			// Skip npm/pnpm/yarn/bun generated .cmd/.bat shims that invoke this JS launcher.
			return /\bvibebox\.js\b/i.test(head);
		}
		if (!/^#![^\r\n]*\bnode\b/.test(head)) return false;
		return head.includes('VIBEBOX_SHIM_DEPTH') || head.includes('resolveVibeboxBinary');
	} catch {
		return false;
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// Ignore close errors during probing.
			}
		}
	}
}

function isWindowsCmdWrapper(p) {
	return process.platform === 'win32' && /\.(cmd|bat)$/i.test(p);
}

function quoteCmdArg(value) {
	if (UNSAFE_CMD_CHARS.test(value)) {
		throw new Error('Unsafe metacharacter in argument for Windows command wrapper.');
	}
	if (value.length === 0 || /\s/.test(value)) {
		return `"${value}"`;
	}
	return value;
}

function getShimDepth() {
	const raw = process.env.VIBEBOX_SHIM_DEPTH;
	if (raw === undefined || raw === '') return 0;
	if (!/^\d+$/.test(raw)) return Number.POSITIVE_INFINITY;
	return Number.parseInt(raw, 10);
}

function resolveVibeboxBinary() {
	const selfPath = normalizePathForCompare(fileURLToPath(import.meta.url));
	const pathValue = process.env.PATH || '';
	const dirs = pathValue
		.split(delimiter)
		.map((d) => (process.platform === 'win32' ? d.replace(/^"(.*)"$/, '$1') : d))
		.filter(Boolean);
	const names = process.platform === 'win32'
		? ['vibebox.exe', 'vibebox.com', 'vibebox.cmd', 'vibebox.bat']
		: ['vibebox'];

	for (const dir of dirs) {
		for (const name of names) {
			const candidate = join(dir, name);
			if (!isExecutableFile(candidate)) continue;
			if (normalizePathForCompare(candidate) === selfPath) continue;
			if (isVibeboxNodeShim(candidate)) continue;
			return candidate;
		}
	}
	return null;
}

const shimDepth = getShimDepth();
if (!Number.isFinite(shimDepth) || shimDepth >= MAX_SHIM_DEPTH) {
	console.error(`Recursive vibebox shim invocation detected (VIBEBOX_SHIM_DEPTH=${process.env.VIBEBOX_SHIM_DEPTH}).`);
	console.error('Install the real vibebox binary with: curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh');
	process.exit(1);
}

const args = process.argv.slice(2);
const binaryPath = resolveVibeboxBinary();
if (!binaryPath) {
	console.error('vibebox binary not found on PATH.');
	console.error('Install it with: curl -fsSL https://vibeos.fracit.al/vibebox/install.sh | sh');
	process.exit(1);
}

let command = binaryPath;
let spawnArgs = args;
const spawnOptions = {
	stdio: 'inherit',
	env: {
		...process.env,
		VIBEBOX_SHIM_DEPTH: String(shimDepth + 1),
	},
};

if (isWindowsCmdWrapper(binaryPath)) {
	try {
		const quotedCmd = quoteCmdArg(binaryPath);
		const quotedArgs = args.map(quoteCmdArg);
		const cmdLine = [quotedCmd, ...quotedArgs].join(' ');
		command = process.env.ComSpec || process.env.COMSPEC || 'cmd.exe';
		spawnArgs = ['/d', '/s', '/c', `"${cmdLine}"`];
		spawnOptions.shell = false;
		spawnOptions.windowsVerbatimArguments = true;
	} catch (err) {
		console.error(`Refusing to run Windows command wrapper: ${err.message}`);
		process.exit(1);
	}
}

const res = spawnSync(command, spawnArgs, spawnOptions);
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
