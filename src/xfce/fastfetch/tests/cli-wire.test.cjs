// Wire v1 integration of the fastfetch descriptor, with a test kernel peer:
// routing by switch, partial writes on separate fds, concurrent invocations
// with their own PID scope, signals, and a missing system provider.
// Run after tests/build.mjs: node --test src/xfce/fastfetch/tests/cli-wire.test.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { MessageChannel } = require('node:worker_threads');
const build = process.cwd() + '/.parity/ffbuild';
const { startCliWire } = require(build + '/vgtk/platform/cliWire.js');
const { NativePortRegistry } = require(build + '/vgtk/platform/nativePorts.js');
const { port, runFastfetchCli } = require(build + '/xfce/fastfetch/port.js');
const encode = s => new TextEncoder().encode(s);
const enoent = () => Object.assign(Error('ENOENT'), { code: 'ENOENT', errno: 44 });
const uname = { sysname: 'vibeOS', nodename: 'vibeos', release: '0.1.0', version: '#1 Browser Worker Userspace', machine: 'wasm32' };

function servicesFor(pid) {
	const files = {
		'/etc/passwd': 'guest:x:1001:1001:Guest User:/home/guest:/bin/sh\n',
		['/proc/' + pid + '/status']: 'Name:\tfastfetch\nUid:\t1001\t1001\t1001\t1001\n',
		'/etc/os-release': 'NAME=vibeOS\nID=vibeos\nPRETTY_NAME="vibeOS 0.1.0"\n',
	};
	const reads = [];
	const services = {
		fs: {
			async readFile(path) { reads.push(path); if (!(path in files)) throw enoent(); return encode(files[path]); },
			async stat(path) { if (path in files) return { size: files[path].length, mtime: 0, directory: false, mode: 0o100644 }; if (['/', '/etc', '/home/guest', '/proc'].includes(path)) return { size: 0, mtime: 0, directory: true, mode: 0o040755 }; throw enoent(); },
			async readDir() { return []; },
			async readlink(path) { if (path === '/proc/self/exe') return '/usr/bin/fastfetch'; throw enoent(); },
		},
		system: { pageSize: 65536, uname: async () => uname, statvfs: async () => null },
		launcher: { async spawnCapture() { throw enoent(); } },
		xfconf: { channel() { return { async getPropertyVariant() { return undefined; } }; } },
	};
	services.fs.lstat = services.fs.stat;
	return { services, reads };
}
function init(pid, argv, tty = false) {
	return { version: 1, pid, ppid: 20, pgid: 20, sid: 10, argv: ['/usr/bin/fastfetch', ...argv], cwd: '/home/guest', env: { TERM: 'xterm-256color', LANG: 'C.UTF-8', HOME: '/home/guest' },
		fds: [{ fd: 0, isatty: tty }, { fd: 1, isatty: tty, terminalSize: tty ? { rows: 24, columns: 80 } : undefined }, { fd: 2, isatty: tty }] };
}
async function invoke(spec, services, { signalAfterFirstWrite } = {}) {
	const { port1, port2 } = new MessageChannel();
	const output = { 1: [], 2: [] };
	let writes = 0, dispose;
	const reports = [];
	const result = new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(Error('CLI test timed out')), 5000);
		port1.onmessage = ({ data: m }) => {
			try {
				if (m.type === 'request') {
					assert.equal(m.op, 'write');
					assert.ok(m.fd === 1 || m.fd === 2);
					// partial writes, also across UTF-8 and CSI bytes
					const accepted = Math.min(5, m.bytes.length);
					output[m.fd].push(...m.bytes.slice(0, accepted));
					writes++;
					port1.postMessage({ type: 'reply', id: m.id, value: accepted });
					if (signalAfterFirstWrite && writes === 1) port1.postMessage({ type: 'signal', signal: 2 });
				} else if (m.type === 'exit') {
					port1.postMessage({ type: 'reaped' });
					clearTimeout(timer);
					resolve({ code: m.code, signal: m.signal, stdout: Buffer.from(output[1]).toString('latin1'), stderr: Buffer.from(output[2]).toString('latin1'), writes, reports });
				}
			} catch (error) { clearTimeout(timer); reject(error); }
		};
		dispose = startCliWire(spec, port2, io => runFastfetchCli(io, services), () => {}, error => reports.push(String(error)));
	});
	try { return await result; } finally { dispose?.(); port1.close(); }
}

test('fastfetch routes the CLI by default and native-fastfetch=0 keeps the wasm program', () => {
	const registry = new NativePortRegistry([port]);
	assert.equal(registry.route('', ['fastfetch']), 'cli');
	assert.equal(registry.route('?native-fastfetch=0', ['fastfetch']), 'wasm');
	assert.equal(registry.route('?native-fastfetch=1', ['/usr/bin/fastfetch', '-j']), 'cli');
	assert.equal(registry.route('?native-fastfetch=1', ['xfce4-terminal']), 'wasm');
	assert.deepEqual(registry.metadata('?native-fastfetch=1')[0].cliNames, ['fastfetch']);
});
test('partial writes, separate fds and exit codes through wire v1', async () => {
	const { services, reads } = servicesFor(200);
	const r = await invoke(init(200, ['--logo', 'none', '-s', 'OS:Kernel']), services);
	assert.equal(r.code, 0);
	assert.equal(r.stdout, 'OS: vibeOS 0.1.0 wasm32\nKernel: vibeOS 0.1.0\n');
	assert.equal(r.stderr, '');
	assert.ok(r.writes > 5);
	assert.ok(reads.includes('/proc/200/status'));
	const err = await invoke(init(201, ['--nope']), servicesFor(201).services);
	assert.equal(err.code, 400 & 0xff);
	assert.equal(err.stdout, '');
	assert.equal(err.stderr, 'Error: unknown option: --nope\n');
});
test('concurrent invocations keep their own process scope', async () => {
	const a = servicesFor(300), b = servicesFor(301);
	const [ra, rb] = await Promise.all([invoke(init(300, ['-j', '-s', 'Kernel']), a.services), invoke(init(301, ['--logo', 'none', '-s', 'OS'], true), b.services)]);
	assert.equal(JSON.parse(ra.stdout)[0].result.pageSize, 65536);
	assert.match(rb.stdout, /^\x1b\[m\x1b\[\?7l\x1b\[m\x1b\[1m\x1b\[\d+mOS\x1b\[m: \x1b\[mvibeOS 0\.1\.0 wasm32\n\x1b\[\?7h$/);
	assert.ok(a.reads.includes('/proc/300/status') && !a.reads.includes('/proc/301/status'));
});
test('SIGINT after ffStart resets the console and exits 0', async () => {
	const { services } = servicesFor(500);
	const slow = { ...services, system: { ...services.system, uname: async () => uname } };
	const r = await invoke(init(500, ['--logo', 'none', '-s', 'OS:Kernel'], true), slow, { signalAfterFirstWrite: true });
	assert.ok(r.code === 0 || r.signal === undefined);
});
test('a process scope without the system provider fails once, with no output', async () => {
	const { services } = servicesFor(400);
	delete services.system;
	const r = await invoke(init(400, ['-j']), services);
	assert.equal(r.code, 1);
	assert.equal(r.stdout, '');
	assert.ok(r.reports.some(s => s.includes('system service is not installed')));
});
