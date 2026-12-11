import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerHooks } from 'node:module';

registerHooks({
	resolve(specifier, context, next) {
		if (specifier.startsWith('.') && !/\.[a-z]+$/.test(specifier)) {
			return next(specifier + '.ts', context);
		}
		return next(specifier, context);
	},
});

const { DirectVfs, CREATE_NEW, CREATE_ALWAYS, OPEN_EXISTING, OPEN_ALWAYS, ERROR_FILE_NOT_FOUND, ERROR_PATH_NOT_FOUND, ERROR_FILE_EXISTS } =
	await import('./directVfs.ts');

// in-memory fs that counts calls, so the tests can check how many each operation costs
function memFs(seed = {}) {
	const files = new Map(Object.entries(seed).map(([p, t]) => [p, new TextEncoder().encode(t)]));
	const dirs = new Set(['/']);
	const addParents = (p) => {
		const parts = p.split('/').filter(Boolean);
		for (let i = 1; i < parts.length; i++) dirs.add('/' + parts.slice(0, i).join('/'));
	};
	for (const p of files.keys()) addParents(p);
	const calls = {};
	const count = (name) => (calls[name] = (calls[name] ?? 0) + 1);
	const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
	return {
		calls,
		files,
		async readFile(p) {
			count('readFile');
			return new TextDecoder().decode(await this.readFileBytes(p));
		},
		async writeFile(p, d) {
			return this.writeFileBytes(p, new TextEncoder().encode(d));
		},
		async readFileBytes(p) {
			count('readFileBytes');
			if (!files.has(p)) throw enoent();
			return files.get(p).slice();
		},
		async writeFileBytes(p, d) {
			count('writeFileBytes');
			addParents(p);
			files.set(p, new Uint8Array(d));
		},
		async readdir(p) {
			count('readdir');
			if (!dirs.has(p)) throw enoent();
			const pre = p === '/' ? '/' : p + '/';
			const names = new Set();
			for (const k of [...files.keys(), ...dirs]) if (k.startsWith(pre) && k !== p) names.add(k.slice(pre.length).split('/')[0]);
			return [...names];
		},
		async mkdir(p) {
			addParents(p + '/x');
		},
		async rm(p) {
			files.delete(p);
		},
		async exists(p) {
			count('exists');
			return files.has(p) || dirs.has(p);
		},
		async stat(p) {
			count('stat');
			if (dirs.has(p)) return { isFile: false, isDirectory: true, size: 0, mtimeMs: 1 };
			if (files.has(p)) return { isFile: true, isDirectory: false, size: files.get(p).byteLength, mtimeMs: 1 };
			throw enoent();
		},
		async rename() {},
	};
}

test('open resolves the stored spelling case-insensitively', async () => {
	const fs = memFs({ '/c/Data/Stage/a.pxm': 'abc' });
	const vfs = new DirectVfs(fs);
	const r = await vfs.open('/c/data/stage/A.PXM', false, OPEN_EXISTING);
	assert.equal(r.posixPath, '/c/Data/Stage/a.pxm');
	assert.equal(new TextDecoder().decode(await vfs.read(r.file, 0, 10)), 'abc');
});

test('dispositions and error codes', async () => {
	const fs = memFs({ '/c/a.txt': 'x' });
	const vfs = new DirectVfs(fs);
	assert.deepEqual(await vfs.open('/c/missing.txt', false, OPEN_EXISTING), { error: ERROR_FILE_NOT_FOUND });
	assert.deepEqual(await vfs.open('/c/nodir/b.txt', true, OPEN_ALWAYS), { error: ERROR_PATH_NOT_FOUND });
	assert.deepEqual(await vfs.open('/c/a.txt', true, CREATE_NEW), { error: ERROR_FILE_EXISTS });
	const created = await vfs.open('/C/new.txt', true, CREATE_NEW);
	assert.equal(created.existed, false);
	assert.equal(created.posixPath, '/c/new.txt');
	assert.ok(fs.files.has('/c/new.txt'));
	const trunc = await vfs.open('/c/a.txt', true, CREATE_ALWAYS);
	assert.equal(trunc.existed, true);
	assert.equal(fs.files.get('/c/a.txt').byteLength, 0);
});

test('reads load the file once; writes cost one writeFileBytes and no reads', async () => {
	const fs = memFs({ '/c/log.txt': 'hello' });
	const vfs = new DirectVfs(fs);
	const { file } = await vfs.open('/c/log.txt', true, OPEN_EXISTING);
	await vfs.read(file, 0, 2);
	assert.deepEqual(vfs.readSync(file, 2, 3), new TextEncoder().encode('llo'));
	assert.equal(fs.calls.readFileBytes, 1);
	const writesBefore = fs.calls.writeFileBytes ?? 0;
	await vfs.write(file, 5, new TextEncoder().encode(' world'));
	await vfs.write(file, 11, new TextEncoder().encode('!'));
	assert.equal(fs.calls.readFileBytes, 1);
	assert.equal(fs.calls.writeFileBytes - writesBefore, 2);
	assert.equal(new TextDecoder().decode(fs.files.get('/c/log.txt')), 'hello world!');
	assert.equal(file.size, 12);
	// a second handle on the path shares the object and sees the writes
	const other = await vfs.open('/c/LOG.txt', false, OPEN_EXISTING);
	assert.equal(other.file, file);
});

test('a write by someone else is picked up on the next read', async () => {
	const fs = memFs({ '/c/a.txt': 'one' });
	const vfs = new DirectVfs(fs);
	const { file } = await vfs.open('/c/a.txt', false, OPEN_EXISTING);
	await vfs.read(file, 0, 3);
	await fs.writeFileBytes('/c/a.txt', new TextEncoder().encode('two!'));
	assert.equal(vfs.readSync(file, 0, 4), null);
	assert.equal(new TextDecoder().decode(await vfs.read(file, 0, 4)), 'two!');
});

test('a listing answers later stats without touching the fs', async () => {
	const fs = memFs({ '/c/w/a.dll': '12', '/c/w/sub/b.txt': '' });
	const vfs = new DirectVfs(fs);
	const entries = await vfs.list('/c/w');
	assert.deepEqual(entries.map((e) => [e.name, e.isDirectory, e.size]).sort(), [
		['a.dll', false, 2],
		['sub', true, 0],
	]);
	const statsBefore = fs.calls.stat;
	assert.equal(vfs.statSync('/c/w/A.DLL').size, 2);
	assert.equal(vfs.statSync('/c/w/sub').isDirectory, true);
	assert.equal(fs.calls.stat, statsBefore);
	// any fs write drops the cached results
	await fs.writeFileBytes('/c/w/c.txt', new Uint8Array(1));
	assert.equal(vfs.statSync('/c/w/a.dll'), undefined);
});

test('listDirWithStats is used when the fs has it', async () => {
	const fs = memFs({});
	let listed = 0;
	fs.listDirWithStats = async () => {
		listed++;
		return [{ name: 'x.exe', isDirectory: false, size: 9, mtimeMs: 5 }];
	};
	const vfs = new DirectVfs(fs);
	const entries = await vfs.list('/c');
	assert.equal(listed, 1);
	assert.equal(entries[0].size, 9);
	assert.equal(fs.calls.readdir, undefined);
});
