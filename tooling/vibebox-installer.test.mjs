import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const repoRoot = resolve(import.meta.dirname, '..');
const publicDir = join(repoRoot, 'public');

const SH_PATHS = [
	'public/vibebox/install.sh',
	'public/install.sh',
	'public/vibebox.sh',
	'public/vibedos.sh',
	'public/vibeos.sh',
	'public/vibedos/install.sh',
	'public/vibeos/install.sh',
];

const PS1_PATHS = [
	'public/vibebox/install.ps1',
	'public/install.ps1',
	'public/vibebox.ps1',
	'public/vibedos.ps1',
	'public/vibeos.ps1',
	'public/vibedos/install.ps1',
	'public/vibeos/install.ps1',
];

const CMD_PATHS = [
	'public/vibebox/install.cmd',
	'public/install.cmd',
	'public/vibebox.cmd',
	'public/vibedos.cmd',
	'public/vibeos.cmd',
	'public/vibedos/install.cmd',
	'public/vibeos/install.cmd',
];

function startStaticServer(rootDir) {
	return new Promise((resolvePromise) => {
		const server = http.createServer((req, res) => {
			const cleanUrl = (req.url || '/').split('?')[0];
			const rel = cleanUrl.replace(/^\/+/, '');
			const filePath = resolve(rootDir, rel);
			if (!filePath.startsWith(rootDir) || !existsSync(filePath) || !statSync(filePath).isFile()) {
				res.writeHead(404);
				res.end('Not Found');
				return;
			}
			res.writeHead(200);
			res.end(readFileSync(filePath));
		});
		server.listen(0, '127.0.0.1', () => {
			const addr = server.address();
			resolvePromise({ server, url: `http://127.0.0.1:${addr.port}` });
		});
	});
}

test('all .sh, .ps1, and .cmd installer aliases are synced and carry zero canary literals', () => {
	for (const group of [SH_PATHS, PS1_PATHS, CMD_PATHS]) {
		const canonical = readFileSync(join(repoRoot, group[0]), 'utf8');
		assert.equal(canonical.includes('fracit' + '.al'), false, `${group[0]} contains canary domain`);
		for (const rel of group) {
			const full = join(repoRoot, rel);
			assert.equal(existsSync(full), true, `missing alias ${rel}`);
			assert.equal(readFileSync(full, 'utf8'), canonical, `alias ${rel} drifted from ${group[0]}`);
		}
	}
});

test('POSIX installer passes sh -n and dash -n syntax checks', () => {
	const shFile = join(repoRoot, 'public/vibebox/install.sh');
	for (const shell of ['sh', 'dash']) {
		const probe = spawnSync('sh', ['-c', `command -v ${shell}`], { encoding: 'utf8' });
		if (probe.status !== 0) continue;
		const res = spawnSync(shell, ['-n', shFile], { encoding: 'utf8' });
		assert.equal(res.status, 0, `${shell} -n failed: ${res.stderr}`);
	}
});

test('PowerShell and CMD installers satisfy static integrity checks', () => {
	const psText = readFileSync(join(repoRoot, 'public/vibebox/install.ps1'), 'utf8');
	let depth = 0;
	for (const ch of psText) {
		if (ch === '{') depth++;
		else if (ch === '}') depth--;
		assert.ok(depth >= 0, 'unmatched closing brace in install.ps1');
	}
	assert.equal(depth, 0, 'unclosed brace in install.ps1');
	for (const token of ['SecurityProtocolType]::Tls12', 'Get-FileHash', 'Expand-Archive', 'vibedos', 'vibeos', 'vibebox']) {
		assert.ok(psText.includes(token), `install.ps1 missing ${token}`);
	}

	const cmdText = readFileSync(join(repoRoot, 'public/vibebox/install.cmd'), 'utf8');
	assert.ok(cmdText.startsWith('@echo off'), 'install.cmd must start with @echo off');
	assert.ok(cmdText.includes('pwsh') && cmdText.includes('powershell'), 'install.cmd must detect pwsh/powershell');
});

test('local HTTP install of vibedos.sh installs vibebox, vibedos, vibeos and uninstalls cleanly', async () => {
	const { server, url } = await startStaticServer(publicDir);
	const tmpPrefix = mkdtempSync(join(tmpdir(), 'vb-inst-test-'));
	try {
		await execFileAsync(
			'sh',
			[join(repoRoot, 'public/vibedos.sh'), '--base-url', url, '--prefix', tmpPrefix, '--no-service'],
			{ encoding: 'utf8' }
		);

		const binDir = join(tmpPrefix, 'bin');
		for (const name of ['vibebox', 'vibedos', 'vibeos']) {
			assert.equal(existsSync(join(binDir, name)), true, `${name} not installed`);
		}

		const vbVer = execFileSync(join(binDir, 'vibebox'), ['--version'], { encoding: 'utf8' }).trim();
		const vdVer = execFileSync(join(binDir, 'vibedos'), ['--version'], { encoding: 'utf8' }).trim();
		const voVer = execFileSync(join(binDir, 'vibeos'), ['--version'], { encoding: 'utf8' }).trim();
		assert.match(vbVer, /^vibebox \d+\.\d+\.\d+/);
		assert.match(vdVer, /^vibedos \d+\.\d+\.\d+/);
		assert.match(voVer, /^vibeos \d+\.\d+\.\d+/);

		const listOut = execFileSync(join(binDir, 'vibedos'), ['list'], { encoding: 'utf8' });
		assert.ok(listOut.includes('winxp') && listOut.includes('msdos'), 'vibedos list output missing presets');

		await execFileAsync(
			'sh',
			[join(repoRoot, 'public/vibeos.sh'), '--uninstall', '--prefix', tmpPrefix],
			{ encoding: 'utf8' }
		);
		for (const name of ['vibebox', 'vibedos', 'vibeos']) {
			assert.equal(existsSync(join(binDir, name)), false, `${name} left behind after --uninstall`);
		}
	} finally {
		server.closeAllConnections?.();
		server.close();
		rmSync(tmpPrefix, { recursive: true, force: true });
	}
});

test('POSIX installer detects macOS, Windows Git Bash, FreeBSD, and Linux aarch64 targets cleanly', () => {
	const cases = [
		{ unameS: 'Darwin', unameM: 'arm64', expected: 'darwin-arm64' },
		{ unameS: 'MINGW64_NT-10.0', unameM: 'x86_64', expected: 'windows-x86_64' },
		{ unameS: 'FreeBSD', unameM: 'amd64', expected: 'freebsd-x86_64' },
		{ unameS: 'Linux', unameM: 'aarch64', expected: 'linux-aarch64' },
	];
	for (const tc of cases) {
		const shimDir = mkdtempSync(join(tmpdir(), 'vb-uname-shim-'));
		try {
			const unamePath = join(shimDir, 'uname');
			writeFileSync(
				unamePath,
				`#!/bin/sh\ncase "$1" in -s) printf '%s\\n' "${tc.unameS}" ;; -m) printf '%s\\n' "${tc.unameM}" ;; *) printf '%s\\n' "${tc.unameS}" ;; esac\n`,
				'utf8'
			);
			chmodSync(unamePath, 0o755);
			const res = spawnSync(
				'sh',
				[join(repoRoot, 'public/vibebox/install.sh'), '--base-url', 'http://127.0.0.1:9', '--no-source-fallback'],
				{
					encoding: 'utf8',
					env: { ...process.env, PATH: `${shimDir}:${process.env.PATH}` },
				}
			);
			assert.notEqual(res.status, 0);
			assert.ok(
				res.stderr.includes(`no prebuilt archive found for ${tc.expected}`),
				`expected target ${tc.expected} in stderr, got: ${res.stderr}`
			);
		} finally {
			rmSync(shimDir, { recursive: true, force: true });
		}
	}
});
