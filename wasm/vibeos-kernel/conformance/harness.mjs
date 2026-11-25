// The conformance page: the JS kernel's filesystem (src/dom/nativeFs.ts over
// guestVfs.ts, guestFs.ts and Dusk's layout, as the desktop builds it, on an
// OPFS directory of its own) and the C kernel's (build/vibeos-kfs.mjs in a
// worker) get the same operations, and the answers are compared.
//
//   A  client.mjs over the JS server
//   B  client.mjs over the C server (same requests as A, so the request
//      traces are compared too)
//   C  the C path API (src/path.c) in the worker
//   X  the JS side writes a tree, the C side reads it from the same OPFS
//      directory, then the C side changes it and the JS side reads it again
//   Y  the C side writes a tree, a new JS stack reads it
//   P  persistence not granted: navigator.storage.persist () is replaced, in
//      the page and in both workers, by one that never answers (Firefox's,
//      until the user answers its prompt) and counts calls. Every mount has
//      a time limit; the C kernel mounts, writes, mounts again and reads
//      back, and no call of persist () may happen anywhere in the run.
//   L  client.mjs over the C server, with every store answer's notify held
//      back past the next call's start (startKernelFs's lateNotify), the
//      timing a loaded host gives; it must answer as A does
//
// Times and the change counters (g, gn, gd) are left out of the comparison except
// where a step sets them. Inode numbers are compared as a one-to-one
// mapping between the two sides.

import { createGuestFsBackend } from '../build/conformance/dom/guestFs.js';
import { installGuestVfs } from '../build/conformance/dom/guestVfs.js';
import { createNativeFs } from '../build/conformance/dom/nativeFs.js';
import { createLayoutBackend, createMemoryBackend } from '/dusk/duskjs.js';
import { startKernelFs } from '../js/kfs.mjs';
import { createKernelNativeFs } from '../js/native-fs.mjs';
import { O, createClient, decodeReply } from './client.mjs';
import { populate, sequence } from './sequence.mjs';

const encoder = new TextEncoder();
const O_CREAT = 0o100;
const BINS = ['dsh'];
const OP_NAMES = {
	1: 'LOOKUP',
	2: 'GETATTR',
	3: 'SETATTR',
	4: 'MKNOD',
	5: 'SYMLINK',
	6: 'READLINK',
	7: 'UNLINK',
	8: 'RMDIR',
	9: 'RENAME',
	10: 'READDIR',
	11: 'OPEN',
	12: 'CLOSE',
	13: 'READ',
	14: 'WRITE',
	15: 'SEEK',
	16: 'HSTAT',
	17: 'HSETATTR',
	18: 'ADOPT',
};
// ---- persistence not granted (run P)

let pagePersistCalls = 0;
const setPersistTrap = () => {
	Object.defineProperty(navigator.storage, 'persist', {
		configurable: true,
		value: () => {
			pagePersistCalls++;
			return new Promise(() => {});
		},
	});
};
// the browser's own answer, asked without a prompt and without waiting on it
const persistedState = () =>
	Promise.race([
		navigator.storage.persisted ? navigator.storage.persisted() : Promise.resolve('no persisted ()'),
		new Promise((ok) => setTimeout(() => ok('no answer in 2 s'), 2000)),
	]);
const MOUNT_LIMIT = 20000;
const limited = (what, promise) =>
	Promise.race([
		promise,
		new Promise((_, fail) => setTimeout(() => fail(new Error(what + ' did not finish in ' + MOUNT_LIMIT / 1000 + ' s')), MOUNT_LIMIT)),
	]);

const log = (line) => {
	console.log('conformance: ' + line);
};

// ---- the two stacks

const stubManager = () => ({
	buildFuncs: () => ({}),
	getProcessRecord: () => undefined,
	activePids: () => [],
	getBinarySource: () => undefined,
	loadBinarySource: async () => undefined,
	hasBinary: () => false,
	listBinaries: () => [],
});

const freshDir = async (name) => {
	const opfs = await navigator.storage.getDirectory();
	await opfs.removeEntry(name, { recursive: true }).catch(() => {});
	return opfs.getDirectoryHandle(name, { create: true });
};
const dirOf = async (name) => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });

const jsStack = async (root, lockName) => {
	const persistent = await createGuestFsBackend({ root, lockName });
	const manager = stubManager();
	const layout = await createLayoutBackend({
		ephemeral: createMemoryBackend(),
		persistent,
		processManager: manager,
		user: 'user',
		hostname: 'vibeos',
	});
	const vfs = installGuestVfs(manager, layout, persistent);
	const logs = [];
	const server = createNativeFs({ fs: layout, vfs }, (line) => logs.push(line));
	const mounts = Object.fromEntries(server.mounts());
	return {
		server,
		layout,
		logs,
		request: (pid, op, a, b, payload) => server.request(pid, op, a, b, payload),
		hold: async (h, pid) => server.hold(h, pid),
		releaseAll: async (pid) => server.releaseAll(pid),
		homeIno: mounts['/home/user'],
		tmpIno: mounts['/tmp'],
	};
};

const cServer = async (kfs) => {
	const mounts = Object.fromEntries(await kfs.call('mounts'));
	return {
		request: (pid, op, a, b, payload) => kfs.call('request', pid, op, a, b, payload),
		hold: (h, pid) => kfs.call('hold', h, pid),
		releaseAll: (pid) => kfs.call('releaseAll', pid),
		homeIno: mounts['/home/user'],
		tmpIno: mounts['/tmp'],
	};
};

const clientTarget = (server) => {
	const client = createClient({ request: server.request, homeIno: server.homeIno, tmpIno: server.tmpIno, bins: BINS });
	return { ...server, api: client.api, trace: client.trace };
};
const cPathTarget = (kfs, server) => ({
	...server,
	api: new Proxy({}, { get: (_, name) => (...args) => kfs.call('path', name, ...args) }),
	trace: null,
});

// ---- running steps

const resolve = (value, vars) => {
	if (Array.isArray(value)) return value.map((v) => resolve(v, vars));
	if (value && typeof value === 'object') {
		if ('$' in value) return vars[value.$];
		if ('text' in value) return encoder.encode(value.text);
		if ('bytes' in value) return Uint8Array.from(value.bytes);
		return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolve(v, vars)]));
	}
	return value;
};
const field = (object, path) => path.split('.').reduce((v, key) => (v == null ? v : v[key]), object);

const payloadOf = (args, data) => {
	const json = args ? encoder.encode(JSON.stringify(args)) : new Uint8Array(0);
	const out = new Uint8Array(4 + json.length + (data ? data.length : 0));
	new DataView(out.buffer).setUint32(0, json.length, true);
	out.set(json, 4);
	if (data) out.set(data, 4 + json.length);
	return out;
};

const runSteps = async (target, steps) => {
	const vars = {};
	const results = [];
	const traces = [];
	for (const step of steps) {
		const before = target.trace ? target.trace.length : 0;
		let result;
		try {
			if (step.call) {
				result = await target.api[step.call](...resolve(step.args, vars));
			} else if (step.raw) {
				const [op, a, b, args, data] = resolve(step.raw, vars);
				const reply = await target.request(step.pid ?? 1, op, a ?? 0, b ?? 0, payloadOf(args, data));
				result = { value: reply.value, reply: decodeReply(op, reply) };
			} else if (step.hold) {
				const [h, pid] = resolve(step.hold, vars);
				result = { value: (await target.hold(h, pid)) ? 1 : 0 };
			} else if ('releaseAll' in step) {
				await target.releaseAll(step.releaseAll);
				result = { value: 0 };
			}
		} catch (error) {
			result = { thrown: String(error) };
		}
		if (step.save && result) vars[step.save] = step.from ? field(result, step.from) : result.value;
		results.push(result);
		traces.push(target.trace ? target.trace.slice(before) : null);
	}
	return { results, traces };
};

// ---- comparing

const INO_KEYS = new Set(['ino', 'dir', 'odir', 'ndir']);
const TIME_KEYS = new Set(['atime', 'mtime', 'ctime']);
// cache counters: each server moves its own as it likes (nativeFs.ts has
// per-inode slots, gn and gd; the C kernel has the one counter g)
const GEN_KEYS = new Set(['g', 'gn', 'gd']);
// a step with times set compares the times it set; ctime is the clock's
const timeKept = (key, opts) => opts.times && key !== 'ctime';
const plain = (v) => (v instanceof Uint8Array ? Array.from(v) : v);

const createInoMap = () => ({ forward: new Map(), backward: new Map() });
// a one-to-one mapping between the inode numbers of the two sides
const sameIno = (map, x, y) => {
	if (map.forward.has(x)) return map.forward.get(x) === y;
	if (map.backward.has(y)) return false;
	map.forward.set(x, y);
	map.backward.set(y, x);
	return true;
};

const compare = (x, y, opts, map, path = '', out = []) => {
	x = plain(x);
	y = plain(y);
	const key = path.split('.').pop();
	if (GEN_KEYS.has(key)) return out;
	if (TIME_KEYS.has(key) && !timeKept(key, opts)) return out;
	if (INO_KEYS.has(key) && typeof x === 'number' && typeof y === 'number') {
		if (!sameIno(map, x, y)) out.push({ path, js: x, c: y, kind: 'ino' });
		return out;
	}
	if (Array.isArray(x) && Array.isArray(y)) {
		if (x.length !== y.length) out.push({ path: path + '.length', js: x.length, c: y.length, kind: 'value' });
		for (let i = 0; i < Math.min(x.length, y.length); i++) compare(x[i], y[i], opts, map, path + '.' + i, out);
		return out;
	}
	if (x && y && typeof x === 'object' && typeof y === 'object') {
		const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
		for (const k of keys) {
			if (GEN_KEYS.has(k) || (TIME_KEYS.has(k) && !timeKept(k, opts))) continue;
			if (x[k] === undefined && y[k] === undefined) continue;
			compare(x[k], y[k], opts, map, path ? path + '.' + k : k, out);
		}
		return out;
	}
	if (!Object.is(x, y)) out.push({ path, js: x, c: y, kind: 'value' });
	return out;
};

const describe = (step) => {
	if (step.call) return step.call + ' ' + JSON.stringify(step.args).slice(1, -1).slice(0, 120);
	if (step.raw) return OP_NAMES[step.raw[0]] ?? 'op ' + step.raw[0];
	if (step.hold) return 'hold';
	return 'releaseAll';
};
const opOf = (step) => (step.call ? step.call : step.raw ? OP_NAMES[step.raw[0]] ?? 'op ' + step.raw[0] : step.hold ? 'hold' : 'releaseAll');

const compareRuns = (name, steps, a, b, withTraces) => {
	const map = createInoMap();
	const diffs = [];
	steps.forEach((step, i) => {
		const opts = { times: !!step.times };
		const found = compare(a.results[i], b.results[i], opts, map);
		if (withTraces && a.traces[i] && b.traces[i]) {
			const ta = a.traces[i];
			const tb = b.traces[i];
			if (ta.length !== tb.length) found.push({ path: 'trace.length', js: ta.length, c: tb.length, kind: 'trace' });
			for (let k = 0; k < Math.min(ta.length, tb.length); k++)
				for (const d of compare(ta[k], tb[k], opts, map, 'trace.' + k + '.' + (OP_NAMES[ta[k].op] ?? ta[k].op)))
					found.push({ ...d, kind: d.kind === 'ino' ? 'ino' : 'trace' });
		}
		if (found.length)
			diffs.push({
				run: name,
				i,
				op: opOf(step),
				step: describe(step),
				only: found.every((d) => d.kind === 'ino') ? 'ino' : found.some((d) => d.kind === 'value') ? 'value' : 'trace',
				js: a.results[i],
				c: b.results[i],
				found: found.slice(0, 12),
			});
	});
	return diffs;
};

const tally = (steps, diffs) => {
	const ops = {};
	steps.forEach((step, i) => {
		const op = opOf(step);
		ops[op] ??= { steps: 0, differ: 0, inoOnly: 0 };
		ops[op].steps++;
		const d = diffs.find((x) => x.i === i);
		if (d && d.only === 'ino') ops[op].inoOnly++;
		else if (d) ops[op].differ++;
	});
	return ops;
};

// ---- the persistence runs

const dump = async (api, path, out = []) => {
	const st = await api.lstat(path);
	const entry = { path, value: st.value };
	out.push(entry);
	if (st.value < 0) return out;
	const { mode, uid, gid, size, mtime } = st.attr;
	Object.assign(entry, { mode, uid, gid, size, mtime });
	const type = mode & 0o170000;
	if (type === 0o120000) {
		entry.target = (await api.readlink(path)).target;
	} else if (type === 0o100000) {
		const fd = (await api.open(path, 0)).value;
		const r = await api.read(fd, 1 << 20);
		entry.content = r.value < 0 ? r.value : Array.from(r.bytes);
		await api.close(fd);
	} else if (type === 0o040000) {
		const list = await api.readdir(path);
		entry.names = list.names;
		for (const name of [...(list.names ?? [])].sort()) await dump(api, path + '/' + name, out);
	}
	return out;
};

const compareDumps = (name, a, b) => {
	const map = createInoMap();
	const byPath = (list) => new Map(list.map((e) => [e.path, e]));
	const pa = byPath(a);
	const pb = byPath(b);
	const diffs = [];
	for (const path of new Set([...pa.keys(), ...pb.keys()])) {
		const found = compare(pa.get(path) ?? null, pb.get(path) ?? null, { times: true }, map);
		if (found.length)
			diffs.push({
				run: name,
				op: 'persist',
				step: path,
				only: found.every((d) => d.path === 'mtime') ? 'mtime' : 'value',
				js: pa.get(path),
				c: pb.get(path),
				found,
			});
	}
	return diffs;
};

// ---- run D: native-fs.mjs, the server src/dom/nativeFs.ts's createKernelFs ()
// starts, over its own store, with a vibeOS layout beside it

const PAGE_STEPS = [
	['mkdir', '/home/user/pg/a/b'],
	['write', '/home/user/pg/a/one.txt', 'one\n'],
	['append', '/home/user/pg/a/one.txt', 'two\n'],
	['text', '/home/user/pg/a/one.txt'],
	['read', '/home/user/pg/a/one.txt'],
	['write', '/home/user/pg/new/deep/f', 'made parents'],
	['list', '/home/user/pg/a'],
	['stat', '/home/user/pg/a/one.txt'],
	['stat', '/home/user/pg/a'],
	['exists', '/home/user/pg/a/one.txt'],
	['exists', '/home/user/pg/none'],
	['rename', '/home/user/pg/a/one.txt', '/home/user/pg/a/moved.txt'],
	['text', '/home/user/pg/a/moved.txt'],
	['text', '/home/user/pg/a/one.txt'],
	['unlink', '/home/user/pg/a/moved.txt'],
	['rmdir', '/home/user/pg/a/b'],
	['list', '/home/user/pg/a'],
	['write', '/tmp/pg-file', 'tmp'],
	['text', '/tmp/pg-file'],
	['stat', '/home/user/pg/missing'],
];
// what a page () call gives, without what differs by design
const pageValue = async (server, step) => {
	try {
		const v = await server.page(...step);
		if (v && typeof v === 'object' && !(v instanceof Uint8Array) && !Array.isArray(v)) {
			const { ino, atime, mtime, ctime, g, gn, ...rest } = v;
			return rest;
		}
		if (step[0] === 'mkdir') return typeof v;
		return v instanceof Uint8Array ? Array.from(v) : v;
	} catch (error) {
		return { thrown: /^(E[A-Z]+)\b/.exec(error?.message ?? '')?.[1] ?? 'not an errno: ' + String(error?.message ?? error) };
	}
};

const adapterRun = async (steps) => {
	const root = await freshDir('conf-d');
	const persistent = await createGuestFsBackend({ root, lockName: 'conf-lock-d' });
	const manager = stubManager();
	const layout = await createLayoutBackend({
		ephemeral: createMemoryBackend(),
		persistent,
		processManager: manager,
		user: 'user',
		hostname: 'vibeos',
	});
	installGuestVfs(manager, layout, persistent);
	const logs = [];
	const server = await limited(
		'starting native-fs.mjs',
		createKernelNativeFs({ layout, user: { pid: 0 }, log: (line) => logs.push(line), store: 'conf-d', lock: 'conf-lock-d' })
	);
	const mounts = Object.fromEntries(server.mounts());
	const target = clientTarget({
		request: (pid, op, a, b, payload) => server.request(pid, op, a, b, payload),
		hold: async (h, pid) => server.hold(h, pid),
		releaseAll: async (pid) => server.releaseAll(pid),
		homeIno: mounts['/home/user'],
		tmpIno: mounts['/tmp'],
	});
	const run = await runSteps(target, steps);
	const diffs = [];
	const checks = {};
	const expect = (name, got, want) => {
		checks[name] = JSON.stringify(got) === JSON.stringify(want) ? 'ok' : { got, want };
		if (checks[name] !== 'ok') diffs.push({ run: 'D', op: 'adapter', step: name, only: 'value', js: want, c: got, found: [] });
	};

	// page () against the JS server's
	const js = await jsStack(await freshDir('conf-d-js'), 'conf-lock-d-js');
	for (const step of PAGE_STEPS) {
		const want = await pageValue(js.server, step);
		expect('page ' + step.join(' '), await pageValue(server, step), want);
	}

	// the change counter processes read is the C kernel's
	const api = target.api;
	const gen0 = Atomics.load(new Int32Array(server.genBuffer), 0);
	await api.mkdir('/home/user/side', 0o755);
	expect('genBuffer moves with the C kernel', Atomics.load(new Int32Array(server.genBuffer), 0) > gen0, true);

	// native writes reach a vibeOS read at once (the flushing layout)
	const fd = (await api.open('/home/user/side/n.txt', O_CREAT | 2, 0o644)).value;
	await api.write(fd, encoder.encode('native'));
	expect('vibeOS reads an unflushed native write', await layout.readFile('/home/user/side/n.txt', { pid: 0 }), 'native');

	// a vibeOS write reaches the open file; a vibeOS rename keeps its number
	await layout.writeFile('/home/user/side/n.txt', 'from vibeOS', { pid: 0 });
	await server.flush();
	expect('a vibeOS write reloads the open file', new TextDecoder().decode((await api.pread(fd, 64, 0)).bytes), 'from vibeOS');
	const ino = (await api.fstat(fd)).attr.ino;
	await layout.rename('/home/user/side/n.txt', '/home/user/side/m.txt', { pid: 0 });
	await server.flush();
	expect('a vibeOS rename keeps the number', (await api.stat('/home/user/side/m.txt')).attr?.ino, ino);
	await layout.rm('/home/user/side/m.txt', undefined, { pid: 0 });
	await server.flush();
	expect('a vibeOS removal orphans the open file', (await api.fstat(fd)).attr?.nlink, 0);
	await api.close(fd);

	// hold () answers at once, from the mirror
	const hfd = (await api.open('/home/user/side/h', O_CREAT | 1, 0o644)).value;
	const h = (await api.fstat(hfd)) && target.trace.filter((t) => t.op === 11).pop()?.value;
	expect('hold of an open handle', server.hold(h, 77), true);
	expect('hold of no handle', server.hold(987654, 77), false);
	server.releaseAll(77);
	await api.close(hfd);
	await server.flush();
	expect('hold after the last close', server.hold(h, 78), false);

	server.terminate();
	return { run, diffs, checks, logs };
};

// ---- run M: a stat keeps the time the program saw at its last write
// through the flush and through a rename over the old name (how GLib saves:
// Mousepad takes any other time at the next save for an outside change), and
// a later write, by another program or by vibeOS, gives a new time

const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
// longer than the write-behind delay (40 ms), so a flush time differs
const LATER = 80;
const mtimeRun = async (name, api, flush, outside) => {
	const checks = {};
	const diffs = [];
	const expect = (step, got, want) => {
		checks[step] = JSON.stringify(got) === JSON.stringify(want) ? 'ok' : { got, want };
		if (checks[step] !== 'ok') diffs.push({ run: 'M', op: 'mtime', step: name + ': ' + step, only: 'value', js: want, c: got, found: [] });
	};
	const mtimeAt = async (path) => (await api.stat(path)).attr?.mtime;
	await api.mkdir('/home/user/m', 0o755);
	for (const dir of ['/home/user/m', '/tmp']) {
		const path = dir + '/saved.txt';
		const fd = (await api.open(path, O.CREAT | O.WRONLY, 0o644)).value;
		await api.write(fd, encoder.encode('one'));
		const seen = (await api.fstat(fd)).attr.mtime;
		await sleep(LATER);
		await flush();
		expect(dir + ': fstat after the flush', (await api.fstat(fd)).attr.mtime, seen);
		await api.close(fd);
		expect(dir + ': stat after the close', await mtimeAt(path), seen);

		const tmp = dir + '/.goutputstream-M';
		const tfd = (await api.open(tmp, O.CREAT | O.EXCL | O.RDWR, 0o644)).value;
		await api.write(tfd, encoder.encode('two'));
		const saved = (await api.fstat(tfd)).attr.mtime;
		await sleep(LATER);
		await api.rename(tmp, path);
		await api.close(tfd);
		expect(dir + ': stat after a rename over the old name', await mtimeAt(path), saved);
		await flush();
		expect(dir + ': stat after the rename and a flush', await mtimeAt(path), saved);

		await sleep(LATER);
		const ofd = (await api.open(path, O.WRONLY | O.TRUNC)).value;
		await api.write(ofd, encoder.encode('three'));
		await api.close(ofd);
		await flush();
		const other = await mtimeAt(path);
		expect(dir + ': another program\'s later write gives a new time', other > saved, true);
	}
	const before = await mtimeAt('/home/user/m/saved.txt');
	await sleep(LATER);
	await outside('/home/user/m/saved.txt', 'from vibeOS');
	await flush();
	const after = await mtimeAt('/home/user/m/saved.txt');
	expect('a vibeOS write after the flush gives a new time', after > before, true);
	return { checks, diffs };
};

// ---- the page

const main = async () => {
	const result = { started: new Date().toISOString(), runs: {}, diffs: [] };
	if (!self.crossOriginIsolated) throw new Error('the page is not cross-origin isolated');
	const steps = sequence();
	result.persisted = String(await persistedState());
	setPersistTrap();
	const kfs = await limited(
		'starting the C workers',
		startKernelFs({ module: new URL('../build/vibeos-kfs.mjs', import.meta.url).href, persistTrap: true })
	);
	for (const name of BINS) await kfs.call('binAdd', name);
	const mount = (root, lock) => limited('mounting ' + root, kfs.call('mount', root, lock));
	const jsStackOn = (root, lock) => limited('the JS stack on a store', jsStack(root, lock));

	log('run P: persistence not granted');
	await freshDir('conf-p');
	const p = { first: await mount('conf-p', 'conf-lock-p') };
	const pApi = cPathTarget(kfs, null).api;
	const pfd = (await pApi.open('/home/user/kept', O_CREAT | 1, 0o644)).value;
	p.write = (await pApi.write(pfd, encoder.encode('kept without persist'))).value;
	await pApi.close(pfd);
	p.again = await mount('conf-p', 'conf-lock-p');
	const pfd2 = (await pApi.open('/home/user/kept', 0)).value;
	p.read = new TextDecoder().decode((await pApi.read(pfd2, 100)).bytes ?? new Uint8Array(0));
	await pApi.close(pfd2);
	result.runs.noPersist = p;
	if (p.first !== 0 || p.again !== 0 || p.read !== 'kept without persist')
		result.diffs.push({ run: 'P', op: 'persist', step: 'mount without persistence', only: 'value', js: null, c: p, found: [] });

	log('run A: client over the JS server');
	const jsA = await jsStackOn(await freshDir('conf-a'), 'conf-lock-a');
	const a = await runSteps(clientTarget(jsA), steps);
	await jsA.server.flush();

	log('run B: client over the C server');
	await freshDir('conf-b');
	result.runs.mountB = await mount('conf-b', 'conf-lock-b');
	const b = await runSteps(clientTarget(await cServer(kfs)), steps);

	log('run C: the C path API');
	await freshDir('conf-c');
	result.runs.mountC = await mount('conf-c', 'conf-lock-c');
	const c = await runSteps(cPathTarget(kfs, await cServer(kfs)), steps);

	log('run D: client over native-fs.mjs (what ?kernel=c serves)');
	const d = await adapterRun(steps);

	const ab = compareRuns('A-B', steps, a, b, true);
	const ac = compareRuns('A-C', steps, a, c, false);
	const ad = compareRuns('A-D', steps, a, d.run, true);

	log('run L: client over the C server, each notify late');
	const late = await limited(
		'starting the C workers with late notifies',
		startKernelFs({ module: new URL('../build/vibeos-kfs.mjs', import.meta.url).href, persistTrap: true, lateNotify: true })
	);
	for (const name of BINS) await late.call('binAdd', name);
	await freshDir('conf-l');
	result.runs.mountL = await limited('mounting conf-l', late.call('mount', 'conf-l', 'conf-lock-l'));
	const lateStart = performance.now();
	const l = await runSteps(clientTarget(await cServer(late)), steps);
	result.runs.lateSeconds = Math.round(performance.now() - lateStart) / 1000;
	await late.call('unmount');
	late.terminate();
	const al = compareRuns('A-L', steps, a, l, true);

	log('run M: times through a flush, a rename and an outside write');
	const jsM = await jsStackOn(await freshDir('conf-m-js'), 'conf-lock-m-js');
	const mJs = await mtimeRun('JS', clientTarget(jsM).api, () => jsM.server.flush(), (path, text) =>
		jsM.layout.writeFile(path, text, { pid: 0 })
	);
	await freshDir('conf-m-c');
	result.runs.mountM = await mount('conf-m-c', 'conf-lock-m-c');
	const mOutside = await jsStackOn(await dirOf('conf-m-c'), 'conf-lock-m-c');
	const mC = await mtimeRun('C', clientTarget(await cServer(kfs)).api, () => kfs.call('flush'), (path, text) =>
		mOutside.layout.writeFile(path, text, { pid: 0 })
	);
	result.mtime = { JS: mJs.checks, C: mC.checks };

	result.diffs.push(...ab, ...ac, ...ad, ...al, ...d.diffs, ...mJs.diffs, ...mC.diffs);
	result.ops = { 'A-B': tally(steps, ab), 'A-C': tally(steps, ac), 'A-D': tally(steps, ad), 'A-L': tally(steps, al) };
	result.adapter = d.checks;
	result.steps = steps.length;
	result.requests = { js: a.traces.reduce((n, t) => n + t.length, 0), c: b.traces.reduce((n, t) => n + t.length, 0) };

	log('run X: JS writes, C reads, C writes, JS reads');
	const write = populate();
	const jsX = await jsStackOn(await freshDir('conf-x'), 'conf-lock-x');
	const xTarget = clientTarget(jsX);
	await runSteps(xTarget, write);
	await jsX.server.flush();
	const xJs = await dump(xTarget.api, '/home/user/p');
	result.runs.mountX = await mount('conf-x', 'conf-lock-x');
	const xC = await dump(cPathTarget(kfs, null).api, '/home/user/p');
	result.diffs.push(...compareDumps('X js->c', xJs, xC));
	const cApi = cPathTarget(kfs, null).api;
	const fd = (await cApi.open('/home/user/p/a.txt', 2 | 0o2000)).value;
	await cApi.write(fd, encoder.encode('from C\n'));
	await cApi.close(fd);
	await cApi.mkdir('/home/user/p/made-by-c', 0o750);
	await cApi.symlink('../p', '/home/user/p/sub/up');
	await cApi.chmod('/home/user/p/sub/b.bin', 0o604);
	await cApi.unlink('/home/user/p/empty');
	await kfs.call('flush');
	const xC2 = await dump(cApi, '/home/user/p');
	const xJs2 = await dump(xTarget.api, '/home/user/p');
	result.diffs.push(...compareDumps('X c->js (same JS stack)', xJs2, xC2));

	log('run Y: C writes, a new JS stack reads');
	await freshDir('conf-y');
	result.runs.mountY = await mount('conf-y', 'conf-lock-y');
	const yC = cPathTarget(kfs, await cServer(kfs));
	await runSteps(yC, write);
	await kfs.call('flush');
	const yCdump = await dump(yC.api, '/home/user/p');
	const jsY = await jsStackOn(await dirOf('conf-y'), 'conf-lock-y');
	const yJs = await dump(clientTarget(jsY).api, '/home/user/p');
	result.diffs.push(...compareDumps('Y c->js', yJs, yCdump));
	await kfs.call('unmount');

	result.persistCalls = { page: pagePersistCalls, ...(await kfs.call('persistCalls')) };
	if (result.persistCalls.page || result.persistCalls.kfs || result.persistCalls.opfs)
		result.diffs.push({ run: 'P', op: 'persist', step: 'navigator.storage.persist () was called', only: 'value', js: null, c: result.persistCalls, found: [] });

	result.jsLogs = [...jsA.logs, ...jsX.logs, ...jsY.logs];
	result.finished = new Date().toISOString();
	return result;
};

main().then(
	(result) => {
		window.__result = result;
		window.__done = true;
	},
	(error) => {
		window.__result = { error: String(error && error.stack ? error.stack : error) };
		window.__done = true;
	}
);
