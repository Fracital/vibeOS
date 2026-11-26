// Linux host interop smoke. Uses system libSM/ICE and the existing wasm
// smoke's C client, a private temporary Unix socket and private authority.
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { IceConnection, iceAuthority } from '../ice-layer.ts';
import { SmLayer } from '../sm-layer.ts';
import { XfsmManager } from '../xfsm-manager.ts';
import { ClientState } from '../xfsm-client.ts';

const dir = await mkdtemp(join(tmpdir(), 'vibeos-xsmp-'));
const path = join(dir, 'socket');
const authority = join(dir, 'authority');
const binary = join(dir, 'client');
const cookie = randomBytes(16);
const network = 'local/' + hostname() + ':' + path;
const quits = [];
const stored = [];
const manager = new XfsmManager({
	pid: process.pid,
	quit: type => quits.push(type),
	storeSession: props => stored.push(...props),
});
manager.signalStartupDone();
let connection;
let child;
let timeout;
let timer;
const server = createServer(socket => {
	connection = new IceConnection({
		send(bytes) { socket.write(bytes); },
		close() { socket.end(); },
		onData(fn) { socket.on('data', fn); return () => socket.off('data', fn); },
		onClose(fn) { socket.on('close', fn); return () => socket.off('close', fn); },
	}, new SmLayer(manager), hostname(), cookie);
});
try {
	const source = fileURLToPath(new URL('../../../../wasm/xfce/session-wasm/tests/xsmp-client.c', import.meta.url));
	const flags = execFileSync('pkg-config', ['--cflags', '--libs', 'sm', 'ice', 'glib-2.0'], { encoding: 'utf8' }).trim().split(/\s+/);
	execFileSync('cc', [source, '-o', binary, ...flags]);
	await new Promise((resolve, reject) => server.listen(path, resolve).on('error', reject));
	await writeFile(authority, iceAuthority(network, cookie, randomBytes(16)), { mode: 0o600 });
	child = spawn(binary, [], { env: { ...process.env, ICEAUTHORITY: authority, SESSION_MANAGER: network }, stdio: ['ignore', 'inherit', 'inherit'] });
	timeout = setTimeout(() => child.kill(), 10000);
	timer = setInterval(() => {
		const c = manager.runningClients[0];
		if (c?.state === ClientState.Idle && c.properties?.areUseful()) {
			clearInterval(timer);
			manager.saveYourselfGlobal({ saveType: 2, shutdown: true, interactStyle: 2, fast: false }, 'logout', true);
		}
	}, 20);
	const code = await new Promise((resolve, reject) => child.on('exit', resolve).on('error', reject));
	assert.equal(code, 0);
	assert.deepEqual(quits, ['logout']);
	assert.equal(stored[0].getString('Program'), binary);
	console.log('PASS libSM registration, properties, saves and Die');
} finally {
	clearInterval(timer);
	clearTimeout(timeout);
	if (child?.exitCode == null && child?.signalCode == null) child?.kill();
	connection?.close();
	manager.dispose();
	server.close();
	await rm(dir, { recursive: true, force: true });
}
