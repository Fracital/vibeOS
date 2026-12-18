#!/usr/bin/env node
// Canonical local dev and preview runner for vibeOS on top of holyWisp.
//
// Modes:
//   node tooling/dev-holywisp.mjs --bridge [--port 6001] [--host 127.0.0.1] [--upstream wss://wisp.baby/] [--map 198.18.0.10:80=127.0.0.1:4321]
//     Starts the transparent Wisp v1/v2 forwarding + virtual-IP local-socket bridge
//     (forwards external traffic to wss://wisp.baby/ / wss://holywisp.fracit.al/ while
//     mapping local TCP/UDP/Unix sockets onto real-looking routed IPs), then starts
//     `astro dev --host` with VIBEOS_DEV_RELAY pointing at it.
//
//   node tooling/dev-holywisp.mjs --relay [--port 6001] [--host 127.0.0.1]
//     Starts the native local holyWisp v2 server with direct IP, UDP, VLAN, loopback,
//     and private egress enabled, then starts `astro dev --host` with VIBEOS_DEV_RELAY.
//
//   node tooling/dev-holywisp.mjs --static [--port 8443] [--host 127.0.0.1]
//     Serves dist/ directly through holyWisp using deploy/etc/holywisp/sites-available/vibeos.conf
//     (COOP same-origin, COEP credentialless, CORP cross-origin, SPA fallback).
//
//   node tooling/dev-holywisp.mjs --check
//     Verifies the holywisp binary and config resolution without starting servers.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const option = (name, fallback) => {
	const index = argv.indexOf(name);
	return index !== -1 && argv[index + 1] != null ? argv[index + 1] : fallback;
};
const multiOption = (name) => {
	const out = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === name && argv[i + 1] != null) out.push(argv[++i]);
	}
	return out;
};

const mode = flag('--static') ? 'static' : flag('--relay') || flag('--native') ? 'relay' : 'bridge';
const checkOnly = flag('--check');
const host = option('--host', '127.0.0.1');
const port = option('--port', mode === 'static' ? '8443' : '6001');
const upstreams = multiOption('--upstream');
const maps = multiOption('--map');
const defaultNginxConfig = resolve(root, '../holyWisp/deploy/etc/holywisp/sites-available/vibeos.conf');
const nginxConfig = option('--nginx-config', process.env.HOLYWISP_NGINX_CONFIG || defaultNginxConfig);

function resolveHolyWispBinary() {
	const envBin = process.env.HOLYWISP_BIN?.trim();
	if (envBin && existsSync(envBin)) return envBin;

	const pathProbe = spawnSync('which', ['holywisp'], { encoding: 'utf8' });
	if (pathProbe.status === 0) {
		const found = pathProbe.stdout.trim();
		if (found && existsSync(found)) return found;
	}

	const candidates = [
		resolve(root, '../holyWisp/build/release/holywisp'),
		resolve(root, '../holyWisp/target/release/holywisp'),
		resolve(process.env.HOME || '', '.local/bin/holywisp'),
		'/usr/local/bin/holywisp',
	];
	for (const candidate of candidates) {
		if (candidate && existsSync(candidate)) return candidate;
	}
	return null;
}

const bin = mode === 'bridge' ? process.execPath : resolveHolyWispBinary();
if (!bin) {
	console.error(
		'dev-holywisp: holywisp binary not found. Set HOLYWISP_BIN or build /home/dev/src/holyWisp/build/release/holywisp.'
	);
	process.exit(1);
}

const bridgeScript = resolve(root, 'tooling/dev-holywisp-bridge.mjs');
const wispArgs =
	mode === 'bridge'
		? [
			bridgeScript,
			'--host', host,
			'--port', String(port),
			...upstreams.flatMap((u) => ['--upstream', u]),
			...maps.flatMap((m) => ['--map', m]),
		]
		: mode === 'static'
			? [
				'--host', host,
				'--port', String(port),
				'--nginx-config', nginxConfig,
				'--allow-direct-ip', 'on',
				'--allow-udp', 'on',
				'--vlan', 'on',
			]
			: [
				'--host', host,
				'--port', String(port),
				'--allow-direct-ip', 'on',
				'--allow-udp', 'on',
				'--vlan', 'on',
				'--allow-loopback', 'on',
				'--allow-private', 'on',
			];

if (mode === 'static' && !existsSync(nginxConfig)) {
	console.error(`dev-holywisp: nginx config not found at ${nginxConfig}`);
	process.exit(1);
}

const devRelayUrl = `ws://${host}:${port}/`;

if (checkOnly) {
	console.log(JSON.stringify({
		ok: true,
		mode,
		binary: bin,
		args: wispArgs,
		devRelayUrl,
		nginxConfig: mode === 'static' ? nginxConfig : null,
	}, null, 2));
	process.exit(0);
}

const children = [];
let shuttingDown = false;

function shutdown(code = 0) {
	if (shuttingDown) return;
	shuttingDown = true;
	for (const child of children) {
		if (!child.killed) {
			try {
				child.kill('SIGTERM');
			} catch {
				// Child already exited.
			}
		}
	}
	setTimeout(() => process.exit(code), 150).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log(`dev-holywisp: starting ${bin} ${wispArgs.join(' ')}`);
const wispProc = spawn(bin, wispArgs, { cwd: root, stdio: 'inherit' });
children.push(wispProc);

wispProc.on('exit', (code, signal) => {
	if (!shuttingDown) {
		console.error(`dev-holywisp: holywisp exited (${signal ?? code})`);
		shutdown(code ?? 1);
	}
});

if (mode === 'relay' || mode === 'bridge') {
	console.log(`dev-holywisp: starting astro dev with VIBEOS_DEV_RELAY=${devRelayUrl}`);
	const astroProc = spawn('npm', ['run', 'dev'], {
		cwd: root,
		stdio: 'inherit',
		env: { ...process.env, VIBEOS_DEV_RELAY: devRelayUrl },
	});
	children.push(astroProc);
	astroProc.on('exit', (code, signal) => {
		if (!shuttingDown) {
			console.error(`dev-holywisp: astro dev exited (${signal ?? code})`);
			shutdown(code ?? 1);
		}
	});
}
